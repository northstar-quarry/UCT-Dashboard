"""(2026-12-12, fix lane G) every script-lane repair says why, in codes only (`door_repair_log`). Scripted model calls."""
from __future__ import annotations

import pytest

import logging

from api.services import door_repair_log as log
from api.services import door_self_verify as dsv
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import _B, conv, emits, empty_view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_picture_script_lanes import DECLINE, ask, model  # noqa: F401
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


JS = "indicator({ name: 'A', outputs: { a: { type: 'line', label: 'A' } }, compute(bar) { return { a: bar.close } } })"
PINE = "//@version=5\nindicator(\"A\", overlay=true)\nplot(close, \"A\")\n"
SECRET = "my private words"


def _refusal(text):
    return [{"role": "user", "content": SECRET}, {"role": "user", "content": [
        {"type": "tool_result", "is_error": True, "content": text}]}]


def test_THE_REASON_is_the_tag_and_the_new_trace_codes_never_the_text(caplog):
    trace, seen = {"handed": True, "verify_ms": 9}, {}
    with caplog.at_level(logging.INFO, logger=log.__name__):
        log.note("js", 1, _refusal("[js:x] a"), trace, seen)
        assert "repairs" not in trace and not caplog.records                    # the first call is no repair
        trace.update(verify_repaired=["plots-empty", SECRET], constant_flag=False, rewrite_repaired=True)
        log.note("js", 2, _refusal(f"[js:verify] {SECRET}"), trace, seen)
    assert trace["repairs"] == [{"attempt": 2, "tag": "js:verify", "why": ["rewrite_repaired", "verify_repaired:plots-empty"]}]
    assert "repair call 2: js:verify" in caplog.text and SECRET not in caplog.text


def test_AN_UNTAGGED_OR_BROKEN_INPUT_never_raises():
    trace = {}
    log.note("script", 2, _refusal(SECRET), trace, {})
    log.note("script", 3, None, trace, {})
    log.note("script", 2, [], None, {})
    assert [r["tag"] for r in trace["repairs"]] == ["untagged", "untagged"]


def _finding(*a, **kw):
    return dsv.Verdict(ran=True, findings=[dsv.Finding("plots-empty", "a", "`A` has no value on any bar")])


def test_BOTH_LANES_log_their_self_check_repair(conv, clean_env, model, lane, monkeypatch, caplog):
    monkeypatch.setattr(dsv, "verify_js", _finding)
    monkeypatch.setattr(dsv, "verify_pine", _finding)

    def js():
        return _B(content=[_B(type="tool_use", id="t", name=sjs.TOOL_NAME, input={
            "disposition": "script", "name": "A", "source": JS, "reply": "The close is drawn as a line."})],
            stop_reason="tool_use", usage=_B(input_tokens=9, output_tokens=9))

    def pine():
        return _B(content=[_B(type="tool_use", id="t", name=sc.TOOL_NAME, input={
            "disposition": "script", "name": "A", "pine": PINE, "reply": "The close is drawn as a line."})],
            stop_reason="tool_use", usage=_B(input_tokens=9, output_tokens=9))
    with caplog.at_level(logging.INFO, logger=log.__name__):
        model([emits(DECLINE), js(), js()])
        ask(conv)
        model([pine(), pine()])
        ask(conv, "Show a label in the corner with the ATR", accepts=["note.by", "offer", "script"])
    said = [r.getMessage() for r in caplog.records if r.name == log.__name__]
    assert len(said) == 2 and "[converse:js] repair call 2" in said[0] and "[converse:script] repair call 2" in said[1], said
    assert all("verify_repaired:plots-empty" in s for s in said)
