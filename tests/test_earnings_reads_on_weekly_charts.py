"""⭐⭐ (2026-12-22) THE DAYS SINCE A REPORT ARE SERVED ON WEEKLY AND MONTHLY CHARTS, AND THE CATALOGUE SAYS SO.

The chart places the days since an earnings report (`EV-FRD-D0`, `bar.earnings()`; `EV-FRL-D0`, the latest report alone)
on a week and a month too (#6000). The catalogue's ``charts`` still listed them as daily, so everything that reads that
list (the door's gates, the writer's index of reads, the registry's verdict on `bar.data`) told the writer, and sent
builds back for, a rule the chart no longer has. The list is widened for those two fields. The gap after a report
(`EV-FRG-D0`, `bar.earnings().gap`) needs the two daily bars around it and stays daily.

⛔ ALERTS AND SCANS DO NOT READ THAT LIST. They refuse all three by name on every timeframe, by their own rule
(`ast_data_supply.lane_refusal`: the server does not supply the earnings store), and a filings read on a weekly alert
by their own list of timeframes (`SERVER_TIMEFRAMES`). Both are pinned here, so widening the chart's list cannot widen
them.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from api.services import alert_user_series as aus
from api.services import ast_data_supply as ads
from api.services import data_catalogue
from api.services import data_registry
from api.services import definition_conversation as dc

ROOT = Path(__file__).resolve().parents[1]
ENGINE = ROOT / "app/src/components/chart/engine"
FIELDS = json.loads((ENGINE / "pineDataCatalog.json").read_text(encoding="utf-8"))["families"]["financial"]["fields"]
DAYS = ("EV-FRD-D0", "EV-FRL-D0")
GAP = "EV-FRG-D0"
WEEKLY, MONTHLY, DAILY = ({"sym": "COST", "tf": tf} for tf in ("W", "M", "D"))


def _reads(ticker):
    return {"ops": [{"outputs": [{"key": "a", "tree": {"type": "sym", "value": ticker,
                                                       "args": [{"type": "series", "name": "close"}]}}]}]}


# ------------------------------------------------------------------------------------------------------- the one list

def test_THE_CATALOGUE_three_fields_carry_a_list_the_day_counts_on_all_three_charts_the_gap_on_days():
    listed = {name: spec["charts"] for name, spec in FIELDS.items() if isinstance(spec, dict) and "charts" in spec}
    assert listed == {"UCT_EARNINGS_DAYS_SINCE": ["D", "W", "M"], "UCT_LATEST_EARNINGS_DAYS_SINCE": ["D", "W", "M"],
                      "UCT_EARNINGS_GAP_PCT": ["D"]}
    assert [FIELDS[n]["derive"] for n in listed] == ["daysSince", "daysSince", "gap"]


def test_the_vocabulary_every_door_reads_is_derived_from_it():
    reads = dc.formula_data_reads()
    for t in DAYS:
        assert reads[t]["charts"] == ["D", "W", "M"]
    for t, r in reads.items():
        if r.get("field") == "UCT_EARNINGS_DAYS_SINCE":                  # the earlier reports are the same field
            assert r["charts"] == ["D", "W", "M"], t
        if r.get("field") == "UCT_EARNINGS_GAP_PCT":
            assert r["charts"] == ["D"], t
    assert reads[GAP]["charts"] == ["D"]


def test_the_chart_has_no_second_list_of_its_own():
    """The chart's rule is the catalogue's list and nothing added to it (⚰️ `read.derive === 'daysSince'`, a second
    statement of the same fact in `pineFinancial.js`)."""
    text = (ENGINE / "pineFinancial.js").read_text(encoding="utf-8")
    body = text[text.index("export function financialChartsOf(read) {"):]
    body = body[:body.index("\n}\n")]
    assert "return read.charts" in body and "daysSince" not in body


# ------------------------------------------------------------------------------------------ what the chart's doors say

@pytest.mark.parametrize("chart", [WEEKLY, MONTHLY, DAILY])
def test_THE_CASE_the_day_counts_pass_every_door_gate_on_a_weekly_and_a_monthly_chart(chart):
    for t in DAYS:
        dc.check_data_reads(_reads(t), chart)                            # the formula lane's gate: no refusal
        assert data_registry.check_data(t, chart["tf"]).served           # the registry's verdict on `bar.data`
        assert t in [r["ticker"] for r in data_catalogue.index(chart["tf"])["reads"]]   # the writer's index of reads


@pytest.mark.parametrize("chart, word", [(WEEKLY, "weekly"), (MONTHLY, "monthly")])
def test_the_gap_is_still_a_daily_chart_s_read_by_name(chart, word):
    with pytest.raises(dc._Refused) as exc:
        dc.check_data_reads(_reads(GAP), chart)
    assert exc.value.gate == "envelope:data-read-placement" and f"sym {GAP} " in exc.value.detail
    assert "is served on a daily chart, and this chart is " + chart["tf"] in exc.value.detail
    assert word in ("weekly", "monthly")
    verdict = data_registry.check_data(GAP, chart["tf"])
    assert not verdict.served and verdict.code == data_registry.DATA_TIMEFRAME
    assert GAP not in [r["ticker"] for r in data_catalogue.index(chart["tf"])["reads"]]
    dc.check_data_reads(_reads(GAP), DAILY)                              # CONTROL: on a daily chart it is served
    assert data_registry.check_data(GAP, "D").served


# ------------------------------------------------------------------------------- alerts and scans: exactly as they were

@pytest.mark.parametrize("ticker", DAYS + (GAP,))
def test_AN_ALERT_still_refuses_each_by_name_on_every_timeframe(ticker):
    for tf in ("W", "M", "D", None):
        code, said = ads.lane_refusal(ticker, tf)
        assert code == ads.NOT_ON_SERVER and f"`sym('{ticker}', close)`" in said
        assert "alerts, scans and backtests do not read it yet" in said
    assert not ads.is_server_read(ticker)


@pytest.mark.parametrize("ticker", DAYS + (GAP,))
def test_AN_ALERT_ON_A_SCRIPT_that_reads_one_is_refused_at_admission_by_name(ticker):
    script = {"compute": {"kind": "script", "data": [ticker],
                          "source": "indicator({ data: ['%s'], outputs: { a: {} }, compute(bar) { return { a: bar.data('%s') } } })"
                          % (ticker, ticker)}}
    with pytest.raises(aus.AdmissionRefused) as exc:
        aus._script_data_fns("u_weekly", script)
    assert f"'u_weekly' reads {ticker}" in str(exc.value)


@pytest.mark.parametrize("ticker", DAYS + (GAP,))
def test_A_SCAN_still_refuses_each_by_name(ticker):
    code, said = ads.sweep_refusal([ticker])
    assert code == ads.NOT_ON_SERVER and f"`sym('{ticker}', close)`" in said
    assert ads.lane_refusal(ticker, "W", sweep=True)[0] == ads.NOT_ON_SERVER


def test_the_server_s_own_list_of_timeframes_is_not_the_chart_s():
    """A read the server DOES supply (a filing figure) is refused on a weekly alert by the server's own list, whatever
    chart the catalogue serves it on: the two lists are two facts."""
    filing = next(t for t, r in sorted(dc.formula_data_reads().items())
                  if r.get("family") == "financial" and ads.is_server_read(t) and {"W", "M"} <= set(r["charts"]))
    assert ads.lane_refusal(filing, "D") is None                         # CONTROL: served on a daily alert
    for tf in ("W", "M"):
        code, said = ads.lane_refusal(filing, tf)
        assert code == ads.TIMEFRAME and "read it on a daily chart only" in said
    assert ads.SERVER_TIMEFRAMES == ("D",)


# --------------------------------------------------------------------------------------------- what the writer is told

def test_the_writer_s_row_for_bar_earnings_says_where_it_works_and_where_the_gap_is_blank():
    table = json.loads((ENGINE / "jsLane/helperTable.json").read_text(encoding="utf-8"))
    rows = [r for group in table.values() if isinstance(group, list) for r in group
            if isinstance(r, list) and r and r[0] == "earnings()"]
    assert len(rows) == 1
    said = rows[0][2]
    assert "Works on daily, weekly and monthly charts; gap is daily only (blank and named on other charts)." in said
    assert "Below a day a report lands one session later" in said
    for field in ("UCT_EARNINGS_DAYS_SINCE", "UCT_LATEST_EARNINGS_DAYS_SINCE"):
        assert "to each bar's last session" in FIELDS[field]["disclosure"]
        assert "daily bar" not in FIELDS[field]["disclosure"]
    assert "on the chart's own daily bars" in FIELDS["UCT_EARNINGS_GAP_PCT"]["disclosure"]


def test_a_recipe_that_counts_daily_sessions_is_still_a_daily_chart_s():
    """The ADR-after-earnings recipe averages daily ranges over the sessions since the report. Its reads are placed on
    weekly and monthly charts now; its sentence is still about days, so the writer is handed it on a daily chart only."""
    from api.services import formula_data_recipes as recipes
    reads = dc.formula_data_reads()
    ask = "post earnings adr"
    assert [r["name"] for r in recipes.recipes_for(ask, reads, "D")] == ["ADR after earnings versus the ADR before them"]
    assert recipes.recipes_for(ask, reads, "W") == [] and recipes.recipes_for(ask, reads, "M") == []
    assert [r["name"] for r in recipes.recipes_for("plot ROE", reads, "W")] == ["return on equity"]   # CONTROL: no list
    mine = [r for r in recipes.RECIPES if any(t.startswith(("EV-FRD", "EV-FRL")) for t in recipes.tickers_of(r))]
    assert mine and all(r.get("charts") == ("D",) for r in mine)         # every recipe on a day count says where it holds
