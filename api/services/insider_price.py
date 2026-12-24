"""Is the price on a Form 4 a dollar price per share? Usually. When it is not, the "value" of the trade is nonsense.

A filer types the price by hand and nobody checks it. On 2026-12-24 INS led with a $21.00T purchase of GECC: 2,350,766 shares at
"$8,932,398.00", which was the total paid. The SEC store held SHMD at $1,731,429 a share, LOOP at $203 (it closes near 14 cents) and
LOMA in Argentine pesos (90,900 for a $9.73 stock), and the Screener's "Insider Buy Value" added them up.

The rule, on the stock's own newest daily close held on this server (a local read, never a vendor call):
  * a stated price up to `MAX_TIMES_CLOSE` times the close is used as filed. A price far BELOW it is left alone: a later reverse split,
    an ordinary share behind an ADS and an option-like purchase all look like that, and none of them inflates a value.
  * above that, when price / shares is itself close to the close (`TOTAL_BAND`), the filer typed the total: it is used as the total.
  * otherwise the price, and so the value, is not known. It is None, never 0 and never a guess.
  * with no close held, only a trade above `MAX_AMOUNT` is refused.
"""
from __future__ import annotations

from typing import Callable, Optional

MAX_TIMES_CLOSE = 20.0          # a forward split since the trade is a few times, not twenty
TOTAL_BAND = (0.5, 2.0)         # total / shares against the close
MAX_AMOUNT = 50e9               # dollars, for a stock with no close held: no open-market insider trade is near it

AS_FILED, TOTAL_IN_PRICE, UNUSABLE = None, "total_in_price", "price_unusable"


def held_close(sym: str) -> Optional[float]:
    """The newest daily close this server holds for `sym`, or None."""
    try:
        from api.services import local_bars
        rows = local_bars.read_bars(sym, local_bars.DAILY_TF, 1) or []
        close = rows[-1].get("c") if rows else None
    except Exception:  # noqa: BLE001 -- a store that cannot be read is "not held"
        return None
    return float(close) if isinstance(close, (int, float)) and not isinstance(close, bool) and close > 0 else None


def memo(read: Callable[[str], Optional[float]]) -> Callable[[Optional[str]], Optional[float]]:
    got: dict = {}

    def one(sym):
        if not sym:
            return None
        if sym not in got:
            got[sym] = read(sym)
        return got[sym]
    return one


def usable(shares: float, price: Optional[float], close: Optional[float]) -> tuple:
    """(price, note): the price to use, or None, and which of the three cases it was. Pure."""
    if price is None or price <= 0 or not shares or shares <= 0:
        return price, AS_FILED
    if close is None:
        return (None, UNUSABLE) if shares * price > MAX_AMOUNT else (price, AS_FILED)
    if price <= close * MAX_TIMES_CLOSE:
        return price, AS_FILED
    each = price / shares
    if TOTAL_BAND[0] * close <= each <= TOTAL_BAND[1] * close:
        return each, TOTAL_IN_PRICE
    return None, UNUSABLE
