"""v2 arming blocker #3 (#4068 follow-up): turn_v2._final tells the browser how a turn in which NO step ran is accounted.

`answered`: a clean information answer (no step, no stop, no server-refused call, the model's own words kept) -> the
browser accounts done/answered, as v1's talk answer. `unplanned` (+ `unplanned_said`): the model tried to act and
nothing was done (a capability call the server refused, or a claim replaced by NOTHING_DONE) -> not-planned. Server ->
browser only: no prompt text changes. Scripted model; no network.
"""
from __future__ import annotations

from api.services.uct_agent import turn, turn_v2 as v2
from tests.test_uct_agent_planner_v2 import _flags, resp, run, scripted, text, tool_use, waiter  # noqa: F401  (_flags: autouse)


def _env(out):
    return out["envelope"]


def test_a_clean_information_answer_is_answered():
    e = _env(run(scripted(resp(text("An EMA weights recent prices more heavily."))), message="what is an ema"))
    assert e["answered"] is True and "unplanned" not in e and "unplanned_said" not in e


def test_a_turn_with_a_step_is_never_flagged():
    c = scripted(resp(tool_use("chart__setTimeframe", {"target": "c1", "args": {"timeframe": "W"}}, "s1")), resp(text("Weekly.")))
    e = _env(run(c, waiter({"status": "done"})))
    assert "answered" not in e and "unplanned" not in e


def test_a_capability_call_the_server_refused_is_unplanned_never_answered():
    c = scripted(resp(tool_use("chart__setTimeframe", {"target": "nope", "args": {"timeframe": "W"}}, "s1")),
                 resp(text("I couldn't change that chart.")))
    e = _env(run(c, waiter({"status": "done"})))
    assert e["unplanned"] is True and "answered" not in e and "unplanned_said" not in e


def test_a_change_after_research_refused_is_unplanned(monkeypatch):
    monkeypatch.setattr(turn, "_research", lambda q, r: {"answer": "NVDA reported.", "citations": ["https://x"]})

    class M:
        def call(self, category, fn, **kw):
            return fn(**kw)

        def calls_left(self):
            return 1

        def research(self, fn):
            return fn()
    c = scripted(resp(tool_use("research__web", {"query": "why is NVDA moving", "recency": "day"}, "r1")),
                 resp(tool_use("chart__setTimeframe", {"target": "c1", "args": {"timeframe": "W"}}, "s1")),
                 resp(text("NVDA moved on its report.")))
    e = _env(run(c, waiter({"status": "done"}), meter=M(), message="why is NVDA moving? make it weekly"))
    assert e["unplanned"] is True and "answered" not in e


def test_research_alone_is_a_clean_answer(monkeypatch):
    monkeypatch.setattr(turn, "_research", lambda q, r: {"answer": "NVDA reported.", "citations": ["https://x"]})

    class M:
        def call(self, category, fn, **kw):
            return fn(**kw)

        def calls_left(self):
            return 1

        def research(self, fn):
            return fn()
    c = scripted(resp(tool_use("research__web", {"query": "why is NVDA moving", "recency": "day"}, "r1")),
                 resp(text("NVDA moved on its report.")))
    e = _env(run(c, waiter(), meter=M(), message="why is NVDA moving"))
    assert e["answered"] is True and "unplanned" not in e


def test_a_claim_with_no_step_is_unplanned_said():
    e = _env(run(scripted(resp(text("I've switched the chart to weekly.")))))
    assert e["reply"] == turn.NOTHING_DONE
    assert e["unplanned"] is True and e["unplanned_said"] is True and "answered" not in e


def test_a_stop_before_any_step_is_never_answered():
    cut = resp(text("A long reply"))
    cut.stop_reason = "max_tokens"                 # resp() makes an all-text reply end_turn; this one ran out of tokens
    out = run(scripted(cut))
    assert out["usage"].get("stopped") == "max_tokens"
    assert "answered" not in _env(out) and "unplanned" not in _env(out)


def test_an_empty_reply_is_never_answered():
    e = _env(run(scripted(resp(text("")))))
    assert "answered" not in e
