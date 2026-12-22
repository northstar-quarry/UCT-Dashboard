"""(2026-12-08 head-to-head, H12) "Anchored VWAP from the LAST earnings" anchors ONE report, and a report made before
the open anchors on its OWN session.

  * `pine_financial_uct.report_points`: the anchor reads (`ANCHOR_SERIES`: the days since a report) place a report the
    earnings calendar gives as before the open (``bmo``) on that date's own session; every other report, and every
    non-anchor read (the reported EPS), stays on the session after. `latest_report_day` keeps the newest report only.
  * `field` hands the calendar's held sessions (`pine_financial_more.read_timing`) to it.
  * the catalog serves the new read `UCT_LATEST_EARNINGS_DAYS_SINCE` (`EV-FRL-D0`), daily, derived as days since.
  * the cookbook hands an "anchored vwap from the last earnings" request the one-anchor formula and a show setting per
    band pair.
"""
from __future__ import annotations

import json
from pathlib import Path

from api.services import cookbook
from api.services import pine_financial_uct as u

ROOT = Path(__file__).resolve().parents[1]
CATALOG = json.loads((ROOT / "app/src/components/chart/engine/pineDataCatalog.json").read_text(encoding="utf-8"))
READS = json.loads((ROOT / "app/src/components/chart/engine/ast/formulaDataReads.json").read_text(encoding="utf-8"))

# Wednesdays in 2026, ordinary sessions: a report on each, the newest last.
EARN = {"state": "ok", "rows": [{"date": "2026-04-15", "actual": 1.0, "estimate": 0.9},
                                {"date": "2026-07-15", "actual": 1.1, "estimate": 1.0},
                                {"date": "2026-10-21", "actual": 1.2, "estimate": 1.1}]}


def _kf(points):
    return {p["periodEnd"]: p["knownFrom"] for p in points}


def test_a_report_with_no_session_given_is_known_from_the_session_after():
    assert _kf(u.report_points("report_day", EARN)) == {
        "2026-04-15": "2026-04-16", "2026-07-15": "2026-07-16", "2026-10-21": "2026-10-22"}


def test_a_before_the_open_report_anchors_on_its_own_session_and_after_the_close_on_the_next():
    hours = {"2026-04-15": "bmo", "2026-07-15": "amc", "2026-10-21": "BMO "}
    got = _kf(u.report_points("report_day", EARN, hours))
    assert got == {"2026-04-15": "2026-04-15", "2026-07-15": "2026-07-16", "2026-10-21": "2026-10-21"}
    # during the session stays the session after (not public before the open)
    assert _kf(u.report_points("report_day", EARN, {"2026-10-21": "dmh"}))["2026-10-21"] == "2026-10-22"


def test_a_non_anchor_read_keeps_the_session_after_even_before_the_open():
    hours = {d["date"]: "bmo" for d in EARN["rows"]}
    assert set(_kf(u.report_points("report_eps_actual", EARN, hours)).values()) == {
        "2026-04-16", "2026-07-16", "2026-10-22"}


def test_the_latest_read_keeps_only_the_newest_report():
    pts = u.report_points("latest_report_day", EARN)
    assert [p["periodEnd"] for p in pts] == ["2026-10-21"]
    assert pts[0]["knownFrom"] == "2026-10-22"
    # rows in any order: still the newest one, and a before-the-open newest one is on its own session
    shuffled = {**EARN, "rows": list(reversed(EARN["rows"]))}
    pts = u.report_points("latest_report_day", shuffled, {"2026-10-21": "bmo"})
    assert [(p["periodEnd"], p["knownFrom"]) for p in pts] == [("2026-10-21", "2026-10-21")]
    assert u.report_points("latest_report_day", {"state": "ok", "rows": []}) == []


def test_the_field_hands_the_calendar_sessions_to_the_anchor_read():
    spec = {"store": "earnings_reports", "licence": {"vendor": "fmp", "dataClass": "earnings"}}
    block = {"id": "UCT_EARNINGS_DAYS_SINCE", "period": "D", "series": "report_day", "unit": "days"}
    store = {"uct": {"earnings": EARN, "more": {"timing": {"fetchedAt": 1.0, "hours": {"2026-10-21": "bmo"}}}}}
    out = u.field(block, spec, store, "NFLX")
    if out.get("state") == "refused":          # a licence this environment does not clear: the placement is above
        return
    assert _kf(out["points"])["2026-10-21"] == "2026-10-21"
    assert _kf(out["points"])["2026-07-15"] == "2026-07-16"


def test_the_catalog_serves_the_latest_read_daily_as_days_since():
    f = CATALOG["families"]["financial"]["fields"]["UCT_LATEST_EARNINGS_DAYS_SINCE"]
    assert f["periods"] == {"D": "latest_report_day"} and f["derive"] == "daysSince"
    assert f["charts"] == ["D", "W", "M"]                # (2026-12-22) a count of days is placed on a week and a month too
    assert f["store"] == "earnings_reports" and "reportLag" not in f
    assert "LATEST" in f["disclosure"] and "before the open" in f["disclosure"]
    assert "latest_report_day" in u.ANCHOR_SERIES and "report_day" in u.ANCHOR_SERIES
    row = [r for r in READS["reads"] if r["ticker"] == "EV-FRL-D0"]
    assert row and row[0]["field"] == "UCT_LATEST_EARNINGS_DAYS_SINCE" and row[0]["charts"] == ["D", "W", "M"]
    # the days-since read no longer claims UCT never holds the report's session
    rd = CATALOG["families"]["financial"]["fields"]["UCT_EARNINGS_DAYS_SINCE"]["disclosure"]
    assert "does not hold whether" not in rd and "before the open" in rd


def test_the_last_earnings_ask_is_handed_one_anchor_and_a_show_setting_per_band_pair():
    found = cookbook.blocks_for("anchored vwap from the last earnings day with 1 and 2 standard deviation bands")
    assert found and found[0]["id"] == "anchored_vwap"
    text = cookbook.text(found, "formula")
    assert "EV-FRL-D0" in text and "ONE anchor" in text
    # the formula itself: anchored on the latest read's FIRST value (a few days at most), never on each report's fall
    assert ("latest earnings: vwapAnchor(hlc3, !na(sym('EV-FRL-D0', close)) && na(sym('EV-FRL-D0', close)[1]) && "
            "sym('EV-FRL-D0', close) <= 4, volume)") in text
    assert "ALWAYS one 0/1 show setting per band pair" in text
    assert "a before-the-open report on its own session" in text
    assert cookbook.blocks_for("earnings vwap")[0]["id"] == "anchored_vwap"


def test_every_lane_is_told_the_last_earnings_is_one_anchor():
    from api.services import data_catalogue
    rule = data_catalogue.days_since_rule()
    assert "EV-FRL-D0" in rule and "ONE REPORT OR EACH" in rule and "never restarted at every report" in rule
    # (2026-12-11, event_memory-024) a running value read bar by bar since the last report restarts at EACH report
    assert "AS OF THAT BAR" in rule and "restarts at EACH report" in rule and "every-report days-since read" in rule
    assert rule in data_catalogue.index_text()
    assert cookbook.blocks_for("anchor a vwap to the last earnings print, with 1 and 2 sigma bands")[0]["id"] ==         "anchored_vwap"
