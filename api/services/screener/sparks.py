"""Short daily-close series for the Focus list's per-row price line.

One request answers up to ``MAX_TICKERS`` symbols from the local bars store (no
provider call), so a page of 60 rows costs one round trip, not 60, and one step
of the store (``_bars``), not one a row. The series is
the newest ``SESSIONS`` daily bars as stored, oldest first, with the date of the
newest one, so a row can say what its line runs through. A day the store is known to
hold at another price than the chart is drawn at the chart's (``chart_prices``): the
weeks after a company split up were a cliff that never happened.

Cached per ticker for ``TTL_S``: daily bars change once a night (and the forming
bar a little during the session), and the list re-asks for the same names as a
member pages and re-sorts.
"""
from __future__ import annotations

import json
import logging
import math
import time

log = logging.getLogger(__name__)

#: ~3 months of sessions.
SESSIONS = 63
#: The largest batch one request may ask for (one page of the Focus list).
MAX_TICKERS = 60
TTL_S = 600
#: The cache is cleared rather than grown past this many symbols.
CACHE_MAX = 6000

_CACHE: dict = {}

_NEWEST = ("SELECT json_group_array(json_array(t.value, json((SELECT json_group_array(json_array(ts, o, h, l, c, v)) FROM "
           "(SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker = t.value AND tf = 'D' ORDER BY ts DESC LIMIT ?))))) "
           "FROM json_each(?) AS t")


def _bars(tickers: list) -> dict:
    """``{TICKER: its newest SESSIONS daily bars}``, oldest first, as ``bars_sqlite.get_bars`` answers them (through the
    store's read door), for the whole page in ONE step.

    ⛔ Never a read a symbol: sqlite3 hands every row over on its own, and on the busy server each waits for its turn. A
    page is 60 x 63 rows: 1.4 to 3.3 s (2026-12-29), so a list a member opened stood there without its lines."""
    from api.services import bars_corrections, bars_sqlite
    from .asof_scan import _one_step
    raw = _one_step(bars_sqlite._conn(), _NEWEST, (SESSIONS, json.dumps(tickers)))
    return {t: [dict(zip("tohlcv", r)) for r in bars_corrections.apply_rows(t, "D", sorted(map(tuple, rows)))]
            for t, rows in json.loads(raw)}


def _line(ticker: str, bars: list, kept: dict) -> dict:
    from . import chart_prices
    closes, asof = [], None
    for bar in chart_prices.on_chart(ticker, bars, kept)[-SESSIONS:]:
        try:
            c = float(bar["c"])
        except (TypeError, ValueError, KeyError):
            continue
        if math.isfinite(c) and c > 0:
            closes.append(round(c, 4))
            asof = bar["t"]
    return {"c": closes, "asof": asof}


def closes_for(tickers) -> dict:
    """``{TICKER: {"c": [closes oldest-first], "asof": YYYYMMDD | None}}``.

    A symbol with no stored bars answers an empty series, never an error; one
    unreadable symbol never fails the batch. A store that cannot be read answers
    empty series that are not kept: the next ask reads again.
    """
    from . import chart_prices
    now = time.time()
    if len(_CACHE) > CACHE_MAX:
        _CACHE.clear()
    out = {t: hit[1] for t in tickers if (hit := _CACHE.get(t)) and now - hit[0] < TTL_S}
    new = [t for t in tickers if t not in out]
    if not new:
        return out
    try:
        bars = _bars(new)
        # what is kept of a stock with fewer bars than a line has may lie before them all; of the others, only what can show
        kept = chart_prices.kept_days({t: b[0]["t"] if len(b) >= SESSIONS else 0 for t, b in bars.items()})
    except Exception as e:                                  # noqa: BLE001
        log.warning("[sparks] %s price lines were not read: %s: %s", len(new), type(e).__name__, e)
        return {**out, **{t: {"c": [], "asof": None} for t in new}}
    for t in new:
        try:
            out[t] = _line(t, bars.get(t) or [], kept.get(t) or {})
        except Exception:                                   # noqa: BLE001
            out[t] = {"c": [], "asof": None}
        _CACHE[t] = (now, out[t])
    return out


def answer(raw: str) -> dict:
    """``closes_for`` a comma list, under the bar store's spelling AND the caller's own.

    The list asks for ``BRK.B`` and looks the line up as ``BRK.B``; answered only as ``BRK-B``, every class share's row
    was drawn without one."""
    from api.services import ticker_resolver

    got = closes_for(parse_tickers(raw))
    for part in (raw or "").split(","):
        asked = part.strip()
        t = ticker_resolver.route_symbol(asked)
        if t in got:
            got[asked] = got[t]
    return got


def parse_tickers(raw: str) -> list:
    """Comma list -> the one symbol spelling, de-duplicated, order kept, capped at MAX_TICKERS.

    Each symbol goes through ticker_resolver.route_symbol, the authority for a symbol the caller
    already named: upper-case, class shares in the hyphen form the bar store holds (BRK.B ->
    BRK-B), and junk refused rather than read from the bars store."""
    from api.services import ticker_resolver

    seen, out = set(), []
    for part in (raw or "").split(","):
        t = ticker_resolver.route_symbol(part)
        if t and t not in seen:
            seen.add(t)
            out.append(t)
        if len(out) >= MAX_TICKERS:
            break
    return out
