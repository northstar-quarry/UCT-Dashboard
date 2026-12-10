"""OVERNIGHT BARS, AS THEIR OWN TIER (2026-12-09).

The chart's bar pipeline serves a US stock's regular and extended sessions and nothing else: one rule
(`extended_session`) removes every other row at the store, the serve path, the live gate and the client. That path is
the product's fast path and stays exactly as it is.

Overnight bars (`overnight_session`: 20:00 to 04:00 New York, data from 21:00) are read here instead, straight from the
vendor's minute aggregates, and returned as their own short series. A chart that shows the 24-hour view lays them
between the extended sessions; a chart that does not never asks. Because both ends of the overnight session are whole
hours, no intraday bucket up to four hours anchored at 20:00 ever mixes overnight and extended trades, so the two
series join by time with nothing to reconcile.

Only 1-minute and 5-minute bars are read; a longer timeframe is built from the 5-minute series by the caller.

What is kept: nothing durable. Finished sessions are cached in memory until the trading day changes; the session in
progress is re-read every few seconds while it is live. History starts 2026-12-06 21:00 ET: there is no consolidated
overnight tape before that.
"""
from __future__ import annotations

import threading
import time as _time
from datetime import date, timedelta

from api.services import extended_session, overnight_session
from api.services.cache import cache

TFS = ("1", "5")
#: Sessions returned when the caller names no depth, and the most it may ask for.
DEFAULT_SESSIONS = {"1": 3, "5": 20}
MAX_SESSIONS = {"1": 10, "5": 90}
#: The first overnight session on the consolidated tape ended in this trading day.
FIRST_DAY = date(2026, 12, 7)
LIVE_TTL_S = 8.0                           # the session in progress, while it is open
IDLE_TTL_S = 300.0                         # the newest session, once it has ended
HISTORY_TTL_S = 6 * 3600.0                 # finished sessions (the key names the trading day, so a new day re-reads)

_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def _lock(key: str) -> threading.Lock:
    with _locks_guard:
        lk = _locks.get(key)
        if lk is None:
            if len(_locks) > 4096:
                _locks.clear()
            lk = _locks[key] = threading.Lock()
        return lk


def supported(ticker: str) -> bool:
    """A US-listed name (the names the session rules govern). Crypto, FX, indexes and foreign listings: no."""
    return bool(ticker) and extended_session.applies(ticker)


def _fetch(ticker: str, tf: str, first: date, last: date) -> list[dict]:
    """The vendor's bars for the trading days [first, last], overnight rows only, oldest first.

    ⛔ THE VENDOR'S DATE IS A TRADING DAY, NOT A CALENDAR DAY (measured 2026-12-09): a range 12/08..12/09 began at
    12/07 21:00 ET and held nothing after 12/09 20:00, so the session in progress at 22:00 is under TOMORROW's date.
    The range is asked by trading day for that reason, and the rows are then judged by the one rule, never by the
    range."""
    from api.services import bars_fetch
    raw = bars_fetch._fetch_intraday_range(ticker, tf, first.isoformat(), last.isoformat(), raise_errors=True)
    return [b for b in raw if overnight_session.inside(b["t"])]


def _cached(key: str, ttl: float, build):
    hit = cache.get(key)
    if hit is not None:
        return hit
    with _lock(key):
        hit = cache.get(key)
        if hit is not None:
            return hit
        val = build()
        cache.set(key, val, ttl=ttl)
        return val


def get(ticker: str, tf: str, sessions: int | None = None, since: int | None = None, now: float | None = None) -> dict:
    """Overnight bars of `ticker` at `tf` ('1' or '5') for the most recent `sessions` overnight sessions.

    `since` (unix seconds): only bars at or after it (a chart that already holds the history asks for the tail).
    Raises ValueError for a timeframe or a name this tier does not serve, and lets a vendor failure through: the route
    answers it as a failure, never as "no bars"."""
    tk = (ticker or "").strip().upper()
    if tf not in TFS:
        raise ValueError(f"overnight bars are served at {' or '.join(TFS)} minutes")
    if not supported(tk):
        raise ValueError("no overnight session for this symbol")
    now = _time.time() if now is None else now
    want = max(1, min(int(sessions or DEFAULT_SESSIONS[tf]), MAX_SESSIONS[tf]))
    days = [d for d in overnight_session.recent_days(now, want) if d >= FIRST_DAY]
    live = overnight_session.inside(now)
    bars: list[dict] = []
    if days:
        newest, older = days[-1], days[:-1]
        if older and (since is None or since < (overnight_session.bounds(newest) or (0, 0))[0]):
            hk = f"overnight_hist::{tk}::{tf}::{older[0].isoformat()}::{older[-1].isoformat()}"
            bars.extend(_cached(hk, HISTORY_TTL_S, lambda: _fetch(tk, tf, older[0], older[-1])))
        tkey = f"overnight_tail::{tk}::{tf}::{newest.isoformat()}"
        bars.extend(_cached(tkey, LIVE_TTL_S if live else IDLE_TTL_S, lambda: _fetch(tk, tf, newest, newest)))
    if since is not None:
        bars = [b for b in bars if b["t"] >= int(since)]
    return {
        "ticker": tk, "tf": tf, "session": "overnight", "bars": bars,
        "live": bool(live),
        "trade_date": overnight_session.trade_date(now).isoformat(),
        "sessions": [d.isoformat() for d in days],
        "poll_s": LIVE_TTL_S if live else None,
    }
