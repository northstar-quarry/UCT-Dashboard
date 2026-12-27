"""Reported growth (`beats_insiders_funds.growth_fields`) and the four earnings screens built on it. Every figure is invented."""
from __future__ import annotations

import importlib

import pytest

from api.services import earnings_intel as EI
from api.services.screener import beats_insiders_funds as BIF
from api.services.screener import saved_screens

DAY = "2026-11-20"
DATES = {1: "05-07", 2: "08-06", 3: "11-05", 4: "02-05"}


def _q(fy, fq, eps, before, rev=None, rev_before=None):
    """One reported quarter, its growth worked out by the copy's own rule."""
    q = {"reported": True, "report_date": f"{fy + (fq == 4)}-{DATES[fq]}", "fiscal_year": fy, "fiscal_quarter": fq,
         "eps_actual": eps}
    q["eps_yoy_pct"], q["eps_yoy_note"] = EI._yoy(eps, before)
    q["rev_yoy_pct"], q["rev_yoy_note"] = EI._yoy(rev, rev_before)
    return q


def _vals(*quarters):
    vals, state = BIF.stock_earnings({"quarters": list(quarters)}, DAY)
    assert state == "ok"
    return {k: v for k, v in vals.items() if "yoy" in k or "accel" in k or "turned" in k}


def test_growth_the_weakest_of_three_and_how_long_it_has_been_rising():
    got = _vals(_q(2026, 3, 1.50, 1.00, 130, 100), _q(2026, 2, 1.40, 1.00, 125, 100), _q(2026, 1, 1.30, 1.00, 128, 100),
                _q(2025, 4, 1.35, 1.00, 110, 100))
    assert got == {"eps_yoy_last": 50.0, "eps_yoy_prior": 40.0, "eps_yoy_low_3": 30.0, "eps_accel_reports": 2,
                   "sales_yoy_last": 30.0, "sales_yoy_low_3": 25.0, "sales_accel_reports": 1, "turned_profit_last": 0}


def test_growth_that_did_not_rise_is_a_zero_not_a_blank():
    got = _vals(_q(2026, 3, 1.2, 1.0), _q(2026, 2, 1.4, 1.0))
    assert got["eps_accel_reports"] == 0 and got["eps_yoy_last"] == 20.0 and "eps_yoy_low_3" not in got


def test_a_shrinking_loss_is_not_growth():
    """The copy says +50% for a loss cut in half. A screen for growth must not list it."""
    q = _q(2026, 3, -0.5, -1.0)
    assert q["eps_yoy_pct"] == 50.0 and q["eps_yoy_note"] == "loss_narrowing", "the copy still says it this way"
    assert _vals(q, _q(2026, 2, 1.2, 1.0)) == {"eps_yoy_prior": 20.0, "turned_profit_last": 0}


def test_a_loss_turned_into_a_profit_has_no_percent_and_is_said_as_that():
    assert _vals(_q(2026, 3, 0.2, -0.1)) == {"turned_profit_last": 1}
    assert _vals(_q(2026, 3, -0.2, 0.1)) == {"turned_profit_last": 0}
    assert _vals(_q(2026, 3, 0.2, None)) == {}, "no year-ago quarter: nothing is said"


def test_a_missing_quarter_ends_the_run():
    got = _vals(_q(2026, 3, 1.5, 1.0), _q(2026, 1, 1.3, 1.0), _q(2025, 4, 1.2, 1.0))
    assert got == {"eps_yoy_last": 50.0, "turned_profit_last": 0}, "2026 Q2 is missing: nothing is compared across it"


def test_the_growth_family_is_the_members_own_with_every_column_in_its_view():
    from api.services.screener import filters, snapshot_db
    assert {"key": "earnings_growth", "label": "Earnings Growth"} in filters.CATEGORIES
    assert {k for k, f in filters.FILTERS.items() if f["category"] == "earnings_growth"} == set(BIF.GROWTH_COLUMNS)
    catalog = {f["key"]: f for f in filters.field_catalog()}
    for c in BIF.GROWTH_COLUMNS:
        f = filters.FILTERS[c]
        assert f["column"] == c and c in snapshot_db.COLUMNS and c in filters.VIEWS["earnings_growth"]["columns"]
        assert f["type"] == ("bool" if c == "turned_profit_last" else "range") and catalog[c].get("agent_omit") is True, c
    assert {"eps_accel_reports", "sales_accel_reports", "turned_profit_last"} == set(BIF.GROWTH_COLUMNS) & snapshot_db._INT


# ── the screens, over a real table ──────────────────────────────────

@pytest.fixture
def rows(monkeypatch, tmp_path):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    from api.services.screener import query, snapshot_db
    importlib.reload(snapshot_db)
    importlib.reload(query)
    good = {"rs_rank": 92, "above_50sma": 1, "dollar_vol_30d": 5e7, "price": 40, "eps_yoy_last": 60, "eps_yoy_low_3": 30,
            "eps_accel_reports": 2, "sales_yoy_last": 25, "turned_profit_last": 0, "base_pivot_dist_pct": -2.0,
            "snapshot_date": DAY, "built_at": 1}
    off = {"WEAK": {"eps_yoy_last": 24, "eps_yoy_low_3": 24}, "SALE": {"sales_yoy_last": 5}, "SLOW": {"rs_rank": 60},
           "THIN": {"dollar_vol_30d": 1e6}, "DOWN": {"above_50sma": 0}, "FAR": {"base_pivot_dist_pct": -9.0},
           "FLAT": {"eps_accel_reports": 1}, "TURN": {"eps_yoy_last": None, "eps_yoy_low_3": None, "turned_profit_last": 1},
           "BLNK": {"eps_yoy_last": None, "eps_yoy_low_3": None, "eps_accel_reports": None, "turned_profit_last": None}}
    snapshot_db.init_db()
    snapshot_db.upsert_rows([{**good, "ticker": "GOOD"}] + [{**good, "ticker": t, **ch} for t, ch in off.items()])

    def run(sid):
        spec = next(s for s in saved_screens.starters() if s["id"] == sid)["spec"]
        return {r["ticker"] for r in query.run_scan(spec)["rows"]}
    return run


@pytest.mark.parametrize("sid, want", [
    ("starter_growth_near_buy_point", {"GOOD", "FLAT"}),
    ("starter_earnings_leaders", {"GOOD", "FLAT", "FAR"}),
    ("starter_earnings_accelerating", {"GOOD", "FAR"}),
    ("starter_turned_profitable", {"TURN"}),
])
def test_each_earnings_screen_lists_what_its_words_say(rows, sid, want):
    assert rows(sid) == want
