"""What was bought and sold in the session shown (broker/session_fills.py), and the options that ended in it (option_marks.py): the parts of "Today"
that no row of the open book can tell. Until 2027-01-02 shares bought beside older ones counted from the close before, and what was sold that day
was missing from the account's own "Today" until the next morning.

The truth every case is held to, of one stock in one account:

    today = what is held now at its price now - what was held at the close before at that close + the money of the session's fills
"""
from __future__ import annotations

import random
from datetime import datetime

import pytest

from api.services import auth_db
from api.services.journal_two.broker import activities_store, option_marks, option_reconstruct, session_fills
from tests.test_broker_hand_over import broker, empty_file, record, run  # noqa: F401 -- two are fixtures

NY = option_marks._ET
TUE, WED, THU, FRI, SAT, MON = ("2026-08-18", "2026-08-19", "2026-08-20", "2026-08-21", "2026-08-22", "2026-08-24")


def at(day, clock="10:30"):
    """A time in New York, as a broker writes it."""
    return datetime.fromisoformat(f"{day}T{clock}:00").replace(tzinfo=NY).astimezone(option_marks.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def secs(day, clock="10:30"):
    return int(datetime.fromisoformat(f"{day}T{clock}:00").replace(tzinfo=NY).timestamp())


@pytest.fixture(autouse=True)
def wednesday(monkeypatch):
    """It is Wednesday, 15:00 in New York. Returns the hand that moves the clock."""
    def stand(day, clock="15:00"):
        monkeypatch.setattr(option_marks, "_now_et", lambda: datetime.fromisoformat(f"{day}T{clock}:00").replace(tzinfo=NY))
    stand(WED)
    option_marks._reset_cache_for_tests()
    for question in ("get_option_snapshot", "get_daily_agg"):
        monkeypatch.setattr(option_marks.massive, question, lambda *a, **k: None)
    monkeypatch.setattr(option_marks, "_quotes_until", lambda *a: [])
    return stand


# ── which session a fill belongs to ───────────────────────────────────────────

@pytest.mark.parametrize("stamp, day", [
    (at(WED, "04:05"), WED), (at(WED, "10:30"), WED), (at(WED, "19:59"), WED),
    (at(WED, "20:05"), THU), (at(WED, "23:30"), THU), (at(THU, "02:00"), THU),        # the night trades for the day after it
    (at(FRI, "21:00"), MON), (at(SAT, "12:00"), MON), ("2026-09-06T22:00:00-04:00", "2026-09-08"),      # over the weekend, and over Labor Day
    (f"{WED}T00:00:00Z", WED), (WED, WED), (f"{WED}T00:00:00-04:00", WED),            # the day alone
    (f"{SAT}T00:00:00Z", FRI), ("2026-09-07T00:00:00Z", "2026-09-04"),                # booked on a day without a session
    ("", None), (None, None), ("soon", None)])
def test_the_session_of_a_fill(stamp, day):
    its = session_fills.session_of(stamp)
    assert (its and its.isoformat()) == day


# ── the pieces ────────────────────────────────────────────────────────────────

def fill(units, price, when, fee=0.0, symbol="NVDA"):
    return {"symbol": symbol, "units": float(units), "price": price, "fee": fee, "date": when, "stored": when}


def today(held, pieces, price, before):
    """What the page makes of them: each piece from where it began to where it ended, or to now."""
    opened, closed = pieces
    way = 1 if held > 0 else -1
    rest = held - way * sum(p["shares"] for p in opened)
    return (rest * (price - before) + sum(way * p["shares"] * (price - p["price"]) for p in opened)
            + sum((1 if p["side"] == "Long" else -1) * p["shares"] * (p["to"] - (before if p["from"] is None else p["from"])) for p in closed))


@pytest.mark.parametrize("seed", range(60))
def test_whatever_was_bought_and_sold_the_pieces_add_up_to_the_truth(seed):
    """Long, short, turned around, sold out and bought again, at random."""
    dice = random.Random(seed)
    old, fee = dice.choice((0, 100, -100, 37)), dice.choice((0.0, 0.01, 0.25))
    fills = [fill(dice.choice((-1, 1)) * dice.randint(1, 120), round(dice.uniform(90, 110), 2), at(WED, f"{10 + i // 6}:{i % 6}5"), fee)
             for i in range(dice.randint(1, 14))]
    held, price, before = old + sum(f["units"] for f in fills), round(dice.uniform(90, 110), 2), 100.0
    opened, closed = session_fills.pieces(held, fills)
    truth = held * price - old * before - sum(f["units"] * f["price"] + abs(f["units"]) * fee for f in fills)
    assert today(held, (opened, closed), price, before) == pytest.approx(truth + fee * sum(p["shares"] for p in opened), abs=1e-4)      # of what is
    assert sum(p["shares"] for p in opened) <= abs(held) + 1e-6      # held still, the fee is not in its price: a row's "Today" is its profit then
    assert all(p["at"] and p["day"] == WED for p in opened + closed)


def test_the_oldest_shares_go_first():
    opened, closed = session_fills.pieces(120, [fill(50, 10.0, at(WED, "10:00")), fill(-30, 11.0, at(WED, "11:00"), fee=0.1)])
    assert opened == [{"shares": 50, "price": 10.0, "at": secs(WED, "10:00"), "day": WED}]
    assert closed == [{"symbol": "NVDA", "side": "Long", "shares": 30, "from": None, "fromAt": None, "fromDay": None, "to": 10.9, "at": secs(WED, "11:00"),
                       "day": WED}]


def test_bought_and_sold_in_one_session_it_counts_from_its_own_price():
    opened, closed = session_fills.pieces(0, [fill(20, 10.0, at(WED, "10:00"), fee=0.05), fill(-20, 11.0, at(WED, "11:00"), fee=0.05)])
    assert not opened
    assert [(p["from"], p["to"], p["fromAt"], p["fromDay"]) for p in closed] == [(10.05, 10.95, secs(WED, "10:00"), WED)]


def test_sold_out_and_turned_around():
    opened, closed = session_fills.pieces(-50, [fill(-150, 11.0, at(WED, "11:00"), fee=0.02)])
    assert [(p["shares"], p["price"]) for p in opened] == [(50, 11.0)]      # short now
    assert [(p["side"], p["shares"], p["from"], p["to"]) for p in closed] == [("Long", 100, None, 10.98)]


def test_a_short_one_is_bought_back():
    _opened, closed = session_fills.pieces(0, [fill(40, 9.0, at(WED, "11:00"), fee=0.02)])
    assert [(p["side"], p["shares"], p["from"], p["to"]) for p in closed] == [("Short", 40, None, 9.02)]


def test_without_a_clock_nobody_says_when():
    opened, _closed = session_fills.pieces(10, [fill(10, 9.0, f"{WED}T00:00:00Z")])
    assert (opened[0]["at"], opened[0]["day"]) == (None, WED)


# ── out of the broker's records ───────────────────────────────────────────────

def hold(broker, symbol, shares, *, side="Long", price=100.0, estimated=0, updated=f"{TUE}T07:00:00+00:00"):
    run("INSERT INTO j2_positions (id, user_id, symbol, side, entry_date, shares, original_shares, entry_price, stop_price, breakeven_stop, raise_to_breakeven, "
        "context_at_entry, created_at, updated_at, account_id, source, external_id, entry_estimated) "
        "VALUES (?, 'u1', ?, ?, '2026-08-03T14:00:00+00:00', ?, ?, ?, ?, NULL, 0, '{}', ?, ?, ?, 'broker', ?, ?)",
        f"row-{symbol}-{side}", symbol, side, shares, shares, price, price, updated, updated, broker.account, f"bkpos:{symbol}:{side}", estimated)
    return f"row-{symbol}-{side}"


def books(broker, *records, stored=None):
    activities_store.store_activities("u1", broker.ba["id"], list(records))
    if stored:
        run("UPDATE j2_broker_activities SET created_at = ?", stored)


def of(broker):
    conn = auth_db.get_connection()
    try:
        return session_fills.of_accounts(conn, "u1")[broker.account]
    finally:
        conn.close()


def test_bought_beside_older_ones_and_some_of_them_sold(broker):  # noqa: F811
    row = hold(broker, "NVDA", 120.0)
    books(broker, record("r0", "BUY", 100, 90.0, at(TUE)), record("r1", "BUY", 50, 101.0, at(WED, "10:00")), record("r2", "SELL", 30, 103.0, at(WED, "11:00"), fee=3),
          record("r3", "BUY", 5, 7.0, at(WED, "12:00"), stock="SNAP"))
    its = of(broker)
    assert {k: [(p["shares"], p["price"], p["day"]) for p in v] for k, v in its["opened"].items()} == {row: [(50, 101.0, WED)]}
    assert [(p["symbol"], p["shares"], p["from"], p["to"]) for p in its["closed"]] == [("NVDA", 30, None, 102.9)]      # SNAP has no row yet, and is no short


def test_what_was_filled_in_the_evening_before_is_of_today(broker):  # noqa: F811
    row = hold(broker, "NVDA", 150.0)
    books(broker, record("r1", "BUY", 20, 99.0, at(TUE, "19:30")), record("r2", "BUY", 30, 99.5, at(TUE, "21:30")))
    assert [(p["shares"], p["price"], p["day"]) for p in of(broker)["opened"][row]] == [(30, 99.5, WED)]


def test_what_is_filled_after_eight_in_the_evening_is_there_with_its_own_day(broker, wednesday):  # noqa: F811
    """The pages turn to the next session at 4:00 by themselves, and need no other answer for it."""
    wednesday(WED, "22:00")
    row = hold(broker, "NVDA", 150.0)
    books(broker, record("r1", "BUY", 20, 99.0, at(WED, "15:30")), record("r2", "BUY", 30, 99.5, at(WED, "21:30")))
    assert [(p["shares"], p["day"]) for p in of(broker)["opened"][row]] == [(20, WED), (30, THU)]


def test_all_weekend_it_is_what_was_done_on_friday(broker, wednesday):  # noqa: F811
    wednesday("2026-08-23", "12:00")
    books(broker, record("r0", "BUY", 30, 90.0, at(THU)), record("r1", "SELL", 30, 99.0, at(FRI, "15:30")))
    assert [(p["shares"], p["day"]) for p in of(broker)["closed"]] == [(30, FRI)]
    wednesday(MON, "04:01")
    assert of(broker) == {"opened": {}, "closed": []}


def test_the_day_alone_buys_come_first(broker):  # noqa: F811
    """Schwab's records name no hour. Bought and sold that day it is a day trade, and no short one."""
    books(broker, record("r1", "SELL", 30, 103.0, f"{WED}T00:00:00Z"), record("r2", "BUY", 30, 101.0, f"{WED}T00:00:00Z"))
    assert [(p["side"], p["from"], p["to"], p["at"]) for p in of(broker)["closed"]] == [("Long", 101.0, 103.0, None)]


def test_a_dividend_put_into_more_shares_is_a_purchase(broker):  # noqa: F811
    row = hold(broker, "NVDA", 101.0)
    books(broker, record("r1", "BUY", 1, 99.0, f"{WED}T00:00:00Z") | {"type": "REI"})
    assert [(p["shares"], p["price"]) for p in of(broker)["opened"][row]] == [(1, 99.0)]


@pytest.mark.parametrize("trade, sides", [(False, []), (True, ["Short"])])
def test_bought_without_a_row_is_a_short_one_only_where_there_was_one(broker, trade, sides):  # noqa: F811
    """Between the record and the row there are seconds, and a holding can be missing from the broker's list."""
    books(broker, record("r1", "BUY", 30, 99.0, at(WED, "10:00")))
    if trade:
        run("INSERT INTO j2_trades (id, user_id, account_id, position_id, symbol, side, shares, entry_price, entry_date, exit_price, exit_date, original_stop, pnl_dollar, "
            "pnl_percent, hold_days, result, context_at_entry, created_at, source, external_id) VALUES ('t1', 'u1', ?, 'p1', 'NVDA', 'Short', 30, 105, ?, 99, ?, 105, 180, "
            "0.05, 1, 'Win', '{}', ?, 'broker', 'bk1')", broker.account, at(TUE), at(WED, "10:00"), at(WED))
    assert [p["side"] for p in of(broker)["closed"]] == sides


def test_held_long_and_short_at_once_nobody_can_say_which(broker):  # noqa: F811
    hold(broker, "NVDA", 100.0), hold(broker, "NVDA", 40.0, side="Short")
    books(broker, record("r1", "BUY", 30, 99.0, at(WED, "10:00")))
    assert of(broker) == {"opened": {}, "closed": []}


@pytest.mark.parametrize("listed, updated, opened, closed", [
    (at(WED, "03:40"), at(WED, "03:40"), [], []),                          # the list of holdings is older than the fills: the row has neither
    (at(WED, "12:00"), at(WED, "12:00"), [50], [30]),                      # and newer: it has both
    (at(WED, "03:40"), at(WED, "11:10"), [50], [30])])                     # or the look for new fills has brought it up to date
def test_a_row_that_follows_the_brokers_list_knows_of_a_fill_when_that_does(broker, listed, updated, opened, closed):  # noqa: F811
    """Its first purchase is in no record, so nothing but that list says how many there are."""
    row = hold(broker, "NVDA", 120.0, estimated=1, updated=updated)
    run("UPDATE j2_accounts SET broker_balance_synced_at = ? WHERE id = ?", listed, broker.account)
    books(broker, record("r1", "BUY", 50, 101.0, at(WED, "10:00")), record("r2", "SELL", 30, 103.0, at(WED, "11:00")), stored=at(WED, "11:05"))
    its = of(broker)
    assert [p["shares"] for p in its["opened"].get(row, [])] == opened and [p["shares"] for p in its["closed"]] == closed


def test_bought_and_sold_again_moves_no_row(broker):  # noqa: F811
    """A day trade beside shares whose purchase nobody knows: the row stays as it is, and the day trade counts."""
    hold(broker, "NVDA", 100.0, estimated=1, updated=at(WED, "03:40"))
    run("UPDATE j2_accounts SET broker_balance_synced_at = ? WHERE id = ?", at(WED, "03:40"), broker.account)
    books(broker, record("r1", "BUY", 50, 101.0, at(WED, "10:00")), record("r2", "SELL", 50, 103.0, at(WED, "11:00")), stored=at(WED, "11:05"))
    its, price, before = of(broker), 104.0, 100.0
    assert today(100, (next(iter(its["opened"].values())), its["closed"]), price, before) == pytest.approx(100 * 4 + 50 * 2)


def test_the_pages_get_it_with_their_accounts_and_holdings(broker):  # noqa: F811
    from api.routers import journal_two as router
    row = hold(broker, "NVDA", 120.0)
    hold(broker, "AMD", 10.0)
    run("UPDATE j2_accounts SET balance_source = 'broker' WHERE id = ?", broker.account)
    books(broker, record("r1", "BUY", 50, 101.0, at(WED, "10:00")), record("r2", "SELL", 30, 103.0, at(WED, "11:00")))
    its = {p["id"]: p.get("openedInSession") for p in router.list_positions(account_id=None, user={"id": "u1"})["positions"]}
    assert its == {row: [{"shares": 50, "price": 101.0, "at": secs(WED, "10:00"), "day": WED}], "row-AMD-Long": None}
    for a in router.list_accounts(user={"id": "u1"})["accounts"]:
        if a["id"] == broker.account:
            assert [(p["shares"], p["to"]) for p in a["closedInSession"]] == [(30, 103.0)] and a["optionsClosedInSession"] == 0
        else:
            assert "closedInSession" not in a      # kept by hand: nothing is known of it here


# ── options that ended ────────────────────────────────────────────────────────

def option(broker, ext, *, bought=3.0, entered=at(TUE), sold=5.0, ended=at(WED, "11:00"), qty=2, side="buy", status="closed", fee=0.0, strike=200.0):
    conn = auth_db.get_connection()
    try:
        kind = option_reconstruct._strategy_type(side, "call")
        option_reconstruct._insert_strategy(conn, "u1", broker.account, {
            "underlying": "NVDA", "strike": strike, "expiration": "2026-09-18", "contractType": "call", "side": side, "strategy_type": kind,
            "direction": option_reconstruct._direction(kind), "qty": qty, "entry_price": bought, "entry_date": entered, "entry_fee": fee, "exit_price": sold,
            "exit_fee": fee, "closed_at": ended, "status": status}, ext)
        conn.commit()
        return conn.execute("SELECT id FROM j2_option_strategies WHERE external_id = ?", (ext,)).fetchone()["id"]
    finally:
        conn.close()


def closes(monkeypatch, **by_day):
    """What the contracts last traded at on those days."""
    bars = [{"t": int(datetime.fromisoformat(f"{day}T00:00:00+00:00").timestamp() * 1000), "c": c} for day, c in ((TUE, by_day.get("tue")), ("2026-08-17", by_day.get("mon"))) if c]
    monkeypatch.setattr(option_marks.massive, "get_daily_agg", lambda *a, **k: sorted(bars, key=lambda b: b["t"]))


def ended(account=None):
    return {k: (m["made"], m["openedAt"]) for k, m in option_marks.get_option_marks("u1", account).items() if m.get("ended")}


@pytest.mark.parametrize("how, made", [
    ({}, 2 * 100 * (5 - 4)), ({"fee": 1.3}, 200 - 1.3),                                       # sold: from the close before, less the fee of the sale
    ({"sold": 0.0, "status": "expired", "ended": f"{WED}T00:00:00Z"}, -800),                  # run out, or exercised: nothing is left of it
    ({"side": "sell"}, -200), ({"side": "sell", "sold": 0.0, "status": "assigned"}, 800)])    # sold first: what it costs to buy it back
def test_an_option_held_before_counts_from_the_close_before(broker, monkeypatch, how, made):  # noqa: F811
    closes(monkeypatch, tue=4.0)
    assert ended() == {option(broker, "bkopt:1", entered=at("2026-08-10"), **how): (pytest.approx(made), None)}


def test_bought_in_the_session_too_it_counts_whole(broker, monkeypatch):  # noqa: F811
    closes(monkeypatch, tue=4.0)
    assert ended() == {option(broker, "bkopt:1", entered=at(WED, "10:00"), fee=1.0): (pytest.approx(400 - 2), secs(WED, "10:00"))}


@pytest.mark.parametrize("entered, made", [(at(TUE), [400.0]), (at("2026-08-10"), [])])
def test_without_a_close_before(broker, entered, made):  # noqa: F811
    """Held for that one night its two days cannot be told apart, and the whole counts; of one held longer, nothing is said."""
    option(broker, "bkopt:1", entered=entered)
    assert [m for m, _at in ended().values()] == made


def test_first_seen_in_the_brokers_list_nobody_knows_when_it_was_bought(broker, monkeypatch):  # noqa: F811
    its = option(broker, "bkoptpos:1", entered=at(WED, "03:40"))
    assert ended() == {}
    option_marks._reset_cache_for_tests()
    closes(monkeypatch, tue=4.0)
    assert ended() == {its: (200.0, None)}


def test_only_of_the_session_shown_and_of_the_account_asked_for(broker, monkeypatch, wednesday):  # noqa: F811
    closes(monkeypatch, tue=4.0)
    option(broker, "bkopt:0", ended=at(TUE, "15:00"))
    its = option(broker, "bkopt:1", strike=210.0)
    assert [*ended()] == [*ended(broker.account)] == [its] and ended("another") == {}
    wednesday(THU, "04:01")
    assert ended() == {}


def test_an_option_and_the_shares_it_became_add_up(broker, monkeypatch):  # noqa: F811
    """One call, worth 9.00 at the close before, exercised at 200: 100 shares at the strike, and the stock stands at 212. Before: $900. Now: $1,200."""
    closes(monkeypatch, tue=9.0)
    option(broker, "bkopt:1", entered=at("2026-08-10"), qty=1, sold=0.0, status="closed", ended=f"{WED}T00:00:00Z")
    row = hold(broker, "NVDA", 100.0, price=200.0)
    books(broker, record("r1", "BUY", 100, 200.0, f"{WED}T00:00:00Z"))
    assert sum(m for m, _at in ended().values()) + today(100, (of(broker)["opened"][row], of(broker)["closed"]), 212.0, 209.0) == pytest.approx(300)


def test_how_many_options_ended_stands_on_the_account(broker):  # noqa: F811
    run("UPDATE j2_accounts SET balance_source = 'broker' WHERE id = ?", broker.account)
    option(broker, "bkopt:1", entered=at(WED, "10:00"))
    its = session_fills.annotate_accounts("u1", [{"id": broker.account, "balanceSource": "broker"}, {"id": "mine", "balanceSource": "manual"}])
    assert [a.get("optionsClosedInSession") for a in its] == [1, None]
