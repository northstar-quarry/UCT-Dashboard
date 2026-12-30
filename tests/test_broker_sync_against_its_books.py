"""The journal against the broker's own books, over days that are made up at random (2026-12-30).

tests/test_broker_hand_over.py holds the cases somebody thought of. Here a member trades two stocks and two contracts for ten days, in few
sizes, so that many orders look alike. The look for new fills sees them during the day, more than once, and misses some sales. The broker
books a day's orders in one stock or contract that night or up to two nights later, whole or in pieces, with the time, with the time as New
York writes it, or with the day alone. Its list of options is a day behind now and then. The member writes on trades, and closes an option
by hand whose sale nobody saw. After EVERY step the journal holds what the broker's books make of the orders it has been told of: first in,
first out, each at its own prices, none twice and none missing, and what was written on a trade stands on that trade. At the end every fee
is paid once. Every order has a price of its own, so a trade is known by its prices."""
from __future__ import annotations

import random
from collections import Counter, defaultdict
from datetime import datetime, timezone
from typing import NamedTuple

import pytest

from api.services.journal_two import options as options_service
from api.services.journal_two import trades as trades_service
from api.services.journal_two.broker import activities_store, balances, connections, dedup, hand_over, option_reconstruct, recent_orders, sync
from tests.test_broker_hand_over import CALL, NY, _holding, at, broker, empty_file, on, order, record, run, write_on  # noqa: F401 -- two are fixtures

THINGS = (("NVDA", None), ("AMD", None), ("NVDA", CALL), ("NVDA", {**CALL, "strike_price": 210.0}))
STRIKES = [contract and contract["strike_price"] for _stock, contract in THINGS]
FIRST, LAST = 10, 1      # days ago
FEE = 0.5                # a piece, on the way in and on the way out


class Clock(datetime):
    """The time at the member's desk. The days are gone through one after the other, and what the sync does depends on what day it is."""
    stands: datetime

    @classmethod
    def now(cls, tz=None):
        return cls.stands.astimezone(tz)


def _moment(ago, minute, seconds=0):
    return datetime.fromisoformat(f"{on(ago)}T{minute // 60:02d}:{minute % 60:02d}:{seconds:02d}").replace(tzinfo=NY)


#: how a broker dates its records
DATES = {"with the time": lambda moment: moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
         "with the time in New York": lambda moment: moment.isoformat(),
         "with the day alone": lambda moment: f"{moment:%Y-%m-%d}T00:00:00Z"}


class Order(NamedTuple):
    n: int
    what: int            # which of THINGS
    buys: bool
    units: int
    price: float
    ago: int
    minute: int


class Row(NamedTuple):
    what: int
    bought: float | None  # of shares: None, a sale is one trade whatever it was bought in
    sold: float | None    # of an open option: None
    units: float
    cost: float
    row: dict


class Books:
    """The broker's side: every order, and what the journal has been told of it."""

    def __init__(self, broker, seed, dates, misses):
        self.broker, self.dice, self.dates, self.misses = broker, random.Random(seed), dates, misses
        self.orders, self.held = [], Counter()
        self.missed, self.booked, self.told = set(), set(), set()
        self.words = {}      # a text the member wrote -> (what, bought, sold) of the trade it stands on

    # -- what happens at the broker --
    def trades(self, ago):
        """The orders of one day. Nothing is sold that is not held."""
        for minute in sorted(self.dice.sample(range(9 * 60 + 35, 15 * 60 + 55), self.dice.randint(0, 5))):
            what = self.dice.randrange(len(THINGS))
            buys = not self.held[what] or self.dice.random() < 0.45
            units = self.dice.randint(1, 3 if buys else min(3, self.held[what]))
            self.orders.append(Order(len(self.orders), what, buys, units, round((3 if STRIKES[what] else 100) + len(self.orders) / 100, 2), ago, minute))
            self.held[what] += units if buys else -units

    def _said(self, make, o, ident, units, when, **more):
        stock, contract = THINGS[o.what]
        way = ("OPEN" if o.buys else "CLOSE") if contract else ("BUY" if o.buys else "SELL")
        return make(ident, way, units, o.price, when, contract=contract, stock=stock, **more)

    def _fill(self, o):
        """The order as the look for new fills reads it; once it is booked it comes under another id now and then."""
        again = "x" if o.n in self.booked and self.dice.random() < 0.3 else ""
        return self._said(order, o, f"o{o.n:03d}{again}", o.units, DATES["with the time"](_moment(o.ago, o.minute)))

    def _records(self, o):
        """The broker's final word on it, some seconds beside the fill: one record, or two that add up to it."""
        first = self.dice.randint(1, o.units - 1) if o.units > 1 and self.dice.random() < 0.3 else 0
        when = DATES[self.dates](_moment(o.ago, o.minute, self.dice.randint(0, 50)))
        return [self._said(record, o, f"r{o.n:03d}-{i}", units, when, fee=FEE * units) for i, units in enumerate((o.units - first, first)) if units]

    # -- what the journal does with it --
    def looks(self, ago, minute):
        """Every order of the last 24 hours. Some sales are missed: nobody looked at that hour, and it stays so."""
        Clock.stands = _moment(ago, minute)
        seen = [o for o in self.orders if _moment(ago + 1, minute) <= _moment(o.ago, o.minute) <= Clock.stands and o.n not in self.missed]
        self.missed |= {o.n for o in seen if o.n not in self.told and not o.buys and self.dice.random() < self.misses}
        seen = [o for o in seen if o.n not in self.missed]
        self.broker.looks(*map(self._fill, seen))
        self.told |= {o.n for o in seen}

    def syncs(self, ago):
        """The night's sync. A day's orders in one stock or contract are booked together, at the latest two nights later."""
        Clock.stands = _moment(ago, 20 * 60 + 30)
        batches = defaultdict(list)
        for o in self.orders:
            if o.n not in self.booked:
                batches[(o.ago, o.what)].append(o)
        due = [o for (day_of, _what), batch in batches.items() if ago == LAST or day_of >= ago + 2 or self.dice.random() < 0.6 for o in batch]
        self.broker.syncs(*[r for o in due for r in self._records(o)], full=self.dice.random() < 0.2)
        self.booked |= {o.n for o in due}
        self.told |= self.booked

    def lists(self, ago):
        """The broker's list of options. Now and then it still names what was sold on that day."""
        behind, held = self.dice.random() < 0.5, Counter()
        for o in self.orders:
            if o.buys or not (behind and o.ago == ago):
                held[o.what] += o.units if o.buys else -o.units
        option_reconstruct.reconcile_option_holdings("u1", self.broker.ba, [
            _holding(contract, held[what]) for what, (_stock, contract) in enumerate(THINGS) if contract and held[what]])

    def by_hand(self, ago):
        """The last order in a contract was a sale that nobody saw: the member closes it in the Journal, before the broker has said so."""
        for what, strike in enumerate(STRIKES):
            last = next((o for o in reversed(self.orders) if o.what == what), None) if strike else None
            rows = [r for r in self.rows() if r.what == what and r.sold is None]
            if last and last.n in self.missed - self.told and len(rows) == 1 and rows[0].units == last.units and self.dice.random() < 0.7:
                options_service.close_strategy("u1", rows[0].row["id"], {"exitPrices": {"0": last.price}, "exitDate": on(ago), "status": "closed"})
                self.told.add(last.n)

    # -- the two compared --
    def _place(self, o):
        """Where an order stands. One that nobody saw, and that the broker dates with the day alone, can only be the last of its day."""
        unknown = o.n in self.missed and self.dates == "with the day alone"
        return -o.ago, 24 * 60 if unknown else o.minute, o.n

    def says(self):
        """First in, first out, of what the journal has been told: {(what, bought, sold): (units, cost)}, and {what: units held}."""
        lots, closed = defaultdict(list), defaultdict(lambda: [0, 0.0])
        for o in sorted((o for o in self.orders if o.n in self.told), key=self._place):
            if o.buys:
                lots[o.what].append([o.price, o.units])
                continue
            left = o.units
            while left:
                lot = lots[o.what][0]
                took = min(left, lot[1])
                entry = closed[(o.what, lot[0] if STRIKES[o.what] else None, o.price)]
                entry[0], entry[1] = entry[0] + took, entry[1] + took * lot[0]
                left, lot[1] = left - took, lot[1] - took
                if not lot[1]:
                    lots[o.what].pop(0)
        return {k: (u, round(c, 2)) for k, (u, c) in closed.items()}, {w: [p for p, _u in left] for w, left in lots.items() if left}, {
            w: sum(u for _p, u in left) for w, left in lots.items() if left and STRIKES[w]}

    def rows(self):
        """The journal's trades."""
        return [Row([s for s, c in THINGS].index(r["symbol"]), None, round(r["exit_price"], 4), r["shares"], r["shares"] * r["entry_price"], r)
                for r in self.broker.shares()] + [
            Row(STRIKES.index(r["strike"]), round(r["entry_price"], 4), None if r["status"] == "open" else round(r["exit_price"], 4), r["qty"],
                r["qty"] * r["entry_price"], r) for r in self.broker.options()]

    def agree(self, step):
        closed, held = defaultdict(lambda: [0, 0.0]), Counter()
        rows = self.rows()
        for r in rows:
            if r.sold is None:
                held[r.what] += r.units
            else:
                entry = closed[(r.what, r.bought, r.sold)]
                entry[0], entry[1] = entry[0] + r.units, entry[1] + r.cost
        want, lots, still = self.says()
        assert {k: (u, round(c, 2)) for k, (u, c) in closed.items()} == want, step
        # of a contract whose sale nobody saw, the ledger and the broker's list say different numbers until it is booked
        unsure = {self.orders[n].what for n in self.missed - self.told}
        assert {w: u for w, u in held.items() if w not in unsure} == {w: u for w, u in still.items() if w not in unsure}, step
        # A sale nobody had seen puts the sales after it on other purchases. What was written on a trade that never was is gone with it.
        there = {*want} | {(what, bought, None) for what, prices in lots.items() for bought in prices}
        self.words = {text: t for text, t in self.words.items() if any(self._is(t, k) for k in there)}
        gone = {text: t for text, t in self.words.items() if t[0] not in unsure and not any(r.row["setup"] == text and self._is(t, r) for r in rows)}
        assert gone == {}, step

    @staticmethod
    def _is(told, trade):
        """The trade a text was written on: what was written on an open option is on what became of it."""
        what, bought, sold = told
        return what == trade[0] and bought == trade[1] and (sold is None or sold == trade[2])

    def writes(self):
        """A setup on some of the trades that have none."""
        for r in self.rows():
            if not r.row["setup"] and not any(self._is(t, r) for t in self.words.values()) and self.dice.random() < 0.6:
                text = f"setup {len(self.words)} of {r.row['id'][:6]}"
                self.words[text] = (r.what, r.bought, r.sold)
                write_on(r.row, setup=text)

    def results(self):
        """What the closed trades of the journal made after fees, and what the books say."""
        made = sum((r.row["pnl_dollar"] or 0) - (0 if STRIKES[r.what] else r.row["fees"]) for r in self.rows() if r.sold is not None)
        booked = sum((100 if STRIKES[what] else 1) * (sold * units - cost) - 2 * FEE * units for (what, _b, sold), (units, cost) in self.says()[0].items())
        return round(made, 2), round(booked, 2)


@pytest.mark.parametrize("dates", DATES)
@pytest.mark.parametrize("misses", (0.0, 0.3), ids=("every fill seen", "some sales missed"))
@pytest.mark.parametrize("seed", range(20))
def test_after_every_step_the_journal_holds_what_the_broker_books(broker, monkeypatch, seed, misses, dates):  # noqa: F811
    for module in (activities_store, balances, connections, dedup, hand_over, option_reconstruct, options_service, recent_orders, sync, trades_service):
        monkeypatch.setattr(module, "datetime", Clock)
    run("UPDATE j2_broker_accounts SET created_at = ?", at(FIRST + 20))
    books = Books(broker, seed, dates, misses)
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
    was = books.rows()
    broker.syncs()
    books.agree("one sync more")
    assert books.rows() == was
    assert books.results()[0] == books.results()[1]
