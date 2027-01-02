"""Shares of which a broker's records do not tell where they came from: bought before the records begin, given, moved over from elsewhere.

Until 2026-12-30 their sale was read as a short one. The next purchase closed that short, the next sale opened another, and every later trade in
the stock stood upside down. The broker's list of holdings says what was there: broker/untold.py."""
from __future__ import annotations

import json
import random
from datetime import datetime, timedelta, timezone

import pytest

from api.services.journal_two import fifo
from api.services.journal_two import positions as positions_service
from api.services.journal_two.broker import connections, fidelity_audit, mirror_check, untold
from api.services.journal_two.broker import snaptrade_client as snap
from tests.test_broker_hand_over import at, broker, empty_file, order, record, run  # noqa: F401
from tests.test_broker_open_positions import desk, looks, night, now, position, write  # noqa: F401

NVDA, TEN = "NVDA", ("NVDA", 10, 150.0)
SINCE = (record("a", "BUY", 1, 90.0, at(30), stock="AMD"), record("a2", "SELL", 1, 95.0, at(25), stock="AMD"))      # since then the broker has records


def held(desk):  # noqa: F811
    return sorted((p["symbol"], p["side"], p["shares"]) for p in positions_service.list_open_positions("u1", account_id=desk.account))


def trades(desk, stock=NVDA):  # noqa: F811
    """[(side, how many, bought at, sold at, does it count?)], the first sale first."""
    return [(t["side"], round(t["shares"], 4), round(t["entry_price"], 2), t["exit_price"], not t["analytics_excluded"]) for t in desk.shares() if t["symbol"] == stock]


def checked(desk):  # noqa: F811
    """What the check after the last sync said: (is all well?, the stocks that are not)."""
    row, = desk._rows("SELECT ok, detail_json FROM j2_broker_mirror_checks WHERE user_id = ? AND ? IS NOT NULL")
    return bool(row["ok"]), (json.loads(row["detail_json"]) if row["detail_json"] else {}).get("positions", [])


@pytest.mark.parametrize("seen", (True, False), ids=("the look sees the sale", "its record comes at night"))
def test_shares_held_for_years_are_sold(desk, seen):  # noqa: F811
    """Ten from before. They are sold, the stock is bought again and sold again: that is one trade, and a long one."""
    night(desk, 8, *SINCE, holds=[TEN])
    assert held(desk) == [(NVDA, "Long", 10)]
    if seen:
        looks(desk, 8, "10:00", order("s", "SELL", 10, 220.0, at(8)))
        assert (held(desk), trades(desk)) == ([], [])
    night(desk, 7, record("r-s", "SELL", 10, 220.0, at(8)))
    assert (held(desk), trades(desk), checked(desk)) == ([], [], (True, []))
    night(desk, 5, record("r-b", "BUY", 10, 230.0, at(6)), holds=[(NVDA, 10, 230.0)])
    night(desk, 3, record("r-s2", "SELL", 10, 240.0, at(4)))
    assert (held(desk), trades(desk), checked(desk)) == ([], [("Long", 10, 230.0, 240.0, True)], (True, []))


@pytest.mark.parametrize("first_day", (None, 400), ids=("nobody knows when the records begin", "the broker says when"))
def test_linked_after_they_were_sold(desk, first_day):  # noqa: F811
    """The broker is linked today. Its records say "sold ten", two weeks ago, of a stock never bought, and three times bought and sold since."""
    if first_day:
        run("UPDATE j2_broker_accounts SET first_transaction_date = ?", at(first_day)[:10])
    book = [(230.0, 240.0, 14, 12), (250.0, 260.0, 10, 8), (255.0, 270.0, 6, 4)]
    night(desk, 1, *SINCE, record("s", "SELL", 10, 220.0, at(16)),
          *[r for i, (bought, sold, first, last) in enumerate(book) for r in (record(f"b{i}", "BUY", 10, bought, at(first)), record(f"s{i}", "SELL", 10, sold, at(last)))])
    assert (held(desk), trades(desk)) == ([], [("Long", 10, bought, sold, True) for bought, sold, _first, _last in book])


def test_linked_the_day_after_and_one_reading_explains_it_all(desk):  # noqa: F811
    """Six were there. Sold two weeks ago, twenty bought since, and all of them sold yesterday: the first list has none. Six from before explain it. Or
    it was a short sale, the list does not know that of yesterday, and the record of another one is missing: that is a lot to assume."""
    night(desk, 5, *SINCE, record("s", "SELL", 6, 100.0, at(15)), record("b1", "BUY", 5, 107.0, at(11)), record("b2", "BUY", 5, 108.0, at(11, "15:00")),
          record("b3", "BUY", 10, 112.0, at(6, "12:00")), record("s2", "SELL", 20, 114.0, at(6, "15:00")))
    assert (held(desk), trades(desk)) == ([], [("Long", 20, 109.75, 114.0, True)])


def test_linked_on_the_day_they_were_sold(desk):  # noqa: F811
    """That evening the list alone cannot say whether it knows the sale already, or the ten were sold short and it is older than it says. The first is
    by far the likelier. The next list can tell."""
    night(desk, 5, *SINCE, record("s", "SELL", 10, 220.0, at(6, "15:00")))
    assert (held(desk), trades(desk)) == ([], [])
    looks(desk, 5, "09:40", order("b", "BUY", 10, 230.0, at(5, "09:35")))
    assert (held(desk), trades(desk)) == ([(NVDA, "Long", 10)], [])
    night(desk, 4, record("r-b", "BUY", 10, 230.0, at(5, "09:35")), holds=[(NVDA, 10, 230.0)])
    assert (held(desk), trades(desk)) == ([(NVDA, "Long", 10)], [])
    night(desk, 2, record("r-s", "SELL", 10, 240.0, at(3)))
    assert trades(desk) == [("Long", 10, 230.0, 240.0, True)]


def test_linked_on_the_day_of_a_short_sale_and_the_list_is_an_old_one(desk):  # noqa: F811
    """The other way round: they were sold short that day, and the list of the evening does not have it yet. The next one says so."""
    night(desk, 5, *SINCE, record("s", "SELL", 10, 220.0, at(6, "15:00")))
    night(desk, 4, holds=[(NVDA, -10, 220.0)])
    assert held(desk) == [(NVDA, "Short", 10)]
    night(desk, 2, record("b", "BUY", 10, 200.0, at(3)))
    assert (held(desk), trades(desk)) == ([], [("Short", 10, 220.0, 200.0, True)])


def test_linked_that_night_and_sold_short_the_same_day(desk):  # noqa: F811
    """Five from before are sold at 0:47. The first list, made at 2:00, has none, and at 12:09 208 are sold short. What the list cannot have known
    says nothing about what was there before it: until 2027-01-02 all 213 were taken for shares from before, and no short stood in the account."""
    night(desk, 5, *SINCE, record("s", "SELL", 5, 59.9, at(5, "00:47")))
    assert (held(desk), trades(desk)) == ([], [])
    looks(desk, 5, "12:20", order("o", "SELL", 208, 60.1, at(5, "12:09")))
    assert held(desk) == [(NVDA, "Short", 208)]
    night(desk, 4, record("r-o", "SELL", 208, 60.1, at(5, "12:09")), holds=[(NVDA, -208, 60.1)])
    assert (held(desk), trades(desk), checked(desk)) == ([(NVDA, "Short", 208)], [], (True, []))


def test_a_part_of_them_and_more_bought(desk):  # noqa: F811
    """Four of ten sold, ten more bought, twelve sold: first those whose price we know, and of the others four are left."""
    night(desk, 9, *SINCE, holds=[TEN])
    write(desk, setup="Flag", notes="since 2019", stopPrice=140.0)
    looks(desk, 9, "10:00", order("s", "SELL", 4, 220.0, at(9)))
    assert held(desk) == [(NVDA, "Long", 6)]
    night(desk, 8, record("r-s", "SELL", 4, 220.0, at(9)), holds=[(NVDA, 6, 150.0)])
    night(desk, 6, record("r-b", "BUY", 10, 230.0, at(7)), holds=[(NVDA, 16, 200.0)])
    night(desk, 4, record("r-s2", "SELL", 12, 240.0, at(5)), holds=[(NVDA, 4, 150.0)])
    p = position(desk)
    assert (held(desk), trades(desk)) == ([(NVDA, "Long", 4)], [("Long", 10, 230.0, 240.0, True)])
    assert (p["setup"], p["notes"], p["stopPrice"]) == ("Flag", "since 2019", 140.0)


def test_one_that_is_really_sold_short(desk):  # noqa: F811
    """For comparison: nothing was there before, and the broker lists it below zero."""
    night(desk, 6, *SINCE)
    looks(desk, 6, "10:00", order("s", "SELL", 5, 220.0, at(6)))
    assert held(desk) == [(NVDA, "Short", 5)]
    night(desk, 5, record("r-s", "SELL", 5, 220.0, at(6)), holds=[(NVDA, -5, 220.0)])
    assert (held(desk), checked(desk)) == ([(NVDA, "Short", 5)], (True, []))
    night(desk, 3, record("r-c", "BUY", 5, 200.0, at(4)))
    assert (held(desk), trades(desk)) == ([], [("Short", 5, 220.0, 200.0, True)])


@pytest.mark.parametrize("comes", (True, False), ids=("its record comes two days later", "it never comes"))
def test_a_short_bought_back_before_its_record_is_there(desk, comes):  # noqa: F811
    """The list says the short is gone, the records do not. For four days that is a record on its way. Then the short ends without a trade."""
    night(desk, 9, *SINCE)
    night(desk, 8, record("s", "SELL", 5, 220.0, at(9)), holds=[(NVDA, -5, 220.0)])
    night(desk, 7)
    assert held(desk) == []
    night(desk, 6, *[record("c", "BUY", 5, 200.0, at(8))][:comes])
    night(desk, 2)
    night(desk, 1, record("b", "BUY", 10, 230.0, at(2)), holds=[(NVDA, 10, 230.0)])
    night(desk, 0, record("b-s", "SELL", 10, 240.0, at(1)))
    assert trades(desk) == [("Short", 5, 220.0, 200.0, True)][:comes] + [("Long", 10, 230.0, 240.0, True)]


@pytest.mark.parametrize("kind, paid", (("REI", 210.0), ("REI", 0.0), ("STOCK_DIVIDEND", 0.0)), ids=("put into more of them", "without its price", "paid in shares"))
def test_a_dividend_that_came_in_shares(desk, kind, paid):  # noqa: F811
    """Ten, and a tenth of a share more by a dividend. All is sold, and the stock bought and sold once more. (The rest of a tenth was a short.)"""
    night(desk, 40, record("b", "BUY", 10, 200.0, at(41)), holds=[(NVDA, 10, 200.0)])
    night(desk, 19, {**record("d", "BUY", 0.1, paid, at(20)), "type": kind}, holds=[(NVDA, 10.1, 200.1)])
    assert (held(desk), checked(desk)) == ([(NVDA, "Long", 10.1)], (True, []))
    looks(desk, 7, "10:00", order("s", "SELL", 10.1, 220.0, at(7)))
    assert held(desk) == []
    night(desk, 6, record("r-s", "SELL", 10.1, 220.0, at(7)))
    night(desk, 4, record("b2", "BUY", 10, 230.0, at(5)), holds=[(NVDA, 10, 230.0)])
    night(desk, 2, record("s2", "SELL", 10, 240.0, at(3)))
    first = ("Long", 10, 200.0, 220.0, True) if not paid and kind == "REI" else ("Long", 10.1, 200.1 if paid else round(200 / 1.01, 2), 220.0, True)
    assert (held(desk), trades(desk)) == ([], [first, ("Long", 10, 230.0, 240.0, True)])


def test_a_dividend_the_broker_also_books_as_a_purchase(desk):  # noqa: F811
    night(desk, 40, record("b", "BUY", 10, 200.0, at(41)), holds=[(NVDA, 10, 200.0)])
    night(desk, 19, {**record("d", "BUY", 0.1, 210.0, at(20)), "type": "REI"}, record("d-b", "BUY", 0.1, 210.0, at(20)), holds=[(NVDA, 10.1, 200.1)])
    night(desk, 2, record("s", "SELL", 10.1, 220.0, at(3)))
    assert (held(desk), trades(desk)) == ([], [("Long", 10.1, 200.1, 220.0, True)])


def test_split_with_some_from_before(desk):  # noqa: F811
    """Ten from before and ten bought at 100. Two for one: forty, and of ours twenty at 50. (Counted by ours alone it was three for one.)"""
    night(desk, 9, *SINCE, record("b", "BUY", 10, 100.0, at(10)), holds=[(NVDA, 20, 120.0)])
    night(desk, 7, {**record("x", "BUY", 20, 0.0, at(8)), "type": "SPLIT"}, holds=[(NVDA, 40, 60.0)])
    night(desk, 5, record("s", "SELL", 40, 80.0, at(6)))
    assert (held(desk), trades(desk)) == ([], [("Long", 20, 50.0, 80.0, True)])


def test_some_are_moved_to_another_broker(desk):  # noqa: F811
    """Ten from before and five bought. Ten are moved away: those that make no trade. The five are sold."""
    night(desk, 9, *SINCE, record("b", "BUY", 5, 100.0, at(10)), holds=[(NVDA, 15, 120.0)])
    night(desk, 7, {**record("x", "SELL", 10, 0.0, at(8)), "type": "TRANSFER", "units": -10}, holds=[(NVDA, 5, 100.0)])
    night(desk, 5, record("s", "SELL", 5, 80.0, at(6)))
    assert (held(desk), trades(desk)) == ([], [("Long", 5, 100.0, 80.0, True)])


def test_the_list_leaves_the_stock_out_once(desk):  # noqa: F811
    night(desk, 9, *SINCE, holds=[TEN])
    night(desk, 8)
    night(desk, 7, holds=[TEN])
    night(desk, 5, record("s", "SELL", 10, 220.0, at(6)))
    night(desk, 3, record("b", "BUY", 10, 230.0, at(4)), holds=[(NVDA, 10, 230.0)])
    night(desk, 1, record("s2", "SELL", 10, 240.0, at(2)))
    assert (held(desk), trades(desk)) == ([], [("Long", 10, 230.0, 240.0, True)])


def test_a_purchase_whose_record_comes_after_the_list(desk):  # noqa: F811
    """For comparison: no share from before. The list knows the purchase two nights before its record comes, and all is as it should be then."""
    night(desk, 9, *SINCE)
    night(desk, 8, holds=[(NVDA, 10, 200.0)])
    assert held(desk) == [(NVDA, "Long", 10)]
    night(desk, 6, record("b", "BUY", 10, 200.0, at(9)), holds=[(NVDA, 10, 200.0)])
    assert (position(desk)["entryPrice"], position(desk)["entryEstimated"]) == (200.0, False)
    night(desk, 4, record("s", "SELL", 10, 220.0, at(5)))
    assert (held(desk), trades(desk)) == ([], [("Long", 10, 200.0, 220.0, True)])


def test_the_older_history_comes_later(desk):  # noqa: F811
    """In the first hours of a new link the broker's records come little by little. What was from before all records is a purchase of its own then."""
    night(desk, 3, record("s", "SELL", 10, 220.0, at(5)), record("s2", "SELL", 5, 240.0, at(4)), holds=[(NVDA, 5, 100.0)])
    assert trades(desk) == []
    night(desk, 2, record("b", "BUY", 20, 100.0, at(6)), holds=[(NVDA, 5, 100.0)])
    assert (held(desk), trades(desk)) == ([(NVDA, "Long", 5)], [("Long", 10, 100.0, 220.0, True), ("Long", 5, 100.0, 240.0, True)])


def test_the_broker_does_not_say_what_is_held(desk, monkeypatch):  # noqa: F811
    """Then the trades are built all the same, the old way, and the next list puts them right. What a member wrote on one that is gone waits."""
    records = (*SINCE, record("s", "SELL", 10, 220.0, at(16)), record("b", "BUY", 10, 230.0, at(14)), record("s1", "SELL", 10, 240.0, at(12)))
    says = snap.get_positions

    async def says_nothing(*_a, **_kw):
        raise snap.SnapError("no holdings today")
    monkeypatch.setattr(snap, "get_positions", says_nothing)
    night(desk, 3, *records)
    assert [t[:4] for t in trades(desk)] == [("Short", 10, 220.0, 230.0)]
    monkeypatch.setattr(snap, "get_positions", says)
    night(desk, 2)
    assert (held(desk), trades(desk)) == ([], [("Long", 10, 230.0, 240.0, True)])


@pytest.mark.parametrize("booked", (True, False), ids=("the record is there", "not yet"))
@pytest.mark.parametrize("before", (False, True), ids=("bought last week", "held for years"))
@pytest.mark.parametrize("sold", (10, 4))
def test_the_list_is_older_than_the_sale(desk, sold, before, booked):  # noqa: F811
    """Sold today, and the look has seen it. The sync of the evening gets the list of this morning: what was sold stood open again until tomorrow,
    and the owner was called because the two did not agree."""
    bought = [] if before else [record("b", "BUY", 10, 150.0, at(5))]
    left = [(NVDA, "Long", 6)] if sold == 4 else []
    night(desk, 1, *SINCE, *bought, holds=[TEN], made="02:00")
    night(desk, 0, holds=[TEN], made="02:00")
    looks(desk, 0, "10:00", order("s", "SELL", sold, 220.0, at(0)))
    assert held(desk) == left
    now(0, "17:00")
    desk.syncs(*[record("r-s", "SELL", sold, 220.0, at(0))][:booked])
    assert (held(desk), checked(desk)) == (left, (True, []))
    assert trades(desk) == ([] if before else [("Long", sold, 150.0, 220.0, True)])


def test_the_audit_of_the_night(desk, monkeypatch):  # noqa: F811
    """It holds the Journal against the broker once more. A short position is below zero there, and a list made before the last trade is no fault."""
    import asyncio
    run("UPDATE j2_broker_accounts SET first_transaction_date = ?", at(90)[:10])
    night(desk, 1, *SINCE, record("s", "SELL", 5, 220.0, at(2)), record("b", "BUY", 10, 50.0, at(2), stock="AMD"), holds=[(NVDA, -5, 220.0), ("AMD", 10, 50.0)])
    looks(desk, 1, "10:00", order("x", "SELL", 4, 60.0, at(1), stock="AMD"))
    assert held(desk) == [("AMD", "Long", 6), (NVDA, "Short", 5)]

    async def nothing(*_a, **_kw):
        return []
    monkeypatch.setattr(snap, "get_balances", nothing)
    monkeypatch.setattr(snap, "get_option_holdings", nothing)
    parity = {c["name"]: c for c in asyncio.run(fidelity_audit.audit_account("u1", desk.ba["id"]))["checks"]}["position_parity"]
    assert parity["ok"], parity["detail"]
    run("UPDATE j2_positions SET shares = 7 WHERE symbol = 'AMD'")
    parity = {c["name"]: c for c in asyncio.run(fidelity_audit.audit_account("u1", desk.ba["id"]))["checks"]}["position_parity"]
    assert (parity["ok"], parity["detail"]) == (False, "AMD: broker 10.0 vs journal 7.0")


def test_a_real_difference_is_still_one(desk):  # noqa: F811
    """The check after the sync goes on calling when the Journal holds something else than the broker, and no late record explains it."""
    night(desk, 1, *SINCE, holds=[TEN])
    ba = connections.get_broker_account("u1", desk.ba["id"])
    line = {"symbol": {"symbol": {"symbol": NVDA, "raw_symbol": NVDA}}, "units": 12, "price": 150.0, "average_purchase_price": 150.0}
    said = mirror_check.run_mirror_check("u1", ba, [line], None, None, behind={})
    assert said["structuralOk"] is False
    said = mirror_check.run_mirror_check("u1", ba, [line], None, None, behind={NVDA: 10.0})
    assert said["structuralOk"] is True


# ── the lists alone ──────────────────────────────────────────────

T0 = datetime(2026, 9, 1, 4, tzinfo=timezone.utc)      # midnight in New York


def _story(r: random.Random, late: bool, stale: bool):
    """One stock for two months: (how many were there before, [(when, how many, when its record comes)], [(when the list was made, its number)])."""
    before, shorts = r.choice([0, 0, 10, 25]), r.random() < .4
    holds, moves, day = before, [], 0
    while (day := day + r.choice([0, 1, 1, 2, 3, 5, 9])) < 60:
        when = T0 + timedelta(days=day, hours=9.5 + r.random() * 6.5)
        when = max(when, moves[-1][0] + timedelta(minutes=5)) if moves else when
        if holds > 0 and r.random() < .6:
            n = -r.choice([holds, holds, min(holds, 5), min(holds, 10)])
        elif holds < 0:
            n = r.choice([-holds, -holds, min(-holds, 5)]) if r.random() < .6 else -5
        else:
            n = -r.choice([5, 10]) if holds == 0 and shorts and r.random() < .5 else r.choice([5, 10, 10, 20])
        holds += n
        moves.append((when, n, when + timedelta(days=r.choice([1.2, 2.1]) if late and r.random() < .3 else .5)))
    lists = []
    for night_ in range(r.randrange(0, 25), 70):
        made = T0 + timedelta(days=night_, hours=26)
        knows = made - timedelta(hours=r.choice([0, 0, 0, 5, 20]) if stale else 0)
        if r.random() >= .1:
            lists.append((made, float(before + sum(n for when, n, _comes in moves if when <= knows))))
    return before, moves, lists


def _built(moves, came):
    fills = [fifo.Fill(row=i, symbol="X", action="Buy" if n > 0 else "Sell", shares=abs(n), price=100 + i, date=when.isoformat(), fee=0.0)
             for i, (when, n, _comes) in enumerate(moves, 1)]
    out = fifo.reconstruct_trades(fills, allow_shorts=True, adjustments=[
        {"row": 0, "symbol": "X", "kind": "untold", "delta": n, "price": None, "date": after, "certain": certain} for after, n, certain in came])
    return sorted((t["side"], t["shares"], t["entryPrice"], t["exitPrice"]) for t in out["trades"])


@pytest.mark.parametrize("late, stale", ((False, False), (True, False), (True, True)), ids=("all on time", "records come late", "and lists are old"))
def test_in_the_end_the_trades_are_those_of_somebody_who_knew(late, stale):
    """Random trading in a stock of which some were there before the records, or none. The lists begin some day later. When all records have come,
    the trades are the same as if the number at the beginning had been known."""
    wrong = []
    for seed in range(60):
        before, moves, lists = _story(random.Random(seed), late, stale)
        seen = None
        for made, listed in lists:
            told = untold.Moves([(when.isoformat(), n) for when, n, comes in moves if comes <= made + timedelta(minutes=30)])
            seen = untold._shortened(untold.with_list(seen, {"X": listed}, made.isoformat()), {"X": told})
        came, explained = untold.came(untold._runs(seen, "X"), told)
        if not explained or _built(moves, came) != _built(moves, [(None, float(before), True)] if before else []):
            wrong.append((seed, before, came))
        assert sum(map(len, seen["stocks"].values())) <= 25, seed
    assert wrong == []


def test_a_fund_whose_number_is_another_one_every_night():
    """No record says why. What is kept of it stays small, and it makes no trade."""
    seen, r, holds = None, random.Random(1), 1000.0
    for night_ in range(200):
        holds = round(holds + r.random() * 9 - 3, 2)
        seen = untold._shortened(untold.with_list(seen, {"CASH": holds}, (T0 + timedelta(days=night_, hours=26)).isoformat()), {})
    assert len(seen["stocks"]["CASH"]) <= 12
    came, _explained = untold.came(seen["stocks"]["CASH"], untold.Moves([]))
    assert _built([], came) == []


@pytest.mark.parametrize("listed, told, more", ((10.0004, 10.0, 0.0), (10.01, 10.0, 0.01), (4.0, 10.0, 0.0), (-5.0, 0.0, -5.0), (-5.0, 10.0, -15.0), (0.0, -10.0, 10.0)),
                         ids=("rounded", "a hundredth more", "fewer: a sale on its way", "short from before", "short, and we thought ten", "sold what nobody told of"))
def test_what_one_list_says(listed, told, more):
    when = (T0 + timedelta(days=9)).isoformat()
    came, _explained = untold.came([[when, when, listed]], untold.Moves([(T0.isoformat(), told)] if told else []))
    assert sum(n for _after, n, _certain in came) == pytest.approx(more)
