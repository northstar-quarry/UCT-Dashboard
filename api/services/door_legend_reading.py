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
* the outputs block is plain: flat `{ ... }` declarations, no comments;
* (2026-12-23, rig set d multi_part-D003, both candidate samples) each reading has a number on the NEWEST bar whenever
  its drawing is on the chart: a program that can return one of them blank (`null`, `undefined`, `NaN`, or a result
  that leaves it out) is left as it was, unless that return only waits for the data to arrive (`x === null`,
  `isNaN(x)`, `bar.index < n`, joined by `||`). Levels drawn for the regular session and blanked after the close
  read "∅" on every after-hours bar while their lines stood on the chart (`_blank_somewhere`);
* each reading carries the script's own name: one whose label is its key, written as the chart names a coded key
  ("H4", "L3"), is named "Line", "Line 2" by the chart (`scriptDrawings.js::coded`), so the program is left as it was
  (`_machine_named`);
* no reading takes a name another output already has, so the settings panel never lists one name twice (`_named_twice`).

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
_TABLE_CALL = re.compile(r"\.\s*(?:table|rows)\s*\(")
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


#: ⭐ the chart's own test of a key "coded past reading" (`app/.../jsLane/scriptDrawings.js::coded`, held equal by
#: tests/test_legend_reading_rework.py): such a key, with a label equal to it, is named by its kind ("Line"), never its label
CODED_KEY = (r"^[A-Za-z]$", r"^[A-Za-z]{1,4}\d+$", r"^(?:[A-Z][a-z]|[a-z][A-Z])$")
_LABEL_TEXT = re.compile(r"""\blabel\s*:\s*(['"])(.*?)\1""")
_COMPUTE_AT = re.compile(r"\bcompute\s*(?::\s*function\s*)?\(")
_BLANK = r"(?:Number\s*\.\s*NaN|null|undefined|NaN)\b"
_RETURN = re.compile(r"\breturn\b")
_DECL = re.compile(r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\{([^{}]*)\}")
#: one term of a condition that only waits for the data to arrive: blank on the first bars, never on the newest
_WARM_UP = re.compile(r"^\s*(?:[^=!<>|&?:]+?\s*={2,3}\s*(?:null|undefined)|(?:null|undefined)\s*={2,3}\s*[^=!<>|&?:]+?"
                      r"|(?:Number\s*\.\s*)?isNaN\s*\([^()]*\)|!\s*(?:Number\s*\.\s*)?isFinite\s*\([^()]*\)"
                      r"|[A-Za-z_$][\w$]*\s*\.\s*index\s*<=?\s*[\w$.]+)\s*$")


def _coded(key: str) -> bool:
    return any(re.match(p, key) for p in CODED_KEY)


def _label_of(spec: str) -> Optional[str]:
    m = _LABEL_TEXT.search(spec)
    return m.group(2) if m else None


def _machine_named(entries: List["re.Match[str]"], keys: List[str]) -> bool:
    """Would the chart name one of these readings by its kind rather than the label the script wrote?"""
    return any(m.group(2) in keys and _label_of(m.group(3)) == m.group(2) and _coded(m.group(2)) for m in entries)


def _named_twice(entries: List["re.Match[str]"], keys: List[str]) -> bool:
    """Does one of these readings carry a name (its label, else its key) that another output of the program carries too?"""
    names = [((_label_of(m.group(3)) or m.group(2)).strip().lower(), m.group(2)) for m in entries]
    return any(n == other and k != k2 for n, k in names if k in keys for other, k2 in names)


def _terms(cond: str) -> List[str]:
    """``cond`` split at its top-level ``||``."""
    out, depth, start = [], 0, 0
    for i, ch in enumerate(cond):
        depth += ch in "([{"
        depth -= ch in ")]}"
        if depth == 0 and cond.startswith("||", i):
            out.append(cond[start:i])
            start = i + 2
    return out + [cond[start:]]


def _guard(text: str, at: int) -> Optional[str]:
    """The condition of the ``if (...)`` directly before the ``return`` at ``at`` (``if (c) return`` or
    ``if (c) { return``), or None when the return stands on its own or after other statements."""
    j = at - 1
    while j >= 0 and text[j].isspace():
        j -= 1
    if j >= 0 and text[j] == "{":
        j -= 1
        while j >= 0 and text[j].isspace():
            j -= 1
    if j < 0 or text[j] != ")":
        return None
    depth, k = 0, j
    while k >= 0:
        depth += text[k] == ")"
        depth -= text[k] == "("
        if depth == 0:
            break
        k -= 1
    if k < 0 or not re.search(r"\bif\s*$", text[:k]):
        return None
    return text[k + 1:j]


def _leaves_blank(literal: str, keys: List[str]) -> bool:
    """Does the object literal's inside leave one of ``keys`` out, or give it a blank?"""
    if "..." in literal:
        return False                                       # a spread may hold it: not ours to judge
    for key in keys:
        k = re.escape(key)
        if re.search(r"(?:^|,)\s*(['\"]?)" + k + r"\1\s*:\s*" + _BLANK, literal.strip()):
            return True
        if not re.search(r"(?:^|,)\s*(['\"]?)" + k + r"\1\s*(?::|,|$)", literal.strip()):
            return True
    return False


def _blank_somewhere(source: str, keys: List[str]) -> bool:
    """Can ``compute`` give one of ``keys`` no number on a bar that is not one of the first bars (see the module's note)?"""
    at = _COMPUTE_AT.search(source)
    if at is None:
        return True
    text = source[at.end():]
    for key in keys:
        k = re.escape(key)
        # set blank, or blank by a condition: `out.h4 = null`, `out['h4'] = null`, `h4: live ? v : null`
        if re.search(r"(?:\.\s*" + k + r"|\[\s*['\"]" + k + r"['\"]\s*\])\s*=(?!=)\s*" + _BLANK, text) or \
                re.search(r"(?:^|[{,\s])(['\"]?)" + k + r"\1\s*:[^,{}\n]*\?[^,{}\n]*:\s*" + _BLANK, text):
            return True
    blanks = {m.group(1) for m in _DECL.finditer(text) if _leaves_blank(m.group(2), keys)}
    for r in _RETURN.finditer(text):
        rest = text[r.end():].lstrip(" \t")
        if rest[:1] == "{":
            close = rest.find("}")
            blank = close < 0 or _leaves_blank(rest[1:close], keys)
        else:
            expr = re.split(r"[;\n}]", rest, maxsplit=1)[0]
            blank = not expr.strip() or re.match(r"\s*" + _BLANK, expr) is not None or \
                any(re.search(r"\b" + re.escape(n) + r"\b", expr) for n in blanks)
        if not blank:
            continue
        cond = _guard(text, r.start())
        if cond is None or not all(_WARM_UP.match(t) for t in _terms(cond)):
            return True
    return False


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
        if named and (_blank_somewhere(source, named) or _machine_named(entries, named) or _named_twice(entries, named)):
            return []
        return named if 1 <= len(named) <= MAX_READINGS else []
    except Exception:                                      # noqa: BLE001 -- a mend never blocks a turn
        return []


#: a sentence that places something in the legend, and one that says it is not there
_IN_LEGEND = re.compile(r"\b(?:in|on)\s+the\s+legend\b|\blegend\s+(?:(?:also|now|then)\s+)?(?:shows?|reads?|lists?|gives?|carries)\b", re.I)
_NOT_THERE = re.compile(r"\b(?:not|no|never|without|can|could|would|if)\b|n't\b|\?\s*$", re.I)


def claimed(source: Any, reply: Any) -> Optional[str]:
    """``source`` with ``legend: true`` on each labelled `value` output the reply says the legend shows, by its whole label
    (stats_table-011: "The legend also shows its value under Short % above" over a value the legend never read); None when
    there is none. ⛔ A label another output carries too, an output that already speaks of the legend, a block that is not
    flat declarations: left alone. Never raises."""
    try:
        if not on() or not isinstance(source, str) or not isinstance(reply, str):
            return None
        said = " \n ".join(s for s in re.split(r"(?<=[.!?])\s+|\n+", reply) if _IN_LEGEND.search(s) and not _NOT_THERE.search(s)).lower()
        block = _outputs_block(source) if said else None
        if block is None:
            return None
        body = source[block[0]:block[1]]
        entries = [] if "//" in body or "/*" in body or _ENTRY.sub("", body).replace(",", "").strip() else list(_ENTRY.finditer(body))
        keys = []
        for m in entries:
            kind, label = _TYPE.search(m.group(3)), (_label_of(m.group(3)) or "").strip()
            if (kind and kind.group(1) == "value" and len(label) > 2 and not _LEGEND_KEY.search(m.group(3))
                    and re.search(r"(?<!\w)" + re.escape(label.lower()) + r"(?!\w)", said)):
                keys.append(m.group(2))
        return _declared(source, keys) if keys and not _machine_named(entries, keys) and not _named_twice(entries, keys) else None
    except Exception:                                      # noqa: BLE001 -- a mend never blocks a turn
        return None


def mend(source: Any, message: Any = None) -> Optional[str]:
    """``source`` with ``legend: true`` declared on each output `readings` names, or None when it names none."""
    return _declared(source, readings(source, message))


def _declared(source: str, keys: List[str]) -> Optional[str]:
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
