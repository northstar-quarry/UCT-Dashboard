"""Which followed X accounts earn their place: who is first on a story, who beats Trade Exchange, who is noise.

Reads two stores this server already fills (tweets.db, the Trade Exchange headlines) and buys nothing. Two posts are
the same story when they share most of their telling words within WINDOW_S; a word counts by its first STEM letters
(IMPOSES = impose), a price or a ticker counts as one, filler does not. Tuned on 184 real posts of 2026-12-22. Times are the post's own and the headline's arrival here, so an account needs
a lead of FAIR_LEAD_S over a headline before it counts as a beat: we read a post some seconds after it is published.
"""
from __future__ import annotations

import contextlib
import os
import re
import sqlite3
import statistics
import time
from bisect import bisect_left

WINDOW_S = 45 * 60
FAIR_LEAD_S = 15
MIN_SHARED = 4
MIN_SHARE, MIN_SHARE_LONG = 0.55, 0.5        # the lower bar once LONG words are shared
LONG = 6
STEM = 6
MAX_HEADLINES = 20000

_WORD = re.compile(r"[a-z][a-z'&.-]+|\d[\d,.]*")
_LINK = re.compile(r"https?://\S+")
_FILLER = frozenset("""a an and are as at be been but by for from had has have he her his in into is it its just more new not
now of on or our out over said say says she so than that the their them there they this to under up us was we were what
when which who will with would you your after before about amid also per via vs breaking news update today yesterday
shares stock stocks company inc corp ltd rt source sources report reports according cont""".split())


def words(text: str) -> frozenset:
    got = (w.strip(".,'-&").replace(",", "") for w in _WORD.findall(_LINK.sub(" ", text or "").replace("’", "'").lower()))
    got = (w[:-2] if w.endswith("'s") else w for w in got if (len(w) > 1 or w.isdigit()) and w not in _FILLER)
    return frozenset(w if w[:1].isdigit() else w[:STEM] for w in got)


def same_story(a: frozenset, b: frozenset) -> bool:
    shared = len(a & b)
    return shared >= MIN_SHARED and shared >= (MIN_SHARE_LONG if shared >= LONG else MIN_SHARE) * min(len(a), len(b))


def score(posts: list[dict], headlines: list[dict]) -> dict:
    """`posts`: handle, text, at, reactions, tickers. `headlines`: text, at. Seconds throughout."""
    posts = sorted(posts, key=lambda p: p["at"])
    heads = sorted(({"at": h["at"], "w": words(h["text"])} for h in headlines), key=lambda h: h["at"])
    head_at, post_at = [h["at"] for h in heads], [p["at"] for p in posts]
    said = [words(p["text"]) for p in posts]
    rows: dict[str, dict] = {}
    for i, p in enumerate(posts):
        r = rows.setdefault(p["handle"], {"posts": 0, "with_ticker": 0, "shared": 0, "first": 0, "on_tx": 0, "beat_tx": 0,
                                          "alone": 0, "leads": [], "reactions": []})
        r["posts"] += 1
        r["with_ticker"] += bool(p.get("tickers"))
        r["reactions"].append(p.get("reactions") or 0)
        others = [j for j in range(bisect_left(post_at, p["at"] - WINDOW_S), len(posts))
                  if post_at[j] <= p["at"] + WINDOW_S and posts[j]["handle"] != p["handle"] and same_story(said[i], said[j])]
        near = [h["at"] for h in heads[bisect_left(head_at, p["at"] - WINDOW_S):bisect_left(head_at, p["at"] + WINDOW_S)]
                if same_story(said[i], h["w"])]
        if others:
            r["shared"] += 1
            r["first"] += all(post_at[j] > p["at"] for j in others)
        if near:
            r["on_tx"] += 1
            lead = min(near) - p["at"]
            r["leads"].append(lead)
            r["beat_tx"] += lead >= FAIR_LEAD_S
        r["alone"] += not others and not near
    out = [{"handle": h, **{k: r[k] for k in ("posts", "with_ticker", "shared", "first", "on_tx", "beat_tx", "alone")},
            "median_lead_s": round(statistics.median(r["leads"])) if r["leads"] else None,
            "median_reactions": round(statistics.median(r["reactions"]))} for h, r in rows.items()]
    out.sort(key=lambda r: (-(r["beat_tx"] + r["first"]), -r["posts"], r["handle"].lower()))
    return {"accounts": out, "posts": len(posts), "headlines": len(heads)}


def _headlines(since: int) -> list[dict]:
    from api.services.trade_exchange_news import config
    path = config.db_path()
    if not os.path.exists(path):
        return []
    with contextlib.closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=2)) as c:
        rows = c.execute("SELECT content, received_at_ms FROM headlines WHERE received_at_ms > ? ORDER BY received_at_ms DESC "
                         "LIMIT ?", (since * 1000, MAX_HEADLINES)).fetchall()
    return [{"text": t, "at": ms / 1000} for t, ms in rows]


MAX_DAYS = 30                                # the live site keeps posts this long (TWEET_RETENTION_DAYS)


def scorecard(days: int = 7) -> dict:
    """Over the last `days`, up to MAX_DAYS."""
    from api.services import tweet_store
    days = max(1, min(int(days), MAX_DAYS))
    since = int(time.time()) - days * 86400
    with contextlib.closing(tweet_store._connect()) as c:
        rows = c.execute(
            "SELECT t.author_handle, t.text, t.created_at, t.like_count + 2 * t.retweet_count, "
            "(SELECT COUNT(*) FROM tweet_tickers k WHERE k.tweet_id = t.id) FROM tweets t "
            "WHERE t.created_at >= ? AND t.is_retweet = 0", (since,)).fetchall()
    posts = [dict(zip(("handle", "text", "at", "reactions", "tickers"), tuple(r))) for r in rows]
    return {"days": days, **score(posts, _headlines(since))}
