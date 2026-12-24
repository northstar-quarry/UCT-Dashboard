"""OWN DATA MEANS THE MEMBER'S JOURNAL (2026-12-22, `DOOR_OWN_DATA_NARROW`, on unless off).

Under the one JavaScript lane a new build starts on the formula lane only for what `one_lane_formula_reason` keeps, and
"own_data" (`own_data_ask`) is one of those reasons: the formula turn is told to build from the journal series
(``MY:OWN_*``) and never to write a type-in script. Its words ("my trade", "my position", "my entry", "my stop",
"I entered") also fit a trade the request DESCRIBES: a strategy's own trades, a state machine, a sizing sum, an entry
date the member asks to type. None of those reads a journal series; each spent a formula call that could not hold the
request, and the script lane then wrote it on what was left of the turn.

The rule railed here: a request those words fit is the journal's when it names the journal (its series, "my journal",
"my trades", a statistic only a journal holds, "I bought"), or when nothing in it describes a simulated or sized trade.
Every sentence below is written here; no saved run and no member's words are stored.
"""
from __future__ import annotations

import time

import pytest

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import empty_view

DAILY = {"sym": "AAPL", "tf": "D"}
SCRIPT = {"ok": True, "turn": "script", "disposition": "answer", "reply": "A script.", "script": {"source": "x"}}
BUILT = {"ok": True, "turn": "patch", "disposition": "change", "reply": "Built."}

#: the member's own recorded trades, positions and journal: formula-first, as before
JOURNAL = [
    "plot my journal entries and exits on the chart",
    "show my average R on this ticker",
    "mark the days I bought AAPL",
    "win rate of my trades in this stock",
    "draw my avg cost basis line",
    "sym('MY:OWN_AVG_R', close) as a line",
    "show my position on the chart",
    "mark my entries and exits with arrows",
    "plot my P&L as a histogram under price",
    "my stop levels from my trades",
    "plot my win rate over my last 20 trades",
    "highlight the bars where I sold",
    "mark where I entered and where I exited this stock",
    "shade every session my shares held is above zero",
]
#: the journal NAMED beside words that describe a trade: the name wins, it stays formula-first
JOURNAL_NAMED_BESIDE_A_DESCRIPTION = [
    "no backtest, only the trades I took: mark my entries from my journal",
    "my win rate per trade setup, read from my trades",
    "position sizing review: plot my shares held against my P&L",
    "for my VCP strategy show my average R as a line",
    "I bought this in March: let me pick a colour and mark my entry session",
]
#: a trade the request describes itself (each one fits the words `_OWN_DATA_ASK` reads): the JavaScript lane's
DESCRIBED = [
    "Risk 2% of a 25,000 account per trade: buy a close over the 50 day high, stop under the prior low, and move the "
    "stop to my entry after a 3 ATR gain",
    "Follow my trade through three states: waiting, holding and stopped, with a background colour for each",
    "A sizing table: size my position from the ATR, with my equity and a risk percent as the two settings",
    "When the 10 EMA crosses over the 30 EMA draw my trade plan: a target line 12% up and a stop line 5% down",
    "Label each bar with what a 2 ATR drop would cost at my position size: the account impact in dollars",
    "Count the bars since I entered and plot the gain since then: let me type the entry date myself",
    "a backtest that buys the 10/30 cross and marks my entry and my exit on every trade",
    "strategy: go long over the 20 day high, exit under the 10 day low, and plot my stop as a step line",
    "position sizing helper: my stop is 1.5 ATR under the close, risk 500 dollars, show the shares",
    "a paper trading simulation of an RSI dip buy that labels my entries with the bar's close",
]
#: one sentence for each kind of described trade, held by that kind alone (a kind dropped turns its sentence red)
EACH_KIND_ALONE = [
    "a backtest that marks my entry", "simulate my stop as a line", "label my stop on each trade",
    "risk 300 dollars with my stop under the low", "the shares from a risk percent and my stop",
    "my equity times one percent over the distance to my stop", "position sizing from my stop to the close",
    "size my position off the ATR", "the account impact of my position", "a 40,000 account with my stop 5% away",
    "follow my trade with a state machine", "my trade in three states", "draw my trade plan from the pivot",
    "go long over the high and plot my stop", "let me type my entry date", "I'll type my entry date",
]
#: never own data, before or after
NEVER = ["TLT on my chart", "make my chart dark", "risk 1% per trade on a 20/50 cross", "a table of position size by ATR",
         "go long above the 20 day high and flat below the 10 day low"]


@pytest.fixture
def lanes(monkeypatch):
    """The lanes as stubs that record their turn (no model), under the one JavaScript lane as it ships."""
    order = []
    monkeypatch.delenv(dc.ONE_LANE_ENV, raising=False)
    monkeypatch.delenv(dc.OWN_DATA_NARROW_ENV, raising=False)
    monkeypatch.setattr(sc, "lane_open", lambda accepts, admin: True)
    monkeypatch.setattr(sjs, "accepts_js", lambda accepts: "js" in accepts)
    monkeypatch.setattr(sc, "script_turn", lambda *a, **k: order.append("pine") or dict(SCRIPT))
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: order.append("js") or dict(SCRIPT))
    monkeypatch.setattr(dc, "door_answers_by_name", lambda *a, **k: False)
    monkeypatch.setattr(dc, "formula_lane_holds_recipe", lambda *a, **k: False)
    token, last = dc._TURN_DEADLINE.set(time.monotonic() + 90), dc._TURN_LAST_CALL_S.set(0.0)
    yield order
    dc._TURN_LAST_CALL_S.reset(last)
    dc._TURN_DEADLINE.reset(token)


def route(order, message, trace):
    def formula_turn():
        order.append("formula")
        return dict(BUILT)
    return dc._with_script_lane(formula_turn, message, user_id="u1", view=empty_view(0), authoring=None, snippets=None,
                                chart=DAILY, cap_usd=1.0, calls=[], trace=trace, admin=True, accepts=["script", "js"],
                                script_refusal=None, cancelled=None)


# ═══ the reading ═══════════════════════════════════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("message", JOURNAL + JOURNAL_NAMED_BESIDE_A_DESCRIPTION)
def test_a_request_about_the_members_own_trades_is_still_read_as_one(monkeypatch, message):
    monkeypatch.delenv(dc.OWN_DATA_NARROW_ENV, raising=False)
    assert dc.own_data_ask(message) and not dc.describes_its_own_trade(message)


@pytest.mark.parametrize("message", DESCRIBED)
def test_THE_FINDING_a_trade_the_request_describes_is_not_the_journal(monkeypatch, message):
    monkeypatch.delenv(dc.OWN_DATA_NARROW_ENV, raising=False)
    assert dc._OWN_DATA_ASK.search(message), "the fixture must fit the old words, or it proves nothing"
    assert dc.describes_its_own_trade(message) and not dc.own_data_ask(message)
    assert dc.one_lane_formula_reason(message, DAILY) != "own_data"


@pytest.mark.parametrize("message", EACH_KIND_ALONE)
def test_each_kind_of_described_trade_is_read_alone(monkeypatch, message):
    monkeypatch.delenv(dc.OWN_DATA_NARROW_ENV, raising=False)
    assert dc._OWN_DATA_ASK.search(message), "the fixture must fit the old words, or it proves nothing"
    assert len(dc._OWN_DATA_DESCRIBED.findall(message)) == 1, "one kind only, or a dropped kind stays green"
    assert not dc.own_data_ask(message)


@pytest.mark.parametrize("message", NEVER)
def test_CONTROL_what_was_never_own_data_is_not_made_so(monkeypatch, message):
    for value in (None, "off"):
        monkeypatch.delenv(dc.OWN_DATA_NARROW_ENV, raising=False) if value is None else monkeypatch.setenv(
            dc.OWN_DATA_NARROW_ENV, value)
        assert not dc.own_data_ask(message)


def test_the_two_fixture_lists_are_large_enough_to_mean_something():
    assert len(JOURNAL) >= 8 and len(DESCRIBED) >= 8 and not set(JOURNAL) & set(DESCRIBED)


# ═══ the first turn's route ════════════════════════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("message", JOURNAL + JOURNAL_NAMED_BESIDE_A_DESCRIPTION)
def test_a_journal_ask_still_starts_on_the_formula_lane(lanes, message):
    trace = {}
    assert route(lanes, message, trace)["turn"] == "patch" and lanes == ["formula"], lanes
    assert trace["one_lane_formula"] == "own_data" and "one_lane" not in trace


@pytest.mark.parametrize("message", DESCRIBED)
def test_THE_FINDING_a_described_trade_goes_straight_to_the_javascript_lane(lanes, message):
    trace = {}
    assert route(lanes, message, trace)["ok"] and lanes == ["js"], lanes
    assert trace["one_lane"] == "js" and "one_lane_formula" not in trace and "handed_to_formula" not in trace


# ═══ the switch ════════════════════════════════════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("value", ["off", "0", "false", "no", " OFF "])
def test_SWITCHED_OFF_the_old_words_alone_decide(monkeypatch, value):
    monkeypatch.setenv(dc.OWN_DATA_NARROW_ENV, value)
    assert not dc.own_data_narrow()
    for message in JOURNAL + JOURNAL_NAMED_BESIDE_A_DESCRIPTION + DESCRIBED + NEVER:
        assert dc.own_data_ask(message) is bool(dc._OWN_DATA_ASK.search(message)), message
    assert all(dc.own_data_ask(m) for m in DESCRIBED)


@pytest.mark.parametrize("message", DESCRIBED)
def test_SWITCHED_OFF_a_described_trade_starts_on_the_formula_lane_as_before(lanes, monkeypatch, message):
    monkeypatch.setenv(dc.OWN_DATA_NARROW_ENV, "off")
    trace = {}
    assert route(lanes, message, trace)["turn"] == "patch" and lanes == ["formula"], lanes
    assert trace["one_lane_formula"] == "own_data"


@pytest.mark.parametrize("value", ["", "on", "1", "anything"])
def test_the_switch_is_on_unless_it_says_off(monkeypatch, value):
    monkeypatch.setenv(dc.OWN_DATA_NARROW_ENV, value)
    assert dc.own_data_narrow() and not dc.own_data_ask(DESCRIBED[0])


def test_never_raises_on_what_is_not_words():
    for odd in (None, 7, ["my trades"], {"my": "trades"}, b"my trades"):
        assert dc.own_data_ask(odd) is False and dc.describes_its_own_trade(odd) is False
