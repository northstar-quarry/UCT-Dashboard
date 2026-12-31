"""(2026-12-26, challenge-X044) A PART THE REPLY ALREADY SAYS IS LEFT OUT IS NOT SAID AGAIN BY "Not included:".

`script_conversation.with_not_built` appends the writer's `not_built` list as UCT's "Not included: ..." line. When the
writer's own reply already says the same thing (that a whole-market scan is not something an indicator does), the
member read it twice, in a row, in the dock. An item is now left off the line when one clause of the reply that DENIES something (a
not / no / never / cannot / without / left out clause) holds at least ``SAID_SHARE`` of the item's content words.

Why a clause and not the sentence, and why 0.7 (offline replay over every stored JavaScript reply of the rig run, 1,565
"Not included" items): measured on whole sentences, a sentence describing what IS built shares words with what is not
(a sentence naming how a level is coloured, against an item naming that level drawn as a line), and 0.7 skipped
items the reply never said. Measured inside the denying clause, every item at 0.7 or more (74) was read as said
already, and the 0.5 band still held items the reply did not say. Words are compared by a light stem (a plural, -ing or
-ed ending off, "scanning" is "scan", "stocks" is "stock") so an item and a clause that say one thing in two tenses
meet; an item of fewer than two content words is never judged.

UCT's own lines (`reply_claims.DOOR_LINE`) and the closing question are not read. Kill switch:
``DOOR_NOT_BUILT_SAID_ONCE=off`` (every item said, as before). ⛔ NEVER RAISES (the items as given).
"""
from __future__ import annotations

import os
import re
from typing import Any, List

ENV = "DOOR_NOT_BUILT_SAID_ONCE"
#: the share of an item's content words one denying clause of the reply must hold for the item to count as said
SAID_SHARE = 0.7

#: words that carry no part of what was left out
_FILLER = frozenset({
    "this", "that", "with", "from", "only", "what", "when", "each", "every", "which", "their", "there", "these",
    "those", "your", "into", "than", "then", "they", "them", "have", "will", "would", "could", "does", "were", "been",
    "also", "because", "chart", "indicator", "script", "entire", "whole", "matching", "qualify", "qualifies", "ones",
    "here", "picture", "drawn", "shown", "included", "build"})
#: a clause that denies: what it names is not in the build
_DENIES = re.compile(r"\b(?:not|cannot|no|never|without|none|left\s+out)\b|n't\b", re.I)
#: where a clause ends
_CLAUSE = re.compile(r"[;:,\u2014(]\s*|\s+(?:so|because|since|but|while|instead|rather)\s+", re.I)


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def _stem(word: str) -> str:
    w = re.sub(r"(?:ing|ed|es|s)$", "", word) if len(word) > 4 else word
    return w[:-1] if len(w) > 3 and w[-1] == w[-2] and w[-1] not in "aeiouls" else w


def _content(text: str) -> set:
    return {_stem(w) for w in re.findall(r"[a-z]{4,}", text.lower()) if w not in _FILLER}


def _denying_clauses(said: str) -> List[set]:
    from api.services import reply_claims, reply_voice   # noqa: PLC0415 -- they import half the door
    out: List[set] = []
    for sentence in reply_voice.sentences(said):
        s = sentence.strip()
        if not s or s.endswith("?") or reply_claims.DOOR_LINE.search(s):
            continue
        out.extend(_content(c) for c in _CLAUSE.split(s) if c and _DENIES.search(c))
    return out


#: small words of three letters, which say nothing of what was left out
_SMALL = frozenset({"and", "the", "for", "per", "any", "uct", "you", "not", "are", "its", "was", "has", "but", "all"})


def _said_words(text: str) -> set:
    return {_stem(w) for w in re.findall(r"[a-z]{3,}", text.lower()) if w not in _FILLER and w not in _SMALL}


def _own_list(said: str) -> set:
    """(2026-12-30, an order book ask: "Not included: the real bid, ask and order book pressure. UCT holds no quotes or
    Level 2 depth. Not included: order book pressure: ...; the real bid, ask and quoted spread: ...") the words of a "Not
    included:" sentence the WRITER put in its own reply, and of the sentence after it, which says why. It opens as UCT's
    line does, so `_denying_clauses` passes it by."""
    from api.services import reply_voice                 # noqa: PLC0415
    parts = [s.strip() for s in reply_voice.sentences(said)]
    out: set = set()
    for i, s in enumerate(parts):
        if s.lower().startswith("not included:"):
            out |= _said_words(s) | (_said_words(parts[i + 1]) if i + 1 < len(parts) and not parts[i + 1].endswith("?") else set())
    return out


def estimate_said(item: Any, said: Any) -> bool:
    """Does the reply's own text, which calls something an estimate, already hold what this item of the "Estimates, not
    read values" line says (`SAID_SHARE` of its words)? False when off, or for anything it cannot read."""
    try:
        if not on() or not isinstance(item, str) or not isinstance(said, str) or not re.search(r"\bestimat", said, re.I):
            return False
        # (2026-12-30: "Rows are estimates: each bar's volume is spread over its range. Estimates, not read values: Each price
        # row's volume is an estimate: each bar's volume spread over ...") the word itself is no part of WHAT is estimated,
        # nor is the aside that says what it stands in for
        words = {w for w in _said_words(re.split(r",?\s+(?:standing in|in place of|instead of)\b", item)[0]) if not w.startswith("estimat")}
        return len(words) >= 2 and len(words & _said_words(said)) >= SAID_SHARE * len(words)
    except Exception:                                   # noqa: BLE001
        return False


def already_said(item: Any, said: Any) -> bool:
    """Does one denying clause of ``said`` hold at least `SAID_SHARE` of ``item``'s content words (its part before a
    colon: the why after it is not what was left out)? False when off, or for anything it cannot read."""
    try:
        if not on() or not isinstance(item, str) or not isinstance(said, str):
            return False
        listed, own = _said_words(item.split(": ")[0]), _own_list(said)
        if listed and len(listed & own) >= SAID_SHARE * len(listed):
            return True
        words = _content(item.split(": ")[0])
        if len(words) < 2:
            return False
        return any(len(words & clause) >= SAID_SHARE * len(words) for clause in _denying_clauses(said))
    except Exception:                                   # noqa: BLE001
        return False


def unsaid(items: List[str], said: Any) -> List[str]:
    """``items`` without each one ``said`` already says (`already_said`), in their order. Never raises."""
    try:
        return [it for it in items if not already_said(it, said)]
    except Exception:                                   # noqa: BLE001
        return list(items)
