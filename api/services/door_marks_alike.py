"""(2026-12-23, writer shortfall study, sub-class 5d) TWO OF THE BUILD'S OWN MARKS THAT LOOK ALIKE ARE A FINDING.

On the saved rig builds the graders noted, again and again, two marks of one build that a member cannot tell apart: two
signals of different meaning drawn in nearly the same red above the bar, or the same mark, colour and side for every
symbol a build tracks. Nothing in the door said so, and the writer's contract sends every bearish mark to red. The contract now says it (rule 33: two marks meaning different things never share both colour and
side); this check holds the build to it.

`findings` makes such a pair ONE finding for the turn's one self-check repair: give one of the two another colour and
change nothing else (`REPAIR`). A repair that keeps them alike ships with the fact said in the
door's one line ("the marks `A` and `B` are the same colour on the same side of the bar, so they are hard to tell apart").

PRECISION FIRST:
* only two shown ``marker`` outputs of the same pane, drawn on the same side of the bar as the chart draws them
  (`side`), each in ONE colour (`colour`: its declared one, or the one colour a bar-coloured marker draws in the run;
  a marker drawn in several colours, or one that sits at a price, is not judged);
* their colours within `NEAR` of each other (RGB distance), measured on the saved builds (see `NEAR`); the shape is not
  read: a triangle and an arrow in one red, on one side, were noted as alike;
* two marks that print different text (``text`` / ``char``) are told apart by it and are not judged;
* never when the member's words give the marks their colours (`colours_given`): two colour words or more, or words
  that give several marks one colour. One colour word gives one thing its colour: on the noted builds the member named
  one red thing and the build drew a second, unasked mark in that red too;
* only on the FIRST build of a conversation: on a follow-up the member has seen the marks and kept them.

Kill switch: ``DOOR_MARKS_ALIKE=off``. Route tags (`definition_conversation.JS_STEP_FLAGS`): ``marks_alike_repaired``
(the repair took the finding away), ``marks_alike_said`` (the build ships with it said). Never raises.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Mapping, Optional, Sequence

from api.services.door_self_verify import _COLOUR_NAMED_RX as COLOUR_WORDS   # the colours a member names, written once

ENV = "DOOR_MARKS_ALIKE"
CODE = "marks-alike"
#: the RGB distance under which two colours read as one on the dark chart. Measured on the saved rig builds (2026-12-23):
#: the noted pairs sat at 0 to 19 apart. At 40 a replay of 140 graded first builds
#: fired on 7 of the 16 noted for look-alike parts (all 7 noted pairs of marks; the other 9 were lines, shades and
#: tables) and on 1 of the 124 others, a build with the same pair the grader did not mention
NEAR = 40.0

#: (2026-12-24, rig P6257 set n) the repair changes ONE thing, the colour of the second mark. Offered "a colour or the
#: other side", the writer did both on one ask, and the grader then faulted the two marks for sitting on different sides
#: with no reason given. On another ask the writer recoloured the mark alone and the look-alike fault went away. A
#: colour is always free to give here (`colours_given` keeps the check off where the member chose them). So the note
#: asks for nothing else: not the side, shape, size or text, and no new text, label or drawing, which would crowd a
#: chart that may already carry many
REPAIR = ("TO FIX: `{a}` and `{b}` mean different things but are drawn in the same colour on the same side of the bar, "
          "so the member cannot tell them apart. Change one thing only, the colour of `{b}`: give `{b}` a colour clearly "
          "different from `{a}` (and from the candles), and if the two read one colour setting, give `{b}` a colour "
          "setting of its own. Keep `{b}` on the same side of the bar, in the same shape, size and text; add no text, "
          "label or other drawing; keep every signal, condition and bar they mark exactly as it is.")


#: words that give two marks one colour: "the same colour", "one colour", "both in red", "all of them yellow"
SAME_ASKED = re.compile(r"\b(?:same|one|single)\s+colou?rs?\b|\b(?:both|all)\b[^.;:!?]{0,40}?(?:"
                        + COLOUR_WORDS.pattern + ")", re.I)


def colours_given(message: Any) -> bool:
    """Do the member's words give the marks their colours? Two colour words or more (each thing its own colour), or
    words that give several marks one colour (`SAME_ASKED`). ONE colour word gives one thing its colour ("the gap zone
    shaded red"): no other mark of the build was asked to wear it."""
    text = message if isinstance(message, str) else ""
    return len(COLOUR_WORDS.findall(text)) >= 2 or bool(SAME_ASKED.search(text))


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def side(spec: Mapping[str, Any]) -> Optional[str]:
    """The side of the bar the chart draws this marker on, as `jsLane/scriptDrawings.js::edgeOr` draws it: ``above``,
    the pane's ``top`` or ``bottom`` edge, else below. None for a marker at a price (``value``): each sits where its
    own number says."""
    pos = spec.get("position")
    if pos == "value":
        return None
    return pos if pos in ("above", "top", "bottom") else "below"


def _words(spec: Mapping[str, Any]) -> str:
    return "".join(str(spec.get(k) or "") for k in ("text", "char")).strip()


def _distance(a: tuple, b: tuple) -> float:
    return sum((x - y) ** 2 for x, y in zip(a[:3], b[:3])) ** 0.5


def colour(key: str, spec: Mapping[str, Any], columns: Mapping[str, Any]) -> Optional[tuple]:
    """The ONE colour a marker draws in: on a marker that colours itself bar by bar (``barColor``), the one colour of
    every bar it marks in the run (None when it marks bars in more than one); where it marks none, or colours no bar,
    its declared colour."""
    from api.services import door_self_verify as dsv
    if spec.get("barColor") is True:
        marked, inks = list(columns.get(key) or []), list(columns.get(f"{key}__color") or [])
        drawn = {dsv._packed_rgb(inks[i]) for i, v in enumerate(marked)
                 if i < len(inks) and isinstance(v, (int, float)) and not isinstance(v, bool) and v}
        drawn.discard(None)
        if len(drawn) > 1:
            return None
        if drawn:
            return next(iter(drawn))
    rgba = dsv._rgba(spec.get("color"))
    return rgba[:3] if rgba else None


def findings(meta: Any, columns: Any, message: Any, earlier: Sequence[Any] = ()) -> List[Any]:
    """The `CODE` finding of one run (see the module's note): one, naming the first pair alike; [] otherwise."""
    try:
        if not on() or earlier or not isinstance(meta, Mapping):
            return []
        from api.services import door_self_verify as dsv
        if colours_given(message):
            return []
        columns = columns if isinstance(columns, Mapping) else {}
        marks = []
        for key, spec in dsv._outputs(meta).items():
            if spec.get("type") != "marker" or spec.get("hidden"):
                continue
            rgba, where = colour(key, spec, columns), side(spec)
            if rgba is None or where is None:
                continue
            marks.append((key, spec, rgba, (dsv.pane_of(meta, spec), where), _words(spec)))
        for i, (ka, sa, ca, wa, ta) in enumerate(marks):
            for kb, sb, cb, wb, tb in marks[i + 1:]:
                if wa != wb or ta != tb or _distance(ca, cb) >= NEAR:
                    continue
                la, lb = dsv._label(ka, sa), dsv._label(kb, sb)
                return [dsv.Finding(CODE, kb, f"the marks `{la}` and `{lb}` are the same colour on the same side of the "
                                              "bar, so they are hard to tell apart",
                                    detail=REPAIR.format(a=ka, b=kb))]
        return []
    except Exception:                                  # noqa: BLE001 -- a check never fails a turn
        return []


def tag(trace: Optional[Dict[str, Any]], verdict: Any) -> None:
    """The route tags of a shipped build: said when its verdict still carries the finding, repaired when the turn's
    repair named it and the shipped build is clear of it."""
    try:
        if not isinstance(trace, dict):
            return
        shipped = {getattr(f, "code", None) for f in getattr(verdict, "findings", None) or []}
        if CODE in shipped:
            trace["marks_alike_said"] = True
        elif CODE in (trace.get("verify_repaired") or []):
            trace["marks_alike_repaired"] = True
    except Exception:                                  # noqa: BLE001
        return
