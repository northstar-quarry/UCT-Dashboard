"""One person's track record, from the trade-alert log: what their closed trades did.

A member types their own prices, so a record never takes a price that was better than the market's when the
alert went up: it is measured at the market's then, which is what whoever followed the alert could get. A few
things are left as typed: a worse price, one within TOLERANCE (a fill, a spread), and a post from before the log
kept the market's price, or made while it could not be read. The alert itself always shows what was typed.

Trades still on are not in it. They are shown next to it, so a loser nobody closed is seen too.
"""
from __future__ import annotations

from dataclasses import dataclass, replace

from api.services.trade_alert_store import Trade

#: How much better than the market a typed price may be: shares, and options with their wider spreads.
TOLERANCE, OPTION_TOLERANCE = 0.01, 0.10
#: From this many closed trades on, a win rate and averages are worth showing.
ENOUGH = 5
FLAT = 0.05                     # percent: "0.0%" on a card is neither a win nor a loss


@dataclass(frozen=True)
class Result:
    trade: Trade                # as it was posted
    pct: float
    r: float | None
    moved: bool                 # measured at the market's price, not at the one that was typed


@dataclass(frozen=True)
class Summary:
    closed: int
    up: int
    down: int
    average: float
    average_up: float | None
    average_down: float | None
    r: float | None             # the average of those that had a stop
    with_stop: int

    @property
    def win_rate(self) -> float:
        return self.up / self.closed * 100


def _fair(price: float, market: float | None, lower_is_better: bool, tolerance: float) -> float:
    if not market or market <= 0:
        return price
    better = price < market * (1 - tolerance) if lower_is_better else price > market * (1 + tolerance)
    return market if better else price


def measured(trade: Trade) -> Trade:
    """The trade at the prices its record counts."""
    tolerance, long = OPTION_TOLERANCE if trade.contract else TOLERANCE, trade.sign > 0
    return replace(
        trade, entry=_fair(trade.entry, trade.market, long, tolerance),
        adds=tuple(replace(a, price=_fair(a.price, a.market, long, tolerance)) for a in trade.adds),
        fills=tuple(replace(f, price=_fair(f.price, f.market, not long, tolerance)) for f in trade.fills))


def result(trade: Trade) -> Result:
    """What a closed trade did, over all its buys and exits."""
    fair = measured(trade)
    made = sum(cost * pct / 100 for cost, pct in fair.position.exits)       # per first share bought
    risk = fair.risk
    return Result(trade, fair.realized_pct(), made / (float(fair.position.bought) * risk) if risk else None, fair != trade)


def summary(results: list[Result]) -> Summary:
    def mean(values: list[float]) -> float | None:
        return sum(values) / len(values) if values else None
    pcts = [r.pct for r in results]
    up, down = [p for p in pcts if p >= FLAT], [p for p in pcts if p <= -FLAT]
    rs = [r.r for r in results if r.r is not None]
    return Summary(len(pcts), len(up), len(down), mean(pcts) or 0.0, mean(up), mean(down), mean(rs), len(rs))
