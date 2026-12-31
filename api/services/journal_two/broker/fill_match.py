"""Which of the broker's records stands for which of the day's fills, and which rebuilt trade takes the place of which.

The look for new fills (recent_orders.py) puts a fill into the ledger within minutes. The broker's own record of it comes later, often the
next morning: under another id, sometimes with the day alone or the day it settled, sometimes one order in pieces. So one question is asked
twice, of fills and records and then of the trades built from them (hand_over.py): which of these are the same? It is answered here, once,
for shares and for options. Each stands for one other, or for several that add up to it (an order of 10 booked as 6 and 4), the nearest
first.

Until 2026-12-30 a record stood for EVERY fill of its size within two days of it, before or after: Monday's record removed Tuesday's trade
in the same contract, with the setup and the note the member had given it.
"""

from __future__ import annotations

import math
from datetime import date
from functools import lru_cache
from typing import Any, Callable, Iterable

from api.services.journal_two import timeutil
from api.services.journal_two.broker import snaptrade_adapter as adapter

#: A broker dates a trade on its day or on the day it settles, never before it.
SETTLES_WITHIN_DAYS = 2
#: One fill, looked up again or in the broker's own record: the id may be another one, but not the time.
SAME_MOMENT_SECONDS = 120
#: So many sums are tried when pieces are added up.
_MOST_SUMS = 20000


# ── the match ─────────────────────────────────────────────────────────────────

def _adds_up(parts: list[tuple[Any, float]], whole: float) -> list | None:
    """The parts (nearest first) whose sizes add up to `whole`: two at least. Mostly it is all of them, and that needs no search: a large
    order comes in many odd pieces."""
    if len(parts) > 1 and round(sum(size for _part, size in parts) - whole, 4) == 0:
        return [part for part, _size in parts]
    ways: dict[float, tuple] = {0.0: ()}
    for part, size in parts:
        for total, took in list(ways.items()):
            total = round(total + size, 6)
            if took and round(total - whole, 4) == 0:
                return [*took, part]
            if total < whole and total not in ways:
                ways[total] = (*took, part)
        if len(ways) > _MOST_SUMS:
            break
    return None


def matches(olds: Iterable, news: Iterable, *, same: Callable, size: Callable, apart: Callable, fits: Callable = lambda step, olds, news: True,
            at: Callable = lambda old: None, around: Callable = lambda new: (None,)) -> list[tuple[list, list]]:
    """[(olds, news)]: the nearest first; among the equally near one for one, then one and the several that add up to it, either way round.

    `same`: only what is alike in this can match. `apart(old, new)`: how far, a tuple to sort by, or None when the two cannot be the same.
    Its first place says what is equally near (a step), and pieces belong together only when the second is the same. `fits(step, olds, news)`:
    a last word on what was found, all pieces together. `at` and `around` save comparing everything with everything: an old one is compared
    with the new ones whose `around` holds its `at`.

    Step by step outwards: the sale of two booked as one and one is these two records, not one of them and yesterday's sale of one."""
    items = (list(olds), list(news))
    spots: dict[tuple, list[int]] = {}
    for j, n in enumerate(items[1]):
        for spot in {*around(n)}:
            spots.setdefault((same(n), spot), []).append(j)
    near: tuple[dict, dict] = ({}, {})      # of each old one {new: how far}, of each new one {old: how far}
    for i, o in enumerate(items[0]):
        for j in spots.get((same(o), at(o)), ()):
            gap = apart(o, items[1][j])
            if gap is not None:
                near[0].setdefault(i, {})[j] = near[1].setdefault(j, {})[i] = gap
    sizes = ([size(o) for o in items[0]], [size(n) for n in items[1]])
    steps: dict[Any, tuple[list, set, set]] = {}      # of each step the pairs of one size, and all that have something there
    for i, gaps in near[0].items():
        for j, gap in gaps.items():
            alike, *there = steps.setdefault(gap[0], ([], set(), set()))
            there[0].add((i, gap[1]))
            there[1].add((j, gap[1]))
            if round(sizes[0][i] - sizes[1][j], 4) == 0:
                alike.append((gap, i, j))
    left = (dict(enumerate(items[0])), dict(enumerate(items[1])))
    out: list[tuple[list, list]] = []
    for step in sorted(steps):
        alike, *there = steps[step]
        for _gap, i, j in sorted(alike):
            if i in left[0] and j in left[1] and fits(step, [items[0][i]], [items[1][j]]):
                out.append(([left[0].pop(i)], [left[1].pop(j)]))
        for this, other in ((0, 1), (1, 0)):
            def largest_then_nearest(e, this=this):
                return -sizes[this][e[0]], min(gap for gap in near[this][e[0]].values() if gap[0] == step and gap[1] == e[1]), e
            for i, kind in sorted((e for e in there[this] if e[0] in left[this]), key=largest_then_nearest):
                if i not in left[this]:
                    continue
                parts = sorted((gap, j) for j, gap in near[this][i].items() if j in left[other] and gap[1] == kind and gap[0] <= step)
                took = _adds_up([(j, sizes[other][j]) for _gap, j in parts], sizes[this][i])
                if took:
                    whole, pieces = [items[this][i]], [items[other][j] for j in took]
                    pair = (whole, pieces) if this == 0 else (pieces, whole)
                    if fits(step, *pair):
                        out.append(pair)
                        del left[this][i]
                        for j in took:
                            del left[other][j]
    return out


def same_price(a: float, b: float) -> bool:
    """About the same: to the cent, or to half a thousandth."""
    return abs(a - b) <= max(0.01, abs(a) * 0.0005) + 1e-9


def same_cent(a: float, b: float) -> bool:
    """The very same price: only rounded, by one of the two."""
    return abs(a - b) <= 0.005 + 1e-9


# ── fills and records ─────────────────────────────────────────────────────────

def thing(act: dict) -> tuple:
    """What was traded, and which way: symbol, BUY or SELL, contract (None for shares). An option is read as the trades are built from it
    (adapter.option_contract): its stock may stand on the contract alone, and a strike is a number, whether the record says 200, "200.00"
    or, as the fill does, 200.0."""
    symbol, way, osym = adapter.extract_symbol(act), str(act.get("type") or "").strip().upper(), act.get("option_symbol")
    if not isinstance(osym, dict):
        return symbol, way, None
    c = adapter.option_contract({"option_symbol": {"underlying": symbol, **osym}})
    return (c["underlying"], way, (c["strike"], c["expiration"], c["contractType"])) if c else (symbol, way, str(osym))


def units(act: dict) -> float:
    try:
        return abs(float(act.get("units") or 0))
    except (TypeError, ValueError):
        return 0.0


def price(act: dict) -> float:
    try:
        return float(act.get("price") or 0)
    except (TypeError, ValueError):
        return 0.0


def clock_key(act: dict, *, priced: bool = False) -> str:
    """The name under which j2_broker_precise_times keeps the clock of a record that sends the day alone. Most of its rows are older than
    j2_broker_fill_records, so the name stays as it was: everything as the record writes it. `priced`: with its price as well. So begin the
    names of those that waited for the next link, one for each record (connections._own_clocks_wait)."""
    osym = act.get("option_symbol")
    contract = "" if not isinstance(osym, dict) else "|".join([
        str(osym.get("strike_price") or osym.get("strike") or ""), str(osym.get("expiration_date") or osym.get("expiration") or "")[:10],
        str(osym.get("option_type") or osym.get("type") or "")[:1].upper()])
    words = "|".join([(adapter.extract_symbol(act) or "").upper(), str(act.get("type") or "").upper(), str(round(units(act), 4)),
                      str(adapter.normalize_date(act) or "")[:10], contract])
    return f"{words}|@{round(price(act), 4)}" if priced else words


@lru_cache(maxsize=20_000)
def ordinal(day: str | None) -> int | None:
    try:
        return date.fromisoformat(str(day or "")[:10]).toordinal()
    except ValueError:
        return None


def days(stamp: str | None) -> list[int]:
    """The New York day of a stamp, and the day as it is written: a stamp of the day alone may carry an hour that is none."""
    return [d for d in (ordinal(timeutil.compute_trading_day_et(stamp)), ordinal(stamp)) if d is not None]


class Fill:
    """A fill or a record, read once."""
    __slots__ = ("key", "act", "same", "size", "days", "at", "price")

    def __init__(self, key: Any, act: dict, stamp: str | None = None):
        stamp = stamp or adapter.normalize_date(act)
        self.key, self.act, self.same, self.size, self.days = key, act, thing(act), units(act), days(stamp)
        at = timeutil.instant(stamp) if "T00:00:00" not in str(stamp) else -math.inf
        self.at = at if math.isfinite(at) else None      # None: the day alone
        self.price = price(act)


def _apart(fill: Fill, record: Fill) -> tuple | None:
    """How far a record is from a fill: the step, the days, then the minutes, the price, the seconds. None: it cannot be the record of
    this fill.

    The steps: at the very same price on the fill's day at the same moment (0) and at another one (1), a day later and two (2, 3); at
    about that price on its day (4) and later (5, 6); at another price (7, 8, 9). One of the same moment is never further than 1. A broker
    that dates by the day of settlement books yesterday's order today: taken for today's order of the same number, because the day was
    nearer, two days swapped their prices for good (until 2026-12-30)."""
    days = [d - fill.days[0] for d in record.days if fill.days and 0 <= d - fill.days[0] <= SETTLES_WITHIN_DAYS]
    if not days:
        return None
    timed, later, same = fill.at is not None and record.at is not None, min(days), same_cent(fill.price, record.price)
    seconds = abs(fill.at - record.at) if timed else 0.0
    now = seconds <= SAME_MOMENT_SECONDS
    if later:
        step = later + (1 if same else 4 if same_price(fill.price, record.price) else 7)
    elif now and (same or timed):
        step = 0 if same_price(fill.price, record.price) else 1
    else:
        step = 1 if same else 4 if same_price(fill.price, record.price) else 7
    return step, later, seconds // 60, round(abs(fill.price - record.price), 6), seconds


#: `_apart`: as far as this the record has the very same price as the fill, or its moment
_VERY_SAME = 3


#: and these are of the fill's own day
_ON_ITS_DAY = (0, 1, 4, 7)


def _one_order(step: int, fills: list[Fill], records: list[Fill]) -> bool:
    """Dated a day or two later, it is this order only at the very price of it, all pieces together. (An order of the next day that nobody had
    seen, booked before yesterday's, took the place of yesterday's fill, three cents apart: a trade was missing until its own record came.)"""
    paid = [sum(f.size * f.price for f in side) / (sum(f.size for f in side) or 1) for side in (fills, records)]
    return step in _ON_ITS_DAY or same_cent(*paid)


def records_of(fills: list[Fill], records: list[Fill], *, very_same: bool = False) -> list[tuple[list[Fill], list[Fill]]]:
    """[(fills, records)]: the records that have come for these fills. `very_same`: only at the very same price, or of the same moment."""
    def apart(fill: Fill, record: Fill) -> tuple | None:
        gap = _apart(fill, record)
        return gap if gap and (gap[0] <= _VERY_SAME or not very_same) else None
    return matches(fills, records, same=lambda f: f.same, size=lambda f: f.size, apart=apart, fits=_one_order, at=lambda f: next(iter(f.days), None),
                   around=lambda r: [d - k for d in r.days for k in range(SETTLES_WITHIN_DAYS + 1)])


def seen_again(fill: Fill, records: list[Fill], filled_at: str | None) -> bool:
    """Is `fill` the one, looked up a second time, whose place these records have taken already?"""
    return (bool(records) and fill.at is not None and fill.same == records[0].same
            and round(fill.size - sum(r.size for r in records), 4) == 0
            and abs(fill.at - timeutil.instant(filled_at)) <= SAME_MOMENT_SECONDS)
