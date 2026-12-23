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

⭐⭐ (2026-12-22 rework, the rig's verdict on the first cut: 4 of 4 hand-offs graded under the formula patches the old path reached
on the browser's re-post in 2 of 4) THE FORMULA CAN HOLD THIS CHANGE, AND A REWRITE IS THE WORSE ANSWER. So:

* `series_repair_note`: the ONE repair the formula lane gets is told what the count is made of and the rewrite that
  passed (settings that say one thing merged into one: a typed date as one YYYYMMDD number). It replaces the look-back
  hint that repair was handed, which is about another budget and written for another lane. The hand-off is what is left
  when that repair is refused too.
* `blank` / `not_blank`: a script that drew nothing is never the replacement of an indicator that draws: by the run on
  the chart's own bars when one was made, else by the lane's run on its made-up bars (`blank_on_probe`).
* `bench_as_drawn`: what the writer of the bench is told beside its lines: each setting's value now and each line's
  colour, width and style, to be kept (`definition_conversation.rewrite_of_bench`, every bench rewrite).

What the browser does with the script (every bench rewrite, this route's included, by the same `replaces_bench` mark):
a script that runs on the chart takes the formula's place there as one step (`authoringState.scriptTakesBench`, from
`authoringSession.modelTurn`), so the old lines are no longer drawn; the formula is one Undo away ("Keep the original"
on the script's card is the same Undo), and later follow-ups edit the script. A script the chart cannot run changes
nothing: the formula stays and is still drawn.

`DOOR_REFUSED_FORMULA_TO_SCRIPT=off` (or 0 / false / no) puts the door back to shipping the last attempt with its line.
No model call is made here, and none beyond what fits the turn (`another_call_fits`, decided by the caller)."""
from __future__ import annotations

import logging
import os
import re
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


#: the chart's refusal of a formula that reads more separate values than it holds (`ast_budget`, both lanes)
SERIES_GUARD = "budget:series"
#: ⭐⭐ what the formula lane's one repair is told for it. Two rig runs of four reached a formula the chart draws this way
#: (three date settings became one), and only on the browser's re-post, two calls later.
SERIES_REPAIR_HINT = (
    "WHAT IS COUNTED: every different name the formula reads is one value, and it may read {cap}. A setting counts "
    "as one, exactly like a price column (open, high, low, close, volume) or a calendar column (year, month, "
    "dayofmonth); an average of the high reads `high`, and an ATR reads `high`, `low` and `close`. HOW TO GET UNDER "
    "IT, in this same patch: merge settings that together say ONE thing into ONE setting. A date the member types is "
    "one whole-number setting written YYYYMMDD (default the same date the separate settings hold now), compared with "
    "`year * 10000 + month * 100 + dayofmonth`: add it with set_input, rewrite EVERY output that read the old "
    "settings (set_output_tree), and remove each setting it replaces (remove_input). A number nobody needs to change "
    "is a constant, not a setting. Never read another output by its key to save reads: its whole formula is counted. "
    "Keep everything the member asked for, and say in the reply which setting changed and how to type it.")
#: findings of a run that say the build drew nothing at all (`door_self_verify`), or did not run
BLANK_CODES = frozenset({"plots-empty", "pane-empty", "runtime-error", REFUSED_CODE})


def over_series_cap(findings: Any) -> bool:
    """Is one of these findings the chart's refusal for the formula's series cap? By the guard, else by the engine's own
    sentence (the self-check reports it under the guard it was given). Never raises."""
    try:
        from api.services import ast_budget
        text = ast_budget.REFUSALS[SERIES_GUARD]
        return any(getattr(f, "code", None) == REFUSED_CODE
                   and (SERIES_GUARD in str(getattr(f, "key", "") or "") or text in str(getattr(f, "sentence", "") or "")
                        or text in str(getattr(f, "detail", "") or ""))
                   for f in findings or ())
    except Exception:                              # noqa: BLE001
        return False


def series_repair_note(note: str, findings: Any, other_hint: str = "") -> str:
    """``note`` (what the repair call is told) with the series cap's own instruction, when that is what the chart refused;
    ``other_hint`` (the look-back budget's, which says nothing true of this refusal) is taken out of it. The note as it
    was for any other finding and with the switch off. Never raises."""
    try:
        if not enabled() or not over_series_cap(findings):
            return note
        from api.services import ast_budget
        cap = ast_budget.DEFAULT_BUDGET["maxSeriesRefs"]
        base = note.replace(f" {other_hint}", "") if other_hint else note
        return f"{base} {SERIES_REPAIR_HINT.format(cap=cap)}"
    except Exception:                              # noqa: BLE001 -- the repair is told what it always was
        return note


def blank(written: Any, trace: Any = None) -> bool:
    """Did this script answer draw NOTHING: its run on the chart's own bars says so (`BLANK_CODES`), or no such run was
    made and the lane's run on its made-up bars was blank (`trace["js"]["blank_on_probe"]`)? A run on the chart's bars
    that drew decides, whatever the made-up bars showed (they may end before the member's date). Never raises (False)."""
    try:
        run = written.get("verified") if isinstance(written, Mapping) else None
        if isinstance(run, Mapping):
            return bool(BLANK_CODES & set(run.get("findings") or ()))
        js = trace.get("js") if isinstance(trace, Mapping) else None
        return isinstance(js, Mapping) and js.get("blank_on_probe") is True
    except Exception:                              # noqa: BLE001
        return False


_LOOK_KEYS = ("style", "color", "width", "lineStyle")


#: ⛔ THE NOTE HOLDS NONE OF THESE, in its own words or in a label it quotes. The script lane reads the whole request as
#: the member's and counts its parts off them (`output_budget._PART_SPLIT`, `ask_parts.checklist`): a note with commas
#: made "color #c9a84c", "width" and "style" parts the member asked for, and a build without them was sent back.
#: Nor "each", "every", "latest", "now": the lane's lints read those of the request too (`door_lints`).
_SEPARATORS = re.compile(r"[,;]|\b(?:and|plus|also|then)\b", re.I)


def _text(value: Any, limit: int = 80) -> str:
    value = value.get("untrusted_text") if isinstance(value, Mapping) else value
    return " ".join(_SEPARATORS.sub(" ", str(value if value is not None else "")).split())[:limit]


def bench_as_drawn(view: Any) -> str:
    """What a writer of the bench indicator is told beside its lines: each setting with the value it has now, and how each
    line looks, both to be kept. '' when the view holds neither (the request is then what it always was). Never raises.

    ⭐⭐ (2026-12-22 rework, rig on #5960, and the same on master's own bench rewrite) the rewrite came back with its own defaults
    and colours: an entry date of 2 November became 2 January, a red stop under a grey dotted line became purple under
    yellow. The view carries both (`compactView.js`: `memberInputs[].default`, `outputs[].presentation`)."""
    try:
        d = view.get("definition") if isinstance(view, Mapping) else None
        if not isinstance(d, Mapping) or not enabled():
            return ""
        settings = []
        for i in (d.get("memberInputs") or [])[:12]:
            if isinstance(i, Mapping) and i.get("key") and isinstance(i.get("default"), (int, float, str, bool)):
                settings.append(f"{_text(i.get('label') or i['key'])} (`{_text(i['key'], 40)}`) = {_text(i['default'], 40)}")
        looks = []
        for o in (d.get("outputs") or [])[:8]:
            p = o.get("presentation") if isinstance(o, Mapping) else None
            if not isinstance(p, Mapping) or not o.get("formula"):
                continue
            said = [f"{k} {_text(p[k], 24)}" for k in _LOOK_KEYS if isinstance(p.get(k), (int, float, str))]
            if p.get("hidden") is True:
                said.append("hidden")
            if said:
                looks.append(f"{_text(o.get('label') or o.get('key'))}: " + " / ".join(said))
        out = ""
        if settings:
            out += (" Its settings as they stand: " + " | ".join(settings) + ". Give them all a setting "
                    "whose default is that value (a date held as separate numbers becomes one date setting holding "
                    "that same date) unless the change asked is about it.")
        if looks:
            out += (" How its lines are drawn: " + " | ".join(looks) + ". Keep the colour / width / style of the "
                    "lines unless the change asked is about them.")
        return out
    except Exception:                              # noqa: BLE001 -- the request is what it always was
        return ""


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
            if bench and isinstance(written, Mapping) and written.get("ok") and blank(written, trace):
                # a script that drew nothing never replaces an indicator that draws: the door's own run turned it down
                trace["refused_formula_blank"] = True
                state = CHECKS
            elif isinstance(written, Mapping) and written.get("ok"):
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
