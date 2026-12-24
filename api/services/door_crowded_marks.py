"""(2026-12-23, low-pass study class 8) SHADING OR BAR COLOUR ON MOST BARS, WHEN THE MEMBER ASKED FOR NEITHER, IS A FINDING.

On the saved low and mid passing rig builds, the graders' "marks or shading on most bars" note sat on six builds of two
asks (a market-direction build and a follow-through build): a background the member never asked for, on 41% to 85% of
the bars checked, tinting the whole price pane ("the cluster background tints most of the visible chart red"). The
writer's contract already forbids it (rule 29: "Never add ... a background ... the member did not ask for"), and no
check said so: `door_self_verify.check_crowded` reads markers in runs only, and `check_states` judges asks that
describe states.

`findings` makes such an output ONE finding for the turn's one self-check repair, with ONE repair (`REPAIR`): keep
every signal as it is, and show the state on EVERY bar it is on as a quiet row along the pane's bottom edge (a marker
with `position: 'bottom'`, which the chart draws spaced apart, `markerPrimitive.spacedEdgeMarks`) in place of the
shading. A repair that keeps the shading ships with the fact said in the door's one line ("the background
Follow-through on is on 85% of the bars checked, so it tints most of the chart").

⭐⭐ (rework, rig drive of this check: 4 repaired samples of 2 asks) THE REPAIR MAY NOT LOSE THE STATE. The first repair
note offered "paint only the bar where its state starts, or ... remove it": the murky shading went, and in 3 of the 4
the member could no longer see WHEN the state was on (shaded on its first bar only, moved to a legend value, or left
to the colour of the signals that fall inside it). `keep_draft` holds a repair to the draft's runs: a repaired build
that marks fewer than `KEEP` of the bars after each run's first bar (a signal kept as it was does not count) is not
shipped; the draft is, with its line said.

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
          "which tints most of the chart. Keep every signal, marker and line exactly as it is, and keep the state "
          "`{key}` shows visible on EVERY bar it is on, so the member still sees across the whole history when it was on: "
          "replace `{key}` with a quiet row along the bottom edge of the pane, a `marker` output with the same label, "
          "`position: 'bottom'` and `shape: 'square'`, in the same hue at full strength ('#RRGGBB', no opacity), true on "
          "every bar the state is on. Never mark only the bar where the state starts, and never leave it to a legend "
          "value alone.")
#: ⭐⭐ the share of the bars after each run's first bar a repaired build must still mark: the asked row marks them all;
#: the shapes that lost the state (its first bar only, a legend value, the signals inside it) mark next to none
KEEP = 0.6
#: fewer such bars than this (a state that is on for a bar or two at a time) has no run to lose
MIN_LATER = 20
#: the outputs whose bars `marks` keeps: what can show a state on the chart bar by bar
SHOWN_TYPES = PAINT_TYPES + ("marker",)


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def asked(message: Any, earlier: Sequence[Any] = ()) -> bool:
    """Do the member's words (this ask, or an earlier one) ask for a shade or a colour?"""
    return any(isinstance(t, str) and ASKED.search(t) for t in (message, *(earlier or ())))


def judged(meta: Any, columns: Any, message: Any, earlier: Sequence[Any] = ()) -> bool:
    """Is this run one `findings` judges (and `marks` reads): on, a first build, no shade asked for, a run to read?"""
    return (on() and not earlier and not asked(message) and isinstance(meta, Mapping)
            and isinstance(columns, Mapping))


def _painted(col: Any) -> int:
    return sum(1 for v in col or [] if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and v != 0)


def findings(meta: Any, columns: Any, message: Any, earlier: Sequence[Any] = ()) -> List[Any]:
    """The `CODE` findings of one run (see the module's note); [] for every run it does not describe."""
    try:
        if not judged(meta, columns, message, earlier):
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


def marks(meta: Any, columns: Any, message: Any, earlier: Sequence[Any] = ()) -> Optional[Dict[str, Any]]:
    """``{key: (bars in the run, frozenset of the bars it draws on)}`` for each shown background, bar colour and marker,
    on the runs `findings` judges; None where it judges nothing (`keep_draft` then holds nothing)."""
    try:
        if not judged(meta, columns, message, earlier):
            return None
        from api.services import door_self_verify as dsv
        out: Dict[str, Any] = {}
        for key, spec in dsv._outputs(meta).items():
            if spec.get("type") in SHOWN_TYPES and not spec.get("hidden"):
                col = columns.get(key) or []
                out[key] = (len(col), frozenset(dsv._fired(col)))
        return out
    except Exception:                                  # noqa: BLE001
        return None


def state_lost(draft: Any, repaired: Any) -> bool:
    """Does the repaired build leave a state the draft shaded (its `CODE` finding) with no mark on most of the bars
    after each run's first bar? Bars are matched from the newest back; an output drawing exactly the bars one of the
    draft's other outputs drew is a signal kept as it was, never the state. False whenever it cannot tell."""
    try:
        was, now = getattr(draft, "marks", None), getattr(repaired, "marks", None)
        if not on() or not isinstance(was, Mapping) or not isinstance(now, Mapping):
            return False
        for key in {f.key for f in getattr(draft, "findings", None) or [] if getattr(f, "code", None) == CODE}:
            if key not in was:
                continue
            n, bars = was[key]
            later = [i for i in bars if i - 1 in bars]
            if len(later) < MIN_LATER:
                continue
            kept = {b for k, (_, b) in was.items() if k != key}
            shown: set = set()
            for n2, b2 in now.values():
                drawn = frozenset(i - (n2 - n) for i in b2)
                if drawn not in kept:
                    shown |= drawn
            if sum(1 for i in later if i in shown) < KEEP * len(later):
                return True
        return False
    except Exception:                                  # noqa: BLE001
        return False


def keep_draft(draft: Any, repaired: Any) -> bool:
    """Ship the draft (its line said) instead of the repair: the repair lost the state (`state_lost`) and mended
    nothing else the draft's check found."""
    try:
        if not state_lost(draft, repaired):
            return False
        left = {getattr(f, "code", None) for f in getattr(repaired, "findings", None) or []}
        return all(getattr(f, "code", None) in left | {CODE} for f in getattr(draft, "findings", None) or [])
    except Exception:                                  # noqa: BLE001
        return False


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
