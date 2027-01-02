"""(2027-01-01) A LINE READ FROM A TICKER SETTING IS NAMED BY THE TICKER, NEVER "TICKER 1".

Five holdings came out as five lines called "Ticker 1 contribution" to "Ticker 5 contribution": nobody can read which is which,
on the legend or in the reply. A name that holds the setting's DEFAULT ticker already follows the setting when the member changes
it (`numberSettings.js::nameAtSettings`), so the output is named with that ticker here, with no call.

Only an output's label that says a NUMBERED setting's own label ("Ticker 2", "Stock 3", "Symbol 1") beside more words, only
where every such default is a different ticker, and on an edit only an output the member has not seen yet. Never raises."""
from __future__ import annotations

import re
from typing import Any, Dict

_SETTING = re.compile(r"\{[^{}]*\btype\s*:\s*['\"]symbol['\"][^{}]*\}")
_FIELD = {k: re.compile(r"\b" + k + r"\s*:\s*(['\"])(.*?)\1") for k in ("default", "label")}
_NUMBERED = re.compile(r"^(?:ticker|symbol|stock|name|holding|fund|etf|company|position)\s*#?\d+$", re.I)
_TICKER = re.compile(r"^[A-Z][A-Z0-9.\-]{0,9}$")
_OUTPUTS = re.compile(r"\boutputs\s*:\s*\{")
_LABEL = re.compile(r"(\blabel\s*:\s*)(['\"])(.*?)\2")


def _outputs_span(source: str) -> Any:
    m = _OUTPUTS.search(source)
    if not m:
        return None
    depth = 0
    for i in range(m.end() - 1, len(source)):
        depth += (source[i] == "{") - (source[i] == "}")
        if depth == 0:
            return m.end(), i
    return None


def names(source: str) -> Dict[str, str]:
    """``{setting label: default ticker}`` of the numbered ticker settings; {} where two share a ticker."""
    out: Dict[str, str] = {}
    for m in _SETTING.finditer(source):
        got = {k: rx.search(m.group(0)) for k, rx in _FIELD.items()}
        label, ticker = (got[k].group(2).strip() if got[k] else "" for k in ("label", "default"))
        if _NUMBERED.match(label) and _TICKER.match(ticker):
            out[label] = ticker
    return out if len(set(out.values())) == len(out) else {}


def mended(source: Any, prior: Any = None) -> Any:
    """``source`` with those outputs named by their ticker, or ``source`` as it was."""
    try:
        if not isinstance(source, str):
            return source
        by, span = names(source), _outputs_span(source)
        if not by or not span:
            return source
        seen = {m.group(3) for m in _LABEL.finditer(prior)} if isinstance(prior, str) else set()

        def named(m: "re.Match[str]") -> str:
            label = m.group(3)
            if label in seen:
                return m.group(0)
            for said, ticker in by.items():
                new = re.sub(r"(?<!\w)" + re.escape(said) + r"(?!\w)", ticker, label, flags=re.I)
                if new != label:
                    return m.group(1) + m.group(2) + new + m.group(2)
            return m.group(0)
        return source[:span[0]] + _LABEL.sub(named, source[span[0]:span[1]]) + source[span[1]:]
    except Exception:                                  # noqa: BLE001 -- the names stay as written
        return source
