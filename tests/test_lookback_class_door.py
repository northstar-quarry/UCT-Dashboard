"""⭐⭐ E1b (2026-12-02) — THE CREATE-INDICATOR DOOR SAYS THE LOOKBACK CAP OF THE FORMULA'S OWN CLASS.

The budget's lookback cap is split by what a tree holds (``ast_budget.LOOKBACK_CAP``): no running value and no
superlinear reducer reaches 4,600 bars, otherwise 960. The door's instructions and its budget repair note are
read from those two numbers, so "the highest high of the last 2000 bars" is BUILT (the formula passes the door's
own gates) and a formula holding a running value is told which call keeps it on the smaller cap. No model call.
"""
from __future__ import annotations

from api.services import ast_budget
from api.services import definition_conversation as dc

REACH = ast_budget.LOOKBACK_CAP[ast_budget.LOOKBACK_REACH]
RECURRENCE = ast_budget.LOOKBACK_CAP[ast_budget.LOOKBACK_RECURRENCE]

N = lambda v: {"type": "num", "value": v}                          # noqa: E731
S = lambda n: {"type": "series", "name": n}                        # noqa: E731
CALL = lambda n, *a: {"type": "call", "name": n, "args": list(a)}  # noqa: E731
OP = lambda n, *a: {"type": "op", "name": n, "args": list(a)}      # noqa: E731
RUN = CALL("accum", S("close"), S("self"), N(1))


def refused_by(fn, *args):
    try:
        fn(*args)
    except dc._Refused as exc:
        return exc
    return None


def test_the_last_1000_and_2000_bars_pass_the_doors_own_gates_without_a_running_value():
    for tree in (CALL("highest", S("high"), N(2000)),
                 OP(">", S("close"), CALL("sma", S("close"), N(1000))),
                 OP("-", S("close"), {"type": "offset", "value": 2000, "args": [S("close")]})):
        assert refused_by(dc._check_tree, "x", tree) is None, tree
    # CONTROL: beside a running value the same window is over the recurrence cap, and the note says why
    got = refused_by(dc._check_tree, "x", OP("+", CALL("highest", S("high"), N(2000)), RUN))
    assert got is not None and got.gate == "budget:lookback", got
    assert "This formula holds accum" in got.detail and f"at most {RECURRENCE} bars back" in got.detail
    assert f"to {REACH} bars is allowed only in a formula without accum" in got.detail


def test_the_repair_note_is_the_formulas_own_class():
    reach_note = dc.lookback_repair(CALL("sma", S("close"), N(REACH + 1)))
    assert f"at most {REACH}" in reach_note and "This formula holds" not in reach_note
    rec_note = dc.lookback_repair(OP("+", CALL("median", S("close"), N(RECURRENCE + 1)), RUN))
    assert "This formula holds accum, median" in rec_note and f"at most {RECURRENCE}" in rec_note
    # with no tree: both numbers
    both = dc.lookback_repair()
    assert str(REACH) in both and str(RECURRENCE) in both
    # a reach-class formula past its cap is refused with the reach note, never told the smaller number
    got = refused_by(dc._check_tree, "x", CALL("sma", S("close"), N(REACH + 1)))
    assert got.gate == "budget:lookback" and f"at most {REACH}" in got.detail


def test_the_instructions_say_both_numbers_read_from_the_budget():
    prompt = dc.system_prompt()
    assert dc.HOW_FAR_BACK_RULE in prompt
    assert f"may reach back {REACH} bars in total" in dc.HOW_FAR_BACK_RULE
    assert f"may reach back {RECURRENCE} bars in total" in dc.HOW_FAR_BACK_RULE
    assert f"`warmup` is a plain whole number up to {RECURRENCE}:" in prompt
    for name in ("median", "rci", "percentileLinearInterpolation", "percentileNearestRank"):
        assert name in dc.HOW_FAR_BACK_RULE
    assert dc.RUNNING_VALUE_WINDOW_CAP == RECURRENCE


def test_the_server_save_gate_holds_a_document_to_its_class():
    """⭐⭐ E1b — ``user_definitions._admit_new_maths`` measures each plot under the DOCUMENT's budget
    (``ast_budget.document_budget``): a long window saves beside a plain plot and is refused beside a running value,
    the same verdict the browser's install door gives (``documentBudget.lanes.test.js``)."""
    from api.services import user_definitions as ud
    long = CALL("highest", S("high"), N(2000))

    def doc(trees):
        first = next(iter(trees))
        return {"compute": {"kind": "ast", "ast": trees[first], "trees": trees, "scanPlot": first},
                "plots": [{"key": k} for k in trees], "inputs": []}

    ud._admit_new_maths(doc({"long": long, "avg": CALL("sma", S("close"), N(20))}), {})
    running = CALL("accum", S("close"), CALL("max", S("self"), S("close")), N(20))
    try:
        ud._admit_new_maths(doc({"long": long, "run": running}), {})
    except ud.SaveRefused as exc:
        assert "budget:lookback" in str(exc) and "'long'" in str(exc)
    else:
        raise AssertionError("a long window beside a running value was saved")
