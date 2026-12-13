"""⭐⭐ (2026-12-13, Create Indicator failure study) THE SELF-CHECK FAILS EMPTY WORK, AND THE REPLY SAYS ONLY WHAT IS DRAWN.

Fix 1: a JavaScript build that painted an EMPTY pane passed the self-check (`door_self_verify`), and an earnings-reset state
machine whose state sat on one value across every bar passed too. Each case below is a finding now, so the turn's one
repair (`script_js_conversation`, `verify_repaired`) runs. Each rail has a quiet twin: a build that draws is never called
empty.

Fix 3: the reply's own hygiene (`reply_hygiene`): the contrast check's words never reach a member, a drawn thing the reply
names must be in the build's declaration, a part left out is listed, and a bulleted list is never cut mid-way."""
from __future__ import annotations

import datetime as dt
import math

import pytest

from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl

N = 260


def _bars(n=N):
    out = []
    d0 = dt.date(2025, 1, 2)
    for i in range(n):
        c = 100 + 10 * math.sin(i / 9.0) + i * 0.05
        d = d0 + dt.timedelta(days=i)
        out.append({"t": d.year * 10000 + d.month * 100 + d.day, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1e6})
    return out


BARS = _bars()
NO = dsv.Intent()
EVENTS = dsv.Intent(events=True)
STATES = dsv.Intent(states=True)
CHART = {"sym": "AAPL", "tf": "D"}


def codes(found):
    return [f.code for f in found]


# ------------------------------------------------------------------------------------------- fix 1: the checks alone

def test_an_empty_pane_is_a_finding_whatever_its_outputs_are():
    meta = {"pane": "own", "outputs": {"up": {"type": "arrow"}, "c": {"type": "candles"}, "g": {"type": "hline"}}}
    found = dsv.check_pane_empty(meta, {"up": [None] * N, "c": [None] * N}, {"count": 0})
    assert codes(found) == ["pane-empty"]
    assert dsv.member_safe(dsv.member_sentence(found[0]))


def test_a_pane_that_shows_anything_is_not_empty():
    meta = {"pane": "own", "outputs": {"up": {"type": "arrow"}, "a": {"type": "line"}}}
    assert dsv.check_pane_empty(meta, {"up": [None] * N, "a": [1.0] + [None] * (N - 1)}, {"count": 0}) == []
    assert dsv.check_pane_empty(meta, {"up": [0.0] * (N - 1) + [2.0], "a": [None] * N}, {"count": 0}) == []
    # a drawing left on the chart shows the build
    assert dsv.check_pane_empty(meta, {"up": [None] * N, "a": [None] * N}, {"count": 3}) == []
    # a run that said nothing about drawings: nothing known, nothing said
    assert dsv.check_pane_empty(meta, {"up": [None] * N, "a": [None] * N}, None) == []


def test_a_js_program_whose_drawing_calls_leave_nothing_is_a_finding():
    src = "indicator({ compute(bar) { if (bar.close < 0) bar.label({ id: 'x' }); return {} } })"
    assert dsv.js_drawing_families(src) == ["label"]
    assert codes(dsv.check_js_drawings(src, {"count": 0})) == ["drawings-none"]
    assert dsv.check_js_drawings(src, {"count": 1}) == []
    assert dsv.check_js_drawings("// bar.label(\nindicator({})", {"count": 0}) == []


def test_a_state_step_that_never_changes_under_a_state_ask_is_flat():
    meta = {"pane": "own", "outputs": {"s": {"type": "step", "label": "Earnings state"}}}
    assert codes(dsv.check_plots(meta, {"s": [0.0] * N}, STATES)) == ["plots-flat"]
    assert dsv.check_plots(meta, {"s": [0.0] * N}, NO) == []                    # no state asked: a step's own business
    assert dsv.check_plots(meta, {"s": [float(i // 50) for i in range(N)]}, STATES) == []


def test_a_held_price_step_is_still_excused():
    meta = {"pane": "price", "outputs": {"s": {"type": "step", "label": "Stop"}}}
    assert dsv.run_checks(meta, {"s": [101.0] * N}, BARS, EVENTS) == []


def test_an_arrow_that_never_fires_is_a_silent_signal():
    meta = {"pane": "price", "outputs": {"a": {"type": "arrow", "label": "Reset"}}}
    assert codes(dsv.check_events(meta, {"a": [0.0] * N}, NO)) == ["never-fires"]
    assert dsv.check_events(meta, {"a": [1.0] * N}, NO) == []                    # an arrow's size on every bar is fine


def test_a_yes_no_line_at_zero_on_every_bar_under_a_signal_ask_never_fired():
    meta = {"pane": "own", "outputs": {"r": {"type": "line", "label": "Reset"}}}
    found = dsv.run_checks(meta, {"r": [0.0] * N}, BARS, EVENTS)
    assert codes(found) == ["never-fires"]                                         # once, not also "the same value"
    assert dsv.run_checks(meta, {"r": [float(i % 40 == 0) for i in range(N)]}, BARS, EVENTS) == []
    zero = {"pane": "own", "outputs": {"z": {"type": "line", "label": "Zero line"}}}
    assert dsv.check_events(zero, {"z": [0.0] * N}, EVENTS) == []                  # a guide named for its value


def test_the_new_silences_are_confirmed_on_the_longer_history_and_said_of_held_sessions():
    assert "pane-empty" in dsv.SILENCE_CODES and "pane-empty" in dsv.MEMBER_FACTS
    f = dsv.Finding("pane-empty", "a", "nothing it declares shows a value on any bar")
    assert dsv.confirmed([f], None) == []                                         # unconfirmed: dropped, as every silence


# --------------------------------------------------------------------------------------------- fix 1: the real run

quickjs = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")

EMPTY_ARROWS = """indicator({ name: 'Empty', pane: 'own', inputs: {},
  outputs: { up: { type: 'arrow', label: 'Up' } },
  compute(bar) { return { up: null } } })"""
EMPTY_CANDLES = """indicator({ name: 'Empty', pane: 'own', inputs: {},
  outputs: { c: { type: 'candles', label: 'Ratio' } },
  compute(bar) { return { c: null } } })"""
LABEL_NEVER = """indicator({ name: 'Volume labels', pane: 'price', inputs: {},
  outputs: { v: { type: 'value', label: 'Volume' } },
  compute(bar) { if (bar.close < 0) bar.label('v' + bar.index, bar.index, bar.high, 'x'); return { v: bar.volume } } })"""
STATE_STUCK = """indicator({ name: 'Earnings reset', pane: 'own', inputs: {},
  outputs: { s: { type: 'step', label: 'State' } },
  compute(bar) { const s = bar.state; if (s.n === undefined) s.n = 0; if (bar.close < 0) s.n = 1; return { s: s.n } } })"""
DRAWS = """indicator({ name: 'Draws', pane: 'own', inputs: {},
  outputs: { a: { type: 'line', label: 'A' } },
  compute(bar) { if (bar.isLast) bar.label('l', bar.index, bar.high, 'hi'); return { a: bar.close - bar.open + bar.index } } })"""


@quickjs
def test_THE_RUN_an_empty_pane_fails_the_check():
    v = dsv.verify_js(EMPTY_CANDLES, "ratio candles of AAPL", CHART, bars=BARS)
    assert v.ran and not v.ok and codes(v.findings) == ["pane-empty"]
    assert dsv.repair_note(v.facts, v.findings).startswith("[js:verify]")
    # arrows that never point are said as the silent signal they are, not twice
    v = dsv.verify_js(EMPTY_ARROWS, "arrows when the trend turns", CHART, bars=BARS)
    assert v.ran and codes(v.findings) == ["never-fires"]


@quickjs
def test_THE_RUN_labels_that_are_never_drawn_fail_the_check():
    v = dsv.verify_js(LABEL_NEVER, "volume labels on each bar", CHART, bars=BARS)
    assert v.ran and "drawings-none" in codes(v.findings)


@quickjs
def test_THE_RUN_a_state_machine_that_never_leaves_its_first_state_fails_the_check():
    v = dsv.verify_js(STATE_STUCK, "a state machine that resets at each earnings and switches to stage 2", CHART, bars=BARS)
    assert v.ran and "plots-flat" in codes(v.findings)


@quickjs
def test_THE_RUN_a_build_that_draws_passes():
    v = dsv.verify_js(DRAWS, "close minus open", CHART, bars=BARS)
    assert v.ok, v.findings
