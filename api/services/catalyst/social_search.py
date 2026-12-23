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
CACHE_S = int(os.environ.get("CATALYST_TWITTER_SEARCH_CACHE_S", "5400"))

_DEAL = '(acquire OR acquired OR acquisition OR buyout OR takeover OR "take private" OR merger OR "tender offer")'
_CASHTAG = re.compile(r"\$([A-Za-z]{1,6}(?:\.[A-Za-z])?)\b")
_SCAM = re.compile(r"limited[- ]time|whats?app|telegram|join (?:my|our)|free (?:group|channel|signals?)|dm me|"
                   r"link in (?:my )?bio|discord\.gg", re.I)
_cache: dict[tuple[str, str], tuple[float, list[dict]]] = {}
_lock = threading.Lock()


def keep(tweets: list[dict], ticker: str, min_likes: int = MIN_LIKES) -> list[dict]:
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
    return out[:KEEP]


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
    got = keep(twitterapi_io.search_tweets(query=query, since_unix=since_unix, query_type="Top"), ticker, min_likes)
    with _lock:
        _cache[key] = (now, got)
    try:                                          # already paid for: remember who was useful (tweet_store.suggested_accounts)
        from api.services import tweet_store
        tweet_store.record_found_authors(got, ticker)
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
    return deal + [t for t in _ask(ticker, "why", f"${ticker}{tail}", since, MIN_LIKES) if t["id"] not in ids]
