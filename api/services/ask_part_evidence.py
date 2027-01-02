"""(2026-12-22) WHAT A PART OF AN ASK NAMES THAT A PROGRAM CAN BE SEEN TO LACK.

`ask_parts.missing` judged a part by its words: a part none of whose own words is spelled in the program was "not in the
build" and the turn spent a repair call on it. Measured on 565 rig turns it fired on 57, and in about 46 the draft already
did what the part said: the words left to look for were a behaviour ("only ever moving up"), a colour ("grey otherwise"),
a span of time ("this calendar year"), a figure of speech or a misspelling, none of which a program spells. The repair then
renamed a label or added an output nobody asked for, and once broke the build.

A wording miss alone is no longer a finding. The part must also NAME SOMETHING A PROGRAM DECLARES, and the program must
have none of it:

  * a kind of output or drawing (a table, a box, a text label, a line, a marker, a histogram, shading, a pane of its own);
  * an alert, a setting, an on/off setting;
  * a read the program has to make (volume, the weekly or monthly timeframe);
  * a study by its name (RSI, MACD, ATR, VWAP, Bollinger ...).

A part that names none of these (a rule, a condition, a colour, a count of bars) is left to the build and to the reply:
no repair is spent on it. `absent(part, code)` is the whole test; it reads the program's text and makes no model call.
Kill switch: `DOOR_PART_MISSING_STRICT=off` (the wording test alone, as before). Never raises.
"""
from __future__ import annotations

import os
import re
from typing import Any, List, Tuple

STRICT_ENV = "DOOR_PART_MISSING_STRICT"


def on() -> bool:
    try:
        return (os.environ.get(STRICT_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


def _types(*names: str) -> str:
    return r"type\s*:\s*['\"](?:%s)['\"]" % "|".join(names)


def _fam(said: str, asked: str, shown: str) -> Tuple[str, Any, Any]:
    return said, re.compile(asked, re.I), re.compile(shown, re.I)


_SHAPE = _types("marker", "arrow") + r"|bar\.(?:label|shape)\("
#: (what the repair is told is absent, the part's words that name it, what in a program is one of it)
FAMILIES: Tuple[Tuple[str, Any, Any], ...] = (
    _fam("table", r"\b(?:table|heatmap)\b", r"bar\.table\("),
    # "box size 1%" and "3 box reversal" are point and figure terms, not a drawing
    _fam("box", r"\b(?:box(?:es)?(?!\s+(?:size|reversal))|rectangles?)\b", r"bar\.box\("),
    _fam("text label", r"\b(?:labels?|labell?ed|tag|text)\b",
         _SHAPE + r"|bar\.table\(|" + _types("text") + r"|\b(?:text|char)\s*:"),
    _fam("line", r"\blines?\b", _types("line", "step", "hline", "area") + r"|bar\.(?:line|polyline)\("),
    _fam("marker", r"\b(?:arrows?|dots?|triangles?|diamonds?|markers?)\b", _SHAPE),
    # "mark" and "flag" ask for the event to be shown, in whatever way the build shows events
    _fam("mark for it", r"\b(?:mark|marks|marked|flags?)\b",
         _SHAPE + r"|bar\.(?:table|box|line)\(|" + _types("background", "barcolor")),
    _fam("histogram", r"\bhistograms?\b", _types("histogram") + r"|bar\.(?:box|line|polyline)\("),
    _fam("shading", r"\b(?:background|shade[sd]?|shading|highlight(?:s|ed)?)\b",
         _types("background", "fill", "barcolor", "area") + r"|bar\.(?:box|linefill)\("),
    _fam("fill", r"\b(?:clouds?|fill)\b", _types("fill", "background", "area") + r"|bar\.(?:box|linefill)\("),
    _fam("alert", r"\balerts?\b", r"alert"),
    _fam("on/off setting", r"\b(?:switchable|on/off|toggles?|optional(?:ly)?)\b", _types("bool", "choice") + r"|showWhen"),
    _fam("setting", r"\b(?:settings?|adjustable|editable|configurable)\b", r"inputs\s*:\s*\{\s*[\w'\"]"),
    _fam("pane of its own",
         r"\b(?:(?:separate|own|lower|second|new|sub)[- ]?pane|in a pane|pane below|(?:below|under) the chart)\b",
         r"pane\s*:\s*['\"]own"),
    _fam("volume", r"\bvolume\b", r"vol"),
    # a timeframe, not a span ("monthly options expiration", "how many weeks")
    _fam("weekly timeframe", r"\b(?:weekly\s+(?:charts?|timeframe|bars?|candles?|closes?|data)|on the weekly)\b", r"weekl"),
    _fam("monthly timeframe", r"\b(?:monthly\s+(?:charts?|timeframe|bars?|candles?|closes?|data)|on the monthly)\b", r"month"),
) + tuple(_fam(name.upper() if len(name) <= 4 else name.capitalize(), r"\b%s\b" % name, shown) for name, shown in (
    ("rsi", "rsi"), ("macd", "macd"), ("atr", r"atr|\btr\b|trueRange"), ("adx", r"adx|\bdmi?\b"), ("vwap", "vwap"),
    ("obv", r"obv|balance"), ("cci", "cci"), ("mfi", r"mfi|money\s*flow"), ("ema", "ema"), ("sma", r"sma|avg|average|mean"),
    ("wma", "wma"), ("stochastic", "stoch"), ("bollinger", r"boll|\.bb\(|\bbb\b|stdev|stddev"), ("keltner", r"kelt|\.kc\("),
    ("donchian", r"donch|highest"), ("ichimoku", r"ichi|tenkan|kijun"), ("supertrend", "supertrend"),
))
#: a timeframe is also read by its letter, which only the program's own case tells from a word
_TF_LETTER = {"weekly timeframe": re.compile(r"['\"]\d*W['\"]"), "monthly timeframe": re.compile(r"['\"]\d*M['\"]")}


def named(part: Any) -> List[str]:
    """What this part names that a program declares, in `FAMILIES` order ([] for a rule, a colour, a span of time)."""
    try:
        text = str(part or "")
        return [said for said, asked, _ in FAMILIES if asked.search(text)]
    except Exception:                              # noqa: BLE001
        return []


def absent(part: Any, code: Any) -> List[str]:
    """Of what the part names (`named`), what the program (its comments already cut, its own case kept) has none of.
    [] when the part names nothing a program declares, or everything it names is there. Never raises."""
    try:
        text, program = str(part or ""), str(code or "")
        out: List[str] = []
        for said, asked, shown in FAMILIES:
            if not asked.search(text) or shown.search(program):
                continue
            letter = _TF_LETTER.get(said)
            if letter is not None and letter.search(program):
                continue
            out.append(said)
        return out
    except Exception:                              # noqa: BLE001 -- a check never breaks a turn
        return []
