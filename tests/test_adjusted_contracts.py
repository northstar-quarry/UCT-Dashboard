"""A contract adjusted after a split, merger or spin-off is not priced off the stock, so no calculation reads it (2026-12-24:
covered calls led with VISN at 5,185% a year, a call "sold" for three times the price of the share)."""
from __future__ import annotations

import datetime as dt
import sqlite3

import pytest

from api.services import polygon_options as po
from api.services.options_analytics import chain_tools, more_screens, strategy_screens as ss
from api.services.research import options_screener as osc


@pytest.mark.parametrize("occ, want", [
    ("O:FDX270115C00310000", True), ("FDX270115C00310000", True), ("O:SPXW271231P09200000", True), ("O:BRKB270115C00400000", True),
    (None, True), ("", True),
    ("O:FDX1270115C00310000", False), ("O:BRKB1270115C00400000", False), ("FITB1270115C00047500", False),
    ("O:B1SLA270129C00395000", False), ("O:1TSLA270129C00395000", False),
])
def test_a_root_that_ends_in_a_digit_is_not_a_standard_contract_and_the_sql_agrees(occ, want):
    assert po.is_standard_contract(occ) is want
    if occ and occ.startswith("O:"):
        got = sqlite3.connect(":memory:").execute(
            f"SELECT {osc.STANDARD_SQL.format(c='x.')} FROM (SELECT ? AS contract) x", [occ]).fetchone()[0]
        assert bool(got) is want


def _row(root, strike, iv, bid=5.0):
    return {"contract": f"O:{root}270115C{int(strike * 1000):08d}", "strike": strike, "iv": iv, "bid": bid, "ask": bid + 0.1, "delta": 0.5}


def _full(monkeypatch, calls):
    monkeypatch.setattr(po, "_full_chain", lambda *_a: {"expiration": "2027-01-15", "spot": 309.9, "calls": calls, "puts": []})


def test_a_calculation_reads_the_standard_contracts_and_the_chain_page_still_gets_both(monkeypatch):
    calls = [_row("FDX", k, 0.30) for k in (290.0, 300.0, 310.0, 320.0, 330.0)] + [_row("FDX1", k, 2.0, 60.0) for k in (300.0, 310.0, 320.0, 500.0)]
    _full(monkeypatch, calls)
    page = po.get_chain("FDX", "2027-01-15", 2)
    assert len([r for r in page["calls"] if r["strike"] == 310.0]) == 2
    assert 500.0 not in [r["strike"] for r in page["calls"]]
    std = po.standard_chain("FDX", "2027-01-15", 2)
    assert [r["strike"] for r in std["calls"]] == [290.0, 300.0, 310.0, 320.0], "an adjusted row takes no standard row's place"
    assert chain_tools._atm(std) == (310.0, 0.30)


def test_a_stock_with_only_adjusted_contracts_has_no_chain_to_work_from(monkeypatch):
    _full(monkeypatch, [_row("VRN1", 10.0, 0.5)])
    assert po.standard_chain("VRN")["error"] == "only adjusted contracts are listed"
    assert len(po.get_chain("VRN")["calls"]) == 1


def test_the_wings_are_still_reached(monkeypatch):
    calls = [_row("FDX", float(k), 0.3) for k in range(250, 371, 5)]
    _full(monkeypatch, calls)
    assert len(po.standard_chain("FDX", "", 2)["calls"]) == 4
    assert len(po.standard_chain("FDX", "", 2, min_abs_delta=0.1)["calls"]) == len(calls)


def _db(tmp_path):
    path = str(tmp_path / "s.sqlite")
    con = sqlite3.connect(path)
    con.executescript(osc._SCHEMA)
    con.execute("INSERT INTO underlyings VALUES ('FDX', 309.88)")

    def put(root, strike, bid, ask, delta=250, oi=500, iv=3000):
        con.execute("INSERT INTO contracts VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (f"O:{root}270115C{int(strike * 1000):08d}", "FDX", 20270115, 23, "C", int(strike * 1000),
                     round((strike / 309.88 - 1) * 1000), iv, delta, int(bid * 100), int(ask * 100), 20, oi, 10))
    for k, b in ((310, 9.0), (320, 5.0), (330, 2.6), (340, 1.3)):
        put("FDX", k, b, b + 0.1)
    for k, b in ((310, 59.5), (320, 49.5), (330, 40.0)):
        put("FDX1", k, b, b + 0.2, oi=900, iv=20000)
    con.commit()
    con.close()
    return path


def test_the_logs_screens_leave_them_out(tmp_path):
    path = _db(tmp_path)
    got = ss.run_on(path, "covered_calls")
    assert [r["contract"] for r in got["rows"]] == [f"O:FDX270115C{k * 1000:08d}" for k in (310, 320, 330, 340)]
    assert got["rows"][0]["premium_yield_pct"] == pytest.approx(9.0 / 309.88 * 100, abs=0.01)
    con = sqlite3.connect(path)
    rows, _n = more_screens._by_expiration(con, None, {"FDX": 309.88}, 10)
    assert rows[0]["atm_iv"] == 0.30 and rows[0]["contracts"] == 7, "the counts keep every contract; the volatility reads a standard one"
    scope, args, *_ = osc._where({})
    assert con.execute(f"SELECT COUNT(*) FROM contracts WHERE {' AND '.join(scope)}", args).fetchone()[0] == 4


def test_the_gamma_levels_leave_them_out():
    from api.gex_service import to_schwab_shape
    leg = lambda occ, gamma: {"details": {"ticker": occ, "expiration_date": "2027-01-15", "strike_price": 310, "contract_type": "call"},  # noqa: E731
                              "greeks": {"gamma": gamma}, "open_interest": 100}
    out = to_schwab_shape([leg("O:FDX270115C00310000", 0.02), leg("O:FDX1270115C00310000", 0.5)], 309.88, dt.date(2026, 12, 23))
    held = [c for by_strike in out["callExpDateMap"].values() for rows in by_strike.values() for c in rows]
    assert len(held) == 1 and held[0].get("gamma") == 0.02
