"""⭐⭐ (2026-11-29, hidden set H05 / H26) the door refuses a reply that adds a setting no formula reads, so the model repairs."""
import pytest

from api.services import definition_conversation as dc

ATR14 = {"type": "call", "name": "atr", "args": [{"type": "series", "name": "high"}, {"type": "series", "name": "low"},
                                                 {"type": "series", "name": "close"}, {"type": "num", "value": 14}]}


def env(ops):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "reply": "x", "ops": ops}


def test_a_setting_beside_a_fixed_number_is_refused_with_the_repair():
    e = env([{"op": "create", "name": "ATR", "placement": "pane", "inputs": [{"key": "len", "label": "Length", "default": 14}],
              "outputs": [{"key": "a", "label": "ATR", "tree": ATR14}]}])
    with pytest.raises(dc._Refused) as r:
        dc.check_unwired_inputs(e, {"empty": True})
    assert r.value.gate == "envelope:input-unwired" and "A LENGTH or a window is never a declared setting" in r.value.detail


def test_a_multiple_the_formula_reads_passes_and_an_existing_setting_is_not_judged():
    tree = {"type": "op", "name": "*", "args": [ATR14, {"type": "series", "name": "mult"}]}
    dc.check_unwired_inputs(env([{"op": "create", "name": "ATR", "placement": "pane",
                                  "inputs": [{"key": "mult", "label": "Multiple", "default": 2}],
                                  "outputs": [{"key": "a", "label": "ATR x", "tree": tree}]}]), {"empty": True})
    view = {"definition": {"inputs": [{"key": "mult"}], "compute": {"ast": tree}}}
    dc.check_unwired_inputs(env([{"op": "set_input", "input": {"key": "mult", "label": "Multiple", "default": 3}}]), view)


def test_the_writer_is_told_the_draft_was_never_seen():
    """(2027-01-01, alerts-027) the repaired reply told the member a number "is no longer a setting" of a draft they never saw."""
    import inspect
    assert "The member never saw this draft" in inspect.getsource(dc.check_unwired_inputs)


def test_the_gate_has_a_member_sentence():
    assert "envelope:input-unwired" in dc.REFUSALS
