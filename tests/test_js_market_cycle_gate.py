"""(2026-12-21, P5580 driven six times on three ideas: 4 of 18 passes without `bar.ta.marketCycle`, 3 of 18 with it)
WHAT THE WRITER IS TOLD WITH THE MARKET-CYCLE HELPER, AND WHO IS TOLD IT.

Read off the saved builds: the first cut's row sat in the always-on table with no steer and no example, and 16 of 18
builds wrote their own state machine beside it (each stuck or re-armed its own way). The two that called it sat in a
rally attempt for five years. Asks that said "on the index" were computed from the open stock's bars. So the helper is
handed over only to asks that name the cycle, with a steer that says whose bars to read, that the answer is read and
not rebuilt, and that every other asked part is still built; and with one worked program.
"""
import json

import pytest

from api.services import door_build_rules as rules
from api.services import js_examples
from api.services import script_js_conversation as js


@pytest.mark.parametrize("ask", [
    "on the index, mark day 1 of each rally attempt and the follow-through days, and shade distribution day clusters",
    "after a correction from the yearly high mark the follow through day and keep it on until the rally low breaks",
    "FTD signal for the QQQ daily chart: day 4 to 12, up 1.4% on more volume than the day before",
    "count distribution days over the last 25 sessions in a table",
    "is the market in a confirmed uptrend or an uptrend under pressure? alert me when it changes",
    "tell me when the market is in a correction and when a new rally attempt starts",
])
def test_an_ask_about_the_cycle_is_handed_the_helper_its_steer_and_its_example(monkeypatch, ask):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    assert "marketCycle" in js.gated_tools(ask)
    text, _ = js.gated_tools_text(ask)
    assert "`marketCycle({" in text and "distributionBars" in text and "bar.ta.marketCycle({ symbol: i.index" in text


@pytest.mark.parametrize("ask", [
    # distribution and follow-through as everyday or other-indicator words
    "plot the accumulation/distribution line with a 21 EMA of it",
    "a histogram of the distribution of daily returns with a normal curve",
    "volume distribution by price for the last 60 bars",
    "mark breakouts with follow-through volume on the next two bars",
    "shade the four phases of the Wyckoff market cycle",
    "arrows when the 8 EMA crosses the 21 EMA and an RSI pane",
])
def test_CONTROL_an_ask_that_is_not_about_the_cycle_does_not_name_the_helper(ask):
    assert "marketCycle" not in js.gated_tools(ask)


def test_an_ask_that_never_names_the_cycle_reads_the_table_it_read_before():
    """The row rides only with the asks that name it: nobody else's prompt grows by it."""
    assert "marketCycle" not in js.helper_table()


def test_the_steer_says_whose_bars_to_read_keeps_the_asked_parts_and_forbids_a_second_machine():
    gate = js._helper_doc()["gated"]["marketCycle"]
    row = next(r for r in js._helper_doc()["ta"] if r[0].startswith("marketCycle("))
    said = gate["say"]
    assert "never a hand-written state machine" in said and "never the state re-derived from the events" in said
    # whose bars: the index by a symbol setting when the ask is about the market, the chart's own otherwise
    assert "{ type: 'symbol', default: 'SPY'" in said and "symbol: bar.input.<key>" in said
    assert "on a chart that is not that fund means the INDEX, not this stock" in said
    assert "reads the chart's own bars: leave symbol out" in said and "Say in the reply which symbol it reads" in said
    # the asked parts are kept, and an "on until" state ends every way the machine ends it
    assert "every other part the member asked for" in said and "still built in full" in said
    for part in ("marker", "table", "background", "alert"):
        assert part in said, part
    assert "the reply says every way it ends" in said and "never a flag of your own that only one event clears" in said
    assert "never as text on every marker" in said
    # the result's fields the writer needs, by name, and every option with its default
    for field in ("state", "daysInRally", "rallyLow", "ftdBar", "distributionCount", "distributionBars", "lastChange"):
        assert field in row[1], field
    for option in ("symbol", "pct = 8", "highLen = 252", "minDay = 4", "maxDay = null", "gain = 1.25", "volume = true", "waive",
                   "distPct = 0.2", "distLen = 25", "distGain = 5", "distMax = 6"):
        assert option in row[0], option
    for exit_ in ("failed", "lapsed", "recovered", "a new pct% decline from the uptrend's own high"):
        assert exit_ in row[2], exit_


# (2026-12-22, rig N496: six builds of six) THE MEMBER'S STATED RULE WINS OVER THE HELPER'S OWN. Every number of the ask was
# passed as its option; the one rule with no option ("on until the rally low is undercut") was built from the state, which
# also ends on a new decline from the uptrend's high, because the steer said to. The option now exists and the steer names it.

def test_the_members_own_exit_is_an_option_and_the_steer_hands_it_over():
    gate = js._helper_doc()["gated"]["marketCycle"]
    row = next(r for r in js._helper_doc()["ta"] if r[0].startswith("marketCycle("))
    said = gate["say"]
    assert "exit = 'any'" in row[0]
    assert "exit: 'rallyLow'" in row[2] and "ends only on a low under signalLow or when a later correction's own follow-through day takes over" in row[2]
    assert "still corrects on the decline" in row[2]                       # the uptrend with no follow-through day keeps its exit
    assert "'on until the rally low is undercut' -> exit: 'rallyLow'" in said
    # (2026-12-22, later) the option has two ends and re-arms (#6016): the steer says what is ON, both ends, and the re-arm
    assert "'until the rally low is undercut' passes exit: 'rallyLow' and is on while m.signalLow !== null" in said
    assert "nothing else ends it" not in said and "re-arming at the next follow-through day" in said
    assert "signalLow, signalLowBar, newCount}" in row[1] and "turns it on again" in row[2]
    assert "What the member states wins over a default" in said and "never swapped for the default in silence" in said
    text, _ = js.gated_tools_text("mark the follow-through day and keep it on until the rally low is undercut")
    assert "exit: 'rallyLow'" in text and "exit = 'any'" in text


def test_CONTROL_the_exit_steer_rides_only_with_asks_that_name_the_cycle():
    assert "rallyLow" not in js.helper_table()
    text, _ = js.gated_tools_text("arrows when the 8 EMA crosses the 21 EMA and an RSI pane")
    assert "rallyLow" not in text


def test_the_example_is_the_one_the_gate_names_and_reads_the_answer_off_the_helper():
    progs = {p["id"]: p["source"] for p in json.loads(js_examples.EXEMPLARS.read_text(encoding="utf-8"))["programs"]}
    src = progs[js._helper_doc()["gated"]["marketCycle"]["example"]]
    assert src.count("bar.ta.marketCycle(") == 1 and "bar.state" not in src          # one call, no machine of its own
    for part in ("type: 'symbol'", "type: 'marker'", "type: 'background'", "bar.table(", "bar.alert(", "names:"):
        assert part in src, part
    for field in ("m.state", "m.daysInRally", "m.rallyLow", "m.distributionCount", "m.lastChange", "m.day1", "m.ftd", "m.distDay"):
        assert field in src, field
    text, _ = js.gated_tools_text("mark the follow-through day")
    assert src.strip() in text
