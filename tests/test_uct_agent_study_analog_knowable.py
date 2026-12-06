"""KNOWABILITY for ANALOG studies (2026-12-05, after #3933): `similar` picks its sessions from breadth.

Every dataset `similar` accepts is published after the close: UCT breadth (generic features) and the Breadth Monitor's
held analogues (preset analogs.breadth, worked out from the same breadth measures). A session is only known to be
"like today" once its breadth is published, so what followed it on a series known AT the close (price) is measured from
the NEXT session's close, as #3933 does for forward / event_study (the same rule, catalog.known_after_close via
series_ops.entry_rule). An explicit event_close is refused with the reason; a fwd series published after the close
too (breadth) keeps the session's own close. The research block says so in its session-matching line.

Invented data only (the series suite's breadth and SPY)."""
from __future__ import annotations

import math

import pytest

from api.services.uct_agent.study import catalog
from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import present
from api.services.uct_agent.study import today as T
from api.services.uct_agent.study.ops import Table
from api.services.uct_agent.study.ops import series_ops as SO

from tests.test_uct_agent_study_analogs import US, analog_plan
from tests.test_uct_agent_study_series import SPY_CLOSE, world  # noqa: F401 — fixture used by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

H = 20


def _exec(plan, turn="t-ak"):
    norm, why = P.validate(plan)
    assert why is None, why
    return norm, X.run(norm, user_id=7, turn_id=turn)


def _cal():
    return T.calendar_through(T.latest_completed_session())


def _spy(norm_turn="t-ak-spy"):
    norm, res = _exec({"v": 1, "nodes": [{"id": "n1", "op": "read", "in": {"s": SPY_CLOSE}, "args": {}}],
                       "show": {"tables": ["$n1"], "summary": "tables.v1"}}, norm_turn)
    return {r["date"]: r["close"] for r in res["tables"]["n1"].rows if isinstance(r.get("close"), (int, float))}


# ── the catalog: both datasets similar reads are known after the close ─────────────────────────────────────────

def test_every_dataset_similar_accepts_is_known_after_the_close():
    reg = catalog.registry()
    takes = [i for i in reg.ids() if "similar" in reg.get(i).ops]
    assert sorted(takes) == ["analogs.breadth", "breadth.daily"]
    assert all(reg.get(i).known_after_close for i in takes)


def test_the_held_preset_measured_on_price_enters_at_the_next_close():
    held = Table(type="table", columns=[{"key": "date", "type": "date"}], rows=[], ordered=True,
                 meta={"datasets": {"analogs.breadth": {}}})
    px = Table(type="table", columns=[{"key": "date", "type": "date"}], rows=[], ordered=True,
               meta={"datasets": {"price.daily": {}}})
    mode, rule = SO.entry_rule({}, px, held)
    assert mode == "next_close" and rule == {"after_close": ["UCT breadth analogues"], "entry": "next_close"}


# ── a searched analog study ──────────────────────────────────────────────────────────────────────────────────

def test_what_followed_a_breadth_analog_on_spy_starts_at_the_next_close(world):
    _norm, res = _exec(analog_plan())
    rec = res["nodes"][0]
    assert rec["status"] == "ok", rec
    t = res["tables"]["n1"]
    cal, px = _cal(), _spy()
    assert t.rows
    for r in t.rows:
        assert r["entry"] == cal[cal.index(r["date"]) + 1]
        e = r["entry"]
        if r.get(f"close.{H}s") is not None:
            assert math.isclose(r[f"close.{H}s"], (px[cal[cal.index(e) + H]] / px[e] - 1) * 100, rel_tol=1e-12)
    assert t.meta["entry_rule"] == {"after_close": ["UCT breadth"], "entry": "next_close"}
    assert rec["counts"]["entry_after_close"] == ["UCT breadth"]


def test_an_explicit_event_close_on_an_analog_study_is_refused_with_the_reason(world):
    # SO-1 (2026-12-06): refused BEFORE anything runs (plan.validate: the repair round sees it), in the run-time words
    _norm, why = P.validate(analog_plan({"entry": "event_close"}))
    assert why["code"] == "entry_after_close" and "UCT breadth is published after the close" in why["detail"], why
    # the run-time check stays the backstop: a plan that reached exec unvalidated is refused there, in the same words
    plan = analog_plan({"entry": "event_close"})
    plan["show"] = {"tables": ["$n1"], "summary": "similar.v1"}
    res = X.run(plan, user_id=7, turn_id="t-ak-backstop")
    rec = res["nodes"][0]
    assert rec["status"] == "refused" and rec["code"] == "entry_after_close", rec
    assert why["detail"] == f"step n1: {rec['detail']}"


def test_an_explicit_next_close_is_the_same_as_the_default(world):
    _a, ra = _exec(analog_plan(), "t-ak-a")
    _b, rb = _exec(analog_plan({"entry": "next_close"}), "t-ak-b")
    assert ra["tables"]["n1"].rows == rb["tables"]["n1"].rows


def test_what_followed_on_breadth_itself_keeps_the_sessions_own_close(world):
    p = analog_plan({"kind": "change"})
    p["nodes"][0]["in"]["fwd"] = {**US, "field": "pct_above_50sma"}
    _norm, res = _exec(p)
    assert res["nodes"][0]["status"] == "ok", res["nodes"][0]
    rows = res["tables"]["n1"].rows
    assert rows and all(r["entry"] == r["date"] for r in rows)
    assert "entry_rule" not in res["tables"]["n1"].meta


def test_the_answer_states_the_next_close_entry(world):
    norm, res = _exec(analog_plan())
    al = present.research(norm, res["nodes"], res["tables"])["alignment"]
    assert present.ALIGN_SESSION + present.ALIGN_AFTER_CLOSE.format(src="UCT breadth") in al


def test_the_guide_tells_the_model_to_leave_the_analog_entry_out():
    from api.services.uct_agent.study import guide
    assert "Leave forward / event_study / similar entry out" in guide.JOIN_RULE
