"""T211 (live re-check of 2026-12-02): WHAT TRAILING-TWELVE-MONTH READINGS DO AND DO NOT SAY ABOUT A QUARTER.

The re-check's build drew 4 * (EV-FGM-T0 - EV-FGM-TB4) as "quarter vs same quarter a year ago": TTM now minus TTM a
year ago is the sum of the last FOUR quarters' changes, about four times the newest quarter's on a steady trend. And
the old rule said the 4 * (T0 - TB1) estimate was "exact only when quarterly revenue is level". The rule
(`data_catalogue.TTM_QUARTER_RULE`) now names each formula it hands over (`TTM_QUARTER_FORMULAS`), and each is held
here to quarters written out by hand, with the TTM ladder built from them the way UCT's store builds it (a TTM is the
sum of four quarters; a TTM margin is the four quarters' gross profit over their revenue, x 100).

Every expected number below is worked out in the comment beside it, not computed by the code under test.
"""
from __future__ import annotations

import ast
import operator
import re

import pytest

from api.services import data_catalogue as dc
from api.services.fundamentals_pit import catalog

# ── the quarters, newest first (index 0 = the newest quarter, 4 = the same quarter a year earlier) ──────────────────

#: steady revenue, gross margin rising a point a quarter: 48 %, 47 %, ... 40 %
LEVEL_REV = [100.0] * 9
LEVEL_GP = [48.0, 47.0, 46.0, 45.0, 44.0, 43.0, 42.0, 41.0, 40.0]
#: the newest quarter's revenue doubled (a launch): 100 of gross profit on 200 (50 %); every other quarter 40 on 100
UNEVEN_REV = [200.0] + [100.0] * 8
UNEVEN_GP = [100.0] + [40.0] * 8
#: free cash flow, a dollar figure that adds up over quarters
FCF = [30.0, 10.0, 20.0, 15.0, 12.0, 25.0, 5.0, 8.0, 9.0]


def ttm(quarters, back):
    """The TTM reading `back` quarters before the latest: the four quarters from there."""
    return sum(quarters[back:back + 4])


def margin_ttm(gp, rev, back):
    return 100.0 * ttm(gp, back) / ttm(rev, back)


def reads(gp, rev, fcf=FCF, ni0=None):
    """{ticker: value}: the reads the rule's formulas name, from the quarters above."""
    out = {}
    for k in range(6):
        tag = "T0" if k == 0 else f"TB{k}"
        out[f"EV-FGM-{tag}"] = margin_ttm(gp, rev, k)
        out[f"EV-FRV-{tag}"] = ttm(rev, k)
        out[f"EV-FFC-{tag}"] = ttm(fcf, k)
    out["EV-FRV-Q0"] = rev[0]
    if ni0 is not None:
        out["EV-FNI-Q0"] = ni0
    return out


_OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv}


def evaluate(formula, values):
    """The rule's formula text with each read put in: arithmetic only (+ - * / and brackets), nothing else runs."""
    text = re.sub(r"EV-[A-Z]+-[A-Z0-9]+", lambda m: repr(float(values[m.group(0)])), formula)

    def walk(node):
        if isinstance(node, ast.Expression):
            return walk(node.body)
        if isinstance(node, ast.BinOp) and type(node.op) in _OPS:
            return _OPS[type(node.op)](walk(node.left), walk(node.right))
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
            return -walk(node.operand)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
            return float(node.value)
        raise AssertionError(f"not arithmetic: {ast.dump(node)}")
    return walk(ast.parse(text, mode="eval"))


FORMULAS = dict((what.split(",")[0], formula) for what, formula in dc.TTM_QUARTER_FORMULAS)


def test_the_rule_hands_over_exactly_these_formulas_and_the_store_builds_a_margin_the_way_this_ladder_does():
    assert set(FORMULAS) == {"free cash flow", "gross profit", "gross margin", "net margin of the newest quarter itself"}
    for what, formula in dc.TTM_QUARTER_FORMULAS:
        assert f"{what}: {formula}" in dc.TTM_QUARTER_RULE
    gm = next(m for m in catalog.V1 if m.id == "gross_margin")
    assert "Gross profit TTM / revenue TTM over the same four quarters" in gm.methodology
    assert gm.series in catalog.PERCENT_SERIES                  # served x 100, in percent


# ── the hand-computed ladders ────────────────────────────────────────────────

def test_the_hand_ladders_are_what_the_comments_say():
    r = reads(LEVEL_GP, LEVEL_REV)
    assert r["EV-FGM-T0"] == 46.5       # (48 + 47 + 46 + 45) / 4
    assert r["EV-FGM-TB1"] == 45.5      # (47 + 46 + 45 + 44) / 4
    assert r["EV-FGM-TB4"] == 42.5      # (44 + 43 + 42 + 41) / 4
    u = reads(UNEVEN_GP, UNEVEN_REV)
    assert u["EV-FGM-T0"] == 44.0       # 100 x (100 + 40 + 40 + 40) / (200 + 100 + 100 + 100) = 22000 / 500
    assert u["EV-FGM-TB1"] == 40.0      # 100 x 160 / 400
    assert (u["EV-FRV-T0"], u["EV-FRV-TB1"]) == (500.0, 400.0)
    assert (r["EV-FFC-T0"], r["EV-FFC-TB1"], r["EV-FFC-TB4"], r["EV-FFC-TB5"]) == (75.0, 57.0, 50.0, 47.0)
    # 30+10+20+15 = 75; 10+20+15+12 = 57; 12+25+5+8 = 50; 25+5+8+9 = 47


# ── the formulas, each against the quarters it is about ────────────────────

def test_free_cash_flow_the_newest_quarter_minus_the_same_quarter_a_year_earlier_is_exact():
    assert evaluate(FORMULAS["free cash flow"], reads(LEVEL_GP, LEVEL_REV)) == 18.0      # 30 - 12 (= 75 - 57)


def test_gross_profit_change_in_dollars_is_exact_whatever_revenue_does():
    assert evaluate(FORMULAS["gross profit"], reads(UNEVEN_GP, UNEVEN_REV)) == pytest.approx(60.0, abs=1e-9)  # 100 - 40
    assert evaluate(FORMULAS["gross profit"], reads(LEVEL_GP, LEVEL_REV)) == pytest.approx(4.0, abs=1e-9)     # 48 - 44


def test_gross_margin_points_are_exact_when_every_quarters_revenue_is_the_same():
    # the newest quarter 48 %, the same quarter a year earlier 44 %: 4 points; 4 x (46.5 - 45.5) = 4
    assert evaluate(FORMULAS["gross margin"], reads(LEVEL_GP, LEVEL_REV)) == pytest.approx(4.0, abs=1e-9)


def test_gross_margin_points_are_an_estimate_when_revenue_moves():
    # the newest quarter 50 %, a year earlier 40 %: 10 points; 4 x (44 - 40) = 16, which is why the rule says "est."
    got = evaluate(FORMULAS["gross margin"], reads(UNEVEN_GP, UNEVEN_REV))
    assert got == pytest.approx(16.0, abs=1e-9) and abs(got - 10.0) > 1
    assert "an estimate, exact when every quarter's revenue is the same" in dc.TTM_QUARTER_RULE


def test_a_quarters_net_margin_is_its_own_net_income_over_its_own_revenue():
    assert evaluate(FORMULAS["net margin of the newest quarter itself"],
                    reads(UNEVEN_GP, UNEVEN_REV, ni0=12.0)) == pytest.approx(6.0, abs=1e-9)        # 100 x 12 / 200


# ── what the re-check built, and what is never derived ──────────────────────

def test_THE_FINDING_ttm_now_minus_ttm_a_year_ago_is_four_quarters_changes_not_the_newest_one():
    r = reads(LEVEL_GP, LEVEL_REV)
    built = 4 * (r["EV-FGM-T0"] - r["EV-FGM-TB4"])          # the re-check's histogram
    assert built == 16.0                                      # 4 x (46.5 - 42.5): (48-44)+(47-43)+(46-42)+(45-41)
    assert built == 4 * evaluate(FORMULAS["gross margin"], r)  # four times the newest quarter's 4 points
    assert "never from the reading a year back" in dc.TTM_QUARTER_RULE and "(`T0` - `TB4`)" in dc.TTM_QUARTER_RULE


def test_CONTROL_the_change_of_the_change_is_not_the_quarters_change():
    """(T0 - TB1) - (TB4 - TB5) = (Q0 - Q-4) - (Q-4 - Q-8): how much the year-on-year change itself moved."""
    r = reads(LEVEL_GP, LEVEL_REV)
    second = (r["EV-FFC-T0"] - r["EV-FFC-TB1"]) - (r["EV-FFC-TB4"] - r["EV-FFC-TB5"])
    assert second == 15.0                                     # (30 - 12) - (12 - 9)
    assert second != evaluate(FORMULAS["free cash flow"], r)  # 18


def test_CONTROL_the_margin_factor_on_a_dollar_figure_is_four_times_too_big():
    r = reads(LEVEL_GP, LEVEL_REV)
    assert 4 * (r["EV-FFC-T0"] - r["EV-FFC-TB1"]) == 72.0     # 4 x 18: the dollar formula has no factor


def test_a_quarters_own_level_is_never_in_the_ladder():
    """Two quarter histories, one with +7 / -7 added on alternate quarters: every four quarters still add up to the same,
    so every TTM reading is the same, and the newest quarter is 30 in one and 37 in the other."""
    other = [q + (7.0 if i % 2 == 0 else -7.0) for i, q in enumerate(FCF)]
    assert other[:3] == [37.0, 3.0, 27.0]
    assert [ttm(FCF, k) for k in range(6)] == [ttm(other, k) for k in range(6)]
    assert FCF[0] != other[0]
    assert "never derived" in dc.TTM_QUARTER_RULE and "starting quarter" in dc.TTM_QUARTER_NOTE


def test_the_rule_and_the_note_no_longer_say_the_false_condition():
    for text in (dc.TTM_QUARTER_RULE, dc.TTM_QUARTER_NOTE):
        assert "exact only when quarterly revenue is level" not in text
        assert "exact when every quarter's revenue is the same" in text


# ── (review of #3788, F3 / F5 / F6) the sentences T211 exists for, held to the quarters ──────────────────────────────

def _lane_text():
    from api.services import definition_conversation as conv
    return conv.system_prompt()


def _pair(text, pattern):
    import re as _re
    found = _re.search(pattern, text)
    assert found, pattern
    return found.groups()


def test_F5_the_rules_sentence_names_the_reading_one_quarter_back_for_a_figure_that_adds_up():
    now, then = _pair(dc.TTM_QUARTER_RULE, r"\(`(T\w+)` - `(T\w+)`\) is exactly the newest quarter MINUS the same quarter")
    r = reads(LEVEL_GP, LEVEL_REV)
    assert r[f"EV-FFC-{now}"] - r[f"EV-FFC-{then}"] == FCF[0] - FCF[4] == 18.0           # 30 - 12


def test_F5_the_formula_lanes_sentence_names_it_too():
    now, then = _pair(_lane_text(), r"the same quarter a year earlier is (T\w+) - (T\w+), exactly")
    r = reads(LEVEL_GP, LEVEL_REV)
    assert r[f"EV-FFC-{now}"] - r[f"EV-FFC-{then}"] == FCF[0] - FCF[4]


def test_F3_for_a_margin_the_difference_is_a_quarter_of_the_change_in_both_sentences():
    r = reads(LEVEL_GP, LEVEL_REV)
    one_quarter = r["EV-FGM-T0"] - r["EV-FGM-TB1"]
    assert one_quarter == 1.0 and LEVEL_GP[0] - LEVEL_GP[4] == 4.0       # 46.5 - 45.5 = 1, while 48 - 44 = 4 points
    for text, pattern in ((dc.TTM_QUARTER_RULE, r"For a MARGIN, `T0` - `TB1` is only a QUARTER of the newest quarter's "
                                                r"change in points: (\d+) \* \(`T0` - `TB1`\)"),
                          (_lane_text(), r"for a margin it is a quarter of the change in points: (\d+) \* \(T0 - TB1\)")):
        (factor,) = _pair(text, pattern)
        assert int(factor) * one_quarter == LEVEL_GP[0] - LEVEL_GP[4]
    # and the figure that adds up is scoped as such, return on equity gets the ladder only
    assert "for a figure that ADDS UP over quarters" in dc.TTM_QUARTER_RULE
    assert "For return on equity (net income over average equity) no quarter's change is estimated" in dc.TTM_QUARTER_RULE
    assert "for return on equity draw the TTM readings only" in _lane_text()


def test_F6_four_times_only_on_a_steady_trend():
    """Year-on-year changes of 10, 0, 0, 0: TTM now - TTM a year ago is 10, once the newest quarter's change."""
    q = [20.0, 5.0, 5.0, 5.0, 10.0, 5.0, 5.0, 5.0]
    assert ttm(q, 0) - ttm(q, 4) == 10.0 == q[0] - q[4]
    assert "about four times the newest quarter's on a steady trend" in dc.TTM_QUARTER_RULE
