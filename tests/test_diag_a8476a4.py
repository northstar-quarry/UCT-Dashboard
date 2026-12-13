"""Grader diagnostics a8476a4 (2026-12-07): three correctness classes in the Create Indicator door.

1. A schema repair was never attempted: `another_call_fits` (1.5 x the longest call) refused it with 53-54 s left
   after a 36 s call, although a repair is smaller and would have ended near 72 s. A schema repair now starts when the
   longest call so far (1.0x) ends inside the ceiling with 5 s to spare; the failing field paths are logged at INFO.
2. `key_rule` reported a state-initialisation guard (`if na(ext)`) as the script's rule.
3. Per-cross date labels were built on the formula lane as arrows plus a table, silently: the ask is now read for
   per-event text labels and such a build hands off to the script lanes, or says plainly what stands in.
Mutants: `ci/mutants/door-diag-a8476a4.json`.
"""
from __future__ import annotations

import pytest

import logging
import time

import httpx

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_door_sweep_final2_classes_dec3 import provider, timed_out  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, emits, env, empty_view  # noqa: F401 -- fixtures by name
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


# ── 1. schema repair room ────────────────────────────────────────────────────────────────────────────────────────
def test_R_a_schema_repair_after_a_36_s_call_starts_with_54_s_left():
    tokens = _in_turn(left_s=54.0, longest_call_s=36.0)
    try:
        assert dc.schema_repair_fits()
    finally:
        _out(tokens)


def test_R_CONTROL_no_stacked_schema_repair_past_the_ceiling():
    tokens = _in_turn(left_s=17.0, longest_call_s=3.0)   # a formula repair's median is 10 s and the last 8 s are kept
    try:
        assert not dc.schema_repair_fits()
    finally:
        _out(tokens)


SCHEMA_BAD = env(0, [], disposition="answer", reply="Here it is.", bogus_field=1)
GOOD = env(0, [], disposition="answer", reply="An answer; nothing changes.")


def test_R_an_unfit_turn_still_repairs_a_schema_refusal(conv, clean_env, provider, monkeypatch, caplog):
    client = provider([emits(SCHEMA_BAD), emits(GOOD)])
    monkeypatch.setattr(conv, "another_call_fits", lambda *_, **__: False)
    with caplog.at_level(logging.INFO, logger="api.services.definition_conversation"):
        conv.converse("what does the 20 ema show", user_id="u1", view=empty_view(0),
                      chart={"sym": "MSFT", "tf": "D"}, admin=True)
    assert len(client.calls) == 2, [c["tools"][0]["name"] for c in client.calls]
    assert any("schema fields:" in r.getMessage() and r.levelno == logging.INFO for r in caplog.records)


def test_R_schema_fields_are_paths_only():
    got = dc.schema_fields("(envelope): Additional properties are not allowed ('bogus' was unexpected); "
                           "ops/0/node: 'x' is not valid")
    assert got == "(envelope), ops/0/node", got


# ── 2. key rule skips init guards ────────────────────────────────────────────────────────────────────────────────
PINE_INIT = ('//@version=6\nindicator("Breakout Run", overlay=true)\nvar float ext = na\n'
             'if na(ext)\n    ext := high\next := math.max(ext, high)\nbrk = ta.crossover(close, ext[1])\n'
             'if brk\n    label.new(bar_index, high, str.format_time(time, "yyyy-MM-dd"))\n')


def test_K_an_init_guard_is_never_the_rule():
    rule = sc.key_rule(PINE_INIT)
    assert "na(ext)" not in rule, rule
    assert rule == "The rule: it acts when crossover(close, ext[1]).", rule


PINE_INIT_ONLY = ('//@version=6\nindicator("Run", overlay=true)\nvar float ext = na\n'
                  'if na(ext)\n    ext := high\nif close > ext\n    ext := close\nplot(ext, "Ext")\n')


def test_K_an_init_guard_is_skipped_when_no_block_draws():
    rule = sc.key_rule(PINE_INIT_ONLY)
    assert rule == "The rule: it acts when close > ext.", rule


PINE_PREFER = ('//@version=6\nindicator("Count", overlay=true)\nvar int n = 0\nbrk = close > open\n'
               'if volume > 0\n    n := n + 1\nif brk\n    label.new(bar_index, high, "x")\n')


def test_K_an_if_whose_block_draws_is_preferred():
    rule = sc.key_rule(PINE_PREFER)
    assert rule == "The rule: it acts when close > open.", rule


def test_K_CONTROL_a_plotshape_rule_still_wins():
    src = 'indicator("G")\nup = close > open\nplotshape(up, "Up", shape.triangleup)\n'
    assert sc.key_rule(src) == "The rule: it acts when close > open.", sc.key_rule(src)


# ── 3. silent stand-in for per-event text labels ─────────────────────────────────────────────────────────────────
ASK = "plot the 20 and 50 ema and put a label with the date at every cross"


def test_L_the_ask_is_read_for_per_event_date_labels():
    assert dc.asks_per_event_text_labels(ASK)
    assert dc.asks_per_event_text_labels("dated labels at each golden cross")
    assert not dc.asks_per_event_text_labels("add arrows when rsi crosses 50")
    assert not dc.asks_per_event_text_labels("show the date of the last cross in a table")


def test_L_a_formula_build_for_it_is_a_stand_in_and_says_so():
    built = {"ok": True, "turn": "patch", "disposition": "change", "reply": "Added arrows and a table."}
    assert dc.silent_label_stand_in(built, ASK)
    said = dc.with_label_stand_in_said(built)["reply"]
    assert dc.STAND_IN_LABELS_SENTENCE in said and said.startswith("Added arrows")


def _stand_in_turn(conv, provider):
    client = provider([emits(env(0, [], disposition="answer", reply="Added arrows at each cross.")),
                       timed_out(httpx.ReadTimeout("read"))])
    return client


def test_L_the_stand_in_hands_off_to_the_script_lane(conv, clean_env, provider, lane, monkeypatch):
    monkeypatch.setattr(conv, "silent_label_stand_in", lambda result, words: result.get("ok") is True)
    # the scripted formula turn is an `answer` standing in for a build (the stand-in detector is forced above); since
    # d7df78986f (maint1, 9) an answer to a build ask is first asked again as a build, which is not what this rail
    # measures, so that gate is held off here (its own rails: tests/test_door_maint1_build_answer.py)
    monkeypatch.setattr(conv, "build_ask", lambda message: False)
    client = _stand_in_turn(conv, provider)
    # an ask the router sends to the formula lane first (the label words alone route straight to a script)
    conv.converse("show the RSI value in a hover tooltip on each bar", user_id="u1", view=empty_view(0), chart={"sym": "MSFT", "tf": "D"}, admin=True,
                  accepts=["note.by", "offer", "script", "js"])
    names = [c["tools"][0]["name"] for c in client.calls]
    assert names == [dc.TOOL_NAME, sjs.TOOL_NAME], names
