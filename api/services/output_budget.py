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
#: ⭐⭐ (2026-12-07 diag 614fe0d) THE BUDGET IS SIZED TO THE CALL'S OWN CLOCK. After an earlier call in the same turn the
#: bound left for this one was 53-58 s, not 60 s, and the budget aimed at 60 s was too long for it. Now the target is
#: what the call can write in the time it actually has: seconds left x `TOKENS_PER_S` x `BUDGET_SHARE`, capped at
#: `TARGET_OUTPUT_TOKENS` and never under `MIN_OUTPUT_TOKENS`.
#: a model call's own read bound (the client's 60 s minute)
MODEL_CALL_S = 60.0
#: output tokens per second a call writes, the slow end of what was measured on the door (p10 ~76/s over 2,169 calls)
TOKENS_PER_S = 70.0
#: the share of the call's time the answer is aimed at
BUDGET_SHARE = 0.6
#: below this a budget says nothing useful: the core of any build
MIN_OUTPUT_TOKENS = 600
#: a script being EDITED is rewritten whole: past this many characters the rewrite alone is a heavy output
LONG_SCRIPT_CHARS = 3500
#: ⭐⭐ (2026-12-07 diag 614fe0d) A CARRIED SCRIPT THAT ALREADY MANAGES DRAWING ARRAYS: any edit of it is heavy, whatever
#: its length or the parts asked. A 2,537-character script keeping arrays of boxes, edited to add a line extended until
#: a later event, ran out its 60 s with no answer: the edit needs per-bar state and object management on top of the
#: object bookkeeping the script already carries, and the whole script is written back.
_CARRIED_DRAWING_ARRAYS = re.compile(
    r"\barray\s*\.\s*new\s*<\s*(?:box|line|label|polyline|linefill)\s*>|\barray\s*<\s*(?:box|line|label|polyline|linefill)\s*>"
    r"|\b(?:box|line|label|polyline|linefill)\.all\b|\barray\.new_(?:box|line|label)\b"
    r"|\b(?:boxes|lines|labels|zones|rays)\s*(?:\.push\b|=\s*\[\s*\])", re.I)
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
    "never repeat the code in the reply. The reply is REQUIRED and is one to three plain sentences: state the key rule "
    "the script follows (when it marks, fills, allocates or resets) and any ambiguity in the ask you resolved, and how. "
    "Build the CORE only (the main logic and its main output, working and complete); in the reply name the parts not "
    "built yet and offer to add them next turn. Never answer with nothing, and never with an empty reply.")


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


# ⭐⭐ (2026-12-09 frontier run, 509 own ideas) NAMED STATES AND A REMEMBERED EVENT ARE RUNNING STATE TOO. Nine of 26
# graded failures were built on the formula lane, which cannot hold ordered transitions or an event kept until
# something happens: "a pullback state: Trending, Pulling back, Reset, Resumed" jumped straight from Pulling back to
# Resumed, "Oversold when ..., Bounce when ..., Exit when ..." became three unrelated conditions, "the last downside gap
# that never filled ... until it fills" kept only the newest gap. None named a "state machine". Read off the SHAPE:
#: (1) states the member NAMES ("<x> state: A, B, C", "with states", "then switch to <State>", or a run of "<when>" rules
#: after the word state / stage / phase)
_ORDERED_STATES = re.compile(
    r"\bstates?\s*(?::|\()"
    r"|\bwith\s+(?:the\s+)?(?:\w+\s+){0,2}states\b"
    r"|\b(?:switch(?:es)?|moves?|go(?:es)?|transitions?|flips?)\s+(?:back\s+)?to\s+(?:a\s+|the\s+)?[\"'A-Z]"
    r"|\b(?:states?|stages?|phases?)\b[^.;!?\n]{0,40}\b(?:when|after|once)\b[^.;!?\n]{0,120},[^.;!?\n]{0,120}"
    r"\b(?:when|after|once)\b")
#: (2) an event KEPT until something ends it ("until it fills", "never filled", "expire after", "since the run began",
#: "after a breakout, track whether ...")
_REMEMBERED_UNTIL = re.compile(
    r"\buntil\s+(?:it|they|the\s+\w+(?:\s+\w+)?)\s+(?:is\s+|gets?\s+|are\s+)?(?:fill\w*|broken|breaks?|hit|"
    r"touch\w*|expires?|closes?\s+(?:below|above)|reclaim\w*)\b"
    r"|\b(?:never|not\s+yet|un)[- ]?filled\b|\bexpire[sd]?\b"
    r"|\bsince\s+the\s+(?:run|move|rally|breakout|signal|base|advance|trend)\s+(?:began|started|start)\b"
    r"|\btrack\s+whether\b|\bafter\s+(?:a|the|each)\s+[^.;!?\n]{3,60}?,\s*(?:track|watch|mark|flag|count)\b"
    # the last N EVENTS kept as a set ("the last 5 breakout prices", "a running list of"), never the last N bars
    r"|\brunning\s+list\b|\blist\s+of\s+the\s+last\b"
    r"|\blast\s+(?:\d+|two|three|four|five|six|seven|eight|nine|ten)\s+(?:\w+\s+){0,1}(?:breakouts?|signals?|"
    r"pivots?|events?|gaps?|crosses|crossovers?|swing\s+(?:highs?|lows?)|earnings|reports?|trades?|entries|"
    r"touches|retests?|setups?)\b",
    re.I)


def needs_state(message: Any) -> bool:
    """Does the ask need running state the formula language cannot hold (the state words, or a structure that keeps
    objects or values across bars: a drawing set, a per-session accumulation, a remembered prior event, a last-N set)?
    Never raises (False)."""
    try:
        text = str(message or "")
        return (bool(_STATE_WORDS.search(text)) or bool(_ORDERED_STATES.search(text))
                or bool(_REMEMBERED_UNTIL.search(text)) or bool(structures(message)))
    except Exception:                              # noqa: BLE001
        return False


def parts_asked(message: Any) -> int:
    """How many things the request asks for, counted off its separators (at least 1)."""
    text = str(message or "")
    return 1 + len(_PART_SPLIT.findall(text)) if text.strip() else 0


#: ⭐⭐ (2026-12-07 speed4) A MANY-PART RULE ASK IS THE SCRIPT LANE'S FIRST. "RSI 14, the MACD histogram and stochastic
#: %K in one pane, shade the background green when all three are bullish and red when all three are bearish, and mark
#: the first bar of each agreement" names nothing stateful, so it went to the formula lane, whose call wrote 4.7-5.6k
#: output tokens against a 2.5k budget, took 47-55 s and once ran out its 60 s with nothing built. Read off the SHAPE:
#: this many parts AND a rule (a when / if / until / first condition). A plain list of plots ("the 10, 20, 50, 100 and
#: 200 SMA") has no rule and stays on the formula lane.
HEAVY_FORMULA_PARTS = 5
#: "plot nothing when there is none" says what an EMPTY bar shows, never a rule (the look-back count ask in
#: `test_door_a_disclosed_stand_in_is_not_a_build` was sent to the script lane by its `when`).
_NULL_CLAUSE = re.compile(r"\b(?:plot|show|draw|display|return|leave)\s+(?:nothing|na|blank|empty|it\s+blank)\s+"
                          r"(?:when|whenever|if|while|until|unless)\b[^,.;!?\n]*", re.I)
_RULE_WORDS = re.compile(r"\b(?:when|whenever|if|until|while|unless|first|each\s+time|every\s+time)\b", re.I)


def many_part_rule_ask(message: Any) -> bool:
    """A many-part ask with a rule (`HEAVY_FORMULA_PARTS` parts and a `_RULE_WORDS` condition). Never raises (False)."""
    try:
        text = str(message or "")
        return parts_asked(text) >= HEAVY_FORMULA_PARTS and bool(_RULE_WORDS.search(_NULL_CLAUSE.sub(" ", text)))
    except Exception:                              # noqa: BLE001
        return False


#: ⭐⭐ (2026-12-07 speed4) A HEAVY CALL THAT RAN OUT ITS TIME IS FOLLOWED BY ONE CORE-ONLY CALL, NEVER BY NOTHING. The
#: formula call on a many-part ask timed out at 62.8 s and the member read "could not be reached" with ~27 s of the turn
#: left. When at least `CORE_RETRY_MIN_S` of a call fit, the script lane is asked for the FIRST parts only, in a budget
#: sized to that time, and the reply names the rest and offers it.
CORE_RETRY_MIN_S = 15.0
CORE_ONLY_NOTE = (
    "CORE ONLY (the first attempt at this ask ran out of time, and this is the last call this turn): build ONLY the "
    "first one or two parts of the ask, the main logic and its main output, working and complete, in the fewest lines. "
    "Do not attempt the remaining parts. The reply is REQUIRED: say plainly which parts are built, and name each part "
    "not built yet, offering to add them next turn.")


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
        # ⭐⭐ (2026-12-07 speed5, diag a8476a4 A#2) an ask routed for RUNNING STATE is a state machine by construction:
        # a 2-part "needs_state" ask on the script lane got no budget and ran out its 63 s with nothing
        if handoff or follows_an_empty_build(turns, prior, view_outputs) or structures(text) or needs_state(text):
            return True
        if _HEAVY_WORDS.search(text) or len(text) >= LONG_ASK_CHARS or parts_asked(text) >= MANY_PARTS:
            return True
        if isinstance(prior, Mapping) and len(str(prior.get("source") or "")) >= LONG_SCRIPT_CHARS:
            return True
        if carries_drawing_arrays(prior):
            return True
        return view_outputs >= 3 and parts_asked(text) >= 2
    except Exception:                              # noqa: BLE001 -- no budget, as before
        return False


def carries_drawing_arrays(prior: Any) -> bool:
    """Is the script being edited one that already manages drawing arrays (`_CARRIED_DRAWING_ARRAYS`)? Never raises."""
    try:
        return isinstance(prior, Mapping) and bool(_CARRIED_DRAWING_ARRAYS.search(str(prior.get("source") or "")))
    except Exception:                              # noqa: BLE001
        return False


def call_seconds() -> float:
    """The seconds the NEXT model call has: its own bound, cut to what is left of the bounded turn less the door's
    margin (`definition_conversation._call_timeout`'s rule). `MODEL_CALL_S` outside a bounded turn. Never raises."""
    try:
        from api.services import definition_conversation as dconv
        left = dconv.turn_seconds_left()
        if left is None:
            return MODEL_CALL_S
        return max(0.0, min(MODEL_CALL_S, float(left) - dconv.TURN_MARGIN_S))
    except Exception:                              # noqa: BLE001
        return MODEL_CALL_S


def budget_tokens(seconds: Optional[float] = None) -> int:
    """The output budget for a call with `seconds` on its clock (`call_seconds()` when None), in whole hundreds."""
    s = call_seconds() if seconds is None else max(0.0, float(seconds))
    tokens = min(float(TARGET_OUTPUT_TOKENS), s * TOKENS_PER_S * BUDGET_SHARE)
    return int(max(MIN_OUTPUT_TOKENS, tokens) // 100 * 100)


def budget_note(seconds: Optional[float] = None) -> str:
    return BUDGET_NOTE.format(tokens=f"{budget_tokens(seconds):,}")


def budget_text(message: Any, prior: Optional[Mapping[str, Any]] = None, view_outputs: int = 0,
                turns: Any = None, handoff: bool = False, core_only: bool = False) -> str:
    """The note appended to a heavy ask's per-turn message ("" for any other ask). A core-only call after a heavy call
    ran out its time is always budgeted, and told to build the first parts only (`CORE_ONLY_NOTE`)."""
    if core_only:
        return "\n\n" + budget_note() + "\n\n" + CORE_ONLY_NOTE
    return ("\n\n" + budget_note()) if is_heavy(message, prior, view_outputs, turns, handoff) else ""


def core_retry_fits() -> bool:
    """Is there room in this bounded turn for a core-only call: `CORE_RETRY_MIN_S` after the door's margin? True outside
    a bounded turn (a test stub). Never raises (False)."""
    try:
        from api.services import definition_conversation as dconv
        rest = dconv.turn_seconds_left()
        return rest is None or float(rest) - dconv.TURN_MARGIN_S >= CORE_RETRY_MIN_S
    except Exception:                              # noqa: BLE001
        return False
