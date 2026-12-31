"""The journal against the broker's own books, over days that are made up at random (2026-12-30).

tests/test_broker_hand_over.py holds the cases somebody thought of. Here a member trades two stocks and three contracts for ten days, in few
sizes, so that many orders look alike. One contract has its last day in between. The look for new fills sees the orders during the day, more
than once, and misses some sales, or some purchases of options too: those are first seen in the broker's list. The broker books a day's
orders in one stock or contract that night or up to two nights later, whole or in pieces, with the time, with the time as New York writes it,
with the day alone, or with the day it settles. Its list of options is some hours old or of the evening before, does not always say so, and
may go on naming for some days what was sold or has expired. The member writes on trades, and closes an option by hand whose end nobody saw,
all of it or the lot they think was sold. After EVERY step the journal holds what the broker's books make of the orders it has been told of:
first in, first out, each at its own prices, none twice and none missing, and what was written on a trade stands on that trade; what was
written on a row from the list, on a trade of that contract which had been bought by then, or it waits for one, for some days at most. At the
end every fee is paid once, and no row from the list is left. Every order has a price of its own, so a trade is known by its prices. In every other case only what can replace each other
is written in one go (activities_store.PORTION), as with a member who has thousands of trades. Some members write their options: sold first,
and bought back."""
from __future__ import annotations

import json
import math
import random
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from typing import NamedTuple

import pytest

from api.services.journal_two import options as options_service
from api.services.journal_two import timeutil
from api.services.journal_two import trades as trades_service
from api.services.journal_two.broker import (activities_store, balances, connections, dedup, hand_over, open_positions, option_reconstruct, recent_orders,
                                             sync, untold)
from tests.test_broker_hand_over import CALL, NY, _holding, _written, at, broker, empty_file, on, order, record, run, write_on  # noqa: F401 -- two are fixtures

FIRST, LAST = 10, 1      # days ago
OVER = 4                 # the last day of the third contract
FEE = 0.5                # a piece, on the way in and on the way out
THINGS = (("NVDA", None), ("AMD", None), ("NVDA", CALL), ("NVDA", {**CALL, "strike_price": 210.0}),
          ("NVDA", {**CALL, "strike_price": 220.0, "expiration_date": on(OVER)}))
STRIKES = [contract and contract["strike_price"] for _stock, contract in THINGS]


class Clock(datetime):
    """The time at the member's desk. The days are gone through one after the other, and what the sync does depends on what day it is."""
    stands: datetime

    @classmethod
    def now(cls, tz=None):
        return cls.stands.astimezone(tz)


def _moment(ago, minute, seconds=0):
    return datetime.fromisoformat(f"{on(ago)}T{minute // 60:02d}:{minute % 60:02d}:{seconds:02d}").replace(tzinfo=NY)


SETTLED = "with the day it settles"
#: how a broker dates its records
DATES = {"with the time": lambda moment: moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
         "with the time in New York": lambda moment: moment.isoformat(),
         "with the day alone": lambda moment: f"{moment:%Y-%m-%d}T00:00:00Z",
         SETTLED: lambda moment: f"{moment + timedelta(days=1):%Y-%m-%d}T00:00:00Z"}


class Order(NamedTuple):
    n: int
    what: int            # which of THINGS
    buys: bool
    units: int
    price: float         # 0: it expired
    ago: int
    minute: int
    lag: int = 0         # so many evenings the broker's list still names what was sold


class Row(NamedTuple):
    what: int
    bought: float | None  # of shares: None, a sale is one trade whatever it was bought in
    sold: float | None    # of an open option: None
    units: float
    cost: float
    row: dict


class Books:
    """The broker's side: every order, and what the journal has been told of it."""

    def __init__(self, broker, seed, dates, misses, way):
        self.way, self.sign = way, -1 if way is _written else 1      # written: what is bought here of a contract is sold there
        self.broker, self.dice, self.dates, (self.misses, self.misses_purchases) = broker, random.Random(seed), dates, misses
        self.orders, self.held = [], Counter()
        self.missed, self.booked, self.told = set(), set(), set()
        self.ended, self.guessed = set(), set()      # sales the member put down by hand; and of these, as the end of the newest lot alone
        self.whole = set()      # and as the end of all that was held, while an order of it was still unknown
        self.words = {}      # a text the member wrote -> (what, bought, sold) of the trade it stands on
        self.on_listed = {}  # one they wrote on a row from the broker's list -> (what, when that row was first seen)
        self.waited = set()     # those of these texts that stood on no trade for a while
        self.listed_ended = set()      # the sales they put down as the end of such a row
        self.story = []      # what happened, for whoever has to find out why a case fails

    # -- what happens at the broker --
    def trades(self, ago):
        """The orders of one day. Nothing is sold that is not held."""
        for minute in sorted(self.dice.sample(range(9 * 60 + 35, 15 * 60 + 55), self.dice.randint(0, 5))):
            what = self.dice.randrange(len(THINGS) if ago >= OVER else len(THINGS) - 1)
            buys = not self.held[what] or self.dice.random() < 0.45
            units = self.dice.randint(1, 3 if buys else min(3, self.held[what]))
            self._books(what, buys, units, round((3 if STRIKES[what] else 100) + len(self.orders) / 100, 2), ago, minute, self.dice.randint(0, 2))
        what = len(THINGS) - 1
        if ago == OVER and self.held[what]:      # no order: the look for new fills does not see it
            self.missed.add(self._books(what, False, self.held[what], 0.0, ago, 24 * 60 - 1, self.dice.randint(0, 3)))

    def _books(self, what, buys, units, price, ago, minute, lag):
        self.orders.append(Order(len(self.orders), what, buys, units, price, ago, minute, 0 if buys else lag))
        self.story.append(str(self.orders[-1]))
        self.held[what] += units if buys else -units
        return self.orders[-1].n

    def _said(self, make, o, ident, units, when, **more):
        stock, contract = THINGS[o.what]
        if contract:
            return self.way(make(ident, "OPEN" if o.buys else "CLOSE", units, o.price, when, contract=contract, stock=stock, **more))
        return make(ident, "BUY" if o.buys else "SELL", units, o.price, when, contract=contract, stock=stock, **more)

    def _fill(self, o):
        """The order as the look for new fills reads it; once it is booked it comes under another id now and then."""
        again = "x" if o.n in self.booked and self.dice.random() < 0.3 else ""
        return self._said(order, o, f"o{o.n:03d}{again}", o.units, DATES["with the time"](_moment(o.ago, o.minute)))

    def _records(self, o):
        """The broker's final word on it, some seconds beside the fill: one record, or two that add up to it."""
        if not o.price:
            when = DATES["with the day alone"](_moment(o.ago - self.dice.randint(0, 1), 12 * 60))
            return [{**self._said(record, o, f"r{o.n:03d}", o.units, when), "type": "OPTIONEXPIRATION", "option_type": None}]
        first = self.dice.randint(1, o.units - 1) if o.units > 1 and self.dice.random() < 0.3 else 0
        when = DATES[self.dates](_moment(o.ago, o.minute, self.dice.randint(0, 50)))
        return [self._said(record, o, f"r{o.n:03d}-{i}", units, when, fee=FEE * units) for i, units in enumerate((o.units - first, first)) if units]

    # -- what the journal does with it --
    def looks(self, ago, minute):
        """Every order of the last 24 hours. Some sales are missed: nobody looked at that hour, and it stays so."""
        Clock.stands = _moment(ago, minute)
        seen = [o for o in self.orders if _moment(ago + 1, minute) <= _moment(o.ago, o.minute) <= Clock.stands and o.n not in self.missed]
        self.missed |= {o.n for o in seen if o.n not in self.told and not o.buys and self.dice.random() < self.misses}
        if self.misses_purchases:
            self.missed |= {o.n for o in seen if o.n not in self.told and o.buys and STRIKES[o.what] and self.dice.random() < self.misses_purchases}
        seen = [o for o in seen if o.n not in self.missed]
        fills = [*map(self._fill, seen)]
        self.story.append(f"look {ago} days ago at {minute // 60}:{minute % 60:02d}, {[f['brokerage_order_id'] for f in fills]}, missed so far {sorted(self.missed)}")
        self.broker.looks(*fills)
        self.told |= {o.n for o in seen}

    def syncs(self, ago):
        """The night's sync. A day's orders in one stock or contract are booked together, at the latest two nights later, and none under
        a day that has not come."""
        Clock.stands = _moment(ago, 20 * 60 + 30)
        batches = defaultdict(list)
        for o in self.orders:
            if o.n not in self.booked:
                batches[(o.ago, o.what)].append(o)
        due = [o for (day_of, _what), batch in batches.items() if (self.dates != SETTLED or day_of > ago) and (
            ago <= LAST or day_of >= ago + 2 or self.dice.random() < 0.6) for o in batch]
        records, full = [r for o in due for r in self._records(o)], self.dice.random() < 0.2
        self.story.append(f"sync {ago} days ago{', all of it' if full else ''}, {[(r['id'], r['units'], r['price'], r['trade_date']) for r in records]}")
        self.broker.syncs(*records, full=full)
        self.booked |= {o.n for o in due}
        self.told |= self.booked

    def lists(self, ago, at_last=False):
        """The broker's list of options, as it was at some hour of the day or on the evening before. It does not always say when. `at_last`: of
        this hour, and with everything that was sold taken off. Its price is the average of what is still held."""
        then, known = ((ago, 20 * 60 + 30), True) if at_last else (
            self.dice.choice(((ago + 1, 20 * 60), (ago, 9 * 60), (ago, 13 * 60), (ago, 20 * 60))), self.dice.random() < 0.8)
        run("UPDATE j2_broker_accounts SET holdings_synced_at = ?", _moment(*then).isoformat() if known else None)
        lots = defaultdict(list)
        for o in self.orders:
            if _moment(o.ago, o.minute) <= _moment(*then) and (o.buys or at_last or o.ago - then[0] >= o.lag):
                lots[o.what] = lots[o.what] + [o.price] * o.units if o.buys else lots[o.what][o.units:]
        self.story.append(f"list {ago} days ago, made {then}{'' if known else ', which it does not say'}: { {w: prices for w, prices in lots.items() if prices} }")
        option_reconstruct.reconcile_option_holdings("u1", self.broker.ba, [
            {**_holding(contract, self.sign * len(lots[what])), "average_purchase_price": 100 * sum(lots[what]) / len(lots[what])}
            for what, (_stock, contract) in enumerate(THINGS) if contract and lots[what]])

    def by_hand(self, ago):
        """Nobody saw the end of a contract, a sale or its last day: the member closes it in the Journal, before the broker has said so. When
        more is held than was sold, they take the lot they bought last for the one that was sold, if it is of that size; and what they end is a
        guess, too, when another order of the contract is still unknown. What the broker's list has taken off already, they leave as it is."""
        for what, strike in enumerate(STRIKES):
            last = next((o for o in reversed(self.orders) if o.what == what), None) if strike else None
            rows = [r for r in self.rows() if r.what == what and r.sold is None]
            if not last or last.buys or last.n not in self.missed - self.told - self.guessed or not rows or self.dice.random() > 0.7:
                continue
            if sum(r.units for r in rows) <= sum(o.units if o.buys else -o.units for o in self.orders if o.what == what):
                continue
            if sum(r.units for r in rows) == last.units:
                if any(self.orders[n].what == what for n in self.missed - self.told - {last.n}):
                    self.guessed.add(last.n)
                    self.whole.add(last.n)
                else:
                    self.told.add(last.n)
                    self.ended.add(last.n)
            elif rows[-1].units == last.units:
                rows = rows[-1:]
                self.guessed.add(last.n)
            else:
                continue
            if any(map(self._from_the_list, rows)):
                self.listed_ended.add(last.n)
            for r in rows:
                options_service.close_strategy("u1", r.row["id"], {"exitPrices": {"0": last.price}, "exitDate": on(ago),
                                                                   "status": "closed" if last.price else "expired"})
            self.story.append(f"order {last.n} put down by hand {ago} days ago, as the end of {[r.bought for r in rows]}")

    # -- the two compared --
    def _place(self, o):
        """Where an order stands. One that nobody saw, and that the broker dates with the day alone, can only be the last of its day, and a
        purchase the first."""
        unknown = o.n in self.missed and self.dates == "with the day alone"
        return -o.ago, (0 if o.buys else 24 * 60) if unknown else o.minute, o.n

    def says(self):
        """First in, first out, of what the journal has been told: {(what, bought, sold): (units, cost)}, {what: units held}, and of the options
        what was sold beyond the purchases it has been told of, {what: [[units, price]]}, the last first."""
        lots, closed, beyond = defaultdict(list), defaultdict(lambda: [0, 0.0]), defaultdict(list)
        for o in sorted((o for o in self.orders if o.n in self.told), key=self._place):
            if o.buys:
                lots[o.what].append([o.price, o.units])
                continue
            left = o.units if o.price else math.inf      # what is still open on the last day has run out, whatever number the record names
            while left and lots[o.what]:      # of a sale whose purchase nobody has seen yet, nothing can be said
                lot = lots[o.what][0]
                took = min(left, lot[1])
                entry = closed[(o.what, lot[0] if STRIKES[o.what] else None, o.price)]
                entry[0], entry[1] = entry[0] + took, entry[1] + took * lot[0]
                left, lot[1] = left - took, lot[1] - took
                if not lot[1]:
                    lots[o.what].pop(0)
            beyond[o.what].insert(0, [left, o.price])
        return {k: (u, round(c, 2)) for k, (u, c) in closed.items()}, {w: [p for p, _u in left] for w, left in lots.items() if left}, {
            w: sum(u for _p, u in left) for w, left in lots.items() if left and STRIKES[w]}, beyond

    def rows(self):
        """The journal's trades."""
        return [Row([s for s, c in THINGS].index(r["symbol"]), None, round(r["exit_price"], 4), r["shares"], r["shares"] * r["entry_price"], r)
                for r in self.broker.shares()] + [
            Row(STRIKES.index(r["strike"]), round(r["entry_price"], 4), None if r["status"] == "open" else round(r["exit_price"] or 0, 4), r["qty"],
                r["qty"] * r["entry_price"], r) for r in self.broker.options()]

    @staticmethod
    def _from_the_list(r):
        return str(r.row["external_id"]).startswith("bkoptpos:")

    def agree(self, step, at_last=False, days_later=False):
        # All that was held has ended: once every order before it is known, there was nothing to guess.
        for n in [*self.guessed & self.whole]:
            if not any(o.what == self.orders[n].what and o.n not in self.told for o in self.orders[:n]):
                self.guessed.remove(n)
                self.told.add(n)
                self.ended.add(n)
        # What the member puts down is no record: a later sale takes the purchases that were sold with it, until the broker has booked it.
        # And the lot they took for the sold one is not the one the broker's books take.
        apart = {self.orders[n].what for n in self.ended - self.booked if any(o.what == self.orders[n].what for o in self.orders[n + 1:])} | {
            self.orders[n].what for n in self.guessed - self.booked} | {
            self.orders[n].what for n in self.listed_ended if any(o.what == self.orders[n].what and o.n not in self.booked for o in self.orders[:n])}
        closed, held = defaultdict(lambda: [0, 0.0]), Counter()
        rows = [r for r in self.rows() if r.what not in apart]
        want, lots, still, beyond = self.says()
        for r in rows:
            if r.sold is None:
                held[r.what] += r.units
            elif self._from_the_list(r):      # nobody saw its purchase, but a list had named it: the sales that were seen have ended it, at their prices
                left, got = r.units, 0.0
                for sale in beyond[r.what]:
                    took = min(left, sale[0])
                    left, got, sale[0] = left - took, got + took * sale[1], sale[0] - took
                assert not left and abs(got / r.units - r.sold) < 1e-4, "\n".join([step, *self.story, f"{r.row['external_id']}: {r[:5]}"])
            else:
                entry = closed[(r.what, r.bought, r.sold)]
                entry[0], entry[1] = entry[0] + r.units, entry[1] + r.cost
        want = {k: v for k, v in want.items() if k[0] not in apart}
        lots, still = ({what: v for what, v in part.items() if what not in apart} for part in (lots, still))
        step = "\n".join([step, *self.story, *(f"{r.row['external_id']}: {r[:5]}, {r.row['setup']}" for r in rows)])
        assert {k: (u, round(c, 2)) for k, (u, c) in closed.items()} == want, step
        # of a contract whose sale nobody saw, the ledger and the broker's list say different numbers until it is booked
        unsure = {self.orders[n].what for n in self.missed - self.told}
        # and while a row from the list stands, the next list has not said yet what became of it
        standing = {r.what for r in rows if self._from_the_list(r) and r.sold is None}
        assert not (at_last and (standing or [r for r in rows if self._from_the_list(r)])), step
        unsure |= standing
        assert {w: u for w, u in held.items() if w not in unsure} == {w: u for w, u in still.items() if w not in unsure}, step
        # A sale nobody had seen puts the sales after it on other purchases. What was written on a trade that never was is gone with it.
        there = {*want} | {(what, bought, None) for what, prices in lots.items() for bought in prices}
        self.words = {text: t for text, t in self.words.items() if t[0] in apart or any(self._is(t, k) for k in there)}
        gone = {text: t for text, t in self.words.items() if t[0] not in unsure | apart and not any(r.row["setup"] == text and self._is(t, r) for r in rows)
                and not self._are_one_now(t, rows)}
        assert gone == {}, step
        waits = {json.loads(a["row_json"]).get("notes") for a in self.broker.aside()}
        for text, (what, seen) in self.on_listed.items():
            if what not in unsure | apart:
                on = [r for r in rows if r.what == what and text in (r.row["notes"] or "")]
                if not on and text in waits and not days_later:
                    self.waited.add(text)
                    continue
                bought = {o.price: _moment(o.ago, o.minute) for o in self.orders if o.what == what and o.buys}
                assert len(on) == 1 and bought[on[0].bought] <= seen, f"{text} stands on {[(r.bought, r.sold) for r in on]}, first seen {seen}\n{step}"

    def _are_one_now(self, told, rows):
        """A sale that nobody had seen: parts of one purchase are one trade again. Each had a setup of its own, and a trade has one."""
        its = {text for text, t in self.words.items() if t[:2] == told[:2]}
        now = [r.row["setup"] for r in rows if (r.what, r.bought) == told[:2]]
        return 0 < len(now) < len(its) and {*now} <= its

    @staticmethod
    def _is(told, trade):
        """The trade a text was written on: what was written on an open option is on what became of it."""
        what, bought, sold = told
        return what == trade[0] and bought == trade[1] and (sold is None or sold == trade[2])

    def writes(self):
        """A setup on some of the trades that have none, and a note on the rows from the broker's list."""
        for r in self.rows():
            if self._from_the_list(r):
                if r.sold is None and not r.row["notes"]:
                    text = f"note {len(self.on_listed)} on a row from the list"
                    self.on_listed[text] = (r.what, datetime.fromisoformat(r.row["entry_date"]))
                    write_on(r.row, notes=text)
            elif not r.row["setup"] and not any(self._is(t, r) for t in self.words.values()) and self.dice.random() < 0.6:
                text = f"setup {len(self.words)} of {r.row['id'][:6]}"
                self.words[text] = (r.what, r.bought, r.sold)
                write_on(r.row, setup=text)

    def results(self):
        """What the closed trades of the journal made after fees, and what the books say."""
        made = sum((r.row["pnl_dollar"] or 0) - (0 if STRIKES[r.what] else r.row["fees"]) for r in self.rows() if r.sold is not None)
        booked = sum((self.sign * 100 if STRIKES[what] else 1) * (sold * units - cost) - (2 if sold else 1) * FEE * units
                     for (what, _bought, sold), (units, cost) in self.says()[0].items())
        return round(made, 2), round(booked, 2)


MISSES = {(0.0, 0.0): "every fill seen", (0.3, 0.0): "some sales missed", (0.3, 0.7): "some purchases missed too"}
#: of the hundreds that were run, the ones that had found the most
SEEDS = {"every fill seen": (3, 6, 19, 57), "some sales missed": (3, 6, 19, 57, 224, 626),
         "some purchases missed too": (0, 3, 6, 9, 18, 19, 38, 43, 44, 57, 116, 128, 142, 155, 180, 206, 210, 211, 234, 264, 286, 298, 301, 342, 349, 355,
                                       418, 452, 491, 509, 579, 658, 770, 829)}
#: in which a row from the list had stood for some that were sold, and what was written on it had to wait for a trade
WAITED = (452, 491, 509)
#: and some of them for a member who writes options
WRITTEN = {"every fill seen": (3, 57), "some sales missed": (6, 19), "some purchases missed too": (0, 57, 142, 211, 286)}


#: of an order that nobody saw, and that comes under the day it settles, nobody can say on which day it was
@pytest.mark.parametrize("way, dates, misses, seed", [
    (way, dates, misses, seed) for way, seeds in ((dict, SEEDS), (_written, WRITTEN)) for dates in DATES for misses, name in MISSES.items() for seed in seeds[name]
    if dates != SETTLED or misses == (0.0, 0.0)], ids=lambda v: MISSES[v] if isinstance(v, tuple) else {dict: "bought", _written: "written"}.get(v, str(v)))
def test_after_every_step_the_journal_holds_what_the_broker_books(broker, monkeypatch, way, dates, misses, seed):  # noqa: F811
    monkeypatch.setattr(activities_store, "PORTION", 1 if seed % 2 else 100)
    monkeypatch.setattr(activities_store, "_LETS_OTHERS_IN", 0)
    for module in (activities_store, balances, connections, dedup, hand_over, open_positions, option_reconstruct, options_service, recent_orders, sync,
                   timeutil, trades_service, untold):
        monkeypatch.setattr(module, "datetime", Clock)
    run("UPDATE j2_broker_accounts SET created_at = ?", at(FIRST + 20))
    books = Books(broker, seed, dates, misses, way)
    for ago in range(FIRST, LAST - 1, -1):
        books.trades(ago)
        for minute in (9 * 60 + 25, 12 * 60, 16 * 60 + 10):
            books.looks(ago, minute)
            books.agree(f"{ago} days ago, the look at minute {minute}")
        books.writes()
        books.by_hand(ago)
        books.agree(f"{ago} days ago, closed by hand")
        books.syncs(ago)
        books.agree(f"{ago} days ago, the night's sync")
        books.lists(ago)
        books.agree(f"{ago} days ago, the broker's list")
        books.writes()
    books.syncs(LAST - 1)
    books.agree("the day after")
    books.lists(LAST - 1, at_last=True)
    books.agree("the list of that evening", at_last=True)
    was = books.rows()
    broker.syncs()
    books.agree("one sync more")
    assert books.rows() == was
    assert books.results()[0] == books.results()[1]
    assert not books.waited or seed in WAITED
    Clock.stands = _moment(LAST - 1 - hand_over.LIST_LAGS_DAYS - 1, 20 * 60 + 30)
    broker.syncs()
    books.agree("some days later", at_last=True, days_later=True)
