"""SC-4 `screen.nearMisses`: the stocks that ALMOST made a screen (owner: agent-sc). Stacked on SC-3 (explain.py).

"which stocks almost made my screen", "near misses for my momentum scan", "what's closest to qualifying".

  {spec | saved_id | text, max_missed?: 1..3 (default 1), show?: 1..25 (default 10)}
    -> {origin, max_missed, counts: {"<n missed>": rows}, groups: [...one per condition, K = 1 rows...],
        multi: [...rows missing 2..K...], multi_total, top_n, outside_top_n}

WHO IS A NEAR MISS. A row the screen's SCOPE still holds (its universe / list / tickers filters, never relaxed: a stock
outside the member's universe is not "almost" in it) that passes the gates every scan carries (a pending acquisition,
stopped price history: `query.build_scan_sql`'s own where) and fails at least one and at most K of the screen's
CONDITIONS. A condition is one flat filter, the whole `logic` group (one condition: the engine decides a group as a
whole), or, on a ranked screen, "has a value for every ranked measure" (the rank's completeness clause).

⛔ EVERY VERDICT IS THE ENGINE'S, as in explain.py: each condition is the Screener's own predicate
(`query.build_where` / `logic.to_sql` / `ranking.completeness_clauses`, the earnings exclusion run as `screen.run`
runs it), two-valued (`COALESCE((pred), 0)`), over the scan's overlay. One statement counts each row's misses; the
only SQL composed here is that sum and its bound. Parity is railed against `run_scan`.

⛔ NO BLENDED SCORE ACROSS UNITS. Closeness is only ever compared INSIDE ONE CONDITION:
  * shortfall       = how far the row is from passing, in the field's own unit (explain.margin, sign flipped);
  * shortfall_rel   = shortfall / |threshold|: the threshold is the condition's bound (for `between`, the bound the
                      value is outside of) and, for a field against a field, the row's OWN other value;
  * a group's basis is "share_of_threshold" when every measured row has a share, else "raw" (a threshold of 0 has no
    share: the group is ranked by the raw shortfall, which is one unit inside one condition), and "none" for a list,
    yes/no, grouped or rank-completeness condition (no distance: listed by ticker);
  * a row with no value is never "close": it follows every measured row.
With K > 1, rows that miss several conditions are listed by HOW MANY they miss, then by ticker, never by a score.
A ranked screen's top N is not a condition: rows that pass every condition but sit outside it are COUNTED
(`outside_top_n`, from the engine's own count of full matches).

⛔ MODEL-ISOLATED (kinds.py) for explain.py's reason: the values are vendor values AI_USE has not cleared for a model.
The capability (`screener.nearMisses`) is local-only. 0 provider calls.
"""
from __future__ import annotations

from typing import Any, Optional

from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.scan import explain, screen, sources, unknowns
from api.services.uct_agent.scan import spec as scan_spec

KIND = "screen.nearMisses"
SOURCE = screen.SOURCE
MAX_MISSED = 3
SHOW_DEFAULT = 10
SHOW_MAX = 25
#: more candidate rows than this are refused, never ranked in part (the screener universe is a few thousand stocks)
CAP = 20_000
_SCOPE = ("universe", "list", "tickers")
_NUMERIC = ("gt", "gte", "lt", "lte", "between", "gt_col", "gte_col", "lt_col", "lte_col")
NO_CONDITIONS = "this screen has no conditions to miss, only its universe, so it has no near misses"


def _int_in(v: Any, lo: int, hi: int) -> bool:
    return isinstance(v, int) and not isinstance(v, bool) and lo <= v <= hi


def precheck(params: Any) -> Optional[str]:
    """Pre-admission: the screen's own source rules (sources.precheck: one source, the catalog, F-16), the bounds of
    `max_missed` and `show`, and (for a written spec) that the screen has a condition to miss. Spends nothing."""
    p = params if isinstance(params, dict) else {}
    if p.get("max_missed") is not None and not _int_in(p.get("max_missed"), 1, MAX_MISSED):
        return f"max_missed is a whole number from 1 to {MAX_MISSED}"
    if p.get("show") is not None and not _int_in(p.get("show"), 1, SHOW_MAX):
        return f"show is a whole number from 1 to {SHOW_MAX}"
    why = sources.precheck(p)
    if why:
        return why
    if p.get("spec") not in (None, ""):
        if not _conditions_of(scan_spec.validate(p["spec"])):
            return NO_CONDITIONS
    return None


def _conditions_of(spec: dict) -> list:
    """The screen's conditions, in order: flat non-scope filters, then the logic group as one (rank completeness is
    added once the engine has parsed the rank)."""
    out = [{"kind": "filter", "f": f} for f in spec.get("filters") or [] if f.get("key") not in _SCOPE]
    if spec.get("logic"):
        out.append({"kind": "group", "node": spec["logic"]})
    return out


def _threshold(f: dict, value: Any, other_value: Any) -> Optional[float]:
    op = f.get("op")
    if op in ("gt", "gte"):
        return explain._num(f.get("min"))
    if op in ("lt", "lte"):
        return explain._num(f.get("max"))
    if op == "between":
        v, lo, hi = explain._num(value), explain._num(f.get("min")), explain._num(f.get("max"))
        if v is None or lo is None or hi is None:
            return None
        return lo if v < lo else hi
    if op in ("gt_col", "gte_col", "lt_col", "lte_col"):
        return explain._num(other_value)
    return None


def _measure(c: dict, row: dict, cols: dict) -> dict:
    """One row's facts for one condition (a filter): value, other value, shortfall and its share of the threshold."""
    f = c.get("f")
    if c["kind"] != "filter":
        return {"value": None, "other_value": None, "shortfall": None, "shortfall_rel": None, "missing": False}
    col, ocol = cols.get(f.get("key")), cols.get(f.get("other"))
    v = explain._clean(row.get(col)) if col else None
    o = explain._clean(row.get(ocol)) if ocol else None
    m = explain.margin(f, v, o) if f.get("op") in _NUMERIC else None
    short = None if m is None else explain._tidy(max(0.0, -m))
    th = _threshold(f, v, o) if short is not None else None
    rel = explain._tidy(short / abs(th)) if short is not None and th not in (None, 0) else None
    return {"value": v, "other_value": o, "shortfall": short, "shortfall_rel": rel,
            "missing": bool(col is not None and v is None)}


def _describe(c: dict, cat: dict) -> dict:
    if c["kind"] == "filter":
        f = c["f"]
        return {"kind": "filter", "key": f.get("key"), "label": explain._label(cat, f.get("key")),
                "unit": (cat.get(f.get("key")) or {}).get("unit"), "op": f.get("op"), "text": explain._text(f, cat),
                "min": explain._clean(f.get("min")), "max": explain._clean(f.get("max")),
                "values": [str(x) for x in f.get("values")][:20] if isinstance(f.get("values"), list) else None,
                "other": f.get("other"), "other_label": explain._label(cat, f.get("other")) if f.get("other") else None}
    if c["kind"] == "group":
        k = explain._group_kind(c["node"])
        return {"kind": "group", "key": None, "label": "Your grouped conditions", "unit": None, "op": None,
                "text": {"all": "All of these", "any": "Any of these", "none": "None of these", "not": "Not this"}[k],
                "min": None, "max": None, "values": None, "other": None, "other_label": None, "group": k}
    return {"kind": "rank", "key": None, "label": "Ranked measures", "unit": None, "op": None, "text": c["text"],
            "min": None, "max": None, "values": None, "other": None, "other_label": None}


def _rank_rows(c: dict, rows: list) -> tuple[str, list]:
    """(basis, rows in order) for one condition's one-miss rows. See the module docstring."""
    numeric = c["kind"] == "filter" and c["f"].get("op") in _NUMERIC
    if not numeric:
        return "none", sorted(rows, key=lambda r: r["symbol"])
    measured = [r for r in rows if r["shortfall"] is not None]
    blank = sorted((r for r in rows if r["shortfall"] is None), key=lambda r: r["symbol"])
    share = all(r["shortfall_rel"] is not None for r in measured)
    key = "shortfall_rel" if share else "shortfall"
    return ("share_of_threshold" if share else "raw"), sorted(measured, key=lambda r: (r[key], r["symbol"])) + blank


def near_misses(params: dict, ctx: dict) -> dict:
    """`screen.nearMisses` (see the module docstring)."""
    try:
        spec, origin = sources.resolve(params, ctx.get("user_id"))
    except scan_spec.SpecError as e:
        return screen._refused(KIND, params, str(e))
    k_max = params.get("max_missed") if _int_in(params.get("max_missed"), 1, MAX_MISSED) else 1
    show = params.get("show") if _int_in(params.get("show"), 1, SHOW_MAX) else SHOW_DEFAULT
    conds = _conditions_of(spec)
    if not conds:
        return screen._refused(KIND, params, NO_CONDITIONS)
    user_id = ctx.get("user_id")
    from api.services.json_finite import scrub
    from api.services.screener import filters, query, ranking, snapshot_db
    run_spec, keep = screen._keep_unknowns(spec)
    kept_mode = keep.get("mode") == "kept"
    cat = explain._catalog()
    scope = [f for f in spec.get("filters") or [] if f.get("key") in _SCOPE]
    try:
        with snapshot_db.connect() as conn:
            ov = query._overlay(conn, None)
            plan = query.build_scan_sql(run_spec, ov, user_id=user_id, conn=conn)  # the engine's own refusal raises
            base = query.build_scan_sql({"filters": scope}, ov, user_id=user_id, conn=conn)
            leaf_where = lambda leaf: query.build_where([leaf], [], ov, list_joins=[], user_id=user_id, conn=conn)  # noqa: E731
            if plan.get("rank"):
                names = ", ".join(c.get("label") or c.get("key") or "" for c in plan["rank"]["criteria"])
                conds.append({"kind": "rank", "text": f"Has a value for every ranked measure ({names})",
                              "clauses": ranking.completeness_clauses(plan["rank"], ov.col_expr)})
            from api.services.screener import logic
            preds = []
            for c in conds:
                if c["kind"] == "rank":
                    preds.append((" AND ".join(c["clauses"]), []))
                elif c["kind"] == "group":
                    preds.append(logic.to_sql(c["node"], leaf_where))
                elif kept_mode and unknowns.is_exclusion(c["f"]):
                    preds.append(logic.to_sql({"none": [unknowns._complement(c["f"])]}, leaf_where))
                else:
                    where, ps = leaf_where(c["f"])
                    body = where.replace(" WHERE ", "", 1).strip() if where else ""
                    preds.append((f"COALESCE(({body}), 0)", list(ps)) if body else ("1", []))
            cols: dict = {}
            for c in conds:
                if c["kind"] == "filter":
                    for key in (c["f"].get("key"), c["f"].get("other")):
                        col = filters.column_for(key) if isinstance(key, str) else None
                        if col:
                            cols[key] = col
            sel = [f'{ov.col_expr("ticker")} AS "__t"']
            sel += [f'(CASE WHEN ({sql}) THEN 0 ELSE 1 END) AS "__m{i}"' for i, (sql, _) in enumerate(preds)]
            sel += [ov.select_item(col) for col in dict.fromkeys(cols.values())]
            inner = f"SELECT {', '.join(sel)} FROM {base['from_sql']}{base['where']}"
            missed = " + ".join(f'"__m{i}"' for i in range(len(preds)))
            stmt = f'SELECT * FROM ({inner}) WHERE ({missed}) BETWEEN 1 AND ? ORDER BY "__t" LIMIT ?'
            args = [p for _, ps in preds for p in ps] + list(base["describe_params"]) + [k_max, CAP + 1]
            rows = [dict(r) for r in conn.execute(stmt, args).fetchall()]
            n_scope = conn.execute(f"SELECT COUNT(*) FROM {base['from_sql']}{base['where']}",
                                   base["describe_params"]).fetchone()[0]
            full = conn.execute(f"SELECT COUNT(*) FROM {plan['from_sql']}{plan['where']}",
                                plan["describe_params"]).fetchone()[0] if plan.get("rank") else None
    except ValueError as e:
        return screen._refused(KIND, params, f"the Screener refused this spec: {e}")
    if len(rows) > CAP:
        return screen._refused(KIND, params, f"more than {CAP:,} stocks are that close, too many to rank; "
                                             "ask for fewer missed conditions")
    groups_rows: dict = {i: [] for i in range(len(conds))}
    multi, counts = [], {}
    for r in rows:
        sym = str(r.get("__t") or "").upper()
        miss = [i for i in range(len(conds)) if r.get(f"__m{i}")]
        counts[str(len(miss))] = counts.get(str(len(miss)), 0) + 1
        facts = {i: _measure(conds[i], r, cols) for i in miss}
        if len(miss) == 1:
            groups_rows[miss[0]].append({"symbol": sym, **facts[miss[0]]})
        else:
            multi.append({"symbol": sym, "missed": len(miss),
                          "conditions": [{"index": i, **{k: v for k, v in _describe(conds[i], cat).items()
                                                         if k in ("kind", "key", "label", "unit", "op", "text")},
                                          **facts[i]} for i in miss]})
    groups = []
    for i, c in enumerate(conds):
        if not groups_rows[i]:
            continue
        basis, ordered = _rank_rows(c, groups_rows[i])
        groups.append({"index": i, **_describe(c, cat), "basis": basis, "total": len(ordered), "rows": ordered[:show]})
    multi.sort(key=lambda m: (m["missed"], m["symbol"]))
    rank = plan.get("rank")
    top_n = rank.get("top_n") if rank else None
    outside = max(0, int(full) - int(top_n)) if top_n is not None and full is not None else None
    prov = screen._bars_provenance({"filters": scope}, user_id)
    as_of, stale, notes = screen._provenance_fields(prov)
    if keep.get("mode") == "dropped":
        notes.append("A stock with no known earnings date counts as missing this screen's earnings exclusion here, "
                     "as the run drops it.")
    data = {"origin": origin, "max_missed": k_max, "counts": dict(sorted(counts.items())), "groups": scrub(groups),
            "multi": scrub(multi[:show]), "multi_total": len(multi), "top_n": top_n, "outside_top_n": outside,
            "conditions": len(conds)}
    cov = {"evaluated": int(n_scope), "answered": int(n_scope), "dropped": 0, "not_computable": 0}
    return env.make_envelope(KIND, params, status="ok", freshness="periodic", as_of=as_of, source=SOURCE, data=data,
                             stale=stale, coverage=cov, notes=notes, provider_calls=0)
