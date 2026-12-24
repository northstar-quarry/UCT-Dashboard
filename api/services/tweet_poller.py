"""Orchestrates polling each enabled account, extracts tickers, persists tweets.

Called from APScheduler jobs in api/main.py. Single-threaded per cron tick,
so concurrent polling is not a concern. The scheduler lock in api/main.py
already prevents multiple pods from firing the same job.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from datetime import datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

from api.services import tweet_store, twitterapi_io
from api.services.a8_taxonomy import resolve_primary
from api.services.tweet_ticker_extract import extract_tickers

_ET = ZoneInfo("America/New_York")

logger = logging.getLogger(__name__)


def poll_account(handle: str) -> dict:
    """Poll one account, return a summary dict. Never raises."""
    state = tweet_store.get_poll_state(handle) or {}
    since_id = state.get("last_seen_tweet_id")
    summary = {"handle": handle, "stored": 0, "status": "ok"}

    try:
        tweets = twitterapi_io.get_user_last_tweets(handle, since_id=since_id)
    except twitterapi_io.TwitterApiAuthError as e:
        tweet_store.update_poll_state(handle, status="auth_error", error=str(e)[:300])
        logger.error("[tweet_poll] %s auth_error: %s", handle, e)
        summary["status"] = "auth_error"
        return summary
    except twitterapi_io.TwitterApiPaymentRequired as e:
        tweet_store.update_poll_state(handle, status="out_of_credits", error=str(e)[:300])
        logger.error("[tweet_poll] %s out_of_credits: %s", handle, e)
        summary["status"] = "out_of_credits"
        return summary
    except twitterapi_io.TwitterApiRateLimited as e:
        tweet_store.update_poll_state(handle, status="rate_limited", error=str(e)[:300])
        logger.warning("[tweet_poll] %s rate_limited: %s", handle, e)
        summary["status"] = "rate_limited"
        return summary
    except twitterapi_io.TwitterApiError as e:
        tweet_store.update_poll_state(handle, status="error", error=str(e)[:300])
        logger.warning("[tweet_poll] %s error: %s", handle, e)
        summary["status"] = "error"
        return summary
    except Exception as e:
        # Defensive - never let one bad account kill the whole job
        tweet_store.update_poll_state(handle, status="error", error=f"unexpected: {e}"[:300])
        logger.exception("[tweet_poll] %s unexpected", handle)
        summary["status"] = "error"
        return summary

    stored, newest_id = _store_tweets(handle, tweets, since_id)
    summary["stored"] = stored

    tweet_store.update_poll_state(
        handle,
        last_seen_tweet_id=newest_id,
        status="ok",
        tweets_seen=summary["stored"],
    )
    logger.info("[tweet_poll] %s stored=%d newest=%s",
                handle, summary["stored"], newest_id)
    return summary


def _is_newer(tid: str, than: Optional[str]) -> bool:
    # Twitter ids are numerically increasing; compare as strings safely for bigints.
    return than is None or len(tid) > len(than) or (len(tid) == len(than) and tid > than)


def _store_tweets(handle: str, tweets: list[dict], since_id: Optional[str]) -> tuple[int, Optional[str]]:
    """Persist tweets (tickers, A8 primary, polarity label). Returns
    (stored_count, newest_id). One bad tweet never stops the rest."""
    stored = 0
    newest_id: Optional[str] = since_id
    for tweet in tweets:
        try:
            tickers = extract_tickers(tweet.get("text", ""))
            # TERM-075: which ticker is the story ABOUT. An annotation, never a
            # gate — if it cannot be computed the links store as today's (all
            # primary) and the tweet is kept.
            try:
                primary = resolve_primary(tweet.get("text", ""), tickers)
            except Exception:
                logger.exception("[tweet_poll] %s tweet %s primary resolve failed",
                                 handle, tweet.get("id"))
                primary = None
            tweet_store.upsert_tweet(tweet, tickers, primary)
            stored += 1
            # A tweet can alert the members whose rules it matches (dark; evaluated off this thread).
            try:
                from api.services.alert_taxonomy import news_match
                news_match.on_tweet(tweet, tickers, primary)
            except Exception:
                logger.exception("[tweet_poll] %s tweet %s alert hook failed", handle, tweet.get("id"))
            # FT-080: label (never copy the text of) the tweet for the polarity
            # split. A no-op while SOCIAL_POLARITY_ENABLED is off; never fatal.
            try:
                from api.services import social_polarity
                social_polarity.record_tweet(tweet, tickers, primary)
            except Exception:
                logger.exception("[tweet_poll] %s tweet %s polarity label failed",
                                 handle, tweet.get("id"))
            tid = str(tweet.get("id"))
            if _is_newer(tid, newest_id):
                newest_id = tid
        except Exception:
            logger.exception("[tweet_poll] %s tweet %s failed to store",
                             handle, tweet.get("id"))
    return stored, newest_id


# ---- Poll modes (TWEET_POLL_MODE) -------------------------------------------
#
#   timeline (default) - one /user/last_tweets call per account per tick. That
#                        endpoint IGNORES since_id, so every call bills 20 tweets.
#   shadow             - timeline exactly as before (members see no change), PLUS
#                        a roster search that only RECORDS what it saw and when,
#                        into tweet_search_shadow. tweet_store.shadow_report()
#                        compares the two. Run this before switching.
#   search             - the roster search replaces the timeline: one call per
#                        tick for the whole roster, billed per new tweet only.
#
# Unknown values fall back to timeline: a typo must never stop the news feed.
#
# On SocialData the mode is always `search`, whatever the variable says: timeline re-buys 20 tweets per account
# on every tick (13 accounts, ~360 ticks: ~$18 a day against a $1 limit, so the tape would stop before the open).

_MODES = ("timeline", "shadow", "search")
_SEARCH_KEY = "roster_search"
_SHADOW_KEY = "roster_shadow"
# First run with no cursor looks back this far (bounded backfill, bounded bill).
_FIRST_RUN_LOOKBACK_S = int(os.environ.get("TWEET_SEARCH_FIRST_LOOKBACK_SECONDS", "1800"))
_MAX_PAGES = int(os.environ.get("TWEET_SEARCH_MAX_PAGES", "10"))


#: SocialData can list a tweet a minute or more after it was posted, with a lower id than the newest one already
#: read, so a search from the cursor alone would never see it. Each search re-reads this far back (the store upserts).
_OVERLAP_S = 180
#: Rarely it is far later (2026-12-22: one of 77 took over ten minutes), so the hourly job re-reads more than an hour.
_HOURLY_OVERLAP_S = 75 * 60


#: After an outage longer than this the tape reads what it missed in stretches, oldest first, and saves after each. One
#: long search would keep only the newest _MAX_PAGES pages, and (measured 2026-12-22) deep pages fail now and then, in
#: spells, so it would mostly end in an error and buy everything again. A failed stretch is asked for again after a
#: pause, _STRETCH_RETRIES times in a row. Nothing older than the 7-day expiry is asked for.
_CATCH_UP_AFTER_S = 3600
_STRETCH_S = 3 * 3600
_STRETCHES = 120
_STRETCH_RETRIES = 5
_STRETCH_PAUSE_S = 30
_STRETCH_PAGES = 40
_KEEP_S = 7 * 86400


def _id_at(unix: float) -> int:
    return (int(unix * 1000) - 1288834974657) << 22


def _overlap_from(since_id: str, overlap_s: int = _OVERLAP_S) -> str:
    now = time.time()
    return str(max(min(int(since_id), _id_at(now - overlap_s)), _id_at(now - _KEEP_S)))


def _stretch_end(since_id: Optional[str]) -> Optional[int]:
    """When the tape is behind: the unix time the next stretch ends. None when it is up to date."""
    if not since_id or not twitterapi_io.piece_live("tape"):
        return None
    now, start = time.time(), ((int(_overlap_from(since_id)) >> 22) + 1288834974657) / 1000
    return None if now - start < _CATCH_UP_AFTER_S else int(min(start + _STRETCH_S, now - _OVERLAP_S))


#: The dashboard's own tweet alerts (the relay has its own). A refusal lasts until somebody acts, so it alerts at
#: once; any other failure only after _FAILING_S of nothing but failures. One message per outage, one when it ends.
_FAILING_S = 600
_down = {"since": None, "told": False}


def _note_health(status: str, error: str = "", now: Optional[float] = None) -> None:
    """After every tape search on SocialData. Never raises."""
    try:
        if not twitterapi_io.piece_live("tape"):
            return
        now = time.time() if now is None else now
        if status == "ok":
            was, _down["since"], _down["told"] = _down["told"], None, False
            if was:
                _alert("Dashboard tweets are back", "The tweet tape is reading SocialData again and is catching up.")
            return
        _down["since"] = _down["since"] or now
        lasting = status in ("auth_error", "out_of_credits")
        if _down["told"] or not (lasting or now - _down["since"] >= _FAILING_S):
            return
        _down["told"] = True
        _alert("Dashboard tweets are down", f"{error[:300]}\nIt keeps trying and catches up by itself once SocialData answers.")
    except Exception:
        logger.exception("[tweet_poll] health note failed")


def _alert(title: str, text: str) -> None:
    from api.services import alert_destination, discord_notify
    discord_notify._send_webhook({"title": title, "description": text, "color": 0xE0A800},
                                 url=alert_destination.ops_webhook())


def poll_mode() -> str:
    if twitterapi_io.piece_live("tape"):
        return "search"
    m = (os.environ.get("TWEET_POLL_MODE") or "timeline").strip().lower()
    return m if m in _MODES else "timeline"


def _roster_search(key: str, handles: list[str], overlap_s: int = _OVERLAP_S) -> tuple[list[dict], Optional[str], bool]:
    """Search the roster from the stored cursor. Returns (tweets, new_cursor,
    complete). Raises TwitterApiError; the cursor only moves on success."""
    state = tweet_store.get_search_state(key) or {}
    since_id = state.get("since_id")
    since_unix = None if since_id else int(time.time()) - _FIRST_RUN_LOOKBACK_S
    until, pages, bound = _stretch_end(since_id), _MAX_PAGES, {}
    if until:
        pages, bound = max(_MAX_PAGES, _STRETCH_PAGES), {"until_unix": until}
    tweets, complete = twitterapi_io.search_roster_since(
        handles, since_id=_overlap_from(since_id, _OVERLAP_S if until else overlap_s) if since_id and twitterapi_io.piece_live("tape") else since_id,
        since_unix=since_unix, max_pages=pages, **bound)
    cursor = str(_id_at(until)) if until else since_id        # a stretch nobody posted in still counts as read
    for t in tweets:
        if _is_newer(str(t["id"]), cursor):
            cursor = str(t["id"])
    if not complete:
        logger.warning("[tweet_poll] %s burst exceeded %d pages; oldest tweets of "
                       "this window were not fetched", key, pages)
    return tweets, cursor, complete


def _shadow_pass(handles: list[str]) -> None:
    """Record-only roster search. Never writes tweets, never raises."""
    try:
        tweets, cursor, complete = _roster_search(_SHADOW_KEY, handles)
        tweet_store.record_shadow_seen(tweets)
        tweet_store.update_search_state(_SHADOW_KEY, since_id=cursor,
                                        status="ok" if complete else "truncated")
    except Exception as e:
        logger.warning("[tweet_poll] shadow search failed: %s", e)
        try:
            tweet_store.update_search_state(_SHADOW_KEY, status="error", error=str(e)[:300])
        except Exception:
            pass


def poll_all_via_search(accounts: list[dict], overlap_s: int = _OVERLAP_S) -> list[dict]:
    """Search mode: one roster search, results routed to each account's own
    poll_state so /api/admin/twitter-stats and the self-heal check keep
    working unchanged. Never raises."""
    handles = [a["handle"] for a in accounts]
    by_lower = {h.lower(): h for h in handles}
    try:
        tweets, cursor, complete = _roster_search(_SEARCH_KEY, handles, overlap_s)
    except twitterapi_io.TwitterApiError as e:
        if isinstance(e, twitterapi_io.TwitterApiAuthError):
            status = "auth_error"
        elif isinstance(e, twitterapi_io.TwitterApiPaymentRequired):
            status = "out_of_credits"
        elif isinstance(e, twitterapi_io.TwitterApiRateLimited):
            status = "rate_limited"
        else:
            status = "error"
        logger.error("[tweet_poll] roster search %s: %s", status, e)
        _note_health(status, str(e))
        tweet_store.update_search_state(_SEARCH_KEY, status=status, error=str(e)[:300])
        for h in handles:
            tweet_store.update_poll_state(h, status=status, error=str(e)[:300])
        return [{"handle": h, "stored": 0, "status": status} for h in handles]
    except Exception as e:
        logger.exception("[tweet_poll] roster search unexpected")
        _note_health("error", f"unexpected: {e}")
        tweet_store.update_search_state(_SEARCH_KEY, status="error", error=f"unexpected: {e}"[:300])
        return [{"handle": h, "stored": 0, "status": "error"} for h in handles]

    grouped: dict[str, list[dict]] = {h: [] for h in handles}
    for t in tweets:
        h = by_lower.get((t.get("author_handle") or "").lower())
        if h:
            grouped[h].append(t)
    summaries = []
    for h in handles:
        prev = (tweet_store.get_poll_state(h) or {}).get("last_seen_tweet_id")
        stored, newest = _store_tweets(h, grouped[h], prev)
        tweet_store.update_poll_state(h, last_seen_tweet_id=newest, status="ok",
                                      tweets_seen=stored)
        summaries.append({"handle": h, "stored": stored, "status": "ok"})
    # Cursor moves only after every tweet was handed to storage.
    tweet_store.update_search_state(_SEARCH_KEY, since_id=cursor,
                                    status="ok" if complete else "truncated")
    _note_health("ok")
    logger.info("[tweet_poll] roster search stored=%d accounts=%d complete=%s",
                sum(s["stored"] for s in summaries), len(handles), complete)
    return summaries


def backfill_own_posts() -> int:
    """Store any post of OUR accounts (is_official) that the roster search never listed. Returns how many. Never raises.
    Only what is missing is stored, so a post is never announced, labelled or counted twice."""
    if not twitterapi_io.piece_live("tape"):
        return 0
    added, oldest = 0, time.time() - 7 * 86400
    for a in tweet_store.list_accounts(enabled_only=True):
        if not a.get("is_official"):
            continue
        try:
            missing = [t for t in twitterapi_io.get_own_page(a["handle"])
                       if (t.get("created_at") or 0) >= oldest and not tweet_store.get_tweet(str(t["id"]))]
            added += _store_tweets(a["handle"], missing, None)[0]
        except twitterapi_io.TwitterApiError as e:
            logger.warning("[tweet_poll] own page of %s: %s", a["handle"], e)
        except Exception:
            logger.exception("[tweet_poll] own page of %s", a["handle"])
    if added:
        logger.info("[tweet_poll] own pages: %d posts the search never listed", added)
    return added


#: The job's name in jobs_split: it runs in web's jobs process, not beside member requests (2026-12-23). It writes only
#: the tweet store (SQLite, WAL), which every reader reads on every call.
OWN_PAGES_JOB = "tweet_own_pages"
OWN_PAGES_HOURS_ET = tuple(range(6, 22, 3))
OWN_PAGES_MINUTE = 20
_LONGEST_SLEEP_S = 300.0                                    # so a clock step or a DST change is seen within this long


def own_pages_on_leader() -> None:
    """The leader's scheduled run. Asked at RUN time: it steps aside while the jobs process has the job, and picks it
    up again at its next slot after a hand-back or WEB_JOBS_KEEP."""
    from api.services import jobs_split
    if jobs_split.leader_runs(OWN_PAGES_JOB):
        backfill_own_posts()


def next_own_pages(now: datetime) -> datetime:
    """The first slot strictly after `now` (ET wall clock): the same slots as the leader's cron."""
    slots = [now.replace(hour=h, minute=OWN_PAGES_MINUTE, second=0, microsecond=0) for h in OWN_PAGES_HOURS_ET]
    return next((s for s in slots if s > now), slots[0] + timedelta(days=1))


def _own_pages_loop(now=lambda: datetime.now(_ET), sleep=time.sleep, runs: Optional[int] = None) -> None:
    while runs is None or runs > 0:
        slot = next_own_pages(now())
        while (left := (slot - now()).total_seconds()) > 0:
            sleep(min(left, _LONGEST_SLEEP_S))
        try:
            print(f"[web-jobs] our accounts' own pages: {backfill_own_posts()} posts the search never listed", flush=True)
        except Exception as e:  # noqa: BLE001 - one run's failure never ends the loop
            print(f"[web-jobs] our accounts' own pages failed: {type(e).__name__}: {e}", flush=True)
        runs = None if runs is None else runs - 1


def start_own_pages_in_jobs() -> bool:
    """The jobs process's starter (jobs_split.MOVABLE). Nothing while the poller is off, as on the leader."""
    if not twitterapi_io.polling_enabled():
        print("[web-jobs] our accounts' own pages: tweet polling is off, not started", flush=True)
        return False
    threading.Thread(target=_own_pages_loop, name="web-jobs-tweet-own-pages", daemon=True).start()
    return True


_search_lock = threading.Lock()


def poll_each_minute() -> list[dict]:
    """The one-minute tape job. Only on SocialData, where a search is billed per new tweet (the old vendor's
    timelines would re-buy 20 tweets per account every minute)."""
    return poll_all_accounts(_OVERLAP_S) if twitterapi_io.piece_live("tape") else []


def poll_all_accounts(overlap_s: int = _HOURLY_OVERLAP_S) -> list[dict]:
    accounts = tweet_store.list_accounts(enabled_only=True)
    mode = poll_mode()
    if mode == "search":
        # Two jobs (or an admin's poll) at once would buy the same tweets twice: the second one skips.
        if not accounts or not _search_lock.acquire(blocking=False):
            return []
        try:
            out = poll_all_via_search(accounts, overlap_s)
            retries = 0
            for _ in range(_STRETCHES):
                if not _stretch_end((tweet_store.get_search_state(_SEARCH_KEY) or {}).get("since_id")):
                    break
                failed = {s["status"] for s in out} - {"ok"}
                retries = retries + 1 if failed else 0
                if failed:
                    if failed != {"error"} or retries > _STRETCH_RETRIES:
                        break
                    time.sleep(_STRETCH_PAUSE_S)
                more = {s["handle"]: s for s in poll_all_via_search(accounts)}
                out = [{**s, "stored": s["stored"] + more[s["handle"]]["stored"], "status": more[s["handle"]]["status"]}
                       for s in out]
            return out
        finally:
            _search_lock.release()
    if mode == "shadow" and accounts:
        # Search FIRST, so a tweet both sides find in the same tick reads as a
        # tie rather than a built-in timeline lead.
        _shadow_pass([a["handle"] for a in accounts])
    return [poll_account(a["handle"]) for a in accounts]
