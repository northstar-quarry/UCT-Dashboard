"""The Market Tide sector table names a sector-less print HONESTLY.

⚰️ The defect this pins, measured on prod 2027-01-02 for session 2026-12-31: the tape
writes a stringified Python None as the literal TEXT "None". That string is TRUTHY, so
`(x or "").strip() or UNCLASSIFIED` sailed straight past it and "None" became its own sector
holding 131,602 of 182,728 prints -- 72% of the tape -- sitting next to 'Unclassified' in
direct contradiction of the card's own footnote.

⭐ And the fix is NOT "fold it into Unclassified". The same label covered two different
facts: the ETF tape was 99% sector-less (108,606 of 109,620) because SPY and QQQ HAVE no
sector, while the stock tape was 30% (21,230 of 70,931) because the sector was genuinely
missing. Calling the most liquid instruments on the tape unclassifiable would be a second
wrong answer, so the tape a print was READ FROM decides the name.
"""
from __future__ import annotations

import datetime as _d

import pytest

from api.services.options_analytics import market_tide as mt
from api.services.options_analytics import tide_extras as tx

HEADER = ("CreatedDate,CreatedTime,Symbol,Type,Volume,Price,Side,CallPut,Strike,Spot,Premium,"
          "ExpirationDate,Color,ImpliedVolatility,Dte,ER,StockEtf,Sector,Uoa,Weekly,MktCap,OI"
          ).split(",")


def _row(sym, sector, side="AA", cp="CALL", prem="50000"):
    r = {k: "" for k in HEADER}
    r.update({"CreatedDate": "10/2/2026", "CreatedTime": "9:30:15 AM", "Symbol": sym,
              "Type": "SWEEP", "Volume": "200", "Price": "2.50", "Side": side, "CallPut": cp,
              "Strike": "190", "Spot": "188.2", "Premium": prem,
              "ExpirationDate": "10/9/2026", "Sector": sector})
    return r


#: stocks rows, etfs rows -- the shapes the defect actually produced
STOCKS = [_row("NVDA", "Information Technology"), _row("ACME", "None"),
          _row("BETA", ""), _row("GAMMA", "null"), _row("DELTA", "nan"),
          _row("EPS", "None", side="", cp="PUT", prem="30000")]
ETFS = [_row("SPY", "None"), _row("QQQ", "None"), _row("XLF", "Financials")]


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    mt.clear_cache()
    monkeypatch.setattr(mt, "_now", lambda: _d.datetime(2026, 10, 2, 12, 6, tzinfo=mt._ET))

    def read(path, add):
        for r in (STOCKS if path.endswith("/data") else ETFS):
            add(dict(r))
        return True
    monkeypatch.setattr(mt, "_read", read)
    yield
    mt.clear_cache()


def _sectors(scope="all"):
    mt.build(scope)
    return {s["sector"]: s for s in mt._EXTRAS[scope]["sectors"]}


# ── the normaliser itself ─────────────────────────────────────

@pytest.mark.parametrize("raw", ["None", "none", "NONE", "null", "nan", "", "   ", None])
def test_stringified_null_is_unclassified_on_the_stock_tape(raw):
    assert tx._norm_sector(raw, "stocks") == tx.UNCLASSIFIED


@pytest.mark.parametrize("raw", ["None", "none", "null", "nan", "", None])
def test_stringified_null_is_index_and_etf_on_the_etf_tape(raw):
    # ⭐ An ETF has no sector to give. Naming it 'Unclassified' would be a data-quality
    # claim about SPY, which is false.
    assert tx._norm_sector(raw, "etfs") == tx.ETF_NO_SECTOR


@pytest.mark.parametrize("raw", ["Energy", "Information Technology", "Real Estate", "Financials"])
def test_a_real_sector_is_untouched_on_either_tape(raw):
    assert tx._norm_sector(raw, "stocks") == raw
    assert tx._norm_sector(raw, "etfs") == raw


@pytest.mark.parametrize("raw", ["Unknown", "n/a", "N/A", "-", "Misc"])
def test_the_normaliser_is_DELIBERATELY_narrow(raw):
    # ⛔ Only stringified-null artifacts are folded. These were never measured on this tape,
    # and widening the set past what was measured is how a real label quietly disappears.
    assert tx._norm_sector(raw, "stocks") == raw


# ── end to end, through the real build ────────────────────────────

def test_no_sector_is_ever_named_None():
    assert "None" not in _sectors(), "the literal 'None' is a sector again"


def test_the_etf_tape_lands_in_index_and_etf_not_unclassified():
    s = _sectors("etfs")
    assert s[tx.ETF_NO_SECTOR]["prints"] == 2          # SPY + QQQ
    assert "None" not in s
    assert tx.UNCLASSIFIED not in s, "an ETF was called unclassifiable"
    assert s["Financials"]["prints"] == 1              # XLF keeps its real sector


def test_the_stock_tape_folds_every_spelling_into_one_unclassified():
    s = _sectors("stocks")
    # ACME "None" + BETA "" + GAMMA "null" + DELTA "nan" + EPS "None" = 5
    assert s[tx.UNCLASSIFIED]["prints"] == 5
    assert s["Information Technology"]["prints"] == 1


def test_the_two_tapes_stay_APART_on_the_all_scope():
    # ⛔ The whole point: one bucket per MEANING, not one bucket for both.
    s = _sectors("all")
    assert s[tx.ETF_NO_SECTOR]["prints"] == 2
    assert s[tx.UNCLASSIFIED]["prints"] == 5


# ── the invariant I wrongly reported as broken ────────────────────

@pytest.mark.parametrize("scope", ["all", "stocks", "etfs"])
def test_the_sector_rows_RECONCILE_with_the_headline(scope):
    """⭐ Pinned because it was doubted and measured TRUE. One read feeds both accumulators
    through identical guards, so the sector table must add up to the headline exactly. A guard
    here means the next reader can check the claim instead of re-deriving it off a screenshot,
    which is how it got called a defect in the first place."""
    head = mt.build(scope)
    sec = mt._EXTRAS[scope]["sectors"]
    assert sum(s["prints"] for s in sec) == head["prints_counted"]
    assert sum(s["prints_unsigned"] for s in sec) == head["prints_unsigned"]
    for k in ("net_call_premium", "net_put_premium", "net_premium"):
        assert sum(s["totals"][k] for s in sec) == head["totals"][k], k


# ── the defect shape cannot come back ────────────────────────

def test_add_resolves_the_sector_through_the_normaliser():
    import inspect
    src = inspect.getsource(tx.TideExtras.add)
    assert "_norm_sector(" in src, "add() stopped normalising the sector"
    assert 'or UNCLASSIFIED' not in src, (
        "add() went back to a bare `or UNCLASSIFIED`, which the TRUTHY string 'None' walks past")


def test_a_captured_print_carries_the_RESOLVED_sector():
    # ⛔ A print also travels into the minute and block lists. If it kept the raw "None"
    # there while the sector table filed it under Unclassified, ONE print would wear TWO
    # names on ONE screen -- the second-authority-over-one-value defect this file already
    # carries a scar from. Resolving in _print, once, at capture, is what prevents it.
    # ⚠ Added after a mutant that stripped _print's normalisation scored GREEN: the rest
    # of this file watches the sector TABLE and could not see the prints underneath it.
    assert tx._as_dict(tx._print(_row("SPY", "None"), 50000.0, "etfs"))["sector"] == tx.ETF_NO_SECTOR
    assert tx._as_dict(tx._print(_row("ACME", "None"), 50000.0, "stocks"))["sector"] == tx.UNCLASSIFIED
    assert tx._as_dict(tx._print(_row("XOM", "Energy"), 50000.0, "stocks"))["sector"] == "Energy"


def test_build_tells_the_accumulator_which_tape_it_is_reading():
    import inspect
    src = inspect.getsource(mt.build)
    assert "TideExtras(name)" in src, (
        "build() stopped tagging the part with its source, so an ETF print can no longer be "
        "told from a stock print with a missing sector")
