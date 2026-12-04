"""⭐⭐ (2026-12-04 re-measure, round 6 lane A) T077 STILL BLOCKED, AND REPLIES THAT SAID NOTHING.

1. (T077) Volume coloured green on a higher close, red on a lower one and blue on a pocket pivot: every comparison lived
   in `set_color_states`, and the assumption ("measured against the previous close") named NO output, so the prior-value
   gate read only the labelled lines and blocked a right build. The whole change's colour states are read now
   (`_colour_trees`), and an assumption's sentence is SOFT: on the last attempt the build ships with it cut. A label that
   names an earlier value ("Prev Day High") stays hard.
2. (T042 / T149) Two builds shipped with no reply at all. A missing reply is written by the door from the build's own
   facts (its name, its visible lines, what it marks); an EMPTY one is sent back while a call is left, and written by the
   door on the last attempt (`mend_empty_reply`).

Texts are paraphrased. No paid calls: every model call is a scripted stub.
"""
from __future__ import annotations

import json

import pytest

from api.services import definition_conversation as dc
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    call, conv, emits, empty_view, env, model, num, op,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CLOSE, OPEN, HIGH, LOW, VOLUME = ({"type": "series", "name": n} for n in ("close", "open", "high", "low", "volume"))
DAILY = {"sym": "NVDA", "tf": "D"}
ASKED = "colour the volume bars up and down and mark the big days"


def back(x, k=1):
    return {"type": "offset", "value": k, "args": [x]}


def coloured_volume(up, down, assumption="Up and down days are measured against the previous close.", reply="ok"):
    e = env(0, [
        {"op": "create", "name": "Volume up down", "placement": "pane", "primary": "vol",
         "outputs": [{"key": "vol", "label": "Volume", "tree": VOLUME},
                     {"key": "big", "label": "Big day", "hidden": True,
                      "tree": op(">", VOLUME, num(5000000))}]},          # (today's bar only: the colours decide)
        {"op": "set_style", "output": "vol", "style": "histogram"},
        {"op": "set_color_states", "output": "vol",
         "states": [{"color": "#2962FF", "when": {"type": "series", "name": "big"}},
                    {"color": "#089981", "when": up}, {"color": "#F23645", "when": down}],
         "otherwise": "#787B86"},
    ], assumptions=[{"text": assumption}])                       # (T077: the assumption names no output)
    if reply is not None:
        e["reply"] = "Volume bars are green on up days and red on down days, blue on big days." if reply == "ok" else reply
    return e


# ── 1. T077 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_THE_FINDING_a_previous_close_in_the_colour_states_answers_an_assumption_that_names_no_output():
    dc.check_prior_reads(coloured_volume(op(">", CLOSE, back(CLOSE)), op("<", CLOSE, back(CLOSE))), ASKED, DAILY)


def test_at_the_door_the_t077_shape_ships_in_one_call(conv, clean_env, model):
    client = model([emits(coloured_volume(op(">", CLOSE, back(CLOSE)), op("<", CLOSE, back(CLOSE))))])
    r = conv.converse(ASKED, user_id="u1", view=empty_view(0), chart=DAILY)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))


def test_CONTROL_a_previous_close_assumption_over_a_change_that_reads_only_today_is_still_sent_back():
    with pytest.raises(dc._Refused) as got:
        dc.check_prior_reads(coloured_volume(op(">", CLOSE, OPEN), op("<", CLOSE, OPEN)), ASKED, DAILY)
    assert got.value.gate == "envelope:prior-as-current" and got.value.soft == {
        "cut": ["Up and down days are measured against the previous close."]}


def test_on_the_last_attempt_the_build_ships_with_the_assumption_sentence_cut(conv, clean_env, model):
    wrong = coloured_volume(op(">", CLOSE, OPEN), op("<", CLOSE, OPEN))
    client = model([emits(wrong), emits(wrong)])
    r = conv.converse(ASKED, user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 2 and r["ok"] is True and r["envelope"]["ops"], (r.get("gate"), r.get("reason"))
    assert "envelope:prior-as-current" in (r.get("softened") or [])
    assert "previous close" not in json.dumps(r["envelope"].get("assumptions") or [])


def test_CONTROL_a_label_that_names_an_earlier_value_stays_hard_on_the_last_attempt(conv, clean_env, model):
    """(T117) "Prev Day High" drawn from today's high: the name on the chart is the claim, so nothing ships."""
    lie = env(0, [{"op": "create", "name": "Prior day", "placement": "price",
                   "outputs": [{"key": "pdh", "label": "Prev Day High", "tree": HIGH}]}], reply="The prior day's high.")
    model([emits(lie), emits(lie)])
    r = conv.converse("plot the prior day's high", user_id="u1", view=empty_view(0), chart=DAILY)
    assert r["ok"] is False and r["gate"] == "envelope:prior-as-current"


def test_the_gate_is_a_soft_one_for_its_sentence_only():
    assert "envelope:prior-as-current" in dc.SOFT_GATES


# ── 2. a reply that says nothing (T042 / T149) ────────────────────────────────────────────────────────────────────

def marked(reply):
    e = env(0, [
        {"op": "create", "name": "Gap up reclaim", "placement": "price", "primary": "go",
         "outputs": [{"key": "go", "label": "Closed above the gap high", "tree": op(">", CLOSE, back(HIGH))}]},
        {"op": "set_marker", "output": "go", "shape": "arrowUp", "position": "belowBar"},
    ])
    if reply is not None:
        e["reply"] = reply
    return e


def test_THE_FINDING_a_missing_reply_is_written_by_the_door_from_the_builds_own_facts(conv, clean_env, model):
    client = model([emits(marked(None))])
    r = conv.converse("mark gap ups that reclaim the gap high", user_id="u1", view=empty_view(0), chart=DAILY)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))
    reply = r["envelope"]["reply"]
    assert "Gap up reclaim" in reply and "Closed above the gap high" in reply, reply
    assert dc.MEND_EMPTY_REPLY in (r["usage"].get("mended") or "")


@pytest.mark.parametrize("blank", ["", "   "])
def test_THE_FINDING_an_empty_reply_is_sent_back_while_a_call_is_left(conv, clean_env, model, blank):
    client = model([emits(marked(blank)), emits(marked("Arrows under each bar that closes above the gap high."))])
    r = conv.converse("mark gap ups that reclaim the gap high", user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 2 and r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "`reply` is empty" in json.dumps(client.calls[1]["messages"])
    assert r["envelope"]["reply"].startswith("Arrows under each bar")


def test_on_the_last_attempt_an_empty_reply_is_written_by_the_door(conv, clean_env, model):
    client = model([emits(marked("")), emits(marked(""))])
    r = conv.converse("mark gap ups that reclaim the gap high", user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 2 and r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "Gap up reclaim" in r["envelope"]["reply"] and "Closed above the gap high" in r["envelope"]["reply"]


def test_CONTROL_the_door_writes_only_facts_of_the_build_and_never_over_a_reply():
    said, mended = dc.mend_empty_reply(marked(None))
    assert mended and said["reply"].startswith("Built “Gap up reclaim”")
    assert "It marks the bars where “Closed above the gap high” is true." in said["reply"]
    kept, again = dc.mend_empty_reply(marked("My own words."))
    assert not again and kept["reply"] == "My own words."
    left, not_yet = dc.mend_empty_reply(marked(""), final=False)
    assert not not_yet and left["reply"] == ""                  # (sent back by the gate while a call is left)
