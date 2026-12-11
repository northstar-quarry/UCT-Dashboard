"""(owner 2026-12-10) shading custom columns correctly: direction by meaning, extremes against the right history."""
import pytest

from api.services import breadth_custom as bc
from api.services import breadth_custom_shade as bcsh


def _f(expr, **kw):
    return bc.validate({"measure": "formula", "expr": expr, **kw})


@pytest.mark.parametrize("expr,tone", [
    ({"series": "CBOE:VIX"}, "lower"),                                   # fear up = bearish
    ({"series": "FRED:BAMLH0A0HYM2"}, "lower"),                          # credit spreads widen = bearish
    ({"series": "ECON:UST10Y"}, "neutral"),                              # a yield: rarity only
    ({"series": "COT:ES:LARGE"}, "neutral"),
    ({"series": "XLK"}, "higher"),
    ({"div": [{"series": "XLK"}, {"series": "SPY"}]}, "neutral"),        # relative strength: neither side is "good"
    ({"div": [{"series": "CPER"}, {"series": "GLD"}]}, "higher"),        # copper / gold: risk-on
    ({"div": [{"series": "HYG"}, {"series": "TLT"}]}, "higher"),         # junk over Treasuries: risk-on
    ({"sub": [{"series": "AAII:BULLS"}, {"series": "AAII:BEARS"}]}, "higher"),
    ({"mul": [{"num": -1}, {"series": "CBOE:VIX"}]}, "higher"),
    ({"div": [{"col": "vix"}, {"num": 2}]}, "lower"),                    # a Monitor column keeps the Monitor's meaning
    ({"sub": [{"col": "new_52w_highs"}, {"col": "new_52w_lows"}]}, "higher"),
    ({"series": "VOL:TRIN"}, "lower"),
])
def test_direction_follows_what_the_data_means(expr, tone):
    assert bcsh.shade_of(_f(expr))["tone"] == tone


def test_the_members_choice_wins_and_cards_agree():
    r = _f({"series": "ECON:UST10Y"}, better="lower")
    assert bcsh.shade_of(r)["tone"] == "lower" and bc.better_of(r) == "lower"
    assert bc.better_of(_f({"series": "CBOE:VIX"})) == "lower"


def test_outside_data_is_ranked_over_three_years_monitor_columns_over_all_history():
    assert bcsh.shade_of(_f({"series": "XLK"}))["window"] == bcsh.OUTSIDE_WINDOW == 756
    assert bcsh.shade_of(_f({"col": "vix"}))["window"] is None
    assert bcsh.shade_of(bc.validate({"measure": "pct", "when": {"cmp": [{"field": "price"}, ">", {"field": "sma_50"}]}})) \
        == {"tone": "higher", "window": None, "floors": None}


def test_known_levels_only_on_a_bare_reading():
    assert bcsh.shade_of(_f({"series": "CBOE:VIX"}))["floors"] == {"high": 30.0}
    assert bcsh.shade_of(_f({"series": "CBOE:VIX"}, over={"change": 5}))["floors"] is None


def test_a_count_of_days_below_a_level_reads_the_other_way():
    assert bcsh.shade_of(_f({"series": "XLK"}, over={"streak": ["<", 100]}))["tone"] == "lower"
    assert bcsh.shade_of(_f({"series": "XLK"}, over={"days": [10, ">", 100]}))["tone"] == "higher"
