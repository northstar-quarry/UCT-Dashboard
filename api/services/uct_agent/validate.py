"""The COMMON pre-commit validator registry (C:/w/AGENT-COMMON-ARCHITECTURE.md §3.1/§3.2, 2026-12-05). First instance:
study.run (R1).

    Problem(step, code, fix, member)          one reason a planned op would be refused, value-free
    register_validator(action, fn)            fn(op_args, ctx) -> [Problem]; pure, cheap, never reads market data
    validate_op(action, args, ctx)            every validator registered for `action` (and "*"), in order
    validate_plan(env, ctx)                   every op of a planner v1 envelope; Problem.step = the op's index

Consumers: the planner's EXISTING single pre-commit repair slot (turn.run_turn: `round_ == 0 and not repaired`) and
planner v2's per-step check (turn_v2._prepare). Neither adds a round for any one capability: every validator feeds the
same slot, and whatever comes back is checked again and served as it is (never a loop).

* PRE-COMMIT ONLY: a validator sees a plan nothing of which has run. ⛔ A repair never repeats a mutation (owner rule;
  AUDIT GO §3.4.1 G3 "pre-commit correction: nothing committed yet"): v1 checks the envelope before the browser executes
  it; v2 offers a capability repair only while no change step of the turn has been sent (turn_v2._committed).
* VALUE-FREE: `fix` is a model-facing instruction naming keys, operators and refs; `member` is the capability's own
  refusal sentence. Neither may carry a value read from data (a validator reads no data).
* ISOLATION: this module imports neither the gateway nor the study engine. A data kind's check (gateway Kind.check) is
  registered by the ROUTER through `kind_validator` (turn.py never imports the gateway: isolation audit L6; nothing
  outside study/ imports the study engine: date_bounds.py's rule).
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

log = logging.getLogger("uct_agent.validate")

#: the code of the member's stated time bound missing from a study plan (date_bounds.plan_problem)
DATES_UNBOUNDED = "dates.unbounded"
STEP_DUPLICATE = "step.duplicate"
#: study.run's plan.validate codes (study/plan.py `_refusal` / `_column_refusal`, plus kinds.run_check's bad_plan), each
#: carried as plan.<code>; a kind code not listed here is carried as plan.refused
PLAN_CODES = frozenset({
    "bad_args", "bad_dates", "bad_id", "bad_inputs", "bad_node", "bad_plan", "bad_ref", "bad_series", "bad_show",
    "bad_template", "bad_version", "dataset_unavailable", "dates_unsupported", "duplicate_id", "one_event_rule",
    "too_big", "too_many_loads", "too_many_nodes", "too_many_scans", "type_mismatch", "unknown_op", "hidden_field",
    "rs_pending", "refused", "entry_after_close", "split_after_event"})
#: SO-1 / 8b (2026-12-06): a study plan repaired after an entry at the event session's close on data published after the
#: close starts at the next session's close; the member is told in UCT's fixed words (value-free), never only by the model
ENTRY_LATE = "plan.entry_after_close"
ENTRY_CHANGED = ("You asked for an entry at the event session's close; that data is published after the close, so the "
                 "study starts at the next session's close.")
#: SO-1 after-measure (2026-12-06): a split by a value measured after the events, repaired away, left the card silent
#: (an unsplit summary, or a split the member never asked for); the member is told the asked split was not made
SPLIT_LATE = "plan.split_after_event"
SPLIT_NOT_MADE = ("You asked to split the events by what happened after them; a split can only use what was known on "
                  "each event's own session, so that split was not made.")
#: a KNOWABILITY refusal the one repair round cleared -> UCT's fixed line saying what changed (in this order)
KNOWABILITY_TOLD = {ENTRY_LATE: ENTRY_CHANGED, SPLIT_LATE: SPLIT_NOT_MADE}


def knowability_lines(codes) -> list:
    """UCT's fixed lines for the knowability refusals a repair cleared, in KNOWABILITY_TOLD order."""
    return [line for code, line in KNOWABILITY_TOLD.items() if code in (codes or ())]
#: THE CLOSED Problem.code vocabulary (AGENT-COMMON-ARCHITECTURE §3.1). The browser's pre-commit planOps refusals
#: (exec.*) arrive in the same vocabulary as repair.errors, into the same single repair slot (commitPlan failures never).
CODES = frozenset({
    "schema.missing", "schema.extra", "ref.unknown", "ref.kind", "args.value", "claim.false", DATES_UNBOUNDED,
    STEP_DUPLICATE, "step.frozen", "exec.target_missing", "exec.kind", "exec.check",
    *(f"plan.{c}" for c in PLAN_CODES)})


@dataclass(frozen=True)
class Problem:
    step: Optional[str]          # the op's index (v1) / tool-use id (v2); None = the whole plan
    code: str                    # fixed vocabulary: plan.<study code>, dates.unbounded, ... (never free text)
    fix: str                     # MODEL-facing: what to change, value-free
    member: Optional[str] = None  # the capability's own refusal words, if it ends uncorrected (None = generic)

    def __post_init__(self):
        if self.code not in CODES:
            raise ValueError(f"Problem.code {self.code!r} is not in validate.CODES")

    def as_error(self) -> dict:
        """The <validation_error> entry the model repairs from (§3.2)."""
        out = {"code": self.code, "fix": self.fix}
        return {"step": self.step, **out} if self.step is not None else out


@dataclass(frozen=True)
class Ctx:
    text: Optional[str] = None                  # the member's words this turn (a CHECK input, never a router)
    caller: Optional[dict] = None               # {"user_id", "role"}: a kind's own per-user gate applies
    #: the actions that CHANGE something (every capability but a query): step.duplicate refuses a repeated one
    mutating: frozenset = frozenset()
    #: planner v2: the steps of this turn already SENT, as (action, target, args); a mutation equal to one is refused
    sent: tuple = ()
    #: the capabilities' OWN `repeatable` declarations {action: True | {arg: frozenset(values)}} (#3984 AUDIT): a creator
    #: ("add two charts") or a relative step (zoom "in", timeframe "next") means every repeat; never a list kept here
    repeatable: dict = field(default_factory=dict)
    extra: dict = field(default_factory=dict)


Validator = Callable[[dict, Ctx], list]
#: a PLAN-level validator: (ops [{action, target, args}], ctx) -> [Problem] (step = the op's index)
PlanValidator = Callable[[list, Ctx], list]

_VALIDATORS: dict = {}
_PLAN_VALIDATORS: list = []


def register_validator(action: str, fn: Validator) -> None:
    """Register `fn` for `action` ("*" = every action). Idempotent per (action, module, name): re-registering REPLACES the
    earlier one in place, so a module imported or wired twice never runs a check twice."""
    fns = _VALIDATORS.setdefault(action, [])
    ident = (getattr(fn, "__module__", None), getattr(fn, "__name__", None))
    for i, f in enumerate(fns):
        if f is fn or (getattr(f, "__module__", None), getattr(f, "__name__", None)) == ident:
            fns[i] = fn
            return
    fns.append(fn)


def register_plan_validator(fn: PlanValidator) -> None:
    """A "*" validator over the WHOLE plan (e.g. step.duplicate). Idempotent per (module, name), like register_validator."""
    ident = (getattr(fn, "__module__", None), getattr(fn, "__name__", None))
    for i, f in enumerate(_PLAN_VALIDATORS):
        if f is fn or (getattr(f, "__module__", None), getattr(f, "__name__", None)) == ident:
            _PLAN_VALIDATORS[i] = fn
            return
    _PLAN_VALIDATORS.append(fn)


def registered(action: str) -> list:
    return list(_VALIDATORS.get(action, [])) + list(_VALIDATORS.get("*", []))


def op_args(o: dict) -> Any:
    """A planner op's args (`args` dict, or the compact `args_json` text), or None when unreadable."""
    args = o.get("args")
    if isinstance(args, dict):
        return args
    try:
        return json.loads(o.get("args_json") or "{}")
    except (TypeError, ValueError):
        return None


def validate_op(action: str, args: Any, ctx: Ctx, step: Optional[str] = None) -> list:
    """Every registered validator's problems for ONE planned op. A validator that raises adds nothing (the run-time
    validation still refuses whatever it must: a check never breaks a turn)."""
    if not isinstance(args, dict):
        return []
    out = []
    for fn in registered(action):
        try:
            got = fn(args, ctx) or []
        except Exception:                       # noqa: BLE001 -- a check never breaks a turn
            log.warning("[uct-agent] validator failed for %s", str(action)[:40])
            continue
        out.extend(Problem(step, p.code, p.fix, p.member) for p in got if isinstance(p, Problem))
    return out


def validate_plan(env: Any, ctx: Ctx) -> list:
    """Every op of a (not yet executed) planner v1 envelope, through its capability's validators."""
    if not isinstance(env, dict):
        return []
    out = []
    ops = []
    for i, o in enumerate(env.get("ops") or []):
        if isinstance(o, dict) and isinstance(o.get("action"), str):
            args = op_args(o)
            ops.append({"action": o["action"], "target": o.get("target"), "args": args})
            out.extend(validate_op(o["action"], args, ctx, step=str(i)))
        else:
            ops.append(None)
    for fn in list(_PLAN_VALIDATORS):
        try:
            out.extend(p for p in (fn(ops, ctx) or []) if isinstance(p, Problem))
        except Exception:                       # noqa: BLE001 -- a check never breaks a turn
            log.warning("[uct-agent] plan validator failed")
    return out


def tool_error(problems: list) -> str:
    """Planner v2: the problems of one step as the tool error the model acts on (fix sentences, in order)."""
    return " ".join(p.fix for p in problems)


# ── adapters ─────────────────────────────────────────────────────────────────────────────────────────────────

def kind_validator(action: str, check: Callable[[str, dict, dict], Optional[dict]]) -> Validator:
    """A data kind's structured check (gateway.model_check -> Kind.check: {code, detail, hint?} or None) as a Validator.
    Registered by the router (turn.py never imports the gateway). The member words are the kind's own refusal sentence,
    the very sentence its run-time validate gives, so an uncorrected plan is refused in the same words."""
    def _v(args: dict, ctx: Ctx) -> list:
        if not ctx.caller:
            return []
        r = check(action, args, dict(ctx.caller))
        if not isinstance(r, dict) or not isinstance(r.get("detail"), str) or not r["detail"]:
            return []
        hint = f" {r['hint']}" if r.get("hint") else ""
        code = str(r.get("code") or "refused")
        return [Problem(None, f"plan.{code if code in PLAN_CODES else 'refused'}",
                        f"{action} would be refused before anything ran: {r['detail']}.{hint} Correct that and send the "
                        f"whole {action} step again.", r["detail"])]
    _v.__name__ = f"kind_validator[{action}]"
    return _v


def _study_dates(args: dict, ctx: Ctx) -> list:
    """The member's stated time bound must be carried by the study plan (date_bounds.plan_problem; 2026-12-03 live)."""
    from api.services.uct_agent import date_bounds as bounds
    why = bounds.plan_problem(bounds.plan_of_op({"args": args}) or {}, ctx.text)
    return [Problem(None, DATES_UNBOUNDED, why)] if why else []


register_validator("study.run", _study_dates)


# ── "*" step.duplicate (AUDIT-2 A3, 2026-12-05) ──────────────────────────────────────────────────────────────


def _step_key(action: Any, target: Any, args: Any) -> Optional[str]:
    try:
        return json.dumps([action, target, args], sort_keys=True, separators=(",", ":"))
    except (TypeError, ValueError):
        return None


def step_duplicate(ops: list, ctx: Ctx) -> list:
    """A MUTATION step identical (action, target, args) to an earlier step of the same plan, or to a step this turn already
    sent (planner v2: ctx.sent), is refused: it would apply the same change twice. Queries repeat freely (a read)."""
    seen = {k for k in (_step_key(*s) for s in ctx.sent) if k}
    out = []
    for i, o in enumerate(ops):
        if not isinstance(o, dict) or o.get("action") not in ctx.mutating:
            continue
        k = _step_key(o["action"], o.get("target"), o.get("args"))
        if k is None or is_repeatable(o["action"], o.get("args"), ctx):
            continue
        if k in seen:
            out.append(Problem(str(i), STEP_DUPLICATE,
                               f"Step {i} repeats an identical {o['action']} step of this plan or turn (same target and "
                               f"args); a change is applied once. Remove the repeat.",
                               "That change was asked for twice; I applied it once"))
        seen.add(k)
    return out


register_plan_validator(step_duplicate)

#: UCT's fixed words when a repeated change is still in the plan after its repair round: it is applied once
#: value-free (AUDIT on #3984): no action, target or value is named
DUPLICATE_DROPPED = "That change was asked for twice; I applied it once."


def is_repeatable(action: str, args: Any, ctx: Ctx) -> bool:
    """Is every repeat of this step INTENDED, by its capability's own `repeatable` declaration (true, or the arg values
    listed)? Never inferred here: an undeclared step is set-style, and an identical repeat of it is one change."""
    decl = (ctx.repeatable or {}).get(action)
    if decl is True:
        return True
    return isinstance(decl, dict) and isinstance(args, dict) and any(args.get(a) in v for a, v in decl.items())


def drop_duplicates(env: dict, ctx: Ctx) -> tuple:
    """(envelope without the steps step.duplicate refuses, how many were dropped). A2/A3 (#3984 B2): a repeated change
    still in the plan after its ONE repair round is applied once, never twice; the reply says so (DUPLICATE_DROPPED)."""
    if not isinstance(env, dict):
        return env, 0
    ops = [({"action": o["action"], "target": o.get("target"), "args": op_args(o)}
            if isinstance(o, dict) and isinstance(o.get("action"), str) else None) for o in env.get("ops") or []]
    drop = {int(p.step) for p in step_duplicate(ops, ctx) if p.step is not None and p.step.isdigit()}
    if not drop:
        return env, 0
    return {**env, "ops": [o for i, o in enumerate(env.get("ops") or []) if i not in drop]}, len(drop)
