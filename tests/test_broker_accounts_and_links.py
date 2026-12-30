"""The journal's accounts and the brokers behind them: an account is deleted, moved, renamed, or its broker linked again.

Each of these lost trades of the member's, or put them where no page shows them (review of 2026-12-30)."""
from __future__ import annotations

import threading

import pytest

from api.services.journal_two import accounts
from api.services.journal_two import trades as trades_service
from api.services.journal_two.broker import activities_store, connections
from tests.test_broker_hand_over import Broker, _trip, broker, empty_file, record, run, write_on  # noqa: F401


def another(name="Another"):
    return accounts.create_account("u1", {"name": name, "color": "blue", "startingBalance": 1000})["id"]


# ── deleted while its first trades come ───────────────────────────────────────

def test_an_account_whose_first_trades_are_just_coming_is_not_deleted(broker, monkeypatch):  # noqa: F811
    """The member has just linked the broker, sees an empty account and deletes it, while the sync writes its first trade. The trade was left
    in an account that was gone. Now the answer is the one that an account with trades always gives, and nothing is lost."""
    another()
    said, leaving, found_empty = [], [], threading.Event()
    stores, rests = trades_service.bulk_insert_trades, activities_store.at_rest

    def leave():
        try:
            said.append(accounts.delete_account("u1", broker.account))
        except accounts.AccountConflictError as e:
            said.append(e.payload)

    def at_rest(links):
        found_empty.set()                                    # and now it waits for the sync
        return rests(links)

    def while_they_come(*args, **kw):
        if not leaving:
            leaving.append(threading.Thread(target=leave, daemon=True))
            leaving[0].start()
            assert found_empty.wait(10)
        return stores(*args, **kw)
    monkeypatch.setattr(activities_store, "at_rest", at_rest)
    monkeypatch.setattr(trades_service, "bulk_insert_trades", while_they_come)
    broker.syncs(*_trip("r", 9, option=False, what=record), full=True)
    leaving[0].join(10)
    assert said == [{"openPositionCount": 0, "tradeCount": 1}]
    assert run("SELECT t.symbol FROM j2_trades t JOIN j2_accounts a ON a.id = t.account_id") == [{"symbol": "NVDA"}]
    assert accounts.delete_account("u1", broker.account, purge=True) and run("SELECT id FROM j2_trades") == []


# ── linked again ──────────────────────────────────────────────────────────────

def everywhere(*words):
    """Every share trade of the member's, whatever account it is in: the account's name, the stock and the words asked for."""
    return [tuple(r.values()) for r in run(f"SELECT a.name, t.symbol, {', '.join(f't.{w}' for w in words)} FROM j2_trades t "
                                           "LEFT JOIN j2_accounts a ON a.id = t.account_id ORDER BY t.symbol, a.created_at")]


@pytest.mark.parametrize("name, unknown", (("Swing", "never"), ("Swing", "until it left"), (None, "when it came back")),
                         ids=("renamed", "renamed, and linked before we kept the broker's name", "left before we kept it, not renamed"))
def test_a_renamed_account_is_the_same_one_when_its_broker_is_linked_again(broker, name, unknown):  # noqa: F811
    """SnapTrade forgets who disconnects, and gives the account another id. What was compared then was the name it bears here: one that the
    member had renamed became a second account, with every trade once more and nothing written on them."""
    broker.syncs(*_trip("b", 9, option=False, what=record), full=True)
    write_on(broker.shares()[0], setup="Breakout")
    if name:
        accounts.update_account("u1", broker.account, {"name": name})
    if unknown == "until it left":
        run("UPDATE j2_accounts SET broker_label = NULL")
    was = broker.account
    broker.disconnects()
    if unknown == "when it came back":
        run("UPDATE j2_accounts SET broker_label = NULL")
    connections.save_broker_user("u1", "snap-again", "secret")
    broker.snap_id = "S2"
    broker.link()
    broker.syncs(full=True)
    assert everywhere("setup") == [(name or "Schwab ••1", "NVDA", "Breakout")] and broker.account == was


def test_two_accounts_with_the_same_last_digits_are_both_found_again(broker):  # noqa: F811
    """The second one is "Schwab ••1 (2)" here, which is no broker's name for it either: it became a third."""
    second = Broker(snap_id="S9")
    for one, stock in ((broker, "AMD"), (second, "NVDA")):
        one.syncs(*_trip(stock, 9, option=False, what=record, stock=stock), full=True)
        write_on(one.shares()[0], notes=f"my {stock}")
    broker.history = broker.links_again("S2")
    second.snap_id = "S8"
    second.link()
    broker.syncs(full=True), second.syncs(full=True)
    assert everywhere("notes") == [("Schwab ••1", "AMD", "my AMD"), ("Schwab ••1 (2)", "NVDA", "my NVDA")]


@pytest.mark.parametrize("option", (True, False), ids=("options", "shares"))
@pytest.mark.parametrize("moved", (False, True), ids=("deleted with them", "they were moved before"))
def test_an_account_was_deleted_and_its_trades_come_again_with_its_broker(broker, option, moved):  # noqa: F811
    """The member deletes the account, to begin anew or because its trades are in another one now, and links the broker again. What the broker
    sent before was still known, so it counted as seen: the broker was connected, and none of the earlier trades ever came."""
    main, rows = another("Main"), broker.options if option else broker.shares
    broker.syncs(*_trip("r", 5, option=option, what=record), full=True)
    result, = [t["pnl_dollar"] for t in rows()]
    if moved:
        accounts.move_all_to("u1", broker.account, main)
    accounts.delete_account("u1", broker.account, purge=True)
    broker.link()
    broker.syncs(full=True)
    assert [t["pnl_dollar"] for t in rows()] == [result]
    was = rows()
    broker.syncs(full=True)
    assert rows() == was


def test_the_fills_of_the_day_come_again_too(broker):  # noqa: F811
    another()
    broker.looks(*_trip("o", 1))
    accounts.delete_account("u1", broker.account, purge=True)
    broker.link()
    broker.looks(*_trip("o", 1))
    assert len(broker.options()) == 1


def test_what_came_over_a_link_that_is_still_there_stays_with_it(broker):  # noqa: F811
    """One account that SnapTrade names under two connections: the second does not take the trades of the first."""
    trip = _trip("r", 5, option=False, what=record)
    broker.syncs(*trip, full=True)
    second = Broker(snap_id="S9")
    second.syncs(*trip, full=True), broker.syncs(full=True)
    assert len(broker.shares()) == 1 and second.shares() == []
