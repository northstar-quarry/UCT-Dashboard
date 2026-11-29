"""An exclusion keeps the stocks whose value is unknown, and says how many (H-a, owner: agent-sc).

"Exclude stocks with earnings this week" reaches the Screener as a lower bound, `days_to_earnings gt N`. A flat
range clause is SQL `col > ?`, and a NULL compares as unknown, so every stock with no known earnings date
vanished from the result with nothing said: an exclusion that also removed what it could not check.

On the Agent's screen path only (the member Screener page is not changed here), such a bound is run as the
Screener's own `none` group over its complement (`none: [days_to_earnings lte N]`). `logic.to_sql` is two-valued
there: a blank fails the leaf, so it passes the `none` and is KEPT, which is the same rule `not_in` already keeps
for an excluded list value. The screener counts the rows; nothing here composes SQL.

The result says how many were kept. With the Screener's grouped criteria off on the server, the flat bound runs
unchanged and the result says how many unknowns it left out instead. Never silent either way.

Scope: only fields where a missing value means "we hold no date", not "the condition fails". Today that is one:
`days_to_earnings` (the FMP calendar's 84-day window; a stock outside it or without coverage has no date).
"""
from __future__ import annotations

from typing import Any, Optional

#: field → what a missing value is, in the member's words
KEEP_UNKNOWN = {"days_to_earnings": "known earnings date"}
#: a lower bound below every value the field can hold: `key gte FLOOR` matches exactly the rows that HAVE a value
FLOOR = -1e9


def _num(v: Any) -> Optional[float]:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    return float(v)


def is_exclusion(f: Any) -> bool:
    """A flat lower bound on a KEEP_UNKNOWN field that removes some known values ("not within N days")."""
    if not isinstance(f, dict) or f.get("key") not in KEEP_UNKNOWN or f.get("op") not in ("gt", "gte"):
        return False
    lo = _num(f.get("min"))
    if lo is None:
        return False
    # `gte 0` on days-to-earnings removes no known date: it is "has an upcoming date", an inclusion, left alone
    return lo >= 0 if f["op"] == "gt" else lo > 0


def _complement(f: dict) -> dict:
    return {"key": f["key"], "op": "lte" if f["op"] == "gt" else "lt", "max": f["min"]}


def plan(spec: dict, logic_on: bool) -> tuple[dict, dict]:
    """(the spec to run, the plan). plan = {} when nothing applies, else
    {"mode": "kept" | "dropped", "keys": [field...], "without": spec minus the bounds}.
    `kept`: the bounds moved into a `none` group, so unknowns are kept. `dropped`: grouped criteria are off, the
    spec runs unchanged and the unknowns it drops are counted and said."""
    flt = list(spec.get("filters") or [])
    bounds = [f for f in flt if is_exclusion(f)]
    if not bounds:
        return spec, {}
    keys = list(dict.fromkeys(f["key"] for f in bounds))
    rest = [f for f in flt if not is_exclusion(f)]
    without = {**spec, "filters": rest}
    if not logic_on:
        return spec, {"mode": "dropped", "keys": keys, "without": without}
    group = {"none": [_complement(f) for f in bounds]}
    old = spec.get("logic")
    run = {**spec, "filters": rest, "logic": {"all": [old, group]} if old else group}
    return run, {"mode": "kept", "keys": keys, "without": without}


def _floor(spec: dict, key: str) -> dict:
    return {**spec, "filters": [*(spec.get("filters") or []), {"key": key, "op": "gte", "min": FLOOR}]}


def unknown_counts(run_spec: dict, p: dict, count, total: Optional[int] = None) -> dict:
    """{field: rows with no value that the run kept (mode kept) or left out (mode dropped)}.
    `count(spec) -> int` is the screener's own `preview_count`; `total` is the run's own count when known."""
    out = {}
    for key in p.get("keys") or []:
        if p["mode"] == "kept":
            base = run_spec
            n_all = total if total is not None else count(base)
        else:
            base = p["without"]
            n_all = count(base)
        out[key] = max(0, int(n_all) - int(count(_floor(base, key))))
    return out


def notes(p: dict, counts: dict) -> list:
    out = []
    for key, n in counts.items():
        if not n:
            continue
        what = KEEP_UNKNOWN.get(key, "known value")
        stock = "stock" if n == 1 else "stocks"
        if p.get("mode") == "kept":
            out.append(f"{n:,} {stock} with no {what} {'was' if n == 1 else 'were'} kept: the exclusion removes "
                       f"only stocks whose date is known.")
        else:
            out.append(f"{n:,} {stock} with no {what} {'was' if n == 1 else 'were'} left out: keeping them needs "
                       f"the Screener's grouped criteria, which are off on this server.")
    return out
