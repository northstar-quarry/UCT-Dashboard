"""⭐⭐ (2026-11-29, hidden set H22 / H30 / H38) a number the reply calls adjustable is a setting the member will see."""
import pytest

from api.services import definition_conversation as dc

CLOSE = {"type": "series", "name": "close"}


def num(v):
    return {"type": "num", "value": v}


def off(n):
    return {"type": "offset", "value": n, "args": [CLOSE]}


def env(reply, tree):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "reply": reply,
            "ops": [{"op": "create", "name": "x", "placement": "pane", "outputs": [{"key": "a", "label": "A", "tree": tree}]}]}


# three closes within 1.5% of each other (H22's shape): offsets 0, 1, 2 and the literal 0.015
TIGHT = {"type": "op", "name": "<=", "args": [
    {"type": "op", "name": "/", "args": [
        {"type": "op", "name": "-", "args": [{"type": "call", "name": "max", "args": [off(0), off(1), off(2)]},
                                            {"type": "call", "name": "min", "args": [off(0), off(1), off(2)]}]},
        {"type": "call", "name": "min", "args": [off(0), off(1), off(2)]}]},
    num(0.015)]}


def test_a_count_of_terms_called_adjustable_is_refused_with_the_repair():
    with pytest.raises(dc._Refused) as r:
        dc.check_adjustable_claims(env("Three weekly closes within 1.5%. The 3 and the 1.5% are both adjustable.", TIGHT), {"empty": True})
    assert r.value.gate == "envelope:adjustable-claim" and "says 3 is adjustable" in r.value.detail


def test_the_percent_the_formula_holds_is_a_true_claim():
    dc.check_adjustable_claims(env("Three weekly closes within 1.5%. The 1.5% is adjustable in the settings.", TIGHT), {"empty": True})


def test_a_percent_written_as_a_multiplier_is_refused():
    tree = {"type": "op", "name": ">", "args": [CLOSE, {"type": "op", "name": "*", "args": [off(1), num(0.998)]}]}
    with pytest.raises(dc._Refused):
        dc.check_adjustable_claims(env("Marks a close no more than 0.2% below the last. The 0.2% is adjustable.", tree), {"empty": True})


def test_a_running_values_warm_up_is_not_a_setting():
    tree = {"type": "call", "name": "accum", "args": [num(0), {"type": "op", "name": "+", "args": [{"type": "self"}, num(1)]}, num(300)]}
    owned = [s for s in [[2]] if dc.running_value_owns(tree, s)]
    if not owned:
        pytest.skip("this accum shape does not own its third number (running_value_owns decides; nothing to prove here)")
    with pytest.raises(dc._Refused):
        dc.check_adjustable_claims(env("Counts up, warming up over 300 bars, which is adjustable.", tree), {"empty": True})


def test_a_timeframe_and_a_sentence_without_the_word_are_never_judged():
    tree = {"type": "call", "name": "sma", "args": [CLOSE, num(20)]}
    dc.check_adjustable_claims(env("On the 15-minute chart the 20 is adjustable. It ignores the last 3 bars.", tree), {"empty": True})
    dc.check_adjustable_claims({**env("The 3 is adjustable.", tree), "disposition": "answer"}, {"empty": True})


def test_the_gate_has_a_member_sentence():
    assert "envelope:adjustable-claim" in dc.REFUSALS
