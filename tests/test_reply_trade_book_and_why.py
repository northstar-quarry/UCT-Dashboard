"""(2026-12-22) TWO REPLY FAULTS THE DOOR CAN SETTLE FROM WHAT IT HOLDS.

1. THE REPLY AND THE RUN'S TRADE BOOK. A reply said a backtest "takes only the first trade" beside the door's own line
   naming a table of dozens. The reply check was never told what `bar.trade.last` is (the writer's contract says it;
   the engine clears it at each bar's start), and the door held the proof all along: the run's trade book.
   * the checker's text now carries the fact (`script_reply.check_system`), and
   * a sentence that says one trade only, over a book of two or more closed trades, is replaced by the run's fact
     (`door_reply_facts.with_trade_book`). No book, a book of fewer, a true limit ("one trade at a time"): untouched.
2. A MEMBER WHO ASKED WHY IS TOLD WHY. "Why? Fix it" was answered with what was changed and no cause. Where the message
   asks for a reason and the reply about to ship gives none, the REPLY is asked for once more
   (`script_reply.why_reply`): one call, never a second, never the build.

Every program, reply and message here was written for this file. No model call, no network.
"""
from __future__ import annotations

from types import SimpleNamespace as _B

import pytest

from api.services import definition_conversation as dconv
from api.services import definition_concierge as dc
from api.services import door_reply_facts as facts
from api.services import door_self_verify as sv
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from api.services import script_reply as sr
from api.services import script_server_lane as ssl
from api.services.catalyst import cost_guard
from tests.test_door_empty_reply import _Client, caps_open  # noqa: F401 -- helper and autouse fixture by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _no_results_table_repair(monkeypatch):
    """These turns script their model calls one by one, and their strategies trade without
    drawing a results table. `door_results_table` would ask for one more call, which is its
    own file's business (tests/test_door_results_table.py), so it is switched off here."""
    from api.services import door_results_table
    monkeypatch.setenv(door_results_table.ENV, "off")

# -- a backtest that waits a bar after a close before it enters again -----------------------------------------------------
DIPS = """indicator({ name: 'Dip above the average', pane: 'price',
  inputs: { len: { type: 'int', default: 30, min: 2, max: 400, label: 'Average length' } },
  outputs: { avg: { type: 'line', label: 'Average', color: '#a78bfa' },
             buy: { type: 'marker', label: 'Entry', position: 'below', color: '#22d3ee' } },
  compute(bar) {
    const avg = bar.ta.sma(bar.close, bar.input.len)
    let buy = false
    if (!bar.trade.open && !bar.trade.last && avg !== null && bar.close > avg && bar.close < bar.open) {
      buy = !!bar.trade.enter('long')
    } else if (bar.trade.open && avg !== null && bar.close < avg) {
      bar.trade.exit()
    }
    return { avg, buy }
  } })"""
OPENS = "A cyan mark under a candle is an entry: a down day that still closes above the purple average."
ENDS = "The test leaves out commissions and slippage. Want the exits marked too?"
FALSE = ["As it stands, only the first trade is taken.",
         "It takes only the first trade on the chart.",
         "As built it takes only the first such trade, and later dips are passed over.",
         "Only the first trade on the chart is ever taken: nothing is bought after the first sale.",
         "It makes just one trade.",
         "Only one trade is ever taken.",
         "The script enters only a single trade."]


def _book(n, open_=None):
    return {"closed": [{"bar": 10 * i, "exitBar": 10 * i + 4} for i in range(n)], "open": open_}


def _verdict(n, bars=900, tf="D", results=None, book=True):
    return sv.Verdict(ran=True, facts={"sym": "AAPL", "tf": tf, "bars": bars, "results": results or []},
                      trade_book=(_book(n) if book else None, bars))


def _said(sentence):
    return f"{OPENS} {sentence} {ENDS}"


# ── 1a. the checker is told the fact ────────────────────────────────────────────────────────────────────────────────────
@pytest.fixture
def client(monkeypatch):
    c = _Client("<reply>" + _said("It buys again after each sale.") + "</reply>")
    monkeypatch.setattr("api.services.engine._get_anthropic_client", lambda: c, raising=True)
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: True)
    monkeypatch.delenv(sr.REPLY_CHECK_ENV, raising=False)
    monkeypatch.delenv(facts.TRADE_BOOK_ENV, raising=False)
    monkeypatch.delenv(facts.WHY_ENV, raising=False)
    return c


def _check(draft, trace=None):
    return sr.checked_reply("backtest dips above the 30-day average", DIPS, draft, "js", last_call_s=10.0, user_id="u1",
                            market_date="2026-12-22", cap_usd=100.0, calls=[], trace=trace)["reply"]


def test_THE_TEXT_tells_the_checker_what_the_closed_trade_value_is(client):
    _check(_said(FALSE[0]))
    system = client.calls[0]["system"]
    assert system == sr.check_system() != sr.CHECK_SYSTEM
    assert "`bar.trade.last` is the trade that closed on this bar and is null on every other bar" in system
    assert "it does not keep the last closed trade" in system
    assert len(sr.CHECK_TRADE_FACT.split()) < 30


def test_THE_TEXT_puts_the_fact_at_the_end_of_the_facts_about_the_program_and_changes_nothing_else():
    system = sr.check_system()
    assert system.replace(sr.CHECK_TRADE_FACT, "") == sr.CHECK_SYSTEM
    at = system.index(sr.CHECK_TRADE_FACT)
    assert system.index("Reading the code") < at < system.index("Check the draft against the code")
    assert system[:at].endswith("not visible.\n") and system[at + len(sr.CHECK_TRADE_FACT):].startswith("\nCheck the draft")


def test_the_kill_switch_gives_the_checker_its_text_as_it_was(client, monkeypatch):
    monkeypatch.setenv(facts.TRADE_BOOK_ENV, "off")
    _check(_said(FALSE[0]))
    assert client.calls[0]["system"] == sr.CHECK_SYSTEM == sr.check_system()


# ── 1b. the guard: the run's book settles the sentence ──────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("sentence", FALSE)
def test_THE_FINDING_one_trade_only_over_a_book_of_many_is_replaced_by_the_runs_fact(sentence):
    trace = {}
    out = facts.with_trade_book(_said(sentence), _verdict(55), trace)
    assert out == _said("The run took 55 trades on this chart's history."), out
    assert trace == {"reply_check": "trade_book", "reply_trade_book": True}


def test_the_fact_is_said_once_and_a_sentence_leaning_on_the_false_one_goes_with_it():
    reply = (f"{OPENS} Only the first trade is ever taken. The table counts that one trade again on each later bar. "
             f"It makes just one trade. {ENDS}")
    assert facts.with_trade_book(reply, _verdict(7)) == _said("The run took 7 trades on this chart's history.")


def test_a_reply_in_paragraphs_keeps_its_paragraphs():
    reply = f"{OPENS}\n\nOnly the first trade is taken.\n\n{ENDS}"
    assert facts.with_trade_book(reply, _verdict(4)) == f"{OPENS}\n\nThe run took 4 trades on this chart's history.\n\n{ENDS}"


@pytest.mark.parametrize("verdict", [
    _verdict(6, bars=1500),                                     # a capped daily run: the chart's table counts more
    _verdict(31, bars=4000, tf="5"),                            # an intraday run never read the whole chart
    _verdict(9, results=[["Trades", "10"], ["Win rate", "40%"]]),   # the build's own table counts another way
    _verdict(facts.BOOK_CAP),                                   # the book is cut at its cap
    sv.Verdict(ran=True, facts={"tf": "D", "bars": 2400}, trade_book=(_book(6), 900)),   # the facts are a deeper run's
])
def test_the_count_is_said_only_where_it_is_the_charts_own(verdict):
    out = facts.with_trade_book(_said(FALSE[0]), verdict)
    assert out == _said(facts.TRADES_MANY) and not any(ch.isdigit() for ch in facts.TRADES_MANY)


def test_a_table_that_agrees_with_the_book_leaves_the_count_said():
    out = facts.with_trade_book(_said(FALSE[1]), _verdict(9, results=[["Trades", "9"], ["Win rate", "40%"]]))
    assert out == _said("The run took 9 trades on this chart's history.")


@pytest.mark.parametrize("verdict", [
    _verdict(1), _verdict(0), _verdict(3, book=False), sv.Verdict(ran=True), sv.Verdict(), None,
    sv.Verdict(ran=True, trade_book=({"closed": None, "open": None}, 900)),
])
def test_CONTROL_no_book_or_a_book_of_fewer_than_two_leaves_the_reply_alone(verdict):
    trace = {}
    for sentence in FALSE:
        assert facts.with_trade_book(_said(sentence), verdict, trace) == _said(sentence)
    assert trace == {}


TRUE_BESIDE_MANY = [
    "It takes the first signal of each day.",
    "Only one trade can be open at a time.",
    "It enters on the first bar after the average turns up.",
    "Only one trade is held at a time, and the dip must come on a down day.",
    "One trade at a time; a second dip while one is open does not buy again.",
    "Only the first trade of each session is taken.",
    "It takes only one trade per day.",
    "Only one trade is taken until the price closes back under the average.",
    "It does not take only the first trade: it buys again after each sale.",
    "The first trade is marked with a wider arrow.",
    "It took 55 trades.",
    "The run took 55 trades on this chart's history.",
    "Only the first breakout of the week is marked.",
    "Want it to take only the first trade of each week?",
    "It takes only one trade while the average is rising.",
    "The table reads Trades 55, Win rate 38%.",
]


@pytest.mark.parametrize("sentence", TRUE_BESIDE_MANY)
def test_CONTROL_a_limit_that_is_true_beside_many_trades_and_a_true_count_stay_as_written(sentence):
    assert len(TRUE_BESIDE_MANY) >= 10
    trace = {}
    assert not facts.claims_one_trade(_said(sentence))
    assert facts.with_trade_book(_said(sentence), _verdict(55), trace) == _said(sentence) and trace == {}


def test_the_kill_switch_leaves_the_reply_as_written(monkeypatch):
    monkeypatch.setenv(facts.TRADE_BOOK_ENV, "off")
    trace = {}
    assert facts.with_trade_book(_said(FALSE[0]), _verdict(55), trace) == _said(FALSE[0]) and trace == {}


def test_it_never_raises():
    assert facts.with_trade_book(None, _verdict(55)) is None
    assert facts.with_trade_book(_said(FALSE[0]), object()) == _said(FALSE[0])
    assert facts.closed_trades("x") is None and facts.claims_one_trade(None) is False


def _days(n=400):
    import datetime as dt
    import math
    out, d0 = [], dt.date(2024, 1, 2)
    for i in range(n):
        c = 100 + 10 * math.sin(i / 9.0) + i * 0.05
        o = c + (0.6 if i % 2 else -0.6)                # every other day closes under its open
        d = d0 + dt.timedelta(days=i)
        out.append({"t": d.year * 10000 + d.month * 100 + d.day, "o": o, "h": max(o, c) + 1, "l": min(o, c) - 1,
                    "c": c, "v": 1e6})
    return out


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
def test_THE_RUN_a_build_that_tests_the_closed_trade_before_it_enters_takes_many_trades_and_the_book_says_so():
    """The engine's own answer: `!bar.trade.last` holds on every bar but the one a trade closes on, so the build goes on
    trading, and the check hands the reply the book of the run it made with the bars that run read."""
    v = sv.verify_js(DIPS, "backtest dips above the 30-day average", {"sym": "AAPL", "tf": "D"}, bars=_days())
    assert v.ran, v.skipped
    book, bars = v.trade_book
    n = facts.closed_trades(book)
    assert bars == 400 == v.facts["bars"] and n is not None and n >= 3, (n, bars)
    assert facts.with_trade_book(_said(FALSE[0]), v) == _said(f"The run took {n} trades on this chart's history.")


def test_a_verdict_with_no_run_behind_it_holds_no_book():
    assert sv.Verdict().trade_book is None and sv.verify_js("indicator({})", "x", None, bars=_days(30)).trade_book is None


# ── 1c. in the turn ─────────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.fixture
def model(monkeypatch):
    seen = {"messages": [], "answers": [], "verdict": None}

    def fake(messages):
        seen["messages"].append(messages)
        block = _B(type="tool_use", name=sjs.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_1")
        usage = _B(input_tokens=10, output_tokens=20, cache_read_input_tokens=0, cache_creation_input_tokens=0)
        return _B(content=[block], usage=usage), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(sv, "verify_js", lambda *a, **k: seen["verdict"])
    monkeypatch.delenv(facts.TRADE_BOOK_ENV, raising=False)
    monkeypatch.delenv(facts.WHY_ENV, raising=False)
    return seen


def _js_turn(trace, message="Backtest buying a down day that closes above the 30-day average, sell under it"):
    return sjs.js_turn(message, user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace)


def _answer(reply):
    return {"disposition": "script", "name": "Dip above the average", "source": DIPS, "reply": reply}


def test_IN_THE_TURN_the_reply_ships_with_the_runs_fact_and_the_route_is_named(model):
    model["answers"] += [_answer(_said(FALSE[0]))]
    model["verdict"] = _verdict(55)
    trace = {}
    out = _js_turn(trace)
    assert out["ok"] and len(model["messages"]) == 1, out
    assert "The run took 55 trades on this chart's history." in out["reply"], out["reply"]
    assert "only the first trade" not in out["reply"] and out["envelope"]["reply"] == out["reply"]
    assert trace["js"]["reply_check"] == "trade_book"
    assert "js:reply_trade_book" in dconv.routes_of(trace).split(",")


def test_IN_THE_TURN_CONTROL_a_run_with_no_book_and_a_true_limit_ship_as_written(model):
    model["answers"] += [_answer(_said(FALSE[0])), _answer(_said("Only one trade is held at a time."))]
    for verdict, kept in ((_verdict(55, book=False), "only the first trade is taken"), (_verdict(55), "Only one trade is held")):
        model["verdict"] = verdict
        trace = {}
        out = _js_turn(trace)
        assert out["ok"] and kept in out["reply"] and "The run took" not in out["reply"], out["reply"]
        assert "reply_check" not in trace["js"] and "js:reply_trade_book" not in (dconv.routes_of(trace) or "")


def test_IN_THE_TURN_the_kill_switch_ships_the_reply_as_written(model, monkeypatch):
    monkeypatch.setenv(facts.TRADE_BOOK_ENV, "off")
    model["answers"] += [_answer(_said(FALSE[0]))]
    model["verdict"] = _verdict(55)
    out = _js_turn({})
    assert "only the first trade is taken" in out["reply"] and "The run took" not in out["reply"]


# ── 2a. which messages ask why, and which replies give a reason ─────────────────────────────────────────────────────────
PASTED = ("The line jumps about and is wrong on some days. Why? Fix it:\n//@version=5\nindicator(\"Hold\", overlay=true)\n"
          "var float e = na\nif close > open\n    e := ta.ema(close, 20)\nplot(e)")
WHY_ASKS = [
    PASTED,
    "why did it stop marking after June?",
    "Why is the histogram flat on Mondays",
    "How come the arrows only show on green candles?",
    "Can you explain why the stop moved up yesterday?",
    "I don't understand why the table is empty",
    "The count looks too low, why is that?",
    "Explain what went wrong with the last signal and repair it",
    "What's causing the gap in the line?",
    "Please tell me why nothing is drawn on the weekly chart",
    "It marks nothing at all and why is that?",
    "ok so why does the average lag so much? make it faster",
]
NOT_WHY_ASKS = [
    "Mark breakouts and add a tooltip that explains why each one fired",
    "Build an RSI panel with a label 'Why?' above overbought bars",
    "Add a table row called \"Explain why\" that shows the last signal",
    "On a weekly chart it should show nothing and say why instead of drawing wrong levels.",
    "Plot the 20 EMA and colour it green when it is rising",
    "Show the reason for each exit in its label",
    "Explain each signal in a label on the chart",
    "Add an alert to tell me why it triggered",
    "How do I change the length?",
    "plot(close) // why is this here?",
    "Why don't you add a 50 EMA too",
    "Why not add volume bars under it",
    "A label that says why did it fire?",
    "Add a note. Why it fired goes in the tooltip.",
    "Backtest it and explain the results in a table",
    "Make the line thicker and fix the colour",
    "x = why ? 1 : 0\nplot(x)",
]


@pytest.mark.parametrize("message", WHY_ASKS)
def test_a_message_that_asks_for_a_reason_is_a_why_ask(message):
    assert len(WHY_ASKS) >= 8 and facts.asked_why(message)


@pytest.mark.parametrize("message", NOT_WHY_ASKS)
def test_CONTROL_a_build_that_holds_the_word_is_not_a_why_ask(message):
    assert len(NOT_WHY_ASKS) >= 10 and not facts.asked_why(message)


NO_REASON = "The average is now worked out on every bar. Want the held stretches in a second colour?"
REASONED = ("The line jumped because the average was worked out only on up days, so it skipped the days between. It is "
            "now worked out on every bar. Want the held stretches in a second colour?")


@pytest.mark.parametrize("reply", [
    REASONED, "It skipped the down days, so the line stepped.", "The gap comes from the days it never updated.",
    "The cause is the check around the average.", "That is why it lagged: the average only saw up days.",
    "It was flat since the value was held on down days.", "The problem was the average being read on some bars only.",
])
def test_a_reply_that_names_a_cause_has_a_reason(reply):
    assert facts.has_reason(reply)


@pytest.mark.parametrize("reply", [
    NO_REASON, "It is now computed on every bar.", "The 20 EMA is drawn in orange. Want it thicker?",
    "The line now follows every bar. Want it grey because some of you prefer that?",   # only the closing offer has the word
])
def test_CONTROL_a_reply_that_only_says_what_changed_has_none(reply):
    assert not facts.has_reason(reply)


# ── 2b. the one more reply call ─────────────────────────────────────────────────────────────────────────────────────────
FIXED = ('//@version=5\nindicator("Hold", overlay=true)\nvar float e = na\nm = ta.ema(close, 20)\nif close > open\n'
         '    e := m\nplot(e, "EMA")\n')


def _why(message=PASTED, draft=NO_REASON, trace=None, calls=None, **kw):
    return sr.why_reply(message, FIXED, draft, "pine", last_call_s=10.0, user_id="u1", market_date="2026-12-22",
                        cap_usd=100.0, calls=calls if calls is not None else [], trace=trace, **kw)


def test_THE_FINDING_a_why_ask_answered_with_no_reason_gets_exactly_one_more_reply_call(client):
    client.text = "<reply>" + REASONED + "</reply>"
    trace, calls = {}, []
    got = _why(trace=trace, calls=calls, run_line="On the last 900 daily bars, it has not fired.")
    assert got["reply"] == REASONED and trace == {"reply_why": "answered"}
    assert len(client.calls) == 1 and len(calls) == 1 and calls[0]["reply_why"] is True
    sent = client.calls[0]
    assert sent["system"] == sr.WHY_SYSTEM and sr.WHY_NOTE in sent["system"] and "tools" not in sent
    assert sr.WHY_NOTE == ("The member asked why. Answer that first, in one or two plain sentences, from what the script "
                           "does and what the run showed; then the rest.")
    said = sent["messages"][0]["content"]
    assert NO_REASON in said and "ta.ema(close, 20)" in said and "<run>\nOn the last 900 daily bars" in said


def test_a_second_reply_with_no_reason_word_is_kept_and_never_asked_for_again(client):
    again = "The average was read on up days only and skipped the rest. It is now read on every bar. Want it thicker?"
    client.text = "<reply>" + again + "</reply>"
    trace = {}
    assert _why(trace=trace)["reply"] == again and trace == {"reply_why": "unanswered"} and len(client.calls) == 1


@pytest.mark.parametrize("text", ["", "no tags here at all, only words that are not a reply", "<reply>ok</reply>",
                                  "<reply>It was `e := m` on up days because of the check around it.</reply>"])
def test_an_answer_that_is_not_a_usable_reply_leaves_the_draft(client, text):
    client.text = text
    trace = {}
    assert _why(trace=trace)["reply"] == "" and trace == {"reply_why": "unanswered"} and len(client.calls) == 1


def test_CONTROL_no_call_for_a_reply_that_gives_a_reason_or_a_message_that_asks_none(client):
    trace = {}
    assert _why(draft=REASONED, trace=trace)["reply"] == ""
    assert _why(message="Fix the line:\n" + PASTED.split("\n", 1)[1], trace=trace)["reply"] == ""
    assert _why(message=NOT_WHY_ASKS[0], trace=trace)["reply"] == ""
    assert _why(draft="  ", trace=trace)["reply"] == ""
    assert client.calls == [] and trace == {}


def test_no_slot_or_a_spend_cap_makes_no_call_and_says_which(client, monkeypatch):
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: False)
    monkeypatch.setattr(dconv, "schema_repair_fits", lambda *_, **__: False)
    trace = {}
    assert _why(trace=trace)["reply"] == "" and client.calls == [] and trace == {"reply_why": "no_room"}
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: True)
    monkeypatch.setattr(dc, "spend_for", lambda *a, **k: 100.0)
    trace = {}
    assert _why(trace=trace)["reply"] == "" and client.calls == [] and trace == {"reply_why": "cap"}


@pytest.mark.parametrize("value,made", [("off", 0), ("0", 0), ("false", 0), ("on", 1), ("", 1)])
def test_the_kill_switch(client, monkeypatch, value, made):
    monkeypatch.setenv(facts.WHY_ENV, value)
    client.text = "<reply>" + REASONED + "</reply>"
    assert bool(_why()["reply"]) == bool(made) and len(client.calls) == made


def test_a_failure_never_raises(monkeypatch):
    def boom():
        raise RuntimeError("down")
    monkeypatch.setattr("api.services.engine._get_anthropic_client", boom, raising=True)
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: True)
    trace = {}
    assert _why(trace=trace)["reply"] == "" and trace == {"reply_why": "unanswered"}


# ── 2c. in the turn, on the Pine lane (the writer's own reply: this lane has no reply check) ─────────────────────────────
class _Seq(_Client):
    """The writer's answer first, then one text per reply-only call."""
    def __init__(self, first, *texts):
        super().__init__()
        self.first, self.texts = first, list(texts)

    def create(self, **kw):
        self.calls.append(kw)
        if len(self.calls) == 1:
            return self.first
        return _B(content=[_B(type="text", text=self.texts.pop(0))], stop_reason="end_turn",
                  usage=_B(input_tokens=500, output_tokens=40, cache_read_input_tokens=0, cache_creation_input_tokens=0))


def _pine_turn(monkeypatch, reply, *texts, message=PASTED):
    answer = {"disposition": "script", "reply": reply, "name": "Hold", "pine": FIXED, "not_built": []}
    first = _B(content=[_B(type="tool_use", id="tu_s", name=sc.TOOL_NAME, input=answer)], stop_reason="tool_use",
               usage=_B(input_tokens=900, output_tokens=400, cache_read_input_tokens=0, cache_creation_input_tokens=0))
    c = _Seq(first, *texts)
    monkeypatch.setattr("api.services.engine._get_anthropic_client", lambda: c, raising=True)
    monkeypatch.setattr("api.services.door_self_verify.verify_pine",
                        lambda *a, **k: _B(findings=[], facts={}, seconds=0.0, ran=False, disclosures=[], advice=[]))
    monkeypatch.setattr("api.services.door_self_verify.line_for", lambda v: "")
    monkeypatch.setattr("api.services.door_self_verify.public_facts", lambda v: None)
    trace = {}
    r = sc.script_turn(message, user_id="u1", chart={"sym": "NVDA", "tf": "D"}, cap_usd=100.0, calls=[], revision=0,
                       contract="uct.authoring.patch/1", trace=trace)
    return c, r, trace


def test_IN_THE_TURN_a_why_ask_on_the_pine_lane_is_answered_by_one_more_reply_call(clean_env, monkeypatch):
    monkeypatch.delenv(facts.WHY_ENV, raising=False)
    c, r, trace = _pine_turn(monkeypatch, NO_REASON, "<reply>" + REASONED + "</reply>")
    assert r["ok"] and r["turn"] == "script" and r["reply"].startswith("The line jumped because"), r
    assert len(c.calls) == 2 and "tools" not in c.calls[1] and c.calls[1]["system"] == sr.WHY_SYSTEM
    assert trace["script"]["reply_why"] == "answered" and r["script"]["pine"].strip() == FIXED.strip()


def test_IN_THE_TURN_CONTROL_a_reasoned_reply_and_an_ask_without_why_make_no_second_call(clean_env, monkeypatch):
    monkeypatch.delenv(facts.WHY_ENV, raising=False)
    c, r, trace = _pine_turn(monkeypatch, REASONED)
    assert r["ok"] and len(c.calls) == 1 and "reply_why" not in trace["script"]
    c, r, trace = _pine_turn(monkeypatch, NO_REASON, message="Make the line update on every bar:\n" + PASTED.split("\n", 1)[1])
    assert r["ok"] and len(c.calls) == 1 and r["reply"].startswith("The average is now worked out"), r


def test_IN_THE_TURN_no_slot_and_the_kill_switch_ship_the_writers_reply(clean_env, monkeypatch):
    monkeypatch.setenv(facts.WHY_ENV, "off")
    c, r, trace = _pine_turn(monkeypatch, NO_REASON)
    assert r["ok"] and len(c.calls) == 1 and r["reply"].startswith("The average is now worked out"), r
    assert "reply_why" not in trace["script"]
    monkeypatch.delenv(facts.WHY_ENV, raising=False)
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: False)
    monkeypatch.setattr(dconv, "schema_repair_fits", lambda *_, **__: False)
    c, r, trace = _pine_turn(monkeypatch, NO_REASON)
    assert r["ok"] and len(c.calls) == 1 and r["reply"].startswith("The average is now worked out"), r
    assert trace["script"]["reply_why"] == "no_room"


# ── 2d. in the turn, on the JavaScript lane: only after the reply check was made ─────────────────────────────────────────
JS_WHY = "Why does it buy so rarely? Backtest buying a down day above the 30-day average and sell under it"
JS_PLAIN = "A cyan mark under a candle is an entry, a down day above the purple average. Want the exits marked too?"
JS_WHY_SAID = ("It buys rarely because a down day that still closes above the average is uncommon. A cyan mark under a "
               "candle is an entry. Want the exits marked too?")


def _reply_calls(monkeypatch, *texts):
    c = _Client()
    c.texts = list(texts)
    c.create = lambda **kw: (c.calls.append(kw), _B(
        content=[_B(type="text", text=c.texts.pop(0))], stop_reason="end_turn",
        usage=_B(input_tokens=500, output_tokens=40, cache_read_input_tokens=0, cache_creation_input_tokens=0)))[1]
    monkeypatch.setattr("api.services.engine._get_anthropic_client", lambda: c, raising=True)
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: True)
    return c


def test_IN_THE_TURN_the_js_lane_asks_once_more_after_its_reply_check(model, monkeypatch):
    monkeypatch.setenv(sr.REPLY_CHECK_ENV, "on")
    c = _reply_calls(monkeypatch, "<reply>" + JS_PLAIN + "</reply>", "<reply>" + JS_WHY_SAID + "</reply>")
    model["answers"] += [_answer(JS_PLAIN)]
    model["verdict"] = _verdict(55)
    trace = {}
    out = _js_turn(trace, JS_WHY)
    assert out["ok"] and out["reply"].startswith("It buys rarely because"), out["reply"]
    assert [k["system"] for k in c.calls] == [sr.check_system(), sr.WHY_SYSTEM]
    assert trace["js"]["reply_why"] == "answered" and "js:reply_why" in dconv.routes_of(trace).split(",")


def test_IN_THE_TURN_CONTROL_the_js_lane_never_asks_where_the_reply_check_was_not_made(model, monkeypatch):
    """The check is off here (the suite's default), then on with no room: no reply call of any kind."""
    c = _reply_calls(monkeypatch)
    model["answers"] += [_answer(JS_PLAIN), _answer(JS_PLAIN)]
    model["verdict"] = _verdict(55)
    trace = {}
    out = _js_turn(trace, JS_WHY)
    assert out["ok"] and c.calls == [] and "reply_why" not in trace["js"] and out["reply"].startswith("A cyan mark")
    monkeypatch.setenv(sr.REPLY_CHECK_ENV, "on")
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: False)
    monkeypatch.setattr(dconv, "schema_repair_fits", lambda *_, **__: False)
    trace = {}
    out = _js_turn(trace, JS_WHY)
    assert out["ok"] and c.calls == [] and trace["js"]["reply_check"] == "no_room" and "reply_why" not in trace["js"]


def test_IN_THE_TURN_the_kill_switch_leaves_the_js_lane_at_its_one_reply_check(model, monkeypatch):
    monkeypatch.setenv(sr.REPLY_CHECK_ENV, "on")
    monkeypatch.setenv(facts.WHY_ENV, "off")
    c = _reply_calls(monkeypatch, "<reply>" + JS_PLAIN + "</reply>")
    model["answers"] += [_answer(JS_PLAIN)]
    model["verdict"] = _verdict(55)
    trace = {}
    out = _js_turn(trace, JS_WHY)
    assert out["ok"] and len(c.calls) == 1 and "reply_why" not in trace["js"] and out["reply"].startswith("A cyan mark")
