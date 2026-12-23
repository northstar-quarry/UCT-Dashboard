"""(2026-12-23, low-pass study class 8) SHADING OR BAR COLOUR ON MOST BARS, WHEN THE MEMBER ASKED FOR NEITHER, IS A FINDING.

On the saved low and mid passing rig builds, the graders' "marks or shading on most bars" note sat on six builds of two
asks (a market-direction build and a follow-through build): a background the member never asked for, on 41% to 85% of
the bars checked, tinting the whole price pane ("the cluster background tints most of the visible chart red"). The
writer's contract already forbids it (rule 29: "Never add ... a background ... the member did not ask for"), and no
check said so: `door_self_verify.check_crowded` reads markers in runs only, and `check_states` judges asks that
describe states.

`findings` makes such an output ONE finding for the turn's one self-check repair, with ONE repair: shade or colour
only the bars where the state starts, or only the bars that meet the rule on their own, or remove it; and keep every
signal as it is. A repair that keeps it ships with the fact said in the door's one line ("the background Follow-through
on is on 85% of the bars checked, so it tints most of the chart").

⛔ PRECISION FIRST (the threshold is measured, see `SHARE`):
* only a ``background`` or ``barcolor`` output, shown (not hidden), painted on more than `SHARE` of at least
  `MIN_BARS` bars of the run;
* never when the member's words, this turn's or an earlier one's, ask for a shade or a colour (`ASKED`, written once);
* only on the FIRST build of a conversation: on a follow-up the shading was already there and the member kept it, and
  a repair the member did not ask for once rewrote a signal (`door_self_verify.Verdict.advice`);
* a marker is not judged here: one on nearly every bar is `fires-every-bar`, whose member's-own-level case is advice
  (`door_self_verify.held_member_level`), and one in runs is `marks-crowded` advice.

Kill switch: ``DOOR_CROWDED_MARKS=off``. Route tags (`definition_conversation.JS_STEP_FLAGS`): ``crowded_marks_repaired``
(the repair took the finding away), ``crowded_marks_said`` (the build ships with it said). Never raises.
"""
from __future__ import annotations

import math
import os
import re
from typing import Any, Dict, List, Mapping, Optional, Sequence

ENV = "DOOR_CROWDED_MARKS"
CODE = "shading-most-bars"
#: ⭐ the share of the bars checked an unasked shading may cover. Measured on the 104 saved low and mid passing rig
#: builds with a run (2026-12-23): unasked shadings with the clutter note at 0.41, 0.54 (x3) and 0.85 (x2); every
#: shading under 0.41 or asked for carried no such note. 0.4 is under the lowest one noted.
SHARE = 0.4
#: fewer bars than this say nothing about "most bars"
MIN_BARS = 100
#: the output types that paint the chart bar by bar
PAINT_TYPES = ("background", "barcolor")
#: ⭐ THE MEMBER'S WORDS FOR A SHADE OR A COLOUR, written once: any of them and the shading is theirs
ASKED = re.compile(
    r"\b(?:backgrounds?|bg|bgcolou?r|shad(?:e|es|ed|ing)|tint(?:s|ed|ing)?|highlight(?:s|ed|ing)?|paint(?:s|ed|ing)?|"
    r"colou?r(?:s|ed|ing)?|regimes?|zones?)\b",
    re.I)

REPAIR = ("TO FIX: the member did not ask for a background or coloured candles, and `{key}` paints {pct}% of the bars, "
          "which tints most of the chart. Keep every signal, marker and line exactly as it is; change `{key}` only: "
          "paint only the bar where its state starts, or only the bars that meet the rule on their own, or remove it.")


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def asked(message: Any, earlier: Sequence[Any] = ()) -> bool:
    """Do the member's words (this ask, or an earlier one) ask for a shade or a colour?"""
    return any(isinstance(t, str) and ASKED.search(t) for t in (message, *(earlier or ())))


def _painted(col: Any) -> int:
    return sum(1 for v in col or [] if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and v != 0)


def findings(meta: Any, columns: Any, message: Any, earlier: Sequence[Any] = ()) -> List[Any]:
    """The `CODE` findings of one run (see the module's note); [] for every run it does not describe."""
    try:
        if not on() or earlier or asked(message) or not isinstance(meta, Mapping) or not isinstance(columns, Mapping):
            return []
        from api.services import door_self_verify as dsv
        out: List[Any] = []
        for key, spec in dsv._outputs(meta).items():
            if spec.get("type") not in PAINT_TYPES or spec.get("hidden"):
                continue
            col = columns.get(key) or []
            if len(col) < MIN_BARS:
                continue
            share = _painted(col) / len(col)
            if share <= SHARE:
                continue
            pct = int(round(100 * share))
            what = "background" if spec.get("type") == "background" else "bar colour"
            out.append(dsv.Finding(CODE, key, f"the {what} `{dsv._label(key, spec)}` is on {pct}% of the bars checked, "
                                              "so it tints most of the chart",
                                   detail=REPAIR.format(key=key, pct=pct)))
        return out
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
            trace["crowded_marks_said"] = True
        elif CODE in (trace.get("verify_repaired") or []):
            trace["crowded_marks_repaired"] = True
    except Exception:                                  # noqa: BLE001
        return
