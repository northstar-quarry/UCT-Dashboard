"""⭐⭐ (2026-12-07, visual plan P0) THE STYLES A LANE DOES NOT DRAW, said from ONE table.

``styleCapabilities.json`` (styles x lanes) is the only place a lane's drawing gaps are written. Every lane's honesty
list comes from it: the JS lane (a source's ``outputs``), the Pine lane (``plotshape``/``plotchar`` shapes and pane
locations the chart draws by their nearest substitute) and the formula lane (a definition's markers). A row's cell
``Y`` says nothing; ``P``/``N`` yields the row's sentence. No style loss is silent and no sentence is restated by hand.
"""
from __future__ import annotations

import functools
import json
import pathlib
import re
from typing import Any, Dict, List, Mapping

TABLE_PATH = (pathlib.Path(__file__).resolve().parents[2] / "app" / "src" / "components" / "chart" / "builder"
              / "authoring" / "styleCapabilities.json")
LANES = ("formula", "pine", "js")


@functools.lru_cache(maxsize=1)
def table() -> Dict[str, Any]:
    return json.loads(TABLE_PATH.read_text(encoding="utf-8"))


def row(row_id: str) -> Dict[str, Any]:
    for r in table()["rows"]:
        if r["id"] == row_id:
            return r
    raise KeyError(row_id)


def drawn(row_id: str, lane: str) -> bool:
    """Does ``lane`` draw this style as written? Only ``Y`` is drawn as written."""
    return row(row_id)[lane] == "Y"


def marker_shapes() -> tuple:
    return tuple(table()["markerShapes"])


def _shape_list_words() -> str:
    words = [table()["markerShapeWords"][s] for s in marker_shapes()]
    return ", ".join(words[:-1]) + " and " + words[-1]


def _say(row_id: str, **values: str) -> str:
    return row(row_id)["said"].format(shapes=_shape_list_words(), **values)


# ── JS lane ─────────────────────────────────────────────────────────────────────────────────────────────────────────
_OUTPUTS_OPEN = re.compile(r"\boutputs\s*:\s*\{")
_OUTPUT_ENTRY = re.compile(r"(\w+)\s*:\s*\{([^{}]*)\}")
_OUTPUT_TYPE = re.compile(r"\btype\s*:\s*['\"](\w+)['\"]")
_OUTPUT_STYLE = re.compile(r"\b(?:style|lineStyle|linestyle)\s*:\s*['\"](\w+)['\"]")
_OUTPUT_SHAPE = re.compile(r"\bshape\s*:\s*['\"](\w+)['\"]")


def _js(source: str) -> List[str]:
    opened = _OUTPUTS_OPEN.search(source)
    if not opened:
        return []
    depth, end = 1, opened.end()
    while end < len(source) and depth:          # the outputs block, braces balanced
        depth += {"{": 1, "}": -1}.get(source[end], 0)
        end += 1
    out: List[str] = []
    for key, body in _OUTPUT_ENTRY.findall(source[opened.end():end - 1]):
        kind = (_OUTPUT_TYPE.search(body) or [None, "line"])[1]       # an output with no type is a line
        style = _OUTPUT_STYLE.search(body)
        if (kind in ("line", "step", "histogram", "area") and style and style.group(1).lower() != "solid"
                # (2026-12-16, K025) a `line` drawn as circles IS drawn (a dot per bar, since 2026-12-13): the reply said
                # "drawn solid, not circles" of every SAR whose dots were on the chart
                and not (kind == "line" and style.group(1) in table().get("jsLineOnlyStyles", ()))
                and (kind in ("histogram", "area") or not drawn("line.dash", "js")
                     or style.group(1) not in table()["lineStyles"])):
            out.append(_say("line.dash", name=key, value=style.group(1)))
        shape = _OUTPUT_SHAPE.search(body)
        # (step 3c) every schema shape is drawn on every lane; a name outside the list is still said
        if kind == "marker" and shape and shape.group(1) not in marker_shapes():
            out.append(_say("marker.shape", name=key, value=shape.group(1), drawn="arrows"))
    return out


# ── Pine lane ───────────────────────────────────────────────────────────────────────────────────────────────────────
_MARKER_CALL = re.compile(r"\b(plotshape|plotchar)\s*\(")
_SHAPE_TOKEN = re.compile(r"\bshape\.(\w+)")
_LOCATION_TOKEN = re.compile(r"\blocation\.(\w+)")
_TITLE = re.compile(r"""\btitle\s*=\s*["']([^"'\n]{1,60})["']""")
_POSITION_WORDS = {"aboveBar": "above", "belowBar": "below", "inBar": "on"}
_FILL_CALL = re.compile(r"\bfill\s*\(")
_GRADIENT_NAMES = re.compile(r"\b(?:top_color|bottom_color|top_value|bottom_value)\s*=")


def _top_level_args(text: str) -> int:
    depth, n = 0, 1
    for ch in text:
        depth += {"(": 1, "[": 1, ")": -1, "]": -1}.get(ch, 0)
        n += ch == "," and depth == 0
    return n


_NUMBER = re.compile(r"^-?\s*\d+(?:\.\d+)?$")


def _split_top_level(text: str) -> List[str]:
    parts, depth, cur = [], 0, ""
    for ch in text:
        depth += {"(": 1, "[": 1, ")": -1, "]": -1}.get(ch, 0)
        if ch == "," and depth == 0:
            parts.append(cur.strip())
            cur = ""
        else:
            cur += ch
    parts.append(cur.strip())
    return parts


def _gradient_prices_fixed(text: str) -> bool:
    """Both `top_value` and `bottom_value` are numbers written in the call (named, or the 3rd and 4th positionals)."""
    named, positional = {}, []
    for part in _split_top_level(text):
        m = re.match(r"^(\w+)\s*=(?!=)\s*(.*)$", part, re.S)
        if m:
            named[m.group(1)] = m.group(2).strip()
        else:
            positional.append(part)
    top = named.get("top_value", positional[2] if len(positional) > 2 else "")
    bottom = named.get("bottom_value", positional[3] if len(positional) > 3 else "")
    return bool(_NUMBER.match(top) and _NUMBER.match(bottom))


def _call_text(source: str, start: int) -> str:
    depth, end = 1, start
    while end < len(source) and depth:
        depth += {"(": 1, ")": -1}.get(source[end], 0)
        end += 1
    return source[start:end - 1]


def _pine(source: str) -> List[str]:
    t = table()
    out: List[str] = []
    for call in _MARKER_CALL.finditer(source):
        text = _call_text(source, call.end())
        title = _TITLE.search(text)
        name = title.group(1) if title else call.group(1)
        if call.group(1) == "plotshape":
            for tok in _SHAPE_TOKEN.findall(text):
                hit = t["pineMarkerShapes"].get("shape." + tok.lower())
                if hit and hit["approx"]:
                    out.append(_say("marker.shape", name=name, value=tok,
                                    drawn=t["markerShapePlurals"][hit["shape"]]))
        if not drawn("marker.location", "pine"):
            for tok in _LOCATION_TOKEN.findall(text):
                hit = t["pineMarkerLocations"].get("location." + tok.lower())
                if hit and hit["approx"]:
                    out.append(_say("marker.location", name=name, value=tok,
                                    drawn=_POSITION_WORDS[hit["position"]]))
    # (step 4) a gradient between two fixed prices is drawn (`pine.js::fillGradientOf`); one whose prices are not
    # numbers written in the call (a series, an input) is still drawn flat, and said
    for call in _FILL_CALL.finditer(source):
        text = _call_text(source, call.end())
        if (_GRADIENT_NAMES.search(text) or _top_level_args(text) >= 6) and not (
                drawn("fill.gradient", "pine") and _gradient_prices_fixed(text)):
            title = _TITLE.search(text)
            out.append(_say("fill.gradient", name=title.group(1) if title else "gradient"))
    return list(dict.fromkeys(out))


# ── formula lane ────────────────────────────────────────────────────────────────────────────────────────────────────
def _formula(definition: Mapping[str, Any]) -> List[str]:
    out: List[str] = []
    for i, plot in enumerate(definition.get("plots") or []):
        if not isinstance(plot, Mapping) or not isinstance(plot.get("marker"), Mapping):
            continue
        shape = plot["marker"].get("shape")
        if shape not in marker_shapes():
            name = str(plot.get("title") or plot.get("key") or f"plot {i + 1}")
            out.append(_say("marker.shape", name=name, value=str(shape), drawn="arrows"))
    return out


def undrawn_styles(source: Any, lane: str = "js") -> List[str]:
    """One plain sentence for each style ``source`` declares that ``lane`` does not draw as written."""
    if lane not in LANES:
        raise ValueError(f"unknown lane {lane!r}")
    if lane == "formula":
        return _formula(source) if isinstance(source, Mapping) else []
    if not isinstance(source, str):
        return []
    return _js(source) if lane == "js" else _pine(source)
