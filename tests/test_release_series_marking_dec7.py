"""(2026-12-07, follow-up to #4224) EVERY RELEASE-STEPPED READ IS MARKED BY ITS TRUE CADENCE IN THE DATA CATALOGUE.

The release note ("This series changes once per release ...") fired for COT, payrolls and claims only through words the
FRED / econ reads carried. COT, AAII, NAAIM and UCT's AAII spread are weekly, and nothing in the catalogue said so.
`formula_data_reads_uct` now marks every weekly series `"release": "week"` (a field: a turn is handed only `words`), and
`definition_conversation._release_cadences` reads that mark on ANY UCT read. A read that steps every session
(breadth, volatility, McClellan, the screener's insider counts) is NOT marked: its N-bar average repeats nothing.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from api.services import definition_conversation as dc
from api.services import formula_data_reads_uct as uct

DAILY = {"sym": "AAPL", "tf": "D"}
WEEKLY = {"sym": "AAPL", "tf": "W"}


def sym(t):
    return {"type": "sym", "value": t, "args": [{"type": "series", "name": "close"}]}


def env(tree):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "reply": "Built.",
            "assumptions": [], "ops": [{"op": "create", "name": "X", "placement": "pane", "primary": "a",
                                        "outputs": [{"key": "a", "tree": tree}]}]}


def avg(ticker, n=10):
    return {"type": "call", "name": "sma", "args": [sym(ticker), {"type": "num", "value": n}]}


NOTE = dc.RELEASE_BAR_AVERAGE_NOTE.format(n=10)

RELEASE_STEPPED = ["COT:A6:COMM", "AAII:BULLS", "AAII:BEARS", "AAII:NEUTRAL", "SENT:NAAIM", "UCTAAII",
                   "FRED:PAYEMS", "FRED:ICSA"]
EVERY_SESSION = ["UCTA50", "NASDAQ:A10", "NYSE:MCO", "US:AD", "CBOE:VIX", "SCR:INSIDER_CLUSTER_DAYS",
                 "SCR:INSIDER_BUYS_30D", "EV-FIN-D0", "VOL:TRIN"]


@pytest.mark.parametrize("ticker", RELEASE_STEPPED)
def test_a_release_stepped_read_is_marked_and_its_bar_average_gets_the_note(ticker):
    assert dc._release_cadences().get(ticker, (None, None))[1] in ("week", "month"), ticker
    out = dc.repair_release_window(env(avg(ticker)), "shade when it is above its 10-bar average", DAILY)
    assert out["reply"] == "Built. " + NOTE


@pytest.mark.parametrize("ticker", ["COT:A6:COMM", "AAII:BULLS", "SENT:NAAIM", "UCTAAII"])
def test_a_weekly_read_on_a_weekly_chart_averages_releases_already(ticker):
    out = dc.repair_release_window(env(avg(ticker)), "shade when it is above its 10-bar average", WEEKLY)
    assert out["reply"] == "Built."


@pytest.mark.parametrize("ticker", EVERY_SESSION)
def test_CONTROL_a_read_that_steps_every_session_is_not_marked(ticker):
    assert ticker not in dc._release_cadences(), ticker
    out = dc.repair_release_window(env(avg(ticker)), "shade when it is above its 10-bar average", DAILY)
    assert out["reply"] == "Built."


def test_every_weekly_market_indicator_says_its_cadence_and_no_daily_one_does():
    from api.services.market_indicators import registry as mi
    reads = {r["ticker"]: r for r in uct.derive()}             # the generator's own marks, not only the committed file
    assert reads["UCTAAII"].get("release") == uct._WEEKLY_RELEASE, "UCTAAII"
    assert "release" not in reads["UCTA50"]
    seen = 0
    for s in mi.SERIES.values():
        r = reads.get(s.id)
        if r is None:
            continue
        seen += 1
        assert (r.get("release") == uct._WEEKLY_RELEASE) is (s.frequency == "weekly"), s.id
    assert seen > 150


def test_the_committed_catalogue_is_the_generators():
    assert uct.render(uct.derive()) == Path(uct.PATH).read_text(encoding="utf-8")
