"""R3 (2026-12-05 live research defects), family fixes, not phrases:
  * the PLAN VOCABULARY accepts the natural synonyms of its closed tokens that the guide itself uses (calendar `of`:
    each / every / per month, monthly; similar `ref`: latest / now = today, each dataset's latest final session);
  * a KNOWN summary template whose steps the plan lacks is replaced when exactly one template fits (similar + stats.v1
    -> similar.v1); anything else is refused naming what fits;
  * stats over a calendar WINDOW step that names a forward-horizon column (close.5s) is refused before it runs, naming
    close.window; at run time an unknown column names the table's number columns;
  * forward keeps the all-sessions baseline BY DEFAULT for a return from events (`baseline: false` opts out), and an
    analog study's forward return keeps one too;
  * the answer states the EVENT DEFINITION of a level / crossing find (crossing vs every session below, cooldown);
  * the guide says what crossing vs level, episodes, cooldown and non_overlapping mean.
Invented thresholds only; validate reads no data.
"""
from __future__ import annotations

import pytest

from api.services.uct_agent.study import catalog
from api.services.uct_agent.study import guide
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import present
from api.services.uct_agent.study.ops import series_ops as SO
from tests.test_uct_agent_study_series import world  # noqa: F401 — fixture used by name
from tests.test_uct_agent_study_thrust import tw  # noqa: F401 — fixture used by name

from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

SPY = {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close"}
BR = {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"}
BR3 = {**BR, "field": ["pct_above_50sma", "pct_above_200sma", "net_new_high_low"]}


@pytest.fixture(autouse=True)
def _gates_open(monkeypatch):
    monkeypatch.setattr(catalog, "gate_open", lambda token: True)


def _cal(of, stats_of="close.window", rule="first_sessions"):
    args = {"rule": rule, "n": 5, "of": of} if rule != "weekday" else {"rule": "weekday", "weekday": "mon"}
    return {"v": 1, "nodes": [{"id": "n1", "op": "calendar_events", "in": {"s": SPY}, "args": args},
                              {"id": "n2", "op": "stats", "in": {"t": "$n1"}, "args": {"of": stats_of}}],
            "show": {"tables": ["$n2"], "summary": "stats.v1"}}


def _analog(ref="today", summary="similar.v1"):
    return {"v": 1, "nodes": [{"id": "n1", "op": "similar", "in": {"a": BR3, "fwd": SPY},
                               "args": {"ref": ref, "top_n": 10, "horizons": [{"sessions": 5}]}}],
            "show": {"tables": ["$n1"], "summary": summary}}


# ── the plan vocabulary's synonyms ───────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("word,token", [("each month", "month"), ("Every Month", "month"), ("monthly", "month"),
                                        ("months", "month"), ("per quarter", "quarter"), ("quarterly", "quarter"),
                                        ("annually", "year"), ("each year", "year")])
def test_calendar_of_synonyms_become_the_token(word, token):
    norm, why = P.validate(_cal(word))
    assert why is None and norm["nodes"][0]["args"]["of"] == token


@pytest.mark.parametrize("word", ["latest", "latest_available", "Now", "most recent", "current"])
def test_similar_ref_synonyms_become_today(word):
    norm, why = P.validate(_analog(word))
    assert why is None and norm["nodes"][0]["args"]["ref"] == "today"


def test_the_input_plan_is_never_changed_and_other_words_are_checked_as_written():
    plan = _cal("each month")
    P.validate(plan)
    assert plan["nodes"][0]["args"]["of"] == "each month"
    _n, why = P.validate(_cal("fortnight"))
    assert why["code"] == "bad_args" and "(not 'fortnight')" in why["detail"]


# ── the summary template ─────────────────────────────────────────────────────────────────────────────────────

def test_a_known_template_the_steps_lack_becomes_the_one_that_fits():
    norm, why = P.validate(_analog(summary="stats.v1"))
    assert why is None and norm["show"]["summary"] == "similar.v1"


def test_an_unknown_template_is_refused_naming_what_fits():
    _n, why = P.validate(_analog(summary="analogs"))
    assert why["code"] == "bad_template" and "similar.v1" in why["detail"]


# ── calendar window columns ──────────────────────────────────────────────────────────────────────────────────

def test_stats_of_a_horizon_column_on_a_window_rule_names_close_window():
    _n, why = P.validate(_cal("month", stats_of="close.5s"))
    assert why["code"] == "bad_args" and "close.window" in why["detail"] and "'close.5s'" in why["detail"]


def test_a_weekday_rule_is_not_a_window():
    _n, why = P.validate(_cal("month", stats_of="close.5s", rule="weekday"))
    assert why is None or "close.window" not in why["detail"]


# ── the baseline default ─────────────────────────────────────────────────────────────────────────────────────

class _T:
    def __init__(self, type_):
        self.type = type_


@pytest.mark.parametrize("args,at,want", [
    ({}, "events", True), ({"kind": "return"}, "events", True), ({"kind": "change"}, "events", False),
    ({}, "table", False), ({"baseline": False}, "events", False), ({"baseline": True}, "table", True)])
def test_forward_keeps_a_baseline_by_default_for_a_return_from_events(args, at, want):
    assert SO.baseline_on(args, _T(at)) is want


# ── the event definition ─────────────────────────────────────────────────────────────────────────────────────

def _find_nodes(args):
    plan = {"v": 1, "nodes": [{"id": "n1", "op": "find", "in": {"b": BR}, "args": args}]}
    return [{"id": "n1", "op": "find", "args": args, "status": "ok"}], plan


def test_a_crossing_is_stated_as_the_session_it_crossed_with_its_spacing():
    line = present.event_line(*_find_nodes({"cond": {"s": "b", "op": "cross_below", "v": 20}, "cooldown": "10S"}))
    assert line.startswith("Events: US ") and "crossed below 20 (the session it went from at or above 20 to below)" in line
    assert "at least 10 sessions apart" in line and "stretch" not in line


@pytest.mark.parametrize("episodes,words", [("all", present.EV_ALL), ("first", present.EV_FIRST), (None, present.EV_FIRST)])
def test_a_level_states_which_sessions_of_a_stretch_count(episodes, words):
    args = {"cond": {"s": "b", "op": "lt", "v": 20}, **({"episodes": episodes} if episodes else {})}
    line = present.event_line(*_find_nodes(args))
    assert "below 20" in line and words in line


def test_no_event_line_for_a_named_thrust_or_a_step_that_did_not_run():
    nodes, plan = _find_nodes({"name": "zweig", "episodes": "all"})
    assert present.event_line(nodes, plan) is None
    nodes, plan = _find_nodes({"cond": {"s": "b", "op": "lt", "v": 20}})
    nodes[0]["status"] = "refused"
    assert present.event_line(nodes, plan) is None


# ── the guide ────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_guide_says_crossing_vs_level_and_lists_every_summary_template_a_plan_uses(monkeypatch):
    text = " ".join([guide.EVENTS_RULE, guide.ANALOG_RULE, guide.CALENDAR_RULE])
    for words in ("cross_below", "episodes first", "episodes all", "cooldown", "non_overlapping", "baseline",
                  "LATEST available", "close.window", "first_sessions {n: 5, of: month}"):
        assert words in text, words
    monkeypatch.setenv("UCT_AGENT_STUDY", "1")
    fmt = next(x for x in guide.guide_lines() if x.startswith("STUDY PLAN FORMAT"))
    for t in ("stats.v1", "period_change.v1", "similar.v1", "event_study.v1", "tables.v1"):
        assert t in fmt


# ── an analog study's forward return keeps the all-sessions baseline ─────────────────────────────────────────

def test_an_analog_forward_return_keeps_a_baseline_and_a_change_does_not(world):
    from tests.test_uct_agent_study_analogs import _run as run_analog, analog_plan
    _n, res, ans = run_analog(analog_plan())
    meta = res["tables"]["n1"].meta
    assert meta.get("baseline_values") and meta.get("baseline_span")
    rows = (ans.get("research") or {}).get("summary", {}).get("rows") or []
    assert any(str(r.get("measure", "")).startswith("All sessions") for r in rows)
    _n, res, _a = run_analog(analog_plan({"kind": "change"}))
    assert not res["tables"]["n1"].meta.get("baseline_values")


# ── review pins (AUDIT #3985 Q11, Q14) ───────────────────────────────────────────────────────────────────────────

def test_the_answer_states_the_event_line_first_among_its_criteria(tw):
    """Q11: the member's answer itself (present.for_member), not only event_line: the event definition is the first
    criterion of a level / crossing study's research."""
    from tests.test_uct_agent_study_baseline import _plan as base_plan
    from tests.test_uct_agent_study_thrust import _research, _run
    norm, res = _run(base_plan())
    line = present.event_line(res["nodes"], norm)
    assert line and line.startswith("Events: ")
    crit = _research(norm, res)["criteria"]
    assert crit and crit[0] == line


def test_an_unknown_stats_column_is_refused_naming_the_tables_number_columns():
    """Q14: the refusal says which number columns the table HAS (never a value), text columns left out."""
    from api.services.uct_agent.study import ops as O
    src = ("price.daily", "SPY")
    t = O.Table(type="table", columns=[{"key": "date", "type": "date"}, {"key": "label", "type": "text"},
                                       {"key": "close.window", "type": "percent"}, {"key": "n", "type": "count"}],
                rows=[{"date": "2020-01-02", "label": "x", "close.window": 1.0, "n": 1}], ordered=False,
                sources=frozenset({src}), meta={})
    with pytest.raises(O.OpRefused) as e:
        O.OPS["stats"].run({"t": t}, {"of": ["close.5s"]}, {})
    assert e.value.code == "unknown_column"
    assert "its number columns: close.window, n" in e.value.detail
    assert "label" not in e.value.detail.split("its number columns:")[1]


# ── AUDIT-1: the default-on baseline adds NO data read (it reuses the series the step already loaded) ───────────

def _count_reads(monkeypatch):
    """Every data read a study can make, counted at each layer: the study's series loads, the price bars and the breadth
    series beneath them, and the gateway's scan charges."""
    from api.services.market_intel import breadth_reads, price_reads
    from api.services.uct_agent.marketdata import gateway
    from api.services.uct_agent.study import series as S
    n = {"series.load": 0, "price._load_bars": 0, "breadth.sealed_series": 0, "gateway.charge": 0}

    def wrap(mod, name, key):
        real = getattr(mod, name)

        def counted(*a, **k):
            n[key] += 1
            return real(*a, **k)
        monkeypatch.setattr(mod, name, counted)
    wrap(S, "load", "series.load")
    wrap(price_reads, "_load_bars", "price._load_bars")
    wrap(breadth_reads, "sealed_series", "breadth.sealed_series")
    wrap(gateway, "charge", "gateway.charge")
    return n


def _reads(monkeypatch, plan, *, baseline_off=False, turn="t-reads"):
    from api.services.uct_agent.study import exec as X
    from api.services.uct_agent.study.store import STORE
    STORE.clear()
    with monkeypatch.context() as m:
        n = _count_reads(m)
        if baseline_off:
            m.setattr(SO, "baseline_on", lambda a, at: False)
        norm, why = P.validate(plan)
        assert why is None, why
        res = X.run(norm, user_id=7, turn_id=turn)
    assert all(x["status"] == "ok" for x in res["nodes"]), [(x["id"], x["status"]) for x in res["nodes"]]
    has = any(t.meta.get("baseline_values") for t in res["tables"].values())
    return dict(n, provider_calls=res.get("provider_calls", 0)), has


def test_the_baseline_adds_no_read_to_a_forward_study(tw, monkeypatch):
    from tests.test_uct_agent_study_baseline import _plan as base_plan
    on, has_on = _reads(monkeypatch, base_plan(baseline=None))
    off, has_off = _reads(monkeypatch, base_plan(baseline=None), baseline_off=True)
    assert has_on and not has_off                       # the baseline really was computed only in the first run
    assert on["series.load"] >= 1 and on == off, (on, off)


def test_the_baseline_adds_no_read_to_an_analog_study(tw, monkeypatch):
    from tests.test_uct_agent_study_analogs import analog_plan
    on, has_on = _reads(monkeypatch, analog_plan())
    off, has_off = _reads(monkeypatch, analog_plan(), baseline_off=True)
    assert has_on and not has_off
    assert on["series.load"] >= 1 and on == off, (on, off)


# ── #3985 second review: an analog study opts out of the baseline the way forward does ───────────────────────

def test_an_analog_study_takes_baseline_false_and_reads_nothing_more_with_it_on(tw, monkeypatch):
    from tests.test_uct_agent_study_analogs import analog_plan
    on, has_on = _reads(monkeypatch, analog_plan(), turn="t-an-on")
    off, has_off = _reads(monkeypatch, analog_plan({"baseline": False}), turn="t-an-off")
    explicit, has_explicit = _reads(monkeypatch, analog_plan({"baseline": True}), turn="t-an-true")
    assert has_on and has_explicit and not has_off          # the plan's own arg, not a monkeypatched rule
    assert on["series.load"] >= 1 and on == off == explicit, (on, off, explicit)


@pytest.mark.parametrize("args,why", [({"baseline": "no"}, "baseline is true or false"),
                                      ({"baseline": False, "horizons": None}, "kind, entry and baseline go with horizons")])
def test_an_analog_baseline_is_a_bool_that_goes_with_horizons(args, why):
    p = _analog()
    a = p["nodes"][0]["args"]
    a.update(args)
    if a.get("horizons") is None:
        a.pop("horizons")
    _n, got = P.validate(p)
    assert got is not None and why in got["detail"], got


# ── #3985 second review S4: when SEVERAL templates fit, a known-but-missing template is never guessed ────────

def test_a_wrong_template_with_several_fitting_is_refused_naming_each_fit():
    """similar AND find->event_study in one plan: similar.v1 and event_study.v1 both fit. A plan that asks for
    stats.v1 (no stats step) must name them, never silently get the first fit."""
    p = _analog(summary="stats.v1")
    p["nodes"] += [{"id": "n2", "op": "find", "in": {"x": SPY}, "args": {"cond": {"s": "x", "op": "gt", "v": 0}}},
                   {"id": "n3", "op": "event_study", "in": {"s": SPY, "at": "$n2"}, "args": {"horizons": [{"sessions": 5}]}}]
    p["show"]["tables"] = ["$n1", "$n3"]
    _n, why = P.validate(p)
    assert why is not None and why["code"] == "bad_template", why
    assert "similar.v1" in why["detail"] and "event_study.v1" in why["detail"], why["detail"]
    # control: the same plan naming a template it has is accepted as asked
    p["show"]["summary"] = "event_study.v1"
    norm, why = P.validate(p)
    assert why is None and norm["show"]["summary"] == "event_study.v1", why
