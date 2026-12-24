"""⭐⭐ (2026-12-13, path-69-to-99 rank 6, class M9) THE PARTS OF A MULTI-PART ASK, AS A CHECKLIST.

A part of a multi-part ask was dropped or deferred (multi_part-030 built the price lines and offered the lower-pane part
"later"; wild-005 built 7 of about 22). Two cheap steps, no model call:

  * BEFORE the build: the ask's parts, split off its own separators (`output_budget._PART_SPLIT`, the same split that counts
    them), are handed to the writer as a short numbered list (`checklist_text`).
  * AFTER it: a part none of whose own words appears anywhere in the program (its outputs, settings, labels, names) is a
    finding (`missing`) for the turn's ONE existing self-check repair (`script_js_conversation.js_turn`), which is started
    only while the turn has room for it (`soft_repair_fits`, a turn of at most 45 s). A part the writer cannot build goes
    in `not_built`, which every reply already says.

Only for asks of `MIN_PARTS` up to the big-ask line (`output_budget.BIG_ASK_PARTS`): a bigger ask is built main part first
and its unbuilt parts are named by the big-ask path ("Not added yet", `output_budget.next_parts`), never here. A NEW build
only: an edit has its own program, and a picture's parts are in the picture (`picture_parts`).
Kill switch: `DOOR_PARTS_CHECKLIST=off`. Never raises.

(2026-12-22) A wording miss alone is not a finding any more: on 57 measured firings about 46 were parts the draft already
built, missed because the part's words were a behaviour, a colour or a span of time. The part must also name something a
program declares (an output or drawing kind, a setting, an alert, a read, a study) that this program has none of
(`ask_part_evidence.absent`); any other part is left to the build and costs no repair. `DOOR_PART_MISSING_STRICT=off`
restores the wording test alone.
"""
from __future__ import annotations

import os
import re
from typing import Any, List

from api.services import ask_part_evidence, door_false_findings, output_budget

PARTS_ENV = "DOOR_PARTS_CHECKLIST"
#: fewer parts than this is one thing asked, with no list to keep
MIN_PARTS = output_budget.MANY_PARTS
#: a part is judged only when it names this many words of its own: "shade it" says too little to look for
MIN_PART_WORDS = 2
#: at most this many missing parts go to the repair (it is told the first ones; the rest ride the same order)
MAX_FINDINGS = 2
#: words of a part that name nothing a program declares (articles, asking verbs, chart words)
STOP = frozenset("""about above after again also always another back based below between both build built candle candles
chart colour color could daily different draw drawn each either every first from give have into just keep last like line lines
make mark more most much only other over pane panes plot plus price same separate should show some such than that their them
then there these they this those under until when where whenever which while will with would your output outputs indicator
script value values please want latest newest current recent runs start starts started ends extend extends extending""".split())
#: (2026-12-13) a clause that is a condition, a constraint ("nothing is drawn before that bar") or an instruction for the reply ("if earnings dates are not available", "say so in
#: the label") is never judged as a part: it names no output, drawing or setting of its own
_NOT_A_PART = re.compile(r"^(?:if|unless|otherwise|else|when|whenever|in case|and say|say|tell me|explain|nothing|never|no|not|"
                         r"without|(?:it |and )?(?:does not|doesn't|do not|don't|should not|shouldn't|must not))\b", re.I)
#: the program's spellings of a word a trader writes out
_SPELLED = {"percent": ("pct", "%"), "average": ("sma", "ema", "avg", "ma("), "moving": ("sma", "ema", "ma("),
            "volume": ("vol",), "background": ("bg", "bgcolor"), "shade": ("background", "bg", "fill", "box"),
            "highlight": ("background", "bg", "fill", "barcolor"), "label": ("text",), "marker": ("shape", "label"),
            "arrow": ("arrow", "triangle", "marker"), "alert": ("alert",), "table": ("table", "rows("),
            "setting": ("input",), "editable": ("input",), "adjustable": ("input",), "threshold": ("input", "min"),
            "relative": ("rs", "ratio"), "strength": ("rs",), "divergence": ("div",)}
_COMMENT = re.compile(r"//[^\n]*|/\*.*?\*/", re.S)
_WORD = re.compile(r"[a-z][a-z0-9%]{3,}")
#: a part is listed when it names anything at all: "RSI 14", "its 21 MA", "-DI"
_TOKEN = re.compile(r"[a-z0-9][a-z0-9%+]+")
_SHORT_STOP = frozenset("an the it its on in of to at by as all one and or me my is be we us so up".split())


def on() -> bool:
    try:
        return (os.environ.get(PARTS_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


def _clean(piece: Any) -> str:
    return re.sub(r"\s+", " ", str(piece or "")).strip(" .;,:*•")[:80]


def _words(text: str) -> List[str]:
    return [w for w in _WORD.findall(text.lower()) if w not in STOP]


def checklist(message: Any, prior: Any = None, picture: Any = None) -> List[str]:
    """The ask's parts in the member's own words, oldest first; [] when this ask has no checklist (see the module)."""
    try:
        if not on() or prior or picture or output_budget.big_ask(message) or output_budget.pasted_code(message):
            return []
        parts: List[str] = []
        for piece in output_budget._PART_SPLIT.split(str(message or "")):
            text = _clean(piece)
            named = [t for t in _TOKEN.findall(text.lower()) if t not in STOP and t not in _SHORT_STOP]
            if text and named and text.lower() not in {p.lower() for p in parts}:
                parts.append(text)
        return parts if len(parts) >= MIN_PARTS else []
    except Exception:                              # noqa: BLE001
        return []


def checklist_text(message: Any, prior: Any = None, picture: Any = None) -> str:
    """The checklist as the writer reads it ('' when none): a header and one numbered line per part."""
    parts = checklist(message, prior, picture)
    if not parts:
        return ""
    return ("\n\nPARTS ASKED (each one an output, a drawing or a setting):\n"
            + "\n".join(f"{i + 1}. {p}" for i, p in enumerate(parts)))


def _stem(word: str) -> str:
    return word[:5] if len(word) > 5 else word.rstrip("s")


def _in_code(word: str, code: str) -> bool:
    return _stem(word) in code or any(s in code for s in _SPELLED.get(word, ()))


def missing(source: Any, message: Any, prior: Any = None, picture: Any = None) -> List[Any]:
    """`door_self_verify.Finding`s (code ``part-missing``) for the checklist's parts the program names nowhere: every word
    of the part's own (the words no other part uses, else all its words) absent from the program with its comments cut.
    [] for no checklist, no program, or every part found. Never raises."""
    try:
        from api.services.door_self_verify import Finding
        parts = checklist(message, prior, picture)
        if not parts or not isinstance(source, str) or not source.strip():
            return []
        cut = _COMMENT.sub(" ", source)
        code = cut.lower()
        strict = ask_part_evidence.on()
        words = [_words(p) for p in parts]
        out: List[Any] = []
        for k, part in enumerate(parts):
            others = {_stem(w) for j, ws in enumerate(words) if j != k for w in ws}
            own = [w for w in words[k] if _stem(w) not in others] or words[k]
            # ⭐⭐ (2026-12-22, rig FV2 set x, challenge-X051: a part asking for a column per period was called missing
            # from a build whose table had the columns) an asked table's columns are an array in the program, never the
            # word: not looked for once the table is drawn
            own = door_false_findings.layout_dropped(own, code, message)
            if own is None:
                continue
            if _NOT_A_PART.match(part) or len(set(words[k])) < MIN_PART_WORDS or any(_in_code(w, code) for w in own):
                continue
            # a name the program spells by its initials: "Chaikin money flow" is `cmf`
            if re.search(r"\b" + "".join(w[0] for w in words[k]) + r"\b", code):
                continue
            # (2026-12-22) ...and only a part that names something a program declares, which this one has none of
            lacks = ask_part_evidence.absent(part, cut) if strict else []
            if strict and not lacks:
                continue
            detail = ("" if out else "Every part the member listed is built in this turn as its own output, drawing or "
                                     "setting; one that cannot be built here goes in `not_built`, by its name.")
            what = f": the program has no {' and no '.join(lacks[:2])}" if lacks else ""
            out.append(Finding("part-missing", part,
                               f"the part \"{part}\" the member asked for is not in the build{what}", detail=detail))
            if len(out) >= MAX_FINDINGS:
                break
        return out
    except Exception:                              # noqa: BLE001 -- a check never breaks a turn
        return []
