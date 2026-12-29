"""⭐⭐ (2026-12-11, house gallery round 3) TWO READINGS THE BUILD RULES STATE AND THE MODEL STILL MISSED, CHECKED ON THE
BUILD ITSELF. Each is a general class, and each is ONE finding of the door's self-check (`door_self_verify`), so the
lane's existing one repair carries it back and, unrepaired, the reply's honest line says it:

* FROM THE HIGH (high-52w-proximity, three rounds): "how far the close is below the highest high of the last 252 bars
  (0 means at the high)" was built with `highest(high, 252)[1]` every time, though the rule (`door_build_rules.
  FORMULA_FROM_HIGH_RULE`, `pine_authoring.FROM_HIGH_RULE`) says a distance from the N-bar high includes this bar. A
  window high read one bar back, in a build asked for a DISTANCE from the high or low, with no "prior", "previous",
  "before" or break in the words.
* THE LATEST EVENT (anchored-vwap-earnings, three rounds): "anchor at the most recent earnings report" was built as a
  latch that takes the FIRST event and never moves (JavaScript `if (ev !== null && !s.earn) { s.earn = true ...}`, Pine
  `var bool done = false` / `if ev and not done` / `done := true`). An anchor to "the last / latest / most recent"
  event re-anchors on every new one.

Pure text reads of the built program and the member's words: no model call, NEVER raises (a lint that fails says
nothing)."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Mapping, Sequence, Tuple

#: the words that ask for a DISTANCE from a window's high or low ("below the highest high", "how far from its 52-week
#: high", "% off the high", "proximity to the high")
_DISTANCE = re.compile(
    r"\b(?:below|from|off|under|distance|proximity|close\s+to|near|away\s+from|percent\s+of|%\s+of)\b[^.?!]{0,60}?"
    r"\b(?:high|low)s?\b", re.I)
#: the words that mean the bars BEFORE this one (a break, a prior high): a lag is then what was asked
_PRIOR = re.compile(r"\b(?:prior|previous|before|yesterday|break(?:s|out)?|new\s+(?:high|low)|exceed|surpass|clears?|"
                    r"crosses?|above\s+the\s+(?:highest|high)|below\s+the\s+(?:lowest|low)\s+of\s+the\s+prior)\b", re.I)
#: Pine and JavaScript spellings of a window high or low read one bar back
_PINE_LAGGED = re.compile(r"\bta\.(highest|lowest)\s*\([^()]*\)\s*\[\s*1\s*\]")
_JS_LAGGED = re.compile(r"\bbar\.past\(\s*bar\.ta\.(highest|lowest)\b|\bbar\.ta\.(highest|lowest)\s*\([^()]*,\s*1\s*\)")

#: "the last / latest / most recent <event>" (an anchor that moves with each new event)
_LATEST = re.compile(r"\b(?:last|latest|most\s+recent|newest|current)\s+(?:\w+\s+){0,2}"
                     r"(?:earnings|report|release|event|gap|pivot|swing|signal|cross(?:over)?|breakout|dividend|"
                     r"split|announcement|filing|high|low)\b", re.I)
#: JavaScript: an event latch, a state flag tested false in the event's condition and set true inside it
_JS_LATCH = re.compile(r"if\s*\(([^)]*?)&&\s*!\s*(?:bar\.)?(?:state|s)\.(\w+)\s*\)\s*\{[^}]*?"
                       r"(?:bar\.)?(?:state|s)\.\2\s*=\s*true", re.S)
#: Pine: `var bool <flag> = false` ... `if <cond> and not <flag>` ... `<flag> := true`
_PINE_VAR_FLAG = re.compile(r"(?m)^\s*var\s+bool\s+(\w+)\s*=\s*false\b")

#: ⭐⭐ (2026-12-11, gallery anchored-vwap-earnings graded 45) "an anchored VWAP from the most recent earnings report":
#: an ANCHORED line (not a running value, `data_catalogue.LATEST_REPORT_RULE`) read from the EVERY-report read re-anchors
#: at each report; its fallback `volume >= highest(volume, 63)` re-anchored at every new 63-bar volume high
_ANCHORED = re.compile(r"\b(?:anchor(?:ed|s)?|a?vwap)\b", re.I)
_EACH = re.compile(r"\b(?:each|every|all)\s+(?:\w+\s+){0,2}(?:earnings|reports?|events?)\b", re.I)
_EVERY_REPORT_READ = re.compile(r"\bEV-FRD-D0\b|\bUCT_EARNINGS_DAYS_SINCE\b")
#: ⭐⭐ (2026-12-11, 600 set A drawing_set-023, fix lane G) EVERY EVENT, NOT THE LATEST: "a vertical line at each earnings
#: date and a shaded box over the 5 days after" was built on the LATEST-only read in every run (902e6c JavaScript,
#: 518f57 formula): one report marked in 1,499 bars, and the reply said "each earnings session". The every-report read
#: (EV-FRD-D0, falling back on the session each report becomes known) holds the whole history. Plural event nouns with
#: no "last / latest" read as every event too ("shade earnings days").
_EVENTS_PLURAL = re.compile(r"\bearnings\s+(?:dates|days|sessions|reports|releases|events|gaps|reactions)\b", re.I)
_MOVING_VOLUME_ANCHOR = re.compile(r"volume\s*(?:>=|==)\s*(?:highest|ta\.highest|bar\.ta\.highest)\s*\(\s*['\"]?"
                                   r"(?:bar\.)?volume\b", re.I)
#: ⭐⭐ (2026-12-11, gallery best-of-5: three of five AVWAP builds) a fallback for a LATEST-ONLY read decided early:
#: JavaScript `if (!s.earn && ... && bar.index >= lb - 1)` (a bar count), a formula `na(sym('EV-FRL-D0')) && ...` (true on
#: every bar before the latest report): the fallback drew for years, then the line restarted at the report
_LATEST_ONLY_READ = re.compile(r"\bEV-FRL-D0\b|\bUCT_LATEST_EARNINGS_DAYS_SINCE\b")
#: an `if` whose condition tests a state slot UNSET (`!s.x`, `== null`, `=== undefined`) and compares `bar.index` (a bar
#: count: `bar.index >= lb - 1`, `bar.index === Math.min(...)`, `bar.index >= bar.count - lb`), never `bar.isLast`
_JS_IF_COND = re.compile(r"\bif\s*\(((?:[^()]|\([^()]*\))*)\)")
_JS_UNSET = re.compile(r"!\s*(?:bar\.)?(?:state|s)\.\w+|(?:state|s)\.\w+\s*(?:==|===)\s*(?:null|undefined)")
_JS_BAR_COUNT = re.compile(r"\bbar\.index\s*(?:>=?|===?)")


def _js_early_fallback(source: str) -> bool:
    for m in _JS_IF_COND.finditer(source):
        cond = m.group(1)
        if _JS_UNSET.search(cond) and _JS_BAR_COUNT.search(cond) and "isLast" not in cond:
            return True
    return False


def _tree_early_fallback(envelope: Any) -> bool:
    """A formula patch gates a branch on the latest-only read being empty (`na(sym('EV-FRL-D0', x)) && ...`): true on
    every bar before the latest report, so a fallback there fires long before the symbol is known to have none."""
    def latest_na(n: Any) -> bool:
        if not (isinstance(n, Mapping) and n.get("type") == "call" and n.get("name") == "na"):
            return False
        a = (n.get("args") or [None])[0]
        return isinstance(a, Mapping) and a.get("type") == "sym" and _LATEST_ONLY_READ.search(str(a.get("value") or ""))

    def walk(n: Any) -> bool:
        if isinstance(n, list):
            return any(walk(x) for x in n)
        if not isinstance(n, Mapping):
            return False
        if n.get("type") == "op" and n.get("name") == "&&" and any(latest_na(a) for a in (n.get("args") or [])):
            return True
        return any(walk(v) for v in n.values() if isinstance(v, (list, Mapping)))
    return walk((envelope or {}).get("ops") if isinstance(envelope, Mapping) else None)


EACH_EVENT_REPAIR = (
    "EACH / EVERY earnings report is marked on every report in the chart's history: read the EVERY-report read "
    "(EV-FRD-D0, UCT_EARNINGS_DAYS_SINCE: the session where it is lower than the bar before is a report session), never "
    "the latest-only read (EV-FRL-D0, UCT_LATEST_EARNINGS_DAYS_SINCE), which is empty before the newest report and so "
    "marks one report only. The reply never says 'each' over a build that marks one.")

ANCHOR_LATEST_REPAIR = (
    "An anchored line from the LATEST event is ONE line from that one anchor: read the latest-only read (EV-FRL-D0, "
    "UCT_LATEST_EARNINGS_DAYS_SINCE), never the every-report one, so it never restarts at older reports; a fallback anchor "
    "is the ONE largest-volume bar of the window, fixed once (never `volume >= highest(volume, N)`, which moves to every "
    "new high), and the reply says when the fallback is used. Never draw the fallback as a placeholder on the bars "
    "before the event arrives: those bars hold no value. For the latest-only read the fallback fires only when the "
    "symbol has NO report at all, decided on the LAST bar (the read still empty there), never by a bar count.")

FROM_HIGH_REPAIR = (
    "A distance from the N-bar high (or low) includes THIS bar unless the member said \"prior\" or \"before today\": "
    "read the window high on this bar (highest(high, N), never highest(high, N)[1]), so a bar that makes the high reads "
    "0 as the member asked.")
#: ⭐ (2026-12-11, gallery blind grade b32a7a, coordinator ruling) an ANCHORED line from the latest event is ONE line
#: from the newest event, never restarted at each older one (`ANCHOR_LATEST_REPAIR`); this repair names that
LATEST_EVENT_REPAIR = (
    "\"The last / most recent\" event is the NEWEST one, never a flag that takes the FIRST event on the chart and "
    "stops: anchor on the latest event's own read (EV-FRL-D0, UCT_LATEST_EARNINGS_DAYS_SINCE: its first known bar IS the "
    "latest report), one line from there, the bars before it empty. When the symbol has no such event, draw nothing for "
    "it (or the single stated fallback) and say so.")


#: (slice relative_strength-007, lane_specific-007) A SETTING THE CODE NEVER READS: the reply said "SPY, changeable" over
#: an `idx` input the JavaScript never read (a JavaScript symbol is fixed in `symbols`), and "the level is a setting"
#: over an inert `lvl` input. A setting the member can move that moves nothing is a false claim in the settings panel.
_JS_INPUT = re.compile(r"(?m)^\s*['\"]?(\w+)['\"]?\s*:\s*\{\s*type\s*:\s*['\"]")
_PINE_INPUT = re.compile(r"(?m)^\s*(?:(?:var|const|simple|series|int|float|bool|string|color)\s+)*(\w+)\s*=\s*input(?:\.\w+)?\s*\(")
INERT_SETTING_REPAIR = (
    "Every setting must change what is drawn: read each input where the rule uses it, or remove it. A symbol is not a "
    "setting on the JavaScript lane (its `symbols` list is fixed): name the symbol in the reply as fixed instead.")


def _inputs_block(source: str) -> str:
    m = re.search(r"\binputs\s*:\s*\{", source)
    if not m:
        return ""
    depth, i = 1, m.end()
    while i < len(source) and depth:
        depth += {"{": 1, "}": -1}.get(source[i], 0)
        i += 1
    return source[m.end():i - 1]


def setting_name(lane: str, built: Any, key: str) -> str:
    """A setting as the member sees it in the settings panel: its label in quotes ("Bandwidth"), read off the JS
    `inputs` entry (`label:`) or the Pine `input.*(default, "Title")` / `title =`; the code key in backticks only when
    the script gives none. Never raises."""
    try:
        if isinstance(built, str):
            if lane == "js":
                m = re.search(r"\b" + re.escape(key) + r"\s*:\s*\{([^{}]*)\}", built)
                lab = re.search(r"\blabel\s*:\s*(['\"`])((?:(?!\1).){1,60})\1", m.group(1)) if m else None
            else:
                m = re.search(r"^[ \t]*(?:var\s+)?(?:\w+\s+)?" + re.escape(key) + r"\s*=\s*input(?:\.\w+)?\s*\(([^\n]*)",
                              built, re.M)
                args = m.group(1) if m else ""
                lab = (re.search(r"\btitle\s*=\s*(['\"])((?:(?!\1).){1,60})\1", args)
                       or re.match(r"\s*[^,]+,\s*(['\"])((?:(?!\1).){1,60})\1", args))
            if lab and lab.group(2).strip():
                return f'"{lab.group(2).strip()}"'
    except Exception:                                  # noqa: BLE001 -- the key stands
        pass
    return f"`{key}`"


#: ⭐⭐ (2026-12-15, failure map class 18 HARDCODED: 102 shortfalls in 36 ideas) a helper's LENGTH written as a number in compute
HARDCODED_REPAIR = (
    "WHAT A MEMBER WOULD TUNE IS A SETTING: each length written as a number inside compute (listed above) becomes an int "
    "input labelled as a trader says it ('RSI length'), read as bar.input.<key>, with that number as its default. Change "
    "nothing else.")
def _length_slots() -> Dict[str, int]:
    """Where each `bar.ta` helper takes its LENGTH, counted from 0, read from the helper table the writer is shown
    (`jsLane/helperTable.json`: `sma(src, len)` is 1, `atr(len)` is 0). Derived, so a helper added to the table is
    checked from that day and this file names none."""
    path = Path(__file__).resolve().parents[2] / "app/src/components/chart/engine/jsLane/helperTable.json"
    slots: Dict[str, int] = {}
    for row in json.loads(path.read_text(encoding="utf-8")).get("ta") or []:
        sig = re.fullmatch(r"([A-Za-z]+)\((.*)\)", str(row[0]))
        if not sig:
            continue
        params = [re.split(r"\s*=", part.strip())[0] for part in sig.group(2).split(",")]
        if "len" in params:
            slots[sig.group(1)] = params.index("len")
    return slots


#: helper -> the position of its length argument
_LEN_AT = _length_slots()
_HARD_CALL = re.compile(r"\bbar\.ta\.(?P<fn>[a-z]+)\(\s*(?P<args>[^()]*)\)")


#: ⭐⭐ (2026-12-16, capability J004: "after a morning star, how often is the stock higher 5 days later" was built on a
#: hand-written three-bar test with no gap and no decline before it, so its hit rate counted bars that are not morning
#: stars, though the writer was shown `bar.ta.candles()`) A PATTERN THE CATALOGUE NAMES IS READ FROM THE CATALOGUE.
#: The names come from the tool's own trigger (`helperTable.json` gated.candles.when) less its two general words, so a
#: pattern added there is checked from that day.
_CANDLE_GENERAL = "candlestick|candle patterns?|"


def _named_candle() -> "re.Pattern[str]":
    path = Path(__file__).resolve().parents[2] / "app/src/components/chart/engine/jsLane/helperTable.json"
    when = str(json.loads(path.read_text(encoding="utf-8"))["gated"]["candles"]["when"])
    return re.compile(when[len(_CANDLE_GENERAL):] if when.startswith(_CANDLE_GENERAL) else r"(?!)", re.I)


_NAMED_CANDLE = _named_candle()
#: the member's OWN definition of the pattern (a wick or body measure in the ask): then their rule is the build
_OWN_CANDLE_RULE = re.compile(r"\b(?:wicks?|bod(?:y|ies)|shadows?|tails?|defined\s+as|my\s+(?:own\s+)?(?:definition|rule|version)|"
                              r"i\s+define|meaning\s+(?:a|the)|at\s+least\s+\d|\d+(?:\.\d+)?\s*(?:x|times|%)\s+(?:the|its))\b", re.I)
CANDLE_CATALOGUE_REPAIR = (
    "A CANDLESTICK PATTERN UCT'S CATALOGUE NAMES IS READ FROM IT: take the pattern from bar.ta.candles() "
    "(c.matches.includes('<key>'), keys lower-case with hyphens: 'morning-star', 'hammer', 'bullish-engulfing') and delete "
    "the hand-written open/close/wick test. Change nothing else.")


def handwritten_candle(lane: str, built: Any, words: str) -> bool:
    """A JavaScript build whose ask names a catalogue pattern, gives no definition of its own, and never calls
    `bar.ta.candles`. Never raises (False)."""
    try:
        return (lane == "js" and isinstance(built, str) and bool(_NAMED_CANDLE.search(words))
                and not _OWN_CANDLE_RULE.search(words) and not re.search(r"\bta\s*\.\s*candles\s*\(", _no_comments(built))
                and bool(re.search(r"\bbar\.open\b", built)))
    except Exception:                                  # noqa: BLE001
        return False


def _no_comments(source: str) -> str:
    return re.sub(r"//[^\n]*|/\*.*?\*/", " ", source, flags=re.S)


def hardcoded_lengths(lane: str, source: Any) -> List[str]:
    """The `bar.ta.<helper>(...)` calls inside a JavaScript program's compute whose LENGTH is a bare number (never a
    setting), as "`bar.ta.rsi('close', 14)`", at most 3; a length of 1 or 2 (a bar or two back, structural) is not one.
    [] on any failure, and for any lane but JavaScript."""
    try:
        if lane != "js" or not isinstance(source, str):
            return []
        m = re.search(r"\bcompute\s*\(", source)
        body = re.sub(r"//[^\n]*", "", source[m.start():] if m else "")
        out: List[str] = []
        for c in _HARD_CALL.finditer(body):
            fn, args = c.group("fn"), [a.strip() for a in c.group("args").split(",")]
            at = _LEN_AT.get(fn)
            if at is None or len(args) <= at:
                continue
            if re.fullmatch(r"\d+", args[at]) and int(args[at]) > 2:
                call = f"`{c.group(0)}`"
                if call not in out:
                    out.append(call)
            if len(out) >= 3:
                break
        return out
    except Exception:                                  # noqa: BLE001 -- a lint never breaks a turn
        return []


#: ⭐⭐ (2026-12-21, shortfall triage theme 5 "settings hardcoded": 265 rows in 87 ideas, 53 FAIL items) A NUMBER THE MEMBER
#: NAMED, WRITTEN INTO THE CODE. "only keep the last 20 of them" (pine_edit-D004: `count = 20`), "how far price is from
#: its 52 week high" (pine_edit-D005), "make the line only 4 bars long" (capability-N043), "lines at +10, +20, +30%"
#: (drawing_set-D007), "crosses up through 20" (long_conversation-D001): each built as a bare number, so the member's own
#: number is the one thing on the chart they cannot change. Pine's rule 4 and the JavaScript writer's rules already say a
#: number a member might change is a setting; this checks the build. `hardcoded_lengths` holds a `bar.ta` length; this one
#: holds the member's words.
#: ⛔ PRECISION FIRST (measured on the rig corpus of 2026-12-21, 56,522 builds): a number counts only when the words tie
#: it to a quantity a trader tunes: a unit after it (20 day, 3 bars, 5%, 2 ATR, a 50 EMA, the last 8 quarters) or a
#: comparison or window word before it (above 50, crosses up through 20, last 20, keep 8, RSI 14). Never: a range
#: ("0 to 100", "-3 to -1"), a chart timeframe ("5 minute"), a year or a date, a number of 2 or less, an ordinal, a
#: cycle ("the 4-year cycle"), a number some
#: setting already holds as its default or names in its title, or a number used in the code only as a `* 100` / `/ 100`
#: percent, an index (`a[3]`), a colour's transparency or a drawing's width or size.
#: ⛔⛔ (2026-12-21, rig P5755: pine_edit-D005 went 3 PASS to 3 FAIL) NEVER ON AN EDIT OF A SCRIPT THE MEMBER PASTED. Asked
#: to move a pasted table and add a "52 week high" row, the build wrote the 52 into a per-timeframe ternary; this lint sent
#: it back, the repair turned the length into `math.round(input * 252 / 52)` and a `request.security` conversion, the
#: engine could not run that length and the table cell was lost. An edit keeps the member's structure (`EDIT_SCOPE_RULE`):
#: a pasted script is not linted here at all, and a number used only where the code converts between timeframes
#: (`timeframe.isweekly ? 52 : ...`) or inside a list of three or more numbers (a grid's levels, drawing_set-D007: lifted
#: one by one they became "Level 1 %" ... "Level 7 %") is not a finding on any build.
_PASTED_CODE = re.compile(r"//@version|\bindicator\s*\(|\bstrategy\s*\(|```")
_ASKED_NUM = re.compile(r"(?<![\w.:$#/])[+-]?(\d+(?:\.\d+)?)(?![\w:/]|\.\d)")
_ASKED_RANGE = re.compile(r"[+-]?\d+(?:\.\d+)?\s*%?\s*(?:to|\u2013|\u2014)\s*[+-]?\d+(?:\.\d+)?", re.I)
_ASKED_UNIT = re.compile(
    r"\s*(?:%|-?\s*(?:(?:trading|calendar|market|regular|daily|weekly|monthly)\s+)?(?:days?|bars?|weeks?|months?|quarters?|"
    r"years?|sessions?|periods?|candles?|labels?|lines?|marks?|markers?)\b(?![\w\s-]{0,24}\bcycle)|\s*(?:x\s+)?(?:atrs?|"
    r"emas?|smas?|wmas?|mas?|moving\s+averages?|averages?|sd|std|standard\s+deviations?)\b)", re.I)
_ASKED_BEFORE = re.compile(
    r"(?:\b(?:above|below|over|under|through|beats?|exceeds?|at\s+least|at\s+most|more\s+than|less\s+than|greater\s+than|"
    r"fewer\s+than|than|last|keep|top|first|ema|sma|wma|ma|rsi|atr|length|period|lookback|window|threshold|use|"
    r"change\s+(?:it\s+)?to|set\s+(?:it\s+)?to)\s*|[<>]=?\s*)$", re.I)
_ASKED_TIMEFRAME = re.compile(r"\s*-?\s*(?:min(?:ute)?s?|m|hours?|h|hr|sec(?:ond)?s?)\b", re.I)
#: a keyword argument or option whose number is a drawing's look, never a quantity the member named
_LOOK_KEY = re.compile(r"\b(?:width|size|linewidth|lineWidth|transp|max_\w+|minval|maxval|step|precision|offset|opacity|"
                       r"alpha|z)\s*[:=]\s*-?\s*$")
_CODE_NUM = re.compile(r"(?<![\w.$#])(\d+(?:\.\d+)?)(?![\w.])")
#: a number that is itself an element of a bracketed list (`[30, ...`, `, -10]`, `[[30, '#26a69a'], ...`)
_LIST_ELEMENT = re.compile(r"[\[,]\s*-?\d+(?:\.\d+)?\s*(?=[,\]])")


def _drop_number_lists(body: str) -> str:
    """``body`` with each outermost bracketed list that holds three or more numbers as elements emptied: a grid's or a
    table's levels (`[30, 20, 10, -10, -20]`, `[[30, '#26a69a'], [20, ...]]`), never a one-number index (`a[3]`)."""
    out, i = [], 0
    while i < len(body):
        if body[i] != "[":
            out.append(body[i])
            i += 1
            continue
        depth, j = 0, i
        while j < len(body):
            depth += {"[": 1, "]": -1}.get(body[j], 0)
            if depth == 0 or body[j] == "\n":
                break
            j += 1
        span = body[i:j + 1]
        out.append("[]" if depth == 0 and len(_LIST_ELEMENT.findall(span)) >= 3 else span)
        i = j + 1
    return "".join(out)


def asked_numbers(words: Any) -> List[str]:
    """The numbers the member's own words tie to a tunable quantity (see the block above), as written, in order; the
    text of a script they pasted is not read. [] on any failure."""
    try:
        if not isinstance(words, str):
            return []
        m = _PASTED_CODE.search(words)
        prose = words[:m.start()] if m else words
        ranges = [r.span() for r in _ASKED_RANGE.finditer(prose)]
        out: List[str] = []
        for n in _ASKED_NUM.finditer(prose):
            text, v = n.group(1), float(n.group(1))
            if v <= 2 or (1900 <= v <= 2100 and "." not in text) or any(a <= n.start() < b for a, b in ranges):
                continue
            after, before = prose[n.end():n.end() + 48], prose[max(0, n.start() - 28):n.start()]
            if (_ASKED_TIMEFRAME.match(after) or re.match(r"(?:st|nd|rd|th)\b", after)
                    or (v == 100 and after.lstrip().startswith("%"))):     # "at 100%": a whole, not a threshold
                continue
            if (_ASKED_UNIT.match(after) or _ASKED_BEFORE.search(before.rstrip("+- "))) and text not in out:
                out.append(text)
        return out
    except Exception:                                  # noqa: BLE001
        return []


def _code_numbers(lane: str, source: str) -> List[float]:
    """The bare numbers a program computes with: JavaScript inside compute, Pine outside its `input` and declaration
    lines; comments, strings, colours and the look-only numbers of `_LOOK_KEY` / an index / a `* 100` not read."""
    if lane == "js":
        m = re.search(r"\bcompute\s*\(", source)
        if not m:
            return []
        body = re.sub(r"/\*.*?\*/|//[^\n]*", " ", source[m.start():], flags=re.S)
        body = re.sub(r"`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\\n])*'|\"(?:\\.|[^\"\\\n])*\"", "''", body)
    else:
        keep = [line.split("//", 1)[0] for line in source.splitlines()]
        keep = [c for c in keep if not re.search(r"\binput(?:\.\w+)?\s*\(", c)
                and not re.match(r"\s*(?:indicator|strategy|library)\s*\(", c)]
        body = re.sub(r"\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])*'", "''", "\n".join(keep))
        body = re.sub(r"\bcolor\.(?:new|rgb)\s*\([^()]*(?:\([^()]*\)[^()]*)*\)", "c", body)
    body = re.sub(r"#[0-9A-Fa-f]{6,8}\b", "c", body)
    body = "\n".join("" if "timeframe" in line else line for line in body.split("\n"))   # a timeframe conversion
    body = _drop_number_lists(body)                                                         # a list of levels
    out: List[float] = []
    for n in _CODE_NUM.finditer(body):
        pre, post, v = body[max(0, n.start() - 30):n.start()], body[n.end():n.end() + 3], float(n.group(1))
        if _LOOK_KEY.search(pre) or (re.search(r"\[\s*$", pre) and re.match(r"\s*\]", post)):
            continue
        if v == 100 and (re.search(r"[*/]\s*$", pre) or re.match(r"\s*[*/]", post)):
            continue
        out.append(v)
    return out


def _settings_hold(lane: str, source: str) -> Tuple[set, str]:
    """The numbers the program's settings hold as defaults, and the text of their titles."""
    if lane == "js":
        block = _inputs_block(source)
        return ({abs(float(x)) for x in re.findall(r"\bdefault\s*:\s*-?(\d+(?:\.\d+)?)", block)},
                " ".join(t for _, t in re.findall(r"\blabel\s*:\s*(['\"`])((?:(?!\1).)*)\1", block)))
    lines = [line for line in source.splitlines() if re.search(r"\binput(?:\.\w+)?\s*\(", line.split("//", 1)[0])]
    text = "\n".join(lines)
    return ({abs(float(x)) for x in re.findall(r"\binput(?:\.\w+)?\s*\(\s*(?:defval\s*=\s*)?-?(\d+(?:\.\d+)?)", text)},
            " ".join(t for _, t in re.findall(r"(['\"])((?:(?!\1).)*)\1", text)))


def hardcoded_asked(lane: str, source: Any, words: Any, said: Sequence[str] = ()) -> List[str]:
    """The numbers the member named (`asked_numbers`) that a JavaScript or Pine program writes as a bare number where it
    computes, with no setting holding that number (as its default, or in its title), at most 3, as written; a number
    one of the ``said`` findings already names (`hardcoded_lengths`' calls) is left to that finding. [] on any failure,
    and for the formula lane (its numbers are settings by construction)."""
    try:
        if lane not in ("js", "pine") or not isinstance(source, str):
            return []
        if isinstance(words, str) and _PASTED_CODE.search(words):
            return []                                  # an edit of the member's own pasted script (see above)
        asked = asked_numbers(words)
        if not asked:
            return []
        used = set(_code_numbers(lane, source))
        held, titles = _settings_hold(lane, source)
        out = [t for t in asked if float(t) in used and float(t) not in held
               and not any(re.search(rf"(?<![\w.]){re.escape(t)}(?![\w.]|\.\d)", x) for x in (titles, *said))]
        return out[:3]
    except Exception:                                  # noqa: BLE001 -- a lint never breaks a turn
        return []


#: the repair of a number the member named that the code fixes (`hardcoded_asked`)
HARDCODED_ASKED_REPAIR = (
    "A NUMBER THE MEMBER NAMED IS A SETTING: lift each number listed above to ONE input labelled as a trader says it "
    "('Labels kept', 'Cross level'), whose default is that same number (a whole number stays a whole number: Pine "
    "`input.int`; JavaScript an `inputs` entry read as bar.input.<key>), and put the input exactly where the number stood. "
    "Never work a length out from it (no rounding, scaling, ternary or timeframe conversion of the input). The same digits "
    "used for anything else stay as they are. Change nothing else.")


def inert_settings(lane: str, source: Any) -> List[str]:
    """The settings a script declares and never reads (JavaScript `inputs: {name: {type...}}` without `input.name`;
    Pine `name = input...(` with no other use of `name`), comments not read. [] on any failure."""
    try:
        if not isinstance(source, str):
            return []
        code = "\n".join(line.split("//", 1)[0] for line in source.splitlines())
        if lane == "js":
            block = _inputs_block(code)
            names = [n for n in _JS_INPUT.findall(block)]
            rest = code.replace(block, "")
            # `bar.input.x`, `bar.input['x']`, an alias (`const inp = bar.input` ... `inp.x`) or a destructuring
            # (`const { x, y } = bar.input`) all read it. ⭐⭐ (2026-12-12, canary A2m: 3 of 8 runs of two ideas) the alias is
            # any name in the declaration, not only its first: `const s = bar.state, i = bar.input` was read as no alias,
            # and members were told settings their build uses "change nothing on the chart"
            readers = js_input_readers(rest)
            if readers is None:
                return []                              # read by a computed key, or handed on whole: cannot tell, nothing said
            bar, owners = readers
            unpacked = set()
            for m in re.finditer(r"\{([^{}]*)\}\s*=\s*" + bar + r"\s*\.\s*input\b", rest):
                unpacked |= set(re.findall(r"\b(\w+)\b", m.group(1)))
            # (2026-12-11, lane U) a guide line drawn AT a setting (`price: 'hi'` on an hline) reads it: the chart moves it
            unpacked |= set(re.findall(r"\bprice\s*:\s*['\"](\w+)['\"]", rest))
            # ⭐⭐ (2026-12-16, capability K027: an Ichimoku's "Cloud displacement" was called a setting that "changes nothing"
            # on both turns, and the repair turn was spent on it) an output SHIFTED by a setting (`offset: 'ahead'`,
            # `offset: '-behind'`) reads it: the chart moves the line when the setting changes
            unpacked |= set(re.findall(r"\boffset\s*:\s*['\"]-?(\w+)['\"]", rest))
            # ⭐⭐ (2026-12-22, set n N045: three builds of a line with a solid / dashed / dotted switch were each told their
            # three switches "change nothing on the chart"; the one repair went on them, and a width setting no line read
            # was pushed out of the three named) an output DRAWN ONLY WHILE a true/false setting is on
            # (`showWhen: 'showBand'`) reads it: the chart hides the line when the setting is off. With `price` and
            # `offset` these are the three output options that name a setting (prelude.js `__checkOutputs`).
            unpacked |= set(re.findall(r"\bshowWhen\s*:\s*['\"`](\w+)['\"`]", rest))
            own = "|".join(re.escape(o) for o in owners)
            return [n for n in names if n not in unpacked and not re.search(
                rf"\b(?:{own})\s*(?:\.\s*{n}\b|\[\s*['\"]{n}['\"]\s*\])", rest)]
        if lane == "pine":
            out = []
            for m in _PINE_INPUT.finditer(code):
                n = m.group(1)
                if len(re.findall(rf"\b{re.escape(n)}\b", code)) <= 1:
                    out.append(n)
            return out
    except Exception:                                  # noqa: BLE001
        return []
    return []


def js_input_readers(rest: str) -> "Tuple[str, List[str]] | None":
    """How a JavaScript program's code (``rest``: the program without its ``inputs`` block, comments out) reads its
    settings: ``(bar, owners)``, the pattern of the name compute gives the bar and the names a setting is read through
    (``input`` itself, so ``bar.input.x``, and every alias such as ``const i = bar.input``). None when a key is computed
    (``i['t' + n]``) or the settings are handed on whole (``f(bar.input)``, ``...i``): what is read cannot be told."""
    # ⭐⭐ (2026-12-16, set d picture-D002 / D003 / D006: 4 of 416 live builds) THE BAR IS WHATEVER compute NAMES IT. A
    # short program written `compute(b){const I=b.input ... I.len` was read as no alias, its repair turn was spent
    # on a setting that works, and the member was told it "does nothing when changed".
    named = re.search(r"\bcompute\s*(?::\s*(?:function\s*)?)?\(\s*([A-Za-z_$][\w$]*)", rest)
    bar = r"(?:bar|" + re.escape(named.group(1)) + ")" if named else "bar"
    owners = ["input"] + re.findall(r"\bcompute\s*\(\s*\w+\s*,\s*(\w+)", rest) + re.findall(r"\b(\w+)\s*=\s*" + bar + r"\s*\.\s*input\b(?!\s*[.\[])", rest)
    own = "|".join(re.escape(o) for o in owners)
    # ⭐⭐ (2026-12-20, set N N088: `i['t' + n]` read four "type" choices in a loop, and the member was told they
    # "change nothing on the chart") a key is computed unless it is ONE quoted name and nothing else
    if (re.search(rf"\b(?:{own})\s*\[(?!\s*(['\"])[\w$]*\1\s*\])", rest)
            or re.search(rf"[(,]\s*(?:{bar}\s*\.\s*)?(?:{own})\s*[,)]|\.\.\.\s*(?:{bar}\s*\.\s*)?(?:{own})\b",
                         re.sub(r"\bcompute\s*\([^)]*\)", "", rest))):
        return None
    return bar, owners


def _js_reset(source: str, name: str) -> bool:
    """Is state field ``name`` ever set back (false, null, undefined, 0, or deleted)? Then it is not a latch."""
    n = re.escape(name)
    return bool(re.search(rf"\.\s*{n}\s*=\s*(?:false|null|undefined|0)\b|\bdelete\s+[\w.]*\.{n}\b", source))


def js_set_once(source: str) -> bool:
    """(2026-12-11, gallery rerun) the other spelling of a first-event latch: an anchor set only while it is UNSET
    (`if (ev !== null && s.a === undefined) { s.a = bar.index ... }`), through `bar.state` or any alias of it."""
    owners = ["bar.state", "state"] + re.findall(r"\b(\w+)\s*=\s*bar\s*\.\s*state\b", source)
    own = "|".join(re.escape(o) for o in owners)
    unset = re.compile(rf"(?:{own})\s*\.\s*(\w+)\s*(?:===?\s*(?:undefined|null)|==\s*null)|!\s*(?:{own})\s*\.\s*(\w+)\b")
    for m in re.finditer(r"if\s*\(([^(){}]*(?:\([^()]*\)[^(){}]*)*)\)\s*\{([^}]*)", source):
        cond, block = m.group(1), m.group(2)
        if "&&" not in cond:
            continue                                   # a plain "first time" initialisation, not an event's anchor
        for u in unset.finditer(cond):
            name = u.group(1) or u.group(2)
            if re.search(rf"(?:{own})\s*\.\s*{re.escape(name)}\s*=(?!=)", block) and not _js_reset(source, name):
                return True
    return False


def reads_latest_only(source: str) -> bool:
    """(2026-12-11) Does the program read a series UCT serves for the LATEST event only (`data_catalogue.
    LATEST_REPORT_READ`, EV-FRL-D0, `UCT_LATEST_EARNINGS_DAYS_SINCE`: blank before the latest report)? Its first known bar
    IS the latest event, and anchoring there is the house rule (`LATEST_REPORT_RULE`), never a first-event latch."""
    try:
        from api.services import data_catalogue
        ids = {data_catalogue.LATEST_REPORT_READ, "UCT_LATEST_EARNINGS_DAYS_SINCE"}
    except Exception:                                  # noqa: BLE001
        ids = {"EV-FRL-D0", "UCT_LATEST_EARNINGS_DAYS_SINCE"}
    return any(i in source for i in ids)


#: ⭐⭐ (2026-12-12, the owner's table) the member's words for the day's own low or high: "LOD stop", "low of day", "today's high". Not
#: another day's ("the gap-day low", "yesterday's low", "a 20-day low"), which no bar of today answers
_DAY_EXTREME = re.compile(r"\b(?:LOD|HOD)\b|\b(?:lows?|highs?)\s+of\s+(?:the\s+|today'?s?\s+)?(?:day|session)\b(?!\s+(?:before|after|of))|"
                          r"\b(?:today|the\s+day)(?:'?s|\u2019s)\s+(?:low|high)\b", re.I)
#: on an intraday chart the day's RANGE too (on a daily one "today's range against its 20-day average" is the bar's)
_DAY_RANGE = re.compile(r"\b(?:today|the\s+day)(?:'?s|\u2019s)\s+(?:high[- ]to[- ]low\s+)?range\b|\bdaily\s+range\s+so\s+far\b", re.I)
_OTHER_DAY = re.compile(r"\b(?:prior|previous|yesterday|last|gap|breakout|signal|entry|earnings|same|inside|first|that|each|every)\W+"
                        r"(?:\w+\W+)?(?:day|session)?(?:'?s|\u2019s)?\s*(?:low|high|range)s?\b(?:\s+of\s+(?:the\s+)?day\b)?", re.I)
_ONE_BAR = {"js": re.compile(r"\bbar\.(?:low|high)\b"), "pine": re.compile(r"(?<![.\w\"'])(?:low|high)\b(?!\s*=[^=])"),
            "formula": re.compile(r'"name":\s*"(?:low|high)"')}
_FOLLOWS_DAY = {"js": re.compile(r"\bsession\b|\bbar\.day\b"),
                "pine": re.compile(r"\bsession\.|\btime\s*\(|\btimeframe\.change\b|\brequest\.security\b|\bdayof(?:month|week)\b"),
                "formula": re.compile(r'"(?:session(?:Low|High|first)|regular(?:first|hours)|dayopentime|dayclosetime|openingRange\w+)"')}
DAY_EXTREME_REPAIR = (
    "The low of the day, the high of the day and today's range are the REGULAR SESSION's so far, not the low and high of one bar: on "
    "a 5-minute chart one bar is five minutes. Keep the running low and high of the session on every bar, starting again on the "
    "first regular-hours bar of each day, and use those everywhere the day's low, high or range is meant (a stop at the low of day "
    "and the share count from it included). On a daily chart they are the bar's own, so the same script is right on both.")


def day_from_one_bar(lane: str, built: Any, words: str, tf: Any = None) -> bool:
    """Does the member ask for the day's low, high or (on an intraday chart) range, and the build read one bar's low or high with no
    sign that it follows the day? Never raises (False)."""
    said = _OTHER_DAY.sub(" ", words)
    intraday = isinstance(tf, str) and tf not in ("D", "W", "M")
    if not _DAY_EXTREME.search(said) and not (intraday and _DAY_RANGE.search(said)) or lane not in _ONE_BAR:
        return False
    text = built if isinstance(built, str) else json.dumps((built or {}).get("ops") if isinstance(built, Mapping) else built)
    return bool(_ONE_BAR[lane].search(text)) and not _FOLLOWS_DAY[lane].search(text)


#: ⭐ (2026-12-20, set m M037 / M035: 142 grade notes "the legend shows the phase as a number ('Phase 1') rather than its
#: name") the contract says a state is read by its NAME (`names` on the output) and builds still printed the code
STATE_NAMES_REPAIR = (
    "A STATE IS READ BY ITS NAME: give that output `names` for every value it returns, for example `names: { 1: 'Initial "
    "stop', 2: 'Breakeven', 3: 'Trailing' }`, so the legend prints the name. The script still returns the number. Change "
    "nothing else.")
_STATE_LABEL = re.compile(r"\b(phase|stage|state|regime|mode|status|condition)\b", re.I)
_OUTPUT_KEY = re.compile(r"([A-Za-z_$][\w$]*)\s*:\s*\{")


def _outputs_block(source: str) -> str:
    """The text of a JavaScript build's `outputs: { ... }` object ('' when none)."""
    m = re.search(r"\boutputs\s*:\s*\{", source)
    if not m:
        return ""
    depth, i = 1, m.end()
    while i < len(source) and depth:
        depth += {"{": 1, "}": -1}.get(source[i], 0)
        i += 1
    return source[m.end():i - 1]


def _top_entries(block: str) -> List[tuple]:
    """The `key: { ... }` entries at the top level of an object's text, each body whole (nested objects included)."""
    out, i = [], 0
    while True:
        m = _OUTPUT_KEY.search(block, i)
        if not m:
            return out
        depth, j = 1, m.end()
        while j < len(block) and depth:
            depth += {"{": 1, "}": -1}.get(block[j], 0)
            j += 1
        out.append((m.group(1), block[m.end():j - 1]))
        i = j


def unnamed_states(lane: str, source: Any) -> List[str]:
    """The outputs of a JavaScript build that print a state in the legend as a number: a `value` with `legend: true`, or
    a `line` / `step`, labelled as a phase, stage, state or regime, with no `names`. Their labels, in order."""
    if lane != "js" or not isinstance(source, str):
        return []
    found = []
    for key, body in _top_entries(_outputs_block(_no_comments(source))):
        kind = re.search(r"\btype\s*:\s*['\"](\w+)['\"]", body)
        kind = kind.group(1) if kind else "line"
        shown = (kind == "value" and re.search(r"\blegend\s*:\s*true\b", body)) or kind in ("line", "step")
        label = re.search(r"\blabel\s*:\s*['\"]([^'\"]*)['\"]", body)
        named = label.group(1) if label else key
        if shown and _STATE_LABEL.search(named) and not re.search(r"\bnames\s*:", body):
            found.append(named)
    return found


#: every lint's repair, by code: the ONE list `door_self_verify.repair_note` reads (a lint whose repair the repair note
#: never carried, `fallback-early` / `inert-setting`, reached the model as a bare finding)
REPAIRS: Dict[str, str] = {
    "from-high-lagged": FROM_HIGH_REPAIR,
    "first-event-latch": LATEST_EVENT_REPAIR,
    "anchor-moves": ANCHOR_LATEST_REPAIR,
    "fallback-early": ANCHOR_LATEST_REPAIR,
    "each-reads-latest": EACH_EVENT_REPAIR,
    "inert-setting": INERT_SETTING_REPAIR,
    "hardcoded-length": HARDCODED_REPAIR,
    "hardcoded-asked": HARDCODED_ASKED_REPAIR,
    "day-from-one-bar": DAY_EXTREME_REPAIR,
    "candle-handwritten": CANDLE_CATALOGUE_REPAIR,
    "state-as-number": STATE_NAMES_REPAIR,
}


@dataclass
class Lint:
    code: str
    sentence: str
    repair: str


def asks_each_event(said: str) -> bool:
    """Does the ask want EVERY earnings event marked ("each / every / all earnings", or plural report nouns with no
    "last / latest")? An anchored line from the latest is never this."""
    if _EACH.search(said):
        return True
    return bool(_EVENTS_PLURAL.search(said)) and not _LATEST.search(said)


def _tree_moving_volume(envelope: Any) -> bool:
    """A formula patch compares the bar's volume with its own window high (`volume >= highest(volume, N)`): an anchor
    on it moves to every new volume high."""
    def is_vol(n: Any) -> bool:
        return isinstance(n, Mapping) and n.get("type") == "series" and n.get("name") == "volume"

    def walk(n: Any) -> bool:
        if isinstance(n, list):
            return any(walk(x) for x in n)
        if not isinstance(n, Mapping):
            return False
        args = n.get("args") or []
        if n.get("type") == "op" and n.get("name") in (">=", "==") and len(args) == 2 and is_vol(args[0]):
            h = args[1]
            if (isinstance(h, Mapping) and h.get("type") == "call" and h.get("name") == "highest"
                    and (h.get("args") or [None])[0] is not None and is_vol((h.get("args") or [None])[0])):
                return True
        return any(walk(v) for v in n.values() if isinstance(v, (list, Mapping)))
    return walk((envelope or {}).get("ops") if isinstance(envelope, Mapping) else None)


def _formula_lagged_window(envelope: Any) -> bool:
    """A formula patch reads a window high or low one bar back (`offset 1` over `highest`/`lowest`)."""
    found = False

    def walk(n: Any) -> None:
        nonlocal found
        if found:
            return
        if isinstance(n, list):
            for x in n:
                walk(x)
        elif isinstance(n, Mapping):
            if n.get("type") == "offset" and n.get("value") == 1:
                for a in n.get("args") or []:
                    if isinstance(a, Mapping) and a.get("type") == "call" and a.get("name") in ("highest", "lowest"):
                        found = True
            for v in n.values():
                if isinstance(v, (list, Mapping)):
                    walk(v)
    walk((envelope or {}).get("ops") if isinstance(envelope, Mapping) else None)
    return found


def lints(lane: str, built: Any, words: Any, tf: Any = None) -> List[Lint]:
    """The lint findings for one build (``lane`` formula | pine | js; ``built`` the envelope or the source) against the
    member's ``words``. [] when none, and on any failure."""
    try:
        said = words if isinstance(words, str) else ""
        out: List[Lint] = []
        if _DISTANCE.search(said) and not _PRIOR.search(said):
            lagged = (_formula_lagged_window(built) if lane == "formula"
                      else bool(_PINE_LAGGED.search(built)) if lane == "pine" and isinstance(built, str)
                      else bool(_JS_LAGGED.search(built)) if lane == "js" and isinstance(built, str) else False)
            if lagged:
                out.append(Lint("from-high-lagged", "it reads the window high one bar back ([1]), so a bar at the high "
                                                    "does not read 0 as asked", FROM_HIGH_REPAIR))
        if _LATEST.search(said) and isinstance(built, str) and not reads_latest_only(built):
            latched = False
            if lane == "js":
                # ⭐⭐ (2026-12-20, set N N155) a flag the program sets back (a trade that closes: `s.inTrade = false` on the
                # exit) is a state machine that takes every event, never a first-event latch
                latched = ((any(not _js_reset(built, m.group(2)) for m in _JS_LATCH.finditer(built)))
                           or js_set_once(built))
            elif lane == "pine":
                for m in _PINE_VAR_FLAG.finditer(built):
                    flag = re.escape(m.group(1))
                    if (re.search(rf"\bif\b[^\n]*\band\s+not\s+{flag}\b", built)
                            and re.search(rf"(?m)^\s*{flag}\s*:=\s*true\b", built)
                            and not re.search(rf"(?m)^\s*{flag}\s*:=\s*false\b", built)):
                        latched = True
            if latched:
                out.append(Lint("first-event-latch", "it anchors on the FIRST event and never moves to a newer one, "
                                                     "though the latest one was asked", LATEST_EVENT_REPAIR))
        if asks_each_event(said):
            text = built if isinstance(built, str) else json.dumps(built, ensure_ascii=False)
            if _LATEST_ONLY_READ.search(text) and not _EVERY_REPORT_READ.search(text):
                out.append(Lint("each-reads-latest", "it reads the LATEST-only earnings read, which marks one report, "
                                                     "though every report was asked", EACH_EVENT_REPAIR))
        # (a latched anchor does not move: that build is the first-event latch's finding, never both)
        if (_ANCHORED.search(said) and _LATEST.search(said) and not _EACH.search(said)
                and not any(x.code == "first-event-latch" for x in out)):
            text = built if isinstance(built, str) else json.dumps(built, ensure_ascii=False)
            if (_EVERY_REPORT_READ.search(text) or _MOVING_VOLUME_ANCHOR.search(text)
                    or (not isinstance(built, str) and _tree_moving_volume(built))):
                out.append(Lint("anchor-moves", "its anchor moves to every event (or every new volume high), though one "
                                                "line from the latest was asked", ANCHOR_LATEST_REPAIR))
        if _ANCHORED.search(said) and _LATEST.search(said):
            text = built if isinstance(built, str) else json.dumps(built, ensure_ascii=False)
            early = (_js_early_fallback(built) if lane == "js" and isinstance(built, str)
                     else _tree_early_fallback(built) if lane == "formula" else False)
            if _LATEST_ONLY_READ.search(text) and early:
                out.append(Lint("fallback-early", "its fallback anchor fires before the latest report is known (a bar count "
                                                  "or the read still empty), so it draws for years and then restarts",
                                ANCHOR_LATEST_REPAIR))
        if day_from_one_bar(lane, built, said, tf):
            out.append(Lint("day-from-one-bar", "it takes the day's low or high from one bar, so on an intraday chart it shows that "
                                                "bar's and not the day's", DAY_EXTREME_REPAIR))
        if handwritten_candle(lane, built, said):
            out.append(Lint("candle-handwritten", "it tests the candlestick pattern with its own open/close rule and not "
                                                  "UCT's catalogue, so it can count bars that are not the pattern",
                            CANDLE_CATALOGUE_REPAIR))
        hard = hardcoded_lengths(lane, built)
        if hard:
            out.append(Lint("hardcoded-length", "its length" + ("s " if len(hard) > 1 else " ") + ", ".join(hard)
                            + (" are" if len(hard) > 1 else " is") + " fixed in the code, not a setting", HARDCODED_REPAIR))
        asked = hardcoded_asked(lane, built, said, hard)
        if asked:
            nums = asked[0] if len(asked) == 1 else ", ".join(asked[:-1]) + " and " + asked[-1]
            out.append(Lint("hardcoded-asked", (f"the number {nums} you named is fixed in the code, not a setting" if len(asked) == 1
                                                else f"the numbers {nums} you named are fixed in the code, not settings"),
                            HARDCODED_ASKED_REPAIR))
        inert = inert_settings(lane, built) if lane in ("js", "pine") else []
        if inert:
            # ⭐ (2026-12-14, set d picture-D003) the setting as the member sees it ("Bandwidth"), never its code key (`h`)
            named = [setting_name(lane, built, n) for n in inert[:3]]
            out.append(Lint("inert-setting", "its settings " + ", ".join(named) + " change nothing on the chart"
                            if len(inert) > 1 else f"its setting {named[0]} changes nothing on the chart",
                            INERT_SETTING_REPAIR))
        states = unnamed_states(lane, built)
        if states:
            out.append(Lint("state-as-number", "its " + ", ".join(f"'{x}'" for x in states[:3]) + " shows in the legend as a "
                            "number, not the state's name", STATE_NAMES_REPAIR))
        return out
    except Exception:                                  # noqa: BLE001 -- a lint never breaks a turn
        return []


def text_of(built: Any) -> str:
    """For a log line: the built program or patch as text."""
    return built if isinstance(built, str) else json.dumps(built, ensure_ascii=False)[:2000]
