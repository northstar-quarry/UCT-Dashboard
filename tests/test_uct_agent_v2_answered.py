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


# ── AUDIT-2 (#4110, survivor W1): a FAILED non-capability call is never a refused capability call ────────────────────
# The model may call research, load_actions, a domain listing tool or the tool search and get an ERROR back (no meter,
# names not in the index, a domain name the index mode doesn't serve, a stray client-side tool_search). None of those is
# the model trying to change anything: an information question answered after one stays `answered`, never `unplanned`
# ("couldn't complete… No changes were made" + a not-done step). Each exclusion in _count_refused is pinned by its own
# case; the control is a refused CAPABILITY call.
def _stepless_after(call, monkeypatch=None, env=None, **kw):
    if monkeypatch is not None and env:
        for k, v in env.items():
            monkeypatch.setenv(k, v)
    c = scripted(resp(call), resp(text("An EMA weights recent prices more heavily.")))
    out = run(c, waiter({"status": "done"}), message="what is an ema", **kw)
    result = c.calls[1]["messages"][-1]["content"][0]
    return out["envelope"], result


def test_an_errored_research_call_then_an_answer_is_answered():
    e, r = _stepless_after(tool_use("research__web", {"query": "ema", "recency": "any"}, "r1"))       # no meter: not available
    assert r["is_error"] is True and "research is not available" in r["content"]
    assert e["answered"] is True and "unplanned" not in e


def test_an_errored_load_actions_call_then_an_answer_is_answered(monkeypatch):
    monkeypatch.delenv(v2.TOOLS_ENV, raising=False)                                                   # index mode (default)
    e, r = _stepless_after(tool_use(v2.LOAD_TOOL, {"names": ["nope__nothing"]}, "l1"))
    assert r["is_error"] is True and "not in this member's action index" in r["content"]
    assert e["answered"] is True and "unplanned" not in e


def test_an_errored_domain_tool_call_then_an_answer_is_answered(monkeypatch):
    monkeypatch.delenv(v2.TOOLS_ENV, raising=False)                                                   # index mode: no domain listing
    e, r = _stepless_after(tool_use("chart", {}, "d1"))
    assert r["is_error"] is True
    assert e["answered"] is True and "unplanned" not in e


def test_an_errored_tool_search_call_then_an_answer_is_answered():
    e, r = _stepless_after(tool_use("tool_search_tool_regex", {"pattern": "ema"}, "t1"))
    assert r["is_error"] is True
    assert e["answered"] is True and "unplanned" not in e


def test_control_an_errored_capability_call_is_unplanned():
    e, r = _stepless_after(tool_use("chart__setTimeframe", {"target": "nope", "args": {"timeframe": "W"}}, "s1"))
    assert r["is_error"] is True and "unknown target" in r["content"]
    assert e["unplanned"] is True and "answered" not in e


def test_control_an_unknown_action_is_unplanned():
    e, r = _stepless_after(tool_use("chart__doesNotExist", {"target": "c1", "args": {}}, "s1"))
    assert r["is_error"] is True and "unknown action" in r["content"]
    assert e["unplanned"] is True and "answered" not in e
