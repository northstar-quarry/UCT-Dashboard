"""2026-12-06 exam failure classes, reproduced with our OWN asks (the sealed set is never read).

A. a lane whose model call ran out its time is not followed by a second full lane attempt in the same turn.
B/H. a follow-up to a script that adds to it ("also ...", "too") or names a drawing part or a style ("show arrows on
     crossovers", "dotted lines") is an EDIT of the script: never the change-or-new question, never a new indicator.
C. the local naming parser ends a name at a joining word in any case ("Rename It To X And Make It Blue") and at "&".
"""
from __future__ import annotations

import httpx
import pytest

from api.services import conversation_preflight as cp
from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import CARRIED, CHART  # noqa: F401
from tests.test_door_sweep_final2_classes_dec3 import provider, timed_out  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, emits, env, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane, writes  # noqa: F401 -- fixtures by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


ACCEPTS_JS = ["note.by", "offer", "script", "js"]
DAILY = {"sym": "MSFT", "tf": "D"}


# ── A ────────────────────────────────────────────────────────────────────────────────────────────────────────────
COMPOSITE = ("shade the background green when the 10 EMA is above the 21 EMA and RSI 14 is above 50 and volume is "
             "above its 50 day average for 3 days in a row")


def test_A_no_pine_attempt_after_the_javascript_call_ran_out_its_time(conv, clean_env, provider, lane):
    client = provider([emits(env(0, [], disposition="unsupported", reply="A formula cannot count a streak of labels.")),
                       timed_out(httpx.ReadTimeout("read")),
                       writes(disposition="unsupported", reply="not reached")])
    r = conv.converse(COMPOSITE, user_id="u1", view=empty_view(0), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    names = [c["tools"][0]["name"] for c in client.calls]
    assert names == [dc.TOOL_NAME, sjs.TOOL_NAME], (names, r.get("gate"))
    assert r["ok"] is False and dc.out_of_time(r)


def test_A_out_of_time_reads_only_the_time_gates():
    assert dc.out_of_time({"ok": False, "gate": "model:transport"})
    assert dc.out_of_time({"ok": False, "gate": dc.TIMEOUT_GATE})
    assert not dc.out_of_time({"ok": False, "gate": sjs.DECLINED_GATE})
    assert not dc.out_of_time({"ok": True, "gate": "model:transport"})


# ── B / H ────────────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("words", ["show arrows on the crossovers", "dotted lines please", "plot green triangles",
                                   "draw labels in blue", "also plot the 200 SMA", "add the 50 day average too",
                                   "show a background highlight as well"])
def test_B_a_part_style_or_addition_after_a_script_is_its_edit(conv, words):
    assert conv.carried_intent(words, CARRIED, CHART) == conv.CARRIED_EDIT


@pytest.mark.parametrize("words", ["hmm", "draw something cool", "show the 14 day RSI", "plot a vwap"])
def test_B_CONTROL_unrecognised_words_still_ask_and_another_indicator_is_new(conv, words):
    assert conv.carried_intent(words, CARRIED, CHART) in (conv.CARRIED_ASK, conv.CARRIED_NEW)


# (H) an ADDITION cue alone makes it an edit: each of these, without its cue, is another indicator (the CONTROL above
# holds "plot a vwap" / "show the 14 day RSI" as NEW or ASK), so only the cue can turn them into an edit
@pytest.mark.parametrize("words", ["also plot a vwap", "plot a vwap too", "plot a vwap as well",
                                   "show the 14 day RSI in the same script"])
def test_H_an_addition_cue_alone_makes_another_indicator_an_edit_of_the_script(conv, words):
    assert conv.carried_intent(words, CARRIED, CHART) == conv.CARRIED_EDIT


# ── C ────────────────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("words,name", [
    ("rename it to Trend Pulse and make it blue", "Trend Pulse"),
    ("Rename it to Trend Pulse And make it blue", "Trend Pulse"),
    ("Rename It To Trend Pulse And Make It Blue", "Trend Pulse"),
    ("call it Trend Pulse & make it blue", "Trend Pulse"),
    ("rename it to My On Balance Volume", "My On Balance Volume"),
    ("call it Buy And Hold", "Buy And Hold"),
    ("call it R&D Line", "R&D Line")])
def test_C_the_name_ends_at_the_next_instruction(words, name):
    names, rest = cp.naming_split(words)
    assert names == [name]
    assert not rest.startswith("&")


# ── D ────────────────────────────────────────────────────────────────────────────────────────────────────────────
LABELS_JS = "indicator({ name: 'Swing Labels', compute(bar) { bar.label('s' + bar.index, bar.time, bar.high, 'H') } })"


@pytest.mark.parametrize("reply,said", [
    ("Labels each swing high. Only the last 50 labels are kept on the chart.", "Labels each swing high."),
    ("Marks crosses with arrows. There is a 100-label limit.", "Marks crosses with arrows."),
    ("Draws a box per gap. Boxes are limited to 40 at a time.", "Draws a box per gap.")])
def test_D_a_drawing_cap_the_lane_does_not_have_is_not_said(reply, said):
    assert sjs.without_false_drawing_limit(reply, LABELS_JS) == said


@pytest.mark.parametrize("reply,source", [
    ("Labels each swing. Drawings are capped at 500 at a time.", LABELS_JS),          # the lane's own cap
    ("Labels each swing. Only the last 20 labels are kept.", LABELS_JS + " const KEEP = 20"),  # in the program
    ("Plots the 20 EMA and the 50 line.", LABELS_JS)])                                 # no cap claimed
def test_D_CONTROL_a_true_cap_and_a_plain_reply_stand(reply, source):
    assert sjs.without_false_drawing_limit(reply, source) == reply
