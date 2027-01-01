"""⭐⭐ E107 (2026-11-30) -- EARNINGS AS EVENTS, AND UCT DATA ON A CHART BELOW A DAY, on hand-built fixtures (no store,
vendor or network is reached):

  * the NEXT scheduled report is a CURRENT value only (the GEX wall pattern): one point, in force for the session it was
    computed in, never on an earlier bar; refused by name when no schedule is held, when it is stale, or when its date
    has passed;
  * past reports are one point per REPORTED quarter, equal to the store, each known from the session AFTER its report
    date (the time of day is not held);
  * the vocabulary derives every new read from the catalog, and the door admits a data read on a chart below a day
    only inside a daily read (U-DAILY), keeping the refusal by name everywhere else.
"""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import definition_conversation as dc
from api.services import pine_events as pe
from api.services import pine_financial as pf
from api.services import pine_financial_uct as pu

ET = ZoneInfo("America/New_York")


def et(y, m, d, hh, mm=0) -> float:
    return datetime(y, m, d, hh, mm, tzinfo=ET).timestamp()


NOW = et(2026, 1, 6, 10)                                   # Tuesday 2026-01-06, 10:00 ET, in the session
ROWS = [{"date": "2025-04-30", "actual": 1.10, "estimate": 1.00},
        {"date": "2025-07-31", "actual": 1.20, "estimate": None},       # no estimate held: a gap there
        {"date": "2025-10-30", "actual": 1.40, "estimate": 1.30},
        {"date": "2025-11-01", "actual": 9.99, "estimate": 9.99}]       # a Saturday: known from Monday's session
EARN = {"state": "ok", "rows": ROWS, "knownFrom": "2025-04-30", "fetchedAt": NOW - 3600,
        "scheduled": {"date": "2026-01-29", "estimate": 1.55}}


# ── the next scheduled report: a CURRENT value only ─────────────────────────────────────────────────────────────
def test_the_next_report_is_one_point_in_force_today_only_and_never_on_an_earlier_bar():
    pts, why = pu.schedule_point("next_report_days", EARN, NOW)
    assert why is None and len(pts) == 1
    p = pts[0]
    assert p["knownFrom"] == "2026-01-06" and p["staleFrom"] == "2026-01-07" and p["method"] == "current"
    assert p["v"] == 23.0                                            # 2026-01-06 -> 2026-01-29
    date_pts, _ = pu.schedule_point("next_report_date", EARN, NOW)
    assert date_pts[0]["v"] == 20260129.0
    # ⭐ the rail: placed on a chart's bars it lands on today's bar alone (the series' one point, staleFrom tomorrow)
    assert all(q["knownFrom"] >= "2026-01-06" for q in pts)


def test_after_the_close_the_next_report_is_counted_from_the_next_session():
    pts, _ = pu.schedule_point("next_report_days", EARN, et(2026, 1, 6, 17))
    assert pts[0]["knownFrom"] == "2026-01-07" and pts[0]["v"] == 22.0


@pytest.mark.parametrize("earn, said", [
    (None, "not gathered"),
    ({**EARN, "scheduled": None}, "holds no scheduled report"),
    ({k: v for k, v in EARN.items() if k != "scheduled"}, "gathered before the next scheduled report was kept"),
    ({**EARN, "fetchedAt": NOW - 40 * 3600}, "more than a day old"),
    ({**EARN, "state": "unavailable"}, "more than a day old"),
    ({**EARN, "scheduled": {"date": "2026-01-02"}}, "has passed"),
    ({"state": "ok", "rows": [], "notReported": "etf"}, "fund reports no earnings"),
    ({"state": "refused", "rows": [], "refusal": {"sentence": "licence"}}, "not served"),
])
def test_an_unknown_next_report_is_refused_by_name_never_a_guess(earn, said):
    pts, why = pu.schedule_point("next_report_days", earn, NOW)
    assert pts == [] and said in why


def test_the_current_fields_lay_the_schedule_over_as_current_and_never_store_it():
    f = pu.current_fields("NVDA", held={"gxw": None, "dpl": None, "posn": None, "earn": EARN}, now=NOW)
    days = f["UCT_NEXT_EARNINGS_DAYS:D"]
    assert days["state"] == "ok" and days["current"] is True and days["points"][0]["v"] == 23.0
    none = pu.current_fields("NVDA", held={"gxw": None, "dpl": None, "posn": None}, now=NOW)
    assert none["UCT_NEXT_EARNINGS_DATE:D"]["state"] == "none" and none["UCT_NEXT_EARNINGS_DATE:D"]["why"]
    built = pf.build_fields({"company": None, "metrics": {}, "symbol": "NVDA", "uct": {"earnings": EARN}})
    assert "UCT_NEXT_EARNINGS_DAYS:D" not in built and "UCT_NEXT_EARNINGS_DATE:D" not in built


# ── past reports: the store, point in time ──────────────────────────────────────────────────────────────────────
def test_past_report_events_equal_the_store_each_known_from_the_session_after_its_date():
    pts = pu.report_points("report_eps_actual", EARN)
    assert [(p["periodEnd"], p["v"]) for p in pts] == [(r["date"], r["actual"]) for r in ROWS]   # = the store, row for row
    assert [p["knownFrom"] for p in pts] == ["2025-05-01", "2025-08-01", "2025-10-31", "2025-11-03"]
    for p in pts:                                                       # ⭐ never on the report date's own session
        assert p["knownFrom"] > p["periodEnd"] and p["staleFrom"] is None
    est = pu.report_points("report_eps_estimate", EARN)
    assert [p["v"] for p in est] == [1.00, None, 1.30, 9.99] and est[1]["method"] == "gap"
    day = pu.report_points("report_day", EARN)
    assert day[0]["v"] == 20208.0                                       # 2025-04-30 as days since 1970-01-01


def test_the_report_fields_are_built_from_the_earnings_copy_and_a_fund_has_none():
    built = pf.build_fields({"company": None, "metrics": {}, "symbol": "NVDA", "uct": {"earnings": EARN}})
    a = built["UCT_EARNINGS_EPS_ACTUAL:D"]
    assert a["state"] == "ok" and len(a["points"]) == 4 and a["knownFrom"] == "2025-05-01"
    fund = pf.build_fields({"company": None, "metrics": {}, "symbol": "SPY",
                            "uct": {"earnings": {"state": "ok", "rows": [], "notReported": "etf"}}})
    assert fund["UCT_EARNINGS_EPS_ACTUAL:D"]["state"] == "none"
    assert "fund" in fund["UCT_EARNINGS_EPS_ACTUAL:D"]["why"]


def test_the_vendor_read_keeps_the_earliest_report_scheduled_today_or_later(monkeypatch):
    from api.services import fmp_client

    class R:
        def __init__(self, v):
            self.value = v
    monkeypatch.setattr(pe, "_fund_kind", lambda sym: "company")
    monkeypatch.setattr(pe, "_et_day", lambda: "2026-01-06")
    monkeypatch.setattr(fmp_client, "get_earnings", lambda sym, limit, timeout: R([
        {"date": "2026-04-30", "epsActual": None, "epsEstimated": 1.7},
        {"date": "2026-01-29", "epsActual": None, "epsEstimated": 1.55},
        {"date": "2026-01-02", "epsActual": None, "epsEstimated": 1.5},      # past and unreported: not the next one
        {"date": "2025-10-30", "epsActual": 1.4, "epsEstimated": 1.3, "revenueActual": 57.0e9, "revenueEstimated": 54.9e9}]))
    got = pe._fetch_earnings("NVDA")
    assert got["scheduled"] == {"date": "2026-01-29", "estimate": 1.55}
    assert got["rows"] == [{"date": "2025-10-30", "actual": 1.4, "estimate": 1.3, "revenue": 57.0e9, "revenueEstimate": 54.9e9}]


# ── (2027-01-01) every report's surprise, and its revenue ─────────────────────────────────────────────────────
def _with(*rows):
    days = ["2025-04-30", "2025-07-31", "2025-10-30"]
    return {"state": "ok", "rows": [{"date": d, **r} for d, r in zip(days, rows)], "fetchedAt": NOW}


def test_each_report_has_its_own_surprise_in_percent_of_what_was_expected():
    earn = _with({"actual": 1.1, "estimate": 1.0, "revenue": 95.0, "revenueEstimate": 100.0},
                 {"actual": -0.2, "estimate": -0.4, "revenue": 110.0, "revenueEstimate": 100.0},
                 {"actual": 0.5, "estimate": 0.0, "revenue": 300.0, "revenueEstimate": 100.0})
    eps, rev = (pu.report_points(s, earn) for s in ("report_eps_surprise", "report_revenue_surprise"))
    assert [p["v"] for p in eps] == [10.0, 50.0, None]           # a smaller loss than feared is a beat; no estimate of 0
    assert [p["v"] for p in rev] == [-5.0, 10.0, None]           # three times the estimate measures something else
    assert eps[2]["method"] == "gap" and [p["knownFrom"] for p in rev] == ["2025-05-01", "2025-08-01", "2025-10-31"]
    assert [p["v"] for p in pu.report_points("report_revenue_actual", earn)] == [95.0, 110.0, 300.0]


def test_a_copy_gathered_before_revenue_was_kept_says_so_and_still_has_its_eps():
    built = pf.build_fields({"company": None, "metrics": {}, "symbol": "NVDA", "uct": {"earnings": EARN}})
    assert "gathered again within 12 hours" in built["UCT_EARNINGS_REVENUE_SURPRISE:D"]["why"]
    assert built["UCT_EARNINGS_EPS_SURPRISE:D"]["state"] == "ok"


# ── the vocabulary, derived from the catalog ────────────────────────────────────────────────────────────────────
def test_every_new_read_reaches_the_vocabulary_with_its_charts():
    reads = dc.formula_data_reads()
    for t in ("EV-FNE-D0", "EV-FND-D0", "EV-FNS-D0", "EV-FRA-D0", "EV-FRS-D0", "EV-FRD-D0", "EV-FRG-D0"):
        assert t in reads, t
    for k in range(1, 8):
        for code in ("RA", "RS", "RD", "RG"):
            assert f"EV-F{code}-DB{k}" in reads
    assert "EV-FRA-DB8" not in reads
    assert reads["EV-FNE-D0"]["current"] is True and reads["EV-FND-D0"]["current"] is True
    assert reads["EV-FNS-D0"]["current"] is True and "before the open" in reads["EV-FNS-D0"]["words"]
    assert reads["EV-FRG-DB3"]["charts"] == ["D"]
    assert reads["EV-FRD-D0"]["charts"] == ["D"] and reads["EV-FRA-D0"]["charts"] == ["D", "W", "M"]
    assert "gap" in reads["EV-FRG-D0"]["words"] and "3 before the latest" in reads["EV-FRA-DB3"]["words"]


# ── the next report's SESSION: the scheduled date's calendar hour, a CURRENT value only ──────────────────────────
HOURS = {"fetchedAt": NOW - 3600, "hours": {"2025-10-30": "amc", "2026-01-29": "amc", "2026-04-30": "bmo"}}


def test_the_next_report_session_is_served_current_only_under_the_finnhub_earnings_row():
    import json
    from pathlib import Path
    cat = json.loads((Path(__file__).resolve().parents[1] / "app/src/components/chart/engine/pineDataCatalog.json")
                     .read_text(encoding="utf-8"))["families"]["financial"]
    assert "UCT_NEXT_EARNINGS_SESSION" not in cat["fieldsRefused"]
    s = cat["fields"]["UCT_NEXT_EARNINGS_SESSION"]
    assert (s["code"], s["periods"], s["store"], s["current"]) == ("NS", {"D": "next_report_session"},
                                                                    "earnings_schedule", True)
    assert s["licence"] == {"vendor": "finnhub", "dataClass": "earnings"}
    assert pu.field_licence_refusal(pf.field_map()["UCT_NEXT_EARNINGS_SESSION:D"]) is None


def test_the_next_report_session_is_one_point_in_force_today_only_for_the_scheduled_date():
    pts, why = pu.next_session_point(EARN, HOURS, NOW)
    assert why is None and len(pts) == 1
    p = pts[0]
    assert (p["knownFrom"], p["staleFrom"], p["method"], p["v"]) == ("2026-01-06", "2026-01-07", "current", 2.0)
    # the scheduled date's hour, never another report's (04-30 is bmo, 10-30 a past report)
    bmo = {**HOURS, "hours": {**HOURS["hours"], "2026-01-29": "bmo"}}
    assert pu.next_session_point(EARN, bmo, NOW)[0][0]["v"] == 1.0
    assert pu.next_session_point(EARN, {**HOURS, "hours": {"2026-01-29": "dmh"}}, NOW)[0][0]["v"] == 3.0
    # after the close: in force from the next session only, never back-filled onto today's
    late, _ = pu.next_session_point(EARN, HOURS, et(2026, 1, 6, 17))
    assert late[0]["knownFrom"] == "2026-01-07" and late[0]["staleFrom"] == "2026-01-08"


@pytest.mark.parametrize("earn, hours, said", [
    (EARN, None, "has not read this symbol's earnings calendar session"),
    (EARN, {**HOURS, "fetchedAt": NOW - 40 * 3600}, "more than a day old"),
    (EARN, {"hours": HOURS["hours"]}, "more than a day old"),
    (EARN, {**HOURS, "hours": {"2026-01-28": "amc"}}, "holds no report on 2026-01-29"),
    (EARN, {**HOURS, "hours": {"2026-01-29": ""}}, "gives no session"),
    (EARN, {**HOURS, "hours": {"2026-01-29": "tbd"}}, "gives no session"),
    # each of the scheduled date's own refusals stands
    (None, HOURS, "not gathered"),
    ({**EARN, "scheduled": None}, HOURS, "holds no scheduled report"),
    ({**EARN, "fetchedAt": NOW - 40 * 3600}, HOURS, "more than a day old"),
    ({**EARN, "scheduled": {"date": "2026-01-02"}}, {**HOURS, "hours": {"2026-01-02": "bmo"}}, "has passed"),
    ({"state": "ok", "rows": [], "notReported": "etf"}, HOURS, "fund reports no earnings"),
])
def test_an_unknown_next_report_session_is_refused_by_name_never_a_guess(earn, hours, said):
    pts, why = pu.next_session_point(earn, hours, NOW)
    assert pts == [] and said in why


def test_the_current_fields_lay_the_session_over_from_the_held_calendar_read_and_never_store_it(monkeypatch):
    from api.services import pine_financial_more as pm
    f = pu.current_fields("NVDA", held={"gxw": None, "dpl": None, "posn": None, "earn": EARN, "hours": HOURS}, now=NOW)
    ns = f["UCT_NEXT_EARNINGS_SESSION:D"]
    assert ns["state"] == "ok" and ns["current"] is True and ns["points"][0]["v"] == 2.0
    none = pu.current_fields("NVDA", held={"gxw": None, "dpl": None, "posn": None, "earn": EARN}, now=NOW)
    nb = none["UCT_NEXT_EARNINGS_SESSION:D"]
    assert nb["state"] == "none" and "calendar session" in nb["why"]
    built = pf.build_fields({"company": None, "metrics": {}, "symbol": "NVDA", "uct": {"earnings": EARN}})
    assert "UCT_NEXT_EARNINGS_SESSION:D" not in built
    # the held levels read the calendar's session from memory (never a vendor call)
    monkeypatch.setattr(pm, "_HOURS", {"NVDA": HOURS})
    monkeypatch.setattr(pu, "held_earnings", lambda s: None)
    assert pu.held_levels("nvda")["hours"] is HOURS


# ── the door: U-DAILY placement below a day ─────────────────────────────────────────────────────────────────────
CLOSE = {"type": "series", "name": "close"}


def _sym(t):
    return {"type": "sym", "value": t, "args": [CLOSE]}


def _env(tree):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "assumptions": [],
            "ops": [{"op": "create", "name": "x", "placement": "pane", "outputs": [{"key": "o", "tree": tree}]}]}


def test_a_data_read_inside_the_last_finished_day_is_admitted_below_a_day():
    pe_line = {"type": "op", "name": "/", "args": [CLOSE, {"type": "tf", "value": "D", "args": [_sym("EV-FED-T0")]}]}
    dc.check_data_reads(_env(pe_line), {"sym": "AAPL", "tf": "15"})
    breadth = {"type": "tf", "value": "D", "args": [_sym("ADVN.NY")]}
    dc.check_data_reads(_env(breadth), {"sym": "AAPL", "tf": "5"})


@pytest.mark.parametrize("tree, said", [
    (_sym("EV-FED-T0"), "read it inside the last finished day"),                       # bare: today's, not final
    ({"type": "tf", "value": "D", "args": [_sym("EV-FRG-D0")]}, None),                  # admitted: a daily-only read
])
def test_a_bare_data_read_below_a_day_keeps_its_refusal_by_name(tree, said):
    if said is None:
        dc.check_data_reads(_env(tree), {"sym": "AAPL", "tf": "15"})
        return
    with pytest.raises(dc._Refused) as e:
        dc.check_data_reads(_env(tree), {"sym": "AAPL", "tf": "15"})
    assert e.value.gate == "envelope:data-read-placement" and said in str(e.value.detail)


def test_own_data_inside_a_daily_read_below_a_day_is_the_prior_session_and_outside_it_is_refused():
    """⚰️ Until E1 (2026-12-02) the member's own series kept its refusal even inside a daily read. It is a daily
    series like the rest: inside `tf(..., 'D')` it is the last finished day (freshness marked), outside it refused."""
    dc.check_data_reads(_env({"type": "tf", "value": "D", "args": [_sym("MY:OWN_ENTRIES")]}), {"sym": "AAPL", "tf": "15"})
    with pytest.raises(dc._Refused) as e:
        dc.check_data_reads(_env(_sym("MY:OWN_ENTRIES")), {"sym": "AAPL", "tf": "15"})
    assert e.value.gate == "envelope:data-read-placement" and "tf(<the read>, 'D')" in str(e.value.detail)


def test_a_turn_below_a_day_is_told_the_daily_reads_and_how_to_read_them():
    notes = dc._served_data_turn_notes({"sym": "AAPL", "tf": "15"}, "P/E on my 15 minute chart from trailing EPS")
    assert notes["data_reads_where"] == dc.DATA_READS_BELOW_A_DAY and "tf(sym(<ticker>, close), 'D')" in notes["data_reads_where"]
    told = {r["ticker"] for r in notes.get("data_reads_inside", [])}
    assert "EV-FED-T0" in told
    assert not any(dc.formula_data_reads()[t].get("current") for t in told)   # a current level is never offered here


def test_the_revenue_surprise_limit_is_the_earnings_windows_own():
    from api.services import earnings_intel, pine_financial_uct
    assert pine_financial_uct.REVENUE_SURPRISE_RANGE == earnings_intel.SALES_SURPRISE_RANGE
