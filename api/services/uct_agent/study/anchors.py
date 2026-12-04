"""EVENT-ANCHORED date bounds (2026-12-04): resolving a plan's anchor ("the 2020 low", "the last 10% correction") to a
session, deterministically, from the symbol's stored daily closes. The model never computes the date.

  {"anchor": "low" | "high", "in": "YYYY" | "YYYY-MM", "symbol"?: T}
  {"anchor": "correction", "depth": N, "point"?: "peak" | "low", "symbol"?: T}

* SERIES: price.daily `close` of `symbol` (default DEFAULT_SYMBOL, SPY: the S&P 500 stand-in, disclosed by present), read
  through study/series.load: the same held-only, bounded, finalized loader every study step uses (0 provider calls).
* LOW / HIGH: the session with the lowest / highest close in the window. The window must lie wholly inside the stored
  history (its first NYSE session on or after the first stored close) with NO session of it missing from the store,
  else nothing is known about its extreme: FAIL CLOSED. A window still open (it runs past the latest completed
  session) resolves "so far", and says so. The extreme on more than one session (closes equal to 8 places) is NOT
  ambiguous (owner 2026-12-04): the FIRST session at it, stated "first reached <date>".
* CORRECTION: a running peak (a close at or above it becomes the new peak); a close depth% or more below the peak opens
  a correction; its low is the lowest close until a close gets back to the peak. The LAST one over the stored history
  is used; still open, it is "the current N% correction, ongoing since <peak>" (its low "so far"). With no `point` it
  is AMBIGUOUS (its peak or its low?): ask, both dates in the question. Every NYSE session from its run-up's start (the
  last stored close strictly above the peak's, else the first stored session) to the last stored close must be held (a
  gap could hide a higher peak, move its low or hide a later correction): FAIL CLOSED, naming that span.
* FAIL CLOSED everywhere else: unreadable series, no sessions, no correction of that depth.
* VALUE-FREE CHOICES: an ask's choices are words only (no date, no price), because a pick is sent back as the member's
  message; the dates are in the question, which only the member reads.
Logs carry no value.
"""
from __future__ import annotations

from typing import Any, Optional

from api.services.uct_agent import date_bounds as DB

DEFAULT_SYMBOL = "SPY"
#: closes are compared at this many places (study/conditions.PRECISION_DP), so a tie is a tie in the stored figures
PRECISION_DP = 8


class Unresolved(Exception):
    """kind: "ask" (ambiguous; `choices` are value-free words) or "refuse" (fail closed)."""

    def __init__(self, kind: str, detail: str, choices: Optional[list] = None):
        super().__init__(detail)
        self.kind, self.detail, self.choices = kind, detail, list(choices or [])


def symbol_of(a: dict) -> str:
    from api.services.market_intel import price_reads
    return price_reads.normalize_symbol(a.get("symbol") or DEFAULT_SYMBOL) or DEFAULT_SYMBOL


def series_ref(a: dict) -> dict:
    return {"ds": "price.daily", "key": {"symbol": symbol_of(a)}, "field": "close"}


def anchors_of(dates: Any) -> list:
    """[(side key, anchor dict)] in a plan's dates."""
    return [(k, v) for k, v in (dates or {}).items() if DB.is_anchor(v)] if isinstance(dates, dict) else []


def _fmt(d: str) -> str:
    from api.services.uct_agent.study.display import fmt_date
    return fmt_date(d)


def _window_words(w: str) -> str:
    p = DB.abs_parts(w)
    if p[1] is None:
        return str(p[0])
    from api.services.uct_agent.study.display import _MONTHS
    return f"{_MONTHS[p[1] - 1]} {p[0]}"


def label(a: dict) -> str:
    """The anchor in words, value-free: "2020 low", "Mar 2020 high", "low of the last 10% correction"."""
    if a["anchor"] == "correction":
        return f"{a.get('point', 'peak')} of the last {a['depth']}% correction" if a.get("point") else \
            f"last {a['depth']}% correction"
    return f"{_window_words(a['in'])} {a['anchor']}"


def _closes(a: dict, now=None) -> tuple:
    from api.services.uct_agent.study import series as S
    t, err = S.load(series_ref(a), now=now)
    if err:
        raise Unresolved("refuse", f"{symbol_of(a)}'s price history can't be read right now, so the "
                                   f"{label(a)} can't be placed ({err.get('code')})")
    rows = [(r["date"], r["close"]) for r in t.rows if isinstance(r.get("close"), (int, float))]
    if not rows:
        raise Unresolved("refuse", f"{symbol_of(a)} has no stored closes, so the {label(a)} can't be placed")
    info = next(iter(t.meta["datasets"].values()))
    return rows, info["today"]


def _q(x: float) -> float:
    return round(x, PRECISION_DP)


def _extreme(a: dict, rows: list, latest: str) -> tuple:
    from api.services.uct_agent.study import today as T
    p = DB.abs_parts(a["in"])
    lo, hi = DB.first_day(*p).isoformat(), DB.last_day(*p).isoformat()
    sym, words = symbol_of(a), label(a)
    cal = [d for d in T.calendar_through(latest) if lo <= d <= hi]
    if not cal:
        raise Unresolved("refuse", f"no {sym} sessions are held in {_window_words(a['in'])}, so its {a['anchor']} "
                                   "can't be placed")
    if cal[0] < rows[0][0]:
        raise Unresolved("refuse", f"{sym}'s stored history starts on {_fmt(rows[0][0])}, after the start of "
                                   f"{_window_words(a['in'])}, so the {words} can't be known")
    held = {d: c for d, c in rows if lo <= d <= hi}
    missing = [d for d in cal if d not in held]
    if missing:
        raise Unresolved("refuse", f"{len(missing)} session(s) of {_window_words(a['in'])} are missing from {sym}'s "
                                   f"stored history, so the {words} can't be known")
    best = (min if a["anchor"] == "low" else max)(_q(c) for c in held.values())
    on = [d for d in cal if _q(held[d]) == best]
    # a TIE is the first session at the extreme, stated as "first reached" (owner 2026-12-04: never asked)
    return {"on": on[0], "so_far": hi > latest, "tied": len(on) > 1}


def _runup_start(rows: list, peak_i: int) -> str:
    """The RUN-UP to a peak (AUDIT-2 ruling 2026-12-04): from the last stored close STRICTLY ABOVE the peak's close
    before it, else the first stored session. A running peak is the highest close so far, so on the correction scan
    this is the first stored session: the whole history before the peak is relied on."""
    pc = _q(rows[peak_i][1])
    return next((rows[j][0] for j in range(peak_i - 1, -1, -1) if _q(rows[j][1]) > pc), rows[0][0])


def _correction(a: dict, rows: list, latest: str) -> tuple:
    sym, depth = symbol_of(a), a["depth"]
    peak, cur, out = 0, None, []
    for i, (_d, c) in enumerate(rows):
        if _q(c) >= _q(rows[peak][1]):
            cur, peak = None, i
            continue
        if cur is None and _q(c / rows[peak][1] - 1.0) <= _q(-depth / 100.0):
            cur = [peak, i]
            out.append(cur)
        elif cur is not None and _q(c) < _q(rows[cur[1]][1]):
            cur[1] = i
    if not out:
        raise Unresolved("refuse", f"{sym}'s stored history (from {_fmt(rows[0][0])}) holds no decline of {depth}% or "
                                   "more, so there is no such correction to start from")
    pk, lo = rows[out[-1][0]][0], rows[out[-1][1]][0]
    # ⛔ NO GAP over the span the answer relies on (AUDIT-2 NO-GO + ruling, 2026-12-04): from the run-up's start
    # (_runup_start) through the last correction's peak to the last stored close, every NYSE session must be held. A
    # missing one could be a higher peak, move its low, hide its recovery, or hide a LATER correction (so "the last"
    # would be wrong): FAIL CLOSED, naming the span.
    from api.services.uct_agent.study import today as T
    held, start, end = {d for d, _c in rows}, _runup_start(rows, out[-1][0]), rows[-1][0]
    missing = [d for d in T.calendar_through(latest) if start <= d <= end and d not in held]
    if missing:
        raise Unresolved("refuse", f"{len(missing)} session(s) between {_fmt(start)} and {_fmt(end)} are missing from "
                                   f"{sym}'s stored history, so the {label(a)} can't be placed")
    # still OPEN (no close back at the peak): "the current N% correction, ongoing since <peak>" (owner 2026-12-04)
    ongoing = cur is not None
    point = a.get("point")
    if point is None:
        q = (f"The current {depth}% correction in {sym}, ongoing since its peak on {_fmt(pk)}, has its low so far on "
             f"{_fmt(lo)}" if ongoing else
             f"The last {depth}% correction in {sym} ran from its peak on {_fmt(pk)} to its low on {_fmt(lo)}")
        raise Unresolved("ask", q + ": should the dates start from its peak or its low?",
                         [f"Since the peak of the last {depth}% correction", f"Since the low of the last {depth}% correction"])
    return {"on": pk if point == "peak" else lo, "so_far": ongoing and point == "low", "ongoing": ongoing, "peak": pk}


def resolve_one(a: dict, now=None) -> dict:
    """{"on": ISO session, "so_far": bool, "symbol": T, and "tied" (low / high) or "ongoing" + "peak" (correction)},
    or raises Unresolved."""
    rows, latest = _closes(a, now)
    r = _correction(a, rows, latest) if a["anchor"] == "correction" else _extreme(a, rows, latest)
    return {**r, "symbol": symbol_of(a)}


def resolve(dates: Any, now=None) -> tuple:
    """(concrete dates with every anchor replaced by its session's ISO date, [anchor records]) or raises Unresolved.
    `from` / `to` include the anchor's session and `after` / `before` exclude it (date_bounds' own day-level rule)."""
    if not anchors_of(dates):
        return dates, []
    out, recs = dict(dates), []
    for side, a in anchors_of(dates):
        r = resolve_one(a, now)
        out[side] = r["on"]
        rec = {"side": side, "anchor": a["anchor"], **r}
        rec.update({k: a[k] for k in ("in", "depth", "point") if k in a})
        recs.append(rec)
    lo, hi = DB.static(out)
    if lo and hi and lo > hi:
        raise Unresolved("refuse", "those dates are empty once the event is placed: the start is after the end")
    return out, recs
