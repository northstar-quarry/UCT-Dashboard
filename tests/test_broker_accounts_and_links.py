"""The journal's accounts and the brokers behind them: an account is deleted, moved, renamed, or its broker linked again.

Each of these lost trades of the member's, or put them where no page shows them (review of 2026-12-30)."""
from __future__ import annotations

import threading

from api.services.journal_two import accounts
from api.services.journal_two import trades as trades_service
from api.services.journal_two.broker import activities_store
from tests.test_broker_hand_over import _trip, broker, empty_file, record, run  # noqa: F401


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
