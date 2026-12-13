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
    own words name and its native formula's internals), so a second study or a computation it lacks is the member's
    own build, and a member's words for the built-in's own maths never are; an average kind alone is never a part;
  * an average JOINED as a part is the built-in's own only where it DRAWS a selectable average (the MA Envelope's
    basis, the UCT RS line's average: `draws_a_selectable_average`), never for an average inside its formula;
  * the one-tap offer of a lifted house term's built-in (Mansfield RS) is for a request it covers whole;
  * CONTROLS: every built-in's bare name and aliases, with a verb, a placement, a timeframe, its numbers or the average
    it uses, keep the built-in.

No paid calls: every model call is a scripted stub. Test texts are paraphrased.
"""
from __future__ import annotations

import json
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


def test_THE_RAIL_the_javascript_lane_builds_in_one_call_told_the_rule(conv, clean_env, model, lane, monkeypatch):
    # (2026-12-13) the program written here is a stand-in, not the ask's build: the parts checklist (`ask_parts`) is off
    monkeypatch.setenv("DOOR_PARTS_CHECKLIST", "off")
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
    assert not kinds & dc.built_in_own_terms(ni.entry("builtin_dollar_volume"))     # no average at all
    # an average is a line it DRAWS only where its kind is a setting and the line is drawn
    assert dc.draws_a_selectable_average(ni.entry("builtin_ma_envelope"))           # the basis
    assert dc.draws_a_selectable_average(ni.entry("builtin_uct_relative_strength"))   # the RS line's average
    assert not dc.draws_a_selectable_average(ni.entry("builtin_percent_from_ma"))   # a maType input, no line drawn
    assert not dc.draws_a_selectable_average(ni.entry("builtin_atr_bands"))         # an RMA inside, no line drawn
    # the moving-average TYPE inputs are READ from the native registry: these three built-ins declare one, no other does
    built_ins = {ni.built_in(e)["indicator"] for e in ni.built_ins()}
    assert dc.ma_type_indicators() & built_ins == {"envelope", "percentFromMa", "rsLine"}, sorted(dc.ma_type_indicators())
    # and the source file names none of them by hand (`enumerationSites.test.js`: a Python module that lists four
    # indicator ids is an enumeration site)
    source = (ROOT / "api/services/definition_conversation.py").read_text(encoding="utf-8")
    assert "frozenset({\"envelope\"" not in source and "MA_TYPE_INDICATORS" not in source


def test_an_unreadable_registry_reads_no_moving_average_input_so_a_joined_average_builds(monkeypatch, tmp_path):
    monkeypatch.setattr(dc, "NATIVE_REGISTRY_PATH", tmp_path / "missing.js")
    dc.ma_type_indicators.cache_clear()
    try:
        assert dc.ma_type_indicators() == frozenset()
        assert not dc.draws_a_selectable_average(ni.entry("builtin_uct_relative_strength"))
    finally:
        dc.ma_type_indicators.cache_clear()


def test_a_drawn_average_is_selectable_only_where_its_kind_is_a_setting(monkeypatch):
    bbp = ni.entry("builtin_bull_bear_power")                 # no maType input in its native definition
    monkeypatch.setitem(dc.BUILT_IN_DRAWS, "builtin_bull_bear_power", ("moving_average",))
    assert not dc.draws_a_selectable_average(bbp)
    read = dc.ma_type_indicators()
    monkeypatch.setattr(dc, "ma_type_indicators", lambda: read | {"bullBearPower"})
    assert dc.draws_a_selectable_average(bbp)


MANSFIELD_COMPOUND = [
    "Mansfield relative strength with a signal line",
    "mansfield relative strength and alert me when it crosses zero",
    "mansfield relative strength, green above zero and red below",
    "mansfield relative strength and the macd",
    "mansfield relative strength and its rate of change",
    # (re-review of #3841) Mansfield DRAWS no average: one joined to it is a line it does not draw
    "mansfield relative strength plus a 10 week ema of it",
    "mansfield relative strength with a 50 day moving average",
]


@pytest.mark.parametrize("words", MANSFIELD_COMPOUND)
def test_THE_FINDING_a_house_terms_built_in_is_offered_only_for_the_whole_request(words):
    u = dc.understand_turn(words, DAILY)
    assert u["refusal"] is None and u.get("house_built_in") is None, u
    assert not dc.door_answers_by_name(words, DAILY, frozenset({"rsMansfield"}))


@pytest.mark.parametrize("words", [
    "Add the Mansfield Relative Strength", "plot mansfield relative strength in a pane below",
    "mansfield relative strength using simple moving average",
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
    # (re-review of #3841) the UCT RS line DRAWS a selectable average: any kind joined to it is that line
    "uct relative strength with an ema", "uct relative strength with its moving average",
])
def test_CONTROL_the_members_words_for_a_built_ins_own_maths_keep_it(words):
    u = dc.understand_turn(words, DAILY)
    assert u.get("built_in") is not None and not u.get("customised_built_in"), u


#: (re-review of #3841) an average JOINED to a built-in that only computes one inside its formula is a line it never draws
JOINED_AVERAGE_COMPOUND = [
    "atr bands and an ema", "atr bands with a moving average", "atr bands plus an sma line", "atr bands with an ema line",
    "bollinger %b with a moving average", "bollinger %b plus an ema", "rs phases with an ema", "rs phases and an sma",
    "chaikin oscillator with an sma", "bull bear power with an sma", "uct rs exit warnings with an sma",
    "rs vs 21 ema with an sma", "% from ma with an ema line",
]


@pytest.mark.parametrize("words", JOINED_AVERAGE_COMPOUND)
def test_THE_FINDING_an_average_joined_to_a_built_in_that_draws_none_is_the_members_own_build(words):
    u = dc.understand_turn(words, DAILY)
    assert u.get("built_in") is None and u.get("customised_built_in") == u["held"][0], u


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
