"""Members who also sell short, brokers that name the day a trade settles, and records that come a night after the list that knows of them.

The broker's list has ten of a stock, and the records say that ten were once sold which nobody had bought. So ten were there before the records
begin, and that is most often so (test_broker_shares_from_before.py). Or the ten were bought last evening, their record is on its way, and the
sales of last year were short ones. Read the wrong way, every one of those trades becomes a long one, backwards, and what the member wrote on it
is lost: broker/untold.py."""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from api.services.journal_two import positions as positions_service
from api.services.journal_two import trading_days
from api.services.journal_two.broker import snaptrade_client, untold
from tests.test_broker_hand_over import at, broker, day, empty_file, on, order, record, review, reviews, run, write_on  # noqa: F401
from tests.test_broker_open_positions import desk, looks, now  # noqa: F401
from tests.test_broker_shares_from_before import NVDA, SINCE, checked

CLOCKS = pytest.mark.parametrize("dated", (at, lambda days_ago, _clock="": day(days_ago)), ids=("with the time", "with the day alone"))


def night(desk, days_ago, *records, holds=(), made="02:00"):  # noqa: F811
    """The sync of 2:30 in the morning as the site does it: the whole history is asked for. `made`: when the broker made its list."""
    now(days_ago, "02:30")
    desk.holds, desk.made = list(holds), at(*made) if isinstance(made, tuple) else at(days_ago, made)
    desk.syncs(*records, full=True)


def trip(ident, days_ago, bought, sold, *, short=False, till=None, dated=at, clocks=("10:30", "15:00")):
    """Ten, in and out again: the records of the two orders. `till`: the day it ended, when it was another."""
    first, then = (("SELL", sold), ("BUY", bought)) if short else (("BUY", bought), ("SELL", sold))
    return [record(f"{ident}-{n}", way, 10, price, dated(ago, clock))
            for n, (way, price), ago, clock in ((1, first, days_ago, clocks[0]), (2, then, days_ago if till is None else till, clocks[1]))]


def told(desk):  # noqa: F811
    """[(side, how many, in at, out at, setup, note, stop, reviews)] of the closed trades, as the member sees them."""
    of = {}
    for trade, body in reviews():
        of.setdefault(trade, []).append(body)
    return [(t["side"], round(t["shares"], 4), round(t["entry_price"], 2), round(t["exit_price"], 2), t["setup"], t["notes"], t["original_stop"],
             sorted(of.get(t["id"], []))) for t in desk.shares() if t["symbol"] == NVDA]


def written_on(desk):  # noqa: F811
    """The member writes on every closed trade. Gives back how they look then."""
    for n, t in enumerate([t for t in desk.shares() if t["symbol"] == NVDA], 1):
        write_on(t, setup=f"Setup {n}", notes=f"note {n}", original_stop=round(t["entry_price"] * (1.05 if t["side"] == "Short" else 0.95), 2))
        review(t, f"review {n}")
    return told(desk)


def stands(desk):  # noqa: F811
    return [(p["side"], round(p["shares"], 4), round(p["entryPrice"], 2)) for p in positions_service.list_open_positions("u1", account_id=desk.account)]


def nobody_kept_the_lists():
    """So it is for every account until the first sync of the version that keeps them."""
    run("UPDATE j2_broker_accounts SET holdings_seen = NULL")


SHORTS = {"three short trades": [*trip("k1", 30, 190.0, 200.0, short=True), *trip("k2", 25, 200.0, 210.0, short=True), *trip("k3", 20, 210.0, 220.0, short=True)],
          "one": trip("k1", 30, 190.0, 200.0, short=True),
          "three of one day": [*trip("d1", 12, 190.0, 200.0, short=True, clocks=("09:40", "10:10")), *trip("d2", 12, 191.0, 202.0, short=True, clocks=("11:00", "11:30")),
                               *trip("d3", 12, 192.0, 204.0, short=True, clocks=("13:00", "14:00"))]}


def sells_short(desk, ago=4, book="three short trades"):  # noqa: F811
    night(desk, ago, *SHORTS[book])
    was = written_on(desk)
    assert [t[0] for t in was] == ["Short"] * (len(SHORTS[book]) // 2)
    nobody_kept_the_lists()
    return was


# ── the first list ────────────────────────────────────────────────────────────

@pytest.mark.parametrize("book", SHORTS)
def test_yesterdays_purchase_is_in_the_first_list_and_its_record_is_not_here(desk, book):  # noqa: F811
    """Ten bought after the close. No look saw them. The list of the night has them, the record comes a night later."""
    was = sells_short(desk, book=book)
    night(desk, 2, holds=[(NVDA, 10, 230.0)])
    assert (told(desk), stands(desk)) == (was, [("Long", 10, 230.0)])
    night(desk, 1, record("p", "BUY", 10, 230.0, at(3, "16:30")), holds=[(NVDA, 10, 230.0)])
    assert (told(desk), stands(desk)) == (was, [("Long", 10, 230.0)])
    night(desk, 0, holds=[(NVDA, 10, 230.0)])
    assert told(desk) == was


def test_the_first_list_is_older_than_yesterdays_sale(desk):  # noqa: F811
    was = sells_short(desk)
    night(desk, 3, record("p", "BUY", 10, 230.0, at(8)), holds=[(NVDA, 10, 230.0)])
    nobody_kept_the_lists()
    night(desk, 2, record("q", "SELL", 10, 240.0, at(3, "15:00")), holds=[(NVDA, 10, 230.0)])
    assert told(desk)[:3] == was
    night(desk, 1)
    assert [t[:4] for t in told(desk)] == [*(t[:4] for t in was), ("Long", 10, 230.0, 240.0)]
    assert told(desk)[:3] == was


def test_the_first_list_is_older_than_yesterdays_short_sale(desk):  # noqa: F811
    was = sells_short(desk)
    night(desk, 2, record("p", "SELL", 10, 230.0, at(3, "15:00")))
    for ago in (1, 0):
        night(desk, ago, holds=[(NVDA, -10, 230.0)])
        assert (told(desk), stands(desk)) == (was, [("Short", 10, 230.0)])


@pytest.mark.parametrize("many", (10, 5), ids=("as many as were sold short", "fewer"))
def test_shares_that_came_without_a_record_long_after(desk, many):  # noqa: F811
    """Moved over from another broker last week, and nobody books it. That the lists go on saying ten proves nothing: what they cost does."""
    was = sells_short(desk, 9)
    for ago in (6, 5, 2, 1, 0):
        night(desk, ago, holds=[(NVDA, many, 230.0)])
        assert (told(desk), stands(desk)) == (was, [("Long", many, 230.0)]), ago


@CLOCKS
def test_the_first_short_sale_ever_and_its_record_is_not_here(desk, dated):  # noqa: F811
    """All trades in the stock were long ones. After the close ten were sold short: the first list has them below zero."""
    night(desk, 4, *trip("g1", 30, 190.0, 200.0, dated=dated), *trip("g2", 25, 200.0, 215.0, till=22, dated=dated), *trip("g3", 18, 210.0, 230.0, till=12, dated=dated))
    was = written_on(desk)
    assert [t[0] for t in was] == ["Long"] * 3
    nobody_kept_the_lists()
    night(desk, 2, holds=[(NVDA, -10, 240.0)])
    assert (told(desk), stands(desk)) == (was, [("Short", 10, 240.0)])
    night(desk, 1, record("p", "SELL", 10, 240.0, dated(3, "16:30")), holds=[(NVDA, -10, 240.0)])
    assert (told(desk), stands(desk)) == (was, [("Short", 10, 240.0)])


def test_linked_again_half_an_hour_after_a_purchase(desk):  # noqa: F811
    """The broker is taken away, the trades stay, and one evening it is linked again. A new link has kept no lists."""
    night(desk, 6, *SHORTS["three short trades"])
    was = written_on(desk)
    now(3, "19:00")
    history = desk.links_again()
    now(3, "19:10")
    desk.holds, desk.made = [(NVDA, 10, 230.0)], at(3, "19:05")
    desk.syncs(*history, full=True)
    assert told(desk) == was
    night(desk, 2, holds=[(NVDA, 10, 230.0)])
    assert told(desk) == was
    night(desk, 1, record("p", "BUY", 10, 230.0, at(3, "18:30")), holds=[(NVDA, 10, 230.0)])
    assert (told(desk), stands(desk)) == (was, [("Long", 10, 230.0)])


def test_the_evening_before_a_short_was_bought_back(desk):  # noqa: F811
    night(desk, 5, *trip("k1", 20, 190.0, 200.0, short=True), record("x1", "SELL", 10, 240.0, at(6)), holds=[(NVDA, -10, 240.0)])
    was = written_on(desk)
    nobody_kept_the_lists()
    night(desk, 2)
    assert told(desk) == was
    night(desk, 1, record("x2", "BUY", 10, 230.0, at(3, "16:30")))
    assert [told(desk)[0], *(t[:4] for t in told(desk)[1:])] == [*was, ("Short", 10, 240.0, 230.0)]


@pytest.mark.parametrize("back", (day(2), at(2, "09:35")), ids=("the day alone", "with its time"))
def test_sold_short_before_the_list_and_bought_back_after_it(desk, back):  # noqa: F811
    """An assigned call took ten in the night, and the list of that night has them below zero. They are bought back at 9:35. The record of the first names
    the day alone, perhaps that of both. Until 2027-01-02 "Short 10" stood in the account until the next night."""
    night(desk, 9, *SINCE)
    night(desk, 2, holds=[(NVDA, -10, 200.0)])
    assert stands(desk) == [("Short", 10, 200.0)]
    now(2, "12:00")
    desk.holds, desk.made = [], at(2, "11:58")
    desk.syncs(record("s", "SELL", 10, 200.0, day(2)), record("b", "BUY", 10, 202.0, back), full=True)
    assert stands(desk) == []
    night(desk, 1)
    assert (stands(desk), checked(desk)) == ([], (True, []))


def test_what_has_stood_here_for_long_is_put_right_after_some_days(desk):  # noqa: F811
    """Ten from before the records were sold, and the stock was traded twice since. Until 2026-12-31 all of that was read as short sales, and so it
    has stood here for weeks. That the first list fits the other reading may be chance. After four days of lists it is not."""
    with pytest.MonkeyPatch.context() as as_it_was:
        as_it_was.setattr(untold, "read", lambda *_a, **_kw: ([], None))
        night(desk, 12, record("s", "SELL", 10, 200.0, at(40)), *trip("t1", 30, 210.0, 220.0, till=28), *trip("t2", 20, 230.0, 240.0, till=18))
    was = told(desk)
    assert [t[:4] for t in was] == [("Short", 10, 200.0, 210.0), ("Short", 10, 220.0, 230.0)]
    for ago in (10, 9, 8):
        night(desk, ago)
        assert told(desk) == was, ago
    for ago in (7, 6, 5, 4):
        night(desk, ago)
    assert ([t[:4] for t in told(desk)], stands(desk)) == ([("Long", 10, 210.0, 220.0), ("Long", 10, 230.0, 240.0)], [])


# ── the lists of every night, and a record that is late ───────────────────────

def month_with_a_short(desk):  # noqa: F811
    """The lists are kept since long. In between a short trade of one day, with words on it."""
    night(desk, 40, *SINCE)
    night(desk, 21)
    night(desk, 19, *trip("k1", 20, 190.0, 200.0, short=True))
    was = written_on(desk)
    for ago in (18, 12, 9):
        night(desk, ago)
    assert (told(desk), [t[0] for t in was]) == (was, ["Short"])
    return was


@pytest.mark.parametrize("comes", (2, 4, 7, None), ids=("two nights later", "four nights later", "a week later", "never"))
def test_a_day_trade_whose_purchase_is_booked_later_than_its_sale(desk, comes):  # noqa: F811
    """Nothing is held on any night. "Sold ten that nobody bought" is not said of the ten that were sold short last month."""
    was = month_with_a_short(desk)
    bought, sold = trip("n", 9, 230.0, 240.0)
    for ago in range(8, -1, -1):
        night(desk, ago, *[sold][:ago == 8], *[bought][:comes is not None and ago == 8 - comes])
        assert [t for t in told(desk) if t[2] == 200.0] == was, ago
    if comes:
        assert [t[:4] for t in told(desk)] == [("Short", 10, 200.0, 190.0), ("Long", 10, 230.0, 240.0)]


@pytest.mark.parametrize("comes", (1, 2), ids=("the next night", "two nights later"))
def test_a_purchase_whose_record_is_late(desk, comes):  # noqa: F811
    was = month_with_a_short(desk)
    for ago in range(8, 2, -1):
        night(desk, ago, *[record("p", "BUY", 10, 230.0, at(9, "16:30"))][:ago == 8 - comes], holds=[(NVDA, 10, 230.0)])
        assert (told(desk), stands(desk)) == (was, [("Long", 10, 230.0)]), ago


def test_a_short_bought_back_whose_record_is_late(desk):  # noqa: F811
    was = month_with_a_short(desk)
    night(desk, 9, record("x1", "SELL", 10, 240.0, at(10)), holds=[(NVDA, -10, 240.0)])
    for ago in range(8, 2, -1):
        night(desk, ago, *[record("x2", "BUY", 10, 230.0, at(9, "16:30"))][:ago == 6])
        assert (told(desk)[:1], stands(desk)) == (was, []), ago
    assert [t[:4] for t in told(desk)] == [("Short", 10, 200.0, 190.0), ("Short", 10, 240.0, 230.0)]


# ── a broker whose records name the day a trade settles ───────────────────────

@pytest.mark.parametrize("how, listed, side", (("BUY", 10, "Long"), ("SELL", -10, "Short")), ids=("bought", "sold short"))
def test_the_record_names_the_day_after_the_list(desk, how, listed, side):  # noqa: F811
    """After the close, and the list of that evening has them. The record comes that night, and names the next day. It is no other purchase."""
    night(desk, 9, *SINCE)
    for ago in (3, 2):
        night(desk, ago, *[record("b", how, 10, 200.0, day(3))][:ago == 3], holds=[(NVDA, listed, 200.0)], made=(ago + 1, "22:16"))
        assert (stands(desk), checked(desk)) == ([(side, 10, 200.0)], (True, [])), ago


def test_bought_on_a_friday(desk):  # noqa: F811
    """The record is here on Saturday, and names the Monday (or the first day after it on which there is trading)."""
    friday = next(ago for ago in range(6, 14) if date.fromisoformat(on(ago)).weekday() == 4)
    settles = (date.fromisoformat(on(0)) - trading_days.next_session_after(date.fromisoformat(on(friday)))).days
    assert friday - settles >= 3
    night(desk, friday + 5, *SINCE)
    for ago in range(friday - 1, settles - 3, -1):
        night(desk, ago, *[record("b", "BUY", 10, 200.0, day(settles))][:ago == friday - 1], holds=[(NVDA, 10, 200.0)])
        assert (stands(desk), checked(desk)) == ([("Long", 10, 200.0)], (True, [])), ago


def test_more_of_a_stock_that_is_held(desk):  # noqa: F811
    night(desk, 9, *SINCE, record("a0", "BUY", 10, 190.0, day(20)), holds=[(NVDA, 10, 190.0)])
    night(desk, 3, record("b", "BUY", 5, 200.0, day(3)), holds=[(NVDA, 15, 193.33)], made=(4, "22:16"))
    assert sum(units for _side, units, _price in stands(desk)) == 15


def test_synced_once_more_before_the_next_list(desk):  # noqa: F811
    """The record comes in the afternoon of the day it names. The list is still the one of the evening before."""
    night(desk, 9, *SINCE)
    night(desk, 3, holds=[(NVDA, 10, 200.0)], made=(4, "22:16"))
    assert stands(desk) == [("Long", 10, 200.0)]
    now(3, "14:00")
    desk.syncs(record("b", "BUY", 10, 200.0, day(3)))
    assert stands(desk) == [("Long", 10, 200.0)]


# ── never short: shares from before the records, sold long ago ────────────────

def _old_shares(dated, *more):
    """Ten from before the records, sold; then trades of ten."""
    return [*SINCE, record("s0", "SELL", 10, 200.0, dated(60)), *trip("a", 40, 210.0, 212.0, dated=dated, till=39),
            *trip("b", 33, 221.0, 230.0, dated=dated, till=31), record("p", "BUY", 10, 241.0, dated(12)), *more]


@CLOCKS
@pytest.mark.parametrize("empty", (3, 2, 1), ids=("the second list", "the third", "the fourth"))
def test_one_of_the_brokers_lists_comes_back_empty(desk, dated, empty):  # noqa: F811
    """The first list says that ten are held, as many as the records do, so the ten that were sold too many were there before. The empty one says
    nothing else: it is wrong. All trades stood there as short ones until the next night, and what was written on them was gone."""
    ten = [(NVDA, 10, 241.0)]
    night(desk, 6, *_old_shares(dated), holds=ten)
    nobody_kept_the_lists()
    night(desk, 4, holds=ten)
    was = written_on(desk)
    assert [t[:4] for t in was] == [("Long", 10, 210.0, 212.0), ("Long", 10, 221.0, 230.0)]
    for ago in (3, 2, 1, 0):
        night(desk, ago, holds=[] if ago == empty else ten)
        assert told(desk) == was, ago


@CLOCKS
@pytest.mark.parametrize("then", ("a list comes back empty", "a day trade", "a sale whose record is late"))
def test_a_month_later(desk, dated, then):  # noqa: F811
    """Linked with ten shares from before the records. The lists of the first nights say so, and that was dropped once it made no difference any more.
    It makes one again on the next night on which a list and the records do not agree."""
    trades = [(27, record("s0", "SELL", 10, 200.0, dated(27)))]
    for ident, first, last, bought, sold in (("a", 24, 22, 210.0, 220.0), ("b", 20, 18, 221.0, 230.0), *((("n", 3, 3, 241.0, 250.0),) if then == "a day trade" else ())):
        trades += zip((first, last), trip(ident, first, bought, sold, till=last, dated=dated))
    if then != "a day trade":
        trades.append((6, record("p", "BUY", 10, 241.0, dated(6))))
    late = then == "a sale whose record is late"
    if late:
        trades.append((3, record("q", "SELL", 10, 250.0, dated(3, "17:00"))))
    was = None
    for ago in range(29, -1, -1):
        holds = 10 + sum(r["units"] if r["type"] == "BUY" else -r["units"] for day_of_it, r in trades if day_of_it > ago)
        comes = [r for day_of_it, r in trades if day_of_it - (2 if late and day_of_it == 3 else 1) == ago]
        night(desk, ago, *(SINCE if ago == 29 else ()), *comes, holds=[(NVDA, holds, 200.0)] if holds and not (then == "a list comes back empty" and ago == 4) else [],
              made=(ago + 1, "22:16"))
        if ago == 15:
            was = written_on(desk)
            assert [t[:4] for t in was] == [("Long", 10, 210.0, 220.0), ("Long", 10, 221.0, 230.0)]
        elif was:
            assert told(desk)[:2] == was, ago


def test_a_night_on_which_the_broker_does_not_say_when_it_made_its_list(desk, monkeypatch):  # noqa: F811
    """The question for the account fails, the list itself comes. It was taken for one as old as the last: ten bought since then could not be on it,
    so there were ten more, from before the records, and twenty stood here."""
    night(desk, 7, *trip("a", 40, 210.0, 212.0), *trip("b", 33, 221.0, 230.0))
    was = written_on(desk)
    nobody_kept_the_lists()
    says = snaptrade_client.list_accounts

    async def nothing(*_args, **_kwargs):
        raise snaptrade_client.SnapError("not now")
    monkeypatch.setattr(snaptrade_client, "list_accounts", nothing)
    ten = [(NVDA, 10, 240.0)]
    night(desk, 5, record("p", "BUY", 10, 240.0, at(6)), holds=ten)
    assert (told(desk), stands(desk)) == (was, [("Long", 10, 240.0)])
    monkeypatch.setattr(snaptrade_client, "list_accounts", says)
    night(desk, 4, holds=ten)
    assert (told(desk), stands(desk)) == (was, [("Long", 10, 240.0)])


@pytest.mark.parametrize("ids", (("n1", "n2"), ("n2", "n1")), ids=("ids in order", "ids the other way round"))
@pytest.mark.parametrize("held, bought, sold", ((0, 10, 10), (10, 5, 8)), ids=("bought and sold", "more bought, and some sold"))
def test_a_purchase_comes_before_the_sale_of_its_day(desk, ids, held, bought, sold):  # noqa: F811
    """The records have the day alone, and the list is from between the two. Read with the sale first, the list seemed to have as many from before the
    records, and they stood open for a night beside the trade."""
    night(desk, 9, *SINCE, *[record("b", "BUY", held, 200.0, day(10))] if held else [], holds=[(NVDA, held, 200.0)] if held else [])
    night(desk, 5, record(ids[0], "BUY", bought, 200.0, day(6)), record(ids[1], "SELL", sold, 220.0, day(6)), holds=[(NVDA, held + bought, 200.0)], made=(6, "13:00"))
    left = [("Long", held + bought - sold, 200.0)] if held else []
    assert (stands(desk), sum(t[1] for t in told(desk))) == (left, sold)
    night(desk, 4, holds=[(NVDA, held + bought - sold, 200.0)] if held else [])
    assert (stands(desk), sum(t[1] for t in told(desk))) == (left, sold)


# ── the lists alone ───────────────────────────────────────────────────────────

def _then(days: float) -> str:
    return (date(2026, 9, 1) + timedelta(days=int(days))).isoformat() + ("T15:00:00+00:00" if days % 1 else "T06:00:00+00:00")


def test_nights_on_which_the_broker_sent_no_list():
    """Ten from before, sold. Later ten are bought and sold two days after, and on those two nights there was no list. The one before them and the
    one after them both name none: that is no list which named none in between, when ten were held."""
    moves = untold.Moves([(_then(1.5), -10.0), (_then(10.5), 10.0), (_then(12.5), -10.0)])
    assert untold.came([[_then(1), _then(1), 10.0], [_then(2), _then(20), 0.0]], moves) == ([(None, 10.0, True)], True)


def test_what_came_late_in_a_long_time_without_a_change():
    """The lists named none for two months. Then a sale of ten that nobody bought: its purchase is missing since that day, not since two months."""
    moves = untold.Moves([(_then(5.4), -10.0), (_then(5.5), 10.0), (_then(50.5), -10.0)])
    for last, certain in ((52, False), (56, True)):
        assert untold.came([[_then(1), _then(last), 0.0]], moves) == ([(_then(50), 10.0, certain)], True)
