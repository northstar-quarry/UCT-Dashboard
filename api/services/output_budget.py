"""⭐⭐ (2026-12-06 diag fc76b4b class A) THE OUTPUT BUDGET OF A HEAVY ASK.

Every class-A turn was a generation-heavy ask (a state machine, a simulation, a multi-output edit, an edit of a long
script) whose one model call ran out its 60 s bound and returned NOTHING. Healthy calls already reach ~5k output tokens
(thinking included) in 58-60 s, and the grader found the failures intermittent: output length sits at the edge of the
bound and variance pushes some calls over. So a heavy ask is given a budget of about 60% of the bound (~3k output
tokens, `TARGET_OUTPUT_TOKENS`), told in the per-turn message (never the cached system prompt):

  * compact code: no comments or banners, short names, a helper reused rather than repeated;
  * a short reply that never repeats the code or restates the settings;
  * brief planning (thinking counts against the same clock);
  * CORE FIRST: when the whole ask cannot fit, build the core in this answer and say plainly in the reply what is left,
    offering to add it next turn. Never an empty answer.

Deterministic: `is_heavy` reads the request words and the size of the script being edited. Never raises.
"""
from __future__ import annotations

import re
from typing import Any, Mapping, Optional

#: ~60% of what a call reaches inside the 60 s bound (~5k output tokens)
TARGET_OUTPUT_TOKENS = 3000
#: a script being EDITED is rewritten whole: past this many characters the rewrite alone is a heavy output
LONG_SCRIPT_CHARS = 3500
#: a request this long describes many parts
LONG_ASK_CHARS = 420
#: this many distinct things asked for ("and", commas, "plus", "also", list items) make a multi-output ask
MANY_PARTS = 4

_HEAVY_WORDS = re.compile(
    r"\bstate\s*machine\b|\bstates?\b.*\b(?:transition|stage|phase)s?\b|\b(?:multi|several|\d+)[- ]?(?:stage|phase|"
    r"state|step)s?\b|\bsimulat\w*|\bmonte\s*carlo\b|\bbacktest\w*|\bequity\s+curve\b|\bpaper\s+trad\w*|"
    r"\b(?:lower|higher|intraday)\s+time\s*frames?\b|\bltf\b|\bvolume\s+profile\b|\bgroup(?:ed)?\s+by\b|"
    r"\baggregat\w*|\bbucket\w*|\bhistogram\s+of\b|\btable\b.*\b(?:rows?|columns?|stats?|statistics)\b|"
    r"\bstatistics\b|\bwin\s*rate\b|\bcounter\b|\bcount\s+(?:how\s+many|the\s+number)\b|\btwo[- ]symbol\b|"
    r"\bpairs?\s+trad\w*|\bdeveloping\b|\bregime\w*\b|\bscor(?:e|ing)\s+system\b|\bchecklist\b", re.I | re.S)
_PART_SPLIT = re.compile(r",|;|\band\b|\bplus\b|\balso\b|\bthen\b|^\s*(?:[-*•]|\d+[.)])\s", re.I | re.M)

BUDGET_NOTE = (
    "OUTPUT BUDGET (this ask is large; the answer must arrive inside the time limit, and a late answer is lost "
    "whole): keep the WHOLE answer under about {tokens} output tokens, planning included. Plan briefly. Write compact "
    "code: no comments, no banners or section dividers, short variable names, one helper reused rather than repeated, "
    "no unused inputs. Keep the reply to at most three plain sentences: never repeat the code or list every setting in "
    "it. If everything asked cannot fit that budget, build the CORE now (the main logic and its main output, working "
    "and complete), and in the reply say plainly which parts are not built yet and offer to add them next turn. Never "
    "answer with nothing.")


#: running state a formula cannot hold: stages, a state machine, a simulation, a counter of bars, trades
_STATE_WORDS = re.compile(
    r"\bstate\s*machine\b|\b(?:multi|several|\d+|two|three|four|five)[- ]?(?:stage|phase|state)s?\b|\bstages?\s+\d\b|"
    r"\bsimulat\w*|\bmonte\s*carlo\b|\bequity\s+curve\b|\bpaper\s+trad\w*|\bpairs?\s+trad\w*|"
    r"\bcount\s+(?:how\s+many|the\s+number\s+of)\s+bars\b|\bbars?\s+(?:each|every)\s+(?:stage|state|phase)\b|"
    r"\b(?:enter|entry)\b.*\bexit\b", re.I | re.S)


def needs_state(message: Any) -> bool:
    """Does the ask need running state the formula language cannot hold? Never raises (False)."""
    try:
        return bool(_STATE_WORDS.search(str(message or "")))
    except Exception:                              # noqa: BLE001
        return False


def parts_asked(message: Any) -> int:
    """How many things the request asks for, counted off its separators (at least 1)."""
    text = str(message or "")
    return 1 + len(_PART_SPLIT.findall(text)) if text.strip() else 0


def is_heavy(message: Any, prior: Optional[Mapping[str, Any]] = None, view_outputs: int = 0) -> bool:
    """Does this ask need a long answer: heavy words, many parts, a long request, an edit of a long script, or new
    outputs on a definition that already holds several? Never raises (False)."""
    try:
        text = str(message or "")
        if not text.strip():
            return False
        if _HEAVY_WORDS.search(text) or len(text) >= LONG_ASK_CHARS or parts_asked(text) >= MANY_PARTS:
            return True
        if isinstance(prior, Mapping) and len(str(prior.get("source") or "")) >= LONG_SCRIPT_CHARS:
            return True
        return view_outputs >= 3 and parts_asked(text) >= 2
    except Exception:                              # noqa: BLE001 -- no budget, as before
        return False


def budget_note() -> str:
    return BUDGET_NOTE.format(tokens=f"{TARGET_OUTPUT_TOKENS:,}")


def budget_text(message: Any, prior: Optional[Mapping[str, Any]] = None, view_outputs: int = 0) -> str:
    """The note appended to a heavy ask's per-turn message ("" for any other ask)."""
    return ("\n\n" + budget_note()) if is_heavy(message, prior, view_outputs) else ""
