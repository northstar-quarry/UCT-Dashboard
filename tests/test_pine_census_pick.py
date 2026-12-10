"""PICK ON THE CHART (2026-12-10): a `confirm = true` input's census credit (`coverage_map.pick_withheld`).

TradingView creates no study until the member picks (capture Q-D5); the member's run waits
(`runtime:awaiting-pick`). A runtime row carrying a pick reading is credited only when the census bound it
clean with the author's defaults as the picked values (`cleanOnPick`) AND the member's pick path is railed.
Synthetic rows only (no script text)."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools", "pine_coverage"))
import coverage_map as CM  # noqa: E402

IND = {"features": set(), "orders": []}
ADMITTED = {"status": "capability", "missing": [], "historyOnly": False}
MISSING = os.path.join(os.path.dirname(__file__), "no-such-rail.test.jsx")


def host_refused():
    return {"clean": False, "attached": False, "steps": [{"lane": None}]}


def rt(pick=None):
    st = {"lane": "runtime", "attached": True, "installed": True, "lossVerdict": "clean", "withheldPaints": 0,
          "withheldObjects": False, "refusals": [{"guard": "pine:input-kind", "line": 3}]}
    if pick is not None:
        st["pick"] = pick
    return {"attached": True, "clean": False, "steps": [st]}


CLEAN_ON_PICK = {"awaiting": True, "inputs": ["t:time"], "cleanOnPick": True}
DIRTY_ON_PICK = {"awaiting": True, "inputs": ["t:time"], "cleanOnPick": False, "guard": "runtime:statement"}


def test_the_member_path_rail_is_where_the_map_looks():
    assert os.path.exists(CM.PICK_MEMBER_PATH_RAIL), CM.PICK_MEMBER_PATH_RAIL


def test_clean_on_pick_is_credited_with_the_rail():
    assert CM.pick_withheld(rt(CLEAN_ON_PICK)) is False
    assert CM.served_on_pick(rt(CLEAN_ON_PICK)) is True
    assert CM.member_served(host_refused(), rt(CLEAN_ON_PICK), IND, None, ADMITTED) is True
    assert CM.runtime_on_transfers(rt(CLEAN_ON_PICK), orders=False) is True


def test_WITHHELD_without_the_member_path_rail(monkeypatch):
    assert CM.pick_withheld(rt(CLEAN_ON_PICK), rail=MISSING) is True
    monkeypatch.setattr(CM, "PICK_MEMBER_PATH_RAIL", MISSING)
    assert CM.member_served(host_refused(), rt(CLEAN_ON_PICK), IND, None, ADMITTED) is False
    assert CM.runtime_on_transfers(rt(CLEAN_ON_PICK), orders=False) is False


def test_WITHHELD_when_the_run_on_the_pick_is_not_clean():
    assert CM.pick_withheld(rt(DIRTY_ON_PICK)) is True
    assert CM.member_served(host_refused(), rt(DIRTY_ON_PICK), IND, None, ADMITTED) is False
    assert CM.runtime_on_transfers(rt(DIRTY_ON_PICK), orders=False) is False


def test_CONTROL_a_row_with_no_pick_reading_is_untouched():
    assert CM.pick_withheld(rt()) is False
    assert CM.member_served(host_refused(), rt(), IND, None, ADMITTED) is True
    assert CM.runtime_on_transfers(rt(), orders=False) is True


def test_awaiting_pick_is_not_a_wall():
    row = {"steps": [{"attached": False, "runtimeDeclined": {"code": "runtime:awaiting-pick"}},
                     {"attached": False, "runtimeDeclined": {"code": "runtime:loop"}}]}
    assert CM.runtime_walls_of(row) == ["runtime:loop"]
