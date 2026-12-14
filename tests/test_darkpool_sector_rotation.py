"""Dark-pool sector ROTATION: share shift, pace percentile, driver, breadth.

A ranking by size is not a signal — Technology is the largest dark-pool sector
every week. These lock the rules that make the card say something new instead.
"""
import pytest

from api.darkpool_db import (
    ROTATION_MIN_BASELINE,
    _build_sector_rotation,
    _percentile_of,
    _rolling_means,
    _rotation_rows,
)

EMPTY = frozenset()


def _r(ticker, sector, industry, n, c=1, security_type="Equity"):
    return {"ticker": ticker, "sector": sector, "industry": industry,
            "n": n, "c": c, "security_type": security_type}


def _d(sector, industry, date, n):
    return {"sector": sector, "industry": industry, "date": date, "n": n}


def _build(cur, prior=(), daily=(), days=2, base_dates=None, min_shift=0.5,
           min_notional=1.0, top_n=6, top_subs=6):
    base = base_dates if base_dates is not None else ["d2", "d1"]
    return _build_sector_rotation(list(cur), list(prior), list(daily),
                                  ["d2", "d1"], ["d0", "d-1"], base, days,
                                  EMPTY, min_notional, top_n, top_subs, min_shift)


# ── rolling means + percentile ─────────────────────────────────────────────

def test_rolling_means_walks_every_window():
    assert _rolling_means([1, 2, 3, 4], 2) == [1.5, 2.5, 3.5]
    assert _rolling_means([5, 5, 5], 3) == [5.0]
    assert _rolling_means([1, 2], 3) == []          # shorter than the window
    assert _rolling_means([], 2) == []


def test_percentile_needs_a_real_population():
    thin = list(range(ROTATION_MIN_BASELINE - 1))
    assert _percentile_of(5, thin) is None          # too few samples to mean anything
    assert _percentile_of(5, []) is None
    full = list(range(ROTATION_MIN_BASELINE))
    assert _percentile_of(999, full) == 100.0
    assert _percentile_of(-1, full) == 0.0


def test_percentile_is_the_share_at_or_below():
    pop = [float(i) for i in range(100)]            # 0..99
    assert _percentile_of(49, pop) == pytest.approx(50.0)


# ── the ranking is share shift, not size ───────────────────────────────────

def test_a_sector_that_grows_but_grows_less_than_the_tape_rotates_OUT():
    # The whole point. Consumer Cyclical's DOLLARS rise, but its slice of the
    # tape shrinks — that is rotation out, and a size ranking would never say so.
    out = _build(
        [_r("NVDA", "Technology", "Semis", 900.0), _r("AMZN", "Consumer Cyclical", "Retail", 110.0)],
        [_r("NVDA", "Technology", "Semis", 100.0), _r("AMZN", "Consumer Cyclical", "Retail", 100.0)],
    )
    names_out = [r["sector"] for r in out["rotatingOut"]]
    assert "Consumer Cyclical" in names_out
    cc = next(r for r in out["rotatingOut"] if r["sector"] == "Consumer Cyclical")
    assert cc["shareShift"] < 0                 # lost share
    assert cc["change"] == pytest.approx(10.0)  # while dollars ROSE 10%
    assert out["rotatingIn"][0]["sector"] == "Technology"


def test_share_shift_orders_the_sections():
    out = _build(
        [_r("A", "Big", "I", 600.0), _r("B", "Small", "I", 400.0)],
        [_r("A", "Big", "I", 550.0), _r("B", "Small", "I", 450.0)],
    )
    assert [r["sector"] for r in out["rotatingIn"]] == ["Big"]
    assert [r["sector"] for r in out["rotatingOut"]] == ["Small"]
    assert out["rotatingIn"][0]["sharePrior"] == pytest.approx(55.0)
    assert out["rotatingIn"][0]["shareNow"] == pytest.approx(60.0)
    assert out["rotatingIn"][0]["shareShift"] == pytest.approx(5.0)


def test_a_shift_under_the_floor_is_not_a_rotation():
    # 0.2pp is noise; without a floor the card fills with it.
    rows = _rotation_rows(
        {"X": {"notional": 502.0, "prints": 1, "tickers": {"T": 502.0}}},
        {"X": {"notional": 498.0, "prints": 1, "tickers": {"T": 498.0}}},
        1000.0, 1000.0, {}, 1.0)
    assert rows[0]["shareShift"] == pytest.approx(0.4)
    out = _build([_r("T", "X", "I", 502.0), _r("U", "Y", "I", 498.0)],
                 [_r("T", "X", "I", 498.0), _r("U", "Y", "I", 502.0)], min_shift=0.5)
    assert out["rotatingIn"] == [] and out["rotatingOut"] == []


# ── driver attribution ─────────────────────────────────────────────────────

def test_driver_is_measured_against_the_gross_move_not_the_net():
    # Sector net is +50 while NVDA is +150 and AMD is -100. Against the NET,
    # NVDA would print "300% of move", which is nonsense. Against the gross
    # gain it is 100%, which is true and readable.
    rows = _rotation_rows(
        {"Tech": {"notional": 150.0, "prints": 2, "tickers": {"NVDA": 150.0, "AMD": 0.0}}},
        {"Tech": {"notional": 100.0, "prints": 2, "tickers": {"NVDA": 0.0, "AMD": 100.0}}},
        200.0, 1000.0, {}, 1.0)
    d = rows[0]["driver"]
    assert d["t"] == "NVDA" and d["delta"] == 150.0
    assert d["pctOfMove"] == pytest.approx(100.0)


def test_driver_of_a_falling_sector_is_the_biggest_faller():
    out = _build(
        [_r("UNH", "Healthcare", "Plans", 20.0), _r("LLY", "Healthcare", "Drugs", 80.0),
         _r("NVDA", "Technology", "Semis", 900.0)],
        [_r("UNH", "Healthcare", "Plans", 260.0), _r("LLY", "Healthcare", "Drugs", 100.0),
         _r("NVDA", "Technology", "Semis", 100.0)],
    )
    hc = next(r for r in out["rotatingOut"] if r["sector"] == "Healthcare")
    assert hc["driver"]["t"] == "UNH"
    assert hc["driver"]["delta"] == -240.0
    assert hc["driver"]["pctOfMove"] == pytest.approx(240 / 260 * 100)


def test_no_driver_when_nothing_moved_the_sector_s_way():
    # Share fell, but the one name in it actually grew — there is no "down
    # driver" to name, and inventing one would be a lie.
    out = _build(
        [_r("NEE", "Utilities", "Electric", 102.0), _r("NVDA", "Technology", "Semis", 900.0)],
        [_r("NEE", "Utilities", "Electric", 100.0), _r("NVDA", "Technology", "Semis", 100.0)],
    )
    u = next(r for r in out["rotatingOut"] if r["sector"] == "Utilities")
    assert u["driver"] is None


# ── breadth ────────────────────────────────────────────────────────────────

def test_breadth_separates_one_cross_from_a_real_bid():
    one = _rotation_rows(
        {"S": {"notional": 500.0, "prints": 1, "tickers": {"A": 410.0, "B": 45.0, "C": 45.0}}},
        {"S": {"notional": 150.0, "prints": 3, "tickers": {"A": 10.0, "B": 70.0, "C": 70.0}}},
        1000.0, 1000.0, {}, 1.0)[0]
    assert one["breadth"] == {"moved": 1, "total": 3}      # one name carried it

    broad = _rotation_rows(
        {"S": {"notional": 500.0, "prints": 3, "tickers": {"A": 170.0, "B": 170.0, "C": 160.0}}},
        {"S": {"notional": 150.0, "prints": 3, "tickers": {"A": 50.0, "B": 50.0, "C": 50.0}}},
        1000.0, 1000.0, {}, 1.0)[0]
    assert broad["breadth"] == {"moved": 3, "total": 3}


# ── funds, baseline, subsectors ────────────────────────────────────────────

def test_a_fund_with_a_bogus_sector_never_reaches_the_rotation():
    out = _build(
        [_r("SPY", "Financial Services", "Asset Management", 9000.0, 1, "ETF/Fund"),
         _r("JPM", "Financial Services", "Banks", 300.0),
         _r("NVDA", "Technology", "Semis", 100.0)],
        [_r("SPY", "Financial Services", "Asset Management", 9000.0, 1, "ETF/Fund"),
         _r("JPM", "Financial Services", "Banks", 100.0),
         _r("NVDA", "Technology", "Semis", 300.0)],
    )
    fin = next(r for r in out["rotatingIn"] if r["sector"] == "Financial Services")
    assert fin["notional"] == 300.0            # JPM only
    assert out["funds"]["notional"] == 9000.0
    assert out["equityNotional"] == 400.0      # funds are not in the base either


def test_percentile_is_attached_from_the_daily_series():
    # 30 quiet sessions then a loud window: the current pace tops its own history.
    daily = [_d("Technology", "Semis", f"d{i}", 10.0) for i in range(30)]
    base = [f"d{i}" for i in range(29, -1, -1)]      # newest first, as _resolve_dates gives
    # A second sector is required for share to be able to move at all: with one
    # sector its share is 100% in both windows and nothing ever rotates.
    out = _build([_r("NVDA", "Technology", "Semis", 500.0), _r("JPM", "Financial", "Banks", 100.0)],
                 [_r("NVDA", "Technology", "Semis", 100.0), _r("JPM", "Financial", "Banks", 100.0)],
                 daily=daily, days=1, base_dates=base)
    tech = out["rotatingIn"][0]
    assert tech["percentile"] == 100.0
    assert out["baselineSessions"] == 30


def test_percentile_is_none_without_enough_history():
    daily = [_d("Technology", "Semis", f"d{i}", 10.0) for i in range(5)]
    base = [f"d{i}" for i in range(4, -1, -1)]
    out = _build([_r("NVDA", "Technology", "Semis", 500.0), _r("JPM", "Financial", "Banks", 100.0)],
                 [_r("NVDA", "Technology", "Semis", 100.0), _r("JPM", "Financial", "Banks", 100.0)],
                 daily=daily, days=1, base_dates=base)
    assert out["rotatingIn"][0]["percentile"] is None


def test_sector_rows_name_the_subsector_driving_them():
    out = _build(
        [_r("NVDA", "Technology", "Semiconductors", 800.0),
         _r("MSFT", "Technology", "Software", 100.0),
         _r("JPM", "Financial Services", "Banks", 100.0)],
        [_r("NVDA", "Technology", "Semiconductors", 100.0),
         _r("MSFT", "Technology", "Software", 100.0),
         _r("JPM", "Financial Services", "Banks", 800.0)],
    )
    tech = out["rotatingIn"][0]
    assert tech["sector"] == "Technology"
    assert tech["driverIndustry"] == "Semiconductors"
    assert tech["driver"]["t"] == "NVDA"


def test_subsector_rows_rank_independently_of_their_parent():
    # Tech is flat overall — Semis up, Software down by the same amount — so the
    # sector view hides a real rotation the subsector view must still show.
    out = _build(
        [_r("NVDA", "Technology", "Semiconductors", 500.0),
         _r("MSFT", "Technology", "Software", 100.0)],
        [_r("NVDA", "Technology", "Semiconductors", 100.0),
         _r("MSFT", "Technology", "Software", 500.0)],
    )
    assert [r["industry"] for r in out["subsectorsIn"]] == ["Semiconductors"]
    assert [r["industry"] for r in out["subsectorsOut"]] == ["Software"]
    assert out["subsectorsIn"][0]["sector"] == "Technology"


def test_empty_input_is_safe():
    out = _build([])
    assert out["rotatingIn"] == [] and out["rotatingOut"] == []
    assert out["equityNotional"] == 0.0 and out["bySize"] == []


def test_a_lone_sector_cannot_rotate():
    # With one sector its share is 100% in both windows, so SHIFT is zero by
    # construction. Rotation is a statement about the mix, not about one name.
    out = _build([_r("NVDA", "Technology", "Semis", 900.0)],
                 [_r("NVDA", "Technology", "Semis", 100.0)])
    assert out["rotatingIn"] == [] and out["rotatingOut"] == []
    assert out["bySize"][0]["sector"] == "Technology"   # still counted by size


# ── VS OWN NORMAL: the multiple that replaced the printed percentile ────────
# (2026-12-13) The card prints "2.3x", not "100th". The percentile is still
# computed and still drives the colour and the headline gate, but it is no
# longer what a reader sees, because an ordinal beside a list of sectors reads
# as a league table and was misread as exactly that.

from api.darkpool_db import _pace_multiple  # noqa: E402


def test_the_multiple_is_against_the_sectors_own_median():
    pop = [100.0] * ROTATION_MIN_BASELINE
    assert _pace_multiple(230.0, pop) == pytest.approx(2.3)
    assert _pace_multiple(100.0, pop) == pytest.approx(1.0)
    assert _pace_multiple(61.0, pop) == pytest.approx(0.61)


def test_the_baseline_is_a_median_not_a_mean():
    """⭐ One enormous session must not redefine 'usual'. With a mean baseline
    the outlier below drags the divisor up and a genuinely busy window reads as
    ordinary, which is the whole failure the column exists to avoid."""
    pop = [100.0] * (ROTATION_MIN_BASELINE - 1) + [10_000.0]
    mean = sum(pop) / len(pop)
    assert mean > 500                       # the outlier really does distort it
    assert _pace_multiple(200.0, pop) == pytest.approx(2.0)   # median, so 2x
    assert _pace_multiple(200.0, pop) > 200.0 / mean          # not the mean


def test_a_thin_baseline_yields_no_multiple():
    """Same bar as the percentile. A multiple off four samples is not a
    baseline, and a made-up one is worse than none."""
    assert _pace_multiple(200.0, [100.0] * (ROTATION_MIN_BASELINE - 1)) is None
    assert _pace_multiple(200.0, []) is None


def test_a_zero_median_yields_no_multiple_rather_than_a_divide_by_zero():
    assert _pace_multiple(200.0, [0.0] * ROTATION_MIN_BASELINE) is None


def test_rows_carry_the_multiple_they_are_given():
    cur = {"Technology": {"notional": 100.0, "prints": 2, "tickers": {"NVDA": 100.0}}}
    pri = {"Technology": {"notional": 50.0, "prints": 1, "tickers": {"NVDA": 50.0}}}
    rows = _rotation_rows(cur, pri, 100.0, 50.0, {"Technology": 97.0}, 1.0,
                          {"Technology": 2.31})
    assert rows[0]["percentile"] == 97.0        # still computed, drives colour
    assert rows[0]["paceMultiple"] == pytest.approx(2.31)


def test_a_row_without_a_multiple_map_still_builds():
    cur = {"Energy": {"notional": 100.0, "prints": 1, "tickers": {"XOM": 100.0}}}
    rows = _rotation_rows(cur, {}, 100.0, 1.0, {}, 1.0)
    assert rows[0]["paceMultiple"] is None


# ── BREADTH: dollar concentration, which a count cannot express ─────────────

def test_top_five_concentration_is_measured_against_the_gross_move():
    """Five names of 1.0 against a gross rise of 10.0 is 50%, and the count
    (10 of 10 up) says nothing about that."""
    cur = {"Tech": {"notional": 10.0, "prints": 10,
                    "tickers": {f"T{i}": 1.0 for i in range(10)}}}
    rows = _rotation_rows(cur, {}, 10.0, 1.0, {}, 1.0)
    assert rows[0]["breadth"] == {"moved": 10, "total": 10}
    assert rows[0]["topNPctOfMove"] == pytest.approx(50.0)


def test_one_name_carrying_everything_reads_as_one_hundred_percent():
    cur = {"Tech": {"notional": 20.0, "prints": 1, "tickers": {"NVDA": 20.0}}}
    rows = _rotation_rows(cur, {}, 20.0, 1.0, {}, 1.0)
    assert rows[0]["topNPctOfMove"] == pytest.approx(100.0)


def test_concentration_counts_only_names_moving_the_rows_own_way():
    """A falling row's concentration is about what FELL. Names rising inside a
    falling sector belong to the other side of the gross move, not this one."""
    cur = {"Tech": {"notional": 10.0, "prints": 3,
                    "tickers": {"A": 1.0, "B": 1.0, "UP": 8.0}}}
    pri = {"Tech": {"notional": 40.0, "prints": 3,
                    "tickers": {"A": 20.0, "B": 20.0, "UP": 0.0}}}
    # Totals chosen so the SHARE falls (10% now against 40% before); the row's
    # direction comes from share, not from its own dollars.
    rows = _rotation_rows(cur, pri, 100.0, 100.0, {}, 1.0)
    row = rows[0]
    assert row["rising"] is False
    assert row["breadth"] == {"moved": 2, "total": 3}      # A and B fell
    assert row["topNPctOfMove"] == pytest.approx(100.0)    # of the 38 that left


# ── BIGGEST NAME must be a real chain ──────────────────────────────────────
# (2026-12-13) `driverIndustry` named the biggest-MOVING subsector while
# `driver` named the biggest-moving ticker in the whole sector. Two true facts
# printed with a separator between them, which reads as containment.

def test_the_driver_industry_is_the_drivers_own_industry():
    """UNH is Healthcare Plans. The sector's biggest-moving SUBSECTOR is Drug
    Manufacturers, which really did move more ($16B against $7B) and whose own
    top name is LLY. The row used to print "Drug Manufacturers + UNH"."""
    cur = [_r("UNH", "Healthcare", "Healthcare Plans", 20.0),
           _r("LLY", "Healthcare", "Drug Manufacturers - General", 19.0),
           _r("ABBV", "Healthcare", "Drug Manufacturers - General", 15.0)]
    pri = [_r("UNH", "Healthcare", "Healthcare Plans", 1.0),
           _r("LLY", "Healthcare", "Drug Manufacturers - General", 1.0),
           _r("ABBV", "Healthcare", "Drug Manufacturers - General", 1.0)]
    out = _build(cur, pri, min_shift=0.0, min_notional=0.0)
    sec = [r for r in out["rotatingIn"] if r["sector"] == "Healthcare"]
    assert sec, "Healthcare did not make the card"
    row = sec[0]
    # Drug Manufacturers moved +32 against Healthcare Plans' +19, so the OLD
    # code would have paired it with UNH, the sector's biggest single mover.
    assert row["driver"]["t"] == "UNH"
    assert row["driverIndustry"] == "Healthcare Plans"


def test_an_unclassified_industry_prints_nothing_rather_than_the_word():
    cur = [_r("XYZ", "Healthcare", "", 20.0)]
    pri = [_r("XYZ", "Healthcare", "", 1.0)]
    out = _build(cur, pri, min_shift=0.0, min_notional=0.0)
    rows = [r for r in out["rotatingIn"] if r["sector"] == "Healthcare"]
    if rows:
        assert rows[0]["driverIndustry"] is None
