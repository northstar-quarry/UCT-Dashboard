"""A broker's shares over days that are made up at random: the trades, the open positions, and what the member wrote on them (2026-12-30).

tests/test_broker_sync_against_its_books.py does this for trades in shares and options that all began under the eyes of the import. Here some shares
were there before the broker's records begin, and only its list of holdings tells of them. The broker is linked on some day in between. A member
trades three stocks for two weeks, and writes on open positions. Every order has a price of its own, so a sale is known by its price."""
from __future__ import annotations

import random
from collections import defaultdict
from typing import NamedTuple

import pytest

from api.services.journal_two import positions as positions_service
from tests.test_broker_hand_over import at, broker, empty_file, order, record  # noqa: F401
from tests.test_broker_open_positions import desk, looks, night, now  # noqa: F401

STOCKS, FIRST, OLD = ("NVDA", "AMD", "CRWD"), 15, 50.0      # days ago; what the shares from before had cost


class Order(NamedTuple):
    n: int
    stock: str
    units: int           # below zero: sold
    price: float
    ago: int
    minute: int

    @property
    def when(self):
        return at(self.ago, f"{self.minute // 60:02d}:{self.minute % 60:02d}")


class Books:
    """The broker's side, and what the journal has been told of it."""

    def __init__(self, desk, seed, late):  # noqa: F811
        self.desk, self.dice, self.late = desk, random.Random(seed), late
        self.before = {s: self.dice.choice((0, 0, 6, 10)) for s in STOCKS}
        self.linked = self.dice.choice((FIRST, 11, 8))
        self.orders, self.missed, self.booked, self.told = [], set(), set(), set()
        self.texts = {}      # what the member wrote -> (the stock, its purchase that began the holding, its last order told of by then, and the last of all)
        self.listed = {}     # the purchase that began what the broker's last list named of a stock
        self.story = [f"before: {self.before}, linked {self.linked} days ago"]

    # -- what happens at the broker --
    def trades(self, ago):
        for minute in sorted(self.dice.sample(range(9 * 60 + 35, 15 * 60 + 55), self.dice.randint(0, 3))):
            stock = self.dice.choice(STOCKS)
            has = self.before[stock] + sum(o.units for o in self.orders if o.stock == stock)
            units = -self.dice.choice((has, has, min(has, 3))) if has and self.dice.random() < 0.6 else self.dice.choice((3, 5, 10))
            self.orders.append(Order(len(self.orders), stock, units, 100 + len(self.orders), ago, minute))
            self.story.append(str(self.orders[-1]))

    def lots(self, stock, orders, old_first=True):
        """First in, first out: ([[price, how many, by which order]] still held, {price of the sale: [how many of known ones, what they cost]}).
        The Journal sells what it knows first, and those from before after it (`old_first`: as the broker does)."""
        held, sold = [[OLD, self.before[stock], None]] if self.before[stock] else [], defaultdict(lambda: [0, 0.0])
        for o in orders:
            if o.stock != stock:
                continue
            if o.units > 0:
                held.insert(len(held) - (not old_first and bool(held) and held[-1][2] is None), [o.price, o.units, o.n])
                continue
            left = -o.units
            while left and held:
                took = min(left, held[0][1])
                if held[0][2] is not None:
                    sold[o.price][0] += took
                    sold[o.price][1] += took * held[0][0]
                left, held[0][1] = left - took, held[0][1] - took
                if not held[0][1]:
                    held.pop(0)
        return held, sold

    # -- what the journal does with it --
    def looks(self, ago, minute):
        seen = [o for o in self.orders if (o.ago == ago and o.minute <= minute) or (o.ago == ago + 1 and o.minute >= minute)]
        if self.late:
            self.missed |= {o.n for o in seen if o.n not in self.told and self.dice.random() < 0.25}
        seen = [o for o in seen if o.n not in self.missed]
        looks(self.desk, ago, f"{minute // 60:02d}:{minute % 60:02d}",
              *(order(f"o{o.n}", "BUY" if o.units > 0 else "SELL", abs(o.units), o.price, o.when, stock=o.stock) for o in seen))
        self.told |= {o.n for o in seen}
        self.story.append(f"look {ago} days ago at {minute // 60}:{minute % 60:02d}: {[o.n for o in seen]}")

    def night(self, ago, at_last=False):
        """The sync at 2:30. Late: a day's orders may be booked up to two nights later, and the list may be of the afternoon before."""
        due = [o for o in self.orders if o.n not in self.booked and (not self.late or at_last or o.ago >= ago + 3 or self.dice.random() < 0.7)]
        made = (ago + 1, self.dice.choice((13, 20))) if self.late and not at_last and self.dice.random() < 0.4 else (ago, 2)
        listed = [o for o in self.orders if o.ago > made[0] or (o.ago == made[0] and o.minute <= made[1] * 60)]
        self.listed = {s: self._began(s, listed) for s in STOCKS}
        holds = [(s, sum(units for _p, units, _n in held), sum(p * units for p, units, _n in held) / sum(units for _p, units, _n in held))
                 for s in STOCKS for held in [self.lots(s, listed)[0]] if held]
        self.story.append(f"night {ago} days ago: {[o.n for o in due]}, list of {made}: {holds}")
        night(self.desk, ago, *(record(f"r{o.n}", "BUY" if o.units > 0 else "SELL", abs(o.units), o.price, o.when, stock=o.stock) for o in due),
              holds=holds, made=(made[0], f"{made[1]:02d}:00"))
        self.booked |= {o.n for o in due}
        self.told |= self.booked
        return {s: (n, p) for s, n, p in holds}

    # -- the two compared --
    def positions(self):
        return positions_service.list_open_positions("u1", account_id=self.desk.account)

    def writes(self, ago):
        """A note on some of the open positions that have none."""
        known = [o for o in self.orders if o.n in self.told]
        for p in self.positions():
            held = self.lots(p["symbol"], known)[0]
            if not p["notes"] and held and self.dice.random() < 0.5:
                text = f"note {len(self.texts)}"
                positions_service.update_position("u1", p["id"], {"notes": text, "setup": f"setup {len(self.texts)}"})
                began = min(self._began(p["symbol"], known), self.listed[p["symbol"]])      # the row may be there because of the list
                self.texts[text] = (p["symbol"], began, max((o.n for o in known if o.stock == p["symbol"]), default=-1), len(self.orders) - 1)
                self.story.append(f"{text} on {p['symbol']} {ago} days ago, begun with {self.texts[text][1]}")

    def _began(self, stock, orders):
        """The purchase that began what is held after these orders, -1: it was there before all of them."""
        return max((o.n for i, o in enumerate(orders) if o.stock == stock and not self._held(stock, orders[:i])), default=-1)

    def _held(self, stock, orders):
        return self.before[stock] + sum(o.units for o in orders if o.stock == stock)

    def agree(self, step, listed=None):
        """`listed`: what the broker's list has, after a night."""
        known = [o for o in self.orders if o.n in self.told]
        rows, places = self.desk.shares(), self.positions()
        said = "\n".join([step, *self.story, *(f"{t['symbol']} {t['side']} {t['shares']} {t['entry_price']}->{t['exit_price']} {t['notes']} {t['position_id'][:12]}" for t in rows),
                          *(f"open {p['symbol']} {p['side']} {p['shares']} at {p['entryPrice']} {p['notes']}" for p in places)])
        want, got = {}, defaultdict(lambda: [0, 0.0])
        for s in STOCKS:
            want.update({(s, price): (n, round(cost, 2)) for price, (n, cost) in self.lots(s, known, old_first=False)[1].items()})
        for t in rows:
            assert t["side"] == "Long", said
            got[(t["symbol"], t["exit_price"])][0] += t["shares"]
            got[(t["symbol"], t["exit_price"])][1] += t["shares"] * t["entry_price"]
        assert {k: (n, round(cost, 2)) for k, (n, cost) in got.items()} == want, said
        has = {p["symbol"]: (p["shares"], round(p["entryPrice"], 2)) for p in places}
        assert len(has) == len(places), said
        if listed is not None:
            assert has == {s: (n, round(p, 2)) for s, (n, p) in listed.items()}, said
        else:      # one whose price is the broker's average is not made larger before the night
            for s in STOCKS:
                now_, bought = self._held(s, known), sum(o.units for o in known if o.stock == s and o.units > 0 and o.n not in self.booked)
                assert now_ - bought <= has.get(s, (0,))[0] <= now_, said
        self.words(rows, places, known, said)

    def words(self, rows, places, known, said):
        """What was written on a position is on it as long as it is there, and on every trade that was sold out of it since; on no other. When the
        broker is late, it was sold and bought again before the member wrote on it, and nobody had told: then it may be about either, and on both."""
        for text, (stock, began, told, last) in self.texts.items():
            wrong = [self._wrong(text, stock, began, n, rows, places, known) for n in dict.fromkeys((told, last))]
            assert not all(wrong), f"{wrong}\n{said}"

    def _wrong(self, text, stock, first, last, rows, places, known):
        """What is wrong with it, when it was written on what was held after the order `last`; or on what the Journal still showed then, when
        all of it had been sold."""
        gone = [o.n for i, o in enumerate(known) if o.stock == stock and not self._held(stock, known[:i + 1])]      # after these nothing was left
        end = next((n for n in gone if n > max(first, last)), None)
        if not self._held(stock, [o for o in known if o.n <= last]):
            end = max((n for n in gone if n <= last), default=last)
        on = {t["exit_price"] for t in rows if t["symbol"] == stock and t["notes"] == text}
        sales = {o.price for o in known if o.stock == stock and o.units < 0 and o.n > last and (end is None or o.n <= end)
                 and self.lots(stock, known, old_first=False)[1].get(o.price, (0,))[0]}
        mine = {o.price for o in known if o.stock == stock and o.units < 0 and o.n >= first and (end is None or o.n <= end)}
        if self.late:
            mine |= {o.price for o in known if o.n > last}
        there = any(p["symbol"] == stock and p["notes"] == text for p in places)
        if not sales <= on <= mine or (there != (end is None) and not (there and self.late)):
            return f"{text}: on {sorted(on)}, sold since {sorted(sales)}, of it {sorted(mine)}, ended with {end}, open {there}"
        return None


#: of the hundreds that were run, the ones that had found something
SEEDS = pytest.mark.parametrize("seed", (0, 3, 7, 8, 14, 15, 18, 20, 166, 329, 487))


@SEEDS
def test_every_step_when_the_broker_is_on_time(desk, seed):  # noqa: F811
    """It books every order the same night, and its list is of that hour. The Journal is right after every look and after every night."""
    books = Books(desk, seed, late=False)
    for ago in range(FIRST, 0, -1):
        if ago <= books.linked:
            books.agree(f"night {ago} days ago", books.night(ago))
            books.writes(ago)
        books.trades(ago)
        if ago <= books.linked:
            for minute in (10 * 60, 13 * 60, 16 * 60):
                books.looks(ago, minute)
                books.agree(f"look {ago} days ago, at minute {minute}")
            books.writes(ago)
    books.agree("the last night", books.night(0, at_last=True))


@SEEDS
def test_in_the_end_when_the_broker_is_late(desk, seed):  # noqa: F811
    """The look misses a quarter of the orders, some are booked two nights later, and the list of holdings may be of the afternoon before. Then what
    stands there in between can be wrong for a night or two. When all is booked, and the broker has made four lists since, everything is right."""
    books = Books(desk, seed, late=True)
    for ago in range(FIRST, 5, -1):
        if ago <= books.linked:
            books.night(ago)
            books.writes(ago)
        books.trades(ago)
        if ago <= books.linked:
            for minute in (10 * 60, 13 * 60, 16 * 60):
                books.looks(ago, minute)
            books.writes(ago)
    for ago in range(5, -1, -1):
        listed = books.night(ago, at_last=ago < 4)
    books.agree("the last night", listed)
