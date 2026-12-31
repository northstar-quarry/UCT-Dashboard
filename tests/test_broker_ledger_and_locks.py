"""The ledger of what the broker booked, and who waits for whom while it is brought up to date (review of 2026-12-30).

A sync is started by the page, by the webhooks and by the scheduler's jobs, each on an event loop of its own, and the database lets one write at a
time. Each of these left a member's trades wrong or standing still because two things came at the same moment, or because the broker gave its
history new numbers. All of it is made up."""
from __future__ import annotations

import asyncio
import contextlib
import sqlite3
import threading
import time
from types import SimpleNamespace

import pytest

from api.routers import notebook_plan_grades
from api.services import auth_db
from api.services.journal_two import adherence_store, plan_grading, trade_attachments, trade_refs
from api.services.journal_two.broker import (activities_store, balances, connections, hand_over, option_reconstruct, recent_orders, reconstruct,
                                             sync)
from api.services.journal_two.broker import snaptrade_client as snap
from tests.test_broker_hand_over import (CALL, _held, _holding, _trip, _two_sales_of_as_many, at, broker, day, empty_file, order,  # noqa: F401
                                         record, review, reviews, run, write_on)


# ── one sync of an account at a time, from whichever loop ─────────────────────

@pytest.fixture
def site():
    """The loop that answers every member. `site(coroutine)` starts it there."""
    loop = asyncio.new_event_loop()
    thread = threading.Thread(target=loop.run_forever, daemon=True)
    thread.start()
    yield lambda work: asyncio.run_coroutine_threadsafe(work, loop)
    loop.call_soon_threadsafe(loop.stop)
    thread.join(5)


class Work:
    """Stands in for the sync itself: how many run at once, and none ends before `go_on`."""

    def __init__(self):
        self.running = self.most = self.done = 0
        self.counting, self.began, self.go_on = threading.Lock(), threading.Event(), threading.Event()

    async def sync(self, user_id, broker_account_id, *, full):
        with self.counting:
            self.running += 1
            self.most = max(self.most, self.running)
        self.began.set()
        try:
            while not self.go_on.is_set():
                await asyncio.sleep(0.01)
            await asyncio.sleep(0.02)
        finally:
            with self.counting:
                self.running -= 1
        self.done += 1
        return {}


@pytest.fixture
def work(monkeypatch):
    it = Work()
    monkeypatch.setattr(sync, "_do_sync", it.sync)
    yield it
    it.go_on.set()


@pytest.mark.parametrize("job, how", ((sync.run_warming_sync_blocking, {}), (sync.run_due_sync_blocking, {"market_hours_only": False}),
                                      (sync.run_nightly_reconcile_blocking, {})), ids=("a new link", "what is due", "the night's"))
def test_the_schedulers_job_goes_on_when_the_pages_sync_has_ended(broker, monkeypatch, site, job, how):  # noqa: F811
    """The member opens the Journal just before the scheduler's job comes to the same account. The job waited for ever, and after it no
    scheduled sync ran for any member until the site started again."""
    monkeypatch.setattr(sync, "_user_is_paid", lambda *_a: True)
    broker.syncs(*_trip("r", 2, option=False, what=record))
    run("UPDATE j2_broker_accounts SET warming_until = '2999-01-01T00:00:00+00:00', last_sync_at = '2026-01-01T00:00:00+00:00'")
    asked, go_on = threading.Event(), threading.Event()
    broker.meanwhile["activities"] = lambda: (asked.set(), go_on.wait(10))
    opened = site(sync.sync_all_for_user("u1", off_loop=True))
    assert asked.wait(10)
    scheduler = threading.Thread(target=job, kwargs=how, daemon=True)
    scheduler.start()
    time.sleep(0.3)
    go_on.set()
    assert "error" not in opened.result(10)[broker.ba["id"]]
    scheduler.join(10)
    assert not scheduler.is_alive()
    assert [r["status"] for r in run("SELECT status FROM j2_broker_sync_log")] == ["ok"] * 3


def test_two_syncs_of_one_account_never_run_together(work, site):
    """The page's, a second tab's and a job's that has its own loop: one after the other, and all of them come through."""
    work.go_on.set()
    page = [site(sync.sync_account("u1", "one account", off_loop=off_loop)) for off_loop in (True, True, False)]
    jobs = [threading.Thread(target=lambda: asyncio.run(sync.sync_account("u1", "one account")), daemon=True) for _ in range(3)]
    for t in jobs:
        t.start()
    for t in jobs:
        t.join(15)
    assert [f.result(15) for f in page] == [{}] * 3
    assert (work.done, work.most) == (6, 1)


def test_another_account_does_not_wait(work, site):
    first = site(sync.sync_account("u1", "one account", off_loop=True))
    assert work.began.wait(5)
    second = site(sync.sync_account("u1", "another account", off_loop=True))
    for _ in range(500):
        if work.running == 2:
            break
        time.sleep(0.01)
    assert work.running == 2
    work.go_on.set()
    assert (first.result(5), second.result(5)) == ({}, {})


def test_a_wait_that_is_called_off_does_not_keep_the_account(work, site):
    """The member closes the page while its sync still waits for another."""
    first = site(sync.sync_account("u1", "one account", off_loop=True))
    assert work.began.wait(5)
    waits = site(sync.sync_account("u1", "one account", off_loop=True))
    time.sleep(0.3)
    waits.cancel()
    work.go_on.set()
    assert first.result(5) == {}
    assert site(sync.sync_account("u1", "one account", off_loop=True)).result(5) == {}
    assert work.done == 2


@pytest.mark.parametrize("off_loop", (True, False), ids=("in a thread", "on the loop"))
def test_a_sync_that_is_called_off_lets_the_account_go(work, site, off_loop):
    """... but not before it has ended: a thread cannot be called off, it goes on writing. The next sync began beside it."""
    first = site(sync.sync_account("u1", "one account", off_loop=off_loop))
    assert work.began.wait(5)
    first.cancel()
    second = site(sync.sync_account("u1", "one account", off_loop=True))
    time.sleep(0.5)
    work.go_on.set()
    assert second.result(5) == {}
    assert (work.most, work.done) == (1, 2 if off_loop else 1)


# ── a database that somebody else is writing to ───────────────────────────────

def _busy_once(monkeypatch, module, name):
    """Somebody has been saving for three seconds when this is asked for the first time: SQLite refuses it."""
    real, asked = getattr(module, name), []

    def refused(*args, **kw):
        asked.append(name)
        if len(asked) == 1:
            raise sqlite3.OperationalError("database is locked")
        return real(*args, **kw)
    monkeypatch.setattr(module, name, refused)
    monkeypatch.setattr(sync, "_LOCKED_RETRY_DELAYS", (0.0, 0.0, 0.0))


def _list_says(monkeypatch, made, *holdings):
    """The broker's list of options, and when it was made."""
    async def holds(*_a):
        return list(holdings)

    async def accounts(*_a):
        return [{"id": "S1", "sync_status": {"holdings": {"last_successful_sync": made}}}]
    monkeypatch.setattr(snap, "get_option_holdings", holds)
    monkeypatch.setattr(snap, "list_accounts", accounts)


@pytest.mark.parametrize("option", (True, False))
@pytest.mark.parametrize("when", (at, day))
def test_busy_as_the_fills_make_room_for_their_records_no_trade_counts_twice(broker, monkeypatch, option, when):  # noqa: F811
    """The night's records were stored, and the day's fills stood beside them until the next night."""
    rows = broker.options if option else broker.shares
    broker.looks(*_trip("one", 1, option=option))
    was, = rows()
    _busy_once(monkeypatch, activities_store, "prune_provisional")
    broker.syncs(*_trip("r", 1, option=option, what=record, when=when))
    assert [(t["id"], t["pnl_dollar"]) for t in rows()] == [(was["id"], was["pnl_dollar"])]


def test_busy_as_the_open_options_follow_the_brokers_list(broker, monkeypatch):  # noqa: F811
    """One was sold, its record is on its way; another was bought. The sold one stood open for a day more, and the new one was missing."""
    _held(broker, CALL)
    bought = {**CALL, "strike_price": 210.0}
    _list_says(monkeypatch, at(1, "20:05"), _holding(bought))
    _busy_once(monkeypatch, option_reconstruct, "reconcile_option_holdings")
    broker.syncs()
    assert [(o["strike"], o["status"]) for o in broker.options()] == [(210.0, "open")]


def test_busy_as_the_date_of_the_brokers_list_is_written_down(broker, monkeypatch):  # noqa: F811
    """Bought yesterday morning and sold that day, before the broker made its list; the record of the sale is on its way. Held against the date
    of the list before, it was one that the broker cannot know yet, and stood open for a day more."""
    _list_says(monkeypatch, at(2, "20:05"))
    broker.syncs(record("r", "OPEN", 2, 3.0, at(1)))
    assert [o["status"] for o in broker.options()] == ["open"]
    _list_says(monkeypatch, at(1, "20:05"))
    _busy_once(monkeypatch, connections, "record_holdings_meta")
    broker.syncs()
    assert broker.options() == []


@pytest.mark.parametrize("module, name", ((activities_store, "prune_provisional"), (reconstruct, "reconstruct_account")),
                         ids=("as they make room for their records", "as the trades are written"))
@pytest.mark.parametrize("option", (True, False))
def test_the_next_look_makes_up_for_one_that_was_refused(broker, monkeypatch, option, module, name):  # noqa: F811
    """A look for new fills had stored them, and then the database was busy. The next one found nothing new and built nothing: the trade was
    missing for the rest of the day."""
    _busy_once(monkeypatch, module, name)
    fills = _trip("one", 0, option=option)
    with contextlib.suppress(sqlite3.OperationalError):
        broker.looks(*fills)
    broker.looks(*fills)
    assert [t["pnl_dollar"] for t in (broker.options if option else broker.shares)()] == [400.0 if option else 4.0]
    assert broker.ba["id"] not in recent_orders._rebuild_owed


def test_the_open_position_follows_a_sale_that_came_with_a_refused_look(broker, monkeypatch):  # noqa: F811
    """Five were held and three of them are sold. The sale was in the journal, and all five were still held until the night."""
    async def holds(*_a):
        return [{"symbol": {"symbol": {"symbol": "NVDA"}}, "units": 5, "price": 11.0, "average_purchase_price": 10.0}]
    monkeypatch.setattr(snap, "get_positions", holds)
    broker.syncs(record("b", "BUY", 5, 10.0, at(3)))
    _busy_once(monkeypatch, balances, "apply_intraday_fifo_to_open_positions")
    for _ in range(2):
        broker.looks(order("s", "SELL", 3, 12.0, at(0)))
    assert [(p["symbol"], p["shares"]) for p in run("SELECT symbol, shares FROM j2_positions WHERE closed_at IS NULL")] == [("NVDA", 2)]


def test_an_account_that_is_refused_again_and_again_is_not_built_at_every_look(broker, monkeypatch):  # noqa: F811
    """Something is wrong with it for good: one look in a quarter of an hour tries it, and new fills do. When it has gone through once, nothing is
    owed any more."""
    real, tried = reconstruct.reconstruct_account, []

    def refused(*args, **kw):
        tried.append(1)
        raise sqlite3.OperationalError("database is locked")
    monkeypatch.setattr(reconstruct, "reconstruct_account", refused)
    fills = _trip("one", 0, option=False)
    for _ in range(5):
        broker.looks(*fills)
    assert len(tried) == 2
    broker.looks(*fills, *_trip("two", 0, option=False, stock="AMD"))
    broker.looks(*fills)
    assert len(tried) == 3

    monkeypatch.setattr(reconstruct, "reconstruct_account", lambda *args, **kw: (tried.append(1), real(*args, **kw))[1])
    monkeypatch.setattr(recent_orders, "_BACKLOG_RETRY_SECONDS", 0.0)
    broker.looks()
    assert {t["symbol"] for t in broker.shares()} == {"NVDA", "AMD"} and len(tried) == 4
    broker.looks()
    assert len(tried) == 4


# ── filed beside a trade in the second in which its record gives it another name ──────────────

def _asks(question, *args, **kw):
    conn = auth_db.get_connection()
    try:
        return question(conn, *args, **kw)
    finally:
        conn.close()


def _ticks_a_rule(trade):
    adherence_store.upsert_adherence("u1", trade_refs.trade_ref_for_row(trade), "Flag", ["r1"], 2)


def _adds_a_screenshot(trade):
    async def read():
        return b"picture"
    picture = SimpleNamespace(content_type="image/png", filename="a.png", read=read)
    return asyncio.run(trade_attachments.save_trade_attachment("u1", trade_refs.trade_ref_for_row(trade), picture))


def _says_it_had_no_plan(trade):
    _asks(plan_grading.relink, "u1", trade, none=True)


def _has(trade) -> tuple:
    """What the trade's page finds: the rules ticked, the screenshots whose file is there, and where its plan comes from."""
    ref = trade_refs.trade_ref_for_row(trade)
    pictures = [p["url"].split("/")[-3:] for p in trade_attachments.list_trade_attachments("u1", ref)]
    return ((adherence_store.get_adherence("u1", ref) or {}).get("checkedRuleIds"),
            [trade_attachments.serve_trade_attachment_path(*p) is not None for p in pictures],
            (_asks(plan_grading.get_link, "u1", ref) or {}).get("sourceKind"))


@pytest.mark.parametrize("files, there", ((_ticks_a_rule, (["r1"], [], None)), (_adds_a_screenshot, (None, [True], None)),
                                          (_says_it_had_no_plan, (None, [], "none"))), ids=("a rule ticked", "a screenshot", "the plan it had"))
def test_filed_while_the_nights_record_is_written_it_is_on_the_trade(broker, monkeypatch, files, there):  # noqa: F811
    """The booked price is a cent beside the fill's, so the trade gets another name. The page had read the one before, filed it under that when
    the sync had ended, and it was on no trade any more."""
    broker.looks(*_trip("one", 1, option=False))
    was, = broker.shares()
    writes, go_on, take = threading.Event(), threading.Event(), hand_over._shares_take

    def slowly(*args, **kw):
        writes.set()
        go_on.wait(10)
        return take(*args, **kw)
    monkeypatch.setattr(hand_over, "_shares_take", slowly)
    night = threading.Thread(target=broker.syncs, args=_trip("r", 1, option=False, what=record, sold=5.01), daemon=True)
    page = threading.Thread(target=files, args=(was,), daemon=True)
    night.start()
    assert writes.wait(10)
    page.start()
    page.join(0.3)
    go_on.set()
    night.join(10)
    page.join(10)
    now, = broker.shares()
    assert now["id"] == was["id"] and now["external_id"] != was["external_id"]
    assert _has(now) == there


def test_the_page_is_told_where_its_screenshot_and_its_plan_are_now(broker, monkeypatch):  # noqa: F811
    """The sync comes between the page's reading of the trade and its saving. What it answers names the place where both are now."""
    broker.looks(*_trip("one", 1, option=False))
    was, = broker.shares()
    read, nights = plan_grading.get_trade, [_trip("r", 1, option=False, what=record, sold=5.01)]

    def reads(*args):
        trade = read(*args)
        if nights:
            broker.syncs(*nights.pop())
        return trade
    monkeypatch.setattr(plan_grading, "get_trade", reads)
    told = notebook_plan_grades.relink_trade(was["id"], {"none": True}, user={"id": "u1"})
    now, = broker.shares()
    assert (told["tradeRef"], told["status"]) == (trade_refs.trade_ref_for_row(now), plan_grading.STATUS_MEMBER_NONE)
    picture = _adds_a_screenshot(was)
    assert [p["url"] for p in trade_attachments.list_trade_attachments("u1", told["tradeRef"])] == [picture["url"]]
    assert _has(now) == (None, [True], "none")


def test_a_name_that_a_trade_has_is_not_taken_for_the_former_one_of_another(broker):  # noqa: F811
    """The trade was called so before its record came. Another one has that name now: what is filed under it is that one's."""
    broker.looks(*_trip("one", 1, option=False))
    was, = broker.shares()
    broker.syncs(*_trip("r", 1, option=False, what=record, sold=5.01))
    run(f"INSERT INTO j2_trades ({', '.join(was)}) VALUES ({', '.join('?' * len(was))})", *{**was, "id": "another"}.values())
    _ticks_a_rule(was)
    assert {t["id"]: _has(t)[0] for t in broker.shares()} == {was["id"]: None, "another": ["r1"]}


# ── a history that comes again under other ids ────────────────────────────────

def _again(records, **changed):
    """SnapTrade has read the account's history anew: the same records, every one under another id."""
    return [{**r, "id": f"again-{r['id']}", **changed} for r in records]


def _answers(broker, *records, full=False):  # noqa: F811
    """A sync, and from now on the broker's answers hold these records only."""
    broker.history = []
    broker.syncs(*records, full=full)


def _told(trades):
    return [(t["id"], t["entry_price"], t["exit_price"], t["notes"]) for t in trades]


@pytest.mark.parametrize("option", (True, False), ids=("options", "shares"))
@pytest.mark.parametrize("when", (at, day), ids=("with the time", "with the day alone"))
@pytest.mark.parametrize("lost", (1, 4, 9))
def test_a_history_that_comes_again_under_other_ids_is_there_once(broker, option, when, lost):  # noqa: F811
    """The broker does not go back to its first days any more. Nearly every trade stood there twice, for good. Each is there once with what the
    member wrote on it, those of the first days as well."""
    history = [r for i in range(6) for r in _trip(f"r{i}", 40 - i * 7, option=option, what=record, sold=5.0 + i, when=when)]
    rows = broker.options if option else broker.shares
    broker.syncs(*history, full=True)
    for i, t in enumerate(rows()):
        write_on(t, notes=f"note {i}")
        review(t, f"review {i}")
    was, said = _told(rows()), reviews()
    assert [t[2] for t in was] == [5.0, 6.0, 7.0, 8.0, 9.0, 10.0]
    _answers(broker, *_again(history[lost:]))
    assert (_told(rows()), reviews()) == (was, said)
    for _night in range(2):
        broker.syncs(full=True)
        assert (_told(rows()), reviews()) == (was, said)


@pytest.mark.parametrize("option", (True, False), ids=("options", "shares"))
@pytest.mark.parametrize("price", (5.1, 5.0), ids=("at another price", "at the same price"))
def test_a_history_that_comes_again_keeps_the_hours_of_two_sales_of_as_many(broker, option, price):  # noqa: F811
    """The records have the day alone: when each was filled goes over to the record that takes its place."""
    trades = _two_sales_of_as_many(broker, option, price, dated=3)
    was, history = trades(), list(broker.history)
    assert len({t[-1] for t in was}) == 2 and not any("T00:00:00" in t[-1] for t in was)
    _answers(broker, *_again(history))
    assert trades() == was
    broker.syncs(full=True)
    assert trades() == was


def test_read_anew_with_the_day_alone_and_its_fees_it_is_the_same_history(broker):  # noqa: F811
    """The records had the time when they came first. A trade is known by its day, its price and how much it was."""
    history = [_trip(f"r{i}", 40 - i * 7, option=False, what=record, sold=5.0 + i) for i in range(6)]
    broker.syncs(*sum(history, []), full=True)
    was = _told(broker.shares())
    _answers(broker, *sum((_again(trip, trade_date=day(40 - i * 7), fee=1.0) for i, trip in enumerate(history)), [])[1:], full=True)
    assert _told(broker.shares()) == was
    broker.syncs(full=True)
    assert _told(broker.shares()) == was


@pytest.mark.parametrize("prices", ((5.0, 5.0), (5.0, 5.0, 5.0), (5.0, 5.1, 5.5)), ids=("two", "three", "at three prices"))
def test_an_order_booked_in_pieces_and_then_as_one_counts_once(broker, prices):  # noqa: F811
    """Nothing else was traded in these days. The next night the broker puts the pieces together, under another id and at their average."""
    broker.syncs(record("b", "BUY", 6, 3.0, at(2)), *[record(f"s{i}", "SELL", 6 / len(prices), p, at(2, f"15:0{i}")) for i, p in enumerate(prices)])
    assert sum(t["shares"] for t in broker.shares()) == 6
    _answers(broker, record("b2", "BUY", 6, 3.0, at(2)), record("s", "SELL", 6, sum(prices) / len(prices), at(2, "15:00")))
    now, = broker.shares()
    assert (now["shares"], round(now["exit_price"], 4)) == (6, round(sum(prices) / len(prices), 4))
    assert activities_store.count("u1", broker.ba["id"]) == 2      # and no sale is left over to open a short


def test_the_price_of_a_sale_set_right_under_another_id_is_no_second_sale(broker):  # noqa: F811
    """It is the only record of these days: nothing else in the answer says that it can be trusted."""
    broker.syncs(record("b", "BUY", 2, 3.0, at(20)), record("s", "SELL", 2, 5.0, at(1)))
    _answers(broker, record("b", "BUY", 2, 3.0, at(20)), record("s2", "SELL", 2, 5.1, at(1)))
    assert [(t["side"], t["shares"], t["exit_price"]) for t in broker.shares()] == [("Long", 2, 5.1)]


@pytest.mark.parametrize("units, price", ((1, 5.0), (3, 5.0), (1, 5.1), (3, 4.9)))
def test_the_number_of_a_sale_set_right_under_another_id_is_no_second_sale(broker, units, price):  # noqa: F811
    broker.syncs(record("b", "BUY", 3, 3.0, at(20)), record("s", "SELL", 2, 5.0, at(1)))
    _answers(broker, record("b", "BUY", 3, 3.0, at(20)), record("s2", "SELL", units, price, at(1)))
    assert [(t["side"], t["shares"], t["exit_price"]) for t in broker.shares()] == [("Long", units, price)]


def test_a_thin_answer_takes_away_only_what_it_brings_again(broker):  # noqa: F811
    """SnapTrade has begun to read the history anew, and has its last trade only. The others are not void. The next night it has them all."""
    history = [r for i in range(5) for r in _trip(f"r{i}", 40 - i * 7, option=False, what=record, sold=5.0 + i)]
    broker.syncs(*history, full=True)
    was = _told(broker.shares())
    _answers(broker, *_again(history[-2:]), full=True)
    assert _told(broker.shares()) == was
    _answers(broker, *_again(history), full=True)
    assert _told(broker.shares()) == was


def _alike(broker, *hours, answers):  # noqa: F811
    """Trades alike on one day, bought at these hours, and one of a later day. Then the history is read anew, and has those of `answers` only.
    Gives back what the member sees of them before and after it, two nights long."""
    def trip(hour):
        return [record(f"b{hour}", "BUY", 2, 3.0, at(40, f"{hour}:00")), record(f"s{hour}", "SELL", 2, 5.0, at(40, f"{hour}:30"))]

    def sees():
        return [(t["id"], t["entry_date"], t["exit_date"], t["shares"], t["notes"]) for t in broker.shares()]
    later = _trip("later", 20, option=False, what=record)
    broker.syncs(*[r for hour in hours for r in trip(hour)], *later, full=True)
    for t, hour in zip(broker.shares(), hours):
        write_on(t, notes=f"the one of {hour}")
    was, nights = sees(), []
    for _night in range(2):
        _answers(broker, *_again([r for hour in hours if hour in answers for r in trip(hour)]), *_again(later), full=True)
        nights.append(sees())
    return was, nights


def test_a_record_that_came_again_stands_for_one(broker):  # noqa: F811
    """Six trades alike, and the answer, a thin one, has one of them. It stands for that one: six they are, and six they stay."""
    was, nights = _alike(broker, 10, 11, 12, 13, 14, 15, answers=[12])
    assert len(was) == 7
    assert nights == [was, was]


def test_read_anew_from_the_middle_of_a_day_the_trade_of_its_morning_stays(broker):  # noqa: F811
    """The broker's history begins between two trades alike. The first is older than all it has, and the other one is there once."""
    was, nights = _alike(broker, 10, 13, answers=[13])
    assert len(was) == 3
    assert nights == [was, was]


def test_deposits_and_dividends_that_come_again_count_once(broker):  # noqa: F811
    """They have no number of shares. Two of a kind on one day are told apart by their amount."""
    def flows():
        return [(f["flow_type"], f["amount"]) for f in run("SELECT * FROM j2_broker_cash_flows ORDER BY flow_date, amount")]
    money = [{"id": f"m{i}", "type": how, "amount": amount, "currency": "USD", "trade_date": day(ago)} for i, (how, amount, ago) in enumerate(
        (("CONTRIBUTION", 1000.0, 40), ("DIVIDEND", 7.0, 30), ("DIVIDEND", 12.5, 30), ("CONTRIBUTION", 500.0, 20), ("DIVIDEND", 7.0, 9)))]
    broker.syncs(*money, full=True)
    was = flows()
    assert len(was) == 5
    _answers(broker, *_again([money[2]]), full=True)
    assert flows() == was
    _answers(broker, *_again(money[1:]), full=True)
    assert flows() == was


def test_a_history_that_is_stored_by_half_has_each_trade_once(broker, monkeypatch):  # noqa: F811
    """The first five of the new records were in, then the database was busy and the sync gave up for that day. A look for new fills builds the
    trades from what is there: none of them twice, and none is missing. The next night brings the rest."""
    history = [r for i in range(6) for r in _trip(f"r{i}", 40 - i * 7, option=False, what=record, sold=5.0 + i)]
    broker.syncs(*history, full=True)
    was = _told(broker.shares())
    store, writing, asked = activities_store.store_activities, activities_store.writing, []

    def refused(conn):
        asked.append(conn)
        if len(asked) > 1:
            raise sqlite3.OperationalError("database is locked")
        return writing(conn)

    def stores(*args, **kw):
        with monkeypatch.context() as busy:
            busy.setattr(activities_store, "writing", refused)
            return store(*args, **kw)
    with monkeypatch.context() as night:
        night.setattr(activities_store, "PORTION", 1)      # five records at a time
        night.setattr(activities_store, "store_activities", stores)
        night.setattr(sync, "_LOCKED_RETRY_DELAYS", ())
        with pytest.raises(sqlite3.OperationalError):
            _answers(broker, *_again(history[1:]), full=True)
    assert len(run("SELECT 1 FROM j2_broker_activities WHERE external_id LIKE 'again-%'")) == 5
    broker.looks(*_trip("today", 1, option=False, stock="AMD"))
    another, = [t for t in _told(broker.shares()) if t not in was]
    assert _told(broker.shares()) == [*was, another]
    broker.syncs(full=True)
    assert _told(broker.shares()) == [*was, another]


@pytest.mark.parametrize("ago, now", (((6, 3), []), ((40, 20), [record("b", "BUY", 1, 3.0, at(40)), record("s", "SELL", 1, 5.0, at(40, "15:00"))])),
                         ids=("void", "of another number"))
def test_the_first_trade_of_an_account_can_be_void_too(broker, ago, now):  # noqa: F811
    """Nothing was read anew here, only what followed came later: it is not older than the broker's history. It goes."""
    first, then = (_trip(f"r{i}", days_ago, option=False, what=record, sold=5.0 + i) for i, days_ago in enumerate(ago))
    broker.syncs(*first)
    broker.syncs(*then)
    _answers(broker, *now, *then, full=True)
    broker.syncs(full=True)
    assert [(t["shares"], t["exit_price"]) for t in broker.shares()] == [(1, 5.0)] * bool(now) + [(2, 6.0)]
