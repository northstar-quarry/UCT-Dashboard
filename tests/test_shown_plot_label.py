"""(2026-12-12, fix lane U) A cut name is never shown: the alert picker and the screener's columns read the whole one."""
import copy
import json
import pathlib

import pytest

from api.services import alert_user_series as aus, indicator_columns as cols
from api.services.plot_label_text import shown_plot_label

CASES = json.loads((pathlib.Path(__file__).parent / "fixtures/authoring/shown_plot_labels.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES, ids=[c["case"] for c in CASES])
def test_THE_TWIN_answers_as_the_browser_does(case):
    before = copy.deepcopy(case["def"])
    plot = next(p for p in case["def"]["plots"] if p["key"] == case["key"])
    assert shown_plot_label(case["def"], plot, plot["label"]) == case["shown"]
    assert case["def"] == before                                       # the stored document is never written


def test_the_alert_picker_names_one_line_once_and_whole():
    d = CASES[0]["def"]
    assert aus._plot_label(d, d["plots"][0], "p0", "u_1") == "Ease of Movement 14"          # was "... · Ease of"
    two = CASES[3]["def"]
    assert aus._plot_label(two, two["plots"][0], "p0", "u_1") == "RSI 14 above 70 · RSI 14 · RSI 14 above 70"


def test_the_screener_column_reads_the_whole_name():
    d = CASES[1]["def"]
    assert cols.output_labels(d) == {"p0": "ATR Extension Gauge"}


def test_CONTROL_a_malformed_document_never_raises():
    for bad in (None, {}, {"meta": None}, {"meta": {}, "compute": {"kind": "ast"}, "plots": None}):
        assert shown_plot_label(bad, {"key": "a"}, "x") == "x"
