"""⭐⭐ (2026-11-30) A DATA READ OF ANOTHER SYMBOL: `sym('EV-FRA-D0@NVDA', close)`.

The formula data vocabulary (`engine/ast/formulaDataReads.json`) names each read by a ticker the CHART'S OWN symbol is
read under (`EV-FRA-D0`, the latest reported EPS). A read the vocabulary marks `otherSymbol` (generated:
`pineFinancial.js::financialOtherSymbolServed`, the earnings reports read one report at a time, whose placement does
not depend on the chart's own bars) may also be read for ANOTHER symbol, spelled `<ticker>@<SYMBOL>` (the shape of the
chart-scoped reads, `SECTOR:ETF@AAPL`): the same supply asked for that symbol (`GET /api/pine/financial/<SYMBOL>`),
placed on this chart's bars by the same point-in-time rule.

ONE reading of the spelling for the server (the browser's twin is `ast/parse.js::formulaDataReadOf`): `split` answers
(base, symbol) or None, and `DataReads` is the vocabulary dict that answers `in`, `[]` and `.get` for such a spelling with
the base entry read for that symbol (`ticker`, `symbol`, and its words said of the symbol). Iterating it lists the
vocabulary's own tickers only, so nothing that enumerates the vocabulary changes.
"""
from __future__ import annotations

import re
from typing import Any, Dict, Optional, Tuple

#: The symbol a read of another symbol names: a US listing as the door spells one (`crossContext.json::tickerPattern`).
SYMBOL_RE = r"[A-Z]{1,5}(?:\.[A-Z])?"
SPELLING = re.compile(r"^(.+)@(" + SYMBOL_RE + r")$")


def split(ticker: Any) -> Optional[Tuple[str, str]]:
    """``(base ticker, SYMBOL)`` for a spelling `<base>@<SYMBOL>`, or None."""
    m = SPELLING.match(str(ticker or "").strip().upper())
    return (m.group(1), m.group(2)) if m else None


def entry_for(base: Dict[str, Any], ticker: str, symbol: str) -> Dict[str, Any]:
    """The base entry read for ``symbol``: its ticker, the symbol, and its words said of that symbol."""
    return {**base, "ticker": ticker, "symbol": symbol, "words": f"{symbol}'s {base.get('words') or 'UCT data'}"}


class DataReads(dict):
    """The vocabulary ``{ticker: entry}``, which also answers a read of another symbol (``split``) for a base entry the
    vocabulary marks ``otherSymbol``. Anything else is the plain dict."""

    def _other(self, key: Any) -> Optional[Dict[str, Any]]:
        if not isinstance(key, str) or dict.__contains__(self, key):
            return None
        parts = split(key)
        if parts is None or parts[0] + "@" + parts[1] != key:
            return None
        base = dict.get(self, parts[0])
        if not isinstance(base, dict) or base.get("otherSymbol") is not True:
            return None
        return entry_for(base, key, parts[1])

    def __contains__(self, key: Any) -> bool:
        return dict.__contains__(self, key) or self._other(key) is not None

    def __getitem__(self, key: Any) -> Dict[str, Any]:
        if dict.__contains__(self, key):
            return dict.__getitem__(self, key)
        got = self._other(key)
        if got is None:
            raise KeyError(key)
        return got

    def get(self, key: Any, default: Any = None) -> Any:
        return self[key] if key in self else default


def other_symbol_of(ticker: Any, reads: Any) -> Optional[str]:
    """The symbol a vocabulary read of another symbol names (``EV-FRA-D0@NVDA`` -> ``NVDA``), or None."""
    parts = split(ticker)
    if parts is None or not isinstance(reads, dict):
        return None
    base = dict.get(reads, parts[0])
    return parts[1] if isinstance(base, dict) and base.get("otherSymbol") is True else None
