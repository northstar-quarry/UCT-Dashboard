"""Scan steps of a study plan (design §3, S5): `scan.find`, `scan.explain`, `scan.run`.

  scan.find    {name, scope: mine | starters | mine+starters}          -> scalar (the screen: name, kind)
  scan.explain in {screen: $find}                                       -> table of criteria lines (no SQL)
  scan.run     in {screen: $find} | args {spec} | args {text},
               {compose?, columns?, internal_rows?}                     -> table (every match, up to 2,000 rows)

* scan.find is a LOOKUP, not a scan: it reads the member's own saved screens (`scan/sources.read_saved`, member-scoped)
  and the starters offered to them, and is never charged to the turn's scan allowance. The name match is the browser's
  (study/names.py, parity vectors in app/src/agent/contract/studyScanNames.contract.json). Several close names: an
  `asked/pick` step with the candidates. No match: an `asked/question` step listing the member's real names. Never a
  guess, never a run.
* scan.explain reads the spec only. Its lines are the screener's own wording (`grammar.explain` / `explain_leaf`), plus
  the order. A screen that names a hidden field anywhere is refused with the F-16 sentence and none of its criteria.
* scan.run resolves the spec (`sources.resolve`: the member's own screen by id, a hand-written spec, or criteria text),
  composes any refinement onto it with `refine.compose` (an order asked for replaces the screen's own, so the SQL orders
  EVERY match, the H-b rule), validates it (`spec.validate`: the field catalog and F-16), and pages `query.run_scan`
  internally (500 rows a page, at most 4 pages). Rank / filter / exclude / top then see the full match set; when a
  screen matches more than the cap, the table says so and a re-rank by a different key is refused (table.rank).
* REFUSALS BEFORE THE CHARGE (`precharge`): a hidden field anywhere in the resolved spec, its order chain included
  (`sort.then`), is the F-16 sentence; a relative-strength criterion or order is refused while `policy.RS_SORT_FIELD`
  is unset (AUDIT D6 / Q-A1: a list chosen by RS is not allowed until the owner rules on O-2); the Agent's Screener
  switch (UCT_AGENT_SCAN) off is refused. None of these spends the scan.
* 0 provider calls: the screener reads its own SQLite snapshot. Rows never leave the server except to the member.
"""
from __future__ import annotations

import math
from datetime import date, datetime
from typing import Any, Optional

from api.services.uct_agent.study.ops import OpRefused, OpSpec, Result, Table, register_op

SCOPES = ("mine", "starters", "mine+starters")
MAX_NAME = 80
PAGE = 500
MAX_PAGES = 4
MAX_INTERNAL = PAGE * MAX_PAGES                    # 2,000: table.MAX_ROWS
MAX_COLUMNS = 12
COMPOSE_KEYS = frozenset({"add", "remove", "sort", "rank", "logic"})
MEMBER_SOURCE = "UCT Screener"
SCREEN_SOURCE = ("uct", "screener")
#: the catalog dataset every scan op (and study.explain, which is scan.find + scan.explain) reads: its access check
SCREEN_DS = "screener.snapshot"


def _reads_screener(a: dict) -> tuple:
    return (SCREEN_DS,)
NAMES_SOURCE = ("uct", "member")                   # the member's own screen names (default-deny: `none`)
SCAN_OFF = "UCT Agent's Screener access is not switched on"


# ── the member's screens ─────────────────────────────────────────────────────────────────────────────────────────

def _user(ctx: dict) -> dict:
    return {"id": ctx.get("user_id"), "role": ctx.get("role")}


def library(ctx: dict, scope: str = "mine+starters") -> list:
    """[{"id", "name", "kind": "yours" | "starter", "spec"}], the member's own first (the browser's order). Starters are
    the ones OFFERED to this member (a `hidden` starter is never offered, as `offeredStarters` in the browser)."""
    from api.services.uct_agent.scan import sources
    out = []
    if scope in ("mine", "mine+starters"):
        for r in sources.read_saved(ctx.get("user_id")) or []:
            out.append({"id": str(r.get("id")), "name": r.get("name"), "kind": "yours", "spec": r.get("spec")})
    if scope in ("starters", "mine+starters"):
        from api.services.screener import saved_screens
        for s in saved_screens.starters(_user(ctx)) or []:
            if s.get("hidden"):
                continue
            out.append({"id": str(s.get("id")), "name": s.get("name"), "kind": "starter", "spec": s.get("spec")})
    return [s for s in out if isinstance(s.get("name"), str) and s["name"]]


def _find_args(a: dict) -> Optional[str]:
    n = a.get("name")
    if not isinstance(n, str) or not n.strip() or len(n) > MAX_NAME:
        return f"scan.find takes the screen's name (1 to {MAX_NAME} characters)"
    if a.get("scope", "mine+starters") not in SCOPES:
        return "scope is mine, starters or mine+starters"
    return None


def _quoted(names: list) -> str:
    q = [f"“{x}”" for x in names]
    return q[0] if len(q) == 1 else ", ".join(q[:-1]) + " or " + q[-1]


def _find(inputs: dict, a: dict, ctx: dict) -> Result:
    from api.services.uct_agent.study import names as N
    lib = library(ctx, a.get("scope", "mine+starters"))
    hit = N.resolve(a["name"], [{k: s[k] for k in ("id", "name", "kind")} for s in lib])
    if hit["kind"] == "ask":
        c = hit["candidates"]
        detail = (f"Did you mean your screen {_quoted(c)}?" if len(c) == 1 else f"Which screen do you mean: {_quoted(c)}?")
        raise OpRefused("ambiguous", detail, "asked", "pick", extra={"ask": {"candidates": c, "tier": hit["tier"]}})
    if hit["kind"] == "miss":
        names = hit["names"]
        detail = (f"I couldn't find one saved screen called “{a['name']}”"
                  + (f" (your screens: {', '.join(names)})" if names else " (you have no saved screens)") + ".")
        raise OpRefused("not_found", detail, "asked", "question", extra={"ask": {"candidates": names, "tier": "none"}})
    s = hit["screen"]
    t = Table(type="scalar", columns=[{"key": "name", "type": "text"}, {"key": "kind", "type": "text"}],
              rows=[{"name": s["name"], "kind": s["kind"], "screen_id": s["id"]}], sources=frozenset({NAMES_SOURCE}),
              meta={"screen": {"id": s["id"], "kind": s["kind"], "name": s["name"]}})
    return Result(t, counts={"name": s["name"], "kind": "your screen" if s["kind"] == "yours" else "a UCT starter screen",
                             "match": hit["tier"]})


# ── the spec behind a step ───────────────────────────────────────────────────────────────────────────────────────

def _criteria(spec: dict) -> dict:
    """What decides membership and order: never the display columns or the view (the Agent returns its own columns)."""
    return {k: spec[k] for k in ("filters", "logic", "sort", "rank") if spec.get(k) is not None}


def _base_spec(inputs: dict, a: dict, ctx: dict) -> tuple:
    """(validated spec, origin {"source", "name"?, "kind"?}) or OpRefused. Reads the member's own screen only."""
    from api.services.uct_agent.scan import sources, spec as scan_spec
    try:
        if "screen" in inputs:
            meta = inputs["screen"].meta.get("screen") or {}
            if meta.get("kind") == "yours":
                rec = sources.read_saved(ctx.get("user_id"), int(meta["id"]))
                if not rec:
                    raise OpRefused("not_found", "that saved screen isn't there any more", "refused", "stale")
                raw, origin = rec.get("spec"), {"source": "saved", "name": rec.get("name"), "kind": "yours"}
            else:
                st = next((s for s in library(ctx, "starters") if s["id"] == meta.get("id")), None)
                if st is None:
                    raise OpRefused("not_found", "that starter screen isn't offered any more", "refused", "stale")
                raw, origin = st["spec"], {"source": "starter", "name": st["name"], "kind": "starter"}
            if not isinstance(raw, dict):
                raise OpRefused("bad_screen", "that screen has no criteria the Agent can read", "refused", "rail")
            _hidden_check(raw)
            origin["asked_order"] = bool(raw.get("sort") or raw.get("rank"))
            return scan_spec.validate(_criteria(raw)), origin
        if a.get("spec") is not None:
            _hidden_check(a["spec"])
            return (scan_spec.validate(_criteria(a["spec"])),
                    {"source": "spec", "asked_order": bool(a["spec"].get("sort") or a["spec"].get("rank"))})
        spec, origin = sources.resolve({"text": a["text"]}, ctx.get("user_id"))
        return spec, {"source": "text", "asked_order": False}
    except scan_spec.SpecError as e:
        raise OpRefused("bad_spec", str(e), "refused", "rail") from None


def _hidden_check(spec: Any) -> None:
    """F-16: a hidden name ANYWHERE in the criteria, the whole order chain (`sort.then` at any depth) included, is the
    owner's sentence. named_fields walks every `key` / `other` / `f` / `column` at any depth."""
    from api.services.uct_agent.scan import hidden, spec as scan_spec
    why = hidden.refusal_for(scan_spec.named_fields(_criteria(spec) if isinstance(spec, dict) else spec))
    if why:
        raise OpRefused("hidden_field", why, "refused", "policy")


def _rs_check(spec: dict) -> None:
    from api.services.uct_agent.scan import spec as scan_spec
    from api.services.uct_agent.study import plan as P, policy
    rs = [k for k in scan_spec.named_fields(_criteria(spec)) if k in P._rs_keys() and k != policy.RS_SORT_FIELD]
    if rs:
        raise OpRefused("rs_pending", policy.RS_SCREEN_REFUSAL, "refused", "policy")


def _compose(spec: dict, delta: Optional[dict]) -> dict:
    from api.services.uct_agent.scan import refine, spec as scan_spec
    if not delta:
        return spec
    try:
        c = refine.compose(spec, delta)
    except refine.RefineError as e:
        raise OpRefused("bad_compose", str(e), "refused", "rail") from None
    if c.get("post"):
        raise OpRefused("bad_compose", "a session measure can't be added to a scan step", "refused", "rail")
    # the criteria only: a `view` named explicitly would be checked for its display columns (spec.validate), and the
    # Agent returns its own columns anyway
    out = {k: c[k] for k in ("filters", "sort", "rank", "logic") if c.get(k) is not None}
    try:
        return scan_spec.validate(out)
    except scan_spec.SpecError as e:
        raise OpRefused("bad_spec", str(e), "refused", "rail") from None


def resolved_spec(inputs: dict, a: dict, ctx: dict) -> tuple:
    spec, origin = _base_spec(inputs, a, ctx)
    spec = _compose(spec, a.get("compose"))
    _hidden_check(spec)
    _rs_check(spec)
    return spec, origin


# ── scan.explain ─────────────────────────────────────────────────────────────────────────────────────────────────

def _label(key: str) -> str:
    from api.services.screener import filters
    return (filters.FILTERS.get(key) or {}).get("label") or key


def _scope_line(f: dict) -> str:
    k = f.get("key")
    if k == "list":
        return "Only stocks in one of your own lists"
    if k == "tickers":
        v = f.get("value") if f.get("value") is not None else f.get("values")
        vals = v if isinstance(v, list) else [v]
        return "Only these tickers: " + ", ".join(str(x) for x in vals if isinstance(x, str))
    v = f.get("value") if f.get("value") is not None else f.get("values")
    vals = v if isinstance(v, list) else [v]
    return "Universe: " + ", ".join(str(x) for x in vals if isinstance(x, str))


def _leaf_line(f: dict) -> str:
    from api.services.screener import grammar
    if f.get("key") in ("list", "universe", "tickers"):
        return _scope_line(f)
    try:
        return grammar.explain_leaf(f)
    except Exception:  # noqa: BLE001 - a shape the grammar's words don't cover is named, never guessed
        return f"{_label(str(f.get('key')))} (a condition the Agent can't put in words)"


def _order_lines(spec: dict, asked_order: bool = True) -> list:
    from api.services.uct_agent.scan import spec as scan_spec
    rank = spec.get("rank")
    if isinstance(rank, dict) and rank.get("criteria"):
        parts = []
        for c in rank["criteria"]:
            w = c.get("weight")
            parts.append(f"{_label(c.get('key'))}" + (f" (weight {w:g})" if isinstance(w, (int, float)) and not isinstance(w, bool) else "")
                         + (" (lower is better)" if c.get("ascending") else ""))
        line = "Ranked by a weighted score of " + ", ".join(parts)
        if isinstance(rank.get("top_n"), int) and not isinstance(rank.get("top_n"), bool):
            line += f", keeping the top {rank['top_n']}"
        return [line]
    sort = spec.get("sort")
    if not isinstance(sort, dict):
        return []
    if not asked_order and sort == scan_spec.DEFAULT_SORT:
        return [scan_spec.DEFAULT_ORDER_NOTE.rstrip(".")]
    words, level, depth = [], sort, 0
    while isinstance(level, dict) and depth < 8:
        words.append(f"{_label(level.get('key'))}, {'lowest' if level.get('dir') == 'asc' else 'highest'} first")
        level, depth = level.get("then"), depth + 1
    return ["Ordered by " + "; then by ".join(words)]


def explain_lines(spec: dict, asked_order: bool = False) -> list:
    """[{depth, text}]: the criteria of a VALIDATED spec in the screener's words, then its order. Pure: no SQL."""
    from api.services.screener import grammar
    out = [{"depth": 0, "text": _leaf_line(f)} for f in spec.get("filters") or []]
    if spec.get("logic"):
        try:
            out += grammar.explain(spec["logic"])
        except Exception:  # noqa: BLE001
            out.append({"depth": 0, "text": "A group of conditions the Agent can't put in words"})
    if not out:
        out.append({"depth": 0, "text": "No conditions: every stock in the Screener"})
    return out + [{"depth": 0, "text": t} for t in _order_lines(spec, asked_order)]


def _explain(inputs: dict, a: dict, ctx: dict) -> Result:
    spec, origin = _base_spec(inputs, a, ctx)
    lines = explain_lines(spec, origin.get("asked_order", False))
    rows = [{"line": x["text"], "depth": int(x.get("depth") or 0)} for x in lines]
    t = Table(type="table", columns=[{"key": "line", "type": "text"}, {"key": "depth", "type": "count"}], rows=rows,
              sources=frozenset({NAMES_SOURCE}), meta={"screen": origin})
    return Result(t, counts={"name": origin.get("name") or "", "lines": len(rows)})


# ── scan.run ─────────────────────────────────────────────────────────────────────────────────────────────────────

def _run_args(a: dict) -> Optional[str]:
    if not set(a) <= {"spec", "text", "compose", "columns", "internal_rows"}:
        return "scan.run takes spec, text, compose, columns and internal_rows"
    if a.get("spec") is not None and not isinstance(a["spec"], dict):
        return "spec is a screener spec"
    if a.get("text") is not None and (not isinstance(a["text"], str) or not a["text"].strip() or len(a["text"]) > 600):
        return "text is the screener's criteria language (at most 600 characters)"
    c = a.get("compose")
    if c is not None and (not isinstance(c, dict) or not set(c) <= COMPOSE_KEYS):
        return "compose takes add, remove, sort, rank and logic"
    cols = a.get("columns")
    if cols is not None and (not isinstance(cols, list) or len(cols) > MAX_COLUMNS
                             or not all(isinstance(x, str) and x for x in cols)):
        return f"columns is a list of at most {MAX_COLUMNS} screener fields"
    n = a.get("internal_rows", MAX_INTERNAL)
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= MAX_INTERNAL:
        return f"internal_rows is 1 to {MAX_INTERNAL}"
    return None


def _run_node(n: dict) -> Optional[str]:
    a = n.get("args") or {}
    given = ["screen"] * ("screen" in (n.get("in") or {})) + [k for k in ("spec", "text") if a.get(k) is not None]
    if len(given) != 1:
        return "scan.run takes exactly one of a found screen (in.screen), a spec or criteria text"
    return None


def _run_columns_used(a: dict) -> tuple:
    """Every field the step's ARGS name, so the plan validator refuses a hidden or RS field before admission (F-16,
    AUDIT D6). The order chain (`sort.then`) and the rank criteria are walked at any depth. Criteria text is checked
    for the member's own words for a hidden field (hidden.HIDDEN_PHRASES): a hit names that field."""
    from api.services.uct_agent.scan import hidden, spec as scan_spec
    keys = list(scan_spec.named_fields({k: a[k] for k in ("compose",) if isinstance(a.get(k), dict)}))
    if isinstance(a.get("compose"), dict):
        for f in a["compose"].get("add") or []:
            keys += scan_spec.named_fields(f)
    if isinstance(a.get("spec"), dict):
        keys += scan_spec.named_fields(_criteria(a["spec"]))
    keys += [c for c in a.get("columns") or [] if isinstance(c, str)]
    if isinstance(a.get("text"), str):
        hit = hidden.hidden_phrase_in(a["text"])
        if hit:
            keys.append(hit[0])
    return tuple(dict.fromkeys(k for k in keys if isinstance(k, str)))


def _precharge(inputs: dict, a: dict, ctx: dict) -> None:
    from api.services.uct_agent.marketdata import gateway
    if not gateway.scan_enabled():
        raise OpRefused("scan_off", SCAN_OFF, "refused", "policy")
    resolved_spec(inputs, a, ctx)


def _iso(v) -> Optional[str]:
    if v is None:
        return None
    s = str(v).strip()
    for fmt in ("%Y-%m-%d", "%Y%m%d"):
        try:
            return datetime.strptime(s[:10] if fmt == "%Y-%m-%d" else s[:8], fmt).date().isoformat()
        except ValueError:
            continue
    return None


def _column_spec(key: str) -> dict:
    from api.services.screener import filters
    from api.services.uct_agent.study.datasets import screener as DS
    row = next((r for r in filters.field_catalog() if r["key"] == key), {})
    typ = "date" if key.endswith("_date") else {"range": "number", "bool": "bool", "enum": "enum"}.get(row.get("type"), "number")
    col = {"key": key, "type": typ, "label": row.get("label") or key, "source": DS.source_for(key, row.get("category"))}
    unit = DS._unit(row.get("unit"))
    if unit:
        col["unit"] = unit
    return col


def _order_key(spec: dict) -> Optional[str]:
    s = spec.get("sort")
    return s.get("key") if isinstance(s, dict) and isinstance(s.get("key"), str) else None


def _clean(v):
    if isinstance(v, float) and not math.isfinite(v):
        return None
    return v


def _run(inputs: dict, a: dict, ctx: dict) -> Result:
    from api.services.screener import query
    from api.services.uct_agent.scan import hidden, screen as S, spec as scan_spec
    spec, origin = resolved_spec(inputs, a, ctx)
    catalog = scan_spec.catalog_keys()
    columns = scan_spec.column_keys()
    want = [c for c in a.get("columns") or []]
    ok_key = _order_key(spec)
    extra = [ok_key] if ok_key and ok_key not in want else []
    cols = [c for c in dict.fromkeys(want + extra) if c in catalog and c in columns and hidden.agent_column(c, catalog)]
    bad = [c for c in want if c not in cols]
    if bad:
        raise OpRefused("unknown_column", f"the Screener has no column {bad[0]!r}", "refused", "rail")
    run_spec = dict(spec, columns=["ticker", *cols])
    limit = a.get("internal_rows", MAX_INTERNAL)
    rows: list = []
    total = 0
    try:
        for page in range(1, MAX_PAGES + 1):
            size = min(PAGE, limit - len(rows))
            if size <= 0:
                break
            out = query.run_scan({**run_spec, "page": page, "page_size": PAGE}, user_id=ctx.get("user_id"), user=None)
            total = int(out.get("total") or 0)
            got = list(out.get("rows") or [])
            rows.extend(got[:size])
            if len(got) < PAGE or len(rows) >= min(total, limit):
                break
        prov = S._bars_provenance(spec, ctx.get("user_id"))
    except ValueError as e:                      # the screener's own refusal, in its own words
        raise OpRefused("screener_refused", f"the Screener refused this scan: {e}", "refused", "rail") from None
    cov, _listed = S._coverage(spec, ctx.get("user_id"))
    as_of, stale, notes = S._provenance_fields(prov)
    notes += S._coverage_notes(cov)
    if spec.get("sort") == scan_spec.DEFAULT_SORT:
        notes.append(scan_spec.DEFAULT_ORDER_NOTE)
    out_rows = []
    for r in rows:
        rec = {"symbol": r.get("ticker")}
        for c in cols:
            v = _clean(r.get(c))
            rec[c] = _iso(v) if c.endswith("_date") else v
        out_rows.append(rec)
    col_specs = [{"key": "symbol", "type": "text"}] + [_column_spec(c) for c in cols]
    srcs = {SCREEN_SOURCE} | {tuple(c["source"]) for c in col_specs if c.get("source")}
    counts = {"total": total, "fetched": len(out_rows), "order_label": _label(ok_key) if ok_key else "a weighted rank"}
    if origin.get("name"):
        counts["name"] = origin["name"]
    counts["label"] = (f"your screen “{origin['name']}”" if origin.get("kind") == "yours"
                       else f"the UCT starter screen “{origin['name']}”" if origin.get("kind") == "starter"
                       else "the screen")
    meta = {"member_sources": [MEMBER_SOURCE], "notes": notes, "order_key": ok_key, "stale": stale}
    if as_of:
        meta["as_of"] = as_of
    if total > len(out_rows):
        counts["truncated_total"] = total
        meta["partial_of"] = total
        notes.append(f"Only the first {len(out_rows)} of {total} matches (in the scan's own order) were read; "
                     "every later step covers those.")
    t = Table(type="table", columns=col_specs, rows=out_rows, ordered=True, sources=frozenset(srcs), meta=meta)
    return Result(t, counts=counts)


register_op(OpSpec("scan.find", {}, "scalar", _find, _find_args, reads=_reads_screener, dated=False))
register_op(OpSpec("scan.explain", {"screen": ("scalar",)}, "table", _explain, reads=_reads_screener, dated=False))
register_op(OpSpec("scan.run", {"screen": ("scalar",)}, "table", _run, _run_args, scan=True, reads=_reads_screener, dated=False,
                   columns_used=_run_columns_used, check_node=_run_node, optional=frozenset({"screen"}),
                   precharge=_precharge))
