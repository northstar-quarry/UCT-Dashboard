"""Every j2_trades/option write path stamps trading_day_et (+hour_et)."""
import sqlite3
import pytest
from api.services.journal_two import db as j2db
from api.services.journal_two import trades as trades_service


def _conn():
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    j2db.ensure_schema(conn)
    return conn


SETTINGS = {"breakevenRange": {"enabled": False, "unit": "$", "value": 0}}


def test_manual_create_stamps_date_only_verbatim():
    conn = _conn()
    trades_service.create_trade_manual(
        "u1",
        {"symbol": "NVDA", "side": "Long", "shares": 10, "entryPrice": 100,
         "entryDate": "2026-04-19", "exitPrice": 110, "exitDate": "2026-04-19"},
        SETTINGS, conn=conn,
    )
    row = conn.execute("SELECT trading_day_et, hour_et FROM j2_trades").fetchone()
    assert row["trading_day_et"] == "2026-04-19"   # NOT 2026-04-18
    assert row["hour_et"] is None


def test_bulk_insert_stamps_real_timestamps_in_et():
    conn = _conn()
    trades_service.bulk_insert_trades(
        "u1",
        [{"symbol": "TSLA", "side": "Long", "shares": 5, "entryPrice": 200,
          "entryDate": "2026-04-19T13:00:00Z", "exitPrice": 210,
          "exitDate": "2026-04-20T01:00:00Z",  # 21:00 ET on the 19th
          "originalStop": 195, "setup": None, "notes": None,
          "externalId": "bk:test1"}],
        SETTINGS, conn=conn, account_id="a1", source="broker",
    )
    row = conn.execute("SELECT trading_day_et, hour_et FROM j2_trades").fetchone()
    assert row["trading_day_et"] == "2026-04-19"
    assert row["hour_et"] == 21


def test_manual_create_with_exit_time_et_combines_to_utc_and_stamps_hour():
    """exitTimeEt combines date+time as ET-local → DST-correct UTC instant →
    P1a stamping computes the real ET hour."""
    conn = _conn()
    trade = trades_service.create_trade_manual(
        "u1",
        {"symbol": "NVDA", "side": "Long", "shares": 10, "entryPrice": 100,
         "entryDate": "2026-04-19", "exitPrice": 110, "exitDate": "2026-04-19",
         "exitTimeEt": "10:30"},
        SETTINGS, conn=conn,
    )
    # 10:30 ET on 2026-04-19 is EDT (UTC-4) → 14:30 UTC
    assert trade["exitDate"] == "2026-04-19T14:30:00+00:00"
    row = conn.execute(
        "SELECT exit_date, trading_day_et, hour_et FROM j2_trades"
    ).fetchone()
    assert row["exit_date"] == "2026-04-19T14:30:00+00:00"
    assert row["trading_day_et"] == "2026-04-19"
    assert row["hour_et"] == 10


def test_manual_create_with_entry_time_et_combines_to_utc():
    conn = _conn()
    trade = trades_service.create_trade_manual(
        "u1",
        {"symbol": "NVDA", "side": "Long", "shares": 10, "entryPrice": 100,
         "entryDate": "2026-04-19", "entryTimeEt": "09:45",
         "exitPrice": 110, "exitDate": "2026-04-19"},
        SETTINGS, conn=conn,
    )
    # 09:45 ET (EDT, UTC-4) → 13:45 UTC
    assert trade["entryDate"] == "2026-04-19T13:45:00+00:00"


def test_manual_create_without_time_keeps_date_only_null_hour():
    """Absent time → the existing UTC-midnight date-only convention, NULL hour."""
    conn = _conn()
    trade = trades_service.create_trade_manual(
        "u1",
        {"symbol": "NVDA", "side": "Long", "shares": 10, "entryPrice": 100,
         "entryDate": "2026-04-19", "exitPrice": 110, "exitDate": "2026-04-19"},
        SETTINGS, conn=conn,
    )
    assert trade["exitDate"] == "2026-04-19T00:00:00+00:00"
    assert trade["entryDate"] == "2026-04-19T00:00:00+00:00"
    row = conn.execute("SELECT hour_et FROM j2_trades").fetchone()
    assert row["hour_et"] is None


def test_manual_create_empty_time_string_is_date_only():
    """An empty-string time is treated as absent (FE sends null, but be lenient)."""
    conn = _conn()
    trade = trades_service.create_trade_manual(
        "u1",
        {"symbol": "NVDA", "side": "Long", "shares": 10, "entryPrice": 100,
         "entryDate": "2026-04-19", "exitPrice": 110, "exitDate": "2026-04-19",
         "entryTimeEt": "", "exitTimeEt": None},
        SETTINGS, conn=conn,
    )
    assert trade["exitDate"] == "2026-04-19T00:00:00+00:00"


def test_manual_create_rejects_malformed_time():
    conn = _conn()
    with pytest.raises(trades_service.ManualTradeValidationError):
        trades_service.create_trade_manual(
            "u1",
            {"symbol": "NVDA", "side": "Long", "shares": 10, "entryPrice": 100,
             "entryDate": "2026-04-19", "exitPrice": 110, "exitDate": "2026-04-19",
             "exitTimeEt": "25:99"},
            SETTINGS, conn=conn,
        )


def test_manual_create_rejects_non_hhmm_time():
    conn = _conn()
    with pytest.raises(trades_service.ManualTradeValidationError):
        trades_service.create_trade_manual(
            "u1",
            {"symbol": "NVDA", "side": "Long", "shares": 10, "entryPrice": 100,
             "entryDate": "2026-04-19", "exitPrice": 110, "exitDate": "2026-04-19",
             "entryTimeEt": "9:5"},
            SETTINGS, conn=conn,
        )


# ── an imported trade takes the regime of ITS OWN day (Journal workspace 1d) ──

def _import_rows(*exits):
    return [{"symbol": f"S{i}", "side": "Long", "shares": 5, "entryPrice": 200,
             "entryDate": x.replace("T15", "T14"), "exitPrice": 210, "exitDate": x,
             "originalStop": 195, "setup": None, "notes": None} for i, x in enumerate(exits)]


def test_a_csv_import_stamps_each_trade_with_its_own_days_regime_never_todays(monkeypatch):
    from api.services.journal_two import regime_backfill
    monkeypatch.setattr(regime_backfill.breadth_monitor, "get_history", lambda days=1200: [
        {"date": "2026-07-08", "uct_exposure": 120}, {"date": "2026-07-06", "uct_exposure": 5}])
    monkeypatch.setattr(trades_service.regime_service, "get_current_regime", lambda: {"regime": "amber"})
    conn = _conn()
    today = trades_service.compute_trading_day_et(trades_service.datetime.now(trades_service.timezone.utc).isoformat())
    trades_service.bulk_insert_trades(
        "u1", _import_rows("2026-07-08T15:00:00Z", "2026-07-06T15:00:00Z", "2026-07-07T15:00:00Z",
                           f"{today}T15:00:00Z"),
        SETTINGS, conn=conn, account_id="a1", source="csv")
    got = {r["symbol"]: r["regime"] for r in conn.execute("SELECT symbol, regime FROM j2_trades")}
    # its own day; a day the history lacks waits for the nightly fill; only today takes the current one
    assert got == {"S0": "green", "S1": "red", "S2": None, "S3": "amber"}


def test_a_broker_import_never_takes_the_current_regime_and_an_unreadable_history_fails_no_import(monkeypatch):
    from api.services.journal_two import regime_backfill

    def boom(days=1200):
        raise RuntimeError("breadth store down")

    monkeypatch.setattr(regime_backfill.breadth_monitor, "get_history", boom)
    monkeypatch.setattr(trades_service.regime_service, "get_current_regime", lambda: {"regime": "amber"})
    conn = _conn()
    today = trades_service.compute_trading_day_et(trades_service.datetime.now(trades_service.timezone.utc).isoformat())
    rows = _import_rows(f"{today}T15:00:00Z")
    rows[0]["externalId"] = "bk:r1"
    out = trades_service.bulk_insert_trades("u1", rows, SETTINGS, conn=conn, account_id="a1", source="broker")
    assert out["imported"] == 1
    assert conn.execute("SELECT regime FROM j2_trades").fetchone()["regime"] is None


def test_a_brokers_fees_follow_its_record_and_nothing_else_of_a_known_trade_does():
    """The fills caught on the day name no fees. A broker that sends the day alone gives the same trade the next morning, which kept "no
    fees" for good."""
    conn = _conn()

    def bring(fees, source="broker"):
        rows = _import_rows("2026-04-20T00:00:00Z")
        rows[0].update(externalId="bk:r1", fees=fees, setup="Import", notes="new")
        return trades_service.bulk_insert_trades("u1", rows, SETTINGS, conn=conn, account_id="a1", source=source)
    bring(0)
    conn.execute("UPDATE j2_trades SET analytics_excluded = 0, setup = 'Flag', notes = 'mine'")
    conn.commit()
    told = lambda: tuple(conn.execute("SELECT fees, setup, notes, analytics_excluded FROM j2_trades").fetchone())  # noqa: E731
    assert bring(2.0) == {"imported": 0, "skipped": 1}
    assert told() == (2.0, "Flag", "mine", 0)
    bring(0)                                       # a record that names none takes none away
    bring(9.0, source=None)                        # a file is not the broker's record
    assert told() == (2.0, "Flag", "mine", 0)
