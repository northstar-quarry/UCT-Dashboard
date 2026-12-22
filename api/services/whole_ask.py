"""⭐⭐ (2026-12-21, set N: N414 and N436 failed "a buildable requested part left out" on 12 of 12 samples) A BIG ASK THAT
FITS ONE ANSWER IS BUILT WHOLE.

The big-ask rule (`output_budget.BIG_ASK_NOTE`, 2026-12-12) counts an ask's separators and, from nine, tells the writer to
build at most seven parts and leave the others for a press of "Add the rest". It was written for one line that named 24
indicators and ran 77-82 s. But the count reads every comma alike: "grade the trend from the 21, 50, 150 and 200 averages"
is four parts to it, and a table's eight rows are eight. Over the recorded builds (1,256 samples, 47 ideas) three ideas
reached nine: one was built whole every time anyway, and the other two had a row or a detector left out on 42 of 48
samples, although the samples of the same idea that did build everything wrote at most 4,685 output tokens of the call's
8,192 in at most 41.7 s, inside a 56 s turn.

So the parts are weighed, not counted (`cost`):

  * a bare value in a list ("50", "150", "+20%") is a setting of the part before it: nothing;
  * a short name in a list ("momentum", "dollar volume", "20 EMA", "stop") is a row, a line or a field: half a part;
  * anything longer is a part.

A big ask that weighs `WHOLE_MAX_COST` or less, on a call with at least `WHOLE_MIN_CALL_S` on its clock, is told to build
EVERY part (`WHOLE_NOTE`). `later` stays open to the writer for what truly does not fit, and a call that runs out its time
still has its core-only retry (`output_budget.CORE_ONLY_NOTE`). A heavier ask, or a short clock, keeps the seven-part rule.

Kill switch: `DOOR_BIG_ASK_WHOLE=off` (every big ask is capped at seven, as before). Deterministic. Never raises.
"""
from __future__ import annotations

import os
import re
from typing import Any, Optional

from api.services import output_budget

WHOLE_ENV = "DOOR_BIG_ASK_WHOLE"
#: a list piece of at most this many words is an item of a list (a row, a length, a field), never a part of its own
ITEM_WORDS = 3
ITEM_COST = 0.5
PART_COST = 1.0
#: the heaviest big ask built whole. The two capped ideas of set N weigh 5.5 and 7.5 and their whole builds fit with room;
#: the 24-indicator line the cap was written for weighs 10 and keeps its cap.
WHOLE_MAX_COST = 8.0
#: the least a call must have on its clock for a whole build: the slowest recorded whole build of a capped idea took 41.7 s
WHOLE_MIN_CALL_S = 45.0
#: words of a bare value: a unit or a joiner, never a thing to build
_VALUE_WORDS = frozenset("to or x r pct percent day days bar bars week weeks month months year years period periods".split())
_WORD = re.compile(r"[A-Za-z][A-Za-z']*")

WHOLE_NOTE = (
    "THIS ASK NAMES ABOUT {parts} PARTS, many of them short: a row, a length, a level or a field of one table. BUILD EVERY "
    "ONE IN THIS ANSWER; the member is owed the whole of it in one go. Write what repeats ONCE: one list of the rows, lengths "
    "or levels walked by a loop, one helper called for each, never the same lines written again per item. The rows of one "
    "table are one table: never drop a row because another took the room, and a row or a drawing that needs a detector (a "
    "base, a swing, a contraction) uses the engine's own helper for it. Only a part that truly cannot fit goes in `later`, "
    "in the member's own short words (UCT names it and offers it); a part that cannot be built here goes in `not_built`. "
    "Do not list missing parts in the reply. Say in the reply what is drawn and how to read it.")


def on() -> bool:
    try:
        return (os.environ.get(WHOLE_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


def piece_cost(piece: Any) -> float:
    """What one piece of an ask (the text between two separators) weighs: 0 for nothing or a bare value, `ITEM_COST` for a
    short name, `PART_COST` for anything longer. Never raises (a part)."""
    try:
        text = re.sub(r"\s+", " ", str(piece or "")).strip(" .;,:-*•")
        if not text:
            return 0.0
        words = _WORD.findall(text)
        if not [w for w in words if w.lower() not in _VALUE_WORDS]:
            return 0.0
        return ITEM_COST if len(text.split()) <= ITEM_WORDS else PART_COST
    except Exception:                              # noqa: BLE001
        return PART_COST


def cost(message: Any) -> float:
    """What the ask weighs: its pieces (`output_budget._whole_pieces`, never cut inside brackets) summed by `piece_cost`.
    0 for no words. Never raises (the flat count of its parts, so an ask that cannot be read is never judged light)."""
    try:
        text = str(message or "")
        if not text.strip():
            return 0.0
        return float(sum(piece_cost(p) for p in output_budget._whole_pieces(text)))
    except Exception:                              # noqa: BLE001
        try:
            return float(output_budget.parts_asked(message))
        except Exception:                          # noqa: BLE001
            return float(output_budget.BIG_ASK_PARTS * 2)


def fits(message: Any, seconds: Optional[float] = None) -> bool:
    """Is this a big ask one answer can hold whole: `on()`, a big ask, at most `WHOLE_MAX_COST`, and a call with at least
    `WHOLE_MIN_CALL_S` on its clock (``seconds``; the next call's own when None)? Never raises (False: the cap)."""
    try:
        if not on() or not output_budget.big_ask(message) or cost(message) > WHOLE_MAX_COST:
            return False
        left = output_budget.call_seconds() if seconds is None else float(seconds)
        return left >= WHOLE_MIN_CALL_S
    except Exception:                              # noqa: BLE001
        return False


def note(message: Any) -> str:
    """The writer's note for a big ask built whole."""
    return WHOLE_NOTE.format(parts=output_budget.parts_asked(message))
