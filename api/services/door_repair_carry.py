"""⭐⭐ (2026-12-22) A LINT THE DRAFT ALREADY CARRIES RIDES WHATEVER REPAIR THE TURN MAKES.

A JavaScript turn makes two writer calls (`script_js_conversation.MAX_CALLS`), so a draft gets ONE repair, and the gates
are asked in order: a false claim about UCT's data, a swapped read, a proprietary name ... and the self-check last. A
draft sent back by an earlier gate never reaches the self-check, so a lint it carries (`door_lints`: "its lengths are
fixed in the code, not a setting") is found only on the build that comes back, when no call is left, and ships as a
line of code in the member's reply. Rig traces to 22 Dec (local, never in the repo): 11 of 6,045 JavaScript answers
shipped with a lint after a repair that was not the self-check's; 7 had spent it on the reply's wording (carried since
`door_repair_choice.with_self_check`), 2 on a false claim, 1 on an edit that kept too little, 1 on a shape.

So the note of an earlier gate's repair names the draft's lints too: one call, both said. A lint reads the source
only (no run, no bars), so this costs no time. `DOOR_REPAIR_CARRY=off`: every note as it was.

⛔ No function here raises, makes a model call, runs a program or reads a clock.
"""
from __future__ import annotations

import os
from typing import Any, List, Optional

#: at most this many lints ride a repair (`door_self_verify.repair_note` names three findings)
MAX_CARRIED = 3


def enabled() -> bool:
    return os.environ.get("DOOR_REPAIR_CARRY", "1").strip().lower() not in ("0", "false", "off", "no")


def draft_lints(lane: str, source: Any, message: Any, tf: Any = None) -> List[Any]:
    """The draft's lint findings (`door_lints.lints`). [] off, for no source, and on any failure."""
    try:
        if not enabled() or not isinstance(source, str) or not source.strip():
            return []
        from api.services import door_lints
        return list(door_lints.lints(lane, source, message, tf))[:MAX_CARRIED]
    except Exception:                                  # noqa: BLE001 -- a note never breaks a turn
        return []


def with_draft_lints(note: str, lane: str, source: Any, message: Any, tf: Any = None,
                     trace: Optional[dict] = None) -> str:
    """``note`` (an earlier gate's repair) with the draft's lints and each one's own repair after it, as one request.
    ``note`` as given when the draft carries none. ``trace``: the codes carried, under ``repair_carried_lints``."""
    try:
        found = draft_lints(lane, source, message, tf)
        if not found:
            return note
        from api.services import door_lints
        said = "; ".join(x.sentence for x in found)
        repairs: List[str] = []
        for x in found:
            repair = door_lints.REPAIRS.get(x.code)
            if repair and repair not in repairs:
                repairs.append(repair)
        if isinstance(trace, dict):
            trace["repair_carried_lints"] = [x.code for x in found]
        return f"{note} ALSO, in the same answer: {said}. Fix that too." + "".join(f" {r}" for r in repairs)
    except Exception:                                  # noqa: BLE001
        return note
