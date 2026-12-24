# -*- coding: utf-8 -*-
"""THE ASSISTANT WRITES PINE: its instructions, built from the engine's own reference (2026-11-18).

Create Indicator's assistant wrote a FORMULA and nothing else. A table, a drawn line, a label with
text, a list of levels: out of reach however a member worded it, while the engine ran every one of
them for a member who PASTED a script. So the assistant is to write Pine, and this module is what
it writes from.

⛔ THE DOCUMENT LISTS ONLY WHAT THE ENGINE SERVES TODAY. Every name in it comes from
``app/src/components/chart/supportLoop/assistantPineReference.json``, which is GENERATED from the
engine's own tables and from running each output call, each pitfall and each worked example
through the member's own paste path (``assistantPineReference.test.js`` regenerates it and fails
when the committed bytes differ). Nothing here adds a Pine name of its own: the hand-written parts
are the contract, the words for each admitted language feature, and one sentence per pitfall, and
a pitfall's sentence is printed only while the reference says the engine still does not draw it.

⛔ THE ENGINE JUDGES, NEVER THE MODEL. A script the assistant writes goes through the same door a
pasted script goes through, and the member is shown that door's verdict. ``script_problem`` below
is only the server's first look (size, shape, capabilities the runtime lane admits); it never
replaces the browser engine's check.

Pure: no network, no model call. Fail closed: an unreadable reference is no document at all
(``available()`` is False), and a caller that cannot build the document makes no script turn.
"""
from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from api.services import indicator_support
from api.services import pine_capabilities
from api.services import reply_voice

REFERENCE_PATH = indicator_support.ALLOWLIST_PATH.parent / "assistantPineReference.json"

#: The verdict states that mean "runs for a member with nothing withheld" (the generator's own
#: `RUNS_STATES`; held equal by `tests/test_pine_authoring.py`).
RUNS_STATES = ("runs", "runs-with-notes")

#: The longest script the assistant may write (characters). Far under the runtime document's own
#: cap (`runtime_definitions.RUNTIME_MAX_DEFINITION_BYTES`), which a test holds this below.
SCRIPT_MAX_CHARS = 24_000
#: ⭐⭐ (2026-12-04, frontier F066) WHERE A DRAWING SITS. A Renko script placed each brick at `bar_index + slot` with `slot`
#: growing over the whole history: the bricks drifted right of the bars that formed them, past the 500-bar future limit
#: (the engine stops a script there, as TradingView does: `objectRuntime.FUTURE_BAR_LIMIT`).
DRAWING_X_RULE = (
    "a drawing's x (xloc.bar_index) is the bar that formed it, `bar_index` or an earlier bar, and never more than 500 "
    "bars past the bar being computed (the script stops there). Never `bar_index + a counter` that keeps growing over "
    "the history: drawings laid out in a row drift right of their bars and stop the script. Bricks or boxes laid out "
    "from the chart's closes (Renko, point and figure) sit at the bar each one formed on (several formed on one bar "
    "share that bar's x: a bar coordinate is a whole number, and a fraction is dropped), and the reply says they are an "
    "approximation built from closes, not the chart's own bar type")
NAME_MAX_CHARS = 60
REPLY_MAX_CHARS = 600
#: ⭐⭐ (2026-12-10, house gallery rsi-divergence) WHAT THE MEMBER READS: the assistant's words (at most `REPLY_MAX_CHARS`,
#: the tool schema's limit) and UCT's own lines after them (the unchecked line, the pivot, step-cap, not-built and
#: verified lines). Capped at the assistant's limit, each UCT line cut the assistant's sentence mid-way ("but the...")
#: and pushed the line before it out. The JavaScript lane's reply limit is the same number
#: (`script_js_conversation.REPLY_MAX_CHARS`). Derived from the door lines' own allowance (`reply_voice`), never restated.
SAID_MAX_CHARS = REPLY_MAX_CHARS + reply_voice.DOOR_LINES_ALLOWANCE

#: ⭐ WHAT EACH ADMITTED CAPABILITY IS, IN THE WORDS THE ASSISTANT READS. Keyed by the runtime lane's
#: capability id. A capability with no entry here is NOT written into the document (a new id is
#: silent until someone words it), and an entry whose id is not admitted is never printed: the
#: admitted list decides, this only words it. `tests/test_pine_authoring.py` holds both.
CAPABILITY_WORDS: Dict[str, str] = {
    "core": "series expressions, built-in calls and plots",
    "reassign": "reassignment with `:=`",
    "compound-assign": "compound assignment (`+=`, `-=`, `*=`, `/=`)",
    "ternary": "the conditional `a ? b : c`",
    "if-block": "`if` / `else if` / `else` blocks",
    "switch": "`switch`",
    "for": "`for i = a to b` loops",
    "for-in": "`for x in array` loops",
    "while": "`while` loops",
    "var": "`var` declarations (a value kept from bar to bar)",
    "history-expr": "history references on any expression (`x[1]`, `(a + b)[n]`)",
    "fn-single": "your own one-line functions (`f(x) => x * 2`)",
    "fn-multi": "your own multi-line functions",
    "tuple-destructure": "tuple returns (`[a, b] = f()`)",
    "typed-array": "typed array declarations (`float[] xs`, `array<float>`)",
    "collections:array": "arrays (`array.*`)",
    # (engine 133) the readings and the stops are `docs/pine/evidence/2026-12-22-matrix-grids` and `runtime/matrices.js`'s
    # header; the names are the generated reference's `matrices`, printed under MATRICES
    "collections:matrix": (
        "matrices (`matrix.new<float>(rows, columns, value)`, the functions listed under MATRICES, `for row in m`). The "
        "script stops by name, rather than guess, on: an index, count or range outside the matrix (or one that is `na`, "
        "negative or fractional); an `na` cell in arithmetic (`min`, `max`, `avg`, `median`, `det` and `sum` take one, "
        "and `get`, `set`, `copy`, `transpose` and the other functions that only move cells keep it); sizes that do not "
        "fit, or a matrix that is not square where one must be; `inv` of a nearly singular matrix, `pinv` with dependent "
        "rows or columns, `pow` below 1; `eigenvalues` / `eigenvectors` of a matrix that is not symmetric, and "
        "`eigenvectors` past 2x2; `sort` with equal keys on different rows; a matrix of a type other than float, int, "
        "bool or string made without a value. Maps (`map.*`) are not offered to you yet: keep keys and values in two "
        "arrays"),
    "method-call": "method-call syntax on built-in types (`xs.push(v)`)",
    "method-def": "your own methods (`method add(Stack self, float x) => ...`, called as `s.add(x)`)",
    "udt": "your own types (`type Point` with fields, `Point.new(...)`)",
    "generics": "generic type arguments (`array<line>`)",
    "max_bars_back": "`max_bars_back`",
    "realtime-state": "`barstate.*` reads (a value read on the newest bar can move until that bar closes)",
    "obj:line": "lines (`line.*`)",
    "obj:label": "labels (`label.*`)",
    "obj:box": "boxes (`box.*`)",
    "obj:table": "tables (`table.*`)",
    "obj:delete": "deleting a drawing (`line.delete`, `label.delete`, `box.delete`)",
    "obj:getter": "reading a drawing back (`line.get_y1`, `label.get_text`)",
    "obj:collection": "the list of drawings of a kind (`line.all`, `label.all`)",
}

#: ⭐⭐ e96 (2026-11-23) — CAPABILITIES WORDED BY THE ENGINE'S OWN GATE, never typed here. The generated
#: reference carries them (`capabilityWords`, from `assistantPineReference.js::GATE_WORDS`, which copies the
#: gate's own sentence, `engine/blockRuns.js::BLOCK_RUNS_ADMITS`). ⚰️ `conditional-ta` was typed here as "a
#: `ta.sma` / `ta.ema` call inside an `if` block at the top level of the script", and the engine refuses that
#: (`pine:block`) whenever the `if` skips a bar and runs again, as an `if` on a price condition does: the
#: assistant was taught a script the engine refuses. A gate-worded id the reference does not word is NOT worded
#: (fail closed: `tests/test_pine_authoring.py` then reds on an admitted capability nobody worded).
GATE_WORDED = ("conditional-ta",)


def capability_words(ref: Optional[Mapping[str, Any]] = None) -> Dict[str, str]:
    """Every capability's words for the assistant: the typed ones (`CAPABILITY_WORDS`) and the gate-worded ones,
    read from the generated reference (`GATE_WORDED`)."""
    ref = reference() if ref is None else ref
    gate = (ref or {}).get("capabilityWords") or {}
    words = dict(CAPABILITY_WORDS)
    for cap in GATE_WORDED:
        said = gate.get(cap) if isinstance(gate, Mapping) else None
        if isinstance(said, str) and said.strip():
            words[cap] = said
    return words


#: ⭐ ADMITTED BY THE ENGINE AND DELIBERATELY NOT OFFERED TO THE ASSISTANT, each with its reason. The
#: assistant writes INDICATORS: the rule that every admitted capability is worded has these named
#: exceptions and no silent ones (`tests/test_pine_authoring.py`).
NOT_FOR_THE_ASSISTANT: Dict[str, str] = {
    "strategy-decl": "the assistant writes indicators; a strategy is a different document with its own gates",
    "obj:linefill": ("admitted for a member's own pasted script on the runtime lane (PARITY UNIT LF); the assistant's "
                     "drawing vocabulary does not teach line fills yet, so it never writes one"),
    # (engine 145) offered with the first script the assistant wrote with it on the live site, as matrices were
    "calc-bars": ("admitted for a member's own pasted script on the runtime lane; the assistant has no reason to leave "
                  "bars of a member's chart out"),
    "collections:map": ("admitted for a member's own pasted script on the runtime lane; the assistant is offered maps with "
                        "the first recorded value case"),
    "enum": ("admitted for a member's own pasted script on the runtime lane; the assistant writes a text setting with "
             "`options` instead, which says the same thing"),
    "obj:polyline": ("admitted for a member's own pasted script on the runtime lane; the assistant is offered polylines "
                     "with the first recorded value case"),
    "varip": ("admitted for closed-bar history only: a script that uses it is refused while the chart's newest bar is "
              "forming, so the assistant never writes one"),
    # admit:request-other (2026-11-19): admitted for CLOSED-BAR HISTORY only (G6), so a script that reads another
    # timeframe or symbol is refused by name on every chart whose newest bar is forming, all session long
    "request-other": ("admitted for closed-bar history only: a script that requests another timeframe or symbol is "
                      "refused while the chart's newest bar is forming, so it is not offered until a forming bar is graded"),
    # coverage item 4c (coordinator ruling 2026-12-06): admitted as UCT data, history-only; the assistant is handed
    # `request.financial` through its own staged reads (`FINANCIAL_READS`), never through the capability words
    "request-financial": ("admitted as UCT data (company filings) for closed-bar history only; the assistant is handed "
                          "`request.financial` by its own staged rule, never as a capability"),
    "request-events": ("admitted as UCT data (earnings, dividends, splits) for closed-bar history only; the assistant is "
                       "handed the event reads by their own staged rule, never as a capability"),
}

#: ⭐ AND ONE OPEN FAMILY, named once, never one entry per id: `library:Author/Library/N` (U15, the libraries
#: chain), one capability per published library version a member's script imports
#: (`pine_capabilities.is_library_capability`, the detector's own reader). The assistant writes one
#: self-contained indicator and never an `import` line, so no admitted library version is offered to it.
NOT_FOR_THE_ASSISTANT_LIBRARIES = ("an admitted library version serves a member's own pasted script that imports "
                                   "it; the assistant writes one self-contained indicator and never an `import` line")


def not_offered(cap: str) -> bool:
    """Admitted by the engine and deliberately not offered to the assistant: a named id, or a library version."""
    return cap in NOT_FOR_THE_ASSISTANT or pine_capabilities.is_library_capability(cap)


# ⭐ A READ OF ANOTHER SYMBOL OR TIMEFRAME THE MEMBER DID NOT ASK FOR (found by the value cases, 2026-11-22).
# `request-other` is not offered to the assistant (above), and the assistant wrote it anyway, from what it knows
# of Pine: "yesterday's high" on a DAILY chart came back as `request.security(syminfo.tickerid, "D", high[1])`,
# a read the chart's own `high[1]` already is. Such a script is admitted for finished bars only, so it carries a
# limit the member never asked to take on.
# The rule, decided by READING THE SCRIPT'S OWN REQUESTS against the member's words and the chart (never by the
# assistant): a request for a TICKER the member named, or for a TIMEFRAME the member's words name, was ASKED for
# and is kept; a request for a ticker nobody named, or for the chart's own symbol on the chart's own timeframe,
# was NOT asked for and gets one repair; anything this cannot read for certain is UNSURE and is KEPT (a silent
# rewrite that changes what the script means is worse than a limit the window already tells the member about).
OTHER_READ_ASKED, OTHER_READ_NOT_ASKED, OTHER_READ_UNSURE = "asked", "not asked", "unsure"
_REQUEST_CALL = re.compile(r"\brequest\.security(?:_lower_tf)?\s*\(")
_CHART_SYMBOLS = ("syminfo.tickerid", "syminfo.ticker")
_CHART_TIMEFRAMES = ("timeframe.period", '""', "''")
#: the member's words for a timeframe, by the code a request names it with
_TIMEFRAME_WORDS: Dict[str, "re.Pattern[str]"] = {
    "W": re.compile(r"\bweek(?:ly|s|'s)?\b", re.I),
    "M": re.compile(r"\bmonth(?:ly|s|'s)?\b", re.I),
    "D": re.compile(r"\b(?:daily|days?|day's|yesterday(?:'s)?|session(?:'s)?)\b", re.I),
    "intraday": re.compile(r"\b(?:minutes?|hours?|hourly|intraday)\b", re.I),
}
_ANY_TIMEFRAME_WORD = re.compile(r"\btime ?frames?\b", re.I)
OTHER_READ_REPAIR_LINE = (
    "[script:not-asked] This script reads {what} with `request.security`, and the member did not ask for another "
    "symbol or timeframe. A script that requests one is drawn on finished bars only, a limit this request does not "
    "need. Return the WHOLE script without `request.security`: read the chart's own bars (`high[1]` is the bar "
    "before this one; on the member's chart that is the prior {bar}). Change nothing else about what it computes.")


def _code_only(script: str) -> str:
    """The script without its comments (a `//` inside a string literal is kept)."""
    out = []
    for line in script.splitlines():
        quote, cut = None, len(line)
        for i, ch in enumerate(line):
            if quote:
                if ch == quote and line[i - 1] != "\\":
                    quote = None
            elif ch in "\"'":
                quote = ch
            elif ch == "/" and line[i:i + 2] == "//":
                cut = i
                break
        out.append(line[:cut])
    return "\n".join(out)


def _strings_blanked(code: str) -> str:
    """The code with the INSIDE of every string literal blanked, the same length: a call named in a string
    (`"request.security(x, y, z) is not used"`) is prose, and prose is never matched."""
    out, quote = [], None
    for i, ch in enumerate(code):
        if quote:
            if ch == quote and code[i - 1] != "\\":
                quote = None
                out.append(ch)
            else:
                out.append("\n" if ch == "\n" else " ")
        else:
            if ch in "\"'":
                quote = ch
            out.append(ch)
    return "".join(out)


def _first_two_args(code: str, start: int) -> Optional[Tuple[str, str]]:
    """The first two arguments of the call whose `(` ends at `start`, split at the top level, or None."""
    depth, quote, args, cur = 1, None, [], []
    for i in range(start, len(code)):
        ch = code[i]
        if quote:
            cur.append(ch)
            if ch == quote and code[i - 1] != "\\":
                quote = None
            continue
        if ch in "\"'":
            quote = ch
        elif ch in "([":
            depth += 1
        elif ch in ")]":
            depth -= 1
            if depth == 0:
                args.append("".join(cur).strip())
                break
        elif ch == "," and depth == 1:
            args.append("".join(cur).strip())
            cur = []
            if len(args) == 2:
                break
            continue
        cur.append(ch)
    return (args[0], args[1]) if len(args) >= 2 else None


def _literal(text: str) -> Optional[str]:
    text = text.strip()
    return text[1:-1] if len(text) >= 2 and text[0] in "\"'" and text[-1] == text[0] else None


#: a `barmerge.*` constant or a bool literal (a request's `gaps` / `lookahead`), as written
_CONSTANT = re.compile(r"barmerge\.\w+|true|false")


def _resolved(arg: str, code: str) -> Optional[str]:
    """What a request's argument IS: a chart name as written, a literal's text, or what a plain name was given
    (`sym = input.symbol("SPY", ...)`, `tf = "W"`). None when this cannot say for certain."""
    arg = arg.strip()
    if arg in _CHART_SYMBOLS or arg in _CHART_TIMEFRAMES or _CONSTANT.fullmatch(arg):
        return arg
    lit = _literal(arg)
    if lit is not None:
        return lit
    if not re.fullmatch(r"[A-Za-z_]\w*", arg):
        return None
    given = re.findall(rf"(?m)^[ \t]*(?:var[ \t]+)?(?:[A-Za-z_][\w.<>]*[ \t]+)?{re.escape(arg)}[ \t]*:?=[ \t]*(.+)$", code)
    if len(given) != 1:                                            # never assigned, or assigned more than once
        return None
    value = given[0].strip()
    if value in _CHART_SYMBOLS or value in _CHART_TIMEFRAMES or _CONSTANT.fullmatch(value):
        return value
    lit = _literal(value)
    if lit is not None:
        return lit
    called = re.match(r"input\.(?:symbol|timeframe|string)\s*\(\s*(\"[^\"]*\"|'[^']*')", value)
    return _literal(called.group(1)) if called else None


def _timeframe_kind(tf: Optional[str]) -> Optional[str]:
    """'D', 'W', 'M', 'intraday', or None for a timeframe this does not know."""
    if not isinstance(tf, str):
        return None
    t = tf.strip().upper()
    if re.fullmatch(r"\d*[DWM]", t):
        return t[-1] if t[:-1] in ("", "1") else None
    return "intraday" if re.fullmatch(r"\d+", t) else None


def other_reads(script: Any) -> Optional[List[Tuple[Optional[str], Optional[str]]]]:
    """Every `request.security` of the script as (symbol, timeframe), each resolved or None. None when the script
    is unreadable; [] when it requests nothing."""
    if not isinstance(script, str) or not script.strip():
        return None
    code = _code_only(script)
    out = []
    for m in _REQUEST_CALL.finditer(_strings_blanked(code)):      # found where it is CODE; its arguments read as written
        args = _first_two_args(code, m.end())
        out.append((None, None) if args is None else (_resolved(args[0], code), _resolved(args[1], code)))
    return out


def other_read_asked(message: Any, script: Any, chart: Any = None) -> Tuple[str, List[str]]:
    """(verdict, what was read and not asked for). The verdict is OTHER_READ_ASKED (or nothing is requested),
    OTHER_READ_NOT_ASKED, or OTHER_READ_UNSURE; see the rule above. `chart`: `{sym, tf}` of the member's chart."""
    reads = other_reads(script)
    if reads is None:
        return OTHER_READ_UNSURE, []
    words = str(message or "")
    named = {w.upper().rstrip(".") for w in re.findall(r"[A-Za-z][A-Za-z0-9.\-]{0,9}", words)}
    chart_sym = str(chart.get("sym") or "").upper() if isinstance(chart, Mapping) else ""
    chart_kind = _timeframe_kind(chart.get("tf")) if isinstance(chart, Mapping) else None
    unsure, unasked = False, []
    for sym, tf in reads:
        if sym is None or tf is None:
            unsure = True
            continue
        own_symbol = sym in _CHART_SYMBOLS or (chart_sym and sym.upper().split(":")[-1] == chart_sym)
        # ⭐⭐ (2026-12-04 sealed run, round 6) A BENCHMARK NAMED BY ITS TICKER IS ASKED FOR, WHATEVER CHART IS OPEN. A
        # reusable script relative to SPY, written while the chart is ON SPY, read `request.security("SPY", ...)`: that
        # was taken for "the chart's own symbol on its own timeframe" (a read nobody asked for), sent back, and the
        # repair declined it. A symbol written by its letters (never `syminfo.tickerid`) that the member's words name is
        # the benchmark the script is for: relative to it, it draws flat on this chart, and the reply says so
        # (`definition_conversation.chart_is_benchmark_line` over `relative_symbols`).
        if own_symbol and sym not in _CHART_SYMBOLS and sym.upper().split(":")[-1] in named:
            continue
        if not own_symbol:
            ticker = sym.upper().split(":")[-1]
            if ticker not in named:
                unasked.append(f"the symbol {ticker}")
            continue
        if tf in _CHART_TIMEFRAMES:
            unasked.append("the chart's own symbol on the chart's own timeframe")
            continue
        kind = _timeframe_kind(tf)
        if kind is None or chart_kind is None:
            unsure = True
        elif kind == chart_kind and kind != "intraday":
            unasked.append("the chart's own symbol on the chart's own timeframe")
        elif not (_TIMEFRAME_WORDS[kind].search(words) or _ANY_TIMEFRAME_WORD.search(words)):
            unsure = True                                          # another timeframe nobody named: unsure, so KEPT
    if unsure:
        return OTHER_READ_UNSURE, []
    return (OTHER_READ_NOT_ASKED, sorted(set(unasked))) if unasked else (OTHER_READ_ASKED, [])


#: (review of #3886, B3) a symbol input's default, and a request whose symbol is a literal or such an input
_SYMBOL_INPUT = re.compile(r"\b(\w+)\s*=\s*input(?:\.symbol|\.string)?\(\s*(?:defval\s*=\s*)?[\"']([^\"']+)[\"']")
_REQUEST_VAR = re.compile(r"\b(\w+)\s*=\s*request\.security\(\s*(?:symbol\s*=\s*)?([^,]+?)\s*,")


def relative_symbols(script: Any) -> List[str]:
    """⭐⭐ (review of #3886, B3) The tickers a script is RELATIVE to: a `request.security` of a symbol written by its
    letters (or a symbol input's default) whose value is divided by, or differenced against, the chart's own `close`
    (`close / spy`, `spy - close`, inline too). A script that only reads that symbol (its RSI, its own average, another
    symbol over it) is relative to nothing here. Read from the code, never the prose; [] when unsure."""
    if not isinstance(script, str) or not script.strip():
        return []
    code = _code_only(script)
    inputs = {m.group(1): m.group(2) for m in _SYMBOL_INPUT.finditer(code)}
    out: List[str] = []

    def ticker(expr: str) -> Optional[str]:
        expr = expr.strip()
        lit = re.fullmatch(r"[\"']([^\"']+)[\"']", expr)
        raw = lit.group(1) if lit else inputs.get(expr)
        return raw.strip().upper().split(":")[-1] if raw else None

    for m in _REQUEST_VAR.finditer(code):
        t, var = ticker(m.group(2)), re.escape(m.group(1))
        if t and re.search(r"\bclose\s*[-/]\s*" + var + r"\b|\b" + var + r"\s*[-/]\s*close\b", code):
            out.append(t)
    for m in re.finditer(r"\bclose\s*[-/]\s*request\.security\(\s*(?:symbol\s*=\s*)?([^,]+?)\s*,", code):
        t = ticker(m.group(1))
        if t:
            out.append(t)
    return list(dict.fromkeys(out))


def other_read_repair(unasked: List[str], chart: Any = None) -> str:
    """What the assistant is told when its script reads what the member did not ask for."""
    kind = _timeframe_kind(chart.get("tf")) if isinstance(chart, Mapping) else None
    bar = {"D": "day", "W": "week", "M": "month"}.get(kind or "", "bar")
    return OTHER_READ_REPAIR_LINE.replace("{what}", " and ".join(unasked) or "another symbol or timeframe").replace("{bar}", bar)

# ⭐⭐ (2026-12-03, frontier F036) A PRIOR DAY READ WITH LOOK-AHEAD OFF (rule 17). STRUCTURAL, never a word list: a
# `request.security` of the DAY above an intraday chart (or a chart that does not say its timeframe), whose expression
# reads ONLY past values (every series read in it is `x[k]`, k a literal of at least 1, or a call or bracket taken
# `[k]` as a whole), and whose `lookahead` is not on (`barmerge.lookahead_on` or `true`, written in the call or given to
# a plain name: `_resolved`). (review of #3852, B1) An expression that also reads a bar's own value (`close - close[1]`,
# a `ta.*` over a bare series) is NOT this: look-ahead on would read today's forming bar for that part, so it is never
# hinted. On a daily chart the request is the identity (the other-read repair's case). ⛔ Weekly and monthly reads are left
# alone: look-ahead on at W / M is withheld on a forming newest bar until its capture is graded
# (`docs/pine/evidence/2026-11-16-req-request-security/EVIDENCE.md`, Q-REQ1), so the hint would trade a stale value for a
# blank one. A SOFT hint: one repair inside the turn's call limit; a second answer that keeps it is shipped (the author
# may mean the earlier day), and so is the first answer when the repair fails (`script_turn`'s fallback).
_OFFSET = re.compile(r"\[\s*([1-9]\d*)\s*\]")
_NAME_OFFSET = re.compile(r"\b[A-Za-z_][\w.]*\s*\[\s*([1-9]\d*)\s*\]")
_BAR_SERIES = re.compile(r"(?<![\w.])(?:open|high|low|close|volume|hl2|hlc3|ohlc4|hlcc4|time)\b(?!\s*\()")
#: (re-review of #3852, N1) a `ta.*` built-in that reads the bar WITHOUT naming a series (high, low, close, volume read
#: inside it: true range, VWAP, the volume accumulations, the money flow, SuperTrend, DMI, SAR, Keltner) is a bar's own
#: value too: `close[1] + ta.atr(14)` is never hinted, while `ta.atr(14)[1]` (taken back as a whole) still is
_IMPLICIT_BAR = re.compile(r"\bta\.(?:atr|tr|vwap|obv|accdist|pvt|mfi|wad|wvad|nvi|pvi|iii|supertrend|dmi|sar|kc|kcw)\b")
_LOOKAHEAD_ON_VALUES = ("barmerge.lookahead_on", "true")
LOOKAHEAD_REPAIR_LINE = (
    "[script:lookahead] A past day's value read with look-ahead off: {calls}. On historical bars such a read answers "
    "one day further back than written ({examples}), not the day the offset names. With look-ahead on, `x[k]` is the "
    "day k finished days back: `request.security(syminfo.tickerid, \"D\", high[1], lookahead = "
    "barmerge.lookahead_on)` is the prior day's high. Return the WHOLE script with `lookahead = barmerge.lookahead_on` "
    "added to {those}, each offset kept. If you meant the earlier day, return the script unchanged. Change nothing "
    "else.")


def _call_args(code: str, start: int) -> Optional[Tuple[List[str], int]]:
    """(every top-level argument, the index just past the closing bracket) of the call whose `(` ends at `start`, or
    None when it does not close."""
    depth, quote, args, cur = 1, None, [], []
    for i in range(start, len(code)):
        ch = code[i]
        if quote:
            cur.append(ch)
            if ch == quote and code[i - 1] != "\\":
                quote = None
            continue
        if ch in "\"'":
            quote = ch
        elif ch in "([":
            depth += 1
        elif ch in ")]":
            depth -= 1
            if depth == 0:
                args.append("".join(cur).strip())
                return args, i + 1
        elif ch == "," and depth == 1:
            args.append("".join(cur).strip())
            cur = []
            continue
        cur.append(ch)
    return None


def _past_only(expr: str) -> Optional[List[int]]:
    """The offsets of an expression whose every series read is a PAST value, or None (no offset at all, or a bar's own
    value read beside them). A call or a bracket taken `[k]` as a whole (`ta.sma(close, 3)[1]`) is one past value."""
    text, offsets = expr, []
    while True:                                                # a whole `( ... )[k]`, innermost-last: its call name too
        m = re.search(r"\)\s*\[\s*([1-9]\d*)\s*\]", text)
        if not m:
            break
        depth, i = 0, m.start()
        while i >= 0:
            depth += (text[i] == ")") - (text[i] == "(")
            if depth == 0:
                break
            i -= 1
        if i < 0:
            return None
        head = re.search(r"[A-Za-z_][\w.]*\s*$", text[:i])
        start = head.start() if head else i
        offsets.append(int(m.group(1)))
        text = text[:start] + " 0 " + text[m.end():]
    offsets += [int(k) for k in _NAME_OFFSET.findall(text)]
    text = _NAME_OFFSET.sub(" 0 ", text)
    if not offsets or _BAR_SERIES.search(text):
        return None
    if _IMPLICIT_BAR.search(text):                             # a built-in reading this bar unnamed (N1)
        return None
    return offsets


def lookahead_problems(script: Any, chart: Any = None) -> List[Dict[str, Any]]:
    """``[{call, code, offsets}]``: each `request.security` that reads only PAST values of the day above the chart with
    look-ahead off (rule 17), its call as written (layout aside). [] for a script with none, or one unreadable."""
    if not isinstance(script, str) or not script.strip():
        return []
    code = _code_only(script)
    blanked = _strings_blanked(code)
    chart_kind = _timeframe_kind(chart.get("tf")) if isinstance(chart, Mapping) else None
    out: List[Dict[str, Any]] = []
    for m in re.finditer(r"\brequest\.security\s*\(", blanked):     # the lower-timeframe form is not this rule's
        parsed = _call_args(code, m.end())                         # the same offsets: blanking keeps the length
        if parsed is None:
            continue
        args, end = parsed
        positional = [a for a in args if not re.match(r"^[A-Za-z_]\w*\s*=(?!=)", a)]
        named = {a.split("=", 1)[0].strip(): a.split("=", 1)[1].strip() for a in args
                 if re.match(r"^[A-Za-z_]\w*\s*=(?!=)", a)}
        tf_arg = named.get("timeframe", positional[1] if len(positional) > 1 else None)
        expr = named.get("expression", positional[2] if len(positional) > 2 else None)
        if tf_arg is None or expr is None:
            continue
        kind = _timeframe_kind(_resolved(tf_arg, code))
        if kind != "D" or chart_kind not in (None, "intraday"):
            continue
        look = named.get("lookahead", positional[4] if len(positional) > 4 else None)
        if look is not None:
            said = _resolved(look, code)
            if said is None or said in _LOOKAHEAD_ON_VALUES:       # on, or a value this cannot read: never hinted
                continue
        offsets = _past_only(_strings_blanked(expr))
        if offsets is None:
            continue
        out.append({"call": "".join(code[m.start():end].split()), "code": kind, "offsets": sorted(set(offsets))})
    return out


def lookahead_repair(problems: List[Mapping[str, Any]]) -> str:
    """What the assistant is told when its script reads a prior day with look-ahead off (one repair, soft): each
    offset as written and the day it reads."""
    calls = ", ".join(f"`{p['call']}`" for p in problems[:3]) or "This script's requests"
    ks = sorted({k for p in problems for k in (p.get("offsets") or [1])})[:3]
    examples = "; ".join(f"`[{k}]` reads {k + 1} days back, not {k}" for k in ks)
    return (LOOKAHEAD_REPAIR_LINE.replace("{calls}", calls).replace("{examples}", examples)
            .replace("{those}", "each of them" if len(problems) > 1 else "it"))

#: (rule 19) a `for` header, its two bounds, and an array's size less one in a bound (the function or the method form)
_FOR_HEADER = re.compile(r"^(?P<ind>[ \t]*)for[ \t]+[A-Za-z_]\w*[ \t]*=[ \t]*(?P<lo>.+?)[ \t]+to[ \t]+(?P<hi>.+?)"
                         r"(?:[ \t]+by[ \t]+.+?)?[ \t]*(?://.*)?$")
_SIZE_CALL = r"(?:array\.size\([ \t]*[A-Za-z_]\w*[ \t]*\)|[A-Za-z_]\w*\.size\([ \t]*\))"
_SIZE_LESS_ONE = re.compile(rf"^(?P<n>{_SIZE_CALL}|[A-Za-z_]\w*)[ \t]*-[ \t]*1$")
_GUARD_MAX = 20


def _size_bound(bound: str, script: str) -> Optional[str]:
    """The array size a loop bound counts from (``array.size(a)``, ``a.size()``, or a name holding one), as written."""
    m = _SIZE_LESS_ONE.match(bound.strip())
    if not m:
        return None
    n = m.group("n")
    if re.fullmatch(_SIZE_CALL, n):
        return n
    held = re.search(rf"(?m)^[ \t]*(?:var[ \t]+)?(?:int[ \t]+)?{re.escape(n)}[ \t]*:?=[ \t]*{_SIZE_CALL}[ \t]*(?://.*)?$",
                     script)
    return n if held else None


def _indent(line: str) -> str:
    return line[:len(line) - len(line.lstrip(" \t"))]


def _guarded(lines: List[str], at: int, size: str) -> bool:
    """Whether a block enclosing line ``at`` is an `if` that names ``size``."""
    width = len(_indent(lines[at]))
    want = re.sub(r"\s+", "", size)
    for line in reversed(lines[:at]):
        if not line.strip() or line.lstrip().startswith("//"):
            continue
        w = len(_indent(line))
        if w < width:
            width = w
            if re.match(r"[ \t]*(?:if|else[ \t]+if)\b", line) and want in re.sub(r"\s+", "", line):
                return True
            if w == 0:
                return False
    return False


def guard_empty_array_loops(script: Any) -> Any:
    """(rule 19) Every `for` loop counting over an array's indexes (a bound of ``array.size(a) - 1``) that no enclosing
    `if` guards is put under ``if <size> > 0``, its body indented one step more. On an empty array such a loop runs
    i = 0 and -1, and ``array.get`` stops the script. Any other script, and a non-string, comes back as it was."""
    if not isinstance(script, str) or "for" not in script:
        return script
    lines = script.split("\n")
    for _ in range(_GUARD_MAX):
        hit = None
        for i, line in enumerate(lines):
            m = _FOR_HEADER.match(line)
            if not m:
                continue
            size = _size_bound(m.group("hi"), script) or _size_bound(m.group("lo"), script)
            if size and not _guarded(lines, i, size):
                hit = (i, m.group("ind"), size)
                break
        if hit is None:
            break
        i, ind, size = hit
        end = i + 1
        while end < len(lines) and (not lines[end].strip() or len(_indent(lines[end])) > len(ind)):
            end += 1
        while end > i + 1 and not lines[end - 1].strip():        # trailing blank lines stay outside the block
            end -= 1
        body = [b for b in lines[i + 1:end] if b.strip()]
        step = _indent(body[0])[len(ind):] if body else "    "
        step = step or "    "
        moved = [b[:len(ind)] + step + b[len(ind):] if b.strip() else b for b in lines[i:end]]
        lines = lines[:i] + [f"{ind}if {size} > 0"] + moved + lines[end:]
    return "\n".join(lines)


#: ⭐⭐ (2026-12-10, house gallery macd-histogram-regime) A COLOUR CHOSEN BY A `?:` NESTED IN AN ARM: the chart does not read
#: it ("colour not reproduced", the plot drawn in the text colour) and reads the same choice written as one flat chain.
_COLOUR_LEAF = re.compile(r"(?:color\.\w+(?:\(.*\))?|#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?|na)")
_COLOUR_ASSIGN = re.compile(r"^(?P<head>[ \t]*(?:var[ \t]+)?(?:color[ \t]+)?[A-Za-z_]\w*[ \t]*:?=[ \t]*)(?P<expr>.+?)"
                            r"(?P<tail>[ \t]*//.*)?$")
_COLOUR_ARG = re.compile(r"\b(?:color|bgcolor|textcolor|text_color|border_color|bordercolor|wickcolor)[ \t]*=[ \t]*")


def _top_level(expr: str):
    """(index, char) of each character of ``expr`` outside brackets and strings."""
    depth, quote = 0, ""
    for k, ch in enumerate(expr):
        if quote:
            quote = "" if ch == quote else quote
            continue
        if ch in "\"'":
            quote = ch
        elif ch in "([":
            depth += 1
        elif ch in ")]":
            depth -= 1
        elif depth == 0:
            yield k, ch


def _unwrap(expr: str) -> str:
    """``expr`` without brackets that wrap all of it."""
    expr = expr.strip()
    while expr.startswith("(") and expr.endswith(")"):
        depth = 0
        for k, ch in enumerate(expr):
            depth += {"(": 1, ")": -1}.get(ch, 0)
            if depth == 0 and k < len(expr) - 1:
                return expr
        expr = expr[1:-1].strip()
    return expr


def _ternary(expr: str) -> Optional[tuple]:
    """``(test, yes, no)`` of a top-level ``test ? yes : no``, or None."""
    q, nest = None, 0
    for k, ch in _top_level(expr):
        if ch == "?":
            if q is None:
                q = k
            else:
                nest += 1
        elif ch == ":" and q is not None and expr[k + 1:k + 2] != "=":
            if nest == 0:
                return expr[:q].strip(), expr[q + 1:k].strip(), expr[k + 1:].strip()
            nest -= 1
    return None


def _chain(expr: str) -> Optional[tuple]:
    """A choice as ``([(test, colour), ...], last colour)``, or None when a leaf is not a colour or a test calls a
    function (a call site written twice would be another series)."""
    expr = _unwrap(expr)
    t = _ternary(expr)
    if t is None:
        return ([], expr) if _COLOUR_LEAF.fullmatch(expr) else None
    test, yes, no = t
    if re.search(r"[A-Za-z_][\w.]*[ \t]*\(", test) or "?" in test:
        return None
    a, b = _chain(yes), _chain(no)
    if a is None or b is None:
        return None
    grouped = f"({test})" if " or " in f" {test} " else test
    pairs = [(f"{grouped} and {(f'({c})' if ' or ' in f' {c} ' else c)}", leaf) for c, leaf in a[0]]
    return pairs + [(test, a[1])] + b[0], b[1]


def _flat(expr: str) -> Optional[str]:
    """``expr`` as one flat chain when it is a colour choice with a `?:` in an arm; else None."""
    t = _ternary(_unwrap(expr))
    if t is None or not (_ternary(_unwrap(t[1])) or (_unwrap(t[2]) != t[2].strip() and _ternary(_unwrap(t[2])))):
        return None
    got = _chain(expr)
    if got is None:
        return None
    return " : ".join(f"{c} ? {leaf}" for c, leaf in got[0]) + f" : {got[1]}"


#: ⭐⭐ (2026-12-13, set A pine_edit-006: "Convert this old v4 script to v6": `len = input(20)` was kept, and the settings
#: row read "len") A v6 SCRIPT'S UNTYPED `input()` IS TYPED, with no call: `input.int` / `input.float` / `input.bool` /
#: `input.string` / `input.source` by its v4 `type =` or its default, and a title from its variable when it has none.
#: An input whose type cannot be read (a colour, an expression) is left as it was. The engine's own input functions only.
_UNTYPED_INPUT = re.compile(r"(?<![\w.])input\s*\(")
_V4_INPUT_TYPES = {"input.integer": "int", "input.float": "float", "input.bool": "bool", "input.string": "string",
                   "input.source": "source"}
_SOURCES = frozenset({"open", "high", "low", "close", "hl2", "hlc3", "ohlc4", "hlcc4", "volume"})
_V4_POSITIONAL = ("defval", "title", "type", "minval", "maxval", "confirm", "step", "options")
_V5_POSITIONAL = ("defval", "title", "tooltip", "inline", "group")
_NUMERIC_ONLY = ("minval", "maxval", "step")
#: a variable's title, for the few names that are not words
_TITLE_WORDS = {"len": "Length", "length": "Length", "src": "Source", "mult": "Multiplier", "mul": "Multiplier",
                "sig": "Signal", "smooth": "Smoothing", "thresh": "Threshold", "lvl": "Level", "ob": "Overbought",
                "os": "Oversold", "dev": "Deviation", "std": "Deviations", "atr": "ATR", "ma": "MA", "ema": "EMA",
                "sma": "SMA", "rsi": "RSI", "lookback": "Lookback", "lb": "Lookback", "period": "Period"}


def _input_title(var: str) -> str:
    """A readable title for a setting held in ``var`` ("len" -> "Length", "fastLen" -> "Fast length", "atr_mult" ->
    "ATR multiplier")."""
    words = [w for w in re.split(r"_+|(?<=[a-z0-9])(?=[A-Z])", var) if w]
    out = [_TITLE_WORDS.get(w.lower(), w.lower()) for w in words]
    if not out:
        return var
    out = [out[0][:1].upper() + out[0][1:]] + [w if w.isupper() else w.lower() for w in out[1:]]
    return " ".join(out)


def _input_kind(defval: str, declared: Optional[str]) -> Optional[str]:
    if declared:
        return _V4_INPUT_TYPES.get(re.sub(r"\s+", "", declared))
    v = defval.strip()
    if re.fullmatch(r"-?\d+", v):
        return "int"
    if re.fullmatch(r"-?(?:\d+\.\d*|\.\d+)(?:[eE][-+]?\d+)?|-?\d+[eE][-+]?\d+", v):
        return "float"
    if v in ("true", "false"):
        return "bool"
    if re.fullmatch(r"\"[^\"]*\"|'[^']*'", v):
        return "string"
    if v in _SOURCES:
        return "source"
    return None


def type_untyped_inputs(script: Any) -> Any:
    """A `//@version=6` script with every untyped `input(...)` whose type can be read written as the typed call (above).
    Any other script, and a non-string, comes back as it was."""
    if not isinstance(script, str) or version_of(script) != "6" or "input" not in script:
        return script
    blanked = _strings_blanked(script)
    out, last = [], 0
    for m in _UNTYPED_INPUT.finditer(blanked):
        line_start = blanked.rfind("\n", 0, m.start()) + 1
        if "//" in blanked[line_start:m.start()]:
            continue                                   # in a comment
        got = _call_args(script, m.end())
        if got is None:
            continue
        args, end = got
        named: Dict[str, str] = {}
        positional: List[str] = []
        for a in args:
            kw = re.match(r"([A-Za-z_]\w*)\s*=(?!=)\s*(.*)$", a, re.S)
            if kw:
                named[kw.group(1)] = kw.group(2).strip()
            elif a:
                positional.append(a)
        v4 = len(positional) >= 3 and positional[2].replace(" ", "").startswith("input.")
        for name, value in zip(_V4_POSITIONAL if v4 else _V5_POSITIONAL, positional):
            named.setdefault(name, value)
        if "defval" not in named or len(positional) > (len(_V4_POSITIONAL) if v4 else len(_V5_POSITIONAL)):
            continue
        kind = _input_kind(named["defval"], named.get("type"))
        if kind is None:
            continue
        title = named.get("title")
        if not title or title.strip() in ('""', "''"):
            var = re.search(r"([A-Za-z_]\w*)\s*(?::=|=)\s*$", script[line_start:m.start()])
            title = f'"{_input_title(var.group(1))}"' if var else None
        rest = [f"{k} = {v}" for k, v in named.items() if k not in ("defval", "title", "type")
                and (kind in ("int", "float") or k not in _NUMERIC_ONLY)]
        call = f"input.{kind}({named['defval']}" + (f", {title}" if title else "") + "".join(f", {r}" for r in rest) + ")"
        out += [script[last:m.start()], call]
        last = end
    return "".join(out) + script[last:] if out else script


def flatten_colour_choices(script: Any) -> Any:
    """(rule 4) Every colour chosen by a `?:` nested inside an arm of another (``a ? (b ? x : y) : z``), in an assignment
    or a colour argument, written as the one flat chain it means (``a and b ? x : a ? y : z``), which the chart reads.
    Only when every test is plain and every leaf a colour. Any other script, and a non-string, comes back as it was."""
    if not isinstance(script, str) or "?" not in script:
        return script
    lines = script.split("\n")
    for i, line in enumerate(lines):
        if line.count("?") < 2:
            continue
        m = _COLOUR_ASSIGN.match(line)
        if m and not _COLOUR_ARG.search(m.group("head")):
            flat = _flat(m.group("expr"))
            if flat:
                lines[i] = m.group("head") + flat + (m.group("tail") or "")
                continue
        for arg in list(_COLOUR_ARG.finditer(line))[::-1]:
            rest = line[arg.end():]
            end = next((k for k, ch in _top_level(rest) if ch == ","), None)
            if end is None:                       # up to the bracket that closes the call
                depth, end = 0, len(rest)
                for k, ch in enumerate(rest):
                    depth += {"(": 1, ")": -1}.get(ch, 0)
                    if depth < 0:
                        end = k
                        break
            flat = _flat(rest[:end])
            if flat:
                line = line[:arg.end()] + flat + rest[end:]
        lines[i] = line
    return "\n".join(lines)


#: ⭐⭐ (2026-12-12, lane V, dev set A strategy-012) A TABLE CELL THAT NAMES NO TEXT COLOUR IS DRAWN IN PINE'S NEAR-BLACK
#: (`color.black`, #363A45, TradingView's own default in v4, v5 and v6: `objectDefaults.js`), unreadable on a dark chart or
#: panel. A member's pasted script keeps that; a script the ASSISTANT writes names a colour that reads, put here.
_CELL_CALL = re.compile(r"(?<![\w.])(?P<obj>[A-Za-z_]\w*)\.cell\(")
_NAMED_ARG = re.compile(r"^([A-Za-z_]\w*)[ \t]*=(?!=)\s*(.*)$", re.S)
_INKS = ("#D1D4DC", "#131722", "#FFFFFF")
_CELL_ARGS = ("table_id", "column", "row", "text", "width", "height", "text_color", "text_halign", "text_valign",
              "text_size", "bgcolor")
_TABLE_ARGS = ("position", "columns", "rows", "bgcolor")


def _comments_blanked(blanked: str) -> str:
    """Code whose strings are already blanked, with its comments blanked too, the same length."""
    return re.sub(r"//[^\n]*", lambda m: " " * len(m.group(0)), blanked)


def _by_name(args: List[str], names: Tuple[str, ...]) -> Dict[str, str]:
    """A call's arguments by parameter name, positional ones first."""
    out: Dict[str, str] = {}
    for k, a in enumerate(args):
        m = _NAMED_ARG.match(a)
        if m:
            out[m.group(1)] = m.group(2).strip()
        elif k < len(names):
            out[names[k]] = a.strip()
    return out


def _colours_of(expr: Optional[str], code: str, depth: int = 0) -> Optional[List[str]]:
    """Every colour an expression can be, `#RRGGBBAA` (``na`` is fully clear), or None when one cannot be read here."""
    from api.services.reply_claims import PINE_COLOURS
    expr = _unwrap(expr or "na")
    if depth > 4:
        return None
    t = _ternary(expr)
    if t is not None:
        a, b = _colours_of(t[1], code, depth + 1), _colours_of(t[2], code, depth + 1)
        return None if a is None or b is None else a + b
    if expr == "na" or "chart.bg_color" in expr:        # (the chart's own background reads as the chart)
        return ["#00000000"]
    if re.fullmatch(r"#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?", expr):
        return [expr if len(expr) == 9 else expr + "FF"]
    m = re.fullmatch(r"color\.(\w+)", expr)
    if m:
        return [PINE_COLOURS[m.group(1)] + "FF"] if m.group(1) in PINE_COLOURS else None
    m = re.match(r"(color\.new|color\.rgb|input\.color|input)\(", expr)
    got = _call_args(expr, m.end()) if m else None
    if got and got[1] == len(expr):
        args = list(_by_name(got[0], ("a", "b", "c", "d")).values())
        if m.group(1).startswith("input"):
            return _colours_of(args[0], code, depth + 1) if args else None
        nums = [float(a) if re.fullmatch(r"\d+(?:\.\d+)?", a) else None for a in args]
        if m.group(1) == "color.new" and len(args) == 2 and nums[1] is not None:
            base = _colours_of(args[0], code, depth + 1)
            alpha = f"{round((1 - min(nums[1], 100) / 100) * 255):02X}"
            return None if base is None else [c[:7] + alpha for c in base]
        if m.group(1) == "color.rgb" and len(args) in (3, 4) and None not in nums:
            alpha = round((1 - min(nums[3] if len(nums) == 4 else 0, 100) / 100) * 255)
            return ["#" + "".join(f"{min(255, round(n)):02X}" for n in nums[:3]) + f"{alpha:02X}"]
        return None
    if re.fullmatch(r"[A-Za-z_]\w*", expr):
        said = re.findall(rf"(?m)^[ \t]*(?:var[ \t]+)?(?:color[ \t]+)?{expr}[ \t]*:?=(?!=)[ \t]*(.+?)[ \t]*$", code)
        return _colours_of(said[0], code, depth + 1) if len(said) == 1 else None
    return None


def _ink_for(cell: Optional[str], table: Optional[str], code: str) -> Optional[str]:
    """The text colour that reads on a cell: the chart's own (`chart.fg_color`, light or dark theme) when the chart shows
    through, else the house ink that reads best on every colour the panel can be. None when none is known to."""
    from api.services import door_self_verify as dsv
    cells, tables = _colours_of(cell, code), _colours_of(table, code)
    if cells is None or (tables is None and any(int(c[7:], 16) < 255 for c in cells)):
        return None
    stacks = [[t, c] for c in cells for t in (tables or ["#00000000"])]
    if all(all(int(x[7:], 16) < 128 for x in s) for s in stacks):
        return "chart.fg_color"
    if any(all(int(x[7:], 16) < 128 for x in s) for s in stacks):
        return None                                      # a solid panel on some bars, the chart on others
    reads = {ink: min(dsv.contrast(ink, dsv.backdrop(s)) for s in stacks) for ink in _INKS}
    best = next((ink for ink in _INKS if reads[ink] >= 4.5), max(_INKS, key=reads.get))     # 4.5:1: body text, WCAG AA
    return best if reads[best] >= dsv.TEXT_CONTRAST_MIN else None


#: ⭐⭐ (2026-12-12, lane V, A2m canary pine_edit-010) the panel a table the ASSISTANT writes sits on when it names none: the
#: chart's own background, nearly solid, in any theme. Pine's own default is clear, so its text lay over the candles
TABLE_PANEL = "color.new(chart.bg_color, 10)"
#: and its edge, where it draws no lines of its own: a panel with none read as candles cut off
TABLE_EDGE = "frame_color = color.new(color.gray, 50), frame_width = 1"
#: a table this long or wide covers the newest bars at Pine's normal text size
_LONG_ROWS, _WIDE_CELLS = 8, 24


def name_table_panels(script: Any, prior: Any = None) -> Any:
    """Every ``table.new`` the assistant wrote with no ``bgcolor``, given ``TABLE_PANEL``, and the cells of a long table
    that name no ``text_size`` written small. A table the member's own script (``prior``) already made is left alone,
    cells and all: pasted Pine keeps TradingView's look."""
    if not isinstance(script, str) or "table.new(" not in script:
        return script
    code = _comments_blanked(_strings_blanked(script))
    held = re.sub(r"\s+", "", prior) if isinstance(prior, str) else ""
    edits, small = [], set()
    for m in re.finditer(r"(?:(?P<name>\w+)[ \t]*:?=[ \t]*)?(?<![\w.])table\.new\(", code):
        got = _call_args(code, m.end())
        if not got or (held and re.sub(r"\s+", "", script[m.end() - len("table.new("):got[1]]) in held):
            continue
        args = _by_name(got[0], _TABLE_ARGS)
        words = "" if "bgcolor" in args else f", bgcolor = {TABLE_PANEL}"
        if not {"frame_color", "frame_width", "border_color", "border_width"} & set(args):
            words += f", {TABLE_EDGE}"
        if words:
            edits.append((got[1] - 1, words))
        size = [int(args[k]) if re.fullmatch(r"\d+", args.get(k, "")) else 0 for k in ("rows", "columns")]
        if m.group("name") and (size[0] >= _LONG_ROWS or size[0] * size[1] >= _WIDE_CELLS):
            small.add(m.group("name"))
    for m in _CELL_CALL.finditer(code) if small else []:
        got = _call_args(code, m.end())
        method = m.group("obj") != "table"
        args = _by_name(got[0], _CELL_ARGS[1:] if method else _CELL_ARGS) if got else {}
        if got and (m.group("obj") if method else args.get("table_id")) in small and "text_size" not in args:
            edits.append((got[1] - 1, ", text_size = size.small"))
    for at, words in sorted(edits, reverse=True):
        script = script[:at] + words + script[at:]
    return script


def name_cell_text_colours(script: Any, prior: Any = None) -> Any:
    """Every table cell the assistant wrote with a text and no ``text_color``, given one that reads on its background. A
    cell already in ``prior`` (the member's script, on an edit) is left as it was, and so is one whose background cannot
    be read here (the self-check runs the script and looks: `door_self_verify.check_text_contrast`)."""
    if not isinstance(script, str) or ".cell(" not in script:
        return script
    code = _comments_blanked(_strings_blanked(script))
    held = re.sub(r"\s+", "", prior) if isinstance(prior, str) else ""
    tables: Dict[str, List[str]] = {}
    for m in re.finditer(r"(?m)^[ \t]*(?:var[ \t]+)?(?:table[ \t]+)?(\w+)[ \t]*:?=[ \t]*table\.new\(", code):
        got = _call_args(code, m.end())
        tables.setdefault(m.group(1), []).append(_by_name(got[0], _TABLE_ARGS).get("bgcolor", "na") if got else "?")
    edits = []
    for m in _CELL_CALL.finditer(code):
        got = _call_args(code, m.end())
        if not got or (m.group("obj") != "table" and m.group("obj") not in tables):
            continue
        method = m.group("obj") != "table"
        args = _by_name(got[0], _CELL_ARGS[1:] if method else _CELL_ARGS)
        shown = args.get("text")
        if not shown or shown in ('""', "''") or "text_color" in args:
            continue
        if held and re.sub(r"\s+", "", script[m.start():got[1]]) in held:
            continue
        panels = tables.get(m.group("obj") if method else args.get("table_id", ""), [])
        ink = _ink_for(args.get("bgcolor"), panels[0] if len(panels) == 1 else "?", code)
        if ink:
            edits.append((got[1] - 1, f", text_color = {ink}"))
    for at, words in reversed(edits):
        script = script[:at] + words + script[at:]
    return script


#: (rule 16) a read that stops the script on an empty array: function form `array.first(a` and method form `a.first(`
#: (``get`` only at index 0: any other index can be out of range whatever the size, and a size test does not mend it)
_ARRAY_READ = re.compile(r"\barray\.(?:first|last|pop|shift)\([ \t]*(?P<f>[A-Za-z_]\w*)\b"
                         r"|\barray\.get\([ \t]*(?P<g>[A-Za-z_]\w*)[ \t]*,[ \t]*0[ \t]*\)"
                         r"|(?<![\w.])(?P<m>[A-Za-z_]\w*)\.(?:first|last|pop|shift)\(")
#: an array made with no values (`array.new_float()`, `array.new_box(0)`, `array.new<float>(0, na)`), as declared
_EMPTY_NEW = re.compile(r"(?m)^[ \t]*(?:var[ \t]+|varip[ \t]+)?(?:[A-Za-z_][\w.]*(?:\[\])?(?:<[^>\n]*>)?[ \t]+)?"
                        r"(?P<n>[A-Za-z_]\w*)[ \t]*:?=[ \t]*array\.new(?:_\w+|<[^>\n]*>)\([ \t]*(?:0[ \t]*(?:[,)])|\))")
_HEADER = re.compile(r"^(?P<ind>[ \t]*)(?P<kw>if|else[ \t]+if|while)[ \t]+(?P<cond>.+?)[ \t]*(?P<cm>//.*)?$")
_DECL = re.compile(r"^(?P<ind>[ \t]*)(?P<lhs>(?:var[ \t]+|varip[ \t]+)?(?:[A-Za-z_][\w.]*(?:\[\])?(?:<[^>\n]*>)?[ \t]+)?"
                   r"[A-Za-z_]\w*[ \t]*=)(?!=)[ \t]*(?P<rhs>.+?)[ \t]*(?P<cm>//.*)?$")


def _possibly_empty(script: str) -> set:
    """The arrays of a script that can hold no value when read: made empty, or shrunk anywhere (pop, shift, remove,
    clear). An array made with values and never shrunk is left alone."""
    names = {m.group("n") for m in _EMPTY_NEW.finditer(script)}
    for m in re.finditer(r"\barray\.(?:pop|shift|remove|clear)\([ \t]*([A-Za-z_]\w*)|(?<![\w.])([A-Za-z_]\w*)\."
                         r"(?:pop|shift|remove|clear)\(", script):
        names.add(m.group(1) or m.group(2))
    return names


_LOOP = re.compile(r"[ \t]*(?:while|for)\b")


def _loop_shrinks(lines: List[str], head: int, name: str) -> bool:
    """Whether the loop opened on line ``head`` shrinks ``name`` in its block (pop / shift / remove / clear)."""
    width = len(_indent(lines[head]))
    shrink = re.compile(rf"\barray\.(?:pop|shift|remove|clear)\([ \t]*{re.escape(name)}\b"
                        rf"|(?<![\w.]){re.escape(name)}\.(?:pop|shift|remove|clear)\(")
    for line in lines[head + 1:]:
        if not line.strip() or line.lstrip().startswith("//"):
            continue
        if len(_indent(line)) <= width:
            return False
        if shrink.search(line.split("//", 1)[0]):
            return True
    return False


def _size_guarded(lines: List[str], at: int, name: str = "") -> bool:
    """Whether a block enclosing line ``at`` is an `if` / `while` / `for` that tests an array's size (its own, or a list
    kept beside it and pushed together: the author has thought about the empty case there).
    ⭐ (2026-12-10, house gallery vcp-contraction-boxes) a test OUTSIDE a loop that shrinks the array holds on the
    loop's first pass only: the `while` header (or the body after the shrink) reads the array again, maybe empty. So a
    read in, or inside, such a loop is guarded only by a test at or inside that loop."""
    width = len(_indent(lines[at]))
    crossed = bool(name) and bool(_LOOP.match(lines[at])) and _loop_shrinks(lines, at, name)
    for j in range(at - 1, -1, -1):
        line = lines[j]
        if not line.strip() or line.lstrip().startswith("//"):
            continue
        w = len(_indent(line))
        if w < width:
            width = w
            if not crossed and re.match(r"[ \t]*(?:if|else[ \t]+if|while|for)\b", line) and re.search(r"\.size\(", line):
                return True
            if name and _LOOP.match(line) and _loop_shrinks(lines, j, name):
                crossed = True
            if w == 0:
                return False
    return False


def _size_tested(line: str, name: str, upto: int, script: str = "") -> bool:
    """Whether ``line`` already tests the array's size in a `?:` before position ``upto`` (a lazy arm): the size call
    itself, or a name the script sets to it (``n = array.size(a)`` ... ``n > 0 ? array.last(a) : na``)."""
    head = re.sub(r"\s+", "", line[:upto])
    held = re.findall(rf"(?m)^[ \t]*(?:var[ \t]+)?(?:int[ \t]+)?([A-Za-z_]\w*)[ \t]*:?=[ \t]*(?:array\.size\([ \t]*{name}"
                      rf"[ \t]*\)|{name}\.size\([ \t]*\))[ \t]*(?://.*)?$", script)
    for size in [f"array.size({name})", f"{name}.size()"] + held:
        for at in [k.start() for k in re.finditer(rf"(?<![\w.]){re.escape(size)}(?![\w(])" if size in held
                                                   else re.escape(size), head)]:
            if "?" in head[at:]:
                return True
    return False


#: calls Pine allows only at the top level of a script (never inside an `if`): a read in one is guarded in place
_GLOBAL_ONLY = re.compile(r"[ \t]*(?:plot\w*|bgcolor|barcolor|fill|hline|alertcondition)[ \t]*\(")


def _call_end(code: str, start: int) -> Optional[int]:
    """The index just past the bracket that closes the first `(` at or after ``start``; None when unbalanced."""
    depth = 0
    for k in range(code.index("(", start), len(code)):
        depth += {"(": 1, ")": -1}.get(code[k], 0)
        if depth == 0:
            return k + 1
    return None


_VAR_DECL = re.compile(r"^(?P<ind>[ \t]*)var[ \t]+(?:(?P<type>float|int)[ \t]+)?(?P<n>[A-Za-z_]\w*)[ \t]*=[ \t]*"
                       r"(?P<e>[^/\n]+?)[ \t]*(?://.*)?$")
#: a value that is na while it warms up: a `ta.*` read or another symbol's / timeframe's
_WARMUP_CALL = re.compile(r"\b(?:ta\.\w+|request\.security)\(")


def seed_var_after_warmup(script: Any) -> Any:
    """(2026-12-10, house gallery atr-trailing-stop) A `float` / `int` `var` whose seed reads a name assigned from a
    warm-up series (`a = ta.atr(len)` ... `var float stp = close - m * a`) is seeded again on each bar it is still na
    (``if na(stp)`` / ``stp := <seed>``, right after the declaration): the seed of bar 0, where the series is na, no
    longer leaves it na for good. Left alone: a seed that cannot be na, a seed that CALLS `ta.*` itself (the call would
    move inside an `if`), a `var` the script itself sets to na (a deliberate reset), a `bool` / drawing `var`, an
    already-reseeded one. Any other script, and a non-string, comes back as it was."""
    if not isinstance(script, str) or "var " not in script:
        return script
    lines = script.split("\n")
    warm = set()
    for line in lines:
        m = re.match(r"^[ \t]*(?:float[ \t]+|int[ \t]+)?([A-Za-z_]\w*)[ \t]*=(?!=)[ \t]*(.+)$", line.split("//", 1)[0])
        if m and not line.lstrip().startswith("var") and _WARMUP_CALL.search(m.group(2)):
            warm.add(m.group(1))
    if not warm:
        return script
    out = []
    for k, line in enumerate(lines):
        out.append(line)
        d = _VAR_DECL.match(line)
        if not d or d.group("type") is None:
            continue
        name, seed = d.group("n"), d.group("e")
        if _WARMUP_CALL.search(seed) or not any(re.search(rf"(?<![\w.]){re.escape(w)}(?![\w(])", seed) for w in warm):
            continue
        if re.search(rf"(?m)^[ \t]*{re.escape(name)}[ \t]*:=[ \t]*na[ \t]*(?://.*)?$", script):
            continue
        nxt = lines[k + 1] if k + 1 < len(lines) else ""
        if re.match(rf"[ \t]*if[ \t]+na\({re.escape(name)}\)", nxt):
            continue
        ind = d.group("ind")
        out += [f"{ind}if na({name})", f"{ind}    {name} := {seed}"]
    return "\n".join(out)


def guard_empty_array_reads(script: Any) -> Any:
    """(rule 16) A read of a possibly-empty array (``array.first/last/get/pop/shift``, function or method form) that no
    enclosing `if` / `while` on its size guards is put under one. Pine v5's `and` evaluates BOTH sides, so
    ``array.size(a) > 0 and array.first(a) > x`` still stops the script on an empty array: an `if` / `while` test
    becomes the lazy arm ``array.size(a) > 0 ? (<test>) : false`` (a leading size test joined by `and` is folded into
    it), a declaration ``x = array.size(a) > 0 ? (<expr>) : na``, and any other statement goes under
    ``if array.size(a) > 0``. Any other script, and a non-string, comes back as it was."""
    if not isinstance(script, str) or not re.search(r"\.(?:first|last|get|pop|shift)\(", script):
        return script
    names = _possibly_empty(script)
    if not names:
        return script
    lines = script.split("\n")
    for _ in range(_GUARD_MAX):
        hit = None
        for i, line in enumerate(lines):
            code = line.split("//", 1)[0]
            if not code.strip() or re.match(r"[ \t]*for\b", code):
                continue
            for m in _ARRAY_READ.finditer(code):
                name = m.group("f") or m.group("g") or m.group("m")
                if name not in names or _size_tested(code, name, m.start(), script):
                    continue
                if _size_guarded(lines, i, name):
                    continue
                hit = (i, name, m.start())
                break
            if hit:
                break
        if hit is None:
            break
        i, name, at = hit
        size = f"array.size({name})"
        line = lines[i]
        h = _HEADER.match(line)
        end = _call_end(line, at) if _GLOBAL_ONLY.match(line) else None
        d = None if h else _DECL.match(line)
        nxt = next((x for x in lines[i + 1:] if x.strip()), "")
        if end is not None:
            lines[i] = f"{line[:at]}({size} > 0 ? {line[at:end]} : na){line[end:]}"
        elif h:
            cond = h.group("cond")
            lead = re.match(rf"(?:array\.size\([ \t]*{name}[ \t]*\)|{name}\.size\([ \t]*\))[ \t]*(?:>[ \t]*0|>=[ \t]*1|!=[ \t]*0)"
                            r"[ \t]+and[ \t]+(?P<rest>.+)$", cond)
            rest = lead.group("rest") if lead and " or " not in lead.group("rest") else cond
            lines[i] = f"{h.group('ind')}{h.group('kw')} {size} > 0 ? ({rest}) : false" + (
                f" {h.group('cm')}" if h.group("cm") else "")
        elif d and not d.group("lhs").lstrip().startswith("["):
            lines[i] = f"{d.group('ind')}{d.group('lhs')} {size} > 0 ? ({d.group('rhs')}) : na" + (
                f" {d.group('cm')}" if d.group("cm") else "")
        elif len(_indent(nxt)) <= len(_indent(line)):
            ind = _indent(line)
            lines[i:i + 1] = [f"{ind}if {size} > 0", f"{ind}    {line[len(ind):]}"]
        else:
            names.discard(name)                  # a line that opens a block of its own: left as written
    return "\n".join(lines)


#: ⭐ ONE SENTENCE PER PITFALL, keyed by the generator's pitfall id (`PITFALL_PROBES`). Printed only
#: while the reference says that pitfall still STANDS (its probe did not run fully).
PITFALL_WORDS: Dict[str, str] = {
    "candle-one-colour": ("For `plotcandle` and `plotbar` write ALL THREE colours (`color`, `wickcolor`, `bordercolor`), each a "
                          "fixed colour, `na`, `color.new(<fixed>, <number>)` or a `?:` of those. A candle that writes only "
                          "`color` is withheld."),
    "drawings-beside-plain-plots": ("When a script makes its drawings from a list or in a loop, PLOT a value taken from that "
                                    "same list or state (`plot(array.get(prices, 3), \"50% level\")`), not only plots of plain "
                                    "formulas: beside plain plots alone, the drawings are not drawn."),
    "fill-with-var": ("Do not use `fill` in a script that carries a value from bar to bar (`var`, `:=`) or loops: that "
                      "script is run bar by bar, and that run does not draw a fill between plots. Plot the lines."),
    "input-time": ("Do not use `input.time`: its default is not held. For a date the member can change, use three "
                   "`input.int` (year, month, day) and compare them with the bar's own `year`, `month` and `dayofmonth`."),
    "no-plot": ("Every script needs at least one `plot` (or `alertcondition`): a script that only draws lines, labels, "
                "boxes or a table is refused. Plot the value the drawings are made from."),
    "hline": ("`hline` is not drawn here yet. For a fixed level, plot a constant instead: "
              "`plot(70, \"Overbought\", color=color.gray)`."),
    "untitled-fill-anchor": ("Give every plot a title, above all one you pass to `fill`: "
                             "`a = plot(x, \"Upper\")`. Two untitled plots kept only to fill between draw nothing."),
}

#: ⭐ STOPS OF THE RUN (`assistantRecipes.json::stops`): what the member's paste check PASSES and the
#: engine then refuses when it computes. One sentence each, printed only while the probe is still refused.
RUN_STOP_WORDS: Dict[str, str] = {
    "running-total": ("Never keep a value since the chart's first bar (a running total, a count of every bar, an "
                      "all-history average or win rate). On a chart whose history does not reach the symbol's first day "
                      "that value depends on where the chart starts, and the engine draws nothing rather than a guess. "
                      "Work statistics over a FIXED window of the last N bars (an `input.int`), in a loop, or with "
                      "`ta.*` functions that take a length. A sum that RESTARTS (each new day, at an anchor date inside "
                      "the chart) is fine."),
    "delete-in-one-call": ("Take a drawing out of a list and delete it in TWO steps: `old = array.shift(marks)` then "
                           "`label.delete(old)` (the same for `array.pop`, `array.remove`, and for lines and boxes). Written "
                           "as one call, `label.delete(array.shift(marks))`, the drawing is deleted and stays in the list: "
                           "the list never shrinks, and a `while` over its size never ends."),
    # ⭐⭐ E101 INTRADAY-HTF: worded for every higher timeframe a read may name, a week, a month, or a longer intraday
    # bar above an intraday chart (`"60"` on a 15 minute chart), each of which shares this newest-bar rule
    "higher-timeframe-newest-bar": ("A higher-timeframe value read with `request.security` (a week, a month, or a longer "
                                    "intraday bar such as 60 minutes on a 15 minute chart) has NO value on the chart's "
                                    "newest bar while that period is still forming, and nothing that reads it ON "
                                    "that bar has one either: `nz(x)` and `na(x) ? x[1] : x` do not rescue it. PLOT such "
                                    "a value as a line (it simply ends one bar early) and say so in `reply`. Do not build "
                                    "a last-bar table, label or level on the value itself."),
    # (its own probe: said only while ONE BAR BACK is blank on the newest bar too)
    "higher-timeframe-one-bar-back": ("Reading that higher-timeframe value one bar back (`x[1]`) does not rescue it "
                                      "either: it is blank on the newest bar too. If a last-bar table, label or level "
                                      "on it is what was asked, say the newest bar cannot show it yet (disposition "
                                      "`unsupported`)."),
    "timestamp-clock": ("Do not use `timestamp(...)`: this chart's exchange zone is not one the engine answers for. "
                        "Compare the bar's own `year`, `month`, `dayofmonth`, `hour` and `minute` with numbers instead."),
}

CONTRACT = """You write ONE complete Pine Script indicator for UCT's chart engine, from a member's plain-words request.

THE RULES
1. Write Pine v5: the first line is `//@version=5`, then `indicator("<name>", overlay=<true|false>)`. Never `strategy(...)`, never `library(...)`, never `import`.
2. Use ONLY the functions, constants, outputs and language features listed in this document. This engine is not TradingView: a built-in that is not listed here is refused, and a script that uses one does not run. If the request cannot be met with what is listed, say so (disposition `unsupported`) and name the closest thing that can be built. Never substitute a different indicator under the same name.
3. UCT's engine checks the script after you write it, and the member is shown the ENGINE's verdict, not yours. Do not claim it runs. In `reply`, say what it draws (each colour and meaning), the numbers you chose, and ONE closing offer. When the script builds only PART of the request (a delivery, a data source or a capability this engine does not have), `reply` names the part left out and why, in one plain sentence: never a silent substitute. {every_condition}
4. Every number a member might want to change is an `input.*` with a title. Every `plot` has a title. {plot_title} {guide_line} {flat_colour}
5. A drawing that shows only the newest state (a summary table, a set of levels, a range box) is made ONCE, kept in a `var` handle, and UPDATED ON EVERY BAR with its setters (`table.cell`, `label.set_xy`, `label.set_text`, `line.set_xy1`, `line.set_xy2`, `box.set_lefttop`, `box.set_rightbottom`). Do not delete and remake it on every bar.{last_bar}
6. Stay inside the limits listed below. A script is at most a few hundred lines. {var_seed}
7. If you are sent an engine refusal for a script you wrote, fix exactly what it names and return the whole corrected script. Do not change what the member asked for to make the refusal go away; if the engine cannot do it, say so.
8. When the request comes with RECIPES, start from the closest one: each is a whole script this engine runs as written and whose numbers were checked. Keep its structure, change what the request needs (the numbers, the condition, the colours, the title), and never import a habit from another platform that the recipe does not use.
9. Say what the script MEANS by a term that has more than one reading (which pivot rule, which window, which average) in `reply`, in plain words. {latest_event} {from_high} {divergence}
10. For a well-known indicator, when this document lists Pine's OWN function for it, CALL that function: do not re-derive its maths by hand. {own_functions}When this document lists none, write the published calculation yourself and say in `reply` which definition you used.
11. Draw ONLY what the member asked for. A request for a count or a signal is that one plot or mark: do not add a label on every event, a summary table, a background colour, extra shapes or an `alertcondition` the request did not name. Each extra is clutter and one more claim to get right. If something more would help, OFFER it in `reply` as its ONE closing offer ("Want each day marked too?") and leave it out of the script. When the request is ONLY a drawing (a box, a line, labels, a table) and names no plotted line, the script is that drawing and nothing more: a script that only draws lines, labels, boxes or a table runs here as it is, so add NO `plot` for it, neither a visible one nor a hidden one with a transparent colour, and say nothing in `reply` about a plot. Never hide a plot the member asked to see.
12. {number_on_bars}
13. {percent_format}
14. {fill_in}
15. {strict_pivot}
16. N BARS, DAYS OR SESSIONS IS N VALUES. "The 20-day average" reads 20 values: the current bar and the 19 before it (ta.sma(x, 20), or a loop over offsets 0 to 19). "The 20 days BEFORE today" is offsets 1 to 20. A loop or a buffer over history runs over exactly N rows; count them before you return the script. {empty_array_loop}
17. {prior_period}
18. {financial_period}"""

#: ⭐ RULE 15: STRICT WORDS ON BOTH SIDES OF A BAR ARE NOT ta.pivothigh (coordinator's ruling, 2026-11-25). cap-03's
#: words ("a swing high is a bar whose high is above the highs of the 3 bars before it and the 3 bars after it") came
#: back live as scripts, 6 of 6 right by the case's rule on the script lane's bars, and 2 of the 6 used
#: `ta.pivothigh(high, 3, 3)` while their reply called the rule "strictly above". The engine's pivothigh is
#: TradingView-exact: it admits a high EQUAL to one of the bars before it. So the reply said something false, and the
#: value is right only where the chart holds no such tie. Rule 10 (call Pine's own function) does not reach this: the
#: member's words are not the function's rule.
STRICT_PIVOT_RULE = (
    "STRICT WORDS ON BOTH SIDES OF A BAR ARE NOT `ta.pivothigh` / `ta.pivotlow`: those admit a bar EQUAL to one of the "
    "bars before it (a pivot high is at least as high as each bar before it and higher than each bar after it). When "
    "the member's words are strict on both sides (\"above the highs of the N bars before it and the N bars after "
    "it\"), write the comparisons yourself, on the bar N back, known on this bar: `high[N] > high[N + k]` and "
    "`high[N] > high[N - k]` for every k from 1 to N (a `for` loop, or one line per k), and `low[N] < ...` for a low. "
    "This comes before rule 10. If you do use `ta.pivothigh` or `ta.pivotlow`, never call its rule strict in `reply`: "
    "say it counts a bar equal to one before it. This rule is ONLY for strict words on both sides: a request for "
    "\"pivot highs\", \"swing highs\" or TradingView's pivots, with no such words, is answered with `ta.pivothigh` / "
    "`ta.pivotlow` themselves (rule 10): they are TradingView's own, and the honest answer to those words.")

#: ⭐⭐ RULE 17 (2026-12-03, frontier F036): A PRIOR DAY'S VALUE FROM `request.security` IS `x[1]` WITH LOOK-AHEAD ON.
#: "Prior day high, low and close lines" on a 5-minute chart came back as `request.security(syminfo.tickerid, "D",
#: high[1])`: with look-ahead off (the default) a daily request on historical intraday bars answers the last daily bar
#: that had closed BEFORE the bar's own day ended, so its `[1]` is the day BEFORE yesterday on every bar but the day's
#: last; TradingView's prior-day idiom is `[1]` with `lookahead = barmerge.lookahead_on` (the `[1]` keeps it off the
#: forming day, so it never repaints). UCT's engine runs that idiom as TradingView does (the runtime lane's previous-day
#: read, `dailyExpressionAbove.test.js`). The shape is also checked after the script is written, as one soft repair
#: (`lookahead_problems`), never a refusal.
PRIOR_PERIOD_RULE = (
    "A PRIOR DAY'S VALUE FROM `request.security` ON A CHART BELOW A DAY IS `x[1]` WITH LOOK-AHEAD ON: "
    "`pdh = request.security(syminfo.tickerid, \"D\", high[1], lookahead = barmerge.lookahead_on)` is the last FINISHED "
    "day's high on every bar of today, and never repaints (the `[1]` keeps it off the forming day). Never write `x[1]` "
    "with look-ahead off (the default): on historical bars that reads the day BEFORE yesterday, two sessions back. Never "
    "write look-ahead on WITHOUT the `[1]`: that is today's forming value. On a daily chart the prior day is the "
    "chart's own `high[1]`, with no `request.security`. This comes before rule 8: a recipe that writes `x[1]` without look-ahead was checked on a daily "
    "chart; below a day add the look-ahead.")

#: ⭐ RULE 18: A FINANCIAL PERIOD IS A CONSTANT, OR A SETTING THAT OFFERS ONLY PERIODS THE ENGINE SERVES (coordinator's
#: ruling, 2026-11-25; the assistant half of finding 2 of the Deepvue import probe). A Deepvue EPS line with a
#: quarterly/annual setting was written three times as `request.financial(..., period)` with `period` an input.string,
#: which the engine refused then. ⭐ TRAIN e98 (E4 x master rule 16, coordinator ruling 2026-11-26): engine 98's E4
#: (#2770) serves that direct form as the member's setting, one read per option (`pineFinancial.js::financialPeriodArms`),
#: so the rule now teaches it, EXACTLY that wide: a constant period, or an `input.string` whose options are only the
#: periods the engine serves (FQ, TTM; FY only for revenue, diluted EPS, net income and free cash flow since
#: fundamentals depth 2026-11-30, so the example stays FQ / TTM). A period computed on each bar, or read from any
#: other variable, is still refused. Pinned against the engine itself
#: (`app/src/components/chart/engine/requestFinancial.periodSetting.test.js`).
FINANCIAL_PERIOD_RULE = (
    "A `request.financial` PERIOD IS A CONSTANT STRING, OR A SETTING THAT OFFERS ONLY PERIODS THE ENGINE SERVES; never "
    "anything wider. Write the period in the call itself (\"FQ\", \"TTM\"), or read it from an `input.string` whose "
    "`options` are only those periods: `period = input.string(\"FQ\", \"Period\", options = [\"FQ\", \"TTM\"])`, "
    "`plot(request.financial(syminfo.tickerid, \"EARNINGS_PER_SHARE_DILUTED\", period))`. A period computed on each bar, "
    "or read from any other variable, is refused, because which figure is read must be known before the script runs. "
    "Offer only periods the engine serves for that figure: when it refuses one (a fiscal-year series it does not hold), "
    "leave that option out and say so in `reply`.")

#: ⭐⭐ RULE 16, ITS LAST SENTENCE (2026-12-10, local rig): A LOOP OVER AN ARRAY'S INDEXES IS GUARDED. `for i = 0 to array.size(a) - 1` on
#: an empty array runs i = 0 and then -1 (Pine counts DOWN to a smaller bound), and `array.get(a, 0)` stops the script on
#: the bars before the first value is pushed. The same guard is put in after the script is written, for a loop the model
#: missed (`guard_empty_array_loops`).
EMPTY_ARRAY_LOOP_RULE = (
    "A loop to `array.size(a) - 1` runs i = 0 and -1 on an EMPTY array (Pine counts down) and `array.get` stops the "
    "script: put it under `if array.size(a) > 0`, or use `for x in a`. The same for `array.first`, `array.last`, "
    "`array.get`, `array.pop` and `array.shift` on an array that can be empty, and Pine's `and` evaluates both sides: "
    "`array.size(a) > 0 and array.first(a) > x` still stops the script. Write `array.size(a) > 0 ? array.first(a) > x : "
    "false`, or read it inside `if array.size(a) > 0`.")

#: ⭐⭐ RULES 3, 4 AND 9, THEIR LAST SENTENCES (2026-12-10, house gallery, 9 failures at master 39245b1cf5): readings the assistant got wrong, each
#: a general rule, never one prompt's answer. anchored-vwap-earnings anchored on the FIRST earnings bar of the chart and
#: said nothing when the symbol (an ETF) had none; high-52w-proximity read `ta.highest(high, 252)[1]`, so a bar AT its
#: high read above 0; a fixed guide was drawn as `plot(0 * close)` (a legend value on every bar); rsi-divergence found
#: its swings on the RSI, not on price; gap-up-volume-box applied `low > high[1]` and the reply never said so; and
#: macd-histogram-regime's colour, a `?:` nested inside the arms of another, is one the chart does not read (its
#: values were drawn in the text colour, four colours asked for, none drawn).
LATEST_EVENT_RULE = (
    "\"Anchor at the latest event\" (the last earnings report, the last pivot, the last gap) is the MOST RECENT bar where "
    "the event fires, moved forward each time it fires again (`var int anchorBar = na`, `if event` then `anchorBar := "
    "bar_index`), never the first one on the chart. When the symbol can have no such event (an ETF or an index has no "
    "earnings) or none is on the chart, draw nothing and say so in `reply`; never fall back silently to another anchor.")
FROM_HIGH_RULE = (
    "Distance from the N-bar high (or low) INCLUDES the current bar unless the member says \"before today\" or "
    "\"prior\": `ta.highest(high, 252)`, never `ta.highest(high, 252)[1]`, so a bar that makes the high reads 0.")
#: ⭐⭐ (2026-12-10, house gallery round 2, weekly-ma-on-daily) A TITLE BUILT FROM A SETTING IS NOT READ: `plot(ma1,
#: str.tostring(l1) + "W SMA")` came out in the legend as "script" and "out2", not "10W SMA" and "40W SMA".
PLOT_TITLE_RULE = (
    "A plot's title is a plain string in quotes (`plot(ma1, \"10W SMA\")`): a title built from a setting "
    "(`str.tostring(len) + \"W\"`) is not read here, and the legend shows a generic name instead.")
GUIDE_LINE_RULE = (
    "A fixed guide line (zero, 70 and 30, a threshold setting) is `hline(level, \"Title\")`. Never `plot(0 * close)` or "
    "`plot(close - close + level)`: that is a plotted series with a value in the legend on every bar.")
DIVERGENCE_RULE = (
    "A divergence compares PRICE swings with the oscillator at the same bars: find the swings on price "
    "(`ta.pivothigh(high, l, r)`, `ta.pivotlow(low, l, r)`) and read the oscillator on those pivot bars (`osc[r]`). "
    "Swings found on the oscillator are another indicator; if you build that, say so in `reply`.")
EVERY_CONDITION_RULE = (
    "`reply` names EVERY condition the script applies, including any you added that the member did not ask for (a "
    "gap that must also clear the prior high, `low > high[1]`; a minimum price; a trend filter). A condition in the "
    "code that `reply` does not name is a hidden change to the member's rule; better still, leave it out.")
#: ⭐⭐ (2026-12-10, house gallery atr-trailing-stop, graded 15) A `var` SEEDED ON BAR 0 FROM A WARM-UP SERIES IS na FOR GOOD:
#: `var float stp = close - m * a` with `a = ta.atr(len)` (na until it has its bars), then `math.max(stp, ...)` kept it na,
#: and the stop drew on 0 of 1,499 bars under a reply that described a working stop. `seed_var_after_warmup` repairs it.
VAR_SEED_RULE = (
    "A `var` seeded from a series that is na while it warms up (`ta.atr`, `ta.ema`, `ta.sma`, a value N bars back) is "
    "seeded on the first bar that series has a value: `var float stp = na` then `if na(stp)` / `stp := close - m * a`, "
    "never only in the `var` line (that runs on bar 0, where the series is na, and `math.max`/`math.min` with na stays "
    "na for good).")
FLAT_COLOUR_RULE = (
    "A colour chosen among several states is ONE flat chain, `a ? x : b ? y : z` (`h >= 0 and up ? strong : h >= 0 ? "
    "pale : not up ? strongRed : paleRed`), never a `?:` inside the arm of another `?:`: the chart does not read a "
    "nested choice and draws the plot in one plain colour.")

#: ⭐ RULE 14: A FIGURE THE MEMBER MUST FILL IN (found by the first full live run of the value cases, 2026-11-22). On
#: the formula door an "average cost" setting was drawn bare: a line at price 0 until filled, squeezing the chart. A
#: script reaches the same shape with `avg = input.float(0, ...)` and `plot(avg)`. The member's own figures are never
#: invented (a default of 0), and a figure at 0 is not drawn.
FILL_IN_RULE = (
    "A FIGURE THE MEMBER MUST FILL IN (shares, an entry, an average cost, a stop): never invent it. Give the "
    "setting a default of 0 and draw NOTHING until it is filled: `plot(avg > 0 ? avg : na)`, and a table cell that "
    "shows it only when it is above 0. A bare `plot(avg)` is a line at price 0 that squeezes the chart. Say in "
    "`reply` that the member's own figures cannot be read here and where to enter them.")

#: ⭐ RULE 13 (coordinator's rulings, 2026-11-22). It was the INTERIM literal-format rule: the engine withheld a
#: `str.tostring` text whose format was not a string literal, so an assistant that BUILT a format from text
#: (`fmt = "#." + str.replace_all(...)`) drew a table of labels and NO VALUES, with no word to the member. Train e95's
#: computed-number-formats unit folds a format made of literals and inputs (an alias, a join, `str.substring` /
#: `str.replace_all` / `str.repeat`, a ternary or `switch` on an input) and names what it still withholds, so that
#: sentence came out in that commit (`tests/test_script_format_is_a_literal.py`, the tripwire it was written for).
#: ⭐ ENGINE 135 prints `format.percent` (`hist-check-39` / `-40`), so "not served yet" came out; what the assistant must
#: know of a percent is how it is WRITTEN: nothing is multiplied, and a `#` before the point drops the zero ("-.76").
PERCENT_FORMAT_RULE = (
    "`str.tostring(x, format.percent)` writes `x` to two decimals with a percent sign and multiplies nothing: 5.25 is "
    "`5.25%`, so multiply a ratio by 100 first. For fixed decimals write `\"0.00\"`: `\"#.00\"` writes 0.5 as `.50`.")

#: ⭐ RULE 12: A NUMBER WRITTEN ON BARS (found by a value check of a live round, 2026-11-22). Asked to "write the
#: count above each bar of the run as a number from 1 to 9", the assistant wrote
#: `plotchar(cnt > 0 ? cnt : na, "Count", "", location.abovebar)`. `plotchar` draws ONE fixed character wherever
#: its series has a value; with an empty character this engine draws its default mark. Every bar of the run got the
#: same mark and no bar got its number. The next round's answer to the same shape used
#: `label.new(bar_index, low, str.tostring(n))` and was right on every bar it was checked on.
NUMBER_ON_BARS_RULE = (
    "A NUMBER WRITTEN ON BARS that changes from bar to bar (a count, a rank, a value) is written with a label, one "
    "per bar: `if n > 0` then `label.new(bar_index, high, str.tostring(n), style = label.style_none, textcolor = "
    "color.green)`, with `max_labels_count = 500` in `indicator(...)`. `plotchar` and `plotshape` draw ONE FIXED "
    "character or text per call, the same on every bar: `plotchar(n, char = \"\")` writes no number at all.")

#: ⚰️ RULE 12 (a value on another timeframe is read AS IT STANDS, a look-back goes INSIDE the request) WAS HERE,
#: 2026-11-22, for nine hours. It shipped with a condition: `j06` ("a table that says whether the close is above the
#: 10 week and the 10 month moving average"), re-recorded live with the rule served, must be RIGHT. It was not.
#: Measured from recorded answers only: the rule changed that script's FORM (`wMA[1]` after the request became the
#: look-back inside it) and not its VALUE (the same two numbers, one period stale on the bar that completes a week
#: or month), and it made no value case right. The cause is not wording: the engine serves no "as it stands" value
#: of a FORMING higher-timeframe bar (G6), so no last-bar table is right on both a live weekday and a finished
#: Friday. `j06` stays recorded WRONG and is an acceptance case of the engine unit that serves that value.
#: What the measurement could NOT see: no recorded script PLOTS a weekly value, so a benefit to plots was never
#: tested. The pending value case `weekly-plot-01` asks exactly that; bring a rule back on what it shows.

#: ⭐⭐ ADMITTED FOR FINISHED BARS ONLY, SAID TO THE ASSISTANT (found live 2026-11-19). The engine admits some
#: capabilities on CLOSED-BAR evidence only (G6, `historyOnly` in the generated reference, held equal to the
#: server's own list): a script that uses one is not drawn bar by bar while the chart's newest bar is forming,
#: which on a live chart is the whole session. Rule 5 used to TEACH `if barstate.islast`, three recipes and three
#: worked examples did it, and every one was proven on a chart whose newest bar had finished: before the open
#: they ran, and all session long a member's chart refused them.
#: {capability: the reads that make a script one, as the rule says them}. A history-only capability must be
#: worded here or be one the assistant is not offered at all (`NOT_FOR_THE_ASSISTANT`); a test holds that, and
#: holds each read named here to the server's own detector.
HISTORY_ONLY_READS: Dict[str, str] = {
    "realtime-state": "`barstate.*` other than `barstate.isfirst`, `last_bar_index`, `last_bar_time`, `timenow`",
}
#: The work that may still wait for the last bar: too slow to repeat on every bar (measured 2026-11-19 on 5,000
#: bars against the engine's one-second run budget: a profile's loops came within a fifth of it, a 500-bar
#: statistics loop went past it).
_LAST_BAR_WORK = "work that loops over past bars on every update (a volume profile, statistics over the last N bars)"
#: What UCT says beside a script that waits for the bar. ⛔ SAID BY THE WINDOW, which knows the lane that draws
#: the script (`authoring/scriptAnswer.js::WAITS_ON_A_LIVE_CHART_LINE`, held equal to this by a test); the
#: server sends only the fact (`script.waits_for_the_bar`, its own detector on THE SCRIPT).
#: ⚰️ It said "drawn when the newest bar closes". On an intraday chart a new bar starts forming the moment one
#: closes, so during the session that moment never comes: the truthful sentence names the close of the session.
FINISHED_BARS_LINE = ("While the market is open this is not drawn: it appears once the chart's newest bar has "
                      "finished, after the close.")


def history_only(ref: Optional[Mapping[str, Any]] = None) -> List[str]:
    """The admitted capabilities admitted for finished bars only, from the generated reference."""
    ref = reference() if ref is None else ref
    return [c for c in ref.get("historyOnly") or [] if isinstance(c, str)]


def _last_bar_said(ref: Optional[Mapping[str, Any]] = None) -> str:
    """The second half of rule 5: what waiting for the last bar costs today, and the one thing that may."""
    reads = [HISTORY_ONLY_READS[c] for c in history_only(ref) if c in HISTORY_ONLY_READS]
    if not reads:
        return f" Do {_LAST_BAR_WORK} once, under `if barstate.islast`."
    return (f" Do not wait for the last bar to draw it: a script that reads where the chart ends ({'; '.join(reads)}) "
            "is drawn only once the chart's newest bar has FINISHED, so on a live chart it shows nothing all session. "
            f"The ONE exception is {_LAST_BAR_WORK}: that is too slow to repeat on every bar, so do it under "
            "`if barstate.islast`.")


def script_capabilities(script: Any) -> Optional[frozenset]:
    """The server's own capability detector on THIS script, run ONCE per script answer: the set answers
    both `waits_for_the_bar` and the admission verdict that rides the answer
    (`runtime_definitions.script_answer_admission`). ``None`` for an unreadable script or a detector that
    raised (the engine's verdict still stands; the window then asks the verdict door as before)."""
    if not isinstance(script, str) or not script.strip():
        return None
    from api.services import pine_capabilities
    try:
        return frozenset(pine_capabilities.capabilities_of(script))
    except Exception:                              # noqa: BLE001 -- the engine's verdict still stands
        return None


def waits_for_the_bar(script: Any, ref: Optional[Mapping[str, Any]] = None,
                      caps: Optional[frozenset] = None) -> bool:
    """Does THIS script use anything admitted for finished bars only, so that the bar-by-bar lane draws it
    only once the chart's newest bar has finished? The server's own capability detector (`caps`: its set when
    the caller already has it, `script_capabilities`), asked about EVERY history-only capability of the
    reference (a script that requests another timeframe or symbol waits exactly as one that reads
    `barstate.islast` does; review 2026-11-19). Whether that delays THIS script depends on the lane that draws
    it, which only the window knows: the window says the sentence, this is the fact. False on an unreadable
    script (which the engine refuses anyway)."""
    worded = set(history_only(ref))
    if not worded or not isinstance(script, str) or not script.strip():
        return False
    if caps is None:
        caps = script_capabilities(script)
    return bool(caps is not None and set(caps) & worded)


#: Pine's own functions for well-known indicators, as candidates for rule 10's examples. ⛔ ONLY the ones
#: the generated reference lists as served are ever named to the assistant (`_own_functions_said`): naming a
#: function this engine refuses would teach a script the engine refuses.
OWN_FUNCTION_CANDIDATES = ("ta.supertrend", "ta.sar", "ta.kc", "ta.kcw", "ta.bb", "ta.bbw", "ta.accdist", "ta.vwap",
                           "ta.cmo", "ta.tsi", "ta.mfi", "ta.cci", "ta.obv", "ta.rsi", "ta.macd", "ta.atr", "ta.stoch",
                           "ta.dmi", "ta.wpr", "ta.hma", "ta.linreg")


#: ⭐ (T4 E2, engine 95, train e95) the event reads the engine serves (`request.earnings` / `.dividends` / `.splits`)
#: are supplied by ONE door, `GET /api/pine/events/<symbol>`, staged by `PINE_EVENTS_SUPPLY_ENABLED`
#: (`pine_events.stage()`). Until it is `all` a member's chart answers "earnings data is not available on this chart
#: yet", so the assistant is never handed them and the gap stays a gap: the stage the door reads is the one authority.
EVENT_READS = ("request.earnings", "request.dividends", "request.splits")
EVENTS_DARK_GUARD = "other-symbol:event-not-available"


def events_open_to_members() -> bool:
    """Does the events door answer every paid member (`PINE_EVENTS_SUPPLY_ENABLED=all`)? Read per call."""
    from api.services import pine_events
    return pine_events.stage() == "all"


#: ⭐ (T4 F1b, engine 95, train e95) `request.financial` is supplied by ONE door, `GET /api/pine/financial/<symbol>`,
#: staged by `PINE_FINANCIAL_SUPPLY_ENABLED` (`pine_financial.stage()`): the assistant is handed it only while that door
#: answers every paid member, and its gap stays a gap until then. Its figures are UCT data from company filings.
FINANCIAL_READS = ("request.financial",)
FINANCIAL_DARK_GUARD = "other-symbol:financial-not-available"


def financial_open_to_members() -> bool:
    """Does the financial door answer every paid member (`PINE_FINANCIAL_SUPPLY_ENABLED=all`)? Read per call."""
    from api.services import pine_financial
    return pine_financial.stage() == "all"


#: ⭐⭐ (T4 B2, engine 95, train e95) TradingView's `USI:` breadth spellings the engine serves from UCT's own breadth
#: counts are supplied by ONE door, `GET /api/pine/breadth/<spelling>` (B1), staged by `PINE_BREADTH_SUPPLY_ENABLED`
#: (`pine_breadth.stage()`), and each spelling is served only once its capture witnesses it (`requestWitnesses.json`
#: rows of kind `breadth`, the engine's one authority, read here as data). The assistant is handed a spelling only
#: while BOTH hold (the E2 pattern): below `all` a member's chart answers "UCT breadth data is not available on this
#: chart yet", so the gap stays a gap.
BREADTH_DARK_GUARD = "other-symbol:breadth-not-available"
WITNESSES_PATH = Path(__file__).resolve().parents[2] / "app" / "src" / "components" / "chart" / "engine" / "requestWitnesses.json"
BREADTH_WORDS = "UCT breadth data (our own counts), not the exchange's official figures"
_BREADTH_IN_SOURCE = re.compile(r"(?i)[\"']\s*USI\s*:")


def breadth_open_to_members() -> bool:
    """Does the breadth door answer every paid member (`PINE_BREADTH_SUPPLY_ENABLED=all`)? Read per call."""
    from api.services import pine_breadth
    return pine_breadth.stage() == "all"


def breadth_spellings_served(path=None) -> List[str]:
    """The `USI:` spellings the engine serves: the breadth witness rows whose capture is in (`witness` + `captured`)."""
    try:
        rows = json.loads((path or WITNESSES_PATH).read_text(encoding="utf-8")).get("rows") or {}
    except (OSError, ValueError):
        return []
    return sorted(k for k, v in rows.items() if isinstance(v, Mapping) and v.get("kind") == "breadth"
                  and str(v.get("witness") or "").strip() and str(v.get("captured") or "").strip())


def breadth_handed(path=None) -> List[str]:
    """The `USI:` spellings the assistant is handed: served by the engine AND its door open to members, else none."""
    return breadth_spellings_served(path) if breadth_open_to_members() else []


def _values(ref: Mapping[str, Any]) -> List[Mapping[str, Any]]:
    """`ref["values"]`, less the event reads and the financial read while their doors are dark for members."""
    rows = [v for v in ref.get("values") or [] if isinstance(v, Mapping) and isinstance(v.get("name"), str)]
    dark = (() if events_open_to_members() else EVENT_READS) + (() if financial_open_to_members() else FINANCIAL_READS)
    return [v for v in rows if v["name"] not in dark]


def served_names(ref: Optional[Mapping[str, Any]] = None) -> frozenset:
    """The value functions and variables the document lists as served: the SAME rows it prints under
    "VALUE FUNCTIONS AND VARIABLES" (`_values`), so rule 10 can never name one the document does not."""
    ref = reference() if ref is None else ref
    return frozenset(v["name"] for v in _values(ref))


def _own_functions_said(ref: Optional[Mapping[str, Any]] = None) -> str:
    """Rule 10's examples: the candidates this engine serves, or '' when it serves none of them."""
    served = served_names(ref)
    said = [f"`{name}`" for name in OWN_FUNCTION_CANDIDATES if name in served]
    return f"The ones listed here: {', '.join(said)}. " if said else ""


@lru_cache(maxsize=1)
def reference() -> Dict[str, Any]:
    """The generated reference, or {} when it cannot be read (fail closed)."""
    try:
        doc = json.loads(REFERENCE_PATH.read_text(encoding="utf-8"))
    except Exception:                              # noqa: BLE001 -- an unreadable reference is no reference
        return {}
    return doc if isinstance(doc, dict) and doc.get("version") == 1 else {}


def _runs(row: Any) -> bool:
    return isinstance(row, Mapping) and row.get("ok") is True and row.get("state") in RUNS_STATES


def served_outputs(ref: Optional[Mapping[str, Any]] = None) -> List[str]:
    """The output calls whose own probe ran fully on the member's path."""
    ref = reference() if ref is None else ref
    return [o["name"] for o in ref.get("outputs") or [] if _runs(o)]


def worked_examples(ref: Optional[Mapping[str, Any]] = None) -> List[Mapping[str, Any]]:
    """The examples that ran fully. One that did not is never shown to the assistant."""
    ref = reference() if ref is None else ref
    return [e for e in ref.get("examples") or [] if _runs(e) and isinstance(e.get("source"), str)]


def standing_pitfalls(ref: Optional[Mapping[str, Any]] = None) -> List[str]:
    ref = reference() if ref is None else ref
    return [p["id"] for p in ref.get("pitfalls") or [] if isinstance(p, Mapping) and p.get("standing") is True]


def available(ref: Optional[Mapping[str, Any]] = None) -> bool:
    """Is there a document to write from? The reference is readable, it admits the core of the
    language, something can be plotted, and at least one worked example ran."""
    ref = reference() if ref is None else ref
    return bool(ref) and "core" in (ref.get("admitted") or []) and "plot" in served_outputs(ref) \
        and bool(worked_examples(ref))


def _lines(title: str, rows: List[str]) -> List[str]:
    return [f"## {title}", *rows, ""] if rows else []


def contract(ref: Optional[Mapping[str, Any]] = None) -> str:
    """The contract as the assistant reads it: the rules, with rule 10's examples taken from the reference.
    Rule 18 names `request.financial`, so it is there only while the financial door answers every member
    (`financial_open_to_members`): a read whose door is dark is never handed over, in a rule or anywhere else."""
    rules = CONTRACT if financial_open_to_members() else CONTRACT.replace("\n18. {financial_period}", "")
    return (rules.replace("{own_functions}", _own_functions_said(ref)).replace("{last_bar}", _last_bar_said(ref))
            .replace("{number_on_bars}", NUMBER_ON_BARS_RULE)
            .replace("{percent_format}", PERCENT_FORMAT_RULE).replace("{fill_in}", FILL_IN_RULE)
            .replace("{strict_pivot}", STRICT_PIVOT_RULE).replace("{prior_period}", PRIOR_PERIOD_RULE)
            .replace("{financial_period}", FINANCIAL_PERIOD_RULE).replace("{empty_array_loop}", EMPTY_ARRAY_LOOP_RULE)
            .replace("{latest_event}", LATEST_EVENT_RULE).replace("{from_high}", FROM_HIGH_RULE)
            .replace("{plot_title}", PLOT_TITLE_RULE).replace("{guide_line}", GUIDE_LINE_RULE).replace("{divergence}", DIVERGENCE_RULE)
            .replace("{every_condition}", EVERY_CONDITION_RULE).replace("{flat_colour}", FLAT_COLOUR_RULE)
            .replace("{var_seed}", VAR_SEED_RULE))


def document(ref: Optional[Mapping[str, Any]] = None, run_stops: Optional[List[str]] = None) -> str:
    """The assistant's instructions for a script turn. Deterministic: the same reference gives the
    same text (it is sent as a cached system block)."""
    ref = reference() if ref is None else ref
    if not available(ref):
        raise ValueError("the Pine reference is not available: no script turn may be made")
    admitted = list(ref.get("admitted") or [])
    out: List[str] = [contract(ref), ""]

    words = capability_words(ref)
    out += _lines("LANGUAGE YOU MAY USE", [f"- {words[c]}" for c in admitted if c in words])

    out += _lines("WHAT A SCRIPT CAN SHOW", [f"- `{name}`" for name in served_outputs(ref)])

    out += _lines("VALUE FUNCTIONS AND VARIABLES (each with a call the engine accepts)",
                  [f"- `{v['name']}`  e.g. `{v['call']}`" for v in _values(ref)])
    # ⭐⭐ T4 B2 -- only while the breadth door serves members, and only the spellings the engine serves
    out += _lines(f"MARKET BREADTH ({BREADTH_WORDS}; read each as `request.security(<symbol>, \"D\", close)` on a daily, "
                  "weekly or monthly chart)", [f"- `{s}`" for s in breadth_handed()])

    drawing = ref.get("drawing") or {}
    for family in ref.get("families") or []:
        out += _lines(f"DRAWING: {family.upper()}",
                      [f"- `{op['name']}({', '.join(op.get('params') or [])})`" for op in drawing.get(family) or []])
    out += _lines("DRAWING CONSTANTS", [", ".join(f"`{c}`" for c in ref.get("constants") or [])])
    limits = ref.get("limits") or {}
    out += _lines("LIMITS", [f"- {family}: {row['default']} kept by default, at most {row['most']} "
                             f"(declare with `{row['declare']}` in `indicator(...)`)" for family, row in limits.items()]
                  + [f"- a script: at most {SCRIPT_MAX_CHARS:,} characters", f"- {DRAWING_X_RULE}"])

    out += _lines("TEXT", [", ".join(f"`{t}`" for t in ref.get("text") or [])])
    out += _lines("ARRAYS", [", ".join(f"`{a}`" for a in ref.get("arrays") or [])])
    out += _lines("MATRICES", [", ".join(f"`{m}`" for m in ref["matrices"])] if ref.get("matrices") else [])
    out += _lines("COLOURS", [", ".join(f"`{c}`" for c in list(ref.get("colours") or []) + list(ref.get("colourNames") or []))])
    out += _lines("SYMBOL AND BAR STATE", [", ".join(f"`{s}`" for s in list(ref.get("symbol") or []) + list(ref.get("barstate") or []))])

    never = [f"- `{name}` is refused by name" for name in ref.get("refusedNames") or []]
    never += [f"- {PITFALL_WORDS[p]}" for p in standing_pitfalls(ref) if p in PITFALL_WORDS]
    stops = standing_run_stops() if run_stops is None else run_stops
    for s in stops:
        if s in RUN_STOP_WORDS:
            never.append(f"- {RUN_STOP_WORDS[s]}")
        # ⭐ THE WAY THROUGH, said right under the limit it is a way through: only while that limit
        # stands and the probe that would close the way does NOT (`RUN_STOP_RELIEFS`)
        never += [f"- {words}" for closed_by, (limit, words) in RUN_STOP_RELIEFS.items() if limit == s and closed_by not in stops]
    out += _lines("NEVER", never)

    examples: List[str] = []
    for e in worked_examples(ref):
        examples += [f"### {e['title']}", f"Shows: {e['shows']}.", "```pine", e["source"].rstrip("\n"), "```", ""]
    out += _lines("WORKED EXAMPLES (each runs on this engine as written)", examples)
    return "\n".join(out).rstrip("\n") + "\n"


# --------------------------------------------------------------------------- #
# ⭐⭐ (2026-12-04, frontier F025) A SCRIPT THE ASSISTANT WROTE IS CHECKED AS A PROGRAM BEFORE IT IS OFFERED
# --------------------------------------------------------------------------- #
#
# A script stopped inside its first `if`, called `gaptWidthDummy()` (defined nowhere) and drew nothing it described,
# yet passed the first look (size and shape only) and was offered with a reply describing the whole indicator. The
# server holds no Pine compiler (the chart's engine is the one), so this reads the structure a compiler would refuse:
# an unclosed string or bracket, a script that ends inside a statement, a call to a function the script never defines
# and Pine does not have (the closed list of real built-in names, `pineBuiltins.json`, the support loop's own), and a
# script that shows nothing at all. Measured on the committed corpus (266 real scripts) and the worked examples: none of
# these fires on any of them. A NAMESPACED name the list does not hold (`ta.someNewCall`) is only said, never refused:
# the list is not complete for every namespace.
#
# ⛔ ONLY FOR THE ASSISTANT'S OWN ANSWER (the script turn's loop). A member's pasted script keeps the first look alone.
PINE_BUILTINS_PATH = indicator_support.ALLOWLIST_PATH     # the one list the support loop reads too
_PINE_KEYWORDS = frozenset({
    "if", "for", "while", "switch", "and", "or", "not", "import", "export", "type", "var", "varip", "method", "return",
    "else", "to", "by", "in", "true", "false", "na", "int", "float", "bool", "string", "color", "line", "label", "box",
    "table", "array", "matrix", "map", "series", "simple", "const", "input", "enum"})
_PINE_OUTPUTS = re.compile(
    r"\b(?:plot|plotshape|plotchar|plotcandle|plotbar|plotarrow|hline|fill|bgcolor|barcolor|alertcondition|alert|"
    r"(?:line|label|box|table|polyline|linefill)\s*\.\s*new|strategy\s*\.\s*\w+)\s*\(")
_PINE_CALL = re.compile(r"(?<![\w.])([A-Za-z_]\w*(?:[ \t]*\.[ \t]*[A-Za-z_]\w*)*)[ \t]*(?:<[^<>()\n]*>)?[ \t]*\(")
_PINE_DEF = re.compile(r"^\s*(?:export\s+)?(?:method\s+)?([A-Za-z_]\w*)\s*\([^()]*(?:\([^()]*\)[^()]*)*\)\s*=>", re.M)
_PINE_TYPE = re.compile(r"^\s*(?:export\s+)?(?:type|enum)\s+([A-Za-z_]\w*)", re.M)
_PINE_IMPORT = re.compile(r"^\s*import\s+\S+\s+as\s+([A-Za-z_]\w*)", re.M)
_PINE_DANGLING = re.compile(r"(?:=>|[,(\[+\-*/?:=]|\band|\bor)\s*$")


@lru_cache(maxsize=1)
def pine_builtin_names() -> frozenset:
    """The closed list of real Pine built-in names (`pineBuiltins.json`, read by the support loop too)."""
    return frozenset(json.loads(PINE_BUILTINS_PATH.read_text(encoding="utf-8"))["names"])


def _pine_code(src: str) -> Optional[str]:
    """``src`` with `//` comments removed and string contents blanked (quotes kept; a string may run across lines to
    its closing quote), or None when a string never closes."""
    out, i, n = [], 0, len(src)
    while i < n:
        c = src[i]
        if c == "/" and src.startswith("//", i):
            while i < n and src[i] != "\n":
                i += 1
            continue
        if c in "\"'":
            j = i + 1
            while j < n and src[j] != c:
                j += 2 if src[j] == "\\" else 1
            if j >= n:
                return None
            out.append(c + "\n" * src[i + 1:j].count("\n") + c)
            i = j + 1
            continue
        out.append(c)
        i += 1
    return "".join(out)


def _pine_calls(code: str) -> List[str]:
    """Every call's dotted name in ``code`` (spaces taken out), in order."""
    return [re.sub(r"\s+", "", m.group(1)) for m in _PINE_CALL.finditer(code)]


_FUNCTION_HEAD = re.compile(r"^(?:method\s+)?([A-Za-z_]\w*)\s*\([^)]*\)\s*=>\s*$")
_DECLARED = re.compile(r"^(?:var\s+|varip\s+)?(?:[A-Za-z_][\w.]*(?:\[\])?(?:<[^>]*>)?\s+)?([A-Za-z_]\w*)\s*=(?!=)")
_REASSIGN = re.compile(r"(?<![\w.])([A-Za-z_]\w*)\s*:=")


def _function_global_assignments(code: str) -> Optional[Tuple[str, List[str]]]:
    """``(function, [names])`` for the first top-level function whose body reassigns (`:=`) a variable declared at the
    top level and not in the body itself; None when none does. (2026-12-10, slice drawing_set-002.)"""
    lines = code.split("\n")
    top = {m.group(1) for ln in lines if ln and not ln[0].isspace() for m in [_DECLARED.match(ln)] if m}
    i = 0
    while i < len(lines):
        head = _FUNCTION_HEAD.match(lines[i]) if lines[i] and not lines[i][0].isspace() else None
        i += 1
        if not head:
            continue
        body = []
        while i < len(lines) and (not lines[i].strip() or lines[i][0].isspace()):
            body.append(lines[i])
            i += 1
        own = {m.group(1) for ln in body for m in [_DECLARED.match(ln.strip())] if m}
        params = set(re.findall(r"([A-Za-z_]\w*)\s*(?:[,)=])", head.group(0).split("(", 1)[1]))
        hit = [n for ln in body for n in _REASSIGN.findall(ln) if n in top and n not in own and n not in params]
        if hit:
            return head.group(1), list(dict.fromkeys(hit))
    return None


def compile_problem(pine: Any) -> Optional[str]:
    """Why THIS script, as the assistant wrote it, would not compile or would draw nothing, in one sentence for its
    repair; None when its structure holds. (A first look of `script_problem` passed first.)"""
    if not isinstance(pine, str) or not pine.strip():
        return None
    code = _pine_code(pine)
    if code is None:
        return "a string is never closed: the script was cut off. Return the whole script, complete"
    closing = {"(": ")", "[": "]", "{": "}"}
    stack: List[str] = []
    for ch in code:
        if ch in closing:
            stack.append(closing[ch])
        elif ch in ")]}":
            if not stack or stack.pop() != ch:
                return "its brackets do not match: the script does not compile. Return the whole script, complete"
    if stack:
        return "a bracket is never closed: the script was cut off. Return the whole script, complete"
    lines = [ln for ln in code.split("\n") if ln.strip()]
    if lines and (_PINE_DANGLING.search(lines[-1].rstrip()) or re.match(r"\s*(?:if|for|while|switch)\b", lines[-1])):
        return ("it ends inside a statement (its last line is unfinished): the script was cut off. Return the whole "
                "script, complete")
    known = pine_builtin_names()
    defined = set(_PINE_DEF.findall(code)) | set(_PINE_TYPE.findall(code)) | set(_PINE_IMPORT.findall(code))
    undefined = []
    for name in _pine_calls(code):
        if "." in name or name.startswith("__") or name in _PINE_KEYWORDS or name in known or name in defined:
            continue
        undefined.append(name)
    if undefined:
        names = ", ".join(f"`{n}()`" for n in dict.fromkeys(undefined))
        return (f"it calls {names}, which the script never defines and Pine does not have: the script does not "
                f"compile. Define it, or use the built-in that does this")
    reassigned = _function_global_assignments(code)
    if reassigned:
        fn, names = reassigned
        said = ", ".join(f"`{n}`" for n in names)
        return (f"function `{fn}` reassigns {said}, declared outside it: Pine does not compile that (a function may "
                f"only change its own variables). Do the reassignment inline in the `if` block that calls it, or "
                f"return the new values from the function and assign them where it is called")
    if not _PINE_OUTPUTS.search(code):
        return ("it shows nothing: no plot, shape, fill, background, bar colour or drawing. Return the whole script, "
                "with what it draws")
    return None


def unconfirmed_calls(pine: Any) -> List[str]:
    """The namespaced calls of a Pine namespace (``ta.``, ``math.`` ...) that the built-in list does not hold and the
    script does not define: said to the member, never refused (the list is not complete for every namespace)."""
    code = _pine_code(pine) if isinstance(pine, str) else None
    if code is None:
        return []
    known = pine_builtin_names()
    spaces = {n.split(".")[0] for n in known if "." in n}
    defined = set(_PINE_DEF.findall(code)) | set(_PINE_TYPE.findall(code)) | set(_PINE_IMPORT.findall(code))
    out = []
    for name in _pine_calls(code):
        parts = name.split(".")
        if len(parts) < 2 or parts[0] not in spaces or parts[0] in defined or name in known:
            continue
        if any(".".join(parts[:k]) in known for k in range(1, len(parts))):
            continue                                           # a method on a built-in value (box.all.size())
        out.append(name)
    return list(dict.fromkeys(out))


UNCONFIRMED_LINE = ("UCT could not confirm {names} as Pine built-in{s}; the chart's own check decides whether the script "
                    "runs.")


_VERSION_LINE = re.compile(r"\s*//\s*@version\s*=\s*([0-9]+)\s*$")
_DECLARATION = re.compile(r"^\s*(indicator|study|strategy|library)\s*\(", re.M)


#: ⭐⭐ (2026-12-12, pine_edit-006) THE VERSIONS A MEMBER'S OWN SCRIPT MAY DECLARE. The engine reads v6 as it reads v5, but this
#: look wanted v5 of everything: a pasted v6 script (TradingView's default today) was never taken as written but rewritten
#: into v5 by the model, a change to one was told to become v5, and a member who asked for v6 read "UCT's charts run v5".
MEMBER_VERSIONS = ("5", "6")
_SAID_VERSION = re.compile(r"(?:\b(?:pine(?:\s*script)?\s*)?v(?:ersion)?\s*\.?\s*|@version\s*=\s*)([1-6])\b(?![.\d])", re.I)
_TO_VERSION = re.compile(r"\b(?:to|into|in|as|use|using)\s+(?:the\s+)?(?:new(?:est)?\s+|latest\s+)?(?:pine(?:\s*script)?\s*)?"
                         r"(?:v(?:ersion)?\s*\.?\s*|//\s*@version\s*=\s*)([1-6])\b(?![.\d])", re.I)


def version_of(pine: Any) -> Optional[str]:
    """The version a script's own first line declares, or None."""
    lines = pine.splitlines() if isinstance(pine, str) else []
    found = _VERSION_LINE.match(lines[0]) if lines else None
    return found.group(1) if found else None


def wanted_version(words: Any, source: Any = None) -> str:
    """"6" when the member's own words ask for Pine v6 ("convert this v4 script to v6"), or say no version and their script
    (``source``) is v6; else "5", what the assistant writes. ``words`` are theirs alone, never a pasted script's."""
    text = words if isinstance(words, str) else ""
    asked = _TO_VERSION.findall(text) or _SAID_VERSION.findall(text)
    if asked:
        return "6" if asked[-1] == "6" else "5"
    return "6" if version_of(source) == "6" else "5"


V6_TASK = ("\n\nTHIS SCRIPT IS PINE v6. Rule 1's `//@version=5` does not apply to it: its first line is `//@version=6`, and UCT's "
           "charts run v6, so never say otherwise. Every other rule holds. In v6 a `bool` is never `na`, `and` / `or` stop at "
           "the first side that settles them, a number is not read as a `bool`, and `transp=` is gone (`color.new`).")


def script_problem(pine: Any, strategy: bool = False, versions: Sequence[str] = ("5",)) -> Optional[str]:
    """The server's first look at a script the assistant wrote: None when it may go to the
    browser's engine, else one sentence saying what is wrong (sent back to the assistant for a
    repair, never shown to a member as a verdict).

    ⛔ IT DOES NOT JUDGE WHAT THE ENGINE RUNS. Which lane draws a script, and whether the runtime
    lane admits it, are the browser engine's and the admission route's answers (a script the host
    lane draws needs no admission at all, and the server cannot know the lane). Those refusals come
    back as the ENGINE's words. This looks only at size and shape."""
    if not isinstance(pine, str) or not pine.strip():
        return "no script was written"
    if len(pine) > SCRIPT_MAX_CHARS:
        return f"the script is {len(pine):,} characters; the most is {SCRIPT_MAX_CHARS:,}"
    first_line = pine.splitlines()[0] if pine.splitlines() else ""
    version = _VERSION_LINE.match(first_line)
    if version is None or version.group(1) not in versions:
        return f"the first line must be `//@version={versions[0]}`"
    declared = _DECLARATION.search(pine)
    # ⭐ 2026-11-26 (coordinator ruling 1, step 2): on a STRATEGY request the script declares `strategy(...)`, and the
    # browser's gate (`builder/authoring/strategyGate.js`) decides what the broker serves of it. Nowhere else.
    allowed = ("indicator", "strategy") if strategy else ("indicator",)
    if declared is None or declared.group(1) not in allowed:
        return ("the script must declare `strategy(...)` or `indicator(...)` (not a library)" if strategy
                else "the script must declare `indicator(...)` (not a strategy or a library)")
    return None


# --------------------------------------------------------------------------- #
# ⭐ WHAT A MEMBER STILL CANNOT GET: docs/pine/assistant-writes-pine/GAPS.md
# --------------------------------------------------------------------------- #
#
# GENERATED from the engine's own verdict on each gap probe (`assistantGaps.json`, written by the
# browser lane's generator) and the server's admission of whatever the bar-by-bar lane draws.
# ⛔ CAPABILITIES ONLY: a row is something a script cannot do here and what the engine says about
# it. No member's request, no answer and no count from a live round is ever written into it.

GAPS_PATH = REFERENCE_PATH.parent / "assistantGaps.json"
GAPS_DOC = REFERENCE_PATH.parents[5] / "docs" / "pine" / "assistant-writes-pine" / "GAPS.md"
GAP_KIND_TITLES = {
    "output": "What a script can show",
    "calculation": "Calculations",
    "drawing": "Drawings",
    "data": "Data a script can read",
    "language": "Language",
}
NOT_ADMITTED_GUARD = "runtime:not-yet-graded"


@lru_cache(maxsize=1)
def gaps() -> Dict[str, Any]:
    try:
        doc = json.loads(GAPS_PATH.read_text(encoding="utf-8"))
    except Exception:                              # noqa: BLE001
        return {}
    return doc if isinstance(doc, dict) and doc.get("version") == 1 else {}


def gap_rows(doc: Optional[Mapping[str, Any]] = None, admitted: Optional[List[str]] = None) -> List[Dict[str, Any]]:
    """Every probe with what stands in a member's way, or nothing: `{id, kind, cannot, source,
    served, guard, says}`. A probe the engine runs on its bar-by-bar lane is served only when the
    server ADMITS every capability it uses (the browser's generator runs the engine itself; the
    admission is the server's)."""
    from api.services import pine_capabilities
    doc = gaps() if doc is None else doc
    allowed = set(reference().get("admitted") or []) if admitted is None else set(admitted)
    rows = []
    for p in doc.get("probes") or []:
        row = {"id": p["id"], "kind": p["kind"], "cannot": p["cannot"], "source": p["source"], "served": False,
               "guard": None, "says": ""}
        if p.get("runs") is not True:
            row["guard"] = p.get("guard")
            row["says"] = (p.get("why") or p.get("headline") or "").strip()
        elif pine_capabilities._EVENTS_RX.search(p["source"]) and not events_open_to_members():
            # the engine reads it; the door that supplies it is dark for members (`EVENT_READS`)
            row["guard"] = EVENTS_DARK_GUARD
            row["says"] = "the engine reads it, and the data is not available on a member's chart yet"
        elif pine_capabilities._FINANCIAL_RX.search(p["source"]) and not financial_open_to_members():
            # the engine reads it; the door that supplies it is dark for members (`FINANCIAL_READS`)
            row["guard"] = FINANCIAL_DARK_GUARD
            row["says"] = "the engine reads it, and the data is not available on a member's chart yet"
        elif _BREADTH_IN_SOURCE.search(p["source"]) and not breadth_handed():
            # ⭐⭐ T4 B2 -- a `USI:` read: the engine reads it, and the breadth door is dark for members (or the
            # spelling's capture has not landed)
            row["guard"] = BREADTH_DARK_GUARD
            row["says"] = "the engine reads it, and UCT breadth data is not available on a member's chart yet"
        elif p.get("lane") == "runtime":
            missing = sorted(set(pine_capabilities.capabilities_of(p["source"])) - allowed)
            if missing:
                row["guard"] = NOT_ADMITTED_GUARD
                row["says"] = ("the engine runs it bar by bar, and that lane does not admit this for members yet: "
                               + ", ".join(missing))
            else:
                row["served"] = True
        else:
            row["served"] = True
        rows.append(row)
    return rows


def _cell(text: Any) -> str:
    return " ".join(str(text or "").split()).replace("|", "/")


def gaps_document(doc: Optional[Mapping[str, Any]] = None, admitted: Optional[List[str]] = None) -> str:
    """docs/pine/assistant-writes-pine/GAPS.md, as text. Deterministic."""
    rows = gap_rows(doc, admitted)
    out = [
        "# What a member still cannot get from a script",
        "",
        "GENERATED by `python tools/assistant_gaps_build.py` from the engine's own verdict on each gap probe",
        "(`app/src/components/chart/supportLoop/assistantGaps.json`). Do not edit by hand.",
        "",
        "Create Indicator's assistant writes Pine for what a formula cannot hold, and the engine judges the script.",
        "So what stands between a request and an indicator is what the ENGINE does with the script. Each row below is",
        "the smallest script that shows one thing a member might ask for, run through the member's own paste path, and",
        "what the engine said. A row leaves this file by itself the day the engine serves its probe.",
        "",
        "This file holds capabilities only: no member's request, no answer and no count from any live round.",
        "",
    ]
    for kind, title in GAP_KIND_TITLES.items():
        mine = [r for r in rows if r["kind"] == kind and not r["served"]]
        if not mine:
            continue
        out += [f"## {title}", "", "| a member cannot get | what the engine says | refused as | probe |", "|---|---|---|---|"]
        out += [f"| {_cell(r['cannot'])} | {_cell(r['says'])} | `{r['guard'] or 'withheld'}` | `{r['id']}` |" for r in mine]
        out.append("")
    served = [r for r in rows if r["served"]]
    out += ["## Probes the engine serves today", "",
            "Asked the same way, and not a gap: " + (", ".join(f"`{r['id']}` ({_cell(r['cannot'])[0].lower() + _cell(r['cannot'])[1:]})" for r in served) or "none") + ".",
            "", "## The probes", ""]
    for r in rows:
        out += [f"### `{r['id']}`", "", "```pine", r["source"].rstrip("\n"), "```", ""]
    return "\n".join(out).rstrip("\n") + "\n"


# --------------------------------------------------------------------------- #
# ⭐ RECIPES: one proven script per hard request family, handed over by the request's own words
# --------------------------------------------------------------------------- #
#
# `assistantRecipes.json` is GENERATED (the browser lane's generator): each recipe with the paste
# path's verdict and a real compute on both histories. Only a `served` recipe is ever shown, and a
# script turn is handed only the ones its request NAMES (`asks`), so the instructions stay one
# cached document and a request for a zigzag does not pay for a volume profile.

RECIPES_PATH = REFERENCE_PATH.parent / "assistantRecipes.json"
#: How many recipes one request may carry.
RECIPES_MAX = 2
_NOT_A_WORD = re.compile(r"[^a-z0-9%]+")


@lru_cache(maxsize=1)
def _recipes_doc() -> Dict[str, Any]:
    try:
        doc = json.loads(RECIPES_PATH.read_text(encoding="utf-8"))
    except Exception:                              # noqa: BLE001 -- no file, no recipes (the turn still runs)
        return {}
    return doc if isinstance(doc, dict) and doc.get("version") == 1 else {}


def recipes(doc: Optional[Mapping[str, Any]] = None) -> List[Dict[str, Any]]:
    """Every recipe the engine serves today, in the folder's order."""
    doc = _recipes_doc() if doc is None else doc
    return [r for r in doc.get("recipes") or [] if isinstance(r, Mapping) and r.get("served") is True
            and isinstance(r.get("source"), str) and r.get("asks")]


#: ⭐ A WAY THROUGH A LIMIT, RECORDED AS A PROBE TOO (2026-11-19). {the probe that CLOSES the way:
#: (the limit it is a way through, the sentence)}. The sentence is said while the limit stands and the
#: closing probe does not; while both stand the closing probe's own `RUN_STOP_WORDS` sentence is said
#: instead; with the limit gone neither is.
#: ⚰️ The reason it is a probe: the limit's sentence used to say "reading it one bar back does not
#: rescue it". Engine 84 made one bar back draw, and the sentence was false until someone read it.
RUN_STOP_RELIEFS: Dict[str, Tuple[str, str]] = {
    "higher-timeframe-one-bar-back": (
        "higher-timeframe-newest-bar",
        "The way through: that value ONE BAR BACK, `x[1]` read alone (not inside `nz()` or a condition that "
        "also reads `x`), DOES have a value on the newest bar: it is the last finished week or month, except on "
        "the bar that completes one, where it is the period before. When the script needs the value on the last "
        "bar (a table, a label, a level), read `x[1]` and say in `reply` that it shows the last finished period "
        "and moves when the next one starts."),
}


def standing_run_stops(doc: Optional[Mapping[str, Any]] = None) -> List[str]:
    doc = _recipes_doc() if doc is None else doc
    return [s["id"] for s in doc.get("stops") or [] if isinstance(s, Mapping) and s.get("standing") is True]


def _spoken(text: Any) -> str:
    return " " + _NOT_A_WORD.sub(" ", str(text or "").lower()).strip() + " "


def recipes_for(message: Any, limit: int = RECIPES_MAX, doc: Optional[Mapping[str, Any]] = None) -> List[Dict[str, Any]]:
    """The recipes a request names, best first: by the longest of the recipe's phrases the words
    contain (whole words), then by how many of them, then by the folder's order. None when it names
    none."""
    words = _spoken(message)
    scored = []
    for order, r in enumerate(recipes(doc)):
        hits = [a for a in r["asks"] if _spoken(a) in words]
        if hits:
            scored.append((-max(len(a) for a in hits), -len(hits), order, r))
    return [r for *_rank, r in sorted(scored, key=lambda t: t[:3])][:max(0, int(limit))]


# ⭐ IS THIS SCRIPT ONE OF THE VALUE-CHECKED RECIPES? (coordinator's ruling 2026-11-19). A recipe's numbers
# are proven against an independent calculation; a script the assistant wrote from the member's words
# alone runs faithfully and its READING is the assistant's. The member must be told which they got.
#
# ⛔ DECIDED HERE, BY COUNTING, NEVER BY THE ASSISTANT. A script is backed by a recipe when the request
# was HANDED that recipe and the script holds at least `RECIPE_BACKED_SHARE` of the recipe's own tokens,
# in order (comments and the `indicator(...)` line aside). Measured on the first live scripts
# (2026-11-19): a script that is its recipe with settings added scores 0.91 to 1.00; one the assistant
# restructured 0.71; a script against a recipe it has nothing to do with at most 0.58. Both ways of being
# wrong are soft, and the bar is set so the common one is the safe one: a recipe-backed script that says
# "check it" (over-told), never an unchecked one that does not.
RECIPE_BACKED_SHARE = 0.85
#: ⭐⭐ (2026-12-09, communication audit D4) in the first person, and said on the turn that CREATES the script only
UNCHECKED_LINE = "Check a few of its marks against the chart before you trade on it."
_CODE_TOKEN = re.compile(r"[A-Za-z_][A-Za-z0-9_.]*|\d+(?:\.\d+)?|[^\sA-Za-z0-9_]")


def _code_tokens(source: Any) -> List[str]:
    """A script as the tokens that compute: no comments, no `indicator(...)` line (its title is the
    member's), no layout."""
    lines = str(source or "").replace("\r\n", "\n").split("\n")
    code = "\n".join(line.split("//")[0] for line in lines if not line.strip().startswith("indicator("))
    return _CODE_TOKEN.findall(code)


#: ⛔ THE COMPARISON IS BOUNDED (review 2026-11-19). `script` may be a browser-supplied refusal of up to
#: `SCRIPT_MAX_CHARS`, compared before any spend cap is asked; the matcher's cost grows with the product of the
#: two lengths, and a script that is one token repeated twenty thousand times made it seconds of CPU. A script
#: more than this many times the recipe's own length is not "that recipe with settings added" (the measured
#: recipe-backed scripts are 1 to 1.5 times it), so it is not compared at all.
RECIPE_LENGTH_FACTOR = 3
_OWN_CALL = re.compile(r"(?<![\w.])(?:ta|request)\.[a-z_0-9]+")


def _own_calls(source: Any) -> frozenset:
    """The Pine functions a script's maths rests on (`ta.*`, `request.*`), comments aside."""
    code = "\n".join(line.split("//")[0] for line in str(source or "").replace("\r\n", "\n").split("\n"))
    return frozenset(_OWN_CALL.findall(code))


def recipe_share(recipe_source: Any, script: Any) -> float:
    """The share of the recipe's tokens the script holds, in order (0 to 1)."""
    import difflib
    own, got = _code_tokens(recipe_source), _code_tokens(script)
    if not own or not got or len(got) > RECIPE_LENGTH_FACTOR * len(own):
        return 0.0
    blocks = difflib.SequenceMatcher(None, own, got, autojunk=False).get_matching_blocks()
    return sum(b.size for b in blocks) / len(own)


def backed_by(message: Any, script: Any, doc: Optional[Mapping[str, Any]] = None) -> Optional[str]:
    """The id of the value-checked recipe this script IS, or None. Only a recipe this request was
    handed (`recipes_for`) counts: a script cannot be vouched for by a recipe nobody asked about."""
    # ⛔ AND THE SCRIPT STILL CALLS EVERY PINE FUNCTION THE RECIPE'S MATHS RESTS ON (review 2026-11-19). A recipe
    # is handed on one word of its request ("divergence"); the RSI-divergence recipe with `ta.rsi` swapped for
    # `ta.macd` keeps nearly every token and would be vouched for by a check that was made of the RSI's numbers.
    for r in recipes_for(message, doc=doc):
        if not _own_calls(r["source"]) <= _own_calls(script):
            continue
        if recipe_share(r["source"], script) >= RECIPE_BACKED_SHARE:
            return r["id"]
    return None


def said_with_disclosure(said: Any, reference: Optional[str], first: bool = True) -> str:
    """What the member reads beside a script: the assistant's words, and, when no recipe is behind
    the script, UCT's own line saying so. The line is never cut and never said twice.
    ⭐⭐ (2026-12-09, communication audit D4 / D8) said only on the FIRST build (``first``): an edit of a script the
    member was already told about does not repeat it ("hide doji" carried it 27 times). The line has its own
    allowance beyond the reply's limit (`reply_voice.with_line`), so the assistant's sentence is never cut for it."""
    from api.services import reply_voice
    text = str(said or "").strip()
    if reference is not None or UNCHECKED_LINE in text or not first:
        return reply_voice.with_line(text, "", REPLY_MAX_CHARS)
    return reply_voice.with_line(text, UNCHECKED_LINE, REPLY_MAX_CHARS)


def _fit(text: str, room: int) -> str:
    """`text` in at most `room` characters, never cut mid-word (review 2026-11-19: a reply of 500 characters
    was sliced wherever the count fell): whole when it fits; else up to the end of its last sentence when that
    keeps at least half the room; else up to its last whole word, with "..."."""
    if len(text) <= room:
        return text
    cut = text[:room]
    end = max(cut.rfind(mark) for mark in (". ", "! ", "? "))
    if end >= room // 2:
        return cut[:end + 1]
    cut = text[:max(0, room - 3)]
    space = cut.rfind(" ")
    return (cut[:space] if space > 0 else cut).rstrip(" ,;:(") + "..."


#: ⭐⭐ (2026-12-13, set A lane_specific-024 "Pine: make a table that only redraws on the last bar for performance") A LAST-BAR
#: DRAWING THE MEMBER ASKS FOR IS KEPT. Rule 5's "do not wait for the last bar" was read against the ask: the table was
#: written on every bar and the reply said a last-bar table "would leave the table blank on a live chart", which is false
#: for a table (the lanes that draw a lone table are never asked the forming-bar question). Said only to such an ask.
_ASKS_LAST_BAR = re.compile(r"\bbarstate\s*\.\s*islast\b|\b(?:only|just)\s+(?:re-?)?(?:draws?|drawn|updates?|updated|"
                            r"renders?|rendered|runs?)\s+on\s+the\s+last\s+bar\b|\b(?:on\s+)?the\s+last\s+bar\s+only\b", re.I)
LAST_BAR_ASKED_LINE = ("\n\nThe member asks for this to be drawn on the last bar only: do it under `if barstate.islast`, as "
                       "asked. UCT tells the member when it is drawn; do not describe that yourself.")
LAST_BAR_ASKED_REPAIR = ("The member asked for the last-bar redraw: put the drawing's updates under `if barstate.islast` and "
                         "return the WHOLE script. Do not say it is left out, and do not describe when it is drawn.")


def asks_last_bar_only(words: Any) -> bool:
    """Does the member ask for a drawing made on the last bar only (`barstate.islast` by name, or in words)?"""
    return isinstance(words, str) and _ASKS_LAST_BAR.search(words) is not None


def keeps_last_bar(script: Any) -> bool:
    """Does the script do work under `barstate.islast` (its code, never a comment or a string)?"""
    return isinstance(script, str) and re.search(r"\bbarstate\s*\.\s*islast\b",
                                                 _strings_blanked(_code_only(script))) is not None


#: Said under a recipe that does its work on the last bar (`finishedBarsOnly` in the generated file).
LAST_BAR_RECIPE_LINE = ("(This recipe waits for the last bar on purpose: keep its `if barstate.islast`. UCT tells the "
                        "member when it is drawn; do not describe that yourself.)")


def _request_calls(script: Any) -> Optional[List[str]]:
    """Every `request.security(...)` of a script, WHOLE (symbol, timeframe, expression and options), with
    comments and layout aside, sorted. None when one cannot be read to its closing bracket."""
    if not isinstance(script, str):
        return None
    code = _code_only(script)
    blanked = _strings_blanked(code)
    out = []
    for m in _REQUEST_CALL.finditer(blanked):
        depth, i = 1, m.end()
        while i < len(blanked) and depth:
            depth += (blanked[i] == "(") - (blanked[i] == ")")
            i += 1
        if depth:
            return None
        out.append("".join(code[m.start():i].split()))
    return sorted(out)


def recipe_whose_requests_these_are(message: Any, script: Any, doc: Optional[Mapping[str, Any]] = None) -> Optional[str]:
    """The id of the checked recipe this script is backed by AND whose `request.security` calls are EXACTLY
    this script's, or None.

    `backed_by` is a similarity (the script holds 85 percent of the recipe's tokens, in order): right for
    saying which answers were value-checked, too wide for excusing a read. A script that resembles a recipe
    and requests something the recipe does not (one more request, another timeframe, another expression) was
    not checked with that request in it. So the requests are held to IDENTITY: the same calls, whole, the same
    number of times."""
    backed = backed_by(message, script, doc)
    if backed is None:
        return None
    recipe = next((r for r in recipes(doc) if r["id"] == backed), None)
    own = _request_calls(recipe["source"]) if recipe else None
    return backed if own and own == _request_calls(script) else None


def recipes_text(found: List[Mapping[str, Any]]) -> str:
    """The recipes as they ride the request, or '' for none."""
    if not found:
        return ""
    out = ["RECIPES (whole scripts this engine runs as written; start from the closest):"]
    for r in found:
        out += [f"### {r['title']}", f"How it works: {r['shows']}.", "```pine", r["source"].rstrip("\n"), "```"]
        if r.get("finishedBarsOnly") is True:
            out += [LAST_BAR_RECIPE_LINE]
    return "\n".join(out)
