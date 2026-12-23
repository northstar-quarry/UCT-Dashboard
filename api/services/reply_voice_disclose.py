# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-11, REPORT-1200 set A cluster 6: 22 FAIL items) THE REPLY SAYS WHAT WAS LEFT OUT OR APPROXIMATED.

A build that dropped what the member asked for, or put a guess where the member will read a fact, says so in ONE plain
line: "Not included / approximated: <item>; <item>." Two cases the door can settle without a model, read off the turn:

  * A PASTED SCRIPT OPENED AS IT CAME while the member's words asked for a change (`code_paste.PINE_PASTE_REPLY`): the
    change was not made, and the reply says which change (pine_edit-007, -008, -010, -011, -014: "the reply ignores the
    requested change and does not say it was not made").
  * NUMBERS READ FROM A PICTURE: a recreated indicator's lengths and levels are the model's reading of the image. The
    reply that states them as plain facts (picture-001, -004, -009) says they are readings to check.

An item already said is never said twice. Pure functions; ⛔ NEVER RAISES.
"""
from __future__ import annotations

import re
from typing import Any, List, Mapping, Optional

#: the one line
LINE = "Not included / approximated: {items}."
#: where a pasted script's own text starts in the member's message
_CODE_START = re.compile(r"//\s*@version|\b(?:indicator|strategy|study)\s*\(|^\s*//", re.M)
#: words of a request to CHANGE the pasted script (an import or a bare paste asks for none)
_CHANGE_ASKED = re.compile(r"\b(?:make|add|change|fix|show|mark|turn|switch|rewrite|remove|plot|put|use|only|should|"
                           r"never|instead|repaint\w*|colou?r|fill|move|keep|drop|hide|swap|replace|extend|label|"
                           r"print|draw|alert|dropdown|setting|input)\b", re.I)
_JUST_IMPORT = re.compile(r"^\s*(?:please\s+)?(?:import|open|load|paste[ds]?|here(?:'s|\s+is)\s+(?:my|the|a)\s+"
                          r"(?:pine\s+)?script|convert)\b[^.:]*:?\s*$", re.I)
#: the reply already says a number came from (or was guessed from) a picture
_PICTURE_SAID = re.compile(r"\b(?:picture|image|screenshot|read\s+(?:it\s+)?from|my\s+reading|assum\w*|guess\w*|"
                           r"estimat\w*|not\s+(?:shown|visible|readable)|weren't\s+readable|couldn't\s+read|can't\s+read)\b",
                           re.I)
_TRIVIAL = {0.0, 1.0, -1.0, 100.0}
#: a sentence about how many drawings are KEPT (a cap UCT chose for the chart, never a reading of the picture)
_CAP_SENTENCE = re.compile(r"\b(?:kept|keeps?|most\s+recent|newest|older\s+ones?|dropped|drop\s+off|on\s+the\s+chart\s+at\s+once)\b",
                           re.I)
#: ⭐⭐ (2026-12-22, rig picture-P008 x2, picture-D004) ONLY THE CAP'S OWN CLAUSE IS LEFT OUT, AND ONLY FROM THE COUNT. A whole
#: sentence holding a cap word was dropped before the reply was read at all, so (1) a reply that said "the lookback and
#: the boxes kept per side are assumed" was told its 10 "is read from your picture, or assumed", and (2) a list of
#: defaults ending "labels kept 50" lost every number before it. Now the reply's own sentences are all read for the word
#: that its numbers were read or assumed, and a cap sentence gives up only the clause the cap word is in (and a clause
#: after it that starts with a number: the cap's list going on). Kill switch: DOOR_REPLY_CHECK_KEEPS_TRUE=off.
KEEPS_TRUE_ENV = "DOOR_REPLY_CHECK_KEEPS_TRUE"
_CLAUSE = re.compile(r",\s|[;:(]|\band\b")


def keeps_true_on() -> bool:
    import os
    return (os.environ.get(KEEPS_TRUE_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def _without_caps(sentence: str) -> str:
    """``sentence`` less each clause about how many drawings are kept."""
    if not _CAP_SENTENCE.search(sentence):
        return sentence
    kept, in_cap = [], False
    for clause in _CLAUSE.split(sentence):
        if _CAP_SENTENCE.search(clause):
            in_cap = True
        elif in_cap and re.match(r"\s*\d", clause):
            continue
        else:
            in_cap = False
            kept.append(clause)
    return " ".join(kept)


def _clip(text: str, n: int = 110) -> str:
    text = re.sub(r"\s+", " ", text).strip().rstrip(" :,;.")
    if len(text) <= n:
        return text
    cut = text[:n]
    return cut[:cut.rfind(" ")].rstrip(" ,;:") + "..." if " " in cut else cut + "..."


def pasted_unchanged(reply: Any, message: Any) -> Optional[str]:
    """The item when the door opened a pasted script as it came while the member's words before it asked for a
    change, else None."""
    try:
        from api.services import code_paste
        if not isinstance(reply, str) or not isinstance(message, str):
            return None
        if not reply.strip().startswith(code_paste.PINE_PASTE_REPLY[:48]):
            return None
        m = _CODE_START.search(message)
        head = message[:m.start()] if m else ""
        if not head.strip() or _JUST_IMPORT.match(head) or not _CHANGE_ASKED.search(head):
            return None
        head = re.sub(r"(?<=[.!?])\s+", "; ", head.strip()).replace("?;", ";").replace(".;", ";")   # one sentence in the quote
        first = head[:1].lower() + head[1:] if head[:1].isupper() and not head[1:2].isupper() else head
        return f"the change you asked for (\"{_clip(first)}\"): this is your script exactly as you pasted it"
    except Exception:                                  # noqa: BLE001
        return None


def _numbers(text: str) -> List[float]:
    clean = re.sub(r"\b\d{1,2}:\d{2}\b|\b(?:19|20)\d{2}\b", " ", text or "")
    return [float(x) for x in re.findall(r"(?<![\w.$])(\d+(?:\.\d+)?)(?![\w])", clean)]


def picture_numbers(reply: Any, message: Any, lane: Optional[str], built: Any, working: Any = None) -> Optional[str]:
    """The item when a picture turn's reply states numbers the build uses (not the member's own) as plain facts,
    with no word that they were read or assumed from the picture, else None."""
    try:
        if not isinstance(reply, str) or not reply.strip() or lane is None:
            return None
        from api.services import door_check, reply_claims, reply_voice
        mine = [s for s in reply_voice.sentences(reply) if not reply_claims.DOOR_LINE.search(s.strip())]
        if keeps_true_on():
            own = " ".join(mine)
            counted = " ".join(_without_caps(s) for s in mine)
        else:                                          # as it was: a cap sentence is not read at all
            own = counted = " ".join(s for s in mine if not _CAP_SENTENCE.search(s))
        if _PICTURE_SAID.search(own):
            return None
        art = door_check.artifact_of(lane, built, working)
        used = set(art.numbers) | set(art.editable)
        asked = set(_numbers(str(message or "")))
        said = [n for n in dict.fromkeys(_numbers(counted)) if n in used and n not in asked and n not in _TRIVIAL]
        if not said:
            return None
        words = ", ".join(f"{n:g}" for n in said[:5])
        tail = (" (each can be changed in Create Indicator, in this indicator's settings)" if lane == "formula"
                else " (each can be changed in the settings)" if art.editable else "")
        noun = "the number" if len(said[:5]) == 1 else "the numbers"
        one = noun == "the number"
        return (f"{noun} {words} {'is' if one else 'are'} read from your picture, or assumed where it does not show "
                f"{'it' if one else 'them'}: check against it{tail}")
    except Exception:                                  # noqa: BLE001
        return None


def with_disclosures(said: Any, items: List[str], cap: int = 10_000) -> Any:
    """``said`` with one "Not included / approximated:" line for ``items`` (each said once), before its closing offer."""
    if not isinstance(said, str) or not items:
        return said
    from api.services import reply_voice
    fresh = [i for i in dict.fromkeys(items) if i and i not in said]
    if not fresh:
        return said
    return reply_voice.with_line(said, LINE.format(items="; ".join(fresh)), cap)


def items_for(result: Mapping[str, Any], message: Any, *, lane: Optional[str], built: Any, working: Any = None,
              picture: bool = False) -> List[str]:
    """Every disclosure item the turn needs (see the module)."""
    reply = result.get("reply") if isinstance(result, Mapping) else None
    items = []
    pasted = pasted_unchanged(reply, message)
    if pasted:
        items.append(pasted)
    if picture:
        read = picture_numbers(reply, message, lane, built, working)
        if read:
            items.append(read)
    return items
