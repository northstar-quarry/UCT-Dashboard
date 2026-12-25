"""A SECOND TIMED-OUT CHECK OF A TURN IS NOT WAITED FOR (2026-12-25, speed census of the door's turns).

Once one self-check of a turn ended at the ceiling, or with no answer from the engine, the turn's next check waited the
whole ceiling again (10 of 738 turns, 15-23 s of dead time). Held: inside one turn (`door_self_verify.one_turn`), after
such a skip the later checks wait `STRUCK_CEILING_S` at most, and the member still reads the "couldn't test" line.
Outside a turn, on a new turn, and with DOOR_CHECK_SHORT_CEILING=off, every check waits the full ceiling as before.
"""
from __future__ import annotations

import threading
import time

import pytest

from api.services import door_self_verify as dsv

FULL, SHORT = 0.6, 0.05


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    monkeypatch.setattr(dsv, "CHECK_CEILING_S", FULL)
    monkeypatch.setattr(dsv, "STRUCK_CEILING_S", SHORT)
    monkeypatch.setattr(dsv, "_ABANDONED", [])
    monkeypatch.delenv("DOOR_CHECK_SHORT_CEILING", raising=False)
    release = threading.Event()
    yield release
    release.set()


def slow(release):
    return lambda *a, **k: release.wait(10) and dsv.Verdict(ran=True)


def timed(source):
    started = time.monotonic()
    v = dsv.verify_js(source, "ask", None)
    return v, time.monotonic() - started


def test_THE_CASE_after_one_check_waited_the_ceiling_the_next_of_the_turn_is_short(monkeypatch, clean):
    monkeypatch.setattr(dsv, "_verify_js", slow(clean))
    with dsv.one_turn():
        first, first_s = timed("draft")
        second, second_s = timed("repair")             # another program: not the "same check" short cut
    assert first.skipped == "ceiling" and first_s >= FULL * 0.9
    assert second.skipped == "ceiling" and second_s < FULL / 2
    # the member is still told the build was not tested
    assert dsv.line_for(second) == dsv.SELF_CHECK_UNFINISHED_LINE and dsv.unfinished(second)


def test_CONTROL_outside_a_turn_every_check_waits_the_full_ceiling(monkeypatch, clean):
    monkeypatch.setattr(dsv, "_verify_js", slow(clean))
    timed("draft")
    second, second_s = timed("repair")
    assert second.skipped == "ceiling" and second_s >= FULL * 0.9


def test_CONTROL_a_new_turn_starts_with_the_full_ceiling(monkeypatch, clean):
    monkeypatch.setattr(dsv, "_verify_js", slow(clean))
    with dsv.one_turn():
        timed("draft")
    with dsv.one_turn():
        _v, s = timed("next turn")
    assert s >= FULL * 0.9


def test_CONTROL_the_switch_off_is_the_full_ceiling_every_time(monkeypatch, clean):
    monkeypatch.setenv("DOOR_CHECK_SHORT_CEILING", "off")
    monkeypatch.setattr(dsv, "_verify_js", slow(clean))
    with dsv.one_turn():
        timed("draft")
        _v, s = timed("repair")
    assert s >= FULL * 0.9


def test_no_answer_from_the_engine_makes_the_rest_short_too(monkeypatch, clean):
    answers = iter([dsv.Verdict(skipped="engine:no-answer")])
    monkeypatch.setattr(dsv, "_verify_js", lambda *a, **k: next(answers, None) or clean.wait(10) and dsv.Verdict(ran=True))
    with dsv.one_turn():
        assert timed("draft")[0].skipped == "engine:no-answer"
        v, s = timed("repair")
    assert v.skipped == "ceiling" and s < FULL / 2


@pytest.mark.parametrize("first", [dsv.Verdict(ran=True), dsv.Verdict(skipped="few-bars"), dsv.Verdict(skipped="error"),
                                   dsv.Verdict(skipped="declares-reads")])
def test_CONTROL_a_check_that_answered_or_did_not_apply_leaves_the_full_ceiling(monkeypatch, clean, first):
    answers = iter([first])
    monkeypatch.setattr(dsv, "_verify_js", lambda *a, **k: next(answers, None) or clean.wait(10) and dsv.Verdict(ran=True))
    with dsv.one_turn():
        timed("draft")
        assert dsv.ceiling_now() == FULL
        _v, s = timed("repair")
    assert s >= FULL * 0.9


def test_a_quick_check_after_the_short_ceiling_began_still_answers(monkeypatch, clean):
    answers = iter([None, dsv.Verdict(ran=True, facts={"own": 1})])
    monkeypatch.setattr(dsv, "_verify_js", lambda *a, **k: next(answers, None) or clean.wait(10) and dsv.Verdict(ran=True))
    with dsv.one_turn():
        timed("draft")
        assert dsv.ceiling_now() == SHORT
        v, _s = timed("repair")
    assert v.ran and v.facts == {"own": 1}


def test_every_lane_shares_the_turn(monkeypatch, clean):
    monkeypatch.setattr(dsv, "_verify_js", slow(clean))
    monkeypatch.setattr(dsv, "_verify_pine", slow(clean))
    with dsv.one_turn():
        timed("draft")
        started = time.monotonic()
        assert dsv.verify_pine("x", "ask", None).skipped == "ceiling"
        assert time.monotonic() - started < FULL / 2


def test_THE_DOOR_runs_each_turn_inside_one_turn(monkeypatch):
    from api.services import definition_conversation as dc
    seen = []
    monkeypatch.setattr(dc, "_converse_turn", lambda message, **kw: seen.append(dsv._TURN_STRUCK.get()) or {"ok": True})
    assert dsv._TURN_STRUCK.get() is None
    dc._converse_kept("ask")
    assert seen == [[]] and dsv._TURN_STRUCK.get() is None
