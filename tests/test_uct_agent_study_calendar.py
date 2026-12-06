"""Calendar studies (P3 seasonality, 2026-12-04): `calendar_events` turns ONE rule from a closed set into dated events on
the NYSE calendar, and the existing stats / forward / research summary report them.

What this suite pins (the coordinator's five additions to the approved spec):
  1. SMALL SAMPLES: n is stated in the interpretation ("(n = 23)") and the caveat says "Small sample" below 30; no
     tendency word ("usually", "more often than not") ever appears in a calendar answer.
  2. OVERLAP: whole windows never share a session and the answer says so; one-session events (weekday) measured over a
     longer horizon go through forward's overlap counting (and non_overlapping), stated.
  3. ELECTION / MIDTERM: a fixed rule (divisible by 4; even and not divisible by 4), stated in the answer.
  4. HOLIDAYS: only holidays the NYSE calendar holds; any other name is refused BY NAME; half-days are stated.
  5. THE QUALITY BAR: the plan's dates enforced (a window partly outside them is counted, never measured), numbers
     rounded and labelled, the summary computed server-side, the interpretation bound to it, the SPY proxy disclosed.
And a DIFFERENTIAL: every rule's windows and returns against an independent hand computation that reads the calendar
dataset (market_calendar.json) directly, holiday shifts and half-days included.

Every close is INVENTED (the series suite's synthetic SPY walk). No real market value appears here.
"""
from __future__ import annotations

import json
import math
from datetime import date, timedelta
from pathlib import Path

import pytest
from tests._study_fixtures import refused_before_and_at_run

from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import guide
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import present
from api.services.uct_agent.study import today as T

from tests.test_uct_agent_study_series import _spy_bars, world  # noqa: F401 — fixture used by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

SPY = {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close"}
TODAY = "2026-11-25"                                   # the series suite's NOW: the latest stored session
FIRST = T.ERA_FLOOR["price.daily"]                     # research reads price history from here
DATASET = Path(__file__).resolve().parents[1] / "app/src/lib/marketClock/market_calendar.json"
TENDENCY = ("usually", "more often than not", "consistent direction")


# ── the INDEPENDENT hand computation: the calendar dataset's own rows, a day-by-day walk, the fixture's closes ─────

def _dataset() -> dict:
    return json.loads(DATASET.read_text(encoding="utf-8"))


def _closed() -> dict:
    return {h["date"]: h["name"] for h in _dataset()["holidays"]}


def _half() -> set:
    return {e["date"] for e in _dataset()["early_closes"]}


def _is_session(d: date) -> bool:
    return d.weekday() < 5 and d.isoformat() not in _closed()


def _days(lo: str, hi: str) -> list:
    d, end, out = date.fromisoformat(lo), date.fromisoformat(hi), []
    while d <= end:
        if _is_session(d):
            out.append(d.isoformat())
        d += timedelta(days=1)
    return out


def _prev(d: str) -> str:
    x = date.fromisoformat(d) - timedelta(days=1)
    while not _is_session(x):
        x -= timedelta(days=1)
    return x.isoformat()


def _next_n(d: str, n: int) -> list:
    x, out = date.fromisoformat(d), []
    while len(out) < n:
        x += timedelta(days=1)
        if _is_session(x):
            out.append(x.isoformat())
    return out


def _prev_n(d: str, n: int) -> list:
    x, out = date.fromisoformat(d), []
    while len(out) < n:
        x -= timedelta(days=1)
        if _is_session(x):
            out.append(x.isoformat())
    return sorted(out)


def _closes() -> dict:
    return {b["t"]: b["c"] for b in _spy_bars()}


def _hand(windows: list) -> list:
    """[(first, entry, exit, n sessions, half-days, return or None)] for windows [[sessions]] (the plan's rule)."""
    c, out = _closes(), []
    for ss in windows:
        if ss[-1] < FIRST or ss[0] > TODAY:
            continue
        entry = _prev(ss[0])
        ret = None
        if entry >= FIRST and ss[-1] <= TODAY:
            ret = (c[ss[-1]] / c[entry] - 1.0) * 100.0
        out.append((ss[0], entry, ss[-1], len(ss), sum(1 for d in ss if d in _half()), ret))
    return out


def _month_windows(m: int) -> list:
    out = []
    for y in range(2003, 2027):
        last = (date(y + (m == 12), m % 12 + 1, 1) - timedelta(days=1)).isoformat()
        out.append(_days(f"{y}-{m:02d}-01", last))
    return out


# ── running a plan ─────────────────────────────────────────────────────────────────────────────────────────────

def _plan(args, *, then=None, dates=None):
    nodes = [{"id": "n1", "op": "calendar_events", "in": {"s": SPY}, "args": args}]
    if then is None and args.get("rule") != "weekday":
        nodes.append({"id": "n2", "op": "stats", "in": {"t": "$n1"}, "args": {"of": "close.window"}})
    else:
        nodes += then or []
    plan = {"v": 1, "nodes": nodes, "show": {"tables": [f"${n['id']}" for n in nodes],
                                             "summary": "stats.v1" if nodes[-1]["op"] == "stats" else "tables.v1"}}
    if dates:
        plan["dates"] = dates
    return plan


def _run(plan):
    norm, why = P.validate(plan)
    assert why is None, why
    res = X.run(norm, user_id=7, turn_id="t-cal")
    return norm, res


def _rec(res, nid="n1"):
    return next(n for n in res["nodes"] if n["id"] == nid)


def _research(norm, res) -> dict:
    return present.for_member(res, norm, res["tables"])["answer"]["research"]


def _got(res) -> list:
    return [(r["date"], r["entry"], r["exit"], r["sessions"], r["half_days"], r["close.window"])
            for r in res["tables"]["n1"].rows]


def _same(got: list, want: list):
    assert [g[:5] for g in got] == [w[:5] for w in want]
    for g, w in zip(got, want):
        assert (g[5] is None) == (w[5] is None), g
        if w[5] is not None:
            assert math.isclose(g[5], w[5], rel_tol=0, abs_tol=1e-9), (g, w)


# ── the differential ───────────────────────────────────────────────────────────────────────────────────────────

def test_every_december_matches_the_hand_computation(world):
    norm, res = _run(_plan({"rule": "month", "month": 12}))
    assert _rec(res)["status"] == "ok", _rec(res)
    want = _hand(_month_windows(12))
    _same(_got(res), want)
    assert len(want) == 23 and all(w[5] is not None for w in want)


def test_a_quarter_matches_the_hand_computation(world):
    norm, res = _run(_plan({"rule": "quarter", "quarter": 3}))
    want = _hand([_days(f"{y}-07-01", f"{y}-09-30") for y in range(2003, 2027)])
    _same(_got(res), want)
    # Q3 2003 starts before the stored history: counted, never measured over the part that is held
    assert want[0][5] is None and _rec(res)["counts"]["before_history"] == 1


@pytest.mark.parametrize("of", ["month", "quarter", "year"])
@pytest.mark.parametrize("which", ["first_sessions", "last_sessions"])
def test_first_and_last_n_sessions_match_the_hand_computation(world, of, which):
    norm, res = _run(_plan({"rule": which, "n": 5, "of": of}))
    periods = []
    for y in range(2003, 2027):
        if of == "year":
            periods.append(_days(f"{y}-01-01", f"{y}-12-31"))
            continue
        step = 1 if of == "month" else 3
        for m in range(1, 13, step):
            last = (date(y + (m + step > 12), (m + step - 1) % 12 + 1, 1) - timedelta(days=1)).isoformat()
            periods.append(_days(f"{y}-{m:02d}-01", last))
    wins = [(p[:5] if which == "first_sessions" else p[-5:]) for p in periods if len(p) >= 5]
    _same(_got(res), _hand(sorted(wins)))


@pytest.mark.parametrize("key,names", [
    ("new_year", ("New Year's Day", "New Year's Day (observed)")),
    ("christmas", ("Christmas Day", "Christmas Day (observed)")),
    ("independence", ("Independence Day", "Independence Day (observed)")),
    ("thanksgiving", ("Thanksgiving Day",)),
    ("good_friday", ("Good Friday",)),
])
@pytest.mark.parametrize("rule", ["before_holiday", "after_holiday", "holiday_week"])
def test_holiday_windows_follow_the_calendars_own_closures(world, key, names, rule):
    """The OBSERVED closure (a holiday on a weekend closes the market the Friday before or Monday after) is the anchor,
    exactly as the calendar dataset holds it; a year with no closure has no window."""
    args = {"rule": rule, "holiday": key, **({"n": 3} if rule != "holiday_week" else {})}
    norm, res = _run(_plan(args))
    wins = []
    for d, nm in sorted(_closed().items()):
        if nm not in names:
            continue
        if rule == "before_holiday":
            wins.append(_prev_n(d, 3))
        elif rule == "after_holiday":
            wins.append(_next_n(d, 3))
        else:
            day = date.fromisoformat(d)
            mon, fri = day - timedelta(days=day.weekday()), day + timedelta(days=4 - day.weekday())
            wins.append(_days(mon.isoformat(), fri.isoformat()))
    _same(_got(res), _hand(sorted(wins)))


def test_any_holiday_is_every_scheduled_closure_and_never_an_unscheduled_one(world):
    norm, res = _run(_plan({"rule": "after_holiday", "n": 1, "holiday": "any"}))
    from api.services.uct_agent.study.ops import calendar as CA
    sched = sorted(d for d, nm in _closed().items() if not CA.UNSCHEDULED.match(nm))
    _same(_got(res), _hand([_next_n(d, 1) for d in sched]))
    rs = _research(norm, res)
    assert rs["alignment"][2] == present.CAL_ANY_HOLIDAY


def test_the_holiday_keys_cover_every_scheduled_name_the_calendar_holds():
    """Every closure name in the dataset is one key's (scheduled) or an unscheduled closure, never both or neither."""
    from api.services.uct_agent.study.ops import calendar as CA
    mapped = {}
    for k, (_member, names) in CA.HOLIDAYS.items():
        for nm in names:
            assert nm not in mapped, nm
            mapped[nm] = k
    for nm in set(_closed().values()):
        assert (nm in mapped) != bool(CA.UNSCHEDULED.match(nm)), nm


# ── 4. holidays: unknown names refused BY NAME; half-days stated ───────────────────────────────────────────────

@pytest.mark.parametrize("key,said", [("columbus_day", "Columbus Day"), ("veterans_day", "Veterans Day"),
                                      ("easter", "Easter")])
def test_a_holiday_the_nyse_calendar_does_not_hold_is_refused_by_name(world, key, said):
    norm, res = _run(_plan({"rule": "before_holiday", "n": 3, "holiday": key}))
    rec = _rec(res)
    assert rec["status"] == "refused" and rec["code"] == "unknown_holiday", rec
    assert f"no {said} market holiday" in rec["detail"]
    assert "Thanksgiving Day" in rec["detail"]          # and says which ones it holds


def test_the_thanksgiving_week_states_its_half_day(world):
    norm, res = _run(_plan({"rule": "holiday_week", "holiday": "thanksgiving"}))
    rows = res["tables"]["n1"].rows
    assert all(r["sessions"] == 4 and r["half_days"] == 1 for r in rows)     # Mon, Tue, Wed and the 1 pm Friday
    rs = _research(norm, res)
    n = len(rows)
    assert present.CAL_HALF.format(k=f"{n:,d}", n=f"{n:,d}", what="windows") in rs["alignment"]


def test_half_days_are_counted_per_window_and_stated(world):
    norm, res = _run(_plan({"rule": "month", "month": 12}))
    rows = res["tables"]["n1"].rows
    k = sum(1 for r in rows if r["half_days"])
    assert 0 < k < len(rows)
    rs = _research(norm, res)
    assert present.CAL_HALF.format(k=f"{k:,d}", n=f"{len(rows):,d}", what="windows") in rs["alignment"]


def test_a_year_with_no_closure_has_no_window_and_is_stated(world):
    norm, res = _run(_plan({"rule": "before_holiday", "n": 3, "holiday": "new_year"}))
    held = {int(d[:4]) for d, nm in _closed().items() if nm.startswith("New Year's Day")}
    missing = [y for y in range(int(FIRST[:4]), int(TODAY[:4]) + 1) if y not in held]
    assert missing and _rec(res)["counts"]["no_closure_years"] == len(missing)
    rs = _research(norm, res)
    line = present.CAL_HOLIDAY.format(name="New Year's Day", missing=present.CAL_HOLIDAY_MISSING.format(
        k=f"{len(missing):,d}", name="New Year's Day"))
    assert rs["alignment"][2] == line


def test_juneteenth_has_no_closure_before_2022(world):
    """The NYSE first closed for Juneteenth in 2022: every earlier year in the history has no window, counted."""
    norm, res = _run(_plan({"rule": "after_holiday", "n": 1, "holiday": "juneteenth"}))
    assert _rec(res)["counts"]["no_closure_years"] == 2022 - int(FIRST[:4])
    assert [r["period"][-4:] for r in res["tables"]["n1"].rows] == ["2022", "2023", "2024", "2025", "2026"]


# ── 3. election and midterm years: a fixed rule, stated ────────────────────────────────────────────────────────

@pytest.mark.parametrize("years,keep", [("election", lambda y: y % 4 == 0),
                                        ("midterm", lambda y: y % 2 == 0 and y % 4 != 0)])
def test_election_and_midterm_years_follow_the_fixed_rule_and_say_it(world, years, keep):
    norm, res = _run(_plan({"rule": "quarter", "quarter": 4, "years": years}))
    got = [int(r["period"][-4:]) for r in res["tables"]["n1"].rows]
    want = [y for y in range(2003, 2027) if keep(y) and FIRST <= f"{y}-10-01" <= TODAY]
    assert got == want
    rs = _research(norm, res)
    assert rs["alignment"][2] == present.CAL_YEARS[years]
    assert ("divisible by 4" in present.CAL_YEARS[years])
    noun = "election-year fourth quarters" if years == "election" else "midterm-year fourth quarters"
    n = sum(1 for r in res["tables"]["n1"].rows if r["close.window"] is not None)
    assert any(f"{noun} (n = {n})" in x for x in rs["interpretation"]), rs["interpretation"]


def test_the_year_rule_reaches_weekday_events_too(world):
    norm, res = _run(_plan({"rule": "weekday", "weekday": "fri", "years": "midterm"}))
    assert {r["date"][:4] for r in res["tables"]["n1"].rows} == {"2006", "2010", "2014", "2018", "2022", "2026"}


# ── 1. small samples: n stated, "Small sample" under 30, no tendency words ─────────────────────────────────────

def test_a_december_study_states_n_and_calls_the_sample_small(world):
    norm, res = _run(_plan({"rule": "month", "month": 12}))
    rs = _research(norm, res)
    n = len(res["tables"]["n1"].rows)
    assert 10 <= n < 30                                      # the window the old rule called only "modest"
    assert any(f"Across {n} Decembers (n = {n})" in x for x in rs["interpretation"]), rs["interpretation"]
    assert rs["caveats"][0].startswith(f"Small sample: only {n} completed cases")
    assert not any(w in x for x in rs["interpretation"] for w in TENDENCY), rs["interpretation"]
    assert rs["summary"]["rows"][0]["n"] == f"{n}"


def test_a_large_calendar_sample_still_states_n_without_a_tendency_word(world):
    plan = _plan({"rule": "weekday", "weekday": "mon"}, then=[
        {"id": "n2", "op": "forward", "in": {"s": SPY, "at": "$n1"},
         "args": {"horizons": [{"sessions": 1}], "kind": "return", "entry": "event_close"}},
        {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "close.1s"}}])
    norm, res = _run(plan)
    rs = _research(norm, res)
    n = sum(1 for r in res["tables"]["n2"].rows if r.get("close.1s") is not None)
    assert n >= 30
    assert any(f"after each of {n:,d} Mondays (n = {n:,d})" in x for x in rs["interpretation"]), rs["interpretation"]
    assert not any(w in x for x in rs["interpretation"] for w in TENDENCY)
    assert not any(c.startswith("Small sample") for c in rs["caveats"])


def test_the_small_sample_threshold_is_calendar_only():
    """Other studies keep their own rule (small under 10, modest under 30)."""
    from api.services.uct_agent.study import display as D
    summ = [{"stats": {"n": 20}, "total": 20}]
    assert D.caveats(summ, None)[0].startswith("Modest sample")
    assert D.caveats(summ, None, small_below=D.MODEST_SAMPLE)[0].startswith("Small sample")
    assert D.caveats([{"stats": {"n": 29}, "total": 29}], None, small_below=30)[0].startswith("Small sample")
    assert D.caveats([{"stats": {"n": 30}, "total": 30}], None, small_below=30)[0].startswith("Descriptive")


# ── 2. overlap ─────────────────────────────────────────────────────────────────────────────────────────────────

def test_whole_windows_do_not_overlap_and_the_answer_says_so(world):
    norm, res = _run(_plan({"rule": "first_sessions", "n": 10, "of": "month"}))
    assert res["tables"]["n1"].meta["coverage"]["overlapping"] == 0
    rs = _research(norm, res)
    assert present.CAL_NO_OVERLAP in rs["alignment"][0]


def test_overlapping_windows_are_counted_never_claimed_disjoint(world):
    """`any` holiday with a long window: the sessions after Christmas run into New Year's Day's window."""
    norm, res = _run(_plan({"rule": "after_holiday", "n": 10, "holiday": "any"}))
    ov = res["tables"]["n1"].meta["coverage"]["overlapping"]
    assert ov > 0
    rs = _research(norm, res)
    assert present.CAL_NO_OVERLAP not in rs["alignment"][0]
    assert present.CAL_OVERLAP.format(n=f"{ov:,d}") in rs["alignment"][0]


@pytest.mark.parametrize("rule", ["before_holiday", "after_holiday"])
def test_windows_sharing_one_session_count_as_overlapping(world, rule):
    """5 sessions before (or after) Christmas and New Year's Day: in some years the two windows meet on ONE session,
    which both measure, so it is an overlap (hand count: a window starting on or before the latest end so far)."""
    from api.services.uct_agent.study.ops import calendar as CA
    norm, res = _run(_plan({"rule": rule, "n": 5, "holiday": "any"}))
    sched = sorted(d for d, nm in _closed().items() if not CA.UNSCHEDULED.match(nm))
    wins = sorted((_prev_n(d, 5) if rule == "before_holiday" else _next_n(d, 5)) for d in sched)
    wins = [w for w in wins if w[-1] >= FIRST and w[0] <= TODAY]
    want, end = 0, None
    for w in wins:
        if end is not None and w[0] <= end:
            want += 1
        end = max(end or w[-1], w[-1])
    assert want > 0 and res["tables"]["n1"].meta["coverage"]["overlapping"] == want


@pytest.mark.parametrize("skip", [False, True])
def test_weekday_events_over_a_longer_horizon_use_forwards_overlap_handling(world, skip):
    plan = _plan({"rule": "weekday", "weekday": "mon"}, then=[
        {"id": "n2", "op": "forward", "in": {"s": SPY, "at": "$n1"},
         "args": {"horizons": [{"sessions": 10}], "kind": "return", "entry": "event_close",
                  **({"non_overlapping": True} if skip else {})}}])
    norm, res = _run(plan)
    c = _rec(res, "n2")["counts"]
    rs = _research(norm, res)
    assert rs["alignment"][0].startswith("Calendar rule: every Monday that is an NYSE session")
    assert "UCT counts the overlapping events" in rs["alignment"][0]
    if skip:
        assert c["skipped_overlapping"] > 0
        assert any(x.startswith(f"{c['skipped_overlapping']:,d} overlapping event(s) were skipped") for x in rs["caveats"])
    else:
        assert c["overlapping_events"] > 0
        assert any(f"{c['overlapping_events']:,d} event(s) whose window starts inside" in x for x in rs["caveats"])


def test_weekday_events_are_sessions_and_closed_weekdays_are_counted(world):
    norm, res = _run(_plan({"rule": "weekday", "weekday": "mon"}))
    rows = res["tables"]["n1"].rows
    want = [d for d in _days(FIRST, TODAY) if date.fromisoformat(d).weekday() == 0]
    assert [r["date"] for r in rows] == want
    closed = sum(1 for d in _closed() if FIRST <= d <= TODAY and date.fromisoformat(d).weekday() == 0)
    assert closed > 0 and _rec(res)["counts"]["closed_weekdays"] == closed
    assert [r["half_days"] for r in rows] == [int(r["date"] in _half()) for r in rows]
    assert "close.window" not in res["tables"]["n1"].keys()                 # no outcome of its own
    k = sum(r["half_days"] for r in rows)
    assert _research(norm, res)["alignment"][1] == present.CAL_HALF.format(k=f"{k:,d}", n=f"{len(rows):,d}",
                                                                           what="events")


@pytest.mark.parametrize("years,keep", [("election", lambda y: y % 4 == 0),
                                        ("midterm", lambda y: y % 2 == 0 and y % 4 != 0)])
def test_closed_weekdays_count_only_the_years_the_rule_keeps(world, years, keep):
    # AUDIT-2 (12-04): the stated closed_weekdays follows the year rule; a closure in any other year is never counted
    norm, res = _run(_plan({"rule": "weekday", "weekday": "mon", "years": years}))
    mondays = [d for d in _closed() if FIRST <= d <= TODAY and date.fromisoformat(d).weekday() == 0]
    want = sum(1 for d in mondays if keep(int(d[:4])))
    assert 0 < want < len(mondays)                     # the rule really drops some closures here
    assert _rec(res)["counts"]["closed_weekdays"] == want


def test_a_before_holiday_window_with_fewer_than_n_sessions_before_it_has_no_window(monkeypatch):
    # the calendar's first sessions: a holiday 2 sessions in has fewer than n = 3 sessions before it, so no window
    from api.services.uct_agent.study.ops import calendar as CAL
    monkeypatch.setattr(CAL, "holiday_dates", lambda key: [("2030-01-31", "Washington's Birthday"),
                                                           ("2030-02-18", "Washington's Birthday")])
    cal = tuple(d for d in _edge_cal() if d != "2030-01-31")
    got = CAL.windows({"rule": "before_holiday", "holiday": "presidents", "n": 3, "years": "all"}, cal)
    assert [w["sessions"] for w in got] == [["2030-02-13", "2030-02-14", "2030-02-15"]]


# ── 5. the quality bar: dates, coverage, labels, summary, proxy ────────────────────────────────────────────────

def test_the_plans_dates_bound_the_windows(world):
    norm, res = _run(_plan({"rule": "month", "month": 12}, dates={"from": "2015", "to": "2020"}))
    assert [r["period"] for r in res["tables"]["n1"].rows] == [f"Dec {y}" for y in range(2015, 2021)]
    rs = _research(norm, res)
    assert rs["window"]["text"].startswith("From 2015 through 2020")


def test_a_window_cut_by_the_dates_is_counted_never_measured_in_part(world):
    norm, res = _run(_plan({"rule": "month", "month": 12}, dates={"from": "2015", "to": "2020-12-15"}))
    rec = _rec(res)
    assert rec["status"] == "ok", rec
    assert [r["period"] for r in res["tables"]["n1"].rows] == [f"Dec {y}" for y in range(2015, 2020)]
    assert rec["counts"]["cut_by_dates"] == 1
    assert present.CAL_CUT.format(n="1") in _research(norm, res)["alignment"][0]


def test_a_window_straddling_the_start_date_is_cut_never_measured(world):
    # AUDIT-2 W6: only the window's LAST session is inside the dates; its first is before dates.from
    norm, res = _run(_plan({"rule": "month", "month": 12}, dates={"from": "2014-12-15", "to": "2016"}))
    rec = _rec(res)
    assert rec["status"] == "ok", rec
    assert [r["period"] for r in res["tables"]["n1"].rows] == ["Dec 2015", "Dec 2016"]
    assert rec["counts"]["cut_by_dates"] == 1


def _edge_cal() -> tuple:
    # a hand-built calendar: Jan 2030 cut to 3 sessions at its START, Mar 2030 to 2 sessions at its END
    return ("2030-01-29", "2030-01-30", "2030-01-31",
            "2030-02-01", "2030-02-04", "2030-02-05", "2030-02-06", "2030-02-07", "2030-02-08",
            "2030-02-11", "2030-02-12", "2030-02-13", "2030-02-14", "2030-02-15", "2030-02-19", "2030-02-20",
            "2030-02-21", "2030-02-22", "2030-02-25", "2030-02-26", "2030-02-27", "2030-02-28",
            "2030-03-01", "2030-03-04")


@pytest.mark.parametrize("rule", ["first_sessions", "last_sessions"])
def test_a_period_with_fewer_than_n_sessions_at_the_calendars_edge_has_no_window(rule):
    # AUDIT-2 W3: the cut-off January (3 sessions) and March (2) never yield a window of fewer than n = 5 sessions
    from api.services.uct_agent.study.ops import calendar as CAL
    got = CAL.windows({"rule": rule, "of": "month", "n": 5, "years": "all"}, _edge_cal())
    assert [w["label"][:3] for w in got] == ["Feb"]
    assert all(len(w["sessions"]) == 5 for w in got)


def test_an_after_holiday_window_shorter_than_n_at_the_calendars_edge_has_no_window(monkeypatch):
    # AUDIT-2 W5: the second holiday's following sessions run off the calendar's end: fewer than n, so no window
    from api.services.uct_agent.study.ops import calendar as CAL
    monkeypatch.setattr(CAL, "holiday_dates", lambda key: [("2030-02-18", "Washington's Birthday"),
                                                           ("2030-03-01", "Washington's Birthday")])
    cal = tuple(d for d in _edge_cal() if d != "2030-03-01")
    got = CAL.windows({"rule": "after_holiday", "holiday": "presidents", "n": 3, "years": "all"}, cal)
    assert [w["sessions"] for w in got] == [["2030-02-19", "2030-02-20", "2030-02-21"]]


def test_a_window_holding_the_whole_date_range_is_cut_too(world):
    norm, res = _run(_plan({"rule": "quarter", "quarter": 4}, dates={"from": "2020-11", "to": "2020-11"}))
    assert res["tables"]["n1"].rows == [] and _rec(res)["counts"]["cut_by_dates"] == 1


def test_the_running_window_is_too_recent_counted_and_stated(world):
    norm, res = _run(_plan({"rule": "month", "month": 11}))
    rows = res["tables"]["n1"].rows
    assert rows[-1]["period"] == "Nov 2026" and rows[-1]["close.window"] is None
    assert _rec(res)["counts"]["too_recent"] == 1
    rs = _research(norm, res)
    assert any(c.startswith("1 event(s) too recent to measure") for c in rs["caveats"])
    n = len(rows) - 1
    assert any(f"(n = {n}); 1 more without a complete window is left out" in x for x in rs["interpretation"])


def test_a_missing_close_is_counted_never_filled(world):
    world.skip = {"2010-11-30"}                          # Dec 2010's entry close
    norm, res = _run(_plan({"rule": "month", "month": 12}))
    row = next(r for r in res["tables"]["n1"].rows if r["period"] == "Dec 2010")
    assert row["entry"] == "2010-11-30" and row["close.window"] is None
    assert _rec(res)["counts"]["missing"] == 1
    assert any(c.startswith("1 event(s) with missing data") for c in _research(norm, res)["caveats"])


def test_the_market_is_spy_and_the_answer_says_so(world):
    norm, res = _run(_plan({"rule": "month", "month": 12}))
    assert "Using SPY (S&P 500 ETF) as the S&P 500 stand-in." in _research(norm, res)["proxies"]


def test_the_summary_is_computed_server_side_rounded_and_labelled(world):
    norm, res = _run(_plan({"rule": "month", "month": 12}))
    rs = _research(norm, res)
    row = rs["summary"]["rows"][0]
    assert row["measure"] == "Close: return over the window"
    import re
    assert re.fullmatch(r"[+-]\d+\.\d{2}%", row["median"]) and re.fullmatch(r"\d+% \(\d+ of \d+\)", row["positive"])
    vals = sorted(r["close.window"] for r in res["tables"]["n1"].rows)
    from statistics import median
    assert row["median"] == f"{median(vals):+.2f}%"
    page = present.for_member(res, norm, res["tables"])["answer"]["tables"][0]
    labels = {c["key"]: c["label"] for c in page["columns"]}
    assert labels["period"] == "Occurrence" and labels["entry"] == "Close before the window"
    assert len(page["rows"]) == len(vals)                 # every year's row is shown


def test_the_window_return_is_an_outcome_a_split_can_never_use(world):
    plan = _plan({"rule": "month", "month": 12}, then=[
        {"id": "n2", "op": "stats", "in": {"t": "$n1"},
         "args": {"of": "close.window", "split": {"s": "close.window", "op": "gt", "v": 0}}}])
    refused_before_and_at_run(plan, "n2", "split_after_event")        # SO-1: before anything runs, and at run time


def test_a_calendar_study_needs_a_close_series(world):
    plan = _plan({"rule": "month", "month": 12})
    plan["nodes"][0]["in"]["s"] = {**SPY, "field": "day_pct"}
    norm, res = _run(plan)
    assert _rec(res)["code"] == "calendar_needs_close"


# ── args, the card bound, the guide ────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("args", [
    {"rule": "month"}, {"rule": "month", "month": 13}, {"rule": "month", "month": 12, "n": 3},
    {"rule": "quarter", "quarter": 0}, {"rule": "first_sessions", "n": 11, "of": "month"},
    {"rule": "first_sessions", "n": 5, "of": "week"}, {"rule": "before_holiday", "n": 0, "holiday": "christmas"},
    {"rule": "before_holiday", "n": 3, "holiday": "Christmas Day"}, {"rule": "holiday_week"},
    {"rule": "weekday", "weekday": "sat"}, {"rule": "month", "month": 12, "years": "leap"}, {"rule": "opex"},
    {"rule": "month", "month": True}, {"rule": "month", "month": 12, "extra": 1}])
def test_malformed_rules_are_refused_at_validation(args):
    from api.services.uct_agent.study import ops as O
    assert O.OPS["calendar_events"].check_args(args) is not None


def test_the_calendar_lines_fit_the_card_with_every_other_disclosure():
    from tests.test_uct_agent_study_multi import _worst_case_plan
    plan = _worst_case_plan()
    from api.services.uct_agent.study.ops import calendar as CA
    every = ([{"rule": "month", "month": m} for m in range(1, 13)] + [{"rule": "quarter", "quarter": q} for q in range(1, 5)]
             + [{"rule": r, "n": 10, "of": o} for r in ("first_sessions", "last_sessions") for o in CA.OF]
             + [{"rule": r, "n": 10, "holiday": h} for r in ("before_holiday", "after_holiday")
                for h in list(CA.HOLIDAYS) + [CA.ANY_HOLIDAY]]
             + [{"rule": "holiday_week", "holiday": h} for h in list(CA.HOLIDAYS) + [CA.ANY_HOLIDAY]]
             + [{"rule": "weekday", "weekday": w} for w in CA.WEEKDAYS])
    longest = max((CA.rule_words(a) for a in every), key=len)
    assert len(longest) > 80
    worst = {"rule": "before_holiday", "n": 10, "holiday": "presidents", "years": "midterm"}
    assert present.calendar_line_count(worst) == 3
    lines = present.calendar_lines(worst, {"rule": longest, "n": 99999, "half_day_windows": 99999,
                                           "cut_by_dates": 99999, "no_closure_years": 99999, "overlapping": 99999})
    assert len(lines) == present.calendar_line_count(worst)
    assert lines[2].startswith(present.CAL_YEARS["midterm"]) and "Presidents' Day (Washington's Birthday) as" in lines[2]
    assert 1 + len(present.proxy_lines(plan)) + len(present.alignment_lines(plan)) + len(lines) <= present.STUDY_MAX_FACTS
    pt = present.calendar_lines({"rule": "weekday", "weekday": "mon"},
                                {"point": True, "rule": longest, "closed_weekdays": 99999, "n": 99999,
                                 "half_day_windows": 99999, "cut_by_dates": 99999})
    assert len(pt) == present.calendar_line_count({"rule": "weekday"})
    for s in lines + pt:
        assert len(s) <= present.STUDY_MAX_FACT_CHARS


@pytest.mark.parametrize("args", [{"rule": "month", "month": 1}, {"rule": "weekday", "weekday": "tue"},
                                  {"rule": "holiday_week", "holiday": "any", "years": "election"},
                                  {"rule": "last_sessions", "n": 3, "of": "year", "years": "midterm"}])
def test_the_line_count_from_args_is_the_count_the_answer_states(world, args):
    norm, res = _run(_plan(args))
    rs = _research(norm, res)
    assert len(rs["alignment"]) == present.calendar_line_count(args), rs["alignment"]


def test_the_guide_teaches_calendar_studies_with_valid_plans(world):
    assert "calendar_events" in guide.CALENDAR_RULE and "close.window" in guide.CALENDAR_RULE
    cal = [p for _w, p in guide.EXAMPLES if any(n["op"] == "calendar_events" for n in p["nodes"])]
    assert len(cal) == 2
    for p in cal:
        assert P.validate(p)[1] is None
