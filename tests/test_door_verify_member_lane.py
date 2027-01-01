"""(2026-12-11, 600 set A, fix lane G) THE SELF-CHECK JUDGES THE LANE THE MEMBER'S CHART DRAWS, AS THE CHART BINDS IT.

Three causes made the door's check on a Pine build judge something the member's chart does not do:

* THE ADMISSION: the check asked the verdict DOOR (`runtime_admission`), which answers `pending` while the detector
  worker starts or its shared budget is spent; the browser latches the verdict that RIDES THE ANSWER
  (`script_answer_admission`). A pending verdict sent the check down the translation lane: "the chart refuses to draw
  it" over drawing_set-002, which the bar-by-bar lane draws, and no check at all on state_machine-001 / style_heavy-005.
* THE RUNTIME LANE'S OWN REFUSAL was a silent skip (`engine:runtime:*`): a script the chart refuses shipped as checked.
* THE SYMBOL: the check bound the chart's ticker alone; the chart binds its exchange too, which settles
  `syminfo.mintick`, the listing fields and a strategy's symbol fields. Without it the run refused
  `interpret:bind-time-text` where the member's chart draws (drawing_set-006)."""
from __future__ import annotations

from api.services import door_self_verify as dsv
from api.services import runtime_definitions as rd
from tests.test_door_verify_every_lane import BARS, CHART, engine, prod_bundle, stub  # noqa: F401 -- fixtures

SCRIPT = "//@version=5\nindicator('x')\nplot(close)\n"


# ------------------------------------------------------------------------------------------------- the admission

def test_THE_FINDING_the_check_latches_the_verdict_the_answer_carries(stub, monkeypatch):
    monkeypatch.setattr(rd, "runtime_admission", lambda source, member=None: {"sha256": "h", "admitted": False,
                                                                               "missing": ["pending"]})
    monkeypatch.setattr(rd, "script_answer_admission", lambda source, caps: {"sha256": "h", "admitted": True,
                                                                              "missing": []})
    dsv.verify_pine(SCRIPT, "plot close", CHART, runtime_permitted=True)
    assert stub["requests"][-1]["runtimeAdmission"] == {"sha256": "h", "admitted": True, "missing": []}


def test_CONTROL_no_verdict_in_the_answer_asks_the_verdict_door(stub, monkeypatch):
    door = {"sha256": "h", "admitted": False, "missing": []}
    monkeypatch.setattr(rd, "runtime_admission", lambda source, member=None: door)
    monkeypatch.setattr(rd, "script_answer_admission", lambda source, caps: None)     # capability admission off
    dsv.verify_pine(SCRIPT, "plot close", CHART, runtime_permitted=True)
    assert stub["requests"][-1]["runtimeAdmission"] == door


def test_CONTROL_an_unreadable_admission_sends_none_and_never_raises(stub, monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("registry unreadable")
    monkeypatch.setattr(rd, "script_answer_admission", boom)
    dsv.verify_pine(SCRIPT, "plot close", CHART, runtime_permitted=True)
    assert stub["requests"][-1]["runtimeAdmission"] is None


# ------------------------------------------------------------------------------------ the runtime lane's refusal

def test_THE_FINDING_the_runtime_lanes_refusal_is_chart_refuses(stub):
    stub["answer"] = {"ok": False, "skip": "runtime:interpret:steps", "why": "the loop runs past the step limit"}
    v = dsv.verify_pine(SCRIPT, "plot close", CHART, runtime_permitted=True)
    assert v.ran and [dsv.finding_tag(f) for f in v.findings] == ["chart-refuses:runtime:interpret:steps"]
    assert "step limit" in v.findings[0].sentence
    # (2026-12-12) the member reads it in plain words; the engine's reason is the repair call's alone
    assert dsv.REFUSED_SAID in dsv.line_for(v) and "step limit" not in dsv.line_for(v)
    assert "step limit" in dsv.repair_note(v.facts, v.findings, lane="pine")


def test_CONTROL_a_supply_gap_or_the_checks_own_failure_stays_a_skip(stub):
    for skip in ("runtime:other-symbol:no-bars", "runtime:request-pending", "runtime:refused", "runtime:runtime-threw",
                 "runtime:", "runtime-lane", "engine:pine-refused"):
        stub["answer"] = {"ok": False, "skip": skip}
        v = dsv.verify_pine(SCRIPT, "plot close", CHART, runtime_permitted=True)
        assert not v.ran and v.skipped == f"engine:{skip}", (skip, v.skipped, v.findings)


def test_CONTROL_a_formula_answer_never_reads_as_a_runtime_refusal(stub):
    stub["answer"] = {"ok": False, "skip": "runtime:interpret:steps"}
    env = {"disposition": "change", "ops": [{"op": "create", "name": "x"}]}
    v = dsv.verify_formula(env, "plot close", CHART)
    assert "chart-refuses" not in [f.code for f in v.findings]


# ------------------------------------------------------------------------------------------------ the symbol

def test_THE_FINDING_the_charts_exchange_reaches_the_bundle(stub, monkeypatch):
    monkeypatch.setattr(dsv, "read_exchange", lambda sym: "NASDAQ")
    dsv.verify_pine(SCRIPT, "plot close", CHART, runtime_permitted=True)
    assert stub["requests"][-1].get("chartExchange") == "NASDAQ"
    monkeypatch.setattr(dsv, "read_exchange", lambda sym: None)                      # CONTROL: unknown: not sent
    dsv.verify_pine(SCRIPT + "\n", "plot close", CHART, runtime_permitted=True)
    assert "chartExchange" not in stub["requests"][-1]


MINTICK_STATE = ('//@version=5\nindicator("Running gap plus a tick")\nvar float acc = 0.0\n'
                 'acc := acc + (close - open)\nplot(acc + syminfo.mintick, "Acc")\n')


def test_IT_RUNS_a_runtime_lane_script_reading_mintick_draws_with_the_charts_exchange(engine, monkeypatch):
    monkeypatch.setattr(dsv, "read_exchange", lambda sym: "NASDAQ")
    v = dsv.verify_pine(MINTICK_STATE, "running gap plus one tick", CHART, runtime_permitted=True)
    assert v.ran and "chart-refuses" not in [f.code for f in v.findings], (v.skipped, v.findings)
    assert v.facts.get("lines") == 1
    # CONTROL: the ticker alone (the bind the chart never makes): the lane refuses it for OUR missing fact, so nothing is
    # said against the script (2027-01-01: it was a finding, and a strategy on a stock not held here read "cannot draw")
    monkeypatch.setattr(dsv, "read_exchange", lambda sym: None)
    w = dsv.verify_pine(MINTICK_STATE + "\n", "running gap plus one tick", CHART, runtime_permitted=True)
    assert (w.ran, w.skipped, w.findings) == (False, "no-exchange", [])
