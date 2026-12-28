"""ANALOG studies, trader-grade (2026-12-04): "when has breadth looked like today, and what happened next".

The engine already had the search (`similar`, ops/similar.py: the Breadth workstream's weighted z-scored distance, a
drift-tested copy). This suite pins what makes it an ANSWER:
* EXPLICIT SIMILARITY CRITERIA in the answer (present.research()["criteria"], UCT's fixed words): the reference session,
  every measure compared with its weight, how closeness is measured, the sessions the comparison covers, the gap rule
  and the missing-data rule. With `profile: true`, each similar session's readings of the measures (columns) and the
  reference session's own readings (a criteria line), so a member sees WHY a session is similar.
* The same presentation as #3819: the window line names SIMILAR SESSIONS (not "rows"), the computed summary of what
  followed, the coverage counts (too recent / missing / overlapping windows) from the forward step's own counting.
* The same DATE rules: a plan's dates bound both the candidates and the statistics' window (nothing before them shapes
  the comparison), and the analogs reported.
* Bounded: every criteria line fits the card (STUDY_MAX_FACT_CHARS), and the most a plan can disclose fits its count.
Fixtures: the series suite's INVENTED breadth and SPY. No real market value appears here.
"""
from __future__ import annotations

import re

import pytest

from api.services.uct_agent.study import display as D
from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import ops as O
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import present
from api.services.uct_agent.study import today as T
from api.services.uct_agent.study.display import fmt_date

from tests.test_uct_agent_study_series import BREADTH, SPY_CLOSE, _breadth_rows, world  # noqa: F401
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

US = {"ds": "breadth.daily", "key": {"universe": "us"}, "field": BREADTH}
LABELS = {"pct_above_50sma": "% of Stocks Above 50-Day MA", "pct_above_200sma": "% of Stocks Above 200-Day MA",
          "net_new_high_low": "Net New 52-Week Highs-Lows", "adv_decline": "Net Advancers (Daily)"}


def analog_plan(args=None, dates=None, fwd=True):
    a = {"top_n": 5, **({"horizons": [{"sessions": 20}]} if fwd else {}), **(args or {})}
    plan = {"v": 1, "nodes": [{"id": "n1", "op": "similar", "in": {"a": US, **({"fwd": SPY_CLOSE} if fwd else {})},
                               "args": a}], "show": {"tables": ["$n1"], "summary": "similar.v1"}}
    if dates is not None:
        plan["dates"] = dates
    return plan


def _run(plan, turn="t-analog"):
    norm, why = P.validate(plan)
    assert why is None, why
    res = X.run(norm, user_id=7, turn_id=turn)
    assert res["nodes"][0]["status"] == "ok", res["nodes"][0]
    return norm, res, present.for_member(res, norm, res["tables"])["answer"]


# ── the similarity criteria, stated ─────────────────────────────────────────────────────────────────────────────

def test_the_answer_states_the_similarity_criteria(world):
    _norm, res, ans = _run(analog_plan({"weights": {"pct_above_50sma": 2.0}}))
    c = res["nodes"][0]["counts"]
    crit = ans["research"]["criteria"]
    joined = " ".join(crit)
    ref = c["ref"]
    assert crit[0].startswith(f"Similarity: the 5 sessions most like {fmt_date(ref)}, across 4 measures: ")
    for k, lab in LABELS.items():
        assert f"{lab} (weight {2 if k == 'pct_above_50sma' else 1:g})" in joined
    assert (f"over the {c['sessions']:,} sessions compared ({fmt_date(c['window_from'])} to {fmt_date(c['window_to'])})"
            in joined)
    assert f"at least {c['min_gap']} sessions before {fmt_date(ref)}" in joined
    assert "missing more than 40% of the measures" in joined
    assert "0 = identical" in joined


def test_the_window_line_names_similar_sessions_and_the_sessions_searched(world):
    _norm, res, ans = _run(analog_plan())
    t = res["tables"]["n1"]
    ds = sorted(r["date"] for r in t.rows)
    c = res["nodes"][0]["counts"]
    w = ans["research"]["window"]["text"]
    assert w.startswith(f"Similar sessions from {fmt_date(ds[0])} to {fmt_date(ds[-1])}, 5 similar sessions "
                        f"(searched {fmt_date(c['window_from'])} to {fmt_date(c['window_to'])})."), w
    assert res["window"]["used"]["kind"] == "analogs"


def test_coverage_comes_from_the_forward_steps_own_counting(world):
    _norm, res, ans = _run(analog_plan({"horizons": [{"sessions": 20}, {"months": 6}]}))
    t = res["tables"]["n1"]
    cov = t.meta["coverage"]
    assert set(cov) >= {"too_recent", "missing", "overlapping"} and all(isinstance(v, int) for v in cov.values())
    assert cov["too_recent"] == sum(1 for r in t.rows if r["close.20s"] is None)
    for line in D.coverage_lines(cov):
        assert line in ans["research"]["caveats"]
    # the summary is the forward columns', computed here
    assert [r["measure"] for r in ans["research"]["summary"]["rows"]][0].startswith("Close")


def test_profile_shows_each_sessions_readings_and_the_references(world):
    _norm, res, ans = _run(analog_plan({"profile": True}))
    t = res["tables"]["n1"]
    by = {f: dict(_breadth_rows(f)) for f in BREADTH}
    for f in BREADTH:
        col = t.column(f)
        assert col is not None and col["label"] == LABELS[f] and col["source"]
        for r in t.rows:
            assert r[f] == pytest.approx(by[f][r["date"]], abs=1e-12)
    ref = res["nodes"][0]["counts"]["ref"]
    line = next(x for x in ans["research"]["criteria"] if x.startswith(f"On {fmt_date(ref)}: "))
    for f in BREADTH:
        assert f"{LABELS[f]} {D.fmt(by[f][ref], D.fmt_kind(t.column(f)))}" in line
    # profile turned OFF explicitly: no reading columns and no reference line
    _norm, res2, ans2 = _run(analog_plan({"profile": False}), turn="t-np")
    assert res2["tables"]["n1"].column("pct_above_50sma") is None
    assert not any(x.startswith("On ") for x in ans2["research"]["criteria"])


def test_profile_is_the_default_for_a_searched_analog_study(world):
    """Owner 2026-12-04 (Q1): showing why a session matched is the point, so a plan that says nothing gets the profile."""
    _norm, res, ans = _run(analog_plan(), turn="t-default")
    t = res["tables"]["n1"]
    assert [c["key"] for c in t.columns][:2 + len(BREADTH)] == ["date", "distance", *BREADTH]
    ref = res["nodes"][0]["counts"]["ref"]
    assert any(x.startswith(f"On {fmt_date(ref)}: ") for x in ans["research"]["criteria"])
    assert t.meta["analogs"]["reference"]


def test_the_held_preset_gets_no_default_profile(monkeypatch):
    """The default never reaches the held preset (it holds dates only): no readings, no reference line."""
    from api.services.uct_agent.study.datasets import analogs as AN
    from api.services.uct_agent.study.ops import Result, Table
    from api.services.uct_agent.study.ops import similar as SIM
    held = Table(type="table", columns=[{"key": "date", "type": "date"}, {"key": "distance", "type": "number"}],
                 rows=[{"date": "2020-03-16", "distance": 0.5}], ordered=True, meta={"ref": "2026-11-24"})
    monkeypatch.setattr(AN, "held_table", lambda n: Result(held, counts={"ref": "2026-11-24"}, notes=[]))
    res = SIM._similar({}, {"preset": "analogs.breadth"}, {})
    assert res.table.keys() == ["date", "distance"]
    assert "reference" not in res.table.meta["analogs"] and res.table.meta["analogs"]["preset"] is True


def test_profile_is_refused_with_the_held_preset():
    spec = O.OPS["similar"]
    assert spec.check_args({"preset": "analogs.breadth", "profile": True}) is not None
    assert spec.check_args({"profile": "yes"}) is not None
    assert spec.check_args({"profile": True}) is None


def test_the_plans_dates_bound_the_candidates_the_statistics_and_the_criteria(world):
    _norm, res, ans = _run(analog_plan(dates={"from": "2015"}))
    c = res["nodes"][0]["counts"]
    first = next(d for d in T.calendar_through("2015-01-31") if d >= "2015-01-01")
    assert c["window_from"] == first
    assert all(r["date"] >= "2015-01-01" for r in res["tables"]["n1"].rows)
    assert f"({fmt_date(first)} to " in " ".join(ans["research"]["criteria"])
    assert ans["research"]["window"]["text"].startswith("Since 2015: similar sessions from ")


# ── bounded and fail-closed wording ─────────────────────────────────────────────────────────────────────────────

def _meta(n_measures=16, label_len=48, profile=False, preset=False):
    ms = [{"key": f"m{i}", "label": ("Measure %02d " % i).ljust(label_len, "x"), "weight": 1.0 + i % 3}
          for i in range(n_measures)]
    m = {"ref": "2026-11-24", "measures": ms, "returned": 5, "sessions": 4700, "window_from": "2008-01-02",
         "window_to": "2026-11-24", "min_gap": 10, "preset": preset}
    if profile:
        m["reference"] = [{"label": x["label"], "value": "+123,456.00%"} for x in ms]
    return m


@pytest.mark.parametrize("kw", [{}, {"profile": True}, {"preset": True}, {"n_measures": 1}])
def test_every_criteria_line_fits_the_card(kw):
    lines = D.criteria_lines(_meta(**kw))
    assert 1 <= len(lines) <= D.MAX_CRITERIA_LINES
    assert all(len(x) <= present.STUDY_MAX_FACT_CHARS for x in lines), [len(x) for x in lines]
    joined = " ".join(lines)
    for x in _meta(**kw)["measures"]:
        assert x["label"] in joined                   # every measure is named, none cut


def test_the_preset_criteria_say_where_the_held_answer_comes_from():
    lines = D.criteria_lines(_meta(preset=True))
    assert any("as UCT holds them for the analogue deck" in x for x in lines)
    assert not any("sessions compared" in x for x in lines)


def test_no_criteria_without_an_analog_table():
    assert D.criteria_lines(None) == [] and D.criteria_lines({}) == []


# ── AUDIT-2 NO-GO on #3878 (2026-12-04): the criteria are NEVER more than MAX_CRITERIA_LINES, at run time ─────────
# With profile on (the default) and 16 measures, labels of 54+ characters ran the criteria past the cap, and the card
# dropped its last facts. Now the reference readings move to Details when they would overflow, and a line says so.

def _worst(label_len=100, value="+123,456,789.00 percent of the index"):
    m = _meta(n_measures=16, label_len=label_len, profile=True)
    for r in m["reference"]:
        r["value"] = value
    return m


@pytest.mark.parametrize("label_len", [30, 48, 52, 54, 56, 80, 100])
def test_the_criteria_never_pass_the_cap_and_every_reading_is_kept(label_len):
    m = _worst(label_len)
    lines, moved = D.criteria_parts(m)
    assert lines == D.criteria_lines(m)
    assert 1 <= len(lines) <= D.MAX_CRITERIA_LINES, (label_len, len(lines))
    assert all(len(x) <= present.STUDY_MAX_FACT_CHARS for x in lines + moved)
    joined, kept = " ".join(lines), " ".join(lines + moved)
    for x in m["measures"]:
        assert x["label"] in joined                   # every measure is named on the card
    for r in m["reference"]:
        assert f"{r['label']} {r['value']}" in kept   # every reference reading is kept: on the card or in Details
    if moved:
        assert any(D.CRITERIA_MOVED in x for x in lines) and not any(x.startswith("On ") for x in lines)


def test_even_absurd_labels_never_pass_the_cap_and_nothing_is_lost():
    m = _worst(label_len=400)                       # far past any catalog label: the measures themselves overflow
    lines, moved = D.criteria_parts(m)
    assert len(lines) == D.MAX_CRITERIA_LINES and moved
    assert any(D.CRITERIA_MOVED in x for x in lines)
    kept = " ".join(lines + moved)
    for x in m["measures"]:
        assert f"{x['label']} (weight {x['weight']:g})" in kept      # the measure WITH its weight (not just a reading)
    for r in m["reference"]:
        assert f"{r['label']} {r['value']}" in kept


def test_reference_readings_that_fit_stay_on_the_card():
    m = _meta(n_measures=4, label_len=30, profile=True)
    lines, moved = D.criteria_parts(m)
    assert moved == [] and any(x.startswith("On ") for x in lines)
    assert not any(D.CRITERIA_MOVED in x for x in lines)


@pytest.mark.parametrize("with_outcome", [False, True])
def test_the_research_block_carries_the_moved_readings_for_details(with_outcome):
    from api.services.uct_agent.study.ops import Table
    m = _worst()
    cols = [{"key": "date", "type": "date"}]
    rows = []
    if with_outcome:      # an analog table with what followed (forward): the research block's outcome path
        cols.append({"key": "close.20s", "type": "percent", "unit": "percent", "measure": "return", "of": "close",
                     "horizon": "20 sessions", "direction": "after"})
        rows = [{"date": "2020-01-02", "close.20s": 1.0}, {"date": "2021-01-04", "close.20s": -2.0}]
    t = Table(type="table", columns=cols, rows=rows, meta={"analogs": m})
    plan = {"v": 1, "nodes": [{"id": "n1", "op": "similar", "in": {}, "args": {}}], "show": {"tables": ["$n1"]}}
    rs = present.research(plan, [{"id": "n1", "status": "ok"}], {"n1": t}, None)
    assert (rs["summary"] is not None) is with_outcome
    assert len(rs["criteria"]) <= D.MAX_CRITERIA_LINES and rs["criteria_details"] == D.criteria_parts(m)[1] != []


def test_the_card_bound_covers_criteria_too():
    from tests.test_uct_agent_study_multi import _worst_case_plan
    plan = _worst_case_plan()
    worst = 1 + len(present.proxy_lines(plan)) + len(present.alignment_lines(plan)) + D.MAX_CRITERIA_LINES
    assert worst <= present.STUDY_MAX_FACTS
    # after the master merge (#3910, #3912): the criteria beside a calendar rule's or a thrust's own lines would not
    # fit, so an analog step shares no plan with either (plan.validate one_event_rule, pinned below)


@pytest.mark.parametrize("second", [
    {"id": "n2", "op": "calendar_events", "in": {"s": SPY_CLOSE}, "args": {"rule": "month", "month": 12}},
    {"id": "n2", "op": "find", "in": {"b": {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"}},
     "args": {"cond": {"s": "b", "op": "thrust", "v": [20, 80], "within": 10}, "episodes": "all"}},
    {"id": "n2", "op": "similar", "in": {"a": US}, "args": {"top_n": 5}}])
def test_an_analog_step_shares_no_plan_with_another_event_rule(world, second):
    # (#3878 master merge, 12-05) an analog's criteria (up to MAX_CRITERIA_LINES) beside a calendar rule's or a thrust's
    # lines could pass STUDY_MAX_FACTS: one analog search, calendar rule or breadth thrust per plan (one_event_rule)
    p = analog_plan()
    p["nodes"].append(second)
    _norm, why = P.validate(p)
    assert why is not None and why["code"] == "one_event_rule", why
    assert P.validate(analog_plan())[1] is None


# ── the guide ───────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_guide_shows_an_analog_study():
    from api.services.uct_agent.study import guide
    ex = [p for _w, p in guide.EXAMPLES if any(n["op"] == "similar" for n in p["nodes"])]
    assert ex, "no analog example"
    n = next(n for n in ex[0]["nodes"] if n["op"] == "similar")
    assert "fwd" in n["in"] and n["args"].get("profile") is True and n["args"].get("horizons")
    assert "ANALOGS" in guide.ANALOG_RULE and "profile" in guide.ANALOG_RULE


def test_the_analog_guide_example_validates_and_runs(world):
    from api.services.uct_agent.study import guide
    plan = next(p for _w, p in guide.EXAMPLES if any(n["op"] == "similar" for n in p["nodes"]))
    _norm, res, ans = _run(plan, turn="t-guide")
    assert ans["research"]["criteria"] and ans["research"]["summary"]


def test_nothing_new_reaches_the_model(world):
    norm, res, _ans = _run(analog_plan({"profile": True}))
    note = P.request_note(norm)
    assert not re.search(r"\d", note)
    h = res["nodes"][0]["handle"]
    assert h["level"] == "none"                       # breadth and price sources: `none` for the model


# ── self-mutant pins (premutant 2026-12-04: A2, A4, A10, P2, G1) ─────────────────────────────────────────────────

def test_an_explicit_profile_is_refused_by_the_held_preset_even_when_it_is_available(monkeypatch):
    from api.services.uct_agent.study.datasets import analogs as AN
    monkeypatch.setattr(AN, "check_available", lambda: None)
    spec = O.OPS["similar"]
    why = spec.check_args({"preset": "analogs.breadth", "profile": True})
    assert why and "dates only" in why
    assert spec.check_args({"preset": "analogs.breadth"}) is None


def test_a_field_two_series_share_names_its_series(world):
    ny = {"ds": "breadth.daily", "key": {"universe": "nyse"}, "field": BREADTH[:1]}
    plan = analog_plan()
    plan["nodes"][0]["in"]["b"] = ny
    _norm, res, ans = _run(plan, turn="t-shared")
    labels = [m["label"] for m in res["tables"]["n1"].meta["analogs"]["measures"]]
    lab = LABELS[BREADTH[0]]
    assert f"{lab} (us)" in labels and f"{lab} (nyse)" in labels
    assert LABELS[BREADTH[1]] in labels                     # an unshared field keeps its plain label
    assert f"{lab} (nyse)" in " ".join(ans["research"]["criteria"])


def test_the_criteria_count_only_the_analogs_reported_inside_the_dates(world):
    _norm, res, ans = _run(analog_plan(dates={"to": "2020"}), turn="t-to")
    rows = res["tables"]["n1"].rows
    c = res["nodes"][0]["counts"]
    assert c.get("outside_dates", 0) > 0                    # analogs after 2020 were found, then not reported
    assert res["tables"]["n1"].meta["analogs"]["returned"] == len(rows)
    assert ans["research"]["criteria"][0].startswith(f"Similarity: the {len(rows)} sessions most like ")


def test_the_criteria_are_stated_with_no_outcome_series(world):
    _norm, res, ans = _run(analog_plan(fwd=False), turn="t-nofwd")
    rs = ans["research"]
    assert rs["summary"] is None and rs["criteria"] and rs["criteria"][0].startswith("Similarity: ")


def test_the_guide_lines_carry_the_analog_rule(monkeypatch):
    from api.services.uct_agent.study import guide
    from api.services.uct_agent.study import kinds as skinds
    monkeypatch.setenv(skinds.STUDY_ENV, "1")
    assert guide.ANALOG_RULE in guide.guide_lines()


# ── OVERLAP is counted in DATE order, never row order (2026-12-05): analog rows arrive by DISTANCE ───────────────

def _hand_overlaps(entries, sessions):
    """Independent count: walk entries in DATE order; one starting on or before the open window's last session overlaps."""
    cal = list(T.calendar_through(max(entries)))
    cal += [None] * (sessions + 1)
    idx = {d: i for i, d in enumerate(cal) if d}
    n, end = 0, None
    for e in sorted(entries):
        if end is not None and idx[e] <= end:
            n += 1
        end = max(end if end is not None else -1, idx[e] + sessions)
    return n


def test_analog_overlap_counts_the_windows_in_date_order_not_distance_order(world):
    _norm, res, ans = _run(analog_plan({"top_n": 10}), turn="t-analog-ov")
    t = res["tables"]["n1"]
    entries = [r["entry"] for r in t.rows if r.get("entry")]
    assert entries != sorted(entries)                            # the fixture's rows really are out of date order
    want = _hand_overlaps(entries, 20)
    assert t.meta["coverage"]["overlapping"] == want, (t.meta["coverage"], want)
    if want == 0:
        assert not any("whose window starts inside" in c for c in ans["research"]["caveats"])


@pytest.mark.parametrize("shuffle", [False, True])
def test_the_overlap_marks_do_not_depend_on_row_order(shuffle):
    from api.services.uct_agent.study.ops import series_ops as SO
    cal = [f"2020-02-{d:02d}" for d in range(1, 29)]                                        # invented sessions
    idx = {d: i for i, d in enumerate(cal)}
    entries = [cal[0], cal[3], cal[10], cal[12], cal[20]]                                  # 5-session windows
    rows = list(reversed(entries)) if shuffle else entries
    end = lambda e: cal[min(idx[e] + 5, len(cal) - 1)]                                     # noqa: E731
    marks = SO.overlap_marks(rows, end)
    flagged = sorted(e for e, m in zip(rows, marks) if m)
    assert flagged == [cal[3], cal[12]]                            # 3 starts inside 0's window, 12 inside 10's
    skip = SO.overlap_marks(rows, end, skip=True)
    assert sorted(e for e, m in zip(rows, skip) if m) == [cal[3], cal[12]]
    assert SO.overlap_marks([None, cal[0], cal[1]], end) == [False, False, True]           # no entry: never marked
