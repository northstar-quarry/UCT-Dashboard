"""2026-12-08 maint1 (3): a daily-only data read on a chart below a day is placed inside the last finished day by the
door, so `envelope:data-read-placement` never fails the same way twice."""
import inspect

import pytest

from api.services import definition_conversation as dc

INTRADAY = {"symbol": "SPY", "tf": "5"}


def _daily_only_ticker():
    for t, e in dc.formula_data_reads().items():
        if "D" in (e.get("charts") or []) and dc._data_chart_code(INTRADAY) not in (e.get("charts") or []):
            return t
    pytest.skip("no daily-only read in the vocabulary")


def _answer(tree):
    return {"disposition": "change", "reply": "", "ops": [{"op": "add_output", "key": "x", "tree": tree}]}


def test_a_daily_only_read_below_a_day_is_wrapped_and_passes_the_gate():
    t = _daily_only_ticker()
    ans = _answer({"type": "sym", "value": t, "args": [{"type": "series", "name": "close"}]})
    with pytest.raises(dc._Refused):
        dc.check_data_reads(ans, INTRADAY)
    got, mended = dc.mend_data_read_into_daily(ans, INTRADAY)
    assert mended is True
    node = got["ops"][0]["tree"]
    assert node["type"] == "tf" and node["value"] == "D" and node["args"][0]["value"] == t
    dc.check_data_reads(got, INTRADAY)                  # the gate now passes


def test_control_a_read_already_inside_a_daily_read_or_a_daily_chart_is_left():
    t = _daily_only_ticker()
    inner = {"type": "tf", "value": "D", "args": [{"type": "sym", "value": t, "args": []}]}
    assert dc.mend_data_read_into_daily(_answer(inner), INTRADAY)[1] is False
    flat = _answer({"type": "sym", "value": t, "args": []})
    assert dc.mend_data_read_into_daily(flat, {"symbol": "SPY", "tf": "D"})[1] is False


def test_the_mend_runs_before_the_gate_in_the_turn():
    src = inspect.getsource(dc._converse_turn)
    assert src.index("mend_data_read_into_daily(candidate, chart)") < src.index("check_data_reads(envelope, chart)")
