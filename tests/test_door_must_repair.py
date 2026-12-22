"""(2026-12-21, rig P5712 rep 2) A FINDING THAT LEAVES THE BUILD WRONG AT ITS CORE IS REPAIRED WHENEVER THE CALL FITS.

The self-check found `trade-hand-kept` on a backtest that stopped trading after its first exit, and no repair was started:
the self-check's one repair is gated as a HINT (`definition_conversation.soft_repair_fits`: the turn so far plus a repair's
median inside 45 s), the first call had taken 35 s, and the build shipped with the finding as its reply's last sentence.
`door_self_verify.MUST_REPAIR` names such findings; their repair is started whenever a repair call fits the turn
(`another_call_fits`). Every other finding keeps the hint budget."""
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
    """The first build has one finding of the code given; the second is clean."""
    def found_on_first(code):
        def verify(source, *_a, **_k):
            f = [dsv.Finding(code, "ma", "`50-day average` is drawn on 300 of the last 300 bars", detail="Fix it.")]
            return dsv.Verdict(ran=True, findings=f if source == FIRST else [])
        monkeypatch.setattr(dsv, "verify_js", verify)
    return found_on_first


def _room(monkeypatch, hint, call):
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_a, **_k: hint)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *_a, **_k: call)


def test_THE_CASE_a_hand_kept_position_is_repaired_past_the_hint_budget(model, check, monkeypatch):  # noqa: F811
    check("trade-hand-kept")
    _room(monkeypatch, hint=False, call=True)
    model["answers"] += [_answer(FIRST), _answer(SECOND)]
    trace = {}
    out = _turn(ASK, trace)
    assert out["ok"] and out["script"]["source"] == SECOND and len(model["messages"]) == 2
    assert trace["js"]["verify_repaired"] == ["trade-hand-kept"] and trace["js"]["verify_must_repair"] is True
    assert "[js:verify]" in _said_to_model(model["messages"][1][-1:])


def test_CONTROL_any_other_finding_keeps_the_hint_budget(model, check, monkeypatch):  # noqa: F811
    check("plots-sparse")
    _room(monkeypatch, hint=False, call=True)
    model["answers"] += [_answer(FIRST), _answer(SECOND)]
    trace = {}
    out = _turn(ASK, trace)
    assert out["ok"] and out["script"]["source"] == FIRST and len(model["messages"]) == 1
    assert "verify_repaired" not in trace["js"]


def test_CONTROL_no_repair_when_the_call_does_not_fit_the_turn(model, check, monkeypatch):  # noqa: F811
    check("trade-hand-kept")
    _room(monkeypatch, hint=False, call=False)
    model["answers"] += [_answer(FIRST), _answer(SECOND)]
    out = _turn(ASK, {})
    assert out["ok"] and out["script"]["source"] == FIRST and len(model["messages"]) == 1


def test_inside_the_hint_budget_it_is_the_ordinary_repair(model, check, monkeypatch):  # noqa: F811
    check("trade-hand-kept")
    _room(monkeypatch, hint=True, call=True)
    model["answers"] += [_answer(FIRST), _answer(SECOND)]
    trace = {}
    out = _turn(ASK, trace)
    assert out["script"]["source"] == SECOND and "verify_must_repair" not in trace["js"]


def test_the_list_and_its_reader():
    f = lambda code: dsv.Finding(code, "k", "s")  # noqa: E731
    assert dsv.must_repair([f("trade-hand-kept")]) and dsv.must_repair([f("plots-sparse"), f("trade-hand-kept")])
    assert not dsv.must_repair([f("plots-sparse")]) and not dsv.must_repair([]) and not dsv.must_repair(None)
    assert not dsv.must_repair([object(), None])                       # never raises on what is not a finding
    for code in dsv.MUST_REPAIR:
        assert code in dsv.MEMBER_FACTS and code not in dsv.SILENCE_CODES   # said plainly, and never dropped unconfirmed


def test_the_repair_reads_the_exit_from_bar_trade_last():
    assert "bar.trade.last" in dsv.HAND_KEPT_REPAIR and "bar.trade.open" in dsv.HAND_KEPT_REPAIR
    assert "recorded on the bar before" not in dsv.HAND_KEPT_REPAIR
