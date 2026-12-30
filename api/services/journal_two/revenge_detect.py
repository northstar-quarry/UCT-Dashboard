"""Journal 2.0 — pure revenge-trade detector (Journal A+ P5, Task A8).

A revenge flag is a trade that re-enters the SAME symbol shortly after a LOSING
trade on that symbol just closed — the classic tilt tell (loss + fast re-entry
on the scene of the loss = the >=2 corroborating signals). It is a MINUTES-apart
signal, so it needs real execution times: a trade is only considered when BOTH
its entry and its exit carry a real time component (`timeutil._is_date_only`
False). Date-only rows (bare dates / exact-UTC-midnight manual/CSV entries) are
skipped entirely — never flagged and never counted as "timed".

Pure + deterministic + side-effect-free: no DB, no clock, no mutation of inputs.
"""
from __future__ import annotations

from bisect import bisect_left, bisect_right
from collections import defaultdict
from typing import Any

from api.services.journal_two.timeutil import _is_date_only, _parse


def _timed_instant(iso: str | None):
    """Return the parsed datetime IFF `iso` carries a real execution time —
    else None (bare date, exact-UTC-midnight date-only, or unparseable)."""
    if not iso:
        return None
    dt = _parse(iso)
    if dt is None:
        return None
    if _is_date_only(iso, dt):
        return None
    return dt


timed_instant = _timed_instant


def _net(row: dict) -> float:
    """Net-of-fees P&L for the loss test; fall back to gross when net absent."""
    v = row.get("pnlDollarNet")
    if v is None:
        v = row.get("pnlDollar")
    return float(v or 0.0)


def is_loss(net: Any, result: Any = None) -> bool:
    """The one test of "a losing trade" for every discipline rule: the trade's STORED result is
    "Loss" (journal_two.measures: a breakeven the member marked is not a loss, whatever its fees
    made of the amount). Only a row with no stored result is read by the sign of its net."""
    if result in ("Win", "Loss", "BE"):
        return result == "Loss"
    return float(net or 0.0) < 0


def _ref(row: dict) -> str:
    """Stable annotation ref for a row (prefer the caller-supplied tradeRef)."""
    return str(row.get("tradeRef") or row.get("id"))


def detect(
    rows: list[dict[str, Any]],
    suppressed_pairs: frozenset[str] | set[str] = frozenset(),
    window_minutes: float = 60,
) -> dict[str, Any]:
    """Detect same-symbol revenge re-entries.

    Args:
      rows: trade dicts (each with ``symbol``, ``entry_date``/``exit_date`` ISO,
        ``pnlDollar``/``pnlDollarNet``, and an ``id``/``tradeRef``).
      suppressed_pairs: pair keys (``f"{prevRef}->{curRef}"``) the user dismissed
        as "not revenge" — excluded from ``flags``.
      window_minutes: max minutes between the prior trade's exit and this trade's
        entry for it to count as revenge (default 60).

    Returns ``{flags, timeComponentCoverage}`` where each flag is
    ``{symbol, prevTradeRef, tradeRef, minutesApart, pairKey}`` and
    ``timeComponentCoverage`` is ``{timed, total}`` — ``timed`` = rows usable by
    the detector (real time on BOTH entry and exit), ``total`` = all rows. When
    ``timed`` is tiny the FE can say "requires execution times".
    """
    total = len(rows)

    # Only rows with a real time on BOTH ends can participate — a revenge flag
    # needs the prior EXIT instant and this ENTRY instant.
    timed_rows: list[dict[str, Any]] = []
    for r in rows:
        entry_dt = _timed_instant(r.get("entry_date"))
        exit_dt = _timed_instant(r.get("exit_date"))
        if entry_dt is None or exit_dt is None:
            continue
        timed_rows.append({
            "ref": _ref(r),
            "symbol": r.get("symbol"),
            "entry_dt": entry_dt,
            "exit_dt": exit_dt,
            "net": _net(r),
            "result": r.get("result"),
        })
    timed = len(timed_rows)

    # Deterministic scan order: by entry instant, tie-break on ref.
    timed_rows.sort(key=lambda t: (t["entry_dt"], t["ref"]))

    # Each symbol's LOSING trades in the order they closed (of two closed at one moment, the one entered
    # first stays first), so the nearest one before an entry is looked up. Until 2026-12-30 every trade was
    # compared with every other: 10,000 trades took nine seconds.
    losses: dict[Any, list[dict[str, Any]]] = defaultdict(list)
    for t in timed_rows:
        if is_loss(t["net"], t["result"]):
            losses[t["symbol"]].append(t)
    closes: dict[Any, list] = {}
    for symbol, lost in losses.items():
        lost.sort(key=lambda t: t["exit_dt"])
        closes[symbol] = [t["exit_dt"] for t in lost]

    window = float(window_minutes)
    flags: list[dict[str, Any]] = []
    for cur in timed_rows:
        # Nearest prior same-symbol LOSING trade that closed at/before this entry
        # and within the window (smallest gap = largest prior exit_dt).
        lost, ends = losses.get(cur["symbol"], []), closes.get(cur["symbol"], [])
        best_prev = None
        best_gap = None
        i = bisect_right(ends, cur["entry_dt"])
        while i and best_prev is None:
            gap = (cur["entry_dt"] - ends[i - 1]).total_seconds() / 60.0
            if gap > window:
                break
            first = bisect_left(ends, ends[i - 1], 0, i)
            # a trade is never its own "trade before"
            best_prev = next((t for t in lost[first:i] if t["ref"] != cur["ref"]), None)
            best_gap = gap
            i = first
        if best_prev is None:
            continue
        pair_key = f"{best_prev['ref']}->{cur['ref']}"
        if pair_key in suppressed_pairs:
            continue
        flags.append({
            "symbol": cur["symbol"],
            "prevTradeRef": best_prev["ref"],
            "tradeRef": cur["ref"],
            "minutesApart": round(best_gap, 2),
            "pairKey": pair_key,
        })

    return {
        "flags": flags,
        "timeComponentCoverage": {"timed": timed, "total": total},
    }


# ── Per-ET-day tilt signal (shared by analytics + calendar) ──────────────────
#
# A "tilt day" is a day the trader lost control of process: it carries a revenge
# flag OR a rapid loss cluster (>=3 consecutive losing trades ordered by exit
# time). This is the SINGLE source of the tilt rule — both the Analytics
# psychology section (`analytics._psychology_section`) and the Calendar day-cell
# glyph (`calendar.get_calendar`) call `tilt_days_for_rows`, so the two surfaces
# can never disagree about which days were tilt days.


def _tilt_day_key(p: dict[str, Any]) -> str | None:
    """The ET trading day for a trade: the stamped spine day when present, else
    the exit_date's calendar date (YYYY-MM-DD)."""
    d = p.get("trading_day_et")
    if d:
        return d
    ed = p.get("exit_date")
    return ed[:10] if ed else None


def _tilt_sort_key(p: dict[str, Any]) -> tuple:
    """Chronological order within a day: exit instant → entry instant → ref.
    The leading tier keeps a timeless fallback from comparing against floats."""
    for field in ("exit_date", "entry_date"):
        dt = _parse(p.get(field))
        if dt is not None:
            return (0, dt.timestamp(), p["tradeRef"])
    return (1, 0.0, p["tradeRef"])


def tilt_days_for_rows(
    rows: list[dict[str, Any]],
    revenge_flags: list[dict[str, Any]] | None = None,
) -> dict[str, int]:
    """Per-ET-day tilt signal → ``{'YYYY-MM-DD': level}``.

    A day earns ``level`` 1 when it carries a revenge flag OR a run of >=3
    consecutive losing trades (ordered by exit time — a rapid loss cluster).
    Days are keyed by ``trading_day_et`` when stamped, else ``exit_date[:10]``.

    Each row is a trade dict with ``tradeRef``, ``symbol``, ``entry_date`` /
    ``exit_date`` ISO, ``trading_day_et``, ``result``, and ``pnlDollar`` /
    ``pnlDollarNet`` (the same shape ``detect`` consumes).

    ``revenge_flags`` may be passed pre-computed — e.g. with the user's dismissed
    pairs already suppressed (the psychology section threads them). When None,
    revenge is detected over ``rows`` here, so a caller that only needs tilt (the
    calendar) has a single entry point and never re-implements the rule.
    """
    if revenge_flags is None:
        revenge_flags = detect(rows)["flags"]

    by_day: dict[str, int] = {}

    # (1) Any day holding a revenge-flagged (current) trade.
    ref_to_day = {
        p["tradeRef"]: _tilt_day_key(p) for p in rows if _tilt_day_key(p)
    }
    for f in revenge_flags:
        d = ref_to_day.get(f["tradeRef"])
        if d:
            by_day[d] = 1

    # (2) Any day with a run of >=3 consecutive losing trades.
    days: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for p in rows:
        d = _tilt_day_key(p)
        if d:
            days[d].append(p)
    for d, trades in days.items():
        run = 0
        for t in sorted(trades, key=_tilt_sort_key):
            if t["result"] == "Loss":
                run += 1
                if run >= 3:
                    by_day[d] = 1
                    break
            else:
                run = 0

    return by_day
