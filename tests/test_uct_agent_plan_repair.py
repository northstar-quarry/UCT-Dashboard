"""PLAN REPAIR on the default (non-NL-1) path, behind UCT_AGENT_PLAN_REPAIR (OFF by default). DESIGN-PLAN-REPAIR-1206.md.

Holds the server to:
  • flag OFF: every faulted plan is served exactly as before (one model call, today's outcome);
  • flag ON: each fault of the CLOSED set (a1 empty plan, a2 unknown action, a4 args off schema, a5 a talk reply carrying
    writes) gets ONE repair round with machine-readable errors, and whatever comes back passes every
    check like a first answer;
  • a repaired a5 plan that keeps a write is an approval card (propose), never applied at once (AUDIT-2 condition 1);
  • ⛔ AUDIT-1 (#4074, the ref-shift door): an UNKNOWN TARGET REF is never repaired — not alone, not beside another fault —
    and keeps today's ask; a repaired a4 plan that writes a target the faulted plan did not name is a card (propose);
  • never triggered by a rail / refusal / claim / R-05 hidden phrase / unsupported / MAX_OPS / need_groups, never with no
    call left or over the turn cap, never twice (shared with the claim and study-date repairs), never on a browser repair,
    and never on any call but the turn's FIRST model reply (nothing has run yet);
  • `usage` carries plan_fault / repair_cause / repair_skipped (codes only), the call is metered as `repair`.
No paid call: every model response is a fake (tests.test_uct_agent.caller_of).
"""
from __future__ import annotations

import json

import pytest

from api.services.uct_agent import turn
from tests.test_uct_agent import CAPS, CTX, _resp, caller_of, env

ARGS0 = {"type": "object", "properties": {}, "required": [], "additionalProperties": False}
RENAME = {"name": "watchlist.rename", "domain": "watchlist", "target": "watchlist", "risk": "confirm", "reversible": True,
          "summary": "Rename a watchlist.", "hints": None,
          "args": {"type": "object", "properties": {"name": {"type": "string"}}, "required": ["name"], "additionalProperties": False}}
QUOTE = {"name": "stock.quote", "domain": "stock", "target": "chart", "risk": "local", "reversible": True,
         "summary": "Read a quote.", "hints": None, "query": True, "args": ARGS0}
ALL = CAPS + [RENAME, QUOTE]
CTX2 = {**CTX, "watchlists": [{"ref": "w1", "label": "Swing"}]}

GOOD = {"action": "chart.setType", "target": "c1", "args": {"type": "bars"}}
BAD_TARGET = {"action": "chart.setType", "target": "c9", "args": {"type": "bars"}}
GHOST = {"action": "broker.buy", "target": "c1", "args": {}}
BAD_ARGS = {"action": "chart.setType", "target": "c1", "args_json": json.dumps({"kind": "bars"})}     # compact op, wrong key
RENAME_OP = {"action": "watchlist.rename", "target": "w1", "args": {"name": "Swing Trades"}}
EMPTY = env("apply", ops=[], reply="Sure.")                                   # a1: the cheapest faulted plan


@pytest.fixture(autouse=True)
def _no_cost(monkeypatch):
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)
    monkeypatch.delenv(turn.NL1_ENV, raising=False)


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setenv(turn.PLAN_REPAIR_ENV, "1")


@pytest.fixture
def off(monkeypatch):
    monkeypatch.delenv(turn.PLAN_REPAIR_ENV, raising=False)


def run(c, message="make it bars", **kw):
    return turn.run_turn(message=message, context=kw.pop("context", CTX2), history=[], capabilities=kw.pop("capabilities", ALL),
                         caller=c, **kw)


def test_the_flag_is_off_unless_set_to_1(monkeypatch):
    monkeypatch.delenv(turn.PLAN_REPAIR_ENV, raising=False)
    assert turn.plan_repair_enabled() is False
    for v in ("0", "true", "yes", "", "on"):
        monkeypatch.setenv(turn.PLAN_REPAIR_ENV, v)
        assert turn.plan_repair_enabled() is False
    monkeypatch.setenv(turn.PLAN_REPAIR_ENV, "1")
    assert turn.plan_repair_enabled() is True


# ── each fault of the closed set: repaired with the flag on, unchanged with it off ─────────────────────────────────────
FAULTS = [
    ("a1_empty_plan", env("apply", ops=[], reply="Sure."), "ops is empty"),
    ("a2_unknown_action", env("apply", ops=[GHOST]), "'broker.buy'"),
    ("a5_talk_with_writes", env("answer", ops=[GOOD], reply="Switching to bars."), "chart.setType"),
]


@pytest.mark.parametrize("code,first,needle", FAULTS)
def test_flag_on_each_fault_gets_one_repair_and_the_repaired_plan_passes_every_check(on, code, first, needle):
    c = caller_of(_resp(first), _resp(env("apply", ops=[GOOD])))
    out = run(c)
    assert len(c.calls) == 2 and out["usage"]["model_calls"] == 2
    assert out["usage"]["repaired"] == "server" and out["usage"]["repair_cause"] == [code] and out["usage"]["plan_fault"] == [code]
    last = c.calls[1]["messages"]
    assert last[-2]["role"] == "assistant" and "validation_error" in last[-1]["content"] and needle in last[-1]["content"]
    want = "propose" if code in ("a5_talk_with_writes", "a2_unknown_action") else "apply"   # a5 (AUDIT-2) and a2 (blind review): a card
    assert out["envelope"]["disposition"] == want and out["envelope"]["ops"] == [GOOD]


@pytest.mark.parametrize("code,first,needle", FAULTS)
def test_flag_off_each_fault_is_served_exactly_as_before(off, code, first, needle):
    c = caller_of(_resp(first), _resp(env("apply", ops=[GOOD])))
    try:
        out = run(c)
        e = out["envelope"]
    except turn.TurnError:
        out, e = None, None
    assert len(c.calls) == 1                                   # never a second call
    if out is not None:
        assert "repaired" not in out["usage"] and "plan_fault" not in out["usage"] and "repair_cause" not in out["usage"]
        assert e["ops"] == []                                  # today's outcome: nothing planned (answer / clarify)


def test_a4_args_off_schema_in_the_compact_form_is_repaired_with_the_flag_on_and_fails_as_before_off(monkeypatch, on):
    compact = {"disposition": "apply", "reply": "", "question": None, "unsupported_category": None, "research": None,
               "title": None, "ops": [BAD_ARGS]}
    codes, errors = turn.plan_faults(compact, turn.validate_manifest(ALL), {"c1", "w1"})
    assert codes == ["a4_args_schema"] and "type" in errors[0]
    monkeypatch.delenv(turn.PLAN_REPAIR_ENV)
    assert turn.plan_faults(env("apply", ops=[GOOD]), turn.validate_manifest(ALL), {"c1"}) == ([], [])


def test_a5_repaired_plan_that_keeps_a_write_is_always_a_card_never_applied(on):
    # an information question whose answer carried a write op never writes without a card
    c = caller_of(_resp(env("answer", ops=[GOOD], reply="It's a candle chart; switching to bars.")), _resp(env("apply", ops=[GOOD])))
    out = run(c, message="what kind of chart is this?")
    assert out["envelope"]["disposition"] == "propose" and out["usage"]["repair_cause"] == ["a5_talk_with_writes"]
    # the repair may also drop the write: a reply in words is served, nothing runs
    c2 = caller_of(_resp(env("answer", ops=[GOOD], reply="x")), _resp(env("answer", reply="It's a candle chart.")))
    out2 = run(c2, message="what kind of chart is this?")
    assert out2["envelope"]["disposition"] == "answer" and out2["envelope"]["ops"] == []


def test_a5_does_not_fire_on_a_talk_reply_of_data_reads_or_the_lone_undo(on):
    c = caller_of(_resp(env("answer", ops=[{"action": "stock.quote", "target": "c1", "args": {}}], reply="Checking.")))
    out = run(c, message="quote spy")
    assert len(c.calls) == 1 and "plan_fault" not in out["usage"]
    assert turn.plan_faults(env("answer", ops=[{"action": turn.UNDO_ACTION, "target": "c1", "args": {}}]),
                            turn.validate_manifest(ALL) + [{"name": turn.UNDO_ACTION, "target": "chart", "args": ARGS0}], {"c1"}) == ([], [])


def test_an_approval_is_never_loosened_by_a_repair(on):
    c = caller_of(_resp(env("apply", ops=[{**RENAME_OP, "args": {"name": 7}}])), _resp(env("apply", ops=[RENAME_OP])))
    out = run(c, message="rename swing to swing trades")
    assert out["usage"]["repair_cause"] == ["a4_args_schema"] and out["envelope"]["disposition"] == "propose"


# ── never: the closed trigger set (negative pins) ─────────────────────────────────────────────────────────────────────
def test_never_twice_a_second_fault_after_the_repair_is_served_as_before(on):
    c = caller_of(_resp(EMPTY), _resp(EMPTY), _resp(env("apply", ops=[GOOD])))
    out = run(c)
    assert len(c.calls) == 2 and out["envelope"]["disposition"] == "answer" and out["envelope"]["ops"] == []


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
def test_never_without_a_call_left_or_over_the_turn_cap(on, monkeypatch, meter, why):
    monkeypatch.setattr(turn, "_paid", lambda m, category, fn, **kw: fn(**kw))
    c = caller_of(_resp(EMPTY), _resp(env("apply", ops=[GOOD])))
    out = run(c, meter=meter)
    assert len(c.calls) == 1 and out["usage"]["repair_skipped"] == why and "repaired" not in out["usage"]
    assert out["usage"]["plan_fault"] == ["a1_empty_plan"] and out["envelope"]["disposition"] == "answer"


def test_the_repair_call_is_metered_as_repair(on, monkeypatch):
    seen = []
    monkeypatch.setattr(turn, "_paid", lambda m, category, fn, **kw: (seen.append(category), fn(**kw))[1])
    c = caller_of(_resp(EMPTY), _resp(env("apply", ops=[GOOD])))
    run(c, meter=_Meter())
    assert seen == ["turn", "repair"]


def test_never_on_a_browser_repair_request(on, monkeypatch):
    # a browser repair (NL-1 only) is already the turn's one round: never repaired again, here or by NL-1
    monkeypatch.setenv(turn.NL1_ENV, "1")
    monkeypatch.setattr(turn, "MAX_CAPABILITIES_NL1", 200)
    bad = {**env("apply"), "ops": [{"action": "chart.setType", "target": "c9", "args_json": json.dumps({"type": "bars"})}],
           "title": None, "correction": None}
    c = caller_of(_resp(bad), _resp(env("apply", ops=[GOOD])))
    out = run(c, interpreter="nl1", repair={"errors": ["x"], "plan": [GOOD]})
    assert len(c.calls) == 1 and out["usage"]["repaired"] == "browser" and "plan_fault" not in out["usage"]


@pytest.mark.parametrize("first", [
    env("unsupported", reply="UCT can't place orders.", cat="account"),                                 # a refusal
    env("clarify", question={"text": "Which chart?", "choices": []}),                                  # an ask
    env("answer", reply="Bars draw each session's open, high, low and close."),                         # prose only (PR-B)
    {**env("clarify", reply=""), "question": {"text": "Looking at more of UCT…", "choices": []}, "need_groups": ["alerts"]},
])
def test_never_on_a_refusal_an_ask_a_plain_answer_or_a_group_request(on, first):
    c = caller_of(_resp(first), _resp(env("apply", ops=[GOOD])))
    out = run(c)
    assert len(c.calls) == 1 and "plan_fault" not in out["usage"] and "repaired" not in out["usage"]


def test_never_over_max_ops_the_size_limit_is_said_as_before(on):
    c = caller_of(_resp(env("apply", ops=[GHOST] * (turn.MAX_OPS + 1))), _resp(env("apply", ops=[GOOD])))
    with pytest.raises(turn.TurnError):
        run(c)
    assert len(c.calls) == 1


def test_never_on_a_false_claim_and_never_after_the_claim_repair(on):
    from tests.test_uct_agent_w11_repair_b import ALL as CLAIM_CAPS, CTX2 as CLAIM_CTX, LT4_REPLY
    # the claim repair is the turn's one round; the plan it brings back is faulted (unknown target): no second repair
    bad = {"action": "indicatorAlert.create", "target": "nowhere",
           "args": {"instance": "inst:ema:1", "plot": "ema", "condition": "cross_above", "threshold": None}}
    c = caller_of(_resp(env("unsupported", reply=LT4_REPLY, cat="alerts")), _resp(env("propose", ops=[{**bad, "target": "indicatorAlerts", "args": {"x": 1}}])),
                  _resp(env("apply", ops=[GOOD])))
    with pytest.raises(turn.TurnError):                            # served as before: args off schema end the turn, said
        turn.run_turn(message="mark when the 9 ema crosses above the 20 on this chart", context=CLAIM_CTX, history=[],
                      capabilities=CLAIM_CAPS, caller=c)
    assert len(c.calls) == 2                                       # the claim repair was the one round: no third call


def test_never_with_a_study_dates_repair_the_shared_round_is_spent(on, monkeypatch):
    # the study-dates repair took the one round: a faulted plan after it is served as before
    monkeypatch.setattr(turn, "study_dates_problem", lambda env_, msg: "The study must carry the dates the member named." if
                        isinstance(env_, dict) and env_.get("_first") else None)
    first = {**env("apply", ops=[GOOD]), "_first": True}
    c = caller_of(_resp(first), _resp(EMPTY), _resp(env("apply", ops=[GOOD])))
    out = run(c, capabilities=ALL + [{"name": "study.run", "domain": "study", "target": "chart", "risk": "local",
                                       "reversible": True, "summary": "Run a study.", "hints": None, "args": ARGS0}])
    assert len(c.calls) == 2 and out["usage"]["study_dates"] == "repaired" and "repair_cause" not in out["usage"]


def test_never_on_the_r05_hidden_phrase_rail(on):
    from tests.test_uct_agent_w11_repair_b import ALL as R05_CAPS, CTX2 as R05_CTX, _screen_op
    c = caller_of(_resp(_screen_op("rs_line_trend")), _resp(env("apply", ops=[GOOD])))
    out = turn.run_turn(message="now only the ones with rs rank over 90", context=R05_CTX, history=[], capabilities=R05_CAPS, caller=c)
    assert len(c.calls) == 1 and out["usage"]["hidden_phrase"] is True and "plan_fault" not in out["usage"]


def test_never_after_the_first_model_reply_a_post_research_reply_is_not_repaired(on, monkeypatch):
    # round 1 (after research) returns a faulted plan: nothing is repaired (only the turn's FIRST reply ever is)
    monkeypatch.setattr(turn, "_research", lambda q, r: {"answer": "a", "citations": []})
    research = env("answer", reply="Let me check.", research={"query": "latest nvda news", "recency": "week"})
    c = caller_of(_resp(research), _resp(EMPTY), _resp(env("apply", ops=[GOOD])))
    out = run(c, message="what's the latest news on nvda?")
    assert len(c.calls) == 2 and "plan_fault" not in out["usage"] and "repaired" not in out["usage"]


def test_never_on_nl1_its_own_repair_runs_unchanged(on, monkeypatch):
    monkeypatch.setenv(turn.NL1_ENV, "1")
    monkeypatch.setattr(turn, "MAX_CAPABILITIES_NL1", 200)
    c = caller_of(_resp({**env("apply"), "ops": [{"action": "chart.setType", "target": "c9", "args_json": json.dumps({"type": "bars"})}],
                         "title": None, "correction": None}),
                  _resp({**env("apply"), "ops": [{"action": "chart.setType", "target": "c1", "args_json": json.dumps({"type": "bars"})}],
                         "title": None, "correction": None}))
    out = run(c, interpreter="nl1")
    assert out["usage"]["repaired"] == "server" and "repair_cause" not in out["usage"] and "plan_fault" not in out["usage"]


def test_never_on_a_request_for_more_groups_even_with_a_faulted_plan(on):
    # the model asked for a group the request was not given AND emitted a faulted plan: the browser's reroute takes the
    # request's second call; nothing is repaired first (and plan_faults itself reads no fault on a group request)
    routing = {"version": 1, "groups": [{"id": "charts", "title": "Charts"}, {"id": "indicatorAlerts", "title": "Indicator alerts"},
                                        {"id": "agent", "title": "UCT Agent"}], "selected": ["charts", "agent"]}
    first = {**env("apply", ops=[]), "need_groups": ["indicatorAlerts"]}
    c = caller_of(_resp(first), _resp(env("apply", ops=[GOOD])))
    out = run(c, routing=routing, capabilities=CAPS)
    assert len(c.calls) == 1 and out["envelope"]["need_groups"] == ["indicatorAlerts"] and "plan_fault" not in out["usage"]
    assert turn.plan_faults(first, turn.validate_manifest(ALL), {"c1"}) == ([], [])


def test_never_on_nl1_even_for_a_fault_nl1_does_not_repair(on, monkeypatch):
    # NL-1 keeps exactly its own repair: an empty apply (a1) is not one of NL-1's faults, and this repair never runs there
    monkeypatch.setenv(turn.NL1_ENV, "1")
    monkeypatch.setattr(turn, "MAX_CAPABILITIES_NL1", 200)
    c = caller_of(_resp({**env("apply", reply="Sure."), "title": None, "correction": None}), _resp(env("apply", ops=[GOOD])))
    out = run(c, interpreter="nl1")
    assert len(c.calls) == 1 and "plan_fault" not in out["usage"] and "repaired" not in out["usage"]


# ── ⛔ AUDIT-1 (#4074): the ref-shift door stays shut ──────────────────────────────────────────────────────────────────
CTX_TWO = {"surface": "charts", "charts": [{"ref": "c1", "label": "Left chart (SPY)", "symbol": "SPY"},
                                           {"ref": "c2", "label": "Right chart (QQQ)", "symbol": "QQQ"}]}
BAD_TYPE = {"action": "chart.setType", "target": "c1", "args": {"type": "squiggles"}}       # a4: off the enum, on c1


def test_an_unknown_ref_is_never_repaired_it_asks_exactly_as_master(on):
    c = caller_of(_resp(env("apply", ops=[BAD_TARGET])), _resp(env("apply", ops=[GOOD])))
    out = run(c)
    assert len(c.calls) == 1 and "plan_fault" not in out["usage"] and "repaired" not in out["usage"]
    assert out["envelope"]["disposition"] == "clarify" and out["envelope"]["question"]["text"] == "Which one do you mean?"
    assert turn.plan_faults(env("apply", ops=[BAD_TARGET]), turn.validate_manifest(ALL), {"c1"}) == ([], [])
    assert "a3_unknown_target" not in turn.PLAN_FAULTS


def test_an_unknown_ref_beside_another_fault_disqualifies_the_whole_plan_no_repair(on):
    # a stale ref + a separate a4 fault in ONE plan: no repair at all (never a repair that could re-aim the stale op)
    first = env("apply", ops=[BAD_TYPE, BAD_TARGET])
    assert turn.plan_faults(first, turn.validate_manifest(ALL), {"c1", "c2"}) == ([], [])
    c = caller_of(_resp(first), _resp(env("apply", ops=[GOOD])))
    with pytest.raises(turn.TurnError):                            # served exactly as master: the args fault ends the turn, said
        run(c, context=CTX_TWO)
    assert len(c.calls) == 1
    # a talk reply carrying a write on an unknown ref (an a5 shape) is not repaired either
    assert turn.plan_faults(env("answer", ops=[BAD_TARGET]), turn.validate_manifest(ALL), {"c1"}) == ([], [])


def test_an_a4_repair_that_keeps_the_target_applies_normally(on):
    c = caller_of(_resp(env("apply", ops=[BAD_TYPE])), _resp(env("apply", ops=[GOOD])))
    out = run(c, context=CTX_TWO)
    assert out["usage"]["repair_cause"] == ["a4_args_schema"]
    assert out["envelope"]["disposition"] == "apply" and out["envelope"]["ops"] == [GOOD]


def test_an_a4_repair_that_changes_the_target_is_a_card_never_applied(on):
    moved = {**GOOD, "target": "c2"}
    c = caller_of(_resp(env("apply", ops=[BAD_TYPE])), _resp(env("apply", ops=[moved])))
    out = run(c, context=CTX_TWO)
    assert out["usage"]["repair_cause"] == ["a4_args_schema"]
    assert out["envelope"]["disposition"] == "propose" and out["envelope"]["ops"] == [moved]
    # ... and one that keeps the target but ADDS a write on another target is a card too
    c2 = caller_of(_resp(env("apply", ops=[BAD_TYPE])), _resp(env("apply", ops=[GOOD, moved])))
    assert run(c2, context=CTX_TWO)["envelope"]["disposition"] == "propose"


def test_a_ref_declared_earlier_in_the_same_plan_is_known_so_its_args_fault_is_repaired(on):
    # `as` names a resource the plan itself creates (a transaction-local alias): a later op on it is NOT an unknown ref
    create = {"name": "watchlist.create", "domain": "watchlist", "target": "watchlistLibrary", "risk": "local", "reversible": True,
              "summary": "Create a watchlist.", "hints": None,
              "args": {"type": "object", "properties": {"name": {"type": "string"}, "as": {"type": ["string", "null"]}},
                       "required": ["name", "as"], "additionalProperties": False}}
    caps = turn.validate_manifest(ALL + [create])
    plan = env("apply", ops=[{"action": "watchlist.create", "target": "wlib", "args": {"name": "Breakouts", "as": "new1"}},
                             {"action": "watchlist.rename", "target": "new1", "args": {"name": 7}}])
    assert turn.plan_faults(plan, caps, {"c1", "wlib"}) == (["a4_args_schema"], [turn.plan_faults(plan, caps, {"c1", "wlib"})[1][0]])


# ── over-guarding pins (blind review, #4074): a repair must never fire on a valid plan, nor carding a read ───────────────
TITLE = {"name": "chart.setTitle", "domain": "chart", "target": "chart", "risk": "local", "reversible": True,
         "summary": "Set a chart's title.", "hints": None,
         "args": {"type": "object", "properties": {"title": {"type": "string"}, "color": {"type": ["string", "null"]}},
                  "required": ["title", "color"], "additionalProperties": False}}


def test_a_valid_plan_that_omits_a_nullable_arg_is_not_faulted_and_gets_no_repair_round(on):
    # the absent nullable is filled exactly as the normal path fills it (normalize_embedded_ops / expand_compact_ops): no a4
    op = {"action": "chart.setTitle", "target": "c1", "args": {"title": "Swing"}}
    assert turn.plan_faults(env("apply", ops=[op]), turn.validate_manifest(ALL + [TITLE]), {"c1"}) == ([], [])
    c = caller_of(_resp(env("apply", ops=[op])), _resp(env("apply", ops=[GOOD])))
    out = run(c, capabilities=ALL + [TITLE])
    assert len(c.calls) == 1 and "plan_fault" not in out["usage"] and "repaired" not in out["usage"]
    assert out["envelope"]["disposition"] == "apply" and out["envelope"]["ops"][0]["action"] == "chart.setTitle"


def test_an_a5_repaired_plan_of_data_reads_only_stays_apply_never_a_card(on):
    # the a5 clamp is for WRITES: a repaired plan that only reads (a quote) runs as the read it is
    read = {"action": "stock.quote", "target": "c1", "args": {}}
    c = caller_of(_resp(env("answer", ops=[GOOD], reply="It's SPY; switching to bars.")), _resp(env("apply", ops=[read])))
    out = run(c, message="what's spy trading at?")
    assert out["usage"]["repair_cause"] == ["a5_talk_with_writes"]
    assert out["envelope"]["disposition"] == "apply" and [o["action"] for o in out["envelope"]["ops"]] == ["stock.quote"]


def test_the_clamp_also_holds_on_the_research_return_path_if_the_research_bound_is_ever_raised(on, monkeypatch):
    # Shipped, MAX_RESEARCH_CALLS == 1: a repair (round 0, then `continue`) can never be followed by research (only round 0
    # researches), so the pre_research return never carries a repair_cause. This pin guards the day the bound is raised:
    # round 0 is an a5 fault -> repair; round 1 plans the write WITH a research request (a mixed question) -> research;
    # round 2 answers -> the plan restored from before the research is still a CARD (propose), never applied at once.
    monkeypatch.setattr(turn, "MAX_RESEARCH_CALLS", 2)
    monkeypatch.setattr(turn, "_research", lambda q, r: {"answer": "a", "citations": []})
    mixed = {**env("apply", ops=[GOOD], reply="Switching to bars."), "research": {"query": "what are bar charts", "recency": "any"}}
    c = caller_of(_resp(env("answer", ops=[GOOD], reply="Bars it is.")), _resp(mixed), _resp(env("answer", reply="Bars show the range.")))
    out = run(c, message="what are bar charts, and can you switch to them?")
    assert len(c.calls) == 3 and out["usage"]["repair_cause"] == ["a5_talk_with_writes"] and out["usage"]["research_calls"] == 1
    assert out["envelope"]["disposition"] == "propose" and out["envelope"]["ops"] == [GOOD]


# ── a2 (blind review, #4074): a plan repaired from an UNKNOWN action may substitute another write: a card, never at once ──
def test_an_a2_repair_whose_new_plan_holds_a_write_is_a_card_never_applied(on):
    c = caller_of(_resp(env("apply", ops=[GHOST])), _resp(env("apply", ops=[GOOD])))
    out = run(c)
    assert out["usage"]["repair_cause"] == ["a2_unknown_action"]
    assert out["envelope"]["disposition"] == "propose" and out["envelope"]["ops"] == [GOOD]


def test_an_a2_repair_to_data_reads_only_stays_apply(on):
    read = {"action": "stock.quote", "target": "c1", "args": {}}
    c = caller_of(_resp(env("apply", ops=[GHOST])), _resp(env("apply", ops=[read])))
    out = run(c, message="what's spy at?")
    assert out["usage"]["repair_cause"] == ["a2_unknown_action"]
    assert out["envelope"]["disposition"] == "apply" and [o["action"] for o in out["envelope"]["ops"]] == ["stock.quote"]
