"""The study plan: wire format and the PURE validator (design §2.1). Runs before admission, so a refused plan spends
nothing (the gateway's `validate` hook).

  {"v": 1,
   "nodes": [{"id": "n1", "op": "<operator>", "in": {"<name>": "$nK"}, "args": {…}}],
   "show":  {"tables": ["$n3"], "summary": "<template id>"}}

  optional "dates": {"from"|"after": D, "to"|"before": D}: the member's time bound (study/bounds.py), enforced by exec
  on every step's reported events and rows.

Checked: version; plan ≤ 8 KB; dates well formed (and at least one step that reads history); 1-12 nodes; ids `n1`..`n99`, unique; operators registered; input names match the
operator; every reference points to an EARLIER node (so the DAG is acyclic by construction) and its handle type is
accepted; an inline series reference (study/series.py) names an ARMED catalog dataset, its own key and displayable
fields; argument references (compare's `then: "$nK.selected"`) point to an earlier find; operator args well formed; ≤ 8 distinct dataset loads; ≤ 2 scan nodes; no hidden field (F-16 sentence)
and no relative-strength field while `policy.RS_SORT_FIELD` is unset (AUDIT D6, fails closed); `show` names ≤ 4
existing nodes and a known template whose required operators are present.
The model never computes a date and never types a ticker here: tickers move between nodes by reference only.
"""
from __future__ import annotations

import copy
import json
import re
from typing import Any, Optional

PLAN_VERSION = 1
MAX_NODES = 12
MAX_LOADS = 8
MAX_SCANS = 2
MAX_PLAN_BYTES = 8192
MAX_SHOWN = 4
ID_RE = re.compile(r"^n[1-9][0-9]?$")
REF_RE = re.compile(r"^\$(n[1-9][0-9]?)$")
INPUT_RE = re.compile(r"^[a-z][a-z0-9_]{0,15}$")


def _refusal(code: str, detail: str) -> tuple:
    return None, {"code": code, "detail": detail}


def _rs_keys() -> frozenset:
    from api.services.screener import filters
    return frozenset(x["key"] for x in filters.field_catalog() if x.get("category") == "relative_strength")


def _column_refusal(keys: tuple) -> Optional[dict]:
    from api.services.uct_agent.scan import hidden
    from api.services.uct_agent.study import policy
    ks = [k for k in keys if isinstance(k, str)]
    why = hidden.refusal_for(ks)
    if why:
        return {"code": "hidden_field", "detail": why}
    rs = [k for k in ks if k in _rs_keys() and k != policy.RS_SORT_FIELD]
    if rs:
        return {"code": "rs_pending", "detail": policy.RS_REFUSAL}
    return None


#: a column named after a horizon ("close.5s", "ret.20s", "close.back_3m"): the outcome steps make one per horizon
HORIZON_KEY_RE = re.compile(r"^[A-Za-z0-9_]+\.(?:back_)?\d+[smd]$")
#: steps whose table keeps its input table's columns (a reference through them reads the input's columns)
KEEPS_COLUMNS = frozenset({"filter", "exclude", "rank"})


def horizon_columns(node: dict, made: dict) -> Optional[frozenset]:
    """The horizon-named columns one step makes, from its args alone, or None when that is not known from the plan
    (no claim is then made). 2026-12-05, research refinements ("now do it for 20 days"): a horizon is written twice
    in a plan, in the outcome step's horizons and in the column names a later step reads (stats of "close.5s"); an edit
    of one without the other passed validate and failed at run time, after the repair round."""
    from api.services.uct_agent.study.ops import series_ops as SO
    op, ins, a = node.get("op"), node.get("in") or {}, node.get("args") or {}
    if op in KEEPS_COLUMNS:
        m = REF_RE.match(ins.get("t")) if isinstance(ins.get("t"), str) else None
        return made.get(m.group(1)) if m else None
    if op == "calendar_events":
        return frozenset()
    hs = a.get("horizons")
    if op == "similar" and not hs:
        return frozenset()
    if not isinstance(hs, list) or not all(isinstance(h, dict) and len(h) == 1 for h in hs):
        return None
    codes = [SO._hl(h)[0] for h in hs]
    if op == "event_study":
        return frozenset(f"{p}.{c}" for c in codes for p in ("ret", "exit", "outcome"))
    ref = ins.get("fwd") if op == "similar" else ins.get("s")
    fields = ref.get("field") if isinstance(ref, dict) else None
    fields = [fields] if isinstance(fields, str) else fields
    if op not in ("forward", "backward", "similar") or not isinstance(fields, list):
        return None
    pre = "back_" if op == "backward" else ""
    return frozenset(f"{f}.{pre}{c}" for f in fields for c in codes)


def horizon_column_refusal(nid: str, ins: dict, keys: tuple, made: dict) -> Optional[str]:
    """A step naming a horizon column its input step does not make: the columns it does make, and why (the fix)."""
    m = REF_RE.match(ins.get("t")) if isinstance(ins.get("t"), str) else None
    known = made.get(m.group(1)) if m else None
    if known is None:
        return None
    for k in keys:
        if isinstance(k, str) and HORIZON_KEY_RE.match(k) and k not in known:
            has = (f"its horizon columns are {', '.join(sorted(known))}" if known else
                   "it makes no horizon columns (a calendar window's outcome column is close.window)")
            return (f"step {nid}: {k!r} is not a column of step {m.group(1)}: {has}. A column is named after its "
                    "horizon, so a changed horizon renames it: name one of those")
    return None


def datasets_of(node: Any) -> list:
    """Every dataset id one step reads: each INLINE series reference's `ds`, then what the operator's `reads` declares
    from its args. Pure. An operator that declares no `reads` (unclassified) reads nothing here, and fails the rail."""
    from api.services.uct_agent.study import ops as O
    if not isinstance(node, dict):
        return []
    ins, args = node.get("in") or {}, node.get("args") or {}
    out = [r.get("ds") for r in (ins.values() if isinstance(ins, dict) else ()) if isinstance(r, dict)]
    spec = O.OPS.get(node.get("op")) if isinstance(node.get("op"), str) else None
    if spec is not None and spec.reads is not None and isinstance(args, dict):
        out += list(spec.reads(args) or ())
    return list(dict.fromkeys(d if isinstance(d, str) else repr(d) for d in out))


def access_refusal(node: Any) -> Optional[str]:
    """UCT_AGENT_STUDY_DATASETS for one step: the first refusal `catalog.dataset_refusal` gives for a dataset the step
    reads, else None. THE ONE per-step access check: plan.validate runs it on every node (study.run) and
    kinds._explain on its scan.find step (study.explain)."""
    from api.services.uct_agent.study import catalog
    for ds in datasets_of(node):
        why = catalog.dataset_refusal(ds, gates=False)     # the LIST; each op keeps its own gate check
        if why:
            return why
    return None


def _has_thrust(cond: Any) -> bool:
    if not isinstance(cond, dict):
        return False
    if "all" in cond or "any" in cond:
        return any(_has_thrust(c) for c in (cond.get("all") or cond.get("any") or []))
    if "not" in cond:
        return _has_thrust(cond["not"])
    return cond.get("op") == "thrust"


def validate(plan: Any) -> tuple:
    """(normalised plan, None) or (None, {"code", "detail"}). Pure: reads no data."""
    from api.services.uct_agent.study import ops as O
    from api.services.uct_agent.study import present
    from api.services.uct_agent.study import series as S
    from api.services.uct_agent.study import bounds as B
    if not isinstance(plan, dict) or not set(plan) <= {"v", "nodes", "show", "dates"}:
        return _refusal("bad_plan", "a study plan is {v, nodes, show, dates?}")
    if plan.get("v") != PLAN_VERSION:
        return _refusal("bad_version", "this plan version is not supported")
    try:
        size = len(json.dumps(plan, separators=(",", ":")))
    except (TypeError, ValueError):
        return _refusal("bad_plan", "the plan must be plain JSON")
    if size > MAX_PLAN_BYTES:
        return _refusal("too_big", "the plan is too large")
    if "dates" in plan:                             # the member's time bound (study/bounds.py), enforced by exec
        why = B.check(plan["dates"])
        if why:
            return _refusal("bad_dates", why)
        # an EVENT ANCHOR reads its series (study/anchors.py): the same access rail as a step's series reference
        from api.services.uct_agent.study import anchors as A
        from api.services.uct_agent.study import catalog
        for _side, a in A.anchors_of(plan["dates"]):
            ref = A.series_ref(a)
            why = catalog.dataset_refusal(ref["ds"], gates=False)
            if why:
                return _refusal("dataset_unavailable", f"dates: {why}")
            why = S.check_ref(ref, single=True)
            if why:
                return _refusal("bad_dates", f"dates: {why}")
    nodes = plan.get("nodes")
    if not isinstance(nodes, list) or not 1 <= len(nodes) <= MAX_NODES:
        return _refusal("too_many_nodes", f"a plan has one to {MAX_NODES} steps")
    out_type: dict = {}
    made: dict = {}                             # step id -> the horizon columns it makes (None: not known)
    loads: set = set()
    scans = 0
    for n in nodes:
        if not isinstance(n, dict) or not set(n) <= {"id", "op", "in", "args"}:
            return _refusal("bad_node", "a step is {id, op, in, args}")
        nid, op = n.get("id"), n.get("op")
        if not isinstance(nid, str) or not ID_RE.match(nid):
            return _refusal("bad_id", "step ids are n1 to n99")
        if nid in out_type:
            return _refusal("duplicate_id", f"step id {nid} is used twice")
        spec = O.OPS.get(op) if isinstance(op, str) else None
        if spec is None:
            return _refusal("unknown_op", f"step {nid}: unknown operator")
        ins = n.get("in") or {}
        args = n.get("args") or {}
        if not isinstance(ins, dict) or not isinstance(args, dict):
            return _refusal("bad_node", f"step {nid}: in and args are objects")
        if "*" in spec.inputs:
            lo, hi = spec.n_inputs
            if not lo <= len(ins) <= hi or not all(isinstance(k, str) and INPUT_RE.match(k) for k in ins):
                return _refusal("bad_inputs", f"step {nid}: {op} takes {lo} to {hi} inputs")
            accepted = {k: spec.inputs["*"] for k in ins}
        else:
            if not set(spec.inputs) - set(spec.optional) <= set(ins) <= set(spec.inputs):
                return _refusal("bad_inputs", f"step {nid}: {op} takes {', '.join(sorted(spec.inputs)) or 'no inputs'}")
            accepted = spec.inputs
        for name, ref in ins.items():
            if isinstance(ref, dict):
                kinds = accepted[name]
                if O.SERIES_REF not in kinds and O.SERIES_REF1 not in kinds:
                    return _refusal("bad_ref", f"step {nid}: input {name} must name an earlier step")
                why = S.check_ref(ref, single=O.SERIES_REF not in kinds)
                if why:
                    return _refusal("bad_series", f"step {nid}: {why}")
                loads |= S.load_keys(ref)
                continue
            m = REF_RE.match(ref) if isinstance(ref, str) else None
            if not m or m.group(1) not in out_type:
                return _refusal("bad_ref", f"step {nid}: input {name} must name an earlier step")
            if out_type[m.group(1)] not in accepted[name]:
                return _refusal("type_mismatch", f"step {nid}: input {name} cannot take a {out_type[m.group(1)]}")
        why = spec.check_args(args) or spec.check_node({"in": ins, "args": args})
        if why:
            return _refusal("bad_args", f"step {nid}: {why}")
        for dep, _attr in spec.arg_refs(args):
            if dep not in out_type or out_type[dep] != "events":
                return _refusal("bad_ref", f"step {nid}: its arguments must refer to an earlier find step")
        why = access_refusal(n)                     # every dataset this step reads is LISTED and armed (fails closed)
        if why:
            return _refusal("dataset_unavailable", f"step {nid}: {why}")
        col = _column_refusal(tuple(spec.columns_used(args) or ()))
        if col:
            return None, col
        why = horizon_column_refusal(nid, ins, tuple(spec.columns_used(args) or ()), made)
        if why:
            return _refusal("bad_args", why)
        made[nid] = horizon_columns(n, made)
        loads |= set(spec.loads(n))
        scans += 1 if spec.scan else 0
        out_type[nid] = spec.out_type
        if spec.same_type_as is not None:
            src = ins.get(spec.same_type_as)
            m = REF_RE.match(src) if isinstance(src, str) else None
            out_type[nid] = out_type[m.group(1)] if m else "series" if isinstance(src, dict) else spec.out_type
    if "dates" in plan and not any(O.OPS[n["op"]].dated for n in nodes):
        return _refusal("dates_unsupported", "these steps read today's snapshot only, so they can't be limited to dates")
    if len(loads) > MAX_LOADS:
        return _refusal("too_many_loads", f"a plan reads at most {MAX_LOADS} datasets")
    # ONE event rule that states its own lines (a calendar_events step, a thrust find, an analog search's criteria):
    # their lines together with every other disclosure could pass the card's STUDY_MAX_FACTS, and a disclosure is
    # never cut (#3912 merge 12-04; the analog search joined at the #3878 merge, 12-05)
    # the SAME calendar rule over a second series is one rule, stated once (2026-12-05, "compare that with the Nasdaq":
    # the rule lines are the first calendar step's, so a repeat adds no disclosure); a rule is its args
    rules = {("calendar", json.dumps(n.get("args") or {}, sort_keys=True)) if n["op"] == "calendar_events" else n["id"]
             for n in nodes if n["op"] in ("calendar_events", "similar")
             or (n["op"] == "find" and ("name" in (n.get("args") or {}) or _has_thrust((n.get("args") or {}).get("cond"))))}
    if len(rules) > 1:
        return _refusal("one_event_rule", "a study uses one analog search, one calendar rule or one breadth thrust; "
                                          "ask for each separately. To measure another series at the same events, add "
                                          "a forward step over it at them (at: \"$nK\"), or repeat the same calendar "
                                          "rule over it")
    if scans > MAX_SCANS:
        return _refusal("too_many_scans", f"a plan runs at most {MAX_SCANS} scans")
    show = plan.get("show") or {}
    if not isinstance(show, dict) or not set(show) <= {"tables", "summary"}:
        return _refusal("bad_show", "show is {tables, summary}")
    tables = show.get("tables") or []
    if not isinstance(tables, list) or not 1 <= len(tables) <= MAX_SHOWN:
        return _refusal("bad_show", f"show one to {MAX_SHOWN} results")
    for ref in tables:
        m = REF_RE.match(ref) if isinstance(ref, str) else None
        if not m or m.group(1) not in out_type:
            return _refusal("bad_show", "show names steps of this plan")
    tmpl = show.get("summary", present.DEFAULT_TEMPLATE)
    why = present.check_template(tmpl, [n["op"] for n in nodes])
    if why:
        return _refusal("bad_template", why)
    norm = copy.deepcopy(plan)
    norm["show"] = {"tables": list(tables), "summary": tmpl}
    for n in norm["nodes"]:
        n.setdefault("in", {})
        n.setdefault("args", {})
    return norm, None


def check(params: Any) -> Optional[str]:
    """The gateway's pre-admission hook: None, or the member-facing reason the plan is refused."""
    _norm, why = validate(params)
    return why["detail"] if why else None


#: the replayed plan's bound (compact JSON characters); a longer plan replays its operator names only
MAX_SKELETON_CHARS = 3000


def skeleton(plan: Any) -> Optional[dict]:
    """study.run's VALUE-FREE skeleton (AGENT-COMMON-ARCHITECTURE §3.3, R2 2026-12-05): {"what", "args": {"plan"}} rebuilt
    from the plan AS VALIDATED (plan.validate's normalised copy), so a later turn's "redo that study, but ..." can edit
    it. `what` is request_note's operator-only line (no digit, no ticker). `args.plan` carries exactly what the MODEL'S
    OWN plan says, nothing added: operators, their params (thresholds, horizons, episode rules), dataset ids, keys and
    fields, the asked dates bound. Never a result: the plan is written before anything runs, and nothing here reads data
    (tests/test_uct_agent_study_skeleton.py: every scalar of the skeleton is a scalar of the plan as written, and no
    value, event date or count of the run appears). None when the plan does not validate (an older or tampered row
    replays nothing)."""
    norm, why = validate(plan)
    if why:
        return None
    ops = [n["op"] for n in norm["nodes"]]
    body = {k: norm[k] for k in ("v", "dates", "nodes", "show") if k in norm}
    if len(json.dumps(body, separators=(",", ":"))) > MAX_SKELETON_CHARS:
        body = {"steps": ops}
    return {"what": _note_words(ops), "args": {"plan": body}}


def _note_words(ops: list) -> str:
    return f"UCT ran a study for the member (steps: {', '.join(ops)}); its results were shown to the member only"


def request_note(plan: dict) -> str:
    """The value-free one-line replay note, rebuilt from the VALIDATED plan only (operator names)."""
    ops = [n["op"] for n in plan.get("nodes") or []]
    return f"[{_note_words(ops)}.]"
