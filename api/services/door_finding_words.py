"""⭐⭐ (2026-12-21, set m ask M024: "the member is shown the self-check's raw code text (bar.ta.sma('close', 50) ...)")
A FINDING IS SAID TO A MEMBER IN THE MEMBER'S TERMS, NEVER AS CODE.

A finding's ``sentence`` is written once and read twice: by the repair call, where the code is the point ("its lengths
`bar.ta.sma('close', 50)`, ... are fixed in the code"), and by the member, in the reply's "UCT's check on ..." line. The
dock sets no code, so the call's text was shown as words. This module holds the member's wording for the findings whose
sentence carries code or the chart door's own text; `door_self_verify.MEMBER_FACTS` reads `MEMBER_WORDS`, and the
sentence the repair call reads is not touched.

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


#: code -> the member's words (`door_self_verify.MEMBER_FACTS`)
MEMBER_WORDS: Dict[str, Callable[[Any], str]] = {
    "hardcoded-length": hardcoded_length,
    "from-high-lagged": lambda f: FROM_HIGH_SAID,
    "paint-withheld": paint_withheld,
}
#: what these sentences never hold: a call, a member access, an index into a series
CODE_TEXT = re.compile(r"\b[A-Za-z_]\w*\.[A-Za-z_]\w*\(|\b[A-Za-z_]\w*\([^)]*['\"][^)]*\)|\[\d+\]|\bbar\.(?:ta|state|input|data)\b")


def reads_as_code(text: Any) -> bool:
    """Does this text hold code (`CODE_TEXT`)?"""
    return isinstance(text, str) and bool(CODE_TEXT.search(text))
