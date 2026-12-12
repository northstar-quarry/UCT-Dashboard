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
    for _ in range(dsv.ABANDONED_MAX + 2):
        assert dsv.verify_js("x", "ask", None).skipped == "ceiling"
    assert len(calls) == dsv.ABANDONED_MAX
    release.set()
    for t in list(dsv._ABANDONED):
        t.join(5)
    monkeypatch.setattr(dsv, "CHECK_CEILING_S", 5)
    assert dsv.verify_js("x", "ask", None).ran


def test_a_check_that_breaks_is_a_skip(monkeypatch):
    monkeypatch.setattr(threading, "excepthook", lambda *_: None)
    monkeypatch.setattr(dsv, "_verify_js", lambda *a, **k: 1 / 0)
    assert dsv.verify_js("x", "ask", None).skipped == "error"
