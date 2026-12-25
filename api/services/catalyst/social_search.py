"""What X says about one stock that is moving, for the catalyst engine. Reads SocialData only.

Measured 2026-12-22 on NVDA, RKLB, SOUN and IONQ: X's "Latest" order, which the engine used, returned posts
almost nobody had liked, and the same "5-hour limited-time share!!! strategic partnership" scam on three of the
four. "Top" returned the story (IonQ's 3.45M-share resale filing). So: ask for Top, then keep only posts that
name the stock, are not a list of tickers, and that real people reacted to.

A stock up BUYOUT_JUMP_PCT or more is also asked about deals, in the same pass: the evening buyout sweep is hours
too late for a stock spiking on deal chatter.
"""
from __future__ import annotations

import json
import logging
import os
import re
import threading
import time

from api.services.a8_taxonomy import CASHTAG_RE

logger = logging.getLogger(__name__)

BUYOUT_JUMP_PCT = 8.0
MIN_LIKES = 5                # a deal post is minutes old, so it needs fewer
MIN_LIKES_DEAL = 2
MIN_FOLLOWERS = 300
MAX_CASHTAGS = 3             # more is a watchlist or an advert, not a story about this stock
KEEP = 8
# The engine ticks ~22 times a weekday over 12 names; asking every time would cost ~$1 a day, the whole web share.
# Members read these posts as written, so the author must have a real audience and the post real agreement.
MEMBER_MIN_FOLLOWERS = 5000
MEMBER_MIN_REACTIONS = 15
MEMBER_ASKS_A_DAY = 100      # searches, about $0.004 each: at most $0.40 a day, and only for stocks somebody opened
CACHE_S = int(os.environ.get("CATALYST_TWITTER_SEARCH_CACHE_S", "5400"))
# Who stops first as the day's money runs down: the engine here, a member opening a stock at socialdata.BACKGROUND_SHARE
# (70%), the followed accounts at 100%. On 2026-12-23 the engine alone reached 70% by 9 AM ET and members got nothing.
ENGINE_SHARE = 0.5

_DEAL = '(acquire OR acquired OR acquisition OR buyout OR takeover OR "take private" OR merger OR "tender offer")'
_SCAM = re.compile(r"limited[- ]time|whats?app|telegram|join (?:my|our)|free (?:group|channel|signals?)|dm me|"
                   r"link in (?:my )?bio|discord\.gg", re.I)
_cache: dict[tuple[str, str], tuple[float, list[dict]]] = {}
_lock = threading.Lock()
_member_asks: list = ["", 0]                      # [UTC day, searches paid for by members opening a stock]

# The answers also live on the volume. The site was released 15 times before 9 AM ET on 2026-12-23, every release starts
# an engine pass, and with the answers only in memory each pass bought the same dozen searches again.
_data_dir = os.environ.get("DATA_DIR", "/data")
_FILE = os.path.join(_data_dir, "social_search_cache.json") if os.path.isdir(_data_dir) else None
_file_read = False


def _load(now: float) -> None:
    """Once per process, before the first look at _cache. Call with _lock held."""
    global _file_read
    if _file_read or not _FILE:
        return
    _file_read = True
    try:
        with open(_FILE, encoding="utf-8") as f:
            saved = json.load(f)
        for name, (at, posts) in saved["answers"].items():
            if 0 <= now - at < CACHE_S:
                _cache.setdefault(tuple(name.split("|")), (at, posts))
        if saved["asks"][0] == time.strftime("%Y-%m-%d", time.gmtime(now)):
            _member_asks[:] = saved["asks"]
    except FileNotFoundError:
        pass
    except Exception as e:                        # a damaged file costs a few searches, never the answer
        logger.warning("[social-search] saved answers not read: %r", e)


def _save() -> None:
    """Call with _lock held."""
    if not _FILE:
        return
    try:
        tmp = f"{_FILE}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"asks": _member_asks, "answers": {
                "|".join(k): (at, [{f_: v for f_, v in t.items() if f_ != "raw_json"} for t in posts])
                for k, (at, posts) in _cache.items()}}, f)
        os.replace(tmp, _FILE)
    except Exception as e:
        logger.warning("[social-search] answers not saved: %r", e)


def _engine_may_pay() -> bool:
    from api.services import socialdata
    return socialdata.BUDGET.spent() < ENGINE_SHARE * socialdata.BUDGET.limit


def keep(tweets: list[dict], ticker: str, min_likes: int = MIN_LIKES, limit: int | None = KEEP) -> list[dict]:
    """The posts worth reading about `ticker`, most reacted-to first; one post per author and per wording."""
    out, seen = [], set()
    sym = ticker.upper()
    for t in sorted(tweets, key=_reactions, reverse=True):
        text = t.get("text") or ""
        up = text.upper()
        tags = set(CASHTAG_RE.findall(up))      # the shared grammar stops at a dot: $BRK.B is found as BRK
        author = str(t.get("author_handle") or "").lower()
        words = re.sub(r"\W+", "", re.sub(r"https?://\S+", "", text)).lower()[:80]
        if (sym.split(".")[0] not in tags or f"${sym}" not in up or len(tags) > MAX_CASHTAGS or t.get("is_retweet") or _SCAM.search(text)
                or _reactions(t) < min_likes or int(t.get("author_followers") or 0) < MIN_FOLLOWERS
                or author in seen or words in seen):
            continue
        seen |= {author, words}
        out.append(t)
    return out[:limit]


def _reactions(t: dict) -> int:
    return int(t.get("like_count") or 0) + 2 * int(t.get("retweet_count") or 0)


def _ask(ticker: str, kind: str, query: str, since_unix: int, min_likes: int, for_engine: bool = False) -> list[dict]:
    from api.services import twitterapi_io
    now, key = time.time(), (ticker, kind)
    with _lock:
        _load(now)
        for k in [k for k, (at, _) in _cache.items() if now - at >= CACHE_S]:
            del _cache[k]
        if key in _cache:
            return _cache[key][1]
    if for_engine and not _engine_may_pay():
        raise twitterapi_io.TwitterApiPaymentRequired("daily_cap: the engine's part of today's searches is used up")
    got = keep(twitterapi_io.search_tweets(query=query, since_unix=since_unix, query_type="Top"), ticker, min_likes, None)
    with _lock:
        _cache[key] = (now, got)
        _save()
    try:                                          # already paid for: remember who was useful (tweet_store.suggested_accounts)
        from api.services import tweet_store
        tweet_store.record_found_authors(got[:KEEP], ticker)
    except Exception:
        logger.exception("[social-search] could not record who wrote the posts about %s", ticker)
    return got


def posts_about(ticker: str, gap_pct=None) -> list[dict]:
    """Deal posts first when the stock is jumping, then the day's most reacted-to. Raises TwitterApiError."""
    from api.services import twitterapi_io
    since = int(time.time()) - 24 * 3600
    tail = " lang:en -filter:replies"
    deal = []
    if gap_pct is not None and float(gap_pct) >= BUYOUT_JUMP_PCT:
        deal = _ask(ticker, "deal", f"${ticker} {_DEAL}{tail}", since, MIN_LIKES_DEAL)
    ids = {t["id"] for t in deal}
    deal = deal[:KEEP]
    try:
        why = _ask(ticker, "why", f"${ticker}{tail}", since, MIN_LIKES, for_engine=True)[:KEEP]
    except twitterapi_io.TwitterApiPaymentRequired:
        if not deal:                              # the deal posts are already paid for
            raise
        why = []
    return deal + [t for t in why if t["id"] not in ids]


def popular(ticker: str) -> dict:
    """The day's popular posts about any stock, for a member who opened it: {"state", "posts"}. Shares posts_about's
    search and cache, so a stock the catalyst engine asked about costs nothing here.

    state: "ok" (posts may be empty: nobody notable posted), "off", "limit" (today's searches are used up) or "failed".
    Only "ok" may be shown as "no posts"."""
    from api.services import twitterapi_io
    ticker = ticker.upper().replace("-", ".")               # X writes $BRK.B where our stores write BRK-B
    if os.environ.get("X_POPULAR_POSTS_ENABLED", "1").strip() == "0" or not twitterapi_io.piece_live("search"):
        return {"state": "off", "posts": []}
    now = time.time()
    with _lock:
        _load(now)
        cached = _cache.get((ticker, "why"))
        if not (cached and now - cached[0] < CACHE_S):
            day = time.strftime("%Y-%m-%d", time.gmtime(now))
            if _member_asks[0] != day:
                _member_asks[:] = [day, 0]
            if _member_asks[1] >= MEMBER_ASKS_A_DAY:
                return {"state": "limit", "posts": []}
            _member_asks[1] += 1
    try:
        got = _ask(ticker, "why", f"${ticker} lang:en -filter:replies", int(now) - 24 * 3600, MIN_LIKES)
    except twitterapi_io.TwitterApiError as e:
        if "daily_cap" in str(e):
            return {"state": "limit", "posts": []}
        logger.warning("[social-search] popular posts for %s failed: %s", ticker, e)
        return {"state": "failed", "posts": []}
    fields = ("id", "author_handle", "author_name", "author_followers", "text", "url", "created_at", "like_count", "retweet_count")
    return {"state": "ok", "posts": [{k: t.get(k) for k in fields} for t in got
                                     if int(t.get("author_followers") or 0) >= MEMBER_MIN_FOLLOWERS
                                     and _reactions(t) >= MEMBER_MIN_REACTIONS][:KEEP]}
