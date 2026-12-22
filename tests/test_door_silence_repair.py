"""(2026-12-21, rig grades: "the self-check found it, and the build shipped unrepaired") AN OUTPUT THAT SHOWS NOTHING IS
REPAIRED BEFORE IT IS SAID.

A marker that never fired, or a line with no value on any bar, on the chart's whole history is a part of the build the
member will not see. The self-check's one repair was gated as a HINT (`definition_conversation.soft_repair_fits`: the turn
so far plus a repair inside 45 s), so after a first call of 40 s the build shipped with the finding as its reply's last
sentence. For `door_self_verify.SHOWS_NOTHING_CODES` the repair is started whenever a repair call fits the turn
(`another_call_fits`); the first build and its note are the fallback. Every other finding keeps the hint budget."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dconv
from api.services import door_self_verify as dsv
from tests.test_door_events_parts import _said_to_model, _turn, model  # noqa: F401 -- fixture by name

ASK = "Plot the 50 day moving average"
FIRST = ("indicator({ name: 'MA', pane: 'price', inputs: {}, outputs: { ma: { type: 'line', label: '50-day average' } }, "
         "compute(bar) { return { ma: bar.ta.sma('close', 50) } } })")
SECOND = FIRST.replace("name: 'MA'", "name: 'MA 50'")
REPLY = "Plots the 50-day simple average of the close."


def _answer(source):
    return {"disposition": "script", "name": "MA", "source": source, "reply": REPLY}


@pytest.fixture
def check(monkeypatch, model):  # noqa: F811
    """The first build has one finding of the code given (looked for in ``sessions`` held sessions); the second is clean."""
    def found_on_first(code, sessions=0):
        def verify(source, *_a, **_k):
            f = [dsv.Finding(code, "ma", "`50-day average` has no value on any bar", sessions=sessions)]
            return dsv.Verdict(ran=True, findings=f if source == FIRST else [],
                               facts={"sym": "AAPL", "tf": "D", "bars": 1500})
        monkeypatch.setattr(dsv, "verify_js", verify)
    return found_on_first


def _room(monkeypatch, hint, call):
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_a, **_k: hint)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *_a, **_k: call)


@pytest.mark.parametrize("code", ["plots-empty", "never-fires"])
def test_THE_CASE_an_output_that_shows_nothing_is_repaired_past_the_hint_budget(model, check, monkeypatch, code):  # noqa: F811
    check(code)
    _room(monkeypatch, hint=False, call=True)
    model["answers"] += [_answer(FIRST), _answer(SECOND)]
    trace = {}
    out = _turn(ASK, trace)
    assert out["ok"] and out["script"]["source"] == SECOND and len(model["messages"]) == 2
    assert trace["js"]["verify_repaired"] == [code] and trace["js"]["verify_silence_repair"] is True
    said = _said_to_model(model["messages"][1][-1:])
    assert "[js:verify]" in said and "has no value on any bar" in said
    assert "has no value on any bar" not in out["reply"]               # the repaired build ships without the note


# (`drawings-none` has its own guard and its own tests: `door_selfcheck_slots`, tests/test_door_selfcheck_slots.py)
@pytest.mark.parametrize("code", ["plots-sparse", "drawings-lost", "plots-flat", "fires-every-bar", "state-stuck"])
def test_CONTROL_any_other_finding_keeps_the_hint_budget(model, check, monkeypatch, code):  # noqa: F811
    check(code)
    _room(monkeypatch, hint=False, call=True)
    model["answers"] += [_answer(FIRST), _answer(SECOND)]
    trace = {}
    out = _turn(ASK, trace)
    assert out["ok"] and out["script"]["source"] == FIRST and len(model["messages"]) == 1
    assert "verify_repaired" not in trace["js"]


def test_CONTROL_a_signal_quiet_in_a_few_held_sessions_is_never_forced(model, check, monkeypatch):  # noqa: F811
    check("never-fires", sessions=17)
    _room(monkeypatch, hint=False, call=True)
    model["answers"] += [_answer(FIRST), _answer(SECOND)]
    out = _turn(ASK, {})
    assert out["ok"] and out["script"]["source"] == FIRST and len(model["messages"]) == 1


def test_CONTROL_no_repair_when_the_call_does_not_fit_the_turn_and_the_note_is_said(model, check, monkeypatch):  # noqa: F811
    check("plots-empty")
    _room(monkeypatch, hint=False, call=False)
    model["answers"] += [_answer(FIRST), _answer(SECOND)]
    trace = {}
    out = _turn(ASK, trace)
    assert out["ok"] and out["script"]["source"] == FIRST and len(model["messages"]) == 1
    assert "verify_silence_repair" not in trace["js"]
    assert "has no value on any bar" in out["reply"]                   # the fallback: the honest note


def test_inside_the_hint_budget_it_is_the_ordinary_repair_and_only_one(model, check, monkeypatch):  # noqa: F811
    check("plots-empty")
    _room(monkeypatch, hint=True, call=True)
    model["answers"] += [_answer(FIRST), _answer(SECOND)]
    trace = {}
    out = _turn(ASK, trace)
    assert out["script"]["source"] == SECOND and len(model["messages"]) == 2
    assert "verify_silence_repair" not in trace["js"]


def test_one_repair_only_a_second_silent_build_ships_with_its_note(model, monkeypatch):  # noqa: F811
    f = [dsv.Finding("plots-empty", "ma", "`50-day average` has no value on any bar")]
    monkeypatch.setattr(dsv, "verify_js", lambda *_a, **_k: dsv.Verdict(ran=True, findings=list(f),
                                                                        facts={"sym": "AAPL", "tf": "D", "bars": 1500}))
    _room(monkeypatch, hint=False, call=True)
    model["answers"] += [_answer(FIRST), _answer(SECOND), _answer(FIRST)]
    out = _turn(ASK, {})
    assert out["ok"] and len(model["messages"]) == 2 and "has no value on any bar" in out["reply"]


def test_the_list_and_its_reader():
    f = lambda code, **kw: dsv.Finding(code, "k", "s", **kw)  # noqa: E731
    assert dsv.shows_nothing([f("never-fires")]) and dsv.shows_nothing([f("plots-sparse"), f("plots-empty")])
    assert not dsv.shows_nothing([f("plots-sparse")]) and not dsv.shows_nothing([]) and not dsv.shows_nothing(None)
    assert not dsv.shows_nothing([f("never-fires", sessions=12)])
    assert not dsv.shows_nothing([object(), None])                     # never raises on what is not a finding
    assert "drawings-none" not in dsv.SHOWS_NOTHING_CODES
    for code in dsv.SHOWS_NOTHING_CODES:
        assert code in dsv.MEMBER_FACTS and code in dsv.SILENCE_CODES   # said plainly, and confirmed on the longer history
