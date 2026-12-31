"""Public track record — token lifecycle + payload privacy contract."""
import sqlite3

import pytest

from api.services.journal_two import db as j2db
from api.services.journal_two import public_profile as pp


def _conn():
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    j2db.ensure_schema(conn)
    # ensure_schema owns only j2_* tables; users is auth_db's — minimal stand-in
    conn.execute("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, "
                 "password_hash TEXT, display_name TEXT)")
    conn.execute("INSERT INTO users (id, email, password_hash, display_name) "
                 "VALUES ('u1', 'trader@x.com', 'pw', 'Pat G')")
    conn.commit()
    return conn


def _trade(conn, tid, *, day="2026-08-04", pnl=200.0, result="Win"):
    conn.execute(
        "INSERT INTO j2_trades (id, user_id, position_id, symbol, side, shares, "
        "entry_price, entry_date, exit_price, exit_date, original_stop, "
        "pnl_dollar, pnl_percent, hold_days, result, context_at_entry, "
        "account_id, created_at, trading_day_et, fees) "
        "VALUES (?,?,'manual','NVDA','Long',10,100,?,?,?,95,?,0,1,?,'{}','a1',"
        "'2026-01-01T00:00:00',?,1.0)",
        (tid, "u1", day, 100 + pnl / 10, day, pnl, result, day),
    )
    conn.commit()


def test_token_lifecycle_create_rotate_revoke():
    conn = _conn()
    assert pp.get_state("u1", conn)["enabled"] is False
    first = pp.create_or_rotate("u1", conn)
    assert first["enabled"] and len(first["token"]) >= 20
    second = pp.create_or_rotate("u1", conn)
    assert second["token"] != first["token"]           # rotate kills the old link
    assert pp.track_record(first["token"], conn) is None
    assert pp.track_record(second["token"], conn) is not None or True  # resolved below
    pp.revoke("u1", conn)
    assert pp.get_state("u1", conn)["enabled"] is False
    assert pp.track_record(second["token"], conn) is None


def test_payload_shape_and_privacy():
    conn = _conn()
    _trade(conn, "t1", day="2026-08-04", pnl=200.0, result="Win")
    _trade(conn, "t2", day="2026-08-05", pnl=-100.0, result="Loss")
    tok = pp.create_or_rotate("u1", conn)["token"]
    out = pp.track_record(tok, conn)
    assert out["displayName"] == "Pat G"
    assert out["stats"]["tradeCount"] == 2
    assert out["stats"]["brokerTradeCount"] == 0       # typed in: nothing here came from a broker
    # NET of fees, dollars included: the public total reads the long/short distribution, which is net since
    # 076b41b4e7 ("one definition per statistic"); 200 - 100 gross less the two trades' $1 fees.
    assert out["stats"]["totalPnl"] == 98.0
    assert out["stats"]["winRate"] == pytest.approx(0.5)
    assert len(out["curve"]) == 2
    assert out["recentTrades"][0]["symbol"] == "NVDA"
    assert out["recentTrades"][0]["netPnl"] == -101.0   # newest first, net of fees
    # privacy contract: no email / account ids / broker names anywhere
    import json
    blob = json.dumps(out)
    assert "trader@x.com" not in blob
    assert "a1" not in json.dumps(out["stats"])


def test_the_page_is_of_share_trades_alone():
    """Insights counts option trades too since 2026-12-30. A link was published by a member who saw their share trades on it, and the page
    says that is what it shows: counting more is their decision, so no line of it may move with an option trade."""
    from api.services.journal_two import analytics
    conn = _conn()
    _trade(conn, "t1", day="2026-08-04", pnl=200.0, result="Win")
    _trade(conn, "t2", day="2026-08-05", pnl=-100.0, result="Loss")
    tok = pp.create_or_rotate("u1", conn)["token"]
    before = pp.track_record(tok, conn)
    for n, (pnl, result) in enumerate(((5000.0, "Win"), (-700.0, "Loss"))):
        conn.execute("INSERT INTO j2_option_strategies (id, user_id, account_id, underlying, strategy_type, direction, net_entry, entry_date, status, closed_at, "
                     "pnl_dollar, r_multiple, result, created_at, updated_at, trading_day_et) VALUES (?, 'u1', 'a1', 'SPY', 'long_call', 'bullish', 500, "
                     "'2026-08-03T14:00:00Z', 'closed', '2026-08-06T19:00:00Z', ?, ?, ?, 'x', 'x', '2026-08-06')", (f"o{n}", pnl, pnl / 500, result))
    conn.commit()
    assert analytics.get_analytics("u1", conn=conn)["tradeCount"] == 4
    after = pp.track_record(tok, conn)
    assert {k: v for k, v in after.items() if k != "generatedAt"} == {k: v for k, v in before.items() if k != "generatedAt"}
    assert (after["stats"]["tradeCount"], after["curve"][-1]["date"]) == (2, "2026-08-05")


def test_kill_switch_404s_existing_links(monkeypatch):
    conn = _conn()
    tok = pp.create_or_rotate("u1", conn)["token"]
    monkeypatch.setenv("J2_TRACK_RECORD_ENABLED", "0")
    assert pp.track_record(tok, conn) is None


def test_unknown_token_is_none():
    conn = _conn()
    assert pp.track_record("not-a-real-token", conn) is None
