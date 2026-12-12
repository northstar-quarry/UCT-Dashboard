"""(2026-12-10) A runtime-on row whose door guard is the host lane's `pine:no-output` is walled by the RUNTIME
lane's own decline (step 0's `runtimeDeclined.code`), with the raw host guard kept beside it.

Measured on census 9: 403 unserved rows carried `pine:no-output`; in 350 of them the runtime lane had declined for
another reason (pine:builtin 53, runtime:statement 34, pine:function 27, ...), so the ranking hid those walls.
Every rail has a control that keeps its old answer.
"""
from __future__ import annotations

from tools.pine_coverage import coverage_map as cm
from tools.pine_coverage import wall_detail as wd


def _row(guard, step_declined=None, **rt):
    st0 = {"attached": False, "guard": guard}
    if step_declined:
        st0["runtimeDeclined"] = {"code": step_declined, "why": step_declined + " - x"}
    return {"key": "k", "steps": [st0], "runtime": {"attached": False, "guard": guard, **rt}}


def test_a_host_no_output_row_is_walled_by_the_runtime_decline_and_keeps_the_host_guard():
    w = cm.runtime_on_wall(_row("pine:no-output", "pine:builtin"))
    assert w == {"wall": "pine:builtin", "hostGuard": "pine:no-output", "declined": "pine:builtin",
                 "reattributed": True}


def test_a_true_runtime_no_output_is_named_by_the_runtime_lane_too():
    w = cm.runtime_on_wall(_row("pine:no-output", "runtime:no-output"))
    assert (w["wall"], w["hostGuard"], w["reattributed"]) == ("runtime:no-output", "pine:no-output", True)


def test_the_decline_is_read_from_the_summary_when_it_carries_one():
    r = _row("pine:no-output", None, declined="runtime:statement")
    assert cm.runtime_on_wall(r)["wall"] == "runtime:statement"


def test_control_no_decline_keeps_the_host_no_output():
    w = cm.runtime_on_wall(_row("pine:no-output"))
    assert w == {"wall": "pine:no-output", "hostGuard": "pine:no-output", "declined": None, "reattributed": False}


def test_control_another_host_guard_is_never_reattributed():
    w = cm.runtime_on_wall(_row("pine:strategy-call", "runtime:statement"))
    assert (w["wall"], w["reattributed"]) == ("pine:strategy-call", False)
    assert w["declined"] == "runtime:statement"


def test_control_a_row_without_a_guard_has_no_wall():
    assert cm.runtime_on_wall({"key": "k", "steps": [{"attached": True}], "runtime": {"attached": True}}) is None
    assert cm.runtime_on_wall({"key": "k"}) is None


def test_wall_detail_carries_the_reattributed_wall_per_script():
    prod = {"k": {"clean": False, "steps": [{"attached": False, "guard": "pine:no-output", "refusals": []}]}}
    rt = {"k": _row("pine:no-output", "pine:function")}
    out = wd.build(prod, rt)["scripts"]["k"]["runtimeOnWall"]
    assert (out["wall"], out["hostGuard"]) == ("pine:function", "pine:no-output")
