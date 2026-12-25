"""(2026-12-24) A REFUSAL ON THE DATA-FED RUN IS A REFUSAL (`door_self_verify._engine_verdict`).

The check runs a Pine script on the chart's bars; when it reads another symbol, the engine names the keys it needs and
the check runs it again with their bars from the store. The engine's own refusal (`runtime_refusal`) and a stop
(`COMPUTE_THREW`) were classified on the FIRST run only: the same refusal on the data-fed run (the chart refuses a whole
Pine run when one requested series has a hole) fell through to a skip, "not run", and a follow-up shipped Pine the chart
draws none of. Held here with the engine scripted (no bundle needed): every script below was written for this file.
"""
from __future__ import annotations

import pytest

from api.services import door_self_verify as dsv
from api.services import door_verify_engine as dve
from tests.test_door_verify_every_lane import _bars

CHART = {"sym": "AAPL", "tf": "D"}
#: a script reading another symbol (its text is never run here: the engine is scripted)
READS_SPY = ('//@version=6\nindicator("Gap to SPY")\nspy = request.security("SPY", "D", close)\n'
             'var float lo = na\nlo := na(lo) ? spy : math.min(lo, spy)\nplot(close / lo, "Gap")\n')
NEEDS = {"ok": False, "skip": "runtime:other-symbol-needs", "needs": ["SPY"]}
HOLE = {"ok": False, "skip": "runtime:runtime:request",
        "why": "a request cannot be read on every bar: SPY has no bar on one day after its history began"}
THREW = {"ok": False, "skip": "runtime:compute-threw", "why": "TypeError: x is not a function"}


@pytest.fixture
def engine_says(monkeypatch):
    """The engine scripted: the first run asks for SPY, the data-fed run answers ``second``. Returns the requests."""
    def install(second):
        asked = []

        def run(request, **k):
            asked.append(dict(request))
            return dict(NEEDS) if "otherBars" not in request else dict(second)
        monkeypatch.setattr(dve, "available", lambda: True)
        monkeypatch.setattr(dve, "run", run)
        monkeypatch.setattr(dsv, "read_other", lambda sym, tf, cap: list(_bars(cap)))
        monkeypatch.setattr(dsv, "read_exchange", lambda sym: "NASDAQ")
        return asked
    return install


def check():
    return dsv._engine_verdict("pine", {"source": READS_SPY}, "the gap to SPY's low", CHART, False, list(_bars(260)))


def test_THE_CASE_the_charts_refusal_on_the_data_fed_run_is_a_refusal(engine_says):
    asked = engine_says(HOLE)
    v = check()
    assert len(asked) == 2 and "SPY" in asked[1]["otherBars"]            # the refusal came on the data-fed run
    assert v.ran is True and not v.skipped, v.skipped
    assert [dsv.finding_tag(f) for f in v.findings] == ["chart-refuses:runtime:runtime:request"]
    assert dsv.chart_cannot_draw([dsv.finding_tag(f) for f in v.findings])


def test_THE_CASE_a_stop_on_the_data_fed_run_is_a_stop(engine_says):
    engine_says(THREW)
    v = check()
    assert v.ran is True and [f.code for f in v.findings] == ["runtime-error"], (v.skipped, v.findings)


@pytest.mark.parametrize("second", [
    {"ok": False, "skip": "runtime:other-symbol"},          # a supply this check makes differently from the chart
    {"ok": False, "skip": "runtime:request-pending"},
    {"ok": False, "skip": "runtime:no-answer"},             # the check's own failure
])
def test_CONTROL_what_is_not_the_charts_refusal_stays_a_skip(engine_says, second):
    engine_says(second)
    v = check()
    assert v.ran is False and v.skipped == f"engine:{second['skip']}" and v.findings == []


def test_CONTROL_a_data_fed_run_that_draws_is_checked(engine_says):
    engine_says({"ok": True, "meta": {"outputs": []}, "columns": {}})
    v = check()
    assert v.ran is True and not any(f.code in ("chart-refuses", "runtime-error") for f in v.findings), v.findings
