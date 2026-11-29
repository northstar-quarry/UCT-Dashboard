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
    res = X.run(norm, user_id=ctx.get("user_id"), turn_id=ctx.get("turn_id"))
    if res["status"] == "busy":
        return env.refused(RUN_KIND, params, "Another study is running; try again in a moment")
    ok = [n for n in res["nodes"] if n["status"] == "ok"]
    log.info("uct_agent.study op=run status=%s ms=%d", "ok" if ok else "unavailable", int((time.monotonic() - t0) * 1000))
    if not ok:
        return env.unavailable(RUN_KIND, params, RUN_SOURCE, "the study produced no result")
    return env.make_envelope(
        RUN_KIND, params, status="ok" if len(ok) == len(res["nodes"]) else "partial", freshness="periodic",
        as_of=None, source=RUN_SOURCE, data=present.for_member(res, norm, res["tables"]), notes=[RUN_NOTE],
        provider_calls=0)


def run_precheck(params) -> "str | None":
    """study.run's pre-admission hook. The study SWITCH is checked first, so while studies are off no caller ever sees
    plan-validation text (AUDIT S2a). The per-user allowlist and role need the caller, so they stay in `_run`."""
    if os.environ.get(STUDY_ENV, "").strip() != "1":
        return "UCT Agent studies are not switched on for this account"
    from api.services.uct_agent.study import plan
    return plan.check(params)


def register(registry) -> None:
    from api.services.uct_agent.marketdata.gateway import Kind
    from api.services.uct_agent.study import catalog
    registry.register(Kind(
        name=KIND, fn=_describe, freshness="periodic", category="market", owner="agent-lead",
        validate=catalog.check_request, model_isolated=False,
        description="Dataset and field schema for UCT Agent studies (ids, labels, units, cadence); never a value."))
    registry.register(Kind(
        name=RUN_KIND, fn=_run, freshness="periodic", category="market", owner="agent-lead",
        validate=run_precheck, model_isolated=True,
        description="Run a validated study plan on the server; the member sees the answer, the model never does."))
