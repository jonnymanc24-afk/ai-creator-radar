"""Refresh one data file from YouTube.

    python3 collect.py channel  --data path/to/data     writes channel.json
    python3 collect.py coverage --data path/to/data     reads x_stories.json, writes coverage.json

--data defaults to the RADAR_DATA_DIR environment variable. On failure nothing is
written, the reason goes to stderr and the exit code is 1. Otherwise the last line
printed is a short note for the refresh log, which says so if some stories failed.
"""
import argparse
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

import channel
import coverage
from common import iso, read_json, write_json
from youtube_api import ApiError, YouTube

HERE = Path(__file__).resolve().parent


class Failed(Exception):
    pass


def refresh_channel(data, yt, now, config):
    result = channel.collect(channel.find_channel(yt, config["channel_handle"]), yt, now, config)
    write_json(data / "channel.json", {"generated_at": iso(now), **result})
    return f"{len(result['latest_videos'])} latest videos compared"


def refresh_coverage(data, yt, now, config):
    try:
        source = read_json(data / "x_stories.json")
        stories = source["stories"]
    except (OSError, ValueError, KeyError):
        raise Failed("x_stories.json is missing or unreadable") from None
    if source.get("sample"):
        raise Failed("x_stories.json is sample data")
    try:
        previous = read_json(data / "coverage.json")
    except (OSError, ValueError):
        previous = None
    try:
        my_id = channel.find_channel(yt, config["channel_handle"])["id"]
    except ApiError:
        my_id = None        # only used to mark stories already on the channel
    entries, problems = coverage.collect(stories, yt, now, config, previous, my_id)
    fresh = sum(e["checked_at"] == iso(now) for e in entries)
    if stories and not fresh:
        raise Failed("; ".join(problems))
    write_json(data / "coverage.json", {"generated_at": iso(now), "stories": entries})
    return "; ".join([f"{fresh} of {len(entries)} stories checked with {yt.searches} searches", *problems])


REFRESH = {"channel": refresh_channel, "coverage": refresh_coverage}


def main():
    parser = argparse.ArgumentParser(description="Refresh one data file from YouTube")
    parser.add_argument("what", choices=REFRESH)
    parser.add_argument("--data", type=Path, default=os.environ.get("RADAR_DATA_DIR"))
    args = parser.parse_args()
    if not args.data:
        parser.error("give --data or set RADAR_DATA_DIR")
    config = read_json(HERE / "config.json")
    yt = YouTube(config["max_searches_per_run"])
    try:
        print(REFRESH[args.what](Path(args.data), yt, datetime.now(timezone.utc), config))
    except (ApiError, Failed) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
