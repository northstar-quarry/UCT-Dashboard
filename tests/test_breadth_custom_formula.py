"""(owner 2026-12-09) Custom columns built from the Monitor's own columns (formula) and math across sessions (over)."""
import pytest

from api.services import breadth_custom as bc
from api.services import breadth_custom_daily as bcd

NET_PCT = {"measure": "formula", "expr": {"mul": [{"div": [{"col": "net_new_high_low"}, {"col": "universe_count"}]},
                                                  {"num": 100}]}}
ROWS = [
    {"date": "2026-12-03", "net_new_high_low": 50, "universe_count": 2500, "advancing": 1500, "declining": 1000},
    {"date": "2026-12-01", "net_new_high_low": -25, "universe_count": 2500, "advancing": 900, "declining": 0},
    {"date": "2026-12-02", "net_new_high_low": None, "universe_count": 2500, "advancing": 1200, "declining": 1200},
]


def test_formula_points_oldest_first_skipping_sessions_without_a_value():
    r = bc.validate(NET_PCT)
    assert bc.formula_points(r, ROWS) == [["2026-12-01", -1.0], ["2026-12-03", 2.0]]


def test_formula_division_by_zero_is_no_value():
    r = bc.validate({"measure": "formula", "expr": {"div": [{"col": "advancing"}, {"col": "declining"}]}})
    assert bc.formula_points(r, ROWS) == [["2026-12-02", 1.0], ["2026-12-03", 1.5]]


def test_formula_reads_the_members_other_columns():
    r = bc.validate({"measure": "formula", "expr": {"sub": [{"col": "custom:abcdef123456"}, {"col": "advancing"}]}})
    custom = {"custom:abcdef123456": {"2026-12-01": 1000, "2026-12-03": 1600}}
    assert bc.formula_points(r, ROWS, custom) == [["2026-12-01", 100.0], ["2026-12-03", 100.0]]
    assert bc.formula_refs(r) == ["custom:abcdef123456", "advancing"]


def test_formula_has_no_backfill_and_no_live_stock_value():
    r = bc.validate(NET_PCT)
    assert bcd.request_history(r) == {"state": "done"}
    assert not bcd.listable(r)


def test_formula_readback_names_the_columns():
    r = bc.validate(NET_PCT)
    assert bc.readback(r) == ("Each session, (Net new highs − lows ÷ Universe (stocks)) × 100, from the Monitor's "
                              "columns.")
    r2 = bc.validate({"measure": "formula", "expr": {"col": "custom:abcdef123456"}})
    assert "My column" in bc.readback(r2, {"custom:abcdef123456": "My column"})


@pytest.mark.parametrize("bad", [
    {"measure": "formula", "expr": {"col": "not_a_column"}},
    {"measure": "formula", "expr": {"col": "custom:XYZ"}},
    {"measure": "formula", "expr": {"pow": [{"num": 1}, {"num": 2}]}},
    {"measure": "formula", "expr": {"add": [{"num": 1}]}},
    {"measure": "formula", "expr": {"add": [{"add": [{"add": [{"add": [{"add": [{"add": [
        {"num": 1}, {"num": 1}]}, {"num": 1}]}, {"num": 1}]}, {"num": 1}]}, {"num": 1}]}, {"num": 1}]}},
])
def test_formula_grammar_rejects(bad):
    with pytest.raises(bc.RuleError):
        bc.validate(bad)


# ── over: math across sessions ────────────────────────────────────────────────────────────────────

UP = {"measure": "pct", "when": {"cmp": [{"field": "price"}, ">", {"field": "prev_close"}]}}


@pytest.mark.parametrize("over", [
    {"avg": 10}, {"sum": 5}, {"change": 1}, {"pct_change": 21}, {"max": 20}, {"min": 20}, {"percentile": 250},
    {"zscore": 60}, {"streak": [">", 60]}, {"days": [5, ">=", 60]}, {"thrust": [10, 40, 61.5]},
])
def test_over_is_kept_and_shares_the_plain_columns_history(over):
    r = bc.validate({**UP, "over": over})
    assert set(r["over"]) == set(over)
    assert bc.rule_key(r) == bc.rule_key(bc.validate(UP))
    assert bc.readback(r).endswith("yesterday's close.")


@pytest.mark.parametrize("over", [
    {"avg": 1}, {"avg": 999}, {"percentile": 5}, {"streak": ["=", 1]}, {"days": [1, ">", 1]},
    {"thrust": [10, 70, 40]}, {"median": 5}, {"avg": 5, "sum": 5},
])
def test_over_grammar_rejects(over):
    with pytest.raises(bc.RuleError):
        bc.validate({**UP, "over": over})


def test_over_readback():
    r = bc.validate({**UP, "over": {"avg": 10}})
    assert bc.readback(r) == "The 10-session average of: the % of stocks where price now is above yesterday's close."
    r = bc.validate({**UP, "over": {"streak": [">", 60]}})
    assert bc.readback(r).startswith("Sessions in a row it is above 60, for: the % of stocks")
