"""TWO DETERMINISTIC ROUTING CLASSES OF THE CREATE INDICATOR DOOR (2026-12-03, sealed variety runs, three runs each).

CLASS A -- A REUSABLE INDICATOR JUDGED BY THE CHART IT IS OPENED ON. The formula lane is never told the chart's symbol
(its instructions carry `CHART_SYMBOL_RULE`). The two script lanes are ("The member's chart shows SPY"), and only the
JavaScript lane's contract said a program is for every chart: the Pine lane read the symbol with no rule, and the door
hands the member the Pine lane's own decline (`said_why`). Held here:
  * every lane that is told the chart's symbol is told, in the same sentence, that the indicator is reused on any chart
    and is built anyway where this symbol lacks the data, and that a request about THIS symbol's own missing data is
    declined (`chart_symbol_line`);
  * the door adds no call of its own: a lane's answer is the answer (review of #3841: a retry keyed on the decline's
    words fired both ways and could run past the turn's ceiling, so there is none).

CLASS B -- A COMPOUND ASK SENT TO A BUILT-IN THAT LACKS THE PARTS. #3798 read part words from a closed list. Held here:
  * the planner's terms are compared BY TERM ID with what the built-in computes (`built_in_own_terms`: the terms its
    own words name, its native formula's, every moving-average kind where it averages), so a second study or a
    computation it lacks is the member's own build, and a member's words for the built-in's own maths never are;
  * the one-tap offer of a lifted house term's built-in (Mansfield RS) is for a request it covers whole;
  * CONTROLS: every built-in's bare name and aliases, with a verb, a placement, a timeframe, its numbers or the average
    it uses, keep the built-in.

No paid calls: every model call is a scripted stub. Test texts are paraphrased.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from api.services import definition_conversation as dc
from api.services import named_indicators as ni
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    _B, conv, emits, empty_view, env, model,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_ai_edit_script_indicators import RANGE_JS, lane  # noqa: F401 -- `lane` is a fixture by name

ROOT = Path(__file__).resolve().parents[1]
SPY = {"sym": "SPY", "tf": "D"}
DAILY = {"sym": "CRWD", "tf": "D"}
ACCEPTS_PINE = ["note.by", "offer", "script"]
ACCEPTS_JS = ["note.by", "offer", "script", "js"]
OFFERS = ["note.by", "offer"]
FORMULA_DECLINES = env(0, [], disposition="unsupported", reply="A formula here cannot hold that.")
FUND_DECLINE = "SPY is an exchange traded fund and reports no earnings, so its earnings cannot be plotted."
ASK = "a line of quarterly eps growth, year over year, in its own pane"


def js_writes(source=RANGE_JS, reply="Draws the bar's range as a percent of its close.", name="EPS growth"):
    answer = {"disposition": "script", "name": name, "source": source, "reply": reply, "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def pine_declines(reply):
    answer = {"disposition": "unsupported", "reply": reply}
    return _B(content=[_B(type="tool_use", id="tu_s", name=sc.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=100))


def lane_calls(client, tool):
    return [c for c in client.calls if c["tools"][0]["name"] == tool]


def first_text(call):
    """The first message's text, whole (a string, or the text of its blocks)."""
    content = call["messages"][0]["content"]
    if isinstance(content, str):
        return content
    return " ".join(b.get("text", "") for b in content if isinstance(b, dict))


# ══ CLASS A ═════════════════════════════════════════════════════════════════════════════════════════════════════════

def test_THE_FINDING_every_lane_told_the_charts_symbol_is_told_what_it_is_for():
    for text in (sc._request_text(ASK, SPY), sjs._request_text(ASK, SPY)):
        assert "The member's chart shows SPY on the D timeframe." in text
        assert dc.CHART_SYMBOL_LINE in text                                   # the rule rides WITH the symbol


def test_the_rule_builds_where_the_symbol_lacks_data_and_declines_this_symbols_own_missing_data():
    line = dc.CHART_SYMBOL_LINE
    assert "saved and reused on any chart" in line and "build it anyway and say in `reply` what this symbol lacks" in line
    assert "Only when the member asks about THIS symbol's own data and it does not exist" in line and "decline" in line


def test_CONTROL_a_chart_with_no_symbol_is_told_nothing_about_one():
    assert dc.chart_symbol_line({"tf": "D"}) == "" and dc.chart_symbol_line(None) == ""
    for text in (sc._request_text(ASK, {"tf": "D"}), sjs._request_text(ASK, {"tf": "D"})):
        assert "chart shows" not in text and dc.CHART_SYMBOL_LINE not in text


def test_THE_RAIL_the_javascript_lane_builds_in_one_call_told_the_rule(conv, clean_env, model, lane):
    client = model([emits(FORMULA_DECLINES), js_writes()])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=SPY, admin=True, accepts=ACCEPTS_JS)
    js = lane_calls(client, sjs.TOOL_NAME)
    assert len(js) == 1 and r["ok"] is True and r["turn"] == "js", (r.get("gate"), r.get("reason"))
    assert dc.CHART_SYMBOL_LINE in first_text(js[0])


def test_THE_RAIL_a_pine_decline_is_the_answer_with_no_extra_call(conv, clean_env, model, lane):
    client = model([emits(FORMULA_DECLINES), pine_declines(FUND_DECLINE)])
    r = conv.converse("plot the quarterly earnings of SPY", user_id="u1", view=empty_view(0), chart=SPY, admin=True,
                      accepts=ACCEPTS_PINE)
    pine = lane_calls(client, sc.TOOL_NAME)
    assert len(client.calls) == 2 and len(pine) == 1 and r["ok"] is False and FUND_DECLINE in json.dumps(r)
    assert dc.CHART_SYMBOL_LINE in first_text(pine[0])
    assert not hasattr(dc, "built_for_every_chart") and not hasattr(dc, "CHART_SYMBOL_BUILT")


# ══ CLASS B ═════════════════════════════════════════════════════════════════════════════════════════════════════════

#: compound asks in words the closed part list never held: a second study, a computation of the built-in's value
COMPOUND_IN_OTHER_WORDS = [
    "ATR bands and the MACD",
    "52 week high low plus the rsi",
    "dollar volume and its rate of change",
    "RS phases and mark each phase change",
    "add the dollar volume and the obv",
    "atr bands with the rsi",
    "rs phases and the rsi",
    "atr bands and the vwap",
    "atr bands and keltner channels",
    "uct rs line and the rs rating",
]


@pytest.mark.parametrize("words", COMPOUND_IN_OTHER_WORDS)
def test_THE_FINDING_a_compound_ask_the_part_words_missed_is_the_members_own_build(words):
    u = dc.understand_turn(words, DAILY)
    entry = ni.entry(u["held"][0])
    assert u.get("built_in") is None and u.get("customised_built_in") == entry["id"], u


def term(section, name, wrote):
    return {"section": section, "name": name, "matched_as": wrote}


def test_the_term_reader_compares_term_ids_never_the_members_words():
    atr, rs, hv, phases = (ni.entry(i) for i in ("builtin_atr_bands", "builtin_uct_relative_strength",
                                                  "builtin_historical_volatility", "rs_phases"))
    assert dc.terms_beyond_built_in([term("functions", "macd", "macd")], atr)
    assert dc.terms_beyond_built_in([term("functions", "kcUpper", "keltner channels")], atr)
    assert dc.terms_beyond_built_in([term(ni.SECTION, "on_balance_volume", "obv")], atr)        # a second study
    assert dc.terms_beyond_built_in([term("functions", "rsi", "rsi")], phases)
    assert not dc.terms_beyond_built_in([term(ni.SECTION, "builtin_atr_bands", "atr bands")], atr)   # itself
    assert not dc.terms_beyond_built_in([term("functions", "atr", "average true range")], atr)  # its own maths, any words
    assert not dc.terms_beyond_built_in([term(ni.SECTION, "true_range", "true range")], atr)    # its own component
    assert not dc.terms_beyond_built_in([term("functions", "stdev", "standard deviation")], hv)
    assert not dc.terms_beyond_built_in([term("generic_phrases", "moving_average", "moving average")], rs)
    assert not dc.terms_beyond_built_in([term("functions", "ema", "ema")], atr)   # which average: never a study here
    assert not dc.terms_beyond_built_in([term("series", "close", "close"), term("scalars", "price", "price"),
                                         term("clock", "year", "year")], atr)               # settings and placements


def test_the_own_terms_are_derived_from_the_vocabulary_and_the_native_registry():
    kinds = dc.moving_average_kinds()
    assert {"sma", "ema", "wma", "rma", "moving_average"} <= kinds and "atr" not in kinds and "stdev" not in kinds
    assert kinds <= dc.built_in_own_terms(ni.entry("builtin_ma_envelope"))           # a maType input: every kind
    assert not kinds & dc.built_in_own_terms(ni.entry("builtin_dollar_volume"))     # no average at all
    # every native definition that declares a moving-average type input is in MA_TYPE_INDICATORS, and nothing else
    source = (ROOT / "app/src/components/chart/engine/nativeRegistry.js").read_text(encoding="utf-8")
    starts = [(m.start(), m.group(1) or m.group(2))
              for m in re.finditer(r"nativeDef\('([A-Za-z0-9]+)'|\n  id: '([A-Za-z0-9]+)'", source)]
    declares = set()
    for i, (at, ind) in enumerate(starts):
        block = source[at:starts[i + 1][0] if i + 1 < len(starts) else len(source)]
        if "key: 'maType'" in block or "'maType'" in block:
            declares.add(ind)
    built_ins = {ni.built_in(e)["indicator"] for e in ni.built_ins()}
    assert declares & built_ins == set(dc.MA_TYPE_INDICATORS), sorted(declares & built_ins)


MANSFIELD_COMPOUND = [
    "Mansfield relative strength with a signal line",
    "mansfield relative strength and alert me when it crosses zero",
    "mansfield relative strength, green above zero and red below",
    "mansfield relative strength and the macd",
    "mansfield relative strength and its rate of change",
]


@pytest.mark.parametrize("words", MANSFIELD_COMPOUND)
def test_THE_FINDING_a_house_terms_built_in_is_offered_only_for_the_whole_request(words):
    u = dc.understand_turn(words, DAILY)
    assert u["refusal"] is None and u.get("house_built_in") is None, u
    assert not dc.door_answers_by_name(words, DAILY, frozenset({"rsMansfield"}))


@pytest.mark.parametrize("words", [
    "Add the Mansfield Relative Strength", "plot mansfield relative strength in a pane below",
    "mansfield relative strength using simple moving average", "mansfield relative strength with a 50 day moving average",
])
def test_CONTROL_the_house_terms_bare_name_its_average_and_a_placement_keep_the_offer(words):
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


@pytest.mark.parametrize("words", [
    "moving average envelope using an ema", "ma envelope using simple moving average",
    "% from ma using simple moving average", "atr bands 2x average true range", "atr bands using the true range",
    "historical volatility using the standard deviation of log returns",
])
def test_CONTROL_the_members_words_for_a_built_ins_own_maths_keep_it(words):
    u = dc.understand_turn(words, DAILY)
    assert u.get("built_in") is not None and not u.get("customised_built_in"), u


def test_CONTROL_every_built_ins_bare_name_aliases_verbs_and_a_placement_keep_the_built_in():
    kept_wrong = []
    for e in ni.built_ins():
        for name in [e["name"], *(e.get("aliases") or [])]:
            for words in (name, f"add the {name}", f"show {name}", f"{name} in a lower pane", f"{name} using an ema",
                          f"{name} using simple moving average", f"{name} on the weekly", f"{name} 20 2"):
                u = dc.understand_turn(words, DAILY)
                if u.get("customised_built_in") or (u.get("refusal") is not None and u.get("built_in") is None):
                    kept_wrong.append(words)
                elif ni.house_term(e) and u.get("refusal") is None and u.get("house_built_in") is None:
                    kept_wrong.append(words)
    assert not kept_wrong, kept_wrong
