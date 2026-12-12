"""The capability registry (plan "capable of anything", 2026-12-10, Phase 1): GENERATED, fed to every lane, and the rail
over every "UCT cannot ..." a reply says.

THE FINDINGS (frontier run 2948868, graded): a formula reply told a member "candles take at most four colours here"
(volatility_regime-029) and another "the colour-by-value gradient can only follow a line's own value" (style_heavy-004):
the JavaScript and Pine lanes colour each candle and bar with any colour, by any series. A JavaScript reply said "UCT
serves no new-lows count" (breadth-030): UCTNL and UCTNL20 are served.

What must stay true:
  * ``api/data/capabilities.json`` is exactly what ``tools/capability_registry/build.py`` generates from the sources it
    names: a stale registry is red (CONTROL: a moved source changes the generator's output);
  * the registry holds what the sources say (the formula's colour cap is colorStates.js's; the script lanes draw any
    per-bar colour and a gradient; UCTNL is served; Level 2 and a forecast are not);
  * every lane's instructions carry the registry's one rendering, and the formula prompt says its colour cap is the
    formula's, never the chart's;
  * a reply sentence that says UCT cannot do / draw / serve something is judged against the registry: a false limit is
    repaired (formula: `envelope:false-limit`, soft on the last attempt; JavaScript and Pine: one repair while a call
    is left, flagged in the trace), the formula's own limit that a script draws hands the turn on, and a TRUE limit
    passes untouched (CONTROLS: the order book, a forecast, dark-pool prints trade by trade).
"""
from __future__ import annotations

import json
import re
from types import SimpleNamespace

import pytest

from api.services import capability_registry as cr
from api.services import definition_conversation as dconv
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from api.services.catalyst import cost_guard
from api.services import definition_concierge as dc
from tools.capability_registry import build

# the frontier's own sentences, as the door replied them
CANDLES = ("Candles take at most four colours here, so it is four bands rather than a smooth red-to-green gradient; a "
           "continuous gradient can be done on a drawn line of the z-score instead if you'd like that too.")
GRADIENT = ("The colour-by-value gradient here can only follow a line's own value, so the intensity is in four steps "
            "rather than a continuous fade from 0.5x to 3x.")
NEW_LOWS = ("UCT does not serve a new-highs-minus-new-lows series on this chart (it serves new all-time highs and record "
            "high percent, but no new-lows count), so the regime here is graded on % of stocks above their 50-day MA "
            "alone.")
# true limits: the registry's NOT-served entries
TRUE = ["UCT does not hold Level 2 order book data, so nothing here reads it.",
        "UCT cannot predict tomorrow's close.",
        "UCT does not serve individual dark-pool prints trade by trade.",
        "There is no options chain by strike here."]


# ── the registry is generated, and the rail can fail ──────────────────────────────────────────────────────────────

def test_THE_RAIL_the_committed_registry_is_the_generators_output():
    assert build.OUT_PATH.read_text(encoding="utf-8") == build.render(build.build()), (
        "api/data/capabilities.json is stale: run python tools/capability_registry/build.py and commit it")


def test_CONTROL_a_moved_source_makes_the_committed_registry_stale(monkeypatch):
    real = build._formula_facts

    def five_states():
        f = real()
        return {**f, "max_color_states": f["max_color_states"] + 1}
    monkeypatch.setattr(build, "_formula_facts", five_states)
    assert build.OUT_PATH.read_text(encoding="utf-8") != build.render(build.build())
    assert build.main(["--check"]) == 1


def test_the_registry_holds_what_its_sources_say():
    doc = cr.registry()
    states = int(re.search(r"MAX_COLOR_STATES\s*=\s*(\d+)", build.COLOR_STATES_JS.read_text(encoding="utf-8")).group(1))
    assert doc["lanes"]["formula"]["max_color_states"] == states
    topics = {t["id"]: t for t in doc["drawing"]}
    for tid in ("candle_colours", "background_colours", "gradient", "text_labels", "boxes", "tables"):
        assert topics[tid]["js"]["status"] == "yes" and topics[tid]["pine"]["status"] == "yes", tid
    assert topics["candle_colours"]["formula"]["status"] == "limited"
    assert f"at most {states} colours" in topics["candle_colours"]["formula"]["detail"]
    assert topics["gradient"]["formula"]["status"] == "limited" and "OWN value" in topics["gradient"]["formula"]["detail"]
    assert topics["boxes"]["formula"]["status"] == "no"
    data = doc["data"]
    breadth = {b["id"] for b in data["breadth"]}
    assert {"UCTNL", "UCTNL20", "UCTNH", "UCTA50"} <= breadth
    assert data["reads_total"] == len(dconv.formula_data_reads())
    served = {s["id"]: s for s in data["served_topics"]}
    assert "UCTNL" in served["new_highs_lows"]["reads"] and "EV-FDV-D0" in served["dark_pool"]["reads"]
    nots = {n["id"] for n in data["not_served"]}
    assert {"order_flow", "order_book", "quote_spread", "future", "currency_prices", "futures_prices",
            "dark_pool_by_trade", "options_by_strike", "holdings_per_fund"} <= nots
    # what UCT serves is never listed as not served (the aggregate dark pool, 13F, insider buying, implied volatility)
    assert not nots & {"dark_pool", "holdings", "insider", "implied_volatility"}


# ── every lane reads it ───────────────────────────────────────────────────────────────────────────────────────────

def test_every_lane_carries_the_one_rendering():
    assert cr.prompt_text("formula") in dconv.system_prompt()
    assert cr.prompt_text("js") in sjs.system_blocks()[0]["text"]
    assert cr.prompt_text("pine") in sc.system_blocks()[0]["text"]
    for lane in cr.LANES:
        text = cr.prompt_text(lane)
        assert "UCTNL" in text and "the order book" in text and "A LIMIT IS SAID ONLY" in text


def test_THE_FINDING_the_formula_prompt_says_its_colour_cap_is_the_formulas_never_the_charts():
    prompt = dconv.system_prompt()
    states = cr.registry()["lanes"]["formula"]["max_color_states"]
    assert "up to four, counting `otherwise`)" not in prompt
    assert f"SEVERAL colors by state (up to {states} in a formula" in prompt
    assert "that is the formula's limit, never the chart's" in prompt


# ── the reply checker ─────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("sentence", [CANDLES, GRADIENT])
def test_THE_FINDING_a_scripts_false_colour_limit_is_false_and_the_formulas_is_its_own(sentence):
    for lane in ("js", "pine"):
        got = cr.judge(sentence, lane)
        assert got and got["verdict"] == cr.FALSE_LIMIT, (lane, got)
    got = cr.judge(sentence, "formula")
    assert got and got["verdict"] == cr.LANE_LIMIT and got["lane"] == "formula"


def test_THE_FINDING_no_new_lows_count_is_false_in_every_lane():
    for lane in cr.LANES:
        got = cr.judge(NEW_LOWS, lane)
        assert got and got["verdict"] == cr.FALSE_LIMIT and "UCTNL" in got["reads"], lane
    assert cr.judge("This does not: the NH-NL leg: UCT serves no new-lows count on this chart.", "js")["verdict"] \
        == cr.FALSE_LIMIT


@pytest.mark.parametrize("sentence", TRUE)
def test_CONTROL_a_true_limit_passes_untouched(sentence):
    for lane in cr.LANES:
        got = cr.judge(sentence, lane)
        assert got is None or got["verdict"] == cr.TRUE_LIMIT, (lane, got)
        assert cr.false_limits(sentence, lane) == []


@pytest.mark.parametrize("sentence", [
    "I built the RSI with a 14 length and coloured it purple.",
    "Colours can't be names like red here, so I used hex values.",
    "The 20-day window and the 1.5 breakpoints are adjustable.",
])
def test_CONTROL_a_sentence_that_claims_no_registry_limit_is_not_judged(sentence):
    assert all(cr.judge(sentence, lane) is None for lane in cr.LANES)


def test_a_limit_said_of_another_lane_is_judged_for_that_lane():
    said = "A formula can only colour candles in four states, so this is written as a JavaScript indicator."
    assert cr.judge(said, "js")["verdict"] == cr.LANE_LIMIT and cr.false_limits(said, "js") == []
    assert cr.judge("Polylines can't be drawn here.", "js")["verdict"] == cr.TRUE_LIMIT      # no lane draws one


# ── the formula lane: the hand-off, and the gate ──────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("reply", [CANDLES, GRADIENT])
def test_THE_FINDING_a_formula_reply_with_its_own_colour_limit_hands_the_turn_to_the_scripts(reply):
    built = {"ok": True, "turn": "patch", "disposition": "change", "reply": "I coloured the candles by z-score. " + reply}
    assert dconv.ok_with_lane_limit(built)
    assert reply not in dconv.without_lane_limit(built)["reply"]
    assert not dconv.ok_with_lane_limit({**built, "reply": "I coloured the candles by z-score in four bands."})


def _answer(reply):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "answer", "ops": [], "reply": reply}


def test_THE_GATE_a_formula_reply_with_a_false_limit_is_refused_for_its_repair():
    with pytest.raises(dconv._Refused) as got:
        dconv.check_capability_claims(_answer(NEW_LOWS))
    assert got.value.gate == cr.GATE == "envelope:false-limit"
    assert "UCTNL" in got.value.detail and "Build what the member asked" in got.value.detail
    assert cr.GATE in dconv.SOFT_GATES and cr.GATE in dconv.GUARD_REFUSALS


@pytest.mark.parametrize("reply", TRUE + [CANDLES, "Added a 21 EMA."])
def test_CONTROL_the_gate_lets_a_true_limit_and_the_formulas_own_limit_pass(reply):
    dconv.check_capability_claims(_answer(reply))


def test_THE_GATE_on_the_last_attempt_cuts_the_false_sentence_and_says_what_uct_serves():
    reply = NEW_LOWS + " Say if you want a different threshold."
    out = dconv.fail_soft(_answer(reply), dconv.check_capability_claims, final=True)
    assert "no new-lows count" not in out["reply"] and "UCT does serve" in out["reply"] and "UCTNL" in out["reply"]
    assert "Say if you want a different threshold." in out["reply"]


def test_THE_GATE_runs_with_the_formula_shapes():
    with pytest.raises(dconv._Refused) as got:
        dconv.check_formula_shapes(_answer(NEW_LOWS), "breadth regime with NH-NL", {"sym": "SPY", "tf": "D"})
    assert got.value.gate == cr.GATE


def test_THE_SOURCE_nh_nl_names_both_legs_of_the_breadth_line():
    assert {"UCTNH", "UCTNL"} <= set(dconv.phrase_reads("regime label from percent above 50 MA and NH-NL"))


# ── the script lanes: one repair, flagged in the trace ────────────────────────────────────────────────────────────

GOOD = ("indicator({ name: 'z', pane: 'price', outputs: { c: { type: 'barcolor', color: '#26a69a' } }, "
        "compute(bar) { return { c: bar.close > bar.open ? '#26a69a' : '#ef5350' } } })")


def _usage():
    return SimpleNamespace(input_tokens=10, output_tokens=20, cache_read_input_tokens=0, cache_creation_input_tokens=0)


def _stub_spend(monkeypatch):
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)


@pytest.fixture
def js_model(monkeypatch):
    seen = {"messages": [], "answers": []}

    def fake(messages):
        seen["messages"].append(messages)
        block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_1")
        return SimpleNamespace(content=[block], usage=_usage()), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    _stub_spend(monkeypatch)
    return seen


def _js(words, trace):
    return sjs.js_turn(words, user_id="u1", chart={"sym": "NVDA", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace)


def test_THE_JS_LANE_a_decline_with_a_false_limit_is_repaired_and_flagged(js_model):
    js_model["answers"] += [{"disposition": "unsupported", "reply": CANDLES, "not_built": []},
                            {"disposition": "unsupported", "reply": "UCT does not hold Level 2 order book data.",
                             "not_built": []}]
    trace: dict = {}
    _js("colour candles by z-score of the day's return, deep red to deep green", trace)
    assert len(js_model["messages"]) == 2
    note = js_model["messages"][1][-1]["content"][0]["content"]
    assert note.startswith("[js:false-limit]") and "barcolor" in note and "Build what the member asked" in note
    assert trace["js"]["false_limit"][0]["verdict"] == cr.FALSE_LIMIT


def test_CONTROL_the_js_lane_lets_a_true_limit_stand(js_model):
    js_model["answers"] += [{"disposition": "unsupported", "reply": "UCT does not hold Level 2 order book data.",
                             "not_built": []}]
    trace: dict = {}
    r = _js("level 2 heatmap", trace)
    assert len(js_model["messages"]) == 1 and not r["ok"] and "false_limit" not in trace.get("js", {})


@pytest.fixture
def pine_model(monkeypatch):
    seen = {"messages": [], "answers": []}

    def fake(messages):
        seen["messages"].append(messages)
        block = SimpleNamespace(type="tool_use", name=sc.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_p")
        return SimpleNamespace(content=[block], usage=_usage(), stop_reason="tool_use"), 10, 20
    monkeypatch.setattr(sc, "_call_model", fake)
    _stub_spend(monkeypatch)
    return seen


def _pine(words, trace):
    return sc.script_turn(words, user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                          contract="uct.authoring.patch/1", trace=trace)


def test_THE_PINE_LANE_a_decline_with_a_false_limit_gets_one_repair_and_is_flagged(pine_model):
    pine_model["answers"] += [{"disposition": "unsupported", "reply": GRADIENT, "not_built": []},
                              {"disposition": "unsupported", "reply": "UCT cannot predict tomorrow's close.",
                               "not_built": []}]
    trace: dict = {}
    _pine("pine volume histogram whose colour intensity follows relative volume", trace)
    assert len(pine_model["messages"]) == 2
    note = pine_model["messages"][1][-1]["content"][0]["content"]
    assert note.startswith("THE CAPABILITY REGISTRY SAYS THIS IS NOT A LIMIT") and "Pine script" in note
    assert trace["script"]["false_limit"][0]["verdict"] == cr.FALSE_LIMIT


def test_CONTROL_the_pine_lane_lets_a_true_limit_stand(pine_model):
    pine_model["answers"] += [{"disposition": "unsupported", "reply": "UCT cannot predict tomorrow's close.",
                               "not_built": []}]
    trace: dict = {}
    # (2026-12-11, #4917) not "pine script ...": a request that NAMES Pine earns its own one repair, another rule's
    r = _pine("a script predicting tomorrow's close", trace)
    assert len(pine_model["messages"]) == 1 and not r["ok"] and "false_limit" not in trace.get("script", {})


def test_the_registry_json_is_valid_and_names_its_generator():
    doc = json.loads(build.OUT_PATH.read_text(encoding="utf-8"))
    assert doc["schema"] == build.SCHEMA and "tools/capability_registry/build.py" in doc["about"]


# ── nothing served is ever listed as not served ───────────────────────────────────────────────────────────────────

def test_THE_RAIL_no_not_served_entry_is_in_fact_readable():
    """(coordinator, 2026-12-10, full 509 run) dark-pool prints, implied volatility and price targets were built from
    real series: the registry lists as NOT served only what no served read matches, by its words or its id."""
    assert cr.registry()["data"]["not_served"]
    assert cr.readable_not_served() == []


def test_CONTROL_the_readable_rail_can_fail():
    planted = {"EV-FAKE-D0": {"words": "the latest daily order book depth (Level 2), as recorded"}}
    got = cr.readable_not_served(vocabulary={**dconv.formula_data_reads(), **planted})
    assert {"entry": "order_book", "ticker": "EV-FAKE-D0"} in got
    # and a served family listed as not served is caught by its own reads
    wrong = [{"id": "dark_pool", "words": r"\bdark[\s-]*pool\b"}, {"id": "iv", "words": r"implied\s+volatility"},
             {"id": "targets", "words": r"price\s+targets?"}]
    assert {g["entry"] for g in cr.readable_not_served(wrong)} == {"dark_pool", "iv", "targets"}


def test_CONTROL_the_generator_refuses_a_readable_not_served_entry(monkeypatch):
    monkeypatch.setattr(build, "_NARROWER", build._NARROWER + (
        ("iv_wrong", "implied volatility", r"implied\s+volatility", "EV-FIV-D0"),))
    with pytest.raises(SystemExit, match="in fact readable"):
        build.build()
