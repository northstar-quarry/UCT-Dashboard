"""(2026-12-04, frontier run 3) Create Indicator: script lanes that offered what did not run, changed what was only asked
about, or shipped a canned line; and two rules (paraphrased; no stored reply is copied).

  F025 a Pine script stopped inside its first `if`, called a function defined nowhere and was offered with a reply
       describing the whole indicator. The Pine lane now reads the assistant's script as a PROGRAM
       (`pine_authoring.compile_problem`): an unclosed string or bracket, a script that ends mid-statement, a call to a
       function neither defined nor Pine's, or nothing shown is repaired and, when every attempt fails, refused by name.
       The JavaScript lane RUNS the program (or compiles one that declares data) before it is offered. Not a
       max_tokens cut: the answer was 781 output tokens.
  F077 an explain turn rewrote the script. Both script tools now hold an `answer` disposition: a question about the
       script is answered and the script stays exactly as it was, whatever the answer carried.
  F040 an estimate-based JavaScript build shipped under the canned line. An empty reply is asked for once while a call
       is left.
  F118 "show me the RSI line too" drew RSI over the candles. The JavaScript run says when a visible price-pane line is
       on another scale from price: a hint, once.
"""
from __future__ import annotations

import glob
import json
import pathlib
import re

import pytest

from api.services import pine_authoring as pa
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_door_sweep_themes_b_e import js_model  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import _B, conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

ROOT = pathlib.Path(__file__).resolve().parents[1]
DAILY = {"sym": "TSLA", "tf": "D"}

# a gap script cut off inside its first `if`, calling a function it never defines (the shape F025 recorded)
CUT = """//@version=5
indicator("Unfilled gaps", overlay = true, max_lines_count = 500)
w = input.int(2, "Line width")
isGap = low > high[1]
var line[] lines = array.new_line(0)
if isGap
    array.push(lines, line.new(bar_index, high[1], bar_index, high[1], width = widthOfGap()))
"""
WHOLE = """//@version=5
indicator("Unfilled gaps", overlay = true, max_lines_count = 500)
w = input.int(2, "Line width")
isGap = low > high[1]
var line[] lines = array.new_line(0)
if isGap
    array.push(lines, line.new(bar_index, high[1], bar_index, high[1], width = w))
plot(isGap ? high[1] : na, "Gap top", style = plot.style_circles)
"""


# ── F025: the Pine lane reads the script as a program ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("script, words", [
    (CUT, "`widthOfGap()`"),
    (WHOLE.replace('plot(isGap ? high[1] : na, "Gap top", style = plot.style_circles)\n', 'plot(close, "C"\n'),
     "a bracket is never closed"),
    (WHOLE.replace('"Gap top"', '"Gap top'), "a string is never closed"),
    (WHOLE + "x = close +\n", "ends inside a statement"),
    (WHOLE.replace('plot(isGap ? high[1] : na, "Gap top", style = plot.style_circles)\n', "")
     .replace("    array.push(lines, line.new(bar_index, high[1], bar_index, high[1], width = w))\n", "    x = 1\n"),
     "it shows nothing"),
])
def test_THE_CHECK_F025_a_script_that_would_not_compile_is_named(script, words):
    got = pa.compile_problem(script)
    assert got is not None and words in got, got


def test_CONTROL_F025_a_whole_script_and_every_worked_example_pass():
    assert pa.compile_problem(WHOLE) is None
    for e in pa.worked_examples(pa.reference()):
        assert pa.compile_problem(e["source"]) is None, e["title"]


def test_CONTROL_F025_no_v5_script_of_the_committed_corpus_is_refused():
    v5 = 0
    for f in glob.glob(str(ROOT / "corpus" / "**" / "*.pine"), recursive=True):
        src = pathlib.Path(f).read_text(encoding="utf-8", errors="replace")
        if not re.search(r"//\s*@version\s*=\s*[56]\b", src):
            continue                                          # the lane accepts only //@version=5 from the assistant
        v5 += 1
        assert pa.compile_problem(src) is None, f
    assert v5 >= 100


def test_THE_LINE_F025_a_namespaced_name_the_list_lacks_is_said_never_refused():
    odd = WHOLE.replace("isGap = low > high[1]", "isGap = low > high[1] and ta.someNewerCall(close) > 0")
    assert pa.compile_problem(odd) is None and pa.unconfirmed_calls(odd) == ["ta.someNewerCall"]
    assert pa.unconfirmed_calls(WHOLE) == []
    # a method on a built-in value is no unknown name
    assert pa.unconfirmed_calls(WHOLE + "n = box.all.size()\n") == []


def _writes(pine, disposition="script", reply="Gap lines until they fill."):
    answer = {"disposition": disposition, "reply": reply, "name": "Unfilled gaps", "not_built": []}
    if pine is not None:
        answer["pine"] = pine
    return _B(content=[_B(type="tool_use", id="tu_s", name=sc.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


@pytest.fixture
def lane(monkeypatch):
    monkeypatch.setenv(sc.SCRIPT_ENABLED_ENV, "admin")


def _turn(conv, words="unfilled gap ups drawn as lines until they fill", prior=None):
    return sc.script_turn(words, user_id="u1", chart=DAILY, cap_usd=5.0, calls=[], revision=0,
                          contract=conv.PATCH_CONTRACT, prior=prior)


def test_AT_THE_PINE_LANE_F025_a_cut_script_is_repaired_and_the_whole_one_is_offered(conv, clean_env, model, lane):
    client = model([_writes(CUT), _writes(WHOLE)])
    r = _turn(conv)
    assert r["ok"] is True and len(client.calls) == 2 and r["script"]["pine"] == WHOLE
    told = client.calls[1]["messages"][-1]["content"][0]
    assert told["is_error"] is True and "`widthOfGap()`" in told["content"]


def test_AT_THE_PINE_LANE_F025_a_script_that_never_compiles_is_refused_by_name(conv, clean_env, model, lane):
    model([_writes(CUT), _writes(CUT)])
    r = _turn(conv)
    assert r["ok"] is False and r["gate"] == sc.SHAPE_GATE and "script" not in r


# ── F077: a question about the script changes nothing ───────────────────────────────────────────────────────────

def test_THE_TOOLS_F077_both_script_tools_offer_an_answer_that_changes_nothing():
    for tool in (sc.TOOL, sjs.TOOL):
        d = tool["input_schema"]["properties"]["disposition"]
        assert "answer" in d["enum"] and "the script stays exactly as it is" in d["description"].replace(
            "program stays", "script stays")


def test_AT_THE_PINE_LANE_F077_an_answer_keeps_the_script_whatever_it_carries(conv, clean_env, model, lane):
    prior = {"lane": "pine", "source": WHOLE, "name": "Unfilled gaps"}
    retitled = WHOLE.replace('"Line width"', '"Width of each gap line"')
    model([_writes(retitled, disposition="answer", reply="That input sets how thick each line is; yes, any time.")])
    r = _turn(conv, "what does the input.int line do, can I change it later?", prior=prior)
    assert r["ok"] is True and r["turn"] == "noop" and "script" not in r
    assert r["reply"].startswith("That input sets how thick each line is")


def test_CONTROL_F077_an_asked_change_is_still_made(conv, clean_env, model, lane):
    prior = {"lane": "pine", "source": WHOLE, "name": "Unfilled gaps"}
    wider = WHOLE.replace('input.int(2, "Line width")', 'input.int(3, "Line width")')
    model([_writes(wider, reply="The lines are now 3 wide.")])
    r = _turn(conv, "make the lines 3 wide", prior=prior)
    assert r["ok"] is True and r["script"]["pine"] == wider


PROGRAM = ("indicator({ name: 'Gaps', pane: 'price', outputs: { top: { type: 'line', label: 'Top' } }, "
           "compute(bar) { return { top: bar.high } } })")


def _program(source, reply="Draws the bar's high.", disposition="script"):
    out = {"disposition": disposition, "name": "Gaps", "reply": reply, "not_built": []}
    if source is not None:
        out["source"] = source
    return out


def test_AT_THE_JS_LANE_F077_an_answer_keeps_the_program(js_model):
    prior = {"lane": "js", "source": PROGRAM, "name": "Gaps"}
    js_model["answers"] += [_program(PROGRAM.replace("'Top'", "'Gap top'"), "It is the bar's high; yes.", "answer")]
    r = sjs.js_turn("what does the top line show?", user_id="u1", chart=DAILY, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1", prior=prior)
    assert r["ok"] is True and r["turn"] == "noop" and "script" not in r


# ── F040: an empty JavaScript reply is asked for once ───────────────────────────────────────────────────────────

def test_AT_THE_JS_LANE_F040_an_empty_reply_is_asked_for_once(js_model):
    js_model["answers"] += [_program(PROGRAM, reply=""),
                            _program(PROGRAM, reply="Draws the high. The values are estimates of nothing here.")]
    r = sjs.js_turn("plot the high", user_id="u1", chart=DAILY, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1")
    assert r["ok"] is True and len(js_model["messages"]) == 2 and r["reply"].startswith("Draws the high.")
    assert "[js:reply]" in str(js_model["messages"][1][-1])
    assert "which numbers are estimates, proxies or models" in sjs.EMPTY_REPLY_REPAIR


def test_CONTROL_F040_a_repair_that_breaks_ships_the_first_program(js_model):
    js_model["answers"] += [_program(PROGRAM, reply=""), _program("not a program", reply="Here.")]
    r = sjs.js_turn("plot the high", user_id="u1", chart=DAILY, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1")
    assert r["ok"] is True and r["script"]["source"] == PROGRAM


# ── F025 / F118: the JavaScript program is run before it is offered (QuickJS, as the chart's sandbox) ───────────

def _qjs():
    pytest.importorskip("quickjs")


def test_THE_RUN_F025_a_program_that_calls_what_it_never_defines_is_named():
    _qjs()
    broken = PROGRAM.replace("return { top: bar.high }", "return { top: widthOfGap(bar.high) }")
    problem, _scale = sjs.program_check(broken)
    assert problem and "stops with an error when UCT runs it" in problem
    assert sjs.program_check(PROGRAM) == (None, None)


def test_THE_RUN_F025_a_program_with_data_reads_is_checked():
    _qjs()
    with_data = PROGRAM.replace("pane: 'price',", "pane: 'price', data: ['EV-FNE-D0'],")
    assert sjs.program_check(with_data) == (None, None)
    problem, _scale = sjs.program_check(with_data.replace("return {", "return {{"))
    assert problem and ("does not compile" in problem or "SyntaxError" in problem)   # (2026-12-07) a data program is RUN now


def test_THE_RUN_F118_an_oscillator_on_the_price_pane_is_hinted_and_its_own_pane_is_not():
    _qjs()
    rsi = PROGRAM.replace("return { top: bar.high }", "return { top: bar.ta.rsi('close', 14) }")
    _problem, scale = sjs.program_check(rsi)
    # (2026-12-13) one indicator draws on the candles and in a pane below: the series is given its own pane, never left out
    assert scale and "goes in its own pane (pane: 'own')" in scale and "`pane: 'own'` on that output" in scale
    assert sjs.program_check(rsi.replace("pane: 'price'", "pane: 'own'")) == (None, None)
    assert sjs.program_check(PROGRAM)[1] is None                       # a price-scale line on the candles


# ── F040: the build's estimates are said in UCT's words, and a door-written reply says what it draws ─────────────

def test_THE_TOOLS_F040_both_script_tools_ask_what_the_build_estimates():
    for tool in (sc.TOOL, sjs.TOOL):
        est = tool["input_schema"]["properties"]["estimates"]
        assert "UCT adds these to the reply itself" in est["description"] and "estimates" not in tool[
            "input_schema"]["required"]


def test_THE_LINE_F040_the_estimates_follow_any_reply_and_an_empty_list_adds_nothing():
    answer = {"not_built": ["send a message"], "estimates": ["delta and gamma from a pricing model, not quoted Greeks"]}
    said = sc.with_not_built("Draws delta and gamma.", answer)
    assert said.startswith("Draws delta and gamma.") and "Not included: send a message." in said
    assert "Estimates, not read values: delta and gamma from a pricing model, not quoted Greeks." in said
    assert sc.with_not_built("Draws the high.", {"not_built": [], "estimates": []}) == "Draws the high."


def test_THE_DOOR_F040_a_reply_the_door_writes_says_what_the_program_draws():
    said = sjs.door_reply(PROGRAM)
    assert said.startswith("Here is the indicator.") and "Top (a line)" in said and "over the candles" in said
    assert "Your chart runs it now" not in said


def test_AT_THE_JS_LANE_F040_the_last_attempt_ships_the_door_reply_and_the_estimates(js_model):
    est = ["delta from a pricing model"]
    js_model["answers"] += [{**_program(PROGRAM, reply=""), "estimates": est},
                            {**_program(PROGRAM, reply=""), "estimates": est}]
    r = sjs.js_turn("plot the high", user_id="u1", chart=DAILY, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1")
    assert r["ok"] is True and r["reply"].startswith("Here is the indicator. What it draws over the candles")
    assert "Estimates, not read values: delta from a pricing model." in r["reply"]


# ── F118 / F001 / F063: the rules every lane reads (`door_build_rules`; reach is railed by the every-lane test) ──

from api.services import door_build_rules as rules  # noqa: E402
from api.services import definition_conversation as dc  # noqa: E402


def test_AGREES_F118_the_pane_rule_is_said_once_per_lane_in_that_lanes_terms():
    assert rules.SCALE_PANE_RULE in rules.text("script")
    assert rules.SCALE_PANE_RULE not in rules.text("formula") and rules.SCALE_PANE_RULE not in rules.text("js")
    # the formula lane's own rule and the JavaScript contract say the same placement
    assert "the OTHER placement (an oscillator beside lines of price) is it a second indicator" in dc.SAME_PANE_RULE
    contract = (ROOT / "api" / "data" / "script_lane_contract.md").read_text(encoding="utf-8")
    assert "an oscillator (RSI, a 0 to 100 reading) belongs in `'own'`" in contract.replace("\r\n", "\n")
    assert "unless the member asks for it there" in rules.SCALE_PANE_RULE


def test_THE_RULE_F001_klinger_is_per_bar_volume_force_never_a_running_total():
    k = rules.KLINGER_RULE
    for piece in ("never from a running total of signed volume", "high + low + close",
                  "EMA(volume force, 34) - EMA(volume force, 55)", "EMA(KVO, 13)"):
        assert piece in k, piece
    assert all(r.count("KLINGER") <= 1 for r in rules.RULES) and sum("KLINGER" in r for r in rules.RULES) == 1


def test_THE_RULE_F063_direction_words_bind_the_side():
    d = rules.DIRECTION_RULE
    assert "(close - SMA 10) / SMA 10, highest first, where it is above zero" in d
    assert "never its absolute value" in d and "Only a request with no direction" in d


def test_THE_RULES_the_three_are_build_rules_the_pine_lane_reads():
    for r in (rules.SCALE_PANE_RULE, rules.KLINGER_RULE, rules.DIRECTION_RULE):
        assert r in rules.RULES and r in rules.text("script")
    for r in (rules.KLINGER_RULE, rules.DIRECTION_RULE):
        assert r in rules.text("formula") and r in rules.text("js")


# ── at the lanes: the namespaced name said, the JavaScript run repaired / hinted (QuickJS) ───────────────────────

def test_AT_THE_PINE_LANE_F025_a_name_the_list_lacks_ships_with_the_line(conv, clean_env, model, lane):
    odd = WHOLE.replace("isGap = low > high[1]", "isGap = low > high[1] and ta.someNewerCall(close) > 0")
    client = model([_writes(odd)])
    r = _turn(conv)
    assert r["ok"] is True and len(client.calls) == 1 and r["script"]["pine"] == odd
    assert "UCT could not confirm `ta.someNewerCall` as Pine built-in;" in r["reply"]


BROKEN = PROGRAM.replace("return { top: bar.high }", "return { top: widthOfGap(bar.high) }")
RSI_ON_PRICE = PROGRAM.replace("return { top: bar.high }", "return { top: bar.ta.rsi('close', 14) }")


def test_AT_THE_JS_LANE_F025_a_program_that_throws_is_repaired_then_refused(js_model):
    _qjs()
    js_model["answers"] += [_program(BROKEN), _program(PROGRAM)]
    r = sjs.js_turn("plot the high", user_id="u1", chart=DAILY, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1")
    assert r["ok"] is True and r["script"]["source"] == PROGRAM and len(js_model["messages"]) == 2
    js_model["answers"] += [_program(BROKEN), _program(BROKEN)]
    r = sjs.js_turn("plot the high", user_id="u1", chart=DAILY, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1")
    assert r["ok"] is False and "script" not in r


def test_AT_THE_JS_LANE_F118_an_oscillator_over_the_candles_is_hinted_once(js_model):
    _qjs()
    own = RSI_ON_PRICE.replace("pane: 'price'", "pane: 'own'")
    js_model["answers"] += [_program(RSI_ON_PRICE), _program(own)]
    r = sjs.js_turn("show me the RSI line too", user_id="u1", chart=DAILY, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1")
    assert r["ok"] is True and r["script"]["source"] == own and "[js:scale]" in str(js_model["messages"][1][-1])
    # a hint, never a refusal: the same answer twice ships as it stands
    js_model["answers"] += [_program(RSI_ON_PRICE), _program(RSI_ON_PRICE)]
    r = sjs.js_turn("show me the RSI line too", user_id="u1", chart=DAILY, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1")
    assert r["ok"] is True and r["script"]["source"] == RSI_ON_PRICE


# ══ the frontier set on the local rig (two more models missed these: the door's to say) ══════════════════════════

from api.services import data_catalogue as cat  # noqa: E402
from api.services import named_indicators as ni  # noqa: E402
from tests.test_p2_truth_server import emits, empty_view, env  # noqa: E402,F401


# ── F022: an answer cut at the output limit is said to be cut, and repaired ──────────────────────────────────────

def _cut(fragment, tokens=8192):
    return _B(content=[_B(type="tool_use", id="tu_1", name=dc.TOOL_NAME, input=fragment)], stop_reason="max_tokens",
              usage=_B(input_tokens=300, output_tokens=tokens))


SMA_LINE = env(0, [{"op": "create", "name": "SMA 20", "placement": "price", "outputs": [
    {"key": "sma", "label": "SMA 20", "tree": {"type": "call", "name": "sma", "args": [
        {"type": "series", "name": "close"}, {"type": "num", "value": 20}]}}]}], reply="A 20 bar average of the close.")


def test_AT_THE_FORMULA_LANE_F022_a_cut_answer_is_repaired_as_a_cut(conv, clean_env, model):
    client = model([_cut({"row": 4, "col": 2, "text": "Oct"}), emits(SMA_LINE)])
    r = conv.converse("a 20 day average", user_id="u1", view=empty_view(0))
    assert r["ok"] is True and len(client.calls) == 2
    told = str(client.calls[1]["messages"][-1]["content"])
    assert "stopped at the output limit (8,192 tokens written)" in told and "ONE compact formula" in told


def test_CONTROL_F022_a_whole_answer_is_never_called_cut(conv, clean_env, model):
    client = model([emits(SMA_LINE)])
    r = conv.converse("a 20 day average", user_id="u1", view=empty_view(0))
    assert r["ok"] is True and len(client.calls) == 1


def test_THE_LINE_F025_a_cut_script_answer_is_said_to_be_cut_in_both_script_lanes():
    cut = _B(stop_reason="max_tokens", usage=_B(output_tokens=4096))
    assert sc.cut_problem(cut).startswith("the answer stopped at the output limit (4,096 tokens written)")
    assert "Return the WHOLE program again" in sc.cut_problem(cut, "program")
    assert sc.cut_problem(_B(stop_reason="tool_use", usage=_B(output_tokens=4096))) is None


def test_AT_THE_PINE_LANE_F025_a_cut_answer_is_repaired_even_when_it_parses(conv, clean_env, model, lane):
    cut = _writes(WHOLE)
    cut.stop_reason = "max_tokens"
    client = model([cut, _writes(WHOLE)])
    r = _turn(conv)
    assert r["ok"] is True and len(client.calls) == 2
    assert "stopped at the output limit" in client.calls[1]["messages"][-1]["content"][0]["content"]


# ── F052 / F074 / F049 / F020 / F116: the rules ────────────────────────────────────────────────────────────────

def test_THE_RULE_F052_the_ichimoku_shift_is_the_checked_entrys_own():
    e = ni.entry("ichimoku_cloud")
    ahead = ni.number_text(ni.defaults(e)["ahead"])
    span_a = next(ni.formula_at(o["formula"], ni.defaults(e)) for o in e["outputs"] if o["key"] == "span_a")
    assert f"SHIFTED FORWARD {ahead} bars" in rules.ICHIMOKU_RULE and span_a in rules.ICHIMOKU_RULE
    assert "the 25 bars of cloud ahead of the last bar are not drawn: say so" in rules.ICHIMOKU_RULE
    assert rules.ICHIMOKU_RULE in rules.RULES


def test_THE_RULES_the_local_rig_rules_reach_their_lanes():
    for r in (rules.LABEL_RULE, rules.VOLATILITY_UNITS_RULE, rules.ICHIMOKU_RULE):
        assert all(r in rules.text(lane) for lane in ("formula", "js", "script"))
    assert rules.WEEKS_RULE in rules.text("js") and rules.WEEKS_RULE in rules.text("script")
    assert rules.WEEKS_RULE not in rules.text("formula")             # the formula lane says it in its own terms
    assert "a 10-week moving average is tf(sma(close, 10), " in dc.system_prompt()
    assert rules.COMPLETED_PERIOD_RULE in rules.text("formula")
    assert rules.COMPLETED_PERIOD_RULE not in rules.text("js") and rules.COMPLETED_PERIOD_RULE not in rules.text("script")


def test_THE_RULE_F074_a_label_ask_is_built_never_offered():
    assert "never answered with an offer or a question about its form" in rules.LABEL_RULE
    assert "say in the reply which form was picked" in rules.LABEL_RULE


def test_THE_RULE_F116_a_higher_timeframe_read_is_the_last_completed_period():
    t = rules.COMPLETED_PERIOD_RULE
    assert "the last COMPLETED week or month, never the one still forming" in t and "calculation timeframe" in t


def test_THE_FACT_F049_the_implied_volatility_read_says_its_unit():
    means = next(r["means"] for r in cat.index(None)["reads"] if r["ticker"] == "EV-FIV-D0")
    assert means == "the latest daily at-the-money implied volatility, annualised, in percent"
    assert "sqrt(252) times 100" in rules.VOLATILITY_UNITS_RULE and "EV-FIV-D0" in rules.VOLATILITY_UNITS_RULE


# ── F044: a spread is a quote, and UCT holds none: only a high-low ESTIMATE ──────────────────────────────────────────────────

@pytest.mark.parametrize("words, families", [
    ("bid ask spread in cents every minute", ["quote_spread"]),
    ("plot the bid/ask spread", ["quote_spread"]),
    ("the spread between the bid and ask", ["quote_spread"]),
    ("cumulative delta from the bid and ask", ["order_flow"]),            # CONTROL: order flow keeps its stand-in
    ("bid ask spread and cumulative delta", ["order_flow", "quote_spread"]),
    ("a calendar spread of two funds", []),
])
def test_THE_CATALOGUE_F044_a_spread_stand_in_is_a_high_low_estimate(words, families):
    got = cat.impossible_asked(words)
    assert sorted(f["id"] for f in got) == families
    for f in got:
        if f["id"] == "quote_spread":
            # its ONE stand-in is a high-low spread ESTIMATE (re-review N4b), never the order-flow split
            assert "high and low" in f["stand_in"] and "estimate" in f["stand_in"]
            assert "close-location" not in f["stand_in"] and "measures none of them" in f["real"]
    assert "a bid-ask spread has ONE stand-in, a spread estimate from each bar's high and low" in cat.STAND_IN_RULE
    assert "never offer it, name it or label it as one" in cat.STAND_IN_RULE


# ── matrix pilot: a pronoun whose noun is in the same request is that noun, even on an empty chart ─────────────────

def test_THE_RULE_a_same_request_pronoun_is_its_noun_in_every_lane():
    r = rules.SAME_REQUEST_PRONOUN_RULE
    assert "even on an empty chart" in r and "build it" in r
    assert "only when the request names nothing it could refer to" in r
    assert all(r in rules.text(lane) for lane in ("formula", "js", "script"))


def test_THE_RULE_a_held_series_is_read_never_rebuilt_in_every_lane():
    r = rules.HELD_SERIES_RULE
    assert "READ, NEVER REBUILT FROM ITS INPUTS" in r and "McClellan" in r
    assert "only when the member asks for their own calculation" in r and "may differ from UCT's published series" in r
    assert all(r in rules.text(lane) for lane in ("formula", "js", "script"))


def test_THE_RULE_a_named_series_not_served_is_never_swapped_in_silence_in_every_lane():
    r = rules.UNSERVED_SWAP_RULE
    assert "NEVER SWAPPED IN SILENCE" in r and "say by name that it is not served right now" in r
    assert "counts the SAME thing" in r and "20-day EMA is never a count above their 20-day simple average" in r
    assert "build nothing in its place" in r
    assert all(r in rules.text(lane) for lane in ("formula", "js", "script"))
