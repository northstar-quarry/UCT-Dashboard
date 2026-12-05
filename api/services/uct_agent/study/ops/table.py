"""Table operators (design §2.3): rank, filter, exclude, top, join. Null-aware throughout.

* NOTHING IS FILLED: a missing / None cell stays unknown. Every operator counts what it could not decide and says so.
* rank: nulls last / first / drop; refused as "not a ranking" when more than (1 - rankable_min) of the key is null
  (the compose.js first-N rule, generalised). Ties keep input order (stable), so the output is deterministic.
* filter keeps rows that MATCH; unknown rows are dropped by default and counted. exclude drops rows that match;
  unknown rows are KEPT by default and counted (AUDIT H-a: "exclude earnings this week" must not lose the names
  with no known date).
* top takes first-N of a RANKED table only (never of an unranked order) and yields a tickerList of symbols.
* join: the left input is the spine; missing cells stay empty and are counted.
Internal row cap 2,000 (the paged scan's ceiling); the shown page is capped by `present`.
"""
from __future__ import annotations

import math
from typing import Optional

from api.services.uct_agent.study import where as W
from api.services.uct_agent.study.ops import (AFTER_EVENT, IDENTITY_KEYS, UNKNOWN_LINEAGE, OpRefused, OpSpec, Result,
                                              Table, after_event, reads_nothing, register_op)

MAX_ROWS = 2000
MAX_TOP = 1000
RANKABLE_MIN = 0.8
TABLES = ("table", "events")


def _null(v) -> bool:
    return v is None or (isinstance(v, float) and not math.isfinite(v))


def _derived(t: Table, rows: list, *, columns: Optional[list] = None, ordered: Optional[bool] = None,
             used: tuple = (), type_: Optional[str] = None) -> Table:
    """A new table from `t`; `used` columns add their sources (a sort or filter by a field taints the result: D3).
    LINEAGE: a used column with no stated source adds UNKNOWN_LINEAGE (a `none` source), unless it is an identity key."""
    srcs = set(t.sources)
    for k in used:
        c = t.column(k)
        if c and c.get("source"):
            srcs.add(tuple(c["source"]))
        elif k not in IDENTITY_KEYS:
            # FAIL CLOSED (AUDIT-1, lineage review): a used key with no stated source, OR naming no column at this step
            # (dropped upstream), is unknown lineage
            srcs.add(UNKNOWN_LINEAGE)
    return Table(type=type_ or t.type, columns=list(columns if columns is not None else t.columns), rows=rows,
                 ordered=t.ordered if ordered is None else ordered, sources=frozenset(srcs), meta=dict(t.meta))


def _cap(t: Table) -> None:
    if len(t.rows) > MAX_ROWS:
        raise OpRefused("too_many_rows", f"at most {MAX_ROWS} rows per table", "refused", "limit")


# ── rank ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def _rank_args(a: dict) -> Optional[str]:
    if not isinstance(a.get("by"), str) or not a["by"]:
        return "rank needs `by`"
    if a.get("dir", "desc") not in ("asc", "desc"):
        return "dir is asc or desc"
    if a.get("nulls", "last") not in ("last", "first", "drop"):
        return "nulls is last, first or drop"
    rm = a.get("rankable_min", RANKABLE_MIN)
    if not isinstance(rm, (int, float)) or isinstance(rm, bool) or not 0.5 <= rm <= 1:
        return "rankable_min is between 0.5 and 1"
    return None


def _rank(inputs: dict, a: dict, ctx: dict) -> Result:
    t = inputs["t"]
    _cap(t)
    by, desc, nulls = a["by"], a.get("dir", "desc") == "desc", a.get("nulls", "last")
    if t.column(by) is None:
        raise OpRefused("unknown_column", f"the table has no column {by!r}", "refused", "rail")
    # S5 / H-b: a scan that matched more than the rows read holds only the first rows IN ITS OWN ORDER. Re-ranking those
    # by another key would not be the top of the whole screen, so it is refused; put the order in the scan (compose).
    if t.meta.get("partial_of") and by != t.meta.get("order_key"):
        raise OpRefused("partial_set", f"the scan matched {t.meta['partial_of']} stocks, more than the "
                        f"{len(t.rows)} read; ranking only those by another field would not be the top of the whole "
                        "screen. Order the scan itself by that field instead", "refused", "rail")
    known = [(i, r) for i, r in enumerate(t.rows) if not _null(r.get(by))]
    unknown = [r for r in t.rows if _null(r.get(by))]
    if t.rows and len(known) / len(t.rows) < a.get("rankable_min", RANKABLE_MIN):
        raise OpRefused("not_a_ranking", "too many rows have no value for that field to call the order a ranking",
                        "refused", "rail")
    if any(isinstance(r[by], bool) or not isinstance(r[by], (int, float)) for _i, r in known):
        raise OpRefused("not_rankable", "that field is not a number", "refused", "rail")
    known.sort(key=lambda ir: (-ir[1][by] if desc else ir[1][by], ir[0]))       # ties keep input order
    ranked = [dict(r, rank=n) for n, (_i, r) in enumerate(known, start=1)]
    tail = [dict(r, rank=None) for r in unknown]
    rows = (tail + ranked) if nulls == "first" else ranked if nulls == "drop" else ranked + tail
    # LINEAGE: the rank is computed from `by` alone, so it carries `by`'s source (unknown lineage when `by` has none)
    by_src = t.column(by).get("source")
    cols = [c for c in t.columns if c["key"] != "rank"] + [{"key": "rank", "type": "count",
                                                            "source": tuple(by_src) if by_src else UNKNOWN_LINEAGE,
                                                            **(AFTER_EVENT if after_event(t.column(by)) else {})}]
    placement = {"last": "listed last", "first": "listed first", "drop": "left out"}[nulls]
    return Result(_derived(t, rows, columns=cols, ordered=True, used=(by,)),
                  counts={"ranked": len(ranked), "null": len(unknown), "null_placement": placement,
                          "by_label": t.column(by).get("label") or by,
                          "null_dropped": len(unknown) if nulls == "drop" else 0})


# ── filter / exclude ─────────────────────────────────────────────────────────────────────────────────────────────

def _where_args(default_unknown: str):
    def check(a: dict) -> Optional[str]:
        why = W.check(a.get("where"))
        if why:
            return why
        if a.get("unknown", default_unknown) not in ("keep", "drop", "only"):
            return "unknown is keep, drop or only"
        return None
    return check


def _split(t: Table, cond: dict, ctx: Optional[dict] = None):
    for k in W.columns_of(cond):
        if t.column(k) is None:
            raise OpRefused("unknown_column", f"the table has no column {k!r}", "refused", "rail")
    # S5: a window token (`this_week`) becomes dates here, by code, from the one clock; the dates are said in the answer
    cond, windows = W.resolve_windows(cond, (ctx or {}).get("now"))
    yes, no, unk = [], [], []
    for r in t.rows:
        v = W.evaluate(cond, r)
        (yes if v is True else no if v is False else unk).append(r)
    return yes, no, unk, windows


def _window_counts(t: Table, windows: list) -> dict:
    """The member-facing words for the first window a condition used (one per condition in practice)."""
    if not windows:
        return {}
    w = windows[0]
    col = t.column(w["column"]) or {}
    out = {"window_label": w["label"], "window_from": w["from"], "window_to": w["to"],
           "window_field": col.get("label") or w["column"]}
    if w["shifted"]:
        out["window_shift"] = (f"Today ({w['today']}) is past the last session of its week, so "
                               f"“{w['label']}” is counted from the next trading week")
    return out


def _on_outcome(t: Table, cond) -> dict:
    """{"on_outcome": k} when the condition reads k columns measured AFTER the event (the selection is on an outcome;
    the answer says so: AUDIT-2 on #3864), else {}."""
    k = sum(1 for c in W.columns_of(cond) if after_event(t.column(c)))
    return {"on_outcome": k} if k else {}


def _filter(inputs: dict, a: dict, ctx: dict) -> Result:
    t = inputs["t"]
    _cap(t)
    yes, no, unk, windows = _split(t, a["where"], ctx)
    mode = a.get("unknown", "drop")
    keep_ids = {id(r) for r in (unk if mode == "only" else yes + (unk if mode == "keep" else []))}
    rows = [r for r in t.rows if id(r) in keep_ids]
    return Result(_derived(t, rows, used=W.columns_of(a["where"])),
                  counts={"matched": len(yes), "removed": len(no), "unknown": len(unk),
                          "unknown_kept": len(unk) if mode in ("keep", "only") else 0,
                          "unknown_dropped": len(unk) if mode == "drop" else 0, **_window_counts(t, windows),
                          **_on_outcome(t, a["where"])})


def _exclude(inputs: dict, a: dict, ctx: dict) -> Result:
    t = inputs["t"]
    _cap(t)
    yes, no, unk, windows = _split(t, a["where"], ctx)
    mode = a.get("unknown", "keep")
    keep_ids = {id(r) for r in (unk if mode == "only" else no + (unk if mode == "keep" else []))}
    rows = [r for r in t.rows if id(r) in keep_ids]
    return Result(_derived(t, rows, used=W.columns_of(a["where"])),
                  counts={"excluded": len(yes), "kept": len(no), "unknown": len(unk),
                          "unknown_kept": len(unk) if mode in ("keep", "only") else 0,
                          "unknown_dropped": len(unk) if mode == "drop" else 0, **_window_counts(t, windows),
                          **_on_outcome(t, a["where"])})


# ── top ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def _top_args(a: dict) -> Optional[str]:
    n = a.get("n")
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= MAX_TOP:
        return f"top takes n from 1 to {MAX_TOP}"
    return None


def _top(inputs: dict, a: dict, ctx: dict) -> Result:
    t = inputs["t"]
    if not t.ordered:
        raise OpRefused("not_ranked", "first-N needs a ranked table (rank it first)", "refused", "rail")
    if t.column("symbol") is None:
        raise OpRefused("no_symbols", "top needs a symbol column", "refused", "rail")
    # AUDIT S2a: only RANKED rows are top results; a row ranked None (no value for the key) never is, and is counted
    ranked_col = t.column("rank") is not None
    eligible = [r for r in t.rows if isinstance(r.get("symbol"), str) and r["symbol"]
                and (not ranked_col or r.get("rank") is not None)]
    picked = eligible[: a["n"]]
    rows = [{"symbol": r["symbol"]} for r in picked]
    unranked = sum(1 for r in t.rows if ranked_col and r.get("rank") is None)
    # LINEAGE: the order a first-N takes was READ: the rank column when there is one, else the table's own order key
    order = ("rank",) if ranked_col else ((t.meta["order_key"],) if isinstance(t.meta.get("order_key"), str) else ())
    return Result(_derived(t, rows, columns=[{"key": "symbol", "type": "text"}], type_="tickerList", used=order),
                  counts={"requested": a["n"], "returned": len(rows), "unranked_skipped": unranked},
                  notes=(["fewer rows than requested"] if len(rows) < a["n"] else []))


# ── join ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def _join_args(a: dict) -> Optional[str]:
    if a.get("on") not in ("date", "symbol"):
        return "join is on date or symbol"
    if a.get("how", "left") != "left":
        return "only a left join is offered (the first input is the spine)"
    return None


def _join(inputs: dict, a: dict, ctx: dict) -> Result:
    on = a["on"]
    names = list(inputs)
    spine = inputs[names[0]]
    for n in names:
        _cap(inputs[n])
        if inputs[n].column(on) is None:
            raise OpRefused("unknown_column", f"input {n!r} has no {on!r} column", "refused", "rail")
    cols = list(spine.columns)
    rows = [dict(r) for r in spine.rows]
    missing = 0
    srcs = set(spine.sources)
    for n in names[1:]:
        t = inputs[n]
        srcs |= set(t.sources)
        index: dict = {}
        dup = False
        for r in t.rows:
            k = r.get(on)
            if k in index:
                dup = True
            index.setdefault(k, r)
        if dup:
            raise OpRefused("duplicate_keys", f"input {n!r} has more than one row per {on}", "refused", "rail")
        taken = {c["key"] for c in cols}
        rename = {}
        for c in t.columns:
            if c["key"] == on:
                continue
            new = c["key"] if c["key"] not in taken else f"{n}.{c['key']}"
            rename[c["key"]] = new
            taken.add(new)
            cols.append({**c, "key": new})
        for r in rows:
            other = index.get(r.get(on))
            if other is None:
                missing += 1
            for old, new in rename.items():
                r[new] = None if other is None else other.get(old)
    # KNOWABILITY (K1, 2026-12-05): the joined table keeps EVERY input's datasets (and member sources, notes), so an
    # outcome step after it sees a source published after the close that came in through the join (entry_rule)
    from api.services.uct_agent.study.ops import series_ops as SO
    merged = SO._merge_meta(*(inputs[n] for n in names))
    out = Table(type="table", columns=cols, rows=rows, ordered=spine.ordered, sources=frozenset(srcs),
                meta={**spine.meta, **merged})
    return Result(out, counts={"rows": len(rows), "unmatched_cells": missing},
                  notes=(["some rows had no match and are left empty"] if missing else []))


register_op(OpSpec("rank", {"t": TABLES}, "table", _rank, _rank_args, columns_used=lambda a: (a.get("by"),),
                   reads=reads_nothing))
register_op(OpSpec("filter", {"t": TABLES}, "table", _filter, _where_args("drop"),
                   columns_used=lambda a: W.columns_of(a.get("where")), reads=reads_nothing))
register_op(OpSpec("exclude", {"t": TABLES}, "table", _exclude, _where_args("keep"),
                   columns_used=lambda a: W.columns_of(a.get("where")), reads=reads_nothing))
register_op(OpSpec("top", {"t": ("table",)}, "tickerList", _top, _top_args, reads=reads_nothing))
register_op(OpSpec("join", {"*": TABLES}, "table", _join, _join_args, columns_used=lambda a: (a.get("on"),),
                   reads=reads_nothing))
