"""The exported trade log holds what the log on the screen shows: share trades and option trades, under one filter."""
import csv
import importlib
import io
import sqlite3
import uuid
from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services.journal_two import accounts, csv_import, options
from api.services.journal_two.filters import FilterSpec
from api.services.journal_two.trade_log import log_rows

EXPIRES = date.today() + timedelta(days=60)


@pytest.fixture
def db_conn(tmp_path, monkeypatch):
    path = str(tmp_path / "auth.db")
    monkeypatch.setenv("AUTH_DB_PATH", path)
    from api.services import auth_db
    importlib.reload(auth_db)
    auth_db.init_db()
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("INSERT INTO users (id, email, password_hash) VALUES ('u_log', 'log@x.com', 'pw')")
    conn.commit()
    yield conn
    conn.close()


@pytest.fixture
def acc(db_conn):
    return accounts.get_or_migrate_default_account("u_log", conn=db_conn)["id"]


@pytest.fixture
def client(db_conn):
    from api.middleware.auth_middleware import get_current_user
    from api.routers import journal_two
    app = FastAPI()
    app.include_router(journal_two.router)
    app.dependency_overrides[get_current_user] = lambda: {"id": "u_log"}
    return TestClient(app)


def _share(conn, acc, symbol, opened, closed, *, side="Long", setup=None):
    conn.execute(
        "INSERT INTO j2_trades (id, user_id, position_id, symbol, side, shares, entry_price, entry_date, exit_price, exit_date,"
        " original_stop, setup, pnl_dollar, pnl_percent, hold_days, result, context_at_entry, created_at, account_id, fees, trading_day_et)"
        " VALUES (?, 'u_log', 'manual', ?, ?, 10, 100, ?, 101, ?, 95, ?, 10, 0.01, 0, 'Win', '{}', ?, ?, 1, ?)",
        (str(uuid.uuid4()), symbol, side, f"{opened}T00:00:00+00:00", f"{closed}T00:00:00+00:00", setup,
         datetime.now(timezone.utc).isoformat(), acc, closed))
    conn.commit()


def _option(conn, acc, underlying, opened, closed=None, *, setup=None, spread=False):
    """A long call bought at 2 and sold at 3.5, or a debit spread bought for 1.5 and sold for 2.5; a dollar of fees each way."""
    legs = [{"side": "buy", "contract_type": "call", "strike": 100, "expiration": EXPIRES.isoformat(), "qty": 2, "entry_price": 2.0}]
    if spread:
        legs.append({**legs[0], "side": "sell", "strike": 110, "entry_price": 0.5})
    st = options.create_strategy("u_log", {
        "underlying": underlying, "strategyType": "vertical_debit_call" if spread else "long_call", "direction": "bullish",
        "entryDate": opened, "fees": 1.0, "setup": setup, "legs": legs}, account_id=acc, conn=conn)
    if closed:
        options.close_strategy("u_log", st["id"], {"exitPrices": {"0": 3.5, "1": 1.0} if spread else {"0": 3.5}, "exitDate": closed, "exitFees": 1.0}, conn=conn)
    return st["id"]


@pytest.fixture
def book(db_conn, acc):
    _share(db_conn, acc, "NVDA", "2026-11-02", "2026-11-04", setup="VCP")
    _share(db_conn, acc, "TSLA", "2026-11-05", "2026-11-06", side="Short")
    _option(db_conn, acc, "PLTR", "2026-11-03", "2026-11-10", setup="VCP")
    _option(db_conn, acc, "META", "2026-10-01", "2026-11-05", spread=True)
    _option(db_conn, acc, "AMD", "2026-11-09")                             # still open: not in the log
    return acc


def _rows(acc, **spec):
    kind = spec.pop("kind", "all")
    return [r.get("underlying") or r["symbol"] for r in log_rows("u_log", account_id=acc, spec=FilterSpec(**spec), kind=kind)]


def test_both_kinds_in_one_list_newest_entry_first(book):
    assert _rows(book) == ["TSLA", "PLTR", "NVDA", "META"]
    assert _rows(None) == ["TSLA", "PLTR", "NVDA", "META"], "every account"
    assert _rows("another account") == []


def test_one_filter_for_both(book):
    assert _rows(book, setups=["VCP"]) == ["PLTR", "NVDA"]
    assert _rows(book, sides=["Short"]) == ["TSLA"]
    assert _rows(book, symbol="PL") == ["PLTR"]
    assert _rows(book, mistakes=["fomo"]) == []


def test_the_days_ask_for_the_close_not_the_entry(book):
    """The spread was opened in October: by its entry it would be missing from November."""
    assert _rows(book, date_from="2026-11-01") == ["TSLA", "PLTR", "NVDA", "META"]
    assert _rows(book, date_from="2026-11-05", date_to="2026-11-06") == ["TSLA", "META"]


def test_the_last_trades_are_the_newest_of_both_kinds_together(book):
    assert sorted(_rows(book, last_n=2)) == ["PLTR", "TSLA"]
    assert sorted(_rows(book, last_n=3)) == ["META", "PLTR", "TSLA"]
    assert sorted(_rows(book, last_n=2, kind="options")) == ["META", "PLTR"]


def test_an_account_that_trades_only_one_kind_gets_that_one(book):
    assert _rows(book, kind="shares") == ["TSLA", "NVDA"]
    assert _rows(book, kind="options") == ["PLTR", "META"]
    assert _rows(book, limit=1) == ["TSLA"], "a page is a page of the table"


def test_all_accounts_each_row_by_its_own_account(db_conn, book):
    """An account set to "Options only" leaves its shares out, and nobody else's: what the log on the screen does (lib/tradingMode.js)."""
    other = accounts.create_account("u_log", {"name": "Swing", "color": "blue", "startingBalance": 5000}, conn=db_conn)["id"]
    _share(db_conn, other, "AAPL", "2026-11-11", "2026-11-12")
    _option(db_conn, other, "MU", "2026-11-12", "2026-11-13")
    names = lambda account=None: [r.get("underlying") or r["symbol"] for r in log_rows("u_log", account_id=account, spec=FilterSpec())]
    assert names() == ["MU", "AAPL", "TSLA", "PLTR", "NVDA", "META"]
    db_conn.execute("UPDATE j2_accounts SET trading_mode = 'options' WHERE id = ?", (book,))
    db_conn.execute("UPDATE j2_accounts SET trading_mode = 'shares' WHERE id = ?", (other,))
    db_conn.commit()
    assert names() == ["AAPL", "PLTR", "META"]
    assert {a["id"]: a["tradingMode"] for a in accounts.list_accounts("u_log", conn=db_conn)} == {book: "options", other: "shares"}


def _csv(client, query=""):
    r = client.get(f"/api/j2/trades/export?format=csv{query}")
    assert r.status_code == 200
    rows = list(csv.reader(io.StringIO(r.text)))
    return rows[0], [dict(zip(rows[0], row, strict=True)) for row in rows[1:]]


def test_an_option_trade_in_the_file(client, book):
    head, rows = _csv(client)
    assert head[-2:] == ["type", "underlying"] and head[14] == "source", "the two columns come after the stable set"
    assert [(r["type"], r["underlying"]) for r in rows] == [("Shares", "TSLA"), ("Option", "PLTR"), ("Shares", "NVDA"), ("Option", "META")]
    when = f"{EXPIRES:%b} {EXPIRES.day}"
    call, spread = rows[1], rows[3]
    assert (call["symbol"], call["side"], call["shares"], call["entryPrice"], call["exitPrice"]) == (f"PLTR {when} $100C", "Long call", "2", "2.0", "3.5")
    assert (spread["symbol"], spread["side"], spread["entryPrice"], spread["exitPrice"]) == (f"META 100/110 call debit spread {when}", "Long", "1.5", "2.5")
    assert (call["entryDate"], call["exitDate"], float(call["pnlDollarNet"]), call["setup"]) == ("2026-11-03", "2026-11-10", 298, "VCP")


def test_a_file_without_an_option_trade_has_the_columns_it_always_had(client, book):
    head, rows = _csv(client, "&sides=Short")
    assert len(head) == 15 and [r["symbol"] for r in rows] == ["TSLA"]
    assert len(_csv(client, "&kind=shares")[0]) == 15
    assert client.get("/api/j2/trades/export?format=csv&kind=both").status_code == 422


def test_as_json_an_option_trade_carries_its_legs(client, book):
    rows = client.get("/api/j2/trades/export?format=json&setups=VCP").json()
    assert [r.get("isOption", False) for r in rows] == [True, False]
    assert rows[0]["strategyType"] == "long_call" and [leg["strike"] for leg in rows[0]["legs"]] == [100.0]
    assert (rows[0]["pnlDollarNet"], rows[0]["fees"], rows[0]["holdDays"]) == (298, 2, 7)
    assert rows[0]["pnlDollar"] == rows[0]["pnlDollarGross"] == 300, "before fees, as in a share trade"
    assert set(rows[1]) - set(rows[0]) == set(), "a program that reads the file finds every field in every row"


def test_an_option_trade_of_the_file_is_not_read_back_as_shares():
    """Mapped through the importer by hand, "META 100/110 call debit spread" was saved as shares of a stock nobody can look up."""
    head = ["symbol", "side", "shares", "entry_price", "entry_date", "exit_price", "exit_date"]
    row = ["Long", "2", "1.5", "2026-10-01", "2.5", "2026-11-05"]
    out = csv_import.parse_pre_matched(head, [["META 100/110 call debit spread Feb 26", *row], ["NVDA", *row]])
    assert [t["symbol"] for t in out.trades] == ["NVDA"]
    assert [(e.row, "is an option trade" in e.message) for e in out.errors] == [(2, True)]
