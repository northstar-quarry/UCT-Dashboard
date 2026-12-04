"""TWO DETERMINISTIC ROUTING CLASSES OF THE CREATE INDICATOR DOOR (2026-12-03, sealed variety runs, three runs each).

CLASS A -- A REUSABLE INDICATOR JUDGED BY THE CHART IT IS OPENED ON. The formula lane is never told the chart's symbol
(its instructions carry `CHART_SYMBOL_RULE`). The two script lanes are ("The member's chart shows SPY"), and only the
JavaScript lane's contract said a program is for every chart: the Pine lane read the symbol with no rule, and the door
hands the member the Pine lane's own decline (`said_why`). Held here:
  * every lane that is told the chart's symbol is told, in the same sentence, what it is for (`chart_symbol_line`);
  * a script lane's decline whose reason names THE CHART'S OWN SYMBOL is asked again with the symbol left out, and a
    build ships with the door's sentence about what the symbol may lack (`built_for_every_chart`);
  * CONTROLS: a request about this symbol alone, and a decline about the request's own logic, are left as they were.

CLASS B -- A COMPOUND ASK SENT TO A BUILT-IN THAT LACKS THE PARTS. #3798 read part words from a closed list. Held here:
  * the turn's own understanding (the planner's terms: a function, a moving average, ANOTHER named indicator) is read
    against what the built-in draws, so a compound ask in other words is the member's own build (`terms_beyond_built_in`);
  * the one-tap offer of a lifted house term's built-in (Mansfield RS) is for a request it covers whole;
  * CONTROLS: every built-in's bare name, its aliases, a verb and a placement keep the offer.

No paid calls: every model call is a scripted stub. Test texts are paraphrased.
"""
from __future__ import annotations

import json

import pytest

from api.services import definition_conversation as dc
from api.services import named_indicators as ni
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    _B, conv, emits, empty_view, env, model,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_ai_edit_script_indicators import RANGE_JS, ZIGZAG, lane  # noqa: F401 -- `lane` is a fixture by name

SPY = {"sym": "SPY", "tf": "D"}
DAILY = {"sym": "CRWD", "tf": "D"}
ACCEPTS_PINE = ["note.by", "offer", "script"]
ACCEPTS_JS = ["note.by", "offer", "script", "js"]
OFFERS = ["note.by", "offer"]
FORMULA_DECLINES = env(0, [], disposition="unsupported", reply="A formula here cannot hold that.")
FUND_DECLINE = "SPY is an exchange traded fund and reports no earnings, so this cannot be built on this chart."
LOGIC_DECLINE = "Order book depth is not something any UCT script can read."
ASK = "a line of quarterly eps growth, year over year, in its own pane"


def js_writes(source=RANGE_JS, reply="Draws the bar's range as a percent of its close.", name="EPS growth"):
    answer = {"disposition": "script", "name": name, "source": source, "reply": reply, "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def js_declines(reply):
    answer = {"disposition": "unsupported", "reply": reply, "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=100))


def pine_writes(pine=ZIGZAG, reply="Draws a 5% zigzag.", name="ZigZag 5%"):
    answer = {"disposition": "script", "reply": reply, "name": name, "pine": pine}
    return _B(content=[_B(type="tool_use", id="tu_s", name=sc.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def pine_declines(reply):
    answer = {"disposition": "unsupported", "reply": reply}
    return _B(content=[_B(type="tool_use", id="tu_s", name=sc.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=100))


def lane_calls(client, tool):
    return [c for c in client.calls if c["tools"][0]["name"] == tool]


def first_text(call):
    return json.dumps(call["messages"][0]["content"])


# ══ CLASS A ═════════════════════════════════════════════════════════════════════════════════════════════════════════

def test_THE_FINDING_every_lane_told_the_charts_symbol_is_told_what_it_is_for():
    for text in (sc._request_text(ASK, SPY), sjs._request_text(ASK, SPY)):
        assert "The member's chart shows SPY on the D timeframe." in text
        assert dc.CHART_SYMBOL_LINE in text                                   # the rule rides WITH the symbol
    assert "never decline it because of this symbol" in dc.CHART_SYMBOL_LINE


def test_CONTROL_a_chart_with_no_symbol_is_told_nothing_about_one():
    assert dc.chart_symbol_line({"tf": "D"}) == "" and dc.chart_symbol_line(None) == ""
    for text in (sc._request_text(ASK, {"tf": "D"}), sjs._request_text(ASK, {"tf": "D"})):
        assert "chart shows" not in text and dc.CHART_SYMBOL_LINE not in text


@pytest.mark.parametrize("reason, chart", [
    (FUND_DECLINE, SPY),
    ("BTCUSD is a coin and files no financial statements.", {"sym": "CRYPTO:BTCUSD", "tf": "D"}),
    ("SPX is an index: no company filings stand behind it.", {"sym": "^SPX", "tf": "W"}),
    ("This symbol has no short interest report.", SPY),
])
def test_a_decline_about_the_charts_own_symbol_is_read_as_one(reason, chart):
    declined = {"ok": False, "gate": sjs.DECLINED_GATE, "reason": reason}
    assert dc.declined_for_the_chart(declined, ASK, chart) == dc._chart_ticker(chart)


@pytest.mark.parametrize("result, words", [
    ({"ok": False, "gate": sjs.DECLINED_GATE, "reason": LOGIC_DECLINE}, ASK),             # about the logic
    ({"ok": False, "gate": sc.DECLINED_GATE, "reason": FUND_DECLINE}, "SPY's own eps growth line"),   # this symbol
    ({"ok": False, "gate": sc.DECLINED_GATE, "reason": FUND_DECLINE}, "eps growth, for this chart only"),
    ({"ok": False, "gate": "script:rounds", "reason": FUND_DECLINE}, ASK),               # not a decline
    ({"ok": True, "reply": FUND_DECLINE}, ASK),                                           # a build
])
def test_CONTROL_what_is_never_read_as_a_decline_about_the_charts_symbol(result, words):
    assert dc.declined_for_the_chart(result, words, SPY) is None


def test_THE_RAIL_a_js_decline_for_the_charts_symbol_is_asked_again_without_it_and_built(conv, clean_env, model, lane):
    client = model([emits(FORMULA_DECLINES), js_declines(FUND_DECLINE), js_writes()])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=SPY, admin=True, accepts=ACCEPTS_JS)
    js = lane_calls(client, sjs.TOOL_NAME)
    assert len(js) == 2 and r["ok"] is True and r["turn"] == "js", (r.get("gate"), r.get("reason"))
    assert "chart shows SPY" in first_text(js[0]) and "chart shows" not in first_text(js[1])
    assert r["reply"].endswith(dc.CHART_SYMBOL_BUILT.format(sym="SPY")), r["reply"]
    assert dc.CHART_SYMBOL_RETRY in str((r.get("usage") or {}).get("mended") or "")


def test_THE_RAIL_a_pine_decline_for_the_charts_symbol_is_asked_again_without_it_and_built(conv, clean_env, model, lane):
    client = model([emits(FORMULA_DECLINES), pine_declines(FUND_DECLINE), pine_writes()])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=SPY, admin=True, accepts=ACCEPTS_PINE)
    pine = lane_calls(client, sc.TOOL_NAME)
    assert len(pine) == 2 and r["ok"] is True and r["turn"] == "script", (r.get("gate"), r.get("reason"))
    assert "chart shows SPY" in first_text(pine[0]) and "chart shows" not in first_text(pine[1])
    assert dc.CHART_SYMBOL_BUILT.format(sym="SPY") in r["reply"]


def test_CONTROL_a_decline_about_the_logic_is_asked_once(conv, clean_env, model, lane):
    client = model([emits(FORMULA_DECLINES), pine_declines(LOGIC_DECLINE)])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=SPY, admin=True, accepts=ACCEPTS_PINE)
    assert len(lane_calls(client, sc.TOOL_NAME)) == 1 and r["ok"] is False
    assert LOGIC_DECLINE in json.dumps(r) and dc.CHART_SYMBOL_BUILT.format(sym="SPY") not in json.dumps(r)


def test_CONTROL_a_request_about_this_symbol_alone_is_judged_on_it(conv, clean_env, model, lane):
    client = model([emits(FORMULA_DECLINES), pine_declines(FUND_DECLINE)])
    r = conv.converse("SPY's own quarterly eps growth line", user_id="u1", view=empty_view(0), chart=SPY, admin=True,
                      accepts=ACCEPTS_PINE)
    assert len(lane_calls(client, sc.TOOL_NAME)) == 1 and r["ok"] is False and FUND_DECLINE in json.dumps(r)


def test_a_second_decline_with_no_symbol_to_blame_is_the_one_said(conv, clean_env, model, lane):
    client = model([emits(FORMULA_DECLINES), pine_declines(FUND_DECLINE), pine_declines(LOGIC_DECLINE)])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=SPY, admin=True, accepts=ACCEPTS_PINE)
    said = json.dumps(r)
    assert len(lane_calls(client, sc.TOOL_NAME)) == 2 and r["ok"] is False
    assert LOGIC_DECLINE in said and FUND_DECLINE not in said


# ══ CLASS B ═════════════════════════════════════════════════════════════════════════════════════════════════════════

#: compound asks in words the closed part list never held: a second study, a computation of the built-in's value
COMPOUND_IN_OTHER_WORDS = [
    "ATR bands and the MACD",
    "52 week high low plus the rsi",
    "dollar volume and its rate of change",
    "RS phases and mark each phase change",
    "add the dollar volume and the obv",
    "atr bands with the rsi",
]


@pytest.mark.parametrize("words", COMPOUND_IN_OTHER_WORDS)
def test_THE_FINDING_a_compound_ask_the_part_words_missed_is_the_members_own_build(words):
    u = dc.understand_turn(words, DAILY)
    entry = ni.entry(u["held"][0])
    # (the class: #3798's word readers alone kept the bare built-in for every one of these)
    assert not dc.customises_beyond_built_in(words, entry) and not dc.asks_more_than_built_in(words, entry)
    assert u.get("built_in") is None and u.get("customised_built_in") == entry["id"], u


def test_the_term_reader_reads_only_computations_and_other_indicators_against_the_built_ins_own_words():
    atr, rs = ni.entry("builtin_atr_bands"), ni.entry("builtin_uct_relative_strength")
    term = lambda section, name, wrote: {"section": section, "name": name, "matched_as": wrote}   # noqa: E731
    assert dc.terms_beyond_built_in([term("functions", "macd", "macd")], atr)
    assert dc.terms_beyond_built_in([term(ni.SECTION, "on_balance_volume", "obv")], atr)        # a second study
    assert not dc.terms_beyond_built_in([term(ni.SECTION, "builtin_atr_bands", "atr bands")], atr)   # itself
    assert not dc.terms_beyond_built_in([term("functions", "atr", "ATR")], atr)                 # its own name's word
    assert not dc.terms_beyond_built_in([term("generic_phrases", "moving_average", "moving average")], rs)  # its own MA
    assert not dc.terms_beyond_built_in([term("series", "close", "close"), term("scalars", "price", "price"),
                                         term("clock", "year", "year")], atr)               # settings and placements


MANSFIELD_COMPOUND = [
    "Mansfield relative strength with a signal line",
    "mansfield relative strength and alert me when it crosses zero",
    "mansfield relative strength plus a 10 week ema of it",
    "mansfield relative strength, green above zero and red below",
    # (only the turn's own understanding reads these: no part word is in them)
    "mansfield relative strength and the macd",
    "mansfield relative strength and its rate of change",
]


@pytest.mark.parametrize("words", MANSFIELD_COMPOUND)
def test_THE_FINDING_a_house_terms_built_in_is_offered_only_for_the_whole_request(words):
    u = dc.understand_turn(words, DAILY)
    assert u["refusal"] is None and u.get("house_built_in") is None, u
    assert not dc.door_answers_by_name(words, DAILY, frozenset({"rsMansfield"}))


@pytest.mark.parametrize("words", ["Add the Mansfield Relative Strength", "plot mansfield relative strength in a pane below"])
def test_CONTROL_the_house_terms_bare_name_and_a_placement_keep_the_offer(words):
    assert dc.understand_turn(words, DAILY).get("house_built_in") is not None
    assert dc.door_answers_by_name(words, DAILY, frozenset({"rsMansfield"}))


def test_at_the_door_a_compound_mansfield_ask_reaches_the_model_and_the_bare_name_is_offered(conv, clean_env, model):
    client = model([emits(FORMULA_DECLINES)])
    r = conv.converse(MANSFIELD_COMPOUND[0], user_id="u1", view=empty_view(0), chart=DAILY, accepts=OFFERS,
                      addable=["rsMansfield"])
    assert len(client.calls) == 1 and "offer" not in r, r
    client = model([])
    r = conv.converse("Add the Mansfield Relative Strength", user_id="u1", view=empty_view(0), chart=DAILY,
                      accepts=OFFERS, addable=["rsMansfield"])
    assert not client.calls and r["ok"] is True and r["offer"]["indicator"] == "rsMansfield"


def test_CONTROL_every_built_ins_bare_name_aliases_verbs_and_a_placement_keep_the_built_in():
    kept_wrong = []
    for e in ni.built_ins():
        for name in [e["name"], *(e.get("aliases") or [])]:
            for words in (name, f"add the {name}", f"show {name}", f"{name} in a lower pane"):
                u = dc.understand_turn(words, DAILY)
                if u.get("customised_built_in") or (u.get("refusal") is not None and u.get("built_in") is None):
                    kept_wrong.append(words)
    assert not kept_wrong, kept_wrong
