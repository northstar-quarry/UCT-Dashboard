"""DROP: what a market move would mean for the stocks a member holds, from what those stocks have really done.

For each symbol, from the daily closes UCT already stores (`market_intel/price_reads.daily_closes`: split-adjusted, no
dividends):

  * `beta`   how far it has moved for each 1% the S&P 500 (SPY) moved, day by day, over the last year; with how much of its
             movement the market explains (`fit`, 0 to 1). Fewer than `BETA_MIN` shared days: None, never 1.
  * `moves`  its own change in each of the S&P 500's past declines of 10% or more, peak day to low day (MKTH's list). A stock
             that was not trading on the peak day has None there, never 0.

⛔ NO SCENARIO PERCENTAGES OF OUR OWN: `portfolio_stress.py` (Compass) assigns invented sector moves; nothing here does.
The route is told only which symbols, never how many shares: the money is worked out in the member's browser.
"""
from __future__ import annotations

import threading
from collections import OrderedDict
from typing import Dict, List, Optional

BENCH = "SPY"
BETA_SESSIONS = 252
BETA_MIN = 120
MAX_SYMBOLS = 40
MAX_DECLINES = 12
SOURCE = "UCT daily closes (split-adjusted, no dividends) and the S&P 500's own declines"

_LOCK = threading.Lock()
_HELD: "OrderedDict[tuple, dict]" = OrderedDict()
_HELD_MAX = 600
_SLOTS = threading.BoundedSemaphore(4)          # a first ask reads whole histories: at most this many members at once


def _closes(sym: str) -> Optional[Dict[str, float]]:
    """`{day: close}`, {} when none is stored, None when the read failed."""
    from api.services.market_intel import price_reads
    got = price_reads.daily_closes(sym)
    if got.get("status") == "ok":
        return dict(got["closes"])
    return {} if got.get("reason") == "no_price_history" else None


def _settled(sym: str, day: str) -> Optional[Dict[str, float]]:
    """`_closes` up to the last finished session: today's half-made bar is not a close."""
    got = _closes(sym)
    return {d: c for d, c in got.items() if d <= day} if got else got


def _declines() -> Optional[List[dict]]:
    from api.services import setup_history
    market = setup_history._market(0.0)
    if setup_history.phase_source(market) is None:
        return None
    eps = market["indexes"][setup_history.INDEX_KEY]["episodes"]
    out = []
    for e in eps:                                                        # newest first
        if not e.get("peak_at_history_start"):
            out.append({"from": e["peak"]["date"], "to": e["trough"]["date"], "pct": -abs(e["depth_pct"]), "ongoing": bool(e.get("ongoing"))})
    return out[:MAX_DECLINES]


def beta_of(closes: Dict[str, float], bench: Dict[str, float]) -> dict:
    """Pure: the slope of the stock's daily change on the market's over the last year of days both traded."""
    days = sorted(d for d in closes if d in bench)[-(BETA_SESSIONS + 1):]
    x = [bench[b] / bench[a] - 1 for a, b in zip(days, days[1:])]
    y = [closes[b] / closes[a] - 1 for a, b in zip(days, days[1:])]
    n = len(x)
    if n < BETA_MIN:
        return {"beta": None, "fit": None, "days": n}
    mx, my = sum(x) / n, sum(y) / n
    sxx = sum((v - mx) ** 2 for v in x)
    syy = sum((v - my) ** 2 for v in y)
    sxy = sum((a - mx) * (b - my) for a, b in zip(x, y))
    if not sxx:
        return {"beta": None, "fit": None, "days": n}
    return {"beta": round(sxy / sxx, 2), "fit": round(sxy * sxy / (sxx * syy), 2) if syy else 0.0, "days": n}


def moves_of(closes: Dict[str, float], declines: List[dict]) -> List[Optional[float]]:
    """Pure: the stock's change over each decline, percent; None when it was not trading at both ends."""
    out = []
    for d in declines:
        a, b = closes.get(d["from"]), closes.get(d["to"])
        out.append(round((b / a - 1) * 100, 1) if a and b else None)
    return out


def what_if(symbols: List[str]) -> dict:
    """`{status, declines, symbols: {SYM: {state, beta, fit, days, moves}}}`; `state`: ok | not_held | failed."""
    from api.services import setup_history
    day = setup_history.evening_key(setup_history.now_et())
    declines = _declines()
    bench = None
    out: Dict[str, dict] = {}
    mark = (day, tuple((d["from"], d["to"]) for d in declines or ()))
    with _SLOTS:
        for sym in symbols:
            with _LOCK:
                held = _HELD.get((sym, mark))
            if held is None:
                closes = _settled(sym, day)
                if closes is None:
                    out[sym] = {"state": "failed"}
                    continue
                if not closes:
                    held = {"state": "not_held"}
                else:
                    if bench is None:
                        bench = _settled(BENCH, day)
                    if not bench:
                        out[sym] = {"state": "failed"}
                        continue
                    held = {"state": "ok", **beta_of(closes, bench), "moves": moves_of(closes, declines or [])}
                with _LOCK:
                    _HELD[(sym, mark)] = held
                    while len(_HELD) > _HELD_MAX:
                        _HELD.popitem(last=False)
            out[sym] = held
    return {"status": "ok", "session": day, "bench": BENCH, "source": SOURCE,
            "declines_state": "ok" if declines is not None else "not_held", "declines": declines or [], "symbols": out}
