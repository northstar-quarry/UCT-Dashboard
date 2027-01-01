"""A length worked out from a setting moves with it in the alert, scan and backtest lanes as it does on the chart.

Reads ``tests/fixtures/ast/param_derived_parity.json``, written by the chart side
(``app/src/components/chart/engine/paramDerived.test.js``, PARAM_DERIVED_PARITY_WRITE=1).
"""
import copy
import json
import pathlib

import pytest

from api.services import alert_user_series, param_derived, param_inputs

FIX = json.loads((pathlib.Path(__file__).resolve().parent / "fixtures" / "ast" / "param_derived_parity.json")
                 .read_text(encoding="utf-8"))


@pytest.mark.parametrize("row", FIX["exprs"], ids=lambda r: json.dumps(r["expr"])[:60])
def test_the_arithmetic_is_the_charts(row):
    for v, want in row["at"]:
        assert param_derived.eval_derived(row["expr"], lambda _id: v) == want, v


@pytest.mark.parametrize("case", FIX["cases"], ids=lambda c: str(c["v"]))
def test_a_moved_setting_writes_the_same_formulas(case):
    out, why = param_inputs.specialize(FIX["stored"], {FIX["key"]: case["v"]})
    if "refused" in case:
        assert out is None and why == case["refused"]
        return
    assert why is None
    assert json.loads(json.dumps(out["compute"]["trees"])) == case["trees"]
    assert json.loads(json.dumps(out["compute"]["ast"])) == case["ast"]


def test_the_stored_document_is_never_written():
    before = json.dumps(FIX["stored"])
    param_inputs.specialize(FIX["stored"], {FIX["key"]: 30})
    assert json.dumps(FIX["stored"]) == before


def test_a_length_edited_by_hand_takes_the_setting_away():
    doc = copy.deepcopy(FIX["stored"])
    assert FIX["key"] in [s["key"] for s in param_inputs.param_input_specs(doc)]
    place = doc["compute"]["paramDerived"]["places"][-1]
    tree = doc["compute"]["trees"][place["treeIndex"]]
    param_inputs._write(tree, place["astPath"], 999)
    assert FIX["key"] not in [s["key"] for s in param_inputs.param_input_specs(doc)]


def test_a_plotted_level_is_written():
    doc = {"compute": {"kind": "ast", "ast": {"type": "num", "value": 18}, "paramManifest": {"__uct_param_1": {
        "title": "Level", "type": "int", "default": 18, "locators": [{"treeIndex": None, "astPath": []}]}}}}
    out, why = param_inputs.specialize(doc, {"param1": 29})
    assert why is None and out["compute"]["ast"]["value"] == 29


def test_the_alert_lane_sees_a_shift_worked_out_from_a_setting():
    compute = FIX["stored"]["compute"]
    place = next(p for p in compute["paramDerived"]["places"] if p["astPath"][-1:] == ["value"])
    tree = compute["trees"][place["treeIndex"]]
    assert alert_user_series._param_offset_ids(tree, compute)
    assert not alert_user_series._param_offset_ids(tree, {**compute, "paramDerived": None})


@pytest.mark.parametrize("junk", [None, [], "x", {"params": {}, "exprs": [], "places": [None, 3, {"e": 9}]},
                                  {"params": {}, "exprs": [{"type": "call", "name": "eval", "args": []}], "places": [{"e": 0}]}])
def test_a_malformed_block_is_no_setting_and_no_crash(junk):
    doc = copy.deepcopy(FIX["stored"])
    doc["compute"]["paramDerived"] = junk
    param_inputs.param_input_specs(doc)
    param_inputs.specialize(doc, {FIX["key"]: 30})
