"""The condition language over SERIES (design §2.4, the `find` half; table-column conditions are `where.py`).

  cond := {"all": [cond…]} | {"any": [cond…]} | {"not": cond} | leaf
  leaf := {"s": <input name>, "op": lt|lte|gt|gte|eq|between|cross_above|cross_below, "v": number | [lo, hi]}

* ALIGNMENT follows event_study's rules, COPIED here (AUDIT S2b: event_study.py belongs to another team, so the study
  layer depends on nothing private there): a session series is dated by session; an as_of series steps forward from
  its publication day with no look-ahead and becomes a gap past its staleness limit. A parity test pins the copy to
  event_study's behaviour on shared vectors.
* THREE-VALUED: a leaf over an unknown session is unknown; an unknown session NEVER qualifies and ENDS a run.
  A crossing needs both the session and the previous observation known (for an as_of series, only a publication
  session can cross).
* The study span is where every input is known; the answer states it. Bounded: ≤6 leaves, depth ≤3.
"""
from __future__ import annotations

import math
from typing import Any, Optional

LEAF_OPS = ("lt", "lte", "gt", "gte", "eq", "between", "cross_above", "cross_below", "thrust")
#: THRUST (P3 breadth thrust, 2026-12-04): {s, op: thrust, v: [a, b], within: N} is TRUE on the session x first reaches
#: b or more (the previous session below b) when x stood at a or less on one of the N sessions before it, every session
#: from that one through this one known. Point in time: it reads this session and earlier ones only. An unknown session
#: inside the look-back before an a-or-less session is found makes it UNKNOWN (never an event).
MAX_THRUST_WITHIN = 60
#: values and thresholds are compared at this many decimal places (AUDIT S2b): a change built as exactly −5% (a close
#: of 95 after 100) is −5.000000000000004 in floating point and must still qualify under `lte −5`
PRECISION_DP = 8


def _q(x: float) -> float:
    return round(x, PRECISION_DP)
MAX_LEAVES = 6
MAX_DEPTH = 3


def _num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def check(cond: Any, inputs: set) -> Optional[str]:
    leaves = []

    def walk(c, depth):
        if depth > MAX_DEPTH:
            return "the condition is nested too deeply"
        if not isinstance(c, dict) or not c:
            return "a condition must be an object {s, op, v} (s names one of this step's inputs)"
        if len(c) == 1 and next(iter(c)) in ("all", "any"):
            k = next(iter(c))
            if not isinstance(c[k], list) or not 1 <= len(c[k]) <= MAX_LEAVES:
                return f"{k} takes one to {MAX_LEAVES} conditions"
            return next((w for w in (walk(x, depth + 1) for x in c[k]) if w), None)
        if set(c) == {"not"}:
            return walk(c["not"], depth + 1)
        if c.get("op") == "thrust":
            if set(c) != {"s", "op", "v", "within"}:
                return "a thrust leaf is {s, op: thrust, v: [from, to], within: N}"
        elif set(c) != {"s", "op", "v"}:
            miss, extra = sorted({"s", "op", "v"} - set(c)), sorted(str(k)[:24] for k in set(c) - {"s", "op", "v"})
            return ("a condition leaf is {s, op, v}" + (f"; add {', '.join(miss)}" if miss else "")
                    + (f" (not {', '.join(extra[:4])})" if extra else ""))
        leaves.append(c)
        if c["s"] not in inputs:
            return (f"the condition names {str(c['s'])[:24]!r}, which is not an input of this step "
                    f"(inputs: {', '.join(sorted(map(str, inputs)))})")
        if c["op"] not in LEAF_OPS:
            return f"unknown condition op {str(c['op'])[:24]!r} (ops: {', '.join(sorted(LEAF_OPS))})"
        if c["op"] == "thrust":
            ok = isinstance(c["v"], list) and len(c["v"]) == 2 and all(_num(x) for x in c["v"]) and c["v"][0] < c["v"][1]
            if not ok:
                return "thrust takes v: [from, to] with from below to"
            w = c["within"]
            if not (isinstance(w, int) and not isinstance(w, bool) and 1 <= w <= MAX_THRUST_WITHIN):
                return f"thrust within is 1 to {MAX_THRUST_WITHIN} sessions"
            return None
        if c["op"] == "between":
            ok = isinstance(c["v"], list) and len(c["v"]) == 2 and all(_num(x) for x in c["v"]) and c["v"][0] <= c["v"][1]
            return None if ok else "between takes [low, high]"
        return None if _num(c["v"]) else f"{c['op']} takes a number"

    why = walk(cond, 1)
    if why:
        return why
    return f"at most {MAX_LEAVES} condition leaves" if len(leaves) > MAX_LEAVES else None


def inputs_of(cond: Any) -> set:
    out = set()
    if isinstance(cond, dict):
        for k in ("all", "any"):
            for x in cond.get(k) or ():
                out |= inputs_of(x)
        if "not" in cond:
            out |= inputs_of(cond["not"])
        if isinstance(cond.get("s"), str):
            out.add(cond["s"])
    return out


def _level(op: str, v: float, thr) -> bool:
    v = _q(v)
    if op == "between":
        return _q(thr[0]) <= v <= _q(thr[1])
    thr = _q(thr)
    return {"lt": v < thr, "lte": v <= thr, "gt": v > thr, "gte": v >= thr, "eq": v == thr}[op]


def thrust_truth(leaf: dict, cal: list, known: dict, pubs: Optional[set] = None) -> dict:
    """session -> True / False / None for a thrust leaf (see MAX_THRUST_WITHIN's comment). Point in time."""
    lo, hi = _q(leaf["v"][0]), _q(leaf["v"][1])
    n, out = leaf["within"], {}
    for i, d in enumerate(cal):
        v = known.get(d)
        p = known.get(cal[i - 1]) if i > 0 else None
        if v is None or p is None:
            out[d] = None
            continue
        if pubs is not None and d not in pubs:
            out[d] = False
            continue
        if not (_q(v) >= hi > _q(p)):
            out[d] = False
            continue
        res = False
        for j in range(i - 1, max(-1, i - 1 - n), -1):
            x = known.get(cal[j])
            if x is None:
                res = None
                break
            if _q(x) <= lo:
                res = True
                break
        if res is False and i - n < 0:
            res = None                       # the look-back runs past the span: unknown, never an event
        out[d] = res
    return out


def _leaf_truth(leaf: dict, cal: list, known: dict, pubs: Optional[set]) -> dict:
    if leaf["op"] == "thrust":
        return thrust_truth(leaf, cal, known, pubs)
    out, prev = {}, None
    op, thr = leaf["op"], leaf["v"]
    for d in cal:
        v = known.get(d)
        if v is None:
            out[d], prev = None, None
            continue
        observed = pubs is None or d in pubs
        if op in ("cross_above", "cross_below"):
            if prev is None:
                out[d] = None if observed else False
            else:
                p, x, t = _q(prev), _q(v), _q(thr)
                out[d] = bool(observed and ((p <= t < x) if op == "cross_above" else (p >= t > x)))
        else:
            out[d] = _level(op, v, thr)
        if observed:
            prev = v
    return out


def truth(cond: dict, cal: list, aligned: dict) -> dict:
    """session -> True / False / None over `cal`. `aligned[name] = (known by session, publication set or None)`."""
    if "all" in cond or "any" in cond:
        parts = [truth(c, cal, aligned) for c in cond.get("all") or cond.get("any")]
        out = {}
        for d in cal:
            vals = [p[d] for p in parts]
            if "all" in cond:
                out[d] = False if False in vals else (None if None in vals else True)
            else:
                out[d] = True if True in vals else (None if None in vals else False)
        return out
    if "not" in cond:
        inner = truth(cond["not"], cal, aligned)
        return {d: (None if v is None else not v) for d, v in inner.items()}
    known, pubs = aligned[cond["s"]]
    return _leaf_truth(cond, cal, known, pubs)


def align(series_rows: list, alignment: str, max_staleness_days, cal: list) -> tuple:
    """(session -> value known at that session's close (None = gap), publication sessions or None).

    A copy of event_study._align's rules (2026-11-28): a `session` series is looked up by session; an `as_of` series
    steps forward from each publication day, the first session on or after it is a publication session (the only
    sessions a new observation, or a crossing, can occur on), and a value older than `max_staleness_days` is a gap."""
    from datetime import date
    rows = series_rows
    if alignment == "session":
        m = dict(rows)
        return {d: m.get(d) for d in cal}, None
    out, pubs, j, cur = {}, set(), -1, None
    for d in cal:
        moved = False
        while j + 1 < len(rows) and rows[j + 1][0] <= d:
            j += 1
            cur = rows[j]
            moved = True
        if moved:
            pubs.add(d)
        if cur is None:
            out[d] = None
        elif max_staleness_days is not None and (date.fromisoformat(d) - date.fromisoformat(cur[0])).days > max_staleness_days:
            out[d] = None
        else:
            out[d] = cur[1]
    return out, pubs
