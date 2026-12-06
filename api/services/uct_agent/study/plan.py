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


def _refusal(code: str, detail: str, hint: Optional[str] = None) -> tuple:
    return None, {"code": code, "detail": detail, **({"hint": hint} if hint else {})}


#: SO-1 (2026-12-06 fulfilment audit): the repair round's fix for the two KNOWABILITY refusals, which were found only at
#: run time (after the browser had run the plan) and so never reached the one repair round
ENTRY_HINT = "Leave entry out: UCT starts at the next session's close and tells the member so."
SPLIT_HINT = ("Remove the split: a split by an outcome can't be made, and UCT tells the member so. Split by a reading "
              "known on each event's own session (values_at at the events, joined on date) ONLY when the member asked "
              "for that reading.")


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


#: R3 2026-12-05: THE PLAN VOCABULARY ACCEPTS THE NATURAL SYNONYMS of its closed tokens, the words the guide itself uses
#: for them ("the first sessions of EACH month", "the LATEST available readings" = ref today, each dataset's latest final
#: session). (op, arg) -> {synonym: token}; matched trimmed and case-blind; anything else is checked as written.
_PER = ("each {u}", "every {u}", "per {u}", "{u}s", "{u}ly", "a {u}")
PLAN_SYNONYMS = {
    ("calendar_events", "of"): {**{w.format(u=u): u for u in ("month", "quarter", "year") for w in _PER},
                                "monthly": "month", "quarterly": "quarter", "yearly": "year", "annually": "year",
                                "annual": "year"},
    ("similar", "ref"): {w: "today" for w in ("latest", "latest_available", "latest available", "now", "current",
                                               "most recent", "most_recent")},
}
#: a forward-horizon column name (close.5s, pct_above_50sma.20d): what a calendar WINDOW step never has
_HORIZON_COL = re.compile(r"^[a-z0-9_.]+\.[0-9]+[sdm]$")


def _with_synonyms(plan: dict) -> dict:
    """A copy of `plan` with every PLAN_SYNONYMS word replaced by its token (the input is never changed)."""
    out = copy.deepcopy(plan)
    for n in out.get("nodes") or [] if isinstance(out.get("nodes"), list) else []:
        a = n.get("args") if isinstance(n, dict) else None
        if not isinstance(a, dict):
            continue
        for (op, key), words in PLAN_SYNONYMS.items():
            v = a.get(key)
            if n.get("op") == op and isinstance(v, str) and v.strip().lower() in words:
                a[key] = words[v.strip().lower()]
    return out


def _fit_template(tmpl: Any, ops: list) -> tuple:
    """(template, None) or (None, why). A KNOWN summary template whose steps the plan lacks is replaced when exactly ONE
    template fits the plan's steps (R3: a similar plan asked for stats.v1 gets similar.v1). Anything else is refused,
    naming the templates that fit (an unknown id, none or several fitting)."""
    from api.services.uct_agent.study import present
    why = present.check_template(tmpl, ops)
    if not why:
        return tmpl, None
    t = present.templates()
    fit = [k for k, v in t.items() if v["requires"] and all(o in ops for o in v["requires"])]
    if isinstance(tmpl, str) and tmpl in t and len(fit) == 1:
        return fit[0], None
    return None, why


def validate(plan: Any) -> tuple:
    """(normalised plan, None) or (None, {"code", "detail"}). Pure: reads no data."""
    from api.services.uct_agent.study import ops as O
    from api.services.uct_agent.study import present
    from api.services.uct_agent.study import series as S
    from api.services.uct_agent.study import bounds as B
    if not isinstance(plan, dict) or not set(plan) <= {"v", "nodes", "show", "dates"}:
        return _refusal("bad_plan", "a study plan is {v, nodes, show, dates?}")
    plan = _with_synonyms(plan)
    if plan.get("v") != PLAN_VERSION:
        return _refusal("bad_version", f"this plan version is not supported; a plan says \"v\": {PLAN_VERSION}")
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
            return _refusal("unknown_op", f"step {nid}: unknown operator {str(op)[:24]!r} (operators: {', '.join(sorted(O.OPS))})")
        ins = n.get("in") or {}
        args = n.get("args") or {}
        if not isinstance(ins, dict) or not isinstance(args, dict):
            return _refusal("bad_node", f"step {nid}: in and args are objects")
        if "*" in spec.inputs:
            lo, hi = spec.n_inputs
            if not lo <= len(ins) <= hi or not all(isinstance(k, str) and INPUT_RE.match(k) for k in ins):
                return _refusal("bad_inputs", f"step {nid}: {op} takes {lo} to {hi} inputs (this step has {len(ins)}; "
                                              f"one input may carry up to 4 fields)")
            accepted = {k: spec.inputs["*"] for k in ins}
        else:
            if not set(spec.inputs) - set(spec.optional) <= set(ins) <= set(spec.inputs):
                miss = sorted(set(spec.inputs) - set(spec.optional) - set(ins))
                extra = sorted(str(k)[:24] for k in set(ins) - set(spec.inputs))
                return _refusal("bad_inputs", f"step {nid}: {op} takes {', '.join(sorted(spec.inputs)) or 'no inputs'}"
                                + (f"; add in.{', in.'.join(miss)}" if miss else "") + (f" (not {', '.join(extra[:4])})" if extra else ""))
            accepted = spec.inputs
        for name, ref in ins.items():
            if isinstance(ref, dict):
                kinds = accepted[name]
                if O.SERIES_REF not in kinds and O.SERIES_REF1 not in kinds:
                    return _refusal("bad_ref", f"step {nid}: input {name} must name an earlier step as \"$nK\"")
                why = S.check_ref(ref, single=O.SERIES_REF not in kinds)
                if why:
                    return _refusal("bad_series", f"step {nid}: {why}")
                loads |= S.load_keys(ref)
                continue
            m = REF_RE.match(ref) if isinstance(ref, str) else None
            if not m or m.group(1) not in out_type:
                return _refusal("bad_ref", f"step {nid}: input {name} must name an earlier step as \"$nK\"")
            if out_type[m.group(1)] not in accepted[name]:
                return _refusal("type_mismatch", f"step {nid}: input {name} cannot take a {out_type[m.group(1)]}")
        why = spec.check_args(args) or spec.check_node({"in": ins, "args": args})
        if why:
            return _refusal("bad_args", f"step {nid}: {why}")
        for dep, _attr in spec.arg_refs(args):
            if dep not in out_type or out_type[dep] != "events":
                return _refusal("bad_ref", f"step {nid}: its arguments must refer to an earlier find step")
        why = _window_column_refusal(n, nodes)
        if why:
            return _refusal("bad_args", f"step {nid}: {why}")
        # ⛔ KNOWABILITY before anything runs (SO-1 2026-12-06): the same rules, in the same words, as the run-time checks
        # (series_ops.entry_rule, outcomes._stats), which stay as the backstop
        why = _late_entry_refusal(n, nodes)
        if why:
            return _refusal("entry_after_close", f"step {nid}: {why}", ENTRY_HINT)
        why = _split_after_event_refusal(n, nodes)
        if why:
            return _refusal("split_after_event", f"step {nid}: {why}", SPLIT_HINT)
        why = access_refusal(n)                     # every dataset this step reads is LISTED and armed (fails closed)
        if why:
            return _refusal("dataset_unavailable", f"step {nid}: {why}")
        col = _column_refusal(tuple(spec.columns_used(args) or ()))
        if col:
            return None, col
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
    if sum(1 for n in nodes if n["op"] in ("calendar_events", "similar")
           or (n["op"] == "find" and ("name" in (n.get("args") or {}) or _has_thrust((n.get("args") or {}).get("cond"))))) > 1:
        return _refusal("one_event_rule", "a study uses one analog search, one calendar rule or one breadth thrust; "
                                          "ask for each separately")
    if scans > MAX_SCANS:
        return _refusal("too_many_scans", f"a plan runs at most {MAX_SCANS} scans")
    show = plan.get("show") or {}
    if not isinstance(show, dict) or not set(show) <= {"tables", "summary"}:
        return _refusal("bad_show", "show is {tables, summary}")
    tables = show.get("tables") or []
    if not isinstance(tables, list) or not 1 <= len(tables) <= MAX_SHOWN:
        return _refusal("bad_show", f"show.tables names one to {MAX_SHOWN} steps to show, e.g. [\"${nodes[-1]['id']}\"]")
    for ref in tables:
        m = REF_RE.match(ref) if isinstance(ref, str) else None
        if not m or m.group(1) not in out_type:
            return _refusal("bad_show", "show.tables names steps of this plan as \"$nK\"")
    tmpl, why = _fit_template(show.get("summary", present.DEFAULT_TEMPLATE), [n["op"] for n in nodes])
    if why:
        return _refusal("bad_template", why)
    norm = copy.deepcopy(plan)
    norm["show"] = {"tables": list(tables), "summary": tmpl}
    for n in norm["nodes"]:
        n.setdefault("in", {})
        n.setdefault("args", {})
    return norm, None


def _upstream(ref: Any, nodes: list) -> list:
    """The steps a "$nK" input comes from, itself first, then everything it reads (in plan order of discovery)."""
    by_id = {x.get("id"): x for x in nodes if isinstance(x, dict)}
    out, todo = [], [ref]
    while todo:
        r = todo.pop()
        m = REF_RE.match(r) if isinstance(r, str) else None
        node = by_id.get(m.group(1)) if m else None
        if node is None or node in out:
            continue
        out.append(node)
        todo.extend(v for v in (node.get("in") or {}).values() if isinstance(v, str))
    return out


def _datasets_in(x: Any, nodes: list) -> list:
    """The dataset ids behind one input: an inline series reference's own, or every dataset its upstream steps read."""
    if isinstance(x, dict):
        return [x.get("ds")] if isinstance(x.get("ds"), str) else []
    return [d for u in _upstream(x, nodes) for d in datasets_of(u)]


def _late_entry_refusal(n: dict, nodes: list) -> Optional[str]:
    """An explicit entry at the event session's close, for events from data published AFTER the close measured on a series
    known at the close: series_ops.entry_rule's refusal, before anything runs."""
    from api.services.uct_agent.study import catalog
    from api.services.uct_agent.study.ops import series_ops as SO
    a, ins = n.get("args") or {}, n.get("in") or {}
    if n.get("op") not in ("forward", "event_study", "similar") or a.get("entry") != "event_close":
        return None
    if n["op"] == "similar":
        if "fwd" not in ins:
            return None
        events = [d for k, x in ins.items() if k != "fwd" for d in _datasets_in(x, nodes)]
        outcome = _datasets_in(ins["fwd"], nodes)
    else:
        events, outcome = _datasets_in(ins.get("at"), nodes), _datasets_in(ins.get("s"), nodes)
    late = catalog.after_close_sources(events)
    if not late or catalog.after_close_sources(outcome):
        return None
    return SO.late_entry_detail(late)


def _split_after_event_refusal(n: dict, nodes: list) -> Optional[str]:
    """A stats split whose condition names a column an upstream step measured AFTER the event (a forward / event_study /
    analog outcome per horizon; a calendar window's close.window or exit): outcomes._stats's refusal, before anything runs."""
    from api.services.uct_agent.study import where as W
    from api.services.uct_agent.study.ops import calendar as CAL
    from api.services.uct_agent.study.ops import outcomes as OC
    from api.services.uct_agent.study.ops import series_ops as SO
    a = n.get("args") or {}
    if n.get("op") != "stats" or a.get("split") is None:
        return None
    codes, window = set(), False
    for u in _upstream((n.get("in") or {}).get("t"), nodes):
        ua = u.get("args") or {}
        if u.get("op") in ("forward", "event_study", "similar"):
            for h in ua.get("horizons") or ():
                try:
                    codes.add(SO._hl(h)[0])
                except (AttributeError, KeyError, TypeError, ValueError):
                    continue
        if u.get("op") == "calendar_events" and ua.get("rule") != "weekday":
            window = True
    bad = [k for k in W.columns_of(a["split"]) if isinstance(k, str)
           and (("." in k and k.rsplit(".", 1)[1] in codes)
                or (window and k in (CAL.WINDOW_KEY, "exit")))]
    return OC.SPLIT_AFTER_EVENT if bad else None


def _window_column_refusal(n: dict, nodes: list) -> Optional[str]:
    """R3 (live "first 5 trading sessions of each month"): stats over a calendar WINDOW step (every rule but weekday) names
    its outcome as close.window; a forward-horizon column (close.5s) does not exist there, so it is refused before the
    plan runs, naming the column to use."""
    if n.get("op") != "stats":
        return None
    m = REF_RE.match((n.get("in") or {}).get("t") or "") if isinstance((n.get("in") or {}).get("t"), str) else None
    src = next((x for x in nodes if isinstance(x, dict) and m and x.get("id") == m.group(1)), None)
    if not src or src.get("op") != "calendar_events" or (src.get("args") or {}).get("rule") == "weekday":
        return None
    of = (n.get("args") or {}).get("of")
    of = [of] if isinstance(of, str) else of if isinstance(of, list) else []
    bad = [k for k in of if isinstance(k, str) and _HORIZON_COL.match(k)]
    return (f"a calendar window rule's outcome column is close.window (each window close to close), not "
            f"{', '.join(repr(k[:24]) for k in bad[:3])}") if bad else None


def check(params: Any) -> Optional[str]:
    """The gateway's pre-admission hook: None, or the member-facing reason the plan is refused."""
    _norm, why = validate(params)
    return why["detail"] if why else None


def request_note(plan: dict) -> str:
    """The value-free one-line replay note, rebuilt from the VALIDATED plan only (operator names)."""
    ops = [n["op"] for n in plan.get("nodes") or []]
    return f"[UCT ran a study for the member (steps: {', '.join(ops)}); its results were shown to the member only.]"
