"""crypto_prints.py: which prices of FMP's coin quote are trades, and which come from somewhere else (2026-12-26).

WHY (measured on 20 coins, twice a second for ten minutes). About every 27 seconds FMP's quote answers one read or two with a
price of another origin, then goes back: BTC 49,206.86 -> 49,265.06599 -> 49,207.10 with the day's volume unchanged, while no
exchange traded there. Nineteen of the twenty coins had it, 2 to 17 hundredths of a percent off, for one to five seconds. On
the page it was a jump of $60 and back, it drew a wick nobody traded on the forming candle, and it could set off a price
alert. Two things give such a price away:

  DECIMALS   it is written with more of them than the coin's trades are (49,265.06599 beside 49,206.86);
  VOLUME     it is a jump while the day's volume stands still between two reads a second apart: nothing traded there.

Such a price is held back and the last one stands. ⛔ Never for long: a price that is still there after `HOLD_MAX_S` is taken,
whatever it looks like, so a coin whose feed changes its habits is a few seconds late once, never frozen.
"""
from __future__ import annotations

import threading
from collections import deque
from decimal import Decimal
from typing import Deque, Dict, Optional

#: A price held back this long and still answered is the price.
HOLD_MAX_S = 8.0
#: The newest different prices a coin's habits are read from, and the fewest that say anything.
SEEN = 200
SEEN_MIN = 20
#: The coin's decimals: what this share of its prices needs at most (the odd ones are one in twelve or fewer).
GRID_SHARE = 0.8
#: Two reads further apart than this say nothing by their volume: other trades came between.
VOLUME_GAP_S = 3.0
#: A jump: this many times the coin's usual step, and this many of its smallest steps.
JUMP_STEPS = 3.0
JUMP_TICKS = 3.0
#: A coin whose price often moves with no new volume (thinly traded: its volume lags) is not judged by its volume.
QUIET_SHARE = 0.35


class _Coin:
    __slots__ = ("price", "volume", "at", "raw", "held_since", "decimals", "steps", "still", "grid", "step")

    def __init__(self):
        self.price: Optional[float] = None        # the last price taken
        self.volume: Optional[float] = None
        self.at = 0.0
        self.raw: Optional[float] = None          # the last price answered, taken or not
        self.held_since: Optional[float] = None
        self.decimals: Deque[int] = deque(maxlen=SEEN)
        self.steps: Deque[float] = deque(maxlen=SEEN)
        self.still: Deque[bool] = deque(maxlen=SEEN)
        self.grid: Optional[int] = None           # worked out again with every different price
        self.step = 0.0


_lock = threading.Lock()
_coins: Dict[str, _Coin] = {}


def _decimals(price: float) -> int:
    return max(0, -Decimal(repr(price)).normalize().as_tuple().exponent)


def _learn(c: _Coin, price: float, still: bool) -> None:
    c.decimals.append(_decimals(price))
    if c.raw is not None:
        c.still.append(still)
    if len(c.decimals) >= SEEN_MIN:
        c.grid = sorted(c.decimals)[int((len(c.decimals) - 1) * GRID_SHARE)]


def _odd(c: _Coin, price: float, volume: Optional[float], now: float) -> bool:
    if c.grid is None or c.price is None:
        return False
    if _decimals(price) > c.grid:
        return True
    if volume is None or volume != c.volume or now - c.at > VOLUME_GAP_S:
        return False
    if len(c.still) < SEEN_MIN or sum(c.still) > QUIET_SHARE * len(c.still):
        return False
    jump = abs(price - c.price)
    return jump > JUMP_STEPS * c.step * c.price and jump > JUMP_TICKS * 10.0 ** -c.grid


def settle(pair: str, price: float, volume: Optional[float], now: float) -> float:
    """The price to take for `pair` from an answer that says `price`: itself, or the last one taken while this one looks
    like no trade of the coin. Memory only; called once for every row of every read."""
    with _lock:
        c = _coins.get(pair)
        if c is None:
            c = _coins[pair] = _Coin()
        out = price
        if price != c.price and _odd(c, price, volume, now):
            if c.held_since is None or now < c.held_since:
                c.held_since = now
            if now - c.held_since <= HOLD_MAX_S:
                out = c.price
        if price != c.raw:
            _learn(c, price, volume is not None and volume == c.volume)
        if out == price:
            c.held_since = None
            if c.price is not None and price != c.price:
                c.steps.append(abs(price / c.price - 1.0))
                c.step = sorted(c.steps)[len(c.steps) // 2]
        c.price, c.volume, c.raw, c.at = out, volume, price, now
        return out


def _reset_for_tests() -> None:
    with _lock:
        _coins.clear()
