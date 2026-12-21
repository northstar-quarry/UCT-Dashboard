"""(2026-12-21, rig set N) A BUILD THAT DRAWS ONLY WHAT THE MEMBER TYPES INTO ITS SETTINGS IS TOLD APART FROM ONE WHOSE
DRAWINGS NEVER APPEAR, AND ONLY THE SECOND IS REPAIRED WHENEVER A CALL FITS.

capability-N145 (find bases, draw the shape, mark the pivot) drew nothing on 1,500 daily bars and shipped with that as a
note; capability-N044 (a trade planner whose eight slots start empty) rightly draws nothing on its defaults. Both end the
check with `drawings-none`. `door_selfcheck_slots.member_filled` reads the program's settings: one that starts empty (a
ticker of '', a member's own figure of 0) means the drawing may wait on the member, and no repair is forced."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dconv
from api.services import door_self_verify as dsv
from api.services import door_selfcheck_slots as slots
from tests.test_door_events_parts import _said_to_model, _turn, model  # noqa: F401 -- fixture by name

#: the N044 shape: settings built in a loop, every slot empty until the member fills it
PLANNER = """const N = 3, inp = {}
for (let i = 1; i <= N; i++) {
  inp['t' + i] = { type: 'symbol', default: '', label: 'Trade ' + i + ' ticker' }
  inp['e' + i] = { type: 'float', default: 0, min: 0, label: 'Trade ' + i + ' entry' }
  inp['x' + i] = { type: 'float', default: 0, min: 0, label: 'Trade ' + i + ' stop' }
}
inp.ext = { type: 'int', default: 20, min: 0, max: 500, label: 'Bars drawn ahead' }
indicator({ name: 'Trade planner', pane: 'price', inputs: inp, outputs: { v: { type: 'value', label: 'Close' } },
  compute(bar) {
    for (let i = 1; i <= N; i++) {
      const t = bar.input['t' + i], e = bar.input['e' + i], s = bar.input['x' + i]
      if (!t || !(e > 0 && s > 0)) continue
      if (bar.isLast) bar.line('entry' + i, bar.index - 20, e, bar.index + bar.input.ext, e, { color: '#fdd835' })
    }
    return { v: bar.close }
  } })"""
#: the N145 shape: a detector with ordinary settings whose drawings depend on the bars alone
DETECTOR = """indicator({ name: 'Bases', pane: 'price',
  inputs: { swing: { type: 'int', default: 5, min: 1, label: 'Swing length' },
            depth: { type: 'float', default: 15, min: 1, label: 'Max base depth (%)' },
            shift: { type: 'int', default: 0, min: 0, label: 'Label offset (bars)' },
            bench: { type: 'symbol', default: 'SPY', label: 'Benchmark' },
            col: { type: 'color', default: '#7e57c2', label: 'Base colour' } },
  outputs: { v: { type: 'value', label: 'Base depth' } },
  compute(bar) {
    const hi = bar.ta.highest('high', bar.input.swing * 5)
    if (hi !== null && bar.close > hi * 10) bar.box('base', bar.index - 25, hi, bar.index, bar.low, { border: bar.input.col })
    return { v: null }
  } })"""
FIXED = DETECTOR.replace("bar.close > hi * 10", "bar.close >= hi * 0.9")
REPLY = "Draws a box over each base and marks its pivot."


def test_THE_CASE_a_planner_whose_slots_start_empty_is_member_filled():
    assert slots.member_filled(PLANNER)
    assert slots.empty_settings(PLANNER)[:3] == ["Trade ", "Trade ", "Trade "]


def test_CONTROL_a_detector_with_ordinary_settings_is_not():
    assert slots.empty_settings(DETECTOR) == [] and not slots.member_filled(DETECTOR)


@pytest.mark.parametrize("setting, empty", [
    ("{ type: 'symbol', default: '', label: 'Ticker' }", True),
    ("{ type: 'symbol', label: 'Ticker' }", True),                        # no default at all
    ('{ type: "text", default: "", label: "Note" }', True),
    ("{ type: 'date', default: null, label: 'Bought on' }", True),
    ("{ type: 'float', default: 0, min: 0, label: 'Entry price' }", True),
    ("{ type: 'int', default: 0, label: 'Shares' }", True),
    ("{ type: 'float', default: 0.0, label: 'Stop' }", True),
    ("{ type: 'symbol', default: 'QQQ', label: 'Benchmark' }", False),
    ("{ type: 'float', default: 187.5, label: 'Entry price' }", False),   # a figure already given
    ("{ type: 'int', default: 0, min: 0, label: 'Offset (bars)' }", False),   # a zero that is a choice
    ("{ type: 'float', default: 0, label: 'Minimum volume' }", False),
    ("{ type: 'bool', default: false, label: 'Show stop' }", False),
    ("{ type: 'color', default: '#ef5350', label: 'Stop colour' }", False),
    ("{ type: 'choice', options: ['Long', 'Short'], default: 'Long', label: 'Trade side' }", False),
])
def test_which_settings_start_empty(setting, empty):
    source = "indicator({ inputs: { a: " + setting + " }, outputs: {}, compute(bar) { return {} } })"
    assert slots.member_filled(source) is empty


def test_a_setting_in_a_comment_or_no_program_at_all_is_not_read():
    assert not slots.member_filled(DETECTOR + "\n// was: t: { type: 'symbol', default: '', label: 'Ticker' }")
    for odd in (None, 7, "", "var x = 1"):
        assert slots.empty_settings(odd) == []


def test_the_finding_is_the_detectors_only():
    none = dsv.Finding("drawings-none", "", "its boxes draw nothing on any of these bars")
    assert slots.draws_nothing([none], DETECTOR)
    assert not slots.draws_nothing([none], PLANNER)                      # the guard
    held = dsv.Finding("drawings-none", "", "its boxes draw nothing", sessions=12)
    assert not slots.draws_nothing([held], DETECTOR)                     # looked for in a few held sessions only
    for code in ("drawings-lost", "plots-empty", "never-fires", "pane-empty"):
        assert not slots.draws_nothing([dsv.Finding(code, "", "s")], DETECTOR)
    assert not slots.draws_nothing([], DETECTOR) and not slots.draws_nothing(None, DETECTOR)
    assert not slots.draws_nothing([none], None) and not slots.draws_nothing([object(), None], DETECTOR)
    assert "drawings-none" not in dsv.SHOWS_NOTHING_CODES                # the list is not widened: the guard decides


def _answer(source):
    return {"disposition": "script", "name": "Bases", "source": source, "reply": REPLY}


@pytest.fixture
def none_drawn(monkeypatch, model):  # noqa: F811
    """The first build of the turn ends its check with `drawings-none`; any other build is clean. No hint budget."""
    def arm(first):
        def verify(source, *_a, **_k):
            found = [dsv.Finding("drawings-none", "", "its boxes draw nothing on any of these bars")]
            return dsv.Verdict(ran=True, findings=found if source == first else [],
                               facts={"sym": "AAPL", "tf": "D", "bars": 1500})
        monkeypatch.setattr(dsv, "verify_js", verify)
        monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_a, **_k: False)
        monkeypatch.setattr(dconv, "another_call_fits", lambda *_a, **_k: True)
    return arm


def test_THE_TURN_a_detector_that_draws_nothing_is_repaired_past_the_hint_budget(model, none_drawn):  # noqa: F811
    none_drawn(DETECTOR)
    model["answers"] += [_answer(DETECTOR), _answer(FIXED)]
    trace = {}
    out = _turn("find bases and draw a box over each", trace)
    assert out["ok"] and out["script"]["source"] == FIXED and len(model["messages"]) == 2
    assert trace["js"]["verify_repaired"] == ["drawings-none"] and trace["js"]["verify_silence_repair"] is True
    said = _said_to_model(model["messages"][1][-1:])
    assert "[js:verify]" in said and "draw nothing on any of these bars" in said
    assert "draw nothing" not in out["reply"]


def test_CONTROL_THE_TURN_a_planner_with_empty_slots_is_never_forced_and_keeps_its_note(model, none_drawn):  # noqa: F811
    none_drawn(PLANNER)
    model["answers"] += [_answer(PLANNER), _answer(FIXED)]
    trace = {}
    out = _turn("let me type in up to 3 trades and draw each entry", trace)
    assert out["ok"] and out["script"]["source"] == PLANNER and len(model["messages"]) == 1
    assert "verify_silence_repair" not in trace["js"] and "draw nothing on any of these bars" in out["reply"]


def test_CONTROL_THE_TURN_no_repair_when_the_call_does_not_fit(model, none_drawn, monkeypatch):  # noqa: F811
    none_drawn(DETECTOR)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *_a, **_k: False)
    model["answers"] += [_answer(DETECTOR), _answer(FIXED)]
    out = _turn("find bases and draw a box over each", {})
    assert out["ok"] and out["script"]["source"] == DETECTOR and len(model["messages"]) == 1
    assert "draw nothing on any of these bars" in out["reply"]
