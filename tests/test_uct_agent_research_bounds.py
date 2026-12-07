"""RESEARCH BOUNDS (DESIGN-RESEARCH-FIX-1207.md), behind UCT_AGENT_RESEARCH_BOUNDS (OFF by default).

The 12-03 study.run date-bound check ("since 2015" ignored) is extended to EVERY research op whose own args schema carries a
date window (since / start / from; end / until). A planned op that does not carry the member's stated bound gets ONE repair
round (shared with every other repair, first reply only, inside the call ceiling and the turn cap) with a sentence naming
only the member's date phrase and the expected ISO date. Synthetic dates only; no market value anywhere. No paid call:
every model response is a fake (tests.test_uct_agent.caller_of).
"""
from __future__ import annotations

import pytest

from api.services.uct_agent import date_bounds as bounds
from api.services.uct_agent import turn
from tests.test_uct_agent import CAPS, CTX, _resp, caller_of, env

EVENT = {"name": "history.afterEvent", "domain": "history", "target": "chart", "risk": "local", "reversible": True, "query": True,
         "summary": "An event study on one stock.", "hints": None,
         "args": {"type": "object", "properties": {"symbol": {"type": "string"}, "since": {"type": ["string", "null"]}},
                  "required": ["symbol", "since"], "additionalProperties": False}}
SORT = {"name": "periodSort.run", "domain": "periodSort", "target": "chart", "risk": "local", "reversible": True, "query": True,
        "summary": "Rank stocks by their move between two dates.", "hints": None,
        "args": {"type": "object", "properties": {"start": {"type": "string"}, "end": {"type": ["string", "null"]}},
                 "required": ["start", "end"], "additionalProperties": False}}
ALL = CAPS + [EVENT, SORT]
SINCE = "what happened after AAA gapped up since 2015"


class TooManyCalls(BaseException):
    """Raised (a BaseException, so no `except Exception` in the turn can swallow it) when the model is called more times than
    the test scripted: a repair loop that would otherwise spin FAILS cleanly instead of hanging (the one-round guard's mutant)."""


def bounded(*resps):
    c = caller_of(*resps)
    inner = c

    def caller(**kw):
        if len(inner.calls) >= len(resps):
            raise TooManyCalls(f"model called more than {len(resps)} times")
        return inner(**kw)
    caller.calls = inner.calls
    return caller


def op(action, **args):
    return {"action": action, "target": "c1", "args": args}


@pytest.fixture(autouse=True)
def _base(monkeypatch):
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)
    monkeypatch.delenv(turn.NL1_ENV, raising=False)
    monkeypatch.delenv(turn.PLAN_REPAIR_ENV, raising=False)
    monkeypatch.setenv(turn.RESEARCH_BOUNDS_ENV, "1")


def run(c, message=SINCE, **kw):
    return turn.run_turn(message=message, context=CTX, history=[], capabilities=ALL, caller=c, **kw)


def test_the_flag_is_off_unless_set_to_1(monkeypatch):
    for v in ("", "0", "true", "on"):
        monkeypatch.setenv(turn.RESEARCH_BOUNDS_ENV, v)
        assert turn.research_bounds_enabled() is False
    monkeypatch.setenv(turn.RESEARCH_BOUNDS_ENV, "1")
    assert turn.research_bounds_enabled() is True


def test_a_missing_since_gets_one_repair_round_naming_only_the_phrase_and_the_iso_date():
    c = caller_of(_resp(env("apply", ops=[op("history.afterEvent", symbol="AAA", since=None)])),
                  _resp(env("apply", ops=[op("history.afterEvent", symbol="AAA", since="2015-01-01")])))
    out = run(c)
    assert len(c.calls) == 2 and out["usage"]["research_bounds"] == "repaired" and out["usage"]["repaired"] == "server"
    sent = c.calls[1]["messages"][-1]["content"]
    assert "validation_error" in sent and 'since 2015' in sent and "2015-01-01" in sent and "history.afterEvent" in sent
    assert out["envelope"]["ops"][0]["args"]["since"] == "2015-01-01"


def test_flag_off_the_plan_is_served_unchanged_with_one_call(monkeypatch):
    monkeypatch.delenv(turn.RESEARCH_BOUNDS_ENV, raising=False)
    c = caller_of(_resp(env("apply", ops=[op("history.afterEvent", symbol="AAA", since=None)])),
                  _resp(env("apply", ops=[op("history.afterEvent", symbol="AAA", since="2015-01-01")])))
    out = run(c)
    assert len(c.calls) == 1 and "research_bounds" not in out["usage"] and "repaired" not in out["usage"]


@pytest.mark.parametrize("since", ["2015-01-01", "2015"])
def test_a_carried_bound_is_not_repaired(since):
    c = caller_of(_resp(env("apply", ops=[op("history.afterEvent", symbol="AAA", since=since)])), _resp(env("apply")))
    out = run(c)
    assert len(c.calls) == 1 and "research_bounds" not in out["usage"]


@pytest.mark.parametrize("msg", ["what happened after AAA gapped up", "what happened after AAA gapped up in the last 5 years",
                                 "what happened after AAA gapped up since the March 2020 low"])
def test_no_stated_date_a_relative_phrase_or_an_event_anchor_is_never_forced(msg):
    c = caller_of(_resp(env("apply", ops=[op("history.afterEvent", symbol="AAA", since=None)])), _resp(env("apply")))
    out = run(c, message=msg)
    assert len(c.calls) == 1 and "research_bounds" not in out["usage"]


def test_both_edges_a_wrong_start_is_repaired_and_an_op_without_a_window_is_never_checked():
    msg = "rank stocks between March 1 2024 and April 15 2024"
    wrong = op("periodSort.run", start="2024-03-02", end="2024-04-15")
    c = caller_of(_resp(env("apply", ops=[wrong])), _resp(env("apply", ops=[op("periodSort.run", start="2024-03-01", end="2024-04-15")])))
    out = run(c, message=msg)
    assert out["usage"]["research_bounds"] == "repaired" and "periodSort.run's start must be 2024-03-01" in c.calls[1]["messages"][-1]["content"]
    # chart.setType has no date window: never checked, whatever the words say
    c2 = caller_of(_resp(env("apply", ops=[{"action": "chart.setType", "target": "c1", "args": {"type": "bars"}}])), _resp(env("apply")))
    assert "research_bounds" not in run(c2, message="make it bars since 2015")["usage"]


def test_study_run_keeps_its_own_plan_check_never_this_one():
    assert turn.research_bounds_problem(env("apply", ops=[{"action": "study.run", "target": "c1", "args": {"since": None}}]),
                                        ALL + [{**EVENT, "name": "study.run"}], SINCE) is None


def test_one_round_total_a_second_reply_still_unbounded_is_not_repaired_again():
    c = bounded(_resp(env("apply", ops=[op("history.afterEvent", symbol="AAA", since=None)])),
                  _resp(env("apply", ops=[op("history.afterEvent", symbol="AAA", since=None)])),
                  _resp(env("apply", ops=[op("history.afterEvent", symbol="AAA", since="2015-01-01")])))
    out = run(c)
    assert len(c.calls) == 2
    # still unbounded after the round: served with the member's date phrase, which the browser says in UCT's fixed words
    assert out["usage"]["research_bounds"] == "unbounded" and out["envelope"]["dates_unbounded"] == "since 2015"


def test_repaired_and_bounded_carries_no_dates_unbounded_and_flag_off_never_does(monkeypatch):
    c = bounded(_resp(env("apply", ops=[op("history.afterEvent", symbol="AAA", since=None)])),
                _resp(env("apply", ops=[op("history.afterEvent", symbol="AAA", since="2015-01-01")])))
    out = run(c)
    assert out["usage"]["research_bounds"] == "repaired" and "dates_unbounded" not in out["envelope"]
    monkeypatch.delenv(turn.RESEARCH_BOUNDS_ENV, raising=False)
    c2 = bounded(_resp(env("apply", ops=[op("history.afterEvent", symbol="AAA", since=None)])))
    assert "dates_unbounded" not in run(c2)["envelope"]


class _Meter:
    def __init__(self, left=2, affords=True):
        self.left, self.ok = left, affords

    def calls_left(self):
        return self.left

    def affords(self, *a):
        return self.ok

    def call(self, category, fn, **kw):
        return fn(**kw)


@pytest.mark.parametrize("meter,why", [(_Meter(left=0), "no_call"), (_Meter(left=1, affords=False), "turn_cap")])
def test_the_same_ceilings_no_call_left_or_over_the_turn_cap(monkeypatch, meter, why):
    monkeypatch.setattr(turn, "_paid", lambda m, category, fn, **kw: fn(**kw))
    c = caller_of(_resp(env("apply", ops=[op("history.afterEvent", symbol="AAA", since=None)])), _resp(env("apply")))
    out = run(c, meter=meter)
    assert len(c.calls) == 1 and out["usage"]["repair_skipped"] == why and out["usage"]["research_bounds"] == "unbounded"
    assert out["envelope"]["dates_unbounded"] == "since 2015"            # no round: said, never silent


def test_window_args_are_read_from_the_schema_only():
    assert bounds.window_args({"since": {"type": ["string", "null"]}}) == ("since", None)
    assert bounds.window_args({"start": {"type": "string"}, "end": {"type": "string"}}) == ("start", "end")
    assert bounds.window_args({"since": {"type": "integer"}}) == (None, None)        # not a date string
    assert bounds.window_args({"date": {"type": "string"}}) == (None, None)          # a single day is not a window
