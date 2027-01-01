"""A FINISHED BUILD REACHES THE MEMBER, WITH ITS WHOLE REPLY (2027-01-01, a fresh scored run: picture-020, state_machine-030).

* A program that puts its reads' names together in code, every one of them listed, was sent back for "EV-FED-" not being
  listed. The second writing and a slow check then outlasted the turn, and the member got nothing.
* (picture-008, picture-015, edit_followup-021) round arcs were drawn as straight pieces, black lines on a dark chart, and
  two signals shared one stream of messages where each could be armed on its own.
* A rule that no bar of the chart met drew no label, so the sentence saying what the rule is was cut as untrue.
"""
from __future__ import annotations

import time

import pytest

from api.services import definition_conversation as dconv
from api.services import door_build_rules as rules
from api.services import door_self_verify as dsv
from api.services import reply_claims
from api.services import script_js_conversation as sj
from api.services import script_reply

PROGRAM = """indicator({ name: 'EPS', pane: 'price', inputs: {}, data: ['EV-FED-Q0', 'EV-FED-QB1'], symbols: [], timeframes: [],
  outputs: { v: { type: 'value', label: 'EPS' } },
  compute(bar) { const e = ['Q0', 'QB1'].map(k => bar.data(%s)); return { v: e[0] } } })"""


@pytest.mark.parametrize("read", ["'EV-FED-' + k", "'EV-FED-'+k", '"EV-FED-" + k', "`EV-FED-${k}`"])
def test_a_read_whose_name_is_put_together_in_code_is_no_unlisted_read(read):
    assert sj.shape_problem(PROGRAM % read) is None


def test_CONTROL_a_whole_name_that_is_not_listed_still_is():
    assert "EV-FRD-D0" in sj.shape_problem(PROGRAM % "'EV-FRD-D0'")


@pytest.mark.parametrize("left,ceiling", [(9.0, 4.0), (2.0, 1.0), (60.0, 15.0), (None, 15.0)])
def test_a_check_ends_before_its_turn_does(monkeypatch, left, ceiling):
    monkeypatch.setattr(dconv, "turn_seconds_left", lambda: left)
    assert dsv._within_turn(15.0) == ceiling


def test_a_slow_check_leaves_the_turn_time_to_hand_the_build_over(monkeypatch):
    monkeypatch.setattr(dconv, "turn_seconds_left", lambda: dsv.TURN_KEEPS_S + 1.0)
    monkeypatch.setattr(dsv, "_ABANDONED", [])
    monkeypatch.setattr(dsv, "_verify_js", lambda *a, **k: time.sleep(4) or dsv.Verdict(ran=True))
    started = time.monotonic()
    assert dsv.verify_js("slow", "ask", None).skipped == "ceiling"
    assert time.monotonic() - started < 3


RULE = 'A yellow "Climax" label marks the day the close is 25% above its low. That gain must also be the largest since then.'
NONE_DREW = " UCT's check on the daily chart: its labels draw nothing on any of these bars."


def test_the_sentence_that_says_the_rule_stays_when_the_reply_says_nothing_drew():
    assert reply_claims.drawn_claims(RULE + NONE_DREW, frozenset({"label"}), {"label": 0}) == []


def test_CONTROL_a_label_that_is_not_there_and_not_said_is_still_a_claim():
    assert [c["kind"] for c in reply_claims.drawn_claims(RULE, frozenset({"label"}), {"label": 0})] == ["label"]


def test_CONTROL_a_label_the_program_never_draws_is_a_claim_whatever_is_said():
    assert [c["kind"] for c in reply_claims.drawn_claims(RULE + NONE_DREW, frozenset({"line"}), {"label": 0})] == ["label"]


PICTURE = {"media_type": "image/png", "data": "iVBORw0KGgo="}


def _first_text(**kw):
    content = sj._messages(kw.pop("message", "make this"), None, None, **kw)[0]["content"]
    return content if isinstance(content, str) else "".join(b.get("text", "") for b in content)


def test_a_picture_turn_is_told_of_curves_and_fills_and_of_no_program_for_them():
    told = _first_text(picture=PICTURE)
    assert "polyline(" in told and "`curved: true`" in told and "linefill(" in told
    assert sj.TOOLS_EXAMPLE_HEAD not in told


def test_CONTROL_the_same_words_with_no_picture_are_told_of_neither():
    told = _first_text()
    assert "polyline(" not in told and "linefill(" not in told


@pytest.mark.parametrize("ask,opens", [
    ("draw the cup as a smooth curve", True), ("a rounded base under price", True), ("an arc from high to low", True),
    ("plot the yield curve spread", False), ("show my equity curve", False), ("a 20 day average", False)])
def test_the_words_for_a_curve_open_the_curve(ask, opens):
    assert ("polyline" in sj.gated_tools(ask)) is opens


@pytest.mark.parametrize("ask,read", [
    ("add an alert for each signal", True), ("separate alerts please", True), ("alerts for the breakout and the breakdown", True),
    ("alert me when rsi crosses 70", False), ("plot a 20 ema", False)])
def test_an_alert_for_each_signal_is_a_marker_each(monkeypatch, ask, read):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    assert (rules.ALERT_EACH_RULE in rules.js_gated_text(ask)) is read


def test_a_pattern_signals_at_its_breakout_and_black_is_drawn_to_be_seen():
    assert "its signal is the close through its pivot or neckline" in "".join(b["text"] for b in sj.system_blocks("a double bottom"))
    assert "black" in dconv.PICTURE_CLEAN_ROOM and "#9aa0a6" in dconv.PICTURE_CLEAN_ROOM


MARKERS = "outputs: { buy: { type: 'marker', label: 'Buy' }, sell: { type: 'marker', label: 'Sell' } }"
TOLD = "Added a Buy arrow and a Sell arrow on the flips. Buy and Sell are separate alerts: arm either one by its label."
DENIED = "Added a Buy arrow and a Sell arrow on the flips. No alerts were added yet."


def test_the_reply_check_never_takes_away_the_alerts_a_marker_is():
    assert script_reply.denies_its_alerts(TOLD, DENIED, MARKERS)
    assert "marker'` output IS an alert" in script_reply.CHECK_SYSTEM


@pytest.mark.parametrize("draft,checked,code", [
    (TOLD, TOLD, MARKERS), (DENIED, DENIED, MARKERS), (TOLD, DENIED, "outputs: { v: { type: 'line' } }"),
    (TOLD, "Added a Buy arrow and a Sell arrow on the flips.", MARKERS), (None, None, None)])
def test_CONTROL_the_check_is_used_when_it_denies_nothing_true(draft, checked, code):
    assert not script_reply.denies_its_alerts(draft, checked, code)


@pytest.mark.parametrize("answer,said", [(DENIED, ""), (TOLD, TOLD)])      # "" = the draft is said as written
def test_a_checked_reply_that_denies_them_is_not_used(monkeypatch, answer, said):
    monkeypatch.setenv(script_reply.REPLY_CHECK_ENV, "on")
    monkeypatch.setattr(script_reply, "_reply_call", lambda *a, **k: {"reply": answer, "usd": 0.0, "input": 0, "output": 0})
    got = script_reply.checked_reply("arrows and an alert for each", MARKERS, TOLD, "js", last_call_s=1.0, user_id="u",
                                     market_date="2027-01-01", cap_usd=1.0, calls=[], trace={})
    assert got["reply"] == said
