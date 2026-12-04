"""LIVE 2026-12-03 (production, an armed admin): "How has breadth behaved in the 20 sessions after the S&P 500 fell 3% in a
day, since 2015?" ran on UCT data, but its events included 2007 and 2008: "since 2015" was not enforced.

ROOT CAUSE (traced here with fixture plans, no model call):
  1. The plan language had no PLAN-LEVEL date bound. Only `find` took a `window`, and the planner guide never showed it
     (guide.operator_lines lists inputs only; no worked example carries a bound), so the model's plan for this exact
     question (guide.EXAMPLES[0]'s shape) carried none and every event since the history began was reported.
  2. Even a `find.window` leaked: an absolute `from` snapped to the session ON OR BEFORE it (a day early), `from`
     needed a `to`, and the steps downstream (event_study / forward baselines, read, similar, read_periods, compare's
     percentile) never saw the window at all.

THE FAMILY (not this prompt): a plan carries `"dates": {"from"|"after": D, "to"|"before": D}`; the executor resolves it
once and every step's REPORTED events and rows honour it (look-back / warm-up data is still read before it; a forward
horizon of an in-window event is measured in full, even past the end bound); a step that reports a row outside it fails
closed; the answer states the window it actually used, from the data. Fixtures are invented (tests/
test_uct_agent_study_series.py's synthetic SPY walk and breadth history); no real market value appears here.
"""
from __future__ import annotations

import pytest

from api.services.uct_agent.marketdata import gateway as gw
from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import guide
from api.services.uct_agent.study import kinds as skinds
from api.services.uct_agent.study import ops as O
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study.store import STORE
from tests.test_uct_agent_study_series import DROPS, SPY_CLOSE, SPY_DAY, US_BREADTH, world  # noqa: F401 — fixture

#: UCT_AGENT_STUDY_DATASETS fails closed; this module studies other things, so every dataset is listed by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

BREADTH_50 = {"ds": "breadth.daily", "key": {"universe": "us"}, "field": ["pct_above_50sma"]}


def incident_plan(dates=None):
    """The incident's shape: SPY down 3% in a day, US breadth 20 sessions later, stats (guide.EXAMPLES[0])."""
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": SPY_DAY}, "args": {"cond": {"s": "x", "op": "lte", "v": -3}, "episodes": "all"}},
        {"id": "n2", "op": "forward", "in": {"s": BREADTH_50, "at": "$n1"},
         "args": {"horizons": [{"sessions": 20}], "kind": "change", "entry": "event_close"}},
        {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "pct_above_50sma.20s"}}],
        "show": {"tables": ["$n2", "$n3"], "summary": "stats.v1"}}
    if dates is not None:
        plan["dates"] = dates
    return plan


def _run(plan, turn="t-dates"):
    norm, why = P.validate(plan)
    assert why is None, why
    return norm, X.run(norm, user_id=7, turn_id=turn)


def _status(res):
    return {n["id"]: (n["status"], n.get("code")) for n in res["nodes"]}


# ── the reproduction ─────────────────────────────────────────────────────────────────────────────────────────

def test_reproduction_the_incident_plan_as_the_model_wrote_it_reports_events_before_2015(world):
    """What production ran: the guide's own plan shape, no bound anywhere. Characterises the leak (2008 is reported)."""
    _n, res = _run(incident_plan())
    dates = [r["date"] for r in res["tables"]["n1"].rows]
    assert dates[0] == "2008-10-15" and dates == DROPS


def test_the_guide_teaches_the_plan_level_dates_bound(world, monkeypatch):
    """Root cause 1: the model was never shown how to carry "since 2015". The guide now does, for the whole family."""
    monkeypatch.setenv(skinds.STUDY_ENV, "1")
    text = "\n".join(guide.guide_lines())
    for phrase in ('"dates"', "since 2015", "from 2015 to 2020", "after March 2020", "before 2010", "during 2022",
                   "in the last 5 years"):
        assert phrase in text, phrase
    # the worked example for this exact question carries the bound, and every example is still a valid plan
    assert any("dates" in plan for _w, plan in guide.EXAMPLES)
    assert P.validate(guide.EXAMPLES[0][1])[1] is None


# ── the family: every explicit bound is carried and enforced ─────────────────────────────────────────────────

FAMILY = [
    ("since 2015", {"from": "2015"}, [d for d in DROPS if d >= "2015"]),
    ("from 2015 to 2020", {"from": "2015", "to": "2020"}, [d for d in DROPS if "2015" <= d <= "2020-12-31"]),
    ("after March 2020", {"after": "2020-03"}, [d for d in DROPS if d >= "2020-04-01"]),
    ("in the last 5 years", {"from": "-5Y"}, [d for d in DROPS if d >= "2021-11-25"]),
    ("before 2010", {"before": "2010"}, [d for d in DROPS if d < "2010"]),
    ("during 2022", {"from": "2022", "to": "2022"}, [d for d in DROPS if d.startswith("2022")]),
    ("from 2020-03-12", {"from": "2020-03-12"}, [d for d in DROPS if d >= "2020-03-12"]),
]


@pytest.mark.parametrize("words,dates,want", FAMILY, ids=[f[0] for f in FAMILY])
def test_every_bound_in_the_family_is_enforced_on_events_rows_and_stats(world, words, dates, want):
    _n, res = _run(incident_plan(dates), turn=f"t-{words}")
    assert all(v == ("ok", None) for v in _status(res).values()), _status(res)
    t = res["tables"]
    assert [r["date"] for r in t["n1"].rows] == want                     # the events
    assert [r["date"] for r in t["n2"].rows] == want                     # the forward rows
    assert res["nodes"][2]["counts"]["n"] == sum(1 for r in t["n2"].rows if r["pct_above_50sma.20s"] is not None)
    w = res["window"]
    assert w["used"] == {"kind": "events", "first": want[0], "last": want[-1], "n": len(want)}


def test_the_window_used_is_a_fact_of_the_result_from_the_data(world):
    """Belt and braces: the dates asked and the dates actually reported travel with the result (exec `window`, and each
    table's meta["window_used"], which the presentation, #3819, renders), and `bounds.window_sentence` words them."""
    from api.services.uct_agent.study import bounds as B
    _n, res = _run(incident_plan({"from": "2015"}))
    assert res["window"]["asked"] == {"from": "2015-01-01", "to": None}
    assert res["window"]["used"] == {"kind": "events", "first": "2015-08-24", "last": "2026-10-21", "n": 9}
    s = B.window_sentence(res["window"])
    assert "Dates asked: 2015-01-01 onward." in s and "Events from 2015-08-24 to 2026-10-21, 9 events." in s
    # with no bound the window is still stated, so a wider answer is never silent
    _n, res2 = _run(incident_plan(), turn="t-said2")
    assert res2["window"]["asked"] is None
    assert B.window_sentence(res2["window"]) == "Events from 2008-10-15 to 2026-10-21, 11 events."


def test_an_end_bound_states_the_forward_window_rule(world):
    _n, res = _run(incident_plan({"from": "2015", "to": "2020"}))
    from api.services.uct_agent.study import bounds as B
    s = B.window_sentence(res["window"])
    assert "Dates asked: 2015-01-01 to 2020-12-31." in s
    assert "measured over its full horizon, even where that runs past 2020-12-31" in s
    # the 2020-03 events' 20-session windows end after 2020-03 but inside the data: measured, not cut
    rows = {r["date"]: r for r in res["tables"]["n2"].rows}
    assert rows["2020-03-16"]["pct_above_50sma.20s"] is not None


# ── the same leak, op by op ──────────────────────────────────────────────────────────────────────────────────

def test_find_window_from_never_snaps_to_the_session_before(world):
    """Root cause 2: `find.window` with an absolute `from` used the session ON OR BEFORE it: "since 2015" written as
    {"from": "2015-01-01"} (a holiday) began on 2014-12-31, so an event that day was reported."""
    world.drops = sorted(DROPS + ["2014-12-31"])
    plan = {"v": 1, "nodes": [{"id": "n1", "op": "find", "in": {"x": SPY_DAY},
                               "args": {"cond": {"s": "x", "op": "lte", "v": -3}, "episodes": "all",
                                        "window": {"from": "2015-01-01", "to": "today"}}}],
            "show": {"tables": ["$n1"], "summary": "tables.v1"}}
    _n, res = _run(plan)
    dates = [r["date"] for r in res["tables"]["n1"].rows]
    assert "2014-12-31" not in dates and dates[0] == "2015-08-24"


def test_find_last_n_counts_only_events_inside_the_bound(world):
    plan = incident_plan({"before": "2016"})
    plan["nodes"][0]["args"]["last"] = 2
    _n, res = _run(plan)
    assert [r["date"] for r in res["tables"]["n1"].rows] == ["2011-08-08", "2015-08-24"]


def test_event_study_baseline_and_events_are_bounded(world):
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": SPY_DAY}, "args": {"cond": {"s": "x", "op": "lte", "v": -3}, "episodes": "all"}},
        {"id": "n2", "op": "event_study", "in": {"s": SPY_CLOSE, "at": "$n1"},
         "args": {"horizons": [{"sessions": 20}], "baseline": True}}],
        "show": {"tables": ["$n2"], "summary": "event_study.v1"}, "dates": {"from": "2015"}}
    _n, res = _run(plan)
    assert _status(res)["n2"] == ("ok", None)
    assert all(r["date"] >= "2015-01-01" for r in res["tables"]["n2"].rows)
    from api.services.uct_agent.study import today as T
    since = [d for d in T.calendar_through("2026-11-25") if d >= "2015-01-01"]
    assert res["nodes"][1]["counts"]["baseline_n"] <= len(since)        # never a baseline session before 2015


def test_forward_baseline_is_bounded(world):
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": SPY_DAY}, "args": {"cond": {"s": "x", "op": "lte", "v": -3}, "episodes": "all"}},
        {"id": "n2", "op": "forward", "in": {"s": SPY_CLOSE, "at": "$n1"},
         "args": {"horizons": [{"sessions": 20}], "kind": "return", "baseline": True}}],
        "show": {"tables": ["$n2"], "summary": "tables.v1"}, "dates": {"from": "2022", "to": "2022"}}
    _n, res = _run(plan)
    from api.services.uct_agent.study import today as T
    in_2022 = [d for d in T.calendar_through("2026-11-25") if d.startswith("2022")]
    assert 0 < res["nodes"][1]["counts"]["baseline_n"] <= len(in_2022)


def test_read_shows_only_rows_inside_the_bound(world):
    plan = {"v": 1, "nodes": [{"id": "n1", "op": "read", "in": {"s": US_BREADTH}, "args": {}}],
            "show": {"tables": ["$n1"], "summary": "tables.v1"}, "dates": {"from": "2022", "to": "2022"}}
    _n, res = _run(plan)
    rows = res["tables"]["n1"].rows
    assert rows and rows[0]["date"] >= "2022-01-01" and rows[-1]["date"] <= "2022-12-31"
    assert res["nodes"][0]["counts"]["from"] >= "2022-01-01"
    assert res["window"]["used"]["kind"] == "rows" and res["window"]["used"]["first"] >= "2022-01-01"


def test_stats_over_a_series_counts_only_rows_inside_the_bound(world):
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "metric", "in": {"t": BREADTH_50}, "args": {"name": "m", "expr": "pct_above_50sma * 1"}},
        {"id": "n2", "op": "stats", "in": {"t": "$n1"}, "args": {"of": "m"}}],
        "show": {"tables": ["$n2"], "summary": "stats.v1"}, "dates": {"from": "2022", "to": "2022"}}
    _n, res = _run(plan)
    assert _status(res) == {"n1": ("ok", None), "n2": ("ok", None)}
    from api.services.uct_agent.study import today as T
    in_2022 = [d for d in T.calendar_through("2026-11-25") if d.startswith("2022")]
    assert res["nodes"][1]["counts"]["n"] == len(in_2022)


def test_compare_percentile_history_is_bounded(world):
    from api.services.market_intel import breadth_reads
    from tests.test_uct_agent_study_series import _breadth_rows
    plan = {"v": 1, "nodes": [{"id": "n1", "op": "compare", "in": {"b": BREADTH_50},
                               "args": {"now": "today", "then": "-1M", "pctile": True}}],
            "show": {"tables": ["$n1"], "summary": "tables.v1"}, "dates": {"from": "2020"}}
    _n, res = _run(plan)
    row = res["tables"]["n1"].rows[0]
    hist = [v for d, v in _breadth_rows("pct_above_50sma") if "2020-01-01" <= d <= row["now_date"]]
    want = round(sum(1 for v in hist if v <= row["now"]) / len(hist) * 100.0, 1)
    assert row["now_pctile"] == want
    assert breadth_reads is not None


def test_a_plan_whose_steps_cannot_be_dated_is_refused_with_dates():
    """A screen reads today's snapshot: it cannot honour "since 2015", so the plan is refused, never run wider."""
    plan = {"v": 1, "nodes": [{"id": "n1", "op": "scan.run",
                               "args": {"spec": {"filters": [{"key": "chg_pct_3m", "op": "gte", "min": 5}]},
                                        "columns": ["chg_pct_3m"]}}],
            "show": {"tables": ["$n1"], "summary": "tables.v1"}}
    assert P.validate(plan)[1] is None
    _n, why = P.validate({**plan, "dates": {"from": "2015"}})
    assert why is not None and why["code"] == "dates_unsupported"


# ── fail closed: no step may report a row outside the bound ──────────────────────────────────────────────────

def test_a_step_that_reports_rows_outside_the_bound_fails_closed(world, monkeypatch):
    def rogue(inputs, a, ctx):
        return O.Result(O.Table(type="events", columns=[{"key": "date", "type": "date"}],
                                rows=[{"date": "2008-10-15"}, {"date": "2016-01-04"}], sources=frozenset()))
    spec = O.OPS["find"]
    import dataclasses
    monkeypatch.setitem(O.OPS, "find", dataclasses.replace(spec, run=rogue))
    _n, res = _run(incident_plan({"from": "2015"}))
    assert _status(res)["n1"] == ("unavailable", "outside_dates")
    assert _status(res)["n2"] == ("refused", "dependency")


# ── the plan format ──────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("dates", [
    {"from": "2015"}, {"from": "2015", "to": "2020"}, {"after": "2020-03"}, {"from": "-5Y"}, {"before": "2010"},
    {"from": "2022", "to": "2022"}, {"from": "2015-06-01", "to": "today"}, {"after": "2020-03-15", "before": "2021"},
    {"from": "-18M"}, {"from": "-60S"}, {"to": "-2W"},
])
def test_the_validator_accepts_every_form_of_the_family(world, dates):
    _n, why = P.validate(incident_plan(dates))
    assert why is None, why


@pytest.mark.parametrize("dates", [
    {}, {"from": "2015", "after": "2014"}, {"to": "2015", "before": "2016"}, {"since": "2015"}, {"from": 2015},
    {"from": "2015-13"}, {"from": "2015-02-30"}, {"from": "2020", "to": "2015"}, {"after": "2020", "before": "2021"},
    {"from": "-999Y"}, {"from": "today"}, "2015", {"from": "15"},
])
def test_the_validator_refuses_a_malformed_or_empty_bound(dates):
    _n, why = P.validate(incident_plan(dates))
    assert why is not None and why["code"] == "bad_dates", (dates, why)


# ── the request said a bound; the plan must carry it ─────────────────────────────────────────────────────────

INCIDENT = "How has breadth behaved in the 20 sessions after the S&P 500 fell 3% in a day, since 2015?"


@pytest.mark.parametrize("text", [
    INCIDENT, "SPY after 3% drops from 2015 to 2020", "what happened after March 2020 when breadth fell below 20",
    "in the last 5 years, how often did SPY gap down 2%", "breadth after 5% drops before 2010",
    "how did QQQ do after big down days during 2022", "events between 2012 and 2019", "SPY 2015-2020 after a 3% drop",
    "over the past 3 years, what did breadth do after a 3% drop", "since Jan 2018", "from 2019-06-01 on",
])
def test_a_stated_bound_is_detected(text):
    from api.services.uct_agent.study import bounds as B
    assert B.stated_in(text), text


@pytest.mark.parametrize("text", [
    "How has breadth behaved in the 20 sessions after the S&P 500 fell 3% in a day?",
    "what happened after the 2008 crash", "the last time SPY fell 5%", "what did breadth do 30 days after",
    "SPY above its 200 day average", "the 20 sessions after a 3% drop", "show NVDA's last 8 quarters",
])
def test_no_bound_is_detected_where_none_is_stated(text):
    from api.services.uct_agent.study import bounds as B
    assert B.stated_in(text) == [], text


def test_plan_problem_names_a_missing_or_mismatched_bound():
    from api.services.uct_agent.study import bounds as B
    assert "since 2015" in B.plan_problem(incident_plan(), INCIDENT)
    assert B.plan_problem(incident_plan({"from": "2015"}), INCIDENT) is None
    assert B.plan_problem(incident_plan({"from": "2005"}), INCIDENT)          # a different year: not the member's bound
    assert B.plan_problem(incident_plan({"before": "2010"}), "breadth after 5% drops before 2010") is None
    assert B.plan_problem(incident_plan({"from": "-5Y"}), "in the last 5 years, how often") is None
    assert B.plan_problem(incident_plan(), "How has breadth behaved after the S&P 500 fell 3%?") is None


def test_the_store_and_logs_stay_value_free_with_dates(world, caplog):
    import re
    caplog.set_level("INFO", logger="uct_agent.study")
    _run(incident_plan({"from": "2015"}), turn="t-log-dates")
    msgs = [r.getMessage() for r in caplog.records if r.name == "uct_agent.study"]
    assert msgs and all(re.fullmatch(r"uct_agent\.study op=[a-z_.]+ status=\w+ ms=\d+", m) for m in msgs)
    STORE.clear()


# ── forward's honest counts (verifier, 2026-12-03): overlap, after the series, before the series ─────────────

def _forward_plan(args=None, dates=None):
    plan = incident_plan(dates)
    plan["nodes"][1]["args"].update(args or {})
    return plan


def test_forward_counts_overlapping_windows_like_event_study(world):
    """2020-03-12 and 2020-03-16 start inside 2020-03-09's 20-session window; 2025-04-04 inside 2025-04-03's."""
    _n, res = _run(_forward_plan())
    c = res["nodes"][1]["counts"]
    assert c["overlapping_events"] == 3 and c.get("skipped_overlapping", 0) == 0
    _n, res = _run(_forward_plan({"non_overlapping": True}), turn="t-nonov")
    c = res["nodes"][1]["counts"]
    assert c["skipped_overlapping"] == 3 and c["overlapping_events"] == 0
    assert [r["date"] for r in res["tables"]["n2"].rows] == [d for d in DROPS if d not in
                                                             ("2020-03-12", "2020-03-16", "2025-04-04")]


def test_forward_counts_an_event_after_the_series_latest_session_apart_from_missing(world):
    world.drops = sorted(DROPS + ["2026-11-25"])            # SPY's last session; breadth ends 2026-11-24
    _n, res = _run(_forward_plan())
    c = res["nodes"][1]["counts"]
    assert c["after_history"] == 1 and c.get("missing", 0) == 0 and "missing_note" not in c


def test_forward_counts_an_event_before_the_series_history_apart_from_missing(world):
    world.drops = sorted(DROPS + ["2007-02-27"])            # breadth starts 2008-01-02
    _n, res = _run(_forward_plan())
    c = res["nodes"][1]["counts"]
    assert c["before_history"] == 1 and c.get("missing", 0) == 0 and "missing_note" not in c


def test_the_result_tables_carry_window_used_and_coverage_for_the_presentation(world):
    """#3819's fields: table.meta["window_used"] = {from, to} (the sessions searched) and forward's integer coverage."""
    world.drops = sorted(DROPS + ["2026-11-25"])
    _n, res = _run(incident_plan({"from": "2015"}))
    for nid in ("n1", "n2", "n3"):
        w = res["tables"][nid].meta["window_used"]
        assert w["from"] == "2015-01-02" and w["to"] == "2026-11-25", nid
    cov = res["tables"]["n2"].meta["coverage"]
    assert cov == {"too_recent": 1, "before_history": 0, "missing": 0, "overlapping": 3,
                   "skipped_overlapping": 0}                                                # after the series = too recent


def test_similar_never_reports_an_analog_outside_the_bound(world):
    plan = {"v": 1, "nodes": [{"id": "n1", "op": "similar", "in": {"a": US_BREADTH},
                               "args": {"ref": "today", "top_n": 5, "min_gap": "10S"}}],
            "show": {"tables": ["$n1"], "summary": "tables.v1"}, "dates": {"from": "2020", "to": "2024"}}
    _n, res = _run(plan)
    assert _status(res) == {"n1": ("ok", None)}, _status(res)
    dates = [r["date"] for r in res["tables"]["n1"].rows]
    assert dates and all("2020-01-01" <= d <= "2024-12-31" for d in dates)
    assert res["nodes"][0]["counts"]["returned"] == len(dates)


def test_event_study_counts_before_history_apart_and_carries_coverage(world):
    """#3819's coverage on event_study too: an event before the measured price history is `before_history`, never
    folded into `no_entry_price` (a stored session with no usable close)."""
    world.price_first = "2010-01-04"
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": BREADTH_50}, "args": {"cond": {"s": "x", "op": "lte", "v": 21},
                                                                    "episodes": "first"}},
        {"id": "n2", "op": "event_study", "in": {"s": SPY_CLOSE, "at": "$n1"}, "args": {"horizons": [{"sessions": 20}]}}],
        "show": {"tables": ["$n2"], "summary": "event_study.v1"}}
    _n, res = _run(plan, turn="t-es-cov")
    assert _status(res) == {"n1": ("ok", None), "n2": ("ok", None)}, _status(res)
    early = sum(1 for r in res["tables"]["n1"].rows if r["date"] < "2010-01-04")
    assert early > 0
    c = res["nodes"][1]["counts"]
    assert c["before_history"] == early and c["no_entry_price"] == 0
    cov = res["tables"]["n2"].meta["coverage"]
    assert set(cov) == {"too_recent", "before_history", "missing", "overlapping", "skipped_overlapping"}
    assert cov["before_history"] == early and cov["missing"] == 0 and cov["overlapping"] == c["overlapping_events"]
    assert all(isinstance(v, int) for v in cov.values())


# ── AUDIT-2 on #3819 (F1-F3): the plan's RESOLVED edges must be the member's stated edges, per direction ─────

#: (the member's words, plan dates, passes?)
EDGE_CASES = [
    # F1: a relative side never stands in for a stated absolute year ("since 2015" as -20Y reports 2006-2014; as -5Y
    # it silently narrows)
    (INCIDENT, {"from": "-20Y"}, False),
    (INCIDENT, {"from": "-5Y"}, False),
    # F2: per direction, no +-1 year tolerance
    (INCIDENT, {"from": "2015"}, True),
    (INCIDENT, {"after": "2014"}, True),
    (INCIDENT, {"from": "2015-01-01"}, True),
    (INCIDENT, {"from": "2014"}, False),
    (INCIDENT, {"from": "2016"}, False),
    (INCIDENT, {"to": "2015"}, False),
    ("breadth after 5% drops before 2010", {"to": "2009"}, True),
    ("breadth after 5% drops before 2010", {"before": "2010"}, True),
    ("breadth after 5% drops before 2010", {"before": "2011"}, False),
    ("breadth after 5% drops before 2010", {"to": "2010"}, False),
    ("what happened after March 2020 when breadth fell below 20", {"after": "2020-03"}, True),
    ("what happened after March 2020 when breadth fell below 20", {"from": "2020-04"}, True),
    ("what happened after March 2020 when breadth fell below 20", {"from": "2020-03"}, False),
    ("what happened after March 2020 when breadth fell below 20", {"after": "2020"}, False),
    ("how did QQQ do after big down days during 2022", {"from": "2022", "to": "2022"}, True),
    ("how did QQQ do after big down days during 2022", {"from": "2022"}, False),
    ("SPY after 3% drops from 2015 to 2020", {"from": "2015", "to": "2020"}, True),
    ("SPY after 3% drops from 2015 to 2020", {"from": "2015", "to": "2019"}, False),
    ("SPY after 3% drops from 2015 to 2020", {"from": "2015"}, False),
    ("in the last 5 years, how often did SPY gap down 2%", {"from": "-5Y"}, True),
    # F3: both sides of "between", pre-/post-, a decade
    ("events between 2015 and 2018", {"from": "2015", "to": "2018"}, True),
    ("events between 2015 and 2018", {"from": "2015"}, False),
    ("SPY after 3% drops pre-2015", {"before": "2015"}, True),
    ("SPY after 3% drops pre-2015", {"to": "2015"}, False),
    ("SPY after 3% drops post-2015", {"after": "2015"}, True),
    ("SPY after 3% drops post-2015", {"from": "2015"}, False),
    ("SPY after 3% drops in the 2010s", {"from": "2010", "to": "2019"}, True),
    ("SPY after 3% drops in the 2010s", {"from": "2010"}, False),
]


@pytest.mark.parametrize("text,dates,ok", EDGE_CASES, ids=[f"{t[:28]}|{d}" for t, d, _ok in EDGE_CASES])
def test_plan_problem_compares_resolved_edges_per_direction(text, dates, ok):
    from api.services.uct_agent import date_bounds as D
    why = D.plan_problem(incident_plan(dates), text)
    assert (why is None) == ok, why


# ── AUDIT-2 follow-ups: several stated periods are checked against their OUTER span; "as of" is not a bound ──────

PERIOD_CASES = [
    ("compare breadth in 2008 and in 2022", {"from": "2008", "to": "2022"}, True),
    ("compare breadth in 2008 and in 2022", {"from": "2009", "to": "2022"}, False),
    ("compare breadth in 2008 and in 2022", {"from": "2008", "to": "2021"}, False),
    ("compare 2008 with 2022", {"from": "2008", "to": "2022"}, True),
    ("compare 2008 with 2022", {"from": "2009", "to": "2022"}, False),
    ("compare 2008 with 2022", {"from": "2008", "to": "2021"}, False),
    ("compare 2008 with 2022", None, False),
]


@pytest.mark.parametrize("text,dates,ok", PERIOD_CASES, ids=[f"{t[:24]}|{d}" for t, d, _ok in PERIOD_CASES])
def test_several_stated_periods_are_checked_against_their_outer_span(text, dates, ok):
    from api.services.uct_agent import date_bounds as D
    why = D.plan_problem(incident_plan(dates), text)
    assert (why is None) == ok, why


def test_as_of_a_year_is_not_read_as_a_bound():
    """"as of 2020" names a point in time (a snapshot), not a range: it is not a stated bound, so no plan is pushed to
    carry one (a false requirement would end in a misleading STUDY_DATES_NOT_DONE)."""
    from api.services.uct_agent import date_bounds as D
    assert D.stated_in("what did breadth look like as of 2020") == []
    assert D.plan_problem(incident_plan(), "what did breadth look like as of 2020") is None


# ── AUDIT-2 mutant pins (E2 / E5 / E4 / B1 / B2) ───────────────────────────────────────────────────────────────

def test_a_series_step_is_shown_and_stored_inside_the_dates_but_measured_whole(world):
    """E2 (exec stores / shows the series uncut) and E5 (run() returns the internal, uncut tables): a SERIES step whose
    series runs past BOTH edges is cut for the member and the store, while a later step still measures the whole
    series (a 200-session look-back from the first in-window event reaches before `from`)."""
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "metric", "in": {"t": SPY_CLOSE}, "args": {"name": "c2", "expr": "close * 1"}},
        {"id": "n2", "op": "find", "in": {"x": SPY_DAY}, "args": {"cond": {"s": "x", "op": "lte", "v": -3}, "episodes": "all"}},
        {"id": "n3", "op": "backward", "in": {"s": "$n1", "at": "$n2"}, "args": {"horizons": [{"sessions": 200}]}}],
        "show": {"tables": ["$n1", "$n3"], "summary": "tables.v1"}, "dates": {"from": "2015-06", "to": "2016"}}
    _n, res = _run(plan, turn="t-e2e5")
    assert _status(res) == {"n1": ("ok", None), "n2": ("ok", None), "n3": ("ok", None)}, _status(res)
    shown = [r["date"] for r in res["tables"]["n1"].rows]
    assert shown and shown[0] >= "2015-06-01" and shown[-1] <= "2016-12-31"
    stored = STORE.get(7, res["nodes"][0]["handle"]["ref"])
    assert [r["date"] for r in stored.rows] == shown
    assert res["nodes"][0]["handle"]["rowCount"] == len(shown)
    # the later step measured the WHOLE series: 2015-08-24's 200-session start is before 2015-06-01
    rows = {r["date"]: r for r in res["tables"]["n3"].rows}
    assert list(rows) == ["2015-08-24"] and rows["2015-08-24"]["c2.back_200s"] is not None
    assert res["nodes"][2]["counts"]["n"] == 1


def test_dates_that_resolve_empty_refuse_every_step(world):
    """E4: a relative start after an absolute end passes plan.check (it can't be resolved without today) and resolves
    empty; every step is refused with `empty_dates`, nothing runs."""
    plan = incident_plan({"from": "-1M", "to": "2020"})
    norm, why = P.validate(plan)
    assert why is None, why
    res = X.run(norm, user_id=7, turn_id="t-e4")
    assert [(n["status"], n.get("code")) for n in res["nodes"]] == [("refused", "empty_dates")] * 3
    assert res["tables"] == {}


def test_a_row_exactly_on_either_edge_is_inside_the_dates(world):
    """B1: both edges are inclusive. An event exactly on `to` is reported (never outside_dates), and one exactly on
    `from` is kept."""
    _n, res = _run(incident_plan({"from": "2015-08-24", "to": "2020-03-09"}), turn="t-b1")
    assert all(v == ("ok", None) for v in _status(res).values()), _status(res)
    dates = [r["date"] for r in res["tables"]["n1"].rows]
    assert dates == ["2015-08-24", "2018-02-05", "2020-03-09"]
    from api.services.uct_agent.study import bounds as B
    b = {"from": "2015-08-24", "to": "2020-03-09"}
    assert B.inside("2015-08-24", b) and B.inside("2020-03-09", b)
    assert not B.inside("2015-08-21", b) and not B.inside("2020-03-10", b)


def test_relative_dates_resolve_against_the_latest_session_and_after_before_shift_a_day():
    """B2: with a fixed anchor (NOW is Wednesday 2026-11-25 after the close, so the latest completed session is that
    day), {"from": "-1Y"} is the anchor minus one calendar year, {"after": "-1Y"} the day after it, and
    {"before": "-1Y"} the day before it."""
    from api.services.uct_agent.study import bounds as B
    from tests.test_uct_agent_study_series import NOW
    assert B.resolve({"from": "-1Y"}, now=NOW) == {"from": "2025-11-25", "to": None}
    assert B.resolve({"after": "-1Y"}, now=NOW) == {"from": "2025-11-26", "to": None}
    assert B.resolve({"to": "-1Y"}, now=NOW) == {"from": None, "to": "2025-11-25"}
    assert B.resolve({"before": "-1Y"}, now=NOW) == {"from": None, "to": "2025-11-24"}


# ── AUDIT-1 on #3819: a DESCENDING range is sorted (by date); a prep inside a range defers to it; D6 / D8 pins ────

ORDER_CASES = [
    # descending "between" / "range" (years and month forms): only the sorted span satisfies them
    ("events between 2022 and 2015", {"from": "2015", "to": "2022"}, True),
    ("events between 2022 and 2015", {"from": "2022", "to": "2015"}, False),       # not even a valid bound
    ("events between 2022 and 2015", {"from": "2022"}, False),
    ("SPY 2022 to 2015 after a 3% drop", {"from": "2015", "to": "2022"}, True),
    ("SPY 2022 to 2015 after a 3% drop", {"from": "2015", "to": "2021"}, False),
    ("events between March 2022 and June 2015", {"from": "2015-06", "to": "2022-03"}, True),
    ("events between March 2022 and June 2015", {"from": "2015", "to": "2022"}, False),
    # a prep date INSIDE a range defers to the range, which is sorted ("from 2022 to 2015" = 2015..2022)
    ("SPY after 3% drops from 2022 to 2015", {"from": "2015", "to": "2022"}, True),
    ("SPY after 3% drops from 2022 to 2015", {"from": "2022", "to": "2022"}, False),
    # ascending controls, unchanged
    ("events between 2015 and 2022", {"from": "2015", "to": "2022"}, True),
    ("SPY 2015 to 2022 after a 3% drop", {"from": "2015", "to": "2022"}, True),
    ("SPY after 3% drops from 2015 to 2022", {"from": "2015", "to": "2022"}, True),
    ("SPY after 3% drops from 2015 to 2022", {"from": "2016", "to": "2022"}, False),
    # D8: a descending compared PAIR is sorted
    ("compare 2022 vs 2015", {"from": "2015", "to": "2022"}, True),
    ("compare 2022 vs 2015", {"from": "2022", "to": "2022"}, False),
]


@pytest.mark.parametrize("text,dates,ok", ORDER_CASES, ids=[f"{t[:30]}|{d}" for t, d, _ok in ORDER_CASES])
def test_a_descending_range_or_pair_is_checked_as_its_sorted_span(text, dates, ok):
    from api.services.uct_agent import date_bounds as D
    why = D.plan_problem(incident_plan(dates), text)
    assert (why is None) == ok, why


def test_d6_years_outside_1900_to_2100_are_refused():
    """D6: the plan grammar reads years 1900 to 2100 only; both edges are inclusive."""
    from api.services.uct_agent import date_bounds as D
    assert D.check({"from": "1850"}) and D.check({"to": "2500"})
    assert D.check({"from": "1899"}) and D.check({"to": "2101"})
    assert D.check({"from": "1900"}) is None and D.check({"to": "2100"}) is None


# ── AUDIT-1 round 2 on #3819: N1 / D13 / D12 / B3 / B7 / B8 pins ───────────────────────────────────────────────

@pytest.mark.parametrize("text,dates,ok", [
    # N1: two dates in the SAME year, months descending: only a date sort (never a year-only one) orders them
    ("events between June 2022 and March 2022", {"from": "2022-03", "to": "2022-06"}, True),
    ("events between June 2022 and March 2022", {"from": "2022-06", "to": "2022-03"}, False),
    ("events between June 2022 and March 2022", {"from": "2022-06", "to": "2022-06"}, False),
    ("events between 2022-06-15 and 2022-06-01", {"from": "2022-06-01", "to": "2022-06-15"}, True),
    ("events between March 2022 and June 2022", {"from": "2022-03", "to": "2022-06"}, True),
    # AUDIT-1's repro, the day form
    ("events between 2022-06-15 and 2022-03-01", {"from": "2022-03-01", "to": "2022-06-15"}, True),
    ("events between 2022-06-15 and 2022-03-01", {"from": "2022-06-15", "to": "2022-06-15"}, False),
])
def test_n1_a_same_year_range_is_sorted_by_date(text, dates, ok):
    from api.services.uct_agent import date_bounds as D
    why = D.plan_problem(incident_plan(dates), text)
    assert (why is None) == ok, why


@pytest.mark.parametrize("v", ["2022-02-30", "2022-13", "2022-00", "2022-04-31", "2021-02-29", "2022-13-01", "2022-1"])
def test_d13_an_invalid_date_is_refused_by_the_check_and_the_validator(v):
    from api.services.uct_agent import date_bounds as D
    assert D.abs_parts(v) is None
    assert D.check({"from": v}) and D.check({"to": v})
    _n, why = P.validate(incident_plan({"from": v}))
    assert why is not None and why["code"] == "bad_dates"


@pytest.mark.parametrize("dates", [{"from": "2015", "after": "2014"}, {"to": "2015-13"}, {"to": "soon"},
                                   {"from": "2015-02-30"}])
def test_d13_plan_problem_refuses_an_invalid_dates_bound_for_a_stated_bound(dates):
    """D13 (AUDIT-1's repro): plan_problem itself refuses a malformed bound for "since 2015" (never a crash, never a pass)."""
    from api.services.uct_agent import date_bounds as D
    why = D.plan_problem(incident_plan(dates), INCIDENT)
    assert why is not None and "no valid dates bound" in why


def test_d13_a_valid_leap_day_and_month_edges_are_accepted():
    from api.services.uct_agent import date_bounds as D
    assert D.abs_parts("2020-02-29") == (2020, 2, 29)
    assert D.abs_parts("2022-01") == (2022, 1, None) and D.abs_parts("2022-12") == (2022, 12, None)


@pytest.mark.parametrize("text,dates,ok", [
    # D12: several stated periods with NO compared pair among them (nothing else supplies the outer start)
    ("in 2008, in 2015, in 2022, how did breadth behave", {"from": "2008", "to": "2022"}, True),
    ("in 2008, in 2015, in 2022, how did breadth behave", {"from": "2008-12-31", "to": "2022"}, False),
    ("in 2008, in 2015, in 2022, how did breadth behave", {"from": "2015", "to": "2022"}, False),
    ("in 2022, in 2015, in 2008, how did breadth behave", {"from": "2008", "to": "2022"}, True),
    ("during 2022, during 2008", {"from": "2008", "to": "2022"}, True),
    ("during 2022, during 2008", {"from": "2022", "to": "2022"}, False),
    ("in the 2010s, in 2022", {"from": "2010", "to": "2022"}, True),
    ("in the 2010s, in 2022", {"from": "2010-12-31", "to": "2022"}, False),
    # AUDIT-1's repro
    ("how did SPY trade during 2008, and then during 2022", {"from": "2008", "to": "2022"}, True),
    ("how did SPY trade during 2008, and then during 2022", {"from": "2022", "to": "2022"}, False),
])
def test_d12_the_outer_span_starts_at_the_earliest_periods_first_day(text, dates, ok):
    from api.services.uct_agent import date_bounds as D
    why = D.plan_problem(incident_plan(dates), text)
    assert (why is None) == ok, why


def test_b3_an_undated_row_is_never_inside_the_dates():
    from api.services.uct_agent.study import bounds as B
    b = {"from": "2015-01-01", "to": None}
    for d in (None, 20150102, "", {"date": "2015-06-01"}):
        assert B.inside(d, b) is False, d
    assert B.inside(None, None) is True                 # no bound: nothing is cut
    t = O.Table(type="events", columns=[{"key": "date", "type": "date"}],
                rows=[{"date": "2016-01-04"}, {"date": None}, {}], sources=frozenset())
    assert B.outside(t, b) == 2 and [r.get("date") for r in B.cut(t, b).rows] == ["2016-01-04"]


def test_b7_relative_sessions_count_back_from_the_anchor_session():
    """-NS is the N-th session BEFORE the latest completed one (the anchor is -0S): both boundary sessions pinned."""
    from api.services.uct_agent.study import bounds as B
    from api.services.uct_agent.study import today as T
    from tests.test_uct_agent_study_series import NOW
    cal = list(T.calendar_through("2026-11-25"))
    assert cal[-1] == "2026-11-25"
    assert B.resolve({"from": "-0S"}, now=NOW)["from"] == "2026-11-25"
    assert B.resolve({"from": "-1S"}, now=NOW)["from"] == cal[-2] == "2026-11-24"
    assert B.resolve({"from": "-5S"}, now=NOW)["from"] == cal[-6]
    assert B.resolve({"from": "-600S"}, now=NOW)["from"] == cal[-601]
    assert B.resolve({"to": "-1S"}, now=NOW)["to"] == "2026-11-24"


def test_b8_a_timestamped_row_is_bounded_by_its_date():
    from api.services.uct_agent.study import bounds as B
    b = {"from": "2015-01-01", "to": "2020-12-31"}
    assert B.inside("2015-12-31T15:00", {"from": None, "to": "2015-12-31"})    # AUDIT-1's repro, the to-edge
    assert B.inside("2020-12-31T15:30:00", b) and B.inside("2015-01-01T00:00:00-05:00", b)
    assert not B.inside("2021-01-01T09:30:00", b) and not B.inside("2014-12-31T23:59:59", b)


def test_b9_a_one_day_bound_is_not_empty():
    """B9: from == to is a one-day window, never empty; only a start AFTER the end is."""
    from api.services.uct_agent.study import bounds as B
    assert B.empty({"from": "2015-06-01", "to": "2015-06-01"}) is False
    assert B.empty({"from": "2015-06-02", "to": "2015-06-01"}) is True
    assert B.empty({"from": "2015-06-01", "to": None}) is False and B.empty(None) is False


def test_b9_a_one_day_study_runs_and_returns_its_rows(world):
    _n, res = _run(incident_plan({"from": "2015-08-24", "to": "2015-08-24"}), turn="t-b9")
    assert all(v == ("ok", None) for v in _status(res).values()), _status(res)
    assert [r["date"] for r in res["tables"]["n1"].rows] == ["2015-08-24"]
    assert [r["date"] for r in res["tables"]["n2"].rows] == ["2015-08-24"]
