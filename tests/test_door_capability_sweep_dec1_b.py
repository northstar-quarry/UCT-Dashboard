"""THE CREATE INDICATOR DOOR, CAPABILITY SWEEP OF 2026-12-01, PART B: what the door ASKED, REFUSED or LOST that it could
have built (journal asks, needless questions, house rules, unbuildable choices, repair-gate losses, stand-ins).

Each finding is held by a rail that fails on the door as it stood and passes now. No paid call and no prod reply is
stored: the sentences below are written here in the shapes the sweep recorded.

  1. S259-S264: a request about the member's OWN trades goes to the formula lane first (it reads MY:OWN_*), never to a
     Pine script that types the trades in; a lane that says the data is "readable only as a formula" hands the turn on.
  2. S010: "triple ema crossover 5 13 34" is three plain EMAs, not the one TEMA its words also spell.
  3. S049: "TTM Squeeze" is built as UCT's checked Squeeze Momentum Indicator, never refused at $0.
     (VCP, bull flag, undercut and rally, wedge pop, the squeeze: tests/test_trader_terms.py)
  4. S150 / S270 / S271: a currency pair's or a futures contract's price is refused by name, and no question offers one.
  5. S029 and ten more: a false "adjustable" sentence is cut by the door, not sent back for a second paid call;
     S143: the `$PARAMETER_VALUE` wrapper is unwrapped.
  6. Cluster 10: ONE stand-in rule per data family, in every lane's instructions, and a built stand-in always says
     "Not included: ...".
"""
from __future__ import annotations

import json

import pytest

from api.services import data_catalogue as cat
from api.services import definition_conversation as dconv
from api.services import named_indicators as ni
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import CLOSE, call, conv, emits, empty_view, env, model, num  # noqa: F401
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


CHART = {"sym": "AAPL", "tf": "D"}
S = lambda n: {"type": "series", "name": n}  # noqa: E731


def notes_of(sent):
    text = sent["messages"][0]["content"]
    start = text.index("<uct_language_notes>") + len("<uct_language_notes>")
    return json.loads(text[start:text.index("</uct_language_notes>")])


def lane(monkeypatch, order, *, script=None, js=None, js_open=True):
    """The script lanes as stubs that record their turn (no model)."""
    monkeypatch.setattr(sc, "lane_open", lambda accepts, admin: True)
    monkeypatch.setattr(sjs, "accepts_js", lambda accepts: js_open)
    monkeypatch.setattr(sc, "script_turn", lambda *a, **k: order.append("pine") or dict(
        script or {"ok": True, "turn": "script", "disposition": "answer", "reply": "A script."}))
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: order.append("js") or dict(
        js or {"ok": False, "gate": "js:unsupported", "reason": "no"}))


def route(message, formula):
    return dconv._with_script_lane(formula, message, user_id="u1", view=empty_view(0), authoring=None, snippets=None,
                                   chart=CHART, cap_usd=1.0, calls=[], trace={}, admin=True, accepts=["script", "js"],
                                   script_refusal=None, cancelled=None)


# ═══ 1. the member's own journal (S259-S264) ═══════════════════════════════════════════════════════════════════════

JOURNAL_ASKS = ["plot my journal entries and exits on the chart", "show my average R on this ticker",
                "mark the days I bought AAPL", "my stop levels from my trades", "win rate of my trades in this stock",
                "draw my avg cost basis line", "sym('MY:OWN_AVG_R', close) as a line"]
NOT_JOURNAL = ["TLT on my chart", "make my chart dark", "add my favourite RSI", "draw a label on the high",
               "show me RSI", "relative strength against my benchmark SPY"]


@pytest.mark.parametrize("message", JOURNAL_ASKS)
def test_a_request_about_my_own_trades_is_read_as_one(message):
    assert dconv.own_data_ask(message)


@pytest.mark.parametrize("message", NOT_JOURNAL)
def test_CONTROL_my_chart_is_not_my_journal(message):
    assert not dconv.own_data_ask(message)


@pytest.mark.parametrize("message", ["draw my avg cost basis line", "mark the days I bought AAPL",
                                     "plot my journal entries and exits on the chart"])
def test_THE_FINDING_a_journal_ask_with_a_script_word_goes_to_the_FORMULA_lane_first(monkeypatch, message):
    """S264 "draw my avg cost basis line" went straight to Pine ("draw"), which wrote a type-in-your-cost script."""
    order = []
    lane(monkeypatch, order)

    def formula():
        order.append("formula")
        return {"ok": True, "turn": "patch", "disposition": "change", "reply": "Built from MY:OWN_ENTRIES."}
    got = route(message, formula)
    assert order == ["formula"] and got["turn"] == "patch"


def test_a_journal_ask_the_formula_lane_declines_tries_javascript_and_NEVER_pine(monkeypatch):
    order = []
    lane(monkeypatch, order, js={"ok": False, "gate": "js:unsupported", "reason": "no"})
    declined = {"ok": True, "turn": "noop", "disposition": "unsupported",
                "reply": "Your journal does not serve stop prices as a series; it reads entries, exits and average R."}

    def formula():
        order.append("formula")
        return dict(declined)
    got = route("my stop levels from my trades", formula)
    assert order == ["formula", "js"] and got == declined                 # its own decline, by name
    # and a JavaScript answer that only says "a formula reads it" is not taken either
    order.clear()
    lane(monkeypatch, order, js={"ok": True, "turn": "js", "reply": "Your journal can only be read by a formula."})
    assert route("my stop levels from my trades", formula) == declined and "pine" not in order
    # and a browser that runs no JavaScript: the formula lane's decline is the answer, no other lane is asked
    order.clear()
    lane(monkeypatch, order, js_open=False)
    assert route("my stop levels from my trades", formula) == declined and order == ["formula"]


THE_LANES_SAID = [
    "Your journal series (MY:OWN_ENTRIES / MY:OWN_EXITS) can only be read by a formula, never from inside a script here.",
    "Your average R comes from your own trade journal, and it is available only as a formula, never inside an indicator.",
    "Your trade journal can't be read inside a script here, so this marks buy dates you type in yourself.",
    "A script here cannot read your trade journal, so nothing can count your real trades.",
]


@pytest.mark.parametrize("said", THE_LANES_SAID)
def test_a_lane_that_says_formula_only_is_read_as_saying_it(said):
    assert dconv.says_formula_only({"reply": said}) and dconv.says_formula_only({"reason": said})


def test_CONTROL_an_ordinary_reply_does_not_say_formula_only():
    for said in ("Built a 20-bar EMA.", "This script draws labels; a formula cannot draw a label.",
                 "The formula reads the close."):
        assert not dconv.says_formula_only({"reply": said})


def test_THE_FINDING_a_script_that_says_only_a_formula_reads_it_HANDS_the_turn_to_the_formula_lane(monkeypatch):
    order = []
    lane(monkeypatch, order, script={"ok": True, "turn": "script", "disposition": "answer",
                                     "reply": "That series can only be read by a formula, never from inside a script."})

    def formula():
        order.append("formula")
        return {"ok": True, "turn": "patch", "disposition": "change", "reply": "Built."}
    got = route("draw a label on the FRED high yield spread", formula)
    assert order == ["pine", "formula"] and got["turn"] == "patch"
    # CONTROL: a script that says nothing of the kind stands, and the formula lane is never asked
    order.clear()
    lane(monkeypatch, order)
    assert route("draw a label on the high", formula)["turn"] == "script" and order == ["pine"]


def test_THE_ROOT_CAUSE_a_journal_read_is_no_unasked_ticker():
    """The formula lane BUILT the journal reads and the substitution backstop refused each as reading a symbol the member
    never named (`MY:OWN_ENTRIES`), which is why the turn went on to the script lanes."""
    reads = lambda t: {"type": "sym", "value": t, "args": [S("close")]}  # noqa: E731
    built = {"disposition": "change", "ops": [{"op": "create", "name": "Mine", "outputs": [
        {"key": "a", "tree": reads("MY:OWN_ENTRIES")}, {"key": "b", "tree": reads("MY:OWN_AVG_R_VCP")}]}]}
    assert dconv.envelope_tickers(built) == [] and dconv.unasked_tickers(built, "mark the days I bought", empty_view(0)) == []
    # CONTROL: another symbol the member did not name is still one
    other = {"disposition": "change", "ops": [{"op": "create", "name": "x", "outputs": [{"key": "a", "tree": reads("QQQ")}]}]}
    assert dconv.unasked_tickers(other, "mark the days I bought", empty_view(0)) == ["QQQ"]


def test_the_formula_turn_is_told_the_journal_IS_readable_and_what_it_does_not_serve(conv, clean_env, model):
    tree = {"type": "op", "name": ">", "args": [{"type": "sym", "value": "MY:OWN_ENTRIES", "args": [S("close")]}, num(0)]}
    client = model([emits(env(0, [{"op": "create", "name": "My buys", "outputs": [{"tree": tree}]}], reply="Marks buys."))])
    r = conv.converse("mark the days I bought AAPL", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and r["turn"] == "patch" and len(client.calls) == 1, r
    rule = notes_of(client.calls[0])["own_data_request"]
    assert rule == dconv.OWN_DATA_REQUEST_RULE and "MY:OWN_ENTRIES" in rule and "win rate" in rule
    # CONTROL: an ordinary request carries no such note
    client = model([emits(env(0, [{"op": "create", "name": "EMA", "outputs": [{"tree": call("ema", S("close"), num(20))}]}],
                              reply="Built."))])
    conv.converse("add a 20 ema", user_id="u1", view=empty_view(0), chart=CHART)
    assert "own_data_request" not in notes_of(client.calls[0])


# ═══ 2. a crossover of three lengths is three averages (S010) ═══════════════════════════════════════════════════════

def test_THE_FINDING_triple_ema_crossover_5_13_34_is_three_emas_not_tema(conv):
    got = conv.understand_turn("triple ema crossover system 5 13 34 with buy when all stacked", CHART)
    assert got["refusal"] is None and got["named"] == []
    assert got["lengths_read"] == [{"wrote": "triple ema", "entry": "triple_exponential_moving_average"}]
    assert got["notes"]["lengths_not_a_name"][0]["rule"] == dconv.LENGTHS_NOT_A_NAME_RULE


@pytest.mark.parametrize("message", ["add a triple ema 20", "triple ema 9", "tema crossover 5 13 34",
                                     "triple ema crossover", "a triple ema stack of 21"])
def test_CONTROL_the_name_still_means_tema_without_a_crossover_of_three_lengths(conv, message):
    got = conv.understand_turn(message, CHART)
    assert [e["id"] for e in got["named"]] == ["triple_exponential_moving_average"], message


def test_the_three_emas_build_in_one_call_and_the_read_back_offers_tema(conv, clean_env, model):
    stack = {"type": "op", "name": "&&", "args": [
        {"type": "op", "name": ">", "args": [call("ema", S("close"), num(5)), call("ema", S("close"), num(13))]},
        {"type": "op", "name": ">", "args": [call("ema", S("close"), num(13)), call("ema", S("close"), num(34))]}]}
    client = model([emits(env(0, [{"op": "create", "name": "EMA stack 5/13/34", "outputs": [
        {"key": "e5", "tree": call("ema", S("close"), num(5))}, {"key": "stacked", "tree": stack}]}],
        reply="Three EMAs with a stacked buy signal."))])
    r = conv.converse("triple ema crossover system 5 13 34 with buy when all stacked", user_id="u1",
                      view=empty_view(0), chart=CHART, accepts=["note.by"])
    assert r["ok"] is True and r["turn"] == "patch" and len(client.calls) == 1, r
    said = [a["text"] for a in r["envelope"]["assumptions"] if a.get("by") == "uct"]
    assert any("separate exponential averages" in a and "Triple Exponential Moving Average" in a for a in said), said


# ═══ 3. TTM Squeeze is built as the checked Squeeze Momentum Indicator (S049) ═══════════════════════════════════════

def test_THE_FINDING_ttm_squeeze_reads_as_the_checked_squeeze_momentum_not_a_0_refusal(conv):
    held = ni.entry("ttm_squeeze")
    assert ni.checked_as(held)["id"] == "squeeze_momentum" and ni.passes(ni.checked_as(held))
    got = conv.understand_turn("ttm squeeze dots", CHART)
    assert got["refusal"] is None and [e["id"] for e in got["named"]] == ["squeeze_momentum"]
    assert got["read_as"] == [{"wrote": "ttm squeeze", "held": "ttm_squeeze", "entry": "squeeze_momentum"}]


def test_CONTROL_without_the_pointer_the_name_is_held_as_before(conv, monkeypatch):
    monkeypatch.delitem(ni.entry("ttm_squeeze"), "checked_as")
    got = conv.understand_turn("ttm squeeze dots", CHART)
    assert got["refusal"]["gate"] == dconv.NAMED_UNCHECKED_GATE


def test_CONTROL_a_question_about_ttm_squeeze_is_still_discussed(conv):
    got = conv.understand_turn("What is the TTM Squeeze?", CHART)
    assert got.get("read_as") is None


def test_the_read_back_says_what_ttm_squeeze_was_built_as():
    notes = dconv.read_as_notes({"disposition": "change"},
                                [{"wrote": "ttm squeeze", "held": "ttm_squeeze", "entry": "squeeze_momentum"}])
    assert len(notes) == 1 and "Squeeze Momentum Indicator" in notes[0]["text"] and "(20, 1.5)" in notes[0]["text"]
    assert len(notes[0]["text"]) <= ni.SENTENCE_MAX


# ═══ 4. a market UCT serves no bars for (S150 / S270 / S271) ════════════════════════════════════════════════════════

@pytest.mark.parametrize("message", ["EURUSD on the chart", "ES futures overlay", "plot EUR/USD", "NQ1! as a line",
                                     "overlay crude oil futures"])
def test_THE_FINDING_a_forex_or_futures_price_is_refused_by_name_with_no_call(conv, clean_env, model, message):
    client = model([])
    r = conv.converse(message, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is False and r["gate"] == dconv.UNHELD_MARKET_GATE and client.calls == []
    assert r["reason"].startswith("UCT does not serve price bars for") and "Commitments of Traders" in r["reason"]


@pytest.mark.parametrize("message", ["TLT on my chart", "COT positioning for ES futures", "VIX overlay", "GLD vs SPY",
                                     "what is EURUSD?", "usd strength"])
def test_CONTROL_what_UCT_reads_or_a_question_is_not_refused(message):
    assert dconv.unheld_market_turn(message) is None


def test_a_question_whose_choices_offer_an_unheld_market_loses_those_choices(conv, clean_env, model):
    asked = env(0, questions=[{"id": "es", "text": "What should it draw?", "choices": [
        "ES futures price plotted over the chart", "COT positioning for ES (commercials, large specs)",
        "The S&P 500 ETF SPY as a line"]}], reply="Which?")
    client = model([emits(asked)])
    r = conv.converse("an overlay for the market", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and r["turn"] == "question" and len(client.calls) == 1
    assert r["envelope"]["questions"][0]["choices"] == ["COT positioning for ES (commercials, large specs)",
                                                         "The S&P 500 ETF SPY as a line"]


def test_THE_FINDING_a_question_with_NO_buildable_choice_is_a_refusal_by_name(conv, clean_env, model):
    asked = env(0, questions=[{"id": "fx", "text": "What should I draw for it?", "choices": [
        "EURUSD's closing price as a line", "EURUSD's percent change over a length you pick"]}], reply="Which?")
    client = model([emits(asked)])
    r = conv.converse("the euro on my chart", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is False and r["gate"] == dconv.UNHELD_MARKET_GATE and len(client.calls) == 1
    assert "EURUSD (a currency pair)" in r["reason"]


# ═══ 5. the repair gate's losses (S029, S143 and ten more) ══════════════════════════════════════════════════════════

def _built(reply, tree):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "reply": reply,
            "ops": [{"op": "create", "name": "X", "placement": "pane", "outputs": [{"key": "x", "tree": tree}]}]}


NR7 = {"type": "op", "name": "<", "args": [{"type": "op", "name": "-", "args": [S("high"), S("low")]},
                                         call("lowest", {"type": "op", "name": "-", "args": [S("high"), S("low")]}, num(6))]}


def test_THE_FINDING_a_false_adjustable_sentence_is_cut_by_the_door_not_repaired():
    e = _built("Built NR7: it marks a bar narrower than each of the 6 before it. The 7-bar window is adjustable in "
               "the settings.", NR7)
    with pytest.raises(dconv._Refused):
        dconv.check_adjustable_claims(e, empty_view(0))                    # the claim is false: 6 is the setting
    mended, n = dconv.mend_adjustable_claims(e, empty_view(0))
    assert n == 1 and mended["reply"] == "Built NR7: it marks a bar narrower than each of the 6 before it."
    dconv.check_adjustable_claims(mended, empty_view(0))                    # nothing false is left
    assert mended["ops"] == e["ops"]                                       # the patch itself is untouched


def test_CONTROL_a_reply_that_is_only_the_false_claim_is_still_sent_back():
    e = _built("The 7-bar window is adjustable in the settings.", NR7)
    assert dconv.mend_adjustable_claims(e, empty_view(0)) == (e, 0)


@pytest.mark.parametrize("reply", [
    # S029: the lengths are settings; the 25 and 75 are lines it OFFERS
    "Built the Schaff Trend Cycle. The lengths are adjustable in the settings, tell me if you want different ones, or "
    "I can add the usual 25 and 75 reference lines.",
    # S048: an alternative multiple the member may ask for
    "Both the length and the multiple are adjustable in the settings, just say the word if you want 1.5x.",
    # S078: a thousands group
    "The 6-bar length and the 10,000 volume divisor are adjustable in the settings.",
    # S094: a calendar span beside a bar count
    "I used 6 bars for 3 months (adjustable in the settings).",
])
def test_an_offer_a_thousands_group_and_a_calendar_span_are_not_claims(reply):
    tree = {"type": "op", "name": "/", "args": [call("sma", S("close"), num(6)), num(10000)]}
    assert dconv._unshown_adjustable_claims(_built(reply, tree), empty_view(0)) == []


def test_the_mend_saves_the_second_call_end_to_end(conv, clean_env, model):
    client = model([emits(_built("Marks a narrow bar. The 7-bar window is adjustable in the settings.", NR7))])
    r = conv.converse("mark nr7 bars", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and r["turn"] == "patch" and len(client.calls) == 1, r
    assert "adjustable" not in r["reply"] and dconv.MEND_ADJUSTABLE_CLAIM in (r["usage"].get("mended") or "")


def test_the_parameter_value_wrapper_is_unwrapped_like_args():
    inner = {"contract": "uct.authoring.patch/1", "baseRevision": 0, "ops": [], "disposition": "answer", "reply": "x"}
    assert dconv._unwrap_input({"$PARAMETER_VALUE": inner}) == (inner, "$PARAMETER_VALUE")
    assert dconv._unwrap_input({"$PARAMETER_VALUE": inner, "reply": "y"})[1] is None   # beside another key: untouched


# ═══ 6. one stand-in rule per data family (S265 / S266 / S273 / S274) ═══════════════════════════════════════════════

def test_the_rule_is_in_every_lanes_instructions():
    assert cat.STAND_IN_RULE in dconv.system_prompt()
    assert cat.STAND_IN_RULE in sc.system_blocks()[0]["text"]
    assert cat.STAND_IN_RULE in sjs.system_blocks()[0]["text"]
    assert "Not included:" in cat.STAND_IN_RULE and "Never present a stand-in as the real data" in cat.STAND_IN_RULE


@pytest.mark.parametrize("message, family", [
    ("footprint chart bid ask volume per price", "order_flow"),     # S265 (refused) ...
    ("cumulative delta from tick data", "order_flow"),              # S266 (a stand-in): ONE family, ONE rule now
    ("predict tomorrows close", "future"),                          # S273
    ("show where the stock will be in 2 weeks", "future"),          # S274
    ("a level 2 order book heatmap", "order_book"),
])
def test_each_impossible_ask_names_its_one_family(message, family):
    assert [f["id"] for f in cat.impossible_asked(message)] == [family]


@pytest.mark.parametrize("message", ["consensus estimate for next quarter", "rsi divergence", "the option's delta",
                                     "earnings forecast beat"])
def test_CONTROL_what_UCT_holds_is_no_impossible_family(message):
    assert cat.impossible_asked(message) == []


def test_THE_RAIL_a_built_stand_in_always_says_what_it_is_not():
    built = {"ok": True, "turn": "js", "disposition": "answer", "reply": "A bar-based delta estimate.",
             "envelope": {"reply": "A bar-based delta estimate."}}
    got = dconv.with_stand_in_said(built, "cumulative delta from tick data")
    assert got["reply"].startswith("A bar-based delta estimate. Not included: real bid and ask")
    assert got["envelope"]["reply"] == got["reply"]
    # the lane's own line stands; a refusal, a question and an ordinary request are untouched
    own = {**built, "reply": "An estimate. Not included: tick data."}
    assert dconv.with_stand_in_said(own, "cumulative delta from tick data")["reply"] == own["reply"]
    refused = {"ok": False, "gate": "script:unsupported", "reason": "No tick data."}
    assert dconv.with_stand_in_said(refused, "cumulative delta from tick data") == refused
    assert dconv.with_stand_in_said(built, "add a 20 ema")["reply"] == built["reply"]


def test_the_formula_turn_is_told_the_family_and_its_one_stand_in(conv, clean_env, model):
    client = model([emits(env(0, [], disposition="unsupported", reply="UCT holds no tick data."))])
    conv.converse("cumulative delta from tick data", user_id="u1", view=empty_view(0), chart=CHART)
    got = notes_of(client.calls[0])["impossible_data"]
    assert [g["family"] for g in got] == ["order_flow"] and "close-location" in got[0]["stand_in"]
