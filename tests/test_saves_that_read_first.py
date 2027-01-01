"""A save that reads before it writes takes the write lock first (2026-12-30).

SQLite refuses a transaction that has read something and then wants to write as soon as anybody else has saved in between: at once, however
long it is allowed to wait otherwise. A member who closed an option trade in such a moment read "Internal Server Error". With BEGIN IMMEDIATE
the save waits for its turn instead.

Seeded through `tests.test_widget_sources` (a temp sqlite file; nothing here reaches `C:\\data`)."""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from api.services.journal_two import accounts, options, trades
from api.services.journal_two.broker import cashflow_reconstruct, option_reconstruct
from tests.test_widget_sources import UID, add_account, add_trade, conn  # noqa: F401 -- `conn` is a fixture used by name

SOON, OVER = ((date.today() + timedelta(days=d)).isoformat() for d in (30, -2))


def _option(c, account):
    return options.create_strategy(UID, {
        "underlying": "NVDA", "strategy_type": "long_call", "direction": "bullish", "entry_date": "2026-04-19",
        "legs": [{"side": "buy", "contract_type": "call", "strike": 200, "expiration": SOON, "qty": 1, "entry_price": 5}],
    }, account_id=account, conn=c)["id"]


def _close(c, one, _two):
    sid = _option(c, one)
    return lambda: options.close_strategy(UID, sid, {"exitPrices": {"0": 7}, "exitDate": "2026-04-25"}, conn=c)


def _expire(c, one, _two):
    sid = _option(c, one)
    c.execute("UPDATE j2_option_legs SET expiration = ? WHERE strategy_id = ?", (OVER, sid))
    c.commit()
    return lambda: options.mark_expired(UID, sid, conn=c)


def _delete_account(c, one, _two):
    add_trade(c, UID, day="2026-10-20", account=one)
    return lambda: accounts.delete_account(UID, one, conn=c, purge=True)


def _move(c, one, two):
    add_trade(c, UID, day="2026-10-20", account=one)
    return lambda: accounts.move_all_to(UID, one, two, conn=c)


def _import(c, one, _two):
    trade = {"symbol": "NVDA", "side": "Long", "shares": 10, "entryPrice": 100.0, "entryDate": "2026-10-20T14:00:00Z", "exitPrice": 104.0,
             "exitDate": "2026-10-20T18:00:00Z", "externalId": "file:1"}
    settings = {"breakevenRange": {"enabled": False, "unit": "$", "value": 0}}
    return lambda: trades.bulk_insert_trades(UID, [trade], settings, conn=c, account_id=one, source="broker")


def _cash(c, one, _two):
    paid = {"id": "c1", "type": "DIVIDEND", "amount": 12.5, "trade_date": "2026-05-01", "currency": "USD"}
    return lambda: cashflow_reconstruct.reconcile_cash_flows(UID, {"id": "ba1", "j2AccountId": one}, [paid], conn=c)


def _holdings(c, one, _two):
    held = {"symbol": {"option_symbol": {"underlying_symbol": {"symbol": "NVDA"}, "strike_price": 200.0, "expiration_date": SOON, "option_type": "CALL"}},
            "units": 2, "price": 5.0, "average_purchase_price": 400.0}
    return lambda: option_reconstruct.reconcile_option_holdings(UID, {"id": "ba1", "j2AccountId": one}, [held], conn=c)


def _said(c, work):
    said = []
    c.set_trace_callback(said.append)
    try:
        work()
    finally:
        c.set_trace_callback(None)
    return [" ".join(s.split()) for s in said]


def _read_then_wrote(said):
    """(read, written) of each transaction that had read when it came to write, without having the lock."""
    found, unlocked, read = [], False, None
    for s in said:
        word = s.upper()
        if word.startswith("BEGIN"):
            unlocked, read = word in ("BEGIN", "BEGIN DEFERRED", "BEGIN TRANSACTION"), None
        elif word.startswith(("COMMIT", "ROLLBACK")):
            unlocked = False
        elif unlocked and word.startswith(("SELECT", "WITH", "PRAGMA")):
            read = read or s
        elif unlocked and word.startswith(("INSERT", "UPDATE", "DELETE", "REPLACE")):
            found += [(read, s)] if read else []
            unlocked = False
    return found


@pytest.mark.parametrize("save", (_close, _expire, _delete_account, _move, _import, _cash, _holdings), ids=lambda f: f.__name__.strip("_"))
def test_what_reads_first_takes_the_lock_first(conn, save):  # noqa: F811
    work = save(conn, add_account(conn, UID), add_account(conn, UID, "Second"))
    said = _said(conn, work)
    assert any(s.upper().startswith("BEGIN") for s in said) and any(s.upper().startswith(("INSERT", "UPDATE", "DELETE")) for s in said)
    assert _read_then_wrote(said) == []


def test_the_check_above_sees_such_a_save(conn):  # noqa: F811
    def wrong():
        conn.execute("BEGIN")
        conn.execute("SELECT 1 FROM j2_trades").fetchone()
        conn.execute("UPDATE j2_trades SET notes = notes")
        conn.commit()
    assert _read_then_wrote(_said(conn, wrong)) == [("SELECT 1 FROM j2_trades", "UPDATE j2_trades SET notes = notes")]
