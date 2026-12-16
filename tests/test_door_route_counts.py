"""HOW OFTEN EACH ROUTE FIRES, COUNTED (2026-12-12, lane L, the coordinator's ask). Closed names in the turn's usage record
and its telemetry row: never a word of the member's, and nothing reads them back to decide a turn. No paid calls."""
from __future__ import annotations

import pytest

from api.services import capability_registry as reg
from api.services import definition_conversation as dc
from api.services import door_self_verify as dsv
from api.services import indicator_telemetry as tel
from tests.test_ai_edit_script_indicators import lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_door_capable_lane import ask, bench, builds, declines, ema
from tests.test_door_pine_decline_to_js import js_writes
from tests.test_p2_truth_server import conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


PLAIN = [{"op": "create", "name": "EMA", "placement": "price", "outputs": [{"key": "v", "label": "EMA 10", "tree": ema(10)}]}]


def test_a_hand_off_is_counted_with_the_need_it_was_for(conv, clean_env, model, lane):
    model([declines("Needs a script: nested_state: the worst drop so far", revision=1), js_writes(), js_writes()])
    r = ask(conv, "add the worst drop since January", bench())
    assert set(r["usage"]["routes"].split(",")) == {"bench_to_js", "handed_off", "need:nested_state"}


@pytest.mark.parametrize("note", ["Needs a script: a label naming the anchor", "Needs a script: made_up_need: the member's own words"])
def test_a_need_the_registry_does_not_hold_is_counted_as_words_never_written_down(conv, clean_env, model, lane, note):
    model([declines(note, revision=1), declines(note, revision=1), js_writes(), js_writes()])
    r = ask(conv, "say which anchor was used", bench())
    assert "need:words" in r["usage"]["routes"].split(",") and "made_up" not in r["usage"]["routes"]


def test_CONTROL_a_plain_formula_turn_took_no_route(conv, clean_env, model, lane):
    model([builds(PLAIN)])
    r = ask(conv, "the 10 day average line")
    assert r["ok"] is True and r["usage"]["routes"] is None


@pytest.mark.parametrize("reason,counted", [("ceiling", True), ("error", True), ("few-bars", False), ("", False)])
def test_an_unfinished_check_of_a_formula_build_is_counted(conv, clean_env, model, lane, monkeypatch, reason, counted):
    monkeypatch.setattr(dsv, "_verify_formula", lambda *a, **k: dsv.Verdict(skipped=reason, ran=not reason))
    model([builds(PLAIN)])
    r = ask(conv, "the 10 day average line")
    assert r["ok"] is True and r["usage"]["routes"] == ("check:unfinished" if counted else None)
    assert (dsv.SELF_CHECK_UNFINISHED_LINE in r["reply"]) is counted                     # what is counted is what is said


@pytest.mark.parametrize("trace,want", [
    ({}, None), (None, None), ({"handed_off": "yes"}, None), ({"unserved_stands": True}, "unserved_stands"),
    ({"declared_need": "words"}, "need:words"), ({"js": {"verify_skipped": "ceiling"}}, "check:unfinished"),
    ({"js": {"verify_skipped": "few-bars"}}, None)])
def test_THE_NAMES_come_from_the_trace_alone(trace, want):
    assert dc.routes_of(trace) == want


def test_THE_STORE_takes_every_name_the_door_writes_and_nothing_else():
    ok = tel._VALUE_RULES["converse_turn"]["routes"]
    for name in (*dc.ROUTE_FLAGS, "check:unfinished", "need:words", *(f"need:{n['id']}" for n in reg.needs())):
        assert ok(name), name
    assert ok("bench_to_js,handed_off,need:event_table")
    for bad in ("", "a member's words", "need:my secret", "bench_to_js,x", ",".join(dc.ROUTE_FLAGS)):
        assert not ok(bad), bad


def test_the_js_lane_steps_that_fired_are_named_never_their_contents():
    """(2026-12-15, eval infrastructure) which door step changed an answer, by its closed key name only"""
    trace = {"js": {"stops_first": True, "edit_lost": ["the setting `Private label`"], "verify_ms": 40, "chars": 900,
                    "vague_new_build": False}}
    got = dc.routes_of(trace)
    assert got == "js:edit_lost,js:stops_first"
    assert "Private" not in got and "verify_ms" not in got and "chars" not in got
