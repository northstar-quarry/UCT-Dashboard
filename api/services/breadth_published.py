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
    """Is ``ticker`` one this read answers for: one of the 45 UCT symbols, or (lane D2, 2026-12-01) a Breadth Library
    identity of another universe (``US:A50``, ``NYSE:NH`` ...), served point in time or refused by name
    (``library_refusal``)? Anything else is not this read's."""
    t = (ticker or "").strip().upper()
    return t in bs.SYMBOLS or library_row(t) is not None


# ── ⭐⭐ LANE D2 (2026-12-01, the data-reach audit #4) THE BREADTH LIBRARY'S OTHER UNIVERSES, READ POINT IN TIME ──────────
#
# Members see the US: / NYSE: / NASDAQ: universes x every metric in breadth search and charts (``bs.library_rows``,
# published by ``BREADTH_LIBRARY_UNIVERSES``). A formula reads one as ``sym('US:A50', close)`` on this read (``?pit=1``):
# the chart's own series for that universe (``bs.build_breadth_bars``: its own store, never the UCT collector's), because
# each session's value is measured over THAT session's members (``breadth_universes`` source ``pit``: the US V2
# survivorship-free frame, the NYSE / Nasdaq venue ledger of the Exchange Breadth V1 authority), never today's list run
# back over the past. ⛔ A universe whose membership is not point in time is refused BY NAME (``library_refusal``): a
# universe of another source, and NYSE / Nasdaq while the exchange authority does not serve them (their only other rows
# are the V2 producer's TODAY-venue membership). So is a series not published right now.

#: The words a formula read of a library identity carries in its freshness block (``historyBasis``).
HISTORY_BASIS_PIT_MEMBERSHIP = "pit-membership"
REFUSE_NOT_PIT = ("{t} ({name}, {universe}) is measured over a universe whose membership is not point in time (UCT's "
                  "own universe is read through its UCT symbols, as UCT published them), so a formula never reads it")
REFUSE_EXCHANGE = ("{t} ({name}, {universe}) is point in time only from UCT's exchange breadth authority, which is not "
                   "serving {universe} right now, so a formula never reads it (never today's listings run back over "
                   "the past)")
REFUSE_UNPUBLISHED = ("{t} ({name}, {universe}) is not published to members right now, so a formula does not read it")


def library_row(ticker: str) -> Optional[dict]:
    """The Breadth Library row of a NON-UCT identity (``US:A50``), whatever its publication; None for anything else (a
    UCT symbol or alias, an ordinary ticker). The key test is pure (no disk) before any row is built."""
    t = (ticker or "").replace(" ", "").strip().upper()
    if not t or t in bs.SYMBOLS or t not in bs._library_keys():
        return None
    from api.services import breadth_universes as bu
    row = bs._library_index().get(t)
    if row is None or bu.normalize(row["universe"]) == bu.DEFAULT_UNIVERSE:
        return None
    return row


def library_refusal(ticker: str) -> Optional[str]:
    """Why a library identity is NOT read point in time right now (a clause the member reads), or None (it is read, or
    it is not a library identity at all)."""
    row = library_row(ticker)
    if row is None:
        return None
    from api.services import breadth_universes as bu
    uni = bu.normalize(row["universe"])
    words = {"t": row["symbol"], "name": row.get("name") or row["metric"], "universe": row.get("universe_label") or uni}
    if not bu.is_pit(uni):
        return REFUSE_NOT_PIT.format(**words)
    if uni in bu.EXCHANGE_UNIVERSE_IDS:
        try:
            from api.services import breadth_exchange_authority as ea
            served = ea.serves(uni)
        except Exception:                                   # noqa: BLE001 -- unreadable: not served
            served = False
        if not served:
            return REFUSE_EXCHANGE.format(**words)
    if not bs.is_published(uni, row["metric"]):
        return REFUSE_UNPUBLISHED.format(**words)
    return None


def library_history_words(row: dict) -> str:
    return (f"each session's value is measured over that session's own members ({row.get('universe_label')}: "
            f"{row.get('universe_description') or 'point-in-time membership'}), never today's list run back over the past")


def build_library_bars(sym: str, tf: str = "D", bars: int = 400) -> dict:
    """``{ticker, tf, bars, pit, freshness?, note?}`` for a library identity: the universe's own series, or a refusal
    by name with no bars."""
    req = (sym or "").strip().upper()
    tf = (tf or "D").upper()
    if tf not in ("D", "W", "M"):
        tf = "D"
    res = {"ticker": req, "tf": tf, "bars": [], "pit": True}
    row = library_row(req)
    if row is None:
        return res
    why = library_refusal(req)
    if why:
        res["note"] = f"Not served: {why}."
        return res
    got = bs.build_breadth_bars(row["symbol"], tf, bars) or {}
    res["bars"] = list(got.get("bars") or [])
    f = got.get("freshness") if isinstance(got.get("freshness"), dict) else None
    if f is None and res["bars"]:
        try:
            from api.services import data_freshness as df
            f = df.block(df.RULE_DAILY, res["bars"][-1]["t"], res["bars"][0]["t"])
        except Exception:                                   # noqa: BLE001
            f = None
    if f:
        f = dict(f)
        f["historyBasis"] = HISTORY_BASIS_PIT_MEMBERSHIP
        f["historyFrom"] = library_history_words(row)
        res["freshness"] = f
    if not res["bars"]:
        res["note"] = f"UCT holds no session of {row['symbol']} yet."
    return res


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
        # ⭐⭐ (lane D2) a Breadth Library identity of another universe: point in time by membership, or refused by name
        return build_library_bars(req, tf, bars) if library_row(req) is not None else res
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
