"""PIPELINE STEP 1, UNDERSTAND: the member's ask as an INTENT SPEC (plan `PLAN-capable-of-anything-2026-12-10`).

One model call (the door's own client and model; HOUSE cost, never the member's allowance: `HOUSE_TICKER`) turns one
Create Indicator turn into a JSON spec, validated by `SPEC_SCHEMA`:

  * ``parts[]``      each part of the build: its conditions (left operand, comparator, right operand) and its
                     parameters, each a value with its PROVENANCE: ``member`` (the member said it) or ``default`` (chosen);
  * ``visuals[]``    what it draws, where, colour and shape;
  * ``data_needs[]`` ``timeframe`` ``needs_state``;
  * ``edit_target``  for a follow-up, which earlier part it changes;
  * ``ambiguities[]`` each with ``material`` (does the answer change the build?) and the ``standard_default`` if any.

Policy the spec encodes (step 1): ask ONLY when a material ambiguity has no standard default; otherwise build and state
the assumption.

⭐ BEHIND ONE SWITCH, read per call: ``DOOR_SPEC`` (comma list) =
  * unset / ``off``  nothing runs (production default);
  * ``shadow``       the spec is computed on its own thread beside the turn (never awaited: no latency is added), and
                     recorded with where it disagrees with the regex router (lane chosen, clarify vs build);
  * ``check``        also sends CONFIDENT `door_check` findings to the model as one repair, kept only when the
                     repaired build passes the check and runs (`door_check.spec_findings` / `keeps_repair`); a finding
                     is never shown to the member;
  * ``describe``     also writes the reply from the spec and the run (`door_describe`).

LATENCY: the spec runs on its own thread BESIDE the turn's first build call; a check waits for it only once that build
is done (`door_check.spec_findings`), and a FOLLOW-UP never waits (only a spec already written is used). The FAST path (`fast_path`) makes no call at all for a restyle, one changed number,
a one-study ask, an undo or a paste.

⛔ NEVER RAISES into a turn. ⛔ The member's words are never stored by this module (the record holds the spec and the
router's choice; ``DOOR_SPEC_LOG`` names a JSONL file only where an operator sets it, e.g. the local rig).
"""
from __future__ import annotations

import collections
import contextvars
import json
import logging
import os
import re
import threading
import time
from typing import Any, Callable, Dict, List, Mapping, Optional

from jsonschema import Draft202012Validator

from api.services import capped_call

logger = logging.getLogger(__name__)

MODE_ENV = "DOOR_SPEC"
LOG_ENV = "DOOR_SPEC_LOG"
EFFORT_ENV = "DOOR_SPEC_EFFORT"
MODES = frozenset({"shadow", "check", "describe"})
TOOL_NAME = "emit_intent_spec"
SPEC_MAX_TOKENS = 3000
#: the spec call's own bound (the shadow thread is never awaited by the member; `check` waits at most `wait_s`)
CALL_TIMEOUT_S = 45.0
#: how long a `check` / `describe` turn waits for a spec still being written before going on without it
CHECK_WAIT_S = 30.0
VIEW_MAX_CHARS = 3000
SCRIPT_MAX_CHARS = 2500
MESSAGE_MAX_CHARS = 4000
SNIPPETS_MAX = 6
SNIPPET_MAX_CHARS = 600
RECENT_MAX = 200


def modes() -> frozenset:
    """The switch's values in force now (empty = off). Never raises."""
    try:
        raw = (os.environ.get(MODE_ENV) or "").strip().lower()
    except Exception:                               # noqa: BLE001
        return frozenset()
    return frozenset(m.strip() for m in raw.split(",") if m.strip() in MODES)


def enabled() -> bool:
    return bool(modes())


def checking() -> bool:
    return "check" in modes()


def describing() -> bool:
    return "describe" in modes()


# ── the schema ─────────────────────────────────────────────────────────────────────────────────────────────────────────

COMPARATORS = (">", ">=", "<", "<=", "==", "!=", "crosses_above", "crosses_below", "crosses", "rising", "falling",
               "between", "outside", "changes", "is_true")
ROLES = ("signal", "line", "filter", "level", "value", "colour_rule", "table", "alert", "drawing", "stat")
VISUAL_KINDS = ("line", "histogram", "marker", "label", "background", "bar_colour", "gradient", "level", "fill",
                "table", "box", "line_drawing", "polyline", "info_value", "alert")
LANES = ("formula", "js", "pine", "any")

_OPERAND = {"type": "string", "maxLength": 400}
_PARAM = {
    "type": "object", "additionalProperties": False,
    "required": ["name", "value", "provenance"],
    "properties": {
        "name": {"type": "string", "maxLength": 120},
        "value": {"type": ["number", "string", "boolean"]},
        "unit": {"enum": ["bars", "days", "percent", "multiple", "price", "colour", "points", "count", "other"]},
        "provenance": {"enum": ["member", "default"]},
        "editable": {"type": "boolean"},
    },
}
SPEC_SCHEMA: Dict[str, Any] = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object", "additionalProperties": False,
    "required": ["kind", "summary", "parts", "visuals", "data_needs", "timeframe", "needs_state", "ambiguities"],
    "properties": {
        "kind": {"enum": ["new", "edit", "question", "impossible"]},
        "summary": {"type": "string", "maxLength": 800},
        "lane_requested": {"enum": list(LANES)},
        "parts": {"type": "array", "maxItems": 16, "items": {
            "type": "object", "additionalProperties": False,
            "required": ["id", "role", "what", "conditions", "parameters"],
            "properties": {
                "id": {"type": "string", "pattern": "^[a-z][a-z0-9_]{0,31}$"},
                "role": {"enum": list(ROLES)},
                "what": {"type": "string", "maxLength": 600},
                "expression": _OPERAND,
                "conditions": {"type": "array", "maxItems": 8, "items": {
                    "type": "object", "additionalProperties": False, "required": ["left", "comparator"],
                    "properties": {"left": _OPERAND, "comparator": {"enum": list(COMPARATORS)},
                                   "right": {"type": ["string", "null"], "maxLength": 400}}}},
                "parameters": {"type": "array", "maxItems": 12, "items": _PARAM},
                "status": {"enum": ["new", "changed", "kept", "removed"]},
                "possible": {"type": "boolean"},
            }}},
        "visuals": {"type": "array", "maxItems": 12, "items": {
            "type": "object", "additionalProperties": False, "required": ["kind"],
            "properties": {
                "kind": {"enum": list(VISUAL_KINDS)},
                "part": {"type": ["string", "null"], "maxLength": 32},
                "where": {"enum": ["price", "pane", "table", "none"]},
                "colour": {"type": ["string", "null"], "maxLength": 60},
                "colour_provenance": {"enum": ["member", "default"]},
                "shape": {"type": ["string", "null"], "maxLength": 40},
            }}},
        "data_needs": {"type": "array", "maxItems": 16, "items": {"type": "string", "maxLength": 120}},
        "timeframe": {"type": "object", "additionalProperties": False,
                      "properties": {"chart": {"type": ["string", "null"], "maxLength": 12},
                                     "reads": {"type": "array", "maxItems": 6,
                                               "items": {"type": "string", "maxLength": 12}}}},
        "needs_state": {"type": "boolean"},
        "edit_target": {"type": ["string", "null"], "maxLength": 200},
        "ambiguities": {"type": "array", "maxItems": 6, "items": {
            "type": "object", "additionalProperties": False, "required": ["question", "material"],
            "properties": {"question": {"type": "string", "maxLength": 800},
                           "material": {"type": "boolean"},
                           "standard_default": {"type": ["string", "null"], "maxLength": 600}}}},
    },
}
_VALIDATOR = Draft202012Validator(SPEC_SCHEMA)


def validate(spec: Any) -> List[str]:
    """The schema's complaints about ``spec`` ([] when it is a spec). Never raises."""
    try:
        return [f"{'/'.join(str(p) for p in e.absolute_path) or '(root)'}: {e.message}"[:200]
                for e in _VALIDATOR.iter_errors(spec)][:8]
    except Exception as exc:                        # noqa: BLE001
        return [f"validator: {type(exc).__name__}"]


# ── the prompt ─────────────────────────────────────────────────────────────────────────────────────────────────────────

OPERAND_GRAMMAR = (
    "OPERANDS are short expressions in this notation, so a program can trace them in the build: the bar series "
    "`open high low close volume hl2 hlc3 ohlc4`; a past value `close[1]`, `volume[1]`; functions with their lengths "
    "`sma(close, 50)`, `ema(close, 21)`, `wma`, `rma`, `hma`, `vwma`, `vwap`, `rsi(close, 14)`, `atr(14)`, "
    "`highest(high, 20)`, `lowest(low, 20)`, `stdev(close, 20)`, `roc(close, 10)`, `change(close)`, "
    "`percentrank(x, 252)`, `pivothigh(5, 5)`, `pivotlow(5, 5)`, `adx(14)`, `macd(12, 26, 9)`, `obv`; arithmetic "
    "`1.04 * close[1]`, `close / sym(SPY).close`; another symbol as `sym(SPY).close`; a parameter by name as `$len`. "
    "Write a series or a number only where the member's rule reads it, and use the member's own numbers.")

SYSTEM_PROMPT = (
    "You read ONE turn of a trader's conversation with UCT's Create Indicator assistant and write its INTENT SPEC with "
    f"the `{TOOL_NAME}` tool. You do not build anything and you do not answer the member. The spec lists what a "
    "correct build must contain, so a checker can test the build against it.\n\n"
    "RULES\n"
    "- kind: `new` (a new indicator), `edit` (a change to the indicator or script already on the chart; the view or "
    "script is shown), `question` (asks about something, builds nothing), `impossible` (needs data or knowledge no "
    "chart has: future prices, order flow UCT does not serve). For an impossible ask still list the closest buildable "
    "stand-in as parts, with `possible: true`, and the impossible part with `possible: false`.\n"
    "- parts: one per rule, line, filter, level, table, alert or drawing the member asked for. Each condition is "
    "`left comparator right`. Every number goes in `parameters` with `provenance`: `member` only when the member "
    "wrote that number (or an exact synonym: \"4%\" is 4 percent, \"two weeks\" is 10 bars on a daily chart); "
    "`default` when you chose it. Colours the member named are parameters with unit `colour`. Set `editable: true` "
    "on a parameter the member asked to be adjustable (when they ask for the COLOURS to be adjustable, on each colour "
    "parameter); every number is assumed adjustable anyway. A symbol the member names is a parameter too "
    "(value `XLK`, unit `other`).\n"
    "- For an edit, include ONLY the parts the turn adds or changes (`status`: new, changed, removed) and set "
    "`edit_target` to the earlier part, output or setting it changes, by the name the chart shows.\n"
    "- visuals: what the member will see: `line`, `histogram` (columns), `marker` (a shape on the bars where a signal "
    "fires), `label` (text on the chart), `background` (shading), `bar_colour` (candles coloured), `gradient` (a colour "
    "that blends continuously with a value), `level` (a horizontal line), `fill`, `table`, `box`, `line_drawing` (a "
    "drawn line segment), `polyline` (a zigzag or path), `info_value`, `alert`. Give `colour` only when the member "
    "named one (`colour_provenance: member`) or when the colour carries meaning (green up, red down: `default`).\n"
    "- data_needs: `ohlcv` and anything beyond it, named: `symbol:SPY`, `earnings`, `fundamentals:eps`, "
    "`breadth:<series>`, `intraday`, `options`, `order_flow`.\n"
    "- needs_state: true when the build must remember something across bars (a level kept since an event, a stage "
    "machine, a running count since a reset, drawings per event).\n"
    "- timeframe.chart is the chart's timeframe; timeframe.reads lists any OTHER timeframe a part reads (`W`, `60`).\n"
    "- lane_requested: `pine` or `js` or `formula` only when the member names it; else `any`.\n"
    "- ambiguities: a reading the words leave open. `material: true` when the two readings build different "
    "indicators. `standard_default`: the reading a trader would assume, or null when there is none. Do not list "
    "an ambiguity a standard default settles silently (an unnamed RSI length is 14) unless it is material.\n"
    "- <working_formula>, when shown, is the indicator on the chart as written (each output's formula and its "
    "settings): an edit names the part it changes by that output, and a number the turn does not change keeps the "
    "value shown there.\n"
    "- <asked_last_turn>, when shown, is the question UCT asked on the turn before, with its lettered choices. A turn "
    "that answers it (a letter, \"the second one\", or words from a choice) is the ORIGINAL ask built with that choice: "
    "write the spec of that build (kind `new` when nothing is on the chart yet), the chosen choice's rule as parts, "
    "and its numbers with `provenance: member`.\n"
    f"- {OPERAND_GRAMMAR}\n")

#: worked examples, written from the PUBLIC frontier idea themes (no member's words)
EXAMPLES: List[Dict[str, Any]] = [
    {"turn": "Mark a 4% breakout day on rising volume, close above the 50 day",
     "chart": "AAPL D", "context": "empty chart",
     "spec": {
         "kind": "new", "summary": "A marker on days the close is up at least 4% on higher volume than the day before, "
                                   "above the 50-day SMA.",
         "lane_requested": "any",
         "parts": [{"id": "breakout", "role": "signal", "what": "close up at least 4% from the prior close",
                    "conditions": [{"left": "close", "comparator": ">=", "right": "close[1] * (1 + $pct / 100)"}],
                    "parameters": [{"name": "pct", "value": 4, "unit": "percent", "provenance": "member"}]},
                   {"id": "rising_volume", "role": "filter", "what": "volume above the prior day's volume",
                    "conditions": [{"left": "volume", "comparator": ">", "right": "volume[1]"}],
                    "parameters": []},
                   {"id": "trend", "role": "filter", "what": "close above the 50-day simple average",
                    "conditions": [{"left": "close", "comparator": ">", "right": "sma(close, $len)"}],
                    "parameters": [{"name": "len", "value": 50, "unit": "days", "provenance": "member"}]}],
         "visuals": [{"kind": "marker", "part": "breakout", "where": "price", "colour": "green",
                      "colour_provenance": "default", "shape": "triangle up"}],
         "data_needs": ["ohlcv"], "timeframe": {"chart": "D", "reads": []}, "needs_state": False,
         "edit_target": None,
         "ambiguities": [{"question": "Simple or exponential 50-day average?", "material": False,
                          "standard_default": "simple (SMA)"}]}},
    {"turn": "show me when it's coiling",
     "chart": "NVDA D", "context": "empty chart",
     "spec": {
         "kind": "new", "summary": "A volatility contraction signal; the member's meaning of 'coiling' is open.",
         "lane_requested": "any",
         "parts": [{"id": "coil", "role": "signal", "what": "range contraction",
                    "conditions": [{"left": "atr(14) / close", "comparator": "<",
                                    "right": "lowest(atr(14) / close, $len)"}],
                    "parameters": [{"name": "len", "value": 20, "unit": "bars", "provenance": "default"}]}],
         "visuals": [{"kind": "background", "part": "coil", "where": "price"}],
         "data_needs": ["ohlcv"], "timeframe": {"chart": "D", "reads": []}, "needs_state": False,
         "edit_target": None,
         "ambiguities": [{"question": "Coiling as a Bollinger squeeze inside the Keltner channel, a volatility "
                                      "contraction (each pullback smaller), or an inside-bar run?",
                          "material": True, "standard_default": None}]}},
    {"turn": "make the 21 orange and thicker",
     "chart": "AAPL D", "context": "on the chart: 'EMA Ribbon' with outputs 10 EMA, 21 EMA, 34 EMA",
     "spec": {
         "kind": "edit", "summary": "Restyle the 21 EMA line orange and thicker; nothing else changes.",
         "lane_requested": "any",
         "parts": [{"id": "ema21_style", "role": "line", "what": "the 21 EMA line, restyled", "status": "changed",
                    "expression": "ema(close, 21)", "conditions": [],
                    "parameters": [{"name": "colour", "value": "orange", "unit": "colour",
                                    "provenance": "member"}]}],
         "visuals": [{"kind": "line", "part": "ema21_style", "where": "price", "colour": "orange",
                      "colour_provenance": "member"}],
         "data_needs": ["ohlcv"], "timeframe": {"chart": "D", "reads": []}, "needs_state": False,
         "edit_target": "21 EMA", "ambiguities": []}},
    {"turn": "draw a box around every base where the 15 day range stays under 12%, keep the boxes after they end",
     "chart": "AAPL D", "context": "empty chart",
     "spec": {
         "kind": "new", "summary": "Boxes over each stretch where the 15-day high-low range is under 12% of price, "
                                   "kept on the chart after each base ends.",
         "lane_requested": "any",
         "parts": [{"id": "base", "role": "drawing", "what": "a base: tight 15-day range",
                    "conditions": [{"left": "(highest(high, $len) - lowest(low, $len)) / lowest(low, $len) * 100",
                                    "comparator": "<", "right": "$pct"}],
                    "parameters": [{"name": "len", "value": 15, "unit": "days", "provenance": "member"},
                                   {"name": "pct", "value": 12, "unit": "percent", "provenance": "member"}]}],
         "visuals": [{"kind": "box", "part": "base", "where": "price"}],
         "data_needs": ["ohlcv"], "timeframe": {"chart": "D", "reads": []}, "needs_state": True,
         "edit_target": None, "ambiguities": []}},
]


def tool() -> Dict[str, Any]:
    return {"name": TOOL_NAME, "description": "The intent spec of this turn (never an answer to the member).",
            "input_schema": SPEC_SCHEMA}


def _examples_text() -> str:
    rows = []
    for ex in EXAMPLES:
        rows.append(f"<example>\n<turn>{ex['turn']}</turn>\n<chart>{ex['chart']}</chart>\n<context>{ex['context']}"
                    f"</context>\n<spec>{json.dumps(ex['spec'], separators=(',', ':'))}</spec>\n</example>")
    return "\n".join(rows)


def system_blocks() -> List[Dict[str, Any]]:
    from api.services import door_cache              # (2026-12-22) the lifetime asked for: an hour (DOOR_CACHE_TTL)
    return [{"type": "text", "text": SYSTEM_PROMPT + "\nWORKED EXAMPLES\n" + _examples_text(),
             "cache_control": door_cache.mark()}]


def _text(value: Any, cap: int) -> str:
    if isinstance(value, Mapping) and isinstance(value.get("untrusted_text"), str):
        value = value["untrusted_text"]
    return str(value or "")[:cap]


def context_of(view: Any, script: Any) -> str:
    """What is on the chart, as the spec call reads it: the working formula's name and outputs, or the carried
    script (name and the head of its source). "empty chart" when neither."""
    parts: List[str] = []
    d = view.get("definition") if isinstance(view, Mapping) and view.get("empty") is False else None
    if isinstance(d, Mapping):
        outs = []
        for o in d.get("outputs") or []:
            if isinstance(o, Mapping):
                label = _text(o.get("label"), 60) or str(o.get("key") or "")
                formula = _text(o.get("formula") or o.get("text"), 200)
                outs.append(f"{label}" + (f" = {formula}" if formula else ""))
        parts.append(f"on the chart: '{_text(d.get('name'), 80)}' with outputs " + "; ".join(outs))
    if isinstance(script, Mapping) and isinstance(script.get("source"), str) and script["source"].strip():
        lane = "Pine" if script.get("lane") == "pine" else "JavaScript"
        parts.append(f"working {lane} script '{_text(script.get('name'), 80)}':\n{script['source'][:SCRIPT_MAX_CHARS]}")
    text = "\n".join(parts) if parts else "empty chart"
    return text[:VIEW_MAX_CHARS + SCRIPT_MAX_CHARS]


def recent_of(snippets: Any) -> str:
    """The conversation's last few turns (``[{role, text}]``, as the browser sends them), bounded: an answer to a
    question the door asked ("4% breakout") is read with the question it answers."""
    rows = []
    for s in (snippets if isinstance(snippets, list) else [])[-SNIPPETS_MAX:]:
        if isinstance(s, Mapping) and isinstance(s.get("text"), str) and s.get("role") in ("member", "assistant"):
            rows.append(f"{s['role']}: {s['text'][:SNIPPET_MAX_CHARS]}")
    return "\n".join(rows)


WORKING_MAX_CHARS = 2500
ASKED_MAX_CHARS = 1500


def _tree_text(node: Any, depth: int = 0) -> str:
    """A formula tree as the operand notation (`ema(close, 21)[1]`, `sym(SPY).close`). Never raises."""
    if depth > 40 or not isinstance(node, Mapping):
        return "?"
    kind, name = node.get("type"), node.get("name")
    args = [_tree_text(a, depth + 1) for a in node.get("args") or []]
    if kind == "num":
        v = node.get("value")
        return f"{v:g}" if isinstance(v, float) else str(v)
    if kind == "series":
        return str(name)
    if kind == "input":
        return f"${name or node.get('key') or node.get('value')}"
    if kind == "offset":
        return f"({args[0] if args else '?'})[{node.get('value')}]"
    if kind == "sym":
        return f"sym({node.get('value')}).{args[0] if args else 'close'}"
    if kind == "op":
        if name == "?:" and len(args) == 3:
            return f"({args[0]} ? {args[1]} : {args[2]})"
        if len(args) == 1:
            return f"{name}{args[0]}"
        if len(args) == 2:
            return f"({args[0]} {name} {args[1]})"
    return f"{name}({', '.join(args)})"


def working_text(working: Any) -> str:
    """The browser's whole working formula (`door_self_verify.working_of`), as the spec call reads it: each output's
    formula and each setting's default, bounded. '' when there is none. Never raises."""
    try:
        if not isinstance(working, Mapping) or not isinstance(working.get("plots"), list):
            return ""
        compute = working.get("compute") if isinstance(working.get("compute"), Mapping) else {}
        sources = compute.get("sources") if isinstance(compute.get("sources"), Mapping) else {}
        trees = compute.get("trees") if isinstance(compute.get("trees"), Mapping) else {}
        rows = []
        for p in working["plots"]:
            if not isinstance(p, Mapping):
                continue
            key = str(p.get("key") or "")
            formula = sources.get(key) if isinstance(sources.get(key), str) else (
                _tree_text(trees[key]) if key in trees else "")
            label = _text(p.get("label"), 60) or key
            rows.append(f"- {label} [{key}, {p.get('style') or 'line'}] = {str(formula)[:600]}")
        inputs = [f"{i.get('key')}={i.get('default')}" for i in working.get("inputs") or []
                  if isinstance(i, Mapping) and i.get("type") not in ("color",)]
        if inputs:
            rows.append("settings: " + ", ".join(str(x)[:40] for x in inputs[:24]))
        return "\n".join(rows)[:WORKING_MAX_CHARS]
    except Exception:                               # noqa: BLE001
        return ""


def asked_text(asked: Any) -> str:
    """The question(s) the door asked on the turn before, WITH their choices: an answer ("the second one", "B", words
    of a choice) is read against them. '' when none. Never raises."""
    try:
        rows = []
        for q in (asked if isinstance(asked, list) else [])[:3]:
            if not isinstance(q, Mapping) or not str(q.get("text") or "").strip():
                continue
            rows.append(f"Q: {_text(q.get('text'), 300)}")
            for i, c in enumerate((q.get("choices") or [])[:6] if isinstance(q.get("choices"), list) else []):
                rows.append(f"  {chr(65 + i)}. {_text(c, 200)}")
        return "\n".join(rows)[:ASKED_MAX_CHARS]
    except Exception:                               # noqa: BLE001
        return ""


def request_messages(message: Any, *, view: Any = None, chart: Any = None, script: Any = None,
                     snippets: Any = None, working: Any = None, asked: Any = None) -> List[Dict[str, Any]]:
    chart_said = ""
    if isinstance(chart, Mapping):
        chart_said = f"{_text(chart.get('sym'), 24)} {_text(chart.get('tf'), 12)}".strip()
    formula = working_text(working)
    questions = asked_text(asked)
    content = (f"<turn>\n{_text(message, MESSAGE_MAX_CHARS)}\n</turn>\n<chart>{chart_said or 'unknown'}</chart>\n"
               f"<context>\n{context_of(view, script)}\n</context>\n"
               + (f"<working_formula>\n{formula}\n</working_formula>\n" if formula else "")
               + (f"<recent_turns>\n{recent}\n</recent_turns>\n" if (recent := recent_of(snippets)) else "")
               + (f"<asked_last_turn>\n{questions}\n</asked_last_turn>\n" if questions else "")
               + "\nWrite the intent spec of this turn.")
    return [{"role": "user", "content": content}]


def _tool_input(msg: Any) -> Optional[Dict[str, Any]]:
    for block in getattr(msg, "content", None) or []:
        if getattr(block, "type", None) == "tool_use" and getattr(block, "name", None) == TOOL_NAME:
            value = getattr(block, "input", None)
            if isinstance(value, dict):
                # the one wrapper models are seen to add around a whole answer (`definition_conversation.INPUT_WRAPPERS`)
                if set(value) == {"args"} and isinstance(value["args"], dict):
                    return value["args"]
                return value
    return None


def _effort() -> Dict[str, Any]:
    from api.services import definition_concierge as dc
    if not dc.door_effort_kwargs():
        return {}
    level = (os.environ.get(EFFORT_ENV) or "low").strip().lower()
    return {"output_config": {"effort": level if level in dc.DOOR_EFFORTS else "low"}}


#: ⭐⭐ (2026-12-10) THE SPEC CALL IS HOUSE COST. It is UCT checking its own work, never something the member asked
#: for, so it is NEVER charged to the member's `concierge:<user>` allowance: it is written to the ledger under this
#: ticker (a BACKGROUND lane, `cost_guard.lane_kind`: held by the background limit, never the members' reservation),
#: gated by `cost_guard.may_synthesize`, and listed in the turn's ``usage`` as a house call (`house_calls`).
HOUSE_TICKER = "_DOOR_SPEC"
_TOKEN_KEYS = ("input_tokens", "output_tokens", "cache_read_tokens", "cache_creation_tokens")


def _charge_house(market_date: str, ins: int, outs: int, cache_read: int, cache_write: int,
                  messages: List[Dict[str, Any]], model: Any = None, usage: Any = None) -> float:
    """One spec call into the ledger as HOUSE cost (never the member's allowance). A reply with no usage is charged at
    its worst case (the request's size and the output cap), as the door charges one. Never raises (0.0)."""
    try:
        from api.services.catalyst import cost_guard
        from api.services import definition_concierge as dc
        if not (ins or outs or cache_read or cache_write):
            ins = len(json.dumps(messages, default=str)) // 3 + len(SYSTEM_PROMPT) // 3
            from api.services import door_call_shape, door_speed
            outs = door_call_shape.output_cap(SPEC_MAX_TOKENS)
            model = door_speed.unreported_as(model or dc.MODEL)     # (2026-12-12) sent fast: its worst case at the fast price
        from api.services import door_cache          # (2026-12-22) the writes made for the hour, at their own price
        return cost_guard.record(market_date, HOUSE_TICKER, model or dc.MODEL, ins, outs,
                                 cache_read_tokens=cache_read, cache_creation_tokens=cache_write,
                                 **door_cache.hour_priced(usage))
    except Exception:                               # noqa: BLE001
        logger.exception("[door-spec] could not record the house call")
        return 0.0


def compute(message: Any, *, user_id: Any = None, cap_usd: float = 0.0, view: Any = None, chart: Any = None,
            script: Any = None, snippets: Any = None, working: Any = None, asked: Any = None) -> Dict[str, Any]:
    """ONE spec call. ``{"spec": dict|None, "errors": [...], "usd", "ms", "status", <token counts>}``; ``status`` is
    ``ok``, ``invalid`` (the schema refused it), ``no-tool``, ``cap`` (the house budget is spent: no call), or
    ``failed``. HOUSE COST (`HOUSE_TICKER`): never the member's allowance (``user_id`` / ``cap_usd`` are kept for the
    callers' signature and charge nothing). Never raises."""
    out: Dict[str, Any] = {"spec": None, "errors": [], "usd": 0.0, "ms": 0, "status": "failed",
                           **{k: 0 for k in _TOKEN_KEYS}}
    started = time.monotonic()
    try:
        from api.services import definition_concierge as dc
        from api.services.catalyst import cost_guard
        market_date = dc._market_date()
        if not cost_guard.may_synthesize(market_date):
            out["status"] = "cap"
            return out
        messages = request_messages(message, view=view, chart=chart, script=script, snippets=snippets,
                                    working=working, asked=asked)
        from api.services.engine import _get_anthropic_client
        client = _get_anthropic_client().with_options(max_retries=0, timeout=CALL_TIMEOUT_S)
        try:
            from api.services import door_call_shape, door_speed
            # (2026-12-12) fast mode, held to the HOUSE limits (`door_speed.HOUSE`: background limit + hard ceiling)
            msg = door_call_shape.create(lambda **r: door_speed.send(lambda **x: client.messages.create(**x), r,
                                                                     room=door_speed.HOUSE), dict(
                model=dc.MODEL, max_tokens=SPEC_MAX_TOKENS, system=system_blocks(), tools=[tool()],
                tool_choice={"type": "tool", "name": TOOL_NAME}, messages=messages, **_effort()))
        except Exception as exc:                    # noqa: BLE001 -- a call that raised may still be a billed call
            out["usd"] = round(cost_guard.charge_unreported_call(
                market_date, HOUSE_TICKER, door_speed.unreported_as(dc.MODEL), {"system": system_blocks(), "messages": messages, "tools": [tool()],
                                                 "max_tokens": door_call_shape.output_cap(SPEC_MAX_TOKENS)}, exc), 6)
            raise
        usage = getattr(msg, "usage", None)
        tokens = {"input_tokens": int(getattr(usage, "input_tokens", 0) or 0),
                  "output_tokens": int(getattr(usage, "output_tokens", 0) or 0),
                  "cache_read_tokens": int(getattr(usage, "cache_read_input_tokens", 0) or 0),
                  "cache_creation_tokens": int(getattr(usage, "cache_creation_input_tokens", 0) or 0)}
        out.update(tokens)
        out["usd"] = round(_charge_house(market_date, tokens["input_tokens"], tokens["output_tokens"],
                                         tokens["cache_read_tokens"], tokens["cache_creation_tokens"], messages,
                                         door_call_shape.answered_by(msg, dc.MODEL), usage), 6)
        cut = capped_call.is_cut(msg)
        spec = None if cut else _tool_input(msg)
        if spec is None:
            out["status"] = "cut" if cut else "no-tool"
            return out
        errors = validate(spec)
        out["errors"] = errors
        out["status"] = "invalid" if errors else "ok"
        out["spec"] = None if errors else spec
        return out
    except Exception as exc:                        # noqa: BLE001 -- a spec never breaks a turn
        logger.warning("[door-spec] spec call failed: %s", type(exc).__name__)
        out["status"] = "failed"
        return out
    finally:
        out["ms"] = int((time.monotonic() - started) * 1000)


# ── the spec's own reading of the turn, beside the router's ────────────────────────────────────────────────────────────

_DRAWING_VISUALS = frozenset({"label", "box", "line_drawing", "polyline", "table"})


def act_of(spec: Optional[Mapping[str, Any]]) -> Optional[str]:
    """``clarify`` (a material ambiguity with no standard default), ``answer`` (a question, or nothing buildable),
    or ``build``. None for no spec."""
    if not isinstance(spec, Mapping):
        return None
    for a in spec.get("ambiguities") or []:
        if isinstance(a, Mapping) and a.get("material") is True and not str(a.get("standard_default") or "").strip():
            return "clarify"
    if spec.get("kind") == "question":
        return "answer"
    buildable = [p for p in spec.get("parts") or [] if isinstance(p, Mapping) and p.get("possible") is not False]
    return "build" if buildable else "answer"


#: (2026-12-10) a spec visual kind -> the capability registry's drawing feature (`capability_registry`, generated
#: from the engines): what the formula lane can draw is READ from it, never restated here
REGISTRY_FEATURE = {"bar_colour": "candle_colours", "background": "background_colours", "gradient": "gradient",
                    "label": "text_labels", "box": "boxes", "line_drawing": "drawn_lines", "table": "tables",
                    "polyline": "polylines", "fill": "fills"}
#: a feature the formula lane draws only "within a limit": the spec visuals that sit inside that limit (a gradient on
#: a line or columns by their own value; candles or background shaded by state). Any other limited one is a script's.
_WITHIN_FORMULA_LIMIT = {"gradient": lambda v: v.get("where") == "pane",
                         "candle_colours": lambda v: True, "background_colours": lambda v: True}


def formula_draws(visual: Mapping[str, Any]) -> Optional[bool]:
    """Does the FORMULA lane draw this spec visual, by the capability registry? None when the registry cannot say
    (it is unreadable, or the kind is not one of its features: a line, a marker, a level are every lane's)."""
    try:
        from api.services import capability_registry
        feature = REGISTRY_FEATURE.get(str(visual.get("kind")))
        if feature is None:
            return None
        row = next((t for t in capability_registry.registry().get("drawing") or [] if t.get("id") == feature), None)
        if row is None:
            return None
        status = (row.get("formula") or {}).get("status")
        if status == capability_registry.YES:
            return True
        if status == capability_registry.NO:
            return False
        within = _WITHIN_FORMULA_LIMIT.get(feature)
        return bool(within and within(visual))
    except Exception:                               # noqa: BLE001
        return None


def lane_of(spec: Optional[Mapping[str, Any]], current: Optional[str] = None) -> Optional[str]:
    """The lane the spec's shape points to: the one the member named; else the working script's lane on an edit;
    else ``js`` when a visual is one the formula lane does not draw (the capability registry, `formula_draws`);
    else ``formula``. With the registry unreadable, state or a drawing points to ``js`` as before. None when the spec
    builds nothing."""
    if act_of(spec) != "build":
        return None
    asked = spec.get("lane_requested")
    if asked in ("pine", "js", "formula"):
        return asked
    if spec.get("kind") == "edit" and current in ("pine", "js", "formula"):
        return current
    visuals = [v for v in spec.get("visuals") or [] if isinstance(v, Mapping)]
    said = [formula_draws(v) for v in visuals]
    if any(x is False for x in said):
        return "js"
    if all(x is None for x in said):
        kinds = {v.get("kind") for v in visuals}
        if spec.get("needs_state") is True and kinds & _DRAWING_VISUALS:
            return "js"
    return "formula"


_ROUTER_LANES = {"patch": "formula", "script": "pine", "js": "js"}


def router_of(result: Any) -> Dict[str, Optional[str]]:
    """What the regex router and the lanes did with the turn: ``{act, lane, turn}``."""
    if not isinstance(result, Mapping):
        return {"act": None, "lane": None, "turn": None}
    turn = result.get("turn") if result.get("ok") else None
    if turn == "question":
        return {"act": "clarify", "lane": None, "turn": turn}
    lane = _ROUTER_LANES.get(turn) if isinstance(turn, str) else None
    if lane:
        return {"act": "build", "lane": lane, "turn": turn}
    return {"act": "answer", "lane": None,
            "turn": turn if isinstance(turn, str) else f"refused:{str(result.get('gate') or '')[:60]}"}


def disagreement(spec: Optional[Mapping[str, Any]], result: Any, current: Optional[str] = None) -> Dict[str, Any]:
    """Where the spec and the router part ways: ``act`` (clarify vs build vs answer) and ``lane``."""
    router = router_of(result)
    s_act, s_lane = act_of(spec), lane_of(spec, current)
    return {"router": router, "spec": {"act": s_act, "lane": s_lane},
            "act_differs": s_act is not None and router["act"] is not None and s_act != router["act"],
            "lane_differs": (s_act == "build" and router["act"] == "build" and s_lane is not None
                             and s_lane != router["lane"])}


def current_lane(view: Any, script: Any) -> Optional[str]:
    if isinstance(script, Mapping) and script.get("lane") in ("pine", "js"):
        return script["lane"]
    if isinstance(view, Mapping) and view.get("empty") is False:
        return "formula"
    return None


# ── the record ─────────────────────────────────────────────────────────────────────────────────────────────────────────

RECENT: "collections.deque[Dict[str, Any]]" = collections.deque(maxlen=RECENT_MAX)
_LOG_LOCK = threading.Lock()


def record(entry: Mapping[str, Any]) -> None:
    """One shadow row: kept in memory (`RECENT`) and appended to ``DOOR_SPEC_LOG`` when an operator set it. Never
    raises."""
    try:
        row = {"at": time.time(), **entry}
        RECENT.append(row)
        path = (os.environ.get(LOG_ENV) or "").strip()
        if path:
            line = json.dumps(row, separators=(",", ":"), default=str)
            with _LOG_LOCK, open(path, "a", encoding="utf-8") as fh:
                fh.write(line + "\n")
    except Exception:                               # noqa: BLE001
        logger.exception("[door-spec] record failed")


# ── one turn's spec, on its own thread ─────────────────────────────────────────────────────────────────────────────────

class Handle:
    """The spec of ONE turn, being written on its own thread. ``wait(s)`` gives it once written (or None);
    ``finish(...)`` hands it the turn's outcome; whichever of the two ends LAST writes the shadow record."""

    def __init__(self, message: Any, *, view: Any, chart: Any, script: Any, user_id: Any, cap_usd: float,
                 conversation_id: Any = None, compute_fn: Optional[Callable[..., Dict[str, Any]]] = None,
                 snippets: Any = None, working: Any = None, asked: Any = None, fast: Optional[str] = None):
        self._done = threading.Event()
        #: the FAST path's reason (`fast_path`): no spec call is made for this turn
        self.fast = fast
        self._lock = threading.Lock()
        self.outcome: Optional[Dict[str, Any]] = None
        self._turn: Optional[Dict[str, Any]] = None
        self.recorded = False
        #: each `door_check.spec_findings` / `keeps_repair` made during the turn (`check` mode)
        self.checks: List[Dict[str, Any]] = []
        self.current = current_lane(view, script)
        self.conversation_id = str(conversation_id)[:64] if conversation_id is not None else None
        self.user_key = str(user_id)
        #: the member's message, for each finding's confidence (`door_check.confidence`)
        self.message = message if isinstance(message, str) else ""
        self._args = (message,)
        self._kw = {"view": view, "chart": chart, "script": script, "user_id": user_id, "cap_usd": cap_usd}
        if snippets is not None:
            self._kw["snippets"] = snippets
        if working is not None:
            self._kw["working"] = working
        if asked:
            self._kw["asked"] = asked
        self._fn = compute_fn or compute
        self.started = time.monotonic()

    def start(self) -> "Handle":
        if self.fast:
            self.outcome = {"spec": None, "status": "fast", "fast": self.fast, "errors": [], "usd": 0.0, "ms": 0}
            self._done.set()
            return self
        threading.Thread(target=self._run, name="door-spec", daemon=True).start()
        return self

    def house_row(self) -> Optional[Dict[str, Any]]:
        """This turn's spec call as a ``usage.per_call`` row marked HOUSE cost, or None when no call was made (the
        fast path, or the house budget spent). A call still being written is listed as ``pending`` (its cost is in
        the ledger when it lands)."""
        if self.fast:
            return None
        if not self.done:
            return {"door": "spec", "house": True, "pending": True, **{k: 0 for k in _TOKEN_KEYS}, "usd": 0.0}
        o = self.outcome or {}
        if o.get("status") == "cap":
            return None
        return {"door": "spec", "house": True, **{k: int(o.get(k) or 0) for k in _TOKEN_KEYS},
                "usd": round(float(o.get("usd") or 0.0), 6)}

    def _run(self) -> None:
        try:
            self.outcome = self._fn(*self._args, **self._kw)
        except Exception:                           # noqa: BLE001
            self.outcome = {"spec": None, "status": "failed", "errors": [], "usd": 0.0, "ms": 0}
        finally:
            self._done.set()
            self._maybe_record()

    def wait(self, seconds: float) -> Optional[Dict[str, Any]]:
        """The spec, once written within ``seconds``; None otherwise (or when the call gave none)."""
        self._done.wait(max(0.0, seconds))
        return self.spec

    @property
    def spec(self) -> Optional[Dict[str, Any]]:
        return (self.outcome or {}).get("spec") if self._done.is_set() else None

    @property
    def done(self) -> bool:
        return self._done.is_set()

    def finish(self, turn: Mapping[str, Any]) -> None:
        """The turn's outcome (``result``, plus ``check`` / ``describe`` facts computed by the door)."""
        with self._lock:
            self._turn = dict(turn)
        self._maybe_record()

    def summary(self) -> Dict[str, Any]:
        o = self.outcome or {}
        out = {"status": o.get("status") if self.done else "pending", "ms": o.get("ms"), "usd": o.get("usd"),
               "errors": o.get("errors") or []}
        if self.fast:
            out["fast"] = self.fast
        return out

    def _maybe_record(self) -> None:
        with self._lock:
            if self.recorded or not self._done.is_set() or self._turn is None:
                return
            self.recorded = True
            turn = self._turn
        result = turn.get("result")
        entry = {"conversation": self.conversation_id, **self.summary(), "spec": self.spec,
                 "disagreement": disagreement(self.spec, result, self.current)}
        if turn.get("late_check") is not None and self.spec is not None:
            try:
                entry["check"] = turn["late_check"](self.spec)
            except Exception:                       # noqa: BLE001
                logger.exception("[door-spec] late check failed")
        for k in ("check", "describe"):
            if turn.get(k) is not None:
                entry[k] = turn[k]
        record(entry)


_CURRENT: "contextvars.ContextVar[Optional[Handle]]" = contextvars.ContextVar("door_spec_handle", default=None)


# ── the FAST path: turns that need no spec call ──────────────────────────────────────────────────────────────────────

#: a word that adds a part, a rule or a drawing: a turn holding one is never fast
_NEW_PART = re.compile(r"\b(?:add|also|plus|alerts?|notify|markers?|labels?|tables?|when|whenever|if|unless|except|"
                       r"cross\w*|signals?|background|shade|shading|fill|box(?:es)?|levels?|bands?|divergence|"
                       r"highlight|count\w*|only|vs|versus|compare\w*|rules?|above|below|between|over|under|then|"
                       r"instead\s+of|remove|delete|drop|weekly|monthly|hourly|minutes?|week|month|hour|"
                       r"timeframe|symbol|sym)\b|[;?]", re.I)
_JOIN = re.compile(r"\b(?:and|or|with)\b|,", re.I)
_STYLE = re.compile(r"\b(?:colou?rs?|red|green|blue|orange|yellow|purple|pink|white|black|gr[ae]y|teal|aqua|cyan|lime|"
                    r"navy|maroon|gold|thick(?:er)?|thin(?:ner)?|width|wider|bold(?:er)?|opacity|opaque|transparen\w*|"
                    r"dashed|dotted|solid|line\s*style|bigger|smaller|larger|darker|lighter|brighter)\b", re.I)
_PARAM_CHANGE = re.compile(r"\b(?:change|set|make|use|switch|update|length|period|lookback|instead|to)\b|"
                           r"^\s*\d+(?:\.\d+)?\s*(?:%|percent|days?|bars?|periods?)?\s*$", re.I)
_NUMBER = re.compile(r"(?<![\w.])\d+(?:\.\d+)?(?![\w.])")
#: the classic one-line studies the router builds from their name alone (the formula lane's vocabulary covers more)
_ONE_STUDY = re.compile(r"\b(?:sma|ema|wma|hma|vwma|rma|vwap|rsi|macd|atr|adx|obv|cci|mfi|stoch(?:astic)?|"
                        r"bollinger(?:\s+bands?)?|keltner(?:\s+channels?)?|donchian(?:\s+channels?)?|supertrend|"
                        r"ichimoku|moving\s+average|williams\s*%?r|roc)\b", re.I)
FAST_SMALL_EDIT_WORDS = 12
FAST_SINGLE_PART_WORDS = 8


def fast_path(message: Any, *, view: Any = None, script: Any = None) -> Optional[str]:
    """Why this turn needs NO spec call, or None. ``small-edit``: a restyle (colour, width, line style) or ONE number
    changed on the indicator already on the chart; ``single-part``: a new ask that is one classic study and nothing
    else ("RSI 14", "plot the 50 day SMA"), which the router builds from its name; ``undo`` / ``paste``: the door
    answers them by rule. Never raises (None)."""
    try:
        if not isinstance(message, str) or not message.strip():
            return None
        words = message.split()
        numbers = _NUMBER.findall(message)
        has_artifact = current_lane(view, script) is not None
        try:
            from api.services import code_paste
            if code_paste.kind_of(message):
                return "paste"
        except Exception:                           # noqa: BLE001
            pass
        if has_artifact and len(words) <= 4 and re.fullmatch(r"\s*(?:undo|undo\s+that|go\s+back|revert(?:\s+that)?)"
                                                             r"[.!]?\s*", message, re.I):
            return "undo"
        if _NEW_PART.search(message):
            return None
        if has_artifact and len(words) <= FAST_SMALL_EDIT_WORDS:
            if _STYLE.search(message) and len(numbers) <= 1:
                return "small-edit"
            if len(numbers) == 1 and not _JOIN.search(message) and _PARAM_CHANGE.search(message):
                return "small-edit"
            return None
        if (not has_artifact and len(words) <= FAST_SINGLE_PART_WORDS and len(numbers) <= 2
                and not _JOIN.search(message) and len(_ONE_STUDY.findall(message)) == 1):
            return "single-part"
        return None
    except Exception:                               # noqa: BLE001
        return None


# ── the question the door asked on the turn before, kept for the answer ─────────────────────────────────────────────

ASKED_MAX = 512
_ASKED: "collections.OrderedDict[Any, List[Dict[str, Any]]]" = collections.OrderedDict()
_ASKED_LOCK = threading.Lock()


def _questions_of(items: Any) -> List[Dict[str, Any]]:
    out = []
    for q in (items if isinstance(items, list) else [])[:3]:
        if isinstance(q, Mapping) and str(_text(q.get("text"), 300)).strip():
            choices = q.get("choices") if isinstance(q.get("choices"), list) else []
            out.append({"text": _text(q.get("text"), 300), "choices": [_text(c, 200) for c in choices[:6]]})
    return out


def remember_asked(user_id: Any, conversation_id: Any, result: Any) -> None:
    """A question turn's questions WITH their choices, kept (in this process, bounded, never stored) for the spec of
    the next turn of the same conversation: the dock sends back only the question's text. Never raises."""
    try:
        if conversation_id is None or not isinstance(result, Mapping) or result.get("turn") != "question":
            return
        env = result.get("envelope") if isinstance(result.get("envelope"), Mapping) else {}
        qs = _questions_of(env.get("questions"))
        if not qs:
            return
        with _ASKED_LOCK:
            _ASKED[(str(user_id), str(conversation_id)[:64])] = qs
            _ASKED.move_to_end((str(user_id), str(conversation_id)[:64]))
            while len(_ASKED) > ASKED_MAX:
                _ASKED.popitem(last=False)
    except Exception:                               # noqa: BLE001
        logger.exception("[door-spec] remember_asked failed")


def asked_for(user_id: Any, conversation_id: Any, authoring: Any = None) -> List[Dict[str, Any]]:
    """The question this turn may answer, with its choices: the dock's own open questions when they carry choices,
    else the ones this process kept from the turn before (taken once). [] when none. Never raises."""
    try:
        open_qs = authoring.get("openQuestions") if isinstance(authoring, Mapping) else None
        sent = _questions_of(open_qs)
        kept: List[Dict[str, Any]] = []
        if conversation_id is not None:
            with _ASKED_LOCK:
                kept = _ASKED.pop((str(user_id), str(conversation_id)[:64]), [])
        if any(q["choices"] for q in sent):
            return sent
        if kept and (not sent or {q["text"] for q in sent} & {q["text"] for q in kept}):
            return kept
        return sent
    except Exception:                               # noqa: BLE001
        return []


def start_for_turn(message: Any, *, view: Any, chart: Any, script: Any, user_id: Any, cap_usd: float,
                   conversation_id: Any = None, image: Any = None, snippets: Any = None, working: Any = None,
                   authoring: Any = None) -> Optional[Handle]:
    """The turn's spec, started on its own thread BESIDE the turn's first build call (never before it), or None when
    the switch is off (or the turn is a picture: the spec call reads words only). A FAST-path turn (`fast_path`) gets a
    handle that makes no call. Never raises."""
    try:
        if not enabled() or image is not None:
            return None
        asked = asked_for(user_id, conversation_id, authoring)
        fast = None if asked else fast_path(message, view=view, script=script)
        handle = Handle(message, view=view, chart=chart, script=script, user_id=user_id, cap_usd=cap_usd,
                        conversation_id=conversation_id, snippets=snippets, working=working, asked=asked, fast=fast)
        return handle.start()
    except Exception:                               # noqa: BLE001
        logger.exception("[door-spec] start failed")
        return None


def house_calls(handle: Optional[Handle]) -> List[Dict[str, Any]]:
    """The turn's house calls (the spec call) as ``usage.per_call`` rows: [] when there was none. Never raises."""
    try:
        row = handle.house_row() if handle is not None else None
        return [row] if row else []
    except Exception:                               # noqa: BLE001
        return []


def bound(handle: Optional[Handle], run: Callable[[], Any]) -> Callable[[], Any]:
    """``run`` with ``handle`` as the turn's current spec (read by `current`) on whatever thread runs it."""
    if handle is None:
        return run

    def with_spec() -> Any:
        token = _CURRENT.set(handle)
        try:
            return run()
        finally:
            _CURRENT.reset(token)
    return with_spec


def current() -> Optional[Handle]:
    return _CURRENT.get()


def wait_s() -> float:
    """How long a check may wait for the spec: what is left of the turn less a margin, at most `CHECK_WAIT_S`."""
    try:
        from api.services import definition_conversation as dconv
        left = dconv.turn_seconds_left()
    except Exception:                               # noqa: BLE001
        left = None
    return CHECK_WAIT_S if left is None else max(0.0, min(CHECK_WAIT_S, left - 15.0))


# ── the end of a turn ──────────────────────────────────────────────────────────────────────────────────────────────────

def _run_record(lane: str, built: Any, message: Any, chart: Any, view: Any, working: Any) -> Optional[Dict[str, Any]]:
    """The run behind a FORMULA answer (the turn's own run, cached in `door_self_verify`), else None."""
    if lane != "formula":
        return None
    try:
        from api.services import door_self_verify as dsv
        v = dsv.verify_formula(built, message, chart, view, working=working)
        return v.record if v.ran else None
    except Exception:                               # noqa: BLE001
        return None


def finish_turn(handle: Optional[Handle], result: Any, *, message: Any = None, chart: Any = None, view: Any = None,
                working: Any = None, admin: bool = False, trace: Optional[Dict[str, Any]] = None) -> Any:
    """The turn is answered: its spec (when written) is compared with what the router did, the answer is checked
    against it and its reply facts are drawn (`door_check`, `door_describe`), all recorded. An ADMIN's answer carries
    them as ``door_spec`` / ``door_describe``; under ``describe`` the reply is the one written from them. In ``shadow``
    alone nothing waits: a spec still being written records itself when done. Returns the answer. Never raises."""
    if handle is None or not isinstance(result, dict):
        return result
    remember_asked(getattr(handle, "user_key", None), getattr(handle, "conversation_id", None), result)
    try:
        from api.services import door_check, door_describe
        built = door_check.built_of(result, working)

        def late_check(spec: Mapping[str, Any]) -> Dict[str, Any]:
            if built is None:
                return {"lane": None, "findings": []}
            lane, art_src, base = built
            art = door_check.artifact_of(lane, art_src, base)
            record_ = _run_record(lane, art_src, message, chart, view, base)
            return {"lane": lane, "ran": record_ is not None,
                    "findings": door_check.findings_dicts(door_check.check(spec, art, record_))}

        if checking() or describing():
            handle.wait(wait_s() if current() is not None else CHECK_WAIT_S)
        spec = handle.spec
        out: Dict[str, Any] = {}
        if spec is not None:
            checked = late_check(spec)
            out["check"] = checked
            if built is not None:
                lane, art_src, base = built
                art = door_check.artifact_of(lane, art_src, base)
                record_ = _run_record(lane, art_src, message, chart, view, base)
                facts = door_describe.facts(spec, art, record_)
                out["describe"] = {"facts": facts, "reply": door_describe.reply_of(facts)}
        handle.finish({"result": {k: result.get(k) for k in ("ok", "turn", "gate", "disposition")},
                       "late_check": None if spec is not None else late_check,
                       "check": {**out["check"], "during_turn": handle.checks} if "check" in out else None,
                       "describe": out.get("describe")})
        summary = {**handle.summary(), "disagreement": disagreement(spec, result, handle.current) if spec else None}
        if isinstance(trace, dict):
            trace["door_spec"] = {"status": summary["status"], "ms": summary.get("ms"),
                                  "act_differs": (summary["disagreement"] or {}).get("act_differs"),
                                  "lane_differs": (summary["disagreement"] or {}).get("lane_differs")}
        if admin:
            result["door_spec"] = {**summary, "spec": spec, "check": out.get("check"),
                                   "during_turn": handle.checks}
            if out.get("describe"):
                result["door_describe"] = out["describe"]
        written = (out.get("describe") or {}).get("reply")
        if describing() and written:
            if admin:
                result["model_reply"] = result.get("reply")
            result["reply"] = written
            if isinstance(result.get("envelope"), dict) and "reply" in result["envelope"]:
                result["envelope"] = {**result["envelope"], "reply": written}
        return result
    except Exception:                               # noqa: BLE001
        logger.exception("[door-spec] finish_turn failed")
        return result
