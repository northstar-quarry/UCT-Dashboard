"""(2026-12-12) the server runs the browser's own builder over every formula answer; when the BUILDER refused the patch that run was
skipped and said nothing, so a real fault cost the member the build in the browser (state_machine-013: colours on a yes/no line,
3 of 3). It is a finding now, sent back while a repair is possible."""
from __future__ import annotations

import json

import pytest

from api.services import door_self_verify as dsv, door_verify_engine as dve

CHART = {"sym": "AAPL", "tf": "D"}
ENV = {"disposition": "change", "ops": [{"op": "create", "outputs": []}]}
BARS = [{"t": 20260101 + i, "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.5, "v": 10} for i in range(60)]


def _verdict(monkeypatch, errors):
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(dsv, "read_exchange", lambda sym: None)
    monkeypatch.setattr(dve, "run", lambda request, **k: {"ok": False, "skip": "patch-refused", "why": json.dumps(errors, separators=(",", ":"))[:300]})
    dsv._FORMULA_RUNS.clear()
    return dsv.verify_formula(ENV, "colour the strip", CHART, None, bars=BARS)


def test_THE_FINDING_the_builders_refusal_is_sent_back_with_its_reason(monkeypatch):
    v = _verdict(monkeypatch, [{"op": 4, "code": "color:condition-output", "message": "\"strip\" is a yes/no; show it through candle or background colours, or a marker, instead."}])
    assert v.ran and [f.code for f in v.findings] == ["chart-refuses"] and v.findings[0].key == "color:condition-output"
    note = dsv.repair_note(v.facts, v.findings, lane="formula")
    assert '"strip" is a yes/no; show it through candle or background colours' in note
    assert "yes/no" not in (dsv.line_for(v) or "")                                   # the reason is the assistant's, not the member's


@pytest.mark.parametrize("code", ["patch:stale", "authoring:unrepresentable", "engine:error"])
def test_CONTROL_a_refusal_that_is_not_the_builds_fault_is_said_to_no_one(monkeypatch, code):
    v = _verdict(monkeypatch, [{"op": None, "code": code, "message": "x"}])
    assert not v.ran and not v.findings


def test_a_reason_cut_short_still_names_its_code():
    assert dsv.builder_refusal('[{"op":null,"code":"definition:invalid","message":"u_1: compute.budget: exceeds the lookb') == (
        "definition:invalid", "u_1: compute.budget: exceeds the lookb")
    assert dsv.builder_refusal("") is None and dsv.builder_refusal(None) is None
