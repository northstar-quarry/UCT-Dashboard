"""What X says about one stock that is moving, for the catalyst engine. Reads SocialData only.

Measured 2026-12-22 on NVDA, RKLB, SOUN and IONQ: X's "Latest" order, which the engine used, returned posts
almost nobody had liked, and the same "5-hour limited-time share!!! strategic partnership" scam on three of the
four. "Top" returned the story (IonQ's 3.45M-share resale filing). So: ask for Top, then keep only posts that
name the stock, are not a list of tickers, and that real people reacted to.

A stock up BUYOUT_JUMP_PCT or more is also asked about deals, in the same pass: the evening buyout sweep is hours
too late for a stock spiking on deal chatter.
"""
from __future__ import annotations

import logging
import os
import re
import threading
import time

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

_DEAL = '(acquire OR acquired OR acquisition OR buyout OR takeover OR "take private" OR merger OR "tender offer")'
_CASHTAG = re.compile(r"\$([A-Za-z]{1,6}(?:\.[A-Za-z])?)\b")
_SCAM = re.compile(r"limited[- ]time|whats?app|telegram|join (?:my|our)|free (?:group|channel|signals?)|dm me|"
                   r"link in (?:my )?bio|discord\.gg", re.I)
_cache: dict[tuple[str, str], tuple[float, list[dict]]] = {}
_lock = threading.Lock()
_member_asks: list = ["", 0]                      # [UTC day, searches paid for by members opening a stock]


def keep(tweets: list[dict], ticker: str, min_likes: int = MIN_LIKES, limit: int | None = KEEP) -> list[dict]:
    """The posts worth reading about `ticker`, most reacted-to first; one post per author and per wording."""
    out, seen = [], set()
    sym = ticker.upper()
    for t in sorted(tweets, key=_reactions, reverse=True):
        text = t.get("text") or ""
        tags = {m.upper() for m in _CASHTAG.findall(text)}
        author = str(t.get("author_handle") or "").lower()
        words = re.sub(r"\W+", "", re.sub(r"https?://\S+", "", text)).lower()[:80]
        if (sym not in tags or len(tags) > MAX_CASHTAGS or t.get("is_retweet") or _SCAM.search(text)
                or _reactions(t) < min_likes or int(t.get("author_followers") or 0) < MIN_FOLLOWERS
                or author in seen or words in seen):
            continue
        seen |= {author, words}
        out.append(t)
    return out[:limit]


def _reactions(t: dict) -> int:
    return int(t.get("like_count") or 0) + 2 * int(t.get("retweet_count") or 0)


def _ask(ticker: str, kind: str, query: str, since_unix: int, min_likes: int) -> list[dict]:
    from api.services import twitterapi_io
    now, key = time.time(), (ticker, kind)
    with _lock:
        for k in [k for k, (at, _) in _cache.items() if now - at >= CACHE_S]:
            del _cache[k]
        if key in _cache:
            return _cache[key][1]
    got = keep(twitterapi_io.search_tweets(query=query, since_unix=since_unix, query_type="Top"), ticker, min_likes, None)
    with _lock:
        _cache[key] = (now, got)
    try:                                          # already paid for: remember who was useful (tweet_store.suggested_accounts)
        from api.services import tweet_store
        tweet_store.record_found_authors(got[:KEEP], ticker)
    except Exception:
        logger.exception("[social-search] could not record who wrote the posts about %s", ticker)
    return got


def posts_about(ticker: str, gap_pct=None) -> list[dict]:
    """Deal posts first when the stock is jumping, then the day's most reacted-to. Raises TwitterApiError."""
    since = int(time.time()) - 24 * 3600
    tail = " lang:en -filter:replies"
    deal = []
    if gap_pct is not None and float(gap_pct) >= BUYOUT_JUMP_PCT:
        deal = _ask(ticker, "deal", f"${ticker} {_DEAL}{tail}", since, MIN_LIKES_DEAL)
    ids = {t["id"] for t in deal}
    deal = deal[:KEEP]
    return deal + [t for t in _ask(ticker, "why", f"${ticker}{tail}", since, MIN_LIKES)[:KEEP] if t["id"] not in ids]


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
        logger.warning("[social-search] popular posts for %s failed: %s", ticker, e)
        return {"state": "failed", "posts": []}
    fields = ("id", "author_handle", "author_name", "author_followers", "text", "url", "created_at", "like_count", "retweet_count")
    return {"state": "ok", "posts": [{k: t.get(k) for k in fields} for t in got
                                     if int(t.get("author_followers") or 0) >= MEMBER_MIN_FOLLOWERS
                                     and _reactions(t) >= MEMBER_MIN_REACTIONS][:KEEP]}
