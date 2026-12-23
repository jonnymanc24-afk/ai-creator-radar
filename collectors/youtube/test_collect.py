"""Offline tests. All data here is made up. Run: python -m unittest"""
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from collect import HERE, REFRESH, Failed
from common import iso, read_json
from coverage import coverage_strength, gap
from channel import seconds
from matching import is_about
from youtube_api import YouTube

NOW = datetime(2026, 12, 23, 12, tzinfo=timezone.utc)
CONFIG = read_json(HERE / "config.json")


def video(vid, title, views, hours_old, duration="PT10M", channel="UCother", **stats):
    return {"id": vid, "contentDetails": {"duration": duration},
            "snippet": {"title": title, "description": "", "channelTitle": channel, "channelId": channel,
                        "publishedAt": iso(NOW - timedelta(hours=hours_old)), "liveBroadcastContent": "none"},
            "statistics": {"viewCount": str(views), "likeCount": "5", "commentCount": "1", **stats}}


def error(status, reason, message=""):
    return status, json.dumps({"error": {"message": message, "errors": [{"reason": reason}]}}).encode()


class FakeYouTube:
    """Answers like the API. `results` maps a search query to videos or an error."""

    def __init__(self, results=None, uploads=()):
        self.results, self.uploads, self.urls, self.headers = results or {}, list(uploads), [], []
        self.all = {v["id"]: v for v in self.uploads}
        for r in self.results.values():
            if isinstance(r, list):
                self.all.update({v["id"]: v for v in r})

    def __call__(self, url, headers, timeout=30):
        self.urls.append(url)
        self.headers.append(headers)
        kind, q = urlparse(url).path.rsplit("/", 1)[1], {k: v[0] for k, v in parse_qs(urlparse(url).query).items()}
        if kind == "channels":
            items = [{"id": "UCme", "snippet": {"title": "Sample", "customUrl": "@sample"},
                      "statistics": {"viewCount": "900", "subscriberCount": "10", "videoCount": "3",
                                     "hiddenSubscriberCount": False},
                      "contentDetails": {"relatedPlaylists": {"uploads": "UUme"}}}]
        elif kind == "playlistItems":
            items = [{"contentDetails": {"videoId": v["id"]}} for v in self.uploads]
        elif kind == "videos":
            items = [self.all[i] for i in q["id"].split(",") if i in self.all]
        else:
            found = self.results.get(q["q"], [])
            if isinstance(found, tuple):
                return found
            if isinstance(found, Exception):
                raise found
            items = [{"id": {"videoId": v["id"]}} for v in found]
        return 200, json.dumps({"items": items}).encode()


def story(sid, heat, *queries, title="Some headline"):
    return {"id": sid, "title": title, "heat": heat, "first_seen_at": iso(NOW - timedelta(hours=10)),
            "youtube_queries": list(queries)}


class RunTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.data = Path(temp.name)

    def go(self, fake, stories, now=NOW, **config):
        (self.data / "x_stories.json").write_text(json.dumps({"stories": stories}))
        config = {**CONFIG, **config}
        self.yt = YouTube(config["max_searches_per_run"], fetch=fake, sleep=lambda s: None)
        note = REFRESH["coverage"](self.data, self.yt, now, config)
        path = self.data / "coverage.json"
        return note, {s["story_id"]: s for s in read_json(path)["stories"]} if path.exists() else {}

    def test_gap_ranks_uncovered_story_first_and_ignores_unrelated_videos(self):
        fake = FakeYouTube({
            "claude code voice mode": [video("a", "Claude Code tips for beginners", 900000, 5)],
            "sora 3": [video(f"s{i}", "Sora 3 is here", 90000, 5) for i in range(20)]})
        _, got = self.go(fake, [story("sora", 90, "sora 3"), story("voice", 80, "claude code voice mode")])
        self.assertEqual((got["voice"]["video_count"], got["voice"]["gap_score"], got["voice"]["gap_level"]), (0, 80, "open"))
        self.assertEqual((got["sora"]["video_count"], got["sora"]["gap_level"]), (20, "covered"))
        self.assertEqual(list(got), ["voice", "sora"])

    def test_company_announcement_is_not_creator_coverage(self):
        fake = FakeYouTube({"kimi k3": [video("o", "Kimi K3", 900000, 2, channel="OpenAI")]})
        _, got = self.go(fake, [story("k", 50, "kimi k3")])
        self.assertEqual((got["k"]["video_count"], got["k"]["gap_score"]), (0, 50))
        self.assertEqual(len(got["k"]["official_videos"]), 1)

    def test_second_query_only_when_first_finds_little(self):
        many = [video(f"m{i}", "Kimi K3 tested", 900, 2) for i in range(3)]
        self.go(FakeYouTube({"kimi k3": many}), [story("k", 50, "kimi k3", "moonshot kimi")])
        self.assertEqual(self.yt.searches, 1)
        _, got = self.go(FakeYouTube({"kimi k3": many[:1], "moonshot kimi": many[:2]}),
                         [story("k", 50, "kimi k3", "moonshot kimi")])
        self.assertEqual((self.yt.searches, got["k"]["video_count"]), (2, 2))

    def test_failed_search_is_unknown_not_a_gap(self):
        fake = FakeYouTube({"bad one": error(400, "invalid"), "good one": []})
        note, got = self.go(fake, [story("bad", 99, "bad one"), story("good", 50, "good one")])
        self.assertIn("1 of 2 stories checked", note)
        self.assertIsNone(got["bad"]["video_count"])
        self.assertIsNone(got["bad"]["gap_score"])
        self.assertEqual(got["good"]["gap_score"], 50)

    def test_quota_error_stops_searching_and_reuses_recent_answer(self):
        self.go(FakeYouTube({"kimi k3": [video("k1", "Kimi K3", 10, 2)]}), [story("k", 50, "kimi k3")])
        fake = FakeYouTube({"kimi k3": error(403, "quotaExceeded"), "x1": []})
        later = NOW + timedelta(hours=12)
        note, got = self.go(fake, [story("x", 90, "x1"), story("k", 50, "kimi k3"), story("z", 10, "z9")], now=later)
        self.assertEqual((got["k"]["video_count"], got["k"]["stale"]), (1, True))
        self.assertIsNone(got["z"]["video_count"])
        self.assertEqual(self.yt.searches, 2)
        self.assertIn("quota", note)

    def test_total_failure_keeps_last_good_file(self):
        self.go(FakeYouTube({"kimi k3": []}), [story("k", 50, "kimi k3")])
        before = (self.data / "coverage.json").read_text()
        with self.assertRaisesRegex(Failed, "key"):
            self.go(FakeYouTube({"kimi k3": error(400, "badRequest", "API key not valid.")}),
                    [story("k", 50, "kimi k3")], now=NOW + timedelta(hours=12))
        self.assertEqual((self.data / "coverage.json").read_text(), before)

    def test_budget_counts_retries(self):
        fake = FakeYouTube({"q1 aaa": TimeoutError(), "q2 bbb": []})
        self.go(fake, [story("a", 9, "q1 aaa"), story("b", 8, "q2 bbb"), story("c", 7, "q3 ccc")],
                max_searches_per_run=4)
        self.assertEqual(self.yt.searches, 4)

    def test_sample_stories_are_refused(self):
        (self.data / "x_stories.json").write_text('{"sample": true, "stories": []}')
        with self.assertRaisesRegex(Failed, "sample"):
            REFRESH["coverage"](self.data, YouTube(5, fetch=FakeYouTube()), NOW, CONFIG)
        self.assertFalse((self.data / "coverage.json").exists())

    def test_channel_compares_like_with_like(self):
        ups = [video("new", "New", 500, 24), video("short", "Short", 3000, 30, "PT45S")]
        ups += [video(f"v{i}", "Old", 1000 + i, 24 * (20 + i)) for i in range(5)]
        ups += [video(f"s{i}", "Old short", 6000, 24 * (30 + i), "PT30S") for i in range(5)]
        ups[2]["statistics"].pop("likeCount")
        REFRESH["channel"](self.data, YouTube(5, fetch=FakeYouTube(uploads=ups)), NOW, CONFIG)
        got = read_json(self.data / "channel.json")
        self.assertEqual((got["baseline"]["median_views"], got["baseline"]["shorts_median_views"]), (1002, 6000))
        new, short, old = got["latest_videos"][:3]
        self.assertEqual((new["vs_usual"], new["still_growing"]), (0.5, True))
        self.assertEqual((short["vs_usual"], short["format"]), (0.5, "short"))
        self.assertEqual((old["likes"], old["still_growing"]), (None, False))

    def test_key_is_never_in_a_url(self):
        fake = FakeYouTube()
        self.go(fake, [story("k", 50, "kimi k3")])
        self.assertTrue(all("key=" not in u for u in fake.urls))
        self.assertTrue(all("X-Goog-Api-Key" in h for h in fake.headers))


class UnitTest(unittest.TestCase):
    def test_matching(self):
        yes = [("claude opus 5.6", "Claude Opus 5.6 First Look"), ("gpt-6 release", "GPT6 changes everything"),
               ("claude code skills", "My favourite Claude Code skill"), ("sora | veo 4", "Veo 4 tested"),
               ("claude code voice mode", "Claude Code's Voice Mode is wild")]
        no = [("claude opus 5.6", "Claude Opus 5.5 review"), ("claude code voice mode", "Plan mode in Claude Code"),
              ("gemini 4", "Best AI news this week"),
              ("claude code to antigravity", "Claude Opus is insane"), ("gpt-6.3 sol", "Opus 5.6 vs GPT-6.3 Astra"),
              ("gpt-6.3 luna", "Los misterios de la luna")]
        for q, t in yes:
            self.assertTrue(is_about(q, t, ""), (q, t))
        for q, t in no:
            self.assertFalse(is_about(q, t, ""), (q, t))

    def test_gap_and_duration(self):
        self.assertEqual(gap(70, coverage_strength([])), (70, "open"))
        self.assertEqual(gap(None, 0), (None, "open"))
        self.assertEqual(gap(80, coverage_strength([15] * 40))[1], "open")       # many, but nobody watches
        self.assertEqual(gap(80, coverage_strength([20000] * 10))[1], "covered")
        self.assertEqual((seconds("PT1H2M3S"), seconds("P0D"), seconds("PT45S")), (3723, 0, 45))


if __name__ == "__main__":
    unittest.main()
