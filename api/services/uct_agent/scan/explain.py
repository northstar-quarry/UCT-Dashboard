"""SC-3 `screen.explain`: one stock against one screen's conditions (owner: agent-sc). Gap G3 of the P4 scan inventory:
"why is NVDA in my scan results", "why isn't it", "which conditions does it pass or fail", "how close is it to qualifying".

  {symbol, spec | saved_id | text}  ->  {symbol, origin, verdict, in_results, left_out, passed, failed, unknown,
                                         conditions: [{kind, depth, key?, label, unit, op, text, min, max, value, other,
                                                       other_label, other_value, result, margin, missing, kept_unknown}],
                                         top_n, top_n_checked}

⛔ EVERY VERDICT IS THE ENGINE'S. Nothing here restates an operator. Each condition is rendered by the Screener's own
`query.build_where([condition])` (a group by `logic.to_sql`, a rank's completeness by `ranking.completeness_clauses`),
over the SAME overlay and connection a scan uses, and evaluated on that ONE row: `COALESCE((predicate), 0)`, the
two-valued reading the engine gives a leaf inside a group, which is also what a flat clause does (a NULL never matches).
So a blank fails a comparison, `not_in` keeps a blank, and `between` is inclusive, because the engine says so.
The stock is "in the results" exactly when the screen's own plan (`query.build_scan_sql`, gates and the rank's
completeness included) holds its row: the statement `run_scan` counts, narrowed to the ticker.
The only SQL composed here is that narrowing (`UPPER(<ticker expr>) = ?`, a bound parameter), as `query.rows_for` does.

THE MARGIN is plain arithmetic on the values that same statement serves: for a lower bound `value - threshold`, for an
upper bound `threshold - value`, for `between` the room to the nearest edge (negative = how far outside), for a field
against a field the gap between the two. Positive = room, negative = short by. It never decides a verdict.

H-a (scan/unknowns.py): an earnings exclusion is evaluated exactly as `screen.run` runs it, so with grouped criteria on
a stock with no known date PASSES (`kept_unknown`), and with them off it fails, as the run drops it.

Honesty: a stock the snapshot does not hold is `not_in_screener` (nothing decided); one every scan leaves out (a pending
acquisition, stopped price history) is `left_out` with the reason. `top_n` of a ranked screen is said, never checked:
a place in a weighted rank is a statistic over the whole screened set, not something one row shows.

⛔ MODEL-ISOLATED (ADR-005, kinds.py): the values are vendor values (bars, fundamentals, calendars: study/policy.py AI_USE
has not cleared them for a model), so the browser renders this for the member only (capability `screener.explain`,
turn.LOCAL_ONLY_ACTIONS) and the model sees none of it. F-16: a screen naming a hidden rating is refused (spec.validate)
before anything is read, and only fields the validated spec names are ever selected.
0 provider calls: the screener reads its own SQLite snapshot.
"""
from __future__ import annotations

import math
from typing import Any, Optional

from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.scan import screen, sources, unknowns
from api.services.uct_agent.scan import spec as scan_spec

KIND = "screen.explain"
SOURCE = screen.SOURCE
_LOWER = ("gt", "gte")
_UPPER = ("lt", "lte")
_COL_HIGH = ("gt_col", "gte_col")
_COL_LOW = ("lt_col", "lte_col")
_SCOPE = ("universe", "list", "tickers")
NO_ROW = "UCT's Screener holds no row for this stock, so no condition could be checked."


def _one_symbol(raw: Any) -> Optional[str]:
    from api.services.screener import query
    if not isinstance(raw, str):
        return None
    syms = query.row_tickers(raw)
    return syms[0] if len(syms) == 1 and "," not in raw else None


def precheck(params: Any) -> Optional[str]:
    """The gateway's pre-admission hook: exactly one ticker, and the screen's own source rules (scan/sources.py: one of
    spec / saved_id / text, the field catalog, F-16). A refusal here spends nothing."""
    p = params if isinstance(params, dict) else {}
    if _one_symbol(p.get("symbol")) is None:
        return "name one stock by its ticker"
    return sources.precheck(p)


def _num(v: Any) -> Optional[float]:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        return None
    return float(v)


def _tidy(x: Optional[float]) -> Optional[float]:
    """Float noise off a difference (3.2 - 5 is -1.8000000000000003): ten significant digits."""
    return None if x is None else float(f"{x:.10g}")


def margin(f: dict, value: Any, other_value: Any = None) -> Optional[float]:
    """Room to the threshold (positive) or how far short (negative), in the field's own unit. None when the condition
    has no numeric threshold or the row holds no number. Pure."""
    op, v = f.get("op"), _num(value)
    if v is None:
        return None
    lo, hi = _num(f.get("min")), _num(f.get("max"))
    if op in _LOWER and lo is not None:
        return _tidy(v - lo)
    if op in _UPPER and hi is not None:
        return _tidy(hi - v)
    if op == "between" and lo is not None and hi is not None:
        if v < lo:
            return _tidy(v - lo)
        if v > hi:
            return _tidy(hi - v)
        return _tidy(min(v - lo, hi - v))
    o = _num(other_value)
    if o is not None and op in _COL_HIGH:
        return _tidy(v - o)
    if o is not None and op in _COL_LOW:
        return _tidy(o - v)
    return None


def _clean(v: Any) -> Any:
    if isinstance(v, bool) or v is None or isinstance(v, str):
        return v
    if isinstance(v, (int, float)):
        return v if math.isfinite(v) else None
    return str(v)


# ── words (the Screener's own) ──────────────────────────────────────────────────────────────────────────────────

def _catalog() -> dict:
    from api.services.screener import filters
    return {r["key"]: r for r in filters.field_catalog()}


def _label(cat: dict, key: Any) -> str:
    return (cat.get(key) or {}).get("label") or str(key)


def _text(f: dict, cat: dict) -> str:
    from api.services.screener import filters, grammar
    key, op = f.get("key"), f.get("op")
    if key == "universe":
        return "In the UCT universe (liquid, tradeable names)" if f.get("value") == "uct" else "In the whole market"
    if key == "list":
        return f"In your list{(' ' + str(f['label'])) if isinstance(f.get('label'), str) and f['label'] else ''}"
    if key == "tickers":
        vals = f.get("values") if isinstance(f.get("values"), list) else []
        return "Only these tickers: " + ", ".join(str(x) for x in vals[:12])
    if op in filters.COL_OPS:
        return f"{_label(cat, key)} is {filters.OP_WORDS.get(op, op)} {_label(cat, f.get('other'))}"
    try:
        return grammar.explain_leaf(f)
    except Exception:  # noqa: BLE001 - a shape the grammar's words don't cover is named, never guessed
        return _label(cat, key)


# ── the engine, on one row ──────────────────────────────────────────────────────────────────────────────────────

class _Row:
    """One ticker's row on one connection, under the overlay a scan would use. Every check is `COUNT(*)` of the row
    under an engine predicate: 1 = holds, 0 = does not."""

    def __init__(self, conn, overlay, symbol: str):
        self.conn, self.ov, self.sym = conn, overlay, symbol
        self.tick = f"UPPER({overlay.col_expr('ticker')}) = ?"

    def holds(self, where: str, params: list) -> bool:
        """`where` is " WHERE …" or "" (as build_where / build_scan_sql return it). Bound in statement order: the
        overlay's join params, the ticker, then the predicate's own."""
        body = where.strip()
        clause = f" WHERE {self.tick}" + (f" AND ({body[len('WHERE '):]})" if body.startswith("WHERE ") else "")
        n = self.conn.execute(f"SELECT COUNT(*) FROM {self.ov.from_sql()}{clause}",
                              [*self.ov.join_params, self.sym, *params]).fetchone()[0]
        return bool(n)

    def holds_expr(self, expr: str, params: list) -> bool:
        return self.holds(f" WHERE COALESCE(({expr}), 0)", params)

    def values(self, cols: list) -> Optional[dict]:
        if not cols:
            cols = ["ticker"]
        sel = ", ".join(self.ov.select_item(c) for c in cols)
        r = self.conn.execute(f"SELECT {sel} FROM {self.ov.from_sql()} WHERE {self.tick}",
                              [*self.ov.join_params, self.sym]).fetchone()
        return dict(r) if r is not None else None


def _plan_holds(row: _Row, plan: dict, where_key: str = "where", params_key: str = "describe_params") -> bool:
    """The plan's own WHERE (gates, rank completeness) narrowed to the row. `describe_params` already lead with the
    overlay's join params, so none are added again."""
    where = plan[where_key]
    params = plan[params_key] if params_key == "describe_params" else [*row.ov.join_params, *plan[params_key]]
    body = where.strip()
    clause = f" WHERE {row.tick}" + (f" AND ({body[len('WHERE '):]})" if body.startswith("WHERE ") else "")
    # the ticker's `?` follows the join's and precedes the plan's: split the join params off the front
    jn = len(row.ov.join_params)
    n = row.conn.execute(f"SELECT COUNT(*) FROM {plan['from_sql']}{clause}",
                         [*params[:jn], row.sym, *params[jn:]]).fetchone()[0]
    return bool(n)


def _leaf_where(row: _Row, user_id: Any):
    from api.services.screener import query
    return lambda leaf: query.build_where([leaf], [], row.ov, list_joins=[], user_id=user_id, conn=row.conn)


def _leaf_holds(row: _Row, f: dict, user_id: Any) -> bool:
    where, params = _leaf_where(row, user_id)(f)
    body = where.replace(" WHERE ", "", 1).strip() if where else ""
    return True if not body else row.holds_expr(body, list(params))        # no clause: the engine adds nothing (TRUE)


def _tree_holds(row: _Row, node: dict, user_id: Any) -> bool:
    from api.services.screener import logic
    sql, params = logic.to_sql(node, _leaf_where(row, user_id))
    return row.holds_expr(sql, list(params))


# ── the read ────────────────────────────────────────────────────────────────────────────────────────────────────

def _columns_of(spec: dict, rank: Optional[dict]) -> list:
    from api.services.screener import filters, logic
    leaves = list(spec.get("filters") or [])
    if spec.get("logic"):
        leaves += logic.leaves(spec["logic"])
    cols = ["ticker", "bars_asof"]
    for f in leaves:
        if f.get("key") in _SCOPE or f.get("key") == "arith":
            continue
        for k in (f.get("key"), f.get("other")):
            c = filters.column_for(k) if isinstance(k, str) else None
            if c and c not in cols:
                cols.append(c)
    for c in (rank or {}).get("criteria") or []:
        if c.get("column") and c["column"] not in cols:
            cols.append(c["column"])
    return cols


def _item(f: dict, cat: dict, vals: Optional[dict], result: str, depth: int = 0, *, kept: bool = False) -> dict:
    from api.services.screener import filters
    key, other = f.get("key"), f.get("other")
    col = filters.column_for(key) if isinstance(key, str) and key not in _SCOPE else None
    ocol = filters.column_for(other) if isinstance(other, str) else None
    v = _clean((vals or {}).get(col)) if col else None
    ov = _clean((vals or {}).get(ocol)) if ocol else None
    has_value = col is not None
    return {"kind": "scope" if key in _SCOPE else "filter", "depth": depth, "key": key, "label": _label(cat, key),
            "unit": (cat.get(key) or {}).get("unit"), "op": f.get("op"), "text": _text(f, cat),
            "min": _clean(f.get("min")), "max": _clean(f.get("max")),
            "values": [str(x) for x in f.get("values")][:20] if isinstance(f.get("values"), list) else None,
            "value": v, "other": other, "other_label": _label(cat, other) if other else None, "other_value": ov,
            "result": result, "margin": margin(f, v, ov) if result != "unknown" else None,
            "missing": bool(has_value and v is None and vals is not None), "kept_unknown": bool(kept)}


def _walk_tree(row: Optional[_Row], node: dict, cat: dict, vals, user_id, depth: int, out: list) -> None:
    """The leaves of a group, each with its own engine verdict (informational: the group's verdict decides)."""
    for k in ("all", "any", "none"):
        if k in node:
            for c in node[k]:
                _walk_tree(row, c, cat, vals, user_id, depth, out)
            return
    if "not" in node:
        _walk_tree(row, node["not"], cat, vals, user_id, depth, out)
        return
    res = "unknown" if row is None else ("pass" if _leaf_holds(row, node, user_id) else "fail")
    out.append(_item(node, cat, vals, res, depth))


def _group_kind(node: dict) -> str:
    return next((k for k in ("all", "any", "none", "not") if k in node), "all")


#: SC-4 Q4: how far down a ranked screen's order a stock is looked for (the engine's own pages). A rank's top_n is at
#: most ranking.MAX_TOP_N (500), so a stock not found in the first PLACE_ROWS is outside any top N, and is said so.
PLACE_PAGE = 500
PLACE_ROWS = 2000


def _rank_place(run_spec: dict, sym: str, user_id: Any) -> tuple:
    """(1-based place of `sym` in the screen's ranked order, how many rows the rank orders), or (None, total) when it
    is not within the first PLACE_ROWS. The order is `query.run_scan`'s own (rank score, then ticker); the top_n is
    lifted only so the order past it can be read, which the rank's score does not depend on (a percentile over the
    whole screened set)."""
    from api.services.screener import query
    rk = {k: v for k, v in (run_spec.get("rank") or {}).items() if k != "top_n"}
    base = {**run_spec, "rank": rk, "columns": ["ticker"]}
    total = None
    for page in range(1, PLACE_ROWS // PLACE_PAGE + 1):
        out = query.run_scan({**base, "page": page, "page_size": PLACE_PAGE}, user_id=user_id, user=None)
        rows = out.get("rows") or []
        total = int(out.get("total") or 0)
        for i, r in enumerate(rows):
            if str(r.get("ticker") or "").upper() == sym:
                return (page - 1) * PLACE_PAGE + i + 1, total
        if len(rows) < PLACE_PAGE:
            break
    return None, total


def explain(params: dict, ctx: dict) -> dict:
    """`screen.explain` (see the module docstring)."""
    try:
        spec, origin = sources.resolve(params, ctx.get("user_id"))
    except scan_spec.SpecError as e:
        return screen._refused(KIND, params, str(e))
    sym = _one_symbol(params.get("symbol"))
    if sym is None:
        return screen._refused(KIND, params, "name one stock by its ticker")
    user_id = ctx.get("user_id")
    from api.services.json_finite import scrub
    from api.services.screener import query, ranking, snapshot_db
    run_spec, keep = screen._keep_unknowns(spec)
    kept_mode = keep.get("mode") == "kept"
    cat = _catalog()
    try:
        with snapshot_db.connect() as conn:
            ov = query._overlay(conn, None)
            row = _Row(conn, ov, sym)
            plan = query.build_scan_sql(run_spec, ov, user_id=user_id, conn=conn)   # the engine's own refusal raises here
            vals = row.values(_columns_of(spec, plan.get("rank")))
            items: list = []
            here = row if vals is not None else None
            for f in spec.get("filters") or []:
                excl = unknowns.is_exclusion(f)
                if here is None:
                    res = "unknown"
                elif excl and kept_mode:
                    res = "pass" if _tree_holds(row, {"none": [unknowns._complement(f)]}, user_id) else "fail"
                else:
                    res = "pass" if _leaf_holds(row, f, user_id) else "fail"
                it = _item(f, cat, vals, res)
                it["kept_unknown"] = bool(excl and kept_mode and res == "pass" and it["value"] is None and vals is not None)
                items.append(it)
            if spec.get("logic"):
                node = spec["logic"]
                res = "unknown" if here is None else ("pass" if _tree_holds(row, node, user_id) else "fail")
                kind = _group_kind(node)
                items.append({"kind": "group", "group": kind, "depth": 0, "key": None,
                              "label": "Your grouped conditions", "unit": None, "op": None,
                              "text": {"all": "All of these", "any": "Any of these", "none": "None of these",
                                       "not": "Not this"}[kind],
                              "min": None, "max": None, "values": None, "value": None, "other": None,
                              "other_label": None, "other_value": None, "result": res, "margin": None,
                              "missing": False, "kept_unknown": False})
                _walk_tree(here, node, cat, vals, user_id, 1, items)
            rank = plan.get("rank")
            if rank:
                clauses = ranking.completeness_clauses(rank, ov.col_expr)
                res = "unknown" if here is None else ("pass" if row.holds(" WHERE " + " AND ".join(clauses), []) else "fail")
                names = ", ".join(c.get("label") or c.get("key") or "" for c in rank["criteria"])
                items.append({"kind": "rank", "depth": 0, "key": None, "label": "Ranked measures", "unit": None,
                              "op": None, "text": f"Has a value for every ranked measure ({names})",
                              "min": None, "max": None, "values": None, "value": None, "other": None,
                              "other_label": None, "other_value": None, "result": res, "margin": None,
                              "missing": False, "kept_unknown": False})
            left_out = None
            in_results = False
            if vals is not None:
                base = query.build_scan_sql({"filters": []}, ov, user_id=user_id, conn=conn)
                if not _plan_holds(row, base, "pre_stale_where", "pre_stale_params"):
                    left_out = "deal"
                elif not _plan_holds(row, base):
                    left_out = "stale"
                in_results = left_out is None and _plan_holds(row, plan)
            # SC-4 Q4: a stock that passes every condition of a RANKED screen is placed in the engine's own ranked order
            # (run_scan, the rank's top_n lifted so the order beyond it is read too); outside the top N it is not in
            # the results. A stock that fails a condition is not placed: it is not in the ranked set.
            place, ranked_n = (None, None)
            if rank and in_results:
                place, ranked_n = _rank_place(run_spec, sym, user_id)
    except ValueError as e:  # the screener's own refusal, with its own sentence
        return screen._refused(KIND, params, f"the Screener refused this spec: {e}")
    top_n = rank.get("top_n") if rank else None
    placed = bool(rank and in_results)
    outside_top_n = bool(placed and top_n is not None and (place is None or place > top_n))
    in_results = bool(in_results and not outside_top_n)
    top = [i for i in items if i["depth"] == 0]
    passed = sum(1 for i in top if i["result"] == "pass")
    failed = sum(1 for i in top if i["result"] == "fail")
    unknown = sum(1 for i in top if i["result"] == "unknown")
    verdict = ("not_in_screener" if vals is None else "left_out" if left_out else "in" if in_results else "out")
    notes: list = []
    as_of, stale = None, False
    if vals is None:
        notes.append(NO_ROW)
    else:
        day = screen._ymd(vals.get("bars_asof"))
        if day is None:
            notes.append("The Screener could not say which session this stock's values run through, so no time is given.")
        else:
            as_of = screen.session_close_utc(day)
            behind = screen.sessions_behind(day)
            stale = behind > 1
            notes.append(f"Screener snapshot — this stock's values as of the {day.isoformat()} close (nightly), not live.")
        if left_out == "deal":
            notes.append("Every screen leaves this stock out: it has a pending acquisition.")
        elif left_out == "stale":
            notes.append("Every screen leaves this stock out: its own price history stopped updating.")
    if keep.get("mode") == "dropped":
        notes.append("A stock with no known earnings date fails this screen's earnings exclusion here, as the run drops it.")
    data = {"symbol": sym, "origin": origin, "verdict": verdict, "in_results": bool(in_results), "left_out": left_out,
            "passed": passed, "failed": failed, "unknown": unknown, "conditions": scrub(items),
            "top_n": top_n, "top_n_checked": placed, "rank_place": place, "rank_of": ranked_n,
            "outside_top_n": outside_top_n, "rank_scanned": PLACE_ROWS if placed and place is None else None}
    cov = {"evaluated": len(top), "answered": passed + failed, "dropped": 0, "not_computable": unknown}
    return env.make_envelope(KIND, params, status="partial" if unknown else "ok", freshness="periodic", as_of=as_of,
                             source=SOURCE, data=data, stale=stale, coverage=cov, notes=notes, provider_calls=0)
