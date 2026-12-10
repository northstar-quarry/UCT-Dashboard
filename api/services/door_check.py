"""PIPELINE STEP 5, CHECK AGAINST SPEC (plan `PLAN-capable-of-anything-2026-12-10`).

`door_self_verify` checks a build's HEALTH (plots move, signals fire). This checks it against the ASK: for every part
of the turn's intent spec (`door_spec`):

  * ``operand-missing``   each operand the part's conditions read is in the build: the bar series, each past value
                          (``volume[1]``), each identity function (an average's kind, an oscillator) and each other
                          symbol, traced structurally (a formula tree is walked; Pine and JavaScript are read as tokens
                          with comments removed);
  * ``number-missing``    each number the MEMBER gave is in the build (4% as 4, 0.04, 1.04 or 0.96 ...);
  * ``not-editable``      each number or colour the build uses for a parameter is an editable input (Pine
                          ``input.*``, JavaScript ``inputs``; every literal of a formula tree is a setting already);
  * ``visual-missing``    each visual the spec names is declared by the build (a marker, a background, boxes, a
                          gradient ...);
  * ``visual-not-drawn``  and, when the run on the chart's bars is there (`door_self_verify.Verdict.record`), it drew.

Each finding carries a precise repair sentence ("the ask's rule `volume > volume[1]` is not in the build: it never
reads the prior bar's volume"). PRECISION OVER RECALL: anything the checker cannot judge (an unknown function, an
operand in words) says nothing, because in ``DOOR_SPEC=check`` a finding costs the member a repair round.

Wiring (``DOOR_SPEC=check`` only): `spec_findings(lane, built, ...)` gives the findings CONFIDENT enough to repair
(`confidence`: the member's own words name what is missing); each lane sends them to the model as ONE repair
(`repair_note`) and keeps the repaired build only when `keeps_repair` says it passes the check AND runs, the original
build otherwise. ⛔ A finding is NEVER shown to the member. ⛔ NEVER RAISES.
"""
from __future__ import annotations

import json
import logging
import math
import re
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, Mapping, Optional, Set, Tuple

logger = logging.getLogger(__name__)

SERIES = frozenset({"open", "high", "low", "close", "volume", "hl2", "hlc3", "ohlc4"})

#: (2026-12-10) WHICH FUNCTIONS ARE TRACED is not a hand list: a function is traced when the formula lane's own
#: vocabulary (`ast_interpret.FN` / `FN_PINE`) holds it, so the checker knows what a build can call. A build satisfies it
#: by the same name or a variant of it (`atrPine`). A window function over a DERIVED series (an average of up days) is
#: not traced: it has many honest shapes (a sum over a length).
#: past-value fallbacks for a window read: a build may write the window by its own extreme
WINDOW_FALLBACK: Dict[str, frozenset] = {
    "highest": frozenset({"max", "highestbars", "pivothigh", "cummax"}),
    "lowest": frozenset({"min", "lowestbars", "pivotlow", "cummin"}),
    "stdev": frozenset({"dev", "variance"}),
}


def known_funcs() -> frozenset:
    """The formula lane's function names, lower-cased (derived from `ast_interpret`). Empty when it cannot be read."""
    global _KNOWN
    if _KNOWN is None:
        try:
            from api.services import ast_interpret
            names = set(getattr(ast_interpret, "FN", {}) or {}) | set(getattr(ast_interpret, "FN_PINE", {}) or {})
            _KNOWN = frozenset(n.lower() for n in names if isinstance(n, str))
        except Exception:                          # noqa: BLE001
            _KNOWN = frozenset()
    return _KNOWN


_KNOWN: Optional[frozenset] = None
_READS: Optional[Dict[str, str]] = None


def registry_reads() -> Dict[str, str]:
    """``{read id: its name}`` for every served data read the capability registry lists (its breadth series and the
    reads of its served topics): a build reading one of these reads UCT's own series. {} when the registry cannot be
    read. Derived, never hand-listed (`capability_registry`, generated from the data store)."""
    global _READS
    if _READS is None:
        try:
            from api.services import capability_registry
            data = capability_registry.registry().get("data") or {}
            out: Dict[str, str] = {}
            for b in data.get("breadth") or []:
                if isinstance(b, Mapping) and b.get("id"):
                    out[str(b["id"]).upper()] = str(b.get("name") or "")
            for t in data.get("served_topics") or []:
                for r in (t.get("reads") or []) if isinstance(t, Mapping) else []:
                    out.setdefault(str(r).upper(), str(t.get("what") or ""))
            _READS = out
        except Exception:                          # noqa: BLE001
            _READS = {}
    return _READS


def _served_topics() -> List[Tuple[Any, Set[str]]]:
    try:
        from api.services import capability_registry
        out = []
        for t in (capability_registry.registry().get("data") or {}).get("served_topics") or []:
            if isinstance(t, Mapping) and t.get("words"):
                out.append((re.compile(t["words"], re.I), {str(r).upper() for r in t.get("reads") or []}))
        return out
    except Exception:                              # noqa: BLE001
        return []

#: spec visual kind -> the build's visual kinds that honour it
VISUAL_OK: Dict[str, frozenset] = {
    "line": frozenset({"line", "histogram", "area", "level"}),
    "histogram": frozenset({"histogram", "line"}),          # columns vs a line is a style, not a missing part
    "marker": frozenset({"marker", "label"}),
    "label": frozenset({"label", "marker_text"}),
    "background": frozenset({"background"}),
    "bar_colour": frozenset({"bar_colour"}),
    "gradient": frozenset({"gradient"}),
    "level": frozenset({"level", "line"}),
    "fill": frozenset({"fill"}),
    "table": frozenset({"table"}),
    "box": frozenset({"box"}),
    "line_drawing": frozenset({"line_drawing", "polyline", "line"}),
    "polyline": frozenset({"polyline", "line_drawing", "line"}),
}
#: what a visual kind is called in a finding
VISUAL_WORDS = {"line": "a line", "histogram": "columns (a histogram)", "marker": "markers on the signal bars",
                "label": "text labels", "background": "background shading", "bar_colour": "coloured candles",
                "gradient": "a colour gradient that blends with the value", "level": "a horizontal level",
                "fill": "a fill between lines", "table": "a table", "box": "boxes", "line_drawing": "drawn lines",
                "polyline": "a drawn path (zigzag/polyline)"}

#: numbers too common to say anything (a scale, a boolean, a percent base)
TRIVIAL = frozenset({0.0, 1.0, -1.0, 100.0})
#: the units of a member's number the build must hold (a count or a time of day has too many equivalent shapes)
NUMBER_UNITS = frozenset({"bars", "days", "percent", "multiple", "price", "points"})
#: the units of a chosen number that must be a setting (a length, a threshold in percent or multiples)
INPUT_UNITS = frozenset({"bars", "days", "percent", "multiple"})
#: the series whose absence is a missing part by itself (the classic: "on volume" built without volume). A build that
#: reads the high through another shape (a highest of the close, a served 52-week high) is a reading, not a miss.
REQUIRED_SERIES = frozenset({"volume"})
#: visuals whose run count says something: a drawing that left nothing on the bars (a marker that never fired is
#: `door_self_verify.check_events`'s, and may be a rare event)
DRAWN_KINDS = frozenset({"label", "box", "line_drawing", "polyline", "table"})


@dataclass
class Finding:
    code: str
    part: str
    detail: str
    #: what the finding rests on, for its confidence (`confidence`): ``(kind, value)`` such as ``("func", "ema")``,
    #: ``("number", "50")`` or ``("visual", "gradient")``; ``("", "")`` for a finding no member word can back
    basis: Tuple[str, str] = ("", "")


@dataclass
class Artifact:
    """A build, reduced to what a spec can be traced against."""
    lane: str
    #: a formula PATCH seen without the definition it changes: what it does not show cannot be judged
    partial: bool = False
    funcs: Set[str] = field(default_factory=set)
    series: Set[str] = field(default_factory=set)
    lags: Set[Tuple[str, int]] = field(default_factory=set)
    numbers: List[float] = field(default_factory=list)
    editable: List[float] = field(default_factory=list)
    colours: List[str] = field(default_factory=list)
    editable_colours: List[str] = field(default_factory=list)
    visuals: Set[str] = field(default_factory=set)
    text: str = ""
    #: the served data reads the build uses that the capability registry names (`UCTA50`, `ADD`): `registry_reads`
    reads: Set[str] = field(default_factory=set)
    #: the names a script ASSIGNS or declares (`adx = ...`, `const highestHigh`): a function computed by hand
    assigned: Set[str] = field(default_factory=set)
    #: what each visual is drawn as, for `door_describe`: [{kind, label, colour}]
    drawn: List[Dict[str, Any]] = field(default_factory=list)


# ── operands ───────────────────────────────────────────────────────────────────────────────────────────────────────────

_TOKEN = re.compile(r"\$?[A-Za-z_][\w.]*|\d+(?:\.\d+)?|\[\s*\d+\s*\]|[(),]")


def _canon(name: str) -> str:
    name = name.lower()
    for prefix in ("bar.ta.", "ta.", "math.", "request.", "bar."):
        if name.startswith(prefix):
            name = name[len(prefix):]
    return name


@dataclass
class Needs:
    funcs: Set[str] = field(default_factory=set)
    series: Set[str] = field(default_factory=set)
    lags: Set[Tuple[str, int]] = field(default_factory=set)
    symbols: Set[str] = field(default_factory=set)


def needs_of(operand: Any) -> Needs:
    """What one spec operand reads, in the operand notation `door_spec.OPERAND_GRAMMAR` asks for."""
    out = Needs()
    if not isinstance(operand, str):
        return out
    for m in re.finditer(r"\bsym\(\s*([A-Za-z0-9.:^!_-]{1,24})\s*\)", operand):
        sym = m.group(1).upper().split(":")[-1]
        if len(sym) >= 2:                          # a one-letter placeholder (`sym(X)`) names nothing
            out.symbols.add(sym)
    toks = _TOKEN.findall(re.sub(r"\bsym\([^)]*\)", "", operand))
    for i, t in enumerate(toks):
        nxt = toks[i + 1] if i + 1 < len(toks) else ""
        if t.startswith("$") or t[0].isdigit() or t in "()," or t.startswith("["):
            continue
        name = _canon(t)
        if nxt == "(":
            # traced only over a plain source (`ema(close, 21)`, `atr(14)`), never over a derived series
            after = toks[i + 2:i + 4]
            if not after or after[0] in (")",) or (after[0].lower() in SERIES | {"$"} or after[0].startswith("$")
                                                    or after[0][0].isdigit()) and (len(after) < 2 or after[1] in (",", ")")):
                out.funcs.add(name)
        elif name in SERIES:
            out.series.add(name)
            if nxt.startswith("["):
                n = int(nxt.strip("[] "))
                if n > 0:
                    out.lags.add((name, n))
    return out


# ── the build, reduced ─────────────────────────────────────────────────────────────────────────────────────────────────

def _walk(node: Any, art: Artifact) -> None:
    if isinstance(node, list):
        for x in node:
            _walk(x, art)
        return
    if not isinstance(node, Mapping):
        return
    kind, name = node.get("type"), node.get("name")
    if kind == "series" and isinstance(name, str):
        art.series.add(name.lower())
    elif kind in ("call", "op") and isinstance(name, str):
        art.funcs.add(_canon(name))
        if kind == "call":
            art.funcs |= _expanded_funcs(name, node.get("args") or [])
    elif kind == "num" and isinstance(node.get("value"), (int, float)) and not isinstance(node.get("value"), bool):
        art.numbers.append(float(node["value"]))
        art.editable.append(float(node["value"]))
    if kind == "sym" and isinstance(node.get("value"), str):
        art.reads.add(node["value"].upper())
    if kind == "offset" and isinstance(node.get("value"), (int, float)) and not isinstance(node.get("value"), bool):
        # a bar offset is a number of the build (`close[10]`: "sell 10 days later" is in it)
        art.numbers.append(float(node["value"]))
    if kind == "offset" and isinstance(node.get("value"), int):
        for a in node.get("args") or []:
            if isinstance(a, Mapping) and a.get("type") == "series" and isinstance(a.get("name"), str):
                art.lags.add((a["name"].lower(), int(node["value"])))
            elif isinstance(a, Mapping):
                art.lags.add(("*", int(node["value"])))   # a past value of a derived series or another symbol
    if kind == "call" and isinstance(name, str) and _canon(name) in ("change", "rising", "falling"):
        args = node.get("args") or []
        if args and isinstance(args[0], Mapping) and args[0].get("type") == "series":
            n = 1
            if len(args) > 1 and isinstance(args[1], Mapping) and args[1].get("type") == "num":
                n = int(args[1].get("value") or 1)
            art.lags.add((str(args[0].get("name")).lower(), n))
    for v in node.values():
        if isinstance(v, (list, Mapping)):
            _walk(v, art)


def _expanded_funcs(name: str, args: List[Any]) -> Set[str]:
    """The functions a library call is written out to (`call_expansions`, the browser's exact closed forms):
    ``bbLower`` computes ``sma`` and ``stdev``, ``kcUpper`` an ``ema`` and an ``atr``. Derived from the expansion
    itself, so a new composite needs no row here. set() for a call that is no expansion. Never raises."""
    try:
        from api.services import call_expansions
        row = call_expansions.CALL_EXPANSIONS.get(name)
        if row is None:
            return set()
        lo, hi, _sig, build = row
        tree = None
        for trial in (list(args), [{"type": "series", "name": "close"}, {"type": "num", "value": 20},
                                   {"type": "num", "value": 2}][:hi]):
            if lo <= len(trial) <= hi:
                try:
                    tree = build(trial)
                except Exception:                  # noqa: BLE001
                    tree = None
            if tree is not None:
                break
        inner = Artifact("formula")
        if tree is not None:
            _walk(tree, inner)
        return inner.funcs
    except Exception:                              # noqa: BLE001
        return set()


_HEX = re.compile(r"#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?\b|#[0-9a-fA-F]{3}\b")


def from_formula(envelope: Any, working: Any = None) -> Artifact:
    """A formula patch (and, for an edit, the working definition it changes)."""
    art = Artifact("formula")
    ops = envelope.get("ops") if isinstance(envelope, Mapping) else None
    for op in ops or []:
        if not isinstance(op, Mapping):
            continue
        _walk(op, art)
        kind = op.get("op")
        if kind == "create":
            for inp in op.get("inputs") or []:
                if isinstance(inp, Mapping) and isinstance(inp.get("default"), (int, float)):
                    art.numbers.append(float(inp["default"]))
                    art.editable.append(float(inp["default"]))
            for o in op.get("outputs") or []:
                if isinstance(o, Mapping) and not o.get("hidden"):
                    art.visuals.add("line")
                    art.drawn.append({"kind": "line", "label": o.get("label") or o.get("key"), "colour": o.get("color")})
        elif kind == "add_output" and not op.get("hidden"):
            art.visuals.add("line")
            art.drawn.append({"kind": "line", "label": op.get("label") or op.get("key"), "colour": op.get("color")})
        elif kind == "set_marker":
            art.visuals.update({"marker"} | ({"label"} if op.get("text") or op.get("textFrom") else set()))
            art.drawn.append({"kind": "marker", "label": op.get("output"), "colour": op.get("color"),
                              "shape": op.get("shape")})
        elif kind == "set_style":
            if op.get("style") == "histogram":
                art.visuals.add("histogram")
            if isinstance(op.get("color"), str):
                art.drawn.append({"kind": "style", "label": op.get("output"), "colour": op.get("color")})
        elif kind == "set_levels":
            art.visuals.add("level")
            for v in op.get("values") or []:
                val = v.get("value") if isinstance(v, Mapping) else v
                if isinstance(val, (int, float)) and not isinstance(val, bool):
                    art.numbers.append(float(val))
                    art.editable.append(float(val))
        elif kind in ("set_paint", "set_color_states", "set_color_rule"):
            channel = op.get("channel")
            art.visuals.add("background" if channel == "bgcolor" else "bar_colour" if channel == "barcolor"
                            else "coloured_line")
            if op.get("ramp"):
                art.visuals.add("gradient")
            art.drawn.append({"kind": {"bgcolor": "background", "barcolor": "bar_colour"}.get(channel, "colour"),
                              "label": op.get("output"), "colour": op.get("color") or op.get("ramp")})
        elif kind == "set_fill":
            art.visuals.add("fill")
        elif kind == "set_table":
            art.visuals.add("table")
        elif kind == "request_alert":
            art.visuals.add("alert")
    if isinstance(working, Mapping):
        _walk(working.get("plots") or [], art)
        compute = working.get("compute") if isinstance(working.get("compute"), Mapping) else {}
        _walk(compute.get("trees") or {}, art)        # the working formula's own trees (the plots hold styles only)
    art.partial = not any(isinstance(o, Mapping) and o.get("op") == "create" for o in ops or []) \
        and not isinstance(working, Mapping)
    try:
        art.text = json.dumps(list(ops or []) + ([working] if isinstance(working, Mapping) else []), default=str)
    except (TypeError, ValueError):
        art.text = ""
    art.colours = [c.lower() for c in _HEX.findall(art.text)]
    art.editable_colours = list(art.colours)          # a formula's colours are its style settings
    return _finished(art)


def _strip_comments(source: str, lane: str) -> str:
    if lane == "js":
        source = re.sub(r"/\*.*?\*/", " ", source, flags=re.S)
    return "\n".join(_cut_line_comment(line) for line in source.splitlines())


def _cut_line_comment(line: str) -> str:
    """The line without its ``//`` comment (a ``//`` inside a quoted string is kept)."""
    quote = None
    for i, ch in enumerate(line):
        if quote:
            if ch == quote and line[i - 1] != "\\":
                quote = None
        elif ch in "'\"`":
            quote = ch
        elif line.startswith("//", i):
            return line[:i]
    return line


_NUM = re.compile(r"(?<![\w.#])-?\d+(?:\.\d+)?(?![\w.])")
_CALL = re.compile(r"([A-Za-z_][\w.]*)\s*\(")


def _numbers(code: str) -> List[float]:
    return [float(x) for x in _NUM.findall(code)]


def from_pine(source: Any) -> Artifact:
    art = Artifact("pine")
    code = _strip_comments(source if isinstance(source, str) else "", "pine")
    no_str = re.sub(r'"[^"\n]*"', '""', code)
    art.text = code
    art.funcs = {_canon(m.group(1)) for m in _CALL.finditer(no_str)}
    words = set(re.findall(r"[A-Za-z_]\w*", no_str))
    art.series = {w for w in words if w in SERIES}
    for m in re.finditer(r"\b(open|high|low|close|volume|hl2|hlc3|ohlc4)\s*\[\s*(\d+)\s*\]", no_str):
        art.lags.add((m.group(1), int(m.group(2))))
    for m in re.finditer(r"\bta\.(change|rising|falling|roc|mom)\s*\(\s*(open|high|low|close|volume)\b\s*(?:,\s*(\d+))?",
                         no_str):
        art.lags.add((m.group(2), int(m.group(3) or 1)))
    art.numbers = _numbers(no_str)
    for m in re.finditer(r"\binput(?:\.(?:int|float|source|price|bool|string|color|timeframe|session|symbol))?\s*\(",
                         no_str):
        head = no_str[m.end():m.end() + 160]
        first = re.match(r"\s*(?:defval\s*=\s*)?(-?\d+(?:\.\d+)?)", head)
        if first:
            art.editable.append(float(first.group(1)))
        col = re.match(r"\s*(?:defval\s*=\s*)?(color\.\w+|#[0-9a-fA-F]{3,8}|color\.rgb\([^)]*\))", head)
        if col:
            art.editable_colours.append(col.group(1).lower())
    art.colours = [c.lower() for c in re.findall(r"color\.(?!new\b|rgb\b|from_gradient\b|t\b|r\b|g\b|b\b)\w+", code)]
    art.colours += [c.lower() for c in _HEX.findall(code)]
    calls = art.funcs
    if calls & {"plotshape", "plotchar", "plotarrow"}:
        art.visuals.add("marker")
        if re.search(r"\bplot(?:shape|char)\s*\([^\n]*\btext\s*=", no_str):
            art.visuals.add("marker_text")
    if "plot" in calls:
        art.visuals.add("line")
        if re.search(r"plot\.style_(?:columns|histogram)", no_str):
            art.visuals.add("histogram")
    for fn, kind in (("bgcolor", "background"), ("barcolor", "bar_colour"), ("plotcandle", "bar_colour"),
                     ("hline", "level"), ("fill", "fill"), ("label.new", "label"), ("box.new", "box"),
                     ("line.new", "line_drawing"), ("polyline.new", "polyline"), ("table.new", "table"),
                     ("from_gradient", "gradient"), ("alertcondition", "alert"), ("alert", "alert")):
        if re.search(r"\b" + re.escape(fn) + r"\s*\(", no_str):
            art.visuals.add(kind)
    for m in re.finditer(r"\bplot(shape|char|arrow)?\s*\(([^\n]*)", no_str):
        args = m.group(2)
        title = re.search(r'title\s*=\s*"([^"]*)"', code[m.start():m.start() + 400])
        colour = re.search(r"color\s*=\s*(color\.\w+|#[0-9a-fA-F]{6,8})", args)
        art.drawn.append({"kind": "marker" if m.group(1) else "line", "label": title.group(1) if title else None,
                          "colour": colour.group(1) if colour else None})
    return _finished(art)


def from_js(source: Any) -> Artifact:
    art = Artifact("js")
    code = _strip_comments(source if isinstance(source, str) else "", "js")
    art.text = code
    art.funcs = {_canon(m.group(1).split(".")[-1]) for m in _CALL.finditer(code)}
    for s in SERIES:
        if re.search(r"\bbar\s*\.\s*" + s + r"\b|['\"]" + s + r"['\"]", code):
            art.series.add(s)
    for m in re.finditer(r"\bpast\s*\(\s*['\"](\w+)['\"]\s*(?:,\s*(\d+))?\s*\)", code):
        art.lags.add((m.group(1).lower(), int(m.group(2) or 1)))
    for m in re.finditer(r"\bta\s*\.\s*(change|rising|falling|roc|mom)\s*\(\s*['\"](\w+)['\"]\s*(?:,\s*(\d+))?", code):
        art.lags.add((m.group(2).lower(), int(m.group(3) or 1)))
    art.numbers = _numbers(re.sub(r"(['\"`])(?:(?!\1).)*\1", "''", code))
    block = re.search(r"\binputs\s*:\s*\{", code)
    if block:
        depth, i = 1, block.end()
        while i < len(code) and depth:
            depth += {"{": 1, "}": -1}.get(code[i], 0)
            i += 1
        inputs = code[block.end():i]
        art.editable = [float(x) for x in re.findall(r"\bdefault\s*:\s*(-?\d+(?:\.\d+)?)", inputs)]
        art.editable_colours = [c.lower() for c in re.findall(r"\bdefault\s*:\s*['\"](#[0-9a-fA-F]{3,8}|\w+)['\"]",
                                                              inputs)]
    art.colours = [c.lower() for c in _HEX.findall(code)]
    for m in re.finditer(r"(\w+)\s*:\s*\{\s*type\s*:\s*['\"](\w+)['\"]([^}]*)\}", code):
        t, rest = m.group(2), m.group(3)
        kind = {"line": "line", "step": "line", "area": "line", "histogram": "histogram", "marker": "marker",
                "arrow": "marker", "background": "background", "barcolor": "bar_colour", "candles": "bar_colour",
                "fill": "fill", "hline": "level"}.get(t)
        if kind:
            art.visuals.add(kind)
            if kind == "histogram":
                art.visuals.add("line")
            if kind == "marker" and re.search(r"\btext\s*:", rest):
                art.visuals.add("marker_text")
            label = re.search(r"label\s*:\s*['\"]([^'\"]*)['\"]", rest)
            colour = re.search(r"color\s*:\s*['\"]([^'\"]*)['\"]", rest)
            art.drawn.append({"kind": kind, "label": label.group(1) if label else m.group(1),
                              "colour": colour.group(1) if colour else None})
        if re.search(r"\bbarColor\s*:\s*true", rest):
            art.visuals.add("coloured_line")
    for fn, kind in (("label", "label"), ("box", "box"), ("line", "line_drawing"), ("table", "table"),
                     ("alert", "alert"), ("polyline", "polyline")):
        if re.search(r"\bbar\s*\.\s*" + fn + r"\s*\(", code):
            art.visuals.add(kind)
    if (art.visuals & {"background", "bar_colour", "coloured_line"}
            and re.search(r"\b(rgb|rgba|hsl|hsla)\s*\(|\b\w*(gradient|lerp|interpolat|blend|mix)\w*\s*\(", code, re.I)):
        art.visuals.add("gradient")
    return _finished(art)


_ASSIGNED = re.compile(r"(?:^|[\s;{(,])(?:(?:const|let|var|varip|float|int|bool|series|simple)\s+)*([A-Za-z_]\w*)\s*"
                       r"(?::=|=(?![=>]))", re.M)
_DECLARED = re.compile(r"\bfunction\s+([A-Za-z_]\w*)|^\s*([A-Za-z_]\w*)\s*\([^)\n]*\)\s*=>", re.M)
_QUOTED_ID = re.compile(r"['\"]([A-Za-z0-9.:_!^-]{2,32})['\"]")


def _finished(art: Artifact) -> Artifact:
    """What every lane's reading shares: the served reads the build uses (a formula's `sym` nodes; a script's quoted
    ids the capability registry names), the numbers those reads carry in their own names ("% above 200-day MA" holds
    200), and, for a script, the names it computes by hand and the window extremes a loop computes."""
    served = registry_reads()
    if art.lane in ("pine", "js"):
        art.reads |= {m.upper() for m in _QUOTED_ID.findall(art.text) if m.upper() in served}
        code = art.text
        art.assigned = {(a or b).lower() for a, b in _DECLARED.findall(code)} | {
            m.lower() for m in _ASSIGNED.findall(code)}
        # a loop over past bars that keeps the larger / smaller value IS a highest / lowest written by hand
        if (re.search(r"\b(?:for|while)\s*\(|\bfor\s+\w+\s*=", code) and re.search(r"[^=<>!]\s[<>]=?\s", code)
                and re.search(r"\b(?:high|low|close)\b", code)):
            art.funcs |= {"max", "min"}
    for r in art.reads & set(served):
        art.numbers += [float(n) for n in re.findall(r"\d+(?:\.\d+)?", served[r])]
    return art


def artifact_of(lane: str, built: Any, working: Any = None) -> Artifact:
    if lane == "pine":
        return from_pine(built)
    if lane == "js":
        return from_js(built)
    return from_formula(built, working)


# ── numbers and colours ────────────────────────────────────────────────────────────────────────────────────────────────

def _forms(value: float, unit: Optional[str]) -> List[float]:
    """The ways a build may write one spec number: 4 percent is 4, 0.04, 1.04, 0.96, 104 or 96."""
    out = [value]
    if unit == "percent" or unit is None:
        out += [value / 100.0, 1 + value / 100.0, 1 - value / 100.0, 100 + value, 100 - value]
    if unit == "multiple":
        out += [value * 100.0, (value - 1) * 100.0, value - 1]
    return out


def _has(numbers: Iterable[float], forms: Iterable[float]) -> bool:
    nums = list(numbers)
    for f in forms:
        for n in nums:
            if math.isclose(n, f, rel_tol=1e-6, abs_tol=1e-9):
                return True
    return False


_COLOUR_HUES = {"red": 0, "orange": 30, "yellow": 55, "lime": 100, "green": 120, "teal": 175, "aqua": 180,
                "cyan": 180, "blue": 225, "navy": 240, "purple": 280, "fuchsia": 300, "magenta": 300, "pink": 330,
                "maroon": 0, "olive": 60}
_NEUTRAL = {"white", "black", "gray", "grey", "silver"}


def _hue(colour: str) -> Optional[Tuple[float, float]]:
    """``(hue in degrees, saturation 0..1)`` of a named or hex colour, or None."""
    c = colour.strip().lower().replace("color.", "")
    if c in _COLOUR_HUES:
        return float(_COLOUR_HUES[c]), 1.0
    if c in _NEUTRAL:
        return 0.0, 0.0
    m = re.fullmatch(r"#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})", c)
    if not m:
        return None
    h = m.group(1)
    if len(h) == 3:
        h = "".join(ch * 2 for ch in h)
    r, g, b = (int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4))
    mx, mn = max(r, g, b), min(r, g, b)
    if mx - mn < 0.12:
        return 0.0, 0.0
    d = mx - mn
    if mx == r:
        hue = 60 * (((g - b) / d) % 6)
    elif mx == g:
        hue = 60 * ((b - r) / d + 2)
    else:
        hue = 60 * ((r - g) / d + 4)
    return hue, d / mx if mx else 0.0


def colour_matches(asked: str, built: str) -> bool:
    a, b = _hue(asked), _hue(built)
    if a is None or b is None:
        return asked.strip().lower().replace("color.", "") == built.strip().lower().replace("color.", "")
    if a[1] == 0.0 or b[1] == 0.0:
        return a[1] == b[1]
    diff = abs(a[0] - b[0]) % 360
    return min(diff, 360 - diff) <= 35


# ── the check ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def _params(part: Mapping[str, Any]) -> Dict[str, Mapping[str, Any]]:
    return {str(p.get("name")): p for p in part.get("parameters") or [] if isinstance(p, Mapping)}


def _operands(part: Mapping[str, Any]) -> List[str]:
    ops = []
    for c in part.get("conditions") or []:
        if isinstance(c, Mapping):
            ops += [c.get("left"), c.get("right")]
    ops.append(part.get("expression"))
    return [o for o in ops if isinstance(o, str) and o.strip()]


def _rule_text(part: Mapping[str, Any]) -> str:
    conds = [c for c in part.get("conditions") or [] if isinstance(c, Mapping)]
    if conds:
        return " and ".join(f"{c.get('left')} {c.get('comparator')} {c.get('right') or ''}".strip() for c in conds)
    return str(part.get("expression") or part.get("what") or part.get("id"))


def _checked_parts(spec: Mapping[str, Any]) -> List[Mapping[str, Any]]:
    """The parts the build must hold: all of a new build's; only an edit's new or changed parts."""
    parts = [p for p in spec.get("parts") or [] if isinstance(p, Mapping) and p.get("possible") is not False]
    if spec.get("kind") == "edit":
        return [p for p in parts if p.get("status") in ("new", "changed")]
    return [p for p in parts if p.get("status") != "removed"]


_SERIES_WORDS = {"open": "the open", "high": "the high", "low": "the low", "close": "the close",
                 "volume": "volume", "hl2": "hl2", "hlc3": "hlc3", "ohlc4": "ohlc4"}


def check(spec: Any, art: Artifact, record: Optional[Mapping[str, Any]] = None) -> List[Finding]:
    """Every finding of ``art`` against ``spec`` (and the run's ``record`` when there is one). [] for no spec, a
    question or an impossible ask with nothing buildable. Never raises."""
    try:
        return _check(spec, art, record)
    except Exception:                               # noqa: BLE001
        logger.exception("[door-check] check failed")
        return []


def _self_lags(part: Mapping[str, Any]) -> Set[Tuple[str, int]]:
    """The past values a part compares a series WITH ITSELF to (``volume > volume[1]``): the one lag shape whose
    absence is a missing rule. A lag inside a larger expression (a return, a count of closes) has many builds."""
    out: Set[Tuple[str, int]] = set()
    for c in part.get("conditions") or []:
        if not isinstance(c, Mapping):
            continue
        left, right = needs_of(c.get("left")), needs_of(c.get("right"))
        for a, b in ((left, right), (right, left)):
            if len(a.series) == 1 and not a.funcs and not a.lags and not b.funcs and len(b.lags) == 1 \
                    and next(iter(b.lags))[0] in a.series:
                out |= b.lags
    return out


def _has_func(name: str, funcs: Set[str], assigned: Iterable[str] = ()) -> bool:
    """A build computes ``name``: the same name, a variant of it (`atrPine`), a window fallback, or (a script) a value
    it computes BY HAND under that name (`adx = ta.rma(dx, len)`, `const highestHigh = ...`)."""
    return (any(f == name or f.startswith(name) for f in funcs) or bool(WINDOW_FALLBACK.get(name, frozenset()) & funcs)
            or any(a == name or a.startswith(name) or a.endswith(name) for a in assigned))


_WORD = re.compile(r"[a-z]{4,}")
_STOP = frozenset({"with", "from", "that", "this", "index", "line", "less"})


def _names_the_topic(words: str, read: str) -> bool:
    """Do the ask's ``words`` name what ``read`` is (a served topic's own words match them, or the read's registry name
    shares its numbers and a word with them)?"""
    for rx, reads in _served_topics():
        if read in reads and rx.search(words):
            return True
    name = registry_reads().get(read, "").lower()
    nums = set(re.findall(r"\d+", name))
    shared = (set(_WORD.findall(name)) - _STOP) & set(_WORD.findall(words))
    return bool(shared) and nums <= set(re.findall(r"\d+", words))


def _served_instead(sym: str, part: Mapping[str, Any], spec: Mapping[str, Any], art: "Artifact") -> bool:
    """A symbol the spec names that the build reads UNDER UCT'S OWN NAME: the spec wrote a vendor's ticker for a
    breadth series (`S5FI`) and the build reads the served one (`UCTA50`, the capability registry). A ticker the spec
    chose is satisfied by any served read; one the MEMBER named only by a served read whose topic their words name."""
    served = art.reads & set(registry_reads())
    if not served or sym in registry_reads():
        return False
    member = any(isinstance(p, Mapping) and str(p.get("value")).upper() == sym and p.get("provenance") == "member"
                 for q in spec.get("parts") or [] if isinstance(q, Mapping) for p in q.get("parameters") or [])
    if not member:
        return True
    words = " ".join(str(x or "") for x in (part.get("what"), part.get("expression"), spec.get("summary"))).lower()
    return any(_names_the_topic(words, r) for r in served)


def _check(spec: Any, art: Artifact, record: Optional[Mapping[str, Any]]) -> List[Finding]:
    if not isinstance(spec, Mapping) or spec.get("kind") not in ("new", "edit", "impossible"):
        return []
    from api.services import door_spec
    if door_spec.act_of(spec) != "build" or art.partial:
        return []                                  # an open reading, or a patch seen without what it changes
    found: List[Finding] = []
    text_upper = art.text
    for part in _checked_parts(spec):
        pid = str(part.get("id") or "part")
        rule = _rule_text(part)
        params = _params(part)
        missing: List[Tuple[str, Tuple[str, str]]] = []
        # a CHANGED part of an edit restates the formula it changes: only its numbers are judged (a patch holds the
        # change, not the whole rule); a NEW part is judged whole
        changed = spec.get("kind") == "edit" and part.get("status") == "changed"
        for operand in ([] if changed else _operands(part)):
            need = needs_of(operand)
            for s in sorted(need.series & REQUIRED_SERIES):
                if s not in art.series and not any(s == ls for ls, _n in art.lags):
                    missing.append((f"it never reads {_SERIES_WORDS.get(s, s)}", ("series", s)))
            for f in sorted(need.funcs):
                if f in ("change", "mom") and art.lags:
                    continue                           # a one-bar difference written as `x - x[1]`
                if f in known_funcs() and not _has_func(f, art.funcs, art.assigned):
                    missing.append((f"it never computes `{f}`", ("func", f)))
            for sym in sorted(need.symbols):  # noqa: B007
                if not re.search(r"(?<![A-Z0-9])" + re.escape(sym) + r"(?![A-Z0-9])", text_upper) \
                        and not _served_instead(sym, part, spec, art):
                    missing.append((f"it never reads {sym}", ("sym", sym)))
        for s, n in sorted(set() if changed else _self_lags(part)):
            if (s, n) not in art.lags and (s in art.series or any(s == ls for ls, _ in art.lags)):
                missing.append((f"it never compares with {_SERIES_WORDS.get(s, s)} {n} bar{'s' if n != 1 else ''} "
                                f"back (`{s}[{n}]`)", ("lag", s)))
        for said, basis in dict.fromkeys(missing):
            found.append(Finding("operand-missing", pid, f"the ask's rule `{rule}` is not in the build: {said}", basis))
        for name, p in params.items():
            value, unit = p.get("value"), p.get("unit")
            if (isinstance(value, str) and p.get("provenance") == "member" and unit != "colour"
                    and re.fullmatch(r"[A-Z][A-Z0-9]{1,5}", value)
                    and not re.search(r"(?<![A-Z0-9])" + re.escape(value) + r"(?![A-Z0-9])", art.text)
                    and not _served_instead(value, part, spec, art)):
                found.append(Finding("operand-missing", pid, f"the member's {value} ({name}) is not in the build: it "
                                                             f"never reads {value}", ("sym", value)))
                continue
            if unit == "colour" or isinstance(value, str):
                if not isinstance(value, str) or _hue(value) is None:
                    continue
                if p.get("provenance") == "member" and art.lane != "formula" and not any(
                        colour_matches(value, c) for c in art.colours):
                    found.append(Finding("colour-missing", pid,
                                         f"the member's colour {value} for {part.get('what') or pid} is not in the "
                                         "build", ("colour", value)))
                elif p.get("editable") is True and art.lane in ("pine", "js") and not any(
                        colour_matches(value, c) for c in art.editable_colours):
                    found.append(Finding("not-editable", pid,
                                         f"the colour {value} ({name}) is fixed in the code; the member asked for it "
                                         "to be a setting (an input)"))
                continue
            if isinstance(value, bool) or not isinstance(value, (int, float)) or float(value) in TRIVIAL:
                continue
            forms = _forms(float(value), unit)
            forms += [abs(f) for f in forms]           # a unary minus is its own node in a tree
            if p.get("provenance") == "member" and unit in NUMBER_UNITS and not _has(art.numbers, forms):
                found.append(Finding("number-missing", pid,
                                     f"the member's {_num(value)}{' %' if unit == 'percent' else ''} ({name}) for "
                                     f"`{rule}` is not in the build", ("number", _num(value))))
            elif (art.lane in ("pine", "js") and (unit in INPUT_UNITS or p.get("editable") is True)
                  and _has(art.numbers, forms) and not _has(art.editable, forms)):
                found.append(Finding("not-editable", pid,
                                     f"the number {_num(value)} ({name}) in `{rule}` is fixed in the code; make it an "
                                     f"input with {_num(value)} as its default so it can be changed in settings"))
    found += _visual_findings(spec, art, record)
    return found


def _num(v: Any) -> str:
    return f"{v:g}" if isinstance(v, float) else str(v)


def _drawn_count(kind: str, record: Mapping[str, Any]) -> Optional[int]:
    """How much of one visual kind the run drew, or None when the record does not say."""
    outs = record.get("outputs") if isinstance(record.get("outputs"), Mapping) else {}
    draw = record.get("drawings") if isinstance(record.get("drawings"), Mapping) else None
    by_type = {"marker": ("marker",), "background": ("background",), "bar_colour": ("barcolor", "candles")}
    if kind in by_type:
        rows = [o for o in outs.values() if isinstance(o, Mapping) and o.get("type") in by_type[kind]
                and not o.get("hidden")]
        if not rows:
            return None
        return sum(int((o.get("fired") if "fired" in o else o.get("finite")) or 0) for o in rows)
    if kind in ("line", "histogram"):
        rows = [o for o in outs.values() if isinstance(o, Mapping) and o.get("type") in ("line", "histogram", "area")
                and not o.get("hidden")]
        return sum(int(o.get("finite") or 0) for o in rows) if rows else None
    family = {"label": "label", "box": "box", "line_drawing": "line", "polyline": "polyline", "table": "table"}.get(kind)
    if family and draw is not None:
        live = draw.get("live")
        if isinstance(live, Mapping):
            return int(live.get(family) or 0)
        kinds = draw.get("kinds")
        if isinstance(kinds, list):
            return int(draw.get("count") or 0) if family in kinds else 0
    return None


def _visual_findings(spec: Mapping[str, Any], art: Artifact, record: Optional[Mapping[str, Any]]) -> List[Finding]:
    out: List[Finding] = []
    visuals = [v for v in spec.get("visuals") or [] if isinstance(v, Mapping)]
    # an edit's visuals are judged for the parts it ADDS: a changed part keeps what it drew (a new length is a number)
    added = {str(p.get("id")) for p in _checked_parts(spec) if p.get("status") == "new"}
    # a STATS TABLE is the answer of its ask: the markers the spec sketches beside it are the spec's, not the member's
    stats = any(v.get("kind") == "table" for v in visuals)
    painted = any(v.get("kind") in ("bar_colour", "background") for v in visuals)
    for v in visuals:
        kind = v.get("kind")
        part = v.get("part") if isinstance(v.get("part"), str) else ""
        if spec.get("kind") == "edit" and (not part or part not in added):
            continue
        if stats and kind == "marker" and v.get("colour_provenance") != "member":
            continue
        ok = VISUAL_OK.get(kind)
        if ok is None:
            continue
        if kind == "bar_colour" and v.get("where") == "pane":
            ok = ok | {"coloured_line"}               # "colour it by tier" in a pane colours the pane's line
        if kind == "marker" and painted and v.get("colour_provenance") != "member":
            ok = ok | {"bar_colour", "background"}    # the spec's own sketch beside the colouring it also asks for
        if not (ok & art.visuals):
            out.append(Finding("visual-missing", part or str(kind),
                               f"the ask wants {VISUAL_WORDS.get(kind, kind)}"
                               + (f" for `{part}`" if part else "") + ", and the build draws none",
                               ("visual", str(kind))))
            continue
        if kind in DRAWN_KINDS and isinstance(record, Mapping) and record.get("outputs") is not None:
            n = _drawn_count(str(kind), record)
            if n == 0:
                out.append(Finding("visual-not-drawn", part or str(kind),
                                   f"the build declares {VISUAL_WORDS.get(kind, kind)}, but on this chart's bars it "
                                   "drew none"))
        colour = v.get("colour")
        if (isinstance(colour, str) and v.get("colour_provenance") == "member" and art.lane != "formula"
                and _hue(colour) is not None and not any(colour_matches(colour, c) for c in art.colours)):
            out.append(Finding("colour-missing", part or str(kind),
                               f"the member asked for {colour} {VISUAL_WORDS.get(kind, kind)}, and no {colour} is in "
                               "the build", ("colour", colour)))
    return out


# ── confidence ─────────────────────────────────────────────────────────────────────────────────────────────────────────
# ⭐⭐ (2026-12-10, paired grading of the check slice) A FINDING TRIGGERS A REPAIR ONLY WHEN THE MEMBER'S OWN WORDS BACK IT.
# The spec is a model's reading of the ask: a function, a visual or a lag it sketched on its own is a guess, and the
# graded slice showed such guesses flagging correct builds (a stats table's markers, a gradient, a breadth read). A
# finding is CONFIDENT (`REPAIR_MIN_CONFIDENCE`, out of 100) when the thing it says is missing is named in the
# member's message: the number, the colour, the ticker, the series, the study or the kind of drawing. Everything else
# is recorded for the shadow record and never acted on.

REPAIR_MIN_CONFIDENCE = 80
CONFIDENT, UNSURE = 90, 30

#: the words a member uses for a study the spec says is missing (default: the study's own name as a word)
FUNC_WORDS = {
    "ema": r"\bema\b|exponential", "sma": r"\bsma\b|simple moving", "wma": r"\bwma\b|weighted moving",
    "hma": r"\bhma\b|hull", "rsi": r"\brsi\b|relative strength index", "adx": r"\badx\b|\bdmi\b|directional",
    "atr": r"\batr\b|true range", "macd": r"\bmacd\b", "stdev": r"\bstd ?dev|standard deviation",
    "highest": r"\bhighest\b|\bhighs?\b", "lowest": r"\blowest\b|\blows?\b", "vwap": r"\bvwap\b",
    "obv": r"\bobv\b|on.balance", "cci": r"\bcci\b", "mfi": r"\bmfi\b|money flow", "roc": r"\broc\b|rate of change",
    "bbupper": r"bollinger", "bblower": r"bollinger", "bbbasis": r"bollinger", "kcupper": r"keltner",
    "kclower": r"keltner", "stoch": r"\bstoch", "supertrend": r"supertrend|super trend",
}
#: the words that name a kind of drawing
VISUAL_KIND_WORDS = {
    "bar_colour": r"candle|colou?r (the )?bars|bars? colou?r|paint (the )?bars",
    "background": r"background|shade|shading", "gradient": r"gradient|blend|fade", "label": r"\blabels?\b|\btext\b",
    "box": r"\bbox(es)?\b", "line_drawing": r"trend ?lines?|draw (a )?lines?|\bray\b", "table": r"\btable\b",
    "polyline": r"polyline|zig ?zag", "fill": r"\bfill|\bcloud\b|ribbon", "histogram": r"histogram|columns",
    "marker": r"marker|arrow|triangle|\bdots?\b|circle|\bshapes?\b",
}
_PREVIOUS_BAR = r"previous|prior|yesterday|day before|last bar|up days?|down days?|higher close|lower close|rising|falling"


def confidence(f: Finding, message: Any) -> int:
    """How sure the check is that ``f`` names something the member asked for and the build lacks, out of 100: CONFIDENT
    when the member's message names it (`FUNC_WORDS`, `VISUAL_KIND_WORDS`, the number, colour, ticker or series
    itself), UNSURE otherwise and for every finding no member word can back (a drawing that drew nothing on these
    bars, a number fixed in the code). Never raises."""
    try:
        kind, value = f.basis
        text = str(message or "").lower()
        if not kind or not text or not value:
            return UNSURE
        v = str(value).lower()
        if kind == "number":
            v = re.sub(r"\.0+$", "", v)
            hit = re.search(r"(?<![\d.])" + re.escape(v) + r"(?![\d])", text)
        elif kind in ("colour", "sym"):
            hit = re.search(r"(?<![a-z0-9])\$?" + re.escape(v) + r"(?![a-z0-9])", text)
        elif kind == "series":
            hit = re.search(r"\b" + re.escape(v) + r"\b", text)
        elif kind == "func":
            hit = re.search(FUNC_WORDS.get(v, r"\b" + re.escape(v) + r"\b"), text)
        elif kind == "lag":
            hit = re.search(_PREVIOUS_BAR, text)
        elif kind == "visual":
            hit = re.search(VISUAL_KIND_WORDS[v], text) if v in VISUAL_KIND_WORDS else None
        else:
            hit = None
        return CONFIDENT if hit else UNSURE
    except Exception:                               # noqa: BLE001
        return UNSURE


# ── the repair ─────────────────────────────────────────────────────────────────────────────────────────────────────────
# ⭐⭐ (2026-12-10, paired grading) A CHECK FINDING IS NEVER SHOWN TO THE MEMBER. It reaches only the model, as ONE
# repair (`repair_note`); the repaired build is kept only when it passes the check AND runs (`keeps_repair`), and the
# original build ships otherwise, with no word about the check.

REPAIR_LEAD = "[spec:check] The build is missing what the member asked for: "
REPAIR_TAIL = (". Add exactly that and keep everything else. Write the reply as if this were your first answer: never "
               "mention a check, a fix, a repair or anything being kept \"as before\".")
GATE = "envelope:spec-check"


def repair_note(findings: List[Finding]) -> str:
    """The repair turn's text, for the MODEL only."""
    said = "; ".join(f.detail for f in findings[:4])
    return f"{REPAIR_LEAD}{said}{REPAIR_TAIL}"


def spec_findings(lane: str, built: Any, working: Any = None, record: Optional[Mapping[str, Any]] = None
                  ) -> List[Finding]:
    """The findings of ``built`` against the turn's spec that are confident enough to repair (`confidence`), under
    ``DOOR_SPEC=check`` only; [] otherwise. A FOLLOW-UP (the member already has a build) never waits for the spec: it
    is judged only when the spec is already written. Every check made is kept, with each finding's confidence, on the
    turn's spec handle for the shadow record. Never raises."""
    try:
        from api.services import door_spec
        handle = door_spec.current()
        if handle is None or not door_spec.checking():
            return []
        follow_up = getattr(handle, "current", None) is not None
        spec = handle.wait(0.0 if follow_up else door_spec.wait_s())
        if spec is None:
            handle.checks.append({"lane": lane, "skipped": "not-ready" if follow_up else "no-spec"})
            return []
        found = check(spec, artifact_of(lane, built, working), record)
        message = getattr(handle, "message", "")
        rated = [(f, confidence(f, message)) for f in found]
        handle.checks.append({"lane": lane, "findings": [{**findings_dicts([f])[0], "confidence": c}
                                                         for f, c in rated]})
        return [f for f, c in rated if c >= REPAIR_MIN_CONFIDENCE]
    except Exception:                               # noqa: BLE001
        logger.exception("[door-check] spec_findings failed")
        return []


def record_of(verdict: Any) -> Optional[Mapping[str, Any]]:
    """What a self-verify run drew, for the visual checks; None when it did not run."""
    return getattr(verdict, "record", None) if getattr(verdict, "ran", False) else None


def keeps_repair(lane: str, built: Any, verdict: Any, original: Any, working: Any = None) -> bool:
    """True when a REPAIRED build (``built``, its own run ``verdict``) may replace the original (whose run is
    ``original``): it passes the check (no confident finding) AND runs (its own run finds nothing, and it ran wherever
    the original did). The outcome is kept on the spec handle. Never raises (False on any failure)."""
    try:
        runs = (bool(getattr(verdict, "ran", False)) or not getattr(original, "ran", False)) and not list(
            getattr(verdict, "findings", None) or [])
        kept = bool(built) and runs and not spec_findings(lane, built, working, record_of(verdict))
    except Exception:                               # noqa: BLE001
        logger.exception("[door-check] keeps_repair failed")
        kept = False
    try:
        from api.services import door_spec
        handle = door_spec.current()
        if handle is not None:
            handle.checks.append({"lane": lane, "repair": "kept" if kept else "original"})
    except Exception:                               # noqa: BLE001
        pass
    return kept


def built_of(result: Any, working: Any = None) -> Optional[Tuple[str, Any, Any]]:
    """``(lane, built, working)`` of a turn's answer: its formula patch, Pine script or JavaScript program."""
    if not isinstance(result, Mapping) or not result.get("ok"):
        return None
    script = result.get("script") if isinstance(result.get("script"), Mapping) else None
    if result.get("turn") == "script" and script and isinstance(script.get("pine"), str):
        return "pine", script["pine"], None
    if result.get("turn") == "js" and script and isinstance(script.get("source"), str):
        return "js", script["source"], None
    env = result.get("envelope")
    if result.get("turn") == "patch" and isinstance(env, Mapping) and env.get("ops"):
        return "formula", env, working
    return None


def findings_dicts(findings: List[Finding]) -> List[Dict[str, str]]:
    return [{"code": f.code, "part": f.part, "detail": f.detail, **({"basis": ":".join(f.basis)} if f.basis[0] else {})}
            for f in findings]
