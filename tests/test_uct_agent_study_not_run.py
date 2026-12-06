"""SO-1 (2026-12-06 research fulfilment audit, C:/w/RESEARCH-FULFILMENT-AUDIT-1206.md; the owner's "silent omission =
failure"): a study step that does not run is never left out of the member's answer.

WHAT WAS SEEN (prompts 8a and 10): a step refused at RUN time (an event study "entering on the event day's close" over
breadth; a split "by whether SPY was up 20 sessions later") vanished. The card showed the rest, with no line saying what
did not run or why: present.for_member never copied a refused step's words, and the browser renders only the answer.
Both refusals are knowable from the plan and the catalog, yet ran only after the plan was committed, so the planner's one
repair round never saw them.

THE FIX (pinned here):
  (a) every step that did not run is SAID, first on the card ("Not run: <its own words>."), steps that did not run only
      because of it folded into one count; the envelope is partial;
  (b) plan.validate refuses both before anything runs (codes entry_after_close, split_after_event), in the run-time
      words, with a fix, so the one repair round sees them; the run-time checks stay as the backstop;
  8b  a study repaired off an entry at the event session's close is followed by UCT's fixed line saying so (v1 and v2);
  Q-1 events selected by their own outcome get no "All sessions" comparison line (the row stays).
Invented thresholds only; synthetic fixture data.
"""
from __future__ import annotations

import json

import pytest

from api.services.uct_agent import turn, turn_v2
from api.services.uct_agent import validate as V
from api.services.uct_agent.marketdata import gateway as gw
from api.services.uct_agent.study import catalog
from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import kinds as skinds
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import present
from api.services.uct_agent.study.ops import outcomes as OC
from api.services.uct_agent.study.ops import series_ops as SO
from api.services.uct_agent.study.store import STORE
from tests.test_uct_agent import _resp, caller_of, env
from tests.test_uct_agent_study_series import world  # noqa: F401 — fixture used by name
from tests.test_uct_agent_study_thrust import tw  # noqa: F401 — fixture used by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

SPY = {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close"}
SPY_DAY = {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "day_pct"}
BR = {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"}
ADMIN = {"user_id": "u-so1", "role": "admin"}


@pytest.fixture(autouse=True)
def _gates_open(monkeypatch):
    monkeypatch.setattr(catalog, "gate_open", lambda token: True)


def _find(ev=None, cond=None):
    return {"id": "n1", "op": "find", "in": {"b": ev or BR},
            "args": {"cond": cond or {"s": "b", "op": "cross_below", "v": 40}, "episodes": "all"}}


def plan_8a(entry="event_close"):
    """prompt 8: an event study over breadth events "entering on the event day's close"."""
    a = {"horizons": [{"sessions": 5}, {"sessions": 20}], **({"entry": entry} if entry else {})}
    return {"v": 1, "nodes": [_find(), {"id": "n2", "op": "event_study", "in": {"s": SPY, "at": "$n1"}, "args": a},
                              {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "ret.5s"}}],
            "show": {"tables": ["$n2", "$n3"], "summary": "event_study.v1"}}


def plan_10(split_on="close.20s"):
    """prompt 10: SPY's 20-session results after the events, split by whether SPY was up 20 sessions later."""
    return {"v": 1, "nodes": [_find(), {"id": "n2", "op": "forward", "in": {"s": SPY, "at": "$n1"},
                                         "args": {"horizons": [{"sessions": 20}], "kind": "return"}},
                              {"id": "n3", "op": "stats", "in": {"t": "$n2"},
                               "args": {"of": "close.20s", "split": {"s": split_on, "op": "gt", "v": 0}}}],
            "show": {"tables": ["$n2", "$n3"], "summary": "stats.v1"}}


def plan_9():
    """prompt 9: only the events where SPY was up 20 sessions later, summarised (selected by the outcome)."""
    return {"v": 1, "nodes": [_find(), {"id": "n2", "op": "forward", "in": {"s": SPY, "at": "$n1"},
                                         "args": {"horizons": [{"sessions": 20}], "kind": "return"}},
                              {"id": "n3", "op": "filter", "in": {"t": "$n2"}, "args": {"where": {"s": "close.20s", "op": "gt", "v": 0}}},
                              {"id": "n4", "op": "stats", "in": {"t": "$n3"}, "args": {"of": "close.20s"}}],
            "show": {"tables": ["$n3", "$n4"], "summary": "stats.v1"}}


def _unvalidated(plan, turn_id):
    """The run-time path for a plan that reached exec without plan.validate (the backstop)."""
    STORE.clear()
    res = X.run(json.loads(json.dumps(plan)), user_id=7, turn_id=turn_id)
    return res, present.for_member(res, plan, res["tables"])["answer"]


# ── (b) both knowability refusals happen BEFORE anything runs, in the run-time words ───────────────────────────

@pytest.mark.parametrize("op", ["forward", "event_study"])
def test_an_event_close_entry_on_breadth_events_is_refused_before_it_runs(op):
    p = plan_8a()
    p["nodes"][1]["op"] = op
    if op == "forward":
        p["nodes"][1]["args"]["kind"] = "return"
        p["nodes"][2]["args"]["of"] = "close.5s"
        p["show"]["summary"] = "stats.v1"
    _n, why = P.validate(p)
    assert why["code"] == "entry_after_close" and why["detail"] == f"step n2: {SO.late_entry_detail(['UCT breadth'])}"
    assert why["hint"] == P.ENTRY_HINT


def test_an_analog_studys_event_close_entry_is_refused_before_it_runs():
    p = {"v": 1, "nodes": [{"id": "n1", "op": "similar", "in": {"a": {**BR, "field": ["pct_above_50sma", "pct_above_200sma"]}, "fwd": SPY},
                            "args": {"ref": "today", "top_n": 5, "horizons": [{"sessions": 20}], "kind": "return", "entry": "event_close"}}],
         "show": {"tables": ["$n1"], "summary": "similar.v1"}}
    assert P.validate(p)[1]["code"] == "entry_after_close"


@pytest.mark.parametrize("change", ["no_entry", "next_close", "price_event", "breadth_outcome"])
def test_an_entry_the_data_allows_is_never_refused(change):
    p = plan_8a()
    if change == "no_entry":
        p = plan_8a(entry=None)
    elif change == "next_close":
        p = plan_8a(entry="next_close")
    elif change == "price_event":                      # a price event is known at its own close
        p["nodes"][0] = _find(SPY_DAY, {"s": "b", "op": "lte", "v": -2})
    else:                                              # breadth measured on breadth: both published after the close
        p["nodes"][1]["in"]["s"] = {**BR, "field": "pct_above_200sma"}
        p["nodes"][2]["args"]["of"] = "ret.5s"
    _n, why = P.validate(p)
    assert why is None or why["code"] != "entry_after_close", why


@pytest.mark.parametrize("col", ["close.20s"])
def test_a_split_by_a_forward_outcome_is_refused_before_it_runs(col):
    _n, why = P.validate(plan_10(col))
    assert why["code"] == "split_after_event" and why["detail"] == f"step n3: {OC.SPLIT_AFTER_EVENT}"
    assert why["hint"] == P.SPLIT_HINT


def test_a_split_by_an_event_study_or_calendar_outcome_is_refused_too():
    es = plan_8a(entry=None)
    es["nodes"][2]["args"] = {"of": "ret.5s", "split": {"s": "ret.20s", "op": "gt", "v": 0}}
    assert P.validate(es)[1]["code"] == "split_after_event"
    cal = {"v": 1, "nodes": [{"id": "n1", "op": "calendar_events", "in": {"s": SPY}, "args": {"rule": "month", "month": 12}},
                             {"id": "n2", "op": "stats", "in": {"t": "$n1"},
                              "args": {"of": "close.window", "split": {"s": "close.window", "op": "gt", "v": 0}}}],
           "show": {"tables": ["$n1", "$n2"], "summary": "stats.v1"}}
    assert P.validate(cal)[1]["code"] == "split_after_event"


def test_a_split_by_an_outcome_carried_through_a_join_is_refused_too():
    """the outcome column survives a join with an event-day reading: the split still looks ahead (the upstream walk)."""
    p = plan_10()
    p["nodes"][2] = {"id": "n3", "op": "values_at", "in": {"s": {**BR, "field": "pct_above_200sma"}, "at": "$n1"}, "args": {}}
    p["nodes"] += [{"id": "n4", "op": "join", "in": {"a": "$n3", "b": "$n2"}, "args": {"on": "date"}},
                   {"id": "n5", "op": "stats", "in": {"t": "$n4"},
                    "args": {"of": "close.20s", "split": {"s": "close.20s", "op": "gt", "v": 0}}}]
    p["show"] = {"tables": ["$n4", "$n5"], "summary": "stats.v1"}
    assert P.validate(p)[1]["code"] == "split_after_event"


def test_a_split_known_on_the_event_session_is_never_refused():
    """values_at a regime at the events, joined on date: the split the guide asks for."""
    p = plan_10()
    p["nodes"][2] = {"id": "n3", "op": "values_at", "in": {"s": {**BR, "field": "pct_above_200sma"}, "at": "$n1"}, "args": {}}
    p["nodes"] += [{"id": "n4", "op": "join", "in": {"a": "$n2", "b": "$n3"}, "args": {"on": "date"}},
                   {"id": "n5", "op": "stats", "in": {"t": "$n4"},
                    "args": {"of": "close.20s", "split": {"s": "pct_above_200sma", "op": "gt", "v": 50}}}]
    p["show"] = {"tables": ["$n4", "$n5"], "summary": "stats.v1"}
    assert P.validate(p)[1] is None


def test_a_split_by_a_backward_reading_beside_a_forward_outcome_is_never_refused(tw):
    """what happened BEFORE each event (backward: close.back_20s) is known on the event's session, even when the same
    horizon is measured forward beside it (close.20s)."""
    p = plan_10()
    p["nodes"][2] = {"id": "n3", "op": "backward", "in": {"s": SPY, "at": "$n1"}, "args": {"horizons": [{"sessions": 20}], "kind": "return"}}
    p["nodes"] += [{"id": "n4", "op": "join", "in": {"a": "$n2", "b": "$n3"}, "args": {"on": "date"}},
                   {"id": "n5", "op": "stats", "in": {"t": "$n4"},
                    "args": {"of": "close.20s", "split": {"s": "close.back_20s", "op": "gt", "v": 0}}}]
    p["show"] = {"tables": ["$n4", "$n5"], "summary": "stats.v1"}
    norm, why = P.validate(p)
    assert why is None, why
    res, _ans = _unvalidated(norm, "t-so1-back")
    assert next(n for n in res["nodes"] if n["id"] == "n5")["status"] == "ok"       # and the run-time check agrees


def test_both_codes_reach_the_repair_round_as_plan_codes():
    assert {"plan.entry_after_close", "plan.split_after_event"} <= V.CODES
    assert V.ENTRY_LATE == "plan.entry_after_close"


# ── (a) a step that did not run is SAID, first, in its own words ───────────────────────────────────────────────

def test_8a_the_refused_event_study_is_said_first_and_its_dependent_folded(tw):
    res, ans = _unvalidated(plan_8a(), "t-so1-8a")
    rec = next(n for n in res["nodes"] if n["id"] == "n2")
    assert rec["code"] == "entry_after_close"
    want = [present.NOT_RUN.format(detail=rec["detail"]), present.NOT_RUN_AFTER.format(n=1)]
    assert ans["refused"] == want and ans["research"]["not_run"] == want


def test_10_the_refused_split_is_said_and_the_unsplit_summary_never_claims_a_split(tw):
    res, ans = _unvalidated(plan_10(), "t-so1-10")
    assert ans["research"]["not_run"] == [present.NOT_RUN.format(detail=OC.SPLIT_AFTER_EVENT)]
    assert present.ALIGN_SPLIT not in ans["research"]["alignment"]
    assert ans["research"]["summary"] is not None                    # what DID run is still shown


def test_a_study_that_ran_whole_has_no_not_run_line(tw):
    _res, ans = _unvalidated(plan_8a(entry=None), "t-so1-ok")
    assert "refused" not in ans and "not_run" not in ans["research"]


def test_steps_with_nothing_to_work_on_are_counted_not_dropped(tw):
    p = plan_8a(entry=None)
    p["nodes"][0]["args"]["cond"] = {"s": "b", "op": "gt", "v": 1000}     # never true: no events
    _res, ans = _unvalidated(p, "t-so1-empty")
    assert ans["research"]["not_run"] == [present.NOT_RUN_EMPTY.format(n=1), present.NOT_RUN_AFTER.format(n=1)]


def test_a_step_without_words_gets_a_fixed_line_never_nothing():
    nodes = [{"id": "n1", "status": "ok"}, {"id": "n2", "status": "unavailable", "code": "deadline"},
             {"id": "n3", "status": "refused", "code": "odd"}, {"id": "n4", "status": "asked", "code": "anchor_ambiguous"}]
    assert present.not_run_lines(nodes) == [present.NOT_RUN.format(detail=present.NOT_RUN_WORDS["deadline"]),
                                            present.NOT_RUN.format(detail=present.NOT_RUN_SAME)]


def test_only_dependents_still_say_how_many_did_not_run():
    nodes = [{"id": "n1", "status": "refused", "code": "dependency"}, {"id": "n2", "status": "refused", "code": "anchor"}]
    assert present.not_run_lines(nodes) == [present.NOT_RUN.format(detail="2 step(s), because an earlier step did not run")]


# ── the REAL route: refused before anything runs (said), and a run-time gap is a PARTIAL envelope that says it ───

def _client():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.middleware.auth_middleware import get_current_user_with_plan
    from api.routers import uct_agent as rx
    app = FastAPI()
    app.include_router(rx.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": ADMIN["user_id"], "plan": "pro", "role": "admin"}
    return TestClient(app)


@pytest.fixture
def routed(tw, monkeypatch):
    monkeypatch.setenv(skinds.STUDY_ENV, "1")
    monkeypatch.setenv(skinds.STUDY_USERS_ENV, ADMIN["user_id"])
    monkeypatch.setenv(gw.ISOLATED_ENV, "1")
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, skinds.RUN_KIND)
    STORE.clear()
    return _client()


def _post(c, plan, tid):
    r = c.post("/api/agent/data", json={"kind": skinds.RUN_KIND, "params": plan, "turn_id": tid})
    assert r.status_code == 200
    return r.json()


@pytest.mark.parametrize("plan,detail", [(plan_8a(), f"step n2: {SO.late_entry_detail(['UCT breadth'])}"),
                                         (plan_10(), f"step n3: {OC.SPLIT_AFTER_EVENT}")], ids=["8a", "10"])
def test_the_route_refuses_8a_and_10_before_running_in_words_the_member_sees(routed, plan, detail):
    e = _post(routed, plan, "t-so1-route")
    assert e["status"] == "refused" and e["notes"][:1] == [detail]   # study.js shows notes[0]: "<detail>. No figure is stated."


def test_the_route_marks_a_run_time_gap_partial_and_says_it_first(routed):
    p = plan_8a(entry=None)
    p["nodes"][0]["args"]["cond"] = {"s": "b", "op": "gt", "v": 1000}
    e = _post(routed, p, "t-so1-partial")
    assert e["status"] == "partial"
    a = e["data"]["answer"]
    assert a["refused"][0] == present.NOT_RUN_EMPTY.format(n=1) and a["research"]["not_run"] == a["refused"]


# ── Q-1: events selected by their own outcome get no comparison line; the row stays ─────────────────────────────

def _baseline_line(lines):
    return [x for x in lines if "over all sessions from" in x]


def test_q1_no_all_sessions_comparison_for_events_selected_by_their_outcome(tw):
    _r, ans = _unvalidated(plan_9(), "t-so1-q1")
    rs = ans["research"]
    assert any(str(r.get("measure", "")).startswith("All sessions") for r in rs["summary"]["rows"])   # the row stays
    assert _baseline_line(rs["interpretation"]) == []
    assert any("selected by what happened after them" in c for c in rs["caveats"])
    # the same events unselected keep their comparison line (both samples are large here)
    whole_plan = {**plan_9(), "nodes": plan_9()["nodes"][:2] + [
        {"id": "n4", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "close.20s"}}],
        "show": {"tables": ["$n2", "$n4"], "summary": "stats.v1"}}
    _r, whole = _unvalidated(whole_plan, "t-so1-q1b")
    assert len(_baseline_line(whole["research"]["interpretation"])) == 1


# ── 8b: the member is told when the entry they asked for was changed (v1 and v2), in UCT's fixed words ─────────

STUDY_CAP = {"name": "study.run", "domain": "history", "target": "stockData", "summary": "Run a STUDY over UCT data.",
             "hints": "plan = the study plan.", "risk": "local", "reversible": True, "query": True,
             "args": {"type": "object", "properties": {"plan": {"type": "string"}}, "required": ["plan"], "additionalProperties": False}}
CTX = {"surface": "charts", "stockData": [{"ref": "stockData", "label": "UCT data"}]}


@pytest.fixture
def armed(monkeypatch):
    monkeypatch.setattr(V, "_VALIDATORS", {k: list(v) for k, v in V._VALIDATORS.items()})
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, skinds.RUN_KIND)
    monkeypatch.setenv(skinds.STUDY_ENV, "1")
    monkeypatch.setenv(skinds.STUDY_USERS_ENV, ADMIN["user_id"])
    # production order (api/routers/uct_agent.py _wire_catalog_guide): the dates validator, then the kind's check
    V._VALIDATORS["study.run"] = [*V._VALIDATORS.get("study.run", []), V.kind_validator("study.run", gw.model_check)]


def _study_op(plan):
    return {"action": "study.run", "target": "stockData", "args": {"plan": json.dumps(plan)}}


def _v1(*plans):
    c = caller_of(*[_resp(env("apply", ops=[_study_op(p)], reply="Running that study.")) for p in plans])
    with turn.guide_caller(ADMIN):
        return turn.run_turn(message="event study entering on the event day's close", context=CTX, history=[],
                             capabilities=[STUDY_CAP], caller=c)


def test_8b_v1_a_plan_repaired_off_the_event_close_says_the_entry_changed(armed):
    out = _v1(plan_8a(), plan_8a(entry=None))
    assert "plan.entry_after_close" in out["usage"]["validation"] and out["usage"].get("knowability_told") == [V.ENTRY_LATE]
    # a study's reply is UCT's local notice (the model's own words on a data read are never shown): flagged, and
    # recognised as UCT's words when the turn is replayed
    assert out["envelope"]["reply"] == V.ENTRY_CHANGED and out["envelope"].get("local_notice") is True
    assert out["envelope"]["reply"] in turn.LOCAL_NOTICES


@pytest.mark.parametrize("plans", [(plan_8a(entry=None),), (plan_8a(), plan_8a())], ids=["never_asked", "still_refused"])
def test_8b_v1_no_entry_line_unless_the_entry_really_changed(armed, plans):
    out = _v1(*plans)
    assert V.ENTRY_CHANGED not in out["envelope"]["reply"] and not out["usage"].get("knowability_told")


def _use(plan, uid):
    return {"id": uid, "name": turn_v2.tool_name("study.run"), "input": {"target": "stockData", "args": {"plan": json.dumps(plan)}}}


def test_8b_v2_a_study_resent_without_the_event_close_says_the_entry_changed(armed):
    with turn.guide_caller(ADMIN):
        state = turn_v2._start("event study entering on the event day's close", CTX, [], [STUDY_CAP], None, None, None, None, None)
        assert turn_v2._prepare(state, _use(plan_8a(), "tu1"), None)[0] == "result"          # the tool error with the fix
        got = turn_v2._prepare(state, _use(plan_8a(entry=None), "tu2"), None)
    assert got[0] == "step" and state.get("knowability_told") == [V.ENTRY_LATE]
    step = got[3]
    step.update({"id": "s1", "status": "query"})
    state["steps"].append(step)
    assert turn_v2._final(state, "Here is the study.")["envelope"]["reply"].endswith(V.ENTRY_CHANGED)


def test_8b_v2_no_entry_line_when_no_entry_was_refused(armed):
    with turn.guide_caller(ADMIN):
        state = turn_v2._start("event study", CTX, [], [STUDY_CAP], None, None, None, None, None)
        got = turn_v2._prepare(state, _use(plan_8a(entry=None), "tu1"), None)
    assert got[0] == "step" and not state.get("knowability_told")
    state["steps"].append({**got[3], "id": "s1", "status": "query"})
    assert V.ENTRY_CHANGED not in turn_v2._final(state, "Here is the study.")["envelope"]["reply"]


# ── SO-1 after-measure (2026-12-06): a repaired SPLIT was silent too (an unsplit card, or a split never asked for) ──

def _p10_no_split():
    p = plan_10()
    p["nodes"][2]["args"].pop("split")
    return p


def _p10_other_split():
    p = plan_10()
    p["nodes"][2] = {"id": "n3", "op": "values_at", "in": {"s": {**BR, "field": "pct_above_200sma"}, "at": "$n1"}, "args": {}}
    p["nodes"] += [{"id": "n4", "op": "join", "in": {"a": "$n2", "b": "$n3"}, "args": {"on": "date"}},
                   {"id": "n5", "op": "stats", "in": {"t": "$n4"},
                    "args": {"of": "close.20s", "split": {"s": "pct_above_200sma", "op": "gt", "v": 50}}}]
    p["show"] = {"tables": ["$n4", "$n5"], "summary": "stats.v1"}
    return p


@pytest.mark.parametrize("repair", [_p10_no_split, _p10_other_split], ids=["split_dropped", "other_split"])
def test_10_v1_a_split_repaired_away_says_the_asked_split_was_not_made(armed, repair):
    out = _v1(plan_10(), repair())
    assert out["usage"].get("knowability_told") == [V.SPLIT_LATE]
    assert out["envelope"]["reply"] == V.SPLIT_NOT_MADE and out["envelope"].get("local_notice") is True
    assert out["envelope"]["reply"] in turn.LOCAL_NOTICES


def test_10_v1_no_split_line_while_the_split_is_still_refused(armed):
    out = _v1(plan_10(), plan_10())
    assert V.SPLIT_NOT_MADE not in out["envelope"]["reply"] and not out["usage"].get("knowability_told")


def test_both_lines_in_order_when_both_were_repaired(armed):
    """plan.validate names ONE refusal at a time: a plan with both reaches the repair round as entry_after_close."""
    assert V.knowability_lines([V.SPLIT_LATE, V.ENTRY_LATE]) == [V.ENTRY_CHANGED, V.SPLIT_NOT_MADE]
    assert f"{V.ENTRY_CHANGED} {V.SPLIT_NOT_MADE}" in turn.LOCAL_NOTICES
    assert turn.local_notice_with_told(None, {"knowability_told": [V.SPLIT_LATE, V.ENTRY_LATE]}) == f"{V.ENTRY_CHANGED} {V.SPLIT_NOT_MADE}"


def test_no_line_claims_a_change_when_the_repaired_study_is_still_refused(armed):
    """entry fixed, but the outcome split kept: the study will NOT run (its route refusal says why), so no line may say
    "the study starts at the next session's close"."""
    both = plan_10()
    both["nodes"][1]["args"]["entry"] = "event_close"
    out = _v1(both, plan_10())
    assert out["usage"]["validation_unrepaired"] == [V.SPLIT_LATE] and not out["usage"].get("knowability_told")
    assert V.ENTRY_CHANGED not in out["envelope"]["reply"]


def test_10_v2_a_study_resent_without_the_outcome_split_says_so(armed):
    with turn.guide_caller(ADMIN):
        state = turn_v2._start("split by whether SPY was up 20 sessions later", CTX, [], [STUDY_CAP], None, None, None, None, None)
        assert turn_v2._prepare(state, _use(plan_10(), "tu1"), None)[0] == "result"
        got = turn_v2._prepare(state, _use(_p10_no_split(), "tu2"), None)
    assert got[0] == "step" and state.get("knowability_told") == [V.SPLIT_LATE]
    state["steps"].append({**got[3], "id": "s1", "status": "query"})
    assert turn_v2._final(state, "Here is the study.")["envelope"]["reply"].endswith(V.SPLIT_NOT_MADE)


def test_the_split_fix_never_invites_a_split_the_member_did_not_ask_for():
    assert P.SPLIT_HINT.startswith("Remove the split") and "ONLY when the member asked" in P.SPLIT_HINT


def test_v1_no_line_when_the_repair_swapped_the_study_for_another_lookup(armed):
    """the repaired plan holds another local lookup (breadth.show), no study: no study line may be added to its notice."""
    from tests.test_uct_agent_breadth import BREADTH_OP, CAPS as BCAPS, CTX as BCTX
    c = caller_of(_resp(env("apply", ops=[_study_op(plan_8a())], reply="x")), _resp(env("apply", ops=[BREADTH_OP], reply="x")))
    with turn.guide_caller(ADMIN):
        out = turn.run_turn(message="breadth after the events", context={**BCTX, **CTX}, history=[],
                            capabilities=[STUDY_CAP, *BCAPS], caller=c)
    assert [o["action"] for o in out["envelope"]["ops"]] == ["breadth.show"]
    assert V.ENTRY_CHANGED not in (out["envelope"]["reply"] or "") and not out["usage"].get("knowability_told")


def test_v2_no_line_while_the_resent_study_is_still_refused(armed):
    """v2: refused for the entry, resent with the entry fixed but the outcome split kept: still refused, so not told."""
    both = plan_10()
    both["nodes"][1]["args"]["entry"] = "event_close"
    with turn.guide_caller(ADMIN):
        state = turn_v2._start("x", CTX, [], [STUDY_CAP], None, None, None, None, None)
        assert turn_v2._prepare(state, _use(both, "tu1"), None)[0] == "result"
        turn_v2._prepare(state, _use(plan_10(), "tu2"), None)
    assert not state.get("knowability_told")


# ── AUDIT-2 NO-GO on 6e52cab858d: N7 / N9 survived ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("status", ["refused", "failed", "proposed", "timeout"])
def test_v2_no_told_line_when_the_repaired_study_did_not_run(armed, status):
    """N7: the study was repaired off the event close, then DECLINED (refused by the member / never approved), FAILED
    at run, or never came back: nothing ran, so no line may say what the study did."""
    with turn.guide_caller(ADMIN):
        state = turn_v2._start("event study entering on the event day's close", CTX, [], [STUDY_CAP], None, None, None, None, None)
        turn_v2._prepare(state, _use(plan_8a(), "tu1"), None)
        got = turn_v2._prepare(state, _use(plan_8a(entry=None), "tu2"), None)
    assert state.get("knowability_told") == [V.ENTRY_LATE]               # repaired: the line WOULD be due
    state["steps"].append({**got[3], "id": "s1", "status": status})
    assert V.ENTRY_CHANGED not in turn_v2._final(state, "No study ran.")["envelope"]["reply"]


def test_v2_no_told_line_without_any_study_step(armed):
    with turn.guide_caller(ADMIN):
        state = turn_v2._start("x", CTX, [], [STUDY_CAP], None, None, None, None, None)
    state["knowability_told"] = [V.ENTRY_LATE, V.SPLIT_LATE]
    reply = turn_v2._final(state, "Nothing to run.")["envelope"]["reply"]
    assert V.ENTRY_CHANGED not in reply and V.SPLIT_NOT_MADE not in reply


def test_a_fixed_notice_and_a_told_line_are_both_shown_notice_first():
    """N9: another fixed notice never crowds out the told line (or the reverse)."""
    got = turn.local_notice_with_told(turn.STUDY_DATES_NOT_DONE, {"knowability_told": [V.ENTRY_LATE]})
    assert got == f"{turn.STUDY_DATES_NOT_DONE} {V.ENTRY_CHANGED}" and got in turn.LOCAL_NOTICES


def test_v1_dates_not_done_and_entry_changed_both_reach_the_member(armed):
    """N9 through the real turn: the member names dates the plan never carries (STUDY_DATES_NOT_DONE) AND the event-close
    entry is repaired: both fixed lines, the dates notice first."""
    c = caller_of(*[_resp(env("apply", ops=[_study_op(p)], reply="x")) for p in (plan_8a(), plan_8a(entry=None))])
    with turn.guide_caller(ADMIN):
        out = turn.run_turn(message="event study since 2015, entering on the event day's close", context=CTX,
                            history=[], capabilities=[STUDY_CAP], caller=c)
    assert out["usage"].get("study_dates") == "unbounded" and out["usage"].get("knowability_told") == [V.ENTRY_LATE]
    assert out["envelope"]["reply"] == f"{turn.STUDY_DATES_NOT_DONE} {V.ENTRY_CHANGED}"
    assert out["envelope"].get("local_notice") is True
