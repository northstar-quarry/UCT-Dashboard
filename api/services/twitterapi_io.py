"""X posts, in TwitterAPI.io's shape.

⛔ TwitterAPI.io SHUT DOWN on 2026-12-19: every call answers HTTP 410. The vendor is now SocialData
(`api/services/socialdata.py`), which answers these same paths in this same shape. `vendor_get` is
the one door: a piece named in `SOCIALDATA_PIECES` goes to SocialData, any other still goes to the
dead vendor and fails exactly as it has since the shutdown (never a silent empty answer).

The notes below describe the old vendor.

Single endpoint we need: GET /twitter/get_user_last_tweets
Auth: x-api-key header (no OAuth).
Pricing: $0.15 per 1,000 tweets returned. since_id filtering minimizes spend.

All errors raise structured exceptions so callers can react differently:
  - 401 -> TwitterApiAuthError (kill polling until key fixed)
  - 402 -> TwitterApiPaymentRequired (back off all polling)
  - 429 -> TwitterApiRateLimited (exponential backoff)
  - 5xx / network -> TwitterApiTransientError (retry)
"""
from __future__ import annotations

import json
import logging
import os
import time
from email.utils import parsedate_to_datetime
from typing import Iterable, Optional

import requests

from api.services import socialdata

logger = logging.getLogger(__name__)

BASE_URL = os.environ.get("TWITTERAPI_IO_BASE_URL", "https://api.twitterapi.io")
TIMEOUT = int(os.environ.get("TWEET_POLL_TIMEOUT_SECONDS", "10"))


# Which features read SocialData. Each is switched on by its own deploy; SOCIALDATA_PIECES in the environment
# (a comma list, "all" or "none") overrides this set without one.
PIECES = ("tape", "search", "capture", "cleanup", "profile", "naaim", "wisdom")
LIVE_PIECES: frozenset = frozenset(PIECES)
_FOREGROUND = frozenset({"tape", "capture"})     # served up to the whole daily limit; the rest stop earlier
_CAPTURE_TIMEOUT_S = 20.0                        # a member is waiting on this one
WEB_DAILY_USD = 1.0                              # this service's share of the $3 a day the owner approved



class SharedBudget(socialdata.Budget):
    """One day's spend counted by several processes: web's leader and its jobs process both buy tweets (2026-12-23).
    The base class reads its file once a day, so each would keep its own total and write it over the other's. Here
    every look reads the file again, and an addition holds an OS lock across the read and the write."""

    def _roll(self, now: float) -> None:
        day, usd = self._day, self._usd
        self._day = ""                                       # never answer from memory alone
        super()._roll(now)
        if self._day == day:
            self._usd = max(self._usd, usd)                  # an unreadable file never lowers the day

    def note(self, items: int, now: float | None = None) -> float:
        if not self.path:
            return super().note(items, now)
        try:
            lock = open(f"{self.path}.lock", "a+")
        except OSError:
            return super().note(items, now)
        with lock:                                           # closing it releases the lock
            try:
                import fcntl
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
            except (ImportError, OSError):                   # a Windows dev box: the threading lock alone
                pass
            return super().note(items, now)


_data_dir = os.environ.get("DATA_DIR", "/data")
socialdata.BUDGET = SharedBudget(float(os.environ.get("SOCIALDATA_DAILY_USD") or WEB_DAILY_USD),
                                 os.path.join(_data_dir, "socialdata_spend.json") if os.path.isdir(_data_dir) else None)


def piece_live(piece: str) -> bool:
    """Does this feature read SocialData? Needs the key, and the piece switched on. Read per call."""
    if piece not in PIECES:
        raise ValueError(f"unknown tweet piece {piece!r}")
    if not socialdata.enabled():
        return False
    raw = os.environ.get("SOCIALDATA_PIECES")
    if raw is None:
        return piece in LIVE_PIECES
    chosen = {p.strip().lower() for p in raw.split(",")}
    return "all" in chosen or piece in chosen


def polling_enabled() -> bool:
    """Should the tweet poll jobs be registered? The old vendor's switch decides when it is set, SocialData's key when
    it is not."""
    flag = (os.environ.get("TWITTERAPI_IO_ENABLED") or "").strip().lower()
    return flag in ("1", "true", "yes") if flag else piece_live("tape")


def vendor_get(path: str, params: dict, piece: str, timeout: Optional[float] = None):
    """GET one vendor path for one feature. Returns a response with .status_code / .text / .json();
    raises an OSError (requests.RequestException is one) when the network fails."""
    if piece_live(piece):
        return socialdata.get(path, params, background=piece not in _FOREGROUND,
                              timeout=_CAPTURE_TIMEOUT_S if piece == "capture" else None)
    return requests.get(f"{BASE_URL}{path}", params=params, headers={"x-api-key": _api_key()},
                        timeout=TIMEOUT if timeout is None else timeout)


class TwitterApiError(Exception):
    """Base class for all TwitterAPI.io failures."""


class TwitterApiConfigError(TwitterApiError):
    """API key missing."""


class TwitterApiAuthError(TwitterApiError):
    """401 - key invalid or revoked."""


class TwitterApiPaymentRequired(TwitterApiError):
    """402 - out of credits."""


class TwitterApiRateLimited(TwitterApiError):
    """429 - slow down."""


class TwitterApiTransientError(TwitterApiError):
    """5xx or network - retry."""


def _api_key() -> str:
    key = os.environ.get("TWITTERAPI_IO_API_KEY")
    if not key:
        raise TwitterApiConfigError("TWITTERAPI_IO_API_KEY not set")
    return key


def _parse_created_at(value) -> int:
    """Parse the API's `createdAt` (Twitter-style 'Mon Jan 01 12:00:00 +0000 2026')
    or an ISO string, or a unix int. Returns unix seconds UTC, or 0 on failure
    so downstream filters (catalyst_at, time-window queries) can skip cleanly
    instead of poisoning the data with NOW."""
    if isinstance(value, int):
        return value
    if isinstance(value, str):
        try:
            return int(parsedate_to_datetime(value).timestamp())
        except (TypeError, ValueError):
            pass
        try:
            import datetime as _dt
            return int(_dt.datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp())
        except Exception:
            pass
    return 0


def _normalize_tweet(raw: dict, fallback_handle: str) -> dict:
    """Map TwitterAPI.io payload to our tweet_store shape."""
    author = raw.get("author") or raw.get("user") or {}
    handle = author.get("userName") or author.get("screen_name") or fallback_handle
    tweet_id = str(raw.get("id") or raw.get("id_str") or raw.get("tweetId"))
    text = raw.get("text") or raw.get("fullText") or raw.get("full_text") or ""
    url = raw.get("url") or f"https://twitter.com/{handle}/status/{tweet_id}"
    return {
        "id": tweet_id,
        "author_handle": handle,
        "author_name": author.get("name"),
        "author_followers": author.get("followers") or 0,
        "text": text,
        "created_at": _parse_created_at(raw.get("createdAt") or raw.get("created_at")),
        "url": url,
        "reply_count": raw.get("replyCount") or raw.get("reply_count") or 0,
        "like_count": raw.get("likeCount") or raw.get("favorite_count") or 0,
        "retweet_count": raw.get("retweetCount") or raw.get("retweet_count") or 0,
        "is_retweet": 1 if raw.get("isRetweet") or raw.get("retweeted") else 0,
        "raw_json": json.dumps(raw)[:8000],  # cap payload size
    }


def get_user_last_tweets(handle: str, since_id: Optional[str] = None) -> list[dict]:
    """Fetch newest tweets for a given handle. since_id is the most recent
    tweet id we've already seen - API returns only newer ones."""
    params: dict = {"userName": handle}
    if since_id:
        # TwitterAPI.io may use sinceId or since_id; we send both and let
        # the API ignore the wrong one. Smoke test confirms which works.
        params["sinceId"] = since_id
        params["since_id"] = since_id

    try:
        r = vendor_get("/twitter/user/last_tweets", params, "tape")
    except OSError as e:
        raise TwitterApiTransientError(f"network error: {e}") from e

    if r.status_code == 401:
        raise TwitterApiAuthError(f"auth failed: {r.text[:200]}")
    if r.status_code == 402:
        raise TwitterApiPaymentRequired(f"out of credits: {r.text[:200]}")
    if r.status_code == 429:
        raise TwitterApiRateLimited(f"rate limited: {r.text[:200]}")
    if r.status_code >= 500:
        raise TwitterApiTransientError(f"HTTP {r.status_code}: {r.text[:200]}")
    if r.status_code != 200:
        raise TwitterApiTransientError(f"HTTP {r.status_code}: {r.text[:200]}")

    body = r.json()
    raw_tweets = _extract_tweets(body)
    return [_normalize_tweet(t, fallback_handle=handle)
            for t in raw_tweets if isinstance(t, dict)]


_user_ids: dict[str, str] = {}


def get_own_page(handle: str) -> list[dict]:
    """The newest posts on an account's own page, replies left out. SocialData only. Search never lists some posts
    (2026-12-23: a @1ChartMaster chart, one of our own accounts' last 36); the page has them. Bills ~20 posts a call."""
    uid = _user_ids.get(handle.lower())
    if not uid:
        r = _checked("/twitter/user/info", {"userName": handle})
        uid = str((r.json().get("data") or {}).get("id") or "")
        if not uid.isdigit():
            raise TwitterApiTransientError(f"no user id for {handle}")
        _user_ids[handle.lower()] = uid
    raw = _extract_tweets(_checked("/twitter/user/timeline", {"userId": uid}).json())
    return [_normalize_tweet(t, fallback_handle=handle) for t in raw
            if isinstance(t, dict) and not t.get("isReply")
            and str((t.get("author") or {}).get("userName") or "").lower() == handle.lower()]


def _checked(path: str, params: dict):
    try:
        r = vendor_get(path, params, "tape")
    except OSError as e:
        raise TwitterApiTransientError(f"network error: {e}") from e
    if r.status_code == 200:
        return r
    kind = {401: TwitterApiAuthError, 402: TwitterApiPaymentRequired, 429: TwitterApiRateLimited}.get(
        r.status_code, TwitterApiTransientError)
    raise kind(f"HTTP {r.status_code}: {r.text[:200]}")


def _extract_tweets(body: dict) -> list:
    """Robustly extract the tweet list from the response body.

    TwitterAPI.io has wrapped its payload in a few different shapes across
    docs revisions and endpoints. Tested patterns:
      {"tweets": [...]}                            — flat
      {"data": [...]}                              — flat-aliased
      {"data": {"tweets": [...]}}                  — nested (current observed)
      {"status": "...", "data": {"tweets": [...]}} — nested + meta
    Anything else returns [] and logs so we can spot a new pattern.
    """
    if not isinstance(body, dict):
        logger.warning("[twitterapi_io] unexpected body type: %s", type(body).__name__)
        return []

    # Pattern 1: top-level tweets array
    t = body.get("tweets")
    if isinstance(t, list):
        return t

    # Pattern 2 / 3: data is dict containing tweets, or data is directly the list
    data = body.get("data")
    if isinstance(data, dict):
        nested = data.get("tweets")
        if isinstance(nested, list):
            return nested
    if isinstance(data, list):
        return data

    logger.warning("[twitterapi_io] could not find tweets list in response. "
                   "Top-level keys: %s", sorted(body.keys()))
    return []


def search_tweets(query: str, since_unix: Optional[int] = None,
                  query_type: str = "Latest", max_results: int = 20) -> list[dict]:
    """Search ALL of Twitter for a query string (e.g. '$AAPL' or '$AAPL OR \"Palantir\"').

    Used by the catalyst engine to broaden source coverage beyond the curated
    accounts. Same auth + error semantics as get_user_last_tweets.

    Args:
        query: search syntax. Can include cashtags, keywords, OR / AND, lang:en, etc.
        since_unix: optional — only return tweets after this unix timestamp.
                    Appended as " since_time:<ts>" to the query.
        query_type: "Latest" (recency-ordered) or "Top" (engagement-ordered).
        max_results: cap on returned items (page is 20 per spec; we return up to this).

    Returns: list of tweet dicts in the same _normalize_tweet shape as
             get_user_last_tweets so downstream code can treat them uniformly.
    """
    full_query = query
    if since_unix:
        full_query = f"{query} since_time:{int(since_unix)}"

    params = {"query": full_query, "queryType": query_type}

    try:
        r = vendor_get("/twitter/tweet/advanced_search", params, "search")
    except OSError as e:
        raise TwitterApiTransientError(f"network error: {e}") from e

    if r.status_code == 401:
        raise TwitterApiAuthError(f"auth failed: {r.text[:200]}")
    if r.status_code == 402:
        raise TwitterApiPaymentRequired(f"out of credits: {r.text[:200]}")
    if r.status_code == 429:
        raise TwitterApiRateLimited(f"rate limited: {r.text[:200]}")
    if r.status_code >= 500:
        raise TwitterApiTransientError(f"HTTP {r.status_code}: {r.text[:200]}")
    if r.status_code != 200:
        raise TwitterApiTransientError(f"HTTP {r.status_code}: {r.text[:200]}")

    body = r.json()
    raw_tweets = _extract_tweets(body)
    out: list[dict] = []
    for raw in raw_tweets[:max_results]:
        if not isinstance(raw, dict):
            continue
        out.append(_normalize_tweet(raw, fallback_handle="search"))
    return out


# --- Combined-roster incremental search (2026-11-07) -------------------------
#
# WHY THIS EXISTS. `get_user_last_tweets` sends sinceId/since_id, but
# /twitter/user/last_tweets IGNORES both: measured live 2026-11-07, a call with
# since_id = the newest id still returned all 20 tweets, so every poll of every
# account bills 20 tweets (300 credits) whether or not anything is new. That was
# ~88% of the account's spend. advanced_search DOES honor `since_id:` (same test:
# 0 tweets), bills only tweets returned, and takes many `from:` terms in one
# query, so one call covers the whole roster.
#
# PARITY with the timeline endpoint, measured the same day over 13 accounts:
#   - search includes REPLIES, the timeline does not -> `-filter:replies`
#   - search omits native RETWEETS unless asked       -> `include:nativeretweets`
#   - search returned every timeline tweet once both were applied, plus the
#     tweets a busy account posted beyond the timeline's 20-tweet window.

# X's search rejects very long queries; stay well under it and split the roster.
_SEARCH_QUERY_MAX_CHARS = int(os.environ.get("TWEET_SEARCH_QUERY_MAX_CHARS", "450"))
_SEARCH_SUFFIX = " -filter:replies include:nativeretweets"


def _raise_for_status(r) -> None:
    if r.status_code == 401:
        raise TwitterApiAuthError(f"auth failed: {r.text[:200]}")
    if r.status_code == 402:
        raise TwitterApiPaymentRequired(f"out of credits: {r.text[:200]}")
    if r.status_code == 429:
        raise TwitterApiRateLimited(f"rate limited: {r.text[:200]}")
    if r.status_code != 200:
        raise TwitterApiTransientError(f"HTTP {r.status_code}: {r.text[:200]}")


def build_roster_queries(handles: Iterable[str], since_id: Optional[str] = None,
                         since_unix: Optional[int] = None) -> list[str]:
    """Group handles into as few `(from:a OR from:b ...)` queries as fit the
    length cap. Exactly one of since_id / since_unix bounds the window."""
    if since_id:
        bound = f" since_id:{since_id}"
    elif since_unix:
        bound = f" since_time:{int(since_unix)}"
    else:
        raise ValueError("a roster search needs since_id or since_unix")
    fixed = len("()") + len(_SEARCH_SUFFIX) + len(bound)
    queries: list[str] = []
    group: list[str] = []
    for h in [str(h).strip().lstrip("@") for h in handles if h and str(h).strip()]:
        candidate = group + [h]
        body = " OR ".join(f"from:{x}" for x in candidate)
        if group and len(body) + fixed > _SEARCH_QUERY_MAX_CHARS:
            queries.append("(" + " OR ".join(f"from:{x}" for x in group) + ")" + _SEARCH_SUFFIX + bound)
            group = [h]
        else:
            group = candidate
    if group:
        queries.append("(" + " OR ".join(f"from:{x}" for x in group) + ")" + _SEARCH_SUFFIX + bound)
    return queries


def _tape_page(params: dict):
    """One page of the roster search. SocialData answers about one page in forty with "temporary problem, retry" and
    does not charge for it, so its server errors get two more tries before the whole search is given up."""
    for wait in ((2, 5, None) if piece_live("tape") else (None,)):
        try:
            r = vendor_get("/twitter/tweet/advanced_search", params, "tape")
            _raise_for_status(r)
            return r
        except OSError as e:
            failed = TwitterApiTransientError(f"network error: {e}")
        except TwitterApiTransientError as e:
            failed = e
        if wait is None:
            raise failed
        time.sleep(wait)


def search_roster_since(handles: Iterable[str], since_id: Optional[str] = None,
                        since_unix: Optional[int] = None,
                        max_pages: int = 10, until_unix: Optional[int] = None) -> tuple[list[dict], bool]:
    """Every tweet by any of `handles` newer than since_id (or since_unix),
    newest-first, normalized like get_user_last_tweets.

    Returns (tweets, complete). complete=False means a query still had more
    pages after `max_pages` -- the OLDEST tweets of that burst were not fetched,
    and the caller must log it. Raises the same TwitterApi* errors as every
    other call here; on any error nothing is returned, so a caller that only
    advances its cursor on success can never skip a window.
    """
    out: list[dict] = []
    seen: set[str] = set()
    complete = True
    for query in build_roster_queries(handles, since_id=since_id, since_unix=since_unix):
        query += f" until_time:{int(until_unix)}" if until_unix else ""
        cursor = None
        pages = 0
        while True:
            params = {"query": query, "queryType": "Latest"}
            if cursor:
                params["cursor"] = cursor
            r = _tape_page(params)
            body = r.json()
            pages += 1
            for raw in _extract_tweets(body):
                if not isinstance(raw, dict):
                    continue
                t = _normalize_tweet(raw, fallback_handle="")
                if t["id"] and t["id"] != "None" and t["id"] not in seen:
                    seen.add(t["id"])
                    out.append(t)
            cursor = body.get("next_cursor") if isinstance(body, dict) else None
            if not (isinstance(body, dict) and body.get("has_next_page") and cursor):
                break
            if pages >= max_pages:
                complete = False
                break
    out.sort(key=lambda t: (len(t["id"]), t["id"]), reverse=True)
    return out, complete


# PACKET-S CP4 (2026-09-22, RG-21 §1d): X's Developer Agreement requires
# removing a tweet within 24h of it being deleted, made protected, or its
# account suspended on X — the existing 7-day age sweep (tweet_cleanup.py)
# cannot satisfy that on its own. Batch size is conservative: TwitterAPI.io's
# own docs (docs.twitterapi.io/api-reference/endpoint/get_tweet_by_ids,
# checked 2026-09-22) do not publish a max ids-per-call for this endpoint.
_TWEETS_BY_IDS_BATCH = 100


def find_deleted_tweet_ids(tweet_ids: Iterable[str]) -> set[str]:
    """Batch-check tweet ids against TwitterAPI.io's tweet-lookup endpoint
    and return the subset that no longer resolves — deleted, made protected,
    or the author's account suspended.

    Endpoint confirmed against TwitterAPI.io's own docs (checked 2026-09-22):
    GET /twitter/tweets?tweet_ids=<comma-separated ids>, x-api-key header,
    same auth as every other call in this module. It responds
    {"tweets": [...], "status": ..., "message": ...} and simply OMITS an id
    from `tweets` when that tweet can no longer be returned — there is no
    separate "deleted" boolean, so "requested but not returned" IS the
    signal. `_extract_tweets` already handles this exact top-level-array
    shape (its "Pattern 1"), so no new response-shape handling was needed.

    Same defensive per-status-code error handling and the same TwitterApi*
    exception classes as every other function here — no new exception
    taxonomy. Never raises for an id that is simply gone; only for a
    transport/auth/quota failure that means the whole check could not run.
    """
    ids = [str(i) for i in tweet_ids if i]
    if not ids:
        return set()

    still_resolves: set[str] = set()
    for start in range(0, len(ids), _TWEETS_BY_IDS_BATCH):
        batch = ids[start:start + _TWEETS_BY_IDS_BATCH]
        for t in _request_tweets_by_ids(batch, "cleanup"):
            tid = str(t.get("id") or t.get("id_str") or t.get("tweetId") or "")
            if tid:
                still_resolves.add(tid)

    missing = set(ids) - still_resolves
    if not missing or not piece_live("cleanup"):
        return missing
    # SocialData documents nothing about an id it leaves out, and a wrong "gone" deletes a member-visible
    # post for good. So: something in this pass must have loaded, and each missing id must get its own 404.
    if not still_resolves:
        raise TwitterApiTransientError(f"none of {len(ids)} recent posts loaded; not treated as deletions")
    return {i for i in sorted(missing) if socialdata.is_gone(i) is True}


def _request_tweets_by_ids(batch: list[str], piece: str) -> list[dict]:
    """ONE call to GET /twitter/tweets for `batch` (already within the per-call
    size) and the raw tweet dicts it returned. The single request helper behind
    `find_deleted_tweet_ids` and `get_tweets_by_ids`: the same per-status error
    handling and the same TwitterApi* classes for both."""
    try:
        r = vendor_get("/twitter/tweets", {"tweet_ids": ",".join(batch)}, piece)
    except OSError as e:
        raise TwitterApiTransientError(f"network error: {e}") from e

    if r.status_code == 401:
        raise TwitterApiAuthError(f"auth failed: {r.text[:200]}")
    if r.status_code == 402:
        raise TwitterApiPaymentRequired(f"out of credits: {r.text[:200]}")
    if r.status_code == 429:
        raise TwitterApiRateLimited(f"rate limited: {r.text[:200]}")
    if r.status_code >= 500:
        raise TwitterApiTransientError(f"HTTP {r.status_code}: {r.text[:200]}")
    if r.status_code != 200:
        raise TwitterApiTransientError(f"HTTP {r.status_code}: {r.text[:200]}")

    try:
        payload = r.json()
    except ValueError as e:
        raise TwitterApiTransientError(f"non-JSON 200 body: {r.text[:200]}") from e
    # A 200 can carry a failure in its body. It holds no tweets, and for `find_deleted_tweet_ids`
    # a missing tweet means a deleted one, so it must never read as an answer.
    if isinstance(payload, dict) and "status" in payload:
        if str(payload["status"]).strip().lower() not in ("success", "ok"):
            raise TwitterApiTransientError(f"200 with a failure status: {r.text[:200]}")
    return [t for t in _extract_tweets(payload) if isinstance(t, dict)]


def get_tweets_by_ids(tweet_ids: Iterable[str]) -> list[dict]:
    """Fetch tweets by numeric id and return them normalized (`_normalize_tweet`,
    the `tweet_store` row shape). An id the vendor cannot return (deleted,
    protected, suspended author) is simply absent from the result. Raises the
    TwitterApi* classes for a transport/auth/quota failure."""
    ids = [str(i) for i in tweet_ids if i]
    out: list[dict] = []
    for start in range(0, len(ids), _TWEETS_BY_IDS_BATCH):
        for raw in _request_tweets_by_ids(ids[start:start + _TWEETS_BY_IDS_BATCH], "capture"):
            if not (raw.get("id") or raw.get("id_str") or raw.get("tweetId")):
                continue
            out.append(_normalize_tweet(raw, fallback_handle=""))
    return out


def _hi_res_avatar(url: str) -> str:
    """Twitter avatar URLs carry a size suffix (_normal/_bigger/_mini, 48px).
    Swap to _400x400 for a crisp card avatar; leave non-matching URLs alone."""
    if not url:
        return url
    for sz in ("_normal", "_bigger", "_mini", "_200x200", "_reasonably_small"):
        if sz in url:
            return url.replace(sz, "_400x400")
    return url


def get_user_profile_image(handle: str) -> Optional[str]:
    """Return the high-res profile-image URL for an X handle, or None if not
    available. Best-effort: raises the usual structured errors on auth/credit
    problems so the caller can stop, but returns None on a soft miss."""
    handle = (handle or "").lstrip("@").strip()
    if not handle:
        return None
    try:
        r = vendor_get("/twitter/user/info", {"userName": handle}, "profile")
    except OSError as e:
        raise TwitterApiTransientError(f"network error: {e}") from e
    if r.status_code == 401:
        raise TwitterApiAuthError(f"auth failed: {r.text[:200]}")
    if r.status_code == 402:
        raise TwitterApiPaymentRequired(f"out of credits: {r.text[:200]}")
    if r.status_code == 429:
        raise TwitterApiRateLimited(f"rate limited: {r.text[:200]}")
    if r.status_code >= 500:
        raise TwitterApiTransientError(f"HTTP {r.status_code}: {r.text[:200]}")
    if r.status_code != 200:
        return None
    try:
        body = r.json()
    except ValueError:
        return None
    # The user object may be at the top level or nested under data/user.
    user = body.get("data") or body.get("user") or body
    if isinstance(user, dict) and isinstance(user.get("data"), dict):
        user = user["data"]
    for field in ("profilePicture", "profile_image_url_https",
                  "profile_image_url", "avatar"):
        url = user.get(field) if isinstance(user, dict) else None
        if url:
            return _hi_res_avatar(url)
    return None
