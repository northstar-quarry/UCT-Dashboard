"""The broker's list of what an account holds, day by day: what it says and what the records say, in the order in which they reach the member.

Each of these showed a wrong position, or lost what the member had written on one (review of 2026-12-30). `night` is one sync: the records that
came, then the list, made at eight. `now` is the time at the member's desk."""
from __future__ import annotations

import json

import pytest

from api.services.journal_two import options as options_service
from api.services.journal_two import timeutil
from api.services.journal_two import trades as trades_service
from api.services.journal_two.broker import (activities_store, balances, connections, dedup, hand_over, open_positions, option_reconstruct,
                                             recent_orders, sync, untold)
from tests.test_broker_hand_over import (CALL, LAST_DAY, _by_hand, _holding, _lists, _written, at, broker, day, empty_file, on, order,  # noqa: F401
                                         record, review, reviews, run, told_to_strangers, write_on)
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


def night(desk, days_ago, *records, holds=(), made="20:05"):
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


# ── whose word its end is ─────────────────────────────────────────────────────

@pytest.mark.parametrize("ending, a_broker_s", (("it runs out", 1), ("it is sold", 1), ("its member ends it", 0), ("its member ends it, then its record comes", 0)))
def test_the_public_page_says_who_reported_the_end_of_one_that_the_list_was_first_to_name(desk, ending, a_broker_s):
    """Until 2027-01-02 none of them counted as a broker's: a row of the list was never taken for one. What its member said of the end stays as they
    said it, also when the record names another price: that is not the broker's word."""
    contract = LAST_DAY if ending == "it runs out" else CALL
    for ago in (20, 12, 6):
        night(desk, ago, holds=[_holding(contract, 2, 5.0)])
    if ending == "it runs out":
        night(desk, 4, {**record("e", "CLOSE", 2, 0.0, day(5), contract=contract), "type": "OPTIONEXPIRATION", "option_type": None})
    elif ending == "it is sold":
        night(desk, 5, record("s", "CLOSE", 2, 8.0, at(5, "11:00")))
    else:
        now(5, "12:00")
        _by_hand(row(desk), 5, 8.0)
        if "record" in ending:
            assert told_to_strangers() == (1, 0)
            night(desk, 4, record("s", "CLOSE", 2, 8.1, at(5, "11:00")))
    assert told_to_strangers() == (1, a_broker_s)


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
@pytest.mark.parametrize("dated, clock, made", ((at, "20:30", "20:05"), (day, "14:00", "13:50")), ids=("with the time", "with the day alone"))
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
@pytest.mark.parametrize("clock, made, booked", (("14:00", "13:50", day(2)), ("20:30", "20:05", day(1))), ids=("that day", "the day it settles"))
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


@BOTH_WAYS
@pytest.mark.parametrize("parts", ((5,), (2, 3), (4, 1)), ids=("in one record", "in two", "in two of another size"))
def test_an_expiry_ends_no_more_than_it_names(desk, way, sign, parts):
    """Two at 3.00 and three at 3.20 have run out; the broker books that on the day after. The list was behind and named the five once more, so the
    version of 2026-12-30 put a row for them beside the two trades. It is not another five that ran out."""
    night(desk, 9, way(record("a", "OPEN", 2, 3.0, at(9), contract=LAST_DAY)))
    night(desk, 7, way(record("b", "OPEN", 3, 3.2, at(7), contract=LAST_DAY)))
    night(desk, 5, *({**record(f"e{n}", "CLOSE", n, 0.0, day(4), contract=LAST_DAY), "type": "OPTIONEXPIRATION", "option_type": None} for n in parts))
    both = trades(desk)
    assert both == [(3.0, 2, "expired"), (3.2, 3, "expired")]
    names(desk, (5, "20:45"), _holding(CALL, 5 * sign, 3.12))      # the version before wrote such a row for a contract that is over
    left = row(desk)
    run("UPDATE j2_option_strategies SET external_id = replace(external_id, ?, ?), list_memory = NULL WHERE id = ?", CALL["expiration_date"],
        LAST_DAY["expiration_date"], left["id"])
    run("UPDATE j2_option_legs SET expiration = ? WHERE strategy_id = ?", LAST_DAY["expiration_date"], left["id"])
    write_on(left, notes="the plan")
    night(desk, 4, holds=[_holding(LAST_DAY, 5 * sign, 3.12)])
    assert trades(desk, status="expired") == both
    for ago in (3, 2, 1, 0):
        night(desk, ago)
    assert trades(desk) == both
    assert [o["notes"] for o in desk.options() if o["notes"]] + _aside(desk) == ["the plan"]


@pytest.mark.parametrize("booked", (7, 5, None), ids=("some of them sold before", "and that is booked later", "all of them new"))
def test_the_record_of_the_end_counts_nothing_twice(desk, booked):
    """The list is some days behind: it did not know of the four when they were bought, and still names them when they are sold, with two that
    nobody had seen. Their purchase is booked with the end: six had run out, beside the four that were sold and the two."""
    four = [record("a", "OPEN", 4, 3.0, at(9), contract=LAST_DAY), record("s", "CLOSE", 4, 3.5, at(7), contract=LAST_DAY)] if booked else []
    six = [_holding(LAST_DAY, 6, 18.4 / 6) if booked else _holding(LAST_DAY, 2, 3.2)]
    night(desk, 9, *four[:1])
    night(desk, 7, *(four[1:] if booked == 7 else ()))
    night(desk, 6, holds=six)
    night(desk, 5, *(four[1:] if booked == 5 else ()), holds=six)
    end = {**record("e", "CLOSE", 2, 0.0, day(5), contract=LAST_DAY), "type": "OPTIONEXPIRATION", "option_type": None}
    now(4, "20:30")
    desk.syncs(record("b", "OPEN", 2, 3.2, at(6), contract=LAST_DAY), end)
    names(desk, (4, "20:05"))
    assert trades(desk) == sorted([(3.2, 2, "expired"), *([(3.0, 4, "closed")] if booked else [])], key=str)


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
    """What waits for its record. (What is only remembered, to be known again, goes by the broker's name.)"""
    return [a["id"] for a in desk.aside() if a["id"] == json.loads(a["row_json"])["id"]]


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


# ── the records of an earlier trade come first ────────────────────────────────

OWN = tuple(PLAN.values())      # the trade the member meant


@DATED
@pytest.mark.parametrize("units", (3, 1))
@pytest.mark.parametrize("sold", ("seen by nobody", "and a sync says so", "and closed by hand"))
def test_a_trade_that_was_over_before_the_row_was_there(desk, dated, units, sold):
    """Every record comes two nights late. One is held over night, the plan is written on it, and it is sold the next day. The day before, some of the
    same contract had been bought and sold again. That trade is booked first, and it took the plan with it."""
    night(desk, 8)
    night(desk, 7, holds=[_holding(CALL, 1, 3.0)])
    write_on(row(desk), **PLAN)
    now(6, "17:00")
    if sold == "and closed by hand":
        _by_hand(row(desk), 6, 3.5)
    elif sold == "and a sync says so":
        desk.syncs()
        names(desk, (6, "16:50"))
        assert len(_waits(desk)) == 1
    night(desk, 6, record("a", "OPEN", units, 2.0, dated(8, "10:00")), record("sa", "CLOSE", units, 2.5, dated(8, "14:00")))
    right = [(2.0, units, "closed", None, None), (3.0, 1, "closed", *OWN)]
    if sold == "and closed by hand":
        assert trades(desk, "setup", "notes") == right
    night(desk, 5, record("b", "OPEN", 1, 3.0, dated(7, "11:00")))
    night(desk, 4, record("sb", "CLOSE", 1, 3.5, dated(6, "11:00")))
    assert (trades(desk, "setup", "notes"), _waits(desk)) == (right, [])


@DATED
@pytest.mark.parametrize("by_hand", (False, True), ids=("nobody saw the sale", "closed by hand"))
@pytest.mark.parametrize("units", (3, 1))
def test_what_was_written_today_is_not_about_yesterdays_trade(desk, dated, units, by_hand):
    """The records come a night late. One is bought today, "Sync now" shows it, the plan is written, and it is sold in the afternoon."""
    night(desk, 8)
    now(7, "14:00")
    desk.syncs()
    names(desk, (7, "13:50"), _holding(CALL, 1, 3.0))
    write_on(row(desk), **PLAN)
    if by_hand:
        now(7, "16:00")
        _by_hand(row(desk), 7, 3.7)
    night(desk, 7, record("a", "OPEN", units, 2.0, dated(8, "10:00")), record("sa", "CLOSE", units, 2.5, dated(8, "14:00")))
    night(desk, 6, record("b", "OPEN", 1, 3.0, dated(7, "11:00")), record("sb", "CLOSE", 1, 3.7, dated(7, "15:00")))
    right = [(2.0, units, "closed", None, None), (3.0, 1, "closed", *OWN)]
    assert trades(desk, "setup", "notes") == right
    for ago in (5, 4, 1):
        night(desk, ago)
    assert (trades(desk, "setup", "notes"), _waits(desk)) == (right, [])


@DATED
def test_nor_when_the_next_purchase_explains_the_list(desk, dated):
    """The one with the plan is sold, and two others are bought, which the look sees: the list names those two. So nothing that it names is missing
    here, and the plan went to the only trade that was told of that night, the one of the day before."""
    night(desk, 8)
    night(desk, 7, holds=[_holding(CALL, 1, 3.0)])
    write_on(row(desk), **PLAN)
    now(6, "16:00")
    desk.looks(order("c", "OPEN", 2, 4.0, at(6, "15:00")))
    two = _holding(CALL, 2, 4.0)
    night(desk, 6, record("a", "OPEN", 1, 2.0, dated(8, "10:00")), record("sa", "CLOSE", 1, 2.5, dated(8, "14:00")), holds=[two])
    night(desk, 5, record("b", "OPEN", 1, 3.0, dated(7, "11:00")), holds=[two])
    night(desk, 4, record("sb", "CLOSE", 1, 3.5, dated(6, "11:00")), record("c", "OPEN", 2, 4.0, dated(6, "15:00")), holds=[two])
    assert trades(desk, "setup", "notes") == [(2.0, 1, "closed", None, None), (3.0, 1, "closed", *OWN), (4.0, 2, "open", None, None)]


@DATED
@pytest.mark.parametrize("times", (1, 2), ids=("once", "twice"))
@pytest.mark.parametrize("lots, price", ((((2, 2.0), (2, 2.05)), 2.1), (((1, 2.0),), 2.5)), ids=("two lots", "one contract"))
def test_the_older_ones_are_sold_and_the_new_one_keeps_its_plan(desk, dated, times, lots, price):
    """One more is bought, which only the list knows, and the plan is written on it. Then the older ones are sold: the list goes on naming the new one
    alone. Those that it left out stood beside it when it was first named, so it never stood for one of them; asked a second time, it did."""
    held = sum(units for units, _price in lots)
    night(desk, 9, *(record(f"b{k}", "OPEN", units, cost, dated(11, f"1{k}:50")) for k, (units, cost) in enumerate(lots)),
          holds=[_holding(CALL, held, sum(units * cost for units, cost in lots) / held)])
    night(desk, 7, holds=[_holding(CALL, held + 1, (sum(units * cost for units, cost in lots) + price) / (held + 1))])
    write_on(row(desk), **PLAN)
    alone, new = _holding(CALL, 1, price), (price, 1, "open", *OWN)
    for clock, made in (("12:30", "12:20"), ("14:30", "14:20"))[:times]:
        now(6, clock)
        desk.syncs()
        names(desk, (6, made), alone)
        assert trades(desk, "setup", "notes", status="open") == [new]
    night(desk, 6, record("c", "OPEN", 1, price, dated(7, "14:26")), holds=[alone])
    night(desk, 5, record("s", "CLOSE", held, 10.7, dated(6, "11:52")), holds=[alone])
    assert trades(desk, "setup", "notes") == [*((cost, units, "closed", None, None) for units, cost in lots), new]


# ── options from before the records ───────────────────────────────────────────

@pytest.mark.parametrize("ending", ("it runs out", "sold, and a look sees it", "sold", "sold, and the record comes when a list has left it out"))
def test_an_option_from_before_the_records_ends(desk, ending):
    """What was paid for it the list has said, and its end is booked. It was taken off with its result and with what the member had written on it."""
    contract, out = (LAST_DAY, True) if ending == "it runs out" else (CALL, False)
    for ago in (20, 12, 6):
        night(desk, ago, holds=[_holding(contract, 2, 5.0)])
    write_on(row(desk), **PLAN)
    review(row(desk))
    sold = record("s", "CLOSE", 2, 8.0, at(5, "11:00"))
    if out:
        night(desk, 5, holds=[_holding(contract, 2, 5.0)])
        night(desk, 4, {**record("e", "CLOSE", 2, 0.0, day(5), contract=contract), "type": "OPTIONEXPIRATION", "option_type": None})
    else:
        if "look" in ending:
            now(5, "11:05")
            desk.looks(order("s", "CLOSE", 2, 8.0, at(5, "11:00")))
        night(desk, 5, *[sold] if ending == "sold" else [])
        night(desk, 4, *[sold] if "look" in ending else [])
        night(desk, 3, *[sold] if "left it out" in ending else [])
    for ago in (2, 1):
        night(desk, ago)
    ended = (5.0, 2, "expired", -1000.0) if out else (5.0, 2, "closed", 600.0)
    kept, = desk.options()
    assert (trades(desk, "pnl_dollar", "setup", "notes"), [trade for trade, _body in reviews()], _waits(desk)) == ([(*ended, *OWN)], [kept["id"]], [])


@DATED
@pytest.mark.parametrize("late", (0, 1), ids=("booked that night", "a night later"))
def test_it_is_sold_in_parts(desk, dated, late):
    """Four at 5.00. One is sold, and the list says three. Then those three, in two orders. What was sold first was of no trade that is told."""
    first = record("s1", "CLOSE", 1, 7.0, dated(8, "11:00"))
    rest = [record("s2", "CLOSE", 2, 8.0, dated(5, "11:00")), record("s3", "CLOSE", 1, 8.5, dated(5, "12:00"))]
    night(desk, 12, holds=[_holding(CALL, 4, 5.0)])
    write_on(row(desk), **PLAN)
    three = _holding(CALL, 3, 5.0)
    night(desk, 8, *[] if late else [first], holds=[three])
    night(desk, 7, *[first] if late else [], holds=[three])
    night(desk, 6, holds=[three])
    assert trades(desk, "notes") == [(5.0, 3, "open", "the plan")]
    night(desk, 5, *[] if late else rest)
    night(desk, 4, *rest if late else [])
    for ago in (3, 2):
        night(desk, ago)
    assert (trades(desk, "pnl_dollar", "notes"), _waits(desk)) == ([(5.0, 3, "closed", 950.0, "the plan")], [])      # 2 x 300 and 350


@BOTH_WAYS
@DATED
@pytest.mark.parametrize("ago", (22, 12), ids=("before the first list", "since then"))
def test_they_end_although_one_more_came_and_went(desk, way, sign, dated, ago):
    """Three at 5.00 from before the records, and one more that was bought at 6.00 and sold the same day. When the three were sold they went without a
    result: any trade in the contract counted as one that the row might have stood for."""
    three = _holding(CALL, 3 * sign, 5.0)
    came = [way(record("b", "OPEN", 1, 6.0, dated(ago, "11:00"))), way(record("t", "CLOSE", 1, 7.0, dated(ago, "13:00")))]
    night(desk, 20, *came if ago > 20 else [], holds=[three])
    write_on(row(desk), **PLAN)
    for back in (15, 12, 9, 7):
        night(desk, back, *came if back == ago else [], holds=[three])
    night(desk, 4, way(record("s", "CLOSE", 3, 8.0, dated(4, "11:00"))))
    for back in (3, 2):
        night(desk, back)
    assert trades(desk, "pnl_dollar", "notes") == [(5.0, 3, "closed", 900.0 * sign, "the plan"), (6.0, 1, "closed", 100.0 * sign, None)]


@BOTH_WAYS
@DATED
@pytest.mark.parametrize("late, parts", ((0, (4,)), (1, (4,)), (0, (1, 3))), ids=("booked that night", "a night later", "their end in two records"))
def test_they_run_out_beside_one_bought_since(desk, way, sign, dated, late, parts):
    """Three at 5.00 from before the records, and one more at 6.00, held until the last day. The list may name all four before the record of the fourth is
    there. The end of all four is booked: each has its own result."""
    three, four = _holding(LAST_DAY, 3 * sign, 5.0), _holding(LAST_DAY, 4 * sign, 5.25)
    night(desk, 20, holds=[three])
    write_on(row(desk), **PLAN)
    more = way(record("b", "OPEN", 1, 6.0, dated(12, "11:00"), contract=LAST_DAY))
    for back in (12, 11, 7, 6, 5):
        night(desk, back, *[more] if back == 12 - late else [], holds=[four])
    assert trades(desk, "notes") == [(5.0, 3, "open", "the plan"), (6.0, 1, "open", None)]
    night(desk, 4, *({**record(f"e{n}", "CLOSE", n, 0.0, day(5), contract=LAST_DAY), "type": "OPTIONEXPIRATION", "option_type": None} for n in parts))
    for back in (3, 2):
        night(desk, back)
    assert trades(desk, "pnl_dollar", "notes") == [(5.0, 3, "expired", -1500.0 * sign, "the plan"), (6.0, 1, "expired", -600.0 * sign, None)]


@BOTH_WAYS
def test_a_list_goes_down_and_up_again_and_then_they_are_sold(desk, way, sign):
    """Five from before the records, and two are sold. The next list is an old one and names five again. What had gone counted twice from then on, so the
    three that were sold later were not all that the row had ever been."""
    five, three = _holding(CALL, 5 * sign, 5.0), _holding(CALL, 3 * sign, 5.0)
    night(desk, 20, holds=[five])
    write_on(row(desk), **PLAN)
    night(desk, 12, way(record("s1", "CLOSE", 2, 7.0, at(12, "11:00"))), holds=[three])
    for back, held in ((11, five), (10, three), (9, three)):
        night(desk, back, holds=[held])
    night(desk, 6, way(record("s", "CLOSE", 3, 8.0, at(6, "11:00"))))
    night(desk, 5)
    assert trades(desk, "pnl_dollar", "notes") == [(5.0, 3, "closed", 900.0 * sign, "the plan")]


@BOTH_WAYS
@DATED
@pytest.mark.parametrize("had, more, sold, average", ((3, 1, 1, 16 / 3), (1, 2, 2, 6.0)), ids=("one of the old ones is sold", "all of them, and one of the new ones"))
def test_the_oldest_are_sold_and_the_new_ones_are_held(desk, way, sign, dated, had, more, sold, average):
    """Some at 5.00 from before the records, and more at 6.00. A broker sells the oldest first, and its list says what is left, at which average. For four
    nights there were too few here, or none, until the list was believed."""
    for back in (20, 15):
        night(desk, back, holds=[_holding(CALL, had * sign, 5.0)])
    write_on(row(desk), **PLAN)
    for back in range(9, 1, -1):
        came = [way(record("b", "OPEN", more, 6.0, dated(9, "11:00"))), way(record("t", "CLOSE", sold, 7.0, dated(9, "13:00")))] if back == 9 else []
        wrong = night(desk, back, *came, holds=[_holding(CALL, (had + more - sold) * sign, average)])
        assert (sum(o["qty"] for o in desk.options() if o["status"] == "open"), wrong) == (had + more - sold, [])


def test_as_many_are_bought_as_an_older_list_still_names(desk):
    """One at 5.00 is sold, and that evening the list names three that nobody has told of. One of these is sold, and two more are bought at 5.00, after the
    list of that day was made: it names two at 5.00, and means the old ones."""
    night(desk, 6, record("a", "OPEN", 1, 5.0, at(9)), holds=[_holding(CALL, 1, 5.0)])
    night(desk, 4, record("s", "CLOSE", 1, 6.0, at(4, "12:00")), holds=[_holding(CALL, 3, 5.0)])
    write_on(row(desk), **PLAN)
    now(2, "16:00")
    desk.looks(order("n", "OPEN", 2, 5.0, at(2, "15:30")))
    night(desk, 2, holds=[_holding(CALL, 2, 5.0)], made="13:00")
    assert trades(desk, "notes", status="open") == [(5.0, 2, "open", "the plan"), (5.0, 2, "open", None)]


def _cut_by_the_version_before(desk, way, sign, average):
    """Two at 3.00 and two at 3.20. A list that was behind had named three, so one of the first two was cut. The next one named four, at that
    average, and a row for the fourth stood beside them. Nothing said that the first are two: so the version of 2026-12-30 left it, until the
    option ended."""
    night(desk, 9, way(record("a", "OPEN", 2, 3.0, at(9))), holds=[_holding(CALL, 2 * sign, 3.0)])
    night(desk, 6, way(record("b", "OPEN", 2, 3.2, at(6))), holds=[_holding(CALL, 4 * sign, 3.1)])
    first = next(o for o in desk.options() if o["entry_price"] == 3.0)
    run("UPDATE j2_option_legs SET qty = 1, record_qty = NULL WHERE strategy_id = ?", first["id"])
    names(desk, (6, "20:15"), _holding(CALL, 4 * sign, average))
    run("UPDATE j2_option_strategies SET list_memory = NULL")
    run("UPDATE j2_option_legs SET entry_price = ? WHERE strategy_id = ?", average, row(desk)["id"])
    write_on(row(desk), notes="on the row")
    write_on(first, setup="Flag")
    assert trades(desk) == sorted([(3.0, 1, "open"), (3.2, 2, "open"), (average, 1, "open")], key=str)


@BOTH_WAYS
@pytest.mark.parametrize("average", (3.1, 3.11, 0.0), ids=("to the cent", "with the fees in it", "it says no price"))
def test_a_trade_that_the_version_before_had_cut_is_whole_again(desk, way, sign, average):
    _cut_by_the_version_before(desk, way, sign, average or 3.1)
    night(desk, 5, holds=[_holding(CALL, 4 * sign, average)])
    if not average:      # the number alone could be chance
        assert sorted(many for _price, many, _status in trades(desk)) == [1, 1, 2]
        night(desk, 4, holds=[_holding(CALL, 4 * sign, 3.1)])
    assert trades(desk, "setup", "notes") == [(3.0, 2, "open", "Flag", "on the row"), (3.2, 2, "open", None, None)] and _waits(desk) == []
    night(desk, 3, way(record("s", "CLOSE", 4, 4.0, at(3))))
    assert trades(desk, "setup", "notes") == [(3.0, 2, "closed", "Flag", "on the row"), (3.2, 2, "closed", None, None)]


@BOTH_WAYS
def test_a_trade_that_was_cut_because_a_part_was_sold_stays_so(desk, way, sign):
    """One is sold and one bought at another price, and nobody has booked either. The list names as many as the records do; its average says that
    they are not the same ones."""
    average = (3.0 + 2 * 3.2 + 4.0) / 4
    _cut_by_the_version_before(desk, way, sign, average)
    for ago in (5, 4):
        night(desk, ago, holds=[_holding(CALL, 4 * sign, average)])
        assert trades(desk, "setup", "notes") == [(3.0, 1, "open", "Flag", None), (3.2, 2, "open", None, None), (average, 1, "open", None, "on the row")]
    night(desk, 3, way(record("s", "CLOSE", 1, 3.5, at(6, "15:00"))), way(record("c", "OPEN", 1, 4.0, at(6, "15:30"))), holds=[_holding(CALL, 4 * sign, average)])
    assert trades(desk, "setup", "notes") == [(3.0, 1, "closed", "Flag", None), (3.0, 1, "open", "Flag", None), (3.2, 2, "open", None, None),
                                              (4.0, 1, "open", None, "on the row")]


# ── what a row was when it was first seen, and what was here before it ────────

OTHER = {**CALL, "strike_price": 230.0}


def _aside(desk):
    """The words that wait for a trade: they must not wait for ever."""
    return sorted(json.loads(a["row_json"])["notes"] or "" for a in desk.aside() if not json.loads(a["row_json"])["bare"])


@BOTH_WAYS
@pytest.mark.parametrize("sold", (False, True), ids=("still held", "all of it sold since"))
def test_a_row_that_grew_goes_to_what_it_was_first(desk, way, sign, sold):
    """One at 2.00 is on the list, and gets a note. The day after it names four more, at 2.50. The records of both days come later."""
    night(desk, 9, holds=[_holding(CALL, sign, 2.0)])
    write_on(row(desk), notes="the plan")
    night(desk, 8, holds=[_holding(CALL, 5 * sign, 2.4)])
    assert trades(desk, "notes") == [(2.4, 5, "open", "the plan")]
    if sold:
        night(desk, 7)
    night(desk, 6, way(record("a", "OPEN", 1, 2.0, at(9))), way(record("b", "OPEN", 4, 2.5, at(8))), holds=[] if sold else [_holding(CALL, 5 * sign, 2.4)])
    if sold:
        night(desk, 5, way(record("s", "CLOSE", 5, 8.0, at(7))))
    end = "closed" if sold else "open"
    assert trades(desk, "notes") == [(2.0, 1, end, "the plan"), (2.5, 4, end, None)] and _aside(desk) == []


@BOTH_WAYS
def test_a_row_that_grew_does_not_go_to_what_was_over_before_it(desk, way, sign):
    """One at 1.50 was bought and sold in the morning. The one at 2.00 is on the list and gets a note, and the day after there are four more."""
    night(desk, 9, holds=[_holding(CALL, sign, 2.0)])
    write_on(row(desk), notes="the plan")
    night(desk, 8, holds=[_holding(CALL, 5 * sign, 2.4)])
    night(desk, 6, way(record("m", "OPEN", 1, 1.5, at(9, "10:00"))), way(record("t", "CLOSE", 1, 1.7, at(9, "11:00"))),
          way(record("a", "OPEN", 1, 2.0, at(9))), way(record("b", "OPEN", 4, 2.5, at(8))), holds=[_holding(CALL, 5 * sign, 2.4)])
    assert trades(desk, "notes") == [(1.5, 1, "closed", None), (2.0, 1, "open", "the plan"), (2.5, 4, "open", None)] and _aside(desk) == []


@BOTH_WAYS
def test_another_option_bought_that_day_at_that_price_does_not_matter(desk, way, sign):
    """The words of a row that is gone go to the first purchase nobody knew before. The one of the other option was known, and has nothing to do
    with it, also when it is sold that very night."""
    night(desk, 9, way(record("o", "OPEN", 1, 2.0, at(9), contract=OTHER)), holds=[_holding(CALL, 3 * sign, 2.2), _holding(OTHER, sign, 2.0)])
    write_on(next(o for o in desk.options() if o["strike"] == CALL["strike_price"]), notes="the plan")
    night(desk, 8, holds=[_holding(OTHER, sign, 2.0)])
    night(desk, 7, way(record("a", "OPEN", 1, 2.0, at(9))), way(record("s", "CLOSE", 1, 8.0, at(8))), way(record("p", "CLOSE", 1, 9.0, at(7), contract=OTHER)))
    assert [(o["strike"], o["notes"]) for o in desk.options() if o["notes"]] == [(CALL["strike_price"], "the plan")] and _aside(desk) == []


@BOTH_WAYS
def test_what_stood_here_before_the_row_never_gets_its_words(desk, way, sign):
    """Two at 2.00 are booked, three at 2.60 only the list knows. All are sold in two orders. The first of them is booked before anything is
    known of the three."""
    night(desk, 9, way(record("a", "OPEN", 2, 2.0, at(9))), holds=[_holding(CALL, 2 * sign, 2.0)])
    night(desk, 7, holds=[_holding(CALL, 5 * sign, 2.36)])
    assert trades(desk) == [(2.0, 2, "open"), (2.6, 3, "open")]
    write_on(row(desk), notes="the plan for the three")
    now(6, "14:00")
    desk.syncs()
    names(desk, (6, "13:50"))
    night(desk, 6, way(record("s", "CLOSE", 2, 8.0, at(6, "10:00"))))
    assert trades(desk, "notes") == [(2.0, 2, "closed", None)] and _aside(desk) == ["the plan for the three"]
    night(desk, 5, way(record("b", "OPEN", 3, 2.6, at(7))), way(record("t", "CLOSE", 3, 8.1, at(6))))
    assert trades(desk, "notes") == [(2.0, 2, "closed", None), (2.6, 3, "closed", "the plan for the three")] and _aside(desk) == []


@BOTH_WAYS
def test_the_rest_of_what_the_list_left_out_is_not_a_part_of_the_row(desk, way, sign):
    """Of two at 2.00 one is sold, the day after the other, and three are bought at 2.60 that afternoon. The records are two nights late: the
    first sale comes while the list has the three alone."""
    night(desk, 9, way(record("a", "OPEN", 2, 2.0, at(9))), holds=[_holding(CALL, 2 * sign, 2.0)])
    write_on(desk.options()[0], notes="the plan for the two")
    night(desk, 7, holds=[_holding(CALL, sign, 2.0)])
    now(6, "14:00")
    desk.syncs()
    names(desk, (6, "13:50"))
    night(desk, 6, holds=[_holding(CALL, 3 * sign, 2.6)])
    assert trades(desk) == [(2.6, 3, "open")]
    write_on(row(desk), notes="the plan for the three")
    night(desk, 5, way(record("s", "CLOSE", 1, 4.0, at(7))), holds=[_holding(CALL, 3 * sign, 2.6)])
    assert [t for t in trades(desk, "notes") if t[2] == "open"] == [(2.6, 3, "open", "the plan for the three")]
    night(desk, 4, way(record("t", "CLOSE", 1, 4.1, at(6))), way(record("b", "OPEN", 3, 2.6, at(6, "11:00"))), holds=[_holding(CALL, 3 * sign, 2.6)])
    assert [(p, n, s) for p, n, s, _w in trades(desk, "notes")] == [(2.0, 1, "closed"), (2.0, 1, "closed"), (2.6, 3, "open")]
    assert {w for p, _n, _s, w in trades(desk, "notes") if p == 2.6} == {"the plan for the three"}
    assert "the plan for the two" in {w for p, _n, _s, w in trades(desk, "notes") if p == 2.0} and _aside(desk) == []


@BOTH_WAYS
def test_a_row_that_grew_and_was_told_of_in_full_is_done_with(desk, way, sign):
    """One, and one more the day after, and four more when both are booked. Then the first ones are sold: the list has the four alone."""
    night(desk, 9, holds=[_holding(CALL, sign, 2.0)])
    write_on(row(desk), notes="the plan")
    night(desk, 8, holds=[_holding(CALL, 2 * sign, 2.5)])
    night(desk, 7, way(record("a", "OPEN", 1, 2.0, at(9))), way(record("b", "OPEN", 1, 3.0, at(8))), holds=[_holding(CALL, 6 * sign, 3.5)])
    assert trades(desk, "notes") == [(2.0, 1, "open", "the plan"), (3.0, 1, "open", None), (4.0, 4, "open", None)]
    night(desk, 6, holds=[_holding(CALL, 4 * sign, 4.0)])
    assert trades(desk, status="open") == [(4.0, 4, "open")]
    night(desk, 5, way(record("s", "CLOSE", 2, 8.0, at(6))), way(record("c", "OPEN", 4, 4.0, at(7))), holds=[_holding(CALL, 4 * sign, 4.0)])
    assert trades(desk, "notes") == [(2.0, 1, "closed", "the plan"), (3.0, 1, "closed", None), (4.0, 4, "open", None)] and _aside(desk) == []


@BOTH_WAYS
def test_sold_and_in_again_and_the_records_two_nights_late(desk, way, sign):
    """Both were first seen in the list, and both have a note. When the first purchase is booked the list has the second one alone."""
    night(desk, 9, holds=[_holding(CALL, 2 * sign, 2.0)])
    write_on(row(desk), notes="the first one")
    night(desk, 8)
    now(7, "14:00")
    desk.syncs()
    names(desk, (7, "13:50"), _holding(CALL, sign, 2.6))
    write_on(row(desk), notes="the second one")
    night(desk, 7, way(record("a", "OPEN", 2, 2.0, at(9))), holds=[_holding(CALL, sign, 2.6)])
    assert trades(desk, "notes") == [(2.6, 1, "open", "the second one")] and _aside(desk) == ["the first one"]
    night(desk, 6, way(record("s", "CLOSE", 2, 8.0, at(8))), holds=[_holding(CALL, sign, 2.6)])
    night(desk, 5, way(record("b", "OPEN", 1, 2.6, at(7))), holds=[_holding(CALL, sign, 2.6)])
    assert trades(desk, "notes") == [(2.0, 2, "closed", "the first one"), (2.6, 1, "open", "the second one")] and _aside(desk) == []


@BOTH_WAYS
def test_all_sold_and_in_again_and_more_the_same_day(desk, way, sign):
    """The sale of the old ones is booked first. They had ended before the new row was there, and its price is not theirs."""
    night(desk, 9, way(record("a", "OPEN", 4, 2.0, at(9))), holds=[_holding(CALL, 4 * sign, 2.0)])
    night(desk, 7)
    now(6, "14:00")
    desk.syncs()
    names(desk, (6, "13:50"), _holding(CALL, 3 * sign, 2.6))
    write_on(row(desk), notes="the new plan")
    night(desk, 6, holds=[_holding(CALL, 4 * sign, 2.7)])
    night(desk, 5, way(record("s", "CLOSE", 4, 8.0, at(7))), holds=[_holding(CALL, 4 * sign, 2.7)])
    assert trades(desk, "notes") == [(2.0, 4, "closed", None), (2.7, 4, "open", "the new plan")]
    night(desk, 4, way(record("b", "OPEN", 3, 2.6, at(6))), way(record("c", "OPEN", 1, 3.0, at(6, "15:30"))), holds=[_holding(CALL, 4 * sign, 2.7)])
    assert trades(desk, "notes") == [(2.0, 4, "closed", None), (2.6, 3, "open", "the new plan"), (3.0, 1, "open", None)] and _aside(desk) == []


@DATED
def test_part_of_what_is_written_is_assigned(desk, dated):
    """Of four written ones two are assigned, and the list goes on naming the others. Read again the next night, the record ended those as well."""
    def assigned(ident, days_ago):
        return {**record(ident, "CLOSE", 2, 0.0, dated(days_ago, "16:00")), "type": "OPTIONASSIGNMENT", "option_type": None}
    for ago in (12, 7):
        night(desk, ago, holds=[_holding(CALL, -4, 5.0)])
    write_on(row(desk), **PLAN)
    for ago in (6, 5, 4):
        night(desk, ago, *[assigned("e", 6)] if ago == 6 else [], holds=[_holding(CALL, -2, 5.0)])
        assert trades(desk, "notes") == [(5.0, 2, "open", "the plan")]
    for ago in (3, 2):
        night(desk, ago, *[assigned("e2", 3)] if ago == 3 else [])
        assert trades(desk, "pnl_dollar", "notes") == [(5.0, 2, "assigned", 1000.0, "the plan")]


@DATED
@pytest.mark.parametrize("late", (0, 1), ids=("booked that night", "a night later"))
def test_sold_at_a_broker_that_does_not_say_whether_it_closes(desk, dated, late):
    """A plain SELL of two that only the list knew. The next one, two days later, is one that is written."""
    def plain(rec):
        return {**rec, "option_type": None, "type": "SELL"}
    night(desk, 12, holds=[_holding(CALL, 2, 5.0)])
    sold, wrote = plain(record("s", "CLOSE", 2, 8.0, dated(6, "11:00"))), plain(record("w", "OPEN", 1, 9.0, dated(4, "11:00")))
    night(desk, 6, *[] if late else [sold])
    night(desk, 5, *[sold] if late else [])
    assert trades(desk, "pnl_dollar") == [(5.0, 2, "closed", 600.0)]
    for ago, came in ((4, [] if late else [wrote]), (3, [wrote] if late else []), (2, [])):
        night(desk, ago, *came, holds=[_holding(CALL, -1, 9.0)])
        assert trades(desk, "direction") == [(5.0, 2, "closed", "bullish"), (9.0, 1, "open", "bearish")]


@pytest.mark.parametrize("price", (5.0, 6.0), ids=("at the same price", "at another price"))
def test_the_same_contract_again_some_days_after_it_was_sold(desk, price):
    """The plan was about the old ones, and stays with them."""
    for ago in (20, 9):
        night(desk, ago, holds=[_holding(CALL, 2, 5.0)])
    write_on(row(desk), **PLAN)
    night(desk, 8, record("s", "CLOSE", 2, 8.0, at(8, "11:00")))
    night(desk, 7)
    again = _holding(CALL, 2, price)
    night(desk, 5, holds=[again])
    night(desk, 4, record("b", "OPEN", 2, price, at(5, "11:00")), holds=[again])
    night(desk, 3, holds=[again])
    assert trades(desk, "setup", "notes") == [(5.0, 2, "closed", *OWN), (price, 2, "open", None, None)]


@DATED
def test_what_was_sold_before_it_was_written_down_ends_nothing(desk, dated):
    """Five, three of them sold: the list says two. That was before a row kept what lists took off it (2026-12-31), and that sale is read again every
    night. The two are ended by their own sale."""
    night(desk, 20, holds=[_holding(CALL, 5, 5.0)])
    two = _holding(CALL, 2, 5.0)
    night(desk, 12, record("s", "CLOSE", 3, 8.0, dated(12, "11:00")), holds=[two])
    night(desk, 11, holds=[two])
    run("UPDATE j2_option_strategies SET list_memory = NULL")
    for ago in (10, 9):
        night(desk, ago, holds=[two])
        assert trades(desk) == [(5.0, 2, "open")]
    night(desk, 5, record("s2", "CLOSE", 2, 9.0, dated(5, "11:00")))
    night(desk, 4)
    assert trades(desk, "pnl_dollar") == [(5.0, 2, "closed", 800.0)]


@DATED
def test_one_sale_ends_one_trade(desk, dated):
    """A list leaves two out, and the next one names two at another price. They are sold: those that were left out did not end that day."""
    night(desk, 12, holds=[_holding(CALL, 2, 5.0)])
    night(desk, 8)
    night(desk, 7, holds=[_holding(CALL, 2, 5.1)])
    night(desk, 6, record("s", "CLOSE", 2, 8.0, dated(6, "11:00")))
    for ago in (5, 4):
        night(desk, ago)
        assert trades(desk, "pnl_dollar") == [(5.1, 2, "closed", 580.0)]


@pytest.mark.parametrize("how", ("at once", "in two pieces"))
def test_the_record_of_a_sale_that_a_look_saw_brings_its_fee(desk, how):
    """And its price, to the cent. The trade had ended at what the look saw."""
    night(desk, 9, holds=[_holding(CALL, 2, 5.0)])
    write_on(row(desk), **PLAN)
    now(5, "11:05")
    desk.looks(order("s", "CLOSE", 2, 8.0, at(5, "11:00")))
    assert trades(desk, "pnl_dollar", "exit_fees") == [(5.0, 2, "closed", 600.0, 0.0)]
    booked = [record("r", "CLOSE", 2, 7.98, at(5, "11:00"))] if how == "at once" else [record(f"r{k}", "CLOSE", 1, price, at(5, "11:00")) for k, price in enumerate((7.97, 7.99))]
    night(desk, 5, *({**rec, "fee": 1.3 / len(booked)} for rec in booked))
    night(desk, 4)
    assert trades(desk, "pnl_dollar", "exit_fees", "notes") == [(5.0, 2, "closed", 594.7, 1.3, "the plan")]


def test_how_the_member_ended_it_stays(desk):
    """They closed it by hand, at the price they had in mind. The record of its sale says something else, and ends nothing once more."""
    night(desk, 9, holds=[_holding(CALL, 2, 5.0)])
    now(5, "16:30")
    _by_hand(row(desk), 5, 8.1)
    night(desk, 5, record("s", "CLOSE", 2, 8.0, at(5, "15:00")))
    night(desk, 4)
    assert trades(desk, "pnl_dollar") == [(5.0, 2, "closed", 620.0)]


@DATED
@pytest.mark.parametrize("out", (False, True), ids=("booked that night", "when a list has left it out"))
def test_the_record_of_the_sale_comes_before_that_of_the_purchase(desk, dated, out):
    """Then it is one trade all the same, with the plan."""
    two, sold = _holding(CALL, 2, 5.0), record("s", "CLOSE", 2, 8.0, dated(6, "11:00"))
    for ago in (8, 7):
        night(desk, ago, holds=[two])
    write_on(row(desk), **PLAN)
    night(desk, 6, *[] if out else [sold])
    night(desk, 5, *[sold] if out else [])
    right = [(5.0, 2, "closed", 600.0, "the plan")]
    assert trades(desk, "pnl_dollar", "notes") == right
    for ago in (4, 3):
        night(desk, ago, *[record("p", "OPEN", 2, 5.0, dated(8, "11:00"))] if ago == 4 else [])
        assert trades(desk, "pnl_dollar", "notes") == right
    assert _waits(desk) == []


@BOTH_WAYS
@DATED
def test_a_purchase_between_the_sales_that_no_look_saw(desk, way, sign, dated):
    """Three at 3.00 that only the list knows. One is sold, three are bought at 3.04, two are sold, and the looks see the two sales: the three have
    ended. The night's records tell of the purchase and count the sales as its own, so the row stands open again, until its record comes."""
    three = _holding(CALL, 3 * sign, 3.0)
    night(desk, 4, holds=[three])
    write_on(row(desk), notes="on the first three")
    review(row(desk))
    kept = row(desk)["id"]
    one, more, two = ("CLOSE", 1, 3.03), ("OPEN", 3, 3.04), ("CLOSE", 2, 3.06)
    now(3, "16:10")
    desk.looks(way(order("s", *one, at(3, "10:47"))), way(order("t", *two, at(3, "14:50"))))
    assert trades(desk, "notes") == [(3.0, 3, "closed", "on the first three")]
    now(3, "20:30")
    desk.syncs(way(record("s1", *one, dated(3, "10:47"))), way(record("b", *more, dated(3, "12:49"))), way(record("t1", *two, dated(3, "14:50"))))
    assert (row(desk)["id"], row(desk)["qty"], row(desk)["notes"], row(desk)["pnl_dollar"]) == (kept, 3, "on the first three", None)
    assert {price for price, _units, status in trades(desk) if status == "closed"} == {3.04}
    names(desk, (4, "20:05"), three)
    assert (row(desk)["id"], row(desk)["notes"]) == (kept, "on the first three")
    for ago in (2, 1):
        night(desk, ago, *[way(record("a", "OPEN", 3, 3.0, dated(4, "12:03")))] if ago == 2 else [], holds=[_holding(CALL, 3 * sign, 3.04)])
        assert trades(desk) == [(3.0, 1, "closed"), (3.0, 2, "closed"), (3.04, 3, "open")]
        assert {price for price, _units, _status, notes in trades(desk, "notes") if notes} == {3.0}
        assert [next(o["entry_price"] for o in desk.options() if o["id"] == trade) for trade, _body in reviews()] == [3.0]


@BOTH_WAYS
@DATED
@pytest.mark.parametrize("seen", ("the evening before", "the morning before"))
def test_as_many_more_are_bought_and_sold_on_the_day_it_ended(desk, way, sign, dated, seen):
    """Three that only the list knew are sold, as a look sees. Then three more are bought and sold, at other prices: each is a trade of its own, and
    the plan is about the first. The same when they were bought on the day on which the list had named the first ones, some hours later."""
    three, bought = _holding(CALL, 3 * sign, 3.0), (3, "11:00")
    if seen == "the evening before":
        night(desk, 4, holds=[three])
    else:
        now(4, "10:00")
        desk.syncs()
        names(desk, (4, "09:50"), three)
        bought = (4, "13:00")
    write_on(row(desk), **PLAN)
    now(3, "10:05")
    desk.looks(way(order("s", "CLOSE", 3, 3.5, at(3, "10:00"))))
    booked = way(record("s1", "CLOSE", 3, 3.5, at(3, "10:00")))
    night(desk, 3, booked, way(record("b", "OPEN", 3, 3.3, dated(*bought))), way(record("t", "CLOSE", 3, 3.4, dated(3, "15:00"))))
    for ago in (2, 1):
        night(desk, ago)
        assert trades(desk, "setup", "notes") == [(3.0, 3, "closed", *OWN), (3.3, 3, "closed", None, None)]
    assert _waits(desk) == []


@BOTH_WAYS
@pytest.mark.parametrize("seen_gone", ("at noon", "the night before"))
def test_what_was_known_before_the_row_never_takes_its_words(desk, way, sign, seen_gone):
    """Three at 2.20 are known, and nothing is written on them. The list leaves them out, they are sold. Then it names one that is bought at
    2.35, which gets a note and is sold the day after. The records of all that come two nights late, that of another purchase before them.
    Until then the records make the three again every night: they are nothing new, and the note is not theirs."""
    def noon(days_ago):
        now(days_ago, "12:30")
        desk.syncs()
        names(desk, (days_ago, "12:25"))
    night(desk, 8, way(record("p", "OPEN", 3, 2.20, at(8, "15:23"))), holds=[_holding(CALL, 3 * sign, 2.20)])
    night(desk, 7, holds=[_holding(CALL, 5 * sign, 2.22)])      # two more, at 2.25
    bought = 6 if seen_gone == "at noon" else 5
    if seen_gone == "at noon":
        noon(6)
    else:
        night(desk, 6)
    night(desk, bought, holds=[_holding(CALL, 1 * sign, 2.35)])
    write_on(row(desk), notes="the one")
    if seen_gone == "at noon":
        noon(5)
    night(desk, bought - 1, way(record("q", "OPEN", 2, 2.25, at(7, "13:23"))))
    night(desk, bought - 2, way(record("s", "CLOSE", 5, 13.9, at(6, "12:12"))), way(record("n", "OPEN", 1, 2.35, at(bought, "13:56"))),
          way(record("t", "CLOSE", 1, 14.9, at(bought - 1, "12:14"))))
    right = [(2.2, 3, "closed", None), (2.25, 2, "closed", None), (2.35, 1, "closed", "the one")]
    assert trades(desk, "notes") == right
    night(desk, bought - 3)
    assert (trades(desk, "notes"), _aside(desk)) == (right, [])


@BOTH_WAYS
def test_as_many_as_the_list_names_by_chance(desk, way, sign):
    """Two at 2.00 are known. One is sold and three are bought at 2.10: the list names four, and two seem to be new, at 2.15. The day after two
    more are bought, at 2.20, and the records of the day before come: with the row for two there are as many as the list names. By its average
    they are not: the row was the three, and the two are another purchase. What is written on them stays with them."""
    night(desk, 6, way(record("a", "OPEN", 2, 2.0, at(6))), holds=[_holding(CALL, 2 * sign, 2.0)])
    night(desk, 5, holds=[_holding(CALL, 4 * sign, 2.075)])
    assert trades(desk) == [(2.0, 2, "open"), (2.15, 2, "open")]
    six = _holding(CALL, 6 * sign, 12.7 / 6)
    night(desk, 4, way(record("s", "CLOSE", 1, 3.0, at(5, "10:00"))), way(record("b", "OPEN", 3, 2.1, at(5, "11:00"))), holds=[six])
    assert sorted((round(t[0], 2), *t[1:]) for t in trades(desk)) == [(2.0, 1, "closed"), (2.0, 1, "open"), (2.1, 3, "open"), (2.2, 2, "open")]
    write_on(row(desk), notes="the two")
    night(desk, 3, way(record("c", "OPEN", 2, 2.2, at(4))), holds=[six])
    assert sorted(t for t in trades(desk, "notes") if t[-1]) == [(2.2, 2, "open", "the two")] and len(trades(desk)) == 4 and _aside(desk) == []


@BOTH_WAYS
def test_the_records_tell_of_more_than_went_of_a_row_that_grew(desk, way, sign):
    """One at 2.00 is known and is sold. On three days running four are bought, at 2.10, 2.15 and 2.20, and the list is ahead of the records:
    its row grows to eleven. The records of the first two days come, eight of them, and seven leave the row. What is left was bought on the
    third day: another row, and what is written on it stays with it."""
    night(desk, 8, way(record("a", "OPEN", 1, 2.0, at(8))), holds=[_holding(CALL, 1 * sign, 2.0)])
    night(desk, 7, holds=[_holding(CALL, 4 * sign, 2.1)])
    night(desk, 6, holds=[_holding(CALL, 8 * sign, 2.125)])
    twelve = _holding(CALL, 12 * sign, 2.15)
    now(5, "14:00")
    desk.syncs()
    names(desk, (5, "13:50"), twelve)
    night(desk, 5, way(record("s", "CLOSE", 1, 8.0, at(7, "10:00"))), way(record("b", "OPEN", 4, 2.1, at(7, "14:58"))), way(record("c", "OPEN", 4, 2.15, at(6, "12:57"))),
          holds=[twelve])
    write_on(row(desk), notes="the third day")
    night(desk, 4, way(record("d", "OPEN", 4, 2.2, at(5, "11:48"))), holds=[twelve])
    assert (trades(desk, "notes"), _aside(desk)) == ([(2.0, 1, "closed", None), (2.1, 4, "open", None), (2.15, 4, "open", None), (2.2, 4, "open", "the third day")], [])


@BOTH_WAYS
@pytest.mark.parametrize("more, listed", ((1, 3.0), (2, 19 / 6)), ids=("one more is bought", "as many as the row had"))
def test_the_records_tell_of_more_than_the_row_had(desk, way, sign, more, listed):
    """Two at 2.00 are known. One is sold and three are bought at 3.00: the list names four, so two seem to be new, and get a note. The day after
    more are bought, at 4.00, and the records of the day before tell of the three. They were what the note was on. What the list has beside
    them is a row of its own, and what is written on that stays with it."""
    night(desk, 6, way(record("a", "OPEN", 2, 2.0, at(6))), holds=[_holding(CALL, 2 * sign, 2.0)])
    night(desk, 5, holds=[_holding(CALL, 4 * sign, 2.75)])
    write_on(row(desk), notes="the three")
    all_of_them = _holding(CALL, (4 + more) * sign, listed)
    night(desk, 4, way(record("s", "CLOSE", 1, 3.0, at(5, "10:00"))), way(record("b", "OPEN", 3, 3.0, at(5, "11:00"))), holds=[all_of_them])
    assert sorted((round(t[0], 2), *t[1:]) for t in trades(desk, "notes")) == [
        (2.0, 1, "closed", None), (2.0, 1, "open", None), (3.0, 3, "open", "the three"), (4.0, more, "open", None)]
    write_on(row(desk), notes="the last")
    night(desk, 3, way(record("c", "OPEN", more, 4.0, at(4))), holds=[all_of_them])
    assert (trades(desk, "notes"), _aside(desk)) == (
        [(2.0, 1, "closed", None), (2.0, 1, "open", None), (3.0, 3, "open", "the three"), (4.0, more, "open", "the last")], [])


@BOTH_WAYS
def test_bought_after_the_list_was_made_it_is_not_what_its_row_stands_for(desk, way, sign):
    """Three from before the records are on a list that was made in the morning and is read at noon. At ten four more were bought, dearer. One of
    the three is sold. The records tell of the four: more than the row has, bought before it was first seen. But what is left of it cost what
    it cost: it is the old one, with its words."""
    now(5, "12:30")
    desk.syncs()
    names(desk, (5, "06:00"), _holding(CALL, 3 * sign, 5.0))
    write_on(row(desk), notes="the old ones")
    night(desk, 5, way(record("b", "OPEN", 4, 6.0, at(5, "10:00"))), holds=[_holding(CALL, 6 * sign, 34 / 6)])
    assert sorted((round(t[0], 2), *t[1:]) for t in trades(desk, "notes")) == [(5.0, 2, "open", "the old ones"), (6.0, 4, "open", None)] and _aside(desk) == []
