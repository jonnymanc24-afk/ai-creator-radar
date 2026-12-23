"""Measure how much YouTube coverage each X story has."""
import math
from datetime import timedelta

from common import iso, parse_time, to_int
from matching import is_about, query_from_title
from youtube_api import ApiError


def watched(views):
    """How many videos people are really watching. YouTube fills up with automated
    videos nobody sees, so one counts in full only from 500 views."""
    return sum(min(1, (v or 0) / 500) for v in views)


def coverage_strength(views):
    """0 = nothing on YouTube, 1 = saturated. Half from watched videos, half from views."""
    total = sum(v or 0 for v in views)
    return 0.5 * (1 - math.exp(-watched(views) / 8)) + 0.5 * total / (total + 100_000)


def gap(heat, strength):
    level = "open" if strength < 0.25 else "narrow" if strength < 0.6 else "covered"
    score = None if heat is None else round(max(0, min(100, heat)) * (1 - strength))
    return score, level


def search_since(story, now, config):
    """Start a little before the story broke on X, in case YouTube had it first."""
    oldest = now - timedelta(days=config["max_lookback_days"])
    seen = parse_time(story.get("first_seen_at"))
    if seen is None:
        return oldest
    return max(oldest, min(seen, now) - timedelta(hours=config["lookback_hours_before_story"]))


def unknown(story, previous, note, now):
    """No fresh answer. Reuse a recent one, marked stale, or say null. Never report 0."""
    old = previous.get(story["id"])
    checked = parse_time(old.get("checked_at")) if old else None
    if checked and old.get("strength") is not None and now - checked < timedelta(hours=36):
        score, level = gap(story.get("heat"), old["strength"])
        return {**old, "gap_score": score, "gap_level": level, "stale": True, "note": note}
    return {"story_id": story["id"], "video_count": None, "total_views": None, "newest_video_at": None,
            "top_videos": [], "official_videos": [], "strength": None, "gap_score": None, "gap_level": None, "checked_at": None,
            "stale": False, "note": note}


def measure(story, yt, now, config, my_channel_id=None):
    given = [q.strip() for q in story.get("youtube_queries") or [] if q and q.strip()]
    queries = (given or [query_from_title(story["title"])])[:config["max_queries_per_story"]]
    since = search_since(story, now, config)
    seen, matched, used, more, note = {}, {}, [], False, None
    for query in queries:
        try:
            page = yt.get("search", part="snippet", type="video", q=query, maxResults=50,
                          order="relevance", publishedAfter=iso(since),
                          relevanceLanguage=config["relevance_language"])
            ids = [i["id"]["videoId"] for i in page.get("items", []) if i.get("id", {}).get("videoId")]
            details = yt.videos([i for i in ids if i not in seen])
        except ApiError as e:
            if not used or e.fatal:
                raise
            note = f"only some searches worked: {e}"
            break
        used.append(query)
        seen.update(details)
        for vid, v in seen.items():
            s = v["snippet"]
            published = parse_time(s.get("publishedAt"))
            if (s.get("liveBroadcastContent") != "upcoming" and published and published >= since
                    and any(is_about(q, s["title"], s.get("description")) for q in used)):
                matched[vid] = v
        # A full page that is mostly on topic means there is more we did not count.
        more = more or (len(ids) == 50 and sum(i in matched for i in ids) >= 25)
        if watched(to_int(v.get("statistics", {}).get("viewCount")) for v in matched.values()) >= config["enough_videos"]:
            break

    videos = [{"id": vid, "title": v["snippet"]["title"], "channel": v["snippet"]["channelTitle"],
               "url": f"https://www.youtube.com/watch?v={vid}",
               "views": to_int(v.get("statistics", {}).get("viewCount")),
               "published_at": v["snippet"]["publishedAt"]} for vid, v in matched.items()]
    videos.sort(key=lambda v: v["views"] or 0, reverse=True)
    # A company announcing its own product is not creator coverage.
    official = [v for v in videos if v["channel"] in config["official_channels"]]
    videos = [v for v in videos if v not in official]
    views = [v["views"] for v in videos]
    strength = round(coverage_strength(views), 3)
    score, level = gap(story.get("heat"), strength)
    return {"story_id": story["id"], "video_count": len(videos), "total_views": sum(v or 0 for v in views),
            "newest_video_at": max((v["published_at"] for v in videos), default=None),
            "top_videos": videos[:5], "official_videos": official[:3], "strength": strength, "gap_score": score, "gap_level": level,
            "checked_at": iso(now), "stale": False, "note": note,
            "count_is_minimum": more, "queries_used": used, "searched_since": iso(since),
            # Searched with words guessed from the headline, so a zero is less certain.
            "low_confidence": not given,
            "on_my_channel": any(v["snippet"].get("channelId") == my_channel_id for v in matched.values())
                             if my_channel_id else None}


def collect(stories, yt, now, config, previous=None, my_channel_id=None):
    """Returns (entries, problems). The hottest stories are searched first."""
    previous = {s["story_id"]: s for s in (previous or {}).get("stories", [])}
    entries, problems, stop = [], [], None
    for story in sorted(stories, key=lambda s: s.get("heat") or 0, reverse=True):
        try:
            if stop:
                raise stop
            entry = measure(story, yt, now, config, my_channel_id)
            if entry["note"]:
                problems.append(entry["note"])
        except ApiError as e:
            stop = e if e.fatal else None
            problems.append(str(e))
            entry = unknown(story, previous, str(e), now)
        entries.append(entry)
    entries.sort(key=lambda e: -1 if e["gap_score"] is None else e["gap_score"], reverse=True)
    return entries, list(dict.fromkeys(problems))
