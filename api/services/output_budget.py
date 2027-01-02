"""⭐⭐ (2026-12-06 diag fc76b4b class A) THE OUTPUT BUDGET OF A HEAVY ASK.

Every class-A turn was a generation-heavy ask (a state machine, a simulation, a multi-output edit, an edit of a long
script) whose one model call ran out its 60 s bound and returned NOTHING. Healthy calls already reach ~5k output tokens
(thinking included) in 58-60 s, and the grader found the failures intermittent: output length sits at the edge of the
bound and variance pushes some calls over. So a heavy ask is given a budget of about 60% of the bound (~3k output
tokens, `TARGET_OUTPUT_TOKENS`), told in the per-turn message (never the cached system prompt):

  * compact code: no comments or banners, short names, a helper reused rather than repeated;
  * a short reply that never repeats the code or restates the settings;
  * brief planning (thinking counts against the same clock);
  * EVERY PART, CORE FIRST only when the whole ask cannot fit: then build the core in this answer and say plainly what is left,
    offering to add it next turn. Never an empty answer.

Deterministic: `is_heavy` reads the request words and the size of the script being edited. Never raises.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Mapping, Optional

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
    "helper reused rather than repeated, no unused inputs. Never restate the request or the settings the member gave, "
    "and never repeat the code in the reply. The reply is REQUIRED and is two to four plain sentences: what it draws "
    "and how to read it, the key rule the script follows (when it marks, fills, allocates or resets), any number you "
    "chose (said changeable in the settings) and any ambiguity in the ask you resolved, and how. "
    "Build EVERY part the member named, compactly: a table, a dashboard, a percentile, markers or a second line is a few "
    "lines and is never left for later. Only when the whole ask truly cannot fit, build the CORE first (the main logic and "
    "its main output, working and complete), list the parts not built yet in `not_built` and make the reply's ONE closing "
    "offer to add them next turn. Never answer with nothing, and never with an empty reply.")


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


#: the timeout's member sentence until 2026-12-09 ("That took too long on our side and nothing was changed. Try again.")
LEGACY_TIMEOUT_TEXT = "that took too long on our side"


def _failure_texts() -> list:
    try:
        from api.services import definition_conversation as dconv
        gates = set(dconv.OUT_OF_TIME_GATES) | {"internal:error"}
        # (2026-12-09, communication audit D10) and the timeout's sentence before it was put in the first person, which
        # a conversation open across that change still holds
        return ([str(dconv.REFUSALS.get(g) or "")[:48].lower() for g in gates if dconv.REFUSALS.get(g)]
                + [LEGACY_TIMEOUT_TEXT])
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


#: ⭐⭐ (2026-12-12, the 300 round: wild-005, 24 parts in one line) AN ASK TOO BIG FOR ONE TURN IS BUILT MAIN PART FIRST. The
#: formula call spent its 30 s box, the script call was still writing after 57 s, and the member got nothing. From this many
#: parts on, the turn starts with the JavaScript writer, which is told to build the parts that matter most and to name the
#: rest (`later`); the door says which are missing and offers them as one press (`next_parts`). (idea: #4478, plan D2)
BIG_ASK_PARTS = 9
BIG_ASK_BUILT_NOW = 7
LATER_MAX = 12
LATER_FIELD = {
    "type": "array", "maxItems": LATER_MAX, "items": {"type": "string", "maxLength": 80},
    "description": ("ONLY for an ask too big for one answer: the parts of it you CAN build but left for the next turn, each in "
                    "the few plain words the member used (\"OBV\", \"52 week high line\"). UCT names them under your reply and "
                    "offers them as one button. Never a part that cannot be built here (that is `not_built`). Empty or left out "
                    "when everything asked was built.")}
BIG_ASK_NOTE = (
    "THIS ASK NAMES ABOUT {parts} PARTS, more than one answer can hold in the time it has. Build AT MOST {now} of them: the ones that "
    "matter most to what the member is after and belong together in ONE pane, complete and working. Put EVERY other part in "
    "`later`, in the member's own short words: the next turn adds them. Decide quickly which; do not plan the later ones. Do not list the missing parts in the "
    "reply: UCT says them and offers them. Say in the reply what is drawn and how to read it.")
LATER_LINE = "Not added yet: {parts}."
NEXT_PARTS_LABEL = "Add the rest"
NEXT_PARTS_MESSAGE = "Add these to it, keeping everything it has now: {parts}."
NEXT_PARTS_MAX_CHARS = 600
#: ⭐⭐ (2026-12-12, the button test: "... and alerts on each") an ask that wanted alerts keeps wanting them for the parts the
#: press adds: twice of three the added gap, relative volume and lunch parts had none, and the reply did not say so
NEXT_PARTS_ALERTS = (" Give each added part its alert too, as first asked; any alert you cannot add goes in `not_built`, "
                     "by the part's name.")
_ASKS_ALERTS = re.compile(r"\balert(?:s|ed|ing)?\b|\bnotif(?:y|ication)", re.I)


def pasted_code(message: Any) -> bool:
    """⭐⭐ (2026-12-19) Is the message pasted CODE (`code_paste.kind_of`)? Its commas and semicolons are syntax, never the
    parts of an ask. Never raises (False)."""
    try:
        from api.services import code_paste
        return code_paste.kind_of(message) is not None
    except Exception:                              # noqa: BLE001
        return False


def big_ask(message: Any) -> bool:
    """Does this ask name more parts than one turn can build (`BIG_ASK_PARTS`)? Never raises (False).
    ⭐⭐ (2026-12-19, the owner's ATR% cloud) PASTED CODE IS NEVER A BIG ASK: its 140 separators read as 140 parts, the writer
    was told to "build AT MOST 7" and the port shipped without its six clouds, its labels and two settings, offered as "Add
    the rest"."""
    try:
        if pasted_code(message):
            return False
        return parts_asked(message) >= BIG_ASK_PARTS
    except Exception:                              # noqa: BLE001
        return False


def later_parts(answer: Any) -> List[str]:
    """The tool answer's ``later`` parts, cleaned: text only, one short line each, none twice. Never raises ([])."""
    out: List[str] = []
    try:
        given = answer.get("later") if isinstance(answer, Mapping) else None
        for part in given if isinstance(given, list) else []:
            text = re.sub(r"\s+", " ", part).strip(" .;,")[:80] if isinstance(part, str) else ""
            if text and text.lower() not in {o.lower() for o in out}:
                out.append(text)
    except Exception:                              # noqa: BLE001
        return []
    return out[:LATER_MAX]


#: words of an ask part that name nothing a build declares (articles, verbs of asking, chart words)
_PART_STOP = frozenset("""a an the and or plus also then with of for to on in at by from as its it this that these those my me
i want would like please add show plot draw mark make create give put display indicator chart pane line lines each every when
whenever if is are be over under above below than into one all some any new same own their them there here just only
tell know need wanna gimme let look see say think really actually maybe cool okay yeah thanks thank sure great""".split())
#: words of a part about how something LOOKS (a width, a colour, a style): never judged against the program's words
_STYLE_WORDS = re.compile(r"\b(?:thick\w*|thin\w*|bold\w*|wid(?:e|er|th)\w*|bigg?\w*|small\w*|larg\w*|dash\w*|dott\w*|solid|"
                          r"bright\w*|dark\w*|light\w*|faint\w*|transparen\w*|colou?r\w*|red|green|blue|orange|yellow|purple|"
                          r"grey|gray|white|black|teal|style\w*|font\w*|size\w*)\b", re.I)
#: ⭐⭐ (2026-12-16, capability J017: "Not added yet: strongest first" under a table the build does rank strongest first)
#: a part that says an ORDER is how the rows are arranged, never a thing the program names: never judged against its words
_ORDER_WORDS = re.compile(r"\b(?:strong|weak|high|low|larg|small|bigg|new|old|earl|lat|great|few)est\b.{0,30}\b(?:first|last|"
                          r"(?:at|on|to)\s+(?:the\s+)?(?:top|bottom))\b|\b(?:best|worst|most|least)\b.{0,30}\b(?:first|last)\b|"
                          r"\b(?:ascending|descending|sorted|in\s+(?:that\s+)?order|(?:top|bottom)\s+to\s+(?:top|bottom))\b", re.I)
#: ⭐⭐ (2027-01-01, two blind answers: two numbers called missing under the table that prints them, and
#: the member's own comparison listed as a part) a comparison, or a clause telling what the stock does or why it is
#: wanted, is no part of an indicator; a thing named by one letter is matched by that letter standing alone in the program
_NO_PART = re.compile(r"^(?:(?:and|then|but|so|or)\s+)*(?:(?:like|as\s+(?:if|though)|because|since|so\s+(?:that|i|we|it))\b|"
                      r"(?:it|they|he|she|price|the\s+(?:stock|price|chart))\s+\w+s\b|(?:goes|stops|starts|keeps|comes|gets|pops|shoots|drops|falls|rises|"
                      r"moves|runs|sits|holds|breaks)\b)", re.I)
_ONE_LETTER = re.compile(r"(?<![\w'’])[b-hj-zB-HJ-Z](?!\w)")
#: the parts a line names before it says how many more (the press carries every one). (2026-12-31) It was 6: a big ask
#: answered in part told its member "and 6 more", which is not what was left out
UNBUILT_MAX = 24


#: a piece that ends on one of these stops mid-clause (the separator after it was a word of the sentence, not a list)
_DANGLING_END = re.compile(r"\b(?:that|which|who|whose|where|the|a|an|of|to|with|for|from|by|at|in|on|into|than|when|if|"
                           r"is|are|was|be|as|each|every|both|either|between)$", re.I)


def _whole_pieces(text: str) -> List[str]:
    """The ask cut at `_PART_SPLIT`, never inside brackets: "(recent range against longer volatility, lower is tighter)"
    stays one piece with the words before it."""
    pieces, start, depth, last = [], 0, 0, 0
    for m in _PART_SPLIT.finditer(text):
        for ch in text[last:m.start()]:
            depth += (ch in "([") - (ch in ")]")
        last = m.start()
        if depth <= 0 and m.end() > m.start():
            pieces.append(text[start:m.start()])
            start = m.end()
    pieces.append(text[start:])
    return pieces


#: ⭐⭐ (2026-12-21, set N: N148 "Not added yet: weighted by volume" over `bar.ta.vwma`, N524 "both as percents" over a
#: table of `%` rows) how a PROGRAM spells a word a member writes out: a part with one of these in the code is built
_CODE_SPELLING = {"volume": ("vwma", "vwap", "obv"), "weighted": ("wma", "vwap"), "percent": ("%", "pct"),
                  "percentage": ("%", "pct")}


def _stated(reply: Any) -> str:
    """The reply's STATEMENTS, lower-cased: every sentence but a question (an offer, "Want the table added next?",
    says nothing is built)."""
    text = re.sub(r"\s+", " ", reply) if isinstance(reply, str) else ""
    return " ".join(s for s in re.split(r"(?<=[.?!])\s+", text) if not s.rstrip().endswith("?")).lower()


def _in_statements(word: str, stated: str) -> bool:
    """Is this word of a part in the reply's statements? A long word by its first five letters ("switchable" is said by
    "switched off"), a short one whole or in the plural ("bases" is not said by "based")."""
    if len(word) > 5:
        return re.search(r"\b" + re.escape(word[:5]), stated) is not None
    return re.search(r"\b" + re.escape(word.rstrip("s")) + r"(?:e?s)?\b", stated) is not None


#: ⭐⭐ (2027-01-02, every stored answer of eleven runs read, 501 turns: this guess was said five times and was wrong five times, over
#: builds that had the part: "no centered windows", "Wilder smoothing", "tell me") the guess by name is switched OFF. What a writer
#: lists itself is still said, and what it leaves out in silence is read by the reviewer (`door_review`), program against words.
BY_NAME_ENV = "DOOR_UNBUILT_BY_NAME"


def by_name_on() -> bool:
    return (os.environ.get(BY_NAME_ENV) or "off").strip().lower() in ("1", "on", "true", "yes")


def unbuilt_parts(asked: Any, source: Any, reply: Any = None) -> List[str]:
    """⭐⭐ (2026-12-13, failure study M9: wild-005 built 7 of ~22 parts and said nothing of the rest) THE PARTS OF A BIG ASK
    THE BUILD DOES NOT NAME AT ALL. Each part of the ask (its separators, `_PART_SPLIT`) whose every content word (four
    letters or more, not `_PART_STOP`) is absent from the program's source (its names, labels and comments included) is
    listed in the member's own words. Only for a big ask (`big_ask`), and only when the writer listed nothing itself.
    Read off the build's declaration, never guessed: a part named anywhere in the program is never listed. Never raises.
    ⭐⭐ (2026-12-21, set N N148 / N524 / N435 / N044 / N458: 15 replies that described a part and then said "Not added yet:"
    that same part) NOR IS A PART THE REPLY ITSELF STATES (``reply``: every word of the part is in one of its statements,
    so it is either described as built or already said to be left out), nor one the program spells its own way
    (`_CODE_SPELLING`). A part the reply only OFFERS in a question is still listed. Unsure is silent."""
    try:
        if not big_ask(asked) or not isinstance(source, str) or not source.strip():
            return []
        code = source.lower()
        stated = _stated(reply)
        out: List[str] = []
        cut = False                                # the piece before ended mid-clause: this one is its other half
        for piece in _whole_pieces(str(asked)):
            text = re.sub(r"\s+", " ", piece or "").strip(" .;,:-*•")
            # ⭐⭐ (2026-12-20, set N: "Not added yet: lower is tighter)." and "Not added yet: show a panel that.") a piece
            # cut out of the middle of a clause ("... a panel that | also gives QQQ's stage") or holding half a bracket is
            # not a part the member named: it is never listed, and neither is the half after it. Unsure is silent.
            half, cut = cut, bool(_DANGLING_END.search(text))
            if half or cut or text.count("(") != text.count(")") or text.count("[") != text.count("]"):
                continue
            if _NO_PART.match(text) or any(re.search(rf"(?<!\w){re.escape(t)}(?!\w)", source, re.I) for t in _ONE_LETTER.findall(text)):
                continue
            words = [w for w in re.findall(r"[a-z][a-z0-9%]{3,}", text.lower()) if w not in _PART_STOP]
            if not words or any(w in code or w.rstrip("s") in code for w in words):
                continue
            if any(sp in code for w in words for sp in _CODE_SPELLING.get(w.rstrip("s"), ())):
                continue
            if stated and all(_in_statements(w, stated) for w in words):
                continue
            # ⭐⭐ (2026-12-13, multi_part-D003: "L4 thicker" named missing over a script that draws L4 at width 3) a part
            # that asks for a LOOK, or names anything short the program also names (`L4`, `ATR`, `20`), cannot be read off
            # the program's words: it is never named. Unsure is silent.
            if _STYLE_WORDS.search(text) or _ORDER_WORDS.search(text) or any(re.search(rf"(?<![a-z0-9]){re.escape(t)}(?![a-z0-9])", code)
                                                for t in re.findall(r"[a-z0-9%]{2,}", text.lower()) if t not in _PART_STOP):
                continue
            if text and text.lower() not in {o.lower() for o in out}:
                out.append(text[:80])
        return out[:LATER_MAX]
    except Exception:                              # noqa: BLE001
        return []


def next_parts(result: Dict[str, Any], answer: Any, with_line: Any, asked: Any = "") -> Dict[str, Any]:
    """A script build with the parts it left for later said in one plain line and offered as ONE press (the dock's
    ``next_step`` button). Unchanged when it left none. ``with_line(reply, line)`` is the lane's own way to add UCT's line; ``asked`` the member's words (an ask
    for alerts carries into the press, `NEXT_PARTS_ALERTS`).
    ⭐⭐ (2026-12-13) A big ask whose writer listed nothing left out says the parts its program names nowhere
    (`unbuilt_parts`), on the same line and the same press."""
    parts = later_parts(answer)
    own = bool(parts)                              # the writer's own list, or the door's by name
    if not parts and by_name_on() and isinstance(answer, Mapping) and not answer.get("not_built"):
        from api.services import door_reply_facts      # noqa: PLC0415 -- (2026-12-22) the writer's own words count too
        parts = unbuilt_parts(asked, answer.get("source"), door_reply_facts.said_of_parts(result.get("reply"), answer))
        parts = door_reply_facts.named_parts_only(parts, asked)   # never a fragment of pasted code, nor half of a pair
    from api.services import door_deferred_parts       # noqa: PLC0415 -- (2026-12-22) never a part the build has
    parts = door_deferred_parts.mended(parts, answer, asked, own)
    if not parts:
        return result
    extra = len(parts) - UNBUILT_MAX
    shown = parts[:UNBUILT_MAX] + ([f"and {extra} more"] if extra > 0 else [])
    said = with_line(result.get("reply"), LATER_LINE.format(parts=", ".join(shown)))
    env = result.get("envelope")
    return {**result, "reply": said, **({"envelope": {**env, "reply": said}} if isinstance(env, Mapping) else {}),
            "next_step": {"label": NEXT_PARTS_LABEL, "message": _press(parts, asked)}}


def _press(parts: List[str], asked: Any) -> str:
    """The button's words: the parts, with the alerts the ask wanted, never cut through either (`NEXT_PARTS_MAX_CHARS`)."""
    tail = NEXT_PARTS_ALERTS if isinstance(asked, str) and _ASKS_ALERTS.search(asked) else ""
    return NEXT_PARTS_MESSAGE.format(parts=", ".join(parts))[:NEXT_PARTS_MAX_CHARS - len(tail)] + tail


def many_part_rule_ask(message: Any) -> bool:
    """A many-part ask with a rule (`HEAVY_FORMULA_PARTS` parts and a `_RULE_WORDS` condition). Never raises (False)."""
    try:
        text = str(message or "")
        return parts_asked(text) >= HEAVY_FORMULA_PARTS and bool(_RULE_WORDS.search(_NULL_CLAUSE.sub(" ", text)))
    except Exception:                              # noqa: BLE001
        return False


#: ⭐⭐ (2026-12-12, the owner's own ask: "a table that shows ATR, ..., Position sizing for 100K account with LOD stop, ..., next notable
#: support level") A TABLE WHOSE CELLS NEED THE PAST WALKED IS THE JAVASCRIPT LANE'S FIRST. A formula cell holds the latest value of
#: one expression. A row per past event or period, what happened after each event, a drawdown, a share count from a stop, the next
#: support price: each needs a walk over the history. Read over every recorded table ask (192 turns graded): what this reads as such a
#: table passed 10 of 88 times as a formula (31 turns ran past 90 s) and 27 of 29 times as a script; a table of latest values
#: passed 28 of 28 as a formula on the shipping model, and stays there.
_TABLE_WORD = re.compile(r"\b(?:tables?|dashboard|scorecard|grid|heat\s?map)\b|\bpanel\s+in\s+the\s+(?:(?:top|bottom|upper|lower)\b|corner)", re.I)
#: ⭐⭐ (live check LC02, "prior day high, prior day low, 10 EMA, 20 EMA, 50 SMA, and how far price is from each": cut at 30 s live, then
#: built in JavaScript, 49.6 s) a table of this many parts is written near or past the formula call's 30 s: at the live rate of about
#: 115 tokens a second the recorded answers took 27 to 47 s where they counted events or held this many parts, 11 to 23 s otherwise
MANY_CELLS = 7
_COUNT = r"(?:\d+|two|three|four|five|six|seven|eight|nine|ten|few|several|n)"
_PAST_EVENTS = (r"(?:earnings(?:\s+(?:reactions?|reports?|gaps?))?|reactions?|reports?|bases?|breakouts?|breakdowns?|signals?|trades?|"
                r"gaps?|swings?|pivots?|cross(?:es|overs)?|pullbacks?|corrections?|setups?|highs|lows|occurrences?|events?|touches)")
_WALKS_THE_PAST = (
    ("past_rows", re.compile(
        rf"\b(?:last|past|previous|prior|recent|latest)\s+{_COUNT}\s+(?:[\w%-]+\s+){{0,3}}?{_PAST_EVENTS}\b|"
        rf"\b(?:top|biggest|largest|highest|worst|best|longest|deepest|sharpest)\s+{_COUNT}\b|"
        rf"\b{_COUNT}\s+(?:biggest|largest|highest|lowest|worst|best|longest|deepest)\b|\branks?\s+(?:the|its|by|each|every)\b|\b(?:ranked|sorted)\b|"
        rf"\bthe\s+last\s+{_COUNT}\s*[.!]?$", re.I)),
    ("per_period", re.compile(
        rf"\b(?:each|every|per|by)\s+(?:calendar\s+|trading\s+)?(?:weekday|month|quarter|year)\b|"
        rf"\b(?:day|week)[- ]of[- ](?:the[- ])?(?:week|month|year)\b|\brows?\s+(?:of\s+)?(?:years|months|quarters|weekdays)\b|"
        rf"\b(?:prior|previous|past|earlier|different)\s+(?:{_COUNT}\s+)?years\b|\bmonday\b|\bseasonal\w*", re.I)),
    ("after_event", re.compile(
        r"\bafter\s+(?:each|every)\b|\bfor\s+each\b.{0,60}\b(?:breakout|high|low|cross|signal|gap|base|report|event)", re.I)),
    ("tally", re.compile(r"\bhow\s+often\b|\bdistribution\b|\bbuckets?\b|\bstreaks?\b|\btall(?:y|ies)\b|\bcorrelations?\b|\bbeta\b", re.I)),
    ("drawdown", re.compile(r"\bdraw-?downs?\b", re.I)),
    ("position", re.compile(
        r"\bposition\s+siz\w*|\bshares?\s+to\s+(?:buy|trade)\b|\brisk\s+per\s+(?:trade|share)\b|\b\d+\s?k\s+account\b", re.I)),
    ("levels", re.compile(r"\b(?:support|resistance)\b", re.I)))


def table_walks_the_past(message: Any) -> list:
    """What in a table ask needs the history walked (`_WALKS_THE_PAST` names) or makes it long ("many"), or [] for a short table of
    latest values and for an ask with no table. Never raises ([])."""
    try:
        text = str(message or "")
        if not _TABLE_WORD.search(text):
            return []
        return [name for name, rx in _WALKS_THE_PAST if rx.search(text)] + (["many"] if parts_asked(text) >= MANY_CELLS else [])
    except Exception:                              # noqa: BLE001
        return []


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


#: ⭐⭐ (2026-12-19, the owner's ATR% cloud: the heavy-ask note's "build the CORE only" and the big-ask note's "at most 7
#: parts" made a port of a pasted Deepvue indicator drop its clouds and labels) A PORT IS WHOLE. The time limit is real, so
#: the code is compact; the member pasted a finished indicator and is owed all of it.
PORT_NOTE = (
    "OUTPUT BUDGET: about {tokens} output tokens for the whole answer, so write compact code (NO comments, NO blank lines, "
    "short names, a loop or a table over repeated parts such as a set of levels, bands or fills, never the same lines "
    "written out again). PORT EVERY PART of the pasted indicator: every output, fill, label, drawing and setting it has. "
    "Nothing it draws goes to `later` or `not_built`, except a part with no correspondence here, named in the reply. "
    "The reply is two to four plain sentences: what it draws, how to read it, and anything that could not be carried.")


def budget_note(seconds: Optional[float] = None) -> str:
    return BUDGET_NOTE.format(tokens=f"{budget_tokens(seconds):,}")


def budget_text(message: Any, prior: Optional[Mapping[str, Any]] = None, view_outputs: int = 0,
                turns: Any = None, handoff: bool = False, core_only: bool = False, picture: bool = False) -> str:
    """The note appended to a heavy ask's per-turn message ("" for any other ask). A core-only call after a heavy call
    ran out its time is always budgeted, and told to build the first parts only (`CORE_ONLY_NOTE`).
    ⭐⭐ (2026-12-13, dev set A picture-008 / picture-019: "Recreate this indicator", 8,192 output tokens in 78 s, cut at the
    cap, nothing built) A PICTURE IS A HEAVY ASK whatever its words: a whole indicator is read off it, and three words
    asked for all of it."""
    if core_only:
        return "\n\n" + budget_note() + "\n\n" + CORE_ONLY_NOTE
    if not prior and pasted_code(message):
        # ⭐⭐ (2026-12-19) a pasted program is PORTED WHOLE: compact, but every part of it (`PORT_NOTE`)
        return "\n\n" + PORT_NOTE.format(tokens=f"{budget_tokens():,}")
    if big_ask(message):
        # ⭐⭐ (2026-12-21, set N N414 / N436) a big ask that fits one answer is built WHOLE (`whole_ask`); the seven-part
        # rule is for the ask that does not fit
        from api.services import whole_ask
        if whole_ask.fits(message):
            return "\n\n" + budget_note() + "\n\n" + whole_ask.note(message)
        return "\n\n" + budget_note() + "\n\n" + BIG_ASK_NOTE.format(parts=parts_asked(message), now=BIG_ASK_BUILT_NOW)
    return ("\n\n" + budget_note()) if (picture or is_heavy(message, prior, view_outputs, turns, handoff)) else ""


def core_retry_fits() -> bool:
    """Is there room in this bounded turn for a core-only call: `CORE_RETRY_MIN_S` after the door's margin? True outside
    a bounded turn (a test stub). Never raises (False)."""
    try:
        from api.services import definition_conversation as dconv
        rest = dconv.turn_seconds_left()
        return rest is None or float(rest) - dconv.TURN_MARGIN_S >= CORE_RETRY_MIN_S
    except Exception:                              # noqa: BLE001
        return False
