"""Which record stands for which fill (broker/fill_match.py): one for one, the nearest first, then what adds up. Nothing here reads a database."""
from __future__ import annotations

import random
import time

import pytest

from api.services.journal_two.broker import fill_match as fm

CALL = {"underlying_symbol": {"symbol": "NVDA"}, "strike_price": 200, "expiration_date": "2027-01-15", "option_type": "CALL"}


def act(ident, units=2, when="2026-12-28T15:30:00Z", way="BUY", price=3.0, symbol="NVDA", contract=None):
    return fm.Fill(ident, {"id": ident, "type": way, "units": units, "price": price, "trade_date": when, "symbol": {"symbol": symbol},
                           **({"option_symbol": contract} if contract else {})})


def pairs(fills, records):
    return sorted(("+".join(f.key for f in fs), "+".join(r.key for r in rs)) for fs, rs in fm.records_of(fills, records))


@pytest.mark.parametrize("other", (
    {"contract": {**CALL, "underlying_symbol": {"symbol": "AMD"}}}, {"way": "SELL"}, {"units": 1}, {"units": 2.5}, {"when": "2026-12-27T00:00:00Z"}, {"when": "2026-12-31T00:00:00Z"},
    {"contract": {**CALL, "strike_price": 202.5}}, {"contract": {**CALL, "expiration_date": "2027-01-22"}}, {"contract": {**CALL, "option_type": "PUT"}},
    {"contract": None}))
def test_a_neighbour_is_never_the_record(other):
    """All but one thing is the same: symbol, way, number, day, strike, last day, call or put, option or share."""
    assert pairs([act("fill", contract=CALL)], [act("r", **{"contract": CALL, **other})]) == []
    assert pairs([act("fill", contract=CALL)], [act("r", contract=CALL)]) == [("fill", "r")]


def test_shares_of_another_stock_are_never_the_record():
    assert pairs([act("fill")], [act("r", symbol="AMD")]) == [] and pairs([act("fill")], [act("r")]) == [("fill", "r")]


@pytest.mark.parametrize("contract", (
    {**CALL, "strike_price": "200.00"}, {**CALL, "strike_price": 200.0}, {**CALL, "option_type": "call"}, {**CALL, "expiration_date": "2027-01-15T00:00:00Z"}))
def test_a_contract_is_the_same_however_it_is_written(contract):
    assert pairs([act("fill", contract=CALL)], [act("r", contract=contract)]) == [("fill", "r")]


@pytest.mark.parametrize("fill,record,fits", (
    ("2026-12-28T15:30:00Z", "2026-12-28T00:00:00Z", True),            # the day alone
    ("2026-12-28T15:30:00Z", "2026-12-30T00:00:00Z", True),            # the day it settles
    ("2026-12-28T15:30:00Z", "2026-12-27T00:00:00Z", False),           # a trade is never booked before it is made
    ("2026-12-29T00:30:00Z", "2026-12-28T00:00:00Z", True),            # 7:30 PM in New York on the 28th
    ("2026-12-29T00:30:00Z", "2026-12-29T00:30:00Z", True),
    ("2026-12-28T15:30:00Z", "2026-12-28T04:00:00Z", True),            # midnight in New York, written as an hour of the 28th ...
    ("2026-12-28T15:30:00Z", "2026-12-28T05:00:00Z", True),
    ("2026-12-28T15:30:00Z", None, False)))
def test_a_record_is_of_the_day_of_its_fill_or_up_to_two_days_later(fill, record, fits):
    assert bool(pairs([act("fill", when=fill)], [act("r", when=record)])) is fits


def test_the_nearest_day_then_minute_then_price():
    day = "2026-12-28T{}:00Z"
    fills = [act("early", when=day.format("15:00")), act("late", when=day.format("19:00")), act("next", when="2026-12-29T15:00:00Z")]
    assert pairs(fills, [act("r", when=day.format("18:59"))]) == [("late", "r")]
    assert pairs(fills, [act("r", when="2026-12-29T00:00:00Z")]) == [("next", "r")]
    alike = [act("cheap", price=3.0), act("dear", price=3.4)]
    assert pairs(alike, [act("a", when="2026-12-28T00:00:00Z", price=3.41), act("b", when="2026-12-28T00:00:00Z", price=3.0)]) == [("cheap", "b"), ("dear", "a")]


@pytest.mark.parametrize("before,after", ((100.01, 100.05), (3.17, 3.18)))
def test_the_very_same_price_is_nearer_than_a_close_one(before, after):
    """A broker that dates by the day of settlement books yesterday's order under today's date, beside today's order of the same number at
    nearly the same price."""
    fills = [act("yesterday", when="2026-12-28T15:30:00Z", price=before), act("today", when="2026-12-29T15:30:00Z", price=after)]
    r, s = act("r", when="2026-12-29T00:00:00Z", price=before), act("s", when="2026-12-30T00:00:00Z", price=after)
    assert pairs(fills, [r]) == [("yesterday", "r")] and pairs(fills, [s]) == [("today", "s")]
    assert pairs(fills, [s, r]) == pairs(fills[::-1], [r, s]) == [("today", "s"), ("yesterday", "r")]
    # at a broker that dates by the day of the trade, an average it has rounded otherwise is still the record of that day
    for off in (0.004, 0.01):
        assert pairs([act("fill", price=before + off), act("later", when="2026-12-29T15:30:00Z", price=before)],
                     [act("a", when="2026-12-28T00:00:00Z", price=before), act("b", when="2026-12-29T00:00:00Z", price=before)]) == [("fill", "a"), ("later", "b")]


def test_of_two_orders_the_nearer_one_gets_the_pieces():
    fills = [act("cheap", 2, price=3.2), act("dear", 2, price=3.3)]
    pieces = [act(k, 1, "2026-12-28T00:00:00Z", price=p) for k, p in (("a", 3.28), ("b", 3.32))]
    assert pairs(fills, pieces) == pairs(fills[::-1], pieces) == [("dear", "a+b")]


def test_pieces_add_up_to_the_whole_either_way_round():
    assert pairs([act("fill", 10)], [act("a", 6), act("b", 4)]) == [("fill", "a+b")]
    assert pairs([act("a", 6), act("b", 4)], [act("r", 10)]) == [("a+b", "r")]
    assert pairs([act("fill", 1)], [act("a", 0.3333), act("b", 0.6667)]) in ([("fill", "a+b")], [("fill", "b+a")])
    assert pairs([act("fill", 10)], [act("a", 6), act("b", 3)]) == []                       # the rest has not been booked yet
    assert pairs([act("fill", 10)], [act("a", 6), act("b", 4, when="2026-12-29T15:30:00Z")]) == []      # of two days
    # one of the whole's size goes first, and what one has used the next one does not get
    assert pairs([act("one", 10), act("two", 10)], [act("whole", 10), act("a", 6), act("b", 4)]) == [("one", "whole"), ("two", "a+b")]
    assert pairs([act("one", 10), act("two", 4)], [act("a", 6), act("b", 4), act("c", 4)]) in ([("one", "a+b"), ("two", "c")], [("one", "a+c"), ("two", "b")])


def test_a_big_order_in_many_odd_pieces_is_one_order():
    """Ten thousand shares in fourteen pieces: the search for a sum gave up before it had tried them all together."""
    sizes = [2 ** i for i in range(13)] + [1809]
    found = fm.records_of([act("fill", 10000)], [act(f"r{i:02d}", n) for i, n in enumerate(sizes)])
    assert [(len(fs), len(rs)) for fs, rs in found] == [(1, 14)]


@pytest.mark.parametrize("sold_one", ("2026-12-28T15:30:00Z", "2026-12-29T15:20:00Z"), ids=("yesterday", "the same morning"))
@pytest.mark.parametrize("booked", ("2026-12-29T19:30:20Z", "2026-12-29T00:00:00Z"), ids=("with the time", "with the day alone"))
def test_a_sale_booked_in_pieces_is_not_the_smaller_sale_before_it(booked, sold_one):
    """One sold, which the broker has not booked yet, and two sold later, booked as one and one: a piece is not the record of the first."""
    fills = [act("one", 1, sold_one, price=3.05), act("two", 2, "2026-12-29T19:30:00Z", price=3.07)]
    pieces = [act("a", 1, booked, price=3.07), act("b", 1, booked, price=3.07)]
    assert pairs(fills, pieces) == [("two", "a+b")]
    assert pairs(fills, [*pieces, act("c", 1, booked, price=3.05)]) == [("one", "c"), ("two", "a+b")]
    # an order filled at two prices is known by its average: its pieces stand further away, and are still the nearest there are
    assert pairs([act("three", 3, "2026-12-29T19:30:00Z", price=3.1)], [act(k, 1, booked, price=p) for k, p in (("a", 3.0), ("b", 3.1), ("c", 3.2))]) == [
        ("three", "b+a+c")]


def test_booked_a_day_later_an_order_is_known_by_what_it_cost():
    """In pieces at several prices it is known by their average; at another price than the order's it is another order."""
    fill = [act("ten", 10, "2026-12-28T19:30:00Z", price=3.14)]
    assert pairs(fill, [act("six", 6, "2026-12-29T00:00:00Z", price=3.1), act("four", 4, "2026-12-29T00:00:00Z", price=3.2)]) == [("ten", "six+four")]
    assert pairs(fill, [act("other", 10, "2026-12-29T00:00:00Z", price=3.2)]) == []
    assert pairs(fill, [act("other", 10, "2026-12-28T00:00:00Z", price=3.2)]) == [("ten", "other")]      # on its own day: a correction


def test_nothing_is_used_twice_whatever_comes(seed=7):
    dice = random.Random(seed)
    for _ in range(200):
        made = [[act(f"{kind}{i}", dice.choice((1, 2, 3, 4, 6, 10)), f"2026-12-{dice.randint(26, 30)}T{dice.randint(14, 20)}:00:00Z", dice.choice(("BUY", "SELL")))
                 for i in range(dice.randint(0, 9))] for kind in ("f", "r")]
        found = fm.records_of(*made)
        for side in (0, 1):
            used = [x.key for pair in found for x in pair[side]]
            assert len(used) == len(set(used))
        for fs, rs in found:
            assert sum(f.size for f in fs) == sum(r.size for r in rs) and len({x.same for x in fs + rs}) == 1 and min(len(fs), len(rs)) == 1


def test_a_very_busy_day_takes_no_time():
    """Five hundred fills of one stock in a day, all booked in thirds."""
    fills = [act(f"f{i}", 3 + i % 7, f"2026-12-28T{14 + i % 6}:{i % 60:02d}:00Z") for i in range(500)]
    records = [act(f"r{i}{p}", (3 + i % 7) / 3, "2026-12-28T00:00:00Z") for i in range(500) for p in "abc"]
    began = time.perf_counter()
    found = fm.records_of(fills, records)
    assert time.perf_counter() - began < 60 and found


@pytest.mark.parametrize("units,price,when,again", (
    (2, 3.0, "2026-12-28T15:30:00Z", True), (2, 3.0, "2026-12-28T15:31:30Z", True), (2, 3.0, "2026-12-28T15:40:00Z", False), (3, 3.0, "2026-12-28T15:30:00Z", False),
    (2, 3.0, "2026-12-28T00:00:00Z", False)))
def test_a_fill_seen_again_is_known_by_its_moment(units, price, when, again):
    assert fm.seen_again(act("again", units, when, price=price), [act("a", 1), act("b", 1)], "2026-12-28T15:30:00Z") is again


def test_the_name_a_clock_is_kept_under_has_not_changed():
    """Its rows are months old: a name written another way would lose them."""
    a = act("x", 2, "2026-12-28T00:00:00Z", contract={**CALL, "strike_price": 200}).act
    assert fm.clock_key(a) == "NVDA|BUY|2.0|2026-12-28|200|2027-01-15|C"
    assert fm.clock_key(act("y", 1.23456, "2026-12-28T00:00:00Z").act) == "NVDA|BUY|1.2346|2026-12-28|"
