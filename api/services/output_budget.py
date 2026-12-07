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

#: ⭐⭐ (2026-12-07 diag 262168a) a HARD target: successful heavy calls still ran 4-6k output tokens at 3k, so the
#: target is about half of what a call reaches inside its 60 s bound (~5k)
TARGET_OUTPUT_TOKENS = 2500
#: a script being EDITED is rewritten whole: past this many characters the rewrite alone is a heavy output
LONG_SCRIPT_CHARS = 3500
#: a request this long describes many parts
LONG_ASK_CHARS = 420
#: this many distinct things asked for ("and", commas, "plus", "also", list items) make a multi-output ask
MANY_PARTS = 3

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
    "whole): a HARD limit of about {tokens} output tokens for the WHOLE answer, planning included. Plan in a few "
    "lines. Write compact code: NO comments, NO blank lines, no banners or section dividers, short variable names, one "
    "helper reused rather than repeated, no unused inputs. Never restate the request, the inputs or the settings, and "
    "never repeat the code in the reply; the reply is at most two plain sentences. Build the CORE only (the main logic "
    "and its main output, working and complete); in the reply name the parts not built yet and offer to add them next "
    "turn. Never answer with nothing.")


#: running state a formula cannot hold: stages, a state machine, a simulation, a counter of bars, trades
_STATE_WORDS = re.compile(
    r"\bstate\s*machine\b|\b(?:multi|several|\d+|two|three|four|five)[- ]?(?:stage|phase|state)s?\b|\bstages?\s+\d\b|"
    r"\bsimulat\w*|\bmonte\s*carlo\b|\bequity\s+curve\b|\bpaper\s+trad\w*|\bpairs?\s+trad\w*|"
    r"\bcount\s+(?:how\s+many|the\s+number\s+of)\s+bars\b|\bbars?\s+(?:each|every)\s+(?:stage|state|phase)\b|"
    r"\b(?:enter|entry)\b.*\bexit\b", re.I | re.S)


# ⭐⭐ (2026-12-07 diag 262168a) THE HEAVY READER IS STRUCTURAL. Six of nine class-A turns were not flagged by the word
# lists: none named a state machine or a simulation, each had 1-3 parts, and each needed a structure that makes a long
# program. Read off the SHAPE of what is asked, never a topic:
#: (1) a SET of drawing objects (boxes, lines, polylines, labels kept per event, a path through points), not one plot
_DRAWING_SET = re.compile(
    r"\b(?:boxes|rectangles|polylines?|zones)\b|\b(?:box|line|label|polyline)\.new\b|\barrays?\b"
    r"|\b(?:lines?|labels?|levels?|markers?|boxes|rays?)\s+(?:for|at|on|from|through)\s+(?:each|every|all|the\s+last)\b"
    r"|\b(?:connect\w*|join\w*|through)\b.{0,40}\b(?:points|pivots|swings|highs|lows|peaks|troughs)\b"
    r"|\b(?:path|zig\s*-?zag)\b", re.I | re.S)
#: (2) GROUP-BY or per-session / per-period accumulation
_GROUP_ACCUM = re.compile(
    r"\bgroup\w*\b|\b(?:per|each|every|by)\s+(?:trading\s+)?(?:sessions?|weekdays?|months?|quarters?|years?|cycles?|"
    r"(?:day|week)\s+of\s+the\s+(?:week|month|year))\b|\b(?:asia|asian|london|new\s+york|ny|tokyo|sydney|frankfurt)\b.{0,60}"
    r"\bsessions?\b|\bsessions?\b.{0,30}\b(?:boxes|ranges)\b|\b(?:across|over)\s+(?:all\s+)?(?:the\s+)?(?:past\s+)?"
    r"(?:\d+\s+)?(?:years|cycles|sessions)\b|\bseasonal\w*\b|\b(?:presidential|election|decennial)\s+cycle\b"
    r"|\baverage(?:d)?\s+(?:year|path|cycle|seasonal)\b", re.I | re.S)
#: (3) memory of a PRIOR event or extreme (a previous swing, the all-time high and the value at it)
_PRIOR_EVENT = re.compile(
    r"\b(?:previous|prior|last|most\s+recent|preceding)\s+(?:swing|pivot|peak|trough|signal|cross\w*|event|breakout|"
    r"breakdown|top|bottom|extreme|higher\s+low|lower\s+high)s?\b|\b(?:all[-\s]time|record|lifetime)\s+(?:highs?|lows?)\b"
    r"|\b(?:highest|lowest)\b.{0,30}\bever\b|\bremember\w*\b|\b(?:at|on)\s+(?:that|the\s+time\s+of\s+the)\s+"
    r"(?:high|low|bar|peak|trough)\b", re.I | re.S)
#: (4) a "last N points" set (more than one remembered point, not a lookback of N bars)
_LAST_N = re.compile(
    r"\b(?:last|past|previous|recent|latest)\s+(?:\d+|two|three|four|five|six|seven|eight|nine|ten|n)\s+(?:swing\s+|pivot\s+)?"
    r"(?:points|swings|pivots|highs|lows|signals|cross(?:es|overs|unders)|peaks|troughs|touches|events|gaps|setups)\b",
    re.I)
_STRUCTURES = (("drawing_set", _DRAWING_SET), ("group_accum", _GROUP_ACCUM), ("prior_event", _PRIOR_EVENT),
               ("last_n", _LAST_N))


def structures(message: Any) -> list:
    """The structural features the ask needs (`_STRUCTURES` names), in that order. Never raises ([])."""
    try:
        text = str(message or "")
        return [name for name, rx in _STRUCTURES if rx.search(text)]
    except Exception:                              # noqa: BLE001
        return []


def _failure_texts() -> list:
    try:
        from api.services import definition_conversation as dconv
        gates = set(dconv.OUT_OF_TIME_GATES) | {"internal:error"}
        return [str(dconv.REFUSALS.get(g) or "")[:48].lower() for g in gates if dconv.REFUSALS.get(g)]
    except Exception:                              # noqa: BLE001
        return []


def follows_an_empty_build(turns: Any, prior: Optional[Mapping[str, Any]] = None, view_outputs: int = 0) -> bool:
    """(5) A follow-up on a build a FAILED turn left empty: nothing is on the bench or carried, and the last assistant
    turn is the door's own failure (a timeout, a call not reached, an internal error). Its words are then a whole build
    in follow-up words. Never raises (False)."""
    try:
        if prior or view_outputs or not isinstance(turns, (list, tuple)):
            return False
        rows = [t for t in turns if isinstance(t, Mapping) and t.get("role") in ("member", "assistant")]
        last = next((t for t in reversed(rows) if t.get("role") == "assistant"), None)
        if last is None or not any(t.get("role") == "member" for t in rows):
            return False
        said = str(last.get("text") or "").lower()
        return any(f and f in said for f in _failure_texts())
    except Exception:                              # noqa: BLE001
        return False


def needs_state(message: Any) -> bool:
    """Does the ask need running state the formula language cannot hold (the state words, or a structure that keeps
    objects or values across bars: a drawing set, a per-session accumulation, a remembered prior event, a last-N set)?
    Never raises (False)."""
    try:
        return bool(_STATE_WORDS.search(str(message or ""))) or bool(structures(message))
    except Exception:                              # noqa: BLE001
        return False


def parts_asked(message: Any) -> int:
    """How many things the request asks for, counted off its separators (at least 1)."""
    text = str(message or "")
    return 1 + len(_PART_SPLIT.findall(text)) if text.strip() else 0


def is_heavy(message: Any, prior: Optional[Mapping[str, Any]] = None, view_outputs: int = 0,
             turns: Any = None, handoff: bool = False) -> bool:
    """Does this ask need a long answer: heavy words, a structural feature (`structures`), many parts, a long request,
    an edit of a long script, new outputs on a definition that already holds several, a follow-up on a build a failed
    turn left empty, or a formula-to-script hand-off (⭐⭐ 2026-12-07 diag 262168a: the formula lane gave up on it, so
    the script call is heavy whatever its words)? Never raises (False)."""
    try:
        text = str(message or "")
        if not text.strip():
            return False
        if handoff or follows_an_empty_build(turns, prior, view_outputs) or structures(text):
            return True
        if _HEAVY_WORDS.search(text) or len(text) >= LONG_ASK_CHARS or parts_asked(text) >= MANY_PARTS:
            return True
        if isinstance(prior, Mapping) and len(str(prior.get("source") or "")) >= LONG_SCRIPT_CHARS:
            return True
        return view_outputs >= 3 and parts_asked(text) >= 2
    except Exception:                              # noqa: BLE001 -- no budget, as before
        return False


def budget_note() -> str:
    return BUDGET_NOTE.format(tokens=f"{TARGET_OUTPUT_TOKENS:,}")


def budget_text(message: Any, prior: Optional[Mapping[str, Any]] = None, view_outputs: int = 0,
                turns: Any = None, handoff: bool = False) -> str:
    """The note appended to a heavy ask's per-turn message ("" for any other ask)."""
    return ("\n\n" + budget_note()) if is_heavy(message, prior, view_outputs, turns, handoff) else ""
