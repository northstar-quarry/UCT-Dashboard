"""⭐⭐ (2026-12-22, set m capability-M009) A FORMULA THE CHART REFUSES TWICE IS THE SCRIPT LANE'S, NEVER SHIPPED.

The case: a member with a working formula (a stop a percent under the highest close since a date they type) asked for the
stop as a multiple of ATR. With ATR's high and low beside the six date values and the close, the changed formula reads
nine separate values and a formula holds eight (`ast_budget`, `budget:series`). The door's own run on the chart's bars
said so, the one repair was refused the same way, and the last attempt shipped anyway with a line saying the chart
cannot draw it. The browser refused it, sent it back, the door did all of that a second time, and the member read the
engine's refusal with nothing to do next.

Every hand-off to the script lane read a formula turn that DECLINED or was refused under a gate's name
(`definition_conversation.bench_needs_a_script`, `ok_with_lookback_limit`). This answer was neither: it is `ok` with
disposition `change`, and only its `verified` record says the chart refuses it, so no route looked at it.

Held here, for a new indicator and for a change to one on the bench:

* `chart_refuses`: is this formula answer a change the door's own run found the chart refuses (after its one repair)?
* `settle`: the JavaScript lane, which has no such limits, writes it while a call fits the turn (the callers pass the
  writer: the bench written again with the change, or the request itself). Its build is the answer.
* When no script comes (no room, a script the door's checks turned down, no answer), the refused formula is NOT
  shipped: the member's indicator stays as it is and the reply says so plainly with a next step that is true.

`DOOR_REFUSED_FORMULA_TO_SCRIPT=off` (or 0 / false / no) puts the door back to shipping the last attempt with its line.
No model call is made here, and none beyond what fits the turn (`another_call_fits`, decided by the caller)."""
from __future__ import annotations

import logging
import os
from typing import Any, Callable, Dict, Mapping, Optional

logger = logging.getLogger(__name__)

SWITCH = "DOOR_REFUSED_FORMULA_TO_SCRIPT"
#: the finding of the door's own run that says the member's chart draws none of it (`door_self_verify`)
REFUSED_CODE = "chart-refuses"

#: how the turn ended (`trace["refused_formula"]`): closed names, never a word of the member's
SCRIPT, CHECKS, NOTHING, NO_ROOM = "script", "script_refused", "no_script", "no_room"

_HEAD = {True: "I could not make that change.", False: "I could not build this."}
_WHY = {
    CHECKS: "As a formula the chart cannot draw it, and the script I wrote in its place did not pass my checks.",
    NOTHING: "As a formula the chart cannot draw it, and I could not write it as a script in this turn either.",
    NO_ROOM: "As a formula the chart cannot draw it, and there was not enough time left in this turn to write it as a script.",
}
_KEPT = {True: "Your indicator is unchanged.", False: "Nothing was added to the chart."}
#: the next step, and each is true: a change to a formula on the bench is tried the same way again (the formula first,
#: then the script while it fits); a new indicator asked for by that name goes to the script writer first
#: (`definition_conversation.asks_for_javascript`)
_NEXT = {True: "Ask again and I will try once more.",
         False: "Ask again and add \"as a JavaScript indicator\": it is then written as a script first."}


def enabled() -> bool:
    """On unless `DOOR_REFUSED_FORMULA_TO_SCRIPT` is off / 0 / false / no. Read per turn. Never raises (on)."""
    try:
        return os.environ.get(SWITCH, "").strip().lower() not in ("off", "0", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


def chart_refuses(result: Any) -> bool:
    """Is this a FORMULA answer that changes the indicator while the door's own run on the chart's bars says the chart
    refuses it? Read off the answer's `verified` record alone, never its words. False for an answer with no run (a check
    that was skipped says nothing), for a script, for anything that is not a change, and with the switch off. Never raises."""
    try:
        if not enabled() or not isinstance(result, Mapping):
            return False
        if result.get("ok") is not True or result.get("disposition") != "change" or result.get("turn") != "patch":
            return False
        if isinstance(result.get("script"), Mapping):
            return False
        run = result.get("verified")
        return isinstance(run, Mapping) and run.get("ok") is False and REFUSED_CODE in (run.get("findings") or ())
    except Exception:                              # noqa: BLE001 -- the answer stands as it was
        return False


def said(state: str, bench: bool) -> str:
    """What the member reads when the refused formula was not replaced by a script (`CHECKS`, `NOTHING`, `NO_ROOM`)."""
    return " ".join((_HEAD[bool(bench)], _WHY.get(state, _WHY[NOTHING]), _KEPT[bool(bench)], _NEXT[bool(bench)]))


def kept(result: Mapping[str, Any], state: str, *, bench: bool, revision: Any, contract: str) -> Dict[str, Any]:
    """The turn's answer when no script was built: NOTHING changes (no ops), and the reply is `said`. What the formula
    calls cost stays on the answer. A NEW result; the refused formula is in none of it."""
    reply = said(state, bench)
    spent = {k: result[k] for k in ("tokens", "cost_usd", "attempts", "model") if k in result}
    return {"ok": True, "disposition": "unsupported", "turn": "noop", "reply": reply,
            "envelope": {"contract": contract, "baseRevision": revision, "ops": [], "disposition": "unsupported",
                         "reply": reply},
            "not_understood": [], "unavailable": [], **spent}


def settle(result: Mapping[str, Any], write: Callable[[], Any], *, fits: bool, bench: bool, revision: Any,
           contract: str, trace: Dict[str, Any], built: Callable[[Mapping[str, Any]], Optional[Dict[str, Any]]],
           refused: Callable[[Any], Any]) -> Dict[str, Any]:
    """The answer of a turn whose formula the chart refuses (`chart_refuses`).

    ``write()`` is the script lane's call (made only when ``fits``); ``built(written)`` is the answer to give for a
    script answer that is ok, or None when it is not one to give; ``refused(written)`` is not None when the door's own
    checks turned the written script down (`definition_conversation.script_refused`). Never raises: on any error here
    the member keeps their indicator and is told so."""
    state = NO_ROOM
    try:
        if fits:
            trace["handed_off"] = True             # a script call after a call carries the output budget
            if bench:
                trace["bench_to_js"] = True
            state = NOTHING
            written = write()
            if isinstance(written, Mapping) and written.get("ok"):
                answer = built(written)
                if answer is not None:
                    trace["refused_formula"] = SCRIPT
                    return answer
            elif isinstance(written, Mapping) and refused(written) is not None:
                state = CHECKS
        else:
            trace["no_room_for_script_lane"] = True
    except Exception:                              # noqa: BLE001 -- no script: the indicator stays, said plainly
        logger.exception("[converse] the script hand-off of a refused formula failed")
    trace["refused_formula"] = state
    return kept(result, state, bench=bench, revision=revision, contract=contract)
