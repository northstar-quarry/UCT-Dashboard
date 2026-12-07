"""(2026-12-07 coordinator ruling; exam Set A 99.7% -> 89.3%) BUILD WHAT THE MEMBER LITERALLY SAID.

"<release read> above its N-bar (N-day, N-period) average" is the average of N CHART BARS. Only "the last N releases /
reports / prints" (or an average over N weeks / months) is `releaseAverage`. The house convention had said the opposite
since 12/05 (`house_conventions.release_average`), and the model followed it on about 70 asks. Enforced at the door
(`definition_conversation.repair_release_window`, `check_release_averages(..., message)`) and, for the script lanes,
by one deterministic sentence (`with_release_bar_note`). Each read family below is asked BOTH ways. No paid calls.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import house_conventions as hc

DAILY = {"sym": "AAPL", "tf": "D"}


def sym(t):
    return {"type": "sym", "value": t, "args": [{"type": "series", "name": "close"}]}


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def N(v):
    return {"type": "num", "value": v}


def env(tree, reply="Shades the background where it is above the average of its last 20 releases.",
        assumptions=("It averages the last 20 releases.",)):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "reply": reply,
            "assumptions": list(assumptions),
            "ops": [{"op": "create", "name": "X", "placement": "pane", "primary": "a",
                     "outputs": [{"key": "a", "tree": tree}]}]}


def tree_of(out):
    return out["ops"][0]["outputs"][0]["tree"]


#: (family, the read's words, its ticker)
FAMILIES = [
    ("cot", "Cheese COT Commercials", "COT:A6:COMM"),
    ("econ", "nonfarm payrolls", "FRED:PAYEMS"),
    ("econ-weekly", "initial jobless claims", "EV-FIC-D0"),
    ("breadth", "NASDAQ stocks above their 10-day average", "NASDAQ:A10"),
    ("survey", "AAII bulls survey", "AAII:BULLS"),
    ("filings", "insider buying cluster days", "SCR:INSIDER_CLUSTER_DAYS"),
    ("filings-quarter", "quarterly net income", "EV-FNI-Q0"),
]
BAR_PHRASINGS = ["shade when {w} is above its {n}-bar average", "colour bars when {w} is over its {n}-day average",
                 "mark where {w} crosses its {n}-period moving average"]
RELEASE_PHRASINGS = ["shade when {w} is above the average of its last {n} releases",
                     "colour bars when {w} is over the average of the last {n} reports",
                     "mark where {w} crosses the mean of its last {n} prints"]


@pytest.mark.parametrize("family, words, ticker", FAMILIES)
@pytest.mark.parametrize("phrasing", BAR_PHRASINGS)
def test_THE_RULING_an_n_bar_ask_is_built_over_chart_bars(family, words, ticker, phrasing):
    ask = phrasing.format(w=words, n=20)
    assert not dc.asks_release_window(ask)
    out = dc.repair_release_window(env(call("releaseAverage", sym(ticker), N(20))), ask, DAILY)
    assert tree_of(out)["name"] == "sma" and tree_of(out)["args"][1]["value"] == 20
    assert out["reply"].endswith(dc.RELEASE_BAR_AVERAGE_NOTE.format(n=20))
    assert out["reply"].count("changes once per release") == 1
    assert "last 20 releases." not in out["reply"].split("This series")[0]    # the false sentence went
    assert not any("release" in a for a in out["assumptions"])
    # the bar average itself is never refused for being over bars when bars were asked
    assert dc.check_release_averages(env(call("sma", sym(ticker), N(20))), DAILY, ask) is None


@pytest.mark.parametrize("family, words, ticker", FAMILIES)
@pytest.mark.parametrize("phrasing", RELEASE_PHRASINGS)
def test_CONTROL_a_last_n_releases_ask_keeps_release_average(family, words, ticker, phrasing):
    ask = phrasing.format(w=words, n=20)
    assert dc.asks_release_window(ask)
    before = env(call("releaseAverage", sym(ticker), N(20)))
    out = dc.repair_release_window(before, ask, DAILY)
    assert tree_of(out)["name"] == "releaseAverage"
    assert out["reply"] == before["reply"] and "changes once per release" not in out["reply"]


def test_a_release_ask_averaged_over_bars_is_still_refused_and_a_bar_ask_is_not():
    bars = env(call("sma", sym("EV-FIC-D0"), N(4)))
    with pytest.raises(dc._Refused) as got:
        dc.check_release_averages(bars, DAILY, "jobless claims above the average of its last 4 releases")
    assert got.value.gate == "envelope:release-average"
    dc.check_release_averages(bars, DAILY, "jobless claims above its 4-bar average")              # no raise
    with pytest.raises(dc._Refused):
        dc.check_release_averages(bars, DAILY, "jobless claims 4 week average")                   # a span of weeks


def test_a_bar_average_of_a_catalogue_release_read_gets_the_note_once():
    e = env(call("sma", sym("FRED:PAYEMS"), N(50)), reply="Built.", assumptions=())
    out = dc.repair_release_window(e, "payrolls above its 50-day average", DAILY)
    assert out["reply"] == "Built. " + dc.RELEASE_BAR_AVERAGE_NOTE.format(n=50)
    again = dc.repair_release_window(out, "payrolls above its 50-day average", DAILY)
    assert again["reply"] == out["reply"]
    # a chart whose one bar IS one release: no note
    assert dc.repair_release_window(e, "payrolls above its 50-bar average", {"sym": "X", "tf": "M"})["reply"] == "Built."
    # a price average: no note
    px = env(call("sma", {"type": "series", "name": "close"}, N(50)), reply="Built.", assumptions=())
    assert dc.repair_release_window(px, "close above its 50-bar average", DAILY)["reply"] == "Built."


def test_check_formula_shapes_runs_the_repair():
    out = dc.check_formula_shapes(env(call("releaseAverage", sym("COT:A6:COMM"), N(10))),
                                  "shade when Cheese COT Commercials is above its 10-bar average", DAILY)
    assert tree_of(out)["name"] == "sma"


@pytest.mark.parametrize("ask, source, noted", [
    ("shade when Cheese COT Commercials is above its 10-bar average", "", True),
    ("shade when Cheese COT Commercials is above the average of its last 10 reports", "", False),
    ("shade when x is above its 20-day average", 'sym("FRED:PAYEMS")', True),
    ("RSI above its 10-bar average", "ta.rsi(close, 14)", False),
    # (2026-12-07, RW-7 survived) a bar window AND a release window in one ask: the releases are named, so no offer
    ("shade when jobless claims' 4-week average is above its 20-day average", 'sym("FRED:ICSA")', False),
])
def test_the_script_lanes_say_the_offer_deterministically(ask, source, noted):
    said = dc.with_release_bar_note("Built.", ask, source)
    assert (dc.RELEASE_BAR_AVERAGE_NOTE.split("{n}")[0] in said) is noted


def test_the_house_convention_now_says_chart_bars():
    rule = dict((cid, text) for cid, _rx, text in hc.CONVENTIONS)["release_average"]
    assert "N CHART BARS" in rule and "last N releases / reports / prints" in rule
    assert "never of N chart bars" not in rule
    assert "N CHART BARS" in dc.script_release_rule(["EV-FIC-D0"])
