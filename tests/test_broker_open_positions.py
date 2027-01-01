"""The open share positions of a broker's account, day by day: what stands there, and what becomes of what the member wrote on it.

Each of these showed a wrong position until 2026-12-30, or lost the member's setup, note and stop. `night` is one sync: the records that came,
and the broker's list of what is held. `day` is spent with the look for new fills, every five minutes."""
from __future__ import annotations

import pytest

from api.services import auth_db, voice_write_tools
from api.services.journal_two import accounts as accounts_service
from api.services.journal_two import calendar, note_trade_links, timeutil, trader_blocks
from api.services.journal_two import positions as positions_service
from api.services.journal_two import trades as trades_service
from api.services.journal_two.broker import (activities_store, balances, connections, dedup, hand_over, open_positions, option_reconstruct, recent_orders,
                                             sync, untold)
from api.services.journal_two.broker import snaptrade_client as snap
from api.services.placeholder_stop import is_placeholder_stop
from tests.test_broker_hand_over import Broker, at, broker, day, empty_file, order, record, run  # noqa: F401
from tests.test_broker_sync_against_its_books import Clock, _moment

PLAN = {"setup": "Flag", "notes": "breakout over 198, out below the 10 day line", "stopPrice": 190.0}
WRITTEN = ("Flag", "breakout over 198, out below the 10 day line", 190.0)
SETTINGS = {"breakevenRange": {"enabled": False, "unit": "$", "value": 0}, "positionClosing": "fifo"}


@pytest.fixture
def desk(broker, monkeypatch):  # noqa: F811
    for module in (accounts_service, activities_store, balances, connections, dedup, hand_over, open_positions, option_reconstruct, positions_service,
                   recent_orders, sync, timeutil, trades_service, untold):
        if hasattr(module, "datetime"):
            monkeypatch.setattr(module, "datetime", Clock)
    monkeypatch.setattr(activities_store, "_LETS_OTHERS_IN", 0)
    broker.holds, broker.made = [], None

    async def positions(*_a, **_kw):
        return [{"symbol": {"symbol": {"symbol": s, "raw_symbol": s}}, "units": n, "price": p, "average_purchase_price": p} for s, n, p in broker.holds]

    async def accounts(*_a, **_kw):
        return [{"id": broker.snap_id, "sync_status": {"holdings": {"last_successful_sync": broker.made}}}]
    monkeypatch.setattr(snap, "get_positions", positions)
    monkeypatch.setattr(snap, "list_accounts", accounts)
    run("UPDATE j2_broker_accounts SET created_at = ?", at(60))
    now(60, "12:00")
    return broker


def now(days_ago, clock):
    hours, minutes = map(int, clock.split(":"))
    Clock.stands = _moment(days_ago, 60 * hours + minutes)


def night(desk, days_ago, *records, holds=(), made="02:00"):
    """The sync of 2:30 in the morning. `made`: when the broker made its list, that day or (days ago, clock)."""
    now(days_ago, "02:30")
    desk.holds, desk.made = list(holds), at(*made) if isinstance(made, tuple) else at(days_ago, made)
    desk.syncs(*records)
    run("UPDATE j2_accounts SET broker_balance_synced_at = ? WHERE id = ?", at(days_ago, "02:30"), desk.account)


def looks(desk, days_ago, clock, *orders):
    now(days_ago, clock)
    desk.looks(*orders)


def held(desk, *words):
    return [(p["symbol"], p["shares"] if p["side"] == "Long" else -p["shares"], p["entryPrice"], *(p[w] for w in words))
            for p in sorted(positions_service.list_open_positions("u1", account_id=desk.account), key=lambda p: p["symbol"])]


def position(desk):
    found, = positions_service.list_open_positions("u1", account_id=desk.account)
    return found


def write(desk, **words):
    p = position(desk)
    positions_service.update_position("u1", p["id"], words or PLAN)
    return p["id"]


def sold(desk):
    return [(t["shares"], t["exit_price"], t["setup"], t["notes"], t["original_stop"]) for t in desk.shares()]


def close_by_hand(desk, days_ago, price, clock="15:00", shares=None):
    p = position(desk)
    trades_service.close_position("u1", p["id"], {"exitPrice": price, "exitDate": at(days_ago, clock), "shares": shares or p["shares"]}, SETTINGS)


# ── what the member wrote on it ───────────────────────────────────────────────

@pytest.mark.parametrize("seen", (True, False), ids=("the sale is seen that day", "the sale comes at night"))
def test_what_was_written_on_a_position_goes_to_the_trade(desk, seen):
    """It did only when the member closed the position by hand. One that is sold at the broker lost all of it."""
    night(desk, 4, record("b", "BUY", 10, 200.0, at(5)), holds=[("NVDA", 10, 200.0)])
    write(desk)
    night(desk, 3, holds=[("NVDA", 10, 200.0)])
    assert held(desk, "setup", "notes", "stopPrice") == [("NVDA", 10, 200.0, *WRITTEN)]
    if seen:
        looks(desk, 2, "10:35", order("s", "SELL", 10, 220.0, at(2)))
        assert (held(desk), sold(desk)) == ([], [(10, 220.0, *WRITTEN)])
    night(desk, 1, record("r-s", "SELL", 10, 220.0, at(2)))
    assert (held(desk), sold(desk)) == ([], [(10, 220.0, *WRITTEN)])
    assert [t["r_multiple"] for t in desk.shares()] == [2.0]      # 20 made, 10 risked


def test_each_part_that_is_sold_gets_it(desk):
    night(desk, 6, record("b", "BUY", 10, 200.0, at(7)), holds=[("NVDA", 10, 200.0)])
    write(desk)
    looks(desk, 5, "10:35", order("s1", "SELL", 4, 220.0, at(5)))
    night(desk, 4, record("r-s1", "SELL", 4, 220.0, at(5)), holds=[("NVDA", 6, 200.0)])
    assert (held(desk, "setup", "notes", "stopPrice"), sold(desk)) == ([("NVDA", 6, 200.0, *WRITTEN)], [(4, 220.0, *WRITTEN)])
    night(desk, 2, record("r-s2", "SELL", 6, 230.0, at(3)))
    assert (held(desk), sold(desk)) == ([], [(4, 220.0, *WRITTEN), (6, 230.0, *WRITTEN)])


def test_what_the_member_takes_off_the_trade_stays_off(desk):
    night(desk, 6, record("b", "BUY", 10, 200.0, at(7)), holds=[("NVDA", 10, 200.0)])
    write(desk)
    night(desk, 4, record("r-s1", "SELL", 4, 220.0, at(5)), holds=[("NVDA", 6, 200.0)])
    first, = desk.shares()
    trades_service.update_trade("u1", first["id"], {"setup": None, "notes": "sold too early"}, SETTINGS)
    looks(desk, 4, "10:35", order("s2", "SELL", 1, 225.0, at(4)))
    night(desk, 3, record("r-s2", "SELL", 1, 225.0, at(4)), holds=[("NVDA", 5, 200.0)])
    assert [s[:4] for s in sold(desk)] == [(4, 220.0, None, "sold too early"), (1, 225.0, *WRITTEN[:2])]


def test_a_note_on_a_position_that_was_closed_a_minute_ago(desk, monkeypatch):
    """The edit window is open while all of it is sold at the broker. "Saved NVDA", the page said, and the note stood on a closed row that no page shows. Now
    nothing is saved, and the page says so. The voice does too, and puts a mistake into the notes of the day."""
    night(desk, 5, record("b", "BUY", 10, 200.0, at(6)), holds=[("NVDA", 10, 200.0)])
    ident, found = write(desk), position(desk)
    looks(desk, 4, "10:35", order("s", "SELL", 10, 220.0, at(4, "10:31")))
    assert positions_service.update_position("u1", ident, {"notes": "sold into the spike"}) is None
    monkeypatch.setattr(voice_write_tools, "_find_open_j2_position_by_symbol", lambda *_a: found)      # the look came just after that
    monkeypatch.setattr(voice_write_tools, "_today_iso", lambda: "2026-01-05")
    note = {"user_id": "u1", "symbol": "NVDA", "field": "notes", "value": "sold into the spike"}
    assert not voice_write_tools.confirm_update_position(note)["ok"]
    assert "position_id" not in voice_write_tools.confirm_log_mistake({"user_id": "u1", "symbol": "NVDA", "mistake_type": "sold too early"})
    assert "sold too early" in calendar.get_day_notes("u1", "2026-01-05")["midDayNotes"]
    assert sold(desk) == [(10, 220.0, *WRITTEN)] and positions_service.get_position("u1", ident)["notes"] == WRITTEN[1]


def test_what_was_moved_to_another_account_is_not_made_again(desk):
    """It is the member's own there. The rest of the order was filled within a minute, and the next look for new fills made all of it once more in
    the broker's account; so did the night's list. Once the member has closed it there, the broker's list says again what stands here."""
    other = accounts_service.create_account("u1", {"name": "Another", "color": "blue", "startingBalance": 1000})["id"]

    def there():
        return [(p["id"], p["shares"], p["setup"]) for p in positions_service.list_open_positions("u1", account_id=other)]
    night(desk, 4)
    looks(desk, 4, "10:35", order("b", "BUY", 10, 200.0, at(4)))
    ident = write(desk)
    accounts_service.move_all_to("u1", desk.account, other)
    looks(desk, 4, "10:40", order("b", "BUY", 10, 200.0, at(4)), order("b2", "BUY", 5, 203.0, at(4)))
    assert (held(desk), there()) == ([], [(ident, 10, "Flag")])
    night(desk, 3, record("r-b", "BUY", 10, 200.0, at(4)), record("r-b2", "BUY", 5, 203.0, at(4)), holds=[("NVDA", 15, 201.0)])
    assert (held(desk), there()) == ([], [(ident, 10, "Flag")])
    trades_service.close_position("u1", ident, {"exitPrice": 210.0, "exitDate": at(3, "15:00"), "shares": 10}, SETTINGS)
    night(desk, 2, holds=[("NVDA", 15, 201.0)])
    assert (held(desk), there()) == ([("NVDA", 15, 201.0)], [])


@pytest.mark.parametrize("seen", (True, False), ids=("seen that day", "at night"))
def test_what_is_bought_after_the_move_is_another_position(desk, seen):
    """The first one was sold at the broker, and the member has not closed it where it is now."""
    other = accounts_service.create_account("u1", {"name": "Another", "color": "blue", "startingBalance": 1000})["id"]
    night(desk, 8, record("b", "BUY", 10, 200.0, at(9)), holds=[("NVDA", 10, 200.0)])
    ident = write(desk)
    now(8, "12:00")
    accounts_service.move_all_to("u1", desk.account, other)
    night(desk, 6, record("s", "SELL", 10, 210.0, at(7)))
    if seen:
        looks(desk, 5, "10:35", order("n", "BUY", 7, 220.0, at(5)))
        assert held(desk) == [("NVDA", 7, 220.0)]
    for back in (4, 3):
        night(desk, back, *([record("r-n", "BUY", 7, 220.0, at(5))] if back == 4 else []), holds=[("NVDA", 7, 220.0)])
        assert held(desk) == [("NVDA", 7, 220.0)]
        assert [(p["id"], p["shares"], p["setup"]) for p in positions_service.list_open_positions("u1", account_id=other)] == [(ident, 10, "Flag")]


def test_written_on_the_day_of_the_purchase(desk):
    """The look shows it within minutes, and the member writes at once. The night's list made a row of its own of it, without a word."""
    night(desk, 3)
    looks(desk, 3, "10:35", order("b", "BUY", 10, 200.0, at(3)))
    ident = write(desk)
    night(desk, 2, record("r-b", "BUY", 10, 200.0, at(3)), holds=[("NVDA", 10, 200.0)])
    assert held(desk, "setup", "notes", "stopPrice") == [("NVDA", 10, 200.0, *WRITTEN)] and position(desk)["id"] == ident
    night(desk, 1, record("r-s", "SELL", 10, 220.0, at(2)))
    assert (held(desk), sold(desk)) == ([], [(10, 220.0, *WRITTEN)])


def test_a_list_that_leaves_it_out_once(desk):
    """Nothing was sold. The broker's list comes back empty, and is right again the next night."""
    night(desk, 4, record("b", "BUY", 10, 200.0, at(5)), holds=[("NVDA", 10, 200.0)])
    ident = write(desk)
    night(desk, 3)
    night(desk, 2, holds=[("NVDA", 10, 200.0)])
    assert held(desk, "setup", "notes", "stopPrice") == [("NVDA", 10, 200.0, *WRITTEN)] and position(desk)["id"] == ident


def test_a_list_leaves_it_out_and_it_was_traded_weeks_ago(desk):
    """A hundred from before the records, and a day trade in the same stock. Six weeks later the broker's list leaves the stock out once. It counted as gone
    since that day trade, and came back the next night without its plan."""
    night(desk, 55, holds=[("NVDA", 100, 150.0)])
    ident = write(desk, setup="Flag", notes="for years", stopPrice=120.0)
    trip = record("b", "BUY", 50, 200.0, at(46, "10:00")), record("s", "SELL", 50, 205.0, at(46, "11:00"))
    night(desk, 45, *trip, holds=[("NVDA", 100, 150.0)])
    night(desk, 6, holds=[("NVDA", 100, 150.0)])
    night(desk, 5)
    night(desk, 4, holds=[("NVDA", 100, 150.0)])
    assert held(desk, "setup", "notes", "stopPrice") == [("NVDA", 100, 150.0, "Flag", "for years", 120.0)] and position(desk)["id"] == ident


def test_the_list_knows_of_the_last_sale_first_and_a_part_was_sold_weeks_ago(desk):
    """The same with ten of which four were sold: the rest waited for no record any more, and the last trade came without a word."""
    night(desk, 55, record("b", "BUY", 10, 200.0, at(56)), holds=[("NVDA", 10, 200.0)])
    write(desk)
    night(desk, 45, record("s1", "SELL", 4, 220.0, at(46)), holds=[("NVDA", 6, 200.0)])
    night(desk, 6, holds=[("NVDA", 6, 200.0)])
    night(desk, 5)
    night(desk, 4, record("s2", "SELL", 6, 240.0, at(6, "16:30")))
    assert (held(desk), sold(desk)) == ([], [(4, 220.0, *WRITTEN), (6, 240.0, *WRITTEN)])


def test_the_list_knows_of_the_sale_before_the_records_do(desk):
    night(desk, 5, record("b", "BUY", 10, 200.0, at(6)), holds=[("NVDA", 10, 200.0)])
    write(desk)
    night(desk, 4)
    assert (held(desk), sold(desk)) == ([], [])
    night(desk, 2, record("r-s", "SELL", 10, 220.0, at(5)))
    assert (held(desk), sold(desk)) == ([], [(10, 220.0, *WRITTEN)])


@pytest.mark.parametrize("asked", (True, False), ids=("the look saw the purchase", "at a broker that is asked at night only"))
def test_sold_before_any_list_named_it(desk, asked):
    """Bought at 14:00 and sold the next day. The records of both are there that night, and a list that does not name the stock. It went on standing open for
    another two days, beside its own trade."""
    bought = record("b", "BUY", 10, 200.0, at(6, "14:00"))
    night(desk, 7)
    if asked:
        looks(desk, 6, "14:05", order("b", "BUY", 10, 200.0, at(6, "14:00")))
    else:
        night(desk, 5, bought, made=(6, "11:00"))
    write(desk)
    night(desk, 4, *([bought] if asked else []), record("s", "SELL", 10, 220.0, at(5, "11:40")))
    assert (held(desk), sold(desk)) == ([], [(10, 220.0, *WRITTEN)])


def test_the_next_purchase_is_another_position(desk):
    """Sold, and bought again an hour later: what was written on the first one is about the first one."""
    night(desk, 4, record("b", "BUY", 10, 200.0, at(5)), holds=[("NVDA", 10, 200.0)])
    write(desk)
    looks(desk, 3, "10:35", order("s", "SELL", 10, 220.0, at(3)))
    looks(desk, 3, "11:35", order("s", "SELL", 10, 220.0, at(3)), order("b2", "BUY", 5, 221.0, at(3, "11:30")))
    assert (held(desk, "setup"), sold(desk)) == ([("NVDA", 5, 221.0, None)], [(10, 220.0, *WRITTEN)])
    night(desk, 2, record("r-s", "SELL", 10, 220.0, at(3)), record("r-b2", "BUY", 5, 221.0, at(3, "11:30")), holds=[("NVDA", 5, 221.0)])
    assert (held(desk, "setup"), sold(desk)) == ([("NVDA", 5, 221.0, None)], [(10, 220.0, *WRITTEN)])
    night(desk, 1, record("r-s2", "SELL", 5, 230.0, at(2)))
    assert sold(desk) == [(10, 220.0, *WRITTEN), (5, 230.0, None, None, 221.0)]


@pytest.mark.parametrize("back", (45, 3), ids=("next month", "some days later"))
def test_moved_to_another_broker_and_bought_again_here(desk, back):
    """Ten with a plan leave the broker's list, and no record says how: they stay in the books for good. Then five are bought here. They had the plan and the
    stop of the ten."""
    night(desk, 51, record("b", "BUY", 10, 200.0, at(52)), holds=[("NVDA", 10, 200.0)])
    write(desk)
    night(desk, 49)
    night(desk, 49 - back, record("n", "BUY", 5, 232.0, at(50 - back)), holds=[("NVDA", 5, 232.0)])
    assert held(desk, "setup", "notes", "stopPrice") == [("NVDA", 5, 232.0, None, None, 232.0)]


def test_a_crumb_of_a_share_is_left_in_the_books(desk):
    """1.2346 and 2.3456 are bought, and all of it is sold: 3.5801, as the broker rounds it. What is bought the next week did not begin with the crumb that is
    left, and has nothing of the plan."""
    night(desk, 12, record("b", "BUY", 1.2346, 200.0, at(14)), record("b2", "BUY", 2.3456, 200.0, at(13)), holds=[("NVDA", 3.5801, 200.0)])
    write(desk)
    night(desk, 10, record("s", "SELL", 3.5801, 220.0, at(11)))
    night(desk, 3, record("n", "BUY", 5, 232.0, at(4)), holds=[("NVDA", 5, 232.0)])
    assert held(desk, "setup", "notes", "stopPrice") == [("NVDA", 5, 232.0, None, None, 232.0)]


def test_linked_again_while_it_is_held(desk):
    """Disconnected with the trades kept, and connected again."""
    night(desk, 4, record("b", "BUY", 10, 200.0, at(5)), holds=[("NVDA", 10, 200.0)])
    ident = write(desk)
    history = desk.links_again()
    night(desk, 3, *history, holds=[("NVDA", 10, 200.0)])
    assert held(desk, "setup", "notes", "stopPrice") == [("NVDA", 10, 200.0, *WRITTEN)] and position(desk)["id"] == ident


@pytest.mark.parametrize("seen", (True, False), ids=("the look sees the sale", "the record alone tells of it"))
def test_linked_again_and_sold_before_that(desk, seen):
    """Bought at 10:30, and only the look has seen it. It is sold at 14:00, and at 15:00 the member links the broker again, whose list has none of it. The row
    had the name of the link that was gone, nobody asked about it, and it stood open for good beside its own trade."""
    night(desk, 6)
    looks(desk, 5, "10:35", order("b", "BUY", 10, 200.0, at(5)))
    write(desk)
    now(5, "15:01")
    desk.links_again()
    desk.made = at(5, "15:00")
    desk.syncs(full=True)
    if seen:
        looks(desk, 5, "15:05", order("b", "BUY", 10, 200.0, at(5)), order("s", "SELL", 10, 220.0, at(5, "14:00")))
        assert held(desk) == []
    night(desk, 4, record("r-b", "BUY", 10, 200.0, at(5)), record("r-s", "SELL", 10, 220.0, at(5, "14:00")))
    assert (held(desk), sold(desk)) == ([], [(10, 220.0, *WRITTEN)])


def test_a_position_at_another_broker_stays_out_of_it(desk):
    """Both are linked, and the look saw the same stock at both. The version before could leave the row of the second in the account of the first. It goes back,
    and the night of the first says nothing about it."""
    night(desk, 6)
    second = Broker(snap_id="S2")
    run("UPDATE j2_accounts SET broker_balance_synced_at = ? WHERE id = ?", at(5, "02:30"), second.account)
    now(5, "10:35")
    desk.looks(order("b", "BUY", 10, 200.0, at(5)))
    second.looks(order("c", "BUY", 4, 201.0, at(5)))
    run("UPDATE j2_positions SET account_id = ? WHERE account_id = ?", desk.account, second.account)
    night(desk, 4, record("r-b", "BUY", 10, 200.0, at(5)), record("r-s", "SELL", 10, 220.0, at(5, "16:30")))
    assert (held(desk), [(p["shares"], p["provisional"]) for p in positions_service.list_open_positions("u1", account_id=second.account)]) == ([], [(4, True)])


def test_a_note_and_the_ticked_rules_lead_to_the_trade(desk):
    """Both name the position. When it was sold at the broker they named nothing any more."""
    night(desk, 4, record("b", "BUY", 10, 200.0, at(5)), holds=[("NVDA", 10, 200.0)])
    ident = position(desk)["id"]
    run("INSERT INTO j2_note_embeds (note_id, user_id, position, widget_id, symbol, trade_ref, trade_ref_type) VALUES ('n1', 'u1', 0, 'w1', 'NVDA', ?, 'position')", ident)
    run("INSERT INTO j2_trade_adherence (user_id, trade_ref, setup, checked_rule_ids, total_rules, adherence_pct, updated_at) VALUES ('u1', ?, 'Flag', '[\"r1\"]', 2, 50, ?)",
        trader_blocks.pre_entry_ref(ident), at(4))
    night(desk, 2, record("r-s", "SELL", 10, 220.0, at(3)))
    trade, = desk.shares()
    conn = auth_db.get_connection()
    try:
        found = note_trade_links.resolve_trade_ref(conn, "u1", ident, "position")
        assert (found["kind"], trade["position_id"]) == ("equity_trade", ident)
    finally:
        conn.close()


# ── how many ──────────────────────────────────────────────────────────────────

def test_a_stock_in_two_lines_of_the_list(desk):
    """Six held in cash, four on margin: ten. The second line took the place of the first."""
    night(desk, 4, record("b", "BUY", 10, 200.0, at(5)), holds=[("NVDA", 6, 200.0), ("NVDA", 4, 200.0)])
    assert held(desk) == [("NVDA", 10, 200.0)]
    night(desk, 3, holds=[("NVDA", 6, 200.0), ("AMD", 2, 90.0), ("NVDA", 4, 200.0), ("AMD", 2, 100.0)])
    assert held(desk) == [("AMD", 4, 95.0), ("NVDA", 10, 200.0)]


@pytest.mark.parametrize("units", (0.1234, 0.123412), ids=("four digits", "six digits"))
def test_a_part_of_a_share_that_the_list_does_not_know_yet(desk, units):
    """Bought for 25 dollars. An hour later the member opens the Journal, and that starts a sync: the broker's list is still the one of last night. With six
    digits behind the point, as Robinhood has them, the position was gone again, until a list named it."""
    night(desk, 5)
    looks(desk, 5, "10:35", order("b", "BUY", units, 200.0, at(5)))
    ident = write(desk)
    now(5, "11:30")
    desk.syncs()
    assert held(desk, "setup") == [("NVDA", 0.1234, 200.0, "Flag")] and position(desk)["id"] == ident


@pytest.mark.parametrize("how, units, left", (("SELL", 2, 3.2346), ("BUY", 1, 6.2346)), ids=("two are sold", "one is bought"))
def test_parts_of_a_share_and_a_trade_after_the_list_was_made(desk, how, units, left):
    """The look had the new number, and the night's list, made at noon, put the old one back."""
    night(desk, 7, record("b", "BUY", 5.234567, 200.0, at(8)), holds=[("NVDA", 5.234567, 200.0)])
    looks(desk, 6, "15:05", order("m", how, units, 210.0, at(6, "15:00")))
    seen = position(desk)["shares"]
    night(desk, 5, record("r-m", how, units, 210.0, at(6, "15:00")), holds=[("NVDA", 5.234567, 200.0)], made=(6, "12:00"))
    assert (seen, position(desk)["shares"]) == (left, left)


# ── a split ───────────────────────────────────────────────────────────────────

def split(units, when):
    """What the records say of it: so many shares came, or went."""
    return {**record("x", "BUY", units, 0.0, when), "type": "SPLIT"}


@pytest.mark.parametrize("late", (False, True), ids=("the record on time", "the record a night after the list"))
@pytest.mark.parametrize("many, price, stop, new, target", ((10, 200.0, 190.0, (20, 100.0, 95.0), 110.0), (100, 2.0, 1.8, (10, 20.0, 18.0), 24.0)),
                         ids=("two for one", "one for ten"))
def test_the_stop_follows_a_split(desk, many, price, stop, new, target, late):
    """The number and the price were the new ones, the stop was not, and the trade got a wrong R from it, or none. It is sold with twice the risk as gain."""
    night(desk, 9, record("b", "BUY", many, price, at(10)), holds=[("NVDA", many, price)])
    write(desk, setup="Flag", stopPrice=stop, raiseToBreakeven=True, breakevenStop=price)
    for back in (7, 6, 5):
        night(desk, back, *([split(new[0] - many, at(8))] if back == (6 if late else 7) else []), holds=[("NVDA", *new[:2])])
        assert held(desk, "setup", "stopPrice", "breakevenStop") == [("NVDA", *new[:2], "Flag", new[2], new[1])]
    night(desk, 3, record("s", "SELL", new[0], target, at(4)))
    assert [(t["entry_price"], t["original_stop"], t["r_multiple"]) for t in desk.shares()] == [(*new[1:], 2.0)]


@pytest.mark.parametrize("many, price, new, stop, then", (
    (10, 200.0, (20, 100.0), 95.0, 95.0), (10, 200.0, (20, 100.0), None, 100.0), (100, 200.0, (102, 196.08), 190.0, 186.2745), (1000, 200.0, (1003, 200.0), 190.0, 190.0),
    (1000, 200.0, (997, 200.0), 190.0, 190.0), (100, 200.0, (125, 160.0), 190.0, 152.0), (100, 200.0, (125, 160.0), 170.0, 136.0), (100, 200.0, (125, 160.0), 152.0, 152.0)),
    ids=("the member has put the new stop in", "there is no stop", "a dividend in shares", "three more", "three less", "five for four", "five for four, the stop is far away",
         "five for four, and the new stop is in"))
def test_what_the_stop_is_after_the_number_changed(desk, many, price, new, stop, then):
    """Of shares from before the records, which have nothing but the broker's list. A stop follows a split once, and nothing but that."""
    night(desk, 6, holds=[("NVDA", many, price)])
    if stop:
        write(desk, stopPrice=stop)
    for back in (5, 4):
        night(desk, back, holds=[("NVDA", *new)])
        assert held(desk, "stopPrice") == [("NVDA", *new, then)]


def test_the_record_of_a_split_comes_a_night_before_the_list(desk):
    """A hundred become ten. The look goes by the records, and shows ten at the old price until the list has the new number and the new price."""
    night(desk, 9, record("b", "BUY", 100, 2.0, at(10)), holds=[("NVDA", 100, 2.0)])
    write(desk, stopPrice=1.8)
    night(desk, 7, split(-90, at(8)), holds=[("NVDA", 100, 2.0)])
    looks(desk, 7, "10:35", order("a", "BUY", 5, 100.0, at(7), stock="AMD"))
    assert held(desk, "stopPrice")[1] == ("NVDA", 10, 2.0, 1.8)
    night(desk, 6, record("r-a", "BUY", 5, 100.0, at(7), stock="AMD"), holds=[("AMD", 5, 100.0), ("NVDA", 10, 20.0)])
    assert held(desk, "stopPrice")[1] == ("NVDA", 10, 20.0, 18.0)


def test_another_purchase_that_is_worth_the_same_is_no_split(desk):
    """Ten are sold and twenty bought at half the price, on a day of which the broker gives no time. What the member wrote stays where it is, the stop too."""
    night(desk, 5, record("b", "BUY", 10, 200.0, day(6)), holds=[("NVDA", 10, 200.0)])
    write(desk)
    night(desk, 3, record("s", "SELL", 10, 101.0, day(4)), record("b2", "BUY", 20, 100.0, day(4)), holds=[("NVDA", 20, 100.0)])
    assert held(desk, "setup", "notes", "stopPrice") == [("NVDA", 20, 100.0, *WRITTEN)]


# ── closed by hand ────────────────────────────────────────────────────────────

def test_closed_by_hand_and_bought_again(desk):
    """Its name was taken for good, and that stock never showed as open again."""
    night(desk, 9, record("b", "BUY", 10, 200.0, at(10)), holds=[("NVDA", 10, 200.0)])
    looks(desk, 8, "15:05")
    close_by_hand(desk, 8, 220.0)
    night(desk, 7, record("r-s", "SELL", 10, 220.0, at(8, "15:00")))
    assert held(desk) == []
    night(desk, 2, record("b2", "BUY", 4, 210.0, at(3)), holds=[("NVDA", 4, 210.0)])
    assert held(desk) == [("NVDA", 4, 210.0)]


def test_closed_by_hand_and_the_broker_goes_on_holding_it(desk):
    """The broker's list may not know the sale for some days. After that the member has closed it by mistake, or never sold it."""
    night(desk, 9, record("b", "BUY", 10, 200.0, at(10)), holds=[("NVDA", 10, 200.0)])
    looks(desk, 8, "15:05")
    close_by_hand(desk, 8, 220.0)
    stands = []
    for days_ago in (7, 6, 5, 4, 3, 2):
        night(desk, days_ago, holds=[("NVDA", 10, 200.0)])
        stands.append(held(desk))
    assert stands == [[]] * 4 + [[("NVDA", 10, 200.0)]] * 2


@pytest.mark.parametrize("today", (True, False), ids=("on the day of the purchase", "days later"))
def test_closed_by_mistake(desk, today):
    """The member took the wrong one, and the broker goes on holding it. After the days that a list may be late it is open again: it is the one that was closed,
    with what was written on it. (On the day of the purchase it has the time of the order. The broker's record says half a minute later.)"""
    night(desk, 9)
    looks(desk, 9, "10:35", order("b", "BUY", 10, 200.0, at(9)))
    booked = {**record("r-b", "BUY", 10, 200.0, at(9)), "trade_date": at(9).replace(":00Z", ":31Z")}
    if not today:
        night(desk, 8, booked, holds=[("NVDA", 10, 200.0)])
    ident = write(desk)
    close_by_hand(desk, 9 if today else 8, 205.0)
    stands = []
    for back in range(8 if today else 7, 1, -1):
        night(desk, back, *([booked] if today and back == 8 else []), holds=[("NVDA", 10, 200.0)])
        stands.append(held(desk, "id", "setup", "notes", "stopPrice"))
    assert stands == [[]] * 4 + [[("NVDA", 10, 200.0, ident, *WRITTEN)]] * (3 if today else 2)
    night(desk, 1, record("s", "SELL", 10, 220.0, at(2)))
    assert (held(desk), [t[:5] for t in sold(desk) if t[1] == 220.0]) == ([], [(10, 220.0, *WRITTEN)])


@pytest.mark.parametrize("average", (220.0, 210.0), ids=("the average of what is left", "the average of all that was bought"))
def test_closed_by_hand_and_the_broker_names_another_average(desk, average):
    """Ten at 200 and ten at 220, and ten of them are sold: what is left cost 220, first in, first out. Many brokers go on naming the average of all. The
    member closes the rest by hand, the broker's list does not know it yet, and the next morning it stood open again, without its words."""
    night(desk, 10, record("b1", "BUY", 10, 200.0, at(12)), record("b2", "BUY", 10, 220.0, at(11)), holds=[("NVDA", 20, 210.0)])
    night(desk, 8, record("s", "SELL", 10, 230.0, at(9)), holds=[("NVDA", 10, average)])
    assert held(desk) == [("NVDA", 10, 220.0)]
    now(8, "15:01")
    close_by_hand(desk, 8, 240.0)
    night(desk, 7, holds=[("NVDA", 10, average)], made=(8, "12:00"))
    assert held(desk) == []


def test_closed_by_hand_and_bought_again_before_the_records_come(desk):
    """Ten are sold and closed by hand, five are bought the next day. The broker's list knows both a night before the records do: the five are shown."""
    night(desk, 9, record("b", "BUY", 10, 200.0, at(10)), holds=[("NVDA", 10, 200.0)])
    now(8, "15:01")
    close_by_hand(desk, 8, 220.0)
    night(desk, 7, holds=[("NVDA", 10, 200.0)], made=(8, "12:00"))
    assert held(desk) == []
    for back in (6, 5):
        booked = [record("s", "SELL", 10, 220.0, at(8, "14:50")), record("b2", "BUY", 5, 232.0, at(7))] if back == 5 else []
        night(desk, back, *booked, holds=[("NVDA", 5, 232.0)])
        assert held(desk) == [("NVDA", 5, 232.0)]


@pytest.mark.parametrize("by_hand", (False, True), ids=("only at the broker", "also by hand in the Journal"))
def test_closed_by_hand_on_the_day_it_was_bought(desk, by_hand):
    """The look could not write the next purchase of the stock down, and gave up: the other stocks bought that day were missing too."""
    night(desk, 2)
    b1, s1 = order("b1", "BUY", 5, 200.0, at(2, "09:31")), order("s1", "SELL", 5, 203.0, at(2, "09:40"))
    b2, amd = order("b2", "BUY", 6, 201.0, at(2, "09:50")), order("a1", "BUY", 7, 100.0, at(2, "09:55"), stock="AMD")
    looks(desk, 2, "09:35", b1)
    assert held(desk) == [("NVDA", 5, 200.0)]
    if by_hand:
        close_by_hand(desk, 2, 203.0, "09:40")
    looks(desk, 2, "09:45", b1, s1)
    assert held(desk) == []
    looks(desk, 2, "09:55", b1, s1, b2)
    looks(desk, 2, "10:00", b1, s1, b2, amd)
    assert held(desk) == [("AMD", 7, 100.0), ("NVDA", 6, 201.0)]


def test_closed_by_hand_and_the_orders_do_not_name_the_sale_yet(desk):
    """Bought at 10:00, sold at 11:02 and closed by hand a minute later. The broker's orders name the sale from 11:20 on: until then it stood open again after
    every look. As many bought after that are another position, and shown."""
    night(desk, 4)
    b, a, s = order("b", "BUY", 10, 200.0, at(4, "10:00")), order("a", "BUY", 5, 100.0, at(4, "11:06"), stock="AMD"), order("s", "SELL", 10, 210.0, at(4, "11:02"))
    looks(desk, 4, "10:05", b)
    now(4, "11:03")
    close_by_hand(desk, 4, 210.0, "11:02")
    looks(desk, 4, "11:10", b, a)
    assert held(desk) == [("AMD", 5, 100.0)]
    looks(desk, 4, "11:20", b, a, s)
    assert held(desk) == [("AMD", 5, 100.0)]
    looks(desk, 4, "11:30", b, a, s, order("b2", "BUY", 10, 211.0, at(4, "11:25")))
    assert held(desk) == [("AMD", 5, 100.0), ("NVDA", 10, 211.0)]


# ── sold and bought again ─────────────────────────────────────────────────────

@pytest.mark.parametrize("asked", (True, False), ids=("between two looks", "at a broker that is asked at night only"))
def test_sold_and_bought_again_it_is_another_one(desk, asked):
    """All of it is sold, and two minutes later as many are bought again. The plan and the stop of the first stood on the second, and since what is
    written on a position goes to what is sold out of it, on every later trade in the stock."""
    night(desk, 4, record("b", "BUY", 10, 200.0, at(5)), holds=[("NVDA", 10, 200.0)])
    first = write(desk)
    if asked:
        looks(desk, 3, "10:35", order("s", "SELL", 10, 220.0, at(3, "10:31")), order("b2", "BUY", 10, 230.0, at(3, "10:33")))
        assert (held(desk, "setup", "notes"), sold(desk)) == ([("NVDA", 10, 230.0, None, None)], [(10, 220.0, *WRITTEN)])
    night(desk, 2, record("r-s", "SELL", 10, 220.0, at(3, "10:31")), record("r-b2", "BUY", 10, 230.0, at(3, "10:33")), holds=[("NVDA", 10, 230.0)])
    assert (held(desk, "setup", "notes"), sold(desk)) == ([("NVDA", 10, 230.0, None, None)], [(10, 220.0, *WRITTEN)])
    second = position(desk)
    assert second["id"] != first and is_placeholder_stop(second["stopPrice"], second["entryPrice"])
    positions_service.update_position("u1", second["id"], {"notes": "in again"})
    night(desk, 1, record("r-s2", "SELL", 10, 240.0, at(2)))
    assert [s[:4] for s in sold(desk)] == [(10, 220.0, *WRITTEN[:2]), (10, 240.0, None, "in again")]


def test_more_is_bought_after_a_part_was_sold(desk):
    """It was never gone, also when what was there first is sold in the end."""
    night(desk, 5, record("b", "BUY", 10, 200.0, at(6)), holds=[("NVDA", 10, 200.0)])
    first = write(desk)
    looks(desk, 4, "10:35", order("s", "SELL", 6, 220.0, at(4, "10:31")), order("b2", "BUY", 6, 230.0, at(4, "10:33")))
    night(desk, 3, record("r-s", "SELL", 6, 220.0, at(4, "10:31")), record("r-b2", "BUY", 6, 230.0, at(4, "10:33")), holds=[("NVDA", 10, 218.0)])
    looks(desk, 3, "10:35", order("s2", "SELL", 4, 225.0, at(3, "10:31")))
    night(desk, 2, record("r-s2", "SELL", 4, 225.0, at(3, "10:31")), holds=[("NVDA", 6, 230.0)])
    assert position(desk)["id"] == first and held(desk, "setup", "notes", "stopPrice") == [("NVDA", 6, 230.0, *WRITTEN)]
    assert sold(desk) == [(6, 220.0, *WRITTEN), (4, 225.0, *WRITTEN)]


def test_sold_and_bought_again_with_some_from_before_the_records(desk):
    """Ten that no record tells of. While they are there it is one holding, whatever comes and goes beside them. They are sold, and five are bought."""
    night(desk, 6, holds=[("NVDA", 10, 150.0)])
    first = write(desk, setup="Flag", notes=PLAN["notes"])
    night(desk, 5, record("b", "BUY", 5, 200.0, at(6)), holds=[("NVDA", 15, 166.67)])
    looks(desk, 5, "10:35", order("s", "SELL", 5, 220.0, at(5, "10:31")), order("b2", "BUY", 5, 230.0, at(5, "10:33")))
    night(desk, 4, record("r-s", "SELL", 5, 220.0, at(5, "10:31")), record("r-b2", "BUY", 5, 230.0, at(5, "10:33")), holds=[("NVDA", 15, 180.0)])
    assert position(desk)["id"] == first
    looks(desk, 4, "10:35", order("s2", "SELL", 15, 240.0, at(4, "10:31")), order("b3", "BUY", 5, 250.0, at(4, "10:33")))
    assert position(desk)["id"] != first and held(desk, "setup", "notes") == [("NVDA", 5, 250.0, None, None)]
    night(desk, 3, record("r-s2", "SELL", 15, 240.0, at(4, "10:31")), record("r-b3", "BUY", 5, 250.0, at(4, "10:33")), holds=[("NVDA", 5, 250.0)])
    assert held(desk, "setup", "notes") == [("NVDA", 5, 250.0, None, None)]
    assert [s[:4] for s in sold(desk)] == [(5, 220.0, *WRITTEN[:2]), (5, 240.0, *WRITTEN[:2])]


def test_the_one_from_before_the_records_ended_with_its_sale(desk):
    """Ten that no record tells of are sold, and ten bought four minutes later. Of the first sale there is no trade. The next one is of the second ten,
    and gets their note. (The first counted as closed when the look came by, after the purchase, and its words went along with the second.)"""
    night(desk, 5, holds=[("NVDA", 10, 150.0)])
    write(desk, notes="the old ones")
    looks(desk, 5, "10:40", order("s", "SELL", 10, 220.0, at(5, "10:31")), order("b", "BUY", 10, 221.0, at(5, "10:35")))
    write(desk, notes="in again")
    night(desk, 4, record("r-s", "SELL", 10, 220.0, at(5, "10:31")), record("r-b", "BUY", 10, 221.0, at(5, "10:35")), holds=[("NVDA", 10, 221.0)])
    looks(desk, 4, "10:35", order("s2", "SELL", 4, 230.0, at(4, "10:31")))
    night(desk, 3, record("r-s2", "SELL", 4, 230.0, at(4, "10:31")), holds=[("NVDA", 6, 221.0)])
    assert (held(desk, "notes"), [s[:4] for s in sold(desk)]) == ([("NVDA", 6, 221.0, "in again")], [(4, 230.0, None, "in again")])


@pytest.mark.parametrize("after", (0, 5), ids=("and nothing after that", "and five are bought after that"))
def test_three_more_come_and_go_before_anybody_looks(desk, after):
    """Ten that no record tells of are sold, then three are bought and sold. Of the first sale there is no trade, so what was written about the ten
    stood on the trade with the three."""
    night(desk, 5, holds=[("NVDA", 10, 150.0)])
    old = write(desk, notes="the old ones")
    done = [("s", "SELL", 10, 220.0, at(5, "10:31")), ("b", "BUY", 3, 221.0, at(5, "10:35")), ("s2", "SELL", 3, 222.0, at(5, "10:37"))]
    done += [("b2", "BUY", after, 223.0, at(5, "10:38"))] if after else []
    looks(desk, 5, "10:40", *(order(*d) for d in done))
    for days_ago in (4, 3):
        assert [s[:4] for s in sold(desk)] == [(3, 222.0, None, None)]
        assert held(desk, "notes") == ([("NVDA", after, 223.0, None)] if after else [])
        gone, = run("SELECT notes, closed_at FROM j2_positions WHERE id = ?", old)
        assert (gone["notes"], timeutil.instant(gone["closed_at"])) == ("the old ones", timeutil.instant(at(5, "10:31")))
        night(desk, days_ago, *(record("r-" + d[0], *d[1:]) for d in done if days_ago == 4), holds=[("NVDA", after, 223.0)] if after else [])


def test_more_is_sold_than_there_was_in_the_morning(desk):
    """Ten in the morning, more are bought while there are some, and three times some are sold. It was never gone: all of it is of that position."""
    night(desk, 5, record("b", "BUY", 10, 200.0, at(6)), holds=[("NVDA", 10, 200.0)])
    write(desk)
    looks(desk, 5, "10:40", order("b2", "BUY", 10, 205.0, at(5, "10:31")), order("s", "SELL", 10, 210.0, at(5, "10:33")), order("b3", "BUY", 5, 206.0, at(5, "10:34")),
          order("s2", "SELL", 10, 211.0, at(5, "10:35")), order("s3", "SELL", 3, 212.0, at(5, "10:36")))
    assert sold(desk) == [(10, 210.0, *WRITTEN), (10, 211.0, *WRITTEN), (3, 212.0, *WRITTEN)]
    assert [(units, setup, notes) for _stock, units, _price, setup, notes in held(desk, "setup", "notes")] == [(2, *WRITTEN[:2])]


@pytest.mark.parametrize("wrote", ("10:35", "10:45"), ids=("before the next purchase", "after it"))
def test_written_after_a_sale_that_nobody_has_seen(desk, wrote):
    """All ten are sold at 10:31, and three bought at 10:40. What is written at 10:35 cannot be about these. At 10:45 it can: then it is on both."""
    night(desk, 5, record("b", "BUY", 10, 200.0, at(6)), holds=[("NVDA", 10, 200.0)])
    now(5, wrote)
    first = write(desk)
    looks(desk, 5, "10:50", order("s", "SELL", 10, 210.0, at(5, "10:31")), order("b2", "BUY", 3, 212.0, at(5, "10:40")))
    assert sold(desk) == [(10, 210.0, *WRITTEN)]
    assert (position(desk)["id"] == first, held(desk, "setup", "notes")) == (
        (False, [("NVDA", 3, 212.0, None, None)]) if wrote == "10:35" else (True, [("NVDA", 3, 200.0, *WRITTEN[:2])]))


def test_the_record_of_the_purchase_is_some_seconds_later(desk):
    """Sold at 10:31 and bought again at 10:33, as the look says. The broker books them half a minute later, each of them. It is the same purchase."""
    night(desk, 4, record("b", "BUY", 10, 200.0, at(5)), holds=[("NVDA", 10, 200.0)])
    looks(desk, 3, "10:35", order("s", "SELL", 10, 220.0, at(3, "10:32")), order("b2", "BUY", 10, 230.0, at(3, "10:33")))
    second = write(desk, notes="in again")
    night(desk, 2, record("r-s", "SELL", 10, 220.0, at(3, "10:33")), record("r-b2", "BUY", 10, 230.0, at(3, "10:34")), holds=[("NVDA", 10, 230.0)])
    assert position(desk)["id"] == second and held(desk, "notes") == [("NVDA", 10, 230.0, "in again")]


def test_sold_and_bought_on_one_day_and_the_broker_gives_the_day_alone(desk):
    """Bought first and sold then, or the other way round: nobody knows, and what the member wrote stays where it is."""
    night(desk, 4, record("b", "BUY", 10, 200.0, day(5)), holds=[("NVDA", 10, 200.0)])
    first = write(desk)
    night(desk, 2, record("r-s", "SELL", 10, 220.0, day(3)), record("r-b2", "BUY", 10, 230.0, day(3)), holds=[("NVDA", 10, 230.0)])
    assert position(desk)["id"] == first and held(desk, "setup", "notes", "stopPrice") == [("NVDA", 10, 230.0, *WRITTEN)]
    night(desk, 1, record("r-s2", "SELL", 10, 240.0, day(2)))
    night(desk, 0, record("r-b3", "BUY", 10, 250.0, day(1)), holds=[("NVDA", 10, 250.0)])
    assert held(desk, "setup", "notes") == [("NVDA", 10, 250.0, None, None)]


def test_bought_and_sold_on_one_day_and_the_broker_gives_the_day_alone(desk):
    """Bought at 15:30, and the member writes the plan down. It is sold after hours, when no look comes any more, and the night's records have the day alone:
    nobody could say that it was bought before it was gone, and the trade came without the plan."""
    night(desk, 6)
    looks(desk, 5, "15:35", order("b", "BUY", 10, 200.0, at(5, "15:30")))
    write(desk)
    night(desk, 4, record("r-b", "BUY", 10, 200.0, day(5)), record("r-s", "SELL", 10, 220.0, day(5)))
    assert (held(desk), sold(desk)) == ([], [(10, 220.0, *WRITTEN)])


def test_sold_and_a_day_trade_after_it_and_the_broker_gives_the_day_alone(desk):
    """Ten with a plan are sold, and five more come and go on that day. The plan was about the ten."""
    night(desk, 5, record("b", "BUY", 10, 200.0, day(6)), holds=[("NVDA", 10, 200.0)])
    write(desk)
    for back in (3, 2, 1):
        night(desk, back, *[record("s1", "SELL", 10, 220.0, day(4)), record("b2", "BUY", 5, 221.0, day(4)), record("s2", "SELL", 5, 222.0, day(4))] if back == 3 else [])
        assert (held(desk), sold(desk)) == ([], [(10, 220.0, *WRITTEN), (5, 222.0, None, None, 221.0)])


@pytest.mark.parametrize("dated, late", ((day, 0), (day, 1), (at, 1)), ids=("booked a night later", "the list was ahead of both", "the same, with the time"))
def test_a_day_trade_after_the_sale_is_booked_when_the_position_is_gone(desk, dated, late):
    """Ten with a plan are sold, and five more come and go later that day. The position is closed when the trade with the five is told of, and what was
    sold of it was asked about as if none had been: so the plan and its stop went to the five as well, a night later."""
    first, then = [record("s1", "SELL", 10, 220.0, dated(4))], [record("b2", "BUY", 5, 221.0, dated(4)), record("s2", "SELL", 5, 222.0, dated(4))]
    if dated is at:
        first, then = [record("s1", "SELL", 10, 220.0, at(4, "10:31"))], [record("b2", "BUY", 5, 221.0, at(4, "11:00")), record("s2", "SELL", 5, 222.0, at(4, "12:00"))]
    night(desk, 5, record("b", "BUY", 10, 200.0, dated(6)), holds=[("NVDA", 10, 200.0)])
    write(desk)
    night(desk, 3, *[] if late else first)
    assert held(desk) == []
    for back in (2, 1, 0):
        night(desk, back, *(first if late else []) + then if back == 2 else [])
        assert sold(desk) == [(10, 220.0, *WRITTEN), (5, 222.0, None, None, 221.0)]


def test_one_sold_short_twice(desk):
    """The other way round it is the same: bought back, and sold short again."""
    night(desk, 4, record("a", "SELL", 10, 200.0, at(5)), holds=[("NVDA", -10, 200.0)])
    first = write(desk, setup="Fade", notes="over 205 it is wrong", stopPrice=205.0)
    looks(desk, 3, "10:35", order("s", "BUY", 10, 190.0, at(3, "10:31")), order("b2", "SELL", 10, 195.0, at(3, "10:33")))
    assert held(desk, "setup", "notes") == [("NVDA", -10, 195.0, None, None)] and position(desk)["id"] != first
    assert sold(desk) == [(10, 190.0, "Fade", "over 205 it is wrong", 205.0)]


# ── which stock, which side, whose account ────────────────────────────────────

def test_the_side_of_a_brokers_position_is_the_brokers(desk):
    """The member taps Short in the edit window by mistake, writes a note and saves. The note is saved, the side is not theirs to change."""
    night(desk, 5, record("b", "BUY", 10, 200.0, at(6)), holds=[("NVDA", 10, 200.0)])
    saved = positions_service.update_position("u1", position(desk)["id"], {"symbol": "AMD", "side": "Short", "notes": "out on Friday"})
    assert (saved["symbol"], saved["side"], saved["notes"]) == ("NVDA", "Long", "out on Friday")


@pytest.mark.parametrize("wrong", ("side = 'Short'", "symbol = 'NVDB'", "account_id = 'another'"), ids=("the side", "the stock", "the account"))
@pytest.mark.parametrize("today", (True, False), ids=("on the day of the purchase", "days later"))
def test_a_row_with_a_wrong_side_or_account_is_found_again(desk, today, wrong):
    """The version before let the member change the side, and left the row with the account to which its trades were moved. Its name was taken and nobody
    found it under that: every sync of that account failed, every look too, and what was bought from then on was never shown."""
    b, amd = ("b", "BUY", 10, 200.0, at(5)), ("a", "BUY", 5, 100.0, at(5, "10:50"))
    night(desk, 5)
    looks(desk, 5, "10:35", order(*b))
    if not today:
        night(desk, 4, record(*b), holds=[("NVDA", 10, 200.0)])
    ident = write(desk)
    run(f"UPDATE j2_positions SET {wrong} WHERE id = ?", ident)
    if today:
        looks(desk, 5, "10:55", order(*b), order(*amd, stock="AMD"))
        assert held(desk, "setup") == [("AMD", 5, 100.0, None), ("NVDA", 10, 200.0, "Flag")]
    night(desk, 3, record(*b), record(*amd, stock="AMD"), holds=[("AMD", 5, 100.0), ("NVDA", 10, 200.0)])
    assert held(desk, "setup", "notes", "stopPrice") == [("AMD", 5, 100.0, None, None, 100.0), ("NVDA", 10, 200.0, *WRITTEN)]
    assert ident in [p["id"] for p in positions_service.list_open_positions("u1", account_id=desk.account)]


def test_a_wrong_side_and_all_of_it_is_sold(desk):
    """The first thing that is heard of it is its sale. The trade is a long one, and gets what was written on the position."""
    night(desk, 5, record("b", "BUY", 10, 200.0, at(6)), holds=[("NVDA", 10, 200.0)])
    run("UPDATE j2_positions SET side = 'Short' WHERE id = ?", write(desk))
    night(desk, 3, record("s", "SELL", 10, 220.0, at(4)))
    assert (held(desk), sold(desk)) == ([], [(10, 220.0, *WRITTEN)])


def test_a_wrong_side_and_a_second_row_of_the_look(desk):
    """Sold and bought again, and the look of the version before could not find the first one, whose side was wrong: both stood open. The old one goes, the
    new one stays, and the next stock is shown."""
    night(desk, 5, record("b", "BUY", 10, 200.0, at(6)), holds=[("NVDA", 10, 200.0)])
    first, orders = write(desk), [order("s", "SELL", 10, 220.0, at(4, "10:31")), order("b2", "BUY", 5, 221.0, at(4, "10:33"))]
    looks(desk, 4, "10:35", *orders)
    run("UPDATE j2_positions SET side = 'Short', closed_at = NULL, updated_at = ?, external_id = ? WHERE id = ?",
        at(5, "02:30"), open_positions.name(desk.ba["id"], "NVDA", "Long"), first)
    looks(desk, 4, "10:45", *orders, order("a", "BUY", 7, 100.0, at(4, "10:41"), stock="AMD"))
    assert held(desk, "setup") == [("AMD", 7, 100.0, None), ("NVDA", 5, 221.0, None)]
