"""Small read-only YouTube Data API client (standard library only).

The key is sent as a header, never in a URL, so it cannot end up in logs.
  - YOUTUBE_API_KEY set: that value is used (for example a GitHub Actions secret).
  - not set: a placeholder is sent, which a cloud environment's network secret
    for the header X-Goog-Api-Key on www.googleapis.com replaces on the way out.
"""
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = "https://www.googleapis.com/youtube/v3/"


class ApiError(Exception):
    """A failed call. `fatal` means later calls would fail the same way."""

    def __init__(self, message, fatal=False):
        super().__init__(message)
        self.fatal = fatal


class BudgetReached(ApiError):
    pass


def http_get(url, headers, timeout=30):
    """Return (status, body bytes)."""
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def describe_error(status, body):
    try:
        error = json.loads(body)["error"]
        reason = (error.get("errors") or [{}])[0].get("reason", "")
        message = error.get("message", "")
    except (ValueError, KeyError, TypeError, AttributeError):
        reason = message = ""
    if reason in ("quotaExceeded", "dailyLimitExceeded") or status == 429:
        return ApiError("YouTube daily quota or rate limit reached", fatal=True)
    if "API key not valid" in message or status == 401:
        return ApiError("YouTube API key missing or not valid", fatal=True)
    if status == 403:
        return ApiError(f"YouTube refused access ({reason or 'forbidden'}); check the API key", fatal=True)
    return ApiError(f"YouTube returned HTTP {status} {reason}".strip())


class YouTube:
    def __init__(self, max_searches, fetch=http_get, sleep=time.sleep):
        self.max_searches = max_searches
        self.searches = 0      # every attempt counts, as it does for YouTube
        self.other_calls = 0
        self._fetch = fetch
        self._sleep = sleep
        self._key = os.environ.get("YOUTUBE_API_KEY") or "set-by-network-secret"

    def get(self, resource, **params):
        url = BASE + resource + "?" + urllib.parse.urlencode(params)
        headers = {"X-Goog-Api-Key": self._key, "Accept": "application/json"}
        error = None
        for attempt in range(3):
            if resource == "search":
                if self.searches >= self.max_searches:
                    raise error or BudgetReached("search budget for this run is used up")
                self.searches += 1
            else:
                self.other_calls += 1
            try:
                status, body = self._fetch(url, headers)
                if status == 200:
                    return json.loads(body)
                error = describe_error(status, body)
                if status < 500:
                    raise error
            except (OSError, ValueError) as e:
                error = ApiError(f"could not reach YouTube ({type(e).__name__})")
            if attempt < 2:
                self._sleep(2 ** attempt)
        raise error

    def videos(self, ids):
        """Look up videos, 50 per call. Returns {id: item}; removed videos are absent."""
        ids = list(dict.fromkeys(ids))
        found = {}
        for i in range(0, len(ids), 50):
            page = self.get("videos", part="snippet,statistics,contentDetails",
                            id=",".join(ids[i:i + 50]), maxResults=50)
            found.update({v["id"]: v for v in page.get("items", [])})
        return found
