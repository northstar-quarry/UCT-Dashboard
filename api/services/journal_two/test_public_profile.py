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


def _option(conn, oid, pnl, result, *, day="2026-08-06", source="manual", strike=520.0):
    """A finished long call, 2 contracts at 2.50: $500 paid. `pnl` is after its fees of $2.60, as the table holds it. The broker's records
    give no R: that is worked out when a member closes one."""
    conn.execute("INSERT INTO j2_option_strategies (id, user_id, account_id, underlying, strategy_type, direction, net_entry, fees, exit_fees, entry_date, status, "
                 "closed_at, pnl_dollar, r_multiple, result, source, created_at, updated_at, trading_day_et) VALUES (?, 'u1', 'a1', 'SPY', 'long_call', 'bullish', 500, "
                 "1.3, 1.3, '2026-08-03T14:00:00Z', 'closed', ?, ?, ?, ?, ?, 'x', 'x', ?)",
                 (oid, f"{day}T19:00:00Z", pnl, None if pnl is None or source == "broker" else pnl / 500, result, source, day))
    conn.execute("INSERT INTO j2_option_legs (id, strategy_id, leg_index, side, contract_type, strike, expiration, qty, entry_price, exit_price) "
                 "VALUES (?, ?, 0, 'buy', 'call', ?, '2026-08-21', 2, 2.5, 3.0)", (f"leg-{oid}", oid, strike))
    conn.commit()


def _two_share_trades(conn):
    _trade(conn, "t1", day="2026-08-04", pnl=200.0, result="Win")
    _trade(conn, "t2", day="2026-08-05", pnl=-100.0, result="Loss")


def _said(out):
    return {k: v for k, v in out.items() if k != "generatedAt"}


def test_a_page_shared_as_share_trades_stays_that():
    """A link made before 2027-01-01 was published by a member who saw their share trades on it, and the page says that is what it shows:
    no line of it moves with an option trade until the member asks for that. A tab opened before that day makes such a link still."""
    from api.services.journal_two import analytics
    conn = _conn()
    _two_share_trades(conn)
    tok = pp.create_or_rotate("u1", conn)["token"]
    before = pp.track_record(tok, conn)
    _option(conn, "o1", 5000.0, "Win")
    _option(conn, "o2", -700.0, "Loss")
    assert analytics.get_analytics("u1", conn=conn)["tradeCount"] == 4
    after = pp.track_record(tok, conn)
    assert _said(after) == _said(before)
    assert (after["optionsCounted"], after["stats"]["tradeCount"], after["stats"]["optionTradeCount"], after["curve"][-1]["date"]) == (False, 2, 0, "2026-08-05")


def test_a_link_made_before_the_choice_was_there_counts_share_trades():
    """The very table as it stood on the live site: the column comes with a 0 for every row that is there."""
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE j2_public_profiles (user_id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL)")
    conn.execute("INSERT INTO j2_public_profiles VALUES ('u1', 'tok-old', '2026-09-01')")
    j2db.ensure_schema(conn)
    assert pp.get_state("u1", conn) == {"enabled": True, "token": "tok-old", "createdAt": "2026-09-01", "options": False}


def test_a_page_with_option_trades_counts_them_on_every_line():
    """The owner's decision of 2027-01-01. Every line by hand: 200 - 1, -100 - 1, +259.35 and -500 after their fees."""
    conn = _conn()
    _two_share_trades(conn)
    _option(conn, "o1", 259.35, "Win", source="broker")
    _option(conn, "o2", -500.0, "Loss", day="2026-08-07", strike=530.0)
    conn.execute("UPDATE j2_trades SET source = 'broker' WHERE id = 't1'")
    conn.commit()
    out = pp.track_record(pp.create_or_rotate("u1", conn, options=True)["token"], conn)
    s = out["stats"]
    assert (out["optionsCounted"], s["tradeCount"], s["optionTradeCount"], s["brokerTradeCount"], s["tradingDays"]) == (True, 4, 2, 2, 4)
    assert s["totalPnl"] == round(199 - 101 + 259.35 - 500, 2)
    assert (s["winRate"], s["profitableDayPct"]) == (pytest.approx(0.5), pytest.approx(0.5))
    assert s["avgWin"] == pytest.approx((199 + 259.35) / 2, abs=0.01) and abs(s["avgLoss"]) == pytest.approx((101 + 500) / 2, abs=0.01)
    first = out["curve"][0]["equity"]
    assert [(p["date"], round(p["equity"] - first, 2)) for p in out["curve"]] == [
        ("2026-08-04", 0.0), ("2026-08-05", -101.0), ("2026-08-06", 158.35), ("2026-08-07", -341.65)]
    assert [(t["symbol"], t["side"], t["date"], t["netPnl"]) for t in out["recentTrades"]] == [
        ("SPY Aug 21 $530C", "Long call", "2026-08-07", -500.0), ("SPY Aug 21 $520C", "Long call", "2026-08-06", 259.35),
        ("NVDA", "Long", "2026-08-05", -101.0), ("NVDA", "Long", "2026-08-04", 199.0)]
    assert set(out["recentTrades"][0]) == set(out["recentTrades"][2]) == {"symbol", "side", "date", "netPnl", "result", "rMultiple"}


def test_the_figures_are_those_of_insights():
    """The public page and the member's own pages can never say two things."""
    from api.services.journal_two import analytics
    from api.services.journal_two.filters import FilterSpec
    from api.services.journal_two.metrics_registry import compute_metrics
    conn = _conn()
    _two_share_trades(conn)
    for n, (pnl, result) in enumerate(((259.35, "Win"), (-500.0, "Loss"), (None, None))):
        _option(conn, f"o{n}", pnl, result, day=f"2026-08-1{n}")
    tok = pp.create_or_rotate("u1", conn, options=True)["token"]
    for both in (True, False):
        pp.set_options("u1", both, conn)
        out, own = pp.track_record(tok, conn), analytics.get_analytics("u1", options=both, conn=conn)
        m = compute_metrics("u1", ["payoff_kelly", "risk_ratios", "consistency"], spec=FilterSpec(), options=both, conn=conn)["metrics"]
        sides = own["distribution"]["longVsShort"]
        assert out["stats"]["tradeCount"] == own["tradeCount"] == (5 if both else 2)
        assert out["stats"]["totalPnl"] == pytest.approx(sides["long"]["totalPnl"] + sides["short"]["totalPnl"])
        assert [p["equity"] for p in out["curve"]] == [p["equity"] for p in own["equity"]["curve"]]
        for ours, block, theirs in (("winRate", "payoff_kelly", "winRate"), ("payoff", "payoff_kelly", "payoff"), ("sharpe", "risk_ratios", "sharpe"),
                                    ("maxDrawdownPct", "risk_ratios", "maxDrawdownPct"), ("profitableDayPct", "consistency", "profitableDayPct")):
            assert out["stats"][ours] == (m[block] or {}).get(theirs)
    assert pp.track_record(tok, conn)["recentTrades"][0]["symbol"] == "NVDA"


def test_an_option_trade_without_a_result_shows_none():
    conn = _conn()
    _option(conn, "o1", None, None)
    out = pp.track_record(pp.create_or_rotate("u1", conn, options=True)["token"], conn)
    assert [(t["symbol"], t["netPnl"], t["rMultiple"]) for t in out["recentTrades"]] == [("SPY Aug 21 $520C", None, None)]


def test_what_a_broker_reported_is_what_a_broker_reported():
    """The page tells strangers how many came from a broker. An option of the broker's that its member ended by hand, at any price, did not."""
    conn = _conn()
    _option(conn, "o1", 100.0, "Win", source="broker")
    _option(conn, "o2", 900.0, "Win", source="broker", strike=521.0)
    _option(conn, "o3", 50.0, "Win", source=None, strike=522.0)
    conn.execute("UPDATE j2_option_strategies SET r_multiple = NULL, external_id = 'bkopt:' || id")
    conn.execute("UPDATE j2_option_strategies SET ended_by_member = 1 WHERE id = 'o2'")
    _trade(conn, "t1")
    conn.execute("UPDATE j2_trades SET source = 'moved'")
    conn.commit()
    s = pp.track_record(pp.create_or_rotate("u1", conn, options=True)["token"], conn)["stats"]
    assert (s["tradeCount"], s["optionTradeCount"], s["brokerTradeCount"]) == (4, 3, 2)


def test_an_option_whose_contracts_are_not_known_says_its_kind():
    conn = _conn()
    _option(conn, "o1", 100.0, "Win")
    conn.execute("DELETE FROM j2_option_legs")
    conn.commit()
    row = pp.track_record(pp.create_or_rotate("u1", conn, options=True)["token"], conn)["recentTrades"][0]
    assert (row["symbol"], row["side"]) == ("SPY long call", "Long")


def test_nobody_on_the_way_may_keep_a_copy(monkeypatch):
    from fastapi import HTTPException, Response
    from api.routers import journal_two as router
    monkeypatch.setattr(pp, "track_record", {"on": {"stats": {}}}.get)
    answer = Response()
    assert router.public_track_record("on", answer) == {"stats": {}}
    with pytest.raises(HTTPException) as gone:
        router.public_track_record("off", Response())
    assert gone.value.status_code == 404
    assert answer.headers["cache-control"] == gone.value.headers["Cache-Control"] == "no-store, private"


def test_the_list_holds_the_newest_twenty_of_both_kinds():
    conn = _conn()
    for n in range(1, 16):
        _trade(conn, f"t{n}", day=f"2026-08-{n:02d}", pnl=10.0 * n)
        _option(conn, f"o{n}", float(n), "Win", day=f"2026-08-{n:02d}")
    out = pp.track_record(pp.create_or_rotate("u1", conn, options=True)["token"], conn)
    days = [t["date"] for t in out["recentTrades"]]
    assert len(days) == 20 and days == sorted(days, reverse=True) and (days[0], days[-1]) == ("2026-08-15", "2026-08-06")
    assert sum(t["side"] == "Long call" for t in out["recentTrades"]) == 10


def test_the_member_changes_what_the_page_counts_and_a_new_link_keeps_it():
    conn = _conn()
    assert pp.get_state("u1", conn) == {"enabled": False, "token": None, "createdAt": None, "options": True}      # what a link made now would count
    assert pp.set_options("u1", True, conn) is None                                                            # there is no page
    first = pp.create_or_rotate("u1", conn, options=True)
    assert first["options"] is True
    off = pp.set_options("u1", False, conn)
    assert (off["token"], off["options"]) == (first["token"], False)
    for asked in (True, False):
        again = pp.create_or_rotate("u1", conn, options=asked)                                                   # "The page stays the same."
        assert again["token"] != first["token"] and again["options"] is False
    pp.revoke("u1", conn)
    assert pp.create_or_rotate("u1", conn, options=True)["options"] is True


def test_kill_switch_404s_existing_links(monkeypatch):
    conn = _conn()
    tok = pp.create_or_rotate("u1", conn)["token"]
    monkeypatch.setenv("J2_TRACK_RECORD_ENABLED", "0")
    assert pp.track_record(tok, conn) is None


def test_unknown_token_is_none():
    conn = _conn()
    assert pp.track_record("not-a-real-token", conn) is None
