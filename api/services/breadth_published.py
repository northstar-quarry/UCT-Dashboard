"""UCT's own breadth, regime and sentiment series AS UCT PUBLISHED THEM, each session's value from that session.

⭐⭐ WHY (2026-11-29, the Unit 2 point-in-time fix). E106 Unit 2 put the 45 UCT breadth pseudo-tickers
(``breadth_symbols.SYMBOLS``) into the formula vocabulary, read as ``sym(<symbol>, close)`` on ``/api/bars``. That path
is the CHART's series, and the chart deliberately reaches back years with values nobody knew on the day:

  * the reconstructed close-basis history (``breadth_daily_ohlc``, source ``close_recon``; ``_reconstructed`` rows of the
    Monitor's deep read), recomputed from price history for every session before the collector started;
  * the UCT Exposure Rating rebuilt by the model for every session before the Morning Wire published it
    (``breadth_uct_exposure_model``: rows marked ``uct_exposure_model``);
  * the derived-series fill from that deep history, the 20/150-day SMA readings the collector never measured
    (``breadth_symbols._DERIVED_FILL`` / ``breadth_monitor._apply_extra_ma``), and under the V2 authority the frozen
    artifact built on 2026-09-29 for 2026-03-23..09-24.

A FORMULA reading any of those dates sees a value from the future of that date: look-ahead, a wrong value. This module
is the read a formula gets instead (``/api/bars/<symbol>?pit=1``): ONLY the collector's own record, and only a session
that record shows was written on its session.

⭐ WHAT IS PLACED, AND THE STORE MARK EACH RULE READS (no hand-written date list):

  1. A session exists only where the collector wrote a row (``breadth_snapshots``). Everything before the first such row
     is reconstructed history, and is never read.
  2. The row was RECORDED LIVE: its ``created_at`` (the instant the row was written, UTC; a rewrite that changes the
     session's membership re-stamps it, ``breadth_monitor.store_snapshot``) is no later than the session after it. A row
     written later than that is a backfill, or a late rewrite whose value is not the one published that day: absent.
  3. The value is the row's own (``breadth_snapshot_numeric``), derived by the Monitor's own derivation
     (``breadth_monitor._derive_ascending``) over the collector's rows alone: no authority overlay, no model fill, no
     reconstructed store, no deep fill.
  4. A row marked reconstructed (``_reconstructed``) is never a value; a rating the model filled (``uct_exposure_model``)
     is never the Exposure Rating's, which asks its owner (``breadth_uct_exposure_model.is_published_rating``, the one
     predicate Units 5-7 read too: the Morning Wire's current formula, published from its CUTOVER).

Before the first placed session the series is empty, and its ``freshness`` block (``data_freshness``) names where its
history begins and why (``historyBasis: published`` and ``historyFrom``, the member's words).

⛔ UCTHS (the Breadth Health Score) HAS NO RECORD OF WHAT WAS PUBLISHED WHEN: the score is never stored, it is computed
on every read by the score's current formula (``breadth_monitor._compute_breadth_score``). So its history begins at the
first row known to be live, and its words say so: each session's score is today's formula over that session's live
record, not a stored published score.
"""
from __future__ import annotations

import math
from datetime import date
from typing import Optional

from api.services import breadth_symbols as bs

#: The ``freshness.historyBasis`` of a series read from UCT's published record (browser: ``secondaryBars.js``).
HISTORY_BASIS = "published"
#: Cache key, under the prefix every collector write drops (``breadth_monitor.store_snapshot`` / ``patch_fields``).
_CACHE_KEY = "breadth_history_published_v1"
_CACHE_TTL = 300

#: Metrics whose stored value is not a published value at all (computed on every read by the current formula).
NO_PUBLISHED_RECORD = ("breadth_score",)


def serves(ticker: str) -> bool:
    """Is ``ticker`` one of the 45 UCT symbols this read answers for? (A namespaced library identity is not.)"""
    return (ticker or "").strip().upper() in bs.SYMBOLS


def _finite(v) -> Optional[float]:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _next_session(day: str) -> Optional[str]:
    from api.services import data_freshness as df
    try:
        return df.next_session(date.fromisoformat(day)).isoformat()
    except (TypeError, ValueError):
        return None


def recorded_live(day: str, created_at) -> bool:
    """Was the collector's row for session ``day`` written on its session, by the session after it at the latest?"""
    stamp = str(created_at or "")[:10]
    nxt = _next_session(day)
    return bool(stamp) and nxt is not None and stamp <= nxt


def _collector_rows() -> list:
    """The collector's rows, oldest first: ``{date, _created_at, _live, ...metrics}`` derived by the Monitor's own
    derivation over these rows alone. ``[]`` when the store cannot be read."""
    from api.services import breadth_monitor as bm
    try:
        with bm._conn() as c:
            stamps = [(r["date"], r["created_at"]) for r in
                      c.execute("SELECT date, created_at FROM breadth_snapshots ORDER BY date").fetchall()]
            by_date, _fallbacks = bm._metrics_for_dates(c, [d for d, _ in stamps])
    except Exception:
        return []
    rows = []
    for d, created in stamps:
        m = dict(by_date.get(d) or {})
        m["date"] = d
        m["_created_at"] = created
        m["_live"] = recorded_live(d, created)
        rows.append(m)
    bm._derive_ascending(rows, 0)
    return rows


def collector_rows() -> list:
    from api.services.cache import cache
    hit = cache.get(_CACHE_KEY)
    if hit is not None:
        return hit
    rows = _collector_rows()
    cache.set(_CACHE_KEY, rows, ttl=_CACHE_TTL)
    return rows


def published_value(row: dict, metric: str) -> Optional[float]:
    """The value ``row`` published for ``metric`` on its session, or None (not live, marked rebuilt, or blank)."""
    from api.services import breadth_uct_exposure_model as uxm
    if not row.get("_live") or row.get("_reconstructed"):
        return None
    # the model's mark names ITS field: a filled rating is never a value, the row's other metrics stand
    if metric == "uct_exposure" and not uxm.is_published_rating(row):
        return None
    return _finite(row.get(metric))


def published_series(metric: str, rows: Optional[list] = None) -> list:
    """``[(date, value)]`` oldest first: every session ``metric`` was published on, with the value published."""
    out = []
    for r in collector_rows() if rows is None else rows:
        v = published_value(r, metric)
        if v is not None:
            out.append((r["date"], v))
    return out


def history_words(metric: str) -> str:
    """Why the series' history begins where it does, in the member's words (no em dashes: UI text)."""
    if metric in NO_PUBLISHED_RECORD:
        return ("the first session UCT's collector recorded live. UCT keeps no record of the score it published each "
                "session, so each value is the score's current formula over that session's live record")
    if metric == "uct_exposure":
        return ("the first session the Morning Wire published the current rating; values rebuilt for earlier sessions "
                "are never read")
    return ("the first session UCT published it live; values reconstructed or rebuilt for earlier sessions are never "
            "read")


def _bodies(points: list) -> list:
    """Close-to-close daily candles (the chart's own shape for a series with no observed range)."""
    out, prev = [], None
    for d, v in points:
        o = v if prev is None else prev
        out.append({"t": d, "o": round(o, 4), "h": round(max(o, v), 4), "l": round(min(o, v), 4),
                    "c": round(v, 4), "v": 0})
        prev = v
    return out


def build_bars(sym: str, tf: str = "D", bars: int = 400) -> dict:
    """``{ticker, tf, bars, freshness?, note?}``: the series as UCT published it, the developing session appended."""
    req = (sym or "").strip().upper()
    tf = (tf or "D").upper()
    if tf not in ("D", "W", "M"):
        tf = "D"
    metric = bs._METRIC_OF.get(req)
    res = {"ticker": req, "tf": tf, "bars": [], "pit": True}
    if not metric:
        return res
    daily = _bodies(published_series(metric))
    body = bs._append_today_candle(daily, metric) if daily else daily
    series = bs._resample(body, tf) or []
    if bars and len(series) > bars:
        series = series[-bars:]
    res["bars"] = series
    if not body:
        res["note"] = (f"UCT has not yet published {bs.SYMBOLS[req]['name']} live on any session it holds, "
                       "and values reconstructed or rebuilt for earlier sessions are never read")
        return res
    try:
        from api.services import data_freshness as df
        f = df.block(df.RULE_DAILY, body[-1]["t"], body[0]["t"])
    except Exception:
        f = None
    if f:
        f["historyBasis"] = HISTORY_BASIS
        f["historyFrom"] = history_words(metric)
        res["freshness"] = f
    return res
