# YouTube collector

Writes `coverage.json` and `channel.json` from the YouTube Data API. Python 3.11+, no packages to install.

    python3 collect.py channel  --data path/to/data    # writes channel.json
    python3 collect.py coverage --data path/to/data    # reads x_stories.json, writes coverage.json
    python3 -m unittest                                # offline tests, run from this folder

`--data` defaults to `RADAR_DATA_DIR`. Run them as two pipeline steps, coverage after X, so a problem with one does not discard the other. Exit code 0: the file was written and the last line printed is a note for the refresh log (it says so if some stories could not be checked). Exit code 1: nothing was written and the reason is on stderr. Keep the previous `coverage.json` in the data folder between runs: it is the fallback when a search fails.

## Key
Sent as the header `X-Goog-Api-Key` to `www.googleapis.com`, never in a URL.
- Claude cloud environment: a network secret for that host and header. Nothing to set in the code.
- Anywhere else (such as GitHub Actions): set the secret as the environment variable `YOUTUBE_API_KEY`.

## Quota
YouTube allows 100 searches a day by default. A run makes at most 40 (`max_searches_per_run`), retries included, so two runs use at most 80. The hottest stories are searched first. Everything else costs a few units of a separate 10,000 a day.

## How the gap score works
- Search from 48 hours before the story was first seen on X (at most 14 days back). A second query runs only if the first finds fewer than 3 watched videos.
- Count only videos whose title and opening description match the query's own words. YouTube pads results with unrelated videos.
- A video counts in full from 500 views and in proportion below that, because YouTube fills with automated videos nobody watches. `video_count` still shows them all.
- Videos from the companies themselves (`official_channels` in config.json) are listed in `official_videos` and not counted: they are not creator coverage.
- `strength = half * (1 - e^(-watched videos/8)) + half * views/(views + 100,000)`
- `gap_score = heat * (1 - strength)`
- `gap_level` depends on YouTube alone: open below 0.25, narrow below 0.6, covered above. A quiet story can be "open" with a low score, so rank by `gap_score`.

## Extra fields
Channel: `channel_handle` in config.json sets the tracked channel. While it is someone else's, keep `channel_is_example` true, so the page says so.

Coverage: `checked_at`, `stale` (reused from a run under 36 hours old), `note` (what went wrong), `count_is_minimum` (show "30+"), `low_confidence` (the story had no `youtube_queries`), `on_my_channel`, `official_videos`, `strength`, `queries_used`, `searched_since`.
**If `video_count` is null the story could not be checked. Show "not checked", never a gap.**

Channel: `latest_videos` holds the newest 6 long videos and the newest 6 Shorts, newest first. Each has `format` ("video" or "short", by length, since the API has no Shorts flag) and `still_growing` (under 7 days old, so a `vs_usual` below 1.0 is not yet a verdict). Shorts are compared with `baseline.shorts_median_views`, long videos with `baseline.median_views`. With fewer than 5 settled videos of a format, the comparison is null.
