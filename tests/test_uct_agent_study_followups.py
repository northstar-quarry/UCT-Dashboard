"""Research-quality follow-ups (AUDIT-2 GO on #3864, 12-04, non-blocking):
  (1) the card states ALIGN_SPLIT (and every step-bound alignment rule) only for a step that RAN; a refused split
      groups nothing, so its rule is never claimed;
  (2) the JOIN_RULE guide clause: a split must be known at the event (never an outcome);
  (3) a member caveat when events were SELECTED by an outcome (a filter / exclude reading a column measured after the
      event) before the statistics.
Invented data only (the multi suite's fixture world).
"""
from __future__ import annotations

import pytest
from tests._study_fixtures import refused_before_and_at_run

from api.services.uct_agent.study import display as D
from api.services.uct_agent.study import guide
from api.services.uct_agent.study import present
from api.services.uct_agent.study.ops import OPS, Table

from tests.test_uct_agent_study_multi import PROBE, SPY_CLOSE, SPY_DAY, NH, _rec, _regime_plan, _run, fworld, world  # noqa: F401
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")


def _research(norm, res):
    return present.for_member(res, norm, res["tables"])["answer"]["research"]


# ── (1) a rule is stated only for a step that ran ─────────────────────────────────────────────────────────────

def test_a_refused_split_is_never_stated_as_applied(fworld):
    res, _rec3 = refused_before_and_at_run(PROBE, "n3", "split_after_event")   # SO-1: before, and at run time
    assert present.ALIGN_SPLIT not in _research(PROBE, res)["alignment"]


def test_a_split_that_ran_is_stated(fworld):
    plan = {**PROBE, "nodes": PROBE["nodes"][:2] + [
        {"id": "n3", "op": "values_at", "in": {"s": NH, "at": "$n1"}, "args": {}},
        {"id": "n4", "op": "join", "in": {"a": "$n2", "b": "$n3"}, "args": {"on": "date"}},
        {"id": "n5", "op": "stats", "in": {"t": "$n4"},
         "args": {"of": "close.20s", "split": {"s": "net_new_high_low", "op": "gt", "v": 0}}}],
        "show": {"tables": ["$n4", "$n5"], "summary": "stats.v1"}}
    norm, res = _run(plan)
    assert _rec(res, "n5")["status"] == "ok", _rec(res, "n5")
    al = _research(norm, res)["alignment"]
    assert present.ALIGN_SPLIT in al and present.ALIGN_VALUES_AT in al


def test_without_step_records_the_plan_alone_still_names_its_rules():
    # the pure form (no run): what the plan would use, unchanged
    assert present.ALIGN_SPLIT in present.alignment_lines(_regime_plan())


def test_a_refused_values_at_is_never_stated_as_applied():
    plan = _regime_plan()
    nodes = [{"id": n["id"], "op": n["op"], "status": "refused" if n["op"] == "values_at" else "ok"}
             for n in plan["nodes"]]
    al = present.alignment_lines(plan, nodes)
    assert present.ALIGN_VALUES_AT not in al
    ok = [{**n, "status": "ok"} for n in nodes]
    assert present.ALIGN_VALUES_AT in present.alignment_lines(plan, ok)


# ── (2) the guide says a split must be known at the event ─────────────────────────────────────────────────────

def test_the_join_rule_says_a_split_must_be_known_at_the_event():
    assert guide.SPLIT_KNOWN in guide.JOIN_RULE
    assert "known on each event's own session" in guide.SPLIT_KNOWN and "outcome" in guide.SPLIT_KNOWN


# ── (3) select-on-outcome ─────────────────────────────────────────────────────────────────────────────────────

def _outcome_table():
    cols = [{"key": "date", "type": "date", "role": "event"},
            {"key": "fwd", "type": "percent", "source": ("massive", "bars"), "after_event": True},
            {"key": "regime", "type": "number", "source": ("massive", "bars")}]
    rows = [{"date": f"2020-01-{i + 2:02d}", "fwd": float(i - 3), "regime": float(i % 2)} for i in range(8)]
    return Table(type="table", columns=cols, rows=rows, sources=frozenset({("massive", "bars")}), meta={})


@pytest.mark.parametrize("op", ["filter", "exclude"])
def test_a_filter_on_an_outcome_is_counted(op):
    r = OPS[op].run({"t": _outcome_table()}, {"where": {"s": "fwd", "op": "gt", "v": 0}}, {})
    assert r.counts["on_outcome"] == 1


@pytest.mark.parametrize("op", ["filter", "exclude"])
def test_a_filter_known_at_the_event_is_not(op):
    r = OPS[op].run({"t": _outcome_table()}, {"where": {"s": "regime", "op": "gt", "v": 0}}, {})
    assert "on_outcome" not in r.counts


def test_a_study_selected_by_its_outcome_says_so(fworld):
    plan = {**PROBE, "nodes": PROBE["nodes"][:2] + [
        {"id": "n3", "op": "filter", "in": {"t": "$n2"}, "args": {"where": {"s": "close.20s", "op": "gt", "v": 0}}},
        {"id": "n4", "op": "stats", "in": {"t": "$n3"}, "args": {"of": "close.20s"}}],
        "show": {"tables": ["$n3", "$n4"], "summary": "stats.v1"}}
    norm, res = _run(plan)
    assert _rec(res, "n3")["status"] == "ok", _rec(res, "n3")
    cav = _research(norm, res)["caveats"]
    assert D.SELECTED_ON_OUTCOME in cav
    assert cav[-1].startswith("Descriptive, not predictive")


def test_a_study_not_selected_by_its_outcome_has_no_such_caveat(fworld):
    norm, res = _run({**PROBE, "nodes": PROBE["nodes"][:2] + [
        {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "close.20s"}}],
        "show": {"tables": ["$n2", "$n3"], "summary": "stats.v1"}})
    assert D.SELECTED_ON_OUTCOME not in _research(norm, res)["caveats"]


def test_the_caveat_is_value_free_and_fits_the_card():
    assert not any(ch.isdigit() for ch in D.SELECTED_ON_OUTCOME)
    assert len(D.SELECTED_ON_OUTCOME) <= present.STUDY_MAX_FACT_CHARS


# ── master's small_below and the selected-on-outcome flag, one caveats() (rebuilt on master, 2026-12-05) ──

def _summ(n):
    return [{"stats": {"n": n, "median": 1.0}, "col": {"key": "close.20s"}, "total": n}]


def test_a_calendar_sized_small_sample_and_an_outcome_selection_are_both_stated_once():
    cav = D.caveats(_summ(20), None, None, small_below=D.MODEST_SAMPLE, selected_on_outcome=True)
    assert sum(x.startswith("Small sample") for x in cav) == 1
    assert cav.count(D.SELECTED_ON_OUTCOME) == 1
    assert cav[-1].startswith("Descriptive, not predictive")
    assert D.SELECTED_ON_OUTCOME not in D.caveats(_summ(20), None, None, small_below=D.MODEST_SAMPLE)
    assert not any(x.startswith("Small sample") for x in D.caveats(_summ(20), None, None, selected_on_outcome=True))


def test_a_selection_step_that_did_not_finish_states_no_selection(fworld):
    # the caveat describes what a step DID: a record that did not finish ok never states it, whatever it carries
    plan = {**PROBE, "nodes": PROBE["nodes"][:2] + [
        {"id": "n3", "op": "filter", "in": {"t": "$n2"}, "args": {"where": {"s": "close.20s", "op": "gt", "v": 0}}},
        {"id": "n4", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "close.20s"}}],
        "show": {"tables": ["$n2", "$n4"], "summary": "stats.v1"}}
    norm, res = _run(plan)
    assert _rec(res, "n3")["counts"].get("on_outcome")
    assert D.SELECTED_ON_OUTCOME in _research(norm, res)["caveats"]
    for n in res["nodes"]:
        if n["id"] == "n3":
            n["status"] = "refused"
    assert D.SELECTED_ON_OUTCOME not in _research(norm, res)["caveats"]
