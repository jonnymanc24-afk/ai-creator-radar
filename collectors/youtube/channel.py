"""Channel stats, and how the latest videos compare to the channel's usual."""
import re
from datetime import timedelta
from statistics import median

from common import parse_time, to_int
from youtube_api import ApiError


def seconds(duration):
    m = re.fullmatch(r"P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", duration or "")
    if not m or not any(m.groups()):
        return None
    d, h, mi, s = (int(x or 0) for x in m.groups())
    return ((d * 24 + h) * 60 + mi) * 60 + s


def find_channel(yt, handle):
    items = yt.get("channels", part="snippet,statistics,contentDetails", forHandle=handle).get("items")
    if not items:
        raise ApiError(f"no YouTube channel has the handle {handle}")
    return items[0]


def collect(channel, yt, now, config):
    uploads = channel["contentDetails"]["relatedPlaylists"]["uploads"]
    ids, token = [], None
    for _ in range(2):      # newest 100 uploads: enough for both long videos and Shorts
        page = yt.get("playlistItems", part="contentDetails", playlistId=uploads, maxResults=50,
                      **({"pageToken": token} if token else {}))
        ids += [i["contentDetails"]["videoId"] for i in page.get("items", [])]
        token = page.get("nextPageToken")
        if not token:
            break

    videos = []
    for vid, v in yt.videos(ids).items():
        length = seconds(v.get("contentDetails", {}).get("duration"))
        if v["snippet"].get("liveBroadcastContent", "none") != "none" or not length:
            continue        # live now or not out yet
        stats = v.get("statistics", {})
        # The API has no Shorts flag, so length decides.
        videos.append({"id": vid, "title": v["snippet"]["title"], "url": f"https://www.youtube.com/watch?v={vid}",
                       "published_at": v["snippet"]["publishedAt"], "views": to_int(stats.get("viewCount")),
                       "likes": to_int(stats.get("likeCount")), "comments": to_int(stats.get("commentCount")),
                       "format": "short" if length <= config["short_max_seconds"] else "video"})
    videos.sort(key=lambda v: v["published_at"], reverse=True)

    def settled(v):
        return now - parse_time(v["published_at"]) >= timedelta(days=config["settled_after_days"])

    usual, sizes = {}, {}
    for kind in ("video", "short"):
        views = [v["views"] for v in videos if v["format"] == kind and settled(v) and v["views"] is not None]
        views = views[:config["baseline_videos"]]
        sizes[kind] = len(views)
        usual[kind] = round(median(views)) if len(views) >= config["baseline_min_videos"] else None

    latest = []
    # The same number of each, or frequent Shorts would push the long videos out.
    for v in [v for v in videos if sum(o["format"] == v["format"] and o["published_at"] > v["published_at"]
                                       for o in videos) < config["latest_per_format"]]:
        base = usual[v["format"]]
        ratio = round(v["views"] / base, 2) if base and v["views"] is not None else None
        latest.append({**v, "vs_usual": ratio, "still_growing": not settled(v)})

    stats = channel["statistics"]
    return {
        "channel": {"id": channel["id"], "title": channel["snippet"]["title"],
                    "handle": channel["snippet"].get("customUrl") or config["channel_handle"],
                    "is_example": bool(config.get("channel_is_example")),
                    "subscribers": None if stats.get("hiddenSubscriberCount") else to_int(stats.get("subscriberCount")),
                    "total_views": to_int(stats.get("viewCount")), "video_count": to_int(stats.get("videoCount"))},
        "baseline": {"method": f"Median views of up to {config['baseline_videos']} recent videos at least "
                               f"{config['settled_after_days']} days old. Shorts are compared only with Shorts.",
                     "median_views": usual["video"], "sample_size": sizes["video"],
                     "shorts_median_views": usual["short"], "shorts_sample_size": sizes["short"]},
        "latest_videos": latest,
    }
