"""Study-layer gateway kinds (design DR-4), registered through their OWN registrar so the Terminal integrator's
marketdata/kinds.py and turn.LOCAL_ONLY_ACTIONS are never edited.

  catalog.describe {ids?: [≤3 dataset ids], match?: "<word>"}  ->  dataset and field SCHEMA, never a value (S1).
  study.run <plan>  ->  the member's study answer (S2a). MODEL-ISOLATED (ADR-005): dormant unless armed per kind in
      UCT_AGENT_ISOLATED_KINDS with UCT_AGENT_ISOLATED=1, served for purpose `answer` only, every envelope stamped
      `isolated` by the gateway. Its data is built by `present.for_member` (member-facing, never model-facing).

* DARK BY DEFAULT, PER KIND: the gateway serves it only with UCT_AGENT_DATA=1 and `catalog.describe` listed in
  UCT_AGENT_DATA_KINDS. Arming is an owner act after its T2 GO (AUDIT D7), never a developer's or the integrator's.
* ADMIN-ONLY, TWICE: the route door (`require_admin_dark`), plus `UCT_AGENT_STUDY=1`, the caller's ROLE == 'admin'
  (the router passes it; the gateway hands it to study kinds only) AND the caller's user id listed in
  `UCT_AGENT_STUDY_USERS` (mandatory: unset or empty admits no one). This holds whatever UCT_AGENT_MEMBERS_ENABLED says.
* NOT model-isolated (design §6.1, AUDIT Q-A3): its output is a pure function of the registry, built by
  `policy.project_for_model` (the one door, AUDIT D1). No store is read, no provider is called (`provider_calls` 0).
* Logs are value-free: op, status, milliseconds.
"""
from __future__ import annotations

import json
import logging
import os
import time

log = logging.getLogger("uct_agent.study")

KIND = "catalog.describe"
RUN_KIND = "study.run"
RUN_SOURCE = "uct-study"
RUN_NOTE = "Computed by UCT from the datasets named in the answer; shown to the member only."
STUDY_ENV = "UCT_AGENT_STUDY"
STUDY_USERS_ENV = "UCT_AGENT_STUDY_USERS"
SOURCE = "uct-study-catalog"
SCHEMA_NOTE = "Schema only: dataset and field descriptions, no market values."

#: licensing class recorded PER KIND (brief, D7). The output is UCT's own description of its registries.
KIND_LICENSING = {
    KIND: {"source": ("uct", "schema"), "class": "A",
           "note": "UCT's own schema text (keys, labels, units, cadence, start years); carries no vendor value."},
    RUN_KIND: {"source": ("uct", "study"), "class": "per_dataset",
               "note": "Member display needs class A or LA per field (catalog); the model gets nothing (isolated)."},
}


def study_allowed(user_id, role=None) -> bool:
    """UCT_AGENT_STUDY=1, role exactly 'admin', and this user id in the MANDATORY allowlist. Fails closed: no wildcard,
    exact ids; a listed id that is not an admin is refused."""
    if os.environ.get(STUDY_ENV, "").strip() != "1" or user_id is None or isinstance(user_id, bool) or role != "admin":
        return False
    allow = {p.strip() for p in os.environ.get(STUDY_USERS_ENV, "").split(",") if p.strip()}
    return str(user_id).strip() in allow


def _describe(params: dict, ctx: dict) -> dict:
    from api.services.uct_agent.marketdata import envelope as env
    from api.services.uct_agent.study import catalog, policy
    t0 = time.monotonic()
    if not study_allowed(ctx.get("user_id"), ctx.get("role")):
        log.info("uct_agent.study op=describe status=refused code=study_off")
        return env.refused(KIND, params, "UCT Agent studies are not switched on for this account")
    out = env.make_envelope(
        KIND, params, status="ok", freshness="periodic", as_of=None, source=SOURCE,
        data=policy.project_for_model("catalog.describe", catalog.describe(params.get("ids"), params.get("match"))),
        notes=[SCHEMA_NOTE], provider_calls=0)
    log.info("uct_agent.study op=describe status=ok ms=%d", int((time.monotonic() - t0) * 1000))
    return out


def _allowed(ctx: dict) -> bool:
    """The study switch for the caller in `ctx`. When the gateway hands study kinds the caller's role (the
    study-role-check change), it is checked too; until then the mandatory uid allowlist is the admin rail."""
    if "role" in ctx:
        return study_allowed(ctx.get("user_id"), ctx.get("role"))
    return study_allowed(ctx.get("user_id"))


def _run(params: dict, ctx: dict) -> dict:
    from api.services.uct_agent.marketdata import envelope as env
    from api.services.uct_agent.study import exec as X, plan as P, present
    t0 = time.monotonic()
    if not _allowed(ctx):
        log.info("uct_agent.study op=run status=refused code=study_off")
        return env.refused(RUN_KIND, params, "UCT Agent studies are not switched on for this account")
    norm, why = P.validate(params)
    if why:
        return env.refused(RUN_KIND, params, why["detail"])
    res = X.run(norm, user_id=ctx.get("user_id"), turn_id=ctx.get("turn_id"), role=ctx.get("role"))
    if res["status"] == "busy":
        return env.refused(RUN_KIND, params, "Another study is running; try again in a moment")
    ok = [n for n in res["nodes"] if n["status"] == "ok"]
    asked = [n for n in res["nodes"] if n["status"] == "asked"]
    log.info("uct_agent.study op=run status=%s ms=%d", "ok" if ok else "asked" if asked else "unavailable",
             int((time.monotonic() - t0) * 1000))
    if not ok and not asked:
        return env.unavailable(RUN_KIND, params, RUN_SOURCE, "the study produced no result")
    return env.make_envelope(
        RUN_KIND, params, status="ok" if len(ok) == len(res["nodes"]) else "partial", freshness="periodic",
        as_of=None, source=RUN_SOURCE, data=present.for_member(res, norm, res["tables"]), notes=[RUN_NOTE],
        provider_calls=0)


EXPLAIN_KIND = "study.explain"
EXPLAIN_SOURCE = "uct-study-explain"
EXPLAIN_NOTE = "The screen's own criteria, in words; nothing was run."
KIND_LICENSING[EXPLAIN_KIND] = {
    "source": ("uct", "member"), "class": "A",
    "note": "The member's own screen names and thresholds (the request_note precedent); no market value, no SQL."}


def explain_precheck(params) -> "str | None":
    """study.explain's pre-admission hook: the switch first, then the shape."""
    if os.environ.get(STUDY_ENV, "").strip() != "1":
        return "UCT Agent studies are not switched on for this account"
    from api.services.uct_agent.study.ops import scan
    p = params if isinstance(params, dict) else {}
    if not set(p) <= {"name", "scope"}:
        return "study.explain takes a screen's name and an optional scope"
    return scan._find_args(p) or _explain_access(p)


def _explain_access(params) -> "str | None":
    """study.explain IS scan.find then scan.explain: each step's datasets through the one access check."""
    from api.services.uct_agent.study import plan
    for op in ("scan.find", "scan.explain"):
        why = plan.access_refusal({"op": op, "args": params if op == "scan.find" else {}})
        if why:
            return why
    return None


def _explain(params: dict, ctx: dict) -> dict:
    """study.explain {name, scope?}: find the member's screen by name and say its criteria WITHOUT running it. NOT
    model-isolated (design §3, AUDIT Q-A3): the payload is the member's own names and thresholds, projected through
    the one door (`policy.project_for_model("scan.explain", ...)`). No scan is charged, no SQL runs, no provider."""
    from api.services.uct_agent.marketdata import envelope as env
    from api.services.uct_agent.study import policy
    from api.services.uct_agent.study.ops import OpRefused, scan
    t0 = time.monotonic()
    if not _allowed(ctx):
        log.info("uct_agent.study op=explain status=refused code=study_off")
        return env.refused(EXPLAIN_KIND, params, "UCT Agent studies are not switched on for this account")
    why = _explain_access(params)
    if why:
        log.info("uct_agent.study op=explain status=refused code=dataset_unavailable")
        return env.refused(EXPLAIN_KIND, params, why)
    c = {"user_id": ctx.get("user_id"), "role": ctx.get("role")}
    try:
        found = scan._find({}, params, c)
        res = scan._explain({"screen": found.table}, {}, c)
        payload = {"screen": {"name": found.counts["name"], "kind": found.table.rows[0]["kind"]},
                   "lines": res.table.rows}
    except OpRefused as e:
        if e.outcome != "asked":
            log.info("uct_agent.study op=explain status=refused code=%s", e.code)
            return env.refused(EXPLAIN_KIND, params, e.detail)
        payload = {"ask": {"text": e.detail, "candidates": list(e.extra.get("ask", {}).get("candidates") or [])}}
    log.info("uct_agent.study op=explain status=ok ms=%d", int((time.monotonic() - t0) * 1000))
    return env.make_envelope(
        EXPLAIN_KIND, params, status="ok", freshness="periodic", as_of=None, source=EXPLAIN_SOURCE,
        data=policy.project_for_model("scan.explain", payload), notes=[EXPLAIN_NOTE], provider_calls=0)


def run_precheck(params) -> "str | None":
    """study.run's pre-admission hook. The study SWITCH is checked first, so while studies are off no caller ever sees
    plan-validation text (AUDIT S2a). The per-user allowlist and role need the caller, so they stay in `_run`."""
    if os.environ.get(STUDY_ENV, "").strip() != "1":
        return "UCT Agent studies are not switched on for this account"
    from api.services.uct_agent.study import plan
    return plan.check(params)


#: the browser's own bound on a plan's text (app/src/agent/capabilities/study.js MAX_PLAN_TEXT)
MAX_PLAN_TEXT = 8000


def run_check(args: dict, caller: dict) -> "dict | None":
    """study.run's Kind.check (the COMMON bounded-replanning hook): the plan the model wrote (args.plan, JSON text, read
    exactly as study.js reads it) through plan.validate, BEFORE anything runs. A structured refusal {code, detail, hint}
    the planner's one repair round hands back, or None. Only for a caller study.run admits (the guide's own gate), so no
    plan-validation text reaches anyone else (AUDIT S2a). Pure: reads no data."""
    c = caller if isinstance(caller, dict) else {}
    if not study_allowed(c.get("user_id"), c.get("role")):
        return None
    from api.services.uct_agent.study import plan
    raw = (args or {}).get("plan") if isinstance(args, dict) else None
    try:
        parsed = json.loads(raw) if isinstance(raw, str) and len(raw) <= MAX_PLAN_TEXT else None
    except ValueError:
        parsed = None
    if not isinstance(parsed, dict):
        return {"code": "bad_plan", "detail": f"the plan must be one JSON object of at most {MAX_PLAN_TEXT} characters"}
    _norm, why = plan.validate(parsed)
    if not why:
        return None
    out = {"code": why["code"], "detail": why["detail"]}
    if why.get("hint"):
        out["hint"] = why["hint"]
    return out


def _guide(caller: dict) -> list:
    """study.run's planner guide (study/guide.py): the armed datasets through the door, the operators, the plan format and
    worked plans; value-free. The gateway hands it to turn._catalog_lines while study.run is activated, and ONLY for a
    caller this kind admits: the SAME per-user gate study.run's handler applies (study_allowed: UCT_AGENT_STUDY=1, role
    exactly admin, the exact UCT_AGENT_STUDY_USERS allowlist). [] for anyone else, whatever their request lists."""
    c = caller if isinstance(caller, dict) else {}
    if not study_allowed(c.get("user_id"), c.get("role")):
        return []
    from api.services.uct_agent.study import guide
    return guide.guide_lines()


def register(registry) -> None:
    from api.services.uct_agent.marketdata.gateway import Kind
    from api.services.uct_agent.study import catalog
    registry.register(Kind(
        name=KIND, fn=_describe, freshness="periodic", category="market", owner="agent-lead",
        validate=catalog.check_request, model_isolated=False,
        description="Dataset and field schema for UCT Agent studies (ids, labels, units, cadence); never a value."))
    registry.register(Kind(
        name=RUN_KIND, fn=_run, freshness="periodic", category="market", owner="agent-lead",
        validate=run_precheck, model_isolated=True, guide=_guide, check=run_check,
        description="Run a validated study plan on the server; the member sees the answer, the model never does."))
    registry.register(Kind(
        name=EXPLAIN_KIND, fn=_explain, freshness="periodic", category="market", owner="agent-lead",
        validate=explain_precheck, model_isolated=False,
        description="Find one of the member's saved screens by name and say its criteria in words; runs nothing."))
