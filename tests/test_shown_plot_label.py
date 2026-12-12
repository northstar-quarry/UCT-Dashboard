"""(2026-12-12, fix lane U) A cut name is never shown: the alert picker and the screener's columns read the whole one."""
import copy
import json
import pathlib

import pytest

from api.services import alert_user_series as aus, indicator_columns as cols
from api.services.plot_label_text import is_internal_column, shown_indicator_name, shown_plot_label

CASES = json.loads((pathlib.Path(__file__).parent / "fixtures/authoring/shown_plot_labels.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES, ids=[c["case"] for c in CASES])
def test_THE_TWIN_answers_as_the_browser_does(case):
    before = copy.deepcopy(case["def"])
    plot = next(p for p in case["def"]["plots"] if p["key"] == case["key"])
    assert shown_plot_label(case["def"], plot, plot["label"]) == case["shown"]
    d = case["def"]
    assert shown_indicator_name(d, d["meta"]["name"]) == case.get("name", d["meta"]["name"])
    assert [p["key"] for p in d["plots"] if is_internal_column(d, p)] == case.get("internal", [])
    assert case["def"] == before                                       # the stored document is never written


def test_the_alert_picker_names_one_line_once_and_whole():
    d = CASES[0]["def"]
    assert aus._plot_label(d, d["plots"][0], "p0", "u_1") == "Ease of Movement 14"          # was "... · Ease of"
    two = CASES[3]["def"]
    assert aus._plot_label(two, two["plots"][0], "p0", "u_1") == "RSI 14 above 70 · RSI 14 · RSI 14 above 70"


def test_the_screener_column_reads_the_whole_name():
    d = CASES[1]["def"]
    assert cols.output_labels(d) == {"p0": "ATR Extension Gauge"}


def test_a_colour_scales_column_is_offered_no_alert_and_is_in_no_name(monkeypatch):
    from api.services import user_definitions
    d = next(c for c in CASES if c["case"] == "a colour scale's column is in no name")["def"]
    d = {**d, "compute": {"kind": "ast", "trees": {"rsi": {"type": "series", "name": "close"}, "rsi_cs": {"type": "series", "name": "close"}}}}
    monkeypatch.setattr(user_definitions, "list_for_user", lambda _u: [{"def_id": "u_1", "definition": d}])
    for gate in ("_gate_calc_bars", "_gate_repaint", "_gate_budget"):
        monkeypatch.setattr(aus, gate, lambda *a, **k: None)
    monkeypatch.setattr(aus, "_gate_lane", lambda row: row["definition"])
    entry, = aus.user_catalog("u")
    assert entry["label"] == "RSI 14" and [(p["value"], p["label"]) for p in entry["plots"]] == [("u_1.rsi", "RSI 14")]


def test_CONTROL_a_malformed_document_never_raises():
    for bad in (None, {}, {"meta": None}, {"meta": {}, "compute": {"kind": "ast"}, "plots": None}):
        assert shown_plot_label(bad, {"key": "a"}, "x") == "x"
