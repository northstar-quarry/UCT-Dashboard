"""The `metric` operator (design §2.3 / §2.5, S6): a table, events or series in, the same out, plus ONE new column.

  {"op": "metric", "in": {"t": "$n1" | <seriesRef>}, "args": {"expr": "(price - sma50) / price", "name": "ext"}}

* `expr` is parsed by study/expr.py (≤20 nodes, depth ≤8, fields of the input and numbers only; hidden fields get
  the F-16 sentence; no code is executed). `name` is 1-40 characters, lower-case letters, digits and `_`, and is not
  already a column.
* NOTHING IS FILLED: a row whose metric is null keeps `None`. Counts (value-free, member-facing): `computed`,
  `null` (every null row), and among them `null_input`, `div_by_zero` and `non_finite`, plus a note per kind.
* D3 TAINT: the new column's `source` is the MOST RESTRICTIVE of the columns it reads (the lowest `policy.AI_USE`
  level, then the least displayable licensing class, then the key itself for determinism). A read column with no
  stated source makes the new column's source unknown (`None`, default-deny). The table's sources gain them all.
* rank / filter / exclude / top use the new column like any other (rank `by: <name>`); no hook is needed.
* PUSH-DOWN (`pushdown_filter`): a pure-arithmetic metric used as a FILTER on the screener table becomes the
  screener's own `{key: "arith"}` leaf, so the screener evaluates it. `pushdown_sort` always answers local: the
  screener sorts by a filter key only, so a metric sort is ranked over the fetched rows.
"""
from __future__ import annotations

import re
from typing import Optional

from api.services.uct_agent.study import expr as E
from api.services.uct_agent.study import policy
from api.services.uct_agent.study.ops import not_taken
from api.services.uct_agent.study.ops import (AFTER_EVENT, SERIES_REF, OpRefused, OpSpec, Result, Table, after_event,
                                              reads_nothing, register_op)

NAME_RE = re.compile(r"^[a-z][a-z0-9_]{0,39}$")
RESERVED = frozenset({"symbol", "date", "rank", "ticker"})
INPUTS = ("table", "events", "series", SERIES_REF)
_NOTES = {E.NULL_INPUT: "some rows had no value for a field the metric reads, so their metric is empty",
          E.DIV_ZERO: "some rows divided by zero, so their metric is empty",
          E.NON_FINITE: "some rows gave a number too large to show, so their metric is empty"}


def _check_args(a: dict) -> Optional[str]:
    name = a.get("name")
    if not isinstance(name, str) or len(name) > E.MAX_NAME or not NAME_RE.match(name):
        return f"a metric name is 1 to {E.MAX_NAME} lower-case letters, digits or _, starting with a letter"
    if name in RESERVED:
        return f"{name!r} is reserved; choose another metric name"
    if not set(a) <= {"expr", "name"}:
        return not_taken(a, {"expr", "name"}, "metric takes expr and name")
    try:
        E.parse(a.get("expr"), check_hidden=False)       # hidden fields: plan._column_refusal via columns_used
    except E.ExprError as e:
        return str(e)
    return None


def _strictness(source) -> tuple:
    """Smaller is MORE restrictive: ai_use level, then display class, then the key (deterministic)."""
    from api.services.uct_agent.study import catalog
    if source is None:
        return (-1, -1, ())
    lic = catalog.display_rank(tuple(source))     # member display order, from the catalog gate
    return (policy.LEVELS.index(policy.level_of(source)), lic, tuple(str(x) for x in source))


def most_restrictive(sources: list):
    """The most restrictive of the read columns' sources (None, unknown, beats every stated source)."""
    return min(sources, key=_strictness)


def _metric(inputs: dict, a: dict, ctx: dict) -> Result:
    t = inputs["t"]
    try:
        e = E.parse(a["expr"])
        bound = E.bind(e, t.columns)
    except E.ExprError as err:
        raise OpRefused("bad_metric", str(err), "refused", "rail") from None
    name = a["name"]
    if t.column(name) is not None:
        raise OpRefused("duplicate_column", f"the table already has a column {name!r}", "refused", "rail")
    cols = bound["columns"]
    keymap = {f: c["key"] for f, c in cols.items()}         # the table's own spelling of each field
    ast = _rekey(e.ast, keymap)
    reasons = {E.NULL_INPUT: 0, E.DIV_ZERO: 0, E.NON_FINITE: 0}
    rows = []
    for r in t.rows:
        v, why = E.evaluate(ast, r)
        if why:
            reasons[why] += 1
        rows.append(dict(r, **{name: v}))
    srcs = [tuple(c["source"]) if c.get("source") else None for c in cols.values()]
    source = most_restrictive(srcs)
    col = {"key": name, "type": "number"}
    if bound["unit"] is not None:
        col["unit"] = bound["unit"]
    col["source"] = source
    if any(after_event(c) for c in cols.values()):     # TIMING: computed from a value measured after the event
        col.update(AFTER_EVENT)
    sources = set(t.sources) | {s for s in srcs if s is not None}
    meta = dict(t.meta)
    meta["metrics"] = dict(meta.get("metrics") or {}, **{name: {"fields": list(keymap.values()), "nodes": e.nodes,
                                                                "depth": e.depth}})
    out = Table(type=t.type, columns=list(t.columns) + [col], rows=rows, ordered=t.ordered,
                sources=frozenset(sources), meta=meta)
    nulls = sum(reasons.values())
    counts = {"name": name, "computed": len(rows) - nulls, "null": nulls, **reasons}
    # template lines read these `_note` counts, set ONLY when the count is not 0 (a line with an unset one is dropped)
    if counts["computed"]:
        counts["computed_note"] = f"{counts['computed']} rows have a value"
    if nulls:
        counts["null_note"] = f"{nulls} rows have no value"
    if reasons[E.DIV_ZERO]:
        counts["div_by_zero_note"] = f"{reasons[E.DIV_ZERO]} rows divided by zero, so their metric is empty"
    if reasons[E.NON_FINITE]:
        counts["non_finite_note"] = f"{reasons[E.NON_FINITE]} rows gave a number too large to show, so their metric is empty"
    notes = [_NOTES[k] for k in (E.NULL_INPUT, E.DIV_ZERO, E.NON_FINITE) if reasons[k]]
    if bound["undeclared"]:
        notes.append(f"{', '.join(bound['undeclared'])} {'has' if len(bound['undeclared']) == 1 else 'have'} no "
                     f"declared unit: {E.UNITS_RULE}")
    return Result(out, counts=counts, notes=notes)


def _rekey(ast: dict, keymap: dict) -> dict:
    if "f" in ast:
        return {"f": keymap[ast["f"]]}
    if "n" in ast:
        return dict(ast)
    if "neg" in ast:
        return {"neg": _rekey(ast["neg"], keymap)}
    return {"o": ast["o"], "a": _rekey(ast["a"], keymap), "b": _rekey(ast["b"], keymap)}


def _columns_used(a: dict) -> tuple:
    return E.fields_of(a.get("expr"))


# ── push-down to the screener's {key: "arith"} leaf ──────────────────────────────────────────────────────────────

#: condition op -> the screener arith leaf's op (query._ARITH_SQL). `between` is two leaves (gte lo, lte hi).
_PUSH_OPS = {"gt": "gt", "gte": "gte", "lt": "lt", "lte": "lte", "eq": "eq", "ne": "ne"}


def to_arith(ast: dict) -> dict:
    """The screener arith expression for a metric AST. Numbers are sent as floats (so a literal-only subterm can't
    become SQL integer division); a unary minus has no arith node, so `-x` is sent as `0 - x` (the same value)."""
    if "f" in ast:
        return {"f": ast["f"]}
    if "n" in ast:
        return {"n": float(ast["n"])}
    if "neg" in ast:
        return {"o": "-", "a": {"n": 0.0}, "b": to_arith(ast["neg"])}
    return {"o": ast["o"], "a": to_arith(ast["a"]), "b": to_arith(ast["b"])}


def _leaves(where) -> Optional[list]:
    if isinstance(where, dict) and "s" in where:
        return [where]
    if isinstance(where, dict) and set(where) == {"all"} and all(isinstance(x, dict) and "s" in x for x in where["all"]):
        return list(where["all"])
    return None


def pushdown_filter(args: dict, where, unknown: str = "drop") -> tuple:
    """([screener filter dicts], None) when `filter(where)` over this metric's column can run IN the screener, else
    (None, reason) and the caller evaluates the metric over the fetched rows. Pure.

    Pushed: a filter (not exclude: the screener's NOT drops nulls, the study keeps and counts them) with
    `unknown: drop` (the screener never matches a NULL, which is exactly drop), over the metric column only, as one
    leaf or an `all` of leaves with lt / lte / gt / gte / eq / ne / between, every field a screener range field, and
    the screener's arithmetic switched on (SCREENER_ALERT_GRAMMAR_ENABLED)."""
    from api.services.screener import filters, grammar
    if not grammar.v2_enabled():
        return None, "the screener's arithmetic is switched off"
    if unknown != "drop":
        return None, "only a filter that drops unknown rows matches the screener"
    try:
        e = E.parse(args.get("expr"))
    except E.ExprError as err:
        return None, str(err)
    if any(f not in filters.comparable_keys() for f in e.fields):
        return None, "a field is not a screener number"
    leaves = _leaves(where)
    if not leaves or any(x.get("s") != args.get("name") for x in leaves):
        return None, "the condition is not only over the metric"
    lhs = to_arith(e.ast)
    out = []
    for x in leaves:
        op, v = x.get("op"), x.get("v")
        if op == "between" and isinstance(v, list) and len(v) == 2:
            out.append({"key": grammar.ARITH_KEY, "op": "gte", "lhs": lhs, "rhs": {"n": float(v[0])}})
            out.append({"key": grammar.ARITH_KEY, "op": "lte", "lhs": lhs, "rhs": {"n": float(v[1])}})
        elif op in _PUSH_OPS and isinstance(v, (int, float)) and not isinstance(v, bool):
            out.append({"key": grammar.ARITH_KEY, "op": _PUSH_OPS[op], "lhs": lhs, "rhs": {"n": float(v)}})
        else:
            return None, f"the screener can't compare with {op}"
    return out, None


def pushdown_sort(args: dict) -> tuple:
    """Always (None, reason): the screener's sort takes a filter key, never an expression."""
    return None, "the screener sorts by a field only, so the metric is ranked over the fetched rows"


register_op(OpSpec("metric", {"t": INPUTS}, "table", _metric, _check_args, columns_used=_columns_used,
                   same_type_as="t", reads=reads_nothing))
