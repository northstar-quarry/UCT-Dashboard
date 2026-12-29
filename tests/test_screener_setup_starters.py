"""The ready-made setups from the base library, and the distance from the buy point they read (2026-12-27)."""
import re

import pytest

from api.services.screener import base_catalog, filters, on_lists, query, saved_screens
from api.services.screener import snapshot_builder as builder
from api.services.screener import snapshot_db as sdb

SETUPS = {s["id"]: s for s in saved_screens.setup_starters()}
DAY = "2026-12-24"


def _row(ticker, **over):
    """A liquid RS 95 leader above its 50 day, 3% under the buy point of a cup with handle."""
    return {"ticker": ticker, "snapshot_date": DAY, "price": 97.0, "chg_pct_1d": 1.0, "rs_rank": 95, "above_50sma": 1,
            "dollar_vol_30d": 5e7, "security_type": "CS", "base_matches": ",cup-with-handle,", "base_pivot_px": 100.0,
            "base_pivot_dist_pct": -3.0, **over}


@pytest.fixture
def scan(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    sdb.init_db()

    def run(sid, *rows):
        sdb.upsert_rows(list(rows))
        spec = next(s for s in saved_screens.starters() if s["id"] == sid)["spec"]
        return [r["ticker"] for r in query.run_scan(dict(spec))["rows"]]
    return run


# ── the column ──────────────────────────────────────────────────────────────

@pytest.mark.parametrize("pivot,want", [(110.0, round((100 / 110 - 1) * 100, 2)), (80.0, 25.0), (None, None), (0.0, None)])
def test_the_build_measures_the_price_against_the_pivot_of_its_own_base(monkeypatch, pivot, want):
    from api.services.screener import bases
    real = bases.classify
    monkeypatch.setattr(bases, "classify", lambda *a, **k: {**real(*a, **k), "base_pivot_px": pivot})
    bars = [{"t": 20260101 + i, "o": 100.0, "h": 101.0, "l": 99.0, "c": 100.0, "v": 1e6} for i in range(28)]
    row = builder.build_row("AAA", bars, None, None)
    assert row["price"] == 100.0 and row.get("base_pivot_dist_pct") == want


# ── the two buy point screens ───────────────────────────────────────────────

def test_near_a_buy_point_takes_the_five_percent_below_it_and_nothing_past_it(scan):
    got = scan("starter_near_buy_point",
               _row("NEAR"), _row("EDGE", base_pivot_dist_pct=-5.0, rs_rank=94), _row("AT", base_pivot_dist_pct=0.0, rs_rank=93),
               _row("FAR", base_pivot_dist_pct=-5.01), _row("PAST", base_pivot_dist_pct=0.5),
               _row("NOPIVOT", base_pivot_dist_pct=None, base_pivot_px=None), _row("WEAK", rs_rank=89),
               _row("THIN", dollar_vol_30d=1.9e7), _row("CHEAP", price=4.9), _row("UNDER50", above_50sma=0),
               _row("FUND", security_type="ETF"))
    assert got == ["NEAR", "EDGE", "AT"]                                        # strongest first


def test_through_a_buy_point_today_needs_yesterday_at_or_under_it(scan):
    got = scan("starter_through_buy_point",
               _row("CROSSED", base_pivot_dist_pct=2.0, chg_pct_1d=3.0),        # yesterday about 1% under
               _row("EXACT", base_pivot_dist_pct=2.0, chg_pct_1d=2.0, rs_rank=80),   # yesterday closed on it
               _row("ALREADY", base_pivot_dist_pct=2.0, chg_pct_1d=1.0),        # was past it yesterday
               _row("CHASED", base_pivot_dist_pct=5.5, chg_pct_1d=9.0),         # more than 5% past
               _row("BELOW", base_pivot_dist_pct=-1.0, chg_pct_1d=3.0))
    assert got == ["CROSSED", "EXACT"]


# ── the named structures ────────────────────────────────────────────────────

def test_a_structure_screen_finds_its_own_structure_among_several_and_no_other(scan):
    got = scan("starter_setup_flat_base",
               _row("BOTH", base_matches=",cup-with-handle,flat-base,"), _row("CUP"),
               _row("ONB", base_matches=",base-on-base,"), _row("WEAK", base_matches=",flat-base,", rs_rank=69))
    assert got == ["BOTH"]


def test_every_setup_shares_one_floor_and_puts_the_strongest_first():
    assert len(SETUPS) == len(saved_screens.BASE_SETUPS) + 2 == 12
    known = {s.key for s in base_catalog.ALL_STRUCTURES}
    for sid, s in SETUPS.items():
        spec = s["spec"]
        rules = {f["key"]: f for f in spec["filters"]}
        assert len(rules) == len(spec["filters"]), f"{sid}: the page holds one rule per column"
        assert rules["dollar_vol_30d"]["min"] == 20_000_000 and rules["price"]["min"] == 5 and rules["above_50sma"]["value"] == 1
        assert rules["rs_rank"]["min"] == (90 if sid == "starter_near_buy_point" else 70)
        assert spec["sort"] == {"key": "rs_rank", "dir": "desc"} and spec["view"] == "bases" and not s.get("hidden")
        if "base_structure" in rules:
            value = rules["base_structure"]["value"]
            assert value.strip(",") in known and value == base_catalog.match_value(value.strip(",")), \
                f"{sid}: an unwrapped name also matches every longer name that holds it"


def test_a_setup_never_claims_an_edge():
    """Only three structures have a published measured result and most have none, so no line may promise one."""
    for s in SETUPS.values():
        assert not re.search(r"win|edge|outperform|profit|return|best|proven", s["description"], re.I), s["description"]


def test_their_view_shows_the_base_the_buy_point_and_the_strength():
    assert {"base_render", "base_pivot_px", "base_pivot_dist_pct", "rs_rank"} <= set(filters.VIEWS["bases"]["columns"])


# ── the pattern engine's screens step aside ─────────────────────────────────

def test_the_pattern_engine_screens_are_served_but_not_offered(monkeypatch):
    """Their labels were mostly not true on the chart (2026-12-26). Hidden, not removed: a pinned one still opens."""
    monkeypatch.setenv(saved_screens.PATTERN_PRESETS_FLAG, "1")
    engine = [s for s in saved_screens.starters() if s["id"].startswith("starter_pattern_")]
    assert len(engine) == len(saved_screens.PATTERN_PRESETS) and all(s["hidden"] is True for s in engine)
    assert "pattern_engine_id" in filters.FILTERS                                # and the filter stays


# ── no ready-made screen opens on stocks nobody can trade ───────────────────

def test_every_offered_screen_has_a_floor(monkeypatch):
    monkeypatch.setenv("WISDOM_ARCHIVE_ENABLED", "1")
    #: large caps only, and the firm's own TC2000 column with its own volume rule, row for row
    own_floor = {"starter_value_quality": "market_cap", "starter_gap_movers": "market_cap", "starter_anticipation": "min_volume_3d_prior"}
    for s in saved_screens.starters():
        if s.get("hidden"):
            continue
        keys = {f["key"] for f in s["spec"]["filters"]}
        if s["id"] == on_lists.SCREEN_ID:
            continue                                   # its stocks come from the lists checked here, each with its floor
        assert own_floor.get(s["id"], "dollar_vol_30d") in keys, s["id"]
        assert "price" in keys or s["id"] in {"starter_value_quality", "starter_trend_template", "starter_tight_base"}, s["id"]
