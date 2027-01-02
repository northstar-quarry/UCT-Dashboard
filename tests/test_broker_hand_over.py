"""The broker's final record takes the place of the day's fill, and the trade stays the one the member wrote on.

The look for new fills (recent_orders) and the sync run here as they do on the site: orders in, records in, trades out. The clock is the
real one, so a day is "so many days ago", New York time. Every case here was wrong until 2026-12-30: a trade was gone or stood there twice,
or its setup, notes, screenshots and plan were."""
from __future__ import annotations

import asyncio
import json
import shutil
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest
from cryptography.fernet import Fernet

from api.services import auth_db
from api.services.journal_two import accounts, excursion_jobs, excursions_store, note_trade_links, public_profile, timeutil, trade_attachments, trade_refs, trader_blocks
from api.services.journal_two import options as options_service
from api.services.journal_two import trades as trades_service
from api.services.journal_two.broker import (activities_store, connections, dedup, fill_match, hand_over, live_sentinel, mirror_check, option_marks,
                                             option_reconstruct, recent_orders, service, sync)
from api.services.journal_two.broker import snaptrade_client as snap
from api.services.journal_two.db import ensure_schema

NY = ZoneInfo("America/New_York")
TODAY = datetime.now(NY).date()


def on(days_ago: int) -> str:
    return (TODAY - timedelta(days=days_ago)).isoformat()


def at(days_ago: int, clock: str = "10:30") -> str:
    """That time in New York, as a broker writes it. Not 20:00 (nor 19:00) to the minute: in summer (in winter) that is midnight in UTC, which says
    that the broker gives the day alone."""
    return datetime.fromisoformat(f"{on(days_ago)}T{clock}:00").replace(tzinfo=NY).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def day(days_ago: int) -> str:
    """The day alone, as Schwab writes it."""
    return f"{on(days_ago)}T00:00:00Z"


CALL = {"underlying_symbol": {"symbol": "NVDA"}, "strike_price": 200.0, "expiration_date": on(-40), "option_type": "CALL"}
LAST_DAY = {**CALL, "expiration_date": on(5)}
HOW = {"BUY": ("BUY", None), "SELL": ("SELL", None), "OPEN": ("BUY", "BUY_TO_OPEN"), "CLOSE": ("SELL", "SELL_TO_CLOSE")}


def order(ident, how, units, price, when, contract=CALL, stock="NVDA"):
    """What the look for new fills reads."""
    way, option = HOW[how]
    what = {"option_symbol": contract} if option else {"universal_symbol": {"raw_symbol": stock}}
    return {"brokerage_order_id": ident, "status": "EXECUTED", "action": option or way, "filled_quantity": units, "execution_price": price,
            "time_executed": when, **what}


def record(ident, how, units, price, when, contract=CALL, stock="NVDA", **more):
    """What the sync reads."""
    way, option = HOW[how]
    what = {"option_symbol": contract, "option_type": option} if option else {}
    return {"id": ident, "type": way, "units": units, "price": price, "fee": 0, "currency": "USD", "symbol": {"symbol": stock}, "trade_date": when,
            **what, **more}


class _Say:
    def __init__(self, body):
        self.body = body


class _Group:
    def __init__(self, **m):
        self.__dict__.update(m)


class _NoThrottle:
    async def acquire(self, n=1):
        return None


class Broker:
    """One member's account at a broker, and the journal behind it."""

    def __init__(self, user="u1", snap_id="S1", number="1"):
        self.user, self.snap_id, self.number, self.history = user, snap_id, number, []
        self.cash, self.meanwhile = [], {}      # what happens while the broker answers a question of the sync
        connections.save_broker_user(user, f"snap-{user}", "secret")
        self.link()

    def link(self):
        self.ba = connections.map_snaptrade_account(self.user, {"id": self.snap_id, "name": "Schwab", "number": self.number,
                                                                 "institution_name": "Schwab"})
        self.account = self.ba["j2AccountId"]

    def looks(self, *orders):
        """The look for new fills, every five minutes."""
        return recent_orders._apply_orders(self.user, self.ba, list(orders))

    def syncs(self, *more, full=False):
        """The sync of the night: what the broker has booked in the last days. `full`: all of it, as in the first hours of a new link."""
        self.history += more

        def activities(**kw):
            since = kw["start_date"].isoformat() if kw.get("start_date") else ""
            rows = [a for a in self.history if a["trade_date"] >= since][kw.get("offset", 0):]
            return _Say({"data": rows, "pagination": {"offset": kw.get("offset", 0), "limit": 1000, "total": len(rows)}})

        def told(question, answer):
            def tell(**kw):
                self.meanwhile.pop(question, lambda: None)()
                return answer(**kw)
            return tell
        snap.configure(_Group(account_information=_Group(
            get_account_activities=told("activities", activities), get_user_account_positions=told("positions", lambda **kw: _Say([])),
            get_user_account_balance=lambda **kw: _Say(self.cash), list_user_accounts=told("accounts", lambda **kw: _Say([]))),
            authentication=_Group(delete_snap_trade_user=lambda **_kw: _Say({}))))
        return asyncio.run(sync.sync_account(self.user, self.ba["id"], full=full))

    def disconnects(self, **kw):
        snap.configure(_Group(authentication=_Group(delete_snap_trade_user=lambda **_kw: _Say({}))))
        return asyncio.run(service.disconnect(self.user, **kw))

    def links_again(self, snap_id=None):
        """Disconnected with the trades kept, and connected again: every trade gets another name. Returns what the broker has sent so far.
        `snap_id`: the id the account has at SnapTrade now."""
        history, self.history, self.snap_id = self.history, [], snap_id or self.snap_id
        self.disconnects()
        connections.save_broker_user(self.user, f"snap-{self.user}-again", "secret")
        self.link()
        return history

    def _rows(self, sql):
        conn = auth_db.get_connection()
        try:
            return [dict(r) for r in conn.execute(sql, (self.user, self.account))]
        finally:
            conn.close()

    def shares(self):
        return self._rows("SELECT * FROM j2_trades WHERE user_id = ? AND account_id = ? ORDER BY exit_date, entry_date, shares DESC")

    def options(self):
        return self._rows("SELECT s.*, l.qty, l.strike, l.entry_price, l.exit_price FROM j2_option_strategies s JOIN j2_option_legs l ON l.strategy_id = s.id "
                          "WHERE s.user_id = ? AND s.account_id = ? ORDER BY s.entry_date, s.closed_at IS NULL, s.closed_at, l.qty DESC")

    def aside(self):
        """What has words of the member's and waits for its successor."""
        return self._rows("SELECT * FROM j2_broker_trades_aside WHERE user_id = ? AND account_id = ? ORDER BY aside_at")


@pytest.fixture(scope="module")
def empty_file(tmp_path_factory):
    """The tables, made once for all of these tests."""
    path = tmp_path_factory.mktemp("empty") / "auth.db"
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(auth_db, "_DB_PATH", str(path))
        conn = auth_db.get_connection()
        ensure_schema(conn)
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        conn.close()
    return path


@pytest.fixture
def broker(tmp_path, monkeypatch, empty_file):
    shutil.copy(empty_file, tmp_path / "auth.db")
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setattr(trade_attachments, "_ATTACHMENT_ROOT", tmp_path / "pictures")
    monkeypatch.setenv("BROKER_ENCRYPTION_KEY", Fernet.generate_key().decode())
    monkeypatch.setenv("SNAPTRADE_CLIENT_ID", "cid")
    monkeypatch.setenv("SNAPTRADE_CONSUMER_KEY", "ck")
    monkeypatch.setattr(recent_orders, "_reference_mark", lambda *a: None)       # no question to the market's provider
    monkeypatch.setattr(mirror_check, "_spawn_alert", lambda *a: None)           # and no word to the owner
    snap.set_limiter(_NoThrottle())
    yield Broker()
    snap.reset()


def run(sql, *args):
    conn = auth_db.get_connection()
    try:
        rows = [dict(r) for r in conn.execute(sql, args)]
        conn.commit()
        return rows
    finally:
        conn.close()


def write_on(trade, **words):
    table = "j2_trades" if "shares" in trade else "j2_option_strategies"
    run(f"UPDATE {table} SET {', '.join(f'{c} = ?' for c in words)} WHERE id = ?", *words.values(), trade["id"])


def review(trade, text="held too long"):
    run("INSERT INTO j2_trade_reviews (id, user_id, account_id, trade_id, body, created_at) VALUES (hex(randomblob(8)), ?, ?, ?, ?, ?)",
        trade["user_id"], trade["account_id"], trade["id"], text, at(0))


def reviews():
    return {(r["trade_id"], r["body"]) for r in run("SELECT trade_id, body FROM j2_trade_reviews")}


# ── one record, one fill ──────────────────────────────────────────────────────

def _trip(ident, days_ago, *, option=True, units=2, bought=3.0, sold=5.0, what=order, when=at, **kw):
    first, then = ("OPEN", "CLOSE") if option else ("BUY", "SELL")
    clocks = (("10:30",), ("15:00",)) if when is at else ((), ())
    return [what(f"{ident}-b", first, units, bought, when(days_ago, *clocks[0]), **kw), what(f"{ident}-s", then, units, sold, when(days_ago, *clocks[1]), **kw)]


def _two_sales_of_as_many(broker, option, price, dated):
    """Two bought and sold, and in the afternoon three, whose sale is booked as two and one. The records have the day alone. Returns the
    trades as they are now, with their hours."""
    first, then = ("OPEN", "CLOSE") if option else ("BUY", "SELL")
    fills = [(first, 2, 3.0, "09:40"), (then, 2, 5.0, "10:10"), (first, 3, 3.1, "13:00"), (then, 3, price, "14:45")]
    broker.looks(*[order(f"o{i}", how, units, paid, at(3, clock)) for i, (how, units, paid, clock) in enumerate(fills)])
    booked = [*fills[:3], (then, 2, price), (then, 1, price)]
    broker.syncs(*[record(f"r{i}", fill[0], fill[1], fill[2], day(dated)) for i, fill in enumerate(booked)])
    size, ended = ("qty", "closed_at") if option else ("shares", "exit_date")
    return lambda: sorted((t["entry_price"], t["exit_price"], t[size], t["entry_date"], t[ended]) for t in (broker.options if option else broker.shares)())


@pytest.mark.parametrize("option", (True, False))
@pytest.mark.parametrize("when", (at, day))
def test_yesterdays_record_leaves_todays_trade_of_the_same_kind_alone(broker, option, when):
    """The heavy one: the same contract (or stock) and number on two days. The first day's record removed both days' trades."""
    broker.looks(*_trip("one", 2, option=option, sold=5.0))
    broker.looks(*_trip("two", 1, option=option, sold=6.0))
    rows = broker.options if option else broker.shares
    first, second = rows()
    write_on(first, setup="Flag")
    write_on(second, setup="Breakout", notes="today's")
    broker.syncs(*_trip("r-one", 2, option=option, sold=5.0, what=record, when=when))
    assert [(r["id"], r["setup"], r["notes"]) for r in rows()] == [(first["id"], "Flag", None), (second["id"], "Breakout", "today's")]
    broker.syncs(*_trip("r-two", 1, option=option, sold=6.0, what=record, when=when))
    assert [(r["id"], r["setup"], r["notes"]) for r in rows()] == [(first["id"], "Flag", None), (second["id"], "Breakout", "today's")]
    was = rows()
    broker.syncs()
    assert rows() == was


@pytest.mark.parametrize("option", (True, False))
def test_a_fill_looked_up_again_after_its_record_is_not_counted_again(broker, option):
    """The look for new fills reads 24 hours back: the next morning it brings yesterday's fills once more, sometimes under other ids."""
    rows = broker.options if option else broker.shares
    broker.looks(*_trip("one", 1, option=option))
    broker.syncs(*_trip("r", 1, option=option, what=record, when=day))
    was = rows()
    assert len(was) == 1
    broker.looks(*_trip("one", 1, option=option))
    broker.looks(*_trip("same fill, another id", 1, option=option))
    assert rows() == was
    # ... and one made after the last look of the day, whose record came first
    broker.syncs(record("e1", "OPEN" if option else "BUY", 3, 7.0, at(1, "15:50")))
    broker.looks(order("late", "OPEN" if option else "BUY", 3, 7.0, at(1, "15:50")))
    held = run("SELECT COUNT(*) AS n FROM j2_broker_activities WHERE external_id LIKE 'intraday:%'")
    assert held[0]["n"] == 0


def test_an_evening_fill_belongs_to_the_day_the_broker_writes(broker):
    """7:30 PM in New York is the next day in the time brokers write; the record says the day alone."""
    broker.looks(order("a", "BUY", 5, 10.0, at(2, "10:00")), order("b", "SELL", 5, 12.0, at(2, "19:30")))
    was, = broker.shares()
    broker.syncs(record("r1", "BUY", 5, 10.0, day(2)), record("r2", "SELL", 5, 12.0, day(2)))
    now, = broker.shares()
    assert now["id"] == was["id"] and now["trading_day_et"] == on(2) == was["trading_day_et"]
    assert now["exit_date"] == at(2, "19:30")                       # the clock the broker leaves out


@pytest.mark.parametrize("option", (True, False))
def test_a_record_dated_the_day_it_settles_still_finds_its_fill(broker, option):
    """... and the trade stays on the day it was made."""
    rows, closed = (broker.options, "closed_at") if option else (broker.shares, "exit_date")
    broker.looks(*_trip("one", 3, option=option))
    was, = rows()
    write_on(was, setup="Flag")
    broker.syncs(*_trip("r", 1, option=option, what=record, when=day))
    now, = rows()
    assert (now["id"], now["setup"], now["entry_date"], now[closed]) == (was["id"], "Flag", at(3, "10:30"), at(3, "15:00"))


@pytest.mark.parametrize("strike", (200, "200", "200.00", 202.5))
def test_a_day_only_broker_gets_the_clock_of_the_fill(broker, strike):
    contract = {**CALL, "strike_price": float(strike)}
    broker.looks(*_trip("one", 1, contract=contract))
    broker.syncs(*_trip("r", 1, what=record, when=day, contract={**CALL, "strike_price": strike}))
    now, = broker.options()
    assert (now["entry_date"], now["closed_at"]) == (at(1, "10:30"), at(1, "15:00"))


def test_two_alike_on_one_day_each_get_their_own_clock(broker):
    """One contract, one price, two trades: by its words alone one record's clock was the other's too."""
    fills = [("OPEN", "09:40"), ("CLOSE", "10:10"), ("OPEN", "13:00"), ("CLOSE", "14:45")]
    broker.looks(*[order(f"o{i}", how, 1, 3.0, at(1, clock)) for i, (how, clock) in enumerate(fills)])
    broker.syncs(*[record(f"r{i}", how, 1, 3.0, day(1)) for i, (how, _clock) in enumerate(fills)])
    assert [(o["entry_date"], o["closed_at"]) for o in broker.options()] == [(at(1, "09:40"), at(1, "10:10")), (at(1, "13:00"), at(1, "14:45"))]


def test_of_two_alike_sales_the_one_nobody_saw_does_not_stand_before_its_purchase(broker):
    """At a broker that sends the day alone, one of two sales of a day was seen. The other stood at midnight, and closed nothing."""
    broker.looks(order("b", "OPEN", 2, 3.0, at(1, "09:35")), order("s1", "CLOSE", 1, 4.0, at(1, "09:50")))
    broker.syncs(record("r-b", "OPEN", 2, 3.0, day(1)), record("r-1", "CLOSE", 1, 4.0, day(1)), record("r-2", "CLOSE", 1, 5.0, day(1)))
    assert sorted((o["status"], o["pnl_dollar"]) for o in broker.options()) == [("closed", 100.0), ("closed", 200.0)]


def test_two_alike_sales_stay_two_when_one_of_them_is_seen_again(broker):
    """Since the last sync the look has brought the later sale once more, and which record stands for which fill is not written down yet."""
    early, late = order("s1", "CLOSE", 1, 4.0, at(1, "09:50")), order("s2", "CLOSE", 1, 5.0, at(1, "14:00"))
    broker.looks(order("b", "OPEN", 2, 3.0, at(1, "09:35")), early, late)
    broker.syncs(record("r-b", "OPEN", 2, 3.0, day(1)), record("r-1", "CLOSE", 1, 4.0, day(1)), record("r-2", "CLOSE", 1, 5.0, day(1)))
    run("DELETE FROM j2_broker_fill_records")                      # as the old code left it: one clock for both, by their words alone
    broker.looks(late)
    assert [(o["status"], o["pnl_dollar"], o["closed_at"]) for o in broker.options()] == [
        ("closed", 100.0, at(1, "09:50")), ("closed", 200.0, at(1, "14:00"))]


def _kept_by_the_version_before(broker, how, units, dated, clock):
    """One of its clocks: it named a record by its words alone, whatever it cost, and gave it the clock of a fill up to two days off."""
    act = record("x", how, units, 1.0, day(dated))
    run("DELETE FROM j2_broker_fill_records")
    run("INSERT OR REPLACE INTO j2_broker_precise_times (user_id, broker_account_id, match_key, precise_ts) VALUES ('u1', ?, ?, ?)",
        broker.ba["id"], fill_match.clock_key(act), clock)


@pytest.mark.parametrize("option", (True, False))
def test_a_kept_clock_of_another_day_is_not_the_records(broker, option):
    """Three sold, booked as one and two, had no record of their size. Two days later three were sold again, and that record was given the clock
    of the first three (until 2026-12-30). It stood before them, sold what they had sold, and they closed what was bought afterwards."""
    first, then = ("OPEN", "CLOSE") if option else ("BUY", "SELL")
    broker.syncs(record("a", first, 3, 3.0, day(5)), record("b", first, 1, 3.1, day(4)), record("c", then, 1, 4.0, day(4)), record("d", then, 2, 4.0, day(4)),
                 record("e", first, 3, 3.2, day(3)), record("f", then, 3, 5.0, day(2)))
    for how, units, dated, clock in ((first, 3, 5, at(5, "10:19")), (first, 1, 4, at(4, "10:44")), (then, 3, 2, at(4, "14:53"))):
        _kept_by_the_version_before(broker, how, units, dated, clock)
    broker.syncs(full=True)
    size, ended, rows = ("qty", "closed_at", broker.options) if option else ("shares", "exit_date", broker.shares)
    sold = [t for t in rows() if t[ended]]
    last = [(3.1, 5.0, 1), (3.2, 5.0, 2)] if option else [(3.1667, 5.0, 3)]      # one sale of shares is one trade
    assert sorted((round(t["entry_price"], 4), t["exit_price"], t[size]) for t in sold) == [(3.0, 4.0, 1), (3.0, 4.0, 2), *last]
    assert {t["entry_date"] for t in sold if t["entry_price"] == 3.0} == {at(5, "10:19")}      # and the others go on having theirs


def test_equal_orders_of_a_day_go_on_having_a_kept_clock_between_them(broker):
    """Three purchases of one, and the version before kept one clock for them. This broker dates by settlement: a purchase without a clock stands a
    day after the sale of what it bought. The two that were sold that day, and the third the day after, stay what they were."""
    broker.syncs(record("b1", "OPEN", 1, 3.09, day(4)), record("b2", "OPEN", 1, 3.10, day(4)), record("s", "CLOSE", 2, 3.12, day(4)),
                 record("b3", "OPEN", 1, 3.13, day(4)), record("s2", "CLOSE", 1, 3.14, day(3)))
    for how, units, dated, clock in (("OPEN", 1, 4, at(5, "10:23")), ("CLOSE", 2, 4, at(5, "11:17")), ("CLOSE", 1, 3, at(4, "13:42"))):
        _kept_by_the_version_before(broker, how, units, dated, clock)
    broker.syncs(full=True)
    assert sorted((o["entry_price"], o["exit_price"], o["qty"], o["status"]) for o in broker.options()) == [
        (3.09, 3.12, 1, "closed"), (3.10, 3.12, 1, "closed"), (3.13, 3.14, 1, "closed")]


@pytest.mark.parametrize("dated, clock, its", ((2, at(3, "11:00"), True), (3, at(3, "11:00"), False), (1, at(3, "11:00"), True)))
def test_a_kept_clock_is_of_the_day_that_the_broker_gives(broker, dated, clock, its):
    """A broker that dates by settlement: a clock of the very day the record names is another order's."""
    broker.syncs(*[record(f"r{i}", "OPEN" if i % 2 == 0 else "CLOSE", 5 + i // 2, 3.0 + i, day(8 - i // 2)) for i in range(4)],
                 record("b", "OPEN", 2, 3.0, day(6)), record("s", "CLOSE", 2, 5.0, day(dated)))
    for i in range(4):
        _kept_by_the_version_before(broker, "OPEN" if i % 2 == 0 else "CLOSE", 5 + i // 2, 8 - i // 2, at(9 - i // 2, f"1{i}:00"))
    _kept_by_the_version_before(broker, "CLOSE", 2, dated, clock)
    broker.syncs(full=True)
    sold, = [o for o in broker.options() if o["exit_price"] == 5.0]
    assert (sold["closed_at"] == clock) is its


@pytest.mark.parametrize("option", (True, False))
@pytest.mark.parametrize("when", (at, day))
def test_one_order_that_two_looks_named_differently_counts_once(broker, option, when):
    """The version before stored it once more with every look that gave it another name. Its record takes the place of both."""
    way = ("OPEN", "CLOSE") if option else ("BUY", "SELL")
    broker.syncs(record("b", way[0], 5, 3.0, when(4)))
    sale = order("one", way[1], 2, 5.0, at(1, "15:00"))
    broker.looks(sale)
    broker.looks({**sale, "brokerage_order_id": "the same by another name"})
    broker.syncs(record("s", way[1], 2, 5.0, when(1, "15:00") if when is at else when(1)))
    assert run("SELECT external_id FROM j2_broker_activities WHERE external_id LIKE 'intraday:%'") == []
    size, rows = ("qty", broker.options) if option else ("shares", broker.shares)
    assert [(t["exit_price"], t[size]) for t in rows() if t["exit_price"]] == [(5.0, 2)]


@pytest.mark.parametrize("option", (True, False))
def test_a_fill_seen_again_does_not_take_the_record_of_an_order_nobody_saw(broker, option):
    """Two sales of one number that day, one of them seen. Both are booked with the day alone. The next morning the look reads the seen one
    again, under another id: its own record was taken, so it took the other one's, and both sales had one clock."""
    way, price = (("OPEN", "CLOSE"), 1.0) if option else (("BUY", "SELL"), 100.0)
    seen = order("s2", way[1], 1, price + 0.24, at(1, "15:48"), contract=CALL if option else None)
    broker.looks(order("a", way[0], 1, price + 0.02, at(1, "09:40"), contract=CALL if option else None),
                 order("b", way[0], 1, price + 0.17, at(1, "10:10"), contract=CALL if option else None), seen)
    broker.syncs(*[record(f"r{i}", how, 1, price + p, day(1), contract=CALL if option else None)
                   for i, (how, p) in enumerate(((way[0], 0.02), (way[0], 0.17), (way[1], 0.22), (way[1], 0.24)))])
    rows = broker.options if option else broker.shares
    was = [(r["entry_price"], r["exit_price"]) for r in rows()]
    broker.looks({**seen, "brokerage_order_id": "another-name"})
    assert [(r["entry_price"], r["exit_price"]) for r in rows()] == was


@pytest.mark.parametrize("when", (at, day))
def test_an_order_of_the_next_day_at_another_price_is_not_yesterdays(broker, when):
    """Three bought yesterday were seen, three today were not, and today's are booked first: they took the place of yesterday's."""
    broker.looks(order("y", "OPEN", 3, 3.15, at(2, "15:00")))
    broker.syncs(record("t1", "OPEN", 1, 3.4, when(1)), record("t2", "OPEN", 2, 3.4, when(1)))
    assert sorted((o["entry_price"], o["qty"]) for o in broker.options()) == [(3.15, 3), (3.4, 1), (3.4, 2)]
    broker.syncs(record("y", "OPEN", 3, 3.15, when(2)))
    assert sorted((o["entry_price"], o["qty"]) for o in broker.options()) == [(3.15, 3), (3.4, 1), (3.4, 2)]


def test_a_broker_that_dates_by_settlement_does_not_swap_two_days(broker):
    """The same contract and number on two days running, each booked a day later: the first record has the date of the second fill."""
    broker.looks(*_trip("one", 2, bought=3.0, sold=5.0))
    broker.looks(*_trip("two", 1, bought=4.0, sold=6.0))
    broker.syncs(*_trip("r1", 1, what=record, when=day, bought=3.0, sold=5.0))
    broker.syncs(*_trip("r2", 0, what=record, when=day, bought=4.0, sold=6.0))
    assert [(o["entry_price"], o["exit_price"], o["entry_date"]) for o in broker.options()] == [(3.0, 5.0, at(2)), (4.0, 6.0, at(1))]


def _seen_once_more(broker, monkeypatch, *orders):
    """The evening before the pairs of fill and record were written down: the look had read the fills again after their records, and each of
    these trades stands there twice."""
    run("DELETE FROM j2_broker_fill_records")
    with monkeypatch.context() as old:
        old.setattr(activities_store, "prune_provisional", lambda *_a, **_k: 0)
        broker.looks(*orders)


def test_a_double_that_goes_takes_nothing_from_the_trade_that_stays(broker, monkeypatch):
    broker.looks(*_trip("one", 1, option=False))
    broker.syncs(*_trip("r", 1, option=False, what=record, when=day))
    one, = broker.shares()
    review(one)
    _seen_once_more(broker, monkeypatch, *_trip("one", 1, option=False))
    assert len(broker.shares()) == 2
    broker.syncs()
    now, = broker.shares()
    assert (now["id"], now["external_id"]) == (one["id"], one["external_id"]) and reviews() == {(one["id"], "held too long")}


def test_what_was_written_on_the_double_is_kept_beside_what_the_trade_has(broker, monkeypatch):
    broker.looks(*_trip("one", 1, option=False))
    broker.syncs(*_trip("r", 1, option=False, what=record, when=day))
    one, = broker.shares()
    write_on(one, setup="Flag", notes="the plan")
    _seen_once_more(broker, monkeypatch, *_trip("one", 1, option=False))
    double, = [t for t in broker.shares() if t["id"] != one["id"]]
    write_on(double, setup="Breakout", notes="sold too early", mistake_tags='["chased"]')
    review(double)
    broker.syncs()
    now, = broker.shares()
    assert (now["external_id"], now["setup"], now["notes"], now["mistake_tags"]) == (one["external_id"], "Flag", "the plan\n\nsold too early", '["chased"]')
    assert reviews() == {(now["id"], "held too long")}


def test_what_was_written_on_a_double_that_was_sold_out_of_other_shares_is_kept(broker, monkeypatch):
    """One sale, counted again the next morning, took the shares of the next purchase: it cost something else and is the same trade."""
    broker.syncs(record("b1", "BUY", 3, 100.0, at(9, "12:04")), record("b2", "BUY", 3, 100.18, at(4, "12:05")))
    sale = order("s", "SELL", 2, 100.22, at(1, "09:37"))
    broker.looks(sale)
    broker.syncs(record("r", "SELL", 2, 100.22, day(1)))
    one, = broker.shares()
    _seen_once_more(broker, monkeypatch, sale)
    double, = [t for t in broker.shares() if t["id"] != one["id"]]
    assert (one["entry_price"], double["entry_price"]) == (100.0, 100.09)
    write_on(double, setup="Breakout", notes="sold too early")
    review(double)
    broker.syncs()
    now, = broker.shares()
    assert (now["external_id"], now["entry_price"], now["setup"], now["notes"]) == (one["external_id"], 100.0, "Breakout", "sold too early")
    assert reviews() == {(now["id"], "held too long")} and not broker.aside()


@pytest.mark.parametrize("option", (True, False))
@pytest.mark.parametrize("on", (("the look's",), ("the record's",), ("the look's", "the record's")))
def test_a_trade_that_stood_there_twice_keeps_what_was_written_on_either(broker, monkeypatch, option, on):
    """Where a record names the day it settles, the version before kept the look's trade beside it for three days."""
    trades = broker.options if option else broker.shares
    with monkeypatch.context() as old:
        old.setattr(activities_store, "prune_provisional", lambda *_a, **_k: 0)
        broker.looks(*_trip("one", 2, option=option))
        broker.syncs(*_trip("r", 1, option=option, what=record, when=day))
    run("DELETE FROM j2_broker_fill_records")
    whose = {("the look's" if timeutil.compute_hour_et(t["entry_date"]) is not None else "the record's"): t for t in trades()}
    assert len(whose) == 2 == len(trades())
    for name in on:
        write_on(whose[name], setup="Breakout", notes=name)
    review(whose[on[0]])
    broker.syncs()
    now, = trades()
    assert now["setup"] == "Breakout" and sorted(now["notes"].split("\n\n")) == sorted(on)
    assert reviews() == {(now["id"], "held too long")} and not broker.aside()


@pytest.mark.parametrize("option", (True, False))
def test_of_a_double_only_the_words_are_kept(broker, monkeypatch, option):
    """The order was booked in two pieces and stood here once more, in one. A member who sees it twice leaves one out of the statistics, or
    marks one as sold: that says nothing of the trade that stays."""
    trades, how = (broker.options, "OPEN") if option else (broker.shares, "SELL")
    if not option:
        broker.syncs(record("b", "BUY", 6, 3.0, at(9)))
    with monkeypatch.context() as old:
        old.setattr(activities_store, "prune_provisional", lambda *_a, **_k: 0)
        broker.looks(order("one", how, 3, 5.0, at(2)))
        broker.syncs(record("r1", how, 2, 5.0, day(1)), record("r2", how, 1, 5.0, day(1)))
    run("DELETE FROM j2_broker_fill_records")
    size = "qty" if option else "shares"
    assert sorted(t[size] for t in trades()) == [1, 2, 3]
    double, = [t for t in trades() if t[size] == 2]
    write_on(double, setup="Breakout", notes="why twice?")
    if option:
        options_service.close_strategy("u1", double["id"], {"exitPrices": {"0": 5.0}, "exitDate": on(0), "status": "closed"})
    else:
        write_on(double, analytics_excluded=1, analytics_excluded_reason="manual")
    broker.syncs()
    now = sorted(trades(), key=lambda t: t[size])
    assert [(t[size], t["setup"]) for t in now] == [(1, "Breakout"), (2, "Breakout")] and not broker.aside()
    assert [t["notes"] for t in now if t["notes"]] == ["why twice?"]
    assert all(t["status"] == "open" for t in now) if option else not any(t["analytics_excluded"] for t in now)


def test_a_double_that_goes_leaves_the_other_trade_of_that_day_alone(broker, monkeypatch):
    """The same stock and number twice that day. The double belongs to the first, and its id went to the second."""
    morning = order("a-b", "BUY", 2, 3.0, at(1, "09:40")), order("a-s", "SELL", 2, 5.0, at(1, "10:10"))
    broker.looks(*morning, order("c-b", "BUY", 2, 4.0, at(1, "13:00")), order("c-s", "SELL", 2, 4.5, at(1, "14:45")))
    broker.syncs(record("r1", "BUY", 2, 3.0, at(1, "09:40")), record("r2", "SELL", 2, 5.0, at(1, "10:10")),
                 record("r3", "BUY", 2, 4.0, at(1, "13:00")), record("r4", "SELL", 2, 4.5, at(1, "14:45")))
    first, other = broker.shares()
    write_on(first, setup="Flag")
    review(other)
    _seen_once_more(broker, monkeypatch, *morning)
    assert len(broker.shares()) == 3
    broker.syncs()
    assert [(t["id"], t["setup"]) for t in broker.shares()] == [(first["id"], "Flag"), (other["id"], None)]
    assert reviews() == {(other["id"], "held too long")}


# ── one order, booked in pieces ───────────────────────────────────────────────

@pytest.mark.parametrize("option", (True, False))
@pytest.mark.parametrize("when", (at, day))
@pytest.mark.parametrize("whole,parts", ((10, (6, 4)), (2, (1, 1)), (9, (4, 3, 2))))
def test_an_order_booked_in_pieces_stays_one_members_trade(broker, option, when, whole, parts):
    rows, (first, then) = (broker.options, ("OPEN", "CLOSE")) if option else (broker.shares, ("BUY", "SELL"))
    size = "qty" if option else "shares"
    broker.looks(*_trip("one", 1, option=option, units=whole))
    was, = rows()
    write_on(was, setup="Flag", notes="the plan")
    review(was)
    clock = (lambda c: at(1, c)) if when is at else (lambda c: day(1))
    broker.syncs(*[record(f"r{how}{i}", how, n, price, clock(c)) for how, price, c in ((first, 3.0, "10:30"), (then, 5.0, "15:00")) for i, n in enumerate(parts)])
    now = rows()
    assert sum(r[size] for r in now) == whole                                    # until then: twice as many, for up to three days
    assert {r["setup"] for r in now} == {"Flag"}
    heir, = [r for r in now if r["id"] == was["id"]]
    assert heir[size] == max(r[size] for r in now)
    assert [r["notes"] for r in now if r["notes"]] == ["the plan"] and heir["notes"] == "the plan"
    assert reviews() == {(was["id"], "held too long")}


def test_a_sale_booked_in_pieces_leaves_no_made_up_short(broker):
    """Counted twice, it left 100 shares short in the books, and the next purchase of that stock closed them: a loss that never was."""
    broker.looks(order("b", "BUY", 100, 30.0, at(2, "10:30")), order("s", "SELL", 100, 31.0, at(2, "15:00")))
    broker.syncs(record("rb", "BUY", 100, 30.0, at(2, "10:30")), *[record(f"rs{n}", "SELL", n, 31.0, at(2, "15:00")) for n in (60, 40)])
    broker.looks(order("next", "BUY", 100, 32.0, at(1, "11:00")))
    assert [(t["side"], t["shares"], t["pnl_dollar"]) for t in broker.shares()] == [("Long", 60, 60.0), ("Long", 40, 40.0)]


def test_one_booked_in_pieces_takes_nothing_from_another_trade_of_that_day(broker):
    """No single piece has the number of the morning's trade; the trade of the afternoon has. It got the morning's setup and notes, and the
    pieces nothing."""
    broker.looks(order("b1", "BUY", 100, 30.0, at(1, "10:30")), order("s1", "SELL", 100, 31.0, at(1, "11:00")),
                 order("b2", "BUY", 100, 32.0, at(1, "14:00")), order("s2", "SELL", 100, 33.0, at(1, "15:00")))
    first, second = broker.shares()
    write_on(first, setup="Flag", notes="the plan")
    review(second)
    broker.syncs(record("rb1", "BUY", 100, 30.0, at(1, "10:30")), *[record(f"rs{n}", "SELL", n, 31.0, at(1, "11:00")) for n in (60, 40)],
                 record("rb2", "BUY", 100, 32.0, at(1, "14:00")), record("rs2", "SELL", 100, 33.0, at(1, "15:00")))
    now = broker.shares()
    assert [(t["entry_price"], t["shares"], t["setup"], t["notes"]) for t in now] == [
        (30.0, 60, "Flag", "the plan"), (30.0, 40, "Flag", None), (32.0, 100, None, None)]
    assert [now[0]["id"], now[2]["id"]] == [first["id"], second["id"]] and reviews() == {(second["id"], "held too long")}


def test_a_corrected_number_takes_nothing_from_the_neighbour(broker):
    """The broker books 90 of the morning's 100. The trade of the afternoon has the old number, and is another one."""
    broker.looks(order("b1", "BUY", 100, 30.0, at(5, "10:30")), order("s1", "SELL", 100, 31.0, at(5, "11:00")),
                 order("b2", "BUY", 100, 32.0, at(5, "14:00")), order("s2", "SELL", 100, 33.0, at(5, "15:00")))
    first, second = broker.shares()
    write_on(first, setup="Flag")
    broker.syncs(record("rb1", "BUY", 90, 30.0, at(5, "10:30")), record("rs1", "SELL", 90, 31.0, at(5, "11:00")),
                 record("rb2", "BUY", 100, 32.0, at(5, "14:00")), record("rs2", "SELL", 100, 33.0, at(5, "15:00")))
    assert [(t["id"], t["entry_price"], t["shares"], t["setup"]) for t in broker.shares()] == [
        (first["id"], 30.0, 90, "Flag"), (second["id"], 32.0, 100, None)]


def test_a_sale_nobody_had_seen_leaves_the_next_one_its_words(broker):
    """Two shares sold in the morning were not seen. Booked in the night, they are the ones bought first, and the sale of the afternoon is of
    the later ones. What was written on that sale stays with it: it went to the morning's, whose purchase had been its own until then."""
    broker.looks(order("b1", "BUY", 2, 100.06, at(5)))
    broker.syncs(record("rb1", "BUY", 2, 100.06, at(5)))
    broker.looks(order("b2", "BUY", 2, 100.18, at(1, "11:30")), order("s2", "SELL", 2, 100.19, at(1, "14:30")))
    was, = broker.shares()
    assert (was["entry_price"], was["exit_price"]) == (100.06, 100.19)
    write_on(was, setup="Flag")
    broker.syncs(*[record(f"rs1{p}", "SELL", 1, 100.16, at(1, "10:15")) for p in "ab"], record("rb2", "BUY", 2, 100.18, at(1, "11:30")),
                 record("rs2", "SELL", 2, 100.19, at(1, "14:30")))
    now = broker.shares()
    assert [(t["entry_price"], t["exit_price"], t["shares"], t["setup"]) for t in now] == [
        (100.06, 100.16, 1, None), (100.06, 100.16, 1, None), (100.18, 100.19, 2, "Flag")]
    assert now[2]["id"] == was["id"]


def test_a_sale_nobody_had_seen_takes_the_words_of_the_lot_it_sold(broker):
    """Two lots bought within minutes, and the sale of the first was not seen. What was written on the first lot went to the second, which is
    still open and was booked in pieces."""
    broker.looks(order("b1", "OPEN", 2, 3.08, at(1, "12:46")), order("b2", "OPEN", 2, 3.09, at(1, "12:48")))
    first, second = broker.options()
    write_on(first, setup="Flag")
    broker.syncs(record("r1", "OPEN", 2, 3.08, at(1, "12:46")), *[record(f"r2{p}", "OPEN", 1, 3.09, at(1, "12:48")) for p in "ab"],
                 record("r3", "CLOSE", 2, 3.11, at(1, "14:52")))
    now = broker.options()
    assert [(o["entry_price"], o["qty"], o["status"], o["setup"]) for o in now] == [
        (3.08, 2, "closed", "Flag"), (3.09, 1, "open", None), (3.09, 1, "open", None)]
    assert now[0]["id"] == first["id"] and second["id"] in {o["id"] for o in now[1:]}


@pytest.mark.parametrize("clock", (True, False))
def test_a_purchase_nobody_had_seen_takes_its_share_of_a_sale_and_none_of_its_words(broker, clock):
    """Three bought, and two of them sold. One more had been bought before, and nobody saw it: the sale of two is of that one and of one of the
    three, and two are held. What was written on the two that were sold went to the two that are held."""
    broker.looks(order("b", "OPEN", 3, 3.07, at(1, "11:10")), order("s", "CLOSE", 2, 3.5, at(1, "14:45")))
    sold, held = broker.options()
    write_on(sold, setup="Flag", notes="too early")
    write_on(held, setup="VCP", notes="the rest")
    review(sold)
    broker.syncs(*[record(f"r{i}", how, n, price, at(1, when) if clock else day(1)) for i, (how, n, price, when) in enumerate((
        ("OPEN", 1, 3.0, "10:12"), ("OPEN", 3, 3.07, "11:10"), ("CLOSE", 2, 3.5, "14:45")))])
    now = broker.options()
    assert [(o["entry_price"], o["qty"], o["status"], o["setup"], o["notes"]) for o in now] == [
        (3.0, 1, "closed", None, None), (3.07, 1, "closed", "Flag", "too early"), (3.07, 2, "open", "VCP", "the rest")]
    assert [o["id"] for o in now[1:]] == [sold["id"], held["id"]] and reviews() == {(sold["id"], "held too long")}


@pytest.mark.parametrize("option", (True, False))
def test_linked_again_where_the_records_name_the_day_they_settle(broker, option):
    """The same number every day. The look for new fills knew the day of each trade; the records of the new link name the day after, and
    every trade was taken for its neighbour."""
    buys, sells, rows = ("OPEN", "CLOSE", broker.options) if option else ("BUY", "SELL", broker.shares)
    for ago in (2, 1):
        broker.looks(order(f"b{ago}", buys, 10, 3.0 + ago, at(ago, "10:30")), order(f"s{ago}", sells, 10, 3.5 + ago, at(ago, "15:00")))
        broker.syncs(record(f"rb{ago}", buys, 10, 3.0 + ago, day(ago - 1)), record(f"rs{ago}", sells, 10, 3.5 + ago, day(ago - 1)))
    was = rows()
    assert [(t["entry_price"], t["trading_day_et"]) for t in was] == [(3.0 + ago, on(ago)) for ago in (2, 1)]
    for t in was:
        write_on(t, setup=f"bought at {t['entry_price']}")
    broker.syncs(*broker.links_again(), full=True)
    assert [(t["id"], t["entry_price"], t["setup"]) for t in rows()] == [(t["id"], t["entry_price"], f"bought at {t['entry_price']}") for t in was]


def test_fills_booked_as_one_are_one_trade_with_what_both_were_given(broker):
    broker.looks(order("b", "BUY", 10, 3.0, at(1, "10:30")), order("s1", "SELL", 6, 5.0, at(1, "15:00")), order("s2", "SELL", 4, 5.0, at(1, "15:00")))
    big, small = broker.shares()
    write_on(big, notes="first half")
    write_on(small, notes="second half", setup="Flag")
    review(small)
    broker.syncs(record("r1", "BUY", 10, 3.0, day(1)), record("r2", "SELL", 10, 5.0, day(1)))
    now, = broker.shares()
    assert (now["shares"], now["setup"], sorted(now["notes"].split("\n\n"))) == (10, "Flag", ["first half", "second half"])
    assert now["id"] in (big["id"], small["id"]) and reviews() == {(now["id"], "held too long")}


# ── everything that is kept beside a trade ────────────────────────────────────

def test_the_morning_after_a_share_trade_still_has_everything(broker, tmp_path):
    """Screenshots, the plan it was matched with, ticked rules, a note's link, a review's chart: all of them name the trade."""
    broker.looks(*_trip("one", 1, option=False))
    was, = broker.shares()
    write_on(was, setup="Flag", mistake_tags='["chased"]', original_stop=2.5)
    ref = trade_refs.trade_ref_for_row(was)
    folder = trade_attachments._ATTACHMENT_ROOT / "u1" / "trades" / trade_attachments._ref_dir(ref)
    folder.mkdir(parents=True)
    (folder / "p1.png").write_bytes(b"picture")
    run("INSERT INTO j2_trade_attachments (id, user_id, trade_ref, filename, created_at) VALUES ('p1', 'u1', ?, 'p1.png', 'x')", ref)
    run("INSERT INTO j2_trade_plan_links (user_id, trade_ref, symbol, source_kind, match_tier, note_id, plan_json, matched_at)"
        " VALUES ('u1', ?, 'NVDA', 'note', 'x', 'n1', '{}', 'x')", ref)
    run("INSERT INTO j2_trade_adherence (user_id, trade_ref, checked_rule_ids, updated_at) VALUES ('u1', ?, '[\"r1\"]', 'x')", ref)
    broker.syncs(*_trip("r", 1, option=False, what=record, when=day, sold=5.01))
    now, = broker.shares()
    new = trade_refs.trade_ref_for_row(now)
    assert new != ref and (now["id"], now["setup"], now["mistake_tags"], now["original_stop"]) == (was["id"], "Flag", '["chased"]', 2.5)
    assert now["r_multiple"] == pytest.approx((5.01 - 3.0) / (3.0 - 2.5))         # the member's stop, the broker's price
    for table in ("j2_trade_attachments", "j2_trade_plan_links", "j2_trade_adherence"):
        assert [r["trade_ref"] for r in run(f"SELECT trade_ref FROM {table}")] == [new], table
    [shot] = trade_attachments.list_trade_attachments("u1", new)
    assert (folder.parent / trade_attachments._ref_dir(new) / "p1.png").read_bytes() == b"picture" and shot["id"] == "p1"
    conn = auth_db.get_connection()
    try:
        assert trade_refs.scan_orphans("u1", conn) == []
        # what was written with the name of yesterday finds it
        assert trade_refs.resolve_trade_by_ref("u1", ref, conn)["id"] == was["id"]
        assert trader_blocks._review_trade_id(conn, "u1", ref) == trader_blocks._review_trade_id(conn, "u1", new) == was["id"]
        assert note_trade_links.resolve_trade_ref(conn, "u1", ref, "equity_trade")["id"] == was["id"]
        assert trade_refs.resolve_trade_by_ref("u2", ref, conn) is None
    finally:
        conn.close()


def test_a_stop_that_is_none_for_the_new_price_is_not_carried_along(broker):
    """Another purchase stands behind the sale now: a stop above its price would call a win a loss."""
    broker.looks(*_trip("one", 1, option=False, bought=3.0))
    was, = broker.shares()
    write_on(was, original_stop=2.9, setup="Flag")
    broker.syncs(*_trip("r", 1, option=False, what=record, when=day, bought=2.8))
    now, = broker.shares()
    assert (now["id"], now["setup"], now["original_stop"], now["r_multiple"]) == (was["id"], "Flag", 2.8, None)


def test_left_out_of_the_statistics_by_hand_it_stays_out(broker):
    broker.looks(*_trip("one", 1, option=False))
    write_on(broker.shares()[0], analytics_excluded=1, analytics_excluded_reason="manual")
    broker.syncs(*_trip("r", 1, option=False, what=record, when=day))
    now, = broker.shares()
    assert (now["analytics_excluded"], now["analytics_excluded_reason"]) == (1, "manual")


def test_left_out_by_hand_it_stays_out_when_its_record_comes_late(broker):
    """Nothing else was written on it, so nothing waited for its record, and the trade counted again."""
    broker.looks(*_trip("one", 5, option=False))
    was, = broker.shares()
    write_on(was, analytics_excluded=1, analytics_excluded_reason="manual")
    broker.syncs(record("x", "BUY", 1, 1.0, at(4), stock="AMD"))                  # the records have come past its day
    assert broker.shares() == []
    broker.syncs(*_trip("r", 5, option=False, what=record, when=day))             # it was only late
    now, = broker.shares()
    assert (now["id"], now["analytics_excluded"], now["analytics_excluded_reason"]) == (was["id"], 1, "manual")


def test_a_short_the_member_counts_goes_on_counting_when_its_record_comes(broker):
    """Where a broker's history is cut off, a sale without its purchase looks like a short and is left out, until the member says that it is one."""
    run("UPDATE j2_broker_accounts SET first_transaction_date = ? WHERE id = ?", on(900), broker.ba["id"])
    broker.looks(order("s", "SELL", 5, 10.0, at(1, "10:00")), order("c", "BUY", 5, 9.0, at(1, "15:00")))
    was, = broker.shares()
    assert (was["analytics_excluded"], was["analytics_excluded_reason"]) == (1, "phantom_short")
    trades_service.update_trade("u1", was["id"], {"analyticsExcluded": False}, {"breakevenRange": {"enabled": False, "unit": "$", "value": 0}})
    broker.syncs(record("r-s", "SELL", 5, 10.0, at(1, "10:00")), record("r-c", "BUY", 5, 9.01, at(1, "15:00")))
    now, = broker.shares()
    assert (now["id"], now["exit_price"], now["analytics_excluded"]) == (was["id"], 9.01, 0)


def _measured():
    """The nightly run that looks for the best and the worst price while a trade was held. The R without a stop comes from the worst one."""
    excursion_jobs.run_backfill(user_id="u1", bar_fetch=lambda _symbol, first, last, _tf: [
        {"t": t, "h": 6.0, "l": 2.5} for t in range(int(first), int(last) + 1, 3600)])
    return [round(r["true_r"], 2) for r in run("SELECT true_r FROM j2_trade_excursions")]


@pytest.mark.parametrize("option", (True, False))
def test_a_trade_that_takes_over_is_measured_by_its_own_prices(broker, option):
    """Best and worst price, exit efficiency and the R worked out from them stayed those of the day's fill, for good."""
    broker.looks(*_trip("one", 1, option=option, bought=3.0))
    assert _measured() == [4.0]                                    # (5 - 3) / (3 - 2.5)
    broker.syncs(*_trip("r", 1, option=option, what=record, bought=2.8))
    assert [r["entry_price"] for r in (broker.options if option else broker.shares)()] == [2.8]
    assert _measured() == [7.33]                                   # (5 - 2.8) / (2.8 - 2.5)


def test_linked_again_a_trade_is_not_measured_again(broker):
    """Its name is another one, its prices are not. For a history of years that would be thousands of questions to the price provider."""
    broker.syncs(*_trip("a", 20, option=False, what=record))
    assert _measured() == [4.0]
    was, = broker.shares()
    broker.syncs(*broker.links_again(), full=True)
    now, = broker.shares()
    assert now["external_id"] != was["external_id"] and excursions_store.get_excursion("u1", trade_refs.trade_ref_for_row(now))["trueR"] == 4.0


@pytest.mark.parametrize("option", (True, False))
def test_linked_again_no_trade_is_laid_beside_all_the_others(broker, monkeypatch, option):
    """All of them get another name at once, and every other member's save waits until that is done. Each was compared with all the trades in
    the same stock for five days around it: three seconds for someone who trades a lot."""
    buys, sells, rows = ("OPEN", "CLOSE", broker.options) if option else ("BUY", "SELL", broker.shares)
    for n in range(12):      # six a day, of three prices: two of each day are alike but for what was written on them
        ago, price = 4 - n // 6, 3.0 + n % 3
        broker.history += [record(f"b{n}", buys, 10, price, at(ago, "10:30")), record(f"s{n}", sells, 10, price + 1, at(ago, "15:00"))]
    broker.syncs(full=True)
    was = {t["id"]: f"note {n}" for n, t in enumerate(rows())}
    for t in rows():
        write_on(t, notes=was[t["id"]])
    compared, how = [], "_options_apart" if option else "_shares_apart"
    real = getattr(hand_over, how)
    monkeypatch.setattr(hand_over, how, lambda o, n: compared.append(1) or real(o, n))
    broker.syncs(*broker.links_again(), full=True)
    assert {t["id"]: t["notes"] for t in rows()} == was and len(was) == 12
    assert not compared


class _Counted:
    """A connection that counts what is done in each of its transactions."""

    def __init__(self, counts):
        self._conn, self._counts = auth_db.get_connection(), counts

    def _did(self, n):
        if self._conn.in_transaction:
            self._counts[-1] += n

    def execute(self, sql, *args):
        self._did(1)
        if sql.startswith("BEGIN"):
            self._counts.append(0)
        return self._conn.execute(sql, *args)

    def executemany(self, sql, rows):
        rows = list(rows)
        self._did(len(rows))
        return self._conn.executemany(sql, rows)

    def __getattr__(self, name):
        return getattr(self._conn, name)


@pytest.mark.parametrize("option", (True, False))
def test_a_large_account_is_linked_again_and_the_others_can_save(broker, monkeypatch, option):
    """The database has one writer, and whoever has waited three seconds to save something is refused. On a busy server each statement takes
    about half a millisecond, so they are counted: there were nineteen for each of the member's trades, all of them in one go."""
    counts, gaps = [], []

    def somebody_saves(seconds):
        gaps.append(seconds)
        other = sqlite3.connect(auth_db._DB_PATH, timeout=0)      # refused at once if it has to wait
        other.execute("UPDATE j2_broker_accounts SET brokerage_name = brokerage_name")
        other.commit()
        other.close()
    monkeypatch.setattr(activities_store, "PORTION", 10)
    monkeypatch.setattr(activities_store, "time", SimpleNamespace(sleep=somebody_saves))
    for module in (hand_over, option_reconstruct):
        monkeypatch.setattr(module, "get_connection", lambda: _Counted(counts))
    rows = broker.options if option else broker.shares
    broker.syncs(*(r for n in range(40) for r in _trip(f"t{n}", 10 + n, option=option, what=record, stock="ABCDEFGH"[n % 8] * 3,
                                                        contract={**CALL, "strike_price": 200.0 + n % 8})), full=True)
    assert len(counts) >= 4 and max(counts) <= 10 * 3
    was = rows()
    for n, t in enumerate(was):
        write_on(t, notes=f"note {n}")
    counts.clear()
    broker.syncs(*broker.links_again(), full=True)
    now = rows()
    assert [(t["id"], t["notes"]) for t in now] == [(t["id"], f"note {n}") for n, t in enumerate(was)] and len(now) == 40
    assert not {t["external_id"] for t in now} & {t["external_id"] for t in was}
    assert len(counts) >= 8 and max(counts) <= 10 * 8
    assert len(gaps) >= 12 and min(gaps) > 0.1      # SQLite asks again after a tenth of a second at the latest


@pytest.mark.parametrize("option", (True, False))
def test_what_the_member_writes_while_the_trades_are_compared_is_not_lost(broker, monkeypatch, option):
    """They are read before the database is locked, and once more when it is."""
    broker.looks(*_trip("o", 1, option=option))
    was, = broker.options() if option else broker.shares()
    real = hand_over._apart
    monkeypatch.setattr(hand_over, "_apart", lambda *args: write_on(was, setup="Flag") or real(*args))
    broker.syncs(*_trip("r", 1, option=option, what=record, when=day, sold=5.02))
    now, = broker.options() if option else broker.shares()
    assert (now["id"], now["setup"]) == (was["id"], "Flag") and now["external_id"] != was["external_id"]


def test_closed_by_hand_it_is_measured_by_what_the_broker_booked(broker):
    _by_hand(_held(broker, CALL))                                  # 3.00 -> 5.00, as the member says
    assert _measured() == [4.0]
    broker.syncs(record("sold", "CLOSE", 2, 4.0, at(1)))
    now, = broker.options()
    assert now["exit_price"] == 4.0 and _measured() == [2.0]       # (4 - 3) / (3 - 2.5)


@pytest.mark.parametrize("tier, stays", (("window", False), ("verdict", False), ("member", True), ("explicit", True)))
def test_a_plan_matched_by_itself_with_another_purchase_does_not_stay_with_the_trade(broker, tier, stays):
    """On the day of connecting the history comes in parts: behind the sale stood a purchase of three weeks ago, and then one of three months
    ago. The plan written for the first is none for the second; one that the member chose, or that names the trade, is."""
    broker.syncs(record("b2", "BUY", 100, 50.0, at(20)), record("s", "SELL", 100, 55.0, at(2)))
    was, = broker.shares()
    run("INSERT INTO j2_trade_plan_links (user_id, trade_ref, symbol, source_kind, match_tier, note_id, plan_as_of, plan_json, matched_at)"
        " VALUES ('u1', ?, 'NVDA', 'note', ?, 'n1', ?, '{}', ?)", trade_refs.trade_ref_for_row(was), tier, at(22), at(1))
    broker.syncs(record("b1", "BUY", 100, 40.0, at(90)), full=True)
    now, = broker.shares()
    assert (now["id"], now["entry_price"]) == (was["id"], 40.0)
    assert [r["trade_ref"] for r in run("SELECT trade_ref FROM j2_trade_plan_links")] == [trade_refs.trade_ref_for_row(now)] * stays


def _notes_about(trade):
    conn = auth_db.get_connection()
    try:
        return note_trade_links.notes_linked_to_trade(conn, "u1", trade["id"], "equity_trade")
    finally:
        conn.close()


def test_a_note_about_the_second_of_two_fills_is_listed_on_the_one_trade(broker):
    broker.looks(order("b", "BUY", 10, 3.0, at(1, "10:30")), order("s1", "SELL", 6, 5.0, at(1, "15:00")), order("s2", "SELL", 4, 5.0, at(1, "15:00")))
    big, small = broker.shares()
    write_on(big, setup="Flag")
    run("INSERT INTO j2_note_embeds (note_id, user_id, position, widget_id, trade_ref, trade_ref_type) VALUES ('n1', 'u1', 0, 'trade', ?, 'equity_trade')",
        small["id"])
    broker.syncs(record("r1", "BUY", 10, 3.0, day(1)), record("r2", "SELL", 10, 5.0, day(1)))
    now, = broker.shares()
    assert _notes_about(now) == ["n1"]


@pytest.mark.parametrize("statement", ("UPDATE j2_trade_former_refs SET trade_ref = 'c'", "DELETE FROM j2_trade_former_refs"))
def test_the_former_names_of_a_trade_are_found_by_an_index(broker, statement):
    """Asked for every trade that is replaced or deleted, with the database locked: after a new link that is thousands."""
    plan = " ".join(r["detail"] for r in run(f"EXPLAIN QUERY PLAN {statement} WHERE user_id = 'u1' AND trade_ref = 'b'"))
    assert "trade_ref=?" in plan


def test_neighbours_keep_what_is_theirs(broker):
    """Another member's trade and the member's other account hold the same contract on the same day."""
    others = [Broker("u2", "S2"), Broker("u1", "S3")]
    everyone = [broker, *others]
    for i, b in enumerate(everyone):
        b.looks(*_trip(f"o{i}", 1))
        write_on(b.options()[0], setup=f"mine {i}")
    ids = [b.options()[0]["id"] for b in everyone]
    broker.syncs(*_trip("r", 1, what=record, when=day))
    assert [(o["id"], o["setup"]) for b in everyone for o in b.options()] == [(ident, f"mine {i}") for i, ident in enumerate(ids)]
    assert len({o["external_id"] for b in everyone for o in b.options()}) == 3


# ── ended by hand first ───────────────────────────────────────────────────────

def _held(broker, contract, days_ago=9, **words):
    broker.syncs(record("open", "OPEN", 2, 3.0, at(days_ago), contract=contract))
    o, = broker.options()
    assert o["status"] == "open"
    if words:
        write_on(o, **words)
    return o


@pytest.mark.parametrize("ending", ("OPTIONEXPIRATION", "OPTIONASSIGNMENT", "OPTIONEXERCISE", "SELL", "SELL, rolled"))
def test_ended_by_hand_it_stays_the_same_trade_when_the_broker_books_it(broker, ending):
    """Closed as expired on its last day, a Friday; the broker books it on the Saturday, or says that it was assigned, or sold after all."""
    o = _held(broker, LAST_DAY, setup="Flag", notes="the plan")
    options_service.mark_expired("u1", o["id"]) if "SELL" not in ending else options_service.close_strategy(
        "u1", o["id"], {"exitPrices": {"0": 1.0}, "exitDate": on(6), "status": "rolled" if "rolled" in ending else "closed"})
    review(o)
    was, = broker.options()
    assert was["status"] != "open"
    if "SELL" in ending:
        booked = record("end", "CLOSE", 2, 1.1, at(5), contract=LAST_DAY)
    else:
        booked = {**record("end", "CLOSE", 2, 0, day(4), contract=LAST_DAY), "type": ending, "option_type": None}
    broker.syncs(booked)
    now, = broker.options()
    assert (now["id"], now["setup"], now["notes"]) == (o["id"], "Flag", "the plan")
    assert now["external_id"] != was["external_id"] and reviews() == {(o["id"], "held too long")}
    assert broker.syncs() and [r["id"] for r in broker.options()] == [o["id"]]


WRITTEN = {"BUY_TO_OPEN": "SELL_TO_OPEN", "SELL_TO_CLOSE": "BUY_TO_CLOSE", "BUY": "SELL", "SELL": "BUY"}


def _written(act):
    """The same the other way round: sold first, and bought back."""
    return {**act, **{k: WRITTEN[act[k]] for k in ("type", "action", "option_type") if act.get(k)}}


@pytest.mark.parametrize("way", (dict, _written), ids=("bought", "written"))
@pytest.mark.parametrize("pieces", ((3,), (2, 1)), ids=("booked in one", "booked in two"))
def test_an_end_the_member_gave_holds_until_the_broker_books_one(broker, way, pieces):
    """Bought on its last day and marked as expired that evening. The night's sync brought the record of the purchase alone: the trade was open
    again, and gone the moment the broker listed nothing, until its end was booked days later."""
    today = {**CALL, "expiration_date": on(1)}
    broker.looks(way(order("o", "OPEN", 3, 3.0, at(1), contract=today)))
    o, = broker.options()
    write_on(o, setup="Flag", notes="the plan")
    options_service.close_strategy("u1", o["id"], {"exitPrices": {"0": 0.1}, "exitDate": on(1), "status": "expired", "exitFees": 3.0})
    made = broker.options()[0]["pnl_dollar"]
    broker.syncs(*[way(record(f"r{i}", "OPEN", units, 3.0, at(1), contract=today)) for i, units in enumerate(pieces)])
    for _ in range(2):
        now = broker.options()
        assert [(r["status"], r["qty"], r["exit_price"], r["exit_fees"], r["setup"], r["trading_day_et"]) for r in now] == [
            ("expired", units, 0.1, units, "Flag", on(1)) for units in pieces]
        assert round(sum(r["pnl_dollar"] for r in now), 2) == made and (now[0]["id"], now[0]["notes"]) == (o["id"], "the plan")
        assert _lists(broker) == []
        broker.syncs()
    broker.syncs({**record("end", "CLOSE", 3, 0, day(0), contract=today), "type": "OPTIONEXPIRATION", "option_type": None})
    now = broker.options()
    assert [(r["status"], r["qty"], r["exit_price"], r["setup"], r["trading_day_et"]) for r in now] == [("expired", units, 0, "Flag", on(0)) for units in pieces]
    assert (now[0]["id"], now[0]["notes"]) == (o["id"], "the plan")


@pytest.mark.parametrize("price, clock", ((3.01, "10:30"), (3.0, "11:45")), ids=("at another price", "at another hour"))
def test_an_end_the_member_gave_holds_when_the_purchase_is_booked_otherwise(broker, price, clock):
    broker.looks(order("o", "OPEN", 2, 3.0, at(6), contract=LAST_DAY))
    o, = broker.options()
    options_service.mark_expired("u1", o["id"])
    broker.syncs(record("r", "OPEN", 2, price, at(6, clock), contract=LAST_DAY))
    assert [(r["id"], r["status"], round(r["pnl_dollar"], 2)) for r in broker.options()] == [(o["id"], "expired", round(-200 * price, 2))]


def test_ended_by_hand_as_one_and_booked_in_two_sales(broker):
    """Neither sale has the number of the trade: it found no successor, and the setup and the notes were gone."""
    o = _held(broker, CALL, setup="Flag", notes="the plan")
    _by_hand(o)
    broker.syncs(record("s1", "CLOSE", 1, 4.0, at(2)), record("s2", "CLOSE", 1, 5.0, at(1)))
    now = broker.options()
    assert [(r["status"], r["qty"], r["exit_price"], r["setup"]) for r in now] == [("closed", 1, 4.0, "Flag"), ("closed", 1, 5.0, "Flag")]
    assert [r["notes"] for r in now if r["id"] == o["id"]] == [r["notes"] for r in now if r["notes"]] == ["the plan"]


def test_first_seen_in_the_list_ended_by_hand_and_booked_in_two_sales_it_is_there_once(broker):
    _lists(broker, _holding(CALL, 5))
    o, = broker.options()
    write_on(o, setup="Flag", entry_date=at(5))
    _by_hand(o)
    broker.syncs(record("open", "OPEN", 5, 3.0, at(30)), record("s1", "CLOSE", 2, 4.5, at(2)), record("s2", "CLOSE", 3, 5.0, at(1)))
    assert _seen(broker) == [("closed", 2, "bkopt"), ("closed", 3, "bkopt")] and {r["setup"] for r in broker.options()} == {"Flag"}


def _two_lots(broker):
    broker.syncs(record("o1", "OPEN", 2, 3.0, at(9)), record("o2", "OPEN", 2, 3.5, at(8)))
    return broker.options()


@pytest.mark.parametrize("price", (5.0, 4.9))
def test_two_lots_and_one_sale_are_not_two_endings(broker, price):
    """The member closes the newer one by hand; the broker's record of that sale ends the older, first in, first out. Both had ended, and the
    sale counted twice."""
    older, newer = _two_lots(broker)
    _by_hand(newer)                                                # sold today at 5.00, as the member says
    review(newer, "sold into strength")
    broker.syncs(record("s", "CLOSE", 2, price, at(1)))
    for _ in range(2):
        assert _lists(broker, _holding(CALL, 2)) == []
        assert [(r["id"], r["status"], r["exit_price"]) for r in broker.options()] == [(older["id"], "closed", price), (newer["id"], "open", None)]
        assert reviews() == {(older["id"], "sold into strength")}
        broker.syncs()


@pytest.mark.parametrize("price", (5.0, 4.5), ids=("the same sale", "another one"))
def test_a_sale_counted_twice_by_the_version_before(broker, price):
    """The same, but the broker had booked the sale before 2026-12-31, when both stayed ended. Then the record of the newer one's purchase comes,
    and names another minute: that one is still held. A sale at another price is not the one the member had put down."""
    broker.syncs(record("o1", "OPEN", 2, 3.0, at(9)))
    broker.looks(order("o2", "OPEN", 2, 3.5, at(2)))
    newer = next(r for r in broker.options() if r["entry_price"] == 3.5)
    write_on(newer, setup="Flag")
    broker.syncs(record("s", "CLOSE", 2, price, at(1)))
    _by_hand(newer)
    run("UPDATE j2_option_strategies SET ended_by_member = NULL")
    broker.syncs(record("o2", "OPEN", 2, 3.5, at(2, "11:45")))
    assert [(r["entry_price"], r["status"], r["exit_price"], r["setup"]) for r in broker.options()] == [
        (3.0, "closed", price, None), (3.5, "open", None, "Flag") if price == 5.0 else (3.5, "closed", 5.0, "Flag")]


def test_two_lots_and_two_sales_are_two_endings(broker):
    """One sale put down by hand, and the next day another, which the look saw at once: it is not the record of the first."""
    _older, newer = _two_lots(broker)
    _by_hand(newer, days_ago=2, price=5.0)
    broker.looks(order("s2", "CLOSE", 2, 5.5, at(1)))
    assert [(r["status"], r["entry_price"], r["exit_price"]) for r in broker.options()] == [("closed", 3.0, 5.5), ("closed", 3.5, 5.0)]
    broker.syncs(record("r1", "CLOSE", 2, 5.0, at(2)), record("r2", "CLOSE", 2, 5.5, at(1)))
    assert [(r["status"], r["entry_price"], r["exit_price"]) for r in broker.options()] == [("closed", 3.0, 5.0), ("closed", 3.5, 5.5)]


@pytest.mark.parametrize("way, ending, status, sign", ((_written, "OPTIONASSIGNMENT", "assigned", 1), (dict, "OPTIONEXERCISE", "closed", -1)),
                         ids=("written and assigned", "bought and exercised"))
def test_a_part_assigned_ends_that_part_only(broker, way, ending, status, sign):
    """Three of ten: all ten had ended, and the record of the other seven found nothing open and was thrown away."""
    broker.syncs(way(record("w", "OPEN", 10, 2.0, at(9))), {**record("a", "CLOSE", 3, 0, day(2)), "type": ending, "option_type": None})
    assert _lists(broker, _holding(CALL, -7 * sign)) == []
    assert [(r["status"], r["qty"], r["pnl_dollar"]) for r in broker.options()] == [(status, 3, 600.0 * sign), ("open", 7, None)]
    broker.syncs(way(record("b", "CLOSE", 7, 1.5, at(1))))
    assert [(r["status"], r["qty"], r["pnl_dollar"]) for r in broker.options()] == [(status, 3, 600.0 * sign), ("closed", 7, 350.0 * sign)]


def test_a_sale_that_was_never_booked_did_not_end_it(broker):
    """The other way to an open trade in place of an ended one: the day's fill is given up, and nobody else said that it was sold."""
    broker.looks(*_trip("one", 5))
    assert _seen(broker) == [("closed", 2, "bkopt")]
    broker.syncs(record("r-one", "OPEN", 2, 3.0, at(5)), record("x", "BUY", 1, 1.0, at(0), stock="AMD"))
    assert _seen(broker) == [("open", 2, "bkopt")]


@pytest.mark.parametrize("opened, made", ((lambda act: act, -600.0), (lambda act: _written(act), 600.0)))
def test_linked_again_what_the_member_ended_stays_ended(broker, opened, made):
    """A sold option without a second leg has no R, and its name was the old link's: nothing told that the member had ended it."""
    broker.syncs(opened(record("open", "OPEN", 2, 3.0, at(9), contract=LAST_DAY)))
    o, = broker.options()
    options_service.mark_expired("u1", o["id"])
    broker.syncs(*broker.links_again(), full=True)
    now, = broker.options()
    assert (now["id"], now["status"], now["pnl_dollar"]) == (o["id"], "expired", made)


def test_two_sold_on_the_last_day_and_two_expired_are_two_endings(broker):
    broker.syncs(record("o1", "OPEN", 2, 3.0, at(20), contract=LAST_DAY), record("o2", "OPEN", 2, 3.5, at(19), contract=LAST_DAY))
    _older, newer = broker.options()
    options_service.mark_expired("u1", newer["id"])
    broker.syncs(record("s", "CLOSE", 2, 0.1, at(5, "14:00"), contract=LAST_DAY))
    assert [(r["status"], r["entry_price"], round(r["pnl_dollar"] or 0, 2)) for r in broker.options()] == [("closed", 3.0, -580.0), ("expired", 3.5, -700.0)]


def test_linked_again_an_option_marked_as_expired_stays_so(broker):
    """Some brokers never book that an option has expired. The new link builds every trade anew, and this one from its opening alone."""
    o = _held(broker, LAST_DAY, setup="Flag")
    options_service.mark_expired("u1", o["id"])
    broker.syncs(*broker.links_again(), full=True)
    now, = broker.options()
    assert (now["id"], now["status"], now["setup"], now["pnl_dollar"]) == (o["id"], "expired", "Flag", -600.0) and now["external_id"] != o["external_id"]


@pytest.mark.parametrize("option", (True, False))
def test_a_sale_nobody_saw_of_what_was_bought_that_morning(broker, option):
    """At a broker that sends the day alone. The purchase was seen and has its time; the sale stood before it, at midnight: the option trade was
    missing, and the shares had been sold short."""
    broker.looks(*_trip("one", 1, option=option)[:1])
    broker.syncs(*_trip("r-one", 1, option=option, what=record, when=day))
    row, = broker.options() if option else broker.shares()
    assert (row["entry_price"], row["exit_price"], row["status"] if option else row["side"]) == (3.0, 5.0, "closed" if option else "Long")


@pytest.mark.parametrize("stop, kept", ((5.0, 3.0), (2.5, 2.5)), ids=("a placeholder", "the member's own"))
def test_a_long_that_was_read_as_a_short_keeps_what_was_written_on_it(broker, stop, kept):
    """As the journals have them from before: sold at 5, "bought back" at 3. The next sync reads it the right way round."""
    broker.looks(*_trip("one", 1, option=False)[:1])
    broker.syncs(*_trip("r-one", 1, option=False, what=record, when=day))
    row, = broker.shares()
    write_on(row, external_id="as it was", side="Short", entry_price=5.0, exit_price=3.0, original_stop=stop, setup="Flag", notes="the plan",
             entry_date=row["exit_date"], exit_date=row["entry_date"])
    broker.syncs()
    now, = broker.shares()
    assert (now["id"], now["side"], now["entry_price"], now["exit_price"]) == (row["id"], "Long", 3.0, 5.0)
    assert (now["setup"], now["notes"], now["original_stop"]) == ("Flag", "the plan", kept)


def test_sold_in_part_both_parts_keep_the_setup_and_the_open_one_is_the_trade_it_was(broker):
    o = _held(broker, CALL, setup="Flag", notes="the plan")
    broker.looks(order("half", "CLOSE", 1, 5.0, at(1)))
    now = broker.options()
    assert [(r["status"], r["qty"], r["setup"]) for r in now] == [("closed", 1, "Flag"), ("open", 1, "Flag")]
    assert now[1]["id"] == o["id"] and [r["notes"] for r in now] == [None, "the plan"]


# ── gone before its successor came ────────────────────────────────────────────

def told_to_strangers():
    """What the public page says: (how many trades, how many of them a broker reported)."""
    run("CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT, password_hash TEXT, display_name TEXT)")
    if not run("SELECT 1 FROM users WHERE id = 'u1'"):
        run("INSERT INTO users (id, email, password_hash, display_name) VALUES ('u1', 'u1@x.com', 'x', 'Pat')")
    stats = public_profile.track_record(public_profile.create_or_rotate("u1", options=True)["token"])["stats"]
    return stats["tradeCount"], stats["brokerTradeCount"]


def _holding(contract, units=2, average=3.0):
    return {"symbol": {"option_symbol": {**contract, "ticker": "NVDA"}}, "units": units, "price": 4.0, "average_purchase_price": round(100 * average, 4),
            "currency": {"code": "USD"}}


def test_an_option_the_broker_no_longer_holds_waits_for_its_closing_record(broker):
    o = _held(broker, CALL, setup="Flag", notes="the plan")
    review(o)
    option_reconstruct.reconcile_option_holdings("u1", broker.ba, [_holding(CALL)])
    assert [r["id"] for r in broker.options()] == [o["id"]]
    option_reconstruct.reconcile_option_holdings("u1", broker.ba, [_holding({**CALL, "strike_price": 210.0})])      # sold; the record is on its way
    assert o["id"] not in {r["id"] for r in broker.options()}
    broker.syncs(record("sold", "CLOSE", 2, 5.0, at(1)))
    now, = [r for r in broker.options() if r["strike"] == 200]
    assert (now["id"], now["status"], now["setup"], now["notes"]) == (o["id"], "closed", "Flag", "the plan") and reviews() == {(o["id"], "held too long")}
    assert run("SELECT COUNT(*) AS n FROM j2_broker_trades_aside")[0]["n"] == 0


def test_an_option_first_seen_in_the_brokers_list_becomes_the_one_its_records_tell(broker):
    option_reconstruct.reconcile_option_holdings("u1", broker.ba, [_holding(CALL)])
    carried, = broker.options()
    assert carried["external_id"].startswith("bkoptpos:")
    write_on(carried, setup="Flag", notes="the plan")
    review(carried)
    broker.syncs(record("open", "OPEN", 2, 3.0, at(30)))
    option_reconstruct.reconcile_option_holdings("u1", broker.ba, [_holding(CALL)])
    now, = broker.options()
    assert (now["id"], now["setup"], now["notes"]) == (carried["id"], "Flag", "the plan") and now["external_id"].startswith("bkopt:")
    assert reviews() == {(carried["id"], "held too long")}


def test_what_was_written_on_the_row_from_the_list_goes_to_the_new_purchase_alone(broker):
    """Three held for a month, and the list says five: the other two get a row of their own, until the record of their purchase comes. Its setup
    went to both, and the month-old one got its id, so that a review of that one named nothing."""
    broker.syncs(record("old", "OPEN", 3, 3.0, at(30)))
    old, = broker.options()
    review(old)
    _lists(broker, _holding(CALL, 5))
    more = next(r for r in broker.options() if r["external_id"].startswith("bkoptpos:"))
    write_on(more, setup="Flag")
    broker.syncs(record("new", "OPEN", 2, 4.0, at(1)))
    _lists(broker, _holding(CALL, 5))
    assert [(r["qty"], r["id"], r["setup"]) for r in broker.options()] == [(3, old["id"], None), (2, more["id"], "Flag")]
    assert reviews() == {(old["id"], "held too long")}


def test_what_stands_on_the_row_from_the_list_does_not_move_to_a_later_purchase(broker):
    """Two held, their records are not here. Two more are bought, and the next list does not know them yet."""
    _lists(broker, _holding(CALL))
    old, = broker.options()
    write_on(old, setup="Flag", notes="the plan", entry_date=at(5))    # first seen five days ago
    broker.looks(order("more", "OPEN", 2, 4.0, at(1, "15:30")))
    for units in (2, 4):
        assert _lists(broker, _holding(CALL, units)) == []
        assert [(r["id"] == old["id"], r["qty"], r["setup"]) for r in broker.options()] == [(True, 2, "Flag"), (False, 2, None)]


@pytest.mark.parametrize("setup, after", ((None, "Breakout"), ("Flag", "Flag")), ids=("the trade has none", "the trade has its own"))
def test_what_was_written_on_the_row_from_the_list_joins_what_the_trade_has(broker, setup, after):
    """The list left it out and named it again, so it got a row of its own; its record comes later. What stood on the trade already was kept,
    and what was written on the row, a review of it included, was gone."""
    broker.looks(order("o", "OPEN", 2, 3.0, at(6)))
    if setup:
        write_on(broker.options()[0], setup=setup)
    _lists(broker)
    assert broker.options() == []
    _lists(broker, _holding(CALL))
    row, = broker.options()
    write_on(row, setup="Breakout", notes="sell half at 5")
    review(row)
    broker.syncs(record("r", "OPEN", 2, 3.0, at(6)))
    _lists(broker, _holding(CALL))
    now, = broker.options()
    assert (now["external_id"].split(":")[0], now["setup"], now["notes"]) == ("bkopt", after, "sell half at 5") and reviews() == {(now["id"], "held too long")}


def test_a_position_the_list_had_cut_is_still_the_members_when_it_is_booked_whole(broker):
    """Two sold one after the other: the list said one, then none, and the record says two."""
    o = _held(broker, CALL, setup="Flag", notes="the plan")
    _lists(broker, _holding(CALL, 1))
    assert _seen(broker) == [("open", 1, "bkopt")]
    _lists(broker, _holding({**CALL, "strike_price": 210.0}))
    broker.syncs()                                                     # nothing new: it does not come back in between
    assert [r["strike"] for r in broker.options()] == [210]
    broker.syncs(record("sold", "CLOSE", 2, 5.0, at(1)))
    now, = [r for r in broker.options() if r["strike"] == 200]
    assert (now["id"], now["status"], now["qty"], now["setup"], now["notes"]) == (o["id"], "closed", 2, "Flag", "the plan")


def test_what_the_list_had_cut_is_given_back_when_it_names_all_of_it(broker):
    o = _held(broker, CALL, setup="Flag")
    _lists(broker, _holding(CALL, 1))
    broker.looks(order("more", "OPEN", 1, 4.0, at(1, "15:30")))
    assert _lists(broker, _holding(CALL, 3)) == []
    assert [(r["qty"], r["broker_current_value"], r["setup"]) for r in broker.options()] == [(2, 800.0, "Flag"), (1, 400.0, None)]
    assert broker.options()[0]["id"] == o["id"]


def _row(broker, contract=CALL, units=2, seen=None, average=3.0, **words):
    """An option that the list brings before any record of it has come, first seen at `seen`."""
    _lists(broker, _holding(contract, units, average))
    row = next(o for o in broker.options() if o["external_id"].startswith("bkoptpos:") and o["status"] == "open")
    write_on(row, **words, **({"entry_date": seen} if seen else {}))
    return row


@pytest.mark.parametrize("booked", (at, day))
def test_first_seen_in_the_list_and_bought_and_sold_in_one_nights_records(broker, booked):
    """Any day trade at a broker whose fills we do not see: its records come together, and the list has nothing more to say."""
    row = _row(broker, seen=at(1, "14:00"), setup="Flag", notes="the plan")
    review(row)
    broker.syncs(record("o", "OPEN", 2, 3.0, booked(1)), record("c", "CLOSE", 2, 5.0, at(1, "15:30") if booked is at else day(1)))
    _lists(broker)
    now, = broker.options()
    assert (now["id"], now["status"], now["pnl_dollar"], now["setup"], now["notes"]) == (row["id"], "closed", 400.0, "Flag", "the plan")
    assert reviews() == {(now["id"], "held too long")}


@pytest.mark.parametrize("price", (3.0, 3.4))
def test_first_seen_in_the_list_and_run_out_before_its_records_came_it_counts_once(broker, price):
    """It stood open beside its own ended trade, and "Close as expired" counted the loss a second time. `price`: the list has the average of
    all purchases; at another one only the next list lets the row go."""
    _row(broker, LAST_DAY, seen=at(6))
    broker.syncs(record("open", "OPEN", 2, price, at(9), contract=LAST_DAY),
                 {**record("end", "CLOSE", 2, 0, day(4), contract=LAST_DAY), "type": "OPTIONEXPIRATION", "option_type": None})
    _lists(broker)
    assert [(o["status"], o["pnl_dollar"]) for o in broker.options()] == [("expired", -200 * price)]


def test_a_list_that_was_behind_brought_it_and_then_it_ran_out(broker, monkeypatch):
    """Three were sold, one of them bought when nobody looked, and the list still had all three. After the last day no list says more, and the
    row stood open for good, beside its own three. Its number and its average price tell which they are."""
    broker.looks(order("a", "OPEN", 2, 3.0, at(2)), order("s", "CLOSE", 3, 5.0, at(1, "12:00")))
    run("UPDATE j2_option_strategies SET closed_at = ?, updated_at = ?", at(9), at(9))      # so long ago that the list cannot mean them
    _lists(broker, {**_holding(CALL, 3), "average_purchase_price": 310.0})
    run("UPDATE j2_option_strategies SET closed_at = ? WHERE status != 'open'", at(1, "12:00"))
    write_on(next(o for o in broker.options() if o["status"] == "open"), entry_date=at(1, "14:00"), notes="the plan")
    monkeypatch.setattr(timeutil, "is_over", lambda _day: True)
    _lists(broker)                                           # nothing is known of the third one yet: it stands
    assert [o["qty"] for o in broker.options() if o["status"] == "open"] == [3]
    broker.syncs(record("b", "OPEN", 1, 3.3, at(1, "11:00")))
    _lists(broker)
    assert [(o["status"], o["qty"], o["entry_price"]) for o in broker.options()] == [("closed", 2, 3.0), ("closed", 1, 3.3)]
    assert sorted(o["notes"] or "" for o in broker.options()) == ["", "the plan"]


def test_run_out_and_booked_for_fewer_the_rest_still_stands(broker):
    """No list says any more what is left of it: the row goes only for a trade of so many."""
    _row(broker, LAST_DAY, units=5, seen=at(6), setup="Flag")
    broker.syncs(*_trip("some", 9, bought=3.4, contract=LAST_DAY, what=record, when=day), record("open", "OPEN", 2, 3.4, at(8), contract=LAST_DAY))
    _lists(broker)
    assert ("open", 5, "Flag") in [(o["status"], o["qty"], o["setup"]) for o in broker.options()]


def test_what_was_written_the_first_evening_stays_when_more_is_bought_before_its_record_comes(broker):
    """The row went on standing beside the first purchase, for the second one, and when that was booked nothing was left to take the words."""
    _row(broker, seen=at(3, "20:05"), setup="Flag", notes="the plan")
    broker.syncs(record("first", "OPEN", 2, 3.0, at(3)))          # the next night its record, and two more in the list already
    _row(broker, units=4, seen=at(2, "20:05"))
    broker.syncs(record("second", "OPEN", 2, 4.0, at(2)))
    _lists(broker, _holding(CALL, 4))
    assert [(o["entry_price"], o["qty"], o["setup"], o["notes"]) for o in broker.options()] == [(3.0, 2, "Flag", "the plan"), (4.0, 2, None, None)]


@pytest.mark.parametrize("sold", (False, True))
def test_of_two_purchases_the_row_is_the_one_at_its_price(broker, sold):
    """Both were there by then, and come with one night's records."""
    _row(broker, seen=at(2, "20:05"), setup="Flag")
    broker.syncs(record("a", "OPEN", 2, 3.0, at(4)), record("b", "OPEN", 2, 4.0, at(3)), *([record("s", "CLOSE", 2, 5.0, at(1))] if sold else []))
    assert [(o["entry_price"], o["status"], o["setup"]) for o in broker.options()] == [(3.0, "closed" if sold else "open", "Flag"), (4.0, "open", None)]


@pytest.mark.parametrize("bought, ended", ((at(0), None), (at(9), at(7)), (day(0), None)))
def test_bought_later_or_over_long_before_it_is_not_what_the_row_stood_for(broker, bought, ended):
    row = _row(broker, seen=at(2, "20:05") if bought != day(0) else at(3, "20:05"), setup="Flag")
    broker.syncs(record("a", "OPEN", 2, 3.0, bought), *([record("s", "CLOSE", 2, 5.0, ended)] if ended else []))
    assert [(o["id"] == row["id"], o["setup"]) for o in broker.options() if o["external_id"].startswith("bkoptpos:")] == [(True, "Flag")]
    assert [o["setup"] for o in broker.options() if not o["external_id"].startswith("bkoptpos:")] == [None]


def test_the_records_of_a_part_leave_the_row_for_the_rest(broker):
    row = _row(broker, units=4, seen=at(1, "14:00"), setup="Flag")
    broker.syncs(*_trip("part", 1, what=record))
    assert [(o["status"], o["qty"], o["id"] == row["id"]) for o in broker.options()] == [("closed", 2, False), ("open", 4, True)]
    _lists(broker, _holding(CALL, 2))
    assert [(o["status"], o["qty"], o["setup"], o["id"] == row["id"]) for o in broker.options()] == [("closed", 2, "Flag", False), ("open", 2, "Flag", True)]


def test_booked_as_more_than_the_list_still_had_it_is_that_trade(broker):
    """Two of five were sold, and the list knew it before the records did."""
    row = _row(broker, units=3, seen=at(1, "20:05"), setup="Flag")
    broker.syncs(record("o", "OPEN", 5, 3.0, at(3)))
    now, = broker.options()
    assert (now["id"], now["qty"], now["setup"], now["external_id"].split(":")[0]) == (row["id"], 5, "Flag", "bkopt")


def test_what_was_written_on_the_stand_in_joins_a_trade_the_list_had_named_before(broker):
    """A list left the contract out once, and the next one named it again: for a day a row stands in for the trade."""
    broker.syncs(record("o", "OPEN", 2, 3.0, at(6)))
    _lists(broker, _holding(CALL))
    write_on(broker.options()[0], setup="Flag")
    _lists(broker)
    assert broker.options() == []
    broker.syncs()
    review(_row(broker, setup="Breakout", notes="sell half at 5"))
    broker.syncs()
    _lists(broker, _holding(CALL))
    now, = broker.options()
    assert (now["external_id"].split(":")[0], now["setup"], now["notes"]) == ("bkopt", "Flag", "sell half at 5")
    assert reviews() == {(now["id"], "held too long")}


def test_what_the_row_was_given_goes_along_when_the_list_has_dropped_the_trade_too(broker):
    """Its opening is booked, its sale is not yet, and the list names it no more: the words wait with the trade, not with the row."""
    _row(broker, seen=at(1, "14:00"), setup="Flag")
    broker.syncs(record("o", "OPEN", 3, 3.4, day(1)))
    _lists(broker)
    assert broker.options() == []
    broker.syncs(record("c", "CLOSE", 3, 5.0, day(1)))
    assert [(o["status"], o["setup"]) for o in broker.options()] == [("closed", "Flag")]


@pytest.mark.parametrize("listed", (3, 6))
def test_as_many_at_another_price_are_not_the_ones_the_row_stood_for(broker, listed):
    """The record names the day alone, and the row was first seen the evening before: a purchase of that day, or the row's own by the day it
    settled? The row has the price of its own."""
    run("UPDATE j2_broker_accounts SET holdings_synced_at = ?", at(1, "09:00") if listed == 3 else at(0, "03:00"))
    row = _row(broker, units=3, seen=at(2, "20:30"), notes="the plan")
    broker.syncs(record("later", "OPEN", 3, 3.4, day(1)))
    _lists(broker, _holding(CALL, listed))
    assert sorted((o["qty"], o["entry_price"], o["notes"]) for o in broker.options()) == [(3, 3.0, "the plan"), (3, 3.4, None)]
    broker.syncs(record("own", "OPEN", 3, 3.0, day(2)))
    _lists(broker, _holding(CALL, 6))
    assert [(o["entry_price"], o["notes"], o["id"] == row["id"]) for o in broker.options()] == [(3.0, "the plan", True), (3.4, None, False)]


def _held_and_ended(broker, *what):
    return sorted((o["entry_price"], o["qty"], o["status"], *(o[w] for w in what)) for o in broker.options())


def test_a_list_that_still_names_what_was_sold_leaves_no_trade_that_never_was(broker):
    """One was sold, and the list goes on naming it; two were bought that nobody saw: it says three. With the record of the two the row from the
    list was cut to one. That one never was, and what was written on it was lost when the list forgot the sale."""
    broker.syncs(record("o", "OPEN", 1, 3.0, at(9)), record("c", "CLOSE", 1, 3.5, at(1, "10:05")))
    row = _row(broker, units=3, average=3.2, seen=at(1, "20:30"), setup="Flag", notes="the plan")
    review(row)
    broker.syncs(record("o2", "OPEN", 2, 3.3, at(1, "11:00")))
    assert _lists(broker, _holding(CALL, 3, 3.2)) == []
    assert _held_and_ended(broker, "setup", "notes") == [(3.0, 1, "closed", None, None), (3.3, 2, "open", "Flag", "the plan")]
    assert reviews() == {(row["id"], "held too long")} and broker.options()[1]["id"] == row["id"]


def test_a_row_of_a_list_that_was_behind_does_not_outlive_the_contract(broker, monkeypatch):
    """Three that had been sold and two that nobody had seen: five, at the price of all. The next list names three of them. The row was cut to
    three, at the old price nothing explained it any more, and it stood on as an open option after the contract had run out."""
    broker.syncs(record("o", "OPEN", 3, 3.0, at(4)), record("c", "CLOSE", 3, 3.5, at(3)))
    _row(broker, units=5, average=3.12, seen=at(2, "20:30"), notes="the plan")
    broker.syncs(record("o2", "OPEN", 2, 3.3, at(2, "11:00")), record("c2", "CLOSE", 2, 3.6, at(1, "11:00")))
    _lists(broker, _holding(CALL, 3, 3.2))
    monkeypatch.setattr(timeutil, "is_over", lambda _day: True)
    _lists(broker)
    assert _held_and_ended(broker, "notes") == [(3.0, 3, "closed", None), (3.3, 2, "closed", "the plan")]


def test_the_price_of_the_list_tells_that_a_purchase_is_not_on_it_yet(broker):
    """The day alone, and a row from the list that any of the purchases may have been. The list has one that was sold and two that are held: the
    two bought last were counted among its three, and of the other two one was gone until the next list."""
    broker.syncs(record("a", "OPEN", 1, 3.0, day(5)), record("as", "CLOSE", 1, 3.5, day(4)))
    row = _row(broker, units=2, average=3.05, seen=at(3, "20:30"), notes="the plan")      # the one that was sold, and one nobody saw
    broker.syncs(record("b", "OPEN", 1, 3.1, day(3)), record("bs", "CLOSE", 1, 3.6, day(2)), record("c", "OPEN", 2, 3.2, day(2)), record("d", "OPEN", 2, 3.4, day(1)))
    assert _lists(broker, _holding(CALL, 3, (3.1 + 2 * 3.2) / 3)) == []
    assert _held_and_ended(broker, "notes") == [(3.0, 1, "closed", None), (3.1, 1, "closed", "the plan"), (3.2, 2, "open", None), (3.4, 2, "open", None)]
    assert next(o["id"] for o in broker.options() if o["notes"]) == row["id"]
    named = {o["entry_price"]: o["broker_mark_synced_at"] is not None for o in broker.options() if o["status"] == "open"}
    assert named == {3.2: True, 3.4: False}


def test_a_list_that_says_what_it_said_before_knows_of_no_new_purchase(broker):
    """First seen in the list, and two purchases the next day at a broker that writes the day alone. The list of that morning has the one, as the
    evening before. A purchase of the day was taken for it, cut to its number, and had its note."""
    row = _row(broker, units=1, average=3.06, seen=at(2, "20:30"), notes="the plan")
    run("UPDATE j2_broker_accounts SET holdings_synced_at = ?", at(1, "09:00"))
    broker.syncs(record("b", "OPEN", 3, 3.3, day(1)), record("c", "OPEN", 2, 3.5, day(1)))
    assert _lists(broker, _holding(CALL, 1, 3.06)) == []
    assert _held_and_ended(broker, "notes") == [(3.06, 1, "open", "the plan"), (3.3, 3, "open", None), (3.5, 2, "open", None)]
    broker.syncs(record("a", "OPEN", 1, 3.06, day(2)))
    assert next(o["id"] for o in broker.options() if o["external_id"].startswith("bkopt:") and o["notes"]) == row["id"]


def test_what_only_the_list_knows_was_bought_at_what_makes_its_average(broker):
    """Two at 1.00 last week, three more at 2.00 today, and the list says five at 1.60. The three stood here at 1.60; and one more at another price
    left the price as it was."""
    broker.syncs(record("old", "OPEN", 2, 1.0, at(9)))
    for units, average, own in ((5, 1.6, (2.0, 3)), (6, 10.5 / 6, (2.125, 4)), (4, 6.5 / 4, (2.25, 2))):
        assert _lists(broker, _holding(CALL, units, average)) == []
        assert _held_and_ended(broker) == [(1.0, 2, "open"), (*own, "open")]
    _lists(broker, _holding(CALL, 3, 0.5))      # no price makes that average: a broker may reckon it in another way
    assert _held_and_ended(broker) == [(1.0, 2, "open"), (2.25, 1, "open")]


@pytest.mark.parametrize("write", (lambda ago, clock: at(ago, clock), lambda ago, clock: day(ago)), ids=("with the time", "with the day alone"))
def test_the_sale_of_the_next_day_some_cents_dearer_is_not_the_record_of_yesterdays(broker, write):
    """Nobody had seen it, and it was booked first: yesterday's sale was gone from the results until its own record came."""
    broker.syncs(record("b", "BUY", 3, 100.02, write(9, "14:55")))
    broker.looks(order("one", "SELL", 1, 100.11, at(2, "14:18")))      # not three days ago: from that hour on the fill is given up
    sold, = broker.shares()
    write_on(sold, setup="Flag")
    broker.syncs(record("two", "SELL", 1, 100.14, write(1, "14:08")))
    assert [(t["exit_price"], t["shares"], t["setup"]) for t in broker.shares()] == [(100.11, 1, "Flag"), (100.14, 1, None)]
    broker.syncs(record("r-one", "SELL", 1, 100.11, write(2, "14:18")))
    assert [(t["exit_price"], t["shares"], t["setup"]) for t in broker.shares()] == [(100.11, 1, "Flag"), (100.14, 1, None)]
    assert broker.shares()[0]["id"] == sold["id"]


def test_of_two_parts_of_one_sale_the_words_stay_with_the_one_that_is_left(broker):
    """Both out of one purchase. An older one was booked a night later and had its share of the sale: what was written went there."""
    broker.syncs(record("b", "OPEN", 3, 3.03, day(3)), record("s1", "CLOSE", 1, 3.30, day(3)), record("s2", "CLOSE", 1, 3.30, day(3)))
    for o in broker.options():
        if o["status"] != "open":
            write_on(o, setup="Flag", notes="the plan")
            break
    broker.syncs(record("older", "OPEN", 1, 3.00, day(4)))
    assert _held_and_ended(broker, "setup", "notes") == [(3.00, 1, "closed", None, None), (3.03, 1, "closed", "Flag", "the plan"), (3.03, 2, "open", None, None)]


@pytest.mark.parametrize("write", (lambda ago, clock: at(ago, clock), lambda ago, clock: day(ago)), ids=("with the time", "with the day alone"))
@pytest.mark.parametrize("how, price", (("expired", 0.0), ("closed", 5.0)))
def test_a_row_from_the_list_that_the_member_ended_becomes_the_purchases_it_stood_for(broker, write, how, price):
    """One was bought before the list named it first, two on the next day. The three stood open beside the row that had ended, and counted
    once more; and what was written went to the two."""
    row = _row(broker, units=1, average=3.18, seen=at(6, "20:30"), notes="the plan")
    _lists(broker, _holding(CALL, 3, 3.20))
    run("UPDATE j2_option_strategies SET listed_more_at = ?", at(5, "20:30"))
    options_service.close_strategy("u1", row["id"], {"exitPrices": {"0": price}, "exitDate": on(4), "status": how})
    lost = broker.options()[0]["pnl_dollar"]
    broker.syncs(record("one", "OPEN", 1, 3.18, write(6, "14:07")), record("two", "OPEN", 2, 3.21, write(5, "15:44")))
    for _ in range(2):
        assert _held_and_ended(broker, "exit_price", "notes") == [(3.18, 1, how, price, "the plan"), (3.21, 2, how, price, None)]
        assert round(sum(o["pnl_dollar"] for o in broker.options()), 2) == round(lost, 2)
        assert broker.options()[0]["id"] == row["id"]
        broker.syncs()


def test_other_purchases_do_not_end_with_a_row_that_the_member_ended(broker):
    """Three as well, but two were made since it was first seen, and they did not cost what the row did: another list may say what they are."""
    row = _row(broker, units=1, average=3.18, seen=at(6, "20:30"), notes="the plan")
    _lists(broker, _holding(CALL, 3, 3.20))
    options_service.close_strategy("u1", row["id"], {"exitPrices": {"0": 5.0}, "exitDate": on(4), "status": "closed"})
    broker.syncs(record("one", "OPEN", 1, 3.10, at(6)), record("two", "OPEN", 2, 3.15, at(5)))
    assert _held_and_ended(broker, "notes") == [(3.10, 1, "open", None), (3.15, 2, "open", None), (3.20, 3, "closed", "the plan")]


@pytest.mark.parametrize("units", (2, 1))
def test_a_purchase_of_the_next_day_at_a_cent_more_is_not_what_the_row_stood_for(broker, units):
    """Its record came first, with the day alone, and might have named the day it settled: the note on the row went to it."""
    broker.syncs(record("old", "OPEN", 2, 3.07, day(7)))
    _lists(broker, _holding(CALL, 2, 3.07))
    row = _row(broker, units=3, average=3.08, seen=at(5, "20:30"), notes="the plan")      # one more, at 3.10
    broker.syncs(record("next", "OPEN", units, 3.11, day(4)))
    assert _lists(broker, _holding(CALL, 3 + units, (6.14 + 3.10 + units * 3.11) / (3 + units))) == []
    broker.syncs(record("late", "OPEN", 1, 3.10, day(5)))
    assert _held_and_ended(broker, "notes") == [(3.07, 2, "open", None), (3.10, 1, "open", "the plan"), (3.11, units, "open", None)]
    assert next(o["id"] for o in broker.options() if o["notes"]) == row["id"]


def test_dated_by_the_day_it_settles_a_purchase_takes_the_place_of_its_row(broker):
    """Beside an older lot the row had the average of both. Of as many, at another price and with the next day's date, the record was taken for
    another purchase, and for a day three too many were held."""
    broker.syncs(record("old", "OPEN", 2, 1.0, at(9)))
    row = _row(broker, units=5, average=1.6, seen=at(1, "20:30"), notes="the plan")
    broker.syncs(record("new", "OPEN", 3, 2.0, day(0)))
    assert _held_and_ended(broker, "notes") == [(1.0, 2, "open", None), (2.0, 3, "open", "the plan")]
    assert next(o["id"] for o in broker.options() if o["notes"]) == row["id"]


@pytest.mark.parametrize("average", (3.1, 0.0))
def test_a_list_whose_price_fits_nothing_still_means_the_newest(broker, average):
    """One of three was sold. A broker that goes on reckoning with the average of all three, or gives none."""
    broker.syncs(record("a", "OPEN", 1, 3.0, at(9)), record("b", "OPEN", 1, 3.2, at(8)), record("c", "OPEN", 1, 3.1, at(7)))
    _lists(broker, _holding(CALL, 2, average))
    assert _held_and_ended(broker) == [(3.1, 1, "open"), (3.2, 1, "open")]


def test_a_list_that_named_more_later_leaves_nothing_standing_when_it_has_run_out(broker, monkeypatch):
    """One bought and seen in the list, two more the next day: the row stood for all three, then for the two. Both records came, the option ran
    out, and the row stood on beside them, because its first purchase was another one."""
    _row(broker, units=1, seen=at(9, "20:05"), setup="Flag")
    _lists(broker, _holding(CALL, 3))
    broker.syncs(record("first", "OPEN", 1, 3.0, at(9, "10:30")))
    _lists(broker, _holding(CALL, 3))
    monkeypatch.setattr(timeutil, "is_over", lambda _day: True)
    _lists(broker)
    assert sorted(o["qty"] for o in broker.options()) == [1, 2]      # of the second purchase nothing is known yet: the row stands
    broker.syncs(record("second", "OPEN", 2, 3.1, at(8, "11:00")))
    _lists(broker)
    assert [(o["entry_price"], o["qty"], o["setup"], o["external_id"].split(":")[0]) for o in broker.options()] == [
        (3.0, 1, "Flag", "bkopt"), (3.1, 2, None, "bkopt")]


def test_what_was_written_the_first_evening_stays_when_a_list_names_more_before_its_record_comes(broker):
    """One bought, and the list names it that evening. Two more the next day, and a sync lays that day's list beside it before any record has come."""
    _lists(broker, _holding(CALL, 1))
    row, = broker.options()
    write_on(row, setup="Flag", notes="the plan", entry_date=at(9, "20:05"))
    review(row)
    _lists(broker, _holding(CALL, 3))                                 # the row stands for three now
    broker.syncs(record("first", "OPEN", 1, 3.0, at(9, "10:30")))     # the record of the first one: a trade of fewer than the row
    _lists(broker, _holding(CALL, 3))
    broker.syncs(record("second", "OPEN", 2, 3.1, at(8, "11:00")))
    _lists(broker, _holding(CALL, 3))
    now = broker.options()
    assert [(o["entry_price"], o["qty"], o["setup"], o["notes"]) for o in now] == [(3.0, 1, "Flag", "the plan"), (3.1, 2, None, None)]
    assert reviews() == {(now[0]["id"], "held too long")}


@pytest.mark.parametrize("back", (100, 60), ids=("bought back whole", "bought back in part"))
def test_a_long_and_a_short_from_one_sale_keep_their_own_words(broker, back):
    """Sold 200 with 100 held: the long ends and a short begins at one price. The broker is linked again, so both are built anew."""
    broker.syncs(record("b", "BUY", 100, 30.0, at(9, "10:00")), record("s", "SELL", 200, 31.0, at(9, "11:00")),
                 record("c", "BUY", back, 30.5, at(9, "15:00")))
    first, second = broker.shares()
    assert (first["side"], second["side"]) == ("Long", "Short")
    write_on(first, setup="Flag", notes="the long", original_stop=29.0)
    write_on(second, setup="Fade", notes="the short")
    review(first, "about the long")
    broker.syncs(*broker.links_again(), full=True)
    now = broker.shares()
    assert [(t["side"], t["setup"], t["notes"], t["original_stop"]) for t in now] == [("Long", "Flag", "the long", 29.0), ("Short", "Fade", "the short", 31.0)]
    assert reviews() == {(now[0]["id"], "about the long")}


def test_a_sale_of_more_shares_than_were_known_keeps_what_was_written_on_it(broker):
    """Fifty bought at 9:40 were not seen. The sale of 150 was one of 100 until the night, and the trade was bought at 30.00, not at 30.20."""
    broker.looks(order("b", "BUY", 100, 30.0, at(1, "10:00")), order("s", "SELL", 150, 31.0, at(1, "11:00")))
    was, = broker.shares()
    write_on(was, setup="Flag", notes="the plan")
    review(was)
    broker.syncs(record("ra", "BUY", 50, 30.6, at(1, "09:40")), record("rb", "BUY", 100, 30.0, at(1, "10:00")),
                 record("rs", "SELL", 150, 31.0, at(1, "11:00")))
    now, = broker.shares()
    assert (now["shares"], now["entry_price"], now["exit_price"], now["setup"], now["notes"]) == (150, 30.2, 31.0, "Flag", "the plan")
    assert reviews() == {(now["id"], "held too long")}


def test_two_sales_of_one_day_at_one_price_keep_their_own_words_when_they_are_booked_in_pieces(broker):
    """The minute of each sale tells which is which: 200 sold at 11:00 are the two hundreds of 11:00, not the 200 of three sold at 14:00."""
    broker.looks(order("b", "BUY", 500, 30.0, at(1, "10:00")), order("s1", "SELL", 200, 31.0, at(1, "11:00")), order("s2", "SELL", 300, 31.0, at(1, "14:00")))
    morning, afternoon = broker.shares()
    write_on(morning, setup="Flag", notes="sold too early")
    write_on(afternoon, setup="Breakout", notes="as planned")
    review(morning, "about the sale of 11:00")
    broker.syncs(record("rb", "BUY", 500, 30.0, at(1, "10:00")),
                 record("r1", "SELL", 100, 31.0, at(1, "11:00")), record("r2", "SELL", 100, 31.0, at(1, "11:00")),
                 record("r3", "SELL", 200, 31.0, at(1, "14:00")), record("r4", "SELL", 100, 31.0, at(1, "14:00")))
    now = broker.shares()
    assert [(t["exit_date"], t["shares"], t["setup"]) for t in now] == [
        (at(1, "11:00"), 100, "Flag"), (at(1, "11:00"), 100, "Flag"), (at(1, "14:00"), 200, "Breakout"), (at(1, "14:00"), 100, "Breakout")]
    at_eleven = {t["id"] for t in now[:2]}
    assert {trade for trade, _body in reviews()} <= at_eleven


def test_what_a_merged_trade_has_from_its_position_outlives_the_night(broker):
    broker.looks(*_trip("one", 1, option=False))
    theirs, = broker.shares()
    verdict = '{"compass_verdict_id": "v1", "compass_verdict_label": "SKIP"}'
    typed = {**theirs, "id": "typed", "source": None, "external_id": None, "position_id": "pos-typed", "context_at_entry": verdict}
    run(f"INSERT INTO j2_trades ({', '.join(typed)}) VALUES ({', '.join('?' * len(typed))})", *typed.values())
    dedup.scan_for_duplicates("u1")
    dedup.resolve_flag("u1", dedup.list_flags("u1")[0]["id"], "merge")
    assert [(t["position_id"], t["context_at_entry"]) for t in broker.shares()] == [("pos-typed", verdict)]
    broker.syncs(record("rb", "BUY", 2, 3.0, at(1, "10:31")), record("rs", "SELL", 2, 5.0, at(1, "15:01")))
    assert [(t["position_id"], t["context_at_entry"]) for t in broker.shares()] == [("pos-typed", verdict)]


def test_bought_again_at_the_same_price_minutes_later_is_another_trade(broker):
    """One look brings the sale and the second purchase. The note is about the first try, and the minute tells which that was."""
    broker.looks(order("a", "OPEN", 1, 1.5, at(1, "10:00")))
    was, = broker.options()
    write_on(was, notes="first try")
    review(was)
    broker.looks(order("a", "OPEN", 1, 1.5, at(1, "10:00")), order("s", "CLOSE", 1, 1.4, at(1, "10:03")), order("b", "OPEN", 1, 1.5, at(1, "10:04")))
    assert [(o["status"], o["notes"], o["id"] == was["id"]) for o in broker.options()] == [("closed", "first try", True), ("open", None, False)]
    assert reviews() == {(was["id"], "held too long")}


def test_after_a_part_was_sold_the_rest_is_worth_what_the_broker_last_said(broker):
    """Between the look for new fills and the next list the open part had no value, and the account counted it at what it had cost."""
    _held(broker, CALL)
    _lists(broker, _holding(CALL))                                     # two at 4.00
    broker.looks(order("half", "CLOSE", 1, 5.0, at(1)))
    assert [(r["status"], r["broker_current_value"]) for r in broker.options()] == [("closed", None), ("open", 400.0)]


# ── its last day has passed ───────────────────────────────────────────────────

def _quotes(broker):
    return option_marks.get_option_marks("u1", broker.account)


def test_an_option_past_its_last_day_stays_until_somebody_ends_it(broker, monkeypatch):
    """Not every broker books that an option has expired. The list no longer named it, so it was taken for sold, and its loss was in no number."""
    monkeypatch.setattr(option_marks.massive, "get_option_snapshot", lambda *_a: None)
    monkeypatch.setattr(option_marks.massive, "get_daily_agg", lambda *_a, **_k: [{"t": int(1000 * timeutil.instant(at(6))), "c": 0.4}])
    option_marks._reset_cache_for_tests()
    o = _held(broker, LAST_DAY, setup="Flag")
    assert o["id"] in _quotes(broker)
    for _ in range(2):
        assert _lists(broker) == []
        assert [(r["id"], r["status"], r["broker_current_value"]) for r in broker.options()] == [(o["id"], "open", 0)]
        assert _quotes(broker) == {}                                   # its last close would be found for days, beside the shares of an exercise
        broker.syncs()
    options_service.mark_expired("u1", o["id"])
    broker.syncs()
    assert _lists(broker) == [] and [(r["id"], r["status"], r["pnl_dollar"]) for r in broker.options()] == [(o["id"], "expired", -600.0)]


@pytest.mark.parametrize("over", (False, True), ids=("before the close", "after it"))
def test_on_its_last_day_only_what_the_list_drops_before_the_close_was_sold(broker, monkeypatch, over):
    monkeypatch.setattr(timeutil, "is_over", lambda _last_day: over)
    _held(broker, {**CALL, "expiration_date": on(0)})
    _lists(broker)
    assert len(broker.options()) == over
    broker.syncs()
    assert len(broker.options()) == over


def _runs_out(ident, units, when):
    return {**record(ident, "CLOSE", units, 0, when, contract=LAST_DAY), "type": "OPTIONEXPIRATION", "option_type": None}


@pytest.mark.parametrize("settles", (0, 1), ids=("dated by the day", "dated by settlement"))
@pytest.mark.parametrize("booked", (0, 1), ids=("its end that day", "its end the day after"))
@pytest.mark.parametrize("sold", (0, 1), ids=("nothing sold", "one of them sold"))
def test_bought_and_run_out_on_its_last_day(broker, settles, booked, sold):
    """A broker that dates by settlement writes the purchase under the day after, and the expiry under the day itself: it stood first, and ended
    nothing. The trade was open for good; with one sold that day, both had run out."""
    broker.syncs(record("b", "OPEN", 1 + sold, 3.2, day(5 - settles), contract=LAST_DAY), _runs_out("x", 1, day(5 - booked)),
                 *[record("s", "CLOSE", 1, 5.0, day(5 - settles), contract=LAST_DAY)][:sold], full=True)
    assert sorted((o["entry_price"], o["exit_price"], o["qty"], o["status"]) for o in broker.options()) == [
        (3.2, 0.0, 1, "expired"), *[(3.2, 5.0, 1, "closed")][:sold]]


def test_closed_as_expired_it_is_not_added_once_more_while_the_broker_still_lists_it(broker):
    """Over the weekend the list still names it: added again, its loss was counted twice for good."""
    option_reconstruct.reconcile_option_holdings("u1", broker.ba, [_holding(LAST_DAY)])
    o, = broker.options()
    options_service.mark_expired("u1", o["id"])
    option_reconstruct.reconcile_option_holdings("u1", broker.ba, [_holding(LAST_DAY)])
    assert [r["id"] for r in broker.options()] == [o["id"]]
    # another one of that day, which the member has not ended, is still theirs to end
    option_reconstruct.reconcile_option_holdings("u1", broker.ba, [_holding(LAST_DAY), _holding({**LAST_DAY, "strike_price": 210.0})])
    assert sorted((r["strike"], r["status"]) for r in broker.options()) == [(200, "expired"), (210, "open")]


# ── ended here, and still in the broker's list ────────────────────────────────

def _lists(broker, *holdings):
    """What the sync does with the broker's list of holdings: the open options follow it. Returns what the check after it finds wrong."""
    option_reconstruct.reconcile_option_holdings("u1", broker.ba, list(holdings))
    return (mirror_check.run_mirror_check("u1", broker.ba, [], list(holdings), None)["detail"] or {}).get("options", [])


def _by_hand(trade, days_ago=1, price=5.0):
    options_service.close_strategy("u1", trade["id"], {"exitPrices": {"0": price}, "exitDate": on(days_ago), "status": "closed"})


def _seen(broker):
    return [(r["status"], r["qty"], r["external_id"].split(":")[0]) for r in broker.options()]


@pytest.mark.parametrize("ended", ("by the member", "by its record"))
def test_ended_while_the_broker_still_lists_it_it_is_not_added_once_more(broker, ended):
    """The list goes on naming it for some days. Added again as held, it was ended a second time, and its result counted twice for good."""
    o = _held(broker, CALL)
    _by_hand(o) if ended == "by the member" else broker.syncs(record("sold", "CLOSE", 2, 5.0, at(1)))
    for _ in range(2):
        assert _lists(broker, _holding(CALL)) == [] and _seen(broker) == [("closed", 2, "bkopt")]
        broker.syncs()
    # five days later it is still there: the broker holds it, whatever was written here
    write_on(broker.options()[0], closed_at=at(5), updated_at=at(5))
    assert _lists(broker, _holding(CALL)) == [] and _seen(broker) == [("closed", 2, "bkopt"), ("open", 2, "bkoptpos")]


def test_cut_to_what_the_list_had_and_ended_it_is_not_added_once_more_when_the_list_goes_back(broker):
    """The broker's machines answer now with the old number, now with the new one."""
    broker.syncs(record("open", "OPEN", 5, 3.0, at(9)))
    _lists(broker, _holding(CALL, 3))
    _by_hand(broker.options()[0])
    assert _lists(broker, _holding(CALL, 5)) == [] and _seen(broker) == [("closed", 3, "bkopt")]


def test_a_purchase_is_not_held_back_in_place_of_the_lot_that_was_sold(broker):
    """The list has it no more, and until its sale comes the lot is held back, by its number. Sold and bought again, that was the same."""
    broker.looks(order("a", "OPEN", 2, 3.0, at(2, "10:00")))
    run("UPDATE j2_broker_accounts SET holdings_synced_at = ?", at(2, "20:05"))
    _lists(broker)
    assert broker.options() == []
    run("UPDATE j2_broker_opt_holdings_memo SET updated_at = ?", at(2, "20:05"))
    broker.looks()
    broker.looks(order("a", "OPEN", 2, 3.0, at(2, "10:00")))
    assert broker.options() == []                           # nothing new: still held back
    broker.looks(order("s", "CLOSE", 2, 5.0, at(2, "15:30")), order("b", "OPEN", 2, 4.0, at(1, "09:40")))
    assert _seen(broker) == [("closed", 2, "bkopt"), ("open", 2, "bkopt")]


def test_a_part_sold_adds_nothing_while_the_list_has_the_old_number(broker):
    broker.syncs(record("open", "OPEN", 5, 3.0, at(9)), record("part", "CLOSE", 2, 5.0, at(1)))
    assert _lists(broker, _holding(CALL, 5)) == [] and _seen(broker) == [("closed", 2, "bkopt"), ("open", 3, "bkopt")]
    # one more than that explains: the broker knows of a purchase whose record has not come, and is taken at its word
    assert _lists(broker, _holding(CALL, 6)) == []
    assert _seen(broker) == [("closed", 2, "bkopt"), ("open", 3, "bkopt"), ("open", 3, "bkoptpos")]
    assert _lists(broker, _holding(CALL, 3)) == [] and _seen(broker) == [("closed", 2, "bkopt"), ("open", 3, "bkopt")]


def test_what_ended_long_ago_and_was_imported_today_explains_nothing(broker):
    """Two of them bought and sold two months ago, and two are held now. The day the history was written down was taken for the day they ended,
    and for four days the Journal did not have the two that are held."""
    broker.syncs(*_trip("old", 60, what=record))
    assert _lists(broker, _holding(CALL)) == [] and _seen(broker) == [("closed", 2, "bkopt"), ("open", 2, "bkoptpos")]


def test_put_down_today_with_a_date_of_last_week_it_is_not_added_once_more(broker):
    o = _held(broker, CALL)
    _by_hand(o, days_ago=7)
    assert _lists(broker, _holding(CALL)) == [] and _seen(broker) == [("closed", 2, "bkopt")]


def test_bought_since_the_list_was_made_it_stays(broker):
    """The look has seen the purchase, the list has not. It was gone with the next sync, and stayed away until a list named it."""
    broker.looks(order("new", "OPEN", 2, 3.0, at(1, "15:30")))
    o, = broker.options()
    write_on(o, setup="Flag")
    for _ in range(2):
        assert _lists(broker, _holding({**CALL, "strike_price": 210.0})) == []      # an answer, and the new one is not in it yet
        assert [(r["id"], r["setup"]) for r in broker.options() if r["strike"] == 200] == [(o["id"], "Flag")]
        broker.syncs()
    # five days later the list still does not name it: the broker does not hold it
    write_on(o, entry_date=at(6))
    _lists(broker, _holding({**CALL, "strike_price": 210.0}))
    assert [r["strike"] for r in broker.options()] == [210]


def test_a_list_that_is_behind_a_purchase_cuts_nothing(broker):
    broker.syncs(record("open", "OPEN", 5, 3.0, at(9)), record("part", "CLOSE", 2, 5.0, at(1)))
    broker.looks(order("more", "OPEN", 2, 4.0, at(1, "15:30")))
    for units in (3, 5):                                               # behind by the purchase, then right
        assert _lists(broker, _holding(CALL, units)) == [] and _seen(broker) == [("closed", 2, "bkopt"), ("open", 3, "bkopt"), ("open", 2, "bkopt")]


def test_an_option_that_has_ended_but_is_still_listed_raises_no_alarm(broker, monkeypatch):
    """The Journal had it right, and the two watchers did not know: the member read that the Journal was off by its worth, and the owner was called."""
    async def cash(*_a, **_k):
        return [{"currency": {"code": "USD"}, "cash": 1000.0, "buying_power": 1000.0}]

    async def still_there(*_a, **_k):
        return [_holding(CALL)]
    monkeypatch.setattr(snap, "get_balances", cash)
    monkeypatch.setattr(snap, "get_option_holdings", still_there)

    def said():
        conn = auth_db.get_connection()
        try:
            return (mirror_check.latest_verdicts("u1", conn)[broker.ba["id"]]["ok"],
                    live_sentinel.check_account("u1", broker.ba["id"], broker.account, conn)["verdict"])
        finally:
            conn.close()
    broker.syncs(record("open", "OPEN", 2, 3.0, at(9)))
    assert said() == (True, "ok")
    broker.syncs(record("sold", "CLOSE", 2, 4.0, at(1)))
    assert said() == (True, "ok") and _seen(broker) == [("closed", 2, "bkopt")]


def test_what_ended_was_the_other_side_or_another_contract(broker):
    """Two calls sold these days say nothing about two that are written, about another strike or about another day."""
    broker.syncs(record("open", "OPEN", 2, 3.0, at(9)), record("sold", "CLOSE", 2, 5.0, at(1)))
    others = _holding(CALL, -2), _holding({**CALL, "strike_price": 210.0}), _holding({**CALL, "expiration_date": on(-70)}), _holding({**CALL, "option_type": "PUT"})
    assert _lists(broker, *others) == [] and _seen(broker).count(("open", 2, "bkoptpos")) == 4


def test_one_that_was_ended_too_early_does_not_stop_the_others(broker):
    """The broker holds it after all, and its name was taken: every sync gave up on all open options of the account, and said nothing."""
    other = _holding({**CALL, "strike_price": 210.0})
    _lists(broker, _holding(CALL), other)
    for again in (1, 2):
        o = next(r for r in broker.options() if r["strike"] == 200 and r["status"] == "open")
        _by_hand(o, days_ago=0)
        assert _lists(broker, _holding(CALL), {**other, "price": 6.0}) == []
        assert [r["status"] for r in broker.options() if r["strike"] == 200] == ["closed"] * again
        write_on(o, closed_at=at(6), updated_at=at(6))
        assert _lists(broker, _holding(CALL), {**other, "price": 6.0 + again}) == []
        now = broker.options()
        assert sorted(r["status"] for r in now if r["strike"] == 200) == ["closed"] * again + ["open"]
        assert [r["broker_current_value"] for r in now if r["strike"] == 210] == [1200.0 + 200 * again]
    assert len({r["external_id"] for r in broker.options()}) == 4


@pytest.mark.parametrize("booked", (1, 4))
def test_first_seen_in_the_list_and_ended_by_hand_it_becomes_the_one_its_records_tell(broker, booked):
    """Nobody knew when it was bought. Its records came later, and it stood there twice."""
    _lists(broker, _holding(CALL))
    o, = broker.options()
    write_on(o, setup="Flag", notes="the plan", entry_date=at(5))                 # first seen five days ago
    _by_hand(o, days_ago=1)
    review(o)
    broker.syncs(*_trip("other", 2, what=record, contract={**CALL, "strike_price": 210.0}))
    assert o["id"] in {r["id"] for r in broker.options()}                          # records of something else do not take it away
    broker.syncs(record("open", "OPEN", 2, 3.0, at(30)), record("sold", "CLOSE", 2, 5.1, at(booked)), full=True)
    now, = [r for r in broker.options() if r["strike"] == 200]
    assert (now["id"], now["status"], now["setup"], now["notes"]) == (o["id"], "closed", "Flag", "the plan") and now["external_id"].startswith("bkopt:")
    assert reviews() == {(o["id"], "held too long")}


def test_one_bought_after_it_was_first_seen_is_another_trade(broker):
    _lists(broker, _holding(CALL))
    o, = broker.options()
    write_on(o, entry_date=at(5))
    _by_hand(o, days_ago=3)
    broker.syncs(*_trip("next", 2, what=record))
    assert _seen(broker) == [("closed", 2, "bkoptpos"), ("closed", 2, "bkopt")]


def test_one_the_list_brought_can_be_deleted_once_it_has_ended(broker):
    """No record of it comes back with the next sync, so nothing is in the way; the broker still holding it, it is open again."""
    _lists(broker, _holding(CALL))
    o, = broker.options()
    _by_hand(o, days_ago=0)
    assert options_service.delete_strategy("u1", o["id"]) is True and broker.options() == []
    _lists(broker, _holding(CALL))
    assert _seen(broker) == [("open", 2, "bkoptpos")]


def test_a_fill_the_broker_never_booked_goes_and_what_was_written_waits_a_while(broker):
    broker.looks(*_trip("one", 5, option=False))
    was, = broker.shares()
    write_on(was, setup="Flag")
    broker.syncs(record("x", "BUY", 1, 1.0, at(4), stock="AMD"))                  # the records have come past its day
    assert broker.shares() == []
    broker.syncs(*_trip("r", 5, option=False, what=record, when=day))             # it was only late
    now, = broker.shares()
    assert (now["id"], now["setup"]) == (was["id"], "Flag")
    # one that nothing was written on does not wait, and nothing waits for ever
    run("INSERT INTO j2_broker_trades_aside (id, user_id, account_id, row_json, aside_at) VALUES ('old', 'u1', ?, ?, '2026-01-01T00:00:00+00:00')",
        broker.account, json.dumps({**was, "symbol": "TSLA"}))
    broker.looks(*_trip("next", 1, option=False, stock="AMD"))
    broker.syncs(*_trip("next-r", 1, option=False, what=record, when=day, stock="AMD"))
    assert run("SELECT id FROM j2_broker_trades_aside") == []


# ── linked again ──────────────────────────────────────────────────────────────

def test_linked_again_under_another_id_nothing_counts_twice(broker):
    """SnapTrade forgets who disconnects: the same account comes back under another id. It was a second account with all trades once more."""
    broker.syncs(*_trip("a", 8, what=record), *_trip("b", 9, what=record, option=False), full=True)
    write_on(broker.options()[0], setup="VCP", notes="mine"), write_on(broker.shares()[0], setup="Breakout")
    before, ids = broker.account, [t["id"] for t in broker.options() + broker.shares()]
    broker.syncs(*broker.links_again("S2"), full=True)
    assert broker.account == before and run("SELECT COUNT(*) AS n FROM j2_accounts WHERE user_id = 'u1' AND snaptrade_account_ref IS NOT NULL")[0]["n"] == 1
    assert [t["id"] for t in broker.options() + broker.shares()] == ids
    assert (broker.options()[0]["setup"], broker.options()[0]["notes"], broker.shares()[0]["setup"]) == ("VCP", "mine", "Breakout")


@pytest.mark.parametrize("first", (0, 1))
@pytest.mark.parametrize("looks", (False, True), ids=("the history alone", "then the look"))
def test_linked_again_before_the_sales_are_booked_each_part_keeps_its_review(broker, looks, first):
    """Sold in two parts, a review on each, and linked again that evening: for the new link it is one trade, still held, and that has one review.
    (When nobody has kept the day's fills: they wait for the new link, tests/test_broker_accounts_and_links.py.)"""
    broker.syncs(record("r-b", "OPEN", 2, 3.0, at(2)))
    sales = [order(f"s{i}", "CLOSE", 1, 5.0 + i, at(1, f"1{i}:00")) for i in range(2)]
    broker.looks(*sales)
    write_on(broker.options()[first], notes="the plan")
    for t in broker.options():
        review(t, f"sold at {t['exit_price']}")
    was = sorted((t["id"], t["exit_price"]) for t in broker.options())
    history = broker.links_again()
    run("DELETE FROM j2_broker_activities")
    broker.syncs(*history, full=True)
    assert [(o["qty"], o["status"], o["notes"]) for o in broker.options()] == [(2, "open", "the plan")]
    broker.looks(*sales[:2 * looks])
    broker.syncs(*[record(f"r-s{i}", "CLOSE", 1, 5.0 + i, at(1, f"1{i}:00")) for i in range(2)])
    assert sorted((t["id"], t["exit_price"]) for t in broker.options()) == was
    assert reviews() == {(ident, f"sold at {price}") for ident, price in was}
    assert sum((t["notes"] or "").count("the plan") for t in broker.options()) == 1
    assert run("SELECT COUNT(*) AS n FROM j2_broker_trades_aside")[0]["n"] == 0


def test_a_new_link_takes_nothing_away_before_it_knows_better(broker):
    """Disconnected with the trades kept, and connected again: the broker's first answer may be empty, or short."""
    broker.syncs(*_trip("a", 20, option=False, what=record), *_trip("b", 12, what=record), *_trip("c", 11, option=False, what=record, stock="AMD"))
    shares, options = broker.shares(), broker.options()
    for t in shares + options:
        write_on(t, setup="Flag")
    history = broker.links_again()
    assert broker.account == shares[0]["account_id"]

    def standing():
        return [(t["id"], t["setup"]) for t in broker.shares() + broker.options()]
    was = [(t["id"], "Flag") for t in shares + options]
    broker.syncs()
    assert standing() == was
    broker.syncs(*history[4:], full=True)                                         # the newest trade first ...
    assert standing() == was
    broker.syncs(*history[:4], full=True)                                         # ... then all of it, under new external ids
    assert standing() == was
    assert not {t["external_id"] for t in broker.shares() + broker.options()} & {t["external_id"] for t in shares + options}
    # from here on a trade the broker takes back goes, as ever
    broker.history = broker.history[:2]
    run("DELETE FROM j2_broker_activities WHERE external_id LIKE 'b-%'")
    broker.syncs()
    assert broker.options() == []


@pytest.mark.parametrize("when", (at, day), ids=("with the time", "with the day alone"))
@pytest.mark.parametrize("last", (2, 1), ids=("both sales on one day", "a day apart"))
def test_the_older_part_of_the_history_comes_later(broker, when, last):
    """A first link: the newest trades are there at once, the older ones some minutes later. Of the two sold at 95 one stood for a short until then,
    and the sale at 110 was one share: its words went to the sale of one at 112."""
    def said(ident, how, units, price, days_ago, clock="10:00"):
        return record(ident, how, units, price, when(days_ago, *(clock,) if when is at else ()))
    broker.syncs(said("a", "SELL", 2, 95.0, 10), said("b", "BUY", 3, 100.0, 3), said("c", "SELL", 2, 110.0, 2), said("d", "SELL", 1, 112.0, last, "14:00"),
                 full=True)
    first = next(t for t in broker.shares() if t["exit_price"] == 110.0)
    write_on(first, setup="Flag", notes="sold into strength"), review(first)
    broker.syncs(said("o", "BUY", 2, 90.0, 20), full=True)
    assert [(t["shares"], t["entry_price"], t["exit_price"], t["setup"], t["notes"]) for t in broker.shares()] == [
        (2, 90.0, 95.0, None, None), (2, 100.0, 110.0, "Flag", "sold into strength"), (1, 100.0, 112.0, None, None)]
    assert reviews() == {(broker.shares()[1]["id"], "held too long")}


# ── two at once ───────────────────────────────────────────────────────────────

def test_the_look_for_fills_waits_for_a_sync_of_the_same_account(broker):
    """Opening the Journal starts both: side by side, one deleted by its older list what the other had just made."""
    done = threading.Event()

    def look():
        broker.looks(*_trip("one", 1))
        done.set()
    with activities_store.rebuild_lock(broker.ba["id"]):
        t = threading.Thread(target=look, daemon=True)
        t.start()
        assert not done.wait(0.3)
        with activities_store.rebuild_lock("another account"):
            pass
    assert done.wait(10) and len(broker.options()) == 1


def test_a_database_that_is_busy_in_between_costs_nothing(broker, monkeypatch):
    """The new trade was stored first, by itself. When the hand-over then found the database locked, the sync began again, took the new trade
    for a known one, and gave it nothing."""
    broker.looks(*_trip("one", 1))
    was, = broker.options()
    write_on(was, setup="Flag", notes="the plan")
    review(was)
    real, tries = hand_over._settle, []

    def busy_once(*args, **kw):
        tries.append(1)
        if len(tries) == 1:
            raise sqlite3.OperationalError("database is locked")
        return real(*args, **kw)
    monkeypatch.setattr(hand_over, "_settle", busy_once)
    monkeypatch.setattr(sync, "_LOCKED_RETRY_DELAYS", (0.0, 0.0, 0.0))
    broker.syncs(*_trip("r", 1, what=record, when=day, sold=5.01))
    now, = broker.options()
    assert len(tries) == 2 and (now["id"], now["exit_price"], now["setup"], now["notes"]) == (was["id"], 5.01, "Flag", "the plan")
    assert reviews() == {(now["id"], "held too long")}


def test_somebody_else_saving_in_between_stops_no_look(broker, monkeypatch):
    """What is read and then written in one go is refused as soon as any other member has saved something in between: the look for new fills
    was lost, and the fills came five minutes later or with the night's sync."""
    real, saved = activities_store.adapter.extract_symbol, []

    def saves(act):
        saved.append(run("UPDATE j2_broker_accounts SET brokerage_name = brokerage_name"))
        return real(act)
    monkeypatch.setattr(activities_store.adapter, "extract_symbol", saves)
    assert broker.looks(*_trip("one", 1))["new"] == 2 and saved
    assert [o["status"] for o in broker.options()] == ["closed"]
    assert broker.looks(*_trip("one", 1))["new"] == 0


def test_a_note_saved_while_the_records_come_leaves_the_result_alone(broker, monkeypatch):
    broker.looks(order("b", "BUY", 10, 3.0, at(1, "10:30")), order("s", "SELL", 10, 5.0, at(1, "15:00")))
    was, = broker.shares()
    at_work, has_read, go_on = threading.Event(), threading.Event(), threading.Event()
    take, derive = hand_over._shares_take, trades_service.calc.compute_trade_derived

    def slow(*args, **kw):                       # the sync is at work and has the write lock
        at_work.set()
        go_on.wait(10)
        return take(*args, **kw)

    def reads(*args, **kw):
        if threading.current_thread() is save:
            has_read.set()
        return derive(*args, **kw)
    monkeypatch.setattr(hand_over, "_shares_take", slow)
    monkeypatch.setattr(trades_service.calc, "compute_trade_derived", reads)
    save = threading.Thread(target=trades_service.update_trade, daemon=True, args=(
        "u1", was["id"], {"notes": "sold into strength"}, {"breakevenRange": {"enabled": False, "unit": "$", "value": 0}}))
    night = threading.Thread(target=broker.syncs, daemon=True, args=(
        record("r1", "BUY", 10, 3.0, at(1, "10:30")), record("r2", "SELL", 6, 5.0, at(1, "15:00")), record("r3", "SELL", 4, 5.0, at(1, "15:00"))))
    night.start()
    assert at_work.wait(10)
    save.start()
    has_read.wait(1)                             # a save that waits for its turn before it reads has not read yet
    go_on.set()
    night.join(10)
    save.join(10)
    assert [(t["shares"], t["pnl_dollar"], t["notes"]) for t in broker.shares()] == [(6, 12.0, "sold into strength"), (4, 8.0, None)]


def test_somebody_else_saving_in_between_does_not_leave_the_options_as_they_were(broker, monkeypatch):
    """The list is laid beside the open trades: read, then written. Refused, all open options of the account stood still for a day."""
    broker.syncs(record("open", "OPEN", 2, 3.0, at(9)))
    real, others = option_reconstruct.not_listed_yet, []

    def saves(*args):
        others.append(threading.Thread(target=run, args=("UPDATE j2_broker_accounts SET brokerage_name = brokerage_name",)))
        others[-1].start()
        others[-1].join(0.3)                                 # it has to wait its turn
        return real(*args)
    monkeypatch.setattr(option_reconstruct, "not_listed_yet", saves)
    option_reconstruct.reconcile_option_holdings("u1", broker.ba, [_holding(CALL)])
    others[0].join(5)
    assert [o["broker_current_value"] for o in broker.options()] == [800.0]


def test_a_look_that_waits_does_not_hold_up_the_site(broker, monkeypatch):
    """Opening the Journal looks for fills on the loop that answers every member: the rebuild runs beside it."""
    async def orders(*_a):
        return _trip("one", 1)
    monkeypatch.setattr(recent_orders, "_fetch_orders", orders)

    async def both():
        look = asyncio.create_task(recent_orders.poll_account("u1", broker.ba))
        beats = 0
        while not look.done():
            await asyncio.sleep(0.01)
            beats += 1
            if beats == 10:
                lock.release()
        return beats, await look
    lock = activities_store.rebuild_lock(broker.ba["id"])
    lock.acquire()
    beats, said = asyncio.run(both())
    assert beats >= 10 and said["new"] == 2


def test_a_question_answered_between_two_portions(broker, monkeypatch):
    """Linked again, every trade comes under another name, in portions. "Is this the same trade?" is answered between two of them: the trade that the
    next portion replaces has the id of the typed one by then."""
    broker.syncs(*_trip("a", 9, option=False, what=record, stock="AMD"), *_trip("n", 8, option=False, what=record, stock="NVDA", sold=6.0), full=True)
    amd, nvda = broker.shares()
    typed = {**nvda, "id": "typed", "source": None, "external_id": None, "position_id": "pos-typed", "notes": "typed in that evening"}
    run(f"INSERT INTO j2_trades ({', '.join(typed)}) VALUES ({', '.join('?' * len(typed))})", *typed.values())
    review(typed)
    dedup.scan_for_duplicates("u1")
    flag, = dedup.list_flags("u1")
    history, was, answers = broker.links_again(), {amd["external_id"], nvda["external_id"]}, []

    def the_member_answers(_seconds):
        if not answers and {t["symbol"] for t in broker.shares() if t["external_id"] not in was and t["source"] == "broker"} == {"AMD"}:
            answers.append(dedup.resolve_flag("u1", flag["id"], "merge"))
    monkeypatch.setattr(activities_store, "PORTION", 1)
    monkeypatch.setattr(activities_store, "time", SimpleNamespace(sleep=the_member_answers))
    monkeypatch.setattr(hand_over, "_apart", lambda *a, apart=hand_over._apart: sorted(apart(*a), key=lambda ts: ts[0]["symbol"]))
    broker.syncs(*history, full=True)
    assert answers == [{"id": flag["id"], "status": "merged"}]
    broker.syncs()
    assert [(t["symbol"], t["notes"]) for t in broker.shares()] == [("AMD", None), ("NVDA", "typed in that evening")]
    assert reviews() == {(broker.shares()[1]["id"], "held too long")}


# ── the member leaves meanwhile ───────────────────────────────────────────────

def _weeks(broker):
    """A share trade and an option trade of the weeks before, one of them written on."""
    broker.syncs(*_trip("old", 20, option=False, what=record), *_trip("opt", 12, what=record), full=True)
    write_on(broker.shares()[0], notes="held too long")
    return _told(broker)


def _told(broker):
    return [(t["id"], t["notes"]) for t in broker.shares() + broker.options()]


def test_a_look_on_its_way_when_the_member_disconnects_takes_no_trade(broker):
    """The look reads the links, asks for everybody's orders and applies them afterwards. The ledger goes with the link: rebuilt from today's
    orders alone, all the trades the member had chosen to keep were deleted."""
    kept, linked = _weeks(broker), dict(broker.ba)
    broker.disconnects()
    assert recent_orders._apply_orders("u1", linked, _trip("new", 0, option=False, stock="AAPL")) == {"orders": 2, "new": 0}
    assert len(kept) == 2 and _told(broker) == kept
    assert run("SELECT id FROM j2_broker_activities") == []


@pytest.mark.parametrize("question", ("activities", "positions", "accounts"))
def test_a_sync_on_its_way_when_the_member_disconnects_takes_no_trade(broker, question):
    """Whichever answer it waits for. And the account is the member's own from then on: it shows no balance that nobody brings up to date."""
    kept, broker.cash = _weeks(broker), [{"currency": {"code": "USD"}, "cash": 1000.0, "buying_power": 1000.0}]
    broker.meanwhile[question] = lambda: asyncio.run(service.disconnect("u1"))
    with pytest.raises(sync.BrokerAccountNotFound):
        broker.syncs(*_trip("new", 0, option=False, what=record, stock="AAPL"))
    assert broker.meanwhile == {} and [t for t in _told(broker) if t in kept] == kept
    assert run("SELECT balance_source, broker_cash FROM j2_accounts WHERE id = ?", broker.account) == [{"balance_source": "manual", "broker_cash": None}]


def test_a_look_on_its_way_when_the_account_is_deleted_brings_nothing_back(broker):
    """The ledger stays, for trades that were moved elsewhere: all of the account's trades stood there again, in an account that was gone."""
    _weeks(broker)
    linked = dict(broker.ba)
    accounts.create_account("u1", {"name": "Another", "color": "blue", "startingBalance": 1000})
    accounts.delete_account("u1", broker.account, purge=True)
    recent_orders._apply_orders("u1", linked, _trip("new", 0, option=False, stock="AAPL"))
    assert _told(broker) == []


@pytest.mark.parametrize("leave", (lambda broker: service.disconnect("u1"),
                                   lambda broker: asyncio.to_thread(accounts.delete_account, "u1", broker.account, purge=True)))
def test_who_leaves_waits_for_whoever_is_writing_and_holds_up_nobody(broker, leave):
    _weeks(broker)
    accounts.create_account("u1", {"name": "Another", "color": "blue", "startingBalance": 1000})
    lock = activities_store.rebuild_lock(broker.ba["id"])

    async def both():
        leaving = asyncio.create_task(leave(broker))
        for _ in range(30):
            await asyncio.sleep(0.01)
        assert not leaving.done() and connections.list_broker_accounts("u1")
        lock.release()
        return await leaving
    lock.acquire()
    assert asyncio.run(both()) and connections.list_broker_accounts("u1") == []


def test_the_sold_and_the_held_part_of_a_lot_become_one_trade_again(broker):
    """A sale that nobody had seen takes the contracts bought first, and the one after it ends the whole second lot."""
    broker.syncs(record("b1", "OPEN", 2, 3.0, at(6)), record("b2", "OPEN", 2, 3.1, at(5)), record("s", "CLOSE", 3, 3.5, at(1, "11:00")))
    held, = [o for o in broker.options() if o["status"] == "open"]
    write_on(held, notes="sell the rest at 5")
    write_on(next(o for o in broker.options() if o["entry_price"] == 3.1 and o["status"] == "closed"), setup="Flag")
    review(held)
    broker.syncs(record("x", "CLOSE", 1, 3.4, at(1, "09:45")))
    assert [(o["qty"], o["entry_price"], o["exit_price"], o["setup"], o["notes"]) for o in broker.options()] == [
        (1, 3.0, 3.4, None, None), (1, 3.0, 3.5, None, None), (2, 3.1, 3.5, "Flag", "sell the rest at 5")]
    assert reviews() == {(broker.options()[-1]["id"], "held too long")}


# ── a row from the list whose number says too little ──────────────────────────

def _open(broker):
    """The open options: whether the row from the list has the id, where each comes from, its number and price, and what is written on it."""
    return [(o["external_id"].split(":")[0], o["qty"], round(o["entry_price"], 2), o["setup"], o["notes"]) for o in broker.options() if o["status"] == "open"]


def test_as_many_as_the_list_names_may_be_chance(broker):
    """Three were sold and are still on the list. It had known of a purchase before the records did, and now they have told of it: the row
    beside it is one too many, although the number is the list's. Its average price says so."""
    broker.syncs(record("a", "OPEN", 3, 3.0, at(6)), record("a1", "CLOSE", 1, 3.2, at(2, "12:00")))
    row = _row(broker, units=5, average=3.064, seen=at(1, "20:05"), notes="the plan")
    assert _open(broker) == [("bkopt", 2, 3.0, None, None), ("bkoptpos", 3, 3.11, None, "the plan")]
    broker.syncs(record("a2", "CLOSE", 2, 3.3, at(1, "21:00")), record("m", "OPEN", 2, 3.16, at(2)))
    _lists(broker, _holding(CALL, 5, 3.064))
    assert _open(broker) == [("bkopt", 2, 3.16, None, "the plan")]
    assert [o["status"] for o in broker.options() if o["id"] == row["id"]] == ["open"]


@pytest.mark.parametrize("average, left", (
    (3.02, [("bkopt", 2, 3.04, "Flag", None), ("bkoptpos", 2, 3.0, "Flag", "the plan")]),
    (3.12, [("bkopt", 2, 3.04, "Flag", "the plan"), ("bkoptpos", 2, 3.2, None, None)])))
def test_what_is_left_of_a_row_is_the_old_one_when_its_price_says_so(broker, average, left):
    """The records tell of two of the four that the list had. The other two are the ones it had, or two that were bought since."""
    row = _row(broker, units=4, average=3.02, seen=at(2, "20:05"), setup="Flag", notes="the plan")
    review(row)
    broker.syncs(record("m", "OPEN", 2, 3.04, at(3)))
    _lists(broker, _holding(CALL, 4, average))
    assert sorted(_open(broker)) == left
    stays, = [o for o in broker.options() if o["notes"]]
    assert stays["id"] == row["id"] and reviews() == {(row["id"], "held too long")}


@pytest.mark.parametrize("later", (1, 2), ids=("the list took one off", "it names as many as before"))
def test_the_row_was_for_a_purchase_named_beside_it_since(broker, later):
    """It went on for one that was sold and those that were bought later. The words are not those of the later ones: not when the list names
    fewer than the records have told of, and at the latest when they have told of everything it names."""
    broker.syncs(record("a", "OPEN", 1, 3.0, at(6)), record("a1", "CLOSE", 1, 3.2, at(2, "12:00")))
    _row(broker, units=3, average=(3.0 + 2 * 3.16) / 3, seen=at(2, "20:05"), notes="the plan")
    broker.syncs(record("m", "OPEN", 2, 3.16, at(3)))
    _lists(broker, _holding(CALL, 3 + later, (3.0 + 2 * 3.16 + later * 3.3) / (3 + later)))
    known, row = sorted(_open(broker))
    assert (known[:3], row[:2]) == (("bkopt", 2, 3.16), ("bkoptpos", 1 + later))
    assert (known[4], row[4]) == (("the plan", None) if later == 1 else (None, "the plan"))
    broker.syncs(record("n", "OPEN", later, 3.3, at(1)))
    _lists(broker, _holding(CALL, 2 + later, (2 * 3.16 + later * 3.3) / (2 + later)))
    assert sorted(_open(broker)) == sorted([("bkopt", later, 3.3, None, None), ("bkopt", 2, 3.16, None, "the plan")])


def test_a_purchase_of_the_next_day_is_not_the_rows_when_others_are_all_it_had(broker):
    """The day alone may be the day it settled. The new one was taken for a part of the row, and went with it: the list, made that morning,
    did not name it yet."""
    row = _row(broker, units=3, average=3.02, seen=at(2, "20:30"), notes="the plan")
    broker.syncs(record("a", "OPEN", 2, 3.03, day(4)), record("b", "OPEN", 1, 3.0, day(3)), record("c", "CLOSE", 3, 3.5, day(2)),
                 record("n", "OPEN", 1, 3.06, day(1)))
    run("UPDATE j2_broker_accounts SET holdings_synced_at = ?", at(1, "09:00"))
    assert _lists(broker) == []
    assert _open(broker) == [("bkopt", 1, 3.06, None, None)]
    assert [(o["status"], o["notes"]) for o in broker.options() if o["id"] == row["id"]] == [("closed", "the plan")]


# ── a trade that was deleted ──────────────────────────────────────────────────

def test_the_broker_would_bring_it_back_only_while_it_is_connected(broker):
    broker.looks(*_trip("one", 1))
    o, = broker.options()
    with pytest.raises(options_service.OptionValidationError):
        options_service.delete_strategy("u1", o["id"])
    broker.disconnects()
    assert options_service.delete_strategy("u1", o["id"]) is True and broker.options() == []


def test_deleting_what_the_broker_sent_takes_what_waits_with_it(broker):
    broker.looks(*_trip("one", 5, option=False))
    write_on(broker.shares()[0], setup="Flag")
    broker.syncs(record("x", "BUY", 1, 1.0, at(4), stock="AMD"))
    assert len(run("SELECT id FROM j2_broker_trades_aside")) == 1
    broker.disconnects(purge_trades=True)
    assert run("SELECT id FROM j2_broker_trades_aside") == [] and trades_service.list_trades_for_user("u1") == []
