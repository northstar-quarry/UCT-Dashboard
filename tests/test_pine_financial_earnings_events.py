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
        {"date": "2025-10-30", "epsActual": 1.4, "epsEstimated": 1.3}]))
    got = pe._fetch_earnings("NVDA")
    assert got["scheduled"] == {"date": "2026-01-29", "estimate": 1.55}
    assert got["rows"] == [{"date": "2025-10-30", "actual": 1.4, "estimate": 1.3}]


# ── the vocabulary, derived from the catalog ────────────────────────────────────────────────────────────────────
def test_every_new_read_reaches_the_vocabulary_with_its_charts():
    reads = dc.formula_data_reads()
    for t in ("EV-FNE-D0", "EV-FND-D0", "EV-FRA-D0", "EV-FRE-D0", "EV-FRD-D0", "EV-FRG-D0"):
        assert t in reads, t
    for k in range(1, 8):
        for code in ("RA", "RE", "RD", "RG"):
            assert f"EV-F{code}-DB{k}" in reads
    assert "EV-FRA-DB8" not in reads
    assert reads["EV-FNE-D0"]["current"] is True and reads["EV-FND-D0"]["current"] is True
    assert reads["EV-FRG-DB3"]["charts"] == ["D"]
    assert reads["EV-FRD-D0"]["charts"] == ["D"] and reads["EV-FRA-D0"]["charts"] == ["D", "W", "M"]
    assert "gap" in reads["EV-FRG-D0"]["words"] and "3 before the latest" in reads["EV-FRA-DB3"]["words"]


def test_the_session_of_the_next_report_is_refused_by_name_with_what_would_unblock_it():
    import json
    from pathlib import Path
    cat = json.loads((Path(__file__).resolve().parents[1] / "app/src/components/chart/engine/pineDataCatalog.json")
                     .read_text(encoding="utf-8"))
    s = cat["families"]["financial"]["fieldsRefused"]["UCT_NEXT_EARNINGS_SESSION"]
    assert "licensing register" in s["why"] and s["unblock"] and "bmo" in s["asked"]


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


def test_own_data_inside_a_daily_read_below_a_day_keeps_its_refusal():
    with pytest.raises(dc._Refused) as e:
        dc.check_data_reads(_env({"type": "tf", "value": "D", "args": [_sym("MY:OWN_ENTRIES")]}), {"sym": "AAPL", "tf": "15"})
    assert e.value.gate == "envelope:data-read-placement"


def test_a_turn_below_a_day_is_told_the_daily_reads_and_how_to_read_them():
    notes = dc._served_data_turn_notes({"sym": "AAPL", "tf": "15"}, "P/E on my 15 minute chart from trailing EPS")
    assert notes["data_reads_where"] == dc.DATA_READS_BELOW_A_DAY and "tf(sym(<ticker>, close), 'D')" in notes["data_reads_where"]
    told = {r["ticker"] for r in notes.get("data_reads_inside", [])}
    assert "EV-FED-T0" in told
    assert not any(dc.formula_data_reads()[t].get("current") for t in told)   # a current level is never offered here
