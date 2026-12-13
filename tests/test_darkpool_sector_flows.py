"""Dark-pool sector / subsector rollup: fund exclusion, prior-window delta, shares.

The rollup is split into a pure function (`_build_sector_flows`) so the grouping
rules are tested without a database; one test drives the SQL path end to end
against a temp DB to prove the window really is split current-vs-prior.
"""
import os
import sqlite3

import pytest

from api.darkpool_db import (
    _build_sector_flows,
    _pct_change,
    get_sector_flows,
)

EMPTY = frozenset()


def _row(ticker, sector, industry, n, c=1, security_type="Equity"):
    return {"ticker": ticker, "sector": sector, "industry": industry,
            "n": n, "c": c, "security_type": security_type}


def _build(cur, prior=(), days=5, extra=EMPTY, top_sectors=12, top_subsectors=6):
    return _build_sector_flows(list(cur), list(prior), ["d1"], ["d0"], days,
                               extra, top_sectors, top_subsectors, 4)


# ── fund exclusion ─────────────────────────────────────────────────────────

def test_fund_with_bogus_sector_does_not_credit_that_sector():
    # The whole reason funds are split out: the vendor hands broad-index ETFs a
    # bogus GICS sector ("Financial Services"), so a naive GROUP BY sector would
    # credit SPY-scale notional to Financials and corrupt the ranking.
    out = _build([
        _row("SPY", "Financial Services", "Asset Management", 900e6, 50, "ETF/Fund"),
        _row("JPM", "Financial Services", "Banks - Diversified", 100e6, 10),
    ])
    assert [s["sector"] for s in out["sectors"]] == ["Financial Services"]
    fin = out["sectors"][0]
    assert fin["notional"] == 100e6          # JPM only — SPY is NOT in here
    assert fin["tickers"] == 1
    assert out["funds"]["notional"] == 900e6
    assert out["funds"]["tickers"] == 1
    assert [t["t"] for t in out["funds"]["topTickers"]] == ["SPY"]


@pytest.mark.parametrize("sectype", [
    "ETF", "etf", "ETF/Fund", "Fund", "Open-End Mutual Fund",
    "Closed-End Fund", "Structured Products", "Unit Investment Trust",
])
def test_every_fund_security_type_lands_in_the_fund_bucket(sectype):
    out = _build([_row("XYZ", "Technology", "Software", 5e6, 1, sectype)])
    assert out["funds"]["notional"] == 5e6
    assert out["sectors"] == []


def test_ticker_override_catches_a_fund_the_feed_mislabels():
    # Single-stock leveraged ETFs (GOOGN) ship as "Equity"; the override set is
    # the only way to keep them out of a real sector.
    rows = [_row("GOOGN", "Communication Services", "Internet Content", 40e6)]
    assert _build(rows)["sectors"][0]["notional"] == 40e6        # without override
    out = _build(rows, extra=frozenset({"GOOGN"}))
    assert out["sectors"] == [] and out["funds"]["notional"] == 40e6


# ── unclassified ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("sector", ["", "   ", "Other", "Miscellaneous", "None", "N/A", "-"])
def test_blank_or_placeholder_sector_is_unclassified_not_dropped(sector):
    # Real equities (CCL, FER) ship a blank sector. They must not vanish, or the
    # card's parts stop reconciling to the window total.
    out = _build([_row("CCL", sector, "", 7e6, 3)])
    assert out["sectors"] == []
    assert out["unclassified"]["notional"] == 7e6
    assert out["unclassified"]["prints"] == 3
    assert out["totalNotional"] == 7e6


def test_parts_reconcile_to_the_window_total():
    out = _build([
        _row("NVDA", "Technology", "Semiconductors", 50e6),
        _row("SPY", "Financial Services", "Asset Management", 30e6, 1, "ETF/Fund"),
        _row("CCL", "", "", 20e6),
    ])
    parts = (out["equityNotional"] + out["funds"]["notional"]
             + out["unclassified"]["notional"])
    assert parts == pytest.approx(out["totalNotional"]) == pytest.approx(100e6)


# ── subsector rollup ───────────────────────────────────────────────────────

def test_subsectors_roll_up_under_their_sector_and_sort_by_notional():
    out = _build([
        _row("NVDA", "Technology", "Semiconductors", 60e6, 5),
        _row("AMD", "Technology", "Semiconductors", 30e6, 4),
        _row("MSFT", "Technology", "Software - Infrastructure", 40e6, 2),
    ])
    tech = out["sectors"][0]
    assert tech["sector"] == "Technology"
    assert tech["notional"] == 130e6 and tech["tickers"] == 3 and tech["prints"] == 11
    assert [s["industry"] for s in tech["subsectors"]] == [
        "Semiconductors", "Software - Infrastructure"]
    semis = tech["subsectors"][0]
    assert semis["notional"] == 90e6 and semis["tickers"] == 2
    assert semis["share"] == pytest.approx(90 / 130 * 100)
    assert [t["t"] for t in semis["topTickers"]] == ["NVDA", "AMD"]


def test_blank_industry_inside_a_real_sector_is_labelled_not_dropped():
    out = _build([_row("FER", "Industrials", "", 9e6)])
    assert [s["industry"] for s in out["sectors"][0]["subsectors"]] == ["Unclassified"]


def test_flat_subsector_list_carries_its_parent_sector():
    out = _build([
        _row("NVDA", "Technology", "Semiconductors", 60e6),
        _row("JPM", "Financial Services", "Banks - Diversified", 80e6),
    ])
    top = out["subsectors"][0]
    assert top["industry"] == "Banks - Diversified"
    assert top["sector"] == "Financial Services"


# ── period-over-period change ──────────────────────────────────────────────

def test_change_is_measured_against_the_prior_window():
    out = _build(
        [_row("NVDA", "Technology", "Semiconductors", 150e6)],
        [_row("NVDA", "Technology", "Semiconductors", 100e6)],
    )
    tech = out["sectors"][0]
    assert tech["priorNotional"] == 100e6
    assert tech["change"] == pytest.approx(50.0)
    assert tech["subsectors"][0]["change"] == pytest.approx(50.0)


def test_a_sector_with_no_prior_flow_reports_no_change_not_infinity():
    out = _build([_row("NVDA", "Technology", "Semiconductors", 10e6)], [])
    assert out["sectors"][0]["change"] is None


def test_pct_change_guards_a_zero_base():
    assert _pct_change(10, 0) is None
    assert _pct_change(10, None) is None
    assert _pct_change(5, 10) == pytest.approx(-50.0)


def test_prior_window_funds_and_unclassified_are_compared_too():
    out = _build(
        [_row("SPY", "Financial Services", "Asset Management", 200e6, 1, "ETF/Fund")],
        [_row("SPY", "Financial Services", "Asset Management", 100e6, 1, "ETF/Fund")],
    )
    assert out["funds"]["change"] == pytest.approx(100.0)


# ── share semantics ────────────────────────────────────────────────────────

def test_share_is_of_classified_equity_not_of_the_window_total():
    # With funds carrying most of the tape, dividing by the total would make
    # every real sector look trivially small — which is not the question the
    # card answers.
    out = _build([
        _row("NVDA", "Technology", "Semiconductors", 75e6),
        _row("JPM", "Financial Services", "Banks - Diversified", 25e6),
        _row("SPY", "Financial Services", "Asset Management", 900e6, 1, "ETF/Fund"),
    ])
    shares = {s["sector"]: s["share"] for s in out["sectors"]}
    assert shares["Technology"] == pytest.approx(75.0)
    assert shares["Financial Services"] == pytest.approx(25.0)
    assert sum(shares.values()) == pytest.approx(100.0)


def test_top_sectors_limit_truncates_the_ranking():
    rows = [_row(f"T{i}", f"Sector {i}", "Ind", (20 - i) * 1e6) for i in range(10)]
    out = _build(rows, top_sectors=3)
    assert [s["sector"] for s in out["sectors"]] == ["Sector 0", "Sector 1", "Sector 2"]


# ── empty / degenerate input ───────────────────────────────────────────────

def test_empty_rows_are_safe():
    out = _build([])
    assert out["sectors"] == [] and out["totalNotional"] == 0
    assert out["funds"]["notional"] == 0 and out["funds"]["change"] is None


def test_nonpositive_notional_rows_are_ignored():
    out = _build([
        _row("A", "Technology", "Software", 0),
        _row("B", "Technology", "Software", -5e6),
        _row("C", "Technology", "Software", 5e6),
    ])
    assert out["sectors"][0]["notional"] == 5e6 and out["sectors"][0]["tickers"] == 1


# ── SQL path ───────────────────────────────────────────────────────────────

@pytest.fixture()
def seeded_db(tmp_path, monkeypatch):
    """A temp darkpool.db with 4 sessions of prints, so a days=2 call has a
    2-session current window AND a 2-session prior window to compare against."""
    from api import darkpool_db as db

    path = tmp_path / "darkpool.db"
    conn = sqlite3.connect(path)
    conn.execute("""
        CREATE TABLE darkpool_trades (
            id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT, timestamp TEXT,
            ticker TEXT, volume REAL, price REAL, pct_avg30 REAL, notional REAL,
            message TEXT, type TEXT, security_type TEXT, industry TEXT,
            sector TEXT, avg30day REAL, float_shares REAL, earnings_date TEXT)
    """)
    rows = [
        # current window: 12/11 and 12/12
        ("12/12/2026", "NVDA", 60e6, "Equity", "Semiconductors", "Technology"),
        ("12/11/2026", "NVDA", 40e6, "Equity", "Semiconductors", "Technology"),
        ("12/12/2026", "SPY", 500e6, "ETF/Fund", "Asset Management", "Financial Services"),
        # prior window: 12/9 and 12/10
        ("12/10/2026", "NVDA", 25e6, "Equity", "Semiconductors", "Technology"),
        ("12/9/2026", "NVDA", 25e6, "Equity", "Semiconductors", "Technology"),
    ]
    for date, tk, n, st, ind, sec in rows:
        conn.execute(
            "INSERT INTO darkpool_trades (date, timestamp, ticker, notional,"
            " security_type, industry, sector) VALUES (?,?,?,?,?,?,?)",
            (date, "10:00:00", tk, n, st, ind, sec))
    conn.commit()
    conn.close()
    monkeypatch.setattr(db, "DB_PATH", str(path))
    return path


def test_sql_path_splits_the_window_into_current_and_prior(seeded_db):
    out = get_sector_flows(days=2)
    assert out["dates"] == ["12/12/2026", "12/11/2026"]
    assert out["priorDates"] == ["12/10/2026", "12/9/2026"]
    tech = out["sectors"][0]
    assert tech["sector"] == "Technology"
    assert tech["notional"] == 100e6          # 60 + 40, current window only
    assert tech["priorNotional"] == 50e6      # 25 + 25
    assert tech["change"] == pytest.approx(100.0)
    assert out["funds"]["notional"] == 500e6  # SPY, kept out of Financials
    assert out["sectors"][0]["subsectors"][0]["industry"] == "Semiconductors"


def test_sql_path_on_an_empty_table_is_safe(tmp_path, monkeypatch):
    from api import darkpool_db as db
    path = tmp_path / "empty.db"
    conn = sqlite3.connect(path)
    conn.execute("CREATE TABLE darkpool_trades (date TEXT, ticker TEXT,"
                 " notional REAL, security_type TEXT, industry TEXT, sector TEXT)")
    conn.commit(); conn.close()
    monkeypatch.setattr(db, "DB_PATH", str(path))
    out = get_sector_flows(days=5)
    assert out["sectors"] == [] and out["dates"] == []
