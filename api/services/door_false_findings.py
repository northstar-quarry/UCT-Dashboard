"""A FINDING SENDS A BUILD BACK ONLY FOR WHAT THE RUN ACTUALLY SHOWED (2026-12-22, rig run FV2, four measured turns).

In four turns the writer's first build was right, or nearer the ask than what shipped, and a self-check finding that was
false sent it back for a repair that made it worse. Four small causes, one rule: where the door cannot tell (a run shorter
than the history a value needs, a word that names a table's layout), it does not repair on a guess.

  1. `door_table_blanks`: a table of dated events read n/a on the rows dated before the check's first bar, and the writer
     was told to change its defaults; the member's chart holds those years. Rows dated before the run's first bar are not
     counted (`first_day`, `row_before`).
  2. `door_self_verify.member_level_every_bar`: the member's own level was not recognised when the setting was scaled
     (a setting in millions, `bar.input.volM * 1e6`), so a right build was sent back as "fires on nearly every bar"
     (`with_scaled`).
  3. `door_self_verify.repair_note`: a JavaScript writer was sent Pine calls to draw with, and loosened a rare pattern
     until something drew (`drawings_hint`).
  4. `ask_parts.missing`: a part asking for a column per period of an asked table was called missing from a build whose
     table had the columns, because a table's columns are an array in the program and never the word (`layout_dropped`).

Kill switch: `DOOR_FALSE_FINDINGS_FIX=off` restores each of the four. Nothing here raises or calls a model.
"""
from __future__ import annotations

import os
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Sequence, Tuple

ENV = "DOOR_FALSE_FINDINGS_FIX"


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


# ---------------------------------------------------------------- 1. a table row dated before the run's first bar

#: a date bar's time is its ``YYYYMMDD`` integer (`script_server_lane._YMD_MIN`); anything else is seconds or ms
_YMD_MIN, _YMD_MAX = 19000101, 99991231
_ISO_DAY = re.compile(r"(?<!\d)((?:19|20)\d\d)-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?(?!\d)")
_YEAR_CELL = re.compile(r"^(?:19|20)\d\d$")


def first_day(bars: Any) -> Optional[str]:
    """The run's first bar as ``YYYY-MM-DD``; None when it cannot be read (then nothing is withheld)."""
    try:
        t = bars[0].get("t") if bars else None
        if isinstance(t, bool) or not isinstance(t, (int, float)):
            return None
        if isinstance(t, int) and _YMD_MIN <= t <= _YMD_MAX:
            return f"{t // 10000:04d}-{(t // 100) % 100:02d}-{t % 100:02d}"
        d = datetime.fromtimestamp(float(t) / (1000.0 if t >= 1e11 else 1.0), tz=timezone.utc)
        return d.strftime("%Y-%m-%d") if d.year >= 1900 else None
    except Exception:                              # noqa: BLE001
        return None


def row_before(texts: Sequence[Any], first: Optional[str]) -> bool:
    """Is this table row about a time before the run's first bar? True when a cell of the row writes a date
    (``2000-11-06``) or a month (``2000-11``) earlier than the bar's, or the row's first cell is a year before the bar's
    year. Its value needs bars this run does not hold, so its n/a says nothing of the member's chart."""
    try:
        if not on() or not first or not texts:
            return False
        for text in texts:
            for y, m, d in _ISO_DAY.findall(text if isinstance(text, str) else ""):
                if (f"{y}-{m}-{d}" < first) if d else (f"{y}-{m}" < first[:7]):
                    return True
        head = texts[0].strip() if isinstance(texts[0], str) else ""
        return bool(_YEAR_CELL.match(head)) and head < first[:4]
    except Exception:                              # noqa: BLE001
        return False


#: what a mostly-n/a repair is told beside its own detail: the check's run is not the member's chart
HISTORY_DETAIL = ("The member's chart can hold more bars than this run. A value that only needs older bars is right as "
                  "written: never shorten a lookback or swap a date, a name or a number the member gave to fill it.")


# ---------------------------------------------------------------- 2. a setting compared after a constant scale

_NUM = r"\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?"
_IDENT = r"[A-Za-z_$][\w$]*"
_FIELD_T = rf"bar\s*\.\s*(?:open|high|low|close|volume)\b(?:\s*[*/]\s*{_NUM})?"
_SETTING_T = rf"(?:{_NUM}\s*\*\s*)?bar\s*\.\s*input\s*\.\s*\w+(?:\s*[*/]\s*{_NUM})?"
_TERM = rf"(?:{_FIELD_T}|{_SETTING_T}|{_IDENT})"
_SIDE = rf"(?:\(\s*{_TERM}\s*\)|{_TERM})"
_COMPARE = re.compile(rf"({_SIDE})\s*(?<![=<>])(>=?|<=?)(?![=<>])\s*({_SIDE})")
_FIELD_RX = re.compile(rf"bar\s*\.\s*(open|high|low|close|volume)(?:\s*([*/])\s*({_NUM}))?")
_SETTING_RX = re.compile(rf"(?:({_NUM})\s*\*\s*)?bar\s*\.\s*input\s*\.\s*(\w+)(?:\s*([*/])\s*({_NUM}))?")
#: a name given once to a setting or a scaled setting: `const lvl = bar.input.volM * 1e6`
_NAMED = re.compile(rf"\b(?:const|let|var)\s+({_IDENT})\s*=\s*\(?\s*({_SETTING_T})\s*\)?\s*(?=[;,\n]|$)", re.M)
#: a name given once to a bar's own field: `const v = bar.volume`
_NAMED_FIELD = re.compile(rf"\b(?:const|let|var)\s+({_IDENT})\s*=\s*bar\s*\.\s*(open|high|low|close|volume)\s*(?=[;,\n]|$)",
                          re.M)
_FLIPPED = {">": "<", ">=": "<=", "<": ">", "<=": ">="}
#: what may not stand next to a side of the comparison: it would be part of a longer sum or product
_OPERATORS = set("*/+-%.")
_JOINS = _OPERATORS | set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$")


def _joined(rest: str, also: Tuple[str, ...] = ()) -> bool:
    """Does the text next to a side of the comparison continue it? On the same line a letter, a digit or an operator
    does; across a line break only an operator does (a new line that starts with a name is a new statement)."""
    near = rest.lstrip(" \t")[:1]
    if near and near not in "\r\n":
        return near in _JOINS or near in also
    return rest.lstrip()[:1] in _OPERATORS


def _number(text: Optional[str]) -> Optional[float]:
    try:
        return float(text.replace("_", "")) if text else None
    except ValueError:
        return None


def _bare(side: str) -> str:
    side = side.strip()
    return side[1:-1].strip() if side.startswith("(") else side


def _setting(side: str) -> Optional[Tuple[str, float]]:
    m = _SETTING_RX.fullmatch(side)
    if not m:
        return None
    pre, key, op, num = m.groups()
    mult = _number(pre) if pre else 1.0
    if op:
        n = _number(num)
        if not n:
            return None
        mult = mult * n if op == "*" else mult / n
    return (key, mult) if mult and mult > 0 else None


def _field(side: str) -> Optional[Tuple[str, float]]:
    m = _FIELD_RX.fullmatch(side)
    if not m:
        return None
    name, op, num = m.groups()
    n = _number(num) if op else 1.0
    if not n or n <= 0:
        return None
    return name, (n if op == "*" else 1.0 / n) if op else 1.0


def scaled(source: Any) -> List[Tuple[str, str, str, float]]:
    """``(field, op, setting, scale)`` for each comparison of a bar's own field with a setting through a constant:
    `bar.volume > bar.input.volM * 1e6`, `bar.close < bar.input.pct / 100`, `bar.volume / 1e6 > bar.input.volM`,
    brackets round either side, either way round, or the field or the scaled setting under a name of its own
    (`const v = bar.volume`, `const lvl = bar.input.volM * 1e6`). ``scale`` is what one
    unit of the setting is in the field's units. Numeric literals only: a setting times another setting is not read.
    ``source`` is the program with its settings spelled out (`door_repair_choice.settings_spelled_out`)."""
    out: List[Tuple[str, str, str, float]] = []
    try:
        if not on() or not isinstance(source, str):
            return []
        named: Dict[str, Tuple[str, float]] = {}
        fields: Dict[str, Tuple[str, float]] = {}
        once = lambda name: len(re.findall(rf"(?<![\w$.]){re.escape(name)}\s*=(?![=>])", source)) == 1   # noqa: E731
        for m in _NAMED.finditer(source):
            name, got = m.group(1), _setting(m.group(2).strip())
            if got and once(name):
                named[name] = got
        for m in _NAMED_FIELD.finditer(source):
            if once(m.group(1)):
                fields[m.group(1)] = (m.group(2), 1.0)
        for m in _COMPARE.finditer(source):
            if _joined(source[:m.start()][::-1]) or _joined(source[m.end():], ("(", "[")):
                continue
            left, op, right = _bare(m.group(1)), m.group(2), _bare(m.group(3))
            for a, b, way in ((left, right, op), (right, left, _FLIPPED[op])):
                fld, setting = (_field(a) or fields.get(a)), (_setting(b) or named.get(b))
                if not fld or not setting:
                    continue
                scale = setting[1] / fld[1]
                if a in fields or b in named or abs(scale - 1.0) > 1e-12:
                    out.append((fld[0], way, setting[0], scale))
    except Exception:                              # noqa: BLE001 -- nothing is read: the plain comparisons stand
        return []
    return out


def with_scaled(source: Any, plain: Sequence[Tuple[str, str, str]]) -> List[Tuple[str, str, str, float]]:
    """The comparisons `member_level_every_bar` reads, each with its scale: the plain ones at 1, and each scaled one
    (`scaled`) in place of the plain reading of the same comparison. Off: the plain ones, as they were."""
    more = scaled(source)
    seen = {(f, op, k) for f, op, k, _ in more}
    return [(f, op, k, 1.0) for f, op, k in plain if (f, op, k) not in seen] + more


# ---------------------------------------------------------------- 3. the drawings repair, in the lane's own calls

#: what a JavaScript drawings repair is told (`api/data/script_lane_contract.md`: a `marker` output, `bar.label`,
#: `bar.line`, `bar.box`). The Pine wording of `door_self_verify.DRAWINGS_REPAIR_HINT` reached a JavaScript writer, which
#: then loosened a rare pattern's rule until something drew.
JS_DRAWINGS_REPAIR_HINT = (
    "A mark on the bars where something happens is a `marker` output; a callout, a trendline or a zone is bar.label, "
    "bar.line or bar.box called under the condition. Keep the member's detection rule and its numbers exactly as "
    "stated, never loosened so that something draws: if the rule is simply rare on these bars, send the same build "
    "unchanged and say so in `reply`.")


def drawings_hint(lane: Any, pine: str) -> str:
    """The drawings repair for this lane: the JavaScript wording for the JavaScript writer, ``pine`` for any other."""
    return JS_DRAWINGS_REPAIR_HINT if lane == "js" and on() else pine


# ---------------------------------------------------------------- 4. a part that names a table's layout

#: words that say how a table is laid out. A program builds its columns as an array of cells and never writes the word,
#: so its absence says nothing once the program draws a table
LAYOUT_WORDS = frozenset(("column", "columns", "cell", "cells", "rows"))
_DRAWS_TABLE = re.compile(r"\bbar\s*\.\s*(?:table|rows)\s*\(|\btable\s*\.\s*(?:new|cell)\s*\(")
#: the ask itself is for a table: "volume as columns" and "where each new column began" are not a table's columns
_ASKS_TABLE = re.compile(r"\b(?:table|heatmap|grid|matrix)\b", re.I)


def layout_dropped(own: Sequence[str], code: Any, message: Any) -> Optional[List[str]]:
    """A part's own words without the table-layout words, when the member asked for a table and the program draws one;
    None when nothing is left to look for (the part is then not judged: what a table's columns hold is not in the
    program's words). ``own`` unchanged when no table was asked for, when the program draws none, and when off."""
    try:
        if (not on() or not isinstance(code, str) or not _DRAWS_TABLE.search(code)
                or not _ASKS_TABLE.search(message if isinstance(message, str) else "")):
            return list(own)
        kept = [w for w in own if w not in LAYOUT_WORDS]
        return kept or (None if own else [])
    except Exception:                              # noqa: BLE001
        return list(own)
