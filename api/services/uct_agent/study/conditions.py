"""The condition language over SERIES (design §2.4, the `find` half; table-column conditions are `where.py`).

  cond := {"all": [cond…]} | {"any": [cond…]} | {"not": cond} | leaf
  leaf := {"s": <input name>, "op": lt|lte|gt|gte|eq|between|cross_above|cross_below, "v": number | [lo, hi]}

* ALIGNMENT is event_study's own (`event_study.align`, one source of truth): a session series is dated by session; an
  as_of series steps forward from its publication day with no look-ahead and becomes a gap past its staleness limit.
* THREE-VALUED: a leaf over an unknown session is unknown; an unknown session NEVER qualifies and ENDS a run.
  A crossing needs both the session and the previous observation known (for an as_of series, only a publication
  session can cross).
* The study span is where every input is known; the answer states it. Bounded: ≤6 leaves, depth ≤3.
"""
from __future__ import annotations

import math
from typing import Any, Optional

LEAF_OPS = ("lt", "lte", "gt", "gte", "eq", "between", "cross_above", "cross_below")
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
            return "a condition must be an object"
        if len(c) == 1 and next(iter(c)) in ("all", "any"):
            k = next(iter(c))
            if not isinstance(c[k], list) or not 1 <= len(c[k]) <= MAX_LEAVES:
                return f"{k} takes one to {MAX_LEAVES} conditions"
            return next((w for w in (walk(x, depth + 1) for x in c[k]) if w), None)
        if set(c) == {"not"}:
            return walk(c["not"], depth + 1)
        if set(c) != {"s", "op", "v"}:
            return "a condition leaf is {s, op, v}"
        leaves.append(c)
        if c["s"] not in inputs:
            return f"the condition names {c['s']!r}, which is not an input of this step"
        if c["op"] not in LEAF_OPS:
            return f"unknown condition op {c['op']!r}"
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
    if op == "between":
        return thr[0] <= v <= thr[1]
    return {"lt": v < thr, "lte": v <= thr, "gt": v > thr, "gte": v >= thr, "eq": v == thr}[op]


def _leaf_truth(leaf: dict, cal: list, known: dict, pubs: Optional[set]) -> dict:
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
                out[d] = bool(observed and ((prev <= thr < v) if op == "cross_above" else (prev >= thr > v)))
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
    """event_study's alignment, reused (`event_study.align`)."""
    from api.services.market_intel import event_study
    return event_study.align({"rows": series_rows, "alignment": alignment, "max_staleness_days": max_staleness_days},
                             list(cal))
