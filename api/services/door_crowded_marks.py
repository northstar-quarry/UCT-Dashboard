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

⭐⭐ (2026-12-24, the second rig drive) THE ROW IS QUIET: the smallest marker size, in a colour no other mark or line of
the build wears (`REPAIR_QUIET`, `colour_words`); a repair whose row still wears one is held as one that lost the state
(`row_clash`). Kill switch for that part alone: ``DOOR_CROWDED_ROW_QUIET=off``.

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
#: ⭐⭐ (2026-12-24, rig drive of #6201: 6 of 6 repaired builds of two asks) THE ROW IS QUIET. Asked for squares "in the
#: same hue at full strength" and no size, every repair drew full-size squares in a colour another signal of the same
#: build already wore (the state's red was the distribution triangles' red, its yellow the follow-through flags'), and
#: the graders' aesthetics did not rise over the shading it replaced. `REPAIR_QUIET` asks for the smallest size the
#: writer's contract offers (`size: 'tiny'`) and a colour no other mark or line of the build uses, naming them (`others`,
#: read from the run's own outputs and colour settings); `row_clash` holds a repair whose row still wears one.
#: Kill switch: ``DOOR_CROWDED_ROW_QUIET=off`` (the `REPAIR` words, no hold).
QUIET_ENV = "DOOR_CROWDED_ROW_QUIET"
#: the smallest marker size the writer's contract names (`script_lane_contract.md`: 'tiny' to 'huge')
ROW_SIZE = "tiny"
#: the neutral greys offered when the state's own hue is another mark's colour, the first one nothing uses
GREYS = ("#787B86", "#9598A1", "#5D606B")
#: the most colours named in the note
MAX_NAMED = 8
#: `marks`' entry of each drawn output's colours: an output's name never holds `__` (the contract)
COLOURS = "__colours__"
#: the outputs that draw nothing of their own colour, or that the row may replace
_NOT_DRAWN = ("value", "background", "barcolor", "fill")
_HEX = re.compile(r"#([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?")
REPAIR_QUIET = ("TO FIX: the member did not ask for a background or coloured candles, and `{key}` paints {pct}% of the "
                "bars, which tints most of the chart. Keep every signal, marker and line exactly as it is, and keep the "
                "state `{key}` shows visible on EVERY bar it is on, so the member still sees across the whole history "
                "when it was on: replace `{key}` with a quiet row along the bottom edge of the pane, ONE `marker` output "
                "with the same label, `position: 'bottom'`, `shape: 'square'` and `size: '" + ROW_SIZE + "'` (the "
                "smallest size), true on every bar the state is on. {colour} Change nothing else. Never mark only the "
                "bar where the state starts, and never leave it to a legend value alone: the row is the state.")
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


def quiet_on() -> bool:
    try:
        return on() and (os.environ.get(QUIET_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _hex(value: Any) -> Optional[str]:
    """``'#RRGGBB'`` (upper case, opacity dropped) of a written colour, or None."""
    m = _HEX.fullmatch(value.strip()) if isinstance(value, str) else None
    return "#" + m.group(1).upper() if m else None


def _word_hex(word: Any) -> Optional[str]:
    """``'#RRGGBB'`` of a packed colour word of the run's columns (``0xTTBBGGRR``), or None."""
    from api.services import door_self_verify as dsv
    rgb = dsv._word_rgb(word)
    return "#%02X%02X%02X" % rgb if rgb else None


def _drawn(spec: Mapping[str, Any], col: Any) -> List[str]:
    """The colours one output draws in: its declared ones, then each its colour column paints, first seen first."""
    out: List[str] = []
    for c in [_hex(spec.get(k)) for k in ("color", "colorUp", "colorDown")] + [_word_hex(w) for w in col or []]:
        if c and c not in out:
            out.append(c)
    return out


def _hue(meta: Mapping[str, Any], columns: Mapping[str, Any], key: str) -> Optional[str]:
    """The state's own hue: its declared colour, else the colour it paints on the most bars."""
    from api.services import door_self_verify as dsv
    declared = _hex(dsv._outputs(meta).get(key, {}).get("color"))
    if declared:
        return declared
    painted = [c for c in (_word_hex(w) for w in columns.get(key) or []) if c]
    return max(sorted(set(painted)), key=painted.count) if painted else None


def others(meta: Any, columns: Any, key: str) -> List[tuple]:
    """``[(colour, name)]``: every colour the build draws in other than the state `key`'s, read from the run (each shown
    output's declared and per-bar colours, then each colour setting, which is how a drawing is coloured), one per
    colour, in the program's order. The state's own colour setting (its default the state's declared colour) is not
    another mark's. [] when nothing can be read."""
    try:
        from api.services import door_self_verify as dsv
        if not isinstance(meta, Mapping) or not isinstance(columns, Mapping):
            return []
        outs = dsv._outputs(meta)
        own = str(outs.get(key, {}).get("color") or "").strip().upper()
        seen: Dict[str, str] = {}
        for k, spec in outs.items():
            if k == key or spec.get("hidden") or spec.get("type") in _NOT_DRAWN:
                continue
            for c in _drawn(spec, columns.get(f"{k}__color")):
                seen.setdefault(c, dsv._label(k, spec))
        ins = meta.get("inputs")
        for k, spec in (ins.items() if isinstance(ins, Mapping) else ()):
            if not isinstance(spec, Mapping) or spec.get("type") not in ("color", "colour"):
                continue
            c = _hex(spec.get("default"))
            if c and str(spec.get("default")).strip().upper() != own:
                seen.setdefault(c, dsv._label(str(k), spec))
        return list(seen.items())
    except Exception:                                  # noqa: BLE001
        return []


def _muted(hexed: str) -> str:
    """The hue halfway to the chart's grey: the same family, quieter."""
    a = [int(hexed[i:i + 2], 16) for i in (1, 3, 5)]
    g = [int(GREYS[0][i:i + 2], 16) for i in (1, 3, 5)]
    return "#%02X%02X%02X" % tuple((x + y) // 2 for x, y in zip(a, g))


def colour_words(meta: Any, columns: Any, key: str) -> str:
    """The note's sentence on the row's colour: the colours taken, and the one to use."""
    taken = others(meta, columns, key)
    used = {c for c, _ in taken}
    hue = _hue(meta, columns, key) if isinstance(meta, Mapping) and isinstance(columns, Mapping) else None
    grey = next((g for g in GREYS if g not in used), GREYS[0])
    named = ", ".join(f"{c} (`{n}`)" for c, n in taken[:MAX_NAMED])
    head = (f"Its colour must be one no other marker or line of this build uses; they are drawn in {named}. "
            if taken else "")
    if hue and hue in used:
        pick = (f"The state's own hue {hue} is already the colour of `{dict(taken)[hue]}`, so draw the row in the "
                f"neutral grey '{grey}'")
    elif hue and _muted(hue) not in used:
        pick = f"Draw the row in a muted version of the state's own hue, '{_muted(hue)}' (from {hue})"
    else:
        pick = f"Draw the row in the neutral grey '{grey}'"
    return head + pick + ", as '#RRGGBB' with no opacity, in the row and in the default of its colour setting."


def asked(message: Any, earlier: Sequence[Any] = ()) -> bool:
    """Do the member's words (this ask, or an earlier one) ask for a shade or a colour?"""
    return any(isinstance(t, str) and ASKED.search(t) for t in (message, *(earlier or ())))


def judged(meta: Any, columns: Any, message: Any, earlier: Sequence[Any] = ()) -> bool:
    """Is this run one `findings` judges (and `marks` reads): on, a first build, no shade asked for, a run to read?"""
    return (on() and not earlier and not asked(message) and isinstance(meta, Mapping)
            and isinstance(columns, Mapping))


def _painted(col: Any) -> int:
    return sum(1 for v in col or [] if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and v != 0)


def repair(meta: Any, columns: Any, key: str, pct: int) -> str:
    """The repair note of one shade: the quiet row (`REPAIR_QUIET`), or the first words (`REPAIR`) with it switched off."""
    if not quiet_on():
        return REPAIR.format(key=key, pct=pct)
    return REPAIR_QUIET.format(key=key, pct=pct, colour=colour_words(meta, columns, key))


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
                                   detail=repair(meta, columns, key, pct)))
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
        if quiet_on():
            # (2026-12-24) the colours each drawn output wears, and whether it is a row along the pane's edge (`row_clash`)
            worn = {key: (frozenset(_drawn(spec, columns.get(f"{key}__color"))),
                          spec.get("type") == "marker" and spec.get("position") in ("top", "bottom"))
                    for key, spec in dsv._outputs(meta).items()
                    if not spec.get("hidden") and spec.get("type") not in _NOT_DRAWN}
            worn = {k: v for k, v in worn.items() if v[0]}
            if worn:
                out[COLOURS] = worn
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
        was, now = _runs(was), _runs(now)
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


def _runs(marks: Mapping[str, Any]) -> Dict[str, Any]:
    """`marks` less its colours entry: the bars of each output."""
    return {k: v for k, v in marks.items() if k != COLOURS}


def row_clash(draft: Any, repaired: Any) -> bool:
    """(2026-12-24) Does the repaired build draw the state the draft shaded as a row along the pane's edge (a marker at
    `position: 'top'` or `'bottom'` on at least `KEEP` of the bars after each run's first bar) in a colour another of
    its marks or lines also wears? False whenever it cannot tell, and with `QUIET_ENV` off."""
    try:
        was, now = getattr(draft, "marks", None), getattr(repaired, "marks", None)
        if not quiet_on() or not isinstance(was, Mapping) or not isinstance(now, Mapping):
            return False
        worn = now.get(COLOURS)
        if not isinstance(worn, Mapping):
            return False
        was, runs = _runs(was), _runs(now)
        for key in {f.key for f in getattr(draft, "findings", None) or [] if getattr(f, "code", None) == CODE}:
            if key not in was:
                continue
            n, bars = was[key]
            later = [i for i in bars if i - 1 in bars]
            if len(later) < MIN_LATER:
                continue
            for k, (n2, b2) in runs.items():
                colours, edge = worn.get(k, (frozenset(), False))
                drawn = {i - (n2 - n) for i in b2}
                if not edge or sum(1 for i in later if i in drawn) < KEEP * len(later):
                    continue
                if any(colours & c for j, (c, _) in worn.items() if j != k):
                    return True
        return False
    except Exception:                                  # noqa: BLE001
        return False


def keep_draft(draft: Any, repaired: Any) -> bool:
    """Ship the draft (its line said) instead of the repair: the repair lost the state (`state_lost`), or (2026-12-24)
    drew it as a row in another mark's colour (`row_clash`), and mended nothing else the draft's check found."""
    try:
        if not (state_lost(draft, repaired) or row_clash(draft, repaired)):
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
