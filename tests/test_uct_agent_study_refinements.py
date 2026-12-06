"""Research follow-ups as STRUCTURED edits of the replayed plan (owner, 2026-12-05: "same thing but for QQQ", "now do
it for 20 days", "what about since 2010", "compare that with the Nasdaq").

R2 replays the prior study's validated plan (<prior_request>, plan.skeleton). A follow-up is one structured change of
that plan per kind (guide.REFINE_RULE): the measured series' key, the horizons AND the columns named after them, the
top-level dates, or the same outcome step over another series at the same events. Every edit below starts from the
REPLAYED plan, goes through plan.validate and runs, and the answer must show the change.

ROOT CAUSES found by these generated refinements over six study types (failing first):
  1. HORIZON: a horizon is written twice (the outcome step's horizons and the column names later steps read: stats of
     "close.5s"). An edit of one passed validate and failed at RUN time (unknown_column), after the repair round.
     Fix: plan.validate refuses a horizon column its input step does not make, naming the ones it does.
  2. COMPARE: a second outcome step over another series at the same events ran, but the research summary held only the
     first outcome table, unlabelled: the comparison never reached the answer. Fix: present.compared_steps; every row
     named by its series; a row the cap cuts is stated, never dropped.
  3. COMPARE (calendar): the same calendar rule over a second series was refused as a second event rule
     (one_event_rule), whose reason (disclosure lines adding up) does not hold for one rule stated once. Fix: a rule is
     its args.
Invented fixtures (the series world); QQQ reads the same made-up walk. No real market value.
"""
from __future__ import annotations

import copy
import json

import pytest

from api.services.market_intel import price_reads
from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import guide
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import present
from api.services.uct_agent.study.display import MAX_SUMMARY_ROWS
from tests.test_uct_agent_study_series import _spy_bars, world  # noqa: F401 — fixture used by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name

pytestmark = pytest.mark.usefixtures("study_datasets_listed")


def _px(sym, field="close"):
    return {"ds": "price.daily", "key": {"symbol": sym}, "field": field}


BR = {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"}
BR3 = {**BR, "field": ["pct_above_50sma", "pct_above_200sma", "net_new_high_low"]}
H = [{"sessions": 5}, {"sessions": 10}]

#: six study types, model-shaped (the guide's shapes), each firing in the fixture world
BASES = {
    "drops_forward_stats": {"v": 1, "dates": {"from": "2015"}, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": _px("SPY", "day_pct")}, "args": {"cond": {"s": "x", "op": "lte", "v": -3}}},
        {"id": "n2", "op": "forward", "in": {"s": _px("SPY"), "at": "$n1"}, "args": {"horizons": H, "kind": "return"}},
        {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": ["close.5s", "close.10s"]}}],
        "show": {"tables": ["$n2", "$n3"], "summary": "stats.v1"}},
    "breadth_forward": {"v": 1, "dates": {"from": "2015"}, "nodes": [
        {"id": "n1", "op": "find", "in": {"b": BR}, "args": {"cond": {"s": "b", "op": "cross_below", "v": 30}}},
        {"id": "n2", "op": "forward", "in": {"s": _px("SPY"), "at": "$n1"}, "args": {"horizons": H, "kind": "return"}}],
        "show": {"tables": ["$n2"], "summary": "tables.v1"}},
    "event_study": {"v": 1, "dates": {"from": "2015"}, "nodes": [
        {"id": "n1", "op": "find", "in": {"b": BR}, "args": {"cond": {"s": "b", "op": "cross_below", "v": 30}}},
        {"id": "n2", "op": "event_study", "in": {"s": _px("SPY"), "at": "$n1"}, "args": {"horizons": H}}],
        "show": {"tables": ["$n2"], "summary": "event_study.v1"}},
    "seasonality_window": {"v": 1, "dates": {"from": "2015"}, "nodes": [
        {"id": "n1", "op": "calendar_events", "in": {"s": _px("SPY")}, "args": {"rule": "first_sessions", "n": 5, "of": "month"}},
        {"id": "n2", "op": "stats", "in": {"t": "$n1"}, "args": {"of": "close.window"}}],
        "show": {"tables": ["$n1", "$n2"], "summary": "stats.v1"}},
    "seasonality_forward": {"v": 1, "dates": {"from": "2015"}, "nodes": [
        {"id": "n1", "op": "calendar_events", "in": {"s": _px("SPY")}, "args": {"rule": "first_sessions", "n": 1, "of": "month"}},
        {"id": "n2", "op": "forward", "in": {"s": _px("SPY"), "at": "$n1"}, "args": {"horizons": H, "kind": "return"}},
        {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "close.5s"}}],
        "show": {"tables": ["$n2", "$n3"], "summary": "stats.v1"}},
    "analogs": {"v": 1, "dates": {"from": "2015"}, "nodes": [
        {"id": "n1", "op": "similar", "in": {"a": BR3}, "args": {"ref": "today", "top_n": 10}},
        {"id": "n2", "op": "forward", "in": {"s": _px("SPY"), "at": "$n1"}, "args": {"horizons": H, "kind": "return"}}],
        "show": {"tables": ["$n1", "$n2"], "summary": "similar.v1"}},
}
MEASURED = ("forward", "event_study", "calendar_events", "backward")


@pytest.fixture()
def two(world, monkeypatch):
    monkeypatch.setattr(price_reads, "_load_bars", lambda sym, max_bars=None: (
        _spy_bars(world.price_first, world.price_last, world.drops) if sym in ("SPY", "QQQ", "DIA") else []))
    return world


def replayed(plan):
    """What a follow-up turn sees: the prior plan as R2 replays it (validated, normalised)."""
    sk = P.skeleton(plan)
    assert sk and "nodes" in sk["args"]["plan"], sk
    return copy.deepcopy(sk["args"]["plan"])


# ── the structured edits, one per refinement kind (guide.REFINE_RULE, as a model would apply it) ─────────────────

def edit_symbol(p, to="QQQ"):
    measured = {n["in"]["s"]["key"].get("symbol") for n in p["nodes"] if n["op"] in MEASURED
                and isinstance(n["in"].get("s"), dict)}

    def walk(x):
        if isinstance(x, dict):
            if isinstance(x.get("key"), dict) and x["key"].get("symbol") in measured:
                x["key"]["symbol"] = to
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
    walk(p["nodes"])
    return p


def edit_horizon(p, sessions=20, rename=True):
    for n in p["nodes"]:
        hs = n["args"].get("horizons")
        if hs:
            old = [f"{list(h.values())[0]}{ {'sessions': 's', 'days': 'd', 'months': 'm'}[list(h)[0]]}" for h in hs]
            n["args"]["horizons"] = [{"sessions": sessions}]
            if rename:
                for m in p["nodes"]:
                    of = m["args"].get("of")
                    if isinstance(of, str) and of.split(".")[-1] in old:
                        m["args"]["of"] = f"{of.rsplit('.', 1)[0]}.{sessions}s"
                    elif isinstance(of, list):
                        m["args"]["of"] = list(dict.fromkeys(
                            f"{k.rsplit('.', 1)[0]}.{sessions}s" if k.split(".")[-1] in old else k for k in of))
        elif n["op"] == "calendar_events" and "n" in n["args"] and not any(m["args"].get("horizons") for m in p["nodes"]):
            n["args"]["n"] = 3          # a window rule's own length (first_sessions takes 1 to 10)
    return p


def edit_dates(p, frm="2010"):
    p["dates"] = {"from": frm}
    return p


def edit_compare(p, to="QQQ"):
    ids = {n["id"] for n in p["nodes"]}
    new_id = next(f"n{i}" for i in range(1, 99) if f"n{i}" not in ids)
    out = next(n for n in reversed(p["nodes"]) if n["op"] in MEASURED)
    o = copy.deepcopy(out)
    o["id"] = new_id
    o["in"]["s"] = {**o["in"]["s"], "key": {"symbol": to}}
    p["nodes"].append(o)
    p["show"]["tables"] = list(p["show"]["tables"]) + [f"${new_id}"]
    return p


EDITS = {"symbol": edit_symbol, "horizon": edit_horizon, "dates": edit_dates, "compare": edit_compare}


def _run(plan, turn):
    norm, why = P.validate(plan)
    assert why is None, why
    res = X.run(norm, user_id=7, turn_id=turn)
    bad = [(n["id"], n["status"], n.get("code")) for n in res["nodes"] if n["status"] != "ok"]
    assert not bad, bad
    r = present.research(norm, res["nodes"], res["tables"], res.get("window"))
    assert r is not None and r.get("summary"), r
    return norm, res, r


def _measures(r):
    return [row["measure"] for row in r["summary"]["rows"]]


@pytest.mark.parametrize("kind", list(EDITS))
@pytest.mark.parametrize("base", list(BASES))
def test_each_refinement_of_each_study_type_validates_runs_and_shows(two, base, kind):
    norm, res, r = _run(EDITS[kind](replayed(BASES[base])), f"t-ref-{base}-{kind}")
    blob = json.dumps(r)
    if kind == "symbol":
        assert "SPY" not in json.dumps(norm["nodes"]) and "QQQ" in json.dumps(norm["nodes"])
    elif kind == "horizon":
        if any(n["args"].get("horizons") for n in norm["nodes"]):
            assert any("20 sessions" in m for m in _measures(r)), _measures(r)
            assert not any("5 sessions" in m or "10 sessions" in m for m in _measures(r)), _measures(r)
        else:
            assert next(n for n in norm["nodes"] if n["op"] == "calendar_events")["args"]["n"] == 3
    elif kind == "dates":
        assert r["window"]["first"] >= "2010-01-01" and "2010" in r["window"]["text"]
    else:
        ms = _measures(r)
        assert any(m.startswith("SPY: ") for m in ms) and any(m.startswith("QQQ: ") for m in ms), ms
        assert present.COMPARED_LINE.format(names="SPY and QQQ") in r["alignment"], r["alignment"]
    assert "Compared at the same events" not in blob or kind == "compare"


# ── root cause 1: a horizon is written twice ─────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("base", ["drops_forward_stats", "seasonality_forward"])
def test_a_horizon_edit_that_leaves_the_old_column_is_refused_before_it_runs(two, base):
    p = edit_horizon(replayed(BASES[base]), rename=False)
    _norm, why = P.validate(p)
    assert why and why["code"] == "bad_args", why
    assert "'close.5s' is not a column of step n2: its horizon columns are close.20s" in why["detail"]
    assert "a changed horizon renames it" in why["detail"]


def test_a_window_rule_has_no_horizon_columns_and_says_so(two):
    p = replayed(BASES["seasonality_window"])
    p["nodes"][1]["args"]["of"] = "close.5s"
    _norm, why = P.validate(p)
    assert why["code"] == "bad_args" and "makes no horizon columns" in why["detail"] and "close.window" in why["detail"]


def test_event_study_columns_are_its_ret_exit_and_outcome_per_horizon(two):
    p = replayed(BASES["event_study"])
    p["nodes"].append({"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "ret.20s"}})
    _norm, why = P.validate(p)
    assert why and "ret.10s, ret.5s" in why["detail"], why
    p["nodes"][2]["args"]["of"] = "ret.10s"
    assert P.validate(p)[1] is None


def test_a_reference_through_a_filter_reads_the_outcome_steps_columns(two):
    p = replayed(BASES["drops_forward_stats"])
    p["nodes"].insert(2, {"id": "n4", "op": "filter", "in": {"t": "$n2"},
                          "args": {"where": {"s": "close.5s", "op": "gt", "v": 0}}})
    p["nodes"][3]["in"]["t"] = "$n4"
    p["nodes"][3]["args"]["of"] = "close.20s"
    _norm, why = P.validate(p)
    assert why and "'close.20s' is not a column of step n4" in why["detail"], why


def test_no_claim_where_the_columns_are_not_known_from_the_plan(two):
    """A non-horizon column, or an input whose columns the plan does not fix (a join), is never refused here."""
    p = replayed(BASES["drops_forward_stats"])
    p["nodes"][2]["args"]["of"] = "run_len"
    assert P.validate(p)[1] is None or "horizon columns" not in P.validate(p)[1]["detail"]
    assert P.horizon_column_refusal("n9", {"t": "$n1"}, ("close.5s",), {"n1": None}) is None


# ── root causes 2 and 3: a comparison reaches the answer ──────────────────────────────────────────────────────

def test_the_same_calendar_rule_over_a_second_series_is_one_rule(two):
    p = edit_compare(replayed(BASES["seasonality_window"]))
    assert P.validate(p)[1] is None
    other = copy.deepcopy(p)
    other["nodes"][-1]["args"] = {"rule": "month", "month": 12}
    _norm, why = P.validate(other)
    assert why["code"] == "one_event_rule" and "repeat the same calendar rule over it" in why["detail"]


def test_a_comparison_names_every_row_by_its_series(two):
    _norm, _res, r = _run(edit_compare(replayed(BASES["breadth_forward"])), "t-ref-cmp")
    ms = _measures(r)
    assert ms[:2] == ["SPY: " + m.split(": ", 1)[1] for m in ms[:2]]
    assert [m for m in ms if m.startswith("QQQ: ")], ms


def test_one_series_alone_is_not_relabelled(two):
    _norm, _res, r = _run(replayed(BASES["breadth_forward"]), "t-ref-one")
    assert not any(m.startswith("SPY: ") for m in _measures(r))
    assert not any("Compared at the same events" in a for a in r["alignment"])


def test_rows_past_the_cap_are_stated_never_dropped(two):
    p = replayed(BASES["breadth_forward"])
    hs = [{"sessions": n} for n in (1, 2, 3, 5, 10, 20)]
    p["nodes"][1]["args"]["horizons"] = hs
    for sym in ("QQQ", "DIA"):
        p = edit_compare(p, sym)
    _norm, _res, r = _run(p, "t-ref-cap")
    assert len(r["summary"]["rows"]) == MAX_SUMMARY_ROWS
    cut = [c for c in r["caveats"] if "of the compared series are in their tables only" in c]
    assert cut and cut[0].startswith("6 measure(s)"), r["caveats"]


def test_the_guide_maps_each_refinement_kind_to_its_edit():
    rule = guide.REFINE_RULE
    for words in ("copy THAT plan and change only what was asked", "never write a new plan from scratch",
                  "its key in the series refs", "AND every column named after them", "the top-level \"dates\"",
                  "add the same outcome step over that series"):
        assert words in rule, words
    assert guide.REFINE_RULE in guide.guide_lines() or not guide.enabled()


# ── review pins (AUDIT #4009 P6, P7, P8): only the SAME events are "compared", and each series is named once ─────

def _outcome_tables(monkeypatch, ids):
    from api.services.uct_agent.study import display as D
    monkeypatch.setattr(D, "outcome_columns", lambda t: ["close.5s"])     # every listed step shows an outcome column
    return {i: object() for i in ids}


def test_p7_a_second_outcome_at_different_events_is_not_compared(two, monkeypatch):
    """Two forward steps at DIFFERENT finds ($n1 vs $n3) measure different events: never "Compared at the same events"."""
    p = replayed(BASES["breadth_forward"])
    p["nodes"] += [
        {"id": "n3", "op": "find", "in": {"b": BR}, "args": {"cond": {"s": "b", "op": "cross_above", "v": 70}}},
        {"id": "n4", "op": "forward", "in": {"s": _px("QQQ"), "at": "$n3"}, "args": {"horizons": H, "kind": "return"}}]
    p["show"]["tables"] = ["$n2", "$n4"]
    # end to end first (the real tables): the answer never says "Compared at the same events", nor names QQQ's rows
    _norm, _res, r = _run(copy.deepcopy(p), "t-ref-p7")
    assert not any("Compared at the same events" in a for a in r["alignment"]), r["alignment"]
    assert not any(m.startswith("QQQ: ") for m in _measures(r)), _measures(r)
    tables = _outcome_tables(monkeypatch, ["n2", "n4"])
    assert present.compared_steps(p, ["n2", "n4"], tables, "n2") == []
    # the same plan with n4 at n2's events IS compared (the pin is about the events, not the second step)
    same = copy.deepcopy(p)
    same["nodes"][-1]["in"]["at"] = "$n1"
    assert present.compared_steps(same, ["n2", "n4"], tables, "n2") == [("n4", "QQQ")]


@pytest.mark.parametrize("op", ["backward", "event_study"])
def test_p7_each_at_measure_compares_only_at_its_own_events(op, monkeypatch):
    nodes = [{"id": "n1", "op": "find", "in": {"b": BR}, "args": {}},
             {"id": "n3", "op": "find", "in": {"b": BR}, "args": {}},
             {"id": "n2", "op": op, "in": {"s": _px("SPY"), "at": "$n1"}, "args": {}},
             {"id": "n4", "op": op, "in": {"s": _px("QQQ"), "at": "$n3"}, "args": {}}]
    tables = _outcome_tables(monkeypatch, ["n2", "n4"])
    assert present.compared_steps({"nodes": nodes}, ["n2", "n4"], tables, "n2") == []


def test_p8_two_calendar_rules_with_different_args_are_not_compared(monkeypatch):
    rule = {"rule": "first_sessions", "n": 5, "of": "month"}
    nodes = [{"id": "n1", "op": "calendar_events", "in": {"s": _px("SPY")}, "args": rule},
             {"id": "n2", "op": "calendar_events", "in": {"s": _px("QQQ")}, "args": {**rule, "n": 3}}]
    tables = _outcome_tables(monkeypatch, ["n1", "n2"])
    assert present.compared_steps({"nodes": nodes}, ["n1", "n2"], tables, "n1") == []
    nodes[1]["args"] = dict(rule)                                           # the same rule over QQQ IS compared
    assert present.compared_steps({"nodes": nodes}, ["n1", "n2"], tables, "n1") == [("n2", "QQQ")]


def test_p6_a_series_measured_twice_is_named_once(monkeypatch):
    nodes = [{"id": "n1", "op": "find", "in": {"b": BR}, "args": {}},
             {"id": "n2", "op": "forward", "in": {"s": _px("SPY"), "at": "$n1"}, "args": {}},
             {"id": "n3", "op": "forward", "in": {"s": _px("QQQ"), "at": "$n1"}, "args": {}},
             {"id": "n4", "op": "forward", "in": {"s": _px("QQQ"), "at": "$n1"}, "args": {}},
             {"id": "n5", "op": "forward", "in": {"s": _px("SPY"), "at": "$n1"}, "args": {}}]
    tables = _outcome_tables(monkeypatch, ["n2", "n3", "n4", "n5"])
    assert present.compared_steps({"nodes": nodes}, ["n2", "n3", "n4", "n5"], tables, "n2") == [("n3", "QQQ")]
