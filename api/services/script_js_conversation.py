"""⭐⭐ THE SCRIPT LANE'S AUTHORING TURN (2026-11-29): the assistant writes a UCT JavaScript indicator.

Asked when the formula turn declines and the browser says it can run one (``accepts`` holds ``"js"``). The model fills
``emit_js_indicator`` against ``api/data/script_lane_contract.md``; the browser runs the source in its sandbox on the
member's chart and, when it fails, sends the sandbox's own error back (``refused``) for ONE repair round, as the Pine
script turn does. This server checks only shape (a source that registers ``indicator()``, within the size, reading only
vocabulary ids it declares); the values are the sandbox's.

NEVER raises out of ``js_turn``.
"""
from __future__ import annotations

import contextvars
import json
import logging
import os
import pathlib
import re
import time
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from api.services.catalyst import cost_guard
from api.services import definition_concierge as dc
from api.services import definition_conversation as dconv
from api.services import data_catalogue
from api.services import asked_colours
from api.services import already_there                           # (2026-12-21) an edit that changed nothing
from api.services import edit_keeps_rest
from api.services import picture_parts
from api.services import picture_reads
from api.services import door_picture_facts                      # (2026-12-22) more of a picture, held against the run
from api.services import door_picture_fit                        # (2026-12-22) an assumed number fitted to the picture
from api.services import code_paste, cookbook
from api.services import js_examples
from api.services import door_repair_log, door_self_verify
from api.services import door_turn_events                    # (2026-12-25) a streamed turn's stages and its program
from api.services import door_followup_kept                  # (2026-12-22) an add-or-show follow-up keeps the rest's results
from api.services import door_edit_propagation               # (2026-12-22) a rule over all the lines reaches an added one
from api.services import door_reply_facts                    # (2026-12-22) the door's own lines, true and in plain words
from api.services import ask_parts, kept_build
from api.services import door_table_blanks
from api.services import door_silent_before                  # (2027-01-01) a silence the version before had too
from api.services import door_run_reading                    # (2027-01-01) a question is answered with the run's numbers
from api.services import door_maybe_edit                     # (2027-01-01) a change or a new indicator: the writer decides
from api.services import door_saved_uses                     # (2026-12-30) a program built on their own saved indicators
from api.services import door_in_view                       # (2026-12-22) nothing it draws is in view: said first
from api.services import door_in_view_repair                # (2026-12-23) ...and its two machine-named causes repaired
from api.services import door_last_bar_drawing              # (2026-12-24) a newest-bar drawing never drawn
from api.services import output_budget
from api.services import script_reply
from api.services import reply_voice
from api.services import own_data_units
from api.services import style_capabilities
from api.services import door_repair_choice
from api.services import door_reply_wording   # (2026-12-25) a wording fault goes to the reply check
from api.services import door_repair_record   # (2026-12-25) what started a repair, and what shipped
from api.services import door_review   # (2026-12-31) the finished build read against the member's words
from api.services import door_repair_carry
from api.services import door_threw                         # (2026-12-24) a build that stops with an error

logger = logging.getLogger(__name__)

ACCEPTS_JS = "js"
CONTRACT_PATH = pathlib.Path(__file__).resolve().parents[1] / "data" / "script_lane_contract.md"
TOOL_NAME = "emit_js_indicator"
MAX_CALLS = 2
MAX_REPAIR_ROUNDS = 2
MAX_SOURCE_CHARS = 60000
REPLY_MAX_CHARS = 1200
NAME_MAX_CHARS = 60
DECLINED_GATE = "unsupported:js-declined"
SHAPE_GATE = "model:js-shape"
#: (2026-12-13) what a member is told when every answer ran past the call's output cap: the build is too big for one answer
#: (first person: the member's words `memberWords.memberRefusal` shows as they are on this gate)
TOO_BIG_REPLY = ("I couldn't fit that indicator into one answer: it is too big to write at once. Ask for its main part "
                 "first (its lines, or its main signal), then add the rest one piece at a time, each built on the one before.")
ROUNDS_GATE = "converse:js-rounds"
REFUSED_TOOL_USE_ID = "toolu_js_refused"

#: ⭐⭐ (2026-12-13, path-69-to-99 rank 1) THE QUESTION A VAGUE NEW ASK GETS, as the formula lane asks it: one question,
#: in the formula lane's own shape (read from its contract, never restated), under its own rule
#: (`definition_conversation.unsettled_kind_rule`). One-lane sent every new build here, where neither existed, and five
#: vague asks that had been asked a good question got a guessed build.
CLARIFY_QUESTIONS = {"type": "array", "maxItems": 1, "items": dconv.patch_schema()["$defs"]["question"]}
CLARIFY_RULE = "ASKING\n" + dconv.unsettled_kind_rule(
    "set disposition clarify, send no source, and ask in `questions`", "`reply`")
CLARIFY_GATE = "model:js-clarify"

TOOL = {
    "name": TOOL_NAME,
    "description": "Return the member's indicator as one UCT JavaScript program, or say it cannot be built.",
    "input_schema": {
        "type": "object",
        "properties": {
            # ⭐⭐ (2026-12-04, frontier F077) `answer`: a question about the program changes nothing
            "disposition": {"type": "string", "enum": ["script", "answer", "clarify", "unsupported"],
                            "description": ("script: the whole program that does what was asked. clarify: a NEW "
                                            "build the words do not settle (the rule A KIND OR A QUALITY IS NOT AN "
                                            "INDICATOR): one question in `questions`, no source. answer: the member "
                                            "asked ABOUT the program (what a line does, whether it repaints, whether a "
                                            "setting can be changed later) and asked for NO change: answer in `reply` "
                                            "and send no source; the program stays exactly as it is, and a change the "
                                            "member did not ask for is offered, never made. unsupported: it cannot be "
                                            "built here.")},
            # ⭐⭐ (2026-12-07, empty-reply class) `reply` BEFORE the code: written last, after a long script, it came back
            # empty; generated first, the model states the rule before it spends its budget on code
            "reply": {"type": "string", "minLength": 1,
                      # ⭐⭐ (2026-12-09, communication audit) how to read it, the defaults, plain words, ONE offer
                      "description": ("REQUIRED and never empty; write it FIRST, before the program. Two to four plain "
                                      "sentences for the member: what it draws and how to read it, the key rule it "
                                      "follows (when it marks, fills, groups or resets), whether it repaints or reads "
                                      "another timeframe with look-ahead, and any ambiguity resolved. "
                                      + reply_voice.SCRIPT_REPLY_RULES + " " + reply_voice.EDIT_SHORT_RULE)},
            "name": {"type": "string", "description": "a short indicator name, 30 characters at most (the legend cuts a longer one)"},
            # ⭐⭐ (2026-12-13) the formula lane's own question shape (`patchSchema.json` $defs.question), one at most
            "questions": CLARIFY_QUESTIONS,
            "source": {"type": "string", "description": "the whole program, calling indicator({...}) once"},
            # ⭐⭐ (2026-12-04, frontier F040) what the build ESTIMATES: the door says it in every reply, its own included
            "estimates": {"type": "array", "maxItems": 4, "items": {"type": "string", "maxLength": 140},
                          "description": ("EVERY number this build estimates, models or stands in for instead of "
                                          "reading it (an option Greek from a pricing model, a volatility assumed by "
                                          "the script, a proxy for data UCT does not serve), each in a few plain "
                                          "words: what it is and what it stands in for. An empty list when every "
                                          "number is read as it is. UCT adds these to the reply itself.")},
            # ⭐⭐ (2026-12-09, communication audit D5) only what the member's OWN words asked for: never padding
            "not_built": {"type": "array", "maxItems": 4, "items": {"type": "string", "maxLength": 140},
                          "description": reply_voice.NOT_BUILT_RULE},
            # ⭐⭐ (2026-12-10, picture round 2) a picture build's parts, each drawn or left for the next step
            **({} if picture_parts.SIMPLE else {"parts": picture_parts.PARTS_FIELD}),
            "later": output_budget.LATER_FIELD,    # (2026-12-12) a very big ask: the parts left for one more press
            # ⭐⭐ (2026-12-21) a picture build: what the picture PRINTS, which UCT holds the build's own run against
            picture_reads.KEY: picture_reads.FIELD,
            **door_picture_facts.tool_field(),     # (2026-12-22) and what else it shows (DOOR_PICTURE_FACTS=off: absent)
        },
        "required": ["disposition", "reply", "not_built"],
    },
}


#: ⭐⭐ (2026-12-06 exam class J; 2026-12-07 visual P0) the marker shapes the chart draws, from the ONE style table
#: (`styleCapabilities.json`, held equal to `jsLane/prelude.js::__SHAPES` by its test)
MARKER_SHAPES = style_capabilities.marker_shapes()


def undrawn_styles(source: Any) -> List[str]:
    """⭐⭐ (2026-12-06 exam class J) THE STYLES A PROGRAM DECLARES THAT THE CHART DOES NOT DRAW, one plain sentence each,
    generated from the one style table (`style_capabilities`, lane ``js``). The substitution is said, never hidden."""
    return style_capabilities.undrawn_styles(source, "js")


def accepts_js(accepts: Any) -> bool:
    return isinstance(accepts, list) and ACCEPTS_JS in accepts


def contract() -> str:
    """The contract the model reads, with the bounds of other symbols and timeframes written in from the ONE bounds
    file both lanes read (``crossContext.json``: ``maxOtherSymbols``, ``scriptTimeframes``), and (gap #2) the drawing
    caps from the one file every host hands the prelude (``drawingBounds.json``), never restated by hand."""
    text = CONTRACT_PATH.read_text(encoding="utf-8")
    for name, value in _contract_values().items():
        text = text.replace("{{" + name + "}}", value)
    from api.services import reply_brief           # (2026-12-25) rule 6, the reply: what is on the chart first
    return reply_brief.contract_text(text)


def _contract_values() -> Dict[str, str]:
    from api.services import script_server_lane as ssl
    cc = dconv.cross_context()
    caps = ssl.drawing_caps()
    return {"MAX_OTHER_SYMBOLS": str(int(cc["maxOtherSymbols"])),
            "SCRIPT_TIMEFRAMES": " or ".join(f"'{t}'" for t in cc["scriptTimeframes"]),
            # ⭐⭐ (2026-12-01) the daily and intraday codes among them, each under the formula lane's own rule
            "SCRIPT_DAILY_CODES": " or ".join(f"`'{t}'`" for t in cc["scriptTimeframes"] if t in cc["tfBelowADayCodes"]),
            "SCRIPT_INTRADAY_CODES": ", ".join(f"`'{t}'`" for t in cc["scriptTimeframes"] if t in cc["tfIntradayCodes"]),
            "SCRIPT_INNER_CODES": ", ".join(f"`'{t}'`" for t in cc["scriptIntrabarMinutes"]),   # (2026-12-31)
            "MAX_DRAWINGS": str(caps["maxDrawings"]), "MAX_TABLE_CELLS": str(caps["maxTableCells"]),
            "MAX_TEXT_CHARS": str(caps["maxTextChars"]), "MAX_FUTURE_BARS": str(caps["maxFutureBars"]),
            "HELPER_TABLE": helper_table()}


def _helper_doc() -> Dict[str, Any]:
    from api.services import script_server_lane as ssl
    return json.loads((ssl.PRELUDE_PATH.parent / "helperTable.json").read_text(encoding="utf-8"))


def _helper_key(sig: str) -> str:
    return sig.split("(", 1)[0].strip()


def _helper_rows(doc: Mapping[str, Any]) -> List[Tuple[str, str]]:
    """Every helper the runtime attaches as (key, table row), in the table's order."""
    rows = [(_helper_key(sig), f"| `{sig}` | {ret} | {note} |") for sig, ret, note in doc["ta"]]
    rows += [(_helper_key(sig), f"| `bar.{sig}` | {ret} | {note} |") for sig, ret, note in doc["bar"]
             if earnings_helper_on() or not sig.startswith("earnings(")]
    rows += [(_helper_key(sig), f"| `bar.{sig}` | {ret} | {note} |") for sig, ret, note in doc.get("tools", [])]
    return rows


def helper_table() -> str:
    """⭐⭐ (2026-12-12, change B) THE WRITER'S ONE TABLE OF HELPERS, rendered from the file the prelude's own test holds equal
    to what the sandbox attaches (``jsLane/helperTable.json``, ``jsLaneLibrary.test.js``): a signature, what it returns, a
    few words. Data, never prose: a helper the runtime gains is a row here, and nothing is listed that it does not have.
    (2026-12-16) A row the file marks ``gated`` is left out here and handed over by `gated_tools_text` when named."""
    doc = _helper_doc()
    gated = doc.get("gated") or {}
    return "\n".join(["| helper | returns | |", "|---|---|---|"] + [row for key, row in _helper_rows(doc) if key not in gated])


#: ⭐⭐ (2026-12-16, tools on demand) A TOOL THE WRITER IS TOLD ABOUT ONLY WHEN THE ASK NAMES IT. Each row added to the
#: writer's table lowered quality on asks that never needed it (diag T -0.76 on 100 ideas), so the specialised tools
#: (backtests, market structure, fair value gaps, event statistics, polylines, line fills, SAR, Ichimoku) ride in the
#: uncached block of the asks whose words name them, with ONE proven program that uses them. Every other ask reads the
#: text it read before the tool existed, byte for byte. `DOOR_TOOL_GATE=off` hands no gated tool to anyone (the runtime
#: keeps them, so a saved program still runs).
TOOL_GATE_ENV = "DOOR_TOOL_GATE"
TOOLS_HEAD = ("\n\nTOOLS FOR THIS REQUEST. The runtime attaches these as well as the helper table's (they exist even where "
              "the capability list says otherwise), and this request is what they are for:")
TOOLS_EXAMPLE_HEAD = "A proven program that uses them (a pattern for the tool, never the member's answer):"


def tool_gate_on() -> bool:
    return (os.environ.get(TOOL_GATE_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


_OWN_BASE = re.compile(r"""\bindicator\s*\(\s*\{\s*name\s*:\s*['"][^'"\n]{0,60}\bbase\b""")


#: ⭐⭐ (2027-01-01, picture-008) WHAT A PICTURE CAN SHOW AND NO WORD NAMES: a picture turn has no words to open a tool with, so the
#: writer was never told of a curve and drew a picture's round arcs as four straight pieces. The rows alone, no program.
PICTURE_TOOLS = ("polyline", "linefill")


def gated_tools(named: Optional[str]) -> List[str]:
    """The gated helpers (by table key) this conversation names; [] when none, the gate is off, or nothing is named
    (a tool is an offer, never a rule: unlike the rule gate, nothing to read means no tool)."""
    if not tool_gate_on() or not isinstance(named, str):
        return []
    low = named.lower()
    # ⭐⭐ (2027-01-01, multi_part-017 of a fresh run) the program on screen names a base measure of its own ("Base depth", off the
    # 65-day high) and detects no pattern: "flag bases deeper than 33%" is that measure's, never the pattern detector's
    own = {"bases"} if _OWN_BASE.search(low) and "ta.bases(" not in low else set()
    # (`unless`: words taken out before the trigger is read, "keltner channel" is no line fill; a lookbehind in this
    # JSON would ship in the app bundle, where `agentNoLookbehindStrings.test.js` pins every one)
    return [key for key, g in (_helper_doc().get("gated") or {}).items()
            if key not in own and re.search(g["when"], re.sub(g["unless"], " ", low) if g.get("unless") else low)]


def gated_tools_text(named: Optional[str], also: Sequence[str] = (), notes: Sequence[str] = ()) -> Tuple[str, Tuple[str, ...]]:
    """(the block for this conversation's named tools or '', the build rules those tools stand in for). ``also``: rows opened by
    something other than their words (`door_saved_uses.keys`), first; ``notes``: lines for the saved-indicators row."""
    keys = gated_tools(named)
    keys = [k for k in also if tool_gate_on() and k not in keys] + keys
    if not keys:
        return "", ()
    doc = _helper_doc()
    gated = doc["gated"]
    rows = [row for key, row in _helper_rows(doc) if key in keys]
    said = [f"- {gated[k]['say']}" for k in keys if gated[k].get("say")]
    said += list(notes) if door_saved_uses.GUIDE in keys else []
    from api.services import door_trade_sizing   # noqa: PLC0415 -- (2026-12-25) a size from risk reaches the results
    said += door_trade_sizing.contract_lines(keys, named)
    text = TOOLS_HEAD + "\n| helper | returns | |\n|---|---|---|\n" + "\n".join(rows + said)
    wanted = [gated[k].get("example") for k in keys if gated[k].get("example")]
    if wanted:
        try:
            from api.services import js_examples
            progs = {p["id"]: p for p in json.loads(js_examples.EXEMPLARS.read_text(encoding="utf-8"))["programs"]}
            first = progs.get(wanted[0])
            if first:
                text += f"\n{TOOLS_EXAMPLE_HEAD}\n```js\n{first['source'].strip()}\n```"
        except Exception:                             # noqa: BLE001 -- no exemplar file: the rows alone
            pass
    return text, tuple(gated[k]["replaces"] for k in keys if gated[k].get("replaces"))


#: ⭐⭐ (2026-12-13, path-69-to-99 rank 7) kill switch: `DOOR_EARNINGS_HELPER=off` takes `bar.earnings()` out of the writer's
#: table (the runtime keeps it, so a program already saved with it still runs)
EARNINGS_HELPER_ENV = "DOOR_EARNINGS_HELPER"


def earnings_helper_on() -> bool:
    return (os.environ.get(EARNINGS_HELPER_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


#: (2026-12-16, prompt diet) what THIS conversation names, for the gated build rules: the member's words, the turns so
#: far, the working program and a refusal's words, and never UCT's own notes or the retrieved programs (their words
#: would open every gate). Set by `_messages`; None (a caller that built no messages, a picture turn) opens every gate.
_NAMED: contextvars.ContextVar[Optional[str]] = contextvars.ContextVar("js_rule_gate_named", default=None)


def named_text(message: str, turns: Any = None, prior: Optional[Mapping[str, Any]] = None, kept: Optional[str] = None,
               refused: Optional[Mapping[str, Any]] = None, picture: Any = None) -> Optional[str]:
    """The conversation's own words the rule gates read; None for a picture turn (a picture can show anything)."""
    if picture:
        return None
    parts: List[str] = [str(message or "")]
    parts += [str(t.get("text") or "") for t in (turns or []) if isinstance(t, Mapping)]
    if prior:
        parts += [str(prior.get(k) or "") for k in ("name", "source", "problem")]
    parts.append(str(kept or ""))
    if refused:
        parts += [str(refused.get("source") or "")] + [str(e) for e in (refused.get("errors") or [])]
    return "\n".join(parts)


def system_blocks(named: Optional[str] = None) -> List[Dict[str, Any]]:
    """The contract and the ONE data catalogue every lane reads (`data_catalogue.index_text`), as one cached block;
    (2026-12-16, prompt diet) then, uncached, the niche build rules the conversation names (`door_build_rules.JS_GATES`;
    every one of them when `named` is None)."""
    from api.services import capability_registry, data_catalogue, door_build_rules
    gate = door_build_rules.rule_gate_on()
    text = (contract() + "\n\n## UCT data (each read with bar.data('<id>'), listed in data: [...])\n\n" + data_catalogue.index_text()
            + "\n\n" + data_catalogue.STAND_IN_RULE              # ⭐⭐ (2026-12-01) one stand-in rule for every lane
            + "\n\n" + data_catalogue.TTM_QUARTER_RULE           # ⭐⭐ (live verify 2026-12-02, T211) never a quarter from TTM
            + "\n\n" + (door_build_rules.js_core_text() if gate else door_build_rules.text("js"))
            + "\n\n" + capability_registry.prompt_text("js")     # ⭐⭐ (2026-12-10) what each lane draws, generated
            + "\n\n" + CLARIFY_RULE)                             # ⭐⭐ (2026-12-13) a vague new ask gets ONE question
    from api.services import door_cache              # (2026-12-22) the lifetime asked for: an hour (DOOR_CACHE_TTL)
    blocks = [{"type": "text", "text": text, "cache_control": door_cache.mark()}]
    # (2026-12-16) the tools this ask names ride beside the request itself (`_messages`); here, the rules they replace
    extra = door_build_rules.js_gated_text(named, without=gated_tools_text(named)[1]) if gate else ""
    if extra:
        blocks.append({"type": "text", "text": extra})
    return blocks


def system_text() -> str:
    """Everything the lane can be told, every gate open: what a test of "the lane holds this rule" reads."""
    return "\n\n".join(b["text"] for b in system_blocks(None))


_DATA_LIST_RX = re.compile(r"\bdata\s*:\s*\[([^\]]*)\]")
#: (2027-01-01, picture-020) a name put together in code (`bar.data('EV-FED-' + k)`) is no id: the run itself refuses one that is
#: not listed. ⚰️ A right program with every read listed was sent back for it, and the turn ran out of time.
_DATA_CALL_RX = re.compile(r"\bbar\s*\.\s*data\s*\(\s*['\"]([^'\"]+)['\"](?!\s*\+)")
_SYMBOLS_LIST_RX = re.compile(r"\bsymbols\s*:\s*\[([^\]]*)\]")
_TIMEFRAMES_LIST_RX = re.compile(r"\btimeframes\s*:\s*\[([^\]]*)\]")
_SYMBOL_CALL_RX = re.compile(r"\bbar\s*\.\s*symbol\s*\(\s*['\"]([^'\"]+)['\"]")


def _declared(rx: "re.Pattern[str]", source: str) -> List[str]:
    m = rx.search(source or "")
    if not m:
        return []
    seen: List[str] = []
    for s in re.findall(r"['\"]([^'\"]+)['\"]", m.group(1)):
        if s not in seen:
            seen.append(s)
    return seen


def declared_data(source: str) -> List[str]:
    """The ids a source declares in ``data: [...]`` (a literal list of strings), in order, without repeats."""
    return _declared(_DATA_LIST_RX, source)


#: ⭐⭐ (2026-12-13, rank 4) a symbol SETTING, `vs: { type: 'symbol', default: 'QQQ', label: 'Benchmark' }`: its default
_SYMBOL_SETTING_RX = re.compile(r"\b[A-Za-z_$][\w$]*\s*:\s*\{[^{}]*?\btype\s*:\s*['\"]symbol['\"][^{}]*\}")
_DEFAULT_RX = re.compile(r"\bdefault\s*:\s*['\"]([^'\"]+)['\"]")


def symbol_setting_defaults(source: Any) -> List[str]:
    """The default tickers of a source's symbol settings, upper-cased (`jsLane/prelude.js::__inputSymbols` reads them)."""
    out: List[str] = []
    for m in _SYMBOL_SETTING_RX.finditer(source if isinstance(source, str) else ""):
        d = _DEFAULT_RX.search(m.group(0))
        if d and d.group(1).strip():
            out.append(d.group(1).strip().upper())
    return out


def declared_symbols(source: str) -> List[str]:
    """⭐⭐ (2026-11-30, gap #1) the tickers a source declares in ``symbols: [...]``, upper-cased (the sandbox's reading),
    and (2026-12-13, rank 4) its symbol settings' defaults, which the sandbox declares too."""
    listed = [s.strip().upper() for s in _declared(_SYMBOLS_LIST_RX, source) if s.strip()]
    return list(dict.fromkeys(listed + symbol_setting_defaults(source)))


#: ⭐⭐ (2026-12-13, rank 4 of path-69-to-99; set A state_machine-031 "RS vs QQQ", relative_strength-021 SMH) THE ONE OTHER
#: SYMBOL A FIRST BUILD READS IS A SETTING, with no call: the program read it as a literal, so changing the benchmark
#: needed a chat turn. Only when every `bar.symbol` reads that one literal ticker and the program declares no symbol setting;
#: named "Benchmark" when the program is relative to it (`relative_symbols`), else "Symbol". The caller keeps the original
#: when the rewritten program does not pass its check.
_LITERAL_SYMBOL_CALL = re.compile(r"\bbar\s*\.\s*symbol\s*\(\s*(['\"])([^'\"]+)\1")
_INPUTS_OPEN = re.compile(r"\binputs\s*:\s*\{")
_INDICATOR_OPEN = re.compile(r"\bindicator\s*\(\s*\{")


def with_benchmark_setting(source: Any) -> Any:
    """``source`` with its one literal other symbol made a symbol setting (above), or ``source`` as it was."""
    if not isinstance(source, str) or "bar.symbol" not in source.replace(" ", "") or symbol_setting_defaults(source):
        return source
    calls = list(_LITERAL_SYMBOL_CALL.finditer(source))
    every = re.findall(r"\bbar\s*\.\s*symbol\s*\(", source)
    tickers = {m.group(2).strip().upper() for m in calls}
    if not calls or len(calls) != len(every) or len(tickers) != 1:
        return source
    ticker = next(iter(tickers))
    if any(t != ticker for t in declared_symbols(source)) or len(_SYMBOLS_LIST_RX.findall(source)) > 1:
        return source
    bench = ticker in relative_symbols(source)
    key = next((k for k in (("benchmark", "vsSymbol") if bench else ("symbol", "otherSymbol"))
                if not re.search(r"\binput\s*\.\s*" + k + r"\b|\b" + k + r"\s*:", source)), None)
    if key is None:
        return source
    spec = f"{key}: {{ type: 'symbol', default: '{ticker}', label: '{'Benchmark' if bench else 'Symbol'}' }}, "
    out = _LITERAL_SYMBOL_CALL.sub(f"bar.symbol(bar.input.{key}", source)
    out = _SYMBOLS_LIST_RX.sub("symbols: []", out, count=1)
    opened = _INPUTS_OPEN.search(out)
    if opened:
        return out[:opened.end()] + " " + spec + out[opened.end():]
    opened = _INDICATOR_OPEN.search(out)
    if not opened:
        return source
    return out[:opened.end()] + "\n  inputs: { " + spec + "}," + out[opened.end():]


#: (review of #3886, B3) `const spy = bar.symbol('SPY', 'close')`
_JS_SYMBOL_VAR = re.compile(r"\b(?:const|let|var)\s+(\w+)\s*=\s*bar\.symbol\(\s*['\"]([^'\"]+)['\"]")
_JS_CLOSE = r"bar\.close"


def relative_symbols(source: Any) -> List[str]:
    """⭐⭐ (review of #3886, B3) The tickers a program is RELATIVE to: `bar.symbol('<T>', ...)` divided by, or
    differenced against, the chart's own `bar.close` (held in a variable or inline). [] when unsure."""
    if not isinstance(source, str) or not source.strip():
        return []
    out: List[str] = []
    for m in _JS_SYMBOL_VAR.finditer(source):
        var = re.escape(m.group(1))
        if re.search(_JS_CLOSE + r"\s*[-/]\s*" + var + r"\b|\b" + var + r"\s*[-/]\s*" + _JS_CLOSE + r"\b", source):
            out.append(m.group(2).strip().upper().split(":")[-1])
    for m in re.finditer(_JS_CLOSE + r"\s*[-/]\s*bar\.symbol\(\s*['\"]([^'\"]+)['\"]", source):
        out.append(m.group(1).strip().upper().split(":")[-1])
    return list(dict.fromkeys(out))


def declared_timeframes(source: str) -> List[str]:
    """⭐⭐ (2026-11-30, gap #1) the codes a source declares in ``timeframes: [...]``, upper-cased."""
    return list(dict.fromkeys(s.strip().upper() for s in _declared(_TIMEFRAMES_LIST_RX, source) if s.strip()))


_PANE_RX = re.compile(r"\bpane\s*:\s*['\"](price|own)['\"]")
#: a reply that places what it draws over the candles
_PRICE_PANE_CLAIM = re.compile(
    r"\b(?:on|over|onto|in|across)\s+(?:the\s+|your\s+)?(?:price\s+(?:pane|chart|panel|scale)|candles?|candlesticks?"
    r"|main\s+chart)\b", re.I)
#: ⭐ (2026-12-02, dev V144) said when a program draws in its own pane and the reply put its drawings over the candles
PANE_OWN_NOTE = ("It draws in its own pane below the price chart, so its lines, levels and labels are in that pane, "
                 "not over the candles.")


_ANY_PANE_RX = re.compile(r"\bpane\s*:\s*['\"](price|own[2-4]?)['\"]")


def panes_used(source: Any) -> set:
    """⭐⭐ (2026-12-13, set d multi_part-D002 / -D007 / -D008, picture-D003) every pane the program names, the indicator's
    and its outputs' and drawings' own (`engine/paneParts.js`: one indicator draws on the candles AND in panes below)."""
    return set(_ANY_PANE_RX.findall(source)) if isinstance(source, str) else set()


def declared_pane(source: Any) -> Optional[str]:
    """``'price'`` or ``'own'`` as the program declares it, or None."""
    m = _PANE_RX.search(source) if isinstance(source, str) else None
    return m.group(1) if m else None


def _statements(reply: Any) -> str:
    """⭐ (2026-12-21, rig M028) the reply without its questions: an offer ("Want markers on the candles when RSI
    crosses back above 30?") says where a NEXT change would draw, never where this program draws, so it is no claim
    `with_pane_note` corrects (it put "It draws in its own pane below the price chart" after a reply that had just said so)."""
    text = reply if isinstance(reply, str) else ""
    return " ".join(m.group(0) for m in _SENTENCE.finditer(text) if not m.group(0).rstrip().endswith("?"))


def with_pane_note(reply: str, source: Any) -> str:
    """The reply, with `PANE_OWN_NOTE` added when the program draws in its own pane and the reply says (in a statement,
    not an offer) it draws on the price chart (the sandbox draws EVERY drawing in the indicator's one pane:
    `script_lane_contract.md`)."""
    if (declared_pane(source) == "own" and "price" not in panes_used(source)
            and _PRICE_PANE_CLAIM.search(_statements(reply)) and PANE_OWN_NOTE not in (reply or "")):
        return f"{reply} {PANE_OWN_NOTE}".strip()
    return reply


# ⭐⭐ (2026-12-06 exam class D) A DRAWING LIMIT THE LANE DOES NOT HAVE IS NEVER SAID. A reply claimed a cap ("only
# the last 50 labels are kept") for a program that keeps every one: the JavaScript lane's ONE cap is
# `drawingBounds.json`'s maxDrawings (the newest kept, of each kind). A FACT read off the reply and the program: a sentence stating a
# number as a cap on drawings is dropped when that number is neither the lane's cap nor written in the program (a
# member-asked "keep the last 20" is in the source as 20).
_DRAW_NOUN = r"(?:labels?|lines?|boxes|box|drawings?|shapes?|markers?|objects?|arrows?|tables?)"
_LIMIT_CLAIM = re.compile(
    r"\b(?:limit(?:s|ed|ation)?|caps?(?:ped)?|max(?:imum)?|at\s+most|up\s+to|no\s+more\s+than|only\s+(?:the\s+)?"
    r"(?:last|latest|most\s+recent|newest|first)|keeps?\s+(?:only\s+)?(?:the\s+)?(?:last|latest|most\s+recent))\b"
    r"[^.!?\n]{0,60}?\b(\d{1,5})\b[^.!?\n]{0,30}?\b" + _DRAW_NOUN + r"\b"
    r"|\b(\d{1,5})\s*(?:[-\s]\s*)?" + _DRAW_NOUN + r"\b[^.!?\n]{0,40}?\b(?:limit|cap|max(?:imum)?|at\s+(?:a\s+)?time)\b"
    r"|\b" + _DRAW_NOUN + r"\b[^.!?\n]{0,30}?\b(?:limited|capped|restricted)\s+(?:to|at)\s+(\d{1,5})\b",
    re.I)


def without_false_drawing_limit(reply: Any, source: Any) -> Any:
    """The reply without any sentence that claims a drawing cap the program and the lane do not have. Never raises."""
    try:
        if not isinstance(reply, str) or not reply:
            return reply
        from api.services import script_server_lane as ssl
        cap = int(ssl.drawing_caps()["maxDrawings"])
        code = str(source or "")
        kept = []
        dropped = False
        # ⭐⭐ (2026-12-09, communication audit D8) split digit- and name-safe (`sentences_of`: "0.5" and "bar.alert()" are
        # never sentence ends), and the reply comes back UNCHANGED when no sentence was dropped
        for _start, _end, s in sentences_of(reply):
            m = _LIMIT_CLAIM.search(s)
            n = (m.group(1) or m.group(2) or m.group(3)) if m else None
            if n is not None and int(n) != cap and not re.search(r"(?<![\w.])" + n + r"(?![\w.])", code):
                dropped = True
                continue
            kept.append(s)
        if not dropped:
            return reply
        out = re.sub(r"[ \t]+", " ", " ".join(x.strip() for x in kept)).strip()
        return out or reply
    except Exception:                               # noqa: BLE001 -- the reply as written
        return reply


# ⭐⭐ (2026-12-07 exam) A DRAWING CAP THAT CUTS HISTORY IS SAID. A label set kept to the newest 300 (the program removed
# the oldest past 300) shipped under a reply that said nothing, and the member saw labels stop partway back. Read off the
# PROGRAM, never the model: a length test against a number beside a removal (bar.remove / shift / splice) is a cap of
# that many drawings, and the reply says it (`DRAWING_CAP_NOTE`) unless it already names that number.
_CAP_TEST = re.compile(r"\b(\w*)\s*\.\s*length\s*>=?\s*(\d{1,5})\b")
#: ⭐ (2026-12-11, gallery market-direction-ftd graded 60) a REMOVAL OF A DRAWING is `bar.remove(...)`: a rolling window of
#: numbers (`if (s.dist.length > bar.input.distWin) s.dist.shift()`, 25 distribution flags) removes no drawing, and the
#: reply was told "it keeps only the newest 25 drawings (setting: distWin)" of a script that draws none
_REMOVAL = re.compile(r"\bbar\s*\.\s*remove\s*\(")
DRAWING_CAP_NOTE = ("It keeps only the newest {n} {noun} on the chart: older ones are removed as new ones are drawn, so "
                    "history further back is not marked.")


#: ⭐⭐ (2026-12-08 exam) A CAP SET BY AN INPUT IS A CAP TOO: ``labels.length > bar.input.maxLabels`` (or a const holding
#: it) with the oldest removed dropped drawings past the input's default and nothing said so. Its number is the input's
#: declared default, and the reply names the setting.
_CAP_INPUT_TEST = re.compile(r"\b(\w*)\s*\.\s*length\s*>=?\s*(?:bar\s*\.\s*input\s*\.\s*([A-Za-z_]\w*)|([A-Za-z_]\w*))\b(?!\s*[.(\[])")
DRAWING_CAP_INPUT_NOTE = ("It keeps only the newest {n} {noun} on the chart (setting: {setting}): older ones are removed as "
                          "new ones are drawn, so history further back is not marked.")


def _cap_noun(name: str) -> str:
    name = (name or "").lower()
    return ("labels" if "label" in name or "lbl" in name else "lines" if "line" in name
            else "boxes" if "box" in name else "drawings")


#: the oldest entry leaving a list
_DROPS_OLDEST = re.compile(r"\.\s*shift\s*\(|\.\s*splice\s*\(\s*0\b")


def _own_body(code: str, at: int) -> str:
    """What a test at ``at`` governs: its `{ ... }` block (to the first closing brace), else its one statement (to the
    first `;` or line end); at most 160 characters either way."""
    rest = code[at:at + 160]
    opened = re.match(r"[\s)&|!\w.<>=+\-*/\[\]'\"]*?\)\s*\{", rest)
    if opened:
        end = rest.find("}", opened.end())
        return rest[:end if end >= 0 else len(rest)]
    end = min((i for i in (rest.find(";"), rest.find("\n")) if i >= 0), default=len(rest))
    return rest[:end]


def _input_default(code: str, setting: str) -> Optional[int]:
    m = re.search(r"\b" + re.escape(setting) + r"\s*:\s*\{[^{}]*?\bdefault\s*:\s*(\d{1,5})\b", code)
    return int(m.group(1)) if m else None


def drawing_cap_setting(source: Any) -> Optional[Tuple[int, str, Optional[str]]]:
    """``(n, noun, setting)`` when the program keeps at most n drawings by removing the oldest: ``setting`` is the
    input that sets n (its declared default), or None for a literal n. Never raises."""
    try:
        code = _code_views(source)[1] if isinstance(source, str) else ""
        for m in _CAP_TEST.finditer(code):
            # (2026-12-16, capability K022: "It keeps only the newest 0 drawings") `length > 0` asks whether anything is
            # held, never how many are kept
            # ⭐⭐ (2026-12-19, capability K022 again: "It keeps only the newest 2 drawings" under 49 labels) a GUARD is
            # not a cap: `if (P.length >= 2) bar.remove('zl' + last[0]); P.pop()` replaces the NEWEST point when a swing
            # extends. A cap drops the OLDEST (`.shift()`, `.splice(0, ...)`) in the test's OWN statement or block
            body = _own_body(code, m.end())
            if int(m.group(2)) and _REMOVAL.search(body) and _DROPS_OLDEST.search(body):
                return int(m.group(2)), _cap_noun(m.group(1) or ""), None
        for m in _CAP_INPUT_TEST.finditer(code):
            if not _REMOVAL.search(code[m.end():m.end() + 160]):
                continue
            setting = m.group(2)
            if not setting:
                held = re.search(r"\b(?:const|let|var)\s+" + re.escape(m.group(3))
                                 + r"\s*=\s*(?:Math\s*\.\s*\w+\s*\(\s*)?bar\s*\.\s*input\s*\.\s*([A-Za-z_]\w*)", code)
                setting = held.group(1) if held else None
            n = _input_default(code, setting) if setting else None
            if n is not None:
                return n, _cap_noun(m.group(1) or ""), setting
        return None
    except Exception:                              # noqa: BLE001
        return None


def drawing_cap_of(source: Any) -> Optional[Tuple[int, str]]:
    """``(n, noun)`` when the program keeps at most n drawings by removing the oldest, else None. Never raises."""
    cap = drawing_cap_setting(source)
    return (cap[0], cap[1]) if cap else None


def with_drawing_cap_note(reply: Any, source: Any) -> str:
    """The reply, with `DRAWING_CAP_NOTE` after it when the program caps its drawings and the reply does not say that
    number (an input's cap: `DRAWING_CAP_INPUT_NOTE`, unless the reply names both the number and the setting). Never
    raises."""
    text = str(reply or "")
    cap = drawing_cap_setting(source)
    if not cap:
        return text
    said_n = re.search(r"(?<![\w.])" + str(cap[0]) + r"(?![\w.])", text)
    if cap[2] is None:
        return text if said_n else (text.rstrip() + " " + DRAWING_CAP_NOTE.format(n=cap[0], noun=cap[1])).strip()
    if said_n and re.search(r"\b" + re.escape(cap[2]) + r"\b", text):
        return text
    # ⭐ (2026-12-14, set d drawing_set-D002/D004/D006) the reply that already says the cap in its own words ("keeps the
    # newest 3 boxes") is not told it again in the door's words
    if said_n and _CAP_SAID.search(text):
        return text
    # ⭐ (2026-12-14, set d volume-D003) the member reads the setting's LABEL in the panel, never its code name
    label = _input_label(str(source or ""), cap[2]) or cap[2]
    return (text.rstrip() + " " + DRAWING_CAP_INPUT_NOTE.format(n=cap[0], noun=cap[1], setting=label)).strip()


#: a reply that speaks of a cap already: "the newest 3", "latest 50", "keeps 20", "most recent 10"
_CAP_SAID = re.compile(r"\b(?:newest|latest|most\s+recent|keeps?|kept|last)\b", re.I)


def _input_label(code: str, setting: str) -> Optional[str]:
    m = re.search(r"\b" + re.escape(setting) + r"\s*:\s*\{([^{}]*)\}", code)
    lab = re.search(r"\b(?:label|title|name)\s*:\s*(['\"`])((?:(?!\1).){1,60})\1", m.group(1)) if m else None
    return lab.group(2).strip() if lab else None


# ⭐⭐ (2026-12-04, capability sweep T164) A DRAWING FOR A FUTURE DATE SITS ON THE NEWEST BAR. The sandbox refuses a
# drawing placed after the bar being computed (`prelude.js`: script:object-future), so a line for the next earnings date
# stands on the chart's newest bar however the reply puts it ("marks the day once the chart scrolls there" was false).
# A FACT read off the program, never its words: a program that reads a next-schedule read (a catalogue field
# UCT_NEXT_*) and draws gets the door's sentence after its reply. The sentence is true whatever the program draws
# (re-review of #3870: a trigger that needed the read inside a drawing's own arguments missed T164's own line).
FUTURE_DATE_NOTE = ("Where it sits: anything this draws for the next scheduled report stands on the chart's newest "
                    "bar, not on the report date itself.")
#: (2026-12-16) a drawing may now be placed ahead of the bar (`drawingBounds.json` maxFutureBars): a program that does is
#: not described by the note
_DRAWS_AHEAD_RX = re.compile(r"\bbar\s*\.\s*(?:index|count)\s*\+")
_DRAWING_CALL_RX = re.compile(r"\bbar\s*\.\s*(?:line|label|shape|box)\s*\(")


def future_schedule_reads(source: Any) -> List[str]:
    """The next-schedule reads (catalogue fields UCT_NEXT_*) a source declares in ``data: [...]``."""
    if not isinstance(source, str):
        return []
    reads = data_catalogue.reads()
    return [t for t in declared_data(source) if str((reads.get(t) or {}).get("field") or "").startswith("UCT_NEXT_")]


def with_placement_note(reply: str, source: Any) -> str:
    """The reply, with `FUTURE_DATE_NOTE` added when the program reads a next-schedule read and draws (in code, not a
    comment or a string)."""
    if FUTURE_DATE_NOTE in (reply or "") or not future_schedule_reads(source):
        return reply
    code = _code_views(source)[1]
    if not _DRAWING_CALL_RX.search(code) or _DRAWS_AHEAD_RX.search(code):
        return reply
    if not next_schedule_value_used(source):          # (gallery bo5) a read only tested for being there draws nothing
        return reply                                   # for the next report: the note would describe another build
    return f"{reply} {FUTURE_DATE_NOTE}".strip()


def next_schedule_value_used(source: Any) -> bool:
    """Does the program USE a next-schedule read's value (in arithmetic, an argument, a comparison with a number), not
    only test that it is there (``nx !== null``)? (gallery best-of-5, anchored-vwap-earnings: the next-report read only
    set a "has earnings" flag, and the reply still said what it draws for the next scheduled report.)"""
    try:
        code = _code_views(source)[0]                  # comments out, the read's quoted name kept
        for read in future_schedule_reads(source):
            q = re.escape(read)
            names = re.findall(r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*bar\s*\.\s*data\s*\(\s*['\"`]" + q, code)
            direct = len(re.findall(r"bar\s*\.\s*data\s*\(\s*['\"`]" + q + r"['\"`]\s*\)", code)) - len(names)
            if direct > 0:
                return True
            for name in names:
                n = re.escape(name)
                rest = re.sub(r"\b" + n + r"\s*[!=]==?\s*(?:null|undefined)\b|\b(?:null|undefined)\s*[!=]==?\s*" + n + r"\b",
                              " ", code)
                if len(re.findall(r"(?<![\w$.])" + n + r"(?![\w$])", rest)) > 1:   # more than its own declaration
                    return True
        return False
    except Exception:                                  # noqa: BLE001 -- the note as before
        return True


# ⭐⭐ (2026-12-04, frontier F025, the JavaScript lane's half) A PROGRAM THE ASSISTANT WROTE IS RUN BEFORE IT IS OFFERED.
# The Pine lane reads its script's structure (`pine_authoring.compile_problem`); a JavaScript program can be RUN here, in
# the same QuickJS the chart's sandbox uses (`script_server_lane.run`, the chart's own prelude). A self-contained
# program runs on synthetic bars: one that throws (a function it never defines, a typo, a broken statement) is repaired,
# and refused by name when every attempt fails (`SHAPE_GATE`), never offered. A program that declares data, another
# symbol or another timeframe is only compiled (those reads are not served to a probe). Skipped where QuickJS is absent.
#
# ⭐⭐ (frontier F118) and the same run says when a VISIBLE line or histogram on the price pane is on another scale from
# price (an oscillator's 0-100 drawn over a ~1000 price): a HINT, sent back once while a call is left, never a refusal.
PROBE_PRICE = 1000.0


#: ⭐⭐ (2026-12-21) the symbol the probe's made-up bars are "of" (`bar.ticker`): a name no setting holds, so a program
#: that draws only on the tickers a member types is as quiet here as on a chart of another symbol (never '' === '')
PROBE_TICKER = "UCTPROBE"


def _probe_bars(n: int = 160) -> List[Dict[str, Any]]:
    import math
    out, price = [], PROBE_PRICE
    for i in range(n):
        o = price
        c = price * (1 + 0.012 * math.sin(i / 7.0) + 0.004 * math.cos(i / 3.0))
        out.append({"o": o, "h": max(o, c) * 1.004, "l": min(o, c) * 0.996, "c": c, "v": 1_000_000.0 + 1000 * i,
                    "t": (1_700_000_000 + i * 86400) * 1000})
        price = c
    return out


#: the probe's data reads start blank for this many bars (a read's history can be shorter than the chart's)
PROBE_DATA_BLANK = 5


def _probe_data_columns(ids: Any, n: int) -> Dict[str, List[Optional[float]]]:
    """{id: column} for each declared data read: blank for `PROBE_DATA_BLANK` bars, then a value held 5 bars at a time
    (a release series' shape). {} when none is declared. Never raises."""
    import math
    try:
        out: Dict[str, List[Optional[float]]] = {}
        for k, i in enumerate(list(ids or [])):
            out[str(i)] = [None if j < PROBE_DATA_BLANK else round(100.0 + 10.0 * math.sin((j // 5) / 3.0 + k), 4)
                           for j in range(n)]
        out.update(_probe_options(n) if OPTIONS_READ in out else {})
        out.update(_probe_pictures(list(out), n))
        return out
    except Exception:                              # noqa: BLE001
        return {}


OPTIONS_READ = "EV-FOS-D0"                      # ``script_server_lane.OPTIONS_READ``: what ``bar.options()`` reads


def _probe_pictures(ids: List[str], n: int) -> Dict[str, Any]:
    """⭐⭐ (2026-12-31) Made congress trades, segments and calls for a program that reads them: never a company's own words."""
    from datetime import datetime, timezone

    from api.services import chart_pictures
    from api.services import script_server_lane as ssl
    newest = datetime.fromtimestamp(1_700_000_000 + (n - 1) * 86400, tz=timezone.utc).date()
    return {ssl.now_key(i): chart_pictures.probe(chart_pictures.READS[i][0], newest) for i in ids if i in chart_pictures.READS}


def _probe_options(n: int) -> Dict[str, List[Optional[float]]]:
    """A made options picture around the probe's price, as ``bar.options()`` is handed it: 21 strikes, a wall either side."""
    from api.services import script_server_lane as ssl
    rows = [[float(PROBE_PRICE * (0.9 + 0.01 * k)), 1000.0 + 300 * (k % 5), 900.0 + 250 * (k % 4), 2e6 + 1e5 * k, -2e6 + 5e4 * k]
            for k in range(21)]
    return {ssl.OPTIONS_NOW_KEY: ssl.options_now_column({
        "asOf": 1_700_000_000, "spot": PROBE_PRICE, "callWall": rows[15][0], "putWall": rows[5][0], "zeroGamma": rows[9][0],
        "strikes": rows}, n)}


#: ⭐⭐ (2026-12-10, picture round 5) the sandbox's refusals of an OUTPUT's value or declaration (`prelude.js`
#: ``script:output`` / ``script:colour``): the browser refuses the same program, so it is repaired before it ships
OUTPUT_GUARDS = frozenset({"script:output", "script:colour"})
#: the outputs that draw a value on every bar they hold one (a marker or a background may rightly never fire on the probe)
_VALUE_TYPES = ("line", "histogram", "area", "step")


def _typed_in(meta: Any, bars: List[Mapping[str, Any]]) -> Dict[str, Any]:
    """Each setting left blank by default (a number 0, a switch off, empty text) filled as a member would type it: a
    number with the probe's newest close, a switch on. {} when no setting is blank."""
    out: Dict[str, Any] = {}
    close = bars[-1]["c"] if bars else 100.0
    for key, spec in ((meta or {}).get("inputs") or {}).items():
        if not isinstance(spec, Mapping):
            continue
        d = spec.get("default")
        if isinstance(d, bool):
            if d is False:
                out[key] = True
        elif isinstance(d, (int, float)) and d == 0:
            out[key] = round(float(close), 2) if spec.get("type") == "float" else max(1, int(close))
    return out


#: the chart adds a JavaScript indicator only with one declared output, a table-only one included (`output_problem`)
NO_OUTPUT_PROBLEM = ("the program declares no output, and the chart adds an indicator only with at least one declared output, "
                     "even when everything it shows is a table, labels or other drawings: keep every drawing and also declare "
                     "one output, for example `outputs: { v: { type: 'value' } }` (a number per bar that is not drawn) with "
                     "compute() returning `{ v: bar.close }`")


_EMPTY_OUTPUTS = re.compile(r"\boutputs\s*:\s*\{\s*\}")
_COMPUTE_PARAM = re.compile(r"\bcompute\s*(?::\s*function\s*)?\(\s*([A-Za-z_$][\w$]*)\s*\)")


def mend_no_output(source: Any) -> Optional[str]:
    """⭐ (2026-12-13, live check LC11) THE NO-OUTPUT PROGRAM, MENDED WITHOUT A MODEL CALL. A table-only answer written with
    ``outputs: {}`` is refused by the chart (``NO_OUTPUT_PROBLEM``), and its repair call could fail on something else, so the
    owner's ATR table was "refused for good" twice. The fix is the one the problem itself names: declare one value output
    (a number per bar that is not drawn) and return the bar's close for it. The program is mended only where it is plain
    (one empty ``outputs``, a named ``compute`` parameter); it is shipped only if it then runs clean (``program_check``)."""
    if not isinstance(source, str) or len(_EMPTY_OUTPUTS.findall(source)) != 1:
        return None
    m = _COMPUTE_PARAM.search(source)
    if not m:
        return None
    out = _EMPTY_OUTPUTS.sub("outputs: { v: { type: 'value', label: 'Close' } }", source)
    return re.sub(r"\breturn\s*\{\s*\}", "return { v: " + m.group(1) + ".close }", out)


#: the engine's refusal of an object returned for an output not declared to take one (`prelude.js`, script:output)
_RETURNED_OBJECT = re.compile(r"outputs\.(\w+) returned an object")
_OUTPUTS_AT = re.compile(r"\boutputs\s*:\s*\{")
_BAR_COLOUR_TYPES = re.compile(r"""\btype\s*:\s*['"](?:line|step|histogram|marker)['"]""")   # (2026-12-15) a marker too


def mend_bar_color(source: Any, problem: Any) -> Optional[str]:
    """⭐⭐ (2026-12-14, set d event_memory-D001, four runs) A COLOURED VALUE WITHOUT ITS DECLARATION, MENDED WITHOUT A CALL.
    A line, step or histogram returning ``{ value, color }`` with no ``barColor: true`` is refused by the chart, and the
    model's one repair returned the same program again, so the build shipped refused. The fix is the one the refusal
    names: ``barColor: true`` on that output's declaration (inside ``outputs``, never an input of the same name). None
    when the refusal is another, or the output is no line, step or histogram, or already declares it."""
    m = _RETURNED_OBJECT.search(str(problem or ""))
    at = _OUTPUTS_AT.search(source) if isinstance(source, str) and m else None
    if not at:
        return None
    decl = re.compile(r"\b" + re.escape(m.group(1)) + r"\s*:\s*\{([^{}]*)\}").search(source, at.end())
    if not decl or "barColor" in decl.group(1) or not _BAR_COLOUR_TYPES.search(decl.group(1)):
        return None
    open_at = source.index("{", decl.start())
    return source[:open_at + 1] + " barColor: true," + source[open_at + 1:]


#: the most outputs one turn's bar-colour mend declares (each costs one run of `program_check`)
_BAR_COLOUR_MENDS = 6


def mend_bar_colors(source: Any, problem: Any) -> Tuple[Optional[str], Any]:
    """⭐⭐ (2026-12-22, rig set d drawing_set-D001, 3 of 3) EVERY OUTPUT THE REFUSAL WOULD NAME, NOT ONLY THE FIRST. Two
    markers (`up`, `dn`) each returned ``{ value, color }``: the run stops at the first, `mend_bar_color` declared it,
    the check then stopped at the second, and the mend was dropped for a 10 s repair call. ``(mended, its program_check)``
    once the program runs clean, else ``(None, None)``. With ``DOOR_SHAPE_MEND`` off, one output only (as before)."""
    times = _BAR_COLOUR_MENDS if shape_mend_on() else 1
    for _ in range(times):
        mended = mend_bar_color(source, problem)
        if not mended:
            return None, None
        again = program_check(mended)
        if again[0] is None:
            return mended, again
        source, problem = mended, again[0]
    return None, None


def blank_on_probe(problem: Any, source: Any) -> bool:
    """Does this `output_problem` say only that the program was BLANK on our made-up bars? ⭐⭐ (2026-12-12, the 300 round:
    state_machine-023) "after an earnings gap up, mark Drift" waits for an event those 160 bars never hold: a sound program
    was refused, the turn ended with nothing and the member read "I ran out of time". ⛔ A program with no declared output
    is never excused, drawing calls or not: the chart refuses it on any bars (`NO_OUTPUT_PROBLEM`)."""
    said = str(problem or "")
    return "no number on any of UCT's" in said


def output_problem(meta: Any, columns: Any, drawings: int, n: int) -> Optional[str]:
    """⭐⭐ (2026-12-10, picture round 5) A PROGRAM THAT RUNS BUT DRAWS NOTHING: no output and no drawing, or a
    line / histogram / area / step output with no number on any probe bar (NaN, or nothing, everywhere). The
    problem in plain words for ONE repair, or None. Never raises."""
    import math
    try:
        outs = {k: v for k, v in ((meta or {}).get("outputs") or {}).items() if isinstance(v, Mapping)}
        if not outs:
            # ⛔⛔ (2026-12-12, the 100-idea round) THE CHART'S OWN RULE, WITH OR WITHOUT DRAWINGS. A program whose whole
            # answer is a table (or labels) and that declares no output passed here, and the chart refused the build it was
            # handed: `defSchema.js` "a definition must declare at least one plot or one event", the builder's own
            # `jsScriptAnswer.checkJs` "the program declares no outputs", the save door's "at least one plot". A script
            # document's drawings ride its columns, so with no output it has nothing to carry them. One repair, here.
            return (NO_OUTPUT_PROBLEM + (" (its drawings stay as they are)" if drawings else ""))
        empty = [k for k, v in outs.items() if str(v.get("type") or "line") in _VALUE_TYPES
                 and not any(isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)
                             for x in (columns or {}).get(k) or [])]
        if not empty:
            return None
        named = ", ".join(f"`{k}`" for k in empty[:4])
        return (f"the output{'s' if len(empty) > 1 else ''} {named} {'have' if len(empty) > 1 else 'has'} no number "
                f"on any of UCT's {n} check bars (NaN or nothing everywhere): return a finite number for it on the "
                f"bars it draws")
    except Exception:                                      # noqa: BLE001 -- the probe never blocks a turn
        return None


def program_check(source: Any) -> Tuple[Optional[str], Optional[str]]:
    """``(problem, scale_hint)`` for THIS program: why it does not compile or stops with an error (a repair, then a
    refusal), and whether a visible price-pane output is on another scale from price (a hint). ``(None, None)`` where
    QuickJS is absent or the program holds."""
    from api.services import script_server_lane as ssl
    if not isinstance(source, str) or not source.strip() or not ssl.available():
        return None, None
    theirs = door_saved_uses.problem(source)               # (2026-12-30) a saved indicator it names that is not there
    if theirs:
        return theirs, None
    import quickjs
    if declared_symbols(source) or declared_timeframes(source):
        try:
            quickjs.Context().eval("(function () {\n" + source + "\n})")
        except quickjs.JSException as exc:
            return f"the program does not compile: {str(exc).splitlines()[0][:200]}", None
        # (2026-12-13, eval multi_timeframe-D004) a program that reads another symbol or timeframe is only compiled here,
        # so a declared-empty ``outputs`` (read off its text, comments aside) is said here, where ``mend_no_output`` mends it
        if _EMPTY_OUTPUTS.search(re.sub(r"//[^\n]*", "", source)):
            return NO_OUTPUT_PROBLEM, None
        return None, None
    bars = _probe_bars()
    source = door_saved_uses.placed(source, bars[-1]["c"])      # (2026-12-30) a price the member sets on the chart, set
    # ⭐⭐ (2026-12-07 exam: "not a function", "toFixed of undefined", "unknown series 'comm'") A PROGRAM ON UCT DATA IS
    # RUN TOO, never only compiled: each declared read is supplied as a release-like probe column (blank for its first
    # bars, as a short history is, then a value held for 5 bars at a time), so a throw on a data read is repaired here.
    # (2026-12-30) and each saved indicator it uses, as a column of the same shape
    columns = _probe_data_columns([*declared_data(source), *door_saved_uses.probe_keys(source)], len(bars))
    try:
        result = ssl.run(source, bars, data_columns=columns, ticker=PROBE_TICKER) if columns else \
            ssl.run(source, bars, ticker=PROBE_TICKER)
    except ssl.ScriptRefused as refused:
        if refused.guard == ssl.GUARD_RUN:
            return f"the program stops with an error when UCT runs it: {str(refused.sentence)[:200]}", None
        if refused.guard in OUTPUT_GUARDS:
            # ⭐⭐ (2026-12-10, picture round 5: "outputs.sig returned an object") the browser refuses the same output
            return f"an output breaks when UCT runs it: {str(refused.sentence)[:200]}", None
        return None, None                                  # a named rule of its own (already said by the sandbox)
    except Exception:                                      # noqa: BLE001 -- the probe never blocks a turn
        return None, None
    meta = result.get("meta") or {}
    empty = output_problem(meta, result.get("columns") or {}, (result.get("drawings") or {}).get("count") or 0,
                           len(bars))
    if empty and _typed_in(meta, bars):
        # a line that appears once the member types a setting ("type your average cost and the line appears"): run
        # again with each blank setting filled; only what is still empty then is a problem
        try:
            again = ssl.run(source, bars, inputs=_typed_in(meta, bars), data_columns=columns, ticker=PROBE_TICKER) \
                if columns else ssl.run(source, bars, inputs=_typed_in(meta, bars), ticker=PROBE_TICKER)
            empty = output_problem(again.get("meta") or meta, again.get("columns") or {},
                                   (again.get("drawings") or {}).get("count") or 0, len(bars))
        except Exception:                                  # noqa: BLE001 -- the probe never blocks a turn
            empty = None
    if empty:
        return empty, None
    if meta.get("pane") != "price":
        # (2026-12-12) lines of far apart sizes in one pane are the self-check's advice, never sent back (`check_one_scale`)
        return None, None
    low = min(b["l"] for b in bars)
    high = max(b["h"] for b in bars)
    for key, spec in (meta.get("outputs") or {}).items():
        if not isinstance(spec, Mapping) or spec.get("type") not in ("line", "histogram", "area"):
            continue
        if spec.get("pane") not in (None, "price"):      # (2026-12-13) an output in a pane of its own: its own scale
            continue
        values = [v for v in (result.get("columns") or {}).get(key) or [] if isinstance(v, (int, float))]
        if len(values) < 10:
            continue
        if max(values) < low * 0.2 or min(values) > high * 5:
            return None, (f"the output `{key}` runs from {min(values):.4g} to {max(values):.4g} while price on UCT's "
                          f"check runs from {low:.4g} to {high:.4g}: a series on another scale from price (an "
                          f"oscillator, a 0-100 reading, a ratio) goes in its own pane (pane: 'own'), never over the "
                          f"candles unless the member asked for it there. When this indicator also draws at price, "
                          f"keep the price part on 'price' and give `{key}` its own pane (`pane: 'own'` on that "
                          f"output); when it draws nothing at price, set the indicator's pane: 'own'")
    return None, None


#: ⭐⭐ (2026-12-04, frontier F040) A PROGRAM IS NEVER SHIPPED UNDER A CANNED LINE WHILE A CALL IS LEFT. A Black-Scholes
#: build of estimated Greeks came back with an empty reply and was offered as "Here is the indicator..." with no word
#: that its numbers are estimates and no "This does not" line. The model is asked once for the reply its build needs.
EMPTY_REPLY_REPAIR = (
    "[js:reply] The reply is empty. In two or three plain sentences say what the indicator draws and where, which "
    "numbers are estimates, proxies or models (and of what), and what it does not do (also in `not_built`). Return the "
    "same program with the reply.")

# ⭐⭐ (2026-12-02, variety set dev V144) THE REPLY NEVER CONTRADICTS WHAT THE PROGRAM DECLARES. A divergence finder
# declared `pane: 'price'` with two markers, and its reply ended "RSI itself is drawn in its own pane below with the 30
# and 70 levels": no pane of its own and no level. Only claims the program's declarations can CONTRADICT are checked,
# and only four kinds (review of #3798: a reader of indicator names over-reached both ways):
#   * a pane of its own against `pane: 'price'` (the reverse, "over the candles" on `pane: 'own'`, is said by the door
#     after the reply: `with_pane_note`);
#   * a histogram, when no output has type 'histogram';
#   * a signal line, when the program declares fewer than two line outputs;
#   * a level at N, when no `hline` output has price N.
# A contradicted claim is sent back once; on the last attempt (a WORDING gate, soft) that sentence alone is cut and the
# door says what the program draws. Nothing else in the reply is touched.
#
# ⛔ READ ONLY THE WORDS ABOUT THE CLAIM. A claim is a keyword in a clause that says the program draws it (draws, plots,
# shows, includes, displays, adds, has, "with its X and Y", or "X is drawn"). An offer, a condition or a denial in that
# clause before the keyword ("you can drag it to its own pane", "if you like, I can add a signal line", "open the
# settings to add levels", "it is not drawn in a separate pane") is no claim. The program's own name speaks for it
# ("MACD Histogram" may say histogram).
REPLY_FIDELITY_GATE = "js:reply-fidelity"
#: (2026-12-05) the formula gate's own name for a read in place of the one named (`dconv.check_named_reads`)
NAMED_READ_GATE = "envelope:named-read-substituted"
_OWN_PANE_CLAIM = re.compile(
    r"\b(?:in|into|on)\s+(?:its|their|a|an|the)\s+(?:own|separate|new|lower|second)\s+(?:pane|panel|window|sub-?chart)\b"
    r"|\b(?:pane|panel|sub-?chart)\s+below\b|\bsub-?pane\b|\blower\s+pane\b", re.I)
_HISTOGRAM = re.compile(r"\bhistograms?\b", re.I)
#: ⭐⭐ (2026-12-17, the reply check's dev run: 4 of its 5 failures) THE CANDLES ARE SAID COLOURED. `barColor: true` on a
#: marker or a line colours THAT plot bar by bar; only an output of `type: 'barcolor'` recolours the chart's candles.
#: A reader of the code takes the first for the second. "bars" is judged only when the program draws no histogram
#: (a histogram's bars are its own).
_CANDLE_PAINT_WORD = r"(?:colou?red|tinted|painted|recolou?red|shaded)"
_UNDER_THE_BAR = re.compile(r"\b(?:under|over|above|below|beneath|on|at|of|to|for|per|in|from)\s+"
                            r"(?:(?:the|that|a|each|every|its|those)\s+)?(?:\w+\s+)?$", re.I)
_CANDLES_COLOURED = re.compile(
    r"\b(?P<noun>candles?|bars?)\s+(?:(?:itself|themselves|too|also|above\s+it|is|are|get|gets|being)\s+){1,3}"
    + _CANDLE_PAINT_WORD + r"\b"
    r"|\bwith\s+(?:the|that|those|each|its)\s+(?P<noun2>candles?|bars?)\s+(?:(?:itself|themselves|also)\s+)?"
    + _CANDLE_PAINT_WORD + r"\b"
    r"|\b(?:colou?rs?|tints?|paints?|recolou?rs?|shades?)\s+(?:the|that|those|each|every)\s+(?:\w+\s+)?"
    r"(?P<noun3>candles?|bars?)\b"
    r"|\b" + _CANDLE_PAINT_WORD + r"\s+(?P<noun4>candles?)\b", re.I)
_SIGNAL_LINE = re.compile(r"\bsignal\s+lines?\b", re.I)
_NUM = r"\d+(?:\.\d+)?"
#: "levels at 30 and 70", "levels, at 30 and 70", or "the 30 and 70 levels" (two numbers or more: "2 levels" and "3
#: levels" are a COUNT, never a level at 2 or 3: re-review of #3798, L1)
_LEVEL_CLAIM = re.compile(
    r"\b(?:levels?|guide\s*lines?|horizontal\s+lines?),?\s+(?:at|of)\s+(" + _NUM
    + r"(?:\s*(?:,|and|&|/|or)\s*" + _NUM + r")*)"
    r"|\b(" + _NUM + r"(?:\s*(?:,|and|&|/)\s*" + _NUM + r")+)\s+(?:levels?|guide\s*lines?)\b", re.I)
#: ⭐⭐ (re-review of #3798, M1) A THRESHOLD THAT IS READ IS NOT A LINE THAT IS DRAWN: "crosses above its 30 level",
#: "crosses its signal line", "the histogram flips", "uses RSI 14 with levels of 30 and 70 to decide". A clause that
#: crosses, flips, uses or decides with the keyword reads it; it claims nothing drawn. ("pane below" is no reading.)
_READ_NOT_DRAWN = re.compile(
    r"\b(?:cross(?:es|ed|ing)?|crossovers?|flip(?:s|ped|ping)?|turns?|decides?|deciding|"
    r"compares?|compared|comparing|tests?|tested|triggers?)\b", re.I)
#: ⭐ (follow-up review of #3799, and its re-review F1) a position word is a READ ("falls below its 30 and 70 levels",
#: "breaks above the levels of 30 and 70", "pushes through the 30 and 70 levels") UNLESS a draw verb comes just before
#: it ("is drawn below the MACD line", "are drawn over the candles", "plots RSI below the candles": where a line is
#: DRAWN).
_POSITION = re.compile(r"\b(?:above|below|under|over|through|beneath)\s+(?:its|the|a|an|their|this|that|\d)", re.I)
_PLACED_BY = re.compile(r"\b(?:draws?|drawn|plots?|plotted|shown|displayed|placed)\s+(?:[\w-]+\s+){0,2}$", re.I)
#: (re-review of #3799, optional) a keyword that DOES something right after it is read, never drawn: "the histogram
#: goes positive", "rises above zero", "turning positive", "changes sign"
_DOES_RIGHT_AFTER = re.compile(r"\s+(?:goes|go|going|rises?|rising|turns?|turning|changes?|changing|moves?|moving)\b",
                               re.I)
#: "uses RSI 14 with levels of 30 and 70 to decide": a read, unless the keyword is said drawn right after it
_READ_BY_USE = re.compile(r"\b(?:uses?|used|using)\b", re.I)
#: ⭐ (follow-up review of #3799) the keyword is itself said to be DRAWN right after it: "its signal line, drawn in
#: orange", "the histogram is drawn below": then "uses" in its clause ("uses a 9 EMA as ...") reads nothing (a cross
#: or a flip still does: "where the MACD crosses its signal line, drawn as a triangle" names the marker)
_DRAWN_RIGHT_AFTER = re.compile(r"\s*,?\s*(?:(?:is|are|gets?)\s+)?(?:drawn|plotted|shown|displayed)\b", re.I)
#: a short item of a comma list ("the MACD line, the signal line and the histogram"): no clause of its own
_LIST_ITEM_WORDS = 8
#: a clause says the program draws something
_DRAW_VERB = re.compile(r"\b(?:draws?|drawn|drawing|plots?|plotted|shows?|shown|includes?|included|displays?|displayed|"
                        r"adds?|added|has|have|with|marks?|marked|sits?|appears?)\b", re.I)
#: (follow-up review of #3799) where a PANE is, said by what the member sees: "You'll see RSI in a pane below", "it
#: shows up in its own pane". For a pane claim only: "you'll see the histogram flip" reads no drawn histogram
#: (re-review L2) never "to see": "To see it in its own pane, change pane to 'own'" is an instruction, no claim
_PANE_SEEN = re.compile(r"(?<!\bto\s)\b(?:see|sees|seen|appears?|appearing|shows?\s+up|showing\s+up)\b", re.I)
#: an offer, a condition or a denial in the clause before a claim
_NOT_A_CLAIM = re.compile(
    r"\b(?:if|would|could|can|may|might|want|wish|like|ask|prefer|not|never|no|without|instead|rather|drag|move|"
    r"settings?|option(?:al|ally)?)\b|n['’]t\b", re.I)
#: a denial in the clause after the keyword
_DENIED_AFTER = re.compile(r"\b(?:is|are|was|were|be)\s+(?:not|never)\b|n['’]t\b|\bno\s+longer\b", re.I)
#: where a clause starts and ends inside a sentence ("and" never ends one: "with its signal line and histogram")
_CLAUSE_EDGE = re.compile(r"[,;:—–()]|\s-\s|\b(?:but|so|while|because|although|though|whereas)\b", re.I)
#: a sentence ends at . ! or ? followed by whitespace or the end of the text, never between digits ("1.5")
_SENTENCE = re.compile(r"\S.*?(?:[.!?](?=\s|$)|$)", re.S)


def sentences_of(text: Any) -> List[Tuple[int, int, str]]:
    """``(start, end, sentence)`` of each sentence of ``text`` (ends at [.!?] before whitespace or the end)."""
    if not isinstance(text, str):
        return []
    return [(m.start(), m.end(), m.group(0)) for m in _SENTENCE.finditer(text) if m.group(0).strip()]


def _block(source: str, at: int) -> str:
    """The text inside the braces that open at ``source[at]`` (strings skipped), or '' when they never close."""
    depth, i, quote = 0, at, None
    while i < len(source):
        ch = source[i]
        if quote:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "'\"`":
            quote = ch
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return source[at + 1:i]
        i += 1
    return ""


def declared_outputs(source: Any) -> List[Dict[str, Any]]:
    """The program's ``outputs: {...}`` as ``[{key, type, label, price}]`` (``type`` 'line' when it names none), in
    order, or []. Read off the source text; the sandbox stays the authority on what runs."""
    if not isinstance(source, str):
        return []
    m = re.search(r"\boutputs\s*:\s*\{", source)
    if not m:
        return []
    body = _block(source, m.end() - 1)
    out: List[Dict[str, Any]] = []
    i = 0
    for e in re.finditer(r"([A-Za-z_$][\w$]*)\s*:\s*\{", body):
        if e.start() < i:
            continue
        inner = _block(body, e.end() - 1)
        i = e.end() + len(inner)
        t = re.search(r"\btype\s*:\s*['\"](\w+)['\"]", inner)
        label = re.search(r"\blabel\s*:\s*(['\"`])((?:(?!\1).){0,200})\1", inner)
        price = re.search(r"\bprice\s*:\s*(-?" + _NUM + r")", inner)
        out.append({"key": e.group(1), "type": t.group(1) if t else "line",
                    "label": label.group(2) if label else "", "price": float(price.group(1)) if price else None,
                    # (2026-12-17) a `value` the member reads in the legend (`legend: true`): undrawn, and shown there
                    "legend": bool(re.search(r"\blegend\s*:\s*true\b", inner))})
    return out


def declared_inputs(source: Any) -> List[Dict[str, Any]]:
    """The program's ``inputs: {...}`` as ``[{key, label}]``, in order, or [] (read off the text, as ``declared_outputs``)."""
    if not isinstance(source, str):
        return []
    m = re.search(r"\binputs\s*:\s*\{", source)
    if not m:
        return []
    body = _block(source, m.end() - 1)
    out: List[Dict[str, Any]] = []
    i = 0
    for e in re.finditer(r"([A-Za-z_$][\w$]*)\s*:\s*\{", body):
        if e.start() < i:
            continue
        inner = _block(body, e.end() - 1)
        i = e.end() + len(inner)
        label = re.search(r"\blabel\s*:\s*(['\"`])((?:(?!\1).){0,200})\1", inner)
        out.append({"key": e.group(1), "label": label.group(2) if label else ""})
    return out


def lost_in_edit(prior_source: Any, source: Any, message: Any) -> List[str]:
    """⭐⭐ (2026-12-13, dev set A on master 57f1e3b0: 4 of 150 "follow-up edit broke something", drawing_set-006 "a follow-up
    asking for labels also removed an existing setting") THE SETTINGS AND OUTPUTS AN EDIT TOOK AWAY THAT THE MEMBER'S WORDS
    NEVER DID, by name ([] when the words take anything away, `edit_preserve.takes_away`). A part kept under a new key
    with its label is kept. The formula lane's rule (`edit_preserve.unasked_removals`), on a program. Never raises ([])."""
    try:
        from api.services import edit_preserve
        if not isinstance(message, str) or edit_preserve.takes_a_part_away(message):
            return []
        out: List[str] = []
        for kind, parse in (("setting", declared_inputs), ("output", declared_outputs)):
            now = parse(source)
            keys = {p["key"] for p in now}
            labels = {p["label"].strip().lower() for p in now if p.get("label")}
            for p in parse(prior_source):
                if p["key"] in keys or (p.get("label") and p["label"].strip().lower() in labels):
                    continue
                out.append(f"the {kind} `{p.get('label') or p['key']}`")
        return out
    except Exception:                                   # noqa: BLE001
        return []


def _number_defaults(source: Any) -> Dict[str, float]:
    """``{input key: its numeric default}`` read off the program's ``inputs`` (an int or float setting)."""
    out: Dict[str, float] = {}
    if not isinstance(source, str):
        return out
    m = re.search(r"\binputs\s*:\s*\{", source)
    if not m:
        return out
    body = _block(source, m.end() - 1)
    i = 0
    for e in re.finditer(r"([A-Za-z_$][\w$]*)\s*:\s*\{", body):
        if e.start() < i:
            continue
        inner = _block(body, e.end() - 1)
        i = e.end() + len(inner)
        if re.search(r"""\btype\s*:\s*['"](?:int|float)['"]""", inner):
            d = re.search(r"\bdefault\s*:\s*(-?\d+(?:\.\d+)?)\b", inner)
            if d:
                out[e.group(1)] = float(d.group(1))
    return out


#: words that make an edit about how the build LOOKS (a colour name is `reply_voice.names_a_colour`)
_LOOK_WORD = re.compile(r"#[0-9a-f]{3,8}\b|\b(?:colou?r\w*|shade\w*|tint\w*|hue|palette|theme|bright\w*|dark\w*|light\w*|"
                        r"pale\w*|bold\w*|vivid|muted|dim\w*|contrast|visible|stand\w* out|pop|fad\w+|transparen\w+|"
                        r"opac\w+|neutral|style\w*|looks?)\b", re.I)


def _colour_settings(source: str) -> List[Dict[str, Any]]:
    """Every colour setting of the program, in order: its key, its label (lower case) and where its default's text is."""
    out: List[Dict[str, Any]] = []
    m = re.search(r"\binputs\s*:\s*\{", source)
    if not m:
        return out
    base = m.end()
    body = _block(source, m.end() - 1)
    i = 0
    for e in re.finditer(r"([A-Za-z_$][\w$]*)\s*:\s*\{", body):
        if e.start() < i:
            continue
        inner = _block(body, e.end() - 1)
        i = e.end() + len(inner)
        if not re.search(r"""\btype\s*:\s*['"]color['"]""", inner):
            continue
        d = re.search(r"""\bdefault\s*:\s*(['"])(#[0-9a-fA-F]{3,8})\1""", inner)
        label = re.search(r"""\blabel\s*:\s*(['"])((?:(?!\1).){1,80})\1""", inner)
        if d:
            at = base + e.end() + d.start(2)
            out.append({"key": e.group(1), "label": label.group(2).strip().lower() if label else "",
                        "value": d.group(2), "at": at})
    return out


def _hue_alpha(hexa: str) -> Tuple[str, str]:
    """``('#22c55e', '2e')`` of ``#22c55e2E``; the second is '' for a solid colour."""
    h = hexa.lstrip("#")
    h = "".join(c * 2 for c in h) if len(h) in (3, 4) else h
    return "#" + h[:6], h[6:8].lower()


#: what a see-through colour is for: a shade, a zone, columns or a line that may be faint on purpose
_TAKES_A_SHADE = re.compile(r"""\btype\s*:\s*['"](?:background|fill|area|histogram|line|step|candles|barcolor|hline|level)['"]|"""
                            r"\bbar\s*\.\s*(?:box|fill|line|table|rows|profile|polyline|shape|rect)\w*\s*\(")


def solid_marks(source: Any) -> Any:
    """⭐⭐ (2027-01-01, edit_followup-009 of a fresh run) A MARK IS NEVER PRINTED IN A SHADING'S COLOUR. Green shading turned into a
    "TT" label kept the shading's own colour setting, 18% of full strength, and the reply said "the label may look pale". In a
    program that draws marks and labels alone, a colour setting under half strength is that colour, solid. Never raises."""
    try:
        if not isinstance(source, str) or _TAKES_A_SHADE.search(source):
            return source
        out = source
        for c in reversed(_colour_settings(source)):
            hue, alpha = _hue_alpha(c["value"])
            if alpha and int(alpha, 16) < 128:
                out = out[:c["at"]] + hue + out[c["at"] + len(c["value"]):]
        return out
    except Exception:                                   # noqa: BLE001 -- the script as written
        return source


_LITERAL_COLOUR = re.compile(r"""\bcolor\s*:\s*(['"])(#[0-9a-fA-F]{6})\1""")
#: what a guide line over columns is drawn in when its own colour is lost on them, the first that is not
_GUIDE_INKS = ("#facc15", "#f8fafc", "#22d3ee")
_LOST_ON = 90.0             # the distance between two colours (0 to 441) under which a 1 px dashed line over columns is not seen


def _colour_gap(a: str, b: str) -> float:
    return sum((int(a[i:i + 2], 16) - int(b[i:i + 2], 16)) ** 2 for i in (1, 3, 5)) ** 0.5


def guides_over_columns(source: Any) -> Any:
    """⭐⭐ (2027-01-01, volatility_regime-007 of a fresh run) A THRESHOLD IS SEEN ON THE COLUMNS IT CUTS. A grey dashed line at 0.7 was
    drawn over grey columns: there, and invisible. A level (never the zero line, which the columns stand on) whose colour is that
    close to a histogram's in its own pane is drawn in one that is not. Never raises."""
    try:
        at = _OUTPUTS_AT.search(source) if isinstance(source, str) else None
        if not at:
            return source
        body, rows, i = _block(source, at.end() - 1), [], 0
        for e in re.finditer(r"([A-Za-z_$][\w$]*)\s*:\s*\{", body):
            if e.start() < i:
                continue
            inner = _block(body, e.end() - 1)
            i = e.end() + len(inner)
            kind, pane, ink = (re.search(r"""\btype\s*:\s*['"](\w+)['"]""", inner), _PANE_OF.search(inner), _LITERAL_COLOUR.search(inner))
            if kind and ink:
                rows.append((kind.group(1), pane.group(2) if pane else "", ink.group(2).lower(), at.end() + e.end() + ink.start(2), inner))
        out = source
        for kind, pane, ink, start, inner in reversed(rows):
            columns = [c for k, p, c, _, _ in rows if k in ("histogram", "columns") and p == pane]
            if kind != "hline" or re.search(r"\bprice\s*:\s*-?0(?:\.0+)?\s*(?:[,}]|$)", inner) or not any(_colour_gap(ink, c) < _LOST_ON for c in columns):
                continue
            seen = next((g for g in _GUIDE_INKS if all(_colour_gap(g, c) >= _LOST_ON for c in columns)), None)
            if seen:
                out = out[:start] + seen + out[start + len(ink):]
        return out
    except Exception:                                   # noqa: BLE001 -- the script as written
        return source


_PANE_OF = re.compile(r"""\bpane\s*:\s*(['"])(price|own[234]?|under)\1""")
_DRAWS_BY_CALL = re.compile(r"\bbar\s*\.\s*(?:box|line|label|table|rows|polyline|fill|profile|shape|rect|hline)\w*\s*\(")


def panes_closed_up(source: Any) -> Any:
    """⭐⭐ (2027-01-01, multi_part-006 of a fresh run) NO EMPTY PANE. "Only show the ratio" took the lines out of the indicator's own
    pane and left the ratio in the second one: an empty pane stood above it. When nothing is drawn in `own`, `own2` becomes
    `own`, and the ones after it move up. Left alone when the program also draws by call (a drawing's pane is not read
    here) or stands on the candles. Never raises."""
    try:
        if not isinstance(source, str) or _DRAWS_BY_CALL.search(source) or declared_pane(source) != "own":
            return source
        at = _OUTPUTS_AT.search(source)
        if not at:
            return source
        body = _block(source, at.end() - 1)
        used, spans, i = set(), [], 0
        for e in re.finditer(r"([A-Za-z_$][\w$]*)\s*:\s*\{", body):
            if e.start() < i:
                continue
            inner = _block(body, e.end() - 1)
            i = e.end() + len(inner)
            pane = _PANE_OF.search(inner)
            if pane:
                spans.append((at.end() + e.end() + pane.start(2), pane.group(2)))
            if not re.search(r"""\btype\s*:\s*['"](?:value|barcolor)['"]""", inner):
                used.add(pane.group(2) if pane else "own")
        own = sorted(p for p in used if p.startswith("own"))
        want = {p: ("own" if k == 0 else f"own{k + 1}") for k, p in enumerate(own)}
        if not own or "own" in own or all(p == w for p, w in want.items()):
            return source
        out = source
        for start, pane in reversed(spans):
            to = want.get(pane, "own" if pane.startswith("own") else pane)
            out = out[:start] + to + out[start + len(pane):]
        return out
    except Exception:                                   # noqa: BLE001 -- the script as written
        return source


def kept_colour_settings(prior_source: Any, source: Any, message: Any) -> Any:
    """⭐⭐ (2026-12-19, dev ask M033 again: "make rising mean higher than 3 days ago" came back as a whole new script whose
    'Downtrend colour' had moved from the member's red to another red, which the candle-colour check then turned orange)
    AN EDIT THAT NAMES NO COLOUR KEEPS THE COLOUR SETTINGS THE MEMBER HAS. A colour setting the new script still carries
    (the same key, or the same label) gets the working script's default back when the member's words say nothing about
    how the build looks. A setting that is new, or one the words could be about, is left as written. Never raises."""
    try:
        if not isinstance(prior_source, str) or not isinstance(source, str) or not isinstance(message, str):
            return source
        from api.services import reply_voice
        if reply_voice.names_a_colour(message) or _LOOK_WORD.search(message):
            return source
        before = _colour_settings(prior_source)
        by_key = {c["key"]: c["value"] for c in before}
        by_label = {c["label"]: c["value"] for c in before if c["label"]}
        out = source
        for c in reversed(_colour_settings(source)):          # last first: an earlier offset stays true
            was = by_key.get(c["key"]) or by_label.get(c["label"])
            # (2027-01-01) the member's COLOUR, at the strength the new script gives it: a shade turned into a label is solid
            if was and _hue_alpha(was)[0].lower() == _hue_alpha(c["value"])[0].lower():
                continue
            if was and _hue_alpha(was)[1] != _hue_alpha(c["value"])[1]:
                was = _hue_alpha(was)[0] + _hue_alpha(c["value"])[1]
            if was and was.lower() != c["value"].lower():
                out = out[:c["at"]] + was + out[c["at"] + len(c["value"]):]
        return out
    except Exception:                                   # noqa: BLE001 -- the script as written
        return source


def colour_settings_kept_on() -> bool:
    """The switch for `kept_colour_settings` (``DOOR_EDIT_KEEPS_COLOUR_SETTINGS``; off: 0/false/off/no)."""
    return os.environ.get("DOOR_EDIT_KEEPS_COLOUR_SETTINGS", "1").strip().lower() not in ("0", "false", "off", "no")


def _names_in(source: str) -> List[str]:
    """The names a member reads: the indicator's name and every label (an output's, a setting's)."""
    return [m.group(2) for m in re.finditer(r"""\b(?:name|label)\s*:\s*(['"`])((?:(?!\1).){1,80})\1""", source)]


def stale_names(prior_source: Any, source: Any) -> List[str]:
    """⭐⭐ (2026-12-15, failure map class 17 STALE_OR_MISLEADING_NAME: "the indicator name stays 'RSI-2' after the switch to RSI
    3", "'7% gap-up'") A NAME THAT STILL SAYS THE NUMBER AN EDIT CHANGED: a setting whose default moved from a to b while a
    name or label still holds a as a whole number (and not b), as ``"`RSI-2` (now 3)"``. [] when nothing changed. Never
    raises."""
    try:
        if not isinstance(prior_source, str) or not isinstance(source, str):
            return []
        before, now = _number_defaults(prior_source), _number_defaults(source)
        moved = {(a, now[k]) for k, a in before.items() if k in now and now[k] != a}
        out: List[str] = []
        for name in _names_in(source):
            for a, b in moved:
                fa, fb = f"{a:g}", f"{b:g}"
                held = re.search(r"(?<![\d.])" + re.escape(fa) + r"(?![\d.])", name)
                if held and not re.search(r"(?<![\d.])" + re.escape(fb) + r"(?![\d.])", name):
                    item = f"`{name}` (now {fb})"
                    if item not in out:
                        out.append(item)
        return out
    except Exception:                                   # noqa: BLE001
        return []


def stale_names_note(stale: List[str]) -> str:
    """The repair note for names that still say a number the edit changed."""
    return (f"[js:edit-names] This edit changed a setting, but {', '.join(stale)} still name the old number. Rename them "
            "without the number (the setting carries it) or with the new one, and change nothing else.")


def lost_in_edit_note(lost: List[str]) -> str:
    """The repair note for an edit that took away parts the member never asked to lose."""
    return (f"[js:edit-kept] The member's words take nothing away, but this edit removed {', '.join(lost)}. Keep every "
            "setting and output the member did not ask to remove, and make only the asked change. If one truly had to "
            "go, return the program again and say why in `reply`.")


def _program_name(source: str) -> str:
    m = re.search(r"\bname\s*:\s*(['\"`])((?:(?!\1).){0,120})\1", source)
    return m.group(2).lower() if m else ""


def _clause(sentence: str, at: int) -> Tuple[str, str]:
    """``(before, whole)``: the clause holding ``sentence[at]``, the words before that point and the whole clause."""
    starts = [m.end() for m in _CLAUSE_EDGE.finditer(sentence, 0, at)]
    start = starts[-1] if starts else 0
    nxt = _CLAUSE_EDGE.search(sentence, at)
    end = nxt.start() if nxt else len(sentence)
    return sentence[start:at], sentence[start:end]


def _list_head(sentence: str, at: int) -> Optional[int]:
    """⭐ (follow-up review of #3799) Where the verb's clause starts when the keyword at ``sentence[at]`` is an item of
    a comma list that verb carries ("It shows the MACD line, the signal line and the histogram"), or None. Each clause
    back is a short item, joined by a comma alone; the first with a draw verb is the head."""
    edges = list(_CLAUSE_EDGE.finditer(sentence, 0, at))
    if not edges or edges[-1].group(0) != "," or len(_clause(sentence, at)[1].split()) > _LIST_ITEM_WORDS:
        return None
    k = len(edges) - 1
    while k >= 0 and edges[k].group(0) == ",":
        start = edges[k - 1].end() if k else 0
        item = sentence[start:edges[k].start()]
        if _DRAW_VERB.search(item):
            return start
        if len(item.split()) > _LIST_ITEM_WORDS or (k and edges[k - 1].group(0) != ","):
            return None
        k -= 1
    return None


def _claimed(sentence: str, at: int, end: Optional[int] = None, also: Optional[re.Pattern] = None) -> bool:
    """Is the keyword at ``sentence[at]`` said to be DRAWN by the program (and not offered, conditioned or denied)?
    ``also``: more verbs that say so for this keyword alone (`_PANE_SEEN` for a pane)."""
    before, whole = _clause(sentence, at)
    after = whole[len(before):]
    drawn = (bool(_DRAW_VERB.search(whole)) or (end is not None and bool(_DRAWN_RIGHT_AFTER.match(sentence, end)))
             or (also is not None and bool(also.search(whole))))
    if not drawn:
        head = _list_head(sentence, at)                 # the verb of a comma list carries to each of its items
        if head is not None:
            drawn, before = True, sentence[head:at]
    return drawn and not _NOT_A_CLAIM.search(before) and not _DENIED_AFTER.search(after)   # "a histogram is not drawn"


def _read_not_drawn(sentence: str, at: int, end: Optional[int] = None) -> bool:
    """Is the keyword at ``sentence[at]`` a threshold the program READS (crossed, flipped, used to decide)? "Uses" is
    no read when the words right after the keyword say it is drawn ("uses a 9 EMA as its signal line, drawn in
    orange")."""
    _before, whole = _clause(sentence, at)
    if _READ_NOT_DRAWN.search(whole):
        return True
    if end is not None and _DOES_RIGHT_AFTER.match(sentence, end):
        return True                                     # "the histogram goes positive": what it does is read
    if any(not _PLACED_BY.search(whole, 0, m.start()) for m in _POSITION.finditer(whole)):
        return True                                     # "falls below its 30 level", never "drawn below the MACD"
    return bool(_READ_BY_USE.search(whole)) and not (end is not None and _DRAWN_RIGHT_AFTER.match(sentence, end))


def reply_fidelity_problems(reply: Any, source: Any) -> List[Dict[str, Any]]:
    """Each sentence of ``reply`` with a claim the program's declarations contradict, as ``{start, end, sentence,
    why}``, or []. A program whose outputs cannot be read is never judged."""
    if not isinstance(reply, str) or not isinstance(source, str) or not reply.strip():
        return []
    outputs = declared_outputs(source)
    if not outputs:
        return code_claim_problems(reply, source)
    pane = declared_pane(source)
    name = _program_name(source)
    types = [o["type"] for o in outputs]
    hlines = {o["price"] for o in outputs if o["type"] == "hline" and o["price"] is not None}
    # (re-review L2) an hline whose price is not a number in the source (a setting, a list) cannot be read: no level
    # claim is judged then. (M1-b) A price-pane program is judged on its pane only for levels and signal lines: a
    # level or a signal line it names over the candles is a threshold it reads far more often than a line it draws.
    judge_levels = pane != "price" and not any(o["type"] == "hline" and o["price"] is None for o in outputs)
    problems: List[Dict[str, Any]] = []
    for start, end, sentence in sentences_of(reply):
        whys: List[str] = []
        own = _OWN_PANE_CLAIM.search(sentence)
        if (own and pane == "price" and not panes_used(source) - {"price"}
                and _claimed(sentence, own.start(), also=_PANE_SEEN)):
            whys.append("declares pane: 'price', so it draws over the candles, in no pane of its own")
        hist = _HISTOGRAM.search(sentence)
        if (hist and "histogram" not in types and "histogram" not in name
                and _claimed(sentence, hist.start(), hist.end())
                and not _read_not_drawn(sentence, hist.start(), hist.end())):
            whys.append("declares no histogram output")
        # (2026-12-25) "a background shades every bar where ..." is the program's own background output (`door_reply_wording`)
        painted = door_reply_wording.paint_claim(_CANDLES_COLOURED, sentence, types)
        # the statement is itself the claim (no draw verb needed: "candles are tinted"); an offer, a question, a
        # condition or a denial just before it claims nothing
        if (painted and "barcolor" not in types and "barcolor" not in source and not sentence.rstrip().endswith("?")
                and not _NOT_A_CLAIM.search(sentence[max(0, painted.start() - 40):painted.start()])
                # "the triangle under the bar is painted aqua": the bar is where the mark sits, not what is painted
                and not (painted.group("noun") and _UNDER_THE_BAR.search(sentence[:painted.start()]))):
            noun = next(g for g in painted.groups() if g)
            if noun.lower().startswith("candle") or "histogram" not in types:
                whys.append("declares no barcolor output, so it colours no candle (barColor: true colours only "
                            "the plot that declares it)")
        signal = _SIGNAL_LINE.search(sentence)
        if (signal and pane != "price" and types.count("line") < 2 and "signal" not in name
                and _claimed(sentence, signal.start(), signal.end())
                and not _read_not_drawn(sentence, signal.start(), signal.end())):
            whys.append("declares no second line for a signal line")
        for lv in _LEVEL_CLAIM.finditer(sentence) if judge_levels else ():
            if not _claimed(sentence, lv.start(), lv.end()) or _read_not_drawn(sentence, lv.start(), lv.end()):
                continue
            missing = [float(n) for n in re.findall(_NUM, lv.group(1) or lv.group(2) or "") if float(n) not in hlines]
            if missing:
                whys.append("declares no hline at " + " or ".join(f"{n:g}" for n in missing))
        if whys:
            problems.append({"start": start, "end": end, "sentence": sentence, "why": "; ".join(dict.fromkeys(whys))})
    seen = {p["start"] for p in problems}
    return sorted(problems + [p for p in code_claim_problems(reply, source) if p["start"] not in seen],
                  key=lambda p: p["start"])


def code_claim_problems(reply: str, source: str) -> List[Dict[str, Any]]:
    """⭐⭐ (2026-12-06, ruling 1 / Deepvue round 2 item 2) an arrow, a colour, a start value or a stat the reply names
    that the program's text does not back (`reply_claims.unbacked_claims`), placed on its sentence of the reply."""
    from api.services import reply_claims
    out: List[Dict[str, Any]] = []
    claims = {c["sentence"]: c["why"] for c in reply_claims.unbacked_claims(reply, source)}
    for start, end, sentence in sentences_of(reply):
        why = claims.get(sentence.strip())
        if why:
            out.append({"start": start, "end": end, "sentence": sentence, "why": why})
    return out


#: (2026-12-30, canary multi_part-008) the writer's own offer of a separate pane: "I can move it to its own pane"
_PANE_OFFERED = re.compile(r"(?=.*\b(?:own|separate) pane\b)(?=.*\b(?:can|could|would you|want|like me to|if you)\b)", re.I | re.S)


def without_repeated_advice(said: str, advice: Optional[str], turns: Any) -> str:
    """⭐ (2026-12-15, failure map class 7 REPLY_NOISE: "every turn repeats a boilerplate axis-format 'choice for you' line")
    the look offer (`door_self_verify.advice_line`) is made ONCE: on a follow-up whose earlier assistant turn already said it,
    word for word, it is taken out of this reply. (2026-12-30) So is a pane offer the writer already makes in its own words.
    Never raises."""
    try:
        if not advice or advice not in said:
            return said
        earlier = [t.get("text") for t in (turns or []) if isinstance(t, Mapping) and t.get("role") == "assistant"
                   and isinstance(t.get("text"), str)]
        own = "pane of its own if you ask" in advice and any(
            _PANE_OFFERED.search(s) for _a, _b, s in sentences_of(said.replace(advice, "")))
        if not own and not any(advice in e for e in earlier):
            return said
        return re.sub(r"\s{2,}", " ", said.replace(advice, "")).strip()
    except Exception:                                   # noqa: BLE001
        return said


def drawn_line(source: Any) -> str:
    """The door's one sentence of what a program draws, from its declared pane, outputs and drawing calls."""
    outputs = [o for o in declared_outputs(source) if o["type"] != "value"]
    kinds = {"marker": "markers", "histogram": "a histogram", "fill": "a fill", "background": "a background shade",
             "hline": "a level", "candles": "candles", "line": "a line", "area": "an area",
             "barcolor": "candle colours", "arrow": "arrows"}
    parts = []
    for o in outputs[:6]:
        label = (o["label"] or o["key"]).strip()
        at = f" at {o['price']:g}" if o["type"] == "hline" and o["price"] is not None else ""
        parts.append(f"{label} ({kinds.get(o['type'], o['type'])}{at})")
    src = source if isinstance(source, str) else ""
    calls = [w for w, rx in (("lines", r"\bbar\s*\.\s*line\s*\("), ("labels", r"\bbar\s*\.\s*label\s*\("),
                             ("boxes", r"\bbar\s*\.\s*box\s*\("), ("a table", r"\bbar\s*\.\s*(?:table|rows)\s*\("))
             if re.search(rx, src)]
    if calls:
        parts.append(door_reply_facts.drawing_words(calls, bool(parts)))   # (2026-12-22) "a table", never "drawn a table"
    where = {"price": " over the candles", "own": " in its own pane"}.get(declared_pane(src) or "", "")
    return f"What it draws{where}: " + ", ".join(parts) + "." if parts else ""


def door_reply(source: Any) -> str:
    """(F040) The reply the door writes when the model wrote none: what the program draws, from its declarations."""
    from api.services import script_conversation as _rules     # (diag 614fe0d) the key rule, read off the program
    said = " ".join(x for x in ("Here is the indicator.", drawn_line(source), _rules.key_rule(source)) if x)
    return script_reply.with_notes(said, source)               # (empty-reply class) fixed repaint / look-ahead lines


def with_reply_fidelity(reply: str, source: Any) -> Tuple[str, bool]:
    """``(reply, cut)``: the reply with ONLY each contradicted sentence taken out (with the space after it), and
    `drawn_line` said after it, when any was. Every other character of the reply is kept as written."""
    problems = reply_fidelity_problems(reply, source)
    if not problems:
        return reply, False
    out = reply
    for p in sorted(problems, key=lambda x: x["start"], reverse=True):
        end = p["end"]
        while end < len(out) and out[end] in " \t":
            end += 1
        out = out[:p["start"]] + out[end:]
    out = out.rstrip()
    line = drawn_line(source)
    return (f"{out} {line}" if out and line else (out or line)), True


def reply_fidelity_repair(problems: List[Dict[str, Any]]) -> str:
    """The repair a reply that contradicts its program is sent back with."""
    said = " ".join(f"The reply says \"{p['sentence'][:200]}\", but the program {p['why']}." for p in problems[:3])
    # (re-review M1-b) never "declare the hline / the pane": on a price pane that is a line at a price of 30
    return (f"[js:reply-fidelity] {said} Take that sentence out, or change the program so it really draws what the "
            "sentence says: the reply says only what the program draws.")


def reads_problem(source: str) -> Optional[str]:
    """Why the declared other symbols / timeframes cannot be supplied (the lanes' own bounds), or None."""
    from api.services import alert_user_series as aus
    cc = dconv.cross_context()
    symbols = declared_symbols(source)
    code = aus.cross_symbol_refusal(symbols)
    if code == aus.OTHER_SYMBOL_FAN_OUT:
        return f"symbols lists {len(symbols)} tickers; a script reads at most {int(cc['maxOtherSymbols'])} other symbols"
    if code is not None:
        # ⭐⭐ D1 (2026-12-12) an index's letters: the data registry names the UCT data read and the ETF that stands in
        from api.services import data_registry
        named = " ".join(data_registry.index_sentence(t) for t in symbols if data_registry.index_row(t))
        return (f"symbols lists {', '.join(symbols)}: each must be a US ticker (1 to 5 letters, or a class share such as "
                "BRK.B) that is not an index's letters (use SPY, not SPX or VIX)" + (f". {named}" if named else ""))
    bad = [t for t in declared_timeframes(source) if t not in cc["scriptTimeframes"] and not _read_inside(source, t)]
    if bad:
        return f"timeframes lists {', '.join(bad)}; a script reads {' or '.join(cc['scriptTimeframes'])} only"
    used = {s.strip().upper() for s in _SYMBOL_CALL_RX.findall(source or "")}
    # a ported Deepvue program reads its requirements by their names (`bar.symbol('benchmark')`), declared in its header
    from api.services import script_server_lane as ssl
    undeclared = sorted(used - set(symbols) - set(ssl.dv_aliases(source)))
    if undeclared:
        return f"bar.symbol reads {', '.join(undeclared[:5])} without listing it in symbols: [...]"
    # ⭐⭐ (2026-12-10, picture round 4) a timeframe READ must be declared too: the sandbox stops the run on its first
    # read ("is not declared in the indicator's timeframes list"), so the build shipped and then drew nothing
    tfs = set(declared_timeframes(source))
    read = {t.strip().upper() for t in _TF_CALL_RX.findall(source or "")} | {
        t.strip().upper() for t in _SYMBOL_TF_RX.findall(source or "")}
    # ⭐⭐ (2026-12-19) a ported Deepvue program reads its requirements by their names (`bar.tf('daily')`), each declared
    # with its timeframe in the port's header (`script_server_lane.dv_aliases`)
    from api.services import script_server_lane as ssl
    unlisted = sorted(read - tfs - set(ssl.dv_aliases(source)))
    if unlisted:
        return (f"it reads the timeframe {', '.join(unlisted[:5])} without listing it in timeframes: [...] (every code "
                f"read with bar.tf or bar.symbol(t, src, tf) must be there)")
    return None


#: `bar.tf('W'` and `bar.symbol('SPY', 'close', 'W'`: the literal timeframe codes a program reads
_TF_CALL_RX = re.compile(r"\bbar\s*\.\s*tf\s*\(\s*['\"]([^'\"]+)['\"]")
_SYMBOL_TF_RX = re.compile(r"\bbar\s*\.\s*symbol\s*\(\s*[^,()]+,\s*[^,()]+,\s*['\"]([^'\"]+)['\"]")


#: ⭐⭐ (2026-12-02 variety set, class 4) ``bar.past(x, -3)``: a literal count below zero, the bar three AHEAD
_PAST_AHEAD_RX = re.compile(r"\bbar\s*\.\s*past\s*\(\s*[^,()]+,\s*-\s*(\d+(?:\.\d+)?)\s*\)")
#: ⭐⭐ (review of 2026-12-02, M2) A BREAK OF THE N-BAR HIGH AGAINST A WINDOW HOLDING THIS BAR: ``bar.close >
#: bar.ta.highest('high', 20)`` never fires (no close is above its own bar's high), and ``bar.high > bar.ta.highest(
#: 'high', 20)`` neither (no value is above itself). The mirror for a break below the lowest low. The formula lane's
#: `check_breakout_windows`, for the literal comparison, and (follow-up review of #3799) a window kept first in a const
#: declared once (`_window_consts`).
#: ⭐⭐ (re-review of 2026-12-02, N2) only when the window IS the whole right side: ``bar.ta.highest('high', 20) * 0.9``,
#: ``- 2 * bar.ta.atr(14)``, ``- 0.5`` and ``/ 1.02`` are levels below the window, which a close can be above.
_JS_BREAK_RX = re.compile(
    r"\bbar\s*\.\s*(close|open|high|low|volume|hl2|hlc3|ohlc4)\s*(>|<)\s*bar\s*\.\s*ta\s*\.\s*(highest|lowest)\s*\(\s*"
    r"(['\"])(\w+)\4\s*,\s*([^()]*?)\s*\)(?=\s*(?:[)\]};,:]|&&|\|\||\?|$))", re.M)
#: ⭐⭐ (re-review of 2026-12-02, N2) ``bar.past(<a call or a sum>, k)``: the prelude's ``__at`` hands a NUMBER back as
#: it is, so ``bar.past(bar.ta.highest('high', 20), 1)`` is this bar's window, never the one a bar back. A series is
#: read back by its NAME: a quoted name, a bare name (``close``, ``src``) or a setting (``bar.input.src``).
_JS_PAST_RX = re.compile(r"\bbar\s*\.\s*past\s*\(")
#: ⭐ (follow-up review of #3799) a setting in bracket notation (``bar.input['src']``) and an either-or whose arms are
#: both quoted names (``bar.close > bar.open ? 'high' : 'low'``) name a series too.
_JS_PAST_NAME = re.compile(
    r"""(['"`])\w+\1|[A-Za-z_$][\w$]*|bar\s*\.\s*input\s*(?:\.\s*[A-Za-z_$][\w$]*|\[\s*(['"`])\w+\2\s*\])"""
    r"""|[^?:'"`]+\?\s*(['"`])\w+\3\s*:\s*(['"`])\w+\4""")
#: ⭐ (follow-up review of #3799) a window kept first in a const (``const hh = bar.ta.highest('high', 20)``), the whole
#: right side of its declaration, and compared as it is (``bar.close > hh``): the breakout check reads it as the call
_JS_WINDOW_CONST_RX = re.compile(
    r"\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(bar\s*\.\s*ta\s*\.\s*(highest|lowest)\s*\(\s*(['\"])(\w+)\4\s*,\s*"
    r"([^()]*?)\s*\))\s*(?=;|$)", re.M)
_JS_BREAK_NAME_RX = re.compile(
    r"\bbar\s*\.\s*(close|open|high|low|volume|hl2|hlc3|ohlc4)\s*(>|<)\s*([A-Za-z_$][\w$]*)"
    r"(?=\s*(?:[)\]};,:]|&&|\|\||\?|$))", re.M)
#: The prices never above (below) the window's own price on the same bar.
_JS_NEVER_ABOVE = {"high": {"high", "close", "open", "low", "hl2", "hlc3", "ohlc4"}, "volume": {"volume"},
                   "close": {"close"}}
_JS_NEVER_BELOW = {"low": {"low", "close", "open", "high", "hl2", "hlc3", "ohlc4"}, "volume": {"volume"},
                   "close": {"close"}}


def _code_views(source: str) -> Tuple[str, str]:
    """``(source without comments, source without comments or string contents)``, each the same length as the
    source (blanked characters become spaces; quotes stay), so a pattern is read only in code (⭐⭐ review of
    2026-12-02, L2: ``// bar.past(close, -3)`` in a comment is no read)."""
    no_comments, code = list(source), list(source)
    i, n = 0, len(source)
    while i < n:
        c = source[i]
        if source.startswith("//", i):
            j = source.find("\n", i)
            j = n if j < 0 else j
            for k in range(i, j):
                no_comments[k] = code[k] = " "
            i = j
        elif source.startswith("/*", i):
            j = source.find("*/", i + 2)
            j = n if j < 0 else j + 2
            for k in range(i, j):
                if source[k] != "\n":
                    no_comments[k] = code[k] = " "
            i = j
        elif c in "'\"`":
            j = i + 1
            while j < n and source[j] != c and not (c != "`" and source[j] == "\n"):
                j += 2 if source[j] == "\\" else 1
            for k in range(i + 1, min(j, n)):
                if source[k] != "\n":
                    code[k] = " "
            i = j + 1
        else:
            i += 1
    return "".join(no_comments), "".join(code)


def shape_mend_on() -> bool:
    """The switch for `built_series_name` (``DOOR_SHAPE_MEND``; off: 0/false/off/no restores the earlier check)."""
    return os.environ.get("DOOR_SHAPE_MEND", "1").strip().lower() not in ("0", "false", "off", "no")


#: a quoted or template string, its contents already blanked (`_code_views`): the whole of one operand
_JS_BLANK_STRING = re.compile(r"""(['"`])[^'"`]*\1""")


def built_series_name(first_code: str) -> bool:
    """⭐⭐ (2026-12-22, rig sets x/n/c2: 28 refusals over 5 ideas, 2 builds of capability-N458 refused for good) IS THIS
    ``bar.past`` ARGUMENT A SERIES NAME BUILT FROM A STRING: ``'c' + i``, ``'m_' + k + '_hi'``, `` `c${i}` ``. Read on
    the argument's code view (string contents blank). A chain of ``+`` at the top level with one whole operand a string
    is a string in JavaScript whatever the other operands hold, so ``bar.past`` reads that series by its name
    (``prelude.js`` ``__at``), exactly as for a literal one. Anything else at the top level (``-``, a comparison, ``?:``,
    ``&&``, ``++``, an empty operand) is not proved a string and stays refused."""
    depth, parts, start = 0, [], 0
    for j, c in enumerate(first_code):
        if c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
        elif not depth:
            if c in "-<>=&|^?:!~,;":
                return False
            if c == "+":
                parts.append(first_code[start:j])
                start = j + 1
    parts.append(first_code[start:])
    parts = [p.strip() for p in parts]
    return all(parts) and any(_JS_BLANK_STRING.fullmatch(p) for p in parts)


def _past_args(no_comments: str, code: str, at: int) -> List[Tuple[str, str]]:
    """The arguments of the ``bar.past(`` call whose bracket ends at ``at``: ``(text, code view)`` of each."""
    args, depth, start, j = [], 0, at, at
    while j < len(code):
        c = code[j]
        if c in "([{":
            depth += 1
        elif c in ")]}" and depth:
            depth -= 1
        elif (c == "," or c in ")]}") and not depth:
            args.append((no_comments[start:j].strip(), code[start:j].strip()))
            start = j + 1
            if c != ",":
                break
        j += 1
    return args


def past_names_built(source: Any) -> bool:
    """Does this program read ``bar.past`` of a name built from a string (`built_series_name`), which the earlier check
    refused: the turn's ``mended_shape`` route. Never raises."""
    try:
        no_comments, code = _code_views(source)
        for m in _JS_PAST_RX.finditer(code):
            args = _past_args(no_comments, code, m.end())
            first = args[0][0] if args else ""
            if first and not _JS_PAST_NAME.fullmatch(first) and built_series_name(args[0][1]):
                return True
    except Exception:                                      # noqa: BLE001 -- a route tag never breaks a turn
        pass
    return False


def _past_value_problem(no_comments: str, code: str) -> Optional[str]:
    """``bar.past`` handed a value worked out on this bar (a call, a sum, ``bar.close``) instead of a series name."""
    built_ok = shape_mend_on()
    for m in _JS_PAST_RX.finditer(code):
        views = _past_args(no_comments, code, m.end())
        args = [a for a, _ in views]
        first_code = views[0][1] if views else ""
        first = args[0] if args else ""
        if not first or _JS_PAST_NAME.fullmatch(first):
            continue
        if built_ok and built_series_name(first_code):
            continue
        k = args[1] if len(args) > 1 and args[1] else "1"
        return (f"`bar.past({first}, {k})` hands bar.past a value worked out on THIS bar, and bar.past reads the "
                f"history of a series by its NAME ('close', or one kept with bar.set), so this is this bar's value, "
                f"not the value {k} bar(s) back. Keep it first with bar.set('lvl', {first}) and read "
                f"bar.past('lvl', {k}); draw any line of that level from bar.past('lvl', {k}) too.")
    return None


def _js_shadowed(name: str, code: str) -> bool:
    """Is ``name`` also an arrow's or a ``function``'s parameter, or declared by let / var / function, anywhere in
    ``code``?"""
    n = re.escape(name)
    return bool(re.search(r"\b(?:let|var|function)\s+" + n + r"(?![\w$])"
                          r"|\([^()]*(?<![\w$.])" + n + r"(?![\w$])[^()]*\)\s*=>"
                          r"|\bfunction\b[\w$\s]*\([^()]*(?<![\w$.])" + n + r"(?![\w$])"
                          r"|(?<![\w$.])" + n + r"\s*=>", code))


def _window_consts(no_comments: str, code: str) -> Dict[str, Tuple[str, str, str, str]]:
    """(follow-up review of #3799) Each name declared ONCE in the program, as a const holding a bar.ta.highest / lowest
    window and nothing else: ``{name: (call text, fn, source, length)}``."""
    out: Dict[str, Tuple[str, str, str, str]] = {}
    for m in _JS_WINDOW_CONST_RX.finditer(no_comments):
        if code[m.start():m.start() + 5] != "const":
            continue                                   # inside a string
        name = m.group(1)
        if len(re.findall(r"(?<![\w$.])" + re.escape(name) + r"\s*(?:[-+*/%]|\?\?|&&|\|\|)?=(?![=>])", code)) != 1:
            continue                                   # declared or assigned twice: not read here
        if _js_shadowed(name, code):
            continue                                   # a parameter or another declaration of the name
        out[name] = (m.group(2), m.group(3), m.group(5), m.group(6) or "N")
    return out


def _breakout_problem(no_comments: str, code: str) -> Optional[str]:
    held = [(m, f"`{m.group(0)}`", m.group(3), m.group(5), m.group(6) or "N")
            for m in _JS_BREAK_RX.finditer(no_comments)]
    consts = _window_consts(no_comments, code)
    for m in _JS_BREAK_NAME_RX.finditer(no_comments) if consts else ():
        if m.group(3) in consts:
            call_text, fn, source, length = consts[m.group(3)]
            held.append((m, f"`{m.group(0)}` (`{m.group(3)}` is `{call_text}`)", fn, source, length))
    for m, said, fn, source, length in held:
        if code[m.start():m.start() + 3] != "bar":
            continue                                   # inside a string
        before = code[:m.start()].rstrip()
        if before and before[-1] in "+-*/%":
            continue                                   # (re-review N2) the price is one term of a sum, not the side
        price, way = m.group(1), m.group(2)
        if (way == ">") != (fn == "highest"):
            continue
        never = (_JS_NEVER_ABOVE if fn == "highest" else _JS_NEVER_BELOW).get(source, set())
        if price != source and price not in never:
            continue
        side = "high" if fn == "highest" else "low"
        return (f"{said} compares this bar's {price} with bar.ta.{fn}('{source}', {length}), a window that "
                f"INCLUDES this bar, so it is never {'above' if way == '>' else 'below'} it and the test never "
                f"fires. A break of the {length}-bar {side} is tested against the {length} bars BEFORE this one: keep "
                f"the window with bar.set('lvl', bar.ta.{fn}('{source}', {length})) and compare with "
                f"bar.past('lvl', 1); draw any line of that level from bar.past('lvl', 1) too.")
    return None


#: ⭐⭐ (2026-12-03 regression re-check, T042) A FLAG READ AS A CONDITION THAT NOTHING EVER SETS. Three anchored VWAPs
#: seeded each anchor with the bars up to and including its confirmation bar, then rolled every anchor forward on each
#: bar "unless it was just added", a property only ever written ``= false`` and never made true (not in the object the
#: anchor was made with, nowhere else): the guard never fired and the confirmation bar was counted twice. A write of a
#: flag's value, a property written to a falsy literal and nothing else, and a ``let`` flag that is never reassigned.
_JS_IDENT = r"[A-Za-z_$][\w$]*"
_JS_FLAG_LITERAL = r"(?:true|false|null|undefined)"
_JS_FALSY_WRITE = re.compile(r"\s*=(?![=>])\s*(?:false|null|undefined)\s*(?=[;,)\n}]|$)")
_JS_ANY_WRITE = re.compile(r"\s*(?:=(?![=>])|\+\+|--|[-+*/%&|^]=|\?\?=|\|\|=|&&=|<<=|>>>?=|\*\*=)")
_JS_OBJECT_PATH = (r"(?:" + _JS_IDENT + r"(?:\s*\[[^\[\]]*\])*\s*\.\s*)*" + _JS_IDENT + r"(?:\s*\[[^\[\]]*\])*\s*")
_JS_LET_FLAG = re.compile(r"\blet\s+(" + _JS_IDENT + r")\s*(?:=\s*" + _JS_FLAG_LITERAL + r"\s*)?(?=[;\n])")


def _in_a_condition(code: str, start: int, end: int) -> bool:
    """Is the read at ``code[start:end]`` part of a test: ``!x``, an ``if`` / ``while`` head, ``x && ...``, ``x ? ...``?"""
    head = max(code.rfind(";", 0, start), code.rfind("{", 0, start), code.rfind("}", 0, start)) + 1
    before, after = code[head:start], code[end:]
    core = re.sub(_JS_OBJECT_PATH + r"$", "", before)       # the object the property is read on (`a`, `st.anchors[i]`)
    return bool(re.search(r"(?:!|&&|\|\|)\s*$", core) or re.search(r"\b(?:if|while)\s*\(", before)
                or re.match(r"\s*(?:&&|\|\||\?(?![?.]))", after))


def constant_flag_problem(source: Any) -> Optional[str]:
    """⭐⭐ (2026-12-03 regression re-check, T042) The repair hint for a flag a program TESTS but never sets: a property
    (``a.justAdded``) read as a condition whose every write is ``false`` / ``null`` / ``undefined`` and that nothing
    else names (no ``justAdded: true`` where the object is made, no ``['justAdded']``, no variable of that name), or a
    ``let`` flag (``let seen = false``) read as a condition and never reassigned. Either test always comes out the same,
    so the guard it is part of never does its job. None when there is none.

    ⛔ A HINT, NEVER A REFUSAL (a constant flag can be meant): `js_turn` sends it back once while a call is left, and the
    program as written ships when the repair breaks or declines, or on the last attempt."""
    if not isinstance(source, str) or not source.strip():
        return None
    no_comments, code = _code_views(source)
    for name in sorted(set(re.findall(r"(?<=\.)\s*(" + _JS_IDENT + r")\b", code))):
        n = re.escape(name)
        if re.search(r"(?<![\w$.])" + n + r"(?![\w$])", code) or re.search(r"""(['"`])""" + n + r"\1", no_comments):
            continue                               # named some other way: it may be set there
        if re.search(r"[\[{][^\[\]{};]*\.\s*" + n + r"(?![\w$])[^\[\]{};]*[\]}]\s*=(?![=>])", code):
            continue                               # (review of #3838, 3) set by a destructuring assignment
        reads, written, writes, falsy = [], set(), 0, 0
        for m in re.finditer(r"\.\s*" + n + r"(?![\w$])", code):
            obj = _object_of(code, m.start())
            if _JS_ANY_WRITE.match(code, m.end()):
                writes += 1
                written.add(obj)
                falsy += bool(_JS_FALSY_WRITE.match(code, m.end()))
            else:
                reads.append((m, obj))
        if not writes or falsy != writes:
            continue
        # (review of #3838, 3) the test reads the flag on an object that is written (`st.isFirst = false` says nothing of
        # `bar.isFirst`), and that object takes no computed key (`st[k] = true` may be the flag)
        tested = next((m for m, obj in reads if obj in written and not _computed_key_write(code, obj)
                       and _in_a_condition(code, m.start(), m.end())), None)
        if tested is None:
            continue
        return (f"`.{name}` is tested as a condition but is only ever set to false / null (it is never made true "
                f"anywhere, not even in the object it belongs to), so that test always comes out the same and the guard "
                f"it is part of never does its job. If it marks a state (an item just added, a signal already fired), "
                f"set it true where that state starts (e.g. `{name}: true` in the object as it is made) and false where "
                f"it ends; if it is not needed, take it out and handle that case directly. If it is meant to stay "
                f"constant, keep it and say so in a comment")
    for m in _JS_LET_FLAG.finditer(code):
        name = m.group(1)
        n = re.escape(name)
        if len(re.findall(r"\b(?:let|var|const|function)\s+" + n + r"(?![\w$])", code)) != 1 or _js_shadowed_param(name, code):
            continue
        uses = [u for u in re.finditer(r"(?<![\w$.])" + n + r"(?![\w$])", code) if u.start() != m.start(1)]
        if any(_JS_ANY_WRITE.match(code, u.end()) or re.search(r"(?:\+\+|--)\s*$", code[:u.start()]) for u in uses):
            continue                               # reassigned somewhere
        if re.search(r"[\[{][^\[\]{};]*(?<![\w$.])" + n + r"(?![\w$])[^\[\]{};]*[\]}]\s*=(?![=>])", code):
            continue                               # (review of #3838, 3) reassigned by a destructuring assignment
        if not any(_in_a_condition(code, u.start(), u.end()) for u in uses):
            continue
        return (f"`{name}` is declared with let as a flag and tested as a condition, but it is never assigned again, so "
                f"that test always comes out the same and the guard it is part of never does its job. Set it where the "
                f"state it marks starts and ends (in bar.state when it must last from one bar to the next), or take it "
                f"out; if it is meant to stay constant, make it a const")
    return None


def _object_of(code: str, dot: int) -> str:
    """The object a property is read on or written to (the expression before the dot at ``dot``), spaces taken out."""
    m = re.search(_JS_OBJECT_PATH + r"$", code[:dot])
    return re.sub(r"\s+", "", m.group(0)) if m else ""


def _computed_key_write(code: str, obj: str) -> bool:
    """Does ``obj`` take a computed key anywhere (``obj[k] = ...``, ``Object.assign(obj, ...)``)? A key written as a whole
    number (an array slot) is not one."""
    flat = re.sub(r"\s+", "", code)
    o = re.escape(obj)
    return bool(re.search(r"(?<![\w$.\]])" + o + r"\[(?!\d+\])[^\[\]]*\](?:=(?![=>])|[-+*/%&|^]=|\?\?=|\|\|=|&&=)", flat)
                or re.search(r"Object\.assign\(" + o + r"[,)]", flat))


def _js_shadowed_param(name: str, code: str) -> bool:
    """Is ``name`` an arrow's or a ``function``'s parameter anywhere in ``code``?"""
    n = re.escape(name)
    return bool(re.search(r"\([^()]*(?<![\w$.])" + n + r"(?![\w$])[^()]*\)\s*=>"
                          r"|\bfunction\b[\w$\s]*\([^()]*(?<![\w$.])" + n + r"(?![\w$])"
                          r"|(?<![\w$.])" + n + r"\s*=>", code))


#: a financial read of the chart's own symbol (no `@SYMBOL`): `pineFinancial.js::FINANCIAL_TICKER`
_OWN_FINANCIAL_ID = re.compile(r"^EV-F[A-Z]{2}-(?:[QTYHD][01]|X[SCAP]|[QT]B[1-8]|YB[1-3]|DB[1-7])$")
FUND_FINANCIAL_WHY = ("{sym} is a fund: UCT holds no company filings for it, so {ids} (read as a company figure of the "
                      "chart's own symbol) gives no value on this chart and the indicator would stop when it runs")


#: a timeframe code's length in minutes (the chart's own codes, and the ones a script reads)
_TF_MINUTES = {"D": 1440, "W": 10080, "M": 43200}


def _tf_minutes(code: Any) -> Optional[int]:
    c = str(code or "").strip().upper()
    if c in _TF_MINUTES:
        return _TF_MINUTES[c]
    return int(c) if c.isdigit() and int(c) > 0 else None


#: ⭐⭐ (2026-12-22, set x X051) a period's return counted back (`bar.ta.periodReturn('M', 1)`): from the days inside each bar on a
#: weekly or monthly chart, so 'D' is declared on every chart (`prelude.js::__periodBack`)
_PERIOD_BACK_RX = re.compile(r"""\bperiodReturn\s*\([^,()]+,""")
#: ⭐⭐ (2027-01-01, multi_part-013) a VWAP from the start of the year, quarter or month: on an intraday chart that begins after the
#: period did, its days before the chart come from the daily bars (`prelude.js::daysBefore`), so 'D' is declared
_PERIOD_VWAP_RX = re.compile(r"""\bvwap(?:Bands)?\s*\(\s*['"]\w+['"]\s*,\s*['"][MQY]['"]""")
#: a script that reads the days inside each bar (`bar.intrabars('D', ...)`), itself or through a helper that does
_INTRABARS_D = re.compile(r"""\bbar\s*\.\s*intrabars\s*\(\s*['"]D['"]|""" + _PERIOD_BACK_RX.pattern + r"""|\bseasonality\s*\(""")


def _read_inside(source: str, code: str) -> bool:
    """⭐⭐ (2026-12-31) Does the program read ``code`` (minutes) INSIDE each bar (`bar.intrabars('5', ...)`), and never as a higher
    timeframe (`bar.tf('5')`)? A code it does not write out (`bar.intrabars(bar.input.tf, ...)`) counts as read inside."""
    if code not in dconv.cross_context()["scriptIntrabarMinutes"]:
        return False
    code_q = r"['\"]" + re.escape(code) + r"['\"]"
    above = re.search(r"\bbar\s*\.\s*tf(?:Ta)?\s*\(\s*" + code_q, source)
    return not above and bool(re.search(r"\bbar\s*\.\s*intrabars\s*\(\s*(?:" + code_q + r"|(?!['\"]))", source))


def timeframe_problem(source: Any, chart: Any) -> Optional[str]:
    """⭐⭐ (2026-12-10, picture round 4) A TIMEFRAME READ MUST BE ABOVE THE CHART'S OWN. A picture of an hourly dashboard
    rebuilt on a daily chart declared '60' and '240'; the sandbox serves only higher timeframes, so every read was empty
    and the table drew nothing, silently. Sent back with the codes this chart can read. Never raises."""
    try:
        own = _tf_minutes(chart.get("tf") if isinstance(chart, Mapping) else None)
        if own is None or not isinstance(source, str):
            return None
        # ⭐⭐ (2026-12-14, set d multi_timeframe-D007) THE DAYS INSIDE A WEEKLY OR MONTHLY BAR ARE NOT A LOWER READ REFUSED:
        # `bar.intrabars('D', src)` declares 'D' on a chart above daily (the contract's own rule 23). This check, older than
        # intrabars, sent the build back as "not above this chart", and the repair threw: nothing was built.
        inside = own > _TF_MINUTES["D"] and bool(_INTRABARS_D.search(source))
        # ⭐⭐ (2026-12-19) the chart's OWN timeframe is read on its own bars (`script_server_lane.own_timeframe_read`):
        # only a LOWER one is sent back
        low = [t for t in declared_timeframes(source) if (_tf_minutes(t) or 0) < own
               and not (inside and str(t).strip().upper() == "D") and not _read_inside(source, str(t).strip().upper())]
        if not low:
            return None
        cc = dconv.cross_context()
        ok = [t for t in cc["scriptTimeframes"] if (_tf_minutes(t) or 0) > own]
        return (f"timeframes lists {', '.join(low)}, which is below this chart's own timeframe "
                f"({str(chart.get('tf')).upper()}): a script reads only this one or higher ones"
                + (f" ({' or '.join(ok)})" if ok else "") + ", so read the chart's own bars for it instead, or the "
                "nearest higher one, and say in `reply` which timeframe each part uses")
    except Exception:                              # noqa: BLE001 -- the build goes on to its other checks
        return None


#: a read of anything but UCT's data by id: the bar's own prices, a helper, another symbol or timeframe, the calendar
_OTHER_READ = re.compile(r"\bbar\s*\.\s*(?:open|high|low|close|volume|hl2|hlc3|ohlc4|past|ta|tf|tfTa|symbol|set|day|calendar|"
                         r"options|intrabars|inSession)\b")
#: `return { v: bar.close }`, the output a program that only draws a table returns: it shows nothing
_PRICE_ALONE = re.compile(r"\{\s*[A-Za-z_$][\w$]*\s*:\s*bar\s*\.\s*close\s*,?\s*\}")


def _reads_beside(source: str, ids: Sequence[str]) -> bool:
    """Does the program read anything beside the data reads ``ids``: another data id, the bar, a helper, the calendar?"""
    if any(d not in ids for d in declared_data(source)):
        return True
    return bool(_OTHER_READ.search(_PRICE_ALONE.sub(" ", _code_views(source)[1])))


def fund_financial_problem(source: Any, chart: Any) -> Optional[str]:
    """⭐⭐ (2026-12-08 maint1, 6) A PROGRAM OF COMPANY FIGURES ALONE ON A FUND IS REFUSED AT BUILD TIME, BY NAME. Measured: a JS
    program read a rate through the financial family (`EV-F..`, the chart's own symbol) on a fund; the door's checks saw
    a legal read, the chart ran it and stopped with `other-symbol:financial-none` (the fund has no filings), and the
    member was told nothing. On a chart whose symbol is a fund (`ticker_search_index.is_fund`), any own-symbol financial
    read is sent back with this sentence (an economic series is read by its own id, e.g. FRED's). ⭐ (2026-12-31) One that
    reads something else too is let through: the chart leaves that figure blank there, says so, and draws the rest
    (`scriptColumns.js::hasNoData`), and the program is for every chart. Never raises."""
    try:
        sym = (str(chart.get("sym") or chart.get("symbol") or "").strip().upper()
               if isinstance(chart, Mapping) else "")
        if not sym or not isinstance(source, str):
            return None
        ids = [d for d in declared_data(source) if _OWN_FINANCIAL_ID.match(str(d).strip().upper())]
        if not ids:
            return None
        from api.services import ticker_search_index
        if not ticker_search_index.is_fund(sym):
            return None
        if _reads_beside(source, ids):
            return None
        return (FUND_FINANCIAL_WHY.format(sym=sym, ids=", ".join(ids[:5]))
                + ". Read an economic series by its own data id instead, or say in the reply that it cannot be read here.")
    except Exception:                              # noqa: BLE001
        return None


_INDICATOR_OPEN_RX = re.compile(r"\bindicator\s*\(\s*\{")


def with_listed_reads(source: Any) -> Any:
    """⭐⭐ (2026-12-12, pictures R07a) A READ THE PROGRAM MAKES AND FORGOT TO LIST IS LISTED, never refused: ``source`` with each
    id it reads by name (``bar.data('EV-FRD-D0')``, ``bar.symbol('SPY', ..)``) in its ``data`` / ``symbols`` / ``timeframes``. A whole program
    came back 62 s into a turn, was refused for its list, and the turn had no room left for the repair. Only an id UCT
    reads is added: an unknown one keeps its named refusal (`shape_problem`)."""
    if not isinstance(source, str) or not source.strip():
        return source
    from api.services import alert_user_series as aus
    frames = dconv.cross_context()["scriptTimeframes"]
    for key, calls, listed_rx, known in (
            ("data", (_DATA_CALL_RX,), _DATA_LIST_RX, dconv.script_data_read_known),
            ("symbols", (_SYMBOL_CALL_RX,), _SYMBOLS_LIST_RX, lambda t: aus.cross_symbol_refusal([t.upper()]) is None),
            ("timeframes", (_TF_CALL_RX, _SYMBOL_TF_RX), _TIMEFRAMES_LIST_RX, lambda t: t in frames)):
        no_comments, code = _code_views(source)
        listed = listed_rx.search(no_comments)
        if bool(listed) != bool(listed_rx.search(source)) or (
                listed and listed.start() != listed_rx.search(source).start()):
            continue                                   # (the list the sandbox's reader finds is not the program's own)
        have = {x.upper() for x in _declared(listed_rx, source)}
        missing = []
        for m in (found for call in calls for found in call.finditer(no_comments)):
            if code[m.start():m.start() + 3] == "bar" and m.group(1).upper() not in have and known(m.group(1)):
                have.add(m.group(1).upper())
                missing.append(m.group(1))
        if key == "timeframes" and "D" not in have and (
                any(code.startswith("periodReturn", m.start()) for m in _PERIOD_BACK_RX.finditer(no_comments))
                or any(code.startswith("vwap", m.start()) for m in _PERIOD_VWAP_RX.finditer(no_comments))):
            missing.append("D")
        if not missing:
            continue
        ids = ", ".join(f"'{x}'" for x in missing)
        if listed:
            held = listed.group(1).strip().rstrip(",")
            at, end, text = listed.start(1), listed.end(1), f"{held}, {ids}" if held else ids
        else:
            opened = _INDICATOR_OPEN_RX.search(code)
            if not opened:
                continue
            at = end = opened.end()
            text = f" {key}: [{ids}],"
        source = source[:at] + text + source[end:]
    return source


def shape_problem(source: Any) -> Optional[str]:
    """Why this source cannot be handed to the sandbox, or None."""
    if not isinstance(source, str) or not source.strip():
        return "the source is empty"
    if len(source) > MAX_SOURCE_CHARS:
        return f"the source is longer than {MAX_SOURCE_CHARS} characters"
    if source.count("indicator(") < 1:
        return "the program never calls indicator({...})"
    if re.search(r"\b(import\s|require\s*\(|fetch\s*\(|XMLHttpRequest|eval\s*\(|Function\s*\()", source):
        return "the program uses import, require, fetch, eval or Function, which the sandbox does not have"
    no_comments, code = _code_views(source)
    ahead = next((m for m in _PAST_AHEAD_RX.finditer(no_comments) if code[m.start():m.start() + 3] == "bar"), None)
    if ahead:
        # ⭐⭐ (2026-12-02 variety set, class 4) a count back below zero reads a LATER bar (`prelude.js` refuses it too)
        return (f"{ahead.group(0)} counts {ahead.group(1)} bars AHEAD: bar.past(source, k) reads k bars BACK (1 is the "
                f"bar before, never negative, no look-ahead); {ahead.group(1)} bars ago is bar.past(source, "
                f"{ahead.group(1)})")
    breakout = _breakout_problem(no_comments, code) or _past_value_problem(no_comments, code)
    if breakout:
        return breakout
    data = declared_data(source)
    unknown = [d for d in data if not dconv.script_data_read_known(d)]
    if unknown:
        return f"data lists {', '.join(unknown[:5])}, which is not a UCT data read; use only the listed ids"
    used = set(_DATA_CALL_RX.findall(source))
    undeclared = sorted(used - set(data))
    if undeclared:
        return f"bar.data reads {', '.join(undeclared[:5])} without listing it in data: [...]"
    return reads_problem(source)


def _declared_name(source: str) -> str:
    """The program's own `name: '...'`, as written (`_program_name` lower-cases it for matching)."""
    m = re.search(r"\bname\s*:\s*(['\"`])((?:(?!\1).){1,120})\1", source)
    return re.sub(r"\s+", " ", m.group(2)).strip() if m else ""


def pasted_prior(message: str) -> Dict[str, Any]:
    """⭐⭐ (2026-12-19) a pasted UCT program as the working program (`definition_conversation.carried_script`'s shape), for
    a paste that comes with an instruction, or one the first look refuses (the writer then repairs THAT program)."""
    source = code_paste.js_of(message)
    return {"lane": "js", "source": source, "name": _declared_name(source) or "Pasted indicator"}


def pasted_js_turn(message: str, *, revision: int, contract_id: str,
                   trace: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
    """⭐⭐ (2026-12-19, owner's ATR% cloud) A MEMBER WHO PASTES A UCT JAVASCRIPT PROGRAM GETS THAT PROGRAM, as written,
    with NO model call, when it passes the lane's first look (`shape_problem`, `program_check`): the way pasted Pine is
    answered (`script_conversation.pasted_pine_turn`). It used to be read as Deepvue code and rewritten by the writer,
    so a program copied out of a build came back changed. The chart's own sandbox checks it like any answer, and a
    refusal comes back for a repair in the ordinary way. None when it does not pass: the writer repairs it as an edit."""
    source = code_paste.js_of(message)
    if not source.strip() or len(source) > MAX_SOURCE_CHARS or shape_problem(source) is not None:
        return None
    if program_check(source)[0] is not None:
        return None
    trace = trace if trace is not None else {}
    name = (_declared_name(source) or "Pasted indicator")[:NAME_MAX_CHARS]
    trace["js"] = {"round": 0, "pasted": True, "chars": len(source)}
    said = code_paste.JS_PASTE_REPLY
    return {"ok": True, "disposition": "answer", "turn": "js", "reply": said,
            "script": {"name": name, "source": source, "data": declared_data(source), "round": 0},
            "envelope": {"contract": contract_id, "baseRevision": revision, "ops": [], "disposition": "answer",
                         "reply": said},
            "answered_by": "door", "not_understood": [], "unavailable": [],
            "tokens": {"input": 0, "output": 0}, "cost_usd": 0.0, "attempts": 0, "model": None}


def deepvue_instructed(message: Any) -> bool:
    """Does a pasted Deepvue program come with the member's own instruction? ``code_paste.instructed`` reads the text before
    the code as the member's words, but a Deepvue program often opens with its own comments or helper functions (8 of the
    63 community scripts: a header comment, a ``const`` helper). Text that is comments, or that compiles as JavaScript
    with the program, is the program; only words that do not compile are an instruction."""
    if not code_paste.instructed(message):
        return False
    lead = code_paste.instruction_of(message)
    bare = re.sub(r"/\*[\s\S]*?\*/|(?<![:\\])//[^\n]*", "", lead).strip()
    if not bare:
        return False
    from api.services import script_server_lane as ssl
    if not ssl.available():
        return True
    import quickjs
    try:
        quickjs.Context().eval("(function () {\n" + code_paste.js_of(message) + "\n})")
    except Exception:  # noqa: BLE001 -- words that do not compile are the member's
        return True
    return False


#: the first-look problems that stop a Deepvue port from opening as written (it goes to the writer's port instead)
DV_PORT_BLOCKING = ("the program does not compile", "the program stops with an error", "an output breaks")


def pasted_deepvue_turn(message: str, *, revision: int, contract_id: str,
                        trace: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
    """⭐⭐⭐ (2026-12-19, plan T1/T2: "see it exactly as it was") A PASTED DEEPVUE PROGRAM RUNS AS ITS AUTHOR WROTE IT, with
    NO model call: the Deepvue layer's port (`script_server_lane.port_deepvue`) keeps the program verbatim behind a header
    read off its own definition, and the lane's first look (`shape_problem`, `program_check`) runs it here as the chart
    will. Anything with no counterpart yet is named in the reply. None when the port or its first look fails: the writer
    then ports it by hand (`code_paste.DEEPVUE_JS_TASK`), as before."""
    from api.services import script_server_lane as ssl
    src = code_paste.js_of(message)
    if not ssl.available() or not ssl.is_deepvue_program(src):
        return None
    try:
        ported = ssl.port_deepvue(src)
    except Exception:  # noqa: BLE001 -- a program the layer cannot read goes to the writer's port, as before
        return None
    source = ported["source"]
    if len(source) > MAX_SOURCE_CHARS or shape_problem(source) is not None:
        return None
    # only an ERROR stops it here: the program is its author's, as written, and an output with no number on the check's
    # 160 smooth bars (a swing rule that needs five swings, a premarket high on daily bars) is its data, not a fault
    problem = program_check(source)[0]
    if problem is not None and problem.startswith(DV_PORT_BLOCKING):
        return None
    trace = trace if trace is not None else {}
    name = (_declared_name(source) or "Deepvue indicator")[:NAME_MAX_CHARS]
    trace["js"] = {"round": 0, "pasted": True, "deepvue_port": True, "chars": len(src), "notes": len(ported["notes"])}
    said = code_paste.dv_port_reply(ported["notes"])
    return {"ok": True, "disposition": "answer", "turn": "js", "reply": said,
            "script": {"name": name, "source": source, "data": declared_data(source), "round": 0},
            "envelope": {"contract": contract_id, "baseRevision": revision, "ops": [], "disposition": "answer",
                         "reply": said},
            "answered_by": "door", "not_understood": [], "unavailable": [],
            "tokens": {"input": 0, "output": 0}, "cost_usd": 0.0, "attempts": 0, "model": None}


def js_simulation_facts(message: Any) -> str:
    """⭐⭐ (2026-12-05, value oracle IM070_t3) a backtest or trade-rule request written in JavaScript simulates its trades
    by THE simulation rule the Pine lane is given (`strategy_authoring.SIMULATION_RULES`), never one from memory."""
    from api.services import strategy_authoring
    if not dconv.asks_for_strategy(message):
        return ""
    return (" This is a simulated backtest: write it so that " + strategy_authoring.SIMULATION_RULES +
            ". Say in reply that it is a simulation with no costs unless the member asked for them.")


def _request_text(message: str, chart: Any) -> str:
    on = dconv.chart_symbol_line(chart)          # ⭐⭐ (2026-12-03, class A) the symbol, with what it is for
    # ⭐⭐ (2026-12-08 h2h H07) a pasted Pine script asked as a native indicator: CONVERTED, the script carried as DATA
    # (`code_paste.PINE_CONVERT_TASK`), every substitution listed in the reply. Pasted Pine reaches this lane only to be
    # converted (`definition_conversation._with_script_lane`).
    if code_paste.kind_of(message) == code_paste.PINE:
        # ⭐⭐ (2026-12-10, pine_edit-006) the member's own words beside the script are their request ("... and add a fill
        # between the bands" was dropped with them); the script stays DATA
        asked = code_paste.instruction_of(message) if code_paste.instructed(message) else ""
        said = f"<member_request>{dc.escape_json(asked)}</member_request>" if asked else ""
        return (f"{said}<uct_import_source>{dc.escape_json(code_paste.pine_of(message))}</uct_import_source>{on} "
                f"{code_paste.PINE_CONVERT_TASK} "
                + ("Then make every change the member asks for in <member_request>. " if asked else "")
                + f"Write the indicator with the {TOOL_NAME} tool."
                + cookbook.facts(message, "js"))
    # ⭐⭐ (2026-12-19, owner's ATR% cloud) a pasted DEEPVUE indicator is PORTED, its code carried as DATA
    # (`code_paste.DEEPVUE_JS_TASK`). It used to arrive as the member's whole request with no task, and the writer
    # rebuilt it from its idea in its own colours and styles.
    if code_paste.kind_of(message) == code_paste.DEEPVUE:
        asked = code_paste.instruction_of(message) if code_paste.instructed(message) else ""
        said = f"<member_request>{dc.escape_json(asked)}</member_request>" if asked else ""
        src = message[len(code_paste.instruction_of(message)):].strip() if asked else message
        return (f"{said}<uct_import_source>{dc.escape_json(src)}</uct_import_source>{on} {code_paste.DEEPVUE_JS_TASK} "
                + ("Then make every change the member asks for in <member_request>. " if asked else "")
                + f"Write the indicator with the {TOOL_NAME} tool.")
    # ⭐⭐ (2026-12-22, challenge set X: X078 / X079 / X080) a script written for ANOTHER charting platform (thinkorswim,
    # TradeStation, AmiBroker, ...) is PORTED the same way: the script as DATA, the member's own words beside it as
    # their request, and the task naming the platform and what its words mean (`code_paste.foreign_task`)
    if code_paste.kind_of(message) == code_paste.FOREIGN:
        asked = code_paste.instruction_of(message) if code_paste.instructed(message) else ""
        said = f"<member_request>{dc.escape_json(asked)}</member_request>" if asked else ""
        src = code_paste.foreign_source(message) if asked else message
        return (f"{said}<uct_import_source>{dc.escape_json(src)}</uct_import_source>{on} "
                f"{code_paste.foreign_task(message)} "
                + ("Then make every change the member asks for in <member_request>. " if asked else "")
                + f"Write the indicator with the {TOOL_NAME} tool." + js_simulation_facts(asked))
    notes = dconv.data_turn_notes(chart, message)
    reads = notes.get("data_reads_inside") or []
    where = notes.get("data_reads_where")
    # ⭐⭐ (2026-11-30) and the market-wide economic series, every turn (derived: `definition_conversation.macro_data_reads`)
    seen = {r["ticker"] for r in reads}
    reads = list(reads) + [r for r in notes.get("data_reads_macro") or [] if r["ticker"] not in seen]
    # ⭐⭐ (2026-11-30) and the FRED series by id (derived: `definition_conversation.fred_data_reads`)
    seen = {r["ticker"] for r in reads}
    reads += [r for r in notes.get("data_reads_fred") or [] if r["ticker"] not in seen]
    data = (" UCT data reads on this chart (id: meaning): " + "; ".join(f"{r['ticker']}: {r['means']}" for r in reads) + "."
            if reads else (f" {where}." if where else " No UCT data reads are served on this chart."))
    # ⭐⭐ (2026-12-02 final sweep, T199) a monthly or weekly release is one per period, an unchanged one included
    releases = dconv.script_release_rule([r["ticker"] for r in reads])
    if releases:
        data += f" {releases}"
    # ⭐⭐ (2026-12-02 final sweep, T045 / T088) what UCT's words in the request mean: its checked formulas and its
    # house definitions, the same ones the formula lane is given
    definitions = dconv.script_definitions(message, chart)
    if definitions:
        # (review of 2026-12-02, M7) the member's own rules win: a stop they asked to start on their event is theirs
        data += (" UCT's definitions of the words in this request (build exactly these, with the member's own numbers "
                 "and rules where they give them; never a variant from memory): " + " ".join(f"({i + 1}) {d.rstrip('.')}."
                                                                        for i, d in enumerate(definitions)))
    # ⭐⭐ (2026-12-01) and the member's own journal series, read with bar.data on THEIR OWN chart (derived from their
    # catalog and its limits: `definition_conversation.own_data_turn_notes`)
    own_notes = dconv.own_data_turn_notes()
    # ⭐⭐ (2026-12-02, hidden set H14) each with its unit, said plainly ("a count, not a price"), and that none of them
    # holds the member's average cost or fill prices (`member_own_data.UNIT_WORDS` / `NO_PRICE_NOTE`)
    from api.services import member_own_data
    units = {r["ticker"]: r.get("unit") for r in member_own_data.door_reads()}
    own = ", ".join(r["ticker"] + (f" ({member_own_data.UNIT_WORDS[units[r['ticker']]]})"
                                   if units.get(r["ticker"]) in member_own_data.UNIT_WORDS else "")
                    for r in own_notes["own_data_reads"])
    data += (f" The member's own journal series ({own}) may be read with bar.data, listed in data: they are "
             f"{own_notes['own_data_limits']}. {own_notes['own_data_not_prices']}")
    # ⭐⭐ (2026-12-03, frontier F046) and what UCT's data catalogue says of THIS request's data: data nobody holds, and
    # data served on some charts only (pre-market bars), the facts the formula turn is given (`data_catalogue`)
    data += data_catalogue.script_lane_facts(message)
    data += dconv.unserved_named_script_facts(message)        # (2026-12-05) a named series not served now
    data += dconv.named_read_script_facts(message)            # (2026-12-05) a series named by its catalogue name
    data += js_simulation_facts(message)                      # (2026-12-05) a backtest follows the one simulation rule
    return (f"<member_request>{dc.escape_json(message)}</member_request>{on}{data} "
            f"Write the indicator with the {TOOL_NAME} tool." + cookbook.facts(message, "js"))   # (2026-12-07) cookbook


#: ⭐⭐ (2026-12-09 frontier run, lane_specific-018) A JAVASCRIPT ANSWER AFTER THE PINE LANE DECLINED never says UCT has
#: no Pine: "Pine: use varip to count intrabar ticks" was declined by the Pine lane and handed here, and the reply told
#: the member "UCT's script lane has no Pine", which is false (UCT writes Pine every day).
AFTER_PINE_NOTE = (
    "\n\nThe member asked for Pine. UCT does write Pine, and its Pine writer declined THIS request. In `reply`, name "
    "the exact Pine feature or data the request needs that UCT does not support (for example `varip` or a realtime "
    "tick stream), in one sentence, and never say or imply that UCT has no Pine. Then build the nearest real "
    "alternative here as a JavaScript indicator and say what it measures instead.")


#: ⭐⭐ (2026-12-19, dev asks M034, M036) A QUESTION ABOUT THE WORKING BUILD IS ANSWERED FROM ITS RUN. "What is it right
#: now?" went to an answer that could not read the build's output, so the member got no number (M034); an answer
#: described behaviour the script does not have and never said its newest signal was months old (M036). The working
#: program is run once on the chart's held bars (`door_self_verify.verify_js`: no network, its own ceiling) and the
#: run's facts ride beside the request. DOOR_QUESTION_RUN_FACTS=off turns it off.
RUN_FACTS_ENV = "DOOR_QUESTION_RUN_FACTS"
RUN_FACTS_NOTE = ("These are the working build's real numbers on the member's chart data as UCT holds it. When the member "
                  "asks what it reads now, or when something last happened, answer from them, and say the date of the bar "
                  "the number is from: the member's live chart can hold a newer bar, where the number will have moved. "
                  # (2027-01-01) "it closed 7 trades, all losers" was said beside the member's own table of 58
                  "A total (trades, a win rate, a return, a count of signals) covers exactly the bars named on the first "
                  "line: always say it with that span, and say that the table on the member's chart counts every bar the "
                  "chart has loaded, so its totals can differ. Explain the result by the rules, which hold on any span; never "
                  "lean on a total as if it were the one on the member's screen. "
                  # (2026-12-21, set m M032: 30 grade notes "hedges between two causes instead of checking the bars")
                  "When the member asks why it did not fire, say what these numbers show happened: which condition "
                  "was not met and since when, in the member's words (never a code name). Never \"most likely\", and "
                  "never two possible causes where the numbers settle it; a part they do not show is said as not checked. "
                  # (2027-01-01) a share of the year was answered "I haven't counted that, I can add it"
                  "A figure they do not hold that the program can work out from its own bars (how many, what share, the best, "
                  "the longest) is ADDED in this answer as one reading, everything else as it is; never said as not counted "
                  "and never only offered.")
_QUESTION_LEAD = re.compile(r"^(?:what|whats|why|when|where|how|hows|which|is|are|was|were|has|have|does|do|did|can|could|should|will|would|explain|"
                            r"tell\s+me)\b", re.I)
_EDIT_LEAD = re.compile(r"^(?:make|change|add|remove|set|use|switch|turn|put|move|rename|delete|drop|replace|increase|"
                        r"decrease|raise|lower|(?:how|what)\s+(?:about|if))\b", re.I)
#: "can you make it red?" is an edit and "can you explain why" a question: the courtesy is read past
_COURTESY_LEAD = re.compile(r"^(?:(?:please|pls|ok(?:ay)?|hey|hi|so|and|also)[\s,]+|(?:can|could|would|will)\s+(?:you|u|we|i)\s+"
                            r"(?:please\s+)?|do\s+(?:it|that|this|the\s+same)\b)", re.I)


def run_facts_on() -> bool:
    return (os.environ.get(RUN_FACTS_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def question_about_build(message: Any, prior: Any) -> bool:
    """Does the member ASK about the working JavaScript build (and not ask for a change to it)? True only with a working
    program in hand, for words that end in "?" or open as a question, and never for words that open with an edit's
    verb ("make", "change", "add"...) or as a suggestion ("how about", "what if"), a courtesy before it read past.
    Never raises."""
    if not isinstance(prior, Mapping) or not isinstance(prior.get("source"), str) or not prior["source"].strip():
        return False
    text = message.strip() if isinstance(message, str) else ""
    asked = text
    for _ in range(3):
        cut = _COURTESY_LEAD.sub("", asked, count=1).lstrip()
        if cut == asked:
            break
        asked = cut
    if not asked or _EDIT_LEAD.match(asked):
        return False
    return bool(text.endswith("?") or _QUESTION_LEAD.match(asked))


def run_facts_block(message: Any, prior: Any, chart: Any) -> str:
    """The working build's run facts for a question about it (`question_about_build`), as the block `_messages` puts
    beside the request; "" for any other turn, with the switch off, or when the run did not happen. One run, on held
    bars only. Never raises."""
    try:
        if not run_facts_on() or not question_about_build(message, prior):
            return ""
        verdict = door_self_verify.verify_js(prior["source"], message, chart)
        said = door_self_verify.run_facts_text(verdict.facts) if getattr(verdict, "ran", False) else ""
        if said and door_run_reading.on():             # (2027-01-01) its labels, states, whole tables, at the chart's depth
            said = (door_run_reading.of(verdict) or said)[:6000]
        return f"\n\n<run_facts>\n{said}\n</run_facts> {RUN_FACTS_NOTE}" if said else ""
    except Exception:                                  # noqa: BLE001 -- a question is still answered without them
        return ""


def _messages(message: str, chart: Any, refused: Optional[Mapping[str, Any]], turns: Any = None,
              prior: Optional[Mapping[str, Any]] = None, kept: Optional[str] = None,
              handoff: bool = False, core_only: bool = False, after_pine: bool = False,
              picture: Optional[Mapping[str, str]] = None, run_facts: str = "",
              maybe: Optional[Mapping[str, Any]] = None) -> List[dict]:
    # ⭐⭐ (2026-12-02) the recent turns and, for a follow-up, the working program to EDIT (`script_conversation.edit_text`)
    from api.services import script_conversation as _sc
    _NAMED.set(named_text(message, turns, prior or maybe, kept, refused, picture))   # (2026-12-16) what the rule gates read
    out: List[dict] = [{"role": "user", "content": (_request_text(message, chart) + _sc.recent_turns_text(turns)
                                                    + _sc.edit_text(prior, "js") + door_maybe_edit.text(maybe) + _sc.kept_text(kept))}]
    from api.services import data_registry
    out[0]["content"] += data_registry.market_names_text(message)   # (2027-01-01) "RS vs DJI", "the NYSE TICK": what each is here
    out[0]["content"] += run_facts or ""   # ⭐⭐ (2026-12-19, dev asks M034, M036) a question: the working build's run
    # ⭐⭐ (2026-12-12, change B / J2) a NEW build is handed the closest proven programs (`js_examples`); an edit has its own
    # program, and a pasted Pine script is converted, never matched
    # ⭐⭐ (2026-12-16, capability set K32: offered in the system text beside three retrieved hand-written programs, the
    # backtest, gap and event-stats tools were used 0 times in 14 asks that named them) A NAMED TOOL RIDES BESIDE THE
    # REQUEST, with its own program IN PLACE OF the retrieved ones (which show the job done by hand)
    # ⭐⭐ (2026-12-30) and the member's own saved indicators, when their words name one
    mine = door_saved_uses.keys(message, turns, prior, picture)
    notes = door_saved_uses.lines(message, turns, prior) if mine or door_saved_uses.GUIDE in gated_tools(_NAMED.get()) else []
    tools = gated_tools_text(_NAMED.get(), mine, notes)[0]
    shown = gated_tools_text("", PICTURE_TOOLS)[0].split(f"\n{TOOLS_EXAMPLE_HEAD}")[0] if picture and not tools else ""
    if not prior and code_paste.kind_of(message) not in (code_paste.PINE, code_paste.DEEPVUE) and not tools:
        out[0]["content"] += js_examples.facts(message)
    out[0]["content"] += tools or shown
    if not prior:                          # (2026-12-30) their own usual colours, risk, average, where the ask leaves one open
        out[0]["content"] += "".join(f" {line}" for line in door_saved_uses.style_lines(message))
    from api.services import long_spec      # ⭐⭐ (2026-12-22, X068 / X069) a long, exact spec is built whole
    out[0]["content"] += long_spec.budget_text(message, prior, turns=turns, handoff=handoff, core_only=core_only,
                                               picture=bool(picture))   # (diag fc76b4b A, 262168a) else `output_budget`'s
    out[0]["content"] += ask_parts.checklist_text(message, prior, picture)   # ⭐⭐ (2026-12-13, rank 6) the ask's parts, listed
    if after_pine:
        out[0]["content"] += AFTER_PINE_NOTE
    out[0]["content"] += door_picture_facts.ask_note(picture)   # ⭐⭐ (2026-12-21) what the picture prints, asked for
    out[0]["content"] = _sc.with_picture(out[0]["content"], picture)   # ⭐⭐ (2026-12-10) a picture turn's picture
    if refused:
        words = " ".join(f"({i + 1}) {e}" for i, e in enumerate(refused.get("errors") or []))
        out += [
            {"role": "assistant", "content": [{"type": "tool_use", "id": REFUSED_TOOL_USE_ID, "name": TOOL_NAME,
                                               "input": {"disposition": "script", "source": refused.get("source") or "",
                                                         "reply": ""}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": REFUSED_TOOL_USE_ID, "is_error": True,
                                          # (2027-01-02) `door_look`: it ran, and the picture of the chart shows a fault
                                          "content": refused.get("seen") or (
                                                      "[sandbox:refused] UCT ran this program on the member's chart and "
                                                      f"it failed: {words} Fix exactly that and return the WHOLE "
                                                      "corrected program. If it cannot be done, say so "
                                                      "(disposition unsupported).")}]},
        ]
    return out


def _call_model(messages: List[dict]):
    from api.services.engine import _get_anthropic_client
    from api.services.definition_conversation import door_create
    from api.services.script_conversation import first_draft_noted
    messages = first_draft_noted(messages)             # (2026-12-12) a first build's repair round is no edit
    # (2026-12-09) streamed, bounded by the turn, as the formula lane
    msg = door_create(_get_anthropic_client(), model=dc.MODEL, max_tokens=dc.MAX_TOKENS, system=system_blocks(_NAMED.get()),
                      tools=[TOOL], tool_choice={"type": "tool", "name": TOOL_NAME}, messages=messages,
                      **dc.door_effort_kwargs())
    usage = getattr(msg, "usage", None)
    return msg, int(getattr(usage, "input_tokens", 0) or 0), int(getattr(usage, "output_tokens", 0) or 0)


def _tool_use(msg: Any):
    for block in getattr(msg, "content", None) or []:
        if getattr(block, "type", None) == "tool_use" and getattr(block, "name", None) == TOOL_NAME:
            value = getattr(block, "input", None)
            if isinstance(value, dict):
                return getattr(block, "id", None), value
    return None, None


def _not_built_texts(answer: Any) -> List[str]:
    items = answer.get("not_built") if isinstance(answer, dict) else None
    return [str(i) for i in items if isinstance(i, str)] if isinstance(items, list) else []


#: ⭐⭐ (2026-12-02 capability sweep, T011 / T050) what a published approximation of a proprietary name says it is not.
#: The formula lane's own words (``definition_conversation._APPROXIMATION_SAID``), and "not IBD's" for a publisher's grade.
_NOT_THE_ORIGINAL = r"\bnot\s+(?:the\s+|an?\s+)?(?:{owners})(?:['’]s?)?(?!\w)"
#: A fact a member is told wrong about a proprietary name's published approximation, by catalogue id: the words that
#: state it wrong, and the right sentence. (T011: "Phase 50 is the maximum forward shift". In the published
#: approximations phase runs -100..100 and the phase ratio is phase / 100 + 1.5, from 0.5 to 2.5.)
PROPRIETARY_FACTS: Dict[str, Dict[str, str]] = {
    "jurik_moving_average": {
        "wrong": (r"\b50\s+(?:is|being|as)\s+(?:the\s+|its\s+)?max\w*|\bmax\w*\s+phase\s+(?:is|of)\s+(?:\+\s*)?50\b|\bphase\b[^.]{0,25}\bmax\w*\s+(?:is|of)\s+(?:\+\s*)?50\b(?!\s*(?:bars?|periods?|days?|sessions?|candles?))|"
                  r"\bphase\b[^.]{0,30}\b(?:up\s+to|at\s+most|capped\s+at|tops\s+out\s+at)\s+(?:\+\s*)?50\b"),
        "right": ("In the published approximations of JMA, phase runs from -100 to 100 and the phase ratio is "
                  "phase / 100 + 1.5 (0.5 to 2.5), so 50 is not its maximum: 100 is."),
    },
}


def proprietary_problem(message: Any, reply: Any) -> Optional[str]:
    """⭐⭐ (2026-12-02 capability sweep, T011 / T050) THE SCRIPT LANE SAYS A PROPRIETARY NAME'S BUILD IS AN APPROXIMATION,
    as the formula lane does (``definition_conversation.check_proprietary``): a request naming one (``indicator_names``,
    ``proprietary_of``: Jurik's JMA, IBD's Accumulation/Distribution Rating) whose reply never says the program is not
    the original gets the repair; so does a reply that states a published fact about it wrong. None when it is right."""
    from api.services import indicator_names
    said = str(reply or "")
    for rid in indicator_names.names_in(message):
        owner = indicator_names.proprietary_of(rid)
        if not owner:
            continue
        name = indicator_names.name_of(rid) or rid
        fact = PROPRIETARY_FACTS.get(rid)
        wrong = bool(fact and re.search(fact["wrong"], said, re.I))
        owners = [o.strip() for o in re.split(r"[()]", owner) if o.strip()]
        honest = (dconv._APPROXIMATION_SAID.search(said) or re.search(
            _NOT_THE_ORIGINAL.format(owners="|".join(re.escape(o) for o in owners)), said, re.I))
        problems = []
        if not honest:
            problems.append(
                f"{name} is proprietary ({owner}): its formula is not published, so this program is not the original, "
                f"and the reply presents it as if it were. Keep the program and say in `reply`, in plain words, that it "
                f"is UCT's approximation of {name}, not {owners[-1]}'s own, and what it computes.")
        if wrong:
            problems.append(f"The reply states a fact about {name} wrong: {fact['right']} Correct that sentence.")
        if problems:
            return " ".join(problems)
    return None


_LABEL_RX = re.compile(r"""\blabel\s*:\s*(['"`])((?:(?!\1).){1,200})\1""")


def ttm_quarter_problem(answer: Any) -> List[str]:
    """⭐⭐ (live verify 2026-12-02, T211) The sentences of a program's reply, name and output labels that present a
    single quarter's value of a series it reads only as trailing twelve months (``data_catalogue.ttm_quarter_claims``),
    or []. "Quarterly gross margin (est, %)" over 4 * TTM now - 3 * TTM a quarter ago is one."""
    if not isinstance(answer, dict) or answer.get("disposition") != "script":
        return []
    source = answer.get("source") if isinstance(answer.get("source"), str) else ""
    texts = [answer.get("reply"), answer.get("name")] + [m.group(2) for m in _LABEL_RX.finditer(source)]
    return data_catalogue.ttm_quarter_claims([t for t in texts if isinstance(t, str)], declared_data(source))


def own_units_problem(answer: Any) -> List[str]:
    """⭐⭐ (2026-12-02, hidden set H14) Every place a program uses the member's own journal series as a price
    (``own_data_units.js_problems``: the formula lane's rule, over the program read into its tree shape), or []."""
    if not isinstance(answer, dict) or answer.get("disposition") != "script":
        return []
    source = answer.get("source") if isinstance(answer.get("source"), str) else ""
    return own_data_units.js_problems(source, name=answer.get("name"), pane=declared_pane(source))


def _with_repair(messages: List[dict], tool_use_id: Any, answer: Any, problem: str) -> List[dict]:
    """The conversation with the model's answer and the door's repair note after it."""
    if tool_use_id:
        return messages + [
            {"role": "assistant", "content": [{"type": "tool_use", "id": tool_use_id, "name": TOOL_NAME,
                                               "input": answer or {}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tool_use_id, "is_error": True,
                                          "content": f"{problem} Return the whole corrected program."}]},
        ]
    return messages + [{"role": "user", "content": f"{problem} Use the {TOOL_NAME} tool."}]


#: a question where none may be asked (an edit, a picture turn) or with no question in it: build the first reading
CLARIFY_REPAIR = ("[js:clarify] This turn is answered with a build, not a question: an edit, a picture, or no question "
                  "with 2-4 concrete `choices` was given. Build the first reading and say in `reply` which one you built.")
#: ⭐⭐ (2026-12-13, ambiguous_clarify-D006) a yes/no offer to build ("Want me to build ...?") where one question with concrete
#: choices belongs: an explanation that ends in it answers no vague NEW ask
YES_NO_OFFER = re.compile(r"\b(?:want\s+me\s+to|shall\s+I|should\s+I|would\s+you\s+like\s+me\s+to|do\s+you\s+want\s+me\s+to)\s+"
                          r"(?:build|make|create|write|draw|add|go\s+ahead)\b[^?]*\?", re.I)
YES_NO_REPAIR = ("[js:clarify] The member asked for an indicator, and the reply explains and asks a yes/no question instead of "
                 "building or asking ONE question. If the words settle the build, build it. If they do not (the rule A KIND OR A "
                 "QUALITY IS NOT AN INDICATOR), set disposition clarify and ask ONE question in `questions` with 2-4 `choices`, "
                 "each a concrete build with its numbers, the FIRST the default you will build if they just say go.")


_WH_OPENER = re.compile(r"(?:which|what|how|where|when|who|whose)\b", re.I)


def offers_yes_no(text: Any) -> bool:
    """⭐⭐ (2026-12-14) Is there a yes/no offer to build in `text`? "Want me to build ...?" is; "Which levels should I
    draw?" is NOT: a sentence that opens with which/what/how... asks for a choice, whatever helper verb it uses."""
    if not isinstance(text, str):
        return False
    for m in YES_NO_OFFER.finditer(text):
        start = max(text.rfind(".", 0, m.start()), text.rfind("?", 0, m.start()), text.rfind("!", 0, m.start()),
                    text.rfind("\n", 0, m.start())) + 1
        if not _WH_OPENER.match(text[start:m.start()].strip().strip("*_\"'")):
            return True
    return False


def yes_no_offer(answer: Any, reply: str, message: Any, prior: Any = None, picture: Any = None) -> bool:
    """A NEW ask (no program yet, no picture, not itself a question) answered with words and a yes/no offer to build."""
    return (isinstance(answer, Mapping) and answer.get("disposition") == "answer" and not prior and not picture
            and isinstance(message, str) and not message.strip().endswith("?") and offers_yes_no(reply or ""))


#: ⭐⭐ (2026-12-14, set d ambiguous_clarify-D001/D004/D005/D007) A SHORT NEW ASK THAT SETTLES NOTHING GETS A SECOND LOOK.
#: "show me where the smart money is buying", "show me the oil correlation", "colour code the volume", "key levels for
#: today please" were each BUILT from a guess, though the prompt's rule (A KIND OR A QUALITY IS NOT AN INDICATOR) says to
#: ask: a prompt rule alone did not hold on 4 of 5. An ask that names no rule, number, ticker or known indicator, in a few
#: words, built straight away, NAMING ONE OF THE VAGUE IDEAS (`_VAGUE_IDEAS`) and stating no rule (`_RULE_WORDS`), is sent
#: back ONCE to decide on purpose (a standard reading is still built).
VAGUE_MAX_WORDS = 8
_COMMON_NAMES = re.compile(
    r"\b(?:rsi|macd|ema|sma|wma|hma|vwap|avwap|atr|adr|adx|dmi|obv|cci|mfi|roc|bollinger|keltner|donchian|stochastic|"
    r"ichimoku|supertrend|parabolic|sar|pivot|pivots|fibonacci|fib|heikin|ttm|squeeze|aroon|cmf|ppo|trix|zigzag|"
    r"moving\s+average|rs\s+line|relative\s+strength|gap|gaps|inside\s+bars?|outside\s+bars?|engulfing|doji|"
    r"52[\s-]?week|all[\s-]time\s+high|earnings|dividends?|premarket|pre-market|opening\s+range|"
    # a data series names what to draw (UCT's financial and market reads)
    r"revenue|sales|eps|margins?|cash\s+flow|debt|float|vix|breadth|advance[\s-]decline|new\s+highs|new\s+lows|"
    r"put[\s/-]*call|open\s+interest|short\s+interest|implied\s+volatility|insiders?|13f|yields?|cpi|unemployment)\b",
    re.I)
_LEFT_TO_US = re.compile(r"\b(?:you\s+pick|your\s+(?:best\s+guess|choice|call)|default|surprise\s+me|any(?:thing)?\s+(?:is\s+)?fine)\b",
                         re.I)
#: the ideas traders mean DIFFERENT builds by (the contract's A KIND OR A QUALITY IS NOT AN INDICATOR): the check fires only
#: on one of these, so a short ask that states its own rule ("colour up bars teal and down bars red") is never sent back
_VAGUE_IDEAS = re.compile(
    r"\b(?:smart\s+money|big\s+money|institutions?\s+(?:are\s+)?buying|whales?|accumulation|distribution|"
    r"key\s+levels?|important\s+levels?|levels?\s+(?:that\s+)?matter|support\s+(?:and|&|/)\s+resistance|"
    r"(?:the\s+)?bases?|the\s+setup|zones?|liquidity|"
    r"colou?r[\s-]+cod(?:e|ed|ing)|heat\s*map|"
    r"correlation|correlated|trend\s+strength|momentum|strength|weakness|"
    r"(?:is\s+)?(?:it\s+)?(?:bullish|bearish)|good\s+entries|entries|exits)\b", re.I)
#: words that state a rule: an ask with one of these settles its own reading
_RULE_WORDS = re.compile(r"\b(?:above|below|over|under|cross(?:es|ing)?|when|than|up\s+bars?|down\s+bars?|higher|lower|"
                         r"rising|falling|green|red|blue|teal|between|after|before|per|each)\b", re.I)
_TICKER_WORD = re.compile(r"(?<![\w$])\$?[A-Z]{1,5}(?![\w])")
VAGUE_REPAIR = ("[js:clarify] These few words name no rule, number, symbol or indicator, and you built one reading of them. "
                "Decide on purpose: if traders mean DIFFERENT builds by these words (which money, which oil series and "
                "window, which colouring rule, which levels), set disposition clarify and ask ONE question in `questions` "
                "with 2-4 `choices`, each a concrete build with its numbers, the FIRST the one you will build if they just "
                "say go, and say so in `reply`. Only if one standard reading exists, return the build again unchanged.")


#: a last word that only leads to the next one
_DANGLING = re.compile(r"\s+(?:the|a|an|of|to|in|on|at|by|for|with|from|and|or|its|their|whether|than|as|is|are|was|"
                       r"when|where|that|which|if|while|but|so|previous|prior|last|next|each|every)$", re.I)
#: ⭐⭐ (2026-12-19, dev asks M020, L010) A CUT ON A WHOLE WORD CAN STILL STOP MID-PHRASE. The buttons read "... ratio to
#: SPY is at a 50-day" (the words went on "high") and "... price tags the 50-day while volume": every word whole, the last
#: one no article or preposition, and the phrase still open. Two more places a reader stops, tried in this order after the
#: punctuation: before the word that opens the NEXT clause (`_NEXT_CLAUSE`), and, on a word cut, before a last word that
#: only describes the noun the cut took (`_NEEDS_A_NOUN`).
#: "and" / "or" open a clause only when they do not join two sides or two numbers ("above or below", "10 and 20").
_NEXT_CLAUSE = re.compile(r"\s+(?:(?:while|when|but|so|if|that|which)|(?:and|or)(?!\s+(?:above|below|over|under|higher|"
                          r"lower|up|down|\d)))\s", re.I)
#: a last word that describes a noun the cut took: a number with its unit ("50-day", "20-bar", "52-week"), a possessive
#: ("session's"), and a count or an ordinal that follows a determiner ("the 50", "its 3rd"). A number after any other word
#: is a VALUE and ends the phrase ("RSI above 70"), so it stays.
_NEEDS_A_NOUN = re.compile(
    r"\s+(?:\d+(?:\.\d+)?-[A-Za-z]+|[A-Za-z]+(?:'s|s'|’s|s’)"
    r"|(?:the|a|an|its|their|last|past|prior|previous|next|every|each)\s+"
    r"(?:\d[\d.,]*(?:st|nd|rd|th)?|first|second|third|fourth|fifth))$", re.I)
_CUT_EDGE = " ,;:(-/"


def _whole_phrase(cut: str, floor: int) -> str:
    """`cut` without the last words that leave its phrase open, never shorter than `floor` and never empty."""
    cut = cut.rstrip(_CUT_EDGE)
    while True:
        shorter = _NEEDS_A_NOUN.sub("", _DANGLING.sub("", cut)).rstrip(_CUT_EDGE)
        if shorter == cut or not shorter or len(shorter) < floor:
            return cut
        cut = shorter


def fit_choice(text: str, limit: "int | None" = None) -> str:
    """One choice of a question, inside the envelope's own limit and ending where a reader would stop.

    (2026-12-16, ambiguous_clarify-D001 / -D005, every grading) The writer is told the limit and overruns it, and the
    choice was cut at the limit's character: the button read "... change of character (5-bar sw", and those cut words
    were what a press sent back. A choice too long ends at its last whole clause when that keeps most of it, else at
    its last whole word."""
    limit = dconv.CHOICE_MAX_CHARS if limit is None else limit
    text = " ".join(text.split())
    if len(text) <= limit:
        return text
    cut = _fit_choice(text, limit)
    # (2026-12-31) "Close above the high of a tight base (at least 5 weeks": a cut inside brackets ends before them
    return cut[:cut.rfind("(")].rstrip(_CUT_EDGE) or cut if cut.count("(") > cut.count(")") else cut


def _fit_choice(text: str, limit: int) -> str:
    head = text[:limit + 1]
    floor = limit // 2
    clause = max(head.rfind(mark) for mark in (", ", "; ", ": ", " (", " - ", ". "))
    if clause >= floor:
        return _whole_phrase(head[:clause], floor)
    # (2026-12-19, dev asks M020, L010) no punctuation to stop at: stop before the word that opens the next clause
    nxt = [m.start() for m in _NEXT_CLAUSE.finditer(head) if m.start() >= floor]
    if nxt:
        return _whole_phrase(head[:nxt[-1]], floor)
    word = head.rfind(" ")
    # (2026-12-19, dev ask M026: "... whether the close was above or below the") a cut never ends on a word that only
    # leads to the next one; (M020, L010) nor on one that only describes the noun the cut took
    return _whole_phrase(head[:word] if word >= floor else text[:limit], floor)


def vague_new_build(answer: Any, message: Any, prior: Any = None, picture: Any = None) -> bool:
    """A NEW ask (no program, no picture) of a few words naming no rule, number, ticker or known indicator, answered with a
    build. Deterministic; never raises."""
    try:
        if prior or picture or not isinstance(answer, Mapping) or answer.get("disposition") != "script":
            return False
        if not isinstance(message, str) or not message.strip() or message.strip().endswith("?"):
            return False
        text = message.strip()
        if len(re.findall(r"[A-Za-z0-9']+", text)) > VAGUE_MAX_WORDS or re.search(r"\d", text):
            return False
        if not _VAGUE_IDEAS.search(text) or _RULE_WORDS.search(text):
            return False
        if _COMMON_NAMES.search(text) or _LEFT_TO_US.search(text) or _TICKER_WORD.search(text):
            return False
        from api.services import data_catalogue    # noqa: PLC0415
        if any(re.search(rx, text, re.I) for _w, rx, _c in data_catalogue.CLAIMS):
            return False
        from api.services import named_indicators   # noqa: PLC0415
        low = text.lower()
        return not any(re.search(r"\b" + re.escape(ph) + r"\b", low) for ph, _ in named_indicators.phrases())
    except Exception:                              # noqa: BLE001
        return False


def clarify_answer(answer: Mapping[str, Any], reply: str, contract_id: str, revision: int,
                   prior: Any = None, picture: Any = None) -> Optional[Dict[str, Any]]:
    """⭐⭐ (2026-12-13) The JavaScript lane's QUESTION, in the formula lane's result shape (``turn: question``, an envelope
    with ``disposition: clarify`` and its ``questions``, checked by that lane's own `_check_disposition`), or None when
    none may be asked here: an edit of a program already built, a picture turn, or an answer with no valid question."""
    if prior or picture:
        return None
    qs = answer.get("questions")
    q = qs[0] if isinstance(qs, list) and len(qs) == 1 and isinstance(qs[0], Mapping) else None
    text = q.get("text") if q else None
    if not isinstance(text, str) or not text.strip():
        return None
    choices = [fit_choice(c) for c in (q.get("choices") or []) if isinstance(c, str) and c.strip()][:6]
    if len(choices) < 2 or offers_yes_no(text):
        return None             # (2026-12-13, ambiguous_clarify-D006) the formula lane's shape: concrete choices, never yes/no
    qid = q.get("id") if isinstance(q.get("id"), str) and re.fullmatch(r"[A-Za-z0-9_-]{1,24}", q.get("id")) else "kind"
    question = {"id": qid, "text": text.strip()[:300], **({"choices": choices} if choices else {})}
    envelope = {"contract": contract_id, "baseRevision": revision, "ops": [], "disposition": "clarify",
                "questions": [question], "reply": reply}
    try:
        dconv._check_disposition(envelope, [])
    except dconv._Refused:
        return None
    return {"ok": True, "disposition": "clarify", "reply": reply, "turn": "question", "envelope": envelope,
            "answered_by": "assistant", "not_understood": [], "unavailable": [], "model": dc.MODEL}


#: ⭐⭐ (2026-12-13, path-69-to-99 rank 8) the seconds a member waits for an ask, end to end: a repair added past the turn's
#: usual calls is started only when it ends inside them (`DOOR_MEMBER_BUDGET_S`); `DOOR_SHAPE_EXTRA=off` turns it off
MEMBER_BUDGET_S = 60.0
SHAPE_EXTRA_ENV = "DOOR_SHAPE_EXTRA"


def member_budget_s() -> float:
    try:
        v = float(os.environ.get("DOOR_MEMBER_BUDGET_S") or MEMBER_BUDGET_S)
    except ValueError:
        return MEMBER_BUDGET_S
    return v if v > 0 else MEMBER_BUDGET_S


def shape_extra_fits() -> bool:
    """Is the one extra shape repair on, and does it end inside the member's budget: the turn so far plus a JavaScript
    repair's own median (`call_seconds`), on a turn with room for it (`call_fits`)? False outside a bounded turn's clock
    only when switched off. Never raises."""
    try:
        if (os.environ.get(SHAPE_EXTRA_ENV) or "on").strip().lower() in ("0", "off", "false", "no"):
            return False
        left = dconv.turn_seconds_left()
        if left is None:
            return True
        return (dconv.call_fits("js_repair")
                and (dconv.turn_ceiling_s() - left) + dconv.call_seconds("js_repair", held=False) <= member_budget_s())
    except Exception:                              # noqa: BLE001
        return False


def _refused(gate: str, reason: Optional[str] = None, **extra: Any) -> Dict[str, Any]:
    return {"ok": False, "gate": gate, "reason": reason or dc.REFUSALS.get(gate) or gate, **extra}


def js_turn(message: str, *, user_id: Any, chart: Any, cap_usd: float, calls: List[Dict[str, Any]], revision: int,
            contract_id: str, trace: Optional[Dict[str, Any]] = None, refused: Optional[Mapping[str, Any]] = None,
            cancelled: Any = None, turns: Any = None, prior: Optional[Mapping[str, Any]] = None,
            kept: Optional[str] = None, picture: Optional[Mapping[str, str]] = None,
            maybe: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
    """One JavaScript authoring turn. NEVER raises. On success ``{ok, disposition: "answer", turn: "js", reply,
    script: {name, source, data, round}, envelope}``; the envelope changes nothing (the browser runs the program).

    ⭐⭐ (2026-12-02) ``turns`` (the recent turns) and ``prior`` (the working program, `definition_conversation.
    carried_script`) make it an EDIT, under the Pine lane's own rules (`script_conversation.unchanged_answer`,
    `rewrite_note`, `with_kept_line`).
    ⭐⭐ (2027-01-01) ``maybe``: the program on screen when the words do not say whether it is to be changed
    (`door_maybe_edit`): the first answer settles it, and it is ``prior`` from there on unless that answer is a new one."""
    trace = trace if trace is not None else {}
    maybe = None if prior or refused or picture else maybe
    offered = bool(maybe)
    rnd = int((refused or {}).get("round") or 0)
    trace["js"] = {"round": rnd}
    extra_state = {"tokens": {"input": 0, "output": 0}, "cost": 0.0, "attempts": 0, "last_call_s": 0.0}
    extra = lambda: {"tokens": dict(extra_state["tokens"]), "cost_usd": round(extra_state["cost"], 6),  # noqa: E731
                     "attempts": extra_state["attempts"], "model": dc.MODEL}
    try:
        if refused and rnd > MAX_REPAIR_ROUNDS:
            return _refused(ROUNDS_GATE, "the program was repaired as many times as a turn allows", **extra())
        if dc.forced_tool_choice_unsupported():
            return _refused(dc.FORCED_TOOL_CHOICE_GATE, **extra())
        market_date = dc._market_date()
        # ⭐⭐ (2026-12-19, dev asks M034, M036) a question about the working build is answered from its run
        run_facts = "" if refused or picture else run_facts_block(message, prior or maybe, chart)   # (2027-01-01) `maybe`: a question or an edit
        if run_facts:
            trace["js"]["run_facts"] = True
        messages = _messages(message, chart, refused, turns, prior, kept,
                             handoff=bool(isinstance(trace, Mapping) and trace.get("handed_off")),
                             core_only=bool(isinstance(trace, Mapping) and trace.get("core_retry")),
                             after_pine=bool(isinstance(trace, Mapping) and trace.get("pine_declined_to_js")),
                             picture=picture, run_facts=run_facts, maybe=maybe)
        from api.services import script_conversation as _edit
        rewrite_repaired = False
        fallback = None             # (review of #3762, H2) a valid edit sent back for keeping too little
        if prior:
            trace["js"]["edit"] = True
        verdicts: Dict[str, Any] = {}
        verify_repaired = False
        wording_only: List[Any] = []   # (2026-12-25) [the draft, its flagged sentences] sent to the reply check
        picture_read = None     # ⭐⭐ (2026-12-21) what this turn's first answer said the picture prints (`picture_reads`)
        picture_fit: Dict[str, Any] = {}   # (2026-12-22) the turn's one fit to the picture (`door_picture_fit`)
        spec_tried = None       # ⭐⭐ (2026-12-10, DOOR_SPEC=check) the original's run, while a spec repair is judged
        kept_tried = False      # (2026-12-22) has the kept-parts repair been sent (`door_followup_kept`)?
        propagation_tried = False   # (2026-12-22) has the added-line repair been sent (`door_edit_propagation`)?
        reviewed: List[Any] = []    # (2026-12-31) [the reviewed answer, its faults, the reply check made beside it]

        # ⭐⭐ (2026-12-21) the member's earlier words: a number they named for a level lives there on a follow-up
        asked_before = [t["text"] for t in (turns or []) if isinstance(t, Mapping) and t.get("role") == "member"
                        and isinstance(t.get("text"), str)]
        asked_before = [*((prior or {}).get("asked") or []), *asked_before]   # (2027-01-01) and before the recent turns

        def verified(source: str) -> Any:
            """⭐⭐ (2026-12-07) THIS program run on the chart's own bars and checked against the ask, once per source."""
            if source not in verdicts:
                door_turn_events.stage(door_turn_events.TESTING)     # (2026-12-25) said only while a run is made
                verdicts[source] = door_self_verify.edit_keeps_colours(
                    door_self_verify.verify_js(source, message, chart, earlier=asked_before),
                    (prior or {}).get("source") if prior else None)
                verdicts[source] = door_silent_before.settled(
                    verdicts[source], source, (prior or {}).get("source") if prior else None, message,
                    lambda was: door_self_verify.verify_js(was, message, chart, earlier=asked_before))
                # (2026-12-21) on a follow-up, the parts this change added or altered are counted (`door_selfcheck_followup`)
                from api.services import door_selfcheck_followup   # noqa: PLC0415 -- read where it is used
                verdicts[source] = door_selfcheck_followup.with_changed_parts(
                    verdicts[source], source, (prior or {}).get("source") if prior else None)
                # (2026-12-22) ...and a part that was there before, moved by a follow-up that only adds or shows something
                verdicts[source] = door_followup_kept.mark(verdicts[source], message)
                # (2026-12-22) each option a choice setting newly offers is tried too (`door_followup_choices`)
                from api.services import door_followup_choices   # noqa: PLC0415 -- read where it is used
                verdicts[source] = door_followup_choices.with_new_choices(
                    verdicts[source], source, (prior or {}).get("source") if prior else None)
                trace["js"]["verify_ms"] = int(verdicts[source].seconds * 1000)
                door_self_verify.trace_skip(trace["js"], verdicts[source])
            return verdicts[source]

        def carried(answer: Any, note: str) -> str:
            """⭐⭐ (2026-12-22) ``note`` (the repair of a gate asked BEFORE the self-check) with the draft's own lints
            after it (`door_repair_carry`): the turn's one repair call says both. ``note`` as given for no program.
            Only where the repair KEEPS the draft's program (a series added, a sentence, a colour, a scale): a gate that
            replaces a read (a swapped series, a member's own series as a price, a TTM read) says its own repair alone,
            since the lint may stand on the very read it takes out."""
            if not (isinstance(answer, dict) and answer.get("disposition") == "script"):
                return note
            return door_repair_carry.with_draft_lints(
                note, "js", answer.get("source"), message, (door_self_verify.chart_of(chart) or (None, None))[1],
                trace["js"])

        def said_early(name: str, source: str, reply: str) -> None:
            """(2026-12-25, speed census) THE PROGRAM IS FINAL: a streamed turn says it before its words are written or
            checked (`door_turn_events.program_ready`), then the stage of those words. Not said where a later step of
            this turn may still answer with another program: a picture turn (its build is compared with the picture and
            may be rewritten, `picture_review`), a second indicator beside a formula change, a draft whose words hand the
            turn to the formula lane (`says_formula_only`), a turn already past its ceiling."""
            if (picture or (isinstance(trace, Mapping) and trace.get("second_indicator_js"))
                    or (cancelled is not None and cancelled.is_set())
                    or dconv.says_formula_only({"reply": reply})):
                return
            door_turn_events.program_ready({"name": name, "source": source, "data": declared_data(source), "round": rnd})
            if not reply:
                door_turn_events.stage(door_turn_events.EXPLAINING)
            elif script_reply.reply_check_on():
                door_turn_events.stage(door_turn_events.CHECKING)

        def ship(answer: Any, reply: str, source: str, held: bool = False) -> Dict[str, Any]:
            """The program the member is answered with (a new one, or the changed working program). ``held`` (`kept_build`):
            the same answer written with no further model call."""
            if verify_repaired and fallback is not None:   # (2026-12-25) counted only (`door_repair_record`)
                trace["js"][door_repair_record.KEPT_KEY] = "original" if answer is fallback[0] else "repair"
            name = answer.get("name")
            name = re.sub(r"\s+", " ", name).strip()[:NAME_MAX_CHARS] if isinstance(name, str) else ""
            # ⭐⭐ (2026-12-06, Deepvue h2h item 6) the title follows the edit: a moved setting, or a changed set of lines
            from api.services import reply_claims
            written = source
            if prior:
                source, name = reply_claims.synced_title_js(prior.get("source"), prior.get("name"), source, name,
                                                            message=message, earlier=asked_before, trace=trace["js"])
                name = name[:NAME_MAX_CHARS]
            # ⭐⭐ (2026-12-22, set n N070: "the indicator is now called MA Cross" under a legend reading another name) ONE
            # NAME: the tool's name (the legend, the settings panel) and the program's own are made the same
            # (`door_one_name`; DOOR_ONE_NAME=off: as written)
            from api.services import door_one_name   # noqa: PLC0415 -- read where it is used
            source, name, one_name = door_one_name.one(prior, written, source, name, NAME_MAX_CHARS)
            if one_name:
                trace["js"]["one_name"] = one_name
            # ⭐⭐ (2026-12-27, set n N042) a level line drawn one bar long that would only be SAID is given its length,
            # with no call, before the program is said; kept only when it runs clean (`door_short_line_mend`). Read from
            # the run this turn already made of it (a title kept in step changes no drawing)
            if source and not held:
                from api.services import door_short_line_mend   # noqa: PLC0415 -- read where it is used
                source = door_short_line_mend.kept(answer, source, verdicts.get(source) or verdicts.get(written),
                                                   verified, program_check, message, asked_before, trace["js"])
            # ⭐⭐ (frontier F040) a reply the DOOR writes says what the program draws (never a bare canned line); the
            # build's estimates and what it does not do follow it like any reply's (`with_not_built`)
            # ⭐⭐ (2026-12-07, empty-reply class) ONE cheap reply-only call while the turn has room (`script_reply`);
            # the template (with its fixed repaint / look-ahead sentences) only when that call is not made or says nothing
            # (2026-12-25) ...and from here on only the WORDS change: a streamed turn says the program now (`program_ready`)
            if source and not held:
                said_early(name, source, reply)
            if not reply and source and not held:
                got = script_reply.model_reply(message, source, "js", last_call_s=extra_state["last_call_s"],
                                               user_id=user_id, market_date=market_date, cap_usd=cap_usd, calls=calls,
                                               trace=trace["js"], cap_chars=REPLY_MAX_CHARS)
                extra_state["cost"] += got["usd"]
                extra_state["tokens"]["input"] += got["input"]
                extra_state["tokens"]["output"] += got["output"]
                reply = got["reply"]
            # ⭐⭐ (2026-12-17) the writer's reply is checked against the code it ships with (`script_reply.checked_reply`):
            # one reply-only call while the turn has room; no answer leaves the reply as written. DOOR_REPLY_CHECK=off
            elif reply and source and not held:
                flagged = wording_only[1] if wording_only and wording_only[0] is answer else None
                # (2027-01-01) a member who asked for a figure is answered with the run's own (`door_run_reading`)
                figures = door_run_reading.notes(message, verified(source))
                if figures:
                    trace["js"][door_run_reading.TRACE] = True
                untrue = door_review.of_reply(reviewed[1]) if reviewed and reviewed[0] is answer else []
                # (2026-12-31) the same check was made WHILE the review ran (`door_review.Beside`): its answer is used when
                # these are the words it read and the review doubts none of them
                beside = reviewed[2] if reviewed else None
                if beside is not None and reviewed[0] is answer and not untrue:
                    got = beside.take(calls, trace["js"])
                else:
                    if beside is not None:
                        spent = beside.settle(calls)
                        extra_state["cost"] += spent["usd"]
                        extra_state["tokens"]["input"] += spent["input"]
                        extra_state["tokens"]["output"] += spent["output"]
                    got = script_reply.checked_reply(message, source, reply, "js", prior_code=(prior or {}).get("source"),
                                                     notes="\n\n".join(x for x in (
                                                         figures,
                                                         door_reply_wording.notes_block(flagged) if flagged else "",
                                                         door_review.reply_notes(untrue)) if x),
                                                     last_call_s=extra_state["last_call_s"], user_id=user_id,
                                                     market_date=market_date, cap_usd=cap_usd, calls=calls,
                                                     trace=trace["js"], cap_chars=REPLY_MAX_CHARS)
                extra_state["cost"] += got["usd"]
                extra_state["tokens"]["input"] += got["input"]
                extra_state["tokens"]["output"] += got["output"]
                reply = got["reply"] or reply
                # (2026-12-22) a member who asked why and whose reply gives no reason: the REPLY is asked for once more
                # (`script_reply.why_reply`), only where the check above was made. DOOR_REPLY_WHY=off
                if trace["js"].get("reply_check") not in (None, "no_room", "cap", "failed"):
                    got = script_reply.why_reply(message, source, reply, "js", prior_code=(prior or {}).get("source"),
                                                 run_line=lambda: door_self_verify.line_for(verified(source)),
                                                 last_call_s=extra_state["last_call_s"], user_id=user_id,
                                                 market_date=market_date, cap_usd=cap_usd, calls=calls,
                                                 trace=trace["js"], cap_chars=REPLY_MAX_CHARS)
                    extra_state["cost"] += got["usd"]
                    extra_state["tokens"]["input"] += got["input"]
                    extra_state["tokens"]["output"] += got["output"]
                    if got["reply"]:
                        reply = got["reply"]
            # (2026-12-22) "it takes only the first trade" over a run whose trade book holds more: the run's fact is said
            # in its place (`door_reply_facts.with_trade_book`; the run is the one the line below reads). No book: as written
            if source and door_reply_facts.claims_one_trade(reply):
                reply = door_reply_facts.with_trade_book(reply, verified(source), trace["js"])
            reply = reply_voice.plain_words(reply, message)      # (2026-12-09, audit D6) a trader's words
            reply = reply_claims.cut_loaded_length(reply)        # (2027-01-01) a guess at how much history is loaded
            said = reply or door_reply(source)
            if not prior:                                  # (2026-12-10, drawing_set-018) nothing built before
                said = reply_claims.cut_carryover(said) or door_reply(source)
            # ⭐⭐ (2026-12-02, dev V144) the last attempt still claims what the program does not draw: the sentence goes
            # and the door says what it draws (a WORDING gate, soft)
            said, cut = with_reply_fidelity(said, source)
            if cut:
                trace["js"]["reply_fidelity_soft"] = True
                trace["softened"] = ",".join(x for x in (trace.get("softened"), REPLY_FIDELITY_GATE) if x)
                said = said or door_reply(source)
            from api.services import script_conversation as _sc
            offer = reply_voice.closing_offer(said)    # (2026-12-20) kept last, after every door line below
            said = reply_claims.blanket_settings_cut(said, source, trace["js"])   # (2026-12-24) "every threshold is a setting"
            # (2026-12-26) a colour word is a colour the program draws; a drawn colour is never "fixed" (`door_reply_colours`)
            from api.services import door_reply_colours   # noqa: PLC0415 -- read where it is used
            said = door_reply_colours.mended(said, source, trace["js"])
            # ⭐⭐ (2026-12-09, communication audit D2 / D3) how to read it, and the numbers chosen on a first build
            drawn_before = set(reply_voice.legend_items_js((prior or {}).get("source"), turns))   # an edit: only what is new
            legend = reply_voice.legend_line(reply, [i for i in reply_voice.legend_items_js(source, turns)
                                                     if i not in drawn_before])
            if legend:
                trace["js"]["legend"] = True
                said = _sc.said_with_line(said, legend, REPLY_MAX_CHARS)
            if not prior:
                chosen = reply_voice.settings_line(source, message, reply, "js", turns)
                if chosen:
                    trace["js"]["settings_said"] = True
                    said = _sc.said_with_line(said, chosen, REPLY_MAX_CHARS)
            said = _sc.with_not_built(said, answer, message, REPLY_MAX_CHARS)
            said = dconv.with_release_bar_note(said, message, source)   # (2026-12-07 ruling) N bars, as asked
            if ttm_quarter_problem(answer):            # the last attempt still says it: built, with the door's sentence
                trace["js"]["ttm_quarter_soft"] = True
                from api.services.door_shape_gates import TTM_QUARTER_GATE   # noqa: PLC0415 -- one gate name
                trace["softened"] = ",".join(x for x in (trace.get("softened"), TTM_QUARTER_GATE) if x)
                said = data_catalogue.with_ttm_quarter_line(said)
            for line in undrawn_styles(source):   # (2026-12-06 exam class J) a style substitution is said
                if line not in said:
                    said = f"{said} {line}".strip()
            said = with_pane_note(said, source)
            # (2026-12-21, set d multi_timeframe-D001) a no-repaint ask: how the higher-timeframe values are read, from the code
            from api.services import closed_bar_note   # noqa: PLC0415
            said = closed_bar_note.with_note(said, message, "js", source)
            said = door_reply_facts.with_closed_day_truth(said, source, chart)   # (2026-12-22) never "today is included"
            said = with_drawing_cap_note(said, source)   # (2026-12-07 exam) a cap that cuts history is said
            said = with_placement_note(said, source)  # ⭐⭐ (T164) a future date's drawing stands on the newest bar
            said = without_false_drawing_limit(said, source)   # ⭐⭐ (2026-12-06 exam class D)
            # (2026-12-04 sealed run; review of #3886, B3) a program RELATIVE to the benchmark, on the benchmark's own
            # chart, draws flat here: said (`relative_symbols`)
            bench = dconv.chart_is_benchmark_line(relative_symbols(source), chart)
            if bench and bench not in said:
                said = f"{said} {bench}".strip()
            said = dconv.with_daily_only_note(said, declared_data(source), chart)   # (X) once a day, every lane
            said = door_reply_facts.daily_notes_true(said, source, chart)   # (2026-12-22) only for a read it reads
            said = _sc.with_kept_line(said, prior, source, trace["js"], REPLY_MAX_CHARS)
            steps = reply_claims.js_step_line(source)      # (2026-12-06) loops likely to meet the run's deadline: said
            if steps and steps not in said:
                trace["js"]["step_estimate"] = reply_claims.js_loop_iterations(source)
                said = f"{said} {steps}".strip()
            # ⭐⭐ (2026-12-07, self-verification) the program as shipped, run on the chart's own bars: a factual line
            before_check = said                        # (2026-12-23) the reply before the self-check stage's lines
            verdict = verified(source)
            trace["run_record"] = getattr(verdict, "record", None)  # ⭐⭐ (2026-12-11) what the run drew, for `reply_voice_truth`
            # (2026-12-21) a data-series build whose check could not hold its read is told so (`door_selfcheck_data`)
            from api.services import door_program_probe, door_selfcheck_data   # noqa: PLC0415 -- read where it is used
            checked = door_self_verify.line_for(verdict) or door_selfcheck_data.unchecked_line(verdict, source)
            checked = door_reply_facts.symbol_none_line(checked, source, chart)   # (2026-12-22) a fund has no earnings
            checked = door_program_probe.said(checked, verdict)   # (2027-01-01) it ran on sample bars: that is said, not "check that it draws"
            started = None if prior else door_self_verify.data_start_line(source)
            for note in (checked, started):   # (an edit does not say it again)
                if note and note not in said:
                    said = f"{said} {note}".strip()
            # ⭐⭐ (2026-12-22) nothing it draws is on the bars a member sees on open: the reply opens with that fact
            said = door_in_view.lead(said, verdict, trace["js"])
            # (2026-12-23) a cause the in-view repair names, still there on the build that ships: said, never silence
            said = door_in_view_repair.with_said(said, verdict, source, message, asked_before, trace["js"])
            # (2026-12-25) a distribution cluster still drawn from the market state, not its count: said, never silence
            from api.services import door_cluster_count   # noqa: PLC0415
            said = door_cluster_count.with_said(said, source, message, asked_before, prior, trace["js"])
            said = door_last_bar_drawing.with_said(said, verdict, trace["js"])   # (2026-12-24) a newest-bar drawing never drawn
            # ⭐⭐ (2026-12-22) an add-or-show follow-up that still moved a part that was there: said, never silence
            moved = door_followup_kept.said_line(verdict.facts) if prior else None
            if moved and moved not in said:
                trace["js"]["kept_said"] = True
                said = f"{said} {moved}".strip()
            said = door_table_blanks.said_with(said, getattr(verdict, "record", None), trace["js"])   # (2026-12-22) still mostly n/a
            # (2026-12-22, class 7) a rule over every earlier line still leaves out the line this edit added: said
            # plainly, unless the reply already says the rule was kept (`door_edit_propagation`)
            unreached = door_edit_propagation.findings((prior or {}).get("source"), source, message) if prior else []
            left = door_edit_propagation.member_line(unreached)
            if left and left not in said and not door_edit_propagation.reply_says(said, unreached):
                trace["js"]["edit_unpropagated_said"] = True
                said = f"{said} {left}".strip()
            from api.services import door_short_line   # noqa: PLC0415 -- (2026-12-24) its only lines one-bar stubs: said
            said = door_short_line.with_said(said, verdict, message, asked_before, trace["js"])   # unless repaired
            # ⭐⭐ (2026-12-21) the build that ships still differs from the member's picture: said, plainly
            pdiffs = (door_picture_facts.differences(answer, source, declared_outputs(source), verdict, chart,
                                                     message=message) if picture else [])
            # (2026-12-22) a number the door fitted to the picture, said once (while the shipped build still holds it)
            fit_said = door_picture_fit.said_line(picture_fit.get("fit"), source) if picture else ""
            if fit_said and fit_said not in said:
                said = f"{said} {fit_said}".strip()
            told = door_picture_facts.disclosure(pdiffs, said, source=source) if picture else ""
            if told and told not in said:
                trace["js"]["picture_said"] = True
                # (2026-12-22) a count or a value said with both figures (`door_picture_facts.mismatch_said`)
                if picture_reads.always_on() and any(d.get("kind") in ("count", "value") for d in pdiffs):
                    trace["js"]["picture_mismatch_said"] = True
                said = f"{said} {told}".strip()
            said = without_repeated_advice(said, door_self_verify.advice_line(verdict), turns)
            # ⭐⭐ (2026-12-23) at most one plain door line of that stage, and only one the member acts on (`door_reply_lines`)
            from api.services import door_reply_lines   # noqa: PLC0415
            said = door_reply_lines.composed(said, before_check, [
                ("check", checked), ("data", started), ("moved", moved), ("picture", told),
                ("blanks", door_table_blanks.said_with("", getattr(verdict, "record", None)))],
                REPLY_MAX_CHARS, verdict, trace["js"])
            # (2026-12-25) a share size from risk the trade results still leave out: said, never silence
            from api.services import door_trade_sizing   # noqa: PLC0415
            said = door_trade_sizing.with_said(said, source, trace["js"])
            # (2026-12-26) a trade the run sized larger than the account: said, unless the reply says it
            said = door_trade_sizing.with_over_said(said, getattr(verdict, "facts", None), source, trace["js"])
            # ⭐⭐ (2026-12-24, `door_threw`) a build that stops with an error is answered plainly: it does not run yet, and
            # no sentence describing its drawings stays
            plain = door_threw.said(verdict)
            if plain:
                trace["js"]["threw_said"] = True
                said, offer = plain, None
            # ⭐⭐ (2026-12-19, dev asks M030 / M012) no sentence twice in one reply, and no closing offer the member
            # already left behind on an earlier turn (`reply_says_once`; DOOR_REPLY_SAYS_ONCE=off: as written)
            said = reply_voice.offer_last(said, offer)
            from api.services import reply_says_once
            once = reply_says_once.once(said, message, turns)
            if once != said:
                trace["js"]["said_once"] = True
                said = once
            trace["js"]["chars"] = len(source)
            from api.services import door_crowded_marks   # noqa: PLC0415 -- (2026-12-23) shading on most bars: repaired or said
            door_crowded_marks.tag(trace["js"], verdict)
            facts = door_self_verify.public_facts(verdict)
            parts = picture_parts.parts_of(answer) if picture else []
            from api.services import door_deferred_parts   # noqa: PLC0415 -- (2026-12-22) a list entry the build has
            return door_deferred_parts.traced(output_budget.next_parts(
                {"ok": True, "disposition": "answer", "turn": "js", "reply": said,
                 **({"verified": facts} if facts else {}), **({"parts": parts} if parts else {}),
                 "script": {"name": name, "source": source, "data": declared_data(source), "round": rnd},
                 "envelope": {"contract": contract_id, "baseRevision": revision, "ops": [],
                              "disposition": "answer", "reply": said},
                 "answered_by": "assistant", "not_understood": [], "unavailable": [], **extra()},
                None if picture else answer, lambda reply, line: _sc.said_with_line(reply, line, REPLY_MAX_CHARS), message),
                trace["js"])

        def hold(answer: Any, reply: str, source: str) -> None:
            kept_build.hold(lambda: kept_build.restored(trace, "js", lambda: ship(answer, reply, source, held=True)), "js",
                            verified(source))

        logged: Dict[str, int] = {}                 # (2026-12-12) the trace keys already there, for the repair log
        shape_repaired = False                      # (2026-12-13, rank 8) has a shape failure had its repair?
        shape_extra = 0                             # the one call past `MAX_CALLS` a late shape failure may get
        review_extra = 0                            # (2026-12-31) ...and the one a reviewed build's repair may get
        while extra_state["attempts"] < MAX_CALLS + max(shape_extra, review_extra):
            if cancelled is not None and cancelled.is_set():
                return _refused("internal:timeout", **extra())
            if not cost_guard.may_member_spend(market_date):
                return ship(*fallback) if fallback is not None else _refused("cost:global", **extra())
            if dc.spend_for(user_id, market_date) >= cap_usd:
                return ship(*fallback) if fallback is not None else _refused("cost:user", **extra())
            extra_state["attempts"] += 1
            door_repair_log.note("js", extra_state["attempts"], messages, trace.get("js"), logged)
            # (2026-12-25) the stage a streamed turn says (`door_turn_events`): the first call writes, a later one repairs
            # (a question about the working build is answered, not written: no stage is said for its first call)
            if not run_facts or extra_state["attempts"] > 1:
                door_turn_events.stage(door_turn_events.WRITING if extra_state["attempts"] == 1 and not refused
                                       else door_turn_events.FIXING)
            from api.services import definition_conversation as _dcn
            request = {"system": system_blocks(_NAMED.get()), "tools": [TOOL], "messages": _dcn.priced_messages(messages)}
            try:
                call_started = time.monotonic()
                try:
                    msg, in_tokens, out_tokens = _call_model(messages)
                finally:
                    from api.services import definition_conversation as _dcn
                    _dcn.note_call_seconds(time.monotonic() - call_started)   # (diag 262168a) the turn's clock knows it
                last_call_s = time.monotonic() - call_started
                if getattr(msg, "stop_reason", None) == "max_tokens":
                    trace["js"]["cut_at_cap"] = True       # (2026-12-13) the answer ran past the call's output cap
                dc.note_model_answered()
                extra_state["last_call_s"] = last_call_s
            except Exception as exc:                   # noqa: BLE001 -- never raises out
                gate = dconv.TIMEOUT_GATE if dconv.cut_by_the_turn(exc) else dc.model_failure_gate(exc)
                logger.warning("[converse:js] model call failed: %s", type(exc).__name__)
                dc.charge_unreported(exc, user_id, market_date, dc.MODEL, dc.MAX_TOKENS, request)
                return ship(*fallback) if fallback is not None else _refused(
                    gate, dconv.REFUSALS[gate] if gate == dconv.TIMEOUT_GATE else None, **extra())
            usage = getattr(msg, "usage", None)
            cache_read = int(getattr(usage, "cache_read_input_tokens", 0) or 0)
            cache_write = int(getattr(usage, "cache_creation_input_tokens", 0) or 0)
            extra_state["tokens"]["input"] += in_tokens
            extra_state["tokens"]["output"] += out_tokens
            if not (in_tokens or out_tokens or cache_read or cache_write):
                spent = dc.charge_unreported(None, user_id, market_date, dc.MODEL, dc.MAX_TOKENS, request)
            else:
                from api.services import door_cache, door_call_shape
                spent = cost_guard.record(market_date, f"concierge:{user_id}",
                                      door_call_shape.answered_by(msg, dc.MODEL), in_tokens, out_tokens,
                                          cache_read_tokens=cache_read, cache_creation_tokens=cache_write,
                                          **door_cache.hour_priced(usage))
                dc._record_spend(user_id, market_date, spent)
            extra_state["cost"] += spent
            calls.append({"input_tokens": in_tokens, "output_tokens": out_tokens, "cache_read_tokens": cache_read,
                          "cache_creation_tokens": cache_write, "usd": round(spent, 6), "js": True})
            tool_use_id, answer = _tool_use(msg)
            if answer is None:
                from api.services import script_conversation as _scs
                answer = _scs.salvaged_answer(msg, "source")   # (diag 262168a) the text's own answer, before a re-ask
                if answer is not None:
                    trace["js"]["salvaged"] = True
            if offered and isinstance(answer, dict):   # (2027-01-01) a change of the program on screen, or one of its own?
                is_new, answer = door_maybe_edit.decided(answer)     # (a repair's answer may say the mark again)
                if maybe and not is_new:
                    prior = maybe
                    trace["js"]["edit"] = trace["js"]["maybe_edit"] = trace["could_be_new"] = True
                    trace.pop("carried_new", None)
                maybe = None
            reply = answer.get("reply") if isinstance(answer, dict) else None
            reply = reply_voice.fit(reply_voice.list_said(reply).strip(), REPLY_MAX_CHARS) if isinstance(reply, str) else ""   # never mid-word
            if isinstance(answer, dict) and answer.get("disposition") == "clarify":
                # ⭐⭐ (2026-12-13) a vague NEW ask: the one question, answered as the formula lane answers its own
                asked = clarify_answer(answer, reply, contract_id, revision, prior=prior, picture=picture)
                if asked is not None:
                    trace["js"]["asked"] = True
                    return {**asked, **extra()}
                if extra_state["attempts"] < MAX_CALLS:
                    messages = _with_repair(messages, tool_use_id, answer, CLARIFY_REPAIR)
                    continue
                return ship(*fallback) if fallback is not None else _refused(CLARIFY_GATE, None, **extra())
            # ⭐⭐ (2026-12-01, capability sweep S189 / S201 / S184 / S020) an answer that says UCT lacks a series it holds
            # gets its repair while a call is left: the series, by id, and the order to build with it
            claims = data_catalogue.false_claims(" ".join([reply] + _not_built_texts(answer)))
            if claims and extra_state["attempts"] < MAX_CALLS:
                trace["js"]["false_claim"] = claims[0]["ticker"]
                messages = _with_repair(messages, tool_use_id, answer,
                                        carried(answer, "[js:data] " + data_catalogue.repair_note(claims)))
                continue
            # ⭐⭐ (2026-12-10, capability registry) an answer that says something cannot be done that this lane draws, or
            # data UCT serves ("candles take at most four colours", "no new-lows count"), is flagged in the trace
            # (2026-12-12: only there; `definition_conversation.claimed_limits` says why it is no longer a repair)
            from api.services import capability_registry
            limits = capability_registry.false_limits(" ".join([reply] + _not_built_texts(answer)), "js")
            if limits:
                trace["js"]["false_limit"] = capability_registry.trace_entry(limits)
            # ⭐⭐ (2026-12-05, capability matrix sealed half) a read the member named by its catalogue name is the read
            # built, never another economic series in its place (`definition_conversation.named_read_substitute`): a
            # VALUE gate, hard. The repair while a call is left; on the last call the program is refused, never shipped
            swapped = (dconv.named_read_substitute(message, declared_data(answer.get("source") or ""))
                       if isinstance(answer, dict) and answer.get("disposition") == "script"
                       and isinstance(answer.get("source"), str) else None)
            if swapped:
                trace["js"]["named_read"] = swapped[0]["ticker"]
                if extra_state["attempts"] < MAX_CALLS:
                    messages = _with_repair(messages, tool_use_id, answer,
                                            f"[js:{NAMED_READ_GATE}] " + dconv.named_read_repair(*swapped))
                    continue
                door_repair_log.refused("js", NAMED_READ_GATE, trace["js"])
                return _refused(NAMED_READ_GATE, dconv.REFUSALS.get(NAMED_READ_GATE), **extra())
            # ⭐⭐ (2026-12-02 capability sweep, T011 / T050) a proprietary name's program says it is an approximation
            # ⭐⭐ (2026-12-06 exam class Q) an answer with NO usable tool call (prose, or a program cut at the output
            # limit that never parsed) is None here: read as a dict it raised, and a long rewrite ("now make it
            # weekly", "use the 4h") ended in an internal error instead of its repair (`shape_problem`, `cut_problem`)
            owned = (proprietary_problem(message, reply)
                     if isinstance(answer, dict) and answer.get("disposition") == "script" else None)
            if owned and extra_state["attempts"] < MAX_CALLS:
                trace["js"]["proprietary"] = True
                messages = _with_repair(messages, tool_use_id, answer, carried(answer, "[js:proprietary] " + owned))
                continue
            # ⭐⭐ (live verify 2026-12-02, T211) never a quarter's value from TTM reads; the last attempt fails soft
            quarter = ttm_quarter_problem(answer)
            if quarter and extra_state["attempts"] < MAX_CALLS:
                trace["js"]["ttm_quarter"] = True
                messages = _with_repair(messages, tool_use_id, answer,
                                        "[js:ttm-quarter] " + data_catalogue.ttm_quarter_repair(quarter))
                continue
            # ⭐⭐ (2026-12-02, hidden set H14) a member's own journal series is never a price (a UNIT gate: hard). The
            # repair while a call is left; on the last call the program is refused, never shipped
            as_price = own_units_problem(answer)
            if as_price:
                trace["js"]["own_data_not_a_price"] = True
                if extra_state["attempts"] < MAX_CALLS:
                    messages = _with_repair(messages, tool_use_id, answer,
                                            f"[js:{own_data_units.GATE}] " + own_data_units.repair(as_price, "js"))
                    continue
                said = (own_data_units.UNREAD_MEMBER if own_data_units.unreadable_only(as_price)   # (N3) not a count
                        else dconv.REFUSALS[own_data_units.GATE])
                return ship(*fallback) if fallback is not None else _refused(own_data_units.GATE, said, **extra())
            declined = isinstance(answer, dict) and answer.get("disposition") == "unsupported"
            # ⭐⭐ (frontier F077) a question about the program changes nothing: whatever source an `answer` holds is dropped
            answered = isinstance(answer, dict) and answer.get("disposition") == "answer"
            if yes_no_offer(answer, reply, message, prior, picture) and extra_state["attempts"] < MAX_CALLS:
                trace["js"]["yes_no_offer"] = True
                messages = _with_repair(messages, tool_use_id, answer, YES_NO_REPAIR)
                continue
            source = answer.get("source") if isinstance(answer, dict) and not declined and not answered else None
            if prior and isinstance(source, str) and colour_settings_kept_on():
                held = kept_colour_settings(prior.get("source"), source, message)
                if held != source:
                    trace["js"]["colours_kept"] = True
                    source = answer["source"] = held
            closed = panes_closed_up(source)
            if closed != source:
                trace["js"]["panes_closed_up"] = True
                source = answer["source"] = closed
            solid = solid_marks(source)
            if solid != source:
                trace["js"]["solid_marks"] = True
                source = answer["source"] = solid
            # (a new build whose request names no colour: one the member chose, now or earlier, is theirs)
            seen = guides_over_columns(source) if not prior and not reply_voice._NAMES_A_COLOUR.search(message or "") else source
            if seen != source:
                trace["js"]["guide_seen"] = True
                source = answer["source"] = seen
            # ⭐⭐ (2026-12-21, rig set m M032 / M024: "a small green triangle" kept the house teal) a green the member GAVE
            # to something, standing as the house teal, is written as the authority's green here, with no call
            greened = asked_colours.mended(source, message)
            if greened != source:
                trace["js"]["asked_green"] = True
                source = answer["source"] = greened
            listed = with_listed_reads(source)
            if listed != source:
                trace["js"]["listed_reads"] = True
                source = answer["source"] = listed
            problem = None if answered else shape_problem(source)
            if problem is None and not answered and shape_mend_on() and past_names_built(source):
                trace["js"]["mended_shape"] = True    # (2026-12-22) a built series name, read as the name it is
            if problem is None and not answered:   # ⭐⭐ (2026-12-08 maint1, 6) never a silent runtime failure
                problem = fund_financial_problem(source, chart) or timeframe_problem(source, chart)
            # (F025) an answer stopped at the output limit is a fragment whatever it holds: said so, for its repair
            from api.services import script_conversation as _scut
            from api.services import long_spec as _long   # (2026-12-22) a long spec's cut answer may leave parts for later
            cut = _long.cut_line(_scut.cut_problem(msg, "program"), message, prior, picture)
            if cut is not None:
                declined = answered = False
                problem = cut
            # ⭐⭐ (2026-12-14) a build that would ship for a few words that settle nothing: one second look, on purpose
            if (problem is None and not declined and not answered and not trace["js"].get("vague_new_build")
                    and extra_state["attempts"] < MAX_CALLS and vague_new_build(answer, message, prior, picture)):
                trace["js"]["vague_new_build"] = True
                messages = _with_repair(messages, tool_use_id, answer, VAGUE_REPAIR)
                continue
            # ⭐⭐ (2026-12-13, rank 4) a first build's one literal other symbol becomes a "Benchmark" setting, with no call,
            # kept only when the rewritten program passes the same check
            if problem is None and not answered and not declined and prior is None:
                hoisted = with_benchmark_setting(source)
                if hoisted != source and program_check(hoisted)[0] is None:
                    trace["js"]["benchmark_setting"] = True
                    source = answer["source"] = hoisted
            # ⭐⭐ (2026-12-23, writer shortfalls 9c) a colour setting's opacity cut off and rewritten in code is moved into a
            # colour setting, with no call, kept only when the run's look is the same (`door_alpha_mend`)
            if problem is None and not answered and not declined:
                from api.services import door_alpha_mend   # noqa: PLC0415 -- read where it is used
                alpha = door_alpha_mend.mended(source, (prior or {}).get("source") if prior else None)
                if alpha != source:
                    trace["js"]["alpha_mended"] = True
                    source = answer["source"] = alpha
            # (2027-01-01) a line read from a ticker setting is named by the ticker, never "Ticker 1" (`door_ticker_names`)
            if problem is None and not answered and not declined:
                from api.services import door_ticker_names   # noqa: PLC0415 -- read where it is used
                called = door_ticker_names.mended(source, (prior or {}).get("source") if prior else None)
                if called != source:
                    trace["js"]["ticker_names"] = True
                    source = answer["source"] = called
            # ⭐⭐ (frontier F025 / F118) the program is RUN (or compiled) before it is offered
            scale = None
            if problem is None and not answered:
                problem, scale = program_check(source)
                if isinstance(problem, str) and problem.startswith(NO_OUTPUT_PROBLEM):
                    mended = mend_no_output(source)
                    again = program_check(mended) if mended else (problem, scale)
                    if mended and again[0] is None:
                        trace["js"]["mended_no_output"] = True
                        source = answer["source"] = mended
                        problem, scale = again
                mended, again = mend_bar_colors(source, problem)
                if mended and again[0] is None:
                    trace["js"]["mended_bar_color"] = True
                    source = answer["source"] = mended
                    problem, scale = again
                # ⭐⭐ (2026-12-22) a first build that only draws reads its named numbers in the legend, with no call
                # (`door_legend_reading`); kept only when the program passes the same check with the declaration added
                if problem is None and prior is None and not declined:
                    from api.services import door_legend_reading as _legend
                    read = _legend.mend(source, message)
                    if read and program_check(read)[0] is None:
                        trace["js"][_legend.FLAG] = True
                        source = answer["source"] = read
                # (2027-01-01, stats_table-011) a value its reply says the legend shows is declared there, on any turn
                if problem is None and not declined:
                    from api.services import door_legend_reading as _legend
                    read = _legend.claimed(source, reply)
                    if read and program_check(read)[0] is None:
                        trace["js"][_legend.FLAG] = True
                        source = answer["source"] = read
                if blank_on_probe(problem, source):
                    # the chart's OWN bars decide (`verified`, below): blank there too, the program is sent back once and, if
                    # no better one comes, ships saying so; where that run cannot be made, the reply says it is untested
                    trace["js"]["blank_on_probe"] = True
                    problem = None
            # ⭐⭐ (review of #3762, H2) FAIL-SOFT: a repair that declines, breaks, or returns the member's program
            # unchanged never loses the valid changed program it was asked to trim: that one is shipped
            # ⭐⭐ (2026-12-10, DOOR_SPEC=check) A SPEC REPAIR IS KEPT ONLY WHEN IT PASSES THE CHECK AND RUNS
            # (`door_check.keeps_repair`); the original program ships otherwise, with no word about the check
            if spec_tried is not None and fallback is not None:
                from api.services import door_check
                if (declined or answered or problem is not None
                        or not door_check.keeps_repair("js", source, verified(source), spec_tried)):
                    trace["js"]["spec_repair"] = "original"
                    return ship(*fallback)
                trace["js"]["spec_repair"] = "kept"
                spec_tried = None
            if fallback is not None and (declined or answered or problem is not None
                                         or (prior is not None and _edit.unchanged(prior.get("source"), source))):
                trace["js"]["rewrite_fallback"] = True
                return ship(*fallback)
            # (2026-12-22) the kept-parts repair is kept only when the chart's own bars find nothing wrong with it
            if kept_tried and fallback is not None:
                kept_tried = False
                if verified(source).findings:
                    trace["js"]["kept_repair"] = "original"
                    return ship(*fallback)
                trace["js"]["kept_repair"] = "kept"
            # ⭐⭐ (2026-12-06, JS explain repaint) AN EXPLAIN THAT HANDS THE MEMBER'S PROGRAM BACK UNCHANGED IS AN EXPLAIN
            # TOO: the JavaScript writer answers "explain it, does it repaint?" with the same program and its reply, which
            # ships by the `unchanged` branch below, past the `answered`-only repaint check. Both are held to it.
            same = (not declined and problem is None and prior is not None
                    and _edit.unchanged(prior.get("source"), source))
            if (answered or same) and _edit.repaint_unanswered(message, reply):
                # ⭐⭐ (2026-12-06 exam class I) the repaint question is answered: one repair while a call is left
                if extra_state["attempts"] < MAX_CALLS and dconv.another_call_fits("js_repair"):
                    trace["js"]["repaint_repaired"] = True
                    messages = _with_repair(messages, tool_use_id, answer,
                                            _edit.REPAINT_REPAIR.replace("[script:explain]", "[js:explain]"))
                    continue
                reply = _edit.said_with_line(reply, _edit.REPAINT_UNANSWERED_LINE, REPLY_MAX_CHARS)
            # ⭐⭐ (2026-12-06, JS explain repaint) ...and the reply ships at THIS lane's limit (1,200), never Pine's 600:
            # an explain of about 700 characters was cut back to its last whole sentence, which was the repaint answer
            # the check above had just passed
            # (2027-01-01) "I haven't counted that, I can add it" over a figure the program can work out: added, once
            if ((answered or same) and prior and not trace["js"].get("figure_withheld") and door_run_reading.withheld(message, reply)
                    and extra_state["attempts"] < MAX_CALLS and dconv.another_call_fits("js_repair")):
                trace["js"]["figure_withheld"] = True
                messages = _with_repair(messages, tool_use_id, answer, door_run_reading.REPAIR)
                continue
            if answered:
                trace["js"]["answered"] = True
                from api.services import reply_says_once
                reply = reply_says_once.once(reply, message, turns)   # (2026-12-19, M030) the offer left behind
                return _edit.unchanged_answer(reply, contract=contract_id, revision=revision, extra=extra(),
                                              cap=REPLY_MAX_CHARS, prior=prior)
            if declined:
                trace["js"]["declined"] = True
                return _refused(DECLINED_GATE, reply or None, disposition="unsupported", **extra())
            # ⭐⭐ (2026-12-02) AN EDIT: the same program back is an answer; one that rewrote most of it is sent back ONCE
            if problem is None and prior and _edit.unchanged(prior.get("source"), source):
                trace["js"]["unchanged"] = True
                reply = already_there.without_change_claims(reply)   # (2026-12-21) nothing changed: no "now", no "I added"
                from api.services import reply_says_once
                reply = reply_says_once.once(reply, message, turns)   # (2026-12-19, M030) the offer left behind
                return _edit.unchanged_answer(reply, contract=contract_id, revision=revision, extra=extra(),
                                              cap=REPLY_MAX_CHARS, prior=prior)
            hint_fits = dconv.soft_repair_fits("js_repair")   # (2026-12-06 exam class A) a hint never runs a turn long
            if problem is None:                    # ⭐⭐ (2026-12-12) it built: no later call of the turn may lose it
                hold(answer, reply, source)
            if problem is None and prior and not rewrite_repaired and extra_state["attempts"] < MAX_CALLS and hint_fits:
                note = _edit.rewrite_note(prior.get("source"), source, "js")
                lost = [] if note else lost_in_edit(prior.get("source"), source, message)
                if lost:
                    note = lost_in_edit_note(lost)
                    trace["js"]["edit_lost"] = lost
                # ⭐⭐ (2026-12-15, failure map class 17) a name still saying the number the edit just changed
                stale = [] if note else stale_names(prior.get("source"), source)
                if stale:
                    note = stale_names_note(stale)
                    trace["js"]["stale_names"] = stale
                # (2026-12-24) a name still naming the fixed thing the edit made a setting (`door_literal_names`)
                from api.services import door_literal_names
                named = [] if note else door_literal_names.found(prior.get("source"), source, message, asked_before)
                if named:
                    note = door_literal_names.note(named)
                    trace["js"]["literal_names"] = [f["word"] for f in named]
                # ⭐⭐ (2026-12-21, rig grades "edit side effects") a kept part whose declared look or bounds moved with no
                # word of the member's asking for it is named in the same note (`edit_keeps_rest`); never after one of
                # UCT's own checks sent the program back, whose repair may be the change
                side = ([] if fallback is not None or verify_repaired else
                        edit_keeps_rest.unasked_changes(prior.get("source"), source, message, "js"))
                if side:
                    trace["js"]["edit_side_effects"] = side
                    note = edit_keeps_rest.with_changes(note, side, "js")
                if note:
                    rewrite_repaired = True
                    fallback = (answer, reply, source)
                    trace["js"]["rewrite_repaired"] = True
                    messages = _with_repair(messages, tool_use_id, answer, note)
                    continue
            # (2026-12-22, logic-misreads class 7) A RULE OVER EVERY EARLIER LINE THAT LEAVES OUT THE LINE THIS EDIT ADDED
            # (`door_edit_propagation`): ONE repair whenever a repair call fits the turn; this program is the fallback, and
            # a program that ships with the rule still short says so (`ship`)
            if problem is None and prior and (propagation_tried or fallback is None):
                unreached = door_edit_propagation.findings(prior.get("source"), source, message)
                if propagation_tried and not unreached and not trace["js"].get("edit_propagated"):
                    trace["js"]["edit_propagated"] = True
                if (unreached and not propagation_tried and extra_state["attempts"] < MAX_CALLS
                        and dconv.another_call_fits("js_repair")):
                    propagation_tried = True
                    fallback = (answer, reply, source)
                    trace["js"]["edit_unpropagated"] = [f["key"] for f in unreached]
                    messages = _with_repair(messages, tool_use_id, answer,
                                            carried(answer, door_edit_propagation.repair_note(unreached)))
                    continue
            # ⭐⭐ (2026-12-03 regression re-check, T042) a flag the program tests but never sets: a HINT, sent back once
            # while a call is left; the program as written is kept as the fallback (a repair that breaks or declines
            # ships it), and the last attempt ships whatever it holds
            flag = constant_flag_problem(source) if problem is None and fallback is None else None
            # (review of #3838, 3) only with room in the turn: never past the ceiling where the program would have shipped
            if flag and extra_state["attempts"] < MAX_CALLS and hint_fits:
                fallback = (answer, reply, source)
                trace["js"]["constant_flag"] = True
                messages = _with_repair(messages, tool_use_id, answer, carried(answer, f"[js:constant-flag] {flag}."))
                continue
            # ⭐⭐ (frontier F040) an empty reply is asked for once while a call is left; the program is the fallback
            if (problem is None and not reply and fallback is None and extra_state["attempts"] < MAX_CALLS
                    and dconv.another_call_fits("js_repair")):
                fallback = (answer, reply, source)
                trace["js"]["empty_reply"] = True
                messages = _with_repair(messages, tool_use_id, answer, EMPTY_REPLY_REPAIR)
                continue
            # ⭐⭐ (2026-12-21) any other colour the member GAVE to something that no colour in the program is: sent back
            # once while a call is left and the turn has room; this program is the fallback
            unmet = (asked_colours.missing(source, message)
                     if problem is None and fallback is None and extra_state["attempts"] < MAX_CALLS and hint_fits else [])
            if unmet:
                fallback = (answer, reply, source)
                trace["js"]["asked_colour"] = [word for _family, word, _part in unmet]
                messages = _with_repair(messages, tool_use_id, answer, carried(answer, asked_colours.repair_note(unmet, "js")))
                continue
            # ⭐⭐ (frontier F118) a price-pane output on another scale from price: a hint, once, while a call is left
            if (problem is None and scale and fallback is None and extra_state["attempts"] < MAX_CALLS
                    and hint_fits):
                fallback = (answer, reply, source)
                trace["js"]["scale"] = True
                messages = _with_repair(messages, tool_use_id, answer, carried(answer, f"[js:scale] {scale}."))
                continue
            if problem is None:
                # ⭐⭐ (2026-12-02, dev V144) a reply that claims a pane, a line or a level the program does not declare
                # is sent back while a call is left; the last attempt ships with the sentence cut (`ship`)
                unfaithful = reply_fidelity_problems(reply, source)
                if unfaithful and extra_state["attempts"] < MAX_CALLS:
                    # ⭐⭐ (2026-12-21, set m ask M024: 7 of 7 builds shipped with "its lengths are fixed in the code" had
                    # spent the turn's one repair here) the draft's self-check findings ride the same call
                    # (`door_repair_choice.with_self_check`): no further call, and none on a turn with no finding
                    drafted = verified(source)
                    # ⭐⭐ (2026-12-25) a clean draft whose only fault is its wording keeps its program: the sentences go
                    # to the reply check (`door_reply_wording`), and the rest of this step runs as for any clean draft
                    if door_reply_wording.to_check(drafted):
                        trace["js"][door_reply_wording.ROUTE] = True
                        wording_only[:] = [answer, unfaithful]
                        unfaithful = []
                    else:
                        trace["js"]["reply_fidelity"] = True
                if unfaithful and extra_state["attempts"] < MAX_CALLS:
                    wording = reply_fidelity_repair(unfaithful)
                    if drafted.findings:
                        trace["js"]["reply_fidelity_with_verify"] = list(door_repair_choice.codes_said(drafted.findings))
                        wording = door_repair_choice.with_self_check(
                            wording, door_threw.with_repair_hint(door_self_verify.repair_note(
                                drafted.facts, list(drafted.findings)), drafted.findings))
                    messages = _with_repair(messages, tool_use_id, answer, wording)
                    continue
                # ⭐⭐ (2026-12-07, self-verification) run on the chart's own bars: a finding gets ONE targeted repair
                # while a call is left and the turn has room (`soft_repair_fits`); this program is its fallback, and
                # otherwise it ships with the honest line (`ship`)
                verdict = verified(source)
                # ⭐⭐ (2026-12-14) the same refusal met only on the chart's own bars: mended, kept if the chart then runs it
                threw = door_self_verify.runtime_error_said(verdict.findings)
                mended = mend_bar_color(source, threw) if threw else None
                if mended:
                    again_v = verified(mended)
                    if not any(f.code == "runtime-error" for f in again_v.findings):
                        trace["js"]["mended_bar_color"] = True
                        source = answer["source"] = mended
                        verdict = again_v
                # ⭐⭐ (2026-12-22, rig P6034p / FV2: 16 of 33 failing picture builds had an assumed number the picture
                # fixes) the setting a picture difference is computed from is fitted to it, with no model call, once a
                # turn; the rewritten program is checked again and is what the rest of this step reads
                # (`door_picture_fit`; DOOR_PICTURE_FIT=off: as before)
                if picture and "tried" not in picture_fit:
                    picture_fit["tried"] = True
                    fit = door_picture_fit.fitted(answer, source, verdict, chart, message, verified, trace["js"],
                                                  declared_outputs(source), asked_before)
                    if fit:
                        picture_fit["fit"] = fit
                        source = answer["source"] = fit["source"]
                        verdict = fit["verdict"]
                # ⭐⭐ (2026-12-11, consistency study) an asked part the reply only OFFERS is a finding too
                found = (list(verdict.findings) + door_self_verify.offered_parts(reply, message)
                         + door_self_verify.missing_conditions(source, message, (door_self_verify.chart_of(chart) or (None, None))[1])
                         + ask_parts.missing(source, message, prior, picture)   # ⭐⭐ (2026-12-13, rank 6) a listed part dropped
                         + door_table_blanks.mostly_blank(verdict.record))         # ⭐⭐ (2026-12-21) a table that mostly reads n/a
                # (2026-12-21, triage next tier) one of the page's own averages, drawn again for a condition
                from api.services import door_lints_page   # noqa: PLC0415
                found += door_lints_page.findings(source, message, asked_before, prior, picture)
                # (2026-12-25, capability N189) a distribution cluster drawn from the market state, not its count
                from api.services import door_cluster_count   # noqa: PLC0415
                found += door_cluster_count.findings(source, message, asked_before, prior)
                # ⭐⭐ (2026-12-21, picture-P015 / -P011) a picture build whose run differs from what the picture prints
                # (a marker count, a line's value), on the member's own chart only: a finding for the same one repair
                if picture:
                    picture_read = door_picture_facts.carried(answer, picture_read)
                    differs = door_picture_facts.differences(answer, source, declared_outputs(source), verdict, chart,
                                                             message=message)
                    if differs:
                        trace["js"]["picture_differs"] = [f"{d['kind']}:{d['key']}" for d in differs]
                        found = found + door_picture_facts.findings(differs)
                # (2026-12-25, set x X079 / X036) a share size from risk that no trade is entered with (`door_trade_sizing`)
                from api.services import door_trade_sizing   # noqa: PLC0415
                found += door_trade_sizing.findings(source)
                # ⭐⭐ (2026-12-21, rig P5712 rep 2) a finding that leaves the build wrong at its core
                # (`door_self_verify.MUST_REPAIR`: a backtest that stops trading) is repaired whenever the call fits the
                # turn, not only inside the hint budget: its first call took 35 s and it shipped with the finding said
                must = ((door_self_verify.must_repair(found) or door_table_blanks.whenever_fits(found))   # (2026-12-22)
                        and dconv.another_call_fits("js_repair"))
                # ⭐⭐ (2026-12-22, rig P6034p: each unrepaired picture finding had a first call of 19.8-25.9 s) a
                # picture finding too, by the turn's ceiling; the repair's own bound is what is left of the turn
                # (`dconv.bounded_client`)
                late = (not must and not hint_fits and door_picture_facts.whenever_fits(found)
                        and dconv.another_call_fits("js_repair"))
                must = must or late
                # ⭐⭐ (2026-12-23) drawings off the first view by a cause the program's own code names (removed on a
                # break, a level latched at the start of history): `door_in_view_repair`
                in_view = door_in_view_repair.findings(verdict.facts, source, message, asked_before)
                # ⭐⭐ (2026-12-24, `door_threw`) a build that stops with an error shows nothing: repaired whenever it fits
                threw_must = (not must and not hint_fits and door_threw.must_repair(found)
                              and dconv.another_call_fits("js_repair"))
                must = must or threw_must
                if (found and not verify_repaired and fallback is None
                        and extra_state["attempts"] < MAX_CALLS and (hint_fits or must)):
                    verify_repaired = True
                    fallback = (answer, reply, source)
                    trace["js"]["verify_repaired"] = [f.code for f in found]
                    if must and not hint_fits:
                        trace["js"]["verify_must_repair"] = True
                    if late:
                        trace["js"]["picture_repair_late"] = True
                    if any(f.code in (door_trade_sizing.CODE, door_trade_sizing.SCALE_CODE) for f in found):
                        trace["js"]["sizing_repaired"] = True
                    if threw_must:
                        trace["js"]["threw_repair"] = True
                    note = door_threw.with_repair_hint(door_self_verify.repair_note(verdict.facts, found), found)
                    also = door_in_view_repair.repair_note(verdict.facts, in_view)
                    if also:                           # the same one call says both
                        trace["js"]["in_view_repaired"] = [f["code"] for f in in_view]
                        note = f"{note} {also}"
                    # (2026-12-24) its only lines one-bar stubs: the same one call says it too (`door_short_line`)
                    from api.services import door_short_line   # noqa: PLC0415
                    note = door_short_line.also_note(note, verdict.facts, message, asked_before, trace["js"])
                    messages = _with_repair(messages, tool_use_id, answer,        # keeps the fit
                                            door_picture_fit.with_note(note, picture_fit.get("fit")))
                    continue
                # ⭐⭐ (2026-12-21, rig grades "found, and shipped unrepaired") an output that shows nothing on the whole
                # history (`door_self_verify.SHOWS_NOTHING_CODES`) is repaired whenever a repair call fits the turn, not
                # only inside the hint budget; this program is the fallback, and its note is said only then
                from api.services import door_selfcheck_slots   # noqa: PLC0415 -- one guard, read where it is used
                if (not hint_fits and not verify_repaired and fallback is None and extra_state["attempts"] < MAX_CALLS
                        and (door_self_verify.shows_nothing(verdict.findings)
                             # (2026-12-21) ...and drawings that never appear, unless they wait on the member's own
                             # settings (`door_selfcheck_slots`: a planner whose slots start empty)
                             or door_selfcheck_slots.draws_nothing(verdict.findings, source))
                        and dconv.another_call_fits("js_repair")):
                    verify_repaired = True
                    fallback = (answer, reply, source)
                    trace["js"]["verify_repaired"] = [f.code for f in found]
                    trace["js"]["verify_silence_repair"] = True
                    messages = _with_repair(messages, tool_use_id, answer,
                                            door_self_verify.repair_note(verdict.facts, found))
                    continue
                # ⭐⭐ (2026-12-24) every line it leaves is a one-bar stub at the right edge (`door_short_line`): ONE repair
                # naming each by its price while a call fits the turn; this program is the fallback. Drawings off the
                # first view come first (the next step)
                from api.services import door_short_line   # noqa: PLC0415
                short = None if in_view else door_short_line.finding(verdict.facts, message, asked_before)
                if (short and not verify_repaired and fallback is None and extra_state["attempts"] < MAX_CALLS
                        and dconv.another_call_fits("js_repair")):
                    verify_repaired = True
                    fallback = (answer, reply, source)
                    trace["js"][door_short_line.REPAIRED] = True
                    messages = _with_repair(messages, tool_use_id, answer, door_short_line.repair_note(short))
                    continue
                # ⭐⭐ (2026-12-23, rig drives of #5987: the sentence fired and the chart was still empty) ONE repair for
                # drawings off the first view by a cause the program's code names, whenever a call fits the turn; this
                # program is the fallback, and if the repair does not move them the build ships with the sentence
                if (in_view and not verify_repaired and fallback is None and extra_state["attempts"] < MAX_CALLS
                        and dconv.another_call_fits("js_repair")):
                    note = door_in_view_repair.repair_note(verdict.facts, in_view)
                    if note:
                        verify_repaired = True
                        fallback = (answer, reply, source)
                        trace["js"]["in_view_repaired"] = [f["code"] for f in in_view]
                        messages = _with_repair(messages, tool_use_id, answer, note)
                        continue
                # ⭐⭐ (2026-12-24) a drawing made only on the newest bar that the newest bar never reaches (an after-hours
                # bar the program returns on first): ONE repair while a call fits; else it ships with its sentence
                last_bar = door_last_bar_drawing.repair_note(verdict.facts)
                if (last_bar and not verify_repaired and fallback is None and extra_state["attempts"] < MAX_CALLS
                        and dconv.another_call_fits("js_repair")):
                    verify_repaired = True
                    fallback = (answer, reply, source)
                    trace["js"]["last_bar_repaired"] = True
                    messages = _with_repair(messages, tool_use_id, answer, last_bar)
                    continue
                # ⭐⭐ (2026-12-22, rig grades "follow-up rewrite changed untouched logic") AN ADD-OR-SHOW FOLLOW-UP THAT
                # MOVED A PART THAT WAS THERE (`door_followup_kept`): ONE repair naming the part and what it gave before,
                # while a call is left and the turn has room; this program is the fallback, and it says so if it ships
                moved = door_followup_kept.findings(verdict) if prior else []
                if moved:
                    trace["js"]["kept_unasked"] = [f"{p.get('status')}:{p.get('label')}" for p in moved][:6]
                if (moved and not verify_repaired and not rewrite_repaired and fallback is None
                        and extra_state["attempts"] < MAX_CALLS and hint_fits):
                    verify_repaired = kept_tried = True
                    fallback = (answer, reply, source)
                    messages = _with_repair(messages, tool_use_id, answer, door_followup_kept.repair_note(moved))
                    continue
                # ⭐⭐ (2026-12-10, DOOR_SPEC=check) a clean run, judged against the turn's spec: ONE repair for its
                # CONFIDENT findings (`door_check.spec_findings`), told to the model only; this program is the fallback
                if (not verdict.findings and not verify_repaired and fallback is None
                        and extra_state["attempts"] < MAX_CALLS and hint_fits):
                    from api.services import door_check
                    found = door_check.spec_findings("js", source, None, door_check.record_of(verdict))
                    if found:
                        verify_repaired = True
                        fallback = (answer, reply, source)
                        spec_tried = verdict
                        trace["js"]["spec_repair"] = "tried"
                        messages = _with_repair(messages, tool_use_id, answer, door_check.repair_note(found))
                        continue
                # (2026-12-23) a repair of an unasked shade that no longer shows its state on the bars of its runs is not
                # shipped: the draft is, with its line said (`door_crowded_marks.keep_draft`)
                from api.services import door_crowded_marks   # noqa: PLC0415
                if (verify_repaired and fallback is not None
                        and door_crowded_marks.keep_draft(verified(fallback[2]), verdict)):
                    trace["js"]["crowded_marks_lost"] = True
                    return ship(*fallback)
                # ⭐⭐ (2026-12-21, rig P5744n rep 2, ask N041: a draft that marked every day over the member's own level
                # was sent back and came back as a crossing that never fired, which shipped) A SELF-CHECK REPAIR THAT
                # COMES BACK WORSE BY THE CHECK'S OWN FINDINGS IS NOT SHIPPED: the draft is, with its own honest line
                if (verify_repaired and fallback is not None and door_repair_choice.repair_is_worse(
                        verified(fallback[2]).findings, verdict.findings)):
                    trace["js"]["verify_repair_worse"] = list(door_repair_choice.codes_said(verdict.findings))
                    return ship(*fallback)
                # (2026-12-31) the repair a review started, over a build the self-check had nothing against
                if (reviewed and trace["js"].get(door_review.REPAIRED) and fallback is not None
                        and fallback[0] is reviewed[0] and door_review.repair_broke(verified(fallback[2]), verdict)):
                    trace["js"][door_review.WORSE] = True
                    return ship(*fallback)
                # ⭐⭐ (2026-12-24, `door_threw`) a repair that stops with an error never ships over a draft that ran
                if fallback is not None and door_threw.keeps_draft(verified(fallback[2]), verdict):
                    trace["js"]["threw_kept_draft"] = True
                    return ship(*fallback)
                # ⭐⭐ (2026-12-25, drive P6414x: 3 of 3 repairs deleted the member's asked table rows) A REPAIR THAT TOOK
                # OUT A ROW, AN OUTPUT, A KIND OF DRAWING OR THE ALERT THE DRAFT HAD is not shipped: the draft is, with its
                # honest line; a draft that shows nothing or does not run is no answer, so the repair ships and says
                # what it leaves out (`door_repair_keeps`)
                from api.services import door_repair_keeps   # noqa: PLC0415
                if verify_repaired and fallback is not None:
                    drafted_v = verified(fallback[2])
                    gone = door_repair_keeps.check(fallback[2], source, drafted_v, door_repair_keeps.last_note(messages))
                    if gone:
                        trace["js"][door_repair_keeps.TRACE] = [f"{p['kind']}:{p['label']}" for p in gone][:6]
                        if door_repair_keeps.draft_ships(drafted_v.findings):
                            trace["js"][door_repair_keeps.KEPT_DRAFT] = True
                            return ship(*fallback)
                        line = door_repair_keeps.said_line(gone)
                        if line:
                            trace["js"][door_repair_keeps.LOSS_SAID] = True
                            reply = f"{reply} {line}".strip() if isinstance(reply, str) else line
                # ⭐⭐ (2026-12-31) THE REVIEW (`door_review`, DOOR_REVIEW): a model that did not write this program reads it
                # and its values on the chart's bars against the member's words, once a turn. A fault of the build it is
                # sure of gets ONE repair, past `MAX_CALLS` when the turn has room; this program is the fallback, held to
                # the same rules as any repair above. A fault of the words goes to the reply check (`ship`)
                if not reviewed and door_review.mode() != "off" and not picture:
                    door_turn_events.stage(door_turn_events.TESTING)
                    # the reply check runs beside it, unless it must wait for a doubted sentence
                    beside = None
                    if reply and not (wording_only and wording_only[0] is answer):
                        beside = door_review.Beside(lambda own_calls, own_trace, _s=source, _r=reply: script_reply.checked_reply(
                            message, _s, _r, "js", prior_code=(prior or {}).get("source"),
                            notes=door_run_reading.notes(message, verdict),
                            last_call_s=extra_state["last_call_s"], user_id=user_id, market_date=market_date,
                            cap_usd=cap_usd, calls=own_calls, trace=own_trace, cap_chars=REPLY_MAX_CHARS))
                    read = door_review.review(message, source, reply, verdict, turns=turns, chart=chart,
                                              prior_source=(prior or {}).get("source"), user_id=user_id,
                                              market_date=market_date, cap_usd=cap_usd, calls=calls, trace=trace["js"])
                    extra_state["cost"] += read["usd"]
                    extra_state["tokens"]["input"] += read["input"]
                    extra_state["tokens"]["output"] += read["output"]
                    acts = door_review.mode() == "on"
                    reviewed[:] = [answer, read["faults"] if acts else [], beside]
                    wrong = door_review.of_build(read["faults"]) if acts else []
                    if wrong and dconv.another_call_fits("js_repair"):
                        verify_repaired = True
                        review_extra = max(0, extra_state["attempts"] + 1 - MAX_CALLS)
                        fallback = (answer, reply, source)
                        trace["js"][door_review.REPAIRED] = True
                        messages = _with_repair(messages, tool_use_id, answer, door_review.repair_note(wrong))
                        continue
                return ship(answer, reply, source)
            trace["js"]["shape"] = problem
            door_repair_log.came_back("js", answer, problem, TOOL["input_schema"])
            if not dconv.refused_repair_fits("js_repair") and not (fallback is None and dconv.last_repair_fits()):
                # ⭐⭐ (2026-12-07 diag 262168a) no second near-bound call: the shape repair would not fit the turn
                trace["js"]["no_room_for_repair"] = True
                break
            if extra_state["attempts"] >= MAX_CALLS:
                # ⭐⭐ (2026-12-13, path-69-to-99 rank 8) A SHAPE FAILURE ON THE LAST CALL, after a repair of something else,
                # had no repair: the member read "try rephrasing". It gets ONE more call when nothing is in hand and the
                # repair ends inside the member's budget (`shape_extra_fits`); otherwise the turn ends as before.
                if shape_repaired or shape_extra or fallback is not None or not shape_extra_fits():
                    break
                shape_extra = 1
                trace["js"]["shape_extra"] = True
            shape_repaired = True
            messages = _with_repair(messages, tool_use_id, answer, f"[js:shape] {problem}.")
        if fallback is not None:
            return ship(*fallback)
        door_repair_log.refused("js", SHAPE_GATE, trace["js"])
        if trace["js"].get("cut_at_cap"):
            # ⭐⭐ (2026-12-13, picture-008 / picture-019) an answer cut at the output cap is a build too big for one answer,
            # said so with what to do next, never "try rephrasing"
            return _refused(SHAPE_GATE, TOO_BIG_REPLY, **extra())
        # (2026-12-22) a build left unwritten because the chart is a fund's says that, never "did not return a program"
        return _refused(SHAPE_GATE, door_reply_facts.fund_refusal(trace["js"].get("shape"), chart)
                        or "the assistant did not return a program the sandbox can run", **extra())
    except Exception:                                   # noqa: BLE001 -- NEVER raises out
        logger.exception("[converse:js] turn failed: %s", dc.crash_site())
        return _refused("internal:error", **extra())
