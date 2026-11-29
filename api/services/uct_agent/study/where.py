"""The condition language over TABLE COLUMNS (design §2.4, the `filter` / `exclude` half; series conditions are S2b).

  cond := {"all": [cond…]} | {"any": [cond…]} | {"not": cond} | leaf
  leaf := {"s": <column>, "op": lt|lte|gt|gte|eq|ne|between|within|unknown, "v": number | [lo, hi] | {"from", "to"} | str}

THREE-VALUED (Kleene). A leaf over a missing / None cell is UNKNOWN, never false: `not unknown` is unknown, and `all`
/ `any` follow Kleene logic. That is what lets `exclude` KEEP and COUNT the unknown rows instead of dropping them
silently (AUDIT H-a; the screener's NOT(...) drops NULLs). Bounded: ≤6 leaves, depth ≤3, no regex, no code.
`within` compares a date column to an absolute window `{"from": "YYYY-MM-DD", "to": "YYYY-MM-DD"}` (inclusive), or to a
relative window token (`this_week`, `next_week`; study/weeks.py), which `resolve_windows` turns into dates by code on
the NYSE calendar before anything is evaluated (S5). The model never computes the dates.
"""
from __future__ import annotations

import math
from datetime import date
from typing import Any, Optional

OPS = ("lt", "lte", "gt", "gte", "eq", "ne", "between", "within", "unknown")
MAX_LEAVES = 6
MAX_DEPTH = 3


def _num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _iso(v) -> bool:
    if not isinstance(v, str) or len(v) != 10:
        return False
    try:
        date.fromisoformat(v)
        return True
    except ValueError:
        return False


def check(cond: Any, columns: Optional[set] = None) -> Optional[str]:
    """None when the condition is well formed (and names only `columns`, when given), else why not. Pure."""
    leaves = []

    def walk(c, depth):
        if depth > MAX_DEPTH:
            return "the condition is nested too deeply"
        if not isinstance(c, dict) or len(c) == 0:
            return "a condition must be an object"
        if set(c) <= {"all"} or set(c) <= {"any"}:
            k = next(iter(c))
            if not isinstance(c[k], list) or not 1 <= len(c[k]) <= MAX_LEAVES:
                return f"{k} takes a list of one to {MAX_LEAVES} conditions"
            for x in c[k]:
                why = walk(x, depth + 1)
                if why:
                    return why
            return None
        if set(c) == {"not"}:
            return walk(c["not"], depth + 1)
        if not set(c) <= {"s", "op", "v"} or "s" not in c or "op" not in c:
            return "a condition leaf is {s, op, v}"
        leaves.append(c)
        if not isinstance(c["s"], str) or not c["s"]:
            return "a condition names a column"
        if columns is not None and c["s"] not in columns:
            return f"unknown column {c['s']!r}"
        op, v = c["op"], c.get("v")
        if op not in OPS:
            return f"unknown condition op {op!r}"
        if op == "unknown":
            return None if "v" not in c else "unknown takes no value"
        if op == "between":
            ok = isinstance(v, list) and len(v) == 2 and all(_num(x) for x in v) and v[0] <= v[1]
            return None if ok else "between takes [low, high]"
        if op == "within":
            from api.services.uct_agent.study import weeks
            if isinstance(v, str):
                return None if v in weeks.TOKENS else f"within takes {{from, to}} dates or one of {', '.join(weeks.TOKENS)}"
            ok = isinstance(v, dict) and set(v) == {"from", "to"} and _iso(v["from"]) and _iso(v["to"]) and v["from"] <= v["to"]
            return None if ok else "within takes {from, to} dates"
        if op in ("eq", "ne"):
            return None if (_num(v) or (isinstance(v, str) and 0 < len(v) <= 64) or isinstance(v, bool)) else f"{op} takes a value"
        return None if _num(v) else f"{op} takes a number"

    why = walk(cond, 1)
    if why:
        return why
    if len(leaves) > MAX_LEAVES:
        return f"at most {MAX_LEAVES} condition leaves"
    return None


def columns_of(cond: Any) -> tuple:
    out = []
    if isinstance(cond, dict):
        for k in ("all", "any"):
            for x in cond.get(k) or ():
                out.extend(columns_of(x))
        if "not" in cond:
            out.extend(columns_of(cond["not"]))
        if isinstance(cond.get("s"), str):
            out.append(cond["s"])
    return tuple(dict.fromkeys(out))


def resolve_windows(cond: Any, now=None) -> tuple:
    """(the condition with every window token replaced by its {from, to} dates, [one window record per token leaf]).
    Pure apart from the clock (study/today.now_et). A condition with no token comes back unchanged."""
    from api.services.uct_agent.study import weeks
    found: list = []

    def walk(c):
        if not isinstance(c, dict):
            return c
        if "all" in c or "any" in c:
            k = "all" if "all" in c else "any"
            return {k: [walk(x) for x in c[k]]}
        if "not" in c:
            return {"not": walk(c["not"])}
        if c.get("op") == "within" and isinstance(c.get("v"), str):
            w = weeks.resolve(c["v"], now)
            if w is None:
                raise ValueError("unknown window")
            found.append(dict(w, column=c["s"]))
            return {"s": c["s"], "op": "within", "v": {"from": w["from"], "to": w["to"]}}
        return dict(c)

    return walk(cond), found


def _cell(row: dict, key: str):
    v = row.get(key)
    if v is None or (isinstance(v, float) and not math.isfinite(v)):
        return None
    return v


def evaluate(cond: dict, row: dict) -> Optional[bool]:
    """True / False / None (unknown). Kleene logic."""
    if "all" in cond:
        vals = [evaluate(c, row) for c in cond["all"]]
        return False if False in vals else (None if None in vals else True)
    if "any" in cond:
        vals = [evaluate(c, row) for c in cond["any"]]
        return True if True in vals else (None if None in vals else False)
    if "not" in cond:
        v = evaluate(cond["not"], row)
        return None if v is None else not v
    x = _cell(row, cond["s"])
    op, v = cond["op"], cond.get("v")
    if op == "unknown":
        return x is None
    if x is None:
        return None
    try:
        if op == "within":
            if not isinstance(v, dict):
                raise ValueError("a window token must be resolved before it is evaluated")
            return isinstance(x, str) and v["from"] <= x[:10] <= v["to"]
        if op == "eq":
            return x == v
        if op == "ne":
            return x != v
        if isinstance(x, bool) or not _num(x):
            return None
        if op == "between":
            return v[0] <= x <= v[1]
        return {"lt": x < v, "lte": x <= v, "gt": x > v, "gte": x >= v}[op]
    except (TypeError, KeyError):
        return None
