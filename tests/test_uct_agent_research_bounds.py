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
         "dateWindow": {"lo": "since", "hi": None},
         "summary": "An event study on one stock.", "hints": None,
         "args": {"type": "object", "properties": {"symbol": {"type": "string"}, "since": {"type": ["string", "null"]}},
                  "required": ["symbol", "since"], "additionalProperties": False}}
SORT = {"name": "periodSort.run", "domain": "periodSort", "target": "chart", "risk": "local", "reversible": True, "query": True,
        "dateWindow": {"lo": "start", "hi": "end"},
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


def test_the_window_is_the_capabilitys_own_declaration_checked_against_its_schema():
    assert bounds.window_of(EVENT) == ("since", None) and bounds.window_of(SORT) == ("start", "end")
    undeclared = {**EVENT, "dateWindow": None}
    assert bounds.window_of(undeclared) == (None, None)                                  # no declaration: never checked
    assert bounds.window_of({**EVENT, "dateWindow": {"lo": "symbol2", "hi": None}}) == (None, None)   # not an arg
    intlo = {**EVENT, "args": {**EVENT["args"], "properties": {"symbol": {"type": "string"}, "since": {"type": "integer"}}}}
    assert bounds.window_of(intlo) == (None, None)                                       # not a string: not a date edge


# ── B1 (blind review of #4163): only DECLARED date windows are checked; a non-date `from` (the source chart) never is ─────
import json as _json  # noqa: E402
import pathlib as _pathlib  # noqa: E402

GOLDEN = _json.loads((_pathlib.Path(__file__).resolve().parents[1] / "app/src/agent/contract/manifest.golden.json").read_text("utf-8"))["capabilities"]
#: R1: the golden manifest is the flag-OFF request (no dateWindow anywhere); the browser adds each capability's declared window
#: only while research_bounds is on. TABLE is the PR's declared set (pinned against the live registry in agentResearchDateWindows).
TABLE = {"breadth.show": {"lo": "start", "hi": "end"}, "breadth.history": {"lo": "start", "hi": "end"},
         "periodSort.run": {"lo": "start", "hi": "end"}, "history.afterEvent": {"lo": "since", "hi": None},
         "stock.periodChange": {"lo": "start", "hi": "end"}, "stock.callSearch": {"lo": "since", "hi": None}}
GOLDEN_ON = [{**c, "dateWindow": TABLE[c["name"]]} if c["name"] in TABLE else c for c in GOLDEN]
EDGE_NAMES = ("since", "start", "from", "end", "until")


def _string_edges(c):
    props = (c.get("args") or {}).get("properties") or {}
    return [k for k in EDGE_NAMES if isinstance(props.get(k), dict) and ("string" == props[k].get("type")
                                                                          or "string" in (props[k].get("type") or []))]


def test_b1_exactly_the_declared_golden_capabilities_are_checked_and_no_other_string_edge_is():
    """EVERY golden capability with a since/start/from/end/until STRING arg goes through the check with a date phrase in the
    message and a non-date value in each edge: the set that is checked is exactly the set that declares a date window."""
    msg = "copy the drawings from chart 1 to chart 3 and set them all to show since 2020"
    checked, candidates = set(), set()
    for c in GOLDEN:
        edges = _string_edges(c)
        if not edges:
            continue
        candidates.add(c["name"])
        plan = env("apply", ops=[{"action": c["name"], "target": "c1", "args": {k: "chart:1" for k in edges}}])
        if turn.research_bounds_problem(plan, GOLDEN_ON, msg):
            checked.add(c["name"])
    assert {"drawing.duplicateTo", "chartSetup.copyLook", "indicatorCopy.copyTo"} <= candidates
    assert checked == {"breadth.show", "breadth.history", "periodSort.run"}
    assert checked == {c["name"] for c in GOLDEN_ON if c.get("dateWindow")}
    assert not any("dateWindow" in c for c in GOLDEN)                     # R1: the flag-off request carries none


def test_b1_the_reported_false_positive_a_compact_duplicateTo_from_is_never_a_date():
    msg = "copy the drawings from chart 1 to chart 3 and set them all to show since 2020"
    dup = {"action": "drawing.duplicateTo", "target": "c1", "args_json": _json.dumps({"from": "chart:1"})}
    assert turn.research_bounds_problem(env("apply", ops=[dup]), GOLDEN_ON, msg) is None


# ── B3: compact ops ({action, target, args_json}) ───────────────────────────────────────────────────────────────────
def compact(o):
    return {"action": o["action"], "target": o["target"], "args_json": _json.dumps(o["args"])}


def test_b3_compact_bounded_unbounded_and_malformed():
    bounded_ = env("apply", ops=[compact(op("history.afterEvent", symbol="AAA", since="2015-01-01"))])
    unbounded = env("apply", ops=[compact(op("history.afterEvent", symbol="AAA", since=None))])
    malformed = env("apply", ops=[{"action": "history.afterEvent", "target": "c1", "args_json": "{not json"}])
    assert turn.research_bounds_problem(bounded_, ALL, SINCE) is None
    assert "2015-01-01" in (turn.research_bounds_problem(unbounded, ALL, SINCE) or "")
    assert turn.research_bounds_problem(malformed, ALL, SINCE) is None      # unreadable args: not this check's to repair


def test_b3_a_compact_unbounded_reply_gets_the_repair_round_end_to_end():
    c = bounded(_resp(env("apply", ops=[compact(op("history.afterEvent", symbol="AAA", since=None))])),
                _resp(env("apply", ops=[compact(op("history.afterEvent", symbol="AAA", since="2015-01-01"))])))
    out = run(c)
    assert len(c.calls) == 2 and out["usage"].get("research_bounds") == "repaired" and "dates_unbounded" not in out["envelope"]


# ── B2: the mixed research + change path says an unbounded plan too ───────────────────────────────────────────────────
def test_b2_mixed_research_plus_change_an_unbounded_planned_op_carries_dates_unbounded(monkeypatch):
    """The pre-research return path (the change planned before the research is the plan that runs). With today's
    MAX_RESEARCH_CALLS = 1 an unbounded plan cannot reach it (round 0's repair comes before research, round 1 cannot
    research); MAX_RESEARCH_CALLS = 2 reaches it structurally: round 0 repaired, round 1 still unbounded + research,
    round 2 the researched answer. The served plan is round 1's, and it is SAID."""
    monkeypatch.setattr(turn, "MAX_RESEARCH_CALLS", 2)
    monkeypatch.setattr(turn, "_research", lambda q, r: {"answer": "AAA moved on a report.", "citations": ["https://x"]})
    # periodSort.run (not local-only: a local lookup never runs beside web research), its start a year the member did not name
    planned = op("periodSort.run", start="2020-01-01", end=None)
    ask = {"query": "why is AAA moving today", "recency": "day"}
    c = bounded(_resp(env("apply", ops=[planned], reply="Checking.", research=ask)),
                _resp(env("apply", ops=[planned], reply="Checking.", research=ask)),
                _resp(env("answer", reply="AAA moved on a report.")))
    out = run(c, message="Why is AAA moving today? Also show what happened after AAA gapped up since 2015.")
    assert out["usage"]["research_calls"] == 1
    assert out["envelope"]["ops"] == [planned]
    assert out["envelope"].get("dates_unbounded") == "since 2015"


# ── N1: decided on the FINAL plan; an earlier round's mark never makes a bounded plan say it ─────────────────────────────
def test_n1_a_bounded_final_plan_clears_an_earlier_unbounded_mark():
    usage = {"research_bounds": "unbounded"}
    final = {"disposition": "apply", "ops": [op("history.afterEvent", symbol="AAA", since="2015-01-01")]}
    out = turn.research_dates_unbounded(final, usage, SINCE, ALL)
    assert "dates_unbounded" not in out and "research_bounds" not in usage


def test_n1_an_unbounded_final_plan_is_said_even_with_no_earlier_mark():
    usage = {}
    final = {"disposition": "apply", "ops": [op("history.afterEvent", symbol="AAA", since=None)]}
    out = turn.research_dates_unbounded(final, usage, SINCE, ALL)
    assert out.get("dates_unbounded") == "since 2015" and usage.get("research_bounds") == "unbounded"


# ── R2 (blind review): only SERVED entries' windows count; a sent-but-not-served entry never repairs or says the note ─────
def test_r2_a_sent_but_not_served_entry_with_a_date_window_never_triggers_the_repair_or_the_note():
    """An entry the server leaves out (validate_manifest: an args schema outside its subset, here `format`) is not served, so
    its dateWindow is never read: its op gets no repair round and no dates_unbounded. Kills MW6 (rb_caps not filtered to
    the served names): the repair round would call the model a second time (TooManyCalls) and say the note."""
    ghost = {**EVENT, "name": "history.afterEventGhost",
             "args": {"type": "object", "properties": {"symbol": {"type": "string"}, "since": {"type": ["string", "null"], "format": "date"}},
                      "required": ["symbol", "since"], "additionalProperties": False}}
    assert "history.afterEventGhost" not in {c["name"] for c in turn.validate_manifest(ALL + [ghost])}
    c = bounded(_resp(env("apply", ops=[op("history.afterEventGhost", symbol="AAA", since=None)])))
    # the plan names an action UCT does not serve, so the turn ends in UCT's own refusal (TurnError) after ONE call; under MW6
    # the research-bounds repair would call the model again first (TooManyCalls, a BaseException: never a TurnError)
    with pytest.raises(turn.TurnError):
        turn.run_turn(message=SINCE, context=CTX, history=[], capabilities=ALL + [ghost], caller=c)
    assert len(c.calls) == 1


def test_r1_the_config_key_is_absent_while_off_and_true_only_at_exactly_1(monkeypatch):
    """R1: the browser sends `dateWindow` only while /api/agent/config says research_bounds; ABSENT while off, so the config
    body (and every planner request) is master's."""
    from api.routers import uct_agent as router
    for v in (None, "", "0", "true", "on"):
        if v is None:
            monkeypatch.delenv(turn.RESEARCH_BOUNDS_ENV, raising=False)
        else:
            monkeypatch.setenv(turn.RESEARCH_BOUNDS_ENV, v)
        assert "research_bounds" not in router.agent_config(user={"id": 1}), v
    monkeypatch.setenv(turn.RESEARCH_BOUNDS_ENV, "1")
    assert router.agent_config(user={"id": 1})["research_bounds"] is True
