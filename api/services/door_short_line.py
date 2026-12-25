"""⭐⭐ (2026-12-24, rig grades on level asks: "the line is a one-bar stub at the right edge", "the level is a short dash
nobody can read") ONE REPAIR FOR A BUILD WHOSE ONLY LINES ARE ONE-BAR STUBS, only where the run's own record says so.

A build asked for a level (a stop, the most to pay, a projected close) drew it with ``bar.line`` from the newest bar to
the newest bar (or the bar before): a flat dash one bar wide at the right edge of the chart, which a member reads as
nothing drawn. Replayed over the stored builds of the rig, the finding below fired on 14 ideas, each one a level the
graders called too short to see; the wider rule ("every line is short") also fired on per-session and per-event stubs
(one short line for each session's high, kept across history), which are the member's rule, so it is narrowed to:

* EVERY line standing after the last bar is flat, not carried on (``extend`` none), and at most `LONG_MAX` bar long
  (`door_in_view.placed`, the stand rows the door's drawing recorder keeps);
* the run MADE no more lines than are still standing (`door_in_view.RECORDER_JS`'s ``made``: a script that drew a stub
  for every event made many more than it left); and
* at most `STANDING_MAX` of them.

⛔ THE MEMBER'S OWN WORDS WIN (`asked_short`, read as `door_in_view_repair` reads the member's words, this turn and the
ones before): a member who asked for a tick, a dash, a stub or a short mark gets no finding.

The fact is the check's own run (`check`, kept in the verdict's facts under `FACT` by `door_in_view.with_fact`); no
model call computes it. The repair is the turn's ONE repair: it rides the self-check's repair call when that one is
made, else it is one call of its own while one fits (`script_js_conversation.js_turn`,
``definition_conversation.another_call_fits("js_repair")``), naming each line by its price and asking only that it
reach the newest bar or the right edge. Where no repair was tried and the build that ships still holds the fact, the
member gets ONE plain line (`said_line`). Never both, never a second repair.

``DOOR_SHORT_LINE=off``: no fact, no finding, no repair, no line: the door as it was."""
from __future__ import annotations

import logging
import math
import os
import re
from typing import Any, Dict, Iterable, Mapping, Optional

logger = logging.getLogger(__name__)

ENV = "DOOR_SHORT_LINE"
#: the fact's key in a verdict's facts
FACT = "short_lines"
CODE = "lines-one-bar-long"
#: a line is short when its two ends are at most this many bars apart
LONG_MAX = 1
#: ...and the finding is for a build that leaves at most this many standing (a ladder of stubs is a design)
STANDING_MAX = 3
#: the trace flags `definition_conversation.JS_STEP_FLAGS` names
REPAIRED = "short_line_repaired"
SAID = "short_line_said"

#: ⭐⭐ THE MEMBER ASKED FOR A SHORT MARK: a tick, a dash (never "dashed", a style), a stub, a short line or segment, a
#: small mark. A bare "mark" is the verb for markers ("mark four setup bars") and asks for no shape of line.
SHORT_WORDS = re.compile(
    r"\b(?:ticks?|tick[- ]?marks?|dash(?:es)?|stubs?|"
    r"(?:short|small|little|tiny|one[- ]bar|1[- ]bar)\s+(?:horizontal\s+)?(?:lines?|segments?|marks?|ticks?|dash(?:es)?))\b",
    re.I)


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def asked_short(message: Any, earlier: Iterable[Any] = ()) -> bool:
    """Did the member ask for a short mark (a tick, a dash, a stub), this turn or before? Read as the in-view repair
    reads the member's words (`door_in_view_repair._words`)."""
    from api.services import door_in_view_repair
    return bool(SHORT_WORDS.search(door_in_view_repair._words(message, earlier)))


def _num(v: Any) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _short(row: Mapping[str, Any]) -> Optional[float]:
    """The price of a flat, not carried on, at most `LONG_MAX` bar long line, else None."""
    g = row.get("g")
    if not isinstance(g, (list, tuple)) or len(g) != 4 or row.get("e") not in (None, "", "none"):
        return None
    x1, y1, x2, y2 = (_num(v) for v in g)
    if x1 is None or y1 is None or x2 is None or y2 is None or y1 != y2 or abs(x2 - x1) > LONG_MAX:
        return None
    return y1


def check(drawings: Any) -> Optional[Dict[str, Any]]:
    """⭐⭐ THE FACT, from one run the door already made: ``{"made", "levels": [price, ...]}`` when every line standing
    after the last bar is a one-bar flat stub, the run made no more lines than stand, and at most `STANDING_MAX` do;
    else None. A run with no record of what it made (`door_in_view.recorded`) has no fact. Never raises."""
    try:
        if not on() or not isinstance(drawings, Mapping):
            return None
        from api.services import door_in_view as div
        rows = drawings.get(div.STAND)
        drew = drawings.get("drew")
        made_by = drew.get("made") if isinstance(drew, Mapping) else None
        if not isinstance(rows, list) or not isinstance(made_by, Mapping):
            return None
        made = made_by.get("line")
        lines = [r for r in rows if isinstance(r, Mapping) and r.get("k") == "line"]
        if not lines or len(lines) > STANDING_MAX or not isinstance(made, int) or made > len(lines):
            return None
        levels = [_short(r) for r in lines]
        if any(y is None for y in levels):
            return None
        return {"made": made, "levels": sorted({round(y, 6) for y in levels})}
    except Exception:                                  # noqa: BLE001 -- a fact that cannot be read is not used
        logger.debug("[short-line] no fact", exc_info=True)
        return None


def with_fact(facts: Any, drawings: Any) -> Any:
    """``facts`` with this run's fact under `FACT` (and without an earlier run's). Never raises."""
    try:
        out = {k: v for k, v in dict(facts).items() if k != FACT}
        got = check(drawings)
        return {**out, FACT: got} if got else out
    except Exception:                                  # noqa: BLE001
        return facts


def finding(facts: Any, message: Any, earlier: Iterable[Any] = ()) -> Optional[Dict[str, Any]]:
    """⭐⭐ THE FINDING: ``{"code", "levels"}`` where the fact holds and the member asked for no short mark; None when
    switched off, when the member's words asked for one (`asked_short`), or on any doubt. Never raises."""
    try:
        if not on() or not isinstance(facts, Mapping):
            return None
        got = facts.get(FACT)
        if not isinstance(got, Mapping) or not got.get("levels") or asked_short(message, earlier):
            return None
        return {"code": CODE, "levels": [float(y) for y in got["levels"]]}
    except Exception:                                  # noqa: BLE001
        return None


def _prices(found: Mapping[str, Any]) -> str:
    from api.services import door_in_view as div
    words = [div.price(float(y)) for y in found.get("levels") or []]
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " and " + words[-1]


def repair_note(found: Any) -> Optional[str]:
    """The ONE repair note for `finding`, naming each line by its price. None for none. Never raises."""
    try:
        if not isinstance(found, Mapping) or found.get("code") != CODE or not found.get("levels"):
            return None
        one = len(found["levels"]) == 1
        return (f"[js:short-line] The program's {'line' if one else 'lines'} at {_prices(found)} "
                f"{'is' if one else 'are each'} drawn one bar long with bar.line, a dash at the chart's right edge "
                "that the member cannot read as a level. Draw each from an earlier bar to the newest bar (or set "
                "extend: 'right') at the same price, and change nothing else.")
    except Exception:                                  # noqa: BLE001
        return None


def said_line(found: Any) -> Optional[str]:
    """The member's ONE sentence for a finding still holding on the build that ships, opening as the door's own lines do
    (`reply_claims.DOOR_LINE` knows "On the newest bar,"). None for none. Never raises."""
    try:
        if not isinstance(found, Mapping) or found.get("code") != CODE or not found.get("levels"):
            return None
        one = len(found["levels"]) == 1
        return (f"On the newest bar, its {'line' if one else 'lines'} at {_prices(found)} "
                f"{'is' if one else 'are'} one bar long, a short dash at the right edge: ask to carry "
                f"{'it' if one else 'them'} to the right to see {'it' if one else 'them'} across the chart.")
    except Exception:                                  # noqa: BLE001
        return None


def also_note(note: Any, facts: Any, message: Any, earlier: Iterable[Any] = (), trace: Any = None) -> Any:
    """⭐ The self-check's one repair note with this finding's note after it, where the finding holds (``short_line_
    repaired`` in the trace): the same one call says both. ``note`` as it was otherwise. Never raises."""
    try:
        also = repair_note(finding(facts, message, earlier))
        if not also or not isinstance(note, str):
            return note
        if isinstance(trace, dict):
            trace[REPAIRED] = True
        return f"{note} {also}"
    except Exception:                                  # noqa: BLE001
        return note


def with_said(said: Any, verdict: Any, message: Any, earlier: Iterable[Any] = (), trace: Any = None) -> Any:
    """⭐ A finding that still holds on the build that ships is SAID, once, unless a repair for it was tried this turn
    (`REPAIRED` in the trace: never both). ``short_line_said`` in the trace. Never raises."""
    try:
        if (not on() or not isinstance(said, str) or verdict is None or not getattr(verdict, "ran", False)
                or (isinstance(trace, Mapping) and trace.get(REPAIRED))):
            return said
        line = said_line(finding(getattr(verdict, "facts", None) or {}, message, earlier))
        if not line or line in said:
            return said
        if isinstance(trace, dict):
            trace[SAID] = True
        return f"{said} {line}".strip()
    except Exception:                                  # noqa: BLE001
        return said
