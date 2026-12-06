"""Multi-dataset research (JAN1 milestone 12-14): a study whose CONDITION comes from one dataset and whose OUTCOME or
FILTER comes from another, with its alignment rules stated in the member's answer.

What the engine already joined before this suite (no new code needed, pinned here so it stays expressible):
  * price x breadth on the NYSE session calendar: `find` over inputs from two datasets ("SPY fell 2% while net new
    highs were positive"), `forward` / `values_at` / `backward` of one dataset at another's events.
What this suite adds:
  * period_events: company results (fundamentals.quarterly, SEC fields) -> dated EVENTS, placed in time by the day the
    filing became public (`filed`, or period_change's `known_on`), NEVER the period end; the event session is the first
    NYSE session STRICTLY AFTER that day (a filing may land after the close). `turned` = the condition holds now and did
    not in the company's previous period; its as-of is the LATER of the two periods' filing days (a restated prior
    period is only known when the restatement is filed). Statements (no filing date) are refused, never dated by period end.
  * period_change.known_on: the day every figure a row's change uses was public (max of the row's and its prior's filed).
  * stats.split: an outcome table split by a condition over another column (e.g. a regime read from another dataset at
    each event), each group summarised, unknown counted.
  * present.research()["alignment"]: the alignment rules, in UCT's fixed words, whenever a plan reads two or more datasets.

Every fixture is INVENTED (ticker AAA, synthetic closes, made-up growth figures). No real market value appears here.
"""
from __future__ import annotations

from datetime import date, datetime, timezone

import pytest
from tests._study_fixtures import refused_before_and_at_run

from api.services.market_intel import price_reads
from api.services.uct_agent.marketdata import gateway as gw
from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import guide
from api.services.uct_agent.study import kinds as skinds
from api.services.uct_agent.study import ops as O
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import present
from api.services.uct_agent.study import today as T
from api.services.uct_agent.study.ops import Table
from api.services.uct_agent.study.store import STORE

from tests.test_uct_agent_study_series import (BREADTH, SPY_CLOSE, SPY_DAY, _breadth_rows, _cal, _spy_bars,  # noqa: F401
                                               world)
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

NOW = datetime(2026, 11, 25, 18, 0, tzinfo=T.ET)       # Wednesday after the close: the latest session is 2026-11-25
SYM = "AAA"
FIELD = "sec.eps_growth_yoy_q"
SEC_SRC = ("sec_edgar", "fundamentals")

#: invented quarterly EPS growth (percent), with the day each figure's filing became public
#: (period end, filed, value). 2025-03-31 is RESTATED by a later filing (2025-08-20).
PERIODS = [
    ("2024-03-31", "2024-05-01", -2.0),    # holds, but no previous period: no_prior, never an event
    ("2024-06-30", "2024-08-02", 5.0),
    ("2024-09-30", "2024-11-01", -3.0),    # TURNED: filed Fri 2024-11-01 -> event Mon 2024-11-04 (strictly after)
    ("2024-12-31", "2025-02-14", -4.0),    # still negative: not turned
    ("2025-03-31", "2025-05-02", 2.0),
    ("2025-06-30", "2025-08-01", -1.0),    # TURNED, but the prior was restated on 2025-08-20 -> event 2025-08-21
    ("2025-09-30", "2025-10-31", -2.0),
    ("2025-12-31", "2026-02-13", None),    # no value: unknown, counted
    ("2026-03-31", "2026-05-01", 1.0),
    ("2026-06-30", "2026-11-25", -5.0),    # TURNED, filed on the latest session: its event session is not yet held
]
RESTATE = ("2025-03-31", "2025-08-20", 2.5)
EVENTS = ["2024-11-04", "2025-08-21"]


def _ts(day: str) -> float:
    return datetime.fromisoformat(day + "T12:00:00").replace(tzinfo=timezone.utc).timestamp()


def sec_answer() -> dict:
    pts = [[_ts(f), v, pe, "derived"] for pe, f, v in PERIODS]
    pts.append([_ts(RESTATE[1]), RESTATE[2], RESTATE[0], "derived"])
    return {"symbol": SYM, "metrics": {"eps_growth_yoy_q": pts}, "missing": [], "withheld_split_sensitive": False}


@pytest.fixture()
def fworld(world, monkeypatch):
    """The series suite's world (synthetic SPY walk + US breadth), plus AAA's invented SEC figures and AAA closes."""
    from api.services.uct_agent.study import periods as PR
    monkeypatch.setenv(gw.KINDS_ENV, f"bars.daily,fundamentals,{skinds.RUN_KIND}")
    monkeypatch.setenv(PR.PIT_ENABLED_ENV, "1")
    monkeypatch.setattr(T, "now_et", lambda: NOW)
    ans = sec_answer()
    monkeypatch.setattr(PR, "held_sec", lambda sym, series: (ans, "held") if sym == SYM else (None, "no_data"))
    monkeypatch.setattr(price_reads, "_load_bars",
                        lambda sym, max_bars=None: _spy_bars() if sym in ("SPY", SYM) else [])
    gw._reset_for_test(None)
    yield world


def _run(plan, turn="t-multi"):
    norm, why = P.validate(plan)
    assert why is None, why
    res = X.run(norm, user_id=7, turn_id=turn)
    return norm, res


def _rec(res, nid):
    return next(n for n in res["nodes"] if n["id"] == nid)


def _closes() -> dict:
    return {b["t"]: b["c"] for b in _spy_bars()}


AAA_CLOSE = {"ds": "price.daily", "key": {"symbol": SYM}, "field": "close"}
TURNED_NEG = {"s": FIELD, "op": "lt", "v": 0}

E_FUND = {"v": 1, "nodes": [
    {"id": "n1", "op": "read_periods", "args": {"ds": "fundamentals.quarterly", "symbols": [SYM], "fields": [FIELD], "last": 24}},
    {"id": "n2", "op": "period_events", "in": {"t": "$n1"}, "args": {"when": TURNED_NEG, "turned": True}},
    {"id": "n3", "op": "forward", "in": {"s": AAA_CLOSE, "at": "$n2"},
     "args": {"horizons": [{"sessions": 60}], "kind": "return", "entry": "event_close"}},
    {"id": "n4", "op": "stats", "in": {"t": "$n3"}, "args": {"of": "close.60s"}}],
    "show": {"tables": ["$n2", "$n3", "$n4"], "summary": "stats.v1"}}


# ── fundamentals -> price: "when AAA's EPS growth turned negative, what did the stock do over 60 sessions" ─────

def test_fundamental_events_are_dated_by_the_filing_never_the_period_end(fworld):
    _norm, res = _run(E_FUND)
    assert all(n["status"] == "ok" for n in res["nodes"]), [(n["id"], n.get("code"), n.get("detail")) for n in res["nodes"]]
    ev = res["tables"]["n2"]
    assert ev.type == "events"
    assert [r["date"] for r in ev.rows] == EVENTS
    assert [r["period_end"] for r in ev.rows] == ["2024-09-30", "2025-06-30"]
    # the as-of is the later filing day of the period and the previous period it is compared with
    assert [r["known_on"] for r in ev.rows] == ["2024-11-01", "2025-08-20"]
    assert all(r["date"] > r["known_on"] > r["period_end"] for r in ev.rows)
    c = _rec(res, "n2")["counts"]
    assert c["events"] == 2 and c["unknown"] == 1 and c["no_prior"] == 1 and c["too_recent"] == 1
    assert c.get("outside_dates", 0) == 0


def test_forward_returns_after_fundamental_events_match_an_independent_computation(fworld):
    _norm, res = _run(E_FUND)
    cal = [b["t"] for b in _spy_bars()]
    close = _closes()
    fwd = res["tables"]["n3"]
    for r, e in zip(fwd.rows, EVENTS):
        assert r["date"] == e and r["entry"] == e
        ex = cal[cal.index(e) + 60]
        assert r["close.60s"] == pytest.approx((close[ex] / close[e] - 1.0) * 100.0, abs=1e-9)
    assert res["tables"]["n4"].rows[0]["n"] == 2


def test_a_multi_dataset_answer_states_its_alignment_rules(fworld):
    norm, res = _run(E_FUND)
    ans = present.for_member(res, norm, res["tables"])["answer"]
    al = ans["research"]["alignment"]
    joined = " ".join(al)
    assert "SEC filing became public" in joined and "never by the period end" in joined
    assert "first session after" in joined
    assert "restated" in joined
    assert "NYSE trading calendar" in joined


def test_a_single_dataset_answer_states_no_alignment_rules(fworld):
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": SPY_DAY}, "args": {"cond": {"s": "x", "op": "lte", "v": -5}, "episodes": "all"}},
        {"id": "n2", "op": "forward", "in": {"s": SPY_CLOSE, "at": "$n1"}, "args": {"horizons": [{"sessions": 20}]}}],
        "show": {"tables": ["$n2"], "summary": "tables.v1"}}
    norm, res = _run(plan)
    rs = present.for_member(res, norm, res["tables"])["answer"]["research"]
    assert not rs.get("alignment")


def test_price_and_breadth_condition_states_session_alignment(fworld):
    """'Days the S&P 500 fell 2% while net new highs were positive: what happened next' (price x breadth find)."""
    nh = {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "net_new_high_low"}
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": SPY_DAY, "b": nh},
         "args": {"cond": {"all": [{"s": "x", "op": "lte", "v": -2}, {"s": "b", "op": "gt", "v": 0}]}, "episodes": "all"}},
        {"id": "n2", "op": "forward", "in": {"s": SPY_CLOSE, "at": "$n1"}, "args": {"horizons": [{"sessions": 20}]}}],
        "show": {"tables": ["$n2"], "summary": "tables.v1"}}
    norm, res = _run(plan)
    assert _rec(res, "n1")["status"] == "ok"
    al = " ".join(present.for_member(res, norm, res["tables"])["answer"]["research"]["alignment"])
    assert "NYSE trading calendar" in al and "never filled" in al
    assert "SEC filing" not in al                       # only the rules that apply


def test_a_date_bound_drops_and_counts_a_fundamental_event_filed_after_it(fworld):
    """Period 2024-09-30 ends inside "to 2024-10", but its filing (and so its event) is in November: not reported."""
    plan = {**E_FUND, "dates": {"to": "2024-10"},
            "nodes": E_FUND["nodes"][:2], "show": {"tables": ["$n2"], "summary": "tables.v1"}}
    _norm, res = _run(plan)
    rec = _rec(res, "n2")
    assert rec["status"] == "ok", rec
    assert res["tables"]["n2"].rows == []
    assert rec["counts"]["outside_dates"] == 1


# ── period_events: the op itself, over hand-built tables ────────────────────────────────────────────────────────

def _ptable(rows, *, filed=True, known=False):
    cols = [{"key": "symbol", "type": "text"}, {"key": "period_end", "type": "date", "source": SEC_SRC}]
    if filed:
        cols.append({"key": "filed", "type": "date", "source": SEC_SRC})
    if known:
        cols.append({"key": "known_on", "type": "date", "source": SEC_SRC})
    cols.append({"key": "g", "type": "percent", "unit": "percent", "source": SEC_SRC})
    return Table(type="table", columns=cols, rows=rows, sources=frozenset({SEC_SRC}), meta={"period_type": "quarterly"})


def _pe(t, args, bound=None):
    with pytest.MonkeyPatch.context() as m:
        m.setattr(T, "now_et", lambda: NOW)
        return O.OPS["period_events"].run({"t": t}, args, {"bound": bound})


def _r(pe, filed, g, sym="AAA", known=None):
    r = {"symbol": sym, "period_end": pe, "filed": filed, "g": g}
    if known is not None:
        r["known_on"] = known
    return r


def test_statements_without_a_filing_date_are_refused_not_dated_by_period_end():
    t = _ptable([_r("2024-03-31", None, -1.0)], filed=False)
    for r in t.rows:
        r.pop("filed")
    with pytest.raises(O.OpRefused) as e:
        _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}})
    assert e.value.code == "no_as_of"


def test_a_row_whose_filing_day_is_unknown_is_counted_never_dated():
    t = _ptable([_r("2024-03-31", None, -1.0), _r("2024-06-30", "2024-08-02", -1.0)])
    res = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}})
    assert [r["date"] for r in res.table.rows] == ["2024-08-05"]
    assert res.counts["no_filing_date"] == 1


def test_a_filing_on_a_session_day_becomes_an_event_the_next_session():
    t = _ptable([_r("2024-09-30", "2024-11-01", -1.0), _r("2024-12-31", "2025-02-15", -1.0)])   # Fri; Sat
    res = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}})
    assert [r["date"] for r in res.table.rows] == ["2024-11-04", "2025-02-18"]     # Mon; Tue after Presidents' Day


def test_known_on_wins_over_filed_when_present():
    t = _ptable([_r("2024-09-30", "2024-11-01", -1.0, known="2024-12-02")], known=True)
    res = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}})
    assert [r["date"] for r in res.table.rows] == ["2024-12-03"]
    assert res.table.rows[0]["known_on"] == "2024-12-02"


def test_turned_needs_a_known_false_previous_period_of_the_same_company():
    t = _ptable([_r("2024-03-31", "2024-05-01", 1.0, sym="BBB"),                 # another company's period
                 _r("2024-06-30", "2024-08-02", -1.0),                           # AAA's first: no prior
                 _r("2024-09-30", "2024-11-01", None),
                 _r("2024-12-31", "2025-02-14", -1.0),                           # prior unknown: unknown
                 _r("2025-03-31", "2025-05-01", 0.0),                            # 0 is not < 0
                 _r("2025-06-30", "2025-08-01", -0.5)])                          # turned
    res = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}, "turned": True})
    assert [(r["symbol"], r["period_end"]) for r in res.table.rows] == [("AAA", "2025-06-30")]
    assert res.counts["no_prior"] == 1 and res.counts["unknown"] == 2


def test_without_turned_every_period_that_holds_is_an_event():
    t = _ptable([_r("2024-06-30", "2024-08-02", -1.0), _r("2024-09-30", "2024-11-01", -2.0)])
    res = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}})
    assert [r["period_end"] for r in res.table.rows] == ["2024-06-30", "2024-09-30"]
    res2 = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}, "turned": True})
    assert res2.table.rows == []


def test_turned_takes_the_later_filing_of_the_period_and_its_prior():
    t = _ptable([_r("2024-06-30", "2024-12-10", 1.0),                            # prior restated late
                 _r("2024-09-30", "2024-11-01", -1.0)])
    res = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}, "turned": True})
    assert res.table.rows[0]["known_on"] == "2024-12-10" and res.table.rows[0]["date"] == "2024-12-11"


def test_events_are_kept_inside_the_plan_dates_and_the_rest_counted():
    t = _ptable([_r("2024-06-30", "2024-08-02", -1.0), _r("2024-09-30", "2024-11-01", -1.0),
                 _r("2024-12-31", "2025-02-14", -1.0)])
    res = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}}, bound={"from": "2024-08-06", "to": "2024-11-04"})
    assert [r["date"] for r in res.table.rows] == ["2024-11-04"]
    assert res.counts["outside_dates"] == 2
    # the edges are inclusive
    res = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}}, bound={"from": "2024-08-05", "to": "2024-08-05"})
    assert [r["date"] for r in res.table.rows] == ["2024-08-05"]


def test_an_event_past_the_latest_session_is_too_recent_and_counted():
    t = _ptable([_r("2026-06-30", "2026-11-24", -1.0), _r("2026-09-30", "2026-11-25", -1.0)])
    res = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}})
    assert [r["date"] for r in res.table.rows] == ["2026-11-25"]
    assert res.counts["too_recent"] == 1


def test_period_events_args_and_validation():
    spec = O.OPS["period_events"]
    assert spec.check_args({"when": {"s": "g", "op": "lt", "v": 0}}) is None
    assert spec.check_args({"when": {"s": "g", "op": "lt", "v": 0}, "turned": True}) is None
    assert spec.check_args({}) is not None
    assert spec.check_args({"when": {"s": "g", "op": "lt", "v": 0}, "turned": "yes"}) is not None
    assert spec.check_args({"when": {"s": "g", "op": "lt", "v": 0}, "other": 1}) is not None
    assert spec.out_type == "events" and spec.reads({}) == ()
    t = _ptable([_r("2024-06-30", "2024-08-02", -1.0)])
    with pytest.raises(O.OpRefused) as e:
        _pe(t, {"when": {"s": "nope", "op": "lt", "v": 0}})
    assert e.value.code == "unknown_column"


def test_period_events_lineage_carries_the_condition_columns_sources():
    t = _ptable([_r("2024-06-30", "2024-08-02", -1.0)])
    res = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}})
    assert SEC_SRC in res.table.sources
    assert res.table.column("g")["source"] == SEC_SRC


# ── period_change.known_on ──────────────────────────────────────────────────────────────────────────────────────

def _change(rows, filed=True):
    t = _ptable(rows, filed=filed)
    return O.OPS["period_change"].run({"t": t}, {"fields": ["g"], "basis": "yoy"}, {})


def test_period_change_known_on_is_the_later_filing_of_the_row_and_its_prior():
    res = _change([_r("2024-03-31", "2025-06-01", 10.0),                         # restated after the next year's filing
                   _r("2025-03-31", "2025-05-01", 12.0),
                   _r("2025-06-30", "2025-08-01", 11.0)])                        # no prior a year back
    by = {r["period_end"]: r for r in res.table.rows}
    assert by["2025-03-31"]["known_on"] == "2025-06-01"
    assert by["2025-06-30"]["known_on"] == "2025-08-01"
    assert by["2024-03-31"]["known_on"] == "2025-06-01"
    assert res.table.column("known_on")["type"] == "date"


def test_period_change_known_on_is_unknown_when_a_filing_day_is():
    res = _change([_r("2024-03-31", None, 10.0), _r("2025-03-31", "2025-05-01", 12.0)])
    by = {r["period_end"]: r for r in res.table.rows}
    assert by["2025-03-31"]["known_on"] is None and by["2024-03-31"]["known_on"] is None


def test_period_change_adds_no_known_on_without_filing_days():
    res = _change([_r("2024-03-31", None, 10.0), _r("2025-03-31", None, 12.0)], filed=False)
    assert res.table.column("known_on") is None


# ── stats.split ─────────────────────────────────────────────────────────────────────────────────────────────────

def _outcomes():
    cols = [{"key": "date", "type": "date"}, {"key": "ret", "type": "percent", "unit": "percent", "source": ("massive", "bars")},
            {"key": "regime", "type": "percent", "unit": "percent_change", "source": ("massive", "bars")}]
    rows = [{"date": "2020-01-02", "ret": 1.0, "regime": 1.0}, {"date": "2020-02-03", "ret": 2.0, "regime": -1.0},
            {"date": "2020-03-02", "ret": 3.0, "regime": 0.0}, {"date": "2020-04-01", "ret": -1.0, "regime": 2.0},
            {"date": "2020-05-01", "ret": None, "regime": 1.0}, {"date": "2020-06-01", "ret": 5.0, "regime": None}]
    return Table(type="table", columns=cols, rows=rows, sources=frozenset({("massive", "bars")}))


def test_stats_split_summarises_each_group_and_counts_the_unknown():
    a = {"of": "ret", "split": {"s": "regime", "op": "gt", "v": 0}}
    assert O.OPS["stats"].check_args(a) is None
    res = O.OPS["stats"].run({"t": _outcomes()}, a, {})
    rows = {r["group"]: r for r in res.table.rows}
    assert rows["all"]["n"] == 5
    assert rows["condition met"]["n"] == 2 and rows["condition met"]["mean"] == pytest.approx(0.0)
    assert rows["condition not met"]["n"] == 2 and rows["condition not met"]["mean"] == pytest.approx(2.5)
    assert res.counts["split_unknown"] == 1
    assert res.counts["split_met_n"] == 2 and res.counts["split_not_met_n"] == 2


def test_stats_split_is_checked():
    st = O.OPS["stats"]
    assert st.check_args({"of": "ret", "split": {"s": "regime", "op": "nope", "v": 0}}) is not None
    assert "regime" in st.columns_used({"of": "ret", "split": {"s": "regime", "op": "gt", "v": 0}})
    with pytest.raises(O.OpRefused):
        st.run({"t": _outcomes()}, {"of": "ret", "split": {"s": "missing", "op": "gt", "v": 0}}, {})


def test_without_split_stats_rows_are_unchanged():
    res = O.OPS["stats"].run({"t": _outcomes()}, {"of": "ret"}, {})
    assert [r["group"] for r in res.table.rows] == ["all"]
    assert "split_unknown" not in res.counts


# ── the planner guide ───────────────────────────────────────────────────────────────────────────────────────────

def test_the_guide_shows_how_to_write_multi_dataset_plans(monkeypatch):
    ops = [{n["op"] for n in plan["nodes"]} for _w, plan in guide.EXAMPLES]
    assert any("period_events" in o and "forward" in o for o in ops)
    assert any(any(n["op"] == "stats" and "split" in n.get("args", {}) for n in plan["nodes"]) for _w, plan in guide.EXAMPLES)
    assert any(len({r["ds"] for n in plan["nodes"] for r in (n.get("in") or {}).values() if isinstance(r, dict)}) >= 2
               and n0["op"] == "find" and len(n0["in"]) >= 2
               for _w, plan in guide.EXAMPLES for n0 in plan["nodes"][:1])
    assert "never the period end" in guide.JOIN_RULE and "known_on" in guide.JOIN_RULE
    monkeypatch.setenv(skinds.STUDY_ENV, "1")
    assert guide.JOIN_RULE in guide.guide_lines()


def test_every_multi_dataset_guide_example_validates(fworld):
    for what, plan in guide.EXAMPLES:
        _norm, why = P.validate(plan)
        assert why is None, (what, why)


# ── stats.split is KNOWN AT THE EVENT SESSION (AUDIT-2 NO-GO, 2026-12-04): never a look-ahead ─────────────────
# A split groups each event by a condition "as it stood on its own session" (present.ALIGN_SPLIT). A column measured
# AFTER the event (forward / event_study outcomes, their exit and status, a next-close entry, and anything a metric or
# rank derives from one) is refused, by the measure each operator declares on its column, never by a name list.

#: AUDIT-2's probe: SPY fell 2% while net new highs were positive -> SPY 20 sessions later -> split by that outcome
NH = {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "net_new_high_low"}
PROBE = {"v": 1, "nodes": [
    {"id": "n1", "op": "find", "in": {"x": SPY_DAY, "b": NH},
     "args": {"cond": {"all": [{"s": "x", "op": "lte", "v": -2}, {"s": "b", "op": "gt", "v": 0}]}, "episodes": "all"}},
    {"id": "n2", "op": "forward", "in": {"s": SPY_CLOSE, "at": "$n1"},
     "args": {"horizons": [{"sessions": 20}], "kind": "return"}},     # (a breadth event: entry is the next close)
    {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "close.20s", "split": {"s": "close.20s", "op": "gt", "v": 0}}}],
    "show": {"tables": ["$n2", "$n3"], "summary": "stats.v1"}}


def test_a_split_over_the_forward_outcome_is_refused_never_a_look_ahead(fworld):
    res, rec = refused_before_and_at_run(PROBE, "n3", "split_after_event")     # SO-1: before, and at run time
    assert _rec(res, "n2")["status"] == "ok"
    assert rec["status"] != "ok" and rec.get("code") == "split_after_event", rec
    assert "after the event" in rec.get("detail", "") and "close.20s" not in rec.get("detail", "")
    assert "n3" not in res["tables"]


def _with(cols_extra: dict, key: str = "fwd") -> Table:
    t = _outcomes()
    t.columns.append({"key": key, "type": "percent", "unit": "percent", "source": ("massive", "bars"), **cols_extra})
    for r, v in zip(t.rows, (1.0, -1.0, 2.0, -2.0, 1.0, 0.5)):
        r[key] = v
    return t


def _split_on(t: Table, key: str = "fwd"):
    return O.OPS["stats"].run({"t": t}, {"of": "ret", "split": {"s": key, "op": "gt", "v": 0}}, {})


@pytest.mark.parametrize("decl", [
    {"measure": "return", "of": "close", "horizon": "20 sessions", "direction": "after"},    # forward / event_study ret
    {"role": "exit", "horizon": "20 sessions"},                                              # event_study exit date
    {"role": "status", "horizon": "20 sessions"},                                            # event_study outcome
])
def test_a_split_over_any_column_measured_after_the_event_is_refused(decl):
    with pytest.raises(O.OpRefused) as e:
        _split_on(_with(decl))
    assert e.value.code == "split_after_event"
    with pytest.raises(O.OpRefused):          # nested in a compound condition too
        O.OPS["stats"].run({"t": _with(decl)}, {"of": "ret", "split": {"any": [{"s": "regime", "op": "gt", "v": 0},
                                                                                {"not": {"s": "fwd", "op": "gt", "v": 0}}]}}, {})


def test_a_split_over_a_column_derived_from_an_outcome_is_refused():
    after = {"measure": "return", "of": "close", "horizon": "20 sessions", "direction": "after"}
    m = O.OPS["metric"].run({"t": _with(after)}, {"expr": "fwd * 2", "name": "dbl"}, {}).table
    with pytest.raises(O.OpRefused) as e:
        _split_on(m, "dbl")
    assert e.value.code == "split_after_event"
    r = O.OPS["rank"].run({"t": _with(after)}, {"by": "fwd"}, {}).table
    with pytest.raises(O.OpRefused):
        _split_on(r, "rank")
    b = Table(type="table", columns=[{"key": "date", "type": "date"}, _with(after).column("fwd")], rows=[{"date": "2020-01-02", "fwd": 1.0}])
    j = O.OPS["join"].run({"a": _outcomes(), "b": b}, {"on": "date"}, {}).table
    with pytest.raises(O.OpRefused):
        _split_on(j)
    # a metric over a column known at the event (the regime) still splits
    ok = O.OPS["metric"].run({"t": _outcomes()}, {"expr": "regime * 2", "name": "dbl"}, {}).table
    assert {r["group"] for r in _split_on(ok, "dbl").table.rows} >= {"condition met", "condition not met"}


def test_a_split_over_a_column_known_at_the_event_still_works():
    before = {"measure": "return", "of": "close", "horizon": "20 sessions", "direction": "before"}   # backward
    res = _split_on(_with(before))
    assert {r["group"] for r in res.table.rows} == {"all", "condition met", "condition not met"}


#: a price-only event (known at the close), so either entry may be asked (a breadth event can't enter at its own close)
PRICE_EV = {"id": "n1", "op": "find", "in": {"x": SPY_DAY}, "args": {"cond": {"s": "x", "op": "lte", "v": -2}, "episodes": "all"}}


def test_a_next_close_entry_is_after_the_event_but_an_event_close_entry_is_not(fworld):
    for entry, refused in (("event_close", False), ("next_close", True)):
        plan = {"v": 1, "nodes": [PRICE_EV,
                                  {"id": "n2", "op": "event_study", "in": {"s": SPY_CLOSE, "at": "$n1"},
                                   "args": {"horizons": [{"sessions": 20}], "entry": entry}},
                                  {"id": "n3", "op": "stats", "in": {"t": "$n2"},
                                   "args": {"of": "ret.20s", "split": {"s": "entry_close", "op": "gt", "v": 0}}}],
                "show": {"tables": ["$n3"], "summary": "stats.v1"}}
        _norm, res = _run(plan)
        assert _rec(res, "n2")["status"] == "ok", _rec(res, "n2")
        rec = _rec(res, "n3")
        assert (rec.get("code") == "split_after_event") is refused, (entry, rec)
        if not refused:
            assert rec["status"] == "ok", rec
        # forward's entry session declares the same timing
        fwd = {"v": 1, "nodes": [PRICE_EV, {**PROBE["nodes"][1], "args": {**PROBE["nodes"][1]["args"], "entry": entry}}],
               "show": {"tables": ["$n2"], "summary": "tables.v1"}}
        _norm, res = _run(fwd)
        assert O.after_event(res["tables"]["n2"].column("entry")) is refused, entry


def test_the_guide_split_example_runs_and_states_the_split_alignment(fworld):
    import copy
    plan = copy.deepcopy(_regime_plan())
    plan["nodes"][0]["args"]["cond"]["v"] = 70          # the guide's plan, its threshold inside the invented breadth range
    norm, res = _run(plan)
    assert all(n["status"] == "ok" for n in res["nodes"]), [(n["id"], n.get("code"), n.get("detail")) for n in res["nodes"]]
    split_step = next(n["id"] for n in plan["nodes"] if "split" in (n.get("args") or {}))
    assert {"condition met", "condition not met"} <= {r["group"] for r in res["tables"][split_step].rows}
    rs = present.for_member(res, norm, res["tables"])["answer"]["research"]
    assert present.ALIGN_SPLIT in rs["alignment"]


def test_stats_split_lineage_carries_the_split_columns_source():
    t = _outcomes()
    none_src = ("fixture", "unauthorized")
    t.columns[2] = {**t.columns[2], "source": none_src}
    res = O.OPS["stats"].run({"t": t}, {"of": "ret", "split": {"s": "regime", "op": "gt", "v": 0}}, {})
    assert none_src in res.table.sources
    t.columns[2] = {k: v for k, v in t.columns[2].items() if k != "source"}
    res = O.OPS["stats"].run({"t": t}, {"of": "ret", "split": {"s": "regime", "op": "gt", "v": 0}}, {})
    assert O.UNKNOWN_LINEAGE in res.table.sources


# ── self-mutant pins (decision points the cases above leave open) ────────────────────────────────────────────

def test_period_events_refuses_a_table_that_is_not_company_periods():
    t = Table(type="table", columns=[{"key": "symbol", "type": "text"}, {"key": "filed", "type": "date"},
                                     {"key": "g", "type": "number"}], rows=[{"symbol": SYM, "filed": "2024-08-02", "g": -1.0}])
    with pytest.raises(O.OpRefused) as e:
        _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}})
    assert e.value.code == "not_periods"


def test_warm_up_periods_are_previous_periods_only_never_events():
    t = _ptable([_r("2025-03-31", "2025-05-01", -1.0)])
    t.meta["warmup_rows"] = [_r("2024-09-30", "2024-11-01", -1.0), _r("2024-12-31", "2025-02-14", 1.0)]
    res = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}})
    assert [r["period_end"] for r in res.table.rows] == ["2025-03-31"]
    res = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}, "turned": True})    # the warm-up period is its previous one
    assert [r["period_end"] for r in res.table.rows] == ["2025-03-31"] and res.counts["no_prior"] == 0


def test_a_period_whose_condition_is_unknown_is_never_an_event():
    t = _ptable([_r("2024-06-30", "2024-08-02", None), _r("2024-09-30", "2024-11-01", 1.0),
                 _r("2024-12-31", "2025-02-14", None)])
    for args in ({"when": {"s": "g", "op": "lt", "v": 0}}, {"when": {"s": "g", "op": "lt", "v": 0}, "turned": True}):
        res = _pe(t, args)
        assert res.table.rows == [] and res.counts["unknown"] == 2, args


def test_turned_with_a_previous_period_of_unknown_filing_day_is_never_dated():
    t = _ptable([_r("2024-06-30", None, 1.0), _r("2024-09-30", "2024-11-01", -1.0)])
    res = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}, "turned": True})
    assert res.table.rows == [] and res.counts["no_filing_date"] == 1


def test_events_of_several_companies_come_out_in_date_order():
    t = _ptable([_r("2024-09-30", "2024-11-01", -1.0, sym="BBB"), _r("2024-06-30", "2024-08-02", -1.0, sym="BBB"),
                 _r("2024-06-30", "2024-09-03", -1.0, sym="AAA")])
    res = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}})
    assert [(r["date"], r["symbol"]) for r in res.table.rows] == [("2024-08-05", "BBB"), ("2024-09-04", "AAA"),
                                                                 ("2024-11-04", "BBB")]


def test_period_events_sources_gain_what_it_read():
    none_src = ("fixture", "unauthorized")
    t = _ptable([_r("2024-06-30", "2024-08-02", -1.0)])
    t.columns[-1] = {**t.columns[-1], "source": none_src}        # the condition column; the table's sources say SEC
    res = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}})
    assert none_src in res.table.sources
    t.columns[2] = {**t.columns[2], "source": none_src}          # the filing-day column
    t.columns[-1] = {**t.columns[-1], "source": SEC_SRC}
    res = _pe(t, {"when": {"s": "g", "op": "lt", "v": 0}})
    assert none_src in res.table.sources


def _regime_plan():
    return next(p for w, p in guide.EXAMPLES if any("split" in (n.get("args") or {}) for n in p["nodes"]))


def test_alignment_lines_name_only_the_rules_a_plan_uses():
    al = present.alignment_lines(E_FUND)
    assert al == [present.ALIGN_SESSION, present.ALIGN_FILING]       # fundamentals' as_of TABLE gets no release line
    al = present.alignment_lines(_regime_plan())
    assert al == [present.ALIGN_SESSION, present.ALIGN_VALUES_AT, present.ALIGN_SPLIT]
    cot = {"ds": "cot.positioning", "key": {"market": "x", "group": "y"}, "field": "net"}
    plan = {"v": 1, "nodes": [{"id": "n1", "op": "find", "in": {"c": cot}, "args": {}},
                              {"id": "n2", "op": "forward", "in": {"s": SPY_CLOSE, "at": "$n1"}, "args": {}}]}
    al = present.alignment_lines(plan)
    from api.services.uct_agent.study import catalog
    src = catalog.resolve("cot.positioning").member_source_name
    assert al == [present.ALIGN_SESSION, present.ALIGN_AS_OF.format(src=src)]
    one = {"v": 1, "nodes": [{"id": "n1", "op": "find", "in": {"c": cot}, "args": {}}]}
    assert present.alignment_lines(one) == []


def test_alignment_is_stated_even_when_no_outcome_table_is_shown(fworld):
    nh = {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "net_new_high_low"}
    aaa_day = {"ds": "price.daily", "key": {"symbol": SYM}, "field": "day_pct"}
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": aaa_day, "b": nh},
         "args": {"cond": {"all": [{"s": "x", "op": "lte", "v": -2}, {"s": "b", "op": "gt", "v": 0}]}, "episodes": "all"}}],
        "show": {"tables": ["$n1"], "summary": "tables.v1"}}
    norm, res = _run(plan)
    rs = present.for_member(res, norm, res["tables"])["answer"]["research"]
    assert rs["summary"] is None and rs["alignment"] == [present.ALIGN_SESSION]


# ── the card's disclosure bound (Q4, 2026-12-04): no plan can produce more facts than the card shows ──────────

def _worst_case_plan() -> dict:
    """Every series dataset, every declared proxy, and every op an alignment rule names (shape only, not validated)."""
    from api.services.uct_agent.study import catalog
    nodes = []
    for ds in catalog.registry().ids():
        spec = catalog.registry().get(ds)
        if spec.grain in ("series", "panel"):
            nodes.append({"id": f"n{len(nodes) + 1}", "op": "read", "in": {"s": {"ds": ds, "key": {}, "field": "x"}}, "args": {}})
    for (ds, name, value) in catalog.PROXIES:
        nodes.append({"id": f"n{len(nodes) + 1}", "op": "read", "in": {"s": {"ds": ds, "key": {name: value}, "field": "close"}},
                      "args": {}})
    nodes += [{"id": "p1", "op": "period_events", "in": {}, "args": {}}, {"id": "p2", "op": "values_at", "in": {}, "args": {}},
              {"id": "p3", "op": "stats", "in": {}, "args": {"split": {}}}]
    return {"v": 1, "nodes": nodes}


def test_the_most_disclosures_a_plan_can_produce_fit_the_card():
    plan = _worst_case_plan()
    al, px = present.alignment_lines(plan), present.proxy_lines(plan)
    from api.services.uct_agent.study import catalog
    assert len(px) == len(catalog.PROXIES) and present.ALIGN_FILING in al and present.ALIGN_SPLIT in al
    assert 1 + len(px) + len(al) <= present.STUDY_MAX_FACTS
    for s in al + px + [present.ALIGN_AS_OF.format(src="x" * 80)]:
        assert len(s) <= present.STUDY_MAX_FACT_CHARS


def test_the_browser_card_uses_the_same_disclosure_bound():
    import re
    from pathlib import Path
    js = (Path(__file__).resolve().parents[1] / "app/src/agent/present.js").read_text(encoding="utf-8")
    assert int(re.search(r"export const STUDY_MAX_FACTS = (\d+)", js).group(1)) == present.STUDY_MAX_FACTS
    assert int(re.search(r"export const STUDY_MAX_FACT_CHARS = (\d+)", js).group(1)) == present.STUDY_MAX_FACT_CHARS


# ── probe matrix row Q09 (2026-12-04): a lowercase ticker was studied as SPY, but its proxy went undisclosed ──────

@pytest.mark.parametrize("sym", ["spy", " Spy ", "SPY"])
def test_a_proxy_is_disclosed_whatever_the_ticker_case(sym):
    from api.services.uct_agent.study import catalog
    p = catalog.proxy_of("price.daily", {"symbol": sym})
    assert p is not None and p["symbol"] == "SPY" and p["stands_for"] == "S&P 500"
    plan = {"v": 1, "nodes": [{"id": "n1", "op": "read", "in": {"s": {**SPY_CLOSE, "key": {"symbol": sym}}}, "args": {}}]}
    assert present.proxy_lines(plan) == ["Using SPY (S&P 500 ETF) as the S&P 500 stand-in."]


def test_a_non_ticker_key_is_never_normalised_into_a_proxy():
    from api.services.uct_agent.study import catalog
    assert catalog.proxy_of("breadth.daily", {"universe": "spy"}) is None
    assert catalog.proxy_of("price.daily", {"symbol": None}) is None
    assert catalog.proxy_of("price.daily", {"symbol": "SPYX"}) is None
