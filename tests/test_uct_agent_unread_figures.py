"""A figure nobody read never reaches a member (live 2026-12-27, "is NVDA safe to hold into earnings"): see
api/services/uct_agent/unread_figures.py. Scripted model, no network, no paid call."""
from __future__ import annotations

import pytest

from api.services.uct_agent import turn, unread_figures as uf
from tests.test_uct_agent import CAPS, _resp, caller_of, env

LIVE = ("NVDA reports earnings 2027-01-29 after the close. The stock closed at $139.63 on 2026-12-24, well above your $50 screen. "
        "For a full view of implied move, analyst consensus, and how the stock has reacted to past earnings, I can pull those "
        "details from UCT's data—would you like that?")
MSG = "is NVDA safe to hold into earnings"


def _cap(name, props):
    return {"name": name, "domain": "stockData", "target": "market", "summary": "A read.", "hints": None, "risk": "local",
            "reversible": True, "query": True,
            "args": {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}}


READS = [_cap("stock.earnings", {"symbol": {"type": "string"}}),
         _cap("stock.quote", {"symbols": {"type": "array", "items": {"type": "string"}}})]
CTX = {"surface": "terminal", "stockData": [{"ref": "s1", "label": "UCT stock data"}],
       "charts": [{"ref": "c1", "label": "Chart (SPY)", "symbol": "SPY"}]}


@pytest.fixture(autouse=True)
def _no_cost(monkeypatch):
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)


def _run(reply, message=MSG, caps=None, context=CTX, history=()):
    return turn.run_turn(message=message, context=context, history=list(history),
                         capabilities=CAPS + (READS if caps is None else caps),
                         caller=caller_of(_resp(env("answer", [], reply=reply))))["envelope"]


def test_the_live_answer_becomes_ucts_own_earnings_and_price_cards():
    out = _run(LIVE)
    assert out["disposition"] == "apply" and out["reply"] == ""
    assert [(o["action"], o["target"], o["args"]) for o in out["ops"]] == [
        ("stock.earnings", "s1", {"symbol": "NVDA"}), ("stock.quote", "s1", {"symbols": ["NVDA"]})]


def test_with_no_card_to_read_it_says_nothing_was_looked_up():
    out = _run(LIVE, caps=[])
    assert out["disposition"] == "answer" and out["ops"] == [] and out["reply"] == uf.NOT_READ


def test_a_figure_the_board_or_the_member_gave_is_not_invented():
    ctx = {**CTX, "notes": "NVDA last 139.6312, next report 2027-01-29"}
    assert _run(LIVE, context=ctx)["reply"] == LIVE
    mine = "NVDA closed at $140, so a stop 5% lower is $133."
    assert _run(mine, message="NVDA closed at 140, where is a 5% stop")["reply"] == mine


@pytest.mark.parametrize("reply", [
    "A pullback is a dip in an uptrend. If AMD closed at $100 and then traded at $95, that is a 5% pullback.",
    "Say NVDA is up 12% and then rests for a week: that is a base.",
    "The spread between the 10-year and the 2-year was up 3% of its range.",
    "Risk 1% of a $50,000 account, which is $500 a trade.",
    "RSI above 70 is called overbought. EMA crosses come later than price.",
    "A stock that fell 8% from its high is still in a normal pullback.",
    "NVDA makes the chips most AI data centers use.",
])
def test_lessons_examples_and_plain_words_pass(reply):
    out = _run(reply, message="teach me about this")
    assert out["disposition"] == "answer" and out["reply"] == reply


@pytest.mark.parametrize("reply,kinds", [
    ("TSLA is up 4.2% today.", {"move"}), ("AMD is trading around $212.40.", {"price"}), ("AAPL reports on January 28.", {"report"}),
    ("MSFT last price: $501.", {"price"}), ("Earnings for META are due Jan. 27, 2027.", {"report"}),
])
def test_each_kind_is_seen(reply, kinds):
    assert uf.claims(reply, "how is it doing") == kinds
    assert uf.claims(reply, reply) == set()


def test_the_stock_is_the_one_the_member_typed():
    assert uf.stock_named("Unlike SPY, NVDA closed at $1.", "is nvda ok") == "NVDA"
    assert uf.stock_named("NVDA closed at $1.", "is nvidia ok") == "NVDA"
    assert uf.stock_named("The RSI and EPS moved.", "hello") is None


HELD = ("when does TSLA report\nTSLA next reports on 2027-01-27, after the close. " + "." * 200
        + "\nNVDA earnings, next report: Feb 24, 2027. NVDA last traded at $141.83." + "." * 200 + "\nis NVDA safe to hold into earnings")


def test_another_stocks_figure_is_not_this_ones():
    """(live 2026-12-28) TSLA's day, asked for ten minutes before, was given as NVDA's."""
    assert uf.claims("Next report is Jan 27 after close.", HELD, "NVDA") == {"report"}
    assert uf.claims("Next report is Feb 24 after close. It last closed at $141.83.", HELD, "NVDA") == set()
    assert uf.claims("Next report is Jan 27 after close.", HELD, "TSLA") == set()
    out, why = uf.read_instead({"disposition": "answer", "reply": "NVDA beat twice. Next report is Jan 27 after close.", "ops": []},
                               "is NVDA safe to hold into earnings", HELD, {"stock.earnings", "stock.quote"}, "m1", False)
    assert why == "report:read" and out["ops"][0]["args"] == {"symbol": "NVDA"}
