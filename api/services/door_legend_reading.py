"""A first build that only DRAWS gets its named numbers read in the legend, with no model call.

(2026-12-22, shortfall themes, "a drawn level has no legend reading": multi_part-D003, capability-M040, event_memory-D006,
challenge-X003, ambiguous_clarify-D007, capability-N284.) The JavaScript writer drew its levels with `bar.line` /
`bar.box` / `bar.label`, declared each level as a `value` output WITH a `label`, and left out `legend: true`. A `value`
is never drawn and, without `legend: true`, is not in the legend either (`jsLane/scriptDrawings.js::addOutput`), so the
member got lines on the chart and an indicator name with no number beside it. The writer's contract already asks for
the reading ("Give an indicator that only draws ... one or two such readings of what it found").

The mend is the declaration the contract names, `legend: true`, on those outputs. It changes nothing that is drawn: the
chart carries such a value on a series that draws nothing and frames nothing (`readingOnly`).

⛔ PRECISION FIRST. It is made only where no judgement is needed; every other program is returned as it was:

* a FIRST build (the caller's `prior is None`): on a follow-up the member may have asked for the numbers to go;
* the member's words do not speak of the legend at all;
* every output is a `value` or a `fill` (a line, step, histogram, marker, candles or background output already gives
  the legend or the chart its own reading, and a marker's `text` value is a helper);
* no output says anything about `legend` already (`legend: true` on one of three is the writer's own choice of which);
* the program draws no table ("A number the table shows is not also a `legend: true` value", rule 29);
* one to four `value` outputs carry a `label` (an unnamed value is a helper), none of them the stand-in the chart
  needs from a draw-only program (`v: bar.close`, `script_js_conversation.NO_OUTPUT_PROBLEM`);
* the outputs block is plain: flat `{ ... }` declarations, no comments.

The caller keeps the mended program only when it passes the same check the original passed (`program_check`).
Kill switch: `DOOR_LEGEND_READING=off`.
"""
from __future__ import annotations

import os
import re
from typing import Any, List, Optional, Tuple

ENV = "DOOR_LEGEND_READING"
#: the route tag a mended turn carries (`definition_conversation.JS_STEP_FLAGS`)
FLAG = "mended_legend_reading"
#: "one or two such readings" is the contract's advice; four levels of one set (H4 H3 L3 L4) still read as one row
MAX_READINGS = 4

_OUTPUTS_AT = re.compile(r"\boutputs\s*:\s*\{")
_ENTRY = re.compile(r"""(['"]?)([A-Za-z_$][\w$]*)\1\s*:\s*\{([^{}]*)\}""")
_TYPE = re.compile(r"""\btype\s*:\s*['"](\w+)['"]""")
_LABEL = re.compile(r"""\blabel\s*:\s*(['"])\s*\S[^'"]*\1""")
_LEGEND_KEY = re.compile(r"\blegend\s*:")
_TABLE_CALL = re.compile(r"\.\s*table\s*\(")
_LEGEND_WORD = re.compile(r"\blegend", re.I)
#: the output types that draw nothing with a reading of their own
_QUIET_TYPES = ("value", "fill")


def on() -> bool:
    """Is the mend on? (Default on; ``DOOR_LEGEND_READING=off`` turns it off.)"""
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                      # noqa: BLE001
        return True


def _outputs_block(source: str) -> Optional[Tuple[int, int]]:
    """``(start, end)`` of the text inside the one ``outputs: { ... }``, or None when there is not exactly one or its
    braces do not close."""
    found = list(_OUTPUTS_AT.finditer(source))
    if len(found) != 1:
        return None
    depth, start = 1, found[0].end()
    for at in range(start, len(source)):
        ch = source[at]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return start, at
    return None


def _stand_in(source: str, key: str) -> bool:
    """Is ``key`` returned as the bar's close, the stand-in a draw-only program declares to be added to the chart?"""
    return re.search(r"\b" + re.escape(key) + r"\s*:\s*[A-Za-z_$][\w$]*\s*\.\s*close\s*[,}]", source) is not None


def readings(source: Any, message: Any = None) -> List[str]:
    """The keys of the ``value`` outputs this program should read in the legend and does not (see the module's note).
    [] for every program the note does not describe. Never raises."""
    try:
        if not on() or not isinstance(source, str) or _LEGEND_WORD.search(str(message or "")):
            return []
        block = _outputs_block(source)
        if block is None or _TABLE_CALL.search(source):
            return []
        body = source[block[0]:block[1]]
        if "//" in body or "/*" in body:
            return []
        entries = list(_ENTRY.finditer(body))
        if not entries or _ENTRY.sub("", body).replace(",", "").strip():
            return []                                      # something in the block is not a flat declaration
        named: List[str] = []
        for m in entries:
            spec = m.group(3)
            kind = _TYPE.search(spec)
            if kind is None or kind.group(1) not in _QUIET_TYPES or _LEGEND_KEY.search(spec):
                return []
            if kind.group(1) == "value" and _LABEL.search(spec):
                if _stand_in(source, m.group(2)):
                    return []
                named.append(m.group(2))
        return named if 1 <= len(named) <= MAX_READINGS else []
    except Exception:                                      # noqa: BLE001 -- a mend never blocks a turn
        return []


def mend(source: Any, message: Any = None) -> Optional[str]:
    """``source`` with ``legend: true`` declared on each output `readings` names, or None when it names none."""
    keys = readings(source, message)
    block = _outputs_block(source) if keys else None
    if not keys or block is None:
        return None
    body = source[block[0]:block[1]]

    def declared(m: "re.Match[str]") -> str:
        if m.group(2) not in keys:
            return m.group(0)
        open_at = m.group(0).index("{")
        return m.group(0)[:open_at + 1] + " legend: true," + m.group(0)[open_at + 1:]

    return source[:block[0]] + _ENTRY.sub(declared, body) + source[block[1]:]
