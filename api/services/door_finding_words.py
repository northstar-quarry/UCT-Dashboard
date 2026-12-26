"""⭐⭐ (2026-12-21, set m ask M024: "the member is shown the self-check's raw code text (bar.ta.sma('close', 50) ...)")
A FINDING IS SAID TO A MEMBER IN THE MEMBER'S TERMS, NEVER AS CODE.

A finding's ``sentence`` is written once and read twice: by the repair call, where the code is the point ("its lengths
`bar.ta.sma('close', 50)`, ... are fixed in the code"), and by the member, in the reply's "UCT's check on ..." line. The
dock sets no code, so the call's text was shown as words. This module holds the member's wording for the findings whose
sentence carries code, the chart door's own text or the check's own vocabulary; `door_self_verify.MEMBER_FACTS` reads
`MEMBER_WORDS`, and the sentence the repair call reads is not touched.

⛔ No function here raises, and none returns code: where a sentence cannot be read, the plain general form is said.
"""
from __future__ import annotations

import re
from typing import Any, Callable, Dict, List, Tuple

#: a `bar.ta` helper as a trader says it; a helper not listed is "lookback" ("the 20-bar lookback")
HELPER_SAID: Dict[str, str] = {
    "sma": "average", "ema": "EMA", "wma": "weighted average", "hma": "Hull average", "vwma": "volume-weighted average",
    "rma": "smoothed average", "alma": "ALMA", "rsi": "RSI", "atr": "ATR", "adr": "ADR", "rvol": "relative volume",
    "bb": "Bollinger Bands", "bbw": "Bollinger Band width", "kc": "Keltner Channel", "kcw": "Keltner Channel width",
    "stoch": "Stochastic", "cci": "CCI", "mfi": "MFI", "wpr": "Williams %R", "cmo": "CMO", "roc": "rate of change",
    "mom": "momentum", "highest": "high", "lowest": "low", "stdev": "standard deviation", "variance": "variance",
    "sum": "sum", "median": "median", "linreg": "regression line", "correlation": "correlation", "zscore": "z-score",
}
HARDCODED_GENERAL = "a length it uses is fixed in the script, not a setting"
_CALL = re.compile(r"\bbar\.ta\.(?P<fn>[A-Za-z]+)\(\s*(?P<args>[^()]*)\)")


def fixed_lengths(sentence: Any) -> List[Tuple[str, str]]:
    """The (length, helper as a trader says it) of each `bar.ta` call a hardcoded-length sentence names, in its order.
    The length is the call's first whole number above 2: the lint names a call only for a bare length above 2
    (`door_lints.hardcoded_lengths`), and what stands before a length is a source, never a number. [] when it names none."""
    out: List[Tuple[str, str]] = []
    try:
        for c in _CALL.finditer(sentence if isinstance(sentence, str) else ""):
            fn = c.group("fn")
            args = [a.strip() for a in c.group("args").split(",")]
            length = next((a for a in args if re.fullmatch(r"\d+", a) and int(a) > 2), None)
            if length is not None and (length, HELPER_SAID.get(fn, "lookback")) not in out:
                out.append((length, HELPER_SAID.get(fn, "lookback")))
    except Exception:                                  # noqa: BLE001
        return []
    return out


def _listed(items: List[str]) -> str:
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + " and " + items[-1]


def hardcoded_length(f: Any) -> str:
    """"the 50, 150 and 200-bar average lengths are fixed in the script, not settings": which number, of what."""
    found = fixed_lengths(getattr(f, "sentence", None))
    if not found:
        return HARDCODED_GENERAL
    names = {name for _, name in found}
    if len(found) == 1:
        # ("the 100-bar lookback", not "the 100-bar lookback length")
        of = found[0][1] if found[0][1] == "lookback" else f"{found[0][1]} length"
        return f"the {found[0][0]}-bar {of} is fixed in the script, not a setting"
    if len(names) == 1:
        return f"the {_listed([n for n, _ in found])}-bar {found[0][1]} lengths are fixed in the script, not settings"
    return f"the {_listed([f'{n}-bar {name}' for n, name in found])} lengths are fixed in the script, not settings"


#: the distance-from-high lint, without the code's "([1])"
FROM_HIGH_SAID = ("it measures from the high of the bars before the current one, so a bar that makes the high "
                  "does not read 0 as asked")

#: a Pine drawing call as the member sees its result
_PAINT_SAID = (("bgcolor", "the background shading"), ("barcolor", "the candle colouring"), ("plotcandle", "the drawn candles"),
               ("plotbar", "the drawn bars"), ("plotshape", "a marker"), ("plotchar", "a marker"), ("plotarrow", "an arrow"),
               ("fill", "a filled area"), ("hline", "a level line"), ("label", "a label"), ("line", "a line"),
               ("box", "a box"), ("table", "a table"), ("plot", "a line"))
WITHHELD_GENERAL = "the chart does not draw part of it"
_CODE_NAME = re.compile(r"`([A-Za-z_.]+)`")


def paint_withheld(f: Any) -> str:
    """"the chart does not draw part of it: the background shading": the part by what the member would see, never
    the chart door's reason ("`bgcolor`'s colour is an expression this door cannot carry yet")."""
    try:
        m = _CODE_NAME.search(getattr(f, "sentence", "") or "")
        name = m.group(1).split(".", 1)[0] if m else ""
        part = next((said for call, said in _PAINT_SAID if name == call), "")
        return f"{WITHHELD_GENERAL}: {part}" if part else WITHHELD_GENERAL
    except Exception:                                  # noqa: BLE001
        return WITHHELD_GENERAL


#: ⭐⭐ (2026-12-22, rig graders: "jargon") THE LINTS WHOSE OWN SENTENCE IS WRITTEN FOR THE REPAIR CALL. Each is the same fact in
#: words a trader reads with no programming: no "bar" where a candle is meant, no "read", "fallback" or "catalogue".
#: the low or high of the day taken from one candle (`door_lints.day_from_one_bar`): asked as the day's, built as one candle's
DAY_FROM_ONE_CANDLE_SAID = ("it takes the day's low or high from a single candle, so on an intraday chart it shows that one "
                            "candle's low or high and not the whole day's")
#: every earnings report was asked, and the build marks the latest one only
EACH_REPORT_SAID = "it marks only the latest earnings report, though every report was asked"
#: a line from the latest report that starts before that report is known
STARTS_EARLY_SAID = ("it starts its line before the latest earnings report is known, so the line runs for years and then "
                     "starts over")
#: a candlestick pattern tested by a rule of the script's own
OWN_CANDLE_RULE_SAID = ("it uses its own rule for the candlestick pattern and not UCT's definition of it, so it can count "
                        "candles that are not the pattern")
PAST_CHANGES_GENERAL = "a line changes its past values when newer candles arrive"
ASKED_NUMBER_GENERAL = "a number you named is fixed in the script, not a setting"


def asked_number(f: Any) -> str:
    """"the number 20 you named is fixed in the script, not a setting": the lint's sentence, "the code" said as the script."""
    said = getattr(f, "sentence", None)
    if not isinstance(said, str) or "you named" not in said or "fixed in the code" not in said or reads_as_code(said):
        return ASKED_NUMBER_GENERAL
    return said.replace("fixed in the code", "fixed in the script")


def past_changes(f: Any) -> str:
    """"`Trend` changes its past values when newer candles arrive": the look-ahead finding without the check's own
    evidence ("(look-ahead: bar 212 reads None with the newer bars and 101.5 without them)")."""
    said = getattr(f, "sentence", None)
    head = said.split(" (look-ahead", 1)[0] if isinstance(said, str) else ""
    if not head.endswith(" changes its past values when newer bars arrive") or reads_as_code(head):
        return PAST_CHANGES_GENERAL
    return head[:-len("bars arrive")] + "candles arrive"


#: ⭐⭐ (2026-12-22, shortfall themes: long_conversation-D004, the crowded-marks offer read as internal wording;
#: capability-N073, the off-screen level named a chart setting and never said what it does) THE TWO OFFERS ABOUT THE
#: LOOK, IN A TRADER'S WORDS. The checks' sentences (`door_self_verify.check_crowded`,
#: `check_level_view`) are kept as written for the trace; these are what the member reads. Every fact stays: the name,
#: the counts, the price and the range on screen, and what the member can do.
#: (2026-12-24, after the master merge) the off-screen level keeps "(low to high), so it is off the chart": that is how
#: `door_reply_lines` knows the sentence as a finding (`_FINDING_ADVICE_RX`) and drops the check's range (`_VIEW_RANGE`).
_CROWDED = re.compile(r"^(`[^`]+`) marks (\d[\d,]*) of (\d[\d,]*) bars\b")
CROWDED_GENERAL = ("it marks many bars in a row; if that looks crowded, ask me to mark only the first bar of each run")
_OFF_VIEW = re.compile(r"^(`[^`]+`) at (\S+) sits (above|below) the bars in view \((\S+) to (\S+)\), ")
OFF_VIEW_GENERAL = ("one of its levels is above or below the candles on screen, so it is off the chart until you zoom out")
#: what the chart setting named in the sentence does (the setting's own description in Chart Settings)
SCALE_SETTING_SAID = ("turn off \"Scale price chart only\" in Chart Settings, which makes the price scale fit this "
                      "indicator as well as the candles")


def marks_crowded(f: Any) -> str:
    """"`Pinch` marks 114 of 260 bars, often several in a row; if that looks crowded, ask me to mark only the first bar
    of each run": the crowded-marks offer without "in runs" and "one mark per occurrence"."""
    m = _CROWDED.match(getattr(f, "sentence", None) or "") if isinstance(getattr(f, "sentence", None), str) else None
    if not m:
        return CROWDED_GENERAL
    return (f"{m.group(1)} marks {m.group(2)} of {m.group(3)} bars, often several in a row; if that looks crowded, "
            "ask me to mark only the first bar of each run")


def level_off_view(f: Any) -> str:
    """"`Slow EMA` at 743.1 is above the candles on screen (701.2 to 711.4), so it is off the chart: zoom out, or turn
    off ...": the off-screen level said plainly, and the chart setting with what it does."""
    m = _OFF_VIEW.match(getattr(f, "sentence", None) or "") if isinstance(getattr(f, "sentence", None), str) else None
    if not m:
        return OFF_VIEW_GENERAL
    return (f"{m.group(1)} at {m.group(2)} is {m.group(3)} the candles on screen ({m.group(4)} to {m.group(5)}), so it "
            f"is off the chart: zoom out, or {SCALE_SETTING_SAID}")


#: code -> the member's words (`door_self_verify.MEMBER_FACTS`)
MEMBER_WORDS: Dict[str, Callable[[Any], str]] = {
    "hardcoded-length": hardcoded_length,
    "from-high-lagged": lambda f: FROM_HIGH_SAID,
    "paint-withheld": paint_withheld,
    "day-from-one-bar": lambda f: DAY_FROM_ONE_CANDLE_SAID,
    "each-reads-latest": lambda f: EACH_REPORT_SAID,
    "fallback-early": lambda f: STARTS_EARLY_SAID,
    "candle-handwritten": lambda f: OWN_CANDLE_RULE_SAID,
    "hardcoded-asked": asked_number,
    "lookahead": past_changes,
    "marks-crowded": marks_crowded,
    "level-off-view": level_off_view,
}
#: ⛔ what no sentence above may hold (`tests/test_member_words_are_plain.py`): the check's own vocabulary. The rail adds
#: every finding's code to these, from `door_self_verify.MEMBER_FACTS`
MACHINE_WORDS = re.compile(r"(?i:\bself-check\b|\blint(?:s|ed|er)?\b|\bbar index\b|\bNaN\b|\bundefined\b|\bnull\b|"
                           r"\bfewest bars\b|\bfallback\b|\bcatalogue\b|\bthe code\b|\blook-?ahead\b)|\bNone\b|\bLATEST\b")


def machine_words(text: Any) -> List[str]:
    """The machine vocabulary in this text (`MACHINE_WORDS`), as found. [] for none, and for no text."""
    return [m.group(0) for m in MACHINE_WORDS.finditer(text)] if isinstance(text, str) else []


#: what these sentences never hold: a call, a member access, an index into a series
CODE_TEXT = re.compile(r"\b[A-Za-z_]\w*\.[A-Za-z_]\w*\(|\b[A-Za-z_]\w*\([^)]*['\"][^)]*\)|\[\d+\]|\bbar\.(?:ta|state|input|data)\b")


def reads_as_code(text: Any) -> bool:
    """Does this text hold code (`CODE_TEXT`)?"""
    return isinstance(text, str) and bool(CODE_TEXT.search(text))
