"""Grader diagnostics 262168a (2026-12-07): no stacked second near-bound call in one turn.

Three turns ran past the 90 s ceiling: a formula call handed to the JS writer, a script call re-asked after a long
write that came back as text, a browser-refused patch repaired (the browser half: `authoringSession.repairFits.test.js`).
A further call now starts only when the turn so far plus a call as long as the longest one so far ends inside the
ceiling with the margin; otherwise the door answers deterministically. A script answer written as text is read before
it is re-asked. Mutants: `ci/mutants/door-diag-262168a-stack.json`.
"""
from __future__ import annotations

import time

import httpx
import pytest

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_door_sweep_final2_classes_dec3 import provider, timed_out  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import _B, conv, emits, env, empty_view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


def _in_turn(left_s: float, longest_call_s: float):
    t1 = dc._TURN_DEADLINE.set(time.monotonic() + left_s)
    t2 = dc._TURN_LAST_CALL_S.set(0.0)
    dc.note_call_seconds(longest_call_s)
    return t1, t2


def _out(tokens):
    dc._TURN_DEADLINE.reset(tokens[0])
    dc._TURN_LAST_CALL_S.reset(tokens[1])


def test_S_a_script_call_that_cannot_end_in_the_turn_does_not_start_past_the_ceiling():
    tokens = _in_turn(left_s=22.0, longest_call_s=5.0)      # a script's median is 17 s and the last 8 s are kept
    try:
        assert not dc.another_call_fits()
    finally:
        _out(tokens)


def test_S_CONTROL_a_quick_first_call_leaves_room():
    tokens = _in_turn(left_s=70.0, longest_call_s=18.0)
    try:
        assert dc.another_call_fits()
    finally:
        _out(tokens)


@pytest.mark.parametrize("longest", [3.0, 36.5, 70.0])
def test_S_the_call_before_it_never_decides(longest):
    """(2026-12-12) 53 s were left after a 36.5 s formula call and the script, 17 s at the median, was refused: the rule took
    the next call for 1.5 x the last one."""
    tokens = _in_turn(left_s=53.5, longest_call_s=longest)
    try:
        assert dc.another_call_fits() and dc.another_call_fits("formula_repair")
    finally:
        _out(tokens)


def test_S_outside_a_bounded_turn_every_call_fits():
    assert dc.another_call_fits()


def test_S_no_room_the_formula_answer_is_said_with_no_script_call(conv, clean_env, provider, lane, monkeypatch):
    client = provider([emits(env(0, [], disposition="unsupported", reply="A formula cannot hold that running state.")),
                       timed_out(httpx.ReadTimeout("read"))])
    monkeypatch.setattr(conv, "another_call_fits", lambda *_, **__: False)
    r = conv.converse("plot a line at the close when it is above its 20 average", user_id="u1", view=empty_view(0),
                      chart={"sym": "MSFT", "tf": "D"}, admin=True, accepts=["note.by", "offer", "script", "js"])
    assert [c["tools"][0]["name"] for c in client.calls] == [dc.TOOL_NAME]
    said = str(r.get("reply") or r.get("reason") or "")
    assert said == dc.NO_ROOM_FOR_SCRIPT_REPLY, r


PINE = '//@version=6\nindicator("X", overlay=true)\nplot(ta.ema(close, 20), "EMA")\n'


def test_S_a_script_written_as_text_is_salvaged_not_re_asked():
    fenced = _B(content=[_B(type="text", text=f"Here it is:\n```pine\n{PINE}```\nDone.")])
    got = sc.salvaged_answer(fenced, "pine")
    assert got and got["disposition"] == "script" and got["pine"].startswith("//@version=6")
    obj = _B(content=[_B(type="text", text='Sure. {"disposition": "script", "source": "x", "reply": "ok"} end')])
    assert sc.salvaged_answer(obj, "source")["source"] == "x"


def test_S_CONTROL_prose_alone_is_not_an_answer():
    assert sc.salvaged_answer(_B(content=[_B(type="text", text="I could not write that.")]), "pine") is None
    assert sjs.TOOL_NAME                                      # the JS lane reads the same helper (key "source")
