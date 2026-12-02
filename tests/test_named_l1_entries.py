"""LANE L1 (2026-12-01): the names the 2026-12-02 capability sweep found built from the model's memory reach their
CHECKED library entries (`api/data/named_indicators.json`; values: `tests/named_indicators_values_l1.py`), and the
door's named-formula gate accepts each entry exactly and refuses the sweep's kind of substitute.

  * T005 VIDYA was built on the CCI; T034 the Chande Kroll stops were swapped; T035 Elder's SafeZone read the current
    low; T045 VPCI's volume multiplier averaged price; T019 "demarkr" (a typo) was asked about; T117 / T119 pivots.

No paid calls: understand_turn and check_named run no model.
"""
from __future__ import annotations

import pytest

from api.services import named_indicators as ni
from tests.test_p2_truth_server import conv  # noqa: F401 -- fixture by name

DAILY = {"sym": "AAPL", "tf": "D"}


def S(name):
    return {"type": "series", "name": name}


def N(v):
    return {"type": "num", "value": v}


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def create(outputs, placement="price", name="X"):
    return {"op": "create", "name": name, "placement": placement, "primary": outputs[0]["key"], "outputs": outputs}


def patch(*ops, reply="Built it."):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "ops": list(ops),
            "reply": reply, "assumptions": []}


@pytest.mark.parametrize("words, entry_id", [
    ("VIDYA 14 (chande's variable index dynamic average)", "variable_index_dynamic_average"),    # T005
    ("demarkr 14", "demarker"),                                                                  # T019 (the typo)
    ("chande kroll stop 10 1 9", "chande_kroll_stop"),                                           # T034
    ("elder safezone stop long, 10 bars, 2x", "elder_safezone_stop"),                            # T035
    ("VPCI volume price confirmation indicator 5 20", "volume_price_confirmation_indicator"),    # T045
    ("woody pivots", "woodie_pivot_points"),                                                     # T117
    ("demark pivots", "demark_pivot_points"),                                                    # T119
    ("Add the Ehlers inverse fisher transform of RSI", "inverse_fisher_rsi"),     # (the bare name is T014's, unmatched)
])
def test_the_sweeps_names_reach_their_checked_entry(conv, words, entry_id):
    r = conv.understand_turn(words, DAILY)
    assert r["refusal"] is None, r["refusal"]
    assert [e["id"] for e in r["named"]] == [entry_id], r["named"]


def test_each_sweep_entry_is_accepted_exactly_by_the_named_formula_gate(conv):
    for entry_id in ("variable_index_dynamic_average", "chande_kroll_stop", "volume_price_confirmation_indicator",
                     "elder_safezone_stop", "demarker", "woodie_pivot_points", "demark_pivot_points"):
        e = ni.entry(entry_id)
        built = patch(create([{"key": o["key"], "label": o["label"], "tree": o["tree"]} for o in e["outputs"]]))
        conv.check_named(built, None, [e])                                  # the checked formula, exactly: accepted
        # CONTROL: the sweep's wrong build of the same name is not
        wrong = patch(create([{"key": "x", "tree": call("sma", S("close"), N(14))}]))
        with pytest.raises(conv._Refused) as caught:
            conv.check_named(wrong, None, [e])
        assert caught.value.gate == conv.NAMED_GATE


def test_the_library_woodie_pivots_said_on_the_last_finished_day_pass_the_prior_gate(conv):
    """The checked Woodie pivots read the bar before (high[1], low[1]) and this bar's open: said as "the last finished
    day's high and low", the door's prior-value gate passes them."""
    e = ni.entry("woodie_pivot_points")
    built = patch(create([{"key": o["key"], "label": o["label"], "tree": o["tree"]} for o in e["outputs"]]))
    built["assumptions"] = [{"text": "Woodie's pivot uses the last finished day's high and low with today's open."}]
    conv.check_prior_reads(built, "woody pivots", DAILY)


# ── lane L1 part 2 ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("words, entries", [
    ("hikake setups", ["hikkake_pattern"]),                                                     # T097, as written
    ("linreg slope 20", ["linear_regression_slope"]),
])
def test_part_two_names_reach_their_entries(conv, words, entries):
    r = conv.understand_turn(words, DAILY)
    assert r["refusal"] is None and [e["id"] for e in r["named"]] == entries
