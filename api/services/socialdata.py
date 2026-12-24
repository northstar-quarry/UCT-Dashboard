"""SocialData (api.socialdata.tools) answering in TwitterAPI.io's shape.

TwitterAPI.io shut down on 2026-12-19 (HTTP 410 on every call). Our code reads four of its GET routes; `get()` takes
the same path and params, asks SocialData, and returns the same JSON shape, so a caller changes its transport and
nothing else:

    /twitter/tweet/advanced_search  -> GET  /twitter/search
    /twitter/user/last_tweets       -> GET  /twitter/search  (from:<user>, no replies, native retweets included)
    /twitter/tweets                 -> POST /twitter/tweets-by-ids
    /twitter/user/info              -> GET  /twitter/user/<name>

SAME FILE IN FOUR REPOS (uct-dashboard, tx-recap, uct-intelligence, morning-wire). Edit all four together; VERSION
below is what each repo's test pins. Standard library only: tx-recap has no `requests`.

MONEY. $0.0002 a tweet; an empty answer is free three times a minute, then $0.0002. `Budget` counts it per ET day,
in a file when it is given one (a restart must not reset the day). Background calls stop at BACKGROUND_SHARE of the
day's limit and headline calls at all of it. A refusal is a 402 whose body says `daily_cap`, never a silent [].

The API key rides only in a request header: it is never logged, and never part of an error or a returned body.
"""
from __future__ import annotations

import http.client
import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import deque
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

VERSION = "2026-12-23.1"
KEY_ENV = "SOCIALDATA_API_KEY"
OFF_ENV = "SOCIALDATA_OFF"                    # "1" switches this service's tweets off without a deploy
BASE_ENV = "SOCIALDATA_BASE_URL"
BASE = "https://api.socialdata.tools"
TIMEOUT_S = 35.0                              # their policy: 2-3 s typical, up to 30 s in rare cases
USD_PER_ITEM = 0.0002
FREE_EMPTY_PER_MIN = 3
BACKGROUND_SHARE = 0.7
IDS_PER_CALL = 100
try:
    _ET = ZoneInfo("America/New_York")
except Exception:                      # Windows Python without tzdata: the spend day may turn over an hour off
    _ET = timezone(timedelta(hours=-5))


def key() -> str:
    return (os.environ.get(KEY_ENV) or "").strip()


def enabled() -> bool:
    """A key is set and this service is not switched off."""
    return bool(key()) and (os.environ.get(OFF_ENV) or "").strip().lower() not in ("1", "true", "yes", "on")


class Response:
    """The part of requests.Response our callers read."""

    def __init__(self, status_code: int, body=None, text: str | None = None):
        self.status_code = status_code
        self._body = body
        self.text = text if text is not None else json.dumps(body)

    def json(self):
        if self._body is None:
            raise ValueError("no JSON body")
        return self._body


class Budget:
    """Dollars spent in the current ET day, against a daily limit."""

    def __init__(self, limit_usd: float, path: str | None = None):
        self.limit, self.path = float(limit_usd), path
        self._lock = threading.Lock()
        self._empties: deque[float] = deque()
        self._day, self._usd = "", 0.0

    @staticmethod
    def _today(now: float) -> str:
        return datetime.fromtimestamp(now, _ET).strftime("%Y-%m-%d")

    def _roll(self, now: float) -> None:
        day = self._today(now)
        if day == self._day:
            return
        self._day, self._usd = day, 0.0
        if self.path:
            try:
                with open(self.path, encoding="utf-8") as f:
                    saved = json.load(f)
                if saved.get("day") == day:
                    self._usd = float(saved.get("usd") or 0.0)
            except (OSError, ValueError, AttributeError, TypeError):
                pass

    def spent(self, now: float | None = None) -> float:
        with self._lock:
            self._roll(time.time() if now is None else now)
            return self._usd

    def allows(self, background: bool, now: float | None = None) -> bool:
        return self.spent(now) < self.limit * (BACKGROUND_SHARE if background else 1.0)

    def note(self, items: int, now: float | None = None) -> float:
        """One answered call that returned `items`. Returns what it cost."""
        now = time.time() if now is None else now
        with self._lock:
            self._roll(now)
            cost = max(0, int(items)) * USD_PER_ITEM
            if not items:
                while self._empties and now - self._empties[0] >= 60:
                    self._empties.popleft()
                self._empties.append(now)
                cost = USD_PER_ITEM if len(self._empties) > FREE_EMPTY_PER_MIN else 0.0
            self._usd += cost
            if cost and self.path:
                try:
                    tmp = f"{self.path}.{os.getpid()}.{threading.get_ident()}.tmp"
                    with open(tmp, "w", encoding="utf-8") as f:
                        json.dump({"day": self._day, "usd": round(self._usd, 6)}, f)
                    os.replace(tmp, self.path)
                except OSError as e:
                    print(f"socialdata: spend file not written: {e!r}", flush=True)
            return cost


#: One per process. A host sets its own share of the day's $3 and a file on its volume (see `configure`).
BUDGET = Budget(float(os.environ.get("SOCIALDATA_DAILY_USD") or 1.0))


def configure(limit_usd: float, path: str | None = None) -> None:
    global BUDGET
    BUDGET = Budget(float(os.environ.get("SOCIALDATA_DAILY_USD") or limit_usd), path)


# ---------------------------------------------------------------- shapes

def _created(value) -> str:
    """'2026-12-21T14:30:05.000000Z' -> TwitterAPI.io's 'Mon Dec 21 14:30:05 +0000 2026'. '' when unreadable."""
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return ""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%a %b %d %H:%M:%S +0000 %Y")


def tweet_id(t: dict) -> str:
    return str(t.get("id_str") or t.get("id") or "")


def _media(t: dict) -> list[dict]:
    for field in ("extended_entities", "entities"):
        found = (t.get(field) or {}).get("media")
        if found:
            return [{k: m.get(k) for k in ("media_url_https", "type", "expanded_url") if m.get(k)}
                    for m in found if isinstance(m, dict)]
    return []


def user(u: dict | None) -> dict:
    u = u or {}
    return {"userName": u.get("screen_name") or "", "name": u.get("name") or "",
            "id": str(u.get("id_str") or u.get("id") or ""), "profilePicture": u.get("profile_image_url_https") or "",
            "followers": u.get("followers_count") or 0}


def tweet(t: dict, nested: bool = True) -> dict:
    """One SocialData tweet as a TwitterAPI.io tweet. A native retweet's own text is cut short by X, so it is rebuilt
    from the original."""
    tid, author = tweet_id(t), user(t.get("user"))
    text = t.get("full_text") or t.get("text") or ""
    original = t.get("retweeted_status") if isinstance(t.get("retweeted_status"), dict) else None
    if original:
        text = f"RT @{user(original.get('user'))['userName']}: {original.get('full_text') or original.get('text') or ''}"
    out = {
        "id": tid, "url": f"https://x.com/{author['userName'] or 'i'}/status/{tid}", "text": text,
        "createdAt": _created(t.get("tweet_created_at")), "author": author,
        "extendedEntities": {"media": _media(t) or (_media(original) if original else [])},
        "replyCount": t.get("reply_count") or 0, "likeCount": t.get("favorite_count") or 0,
        "retweetCount": t.get("retweet_count") or 0, "quoteCount": t.get("quote_count") or 0,
        "viewCount": t.get("views_count") or 0, "lang": t.get("lang") or "",
        "isReply": bool(t.get("in_reply_to_status_id_str") or t.get("in_reply_to_status_id")),
        "isRetweet": bool(original),
    }
    if nested:
        quoted = t.get("quoted_status") if isinstance(t.get("quoted_status"), dict) else None
        out["retweeted_tweet"] = tweet(original, nested=False) if original else None
        out["quoted_tweet"] = tweet(quoted, nested=False) if quoted else None
    return out


# ---------------------------------------------------------------- transport

def _call(method: str, path: str, params: dict | None, body, timeout: float) -> Response:
    """One HTTP call. An HTTP error is a Response; a network failure raises ConnectionError (an OSError)."""
    url = (os.environ.get(BASE_ENV) or BASE).rstrip("/") + path
    if params:
        url += "?" + urllib.parse.urlencode(params)
    headers = {"Authorization": f"Bearer {key()}", "Accept": "application/json", "User-Agent": "uct-tweets/1"}
    data = None
    if body is not None:
        data, headers["Content-Type"] = json.dumps(body).encode(), "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            status, raw = r.status, r.read()
    except urllib.error.HTTPError as e:
        try:
            detail = e.read().decode("utf-8", "replace")[:300]
        except Exception:
            detail = ""
        return Response(e.code, None, detail)
    except (OSError, http.client.HTTPException) as e:
        raise ConnectionError(f"socialdata: {type(e).__name__}") from None
    try:
        return Response(status, json.loads(raw))
    except ValueError:
        return Response(502, None, "socialdata answered with something that is not JSON")


def _search(query: str, kind: str, cursor: str | None, timeout: float) -> Response:
    params = {"query": query, "type": "Top" if str(kind).lower() == "top" else "Latest"}
    if cursor:
        params["cursor"] = cursor
    r = _call("GET", "/twitter/search", params, None, timeout)
    if r.status_code != 200:
        return r
    body = r.json()
    raw = body.get("tweets") if isinstance(body, dict) else None
    if not isinstance(raw, list):
        # never []: an empty list would read as "nothing new"
        return Response(502, None, "socialdata search answered without a tweets list")
    raw = [t for t in raw if isinstance(t, dict) and tweet_id(t)]
    BUDGET.note(len(raw))
    nxt = body.get("next_cursor") or ""
    return Response(200, {"tweets": [tweet(t) for t in raw], "has_next_page": bool(raw and nxt), "next_cursor": nxt,
                          "status": "success"})


def _by_ids(ids: list[str], timeout: float) -> Response:
    if not ids or len(ids) > IDS_PER_CALL or not all(i.isdigit() for i in ids):
        return Response(422, None, f"1 to {IDS_PER_CALL} numeric tweet ids per call")
    r = _call("POST", "/twitter/tweets-by-ids", None, {"ids": [int(i) for i in ids]}, timeout)
    if r.status_code != 200:
        return r
    body = r.json()
    raw = body.get("tweets") if isinstance(body, dict) else body
    if not isinstance(raw, list):
        return Response(502, None, "socialdata lookup answered without a tweets list")
    raw = [t for t in raw if isinstance(t, dict) and tweet_id(t)]
    BUDGET.note(len(raw))
    return Response(200, {"tweets": [tweet(t) for t in raw], "status": "success"})


def _name(params: dict) -> str:
    return str(params.get("userName") or "").strip().lstrip("@")


def get(path: str, params: dict | None = None, *, timeout: float | None = None, background: bool = False) -> Response:
    """TwitterAPI.io's GET `path` with `params`, answered by SocialData."""
    params, timeout = dict(params or {}), TIMEOUT_S if timeout is None else timeout
    if not key():
        return Response(401, None, f"{KEY_ENV} is not set")
    if not BUDGET.allows(background):
        return Response(402, None, f"daily_cap: our own limit of ${BUDGET.limit:.2f} a day is reached")
    if path == "/twitter/tweet/advanced_search":
        return _search(str(params.get("query") or ""), params.get("queryType") or "Latest", params.get("cursor"), timeout)
    if path == "/twitter/user/last_tweets":
        query = f"from:{_name(params)} -filter:replies include:nativeretweets"
        since = params.get("since_id") or params.get("sinceId")
        return _search(query + (f" since_id:{since}" if since else ""), "Latest", params.get("cursor"), timeout)
    if path == "/twitter/tweets":
        return _by_ids([i.strip() for i in str(params.get("tweet_ids") or "").split(",") if i.strip()], timeout)
    if path == "/twitter/user/timeline":                   # ours, not TwitterAPI.io's: the account's own page, by user id
        uid = str(params.get("userId") or "")
        if not uid.isdigit():
            return Response(422, None, "a numeric userId")
        r = _call("GET", f"/twitter/user/{uid}/tweets", None, None, timeout)
        if r.status_code != 200:
            return r
        body = r.json()
        raw = body.get("tweets") if isinstance(body, dict) else None
        if not isinstance(raw, list):
            return Response(502, None, "socialdata timeline answered without a tweets list")
        raw = [t for t in raw if isinstance(t, dict) and tweet_id(t)]
        BUDGET.note(len(raw))
        return Response(200, {"tweets": [tweet(t) for t in raw], "status": "success"})
    if path == "/twitter/user/info":
        r = _call("GET", "/twitter/user/" + urllib.parse.quote(_name(params), safe=""), None, None, timeout)
        if r.status_code != 200:
            return r
        BUDGET.note(1)
        return Response(200, {"data": user(r.json()), "status": "success"})
    return Response(404, None, f"no SocialData route for {path}")


def is_gone(tid: str, timeout: float | None = None) -> bool | None:
    """Does this one tweet still exist? True only on SocialData's own 404 for it, False when it loads, None when the
    answer proves nothing (an outage, a cap, a bad key). Deleting saved tweets rests on this."""
    if not str(tid).isdigit() or not key() or not BUDGET.allows(True):
        return None
    try:
        r = _call("GET", f"/twitter/tweets/{tid}", None, None, TIMEOUT_S if timeout is None else timeout)
    except OSError:
        return None
    if r.status_code == 404:
        return True
    if r.status_code != 200:
        return None
    BUDGET.note(1)
    body = r.json()
    return False if isinstance(body, dict) and tweet_id(body) == str(tid) else None


def balance() -> float | None:
    """Dollars left on the SocialData account, or None when it cannot be read. Never raises."""
    if not key():
        return None
    try:
        r = _call("GET", "/user/balance", None, None, 15.0)
        return float(r.json()["balance_usd"]) if r.status_code == 200 else None
    except (OSError, ValueError, KeyError, TypeError):
        return None


def load_env_key(*env_files: str) -> bool:
    """For jobs on the owner's PC: take the key from the first .env that has one, unless it is already set."""
    for path in env_files:
        if key():
            break
        try:
            with open(path, encoding="utf-8", errors="replace") as f:
                for line in f:
                    name, sep, value = line.strip().partition("=")
                    if sep and name.strip() == KEY_ENV and value.strip().strip("\"'"):
                        os.environ[KEY_ENV] = value.strip().strip("\"'")
        except OSError:
            continue
    return enabled()


def describe(r: Response) -> str:
    """Why a call failed, for an alert the owner reads."""
    if r.status_code == 402 and "daily_cap" in (r.text or ""):
        return f"our own ${BUDGET.limit:.2f}-a-day limit is reached; tweets resume at midnight ET"
    return {401: "the SocialData key is missing or was rejected", 402: "the SocialData balance is empty: top it up",
            403: "SocialData refused this key", 404: "SocialData has no such page or user",
            410: "SocialData has shut the service down", 429: "SocialData says we are asking too fast",
            }.get(r.status_code, f"SocialData answered HTTP {r.status_code}")
