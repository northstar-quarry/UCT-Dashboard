"""coin_patterns.py: a coin's daily bars for the pattern layers of a chart, and its prices on the way out (2026-12-26).

The layers (`auto_structures`, `setup_tags`) were written for stocks: the bars store, the New York session clock, prices rounded
to four decimals, a buy point $0.10 over the high, a close over $5. On a coin:

  THE BARS   are the finished UTC days its own chart draws (`crypto_bars.held_candles`); a day ends at 00:00 UTC.
  THE SCALE  a coin worth 0.0000036 is read at a power of ten that puts it between 20 and 200 (volume the other way, so its
             dollar volume stays), and every price of the answer is brought back by `answer`. ⛔ A layer that adds a price key
             or a price in a sentence adds it to `PRICE_KEYS` / `_PRICE_TEXT`: `test_coin_patterns` reads one coin at two
             scales and names whatever does not follow.
"""
from __future__ import annotations

import contextlib
import contextvars
import datetime as _dt
import math
import re
from typing import Dict, List, Optional

from api.services import crypto_rows

_COIN: contextvars.ContextVar = contextvars.ContextVar("pattern_chart_is_a_coin", default=False)
#: pair -> its power of ten, chosen once per process: the layers keep answers for minutes to a day, and an answer kept at one
#: scale must be brought back by the same one.
_EXP: Dict[str, int] = {}

is_coin = crypto_rows.pair_shaped


@contextlib.contextmanager
def chart_of(sym):
    """Around one chart's read: the session clock below answers for this symbol."""
    token = _COIN.set(is_coin(sym))
    try:
        yield _COIN.get()
    finally:
        _COIN.reset(token)


def last_done_day(now: Optional[_dt.datetime] = None) -> int:
    """The newest finished UTC day, YYYYMMDD."""
    n = now if now is not None and now.tzinfo else _dt.datetime.now(_dt.timezone.utc)
    return int((n.astimezone(_dt.timezone.utc).date() - _dt.timedelta(days=1)).strftime("%Y%m%d"))


def session_done(now=None) -> Optional[int]:
    """`barspack._last_complete_session_ymd`, or a coin's own clock while a coin's chart is read."""
    if _COIN.get():
        return last_done_day(now)
    from api.services import barspack
    return barspack._last_complete_session_ymd(now)


def _exp(sym: str, close: float) -> int:
    e = _EXP.get(sym)
    if e is None and close > 0:
        e = _EXP[sym] = max(0, math.ceil(math.log10(20.0 / close)))
    return e or 0


def daily(sym: str, count: int) -> List[dict]:
    """The newest `count` finished days, oldest first ({t: YYYYMMDD, o, h, l, c, v}), at the coin's scale."""
    from api import crypto_bars
    done = last_done_day()
    bars = [b for b in crypto_bars.held_candles(sym, "D", int(count) + 1) if b["t"] <= done and b["c"] > 0][-int(count):]
    e = _exp(sym.upper(), bars[-1]["c"]) if bars else 0
    if not e:
        return bars
    k = 10.0 ** e
    return [{"t": b["t"], **{f: b[f] * k for f in ("o", "h", "l", "c")}, "v": b["v"] / k} for b in bars]


PRICE_KEYS = frozenset((
    "atr", "price", "last_close", "p1", "p2", "p_now", "p_end", "bot", "top", "slope_per_bar", "level", "entry", "stop",
    "target_primary", "low", "high", "low1", "low2", "top_high", "pivot", "state_pivot", "floor", "lip", "peak",
    "handle_high", "mother_high", "mother_low", "trigger", "trigger_price", "buy_zone_top", "base_high", "buy_point", "line", "touch_top", "touch_floor"))
#: A price in a sentence is printed with decimals and no unit ("pivot 24.66"); "3.7 ATR", "12.5%" and "1.4x" are not prices.
_PRICE_TEXT = re.compile(r"(?<![\d.])\d+\.\d+(?!\d)(?!\s*(?:ATR|%|x\b|wks|weeks))")


def figures(v: float) -> str:
    """A coin's price in a sentence: cents from 5 up, four figures under it."""
    if v >= 5 or v <= 0:
        return "%.2f" % v
    return "%.*f" % (3 - math.floor(math.log10(v)), v)


def answer(sym: str, body):
    """`body` with every price of it back in dollars (the same object when the coin needed no scale)."""
    e = _EXP.get(str(sym or "").upper(), 0)
    if not e:
        return body
    k = 10.0 ** e

    def back(v, key):
        if isinstance(v, dict):
            out = {f: back(x, f) for f, x in v.items()}
            if "bot" in v and "top" in v and isinstance(v.get("label"), str) and v["label"].count(" ") == 1:
                out["label"] = "%s %s-%s" % (v["label"].split(" ")[0], figures(out["bot"]), figures(out["top"]))
            return out
        if isinstance(v, (list, tuple)):
            return [back(x, key) for x in v]
        if isinstance(v, str):
            return _PRICE_TEXT.sub(lambda m: figures(float(m.group()) / k), v)
        if key in PRICE_KEYS and isinstance(v, (int, float)) and not isinstance(v, bool):
            return float("%.10g" % (v / k))
        return v
    return back(body, "")
