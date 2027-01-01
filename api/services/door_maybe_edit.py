"""(2027-01-01, drawing_set-011, talk-002, long_conversation-007) A CHANGE, OR A NEW INDICATOR? THE WRITER DECIDES, WITH THE PROGRAM IN FRONT OF IT.

A follow-up typed while a script is on screen is an edit of it or a request of its own, and `definition_conversation.
carried_intent` reads which from the words. Where the words settle nothing it said NEW: the script was dropped, the writer
rebuilt it from the conversation, and no after-edit check ran (settings lost, unsaid). Every one of the 13 recorded
follow-ups read that way was a change. ⛔ The words alone cannot do better: a first ask typed after another script has the
same shape, and a rule that kept one broke the other.

So where the member did not plainly say "new", the JavaScript writer is shown the program on screen and answers both ways at
once: a change of it, or, with `NEW_MARK` opening its reply, a program of its own. Without the mark the turn is an EDIT
from that answer on (every after-edit check, and the dock's "make it a new indicator instead" press). ``DOOR_MAYBE_EDIT``
(default on) is the switch."""
from __future__ import annotations

import os
import re
from typing import Any, Dict, Mapping, Optional, Tuple

ENV = "DOOR_MAYBE_EDIT"
#: what `carried_intent` leaves in its caller's dict when its NEW is only the reading of last resort
UNSURE = "unsure"
NEW_MARK = "NEW INDICATOR:"
#: a script of their own in the message, however short: an indicator of its own, never unsure
CODE = re.compile(r"//\s*@version\s*=|\b(?:indicator|study|strategy)\s*\(")
_MARK = re.compile(r"^\s*[*_`\"]*NEW INDICATOR[*_`\"]*\s*:\s*[*_`\"]*\s*", re.I)
TASK = ("This is the program on the member's screen, and their words do not say whether they want it changed. Decide that first. "
        "If the request goes on from this program (it changes it, adds to it, restyles it, asks about it, or leaves out what only "
        "this program settles), it is an EDIT: {edit} If it asks for a different indicator that stands on its own, write that one "
        "fresh, carry nothing over from this program, and begin `reply` with `" + NEW_MARK + "`. In doubt it is an edit.")


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def carried(unplaced: Mapping[str, Any], script: Any) -> Optional[Dict[str, Any]]:
    """The JavaScript program on screen, when its follow-up was read as NEW for want of a better reading; else None."""
    if not (on() and unplaced.get(UNSURE) and isinstance(script, Mapping) and script.get("lane") == "js" and script.get("source")):
        return None
    return dict(script)


def text(script: Optional[Mapping[str, Any]]) -> str:
    """The program and the decision, for the writer's request ('' for none)."""
    if not script:
        return ""
    from api.services import script_conversation as sc
    return sc.edit_text(script, "js").replace(sc.EDIT_TASK, TASK.format(edit=sc.EDIT_TASK), 1)


def decided(answer: Any) -> Tuple[bool, Any]:
    """``(is it new, the answer with the mark taken off its reply)``."""
    reply = answer.get("reply") if isinstance(answer, Mapping) else None
    if not isinstance(reply, str) or not _MARK.match(reply):
        return False, answer
    return True, {**answer, "reply": _MARK.sub("", reply, count=1)}
