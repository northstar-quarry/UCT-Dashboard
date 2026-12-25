"""A REPLY WHOSE ONLY FAULT IS ITS WORDING IS FIXED BY THE REPLY CHECK, NOT BY REWRITING THE PROGRAM (2026-12-25).

The JavaScript lane's reply-fidelity gate (`script_js_conversation.reply_fidelity_problems`) sent a draft whose reply
contradicts its program back to the WRITER: a whole second program call (about 13-18 s) to change sentences, while the
draft's own self-check had found nothing in the code. In the rig's stored builds of 2026-12-22 to 12-25 (594 JS turns),
18 of the 22 such repairs had a clean draft, and the writer's rewrite changed the program in 7 of those 18, unasked (a
colour setting added or removed, `barColor` taken off plots, a condition respelled the same), fixing nothing.

Two changes, one switch (DOOR_REPLY_WORDING_TO_CHECK=off: today's path exactly):

* `to_check`: when the draft's self-check RAN and found nothing, the wording faults are not a writer repair. The turn goes
  on to the rest of its checks as any clean draft does (a code finding there still gets the writer's one repair), and
  the reply check (`script_reply.checked_reply`, already one reply-only call on every shipped build) is told which
  sentences the door flagged (`notes_block`). The door's own cut (`with_reply_fidelity`) still runs after it.
* `background_shade`: "a green background shades every bar where ..." is TRUE of a program with a `background` output,
  but read as "the candles are coloured" (`_CANDLES_COLOURED`, "shades ... bars"): 21 of those 22 flags were that
  sentence. It is no claim about the candles when a background is its subject and the program declares one.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Sequence

ENV = "DOOR_REPLY_WORDING_TO_CHECK"
#: the trace key (and `js:` route) of a turn whose wording faults went to the reply check
ROUTE = "reply_fidelity_checked"
NOTES_MAX = 3
_BACKGROUND = re.compile(r"\bbackground\b", re.I)


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def background_shade(sentence: str, painted: Any, types: Sequence[str]) -> bool:
    """``painted`` (a `_CANDLES_COLOURED` match in ``sentence``) is "<a background> shades/colours every bar", and the
    program declares a background output: a true sentence about that background, not about the candles."""
    try:
        return bool(on() and painted.group("noun3") and "background" in types
                    and not painted.group("noun3").lower().startswith("candle")
                    and _BACKGROUND.search(sentence[:painted.start()]))
    except Exception:                                  # noqa: BLE001
        return False


def paint_claim(rx: Any, sentence: str, types: Sequence[str]) -> Any:
    """The first match of ``rx`` (`_CANDLES_COLOURED`) in ``sentence`` that is not a background's own shade, or None:
    "the background shades every bar and the candles are tinted" is still judged on its candles."""
    for m in rx.finditer(sentence):
        if not background_shade(sentence, m, types):
            return m
    return None


def to_check(drafted: Any) -> bool:
    """Do this draft's wording faults go to the reply check instead of the writer? Only when the switch is on, the reply
    check itself is on, and the draft's self-check ran and found nothing."""
    from api.services import script_reply   # noqa: PLC0415
    return bool(on() and script_reply.reply_check_on() and getattr(drafted, "ran", False)
                and not getattr(drafted, "findings", None))


def notes_block(problems: Sequence[Dict[str, Any]]) -> str:
    """What the reply check is told about the sentences the door flagged, or "" for none."""
    rows: List[str] = []
    for p in list(problems or [])[:NOTES_MAX]:
        sentence = str((p or {}).get("sentence") or "").strip()[:240]
        why = str((p or {}).get("why") or "").strip()[:240]
        if sentence and why:
            rows.append(f"- \"{sentence}\": the program {why}.")
    if not rows:
        return ""
    return ("A rule check flagged these sentences of the draft as contradicting the code. Correct each one the code "
            "really contradicts, and keep a sentence the code bears out:\n" + "\n".join(rows))
