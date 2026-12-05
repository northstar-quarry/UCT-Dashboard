"""The study executor (design §2.3, DR-8): runs a VALIDATED plan deterministically on the server.

* BUDGETS inside one admission (one `study.run` is one gateway read): ≤12 steps, ≤8 dataset loads, ≤2 scans (the
  validator); each scan step is charged to the gateway turn record through `gateway.charge` before it runs, and is
  `refused/limit` when the turn's allowance is spent; 0 provider calls (no operator has a provider path).
* DEADLINES are MEASURED, NOT INTERRUPTED: a pure operator runs to completion, and a step measured over 2.5 s is
  `unsupported/data-unavailable` (code `deadline`) with its output discarded; once the plan passes 6 s every remaining
  step is the same. What finished is still shown. So every source loader (S2b+) must BOUND ITS OWN I/O: a timeout on
  each store read and a row cap, never relying on this measurement to stop it.
* CONCURRENCY: two studies at a time; a third is refused as busy, never queued.
* DEPENDENCIES: a step whose input failed is `refused/dependency`; an EMPTY input is `refused/dependency` with code
  `empty` (M1 PR3). Nothing is substituted.
* DETERMINISM: the same plan over the same inputs gives the same rows; `digest` = sha256 of the rows.
* DATES (study/bounds.py, live 2026-12-03): the plan's `dates` are resolved ONCE here and handed to every step
  (`ctx["bound"]`). A step whose output is not a series and REPORTS a row dated outside them fails closed
  (`outside_dates`); a series output is kept whole for later steps (look-back / look-forward) and cut for the member
  and the store; a step's `bound_inputs` series are cut before it runs (an aggregate). `window` states the dates asked
  and the dates actually used, from the data.
* LOGS are value-free: `uct_agent.study op=<op> status=<status> ms=<n>` per step.
"""
from __future__ import annotations

import hashlib
import json
import logging
import threading
import time
from typing import Any, Callable, Optional

from api.services.uct_agent.study import ops as O
from api.services.uct_agent.study import policy
from api.services.uct_agent.study.store import STORE, ResultStore

log = logging.getLogger("uct_agent.study")

NODE_DEADLINE_S = 2.5
PLAN_DEADLINE_S = 6.0
MAX_CONCURRENT = 2
_slots = threading.BoundedSemaphore(MAX_CONCURRENT)


def model_level(t) -> str:
    """The model-facing level of a result: the MIN over the table's sources AND every column's own source (AUDIT S2a).
    A column whose source is not stated counts as a `none` source (default-deny)."""
    srcs = list(t.sources) + [c.get("source") for c in t.columns if c.get("key") not in ("symbol", "date")]
    return policy.min_level(srcs)


def digest(rows: list) -> str:
    return hashlib.sha256(json.dumps(rows, sort_keys=True, separators=(",", ":"), default=str).encode()).hexdigest()


def _node(n: dict, status: str, outcome: str, cause: str, code: Optional[str] = None, **extra) -> dict:
    rec = {"id": n["id"], "op": n["op"], "args": n.get("args") or {}, "status": status, "outcome": outcome,
           "cause": cause}
    if code:
        rec["code"] = code
    rec.update(extra)
    return rec


def run(plan: dict, *, user_id: Any, turn_id: str, store: ResultStore = STORE,
        clock: Callable[[], float] = time.monotonic, role: Optional[str] = None) -> dict:
    """{"status": "ok" | "busy", "nodes": [...], "tables": {node_id: Table}, "window": {asked, used} | None,
    "provider_calls": 0}. `tables` are what the member is shown (a series cut to the plan's dates)."""
    if not _slots.acquire(blocking=False):
        log.info("uct_agent.study op=run status=refused code=busy")
        return {"status": "busy", "nodes": [], "tables": {}, "provider_calls": 0}
    try:
        return _run(plan, user_id, turn_id, store, clock, role)
    finally:
        _slots.release()


def _run(plan: dict, user_id: Any, turn_id: str, store: ResultStore, clock, role: Optional[str] = None) -> dict:
    from api.services.uct_agent.marketdata import gateway
    from api.services.uct_agent.study import bounds as B
    from api.services.uct_agent.study import series as S
    from api.services.uct_agent.study import anchors as A
    start = clock()
    dates, anchor_recs = plan.get("dates"), []
    if A.anchors_of(dates):
        # EVENT ANCHORS (2026-12-04): placed from the data ONCE, before any step; unresolved = nothing runs
        try:
            dates, anchor_recs = A.resolve(dates)
        except A.Unresolved as e:
            return _unresolved(plan, e)
    bound = B.resolve(dates)
    nodes: list = []
    tables: dict = {}                      # what later steps read (a series whole)
    shown: dict = {}                       # what the member and the store get (cut to the dates)
    by_id: dict = {}
    loaded: dict = {}                      # one load per distinct series reference in a plan
    for n in plan["nodes"]:
        spec = O.OPS[n["op"]]
        t0 = clock()
        if B.empty(bound):
            rec = _node(n, "refused", "refused", "rail", "empty_dates",
                        detail="those dates hold no sessions: the start is after the end")
        elif t0 - start > PLAN_DEADLINE_S:
            rec = _node(n, "unavailable", "unsupported", "data-unavailable", "deadline")
        else:
            refs = {name: ref[1:] for name, ref in (n.get("in") or {}).items() if isinstance(ref, str)}
            series_in = {name: ref for name, ref in (n.get("in") or {}).items() if isinstance(ref, dict)}
            arg_deps = [d for d, _a in spec.arg_refs(n.get("args") or {})]
            failed = [d for d in list(refs.values()) + arg_deps if by_id[d]["status"] != "ok"]
            empty = [d for d in refs.values() if d not in failed and not tables[d].rows]
            load_err = None
            inputs = {}
            if not failed and not empty:
                for name, ref in series_in.items():
                    k = json.dumps(ref, sort_keys=True)
                    if k not in loaded:
                        loaded[k] = S.load(ref)
                    t, err = loaded[k]
                    if err:
                        load_err = err
                        break
                    inputs[name] = t
            if failed:
                rec = _node(n, "refused", "refused", "dependency", "dependency")
            elif empty:
                rec = _node(n, "refused", "refused", "dependency", "empty")
            elif load_err:
                rec = _node(n, "unavailable", "unsupported", "data-unavailable", load_err["code"], detail=load_err["detail"])
            else:
                inputs.update({name: tables[d] for name, d in refs.items()})
                for name in spec.bound_inputs:
                    if name in inputs and inputs[name].type == "series":
                        inputs[name] = B.cut(inputs[name], bound)
                pre = _precharge(n, spec, inputs, user_id, turn_id, role) if spec.precharge else None
                if pre is not None:
                    rec = pre
                elif spec.scan and not gateway.charge(user_id, turn_id, scans=1):
                    rec = _node(n, "refused", "refused", "limit", "scan_budget")
                else:
                    rec, kept, cut = _execute(n, spec, inputs, user_id, turn_id, store, clock, t0,
                                              {d: tables[d] for d in arg_deps}, role, bound)
                    if kept is not None:
                        tables[n["id"]] = kept
                        shown[n["id"]] = cut
        nodes.append(rec)
        by_id[n["id"]] = rec
        log.info("uct_agent.study op=%s status=%s ms=%d", n["op"], rec["status"], int((clock() - t0) * 1000))
    show = [r[1:] for r in (plan.get("show") or {}).get("tables") or [] if isinstance(r, str)]
    window = {"asked": bound, "used": B.used(nodes, shown, show)}
    if anchor_recs:
        window["anchors"] = anchor_recs
    return {"status": "ok", "nodes": nodes, "tables": shown, "window": window, "provider_calls": 0}


def _unresolved(plan: dict, e) -> dict:
    """An anchor that can't be placed: an AMBIGUOUS one asks (its first step carries the question and value-free
    choices); anything else FAILS CLOSED. Either way no step runs on a guessed date."""
    nodes = []
    for i, n in enumerate(plan["nodes"]):
        if i:
            rec = _node(n, "refused", "refused", "dependency", "anchor")
        elif e.kind == "ask":
            rec = _node(n, "asked", "asked", "pick", "anchor_ambiguous", detail=e.detail, ask={"candidates": e.choices})
        else:
            rec = _node(n, "refused", "refused", "data-unavailable", "anchor_unavailable", detail=e.detail)
        nodes.append(rec)
        log.info("uct_agent.study op=%s status=%s ms=0", n["op"], rec["status"])
    return {"status": "ok", "nodes": nodes, "tables": {}, "window": None, "provider_calls": 0}


#: M1 outcome -> the node's status (an `asked` step waits for the member: a question or a pick)
_STATUS = {"refused": "refused", "asked": "asked"}


def _refused_rec(n, e) -> dict:
    return _node(n, _STATUS.get(e.outcome, "unavailable"), e.outcome, e.cause, e.code, detail=e.detail, **e.extra)


def _precharge(n, spec, inputs, user_id, turn_id, role=None) -> Optional[dict]:
    """S5: the check a scan step makes before it is charged; a refusal here spends nothing."""
    try:
        spec.precharge(inputs, n.get("args") or {}, {"user_id": user_id, "turn_id": turn_id, "role": role})
    except O.OpRefused as e:
        return _refused_rec(n, e)
    return None


def _execute(n, spec, inputs, user_id, turn_id, store, clock, t0, arg_tables=None, role=None, bound=None) -> tuple:
    """(node record, the table kept for later steps or None, the table the member and the store get or None)."""
    from api.services.uct_agent.study import bounds as B
    try:
        res = spec.run(inputs, n.get("args") or {}, {"user_id": user_id, "turn_id": turn_id, "arg_tables": arg_tables or {},
                                                     "role": role, "bound": bound})
    except O.OpRefused as e:
        return _refused_rec(n, e), None, None
    except Exception as e:  # noqa: BLE001 — an operator that breaks is an honest failure, never a crash
        log.warning("uct_agent.study op=%s failed: %s", n["op"], type(e).__name__)
        return _node(n, "unavailable", "unsupported", "data-unavailable", "failed"), None, None
    if clock() - t0 > NODE_DEADLINE_S:
        return _node(n, "unavailable", "unsupported", "data-unavailable", "deadline"), None, None
    t = res.table
    if t is None:
        return _node(n, "unavailable", "unsupported", "data-unavailable", "no_result"), None, None
    if "window_used" not in t.meta:
        # #3819's field: the window a step's result covers, inherited from the input it was measured over (forward /
        # event_study / stats ... keep their events' window), else the span of its own dated rows
        inherited = next((x.meta["window_used"] for x in inputs.values() if isinstance(x.meta.get("window_used"), dict)),
                         None)
        if inherited is None and B.date_key(t):
            k = B.date_key(t)
            ds = sorted(str(r[k])[:10] for r in B.cut(t, bound).rows if isinstance(r.get(k), str))
            inherited = {"from": ds[0], "to": ds[-1]} if ds else None
        if inherited is not None:
            import dataclasses
            t = dataclasses.replace(t, meta={**t.meta, "window_used": dict(inherited)})
    if t.type == "series":
        cut = B.cut(t, bound)              # measured whole by later steps; shown and stored inside the dates
    elif B.outside(t, bound):
        # ⛔ FAIL CLOSED: a step must never report an event or row outside the member's dates (2026-12-03)
        return _node(n, "unavailable", "unsupported", "data-unavailable", "outside_dates",
                     detail="this step could not be held to the dates asked, so it is not shown"), None, None
    else:
        cut = t
    ref = store.put(user_id, turn_id, n["id"], cut)
    if ref is None:
        return _node(n, "refused", "refused", "limit", "too_large"), None, None
    handle = {"type": cut.type, "ref": ref,
              "columns": [{k: c[k] for k in ("key", "type", "unit") if c.get(k) is not None} for c in cut.columns],
              "rowCount": len(cut.rows), "digest": digest(cut.rows), "level": model_level(cut)}
    return _node(n, "ok", "done", "answered", handle=handle, counts=dict(res.counts), notes=list(res.notes)), t, cut
