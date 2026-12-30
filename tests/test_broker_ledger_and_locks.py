"""The ledger of what the broker booked, and who waits for whom while it is brought up to date (review of 2026-12-30).

A sync is started by the page, by the webhooks and by the scheduler's jobs, each on an event loop of its own, and the database lets one write at a
time. Each of these left a member's trades wrong or standing still because two things came at the same moment, or because the broker gave its
history new numbers. All of it is made up."""
from __future__ import annotations

import asyncio
import sqlite3
import threading
import time

import pytest

from api.services.journal_two.broker import activities_store, connections, option_reconstruct, sync
from api.services.journal_two.broker import snaptrade_client as snap
from tests.test_broker_hand_over import CALL, _held, _holding, _trip, at, broker, day, empty_file, order, record, run  # noqa: F401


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
    _list_says(monkeypatch, at(1, "20:00"), _holding(bought))
    _busy_once(monkeypatch, option_reconstruct, "reconcile_option_holdings")
    broker.syncs()
    assert [(o["strike"], o["status"]) for o in broker.options()] == [(210.0, "open")]


def test_busy_as_the_date_of_the_brokers_list_is_written_down(broker, monkeypatch):  # noqa: F811
    """Bought yesterday morning and sold that day, before the broker made its list; the record of the sale is on its way. Held against the date
    of the list before, it was one that the broker cannot know yet, and stood open for a day more."""
    _list_says(monkeypatch, at(2, "20:00"))
    broker.syncs(record("r", "OPEN", 2, 3.0, at(1)))
    assert [o["status"] for o in broker.options()] == ["open"]
    _list_says(monkeypatch, at(1, "20:00"))
    _busy_once(monkeypatch, connections, "record_holdings_meta")
    broker.syncs()
    assert broker.options() == []
