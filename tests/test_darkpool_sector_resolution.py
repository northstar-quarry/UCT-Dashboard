"""Dark-pool sector resolution: the rollup classifies MASSIVE-shaped rows.

⚰️ THE BUG THIS FILE LOCKS (2026-12-13). `darkpool_trades.sector`, `.industry`
and `.security_type` are DEAD COLUMNS on everything ingested since the 7/24
Massive cutover: `darkpool_massive_ingest` builds every row with "" in all
three, and the flat-file ingest's own header says enrichment is "left to
display-time". Only the retired BBS CSV upload path ever filled them.

The rollup read `row["sector"]` directly, so on production it put ALL 3,163
tickers of a 21-session window into `unclassified` ($1.84T), reported
equityNotional $0, and rendered a card with zero rows. Every existing test
passed throughout, because they all hand `_build_sector_flows` rows that
already carry a sector -- the shape the live table has not had since July.

So these tests feed rows shaped like the ones the ingest actually writes.

⚠️ The second half is the trap that makes resolution dangerous, and is the
reason the industry is consulted before the sector: `industry_map` hands every
fund a BOGUS sector. Measured on production 2026-12-13 -- SPY, QQQ, IWM, VOO,
XLK, SMH and IBIT all resolve to sector "Financial". Resolving sector alone
would do precisely the damage the rollup was built to prevent.
"""
import sqlite3

import pytest

from api.darkpool_db import (
    _is_fund,
    _resolved_rows,
    _group_map,
    get_sector_flows,
    get_sector_rotation,
)

EMPTY = frozenset()

# What industry_map.get_groups returns for these names (measured on production).
GROUPS = {
    "NVDA": {"sector": "Technology", "industry": "Semiconductors"},
    "XOM": {"sector": "Energy", "industry": "Oil & Gas Integrated"},
    "CCL": {"sector": "Consumer Cyclical", "industry": "Travel Services"},
    "SPY": {"sector": "Financial", "industry": "Exchange Traded Fund"},
    "QQQ": {"sector": "Financial", "industry": "Exchange Traded Fund"},
}


def resolver(tickers):
    return {t: GROUPS.get(t, {"sector": None, "industry": None}) for t in tickers}


def massive_row(ticker, n, c=1):
    """A row shaped the way darkpool_massive_ingest actually writes one:
    sector, industry AND security_type all blank."""
    return {"ticker": ticker, "sector": "", "industry": "", "security_type": "",
            "n": n, "c": c}


# ── the resolution itself ──────────────────────────────────────────────────

def test_a_massive_shaped_row_is_classified_by_the_resolver():
    rows = _resolved_rows([massive_row("NVDA", 10e6)], resolver(["NVDA"]))
    assert rows[0]["sector"] == "Technology"
    assert rows[0]["industry"] == "Semiconductors"


def test_the_rows_own_sector_wins_over_the_resolver():
    """Pre-7/24 BBS rows carry a real sector. Resolution must not overwrite it,
    or a re-ingest of history would be re-graded by a different vendor."""
    stored = {"ticker": "NVDA", "sector": "Energy", "industry": "Pipelines",
              "security_type": "Equity", "n": 10e6, "c": 1}
    rows = _resolved_rows([stored], resolver(["NVDA"]))
    assert rows[0]["sector"] == "Energy"
    assert rows[0]["industry"] == "Pipelines"


def test_a_name_the_map_does_not_know_stays_unclassified_not_wrong():
    rows = _resolved_rows([massive_row("ZZZZ", 10e6)], resolver(["ZZZZ"]))
    assert rows[0]["sector"] == ""


def test_a_resolver_that_raises_leaves_rows_on_their_stored_sector():
    """Fail-soft: the old behaviour (an empty card) is recoverable, a wrong
    sector is not."""
    def boom(_tickers):
        raise RuntimeError("industry_map down")

    assert _group_map(boom, {"NVDA"}) == {}
    assert _group_map(None, {"NVDA"}) == {}


# ── the fund trap ──────────────────────────────────────────────────────────

@pytest.mark.parametrize("ticker", ["SPY", "QQQ"])
def test_a_resolved_fund_is_caught_by_its_industry_not_its_sector(ticker):
    """The resolved SECTOR of a fund is a real-looking lie ("Financial").
    Only the industry tells the truth."""
    g = GROUPS[ticker]
    assert g["sector"] == "Financial"              # the lie
    assert _is_fund("", ticker, EMPTY, g["industry"]) is True


def test_security_type_alone_no_longer_catches_anything_on_massive_rows():
    """Guards the assumption the old code rested on. If this ever flips, the
    ingest started writing security_type again and the industry tell can be
    reconsidered."""
    assert _is_fund("", "SPY", EMPTY, "") is False


def test_a_real_equity_that_ships_blank_still_classifies():
    """CCL and FER are the names the rollup's own header cites as equities the
    feed leaves blank. They must land in a sector, not in funds."""
    rows = _resolved_rows([massive_row("CCL", 10e6)], resolver(["CCL"]))
    assert rows[0]["sector"] == "Consumer Cyclical"
    assert _is_fund("", "CCL", EMPTY, rows[0]["industry"]) is False


# ── end to end, over the SQL path ──────────────────────────────────────────

@pytest.fixture()
def massive_db(tmp_path, monkeypatch):
    """4 sessions of MASSIVE-shaped prints: every enrichment column blank."""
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
        ("12/12/2026", "NVDA", 60e6), ("12/11/2026", "NVDA", 40e6),
        ("12/12/2026", "XOM", 20e6), ("12/11/2026", "XOM", 10e6),
        ("12/12/2026", "SPY", 500e6),          # fund, blank everything
        ("12/10/2026", "NVDA", 25e6), ("12/9/2026", "NVDA", 25e6),
        ("12/10/2026", "XOM", 30e6), ("12/9/2026", "XOM", 30e6),
    ]
    for date, tk, n in rows:
        conn.execute(
            "INSERT INTO darkpool_trades (date, timestamp, ticker, notional,"
            " security_type, industry, sector) VALUES (?,?,?,?,'','','')",
            (date, "10:00:00", tk, n))
    conn.commit()
    conn.close()
    monkeypatch.setattr(db, "DB_PATH", str(path))
    return path


def test_without_a_resolver_the_card_is_empty_this_was_the_bug(massive_db):
    out = get_sector_flows(days=2)
    assert out["sectors"] == []
    assert out["equityNotional"] == 0
    assert out["unclassified"]["notional"] == 630e6     # everything, SPY included


def test_with_a_resolver_the_window_classifies(massive_db):
    out = get_sector_flows(days=2, resolve_groups=resolver)
    by = {s["sector"]: s for s in out["sectors"]}
    assert set(by) == {"Technology", "Energy"}
    assert by["Technology"]["notional"] == 100e6
    assert by["Energy"]["notional"] == 30e6
    assert by["Technology"]["priorNotional"] == 50e6


def test_the_fund_is_held_out_of_the_ranking_not_credited_to_financial(massive_db):
    """The whole point. SPY is 500e6 of the 630e6 window and resolves to
    "Financial"; a naive resolution would hand Financials a 79% share."""
    out = get_sector_flows(days=2, resolve_groups=resolver)
    assert "Financial" not in {s["sector"] for s in out["sectors"]}
    assert out["funds"]["notional"] == 500e6
    assert out["unclassified"]["notional"] == 0


def test_resolution_keeps_the_parts_reconciling(massive_db):
    out = get_sector_flows(days=2, resolve_groups=resolver)
    parts = (sum(s["notional"] for s in out["sectors"])
             + out["funds"]["notional"] + out["unclassified"]["notional"])
    assert parts == pytest.approx(out["totalNotional"])


def test_subsectors_come_from_the_resolved_industry(massive_db):
    out = get_sector_flows(days=2, resolve_groups=resolver)
    tech = [s for s in out["sectors"] if s["sector"] == "Technology"][0]
    assert [sub["industry"] for sub in tech["subsectors"]] == ["Semiconductors"]


# ── the rotation path, which has a third query of its own ──────────────────

def test_rotation_classifies_and_holds_the_fund_out(massive_db):
    out = get_sector_rotation(days=2, lookback_days=4, min_notional=0,
                              resolve_groups=resolver)
    assert out["equityNotional"] == 130e6        # NVDA 100 + XOM 30, not SPY
    assert out["funds"]["notional"] == 500e6
    assert out["unclassified"]["notional"] == 0


def test_rotation_without_a_resolver_classifies_nothing(massive_db):
    out = get_sector_rotation(days=2, lookback_days=4, min_notional=0)
    assert out["equityNotional"] == 0
    assert out["rotatingIn"] == [] and out["rotatingOut"] == []


@pytest.fixture()
def massive_db_long(tmp_path, monkeypatch):
    """24 sessions of MASSIVE-shaped prints -- enough history to clear
    ROTATION_MIN_BASELINE, so the PACE percentile is actually computed."""
    from api import darkpool_db as db

    path = tmp_path / "darkpool_long.db"
    conn = sqlite3.connect(path)
    conn.execute("""
        CREATE TABLE darkpool_trades (
            id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT, timestamp TEXT,
            ticker TEXT, volume REAL, price REAL, pct_avg30 REAL, notional REAL,
            message TEXT, type TEXT, security_type TEXT, industry TEXT,
            sector TEXT, avg30day REAL, float_shares REAL, earnings_date TEXT)
    """)
    for day in range(1, 25):                       # 12/1/2026 .. 12/24/2026
        date = f"12/{day}/2026"
        # The two newest sessions are the current window: NVDA surges there,
        # so Technology's share genuinely shifts rather than sitting flat.
        nvda = 80e6 if day >= 23 else 10e6
        for tk, n in (("NVDA", nvda), ("XOM", 10e6), ("SPY", 100e6)):
            conn.execute(
                "INSERT INTO darkpool_trades (date, timestamp, ticker, notional,"
                " security_type, industry, sector) VALUES (?,?,?,?,'','','')",
                (date, "10:00:00", tk, n))
    conn.commit()
    conn.close()
    monkeypatch.setattr(db, "DB_PATH", str(path))
    return path


def test_the_pace_baseline_sees_resolved_sectors(massive_db_long):
    """The baseline is a SEPARATE query over `lookback_days` sessions. It used
    to GROUP BY the dead sector column in SQL, so it stayed blind even once the
    window rows were resolved -- every percentile would come back None."""
    out = get_sector_rotation(days=2, lookback_days=24, min_notional=0,
                              min_shift=0.0, resolve_groups=resolver)
    assert out["baselineSessions"] == 24
    rows = (out["rotatingIn"] or []) + (out["rotatingOut"] or [])
    assert rows, "expected the resolved window to produce rotation rows"
    assert any(r.get("percentile") is not None for r in rows), \
        "the pace baseline resolved no sectors"


def test_the_fund_never_reaches_the_pace_baseline(massive_db_long):
    """SPY is 100e6 of every session. If it leaked into the baseline it would
    land in Financial and show up as a ranked sector."""
    out = get_sector_rotation(days=2, lookback_days=24, min_notional=0,
                              min_shift=0.0, resolve_groups=resolver)
    rows = (out["rotatingIn"] or []) + (out["rotatingOut"] or []) + (out["bySize"] or [])
    assert "Financial" not in {r.get("sector") for r in rows}
    assert out["funds"]["notional"] == 200e6        # 2 sessions x 100e6
