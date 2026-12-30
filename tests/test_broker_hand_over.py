"""The broker's final record takes the place of the day's fill, and the trade stays the one the member wrote on.

The look for new fills (recent_orders) and the sync run here as they do on the site: orders in, records in, trades out. The clock is the
real one, so a day is "so many days ago", New York time. Every case here was wrong until 2026-12-30: a trade was gone or stood there twice,
or its setup, notes, screenshots and plan were."""
from __future__ import annotations

import asyncio
import json
import shutil
import threading
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest
from cryptography.fernet import Fernet

from api.services import auth_db
from api.services.journal_two import note_trade_links, trade_attachments, trade_refs, trader_blocks
from api.services.journal_two import options as options_service
from api.services.journal_two import trades as trades_service
from api.services.journal_two.broker import activities_store, connections, mirror_check, option_reconstruct, recent_orders, service, sync
from api.services.journal_two.broker import snaptrade_client as snap
from api.services.journal_two.db import ensure_schema

NY = ZoneInfo("America/New_York")
TODAY = datetime.now(NY).date()


def on(days_ago: int) -> str:
    return (TODAY - timedelta(days=days_ago)).isoformat()


def at(days_ago: int, clock: str = "10:30") -> str:
    """That time in New York, as a broker writes it."""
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

    def __init__(self, user="u1", snap_id="S1"):
        self.user, self.snap_id, self.history = user, snap_id, []
        connections.save_broker_user(user, f"snap-{user}", "secret")
        self.link()

    def link(self):
        self.ba = connections.map_snaptrade_account(self.user, {"id": self.snap_id, "name": "Schwab", "number": "1", "institution_name": "Schwab"})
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
        snap.configure(_Group(account_information=_Group(
            get_account_activities=activities, get_user_account_positions=lambda **kw: _Say([]), get_user_account_balance=lambda **kw: _Say([]))))
        return asyncio.run(sync.sync_account(self.user, self.ba["id"], full=full))

    def disconnects(self, **kw):
        snap.configure(_Group(authentication=_Group(delete_snap_trade_user=lambda **_kw: _Say({}))))
        return asyncio.run(service.disconnect(self.user, **kw))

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


def test_a_sale_that_was_never_booked_did_not_end_it(broker):
    """The other way to an open trade in place of an ended one: the day's fill is given up, and nobody else said that it was sold."""
    broker.looks(*_trip("one", 5))
    assert _seen(broker) == [("closed", 2, "bkopt")]
    broker.syncs(record("r-one", "OPEN", 2, 3.0, at(5)), record("x", "BUY", 1, 1.0, at(0), stock="AMD"))
    assert _seen(broker) == [("open", 2, "bkopt")]


def test_linked_again_an_option_marked_as_expired_stays_so(broker):
    """Some brokers never book that an option has expired. The new link builds every trade anew, and this one from its opening alone."""
    o = _held(broker, LAST_DAY, setup="Flag")
    options_service.mark_expired("u1", o["id"])
    history, broker.history = broker.history, []
    broker.disconnects()
    connections.save_broker_user("u1", "snap-again", "secret")
    broker.link()
    broker.syncs(*history, full=True)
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

def _holding(contract, units=2):
    return {"symbol": {"option_symbol": {**contract, "ticker": "NVDA"}}, "units": units, "price": 4.0, "average_purchase_price": 300.0,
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


def test_a_part_sold_adds_nothing_while_the_list_has_the_old_number(broker):
    broker.syncs(record("open", "OPEN", 5, 3.0, at(9)), record("part", "CLOSE", 2, 5.0, at(1)))
    assert _lists(broker, _holding(CALL, 5)) == [] and _seen(broker) == [("closed", 2, "bkopt"), ("open", 3, "bkopt")]
    # one more than that explains: the broker knows of a purchase whose record has not come, and is taken at its word
    assert _lists(broker, _holding(CALL, 6)) == []
    assert _seen(broker) == [("closed", 2, "bkopt"), ("open", 3, "bkopt"), ("open", 3, "bkoptpos")]
    assert _lists(broker, _holding(CALL, 3)) == [] and _seen(broker) == [("closed", 2, "bkopt"), ("open", 3, "bkopt")]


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

def test_a_new_link_takes_nothing_away_before_it_knows_better(broker):
    """Disconnected with the trades kept, and connected again: the broker's first answer may be empty, or short."""
    broker.syncs(*_trip("a", 20, option=False, what=record), *_trip("b", 12, what=record), *_trip("c", 11, option=False, what=record, stock="AMD"))
    shares, options = broker.shares(), broker.options()
    for t in shares + options:
        write_on(t, setup="Flag")
    history, broker.history = broker.history, []
    broker.disconnects()
    connections.save_broker_user("u1", "snap-again", "secret")
    broker.link()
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
