"""⭐⭐ (2026-12-27) THE ALERT LANE READS EVERY FIGURE OF A SYMBOL'S DOCUMENT THE CHART READS.

Until that day ``ast_data_supply`` read five stores of the financial door by a hand-kept list; the chart read every one
the catalogue names, so a formula on RS Rating, a gamma level, a dark pool figure, an analyst target, an earnings report
(or the report before it) drew on the member's chart and was refused in an alert (``data-read:not-on-server``).

* PARITY, one case per vocabulary read: the chart's own column (``tests/fixtures/ast/document_reads_parity.json``,
  written by ``app/src/components/chart/engine/serverDocumentReadsParity.test.js``) and this lane's, EXACT, on the
  chart's bar keys and on the store's.
* THE LIST IS THE CATALOGUE'S: every financial read of the vocabulary is read by the alert lane; nothing is hand-listed.
* THE CHART'S STEPS, by hand: a report back counts reports; the move across a report is the chart's own bars; the days
  since a report; a latest-only read is known ``na`` before its one point.
* WHAT DID NOT MOVE: a sweep (a scan, a screen backtest) still refuses a symbol's daily document figures by name, and
  the door's own check of a build reads through the alert lane exactly the stores it did.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from api.services import ast_data_supply as fds
from api.services import ast_interpret

ROOT = Path(__file__).resolve().parents[1]
FIX = json.loads((ROOT / "tests" / "fixtures" / "ast" / "document_reads_parity.json").read_text("utf-8"))
OLD = json.loads((ROOT / "tests" / "fixtures" / "ast" / "unit8_server_families_parity.json").read_text("utf-8"))
CLOSE = {"type": "series", "name": "close"}


def _plain(col):
    return [None if (v is None or (isinstance(v, float) and math.isnan(v))) else v for v in col]


def _ints(bars):
    return [dict(b, t=int(b["t"].replace("-", ""))) for b in bars]


@pytest.fixture
def served(monkeypatch):
    """Hand the lane the document a case says, and nothing else."""
    state = {"financial": None}
    monkeypatch.setattr("api.services.formula_data_reads_uct.unserved_now", lambda t: None)
    monkeypatch.setattr("api.services.pine_financial.read", lambda s, now=None: state["financial"] or
                        {"symbol": s, "state": "pending"})
    monkeypatch.setattr("api.services.pine_financial.stage", lambda: "admins")
    fds.clear_cache()
    yield state
    fds.clear_cache()


def _server_column(case, chart, served):
    served["financial"] = case["financial"]
    fds.clear_cache()
    symbols, refused = fds.supply([case["ticker"]], chart, tf="D", symbol=FIX["symbol"])
    assert refused == {}, refused
    tree = {"type": "sym", "value": case["ticker"], "args": [CLOSE]}
    return _plain(ast_interpret.interpret(tree, chart, opts={"tf": "D", "symbols": symbols}))


# ═══ 1. parity, read by read ═══════════════════════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("case", FIX["cases"], ids=lambda c: c["ticker"])
def test_the_server_column_is_the_charts_on_the_charts_bars(case, served):
    """ASKED: one read on the chart's bars, from the document the chart is fed. CLAIMED: the chart's column. DID: EXACT."""
    assert _server_column(case, FIX["chart"], served) == case["expect"]


@pytest.mark.parametrize("case", FIX["cases"], ids=lambda c: c["ticker"])
def test_and_on_the_stores_own_bar_keys(case, served):
    """The alert lane's bars are keyed ``YYYYMMDD`` (``local_bars.read_bars``), the chart's ``YYYY-MM-DD``."""
    assert _server_column(case, _ints(FIX["chart"]), served) == case["expect"]


def test_the_two_fixtures_hold_every_financial_read_of_the_vocabulary_and_no_case_is_vacuous():
    """⛔ A read the catalogue serves and neither fixture holds is a read nobody compared with the chart. Company filing
    figures are held by their own generated fixture (``tests/test_ast_data_supply_filings.py``)."""
    here = {c["ticker"] for c in FIX["cases"]}
    assert len(here) == len(FIX["cases"]) >= 78
    older = set()
    for c in OLD["cases"]:
        stack = [c["tree"]]
        while stack:
            n = stack.pop()
            if isinstance(n, dict):
                if n.get("type") == "sym":
                    older.add(str(n["value"]))
                stack.extend(n.get("args") or [])
    for t, r in fds._reads().items():
        if r.get("family") != "financial":
            continue
        fin = fds.financial_read_of(t)
        assert fin is not None, "%s is a financial read of the vocabulary the alert lane does not read" % t
        if fin["store"] != fds.FILINGS_STORE:
            assert t in here or t in older, "%s is read by the alert lane and held to the chart by no fixture" % t
    assert {c["store"] for c in FIX["cases"]} == fds.server_financial_stores() - fds.DOOR_CHECK_LANE_STORES
    for c in FIX["cases"]:
        assert fds.financial_read_of(c["ticker"])["store"] == c["store"]
        assert any(v is not None for v in c["expect"]) and any(v is None for v in c["expect"]), c["ticker"]
    # ⛔ CONTROL: the cases are not one column under many names
    assert len({json.dumps(c["expect"]) for c in FIX["cases"]}) > 60


def test_a_read_wired_to_another_fields_figures_answers_nothing(served):
    """Each case's document holds its own field only: the same read against another field's document is refused by
    name, never that field's numbers."""
    rs = next(c for c in FIX["cases"] if c["ticker"] == "EV-FRR-D0")
    other = next(c for c in FIX["cases"] if c["store"] == "darkpool_daily")
    served["financial"] = other["financial"]
    symbols, refused = fds.supply([rs["ticker"]], FIX["chart"], tf="D", symbol="AAPL")
    assert symbols == {} and refused[rs["ticker"]][0] == fds.UNAVAILABLE
    assert "UCT_RS_RATING" in refused[rs["ticker"]][1]


# ═══ 2. the chart's steps, by hand ═════════════════════════════════════════════════════════════════════════════════

DAYS = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09", "2026-01-12", "2026-01-13"]


def _report(day, known, v, at):
    return {"publicAt": at, "knownFrom": known, "v": v, "periodEnd": day, "method": "direct", "staleFrom": None}


def test_a_report_back_counts_reports_never_fiscal_periods():
    """``reportLagField``: the report 2 back of the third report is the first; a report with fewer than 2 before it is
    a GAP. The points are read in publication order whatever order they arrive in."""
    field = {"points": [_report("2026-01-07", "2026-01-08", 3.0, 30), _report("2025-07-01", "2025-07-02", 1.0, 10),
                        _report("2025-10-01", "2025-10-02", 2.0, 20)]}
    got = fds.report_lag_field(field, 2)["points"]
    assert [(p["periodEnd"], p["v"], p["lagPeriodEnd"]) for p in got] == [
        ("2025-07-01", None, None), ("2025-10-01", None, None), ("2026-01-07", 1.0, "2025-07-01")]
    assert [p["method"] for p in got] == ["gap", "gap", "direct"]


def test_the_move_across_a_report_is_read_from_the_charts_own_bars():
    """``deriveReportField``: a report dated 01-07 reads the last close before it (01-06: 50) and the first open after
    it (01-08: 55): +10%. A report whose next bar is not in hand, or whose bars skip a session, is a gap."""
    bars = [{"t": d, "o": 50.0 + i, "c": 49.0 + i} for i, d in enumerate(DAYS)]
    bars[1]["c"], bars[3]["o"] = 50.0, 55.0
    field = {"points": [_report("2026-01-07", "2026-01-08", 999.0, 1), _report("2026-01-13", "2026-01-14", 999.0, 2)]}
    got = fds.derive_report_field(field, bars, "gap", DAYS)["points"]
    assert got[0]["v"] == pytest.approx(10.0) and got[0]["method"] == "direct"
    assert got[1]["v"] is None and got[1]["method"] == "gap"
    # ⛔ a session missing between the two bars (01-08 is not held): never a move measured across a missing day
    holed = [b for b in bars if b["t"] != "2026-01-08"]
    assert fds.derive_report_field(field, holed, "gap", [b["t"] for b in holed])["points"][0]["v"] is None
    # anything but the move is the field as it stands
    assert fds.derive_report_field(field, bars, "daysSince", DAYS) is field


def test_the_days_since_a_report_and_a_latest_only_read(served):
    """``deriveDaysSince`` after ``placeFinancial``'s latest-only arm: the one report dated 01-06, known from 01-07;
    the bars before it are KNOWN ``na`` (a line that starts late), then 1, 2, 3, 6, 7 calendar days."""
    bars = [{"t": d, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1} for d in DAYS]
    day_number = fds._day_num("2026-01-06")
    doc = {"symbol": "AAPL", "state": "ready", "familyState": "ok", "fields": {"UCT_LATEST_EARNINGS_DAYS_SINCE:D": {
        "state": "ok", "points": [_report("2026-01-06", "2026-01-07", float(day_number), 1)]}}}
    got = fds.financial_series("EV-FRL-D0", bars, "AAPL", doc=doc)
    assert len(got) == len(bars)                         # no bar is withheld as unknown
    assert _plain([r["c"] for r in got]) == [None, None, 1.0, 2.0, 3.0, 6.0, 7.0]
    # ⛔ CONTROL: the same report through the read that is NOT latest-only withholds the bars before it (unknown)
    doc["fields"]["UCT_EARNINGS_DAYS_SINCE:D"] = doc["fields"]["UCT_LATEST_EARNINGS_DAYS_SINCE:D"]
    plain = fds.financial_series("EV-FRD-D0", bars, "AAPL", doc=doc)
    assert [r["c"] for r in plain] == [1.0, 2.0, 3.0, 6.0, 7.0] and plain.record["unknown"]["why"] == "before"


def test_a_report_back_deeper_than_the_catalogue_serves_is_no_read():
    assert fds.financial_read_of("EV-FRA-DB7")["lag"] == 7 and fds.financial_read_of("EV-FRA-DB7")["reportLag"] == 7
    assert fds.financial_read_of("EV-FRL-D0")["latestOnly"] is True and fds.financial_read_of("EV-FRD-D0")["latestOnly"] is False
    assert fds.financial_read_of("EV-FRG-D0")["derive"] == "gap"
    # RS Rating is not read one report at a time: the vocabulary holds no such form, and the lane reads none
    assert fds.read_of("EV-FRR-DB1") is None and fds.financial_read_of("EV-FRR-DB1") is None


# ═══ 3. what did not move ══════════════════════════════════════════════════════════════════════════════════════════

def test_an_alert_admits_it_and_a_sweep_still_refuses_it_by_name():
    for t in ("EV-FRR-D0", "EV-FGC-D0", "EV-FRA-DB3", "EV-FDV-D0", "EV-FIN-D0"):
        assert fds.is_server_read(t) and fds.lane_refusal(t, "D") is None, t
        assert not fds.is_sweepable(t)
        code, said = fds.lane_refusal(t, "D", sweep=True)
        assert code == fds.SWEEP and "an alert on one symbol does" in said, t
        assert fds.lane_refusal(t, "W")[0] == fds.TIMEFRAME, t


def test_the_doors_own_check_reads_through_the_alert_lane_exactly_the_stores_it_did():
    """``door_chart_reads`` answers a build's read of every other store from the document itself (its own rule for a
    figure the document says it has none of); a report back it never ran, and does not run now."""
    from api.services import door_chart_reads as der
    assert fds.door_check_reads_through_lane("EV-FIV-D0") and der.read_of("EV-FIV-D0") is None
    assert fds.door_check_reads_through_lane("EV-FRV-Q0")
    for t in ("EV-FRR-D0", "EV-FGC-D0", "EV-FRD-D0", "EV-FRG-D0"):
        assert not fds.door_check_reads_through_lane(t), t
        assert der.read_of(t) is not None, t
    assert der.read_of("EV-FRG-D0")["derive"] == "gap"
    assert der.read_of("EV-FRA-DB1") is None and not fds.door_check_reads_through_lane("EV-FRA-DB1")
