"""⭐⭐ (2026-12-22, owner's ruling on challenge-X068 / X069) A LONG, EXACT SPEC IS BUILT WHOLE.

A member who writes out every part of what they want (a thousand characters, numbered items, exact numbers) is doing the
work of being precise. The door answered that with the heavy ask's budget ("a HARD limit of about 2,500 output tokens",
`output_budget.BUDGET_NOTE`) and, the spec counting as nine parts or more, the seven-part rule ("Build AT MOST 7 ... put
EVERY other part in `later`", `output_budget.BIG_ASK_NOTE`). Both recorded long specs came back without a part the member
had spelled out (a statistics table; the line labels and a message), offered as "Add the rest", and were graded as parts
left out.

What the recorded run says about the room (653 JavaScript writer calls, standard speed, none cut at the cap):

  * the two long specs' calls wrote 3,824 and 3,827 output tokens of the call's 8,192 in 34.7 s and 33.7 s, inside a 90 s
    turn that ended at 49 s and 51 s: under half of the cap and under half of the clock were used when parts were deferred;
  * a writer call runs at 86 output tokens a second at the slow end (p10; 104 at the median, 103 at p10 for calls of 3,000
    tokens or more), and a streamed first call may run until `STREAM_RESERVE_S` before the turn's end (82 s of 90);
  * so one call can really return about min(8,192, 82 x 86) = 7,000 tokens, thinking included. `max_tokens` (the model
    allows far more) is not what binds: the turn's clock is, so the cap is left where it is.

So for a long spec (`is_long`: `LONG_SPEC_CHARS` characters or more, a NEW build, in words) on a call with the clock for a
whole build (`LONG_SPEC_MIN_CALL_S`), the writer's note is `LONG_SPEC_NOTE` in place of the heavy and seven-part notes:

  * the budget it states is what the call can return with the door's own margin (`output_budget.BUDGET_SHARE`), sized to
    the ask (`TOKENS_PER_CHAR`) and never under the heavy ask's own (`budget_tokens`);
  * every part the member specified is built; the room is made with compact code, never by leaving a part out;
  * a part is deferred only when the whole cannot fit, and then it is named in `later`, which UCT says under the reply and
    offers as one press (`output_budget.next_parts`), as before.

A shorter ask, an edit, a picture, pasted code, a core-only retry and a call with a short clock keep what they had, byte
for byte. An answer cut at the output cap is never shipped (`script_conversation.cut_problem`, as before); its one repair
is told it may now leave what does not fit for the next turn (`cut_line`).

Kill switch: `DOOR_LONG_SPEC_WHOLE=off` (every ask gets `output_budget.budget_text`, as before). Deterministic. Never raises.
"""
from __future__ import annotations

import os
from typing import Any, Mapping, Optional

from api.services import output_budget

LONG_SPEC_ENV = "DOOR_LONG_SPEC_WHOLE"
#: an ask this long is a written spec (the two recorded ones: 1,039 and 1,111; the longest other worded ask of the run: 412)
LONG_SPEC_CHARS = 600
#: output tokens a writer call writes per second at the slow end (p10 of 650 recorded calls: 86)
LONG_TOKENS_PER_S = 85.0
#: the call's own output cap (`definition_concierge.MAX_TOKENS`), thinking included; read at call time, this is the fallback
CALL_CAP_TOKENS = 8192
#: output tokens of budget per character of spec (the recorded specs: about 3.4 written per character with parts left out)
TOKENS_PER_CHAR = 3.6
#: the least a call must have on its clock for a whole build of a long spec (about 5,000 tokens at the slow end)
LONG_SPEC_MIN_CALL_S = 60.0

LONG_SPEC_NOTE = (
    "OUTPUT BUDGET (the member wrote a long, exact spec; the answer must arrive inside the time limit, and a late answer is "
    "lost whole): about {tokens} output tokens for the WHOLE answer, planning included. BUILD EVERY PART THE MEMBER "
    "SPECIFIED, in this answer: a member who took the care to be exact is owed the complete indicator in one go. Make the "
    "room with compact code, never by leaving a part out: plan in a few lines, NO comments, NO blank lines, short variable "
    "names, what repeats written ONCE (one list walked by a loop, one helper called for each), no unused inputs. Never "
    "restate the request, and never repeat the code in the reply. The reply is REQUIRED and is two to four plain sentences: "
    "what it draws and how to read it, the key rule the script follows, any number you chose (said changeable in the "
    "settings) and any ambiguity in the spec you resolved, and how. Defer a part ONLY if the whole truly cannot fit this "
    "budget: then build everything else complete and working, and name exactly the parts left out in `later`, each in the "
    "member's own short words (UCT says them under your reply and offers them as one press; do not list them in the reply "
    "yourself). A part that cannot be built here goes in `not_built`. Never answer with nothing, and never with an empty "
    "reply.")
#: what the one repair of a long spec's answer that was cut at the output cap is told, after `script_conversation.CUT_LINE`
CUT_LATER_LINE = (". If the whole spec still cannot fit, build what fits complete and working and name the parts left out "
                  "in `later`")


def on() -> bool:
    try:
        return (os.environ.get(LONG_SPEC_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


def is_long(message: Any, prior: Optional[Mapping[str, Any]] = None, picture: Any = None) -> bool:
    """Is this a long spec in words for a NEW build: the switch on, `LONG_SPEC_CHARS` or more, nothing being edited, no
    picture, not pasted code (which is ported whole by its own note)? Never raises (False)."""
    try:
        if not on() or prior or picture or not isinstance(message, str):
            return False
        return len(message.strip()) >= LONG_SPEC_CHARS and not output_budget.pasted_code(message)
    except Exception:                              # noqa: BLE001
        return False


def call_wall_s() -> float:
    """The seconds the NEXT streamed writer call may really run: what is left of the bounded turn (the whole ceiling
    outside one) less the reserve a streamed call is cut at. An unstreamed call keeps its own bound
    (`output_budget.call_seconds`). Never raises (that bound)."""
    try:
        from api.services import definition_conversation as dconv
        if not dconv.door_streaming():
            return output_budget.call_seconds()
        left = dconv.turn_seconds_left()
        left = dconv.turn_ceiling_s() if left is None else float(left)
        return max(0.0, left - max(dconv.TURN_MARGIN_S, dconv.STREAM_RESERVE_S))
    except Exception:                              # noqa: BLE001
        return output_budget.call_seconds()


def _call_cap() -> int:
    try:
        from api.services import definition_concierge as dc
        return int(dc.MAX_TOKENS)
    except Exception:                              # noqa: BLE001
        return CALL_CAP_TOKENS


def budget_tokens(message: Any, seconds: Optional[float] = None) -> int:
    """The output budget a long spec's note states, in whole hundreds: sized to the ask (`TOKENS_PER_CHAR`), at most the
    door's share (`output_budget.BUDGET_SHARE`) of what the call can return (its clock at `LONG_TOKENS_PER_S`, and its
    output cap), and never under the heavy ask's own budget for the same call."""
    wall = call_wall_s() if seconds is None else max(0.0, float(seconds))
    share = output_budget.BUDGET_SHARE
    asked = len(str(message or "").strip()) * TOKENS_PER_CHAR
    tokens = min(asked, wall * LONG_TOKENS_PER_S * share, _call_cap() * share)
    return int(max(output_budget.budget_tokens(), tokens) // 100 * 100)


def fits(message: Any, prior: Optional[Mapping[str, Any]] = None, picture: Any = None,
         seconds: Optional[float] = None) -> bool:
    """Is this a long spec (`is_long`) on a call with the clock for a whole build (`LONG_SPEC_MIN_CALL_S`; ``seconds``,
    the next call's own when None)? Never raises (False: the notes as before)."""
    try:
        if not is_long(message, prior, picture):
            return False
        return (call_wall_s() if seconds is None else float(seconds)) >= LONG_SPEC_MIN_CALL_S
    except Exception:                              # noqa: BLE001
        return False


def note(message: Any, seconds: Optional[float] = None) -> str:
    """The writer's note for a long spec built whole."""
    return LONG_SPEC_NOTE.format(tokens=f"{budget_tokens(message, seconds):,}")


def budget_text(message: Any, prior: Optional[Mapping[str, Any]] = None, view_outputs: int = 0, turns: Any = None,
                handoff: bool = False, core_only: bool = False, picture: bool = False) -> str:
    """The JavaScript writer's budget note: `LONG_SPEC_NOTE` for a long spec with the clock for it, else exactly
    `output_budget.budget_text` (a core-only retry always: its call is the turn's last). Never raises (that text)."""
    try:
        if not core_only and fits(message, prior, picture):
            return "\n\n" + note(message)
    except Exception:                              # noqa: BLE001
        pass
    return output_budget.budget_text(message, prior, view_outputs, turns, handoff, core_only, picture)


def cut_line(cut: Optional[str], message: Any, prior: Optional[Mapping[str, Any]] = None, picture: Any = None) -> Optional[str]:
    """The repair line of an answer cut at the output cap (``cut``, `script_conversation.cut_problem`; None stays None): for
    a long spec it also opens `later` to what still cannot fit, so the repair ends with a build. Never raises (``cut``)."""
    try:
        return cut + CUT_LATER_LINE if cut and is_long(message, prior, picture) else cut
    except Exception:                              # noqa: BLE001
        return cut
