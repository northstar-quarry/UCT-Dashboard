"""E1 item 5 (2026-12-02): a line NAMED for a checked indicator IS the checked formula, at its root.

`check_named` asked whether the checked formula was held ANYWHERE inside a tree, so a double-smoothed signal
wrapped around a checked SMI held the SMI inside it and was accepted as "the SMI" when it was the only line drawn.
`check_named_lines_exact` (called at the end of `check_named`) adds two rules:

  1. an output named for the indicator (key or label = its name / acronym / one of its checked outputs' key or
     label) must BE that checked output at its root; only declared parameters may differ;
  2. unless the chart already draws it, some output must be a checked output at its root, or every output holding
     it must be a condition over it.

Extra outputs beside the checked line are allowed; an altered named line is not.

Run ONLY this file:  python -m pytest tests/test_named_lines_exact.py -q
"""
from __future__ import annotations

import copy

import pytest

from api.services import definition_conversation as dcv
from api.services import named_indicators as ni

SMI = ni.entry("stochastic_momentum_index")
DMI = ni.entry("directional_movement_index")
assert SMI is not None and DMI is not None, "the library entries these rails read are gone"


def _tree(e, key):
    return copy.deepcopy(next(o["tree"] for o in e["outputs"] if o["key"] == key))


def num(v):
    return {"type": "num", "value": v}


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def create(*outputs, name="Lines"):
    return {"disposition": "change",
            "ops": [{"op": "create", "name": name, "placement": "pane",
                     "outputs": [{"key": k, "label": lab, "tree": t} for k, lab, t in outputs]}]}


EMPTY = {"contract": "uct.authoring.view/1", "revision": 0, "empty": True, "definition": None}


def view_with(*outputs):
    return {"contract": "uct.authoring.view/1", "revision": 1, "empty": False,
            "definition": {"name": {"untrusted_text": "SMI"}, "placement": "pane", "primary": outputs[0][0],
                           "outputs": [{"key": k, "label": lab, "tree": t} for k, lab, t in outputs]}}


def ok(envelope, view=EMPTY, named=(SMI,)):
    dcv.check_named(envelope, view, list(named))
    return True


def refused(envelope, view=EMPTY, named=(SMI,)):
    with pytest.raises(dcv._Refused) as exc:
        dcv.check_named(envelope, view, list(named))
    assert exc.value.gate == dcv.NAMED_GATE
    return str(exc.value.detail if hasattr(exc.value, "detail") else exc.value)


SMOOTHED = call("ema", call("ema", _tree(SMI, "smi"), num(3)), num(3))      # the sweep's double-smoothed wrap


# ── the measured hole ────────────────────────────────────────────────────────

def test_the_double_smoothed_wrap_alone_is_refused_whatever_it_is_called():
    refused(create(("smi", "SMI", SMOOTHED)))                         # named for the SMI: rule 1
    refused(create(("smooth", "Smoothed momentum", SMOOTHED)))        # named for nothing: rule 2


def test_the_wrap_was_accepted_by_the_held_anywhere_match_alone():
    """The control: the old match DID find the SMI inside the wrap, which is exactly why it passed."""
    assert ni.held([SMOOTHED], SMI)


# ── what stays accepted ──────────────────────────────────────────────────────

def test_the_checked_line_alone_passes():
    assert ok(create(("smi", "SMI", _tree(SMI, "smi"))))


def test_the_checked_lines_with_their_checked_signal_pass():
    assert ok(create(("smi", "SMI", _tree(SMI, "smi")), ("signal", "SMI signal", _tree(SMI, "signal"))))


def test_an_extra_line_of_the_members_beside_the_checked_one_passes():
    assert ok(create(("smi", "SMI", _tree(SMI, "smi")), ("smooth", "Smoothed", SMOOTHED)))


def test_a_condition_over_the_named_line_passes():
    assert ok(create(("cross", "Cross above 40", call("crossOver", _tree(SMI, "smi"), num(40)))))
    assert ok(create(("high", "Above 40", op(">", _tree(SMI, "smi"), num(40)))))


def test_a_wrap_beside_the_line_the_chart_already_draws_passes():
    v = view_with(("smi", "SMI", _tree(SMI, "smi")))
    env = {"disposition": "change", "ops": [{"op": "add_output", "key": "smooth", "label": "Smoothed", "tree": SMOOTHED}]}
    assert ok(env, v)


def test_declared_parameters_may_still_differ():
    t = _tree(SMI, "smi")
    sites = next(o for o in SMI["outputs"] if o["key"] == "smi")["sites"]
    for path in sites["k_length"]:                                      # every k_length site moves together
        node = t
        for i in path:
            node = node["args"][i]
        node["value"] = 13
    assert ok(create(("smi", "SMI", t)))


# ── altered named lines ──────────────────────────────────────────────────────

def test_an_altered_named_signal_is_refused():
    sma_signal = call("sma", _tree(SMI, "smi"), num(3))
    detail = refused(create(("smi", "SMI", _tree(SMI, "smi")), ("signal", "Signal", sma_signal)))
    assert "'signal' is named for Stochastic Momentum Index" in detail


def test_a_named_line_named_by_the_indicators_own_name_must_be_it():
    """A line labelled with the indicator's own name (not one of its outputs' keys or labels) is named for it too."""
    detail = refused(create(("smi", "SMI", _tree(SMI, "smi")), ("line1", "Stochastic Momentum Index", SMOOTHED)))
    assert "'line1' is named for Stochastic Momentum Index" in detail


def test_the_same_line_under_its_own_name_is_an_extra_and_passes():
    sma_signal = call("sma", _tree(SMI, "smi"), num(3))
    assert ok(create(("smi", "SMI", _tree(SMI, "smi")), ("mysig", "My average", sma_signal)))


def test_a_named_line_of_a_multi_output_indicator_must_be_its_own_formula():
    good = create(("plus", "+DI", _tree(DMI, "plus")), ("minus", "-DI", _tree(DMI, "minus")),
                  ("adx", "ADX", _tree(DMI, "adx")))
    assert ok(good, named=(DMI,))
    bad = create(("plus", "+DI", _tree(DMI, "plus")), ("minus", "-DI", _tree(DMI, "minus")),
                 ("adx", "ADX", call("ema", _tree(DMI, "adx"), num(5))))
    refused(bad, named=(DMI,))
    swapped = create(("plus", "+DI", _tree(DMI, "minus")), ("adx", "ADX", _tree(DMI, "adx")))
    refused(swapped, named=(DMI,))


def test_a_rewritten_output_keeps_its_view_label_when_judged():
    """The key says nothing ("line1"); the label the chart already shows ("SMI") is what names it. The view still
    draws the old checked tree, so only rule 1 (read through the view's label) can refuse the rewrite."""
    v = view_with(("line1", {"untrusted_text": "SMI"}, _tree(SMI, "smi")))
    env = {"disposition": "change", "ops": [{"op": "set_output_tree", "output": "line1", "tree": SMOOTHED}]}
    refused(env, v)
    other = {"disposition": "change", "ops": [{"op": "set_output_tree", "output": "line1", "tree": _tree(SMI, "smi")}]}
    assert ok(other, v)
