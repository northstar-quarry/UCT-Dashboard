"""(2026-12-12, fix lane U) An alert armed on a chart whose "RSI length" was changed is judged on the line it draws."""
import copy
import json
import pathlib

import pytest

from api.services import alert_user_series as aus, number_settings as ns

FIX = json.loads((pathlib.Path(__file__).parent / "fixtures/ast/number_settings_parity.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("c", FIX["cases"], ids=[c["case"] for c in FIX["cases"]])
def test_THE_TWIN_writes_the_tree_the_chart_computes(c):
    stored = copy.deepcopy(c["def"])
    assert ns.specialize(c["def"], c["numbers"]) == c["out"]
    assert c["def"] == stored                                       # the stored definition is never written


@pytest.mark.parametrize("c", FIX["names"], ids=[c["name"] + str(i) for i, c in enumerate(FIX["names"])])
def test_a_name_says_the_number_drawn(c):
    assert ns.name_at(c["name"], c["numbers"]) == c["out"]


def test_CONTROL_nothing_changed_is_the_same_object():
    d = FIX["cases"][0]["def"]
    for p in (None, {}, {"period": 5}, {"n:r#1=14": True}, {"n:r#1=14": float("nan")}):
        assert ns.specialize(d, p) is d


def test_the_alert_label_says_the_number_the_chart_draws():
    d = {"meta": {"name": "RSI 14"}, "inputs": [], "compute": {"kind": "ast"}, "plots": [{"key": "r"}]}
    assert aus._instance_label(d, "u_1", {"n:r#1=14": 21}).startswith("RSI 21")
    assert aus._instance_label(d, "u_1", {}).startswith("RSI 14")
