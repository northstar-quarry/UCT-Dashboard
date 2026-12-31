"""The broker's list of what an account holds, day by day: what it says and what the records say, in the order in which they reach the member.

Each of these showed a wrong position, or lost what the member had written on one (review of 2026-12-30). `night` is one sync: the records that
came, then the list, made at eight. `now` is the time at the member's desk."""
from __future__ import annotations

import pytest

from api.services.journal_two import options as options_service
from api.services.journal_two import timeutil
from api.services.journal_two import trades as trades_service
from api.services.journal_two.broker import (activities_store, balances, connections, dedup, hand_over, open_positions, option_reconstruct,
                                             recent_orders, sync, untold)
from tests.test_broker_hand_over import (CALL, LAST_DAY, _by_hand, _holding, _lists, _written, at, broker, day, empty_file, on, order,  # noqa: F401
                                         record, review, reviews, run, write_on)
from tests.test_broker_sync_against_its_books import Clock, _moment

BOTH_WAYS = pytest.mark.parametrize("way, sign", ((dict, 1), (_written, -1)), ids=("bought", "written"))
DATED = pytest.mark.parametrize("dated", (at, lambda days_ago, _clock="": day(days_ago)), ids=("with the time", "with the day alone"))
PLAN = {"setup": "Flag", "notes": "the plan"}


@pytest.fixture
def desk(broker, monkeypatch):  # noqa: F811
    for module in (activities_store, balances, connections, dedup, hand_over, open_positions, option_reconstruct, options_service, recent_orders, sync,
                   timeutil, trades_service, untold):
        monkeypatch.setattr(module, "datetime", Clock)
    monkeypatch.setattr(activities_store, "_LETS_OTHERS_IN", 0)
    run("UPDATE j2_broker_accounts SET created_at = ?", at(60))
    return broker


def now(days_ago, clock):
    hours, minutes = map(int, clock.split(":"))
    Clock.stands = _moment(days_ago, 60 * hours + minutes)


def names(desk, made, *holdings):
    """The broker's list, made then. Gives back what the check after it finds wrong."""
    run("UPDATE j2_broker_accounts SET holdings_synced_at = ?", at(*made))
    return _lists(desk, *holdings)


def night(desk, days_ago, *records, holds=(), made="20:00"):
    now(days_ago, "20:30")
    desk.syncs(*records)
    return names(desk, (days_ago, made), *holds)


def trades(desk, *words, status=None):
    """(price, how many, open or how it ended, and the words asked for) of each option trade."""
    return sorted(((o["entry_price"], o["qty"], o["status"], *(o[w] for w in words)) for o in desk.options() if status in (None, o["status"])), key=str)


def row(desk):
    """The one trade that only the broker's list knows."""
    found, = [o for o in desk.options() if o["external_id"].startswith("bkoptpos:") and o["status"] == "open"]
    return found


# ── bought again, and what was sold these last days ───────────────────────────

@BOTH_WAYS
@pytest.mark.parametrize("again", (1, 2))
def test_in_again_the_day_after_it_was_out(desk, way, sign, again):
    night(desk, 3, way(record("b", "OPEN", 2, 5.0, at(3))), way(record("s", "CLOSE", 2, 5.5, at(3, "15:00"))))
    assert trades(desk, status="open") == []
    assert night(desk, 2, holds=[_holding(CALL, again * sign, 6.0)]) == []
    assert trades(desk, status="open") == [(6.0, again, "open")]


@BOTH_WAYS
@pytest.mark.parametrize("booked", (True, False), ids=("its purchase is booked", "no record is here"))
def test_ended_by_hand_and_in_again_that_afternoon(desk, way, sign, booked):
    night(desk, 3, holds=[_holding(CALL, 2 * sign, 5.0)])
    now(2, "12:00")
    _by_hand(row(desk), 2, 6.0)
    night(desk, 2, *[way(record("a", "OPEN", 2, 5.0, at(3)))] if booked else [], holds=[_holding(CALL, 2 * sign, 5.5)])
    assert trades(desk) == [(5.0, 2, "closed"), (5.5, 2, "open")]


def test_one_more_the_day_after_one_was_sold(desk):
    night(desk, 9, record("a", "OPEN", 4, 3.5, at(9)))
    night(desk, 3, record("s", "CLOSE", 1, 6.0, at(3)), holds=[_holding(CALL, 3, 3.5)])
    night(desk, 2, holds=[_holding(CALL, 4, 3.875)])
    assert trades(desk, status="open") == [(3.5, 3, "open"), (5.0, 1, "open")]


def test_one_more_after_a_sale_and_nobody_saw_either(desk):
    """The lowest number that a list has named holds only for what it was named for."""
    night(desk, 9, record("a", "OPEN", 6, 5.0, at(9)), holds=[_holding(CALL, 6, 5.0)])
    night(desk, 4, holds=[_holding(CALL, 4, 5.0)])
    assert trades(desk, status="open") == [(5.0, 4, "open")]
    night(desk, 3, holds=[_holding(CALL, 5, 5.6)])
    assert sum(units for _price, units, _status in trades(desk, status="open")) == 5


@BOTH_WAYS
def test_the_list_names_more_once_the_first_ones_have_been_told_of(desk, way, sign):
    """One is sold and two are bought, five more the next day, and nobody saw any of it. The records are a night behind the list, and have the day
    alone. The row that stood for the first two went on for the five, and its note ended on one of those."""
    night(desk, 5, way(record("a", "OPEN", 1, 3.0, day(5))), holds=[_holding(CALL, sign, 3.0)])
    night(desk, 4, holds=[_holding(CALL, 2 * sign, 3.04)])
    write_on(row(desk), notes="on the first two")
    seven = _holding(CALL, 7 * sign, (2 * 3.04 + 3 * 3.05 + 2 * 3.07) / 7)
    night(desk, 3, way(record("s", "CLOSE", 1, 3.01, day(4))), way(record("b", "OPEN", 2, 3.04, day(4))), holds=[seven])
    assert [(round(price, 3), *rest) for price, *rest in trades(desk, "notes", status="open")] == [(3.04, 2, "open", "on the first two"), (3.058, 5, "open", None)]
    night(desk, 2, way(record("c", "OPEN", 3, 3.05, day(3))), way(record("d", "OPEN", 2, 3.07, day(3))), holds=[seven])
    assert trades(desk, "notes", status="open") == [(3.04, 2, "open", "on the first two"), (3.05, 3, "open", None), (3.07, 2, "open", None)]


@BOTH_WAYS
def test_two_more_after_a_sale_at_a_price_that_some_had_cost(desk, way, sign):
    """Four at 5.00 and two at 3.00, three are sold, and the next day two more are bought at 3.00. Of the six that are known no five can have cost
    3.40 on average, so the list does not flicker: they are five, and not the three of the day before. Which five the records say, a night later."""
    night(desk, 9, way(record("a", "OPEN", 4, 5.0, at(9, "10:00"))), way(record("b", "OPEN", 2, 3.0, at(9, "11:00"))), holds=[_holding(CALL, 6 * sign, 26 / 6)])
    night(desk, 4, holds=[_holding(CALL, 3 * sign, 11 / 3)])
    assert trades(desk) == [(3.0, 2, "open"), (5.0, 1, "open")]
    night(desk, 3, holds=[_holding(CALL, 5 * sign, 3.4)])
    assert sum(units for _price, units, _status in trades(desk)) == 5
    night(desk, 2, way(record("s", "CLOSE", 3, 6.0, at(4, "11:00"))), way(record("c", "OPEN", 2, 3.0, at(3, "11:00"))), holds=[_holding(CALL, 5 * sign, 3.4)])
    assert trades(desk, status="open") == [(3.0, 2, "open"), (3.0, 2, "open"), (5.0, 1, "open")]


def test_a_list_that_flickers_between_two_numbers(desk):
    """The sale of three is not booked yet, and the broker answers with three and five by turns: the lowest counts, whatever they cost."""
    night(desk, 9, record("a", "OPEN", 4, 5.0, at(9, "10:00")), record("b", "OPEN", 2, 3.0, at(9, "11:00")), holds=[_holding(CALL, 6, 26 / 6)])
    for ago, units, average in ((5, 5, 4.2), (4, 3, 11 / 3), (3, 5, 4.2), (2, 5, 26 / 6), (1, 3, 11 / 3)):
        night(desk, ago, holds=[_holding(CALL, units, average)])
        assert trades(desk, status="open") == ([(3.0, 2, "open"), (5.0, 3, "open")] if ago == 5 else [(3.0, 2, "open"), (5.0, 1, "open")])


# ── a row from the list, until its record comes ───────────────────────────────

@BOTH_WAYS
@pytest.mark.parametrize("dated, clock, made", ((at, "20:30", "20:00"), (day, "14:00", "13:50")), ids=("with the time", "with the day alone"))
@pytest.mark.parametrize("whole", (2, 10))
def test_half_is_sold_before_the_records_come(desk, way, sign, dated, clock, made, whole):
    """What the member wrote is on what they still hold, and not on the half that was sold."""
    half = whole // 2
    now(5, clock)
    names(desk, (5, made), _holding(CALL, whole * sign, 5.0))
    seen = row(desk)
    write_on(seen, **PLAN)
    review(seen)
    now(4, "14:00")
    names(desk, (4, "13:50"), _holding(CALL, half * sign, 5.0))
    kept = [(5.0, half, "open", "Flag", "the plan", seen["id"])]
    assert trades(desk, "setup", "notes", "id", status="open") == kept
    night(desk, 4, way(record("b", "OPEN", whole, 5.0, dated(5))), way(record("s", "CLOSE", half, 6.0, dated(4))), holds=[_holding(CALL, half * sign, 5.0)])
    assert trades(desk, "setup", "notes", "id", status="open") == kept


@pytest.mark.parametrize("average", (lambda exact: exact + 0.0065, lambda exact: round(exact, 2)), ids=("with the fees in it", "rounded to the cent"))
@pytest.mark.parametrize("clock, made, booked", (("14:00", "13:50", day(2)), ("20:30", "20:00", day(1))), ids=("that day", "the day it settles"))
def test_the_words_stay_at_a_broker_that_reckons_its_average_otherwise(desk, average, clock, made, booked):
    """Ten at 1.00, and one more at 2.07 that nobody saw. The price that is left for it is off by up to eleven times the difference."""
    night(desk, 9, record("a", "OPEN", 10, 1.0, day(9)), holds=[_holding(CALL, 10, average(1.0))])
    eleven = _holding(CALL, 11, average(12.07 / 11))
    now(2, clock)
    names(desk, (2, made), eleven)
    write_on(row(desk), **PLAN)
    for ago in (2, 1, 0):
        night(desk, ago, *([record("b", "OPEN", 1, 2.07, booked)] if booked == day(ago) else []), holds=[eleven])
    assert trades(desk, "setup", "notes") == [(1.0, 10, "open", None, None), (2.07, 1, "open", "Flag", "the plan")]


def test_the_words_stay_at_a_broker_that_gives_no_average(desk):
    unpriced = {**_holding(CALL, 1), "average_purchase_price": None}
    now(2, "14:00")
    names(desk, (2, "13:50"), unpriced)
    write_on(row(desk), **PLAN)
    night(desk, 2, record("b", "OPEN", 1, 2.07, day(2)), holds=[unpriced])
    assert trades(desk, "setup", "notes") == [(2.07, 1, "open", "Flag", "the plan")]


def test_a_price_that_comes_a_day_later_is_taken(desk):
    night(desk, 5, holds=[{**_holding(CALL, 2), "average_purchase_price": None}])
    for ago in (4, 3):
        night(desk, ago, holds=[_holding(CALL, 2, 5.0)])
    assert trades(desk) == [(5.0, 2, "open")]


def test_left_out_of_one_list_it_is_the_same_trade_when_the_next_names_it(desk):
    night(desk, 5, holds=[_holding(CALL, 2, 5.0)])
    seen = row(desk)
    write_on(seen, **PLAN)
    review(seen)
    night(desk, 4)
    for ago in (3, 2, 1):
        night(desk, ago, holds=[_holding(CALL, 2, 5.0)])
    assert trades(desk, "setup", "notes", "id") == [(5.0, 2, "open", "Flag", "the plan", seen["id"])]
    assert [ref for ref, _text in reviews()] == [seen["id"]]


def test_the_record_of_its_end_ends_what_only_the_list_knew(desk):
    night(desk, 8, holds=[_holding(LAST_DAY, 2, 5.0)])
    write_on(row(desk), **PLAN)
    night(desk, 4)
    night(desk, 3, {**record("e", "CLOSE", 2, 0.0, day(5), contract=LAST_DAY), "type": "OPTIONEXPIRATION", "option_type": None})
    assert trades(desk, "setup", "notes") == [(5.0, 2, "expired", "Flag", "the plan")]


@pytest.mark.parametrize("sold", (at(7), None), ids=("some of them sold before", "all of them new"))
def test_the_record_of_the_end_counts_nothing_twice(desk, sold):
    """The list still named four that were sold, with two that nobody had seen. Their purchase is booked with the end: six had run out, beside the
    four that were sold and the two."""
    four = [record("a", "OPEN", 4, 3.0, at(9), contract=LAST_DAY), record("s", "CLOSE", 4, 3.5, at(7), contract=LAST_DAY)] if sold else []
    night(desk, 9, *four[:1])
    night(desk, 7, *four[1:])
    night(desk, 6, holds=[_holding(LAST_DAY, 6, 18.4 / 6) if sold else _holding(LAST_DAY, 2, 3.2)])
    end = {**record("e", "CLOSE", 2, 0.0, day(5), contract=LAST_DAY), "type": "OPTIONEXPIRATION", "option_type": None}
    now(4, "20:30")
    desk.syncs(record("b", "OPEN", 2, 3.2, at(6), contract=LAST_DAY), end)
    names(desk, (4, "20:00"))
    assert trades(desk) == sorted([(3.2, 2, "expired"), *([(3.0, 4, "closed")] if sold else [])], key=str)


@pytest.mark.parametrize("seen", (True, False), ids=("the look sees it", "its record comes"))
def test_a_plain_sale_ends_part_of_what_only_the_list_knows(desk, seen):
    """A broker that does not say whether a sale opens or closes: it was taken for two written ones, beside the five that are held."""
    sale = {**record("s", "CLOSE", 2, 4.0, at(3, "15:00")), "option_type": ""}
    night(desk, 20, holds=[_holding(CALL, 5, 2.0)])
    now(3, "16:00")
    if seen:
        desk.looks({**order("s", "CLOSE", 2, 4.0, at(3, "15:00")), "action": "SELL"})
    night(desk, 3, *([] if seen else [sale]), holds=[_holding(CALL, 3, 2.0)])
    night(desk, 2, *([sale] if seen else []), holds=[_holding(CALL, 3, 2.0)])
    assert trades(desk, "strategy_type", status="open") == [(2.0, 3, "open", "long_call")]


# ── what was bought or sold since the list was made ───────────────────────────

@BOTH_WAYS
@pytest.mark.parametrize("more", (2, 3))
def test_as_many_more_at_the_same_price_since_the_list_was_made(desk, way, sign, more):
    night(desk, 3, holds=[_holding(CALL, 2 * sign, 5.0)])
    write_on(row(desk), **PLAN)
    now(2, "16:00")
    desk.looks(way(order("n", "OPEN", more, 5.0, at(2, "15:30"))))
    both = [(5.0, 2, "open", "Flag", "the plan"), (5.0, more, "open", None, None)]
    assert trades(desk, "setup", "notes") == both
    night(desk, 2, holds=[_holding(CALL, 2 * sign, 5.0)], made="13:00")
    assert trades(desk, "setup", "notes") == both


def test_a_purchase_the_list_cannot_know_yet_is_not_cut_to_its_number(desk):
    """Two at 5.00 in the morning, which nobody saw, and three more in the afternoon."""
    now(2, "16:00")
    desk.looks(order("n", "OPEN", 3, 5.0, at(2, "15:30")))
    night(desk, 2, holds=[_holding(CALL, 2, 5.0)], made="13:00")
    assert (5.0, 3, "open") in trades(desk)


@BOTH_WAYS
def test_bought_later_that_day_than_the_list_was_made(desk, way, sign):
    """Three were bought before noon, the list is made at one, and two more are bought that nobody saw. Their record has the day alone, so they
    could be the first of that day, and sold. But the list names exactly the other three."""
    now(1, "14:00")
    desk.looks(way(order("a", "OPEN", 1, 3.04, at(1, "11:47"))), way(order("b", "OPEN", 2, 3.05, at(1, "12:08"))))
    night(desk, 1, *(way(record(f"r-{ident}", "OPEN", units, price, day(1))) for ident, units, price in (("a", 1, 3.04), ("b", 2, 3.05), ("c", 2, 3.06))),
          holds=[_holding(CALL, 3 * sign, 9.14 / 3)], made="13:00")
    assert trades(desk) == [(3.04, 1, "open"), (3.05, 2, "open"), (3.06, 2, "open")]


def test_what_was_sold_since_the_list_was_made_is_not_held_again(desk):
    night(desk, 9, record("a", "OPEN", 4, 5.0, at(9)), holds=[_holding(CALL, 4, 5.0)])
    now(2, "16:00")
    desk.looks(order("s", "CLOSE", 4, 6.0, at(2, "15:00")))
    night(desk, 2, holds=[_holding(CALL, 6, 4.0)], made="13:00")           # with two at 2.00 from that morning, which nobody saw
    assert trades(desk) == [(2.0, 2, "open"), (5.0, 4, "closed")]


@BOTH_WAYS
def test_of_two_lots_the_one_whose_price_the_list_names_is_left(desk, way, sign):
    night(desk, 9, way(record("a", "OPEN", 3, 5.0, at(9))), holds=[_holding(CALL, 3 * sign, 5.0)])
    night(desk, 3, holds=[_holding(CALL, 6 * sign, 4.0)])                  # three more at 3.00, which nobody saw
    write_on(row(desk), **PLAN)
    now(2, "14:00")
    names(desk, (2, "13:50"), _holding(CALL, 3 * sign, 3.0))               # and the older three are sold
    assert trades(desk, "setup", "notes", status="open") == [(3.0, 3, "open", "Flag", "the plan")]


# ── held, and then written ────────────────────────────────────────────────────

@pytest.mark.parametrize("average", (3.0, 2.9935), ids=("exact", "with the fees in it"))
def test_bought_since_the_list_named_it_as_written(desk, average):
    night(desk, 5, _written(record("w", "OPEN", 2, 3.0, at(5))), holds=[_holding(CALL, -2, average)])
    now(1, "12:00")
    desk.looks(_written(order("c", "CLOSE", 2, 1.0, at(1, "10:00"))), order("o", "OPEN", 2, 1.1, at(1, "11:00")))
    write_on(next(o for o in desk.options() if o["status"] == "open"), **PLAN)
    both = [(1.1, 2, "open", "long_call", "Flag", "the plan"), (3.0, 2, "closed", "short_call", None, None)]
    assert trades(desk, "strategy_type", "setup", "notes") == both
    night(desk, 1, holds=[_holding(CALL, -2, average)], made="09:00")
    assert trades(desk, "strategy_type", "setup", "notes") == both


def test_sold_and_written_before_anybody_saw_it(desk):
    night(desk, 9, record("a", "OPEN", 2, 3.0, at(9)), holds=[_holding(CALL, 2, 3.0)])
    write_on(desk.options()[0], **PLAN)
    night(desk, 3, holds=[_holding(CALL, -2, 1.2)])
    night(desk, 2, record("s", "CLOSE", 2, 1.1, at(3, "11:00")), _written(record("w", "OPEN", 2, 1.2, at(3, "12:00"))), holds=[_holding(CALL, -2, 1.2)])
    assert trades(desk, "strategy_type", "setup", "notes") == [(1.2, 2, "open", "short_call", None, None), (3.0, 2, "closed", "long_call", "Flag", "the plan")]


# ── sold, off the list, and named again ───────────────────────────────────────

@BOTH_WAYS
@pytest.mark.parametrize("meanwhile", ((), (order("x", "BUY", 100, 30.0, at(1, "10:00")),)), ids=("a sync with nothing new", "a look sees some shares"))
def test_what_was_sold_does_not_come_back_with_the_next_one(desk, way, sign, meanwhile):
    """Its sale is booked two days late. Until then it stood there as open again, and took what was written on the new one."""
    night(desk, 9, way(record("a", "OPEN", 2, 2.0, at(9))), holds=[_holding(CALL, 2 * sign, 2.0)])
    night(desk, 3)
    assert trades(desk, status="open") == []
    night(desk, 2, holds=[_holding(CALL, 2 * sign, 2.5)])
    write_on(row(desk), **PLAN)
    now(1, "12:00")
    desk.looks(*meanwhile) if meanwhile else desk.syncs()
    assert trades(desk, "notes") == [(2.5, 2, "open", "the plan")]
    night(desk, 1, way(record("s", "CLOSE", 2, 3.0, at(3, "11:00"))), way(record("b", "OPEN", 2, 2.5, at(2, "11:00"))), holds=[_holding(CALL, 2 * sign, 2.5)])
    assert trades(desk, "setup", "notes") == [(2.0, 2, "closed", None, None), (2.5, 2, "open", "Flag", "the plan")]


@BOTH_WAYS
@DATED
def test_nor_when_the_look_sees_the_next_one(desk, way, sign, dated):
    """One at 2.00 that only the list knew, with a plan, and one at 2.05. Both are sold, and nobody sees it; the day after three more."""
    now(5, "16:10")
    desk.looks(way(order("b", "OPEN", 1, 2.05, at(5, "13:47"))))
    night(desk, 5, holds=[_holding(CALL, 2 * sign, 2.025)])
    write_on(row(desk), **PLAN)
    night(desk, 4)
    now(3, "16:10")
    desk.looks(way(order("c", "OPEN", 3, 2.15, at(3, "15:18"))))
    assert trades(desk, "notes") == [(2.15, 3, "open", None)]
    three = _holding(CALL, 3 * sign, 2.15)
    night(desk, 3, way(record("a", "OPEN", 1, 2.0, dated(5, "12:05"))), way(record("b", "OPEN", 1, 2.05, dated(5, "13:47"))), holds=[three])
    night(desk, 2, way(record("s", "CLOSE", 2, 8.3, dated(4, "15:04"))), way(record("c", "OPEN", 3, 2.15, dated(3, "15:18"))), holds=[three])
    assert trades(desk, "setup", "notes") == [(2.0, 1, "closed", "Flag", "the plan"), (2.05, 1, "closed", None, None), (2.15, 3, "open", None, None)]


@BOTH_WAYS
@pytest.mark.parametrize("sold", (0, 2), ids=("nothing was sold", "two more had been sold the day before"))
def test_left_out_of_one_list_the_booked_trade_comes_back(desk, way, sign, sold):
    """Named again at its own price it is the same one, also while the list's number may be what was sold before."""
    night(desk, 9, way(record("a", "OPEN", 2 + sold, 2.0, at(9))), holds=[_holding(CALL, (2 + sold) * sign, 2.0)])
    held = _holding(CALL, 2 * sign, 2.0)
    night(desk, 4, *[way(record("s", "CLOSE", sold, 2.5, at(4)))] if sold else [], holds=[held])
    write_on(next(o for o in desk.options() if o["status"] == "open"), **PLAN)
    was = trades(desk, "setup", "notes", "id", status="open")
    night(desk, 3)
    assert trades(desk, status="open") == []
    night(desk, 2, holds=[held])
    night(desk, 1, holds=[held])
    assert trades(desk, "setup", "notes", "id", status="open") == was


# ── more is bought before the records of the first are here ───────────────────

@BOTH_WAYS
@pytest.mark.parametrize("late", (0, 1), ids=("Sync now, and the records a night later", "the records two nights later"))
def test_the_words_are_those_of_the_first(desk, way, sign, late):
    """Four at 2.00, and the plan is written that evening. The next morning one more at 2.10: the plan went to that one."""
    night(desk, 5, holds=[_holding(CALL, 4 * sign, 2.0)])
    write_on(row(desk), **PLAN)
    review(row(desk))
    both = _holding(CALL, 5 * sign, 2.02)
    if late:
        night(desk, 4, holds=[both])
    else:
        now(4, "14:00")
        desk.syncs()
        names(desk, (4, "13:50"), both)
    night(desk, 4 - late, way(record("a", "OPEN", 4, 2.0, at(5, "11:00"))), holds=[both])
    night(desk, 3 - late, way(record("b", "OPEN", 1, 2.1, at(4, "11:00"))), holds=[both])
    assert trades(desk, "setup", "notes") == [(2.0, 4, "open", "Flag", "the plan"), (2.1, 1, "open", None, None)]
    assert [ref for ref, _text in reviews()] == [next(o["id"] for o in desk.options() if o["qty"] == 4)]


@DATED
def test_the_words_are_those_of_the_first_of_three(desk, dated):
    """One purchase a day, and each record two nights late: the list names more than it did, and less than the row and the records together."""
    bought = ((6, "a", 4, 2.0), (5, "b", 1, 2.1), (4, "c", 2, 2.3))
    for ago in (6, 5, 4, 3, 2, 1):
        held = [(units, price) for when, _name, units, price in bought if when >= ago]
        many = sum(units for units, _price in held)
        night(desk, ago, *[record(name, "OPEN", units, price, dated(when)) for when, name, units, price in bought if when - 2 == ago],
              holds=[_holding(CALL, many, sum(units * price for units, price in held) / many)])
        if ago == 6:
            write_on(row(desk), **PLAN)
    assert trades(desk, "setup", "notes") == [(2.0, 4, "open", "Flag", "the plan"), (2.1, 1, "open", None, None), (2.3, 2, "open", None, None)]


@BOTH_WAYS
def test_the_list_does_not_say_when_it_was_made_nor_which_it_means(desk, way, sign):
    """Two, and three more the next day, both before their records come. The broker's average has the fees in it, and one night it does not say of
    what hour its list is. The five are all that it had named: the three were counted once more beside them."""
    night(desk, 5, holds=[_holding(CALL, 2 * sign, 3.5065)])
    night(desk, 4, holds=[_holding(CALL, 5 * sign, 4.4065)])
    now(3, "20:30")
    desk.syncs(way(record("a", "OPEN", 2, 3.5, at(5, "11:17"))), way(record("b", "OPEN", 3, 5.0, at(4, "11:24"))))
    run("UPDATE j2_broker_accounts SET holdings_synced_at = NULL")
    _lists(desk, _holding(CALL, 5 * sign, 4.4065))
    assert trades(desk) == [(3.5, 2, "open"), (5.0, 3, "open")]


def test_the_lowest_number_seen_counts_no_more_once_others_were_bought(desk):
    """Four, and two are sold. The next day two more are bought and one is sold, which nobody has told of yet: three are left, and not two."""
    night(desk, 6, record("a", "OPEN", 4, 3.0, at(6)), holds=[_holding(CALL, 4, 3.0)])
    night(desk, 4, holds=[_holding(CALL, 2, 3.0)])
    assert trades(desk) == [(3.0, 2, "open")]
    night(desk, 3, record("s", "CLOSE", 2, 6.0, at(4, "11:00")), record("b", "OPEN", 2, 5.0, at(3, "11:00")), holds=[_holding(CALL, 3, 13 / 3)])
    assert trades(desk) == [(3.0, 1, "open"), (3.0, 2, "closed"), (5.0, 2, "open")]


@BOTH_WAYS
@DATED
@pytest.mark.parametrize("by_hand", (False, True), ids=("they run out", "the member ends them that evening"))
def test_a_part_is_sold_on_the_last_day_and_the_rest_runs_out(desk, way, sign, dated, by_hand):
    """Two at 1.00 from last week, and on the last day two more at 2.00 and one is sold. Nobody sees these orders until they are booked; the list
    of that evening has three. The records tell of all of them: one of the new row went on for good, beside the right trades."""
    night(desk, 9, way(record("a", "OPEN", 2, 1.0, dated(9, "11:00"), contract=LAST_DAY)), holds=[_holding(LAST_DAY, 2 * sign, 1.0)])
    night(desk, 5, holds=[_holding(LAST_DAY, 3 * sign, 5 / 3)])
    for o in desk.options() if by_hand else ():
        options_service.close_strategy("u1", o["id"], {"exitPrices": {"0": 0.0}, "exitDate": on(5), "status": "expired"})
    night(desk, 4, way(record("b", "OPEN", 2, 2.0, dated(5, "11:00"), contract=LAST_DAY)),
          way(record("s", "CLOSE", 1, 1.5, dated(5, "15:00"), contract=LAST_DAY)))
    night(desk, 3, {**record("e", "CLOSE", 3, 0.0, day(5), contract=LAST_DAY), "type": "OPTIONEXPIRATION", "option_type": None})
    assert trades(desk) == [(1.0, 1, "closed"), (1.0, 1, "expired"), (2.0, 2, "expired")]


# ── how a broker writes its list ──────────────────────────────────────────────

@BOTH_WAYS
def test_what_was_bought_after_a_fall_has_its_own_price(desk, way, sign):
    """Twenty at 5.00, they fall, and five more at 0.30: less than a tenth of the average of all, 4.06, and what one is worth now."""
    night(desk, 9, way(record("a", "OPEN", 20, 5.0, at(9))), holds=[_holding(CALL, 20 * sign, 5.0)])
    night(desk, 3, holds=[{**_holding(CALL, 25 * sign, 4.06), "price": 0.3}])
    assert trades(desk) == [(0.3, 5, "open"), (5.0, 20, "open")]


@pytest.mark.parametrize("booked", (True, False), ids=("its records are here", "only the list knows it"))
def test_a_contract_in_two_lines_of_one_list(desk, booked):
    night(desk, 8, *[record("a", "OPEN", 2, 5.0, at(9)), record("b", "OPEN", 3, 6.0, at(8))] if booked else [],
          holds=[_holding(CALL, 2, 5.0), _holding(CALL, 3, 6.0)])
    assert trades(desk) == ([(5.0, 2, "open"), (6.0, 3, "open")] if booked else [(5.6, 5, "open")])


def test_bought_and_written_in_two_lines_of_one_list(desk):
    held = option_reconstruct.held_by_contract([_holding(CALL, 3, 5.0), _holding(CALL, -1, 6.0), _holding(LAST_DAY, 2, 1.0), _holding(LAST_DAY, -2, 1.5)])
    assert [(c["units"], c["entry_price"]) for c in held.values()] == [(2, 5.0)]


def test_what_was_received_for_a_written_one_as_a_negative_number(desk):
    night(desk, 3, holds=[_holding(CALL, -2, -3.0)])
    assert trades(desk, "strategy_type", "net_entry") == [(3.0, 2, "open", "short_call", -600.0)]


# ── a row that no purchase was like ───────────────────────────────────────────

def _waits(desk):
    return [a["id"] for a in desk.aside()]


@DATED
def test_the_words_find_a_purchase_that_is_not_like_the_row(desk, dated):
    """The list named two that nobody had told of and no longer one that was sold, so the row was for one contract, at a price nobody had
    paid. The next list has as many as are known here, by chance. The words waited for one contract at that price, and were lost."""
    night(desk, 7, record("a", "OPEN", 1, 3.04, at(9)), record("b", "OPEN", 1, 3.10, at(7)), holds=[_holding(CALL, 2, 3.07)])
    night(desk, 6, holds=[_holding(CALL, 3, (3.10 + 2 * 3.12) / 3)])
    write_on(row(desk), **PLAN)
    night(desk, 5, holds=[_holding(CALL, 2, 3.12)])
    assert [t for t in trades(desk, "notes") if t[-1]] == [] and len(_waits(desk)) == 1
    night(desk, 4, record("c", "OPEN", 2, 3.12, dated(6, "13:10")), record("s", "CLOSE", 2, 3.13, dated(6, "13:44")), holds=[_holding(CALL, 2, 3.12)])
    assert trades(desk, "notes") == [(3.04, 1, "closed", None), (3.10, 1, "closed", None), (3.12, 2, "open", "the plan")]
    assert _waits(desk) == []


def test_the_words_do_not_stay_nowhere(desk):
    """The list still named two that were sold, and the row stood for those as well. All that it stood for is told of by the next one, but
    nothing new comes that could take its words. After some days what is there does."""
    now(10, "16:10")
    desk.looks(order("b", "OPEN", 3, 3.04, at(10, "15:34")))
    now(9, "12:00")
    desk.looks(order("b", "OPEN", 3, 3.04, at(10, "15:34")), order("s", "CLOSE", 2, 3.05, at(9, "11:00")))
    night(desk, 9, holds=[_holding(CALL, 5, 3.032)])
    write_on(row(desk), **PLAN)
    records = [record("a", "OPEN", 2, 3.02, at(10, "11:22")), record("b1", "OPEN", 3, 3.04, at(10, "15:34")), record("s1", "CLOSE", 2, 3.05, at(9, "11:00"))]
    night(desk, 8, *records, holds=[_holding(CALL, 3, 3.04)])
    there = [(3.02, 2, "closed"), (3.04, 3, "open")]
    assert trades(desk) == there and len(_waits(desk)) == 1
    night(desk, 6, holds=[_holding(CALL, 3, 3.04)])
    assert len(_waits(desk)) == 1      # a record may still come
    night(desk, 3, holds=[_holding(CALL, 3, 3.04)])
    assert trades(desk, "notes") == [(3.02, 2, "closed", None), (3.04, 3, "open", "the plan")]
    assert trades(desk) == there and _waits(desk) == []


@DATED
def test_nor_do_they_go_to_a_later_purchase(desk, dated):
    """A list that is explained by what is known says that no other purchase will be told of for the row. That was said of that list: what is
    bought afterwards is another trade, also when the record has the day alone and it may have been the day before."""
    night(desk, 8, record("a", "OPEN", 2, 3.05, at(9)), record("b", "OPEN", 3, 3.16, at(8)), holds=[_holding(CALL, 5, 3.116)])
    night(desk, 7, record("s1", "CLOSE", 2, 3.11, at(7, "11:00")), holds=[_holding(CALL, 4, (2 * 3.05 + 3 * 3.16) / 4 - 0.66)])
    write_on(row(desk), **PLAN)
    night(desk, 6, holds=[_holding(CALL, 3, 3.16)])
    assert len(_waits(desk)) == 1
    night(desk, 5, record("c", "OPEN", 1, 3.25, dated(6, "10:00")), holds=[_holding(CALL, 4, 3.1825)])
    assert (3.25, 1, "open", None) in trades(desk, "notes") and len(_waits(desk)) == 1
    night(desk, 1, holds=[_holding(CALL, 4, 3.1825)])
    assert _waits(desk) == [] and (3.25, 1, "open", None) in trades(desk, "notes")


@DATED
def test_they_stay_with_what_was_there_when_they_were_written(desk, dated):
    """Two that only the list knew are sold, and the next list names one that was bought since: fewer, and at another price. That one has the
    row's very price by now, and where the records have the day alone it may have been bought the day before: it got the words of the two."""
    night(desk, 7, holds=[_holding(CALL, 2, 3.05)])
    write_on(row(desk), **PLAN)
    night(desk, 6, holds=[_holding(CALL, 1, 3.08)])
    night(desk, 5, record("a", "OPEN", 2, 3.05, dated(7, "11:14")), record("s", "CLOSE", 2, 3.07, dated(7, "13:27")),
          record("c", "OPEN", 1, 3.08, dated(6, "09:46")), holds=[_holding(CALL, 1, 3.08)])
    assert trades(desk, "setup", "notes") == [(3.05, 2, "closed", *PLAN.values()), (3.08, 1, "open", None, None)]


@DATED
def test_the_one_that_is_left_at_its_own_price_keeps_them(desk, dated):
    """A broker's average is that of what is left. So the number and the price of the row change as well when only its older ones are sold."""
    night(desk, 7, holds=[_holding(CALL, 3, 9.10 / 3)])
    write_on(row(desk), **PLAN)
    night(desk, 6, holds=[_holding(CALL, 1, 3.10)])
    night(desk, 5, record("a", "OPEN", 2, 3.0, dated(9, "11:14")), record("b", "OPEN", 1, 3.10, dated(8, "11:14")),
          record("s", "CLOSE", 2, 3.2, dated(7, "10:00")), holds=[_holding(CALL, 1, 3.10)])
    assert trades(desk, "setup", "notes") == [(3.0, 2, "closed", None, None), (3.10, 1, "open", *PLAN.values())]
