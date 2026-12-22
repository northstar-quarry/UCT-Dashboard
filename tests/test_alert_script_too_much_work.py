"""⭐ (2026-12-21) an alert over a script the clock stops says what is true: too much work for an alert over the newest
5,000 bars, and the chart draws it over its newest bars (``scriptColumns.js::fitAfterStop`` fits it there; an alert does not
yet). It never says "ran past 2 s", which reads as a slow server. A script that fails for another reason keeps its own."""
from __future__ import annotations

import pytest

from api.services import alert_user_series as aus
from api.services import script_server_lane as ssl

pytest.importorskip("quickjs")

BARS = [{"t": 20260101 + i, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.0 + i % 5, "v": 1000} for i in range(28)]
LOOP = "indicator({ outputs: { n: {} }, compute(bar) { for (;;) {} } })"
THROWS = "indicator({ outputs: { n: {} }, compute(bar) { throw new Error('the member broke it') } })"


def _doc(source):
    return {"compute": {"kind": "script", "source": source}, "plots": [{"key": "n", "style": "line"}]}


def test_ARMING_a_script_the_clock_stops_says_it_is_too_much_work_for_an_alert():
    with pytest.raises(aus.AdmissionRefused) as got:
        aus._admit_script_definition({"def_id": "u_toomuch1"}, "u_toomuch1", _doc(LOOP), BARS, {})
    assert ssl.ALERT_TOO_MUCH_WORK in str(got.value)
    assert "ran past" not in str(got.value)
    assert "5,000 bars" in ssl.ALERT_TOO_MUCH_WORK and "the chart draws it over its newest bars" in ssl.ALERT_TOO_MUCH_WORK


def test_A_RUNNING_ALERT_whose_script_the_clock_stops_says_the_same(monkeypatch):
    fns, _note = aus._admit_script_definition({"def_id": "u_toomuch2"}, "u_toomuch2", _doc("indicator({ outputs: { n: {} }, compute(bar) { return { n: bar.close } } })"), BARS, {})
    fn = dict(fns)["u_toomuch2.n"]

    def stopped(*a, **k):
        raise ssl.ScriptRefused(ssl.GUARD_DEADLINE, f"the script ran past {ssl.TIME_LIMIT_S} s and was stopped")
    monkeypatch.setattr(ssl, "run", stopped)
    with pytest.raises(ssl.ScriptRefused) as got:
        fn.column(BARS, {})
    assert got.value.guard == ssl.GUARD_DEADLINE
    assert got.value.sentence == ssl.ALERT_TOO_MUCH_WORK


def test_CONTROL_a_script_that_fails_otherwise_keeps_its_own_sentence():
    with pytest.raises(aus.AdmissionRefused) as got:
        aus._admit_script_definition({"def_id": "u_toomuch3"}, "u_toomuch3", _doc(THROWS), BARS, {})
    assert "the member broke it" in str(got.value)
    assert ssl.ALERT_TOO_MUCH_WORK not in str(got.value)
