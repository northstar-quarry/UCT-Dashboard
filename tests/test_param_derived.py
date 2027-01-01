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


@pytest.mark.parametrize("case", FIX["cases"], ids=lambda c: str(c["v"]))
def test_a_copy_stored_as_a_shared_graph_moves_the_same(case):
    """(2027-01-01) its settings were read by nothing here, so an alert on it ran at the author's own"""
    from api.services import user_definitions
    doc = user_definitions.materialize(json.loads(json.dumps(FIX["graph"])))
    assert "paramManifest" not in doc["compute"] and FIX["key"] in [s["key"] for s in param_inputs.param_input_specs(doc)]
    out, why = param_inputs.specialize(doc, {FIX["key"]: case["v"]})
    if "refused" in case:
        assert out is None and why == case["refused"]
        return
    assert why is None and json.loads(json.dumps(out["compute"]["trees"])) == case["trees"]
    assert json.loads(json.dumps(out["compute"]["ast"])) == case["ast"]
    assert param_inputs.specialize(doc, {})[0] is doc


def test_the_stored_document_is_never_written():
    before = json.dumps(FIX["stored"])
    param_inputs.specialize(FIX["stored"], {FIX["key"]: 30})
    assert json.dumps(FIX["stored"]) == before


def test_a_length_edited_by_hand_takes_the_setting_away():
    doc = copy.deepcopy(FIX["stored"])
    assert FIX["key"] in [s["key"] for s in param_inputs.param_input_specs(doc)]
    place = doc["compute"]["paramDerived"]["places"][-1]
    tree = doc["compute"]["trees"][place["treeIndex"]]
    param_inputs._write(tree, param_derived.path_of(place), 999)
    assert FIX["key"] not in [s["key"] for s in param_inputs.param_input_specs(doc)]


def test_a_plotted_level_is_written():
    doc = {"compute": {"kind": "ast", "ast": {"type": "num", "value": 18}, "paramManifest": {"__uct_param_1": {
        "title": "Level", "type": "int", "default": 18, "locators": [{"treeIndex": None, "astPath": []}]}}}}
    out, why = param_inputs.specialize(doc, {"param1": 29})
    assert why is None and out["compute"]["ast"]["value"] == 29


def test_the_alert_lane_sees_a_shift_worked_out_from_a_setting():
    compute = FIX["stored"]["compute"]
    place = next(p for p in compute["paramDerived"]["places"] if p["at"].endswith("v"))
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


@pytest.mark.parametrize("form", ["stored", "graph"])
def test_a_saved_copy_keeps_its_places_through_the_store(tmp_path, monkeypatch, form):
    """Saved, saved again and read back by the real store, in both shapes a document is kept in, the setting still moves every length."""
    from api.services import user_definitions as svc
    monkeypatch.setattr(svc, "_DB_PATH", str(tmp_path / "user_definitions.db"))
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    doc = json.loads(json.dumps(FIX[form]))
    assert svc.save("u1", doc["id"], doc)["version"] == 1
    svc.save("u1", doc["id"], json.loads(json.dumps(doc)))
    held = svc.get("u1", doc["id"])["definition"]
    case = next(c for c in FIX["cases"] if c["v"] == 30)
    out, why = param_inputs.specialize(held, {FIX["key"]: 30})
    assert why is None and json.loads(json.dumps(out["compute"]["trees"])) == case["trees"]
