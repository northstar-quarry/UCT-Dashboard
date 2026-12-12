"""WHAT A REFUSED SCRIPT ANSWER HELD is in the log, as codes, field names and lengths (2026-12-12, the owner's live table)."""
from __future__ import annotations

import logging

from api.services import door_repair_log
from api.services import script_js_conversation as sjs
from tests.test_door_append_only import CHART, door, js_writes  # noqa: F401 -- fixture by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name

SCHEMA = sjs.TOOL["input_schema"]


def test_an_answer_with_no_program_says_so(caplog):
    with caplog.at_level(logging.INFO):
        door_repair_log.came_back("js", {"disposition": "script", "reply": "SECRET WORDS", "not_built": [], "odd SECRET key": 1},
                                  "the source is empty", SCHEMA)
    assert "refused: empty | came back disposition:6,reply:12,not_built:0 | left out" in caplog.text
    assert "source" in caplog.text.split("left out")[1] and "unknown keys 1" in caplog.text
    assert "SECRET" not in caplog.text


def test_no_tool_answer_at_all_is_said_and_nothing_breaks(caplog):
    with caplog.at_level(logging.INFO):
        door_repair_log.came_back("script", None, None, None)
        door_repair_log.came_back("script", object(), object(), object())
    assert "came back nothing" in caplog.text and "no tool answer" in caplog.text


def test_a_refused_program_in_a_turn_leaves_the_line(door, monkeypatch, caplog):  # noqa: F811
    from api.services import definition_concierge
    from api.services.catalyst import cost_guard
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(definition_concierge, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(definition_concierge, "_record_spend", lambda *a, **k: None)
    door(js_writes("var x = 1"), js_writes())
    with caplog.at_level(logging.INFO):
        r = sjs.js_turn("plot zones", user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0, contract_id="uct.authoring.patch/1")
    assert r["ok"] is True and "[converse:js] a script answer was refused: no-indicator-call | came back" in caplog.text
    assert "source:9" in caplog.text and "var x" not in caplog.text
