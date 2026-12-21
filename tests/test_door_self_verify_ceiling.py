"""THE DOOR'S OWN CHECK NEVER HOLDS A TURN (2026-12-11, canary A0 breadth-004, lane L).

A JavaScript build that reads a UCT series was written 22 s into the turn; its check then waited on a read whose source
did not answer, until the 120 s turn ceiling, and the member was told the build ran out of time. Held: a check is
answered within `CHECK_CEILING_S` in every lane, the build then ships unchecked, and checks left behind are capped.
"""
from __future__ import annotations

import contextvars
import threading
import time

import pytest

from api.services import door_self_verify as dsv

LANES = [("_verify_js", lambda: dsv.verify_js("x", "ask", None)),
         ("_verify_formula", lambda: dsv.verify_formula({"ops": []}, "ask", None)),
         ("_verify_pine", lambda: dsv.verify_pine("x", "ask", None))]


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    monkeypatch.setattr(dsv, "CHECK_CEILING_S", 0.2)
    monkeypatch.setattr(dsv, "_ABANDONED", [])


@pytest.mark.parametrize("name,call", LANES)
def test_THE_CASE_a_check_that_waits_is_left_at_the_ceiling(monkeypatch, name, call):
    release = threading.Event()
    monkeypatch.setattr(dsv, name, lambda *a, **k: release.wait(10) and dsv.Verdict(ran=True))
    try:
        started = time.monotonic()
        v = call()
        assert time.monotonic() - started < 3 and v.skipped == "ceiling" and not v.ran
    finally:
        release.set()


@pytest.mark.parametrize("name,call", LANES)
def test_CONTROL_a_check_that_answers_is_its_own_verdict_with_the_turns_context(monkeypatch, name, call):
    var = contextvars.ContextVar("turn", default="none")
    monkeypatch.setattr(dsv, name, lambda *a, **k: dsv.Verdict(ran=True, facts={"turn": var.get()}))
    token = var.set("this turn")
    try:
        v = call()
    finally:
        var.reset(token)
    assert v.ran and v.facts["turn"] == "this turn"


def test_checks_left_behind_are_capped_and_the_cap_clears_when_they_end(monkeypatch):
    release, calls = threading.Event(), []
    monkeypatch.setattr(dsv, "CHECK_CEILING_S", 0.02)
    monkeypatch.setattr(dsv, "_verify_js", lambda *a, **k: calls.append(1) or release.wait(10) and dsv.Verdict(ran=True))
    for i in range(dsv.ABANDONED_MAX + 2):
        assert dsv.verify_js(f"x{i}", "ask", None).skipped == "ceiling"
    assert len(calls) == dsv.ABANDONED_MAX
    release.set()
    for t, _k in list(dsv._ABANDONED):
        t.join(5)
    monkeypatch.setattr(dsv, "CHECK_CEILING_S", 5)
    assert dsv.verify_js("x", "ask", None).ran


def test_a_check_that_breaks_is_a_skip(monkeypatch):
    monkeypatch.setattr(threading, "excepthook", lambda *_: None)
    monkeypatch.setattr(dsv, "_verify_js", lambda *a, **k: 1 / 0)
    assert dsv.verify_js("x", "ask", None).skipped == "error"


def test_THE_SAME_build_asked_again_while_its_check_waits_does_not_wait_again(monkeypatch):
    release, calls = threading.Event(), []
    monkeypatch.setattr(dsv, "_verify_formula", lambda *a, **k: calls.append(1) or release.wait(10) and dsv.Verdict(ran=True))
    try:
        for reply in ("a", "b", "c"):                          # the notes the door adds change the reply, not the ops
            assert dsv.verify_formula({"ops": [1], "reply": reply}, "ask", None).skipped == "ceiling"
        assert len(calls) == 1
        assert dsv.verify_formula({"ops": [2]}, "ask", None).skipped == "ceiling" and len(calls) == 2       # CONTROL
    finally:
        release.set()


@pytest.mark.parametrize("reason,said", [("ceiling", True), ("error", True), ("engine:no-answer", True),
                                         ("declares-reads", False), ("no-chart", False), ("few-bars", False),
                                         ("off", False), ("edit-unsent", False), ("engine:pane", False),
                                         ("no-change", False), ("", False)])
def test_THE_MEMBER_is_told_only_when_a_check_was_meant_to_run_and_did_not_finish(monkeypatch, reason, said):
    from api.services import definition_conversation as dc
    v = dsv.Verdict(skipped=reason)
    assert dsv.line_for(v) == (dsv.SELF_CHECK_UNFINISHED_LINE if said else None)
    monkeypatch.setattr(dsv, "_verify_formula", lambda *a, **k: v)
    assert dc.self_verified_notes({"ops": [1]}, "ask", None, None) == ([dsv.SELF_CHECK_UNFINISHED_LINE] if said else [])


def test_the_time_a_skipped_check_took_is_kept(monkeypatch, caplog):
    release, trace = threading.Event(), {}
    monkeypatch.setattr(dsv, "_verify_js", lambda *a, **k: release.wait(10) and dsv.Verdict(ran=True))
    with caplog.at_level("INFO"):
        dsv.trace_skip(trace, dsv.verify_js("x", "ask", None))
    release.set()
    assert trace["verify_skipped"] == "ceiling" and 150 <= trace["verify_skipped_ms"] < 3000
    assert "reason=ceiling ms=" in caplog.text


@pytest.mark.parametrize("turn,extra", [
    ("patch", {"envelope": {"ops": [{"op": "create", "name": "RSI", "placement": "pane", "outputs": []}]}}),
    ("js", {"script": {"name": "RSI", "source": "outputs: []"}}),
    ("script", {"script": {"name": "RSI", "pine": "//@version=5\nindicator('RSI')\nplot(ta.rsi(close, 14))"}})])
def test_the_sentence_is_the_doors_own_and_the_reply_passes_leave_it(turn, extra):
    from api.services import reply_claims, reply_voice_truth
    line = dsv.SELF_CHECK_UNFINISHED_LINE
    assert reply_claims.DOOR_LINE.match(line)
    reply = f"The RSI(14) in its own pane. {line}"
    out = reply_voice_truth.truthful({"ok": True, "turn": turn, "disposition": "change", "reply": reply, **extra},
                                     "plot the RSI")
    assert line in out["reply"], out["reply"]


def test_a_read_list_built_in_code_is_not_checked_empty(monkeypatch):
    """(2026-12-20, set N N116) `data: ids` (27 earnings ids built in a loop) drew on the chart, but the check read only a
    literal list, supplied nothing, and told the member the EPS histogram "has no value on any bar". Not run, nothing said."""
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(dsv, "chart_of", lambda c: ("AAPL", "D"))
    built = ("const ids = ['EV-FED-Q0']; for (let i = 1; i <= 4; i++) ids.push('EV-FED-QB' + i)\n"
             "indicator({ name: 'EPS', inputs: {}, data: ids, symbols: [], timeframes: [], outputs: { y: { type: 'histogram' } },\n"
             "  compute(bar) { return { y: bar.data('EV-FED-Q0') } } })")
    assert dsv._verify_js(built, "eps growth", {"sym": "AAPL"}).skipped == "declares-reads"
    assert dsv.BUILT_READ_LIST.search(built.replace("data: ids", "data: ['EV-FED-Q0']")) is None     # CONTROL: a literal list
