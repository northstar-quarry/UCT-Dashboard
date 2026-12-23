"""A FOLLOW-UP THAT EDITS A LINE THE BUILD LEFT OFF SHOWS THAT LINE (2026-12-23, `door_edit_shows_output`).

A first build left its middle line off behind a switch of its own; the member's follow-up changed that line; the edit
shipped with the switch still off, so nothing new was drawn. The switch now starts on when the run proves nothing else
the program draws moves, and the reply says so; a member who asks for it hidden keeps it hidden and is told it is off.
Our own fixtures; the probe bars only (no network, no model call)."""
from __future__ import annotations

import inspect

import pytest

from api.services import definition_conversation as dconv
from api.services import door_edit_shows_output as m
from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl

pytestmark = pytest.mark.skipif(not ssl.available(), reason="quickjs is not installed here: these run on CI")

_HEAD = """indicator({
  name: 'Band test',
  pane: 'price',
  inputs: {
    len: { type: 'int', default: 10, min: 2, max: 200, label: 'Average length' },
    showMid: { type: 'bool', default: false, label: 'Show centre' },
    showDots: { type: 'bool', default: false, label: 'Show dots' },
  },
  outputs: {
    top: { type: 'line', label: 'Top band', color: '#3b82f6' },
    mid: { type: 'line', label: 'Centre average', color: '#f59e0b'MIDGATE },
    bot: { type: 'line', label: 'Bottom band', color: '#3b82f6' },
    dot: { type: 'marker', label: 'Cross dot', color: '#ef4444', showWhen: 'showDots' },
  },
  compute(bar) {
    const i = bar.input
    const e = bar.ta.ema('close', i.len)
    const c = MIDCALC
    const a = bar.ta.atr(10)
    if (e === null || a === null) return { top: null, mid: null, bot: null, dot: null }
    return { top: e + WIDTH * a, mid: i.showMid ? c : null, bot: e - WIDTH * a, dot: bar.close > e + a ? 1 : 0 }
  },
})
"""


def prog(midcalc="bar.ta.ema('close', i.len)", width="2", gate=", showWhen: 'showMid'"):
    return _HEAD.replace("MIDCALC", midcalc).replace("WIDTH", width).replace("MIDGATE", gate)


PRIOR = prog()
EDIT = prog(midcalc="bar.ta.wma('close', 14)")
REPLY = ("The centre line is now a 14-bar weighted average. The bands are unchanged. It is still off by default, so "
         "switch on 'Show centre' in the settings to see it. Want it shown by default?")


def test_the_edited_line_starts_on_and_nothing_else_moves():
    got = m.plan(PRIOR, EDIT, "make the centre line a 14 WMA")
    assert got["why"] == "shown" and [h["switch"] for h in got["hits"]] == ["showMid"]
    assert got["hits"][0]["outputs"] == [("mid", "Centre average", "line")]
    assert "showMid: { type: 'bool', default: true," in got["source"]
    assert "showDots: { type: 'bool', default: false," in got["source"]          # the other switch stays off
    assert got["source"].replace("default: true", "default: false", 1) == EDIT    # one word of the program moved


def test_the_reply_stops_saying_it_is_off_and_says_it_now_starts_on():
    src, said, why = m.applied(PRIOR, EDIT, "make the centre line a 14 WMA", REPLY, sjs.REPLY_MAX_CHARS)
    assert why == "shown" and src != EDIT
    assert "still off" not in said and "Want it shown by default?" not in said
    assert said.startswith("The centre line is now a 14-bar weighted average. The bands are unchanged.")
    assert "'Show centre' now starts on, so the Centre average line is drawn; turn it off in the settings" in said


def test_a_line_switched_in_compute_only_is_found_too():
    prior, edit = prog(gate=""), prog(midcalc="bar.ta.wma('close', 14)", gate="")
    got = m.plan(prior, edit, "use a 14 WMA for the centre")
    assert got["why"] == "shown" and "showMid: { type: 'bool', default: true," in got["source"]


def test_CONTROL_an_edit_of_another_part_leaves_the_switch_alone():
    assert m.plan(PRIOR, prog(width="3"), "make the bands 3 ATR wide") is None


def test_CONTROL_a_line_that_was_shown_before_is_not_switched_back_on():
    shown = PRIOR.replace("showMid: { type: 'bool', default: false", "showMid: { type: 'bool', default: true")
    assert m.plan(shown, EDIT, "make the centre line a 14 WMA") is None          # this turn turned it off: its call
    # the switch was there and off, but the line did not wait on it: this turn put it behind the switch
    ungated = prog(gate="").replace("mid: i.showMid ? c : null", "mid: c")
    assert m.plan(ungated, EDIT, "make the centre line a 14 WMA") is None


@pytest.mark.parametrize("ask", ["make the centre line a 14 WMA but keep it hidden",
                                 "change the centre to a 14 WMA, leave it off", "14 WMA centre, don't show it yet"])
def test_CONTROL_a_member_who_asks_for_it_hidden_keeps_it_hidden(ask):
    src, said, why = m.applied(PRIOR, EDIT, ask, REPLY, sjs.REPLY_MAX_CHARS)
    assert why == "asked_off" and src == EDIT and said == REPLY                 # the reply already says it is off


def test_a_reply_that_reads_as_shown_is_told_the_line_is_off():
    plain = "The centre line is now a 14-bar weighted average. Want a fill between the bands?"
    src, said, why = m.applied(PRIOR, EDIT, "centre as a 14 WMA, keep it hidden", plain, sjs.REPLY_MAX_CHARS)
    assert src == EDIT and why == "asked_off"
    assert "The Centre average line is off by default: turn on 'Show centre' in the settings to see it." in said


def test_CONTROL_a_switch_that_also_moves_another_part_is_not_turned_on():
    # the same switch widens the bands too: turning it on would change what the member did not ask about
    edit = EDIT.replace("top: e + 2 * a", "top: e + (i.showMid ? 3 : 2) * a")
    prior = PRIOR.replace("top: e + 2 * a", "top: e + (i.showMid ? 3 : 2) * a")
    got = m.plan(prior, edit, "make the centre line a 14 WMA")
    assert got["why"] == "not_same" and got["source"] is None
    src, said, _ = m.applied(prior, edit, "make the centre line a 14 WMA", REPLY, sjs.REPLY_MAX_CHARS)
    assert src == edit and said == REPLY


def test_CONTROL_a_switch_that_also_brings_on_an_untouched_line_is_left_alone():
    prior, edit = (p.replace("bot: e - 2 * a", "bot: i.showMid ? e - 2 * a : null") for p in (PRIOR, EDIT))
    assert m.plan(prior, edit, "make the centre line a 14 WMA") is None


def test_CONTROL_a_line_added_this_turn_behind_the_switch_is_left_alone():
    # a second centre line, off like the first: the member's own switch, not this turn's line to show
    edit = PRIOR.replace("    bot: { type: 'line'", "    mid2: { type: 'line', label: 'Second centre', color: '#f59e0b' },\n"
                         "    bot: { type: 'line'").replace("mid: i.showMid ? c : null,",
                                                           "mid: i.showMid ? c : null, mid2: i.showMid ? c * 1.01 : null,")
    assert "mid2: i.showMid" in edit
    assert m.plan(PRIOR, edit, "add a second centre line 1% higher") is None
    # ...and when the new line is the only thing the switch brings on
    ungated = prog(gate="").replace("mid: i.showMid ? c : null", "mid: c")
    alone = ungated.replace("    bot: { type: 'line'", "    mid2: { type: 'line', label: 'Second centre', color: '#f59e0b' },\n"
                            "    bot: { type: 'line'").replace("mid: c,", "mid: c, mid2: i.showMid ? c * 1.01 : null,")
    assert "mid2: i.showMid" in alone
    assert m.plan(ungated, alone, "add a second centre line 1% higher") is None


def test_CONTROL_a_first_build_or_an_unchanged_program_is_left_alone():
    assert m.plan(None, EDIT, "x") is None and m.plan(EDIT, EDIT, "x") is None


def test_CONTROL_the_switch_off_leaves_all_as_written(monkeypatch):
    monkeypatch.setenv(m.ENV, "off")
    assert m.applied(PRIOR, EDIT, "make the centre line a 14 WMA", REPLY, 1200) == (EDIT, REPLY, None)


def test_the_turn_calls_it_and_its_route_is_a_stored_step():
    code = inspect.getsource(sjs)
    assert "door_edit_shows_output.applied(prior.get(\"source\"), source, message, reply," in code
    assert m.ROUTE in dconv.JS_STEP_FLAGS
    assert dconv.routes_of({"js": {m.ROUTE: "shown"}}) == "js:edited_output_shown"


# ── wired: the JS lane's answer (`script_js_conversation.js_turn`) ─────────────────────────────────────────────────
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, ask, lane, writes_js  # noqa: E402,F401
from tests.test_p2_truth_server import conv, model  # noqa: E402,F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: E402,F401 -- fixture by name


def _edit(conv, model):
    model([writes_js(EDIT, name="Band test", reply=REPLY)])
    return ask(conv, "make the centre line a 14 WMA", accepts=ACCEPTS_JS,
               script={"lane": "js", "source": PRIOR, "name": "Band test"})


def test_THE_WIRE_the_member_gets_the_line_shown_and_told_so(conv, clean_env, model, lane):
    r = _edit(conv, model)
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "showMid: { type: 'bool', default: true," in r["script"]["source"]
    assert "'Show centre' now starts on" in r["reply"] and "still off" not in r["reply"]
    assert "js:edited_output_shown" in (r.get("usage") or {}).get("routes", "")


def test_THE_WIRE_switch_off_ships_as_written(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setenv(m.ENV, "off")
    r = _edit(conv, model)
    assert r["ok"] is True and "showMid: { type: 'bool', default: false," in r["script"]["source"]
    assert "edited_output" not in ((r.get("usage") or {}).get("routes") or "")
