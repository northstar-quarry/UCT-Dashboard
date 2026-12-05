"""⭐⭐ (2026-12-04 re-measure, round 6 lane A) T077 STILL BLOCKED, AND REPLIES THAT SAID NOTHING.

1. (T077) Volume coloured green on a higher close, red on a lower one and blue on a pocket pivot: every comparison lived
   in `set_color_states`, and the assumption ("measured against the previous close") named NO output, so the prior-value
   gate read only the labelled lines and blocked a right build. The whole change's colour states are read now
   (`_colour_trees`), and an assumption's sentence is SOFT: on the last attempt the build ships with it cut. A label that
   names an earlier value ("Prev Day High") stays hard.
2. (T042 / T149) Two builds shipped with no reply at all. A missing reply is written by the door from the build's own
   facts (its name, its visible lines, what it marks); an EMPTY one is sent back while a call is left, and written by the
   door on the last attempt (`mend_empty_reply`).

Texts are paraphrased. No paid calls: every model call is a scripted stub.
"""
from __future__ import annotations

import json

import pytest

from api.services import definition_conversation as dc
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    call, conv, emits, empty_view, env, model, num, op,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CLOSE, OPEN, HIGH, LOW, VOLUME = ({"type": "series", "name": n} for n in ("close", "open", "high", "low", "volume"))
DAILY = {"sym": "NVDA", "tf": "D"}
ASKED = "colour the volume bars up and down and mark the big days"


def back(x, k=1):
    return {"type": "offset", "value": k, "args": [x]}


def coloured_volume(up, down, assumption="Up and down days are measured against the previous close.", reply="ok"):
    e = env(0, [
        {"op": "create", "name": "Volume up down", "placement": "pane", "primary": "vol",
         "outputs": [{"key": "vol", "label": "Volume", "tree": VOLUME},
                     {"key": "big", "label": "Big day", "hidden": True,
                      "tree": op(">", VOLUME, num(5000000))}]},          # (today's bar only: the colours decide)
        {"op": "set_style", "output": "vol", "style": "histogram"},
        {"op": "set_color_states", "output": "vol",
         "states": [{"color": "#2962FF", "when": {"type": "series", "name": "big"}},
                    {"color": "#089981", "when": up}, {"color": "#F23645", "when": down}],
         "otherwise": "#787B86"},
    ], assumptions=[{"text": assumption}])                       # (T077: the assumption names no output)
    if reply is not None:
        e["reply"] = "Volume bars are green on up days and red on down days, blue on big days." if reply == "ok" else reply
    return e


# ── 1. T077 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_THE_FINDING_a_previous_close_in_the_colour_states_answers_an_assumption_that_names_no_output():
    dc.check_prior_reads(coloured_volume(op(">", CLOSE, back(CLOSE)), op("<", CLOSE, back(CLOSE))), ASKED, DAILY)


def test_at_the_door_the_t077_shape_ships_in_one_call(conv, clean_env, model):
    client = model([emits(coloured_volume(op(">", CLOSE, back(CLOSE)), op("<", CLOSE, back(CLOSE))))])
    r = conv.converse(ASKED, user_id="u1", view=empty_view(0), chart=DAILY)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))


def test_CONTROL_a_previous_close_assumption_over_a_change_that_reads_only_today_is_still_sent_back():
    with pytest.raises(dc._Refused) as got:
        dc.check_prior_reads(coloured_volume(op(">", CLOSE, OPEN), op("<", CLOSE, OPEN)), ASKED, DAILY)
    assert got.value.gate == "envelope:prior-as-current" and got.value.soft == {
        "cut": ["Up and down days are measured against the previous close."]}


def test_on_the_last_attempt_the_build_ships_with_the_assumption_sentence_cut(conv, clean_env, model):
    wrong = coloured_volume(op(">", CLOSE, OPEN), op("<", CLOSE, OPEN))
    client = model([emits(wrong), emits(wrong)])
    r = conv.converse(ASKED, user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 2 and r["ok"] is True and r["envelope"]["ops"], (r.get("gate"), r.get("reason"))
    assert "envelope:prior-as-current" in (r.get("softened") or [])
    assert "previous close" not in json.dumps(r["envelope"].get("assumptions") or [])


def test_a_label_that_names_an_earlier_value_is_sent_back_then_ships_with_the_door_saying_what_it_reads(conv, clean_env, model):
    """(T117, round 6: the gate is SOFT EVERYWHERE) "Prev Day High" drawn from today's high is sent back while a call is
    left; on the last attempt it ships, and the door's own sentence says the line reads each bar's own value, so the
    name is never left standing as a claim. (It used to end the turn with nothing.)"""
    lie = env(0, [{"op": "create", "name": "Prior day", "placement": "price",
                   "outputs": [{"key": "pdh", "label": "Prev Day High", "tree": HIGH}]}], reply="The prior day's high.")
    client = model([emits(lie), emits(lie)])
    r = conv.converse("plot the prior day's high", user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 2 and r["ok"] is True and r["envelope"]["ops"], (r.get("gate"), r.get("reason"))
    assert "envelope:prior-as-current" in (r.get("softened") or [])
    assert dc.PRIOR_LABEL_NOTE.format(label="Prev Day High") in r["reply"]


def test_CONTROL_a_label_that_names_an_earlier_value_is_still_sent_back_before_the_last_attempt():
    lie = env(0, [{"op": "create", "name": "Prior day", "placement": "price",
                   "outputs": [{"key": "pdh", "label": "Prev Day High", "tree": HIGH}]}])
    with pytest.raises(dc._Refused) as got:
        dc.check_prior_reads(lie, "plot the prior day's high", DAILY)
    assert got.value.gate == "envelope:prior-as-current" and "Prev Day High" in got.value.soft["note"]
    right = env(0, [{"op": "create", "name": "Prior day", "placement": "price",
                     "outputs": [{"key": "pdh", "label": "Prev Day High", "tree": back(HIGH)}]}])
    dc.check_prior_reads(right, "plot the prior day's high", DAILY)          # an earlier read: nothing to say


def test_the_gate_is_a_soft_one_for_its_sentence_only():
    assert "envelope:prior-as-current" in dc.SOFT_GATES


# ── 2. a reply that says nothing (T042 / T149) ────────────────────────────────────────────────────────────────────

def marked(reply):
    e = env(0, [
        {"op": "create", "name": "Gap up reclaim", "placement": "price", "primary": "go",
         "outputs": [{"key": "go", "label": "Closed above the gap high", "tree": op(">", CLOSE, back(HIGH))}]},
        {"op": "set_marker", "output": "go", "shape": "arrowUp", "position": "belowBar"},
    ])
    if reply is not None:
        e["reply"] = reply
    return e


def test_THE_FINDING_a_missing_reply_is_written_by_the_door_from_the_builds_own_facts(conv, clean_env, model):
    client = model([emits(marked(None))])
    r = conv.converse("mark gap ups that reclaim the gap high", user_id="u1", view=empty_view(0), chart=DAILY)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))
    reply = r["envelope"]["reply"]
    assert "Gap up reclaim" in reply and "Closed above the gap high" in reply, reply
    assert dc.MEND_EMPTY_REPLY in (r["usage"].get("mended") or "")


@pytest.mark.parametrize("blank", ["", "   "])
def test_THE_FINDING_an_empty_reply_is_sent_back_while_a_call_is_left(conv, clean_env, model, blank):
    client = model([emits(marked(blank)), emits(marked("Arrows under each bar that closes above the gap high."))])
    r = conv.converse("mark gap ups that reclaim the gap high", user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 2 and r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "`reply` is empty" in json.dumps(client.calls[1]["messages"])
    assert r["envelope"]["reply"].startswith("Arrows under each bar")


def test_on_the_last_attempt_an_empty_reply_is_written_by_the_door(conv, clean_env, model):
    client = model([emits(marked("")), emits(marked(""))])
    r = conv.converse("mark gap ups that reclaim the gap high", user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 2 and r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "Gap up reclaim" in r["envelope"]["reply"] and "Closed above the gap high" in r["envelope"]["reply"]


def test_CONTROL_the_door_writes_only_facts_of_the_build_and_never_over_a_reply():
    said, mended = dc.mend_empty_reply(marked(None))
    assert mended and said["reply"].startswith("Built “Gap up reclaim”")
    assert "It marks the bars where “Closed above the gap high” is true." in said["reply"]
    kept, again = dc.mend_empty_reply(marked("My own words."))
    assert not again and kept["reply"] == "My own words."
    left, not_yet = dc.mend_empty_reply(marked(""), final=False)
    assert not not_yet and left["reply"] == ""                  # (sent back by the gate while a call is left)


# ── 4. the replay guard fires only on the same patch ────────────────────────────────────────────────────────────────

S = lambda n: {"type": "series", "name": n}  # noqa: E731
ONE_CLAUSE = {"op": "add_clause", "output": "go", "clause": op(">", VOLUME, call("sma", VOLUME, num(50)))}
OTHER_CLAUSE = {"op": "add_clause", "output": "go", "clause": op(">", CLOSE, call("sma", CLOSE, num(50)))}


def test_THE_FINDING_a_different_clause_is_never_the_patch_the_app_refused():
    refused = {"envelope": env(0, [ONE_CLAUSE]), "errors": ["clause:x: no"]}
    assert dc.replays_refused_patch([OTHER_CLAUSE], refused, {"ops": [ONE_CLAUSE]}) is False
    lengths = {**ONE_CLAUSE, "clause": op(">", VOLUME, call("sma", VOLUME, num(20)))}
    assert dc.replays_refused_patch([lengths], refused, {"ops": [ONE_CLAUSE]}) is False     # one number differs
    assert dc.replays_refused_patch([ONE_CLAUSE, OTHER_CLAUSE], refused, {"ops": [ONE_CLAUSE]}) is False


def test_the_same_patch_byte_for_byte_or_in_another_spelling_is_a_replay():
    refused = {"envelope": env(0, [ONE_CLAUSE]), "errors": ["clause:x: no"]}
    assert dc.replays_refused_patch([ONE_CLAUSE], refused, None) is True
    spelt = json.loads(json.dumps(ONE_CLAUSE).replace("50", "50.0"))
    assert dc.replays_refused_patch([dict(reversed(list(spelt.items())))], refused, None) is True
    assert dc.replays_refused_patch([], refused, {"ops": [ONE_CLAUSE]}) is False      # no patch: nothing replayed
    assert dc.replays_refused_patch(None, refused, {"ops": [ONE_CLAUSE]}) is False


def test_the_guard_reads_the_models_own_patch_never_the_doors_mended_one():
    """A patch the model changed can be mended by the door back into the one the app refused: the model is never
    blamed for the door's edit (the guard reads `own_ops`, taken before any mend)."""
    import inspect
    src = inspect.getsource(dc._converse_turn)
    assert "replays_refused_patch(own_ops, refused_by_browser, replayed[0])" in src
    assert 'envelope.get("ops") == replayed[0].get("ops")' not in src


# ── 5. a benchmark script built on the benchmark's own chart ────────────────────────────────────────────────────────

from api.services import pine_authoring as pa  # noqa: E402
from api.services import script_conversation as sc  # noqa: E402
from tests.test_p2_truth_server import _B  # noqa: E402

SPY_CHART = {"sym": "SPY", "tf": "D"}
RS_SCRIPT = ('//@version=5\nindicator("RS vs SPY", overlay=false)\nbench = input.symbol("SPY", "Benchmark")\n'
             'b = request.security(bench, timeframe.period, close)\nplot(close / b * 100, "RS")\n')
RS_WORDS = "Show a label with this stock's relative strength against SPY, for any chart"


def pine_writes(pine, reply="The RS line against SPY, with a label of its value."):
    answer = {"disposition": "script", "reply": reply, "name": "RS vs SPY", "pine": pine, "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_s", name=sc.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def test_THE_FINDING_a_benchmark_named_by_its_ticker_is_asked_for_on_the_benchmarks_own_chart():
    assert pa.other_read_asked(RS_WORDS, RS_SCRIPT, SPY_CHART) == (pa.OTHER_READ_ASKED, [])
    assert pa.other_read_asked(RS_WORDS, RS_SCRIPT, {"sym": "NVDA", "tf": "D"}) == (pa.OTHER_READ_ASKED, [])


def test_CONTROL_the_charts_own_symbol_nobody_named_is_still_not_asked_for():
    own = RS_SCRIPT.replace('input.symbol("SPY", "Benchmark")', "syminfo.tickerid")
    assert pa.other_read_asked("Show a label with the close", own, SPY_CHART)[0] == pa.OTHER_READ_NOT_ASKED
    typed = RS_SCRIPT.replace('input.symbol("SPY", "Benchmark")', '"SPY"')
    assert pa.other_read_asked("Show a label with the close", typed, SPY_CHART)[0] == pa.OTHER_READ_NOT_ASKED


@pytest.fixture
def lane(monkeypatch):
    monkeypatch.setenv(sc.SCRIPT_ENABLED_ENV, "admin")


def test_at_the_door_the_script_converts_in_one_call_and_says_it_draws_flat_on_spy(conv, clean_env, model, lane):
    client = model([pine_writes(RS_SCRIPT)])
    r = conv.converse(RS_WORDS, user_id="u1", view=empty_view(0), chart=SPY_CHART, admin=True,
                      accepts=["note.by", "offer", "script"])
    assert r["ok"] is True and len(client.calls) == 1 and r["script"]["pine"] == RS_SCRIPT, (r.get("gate"), r.get("reason"))
    assert dc.CHART_IS_BENCHMARK_LINE.format(sym="SPY") in r["reply"]


def test_CONTROL_on_any_other_chart_no_flat_line_is_said(conv, clean_env, model, lane):
    model([pine_writes(RS_SCRIPT)])
    r = conv.converse(RS_WORDS, user_id="u1", view=empty_view(0), chart={"sym": "NVDA", "tf": "D"}, admin=True,
                      accepts=["note.by", "offer", "script"])
    assert r["ok"] is True and "draws flat" not in r["reply"]


def test_a_formula_relative_to_spy_built_on_spy_says_it_draws_flat_there(conv, clean_env, model):
    rs = op("/", CLOSE, {"type": "sym", "value": "SPY", "args": [CLOSE]})
    e = env(0, [{"op": "create", "name": "RS vs SPY", "placement": "pane", "outputs": [{"key": "rs", "tree": rs}]}],
            reply="The RS line against SPY.")
    model([emits(e)])
    r = conv.converse("relative strength line vs SPY", user_id="u1", view=empty_view(0), chart=SPY_CHART)
    assert r["ok"] is True and r["reply"].endswith(dc.CHART_IS_BENCHMARK_LINE.format(sym="SPY"))
    assert r["envelope"]["reply"] == r["reply"]
    model([emits(e)])
    other = conv.converse("relative strength line vs SPY", user_id="u1", view=empty_view(0), chart=DAILY)
    assert "draws flat" not in other["reply"]                         # (control: NVDA's chart)


def test_the_flat_line_is_said_only_for_the_charts_own_symbol_read_by_name():
    assert dc.chart_is_benchmark_line(["SPY"], {"sym": "AMEX:SPY"}) == dc.CHART_IS_BENCHMARK_LINE.format(sym="SPY")
    assert dc.chart_is_benchmark_line(["QQQ"], SPY_CHART) == ""
    assert dc.chart_is_benchmark_line(["SPY"], None) == "" and dc.chart_is_benchmark_line([], SPY_CHART) == ""


def _sym(t):
    return {"type": "sym", "value": t, "args": [CLOSE]}


def _one(tree):
    return env(0, [{"op": "create", "name": "x", "placement": "pane", "outputs": [{"key": "a", "tree": tree}]}],
               reply="Built it.")


#: (review of #3886, B3) builds that READ the chart's symbol by name and are relative to nothing: never "draws flat"
NOT_RELATIVE = {
    "SPY above its 50-day SMA": op(">", _sym("SPY"), call("sma", _sym("SPY"), num(50))),
    "RSI of SPY": call("rsi", _sym("SPY"), num(14)),
    "QQQ / SPY ratio": op("/", _sym("QQQ"), _sym("SPY")),
}


@pytest.mark.parametrize("words", sorted(NOT_RELATIVE))
def test_REVIEW_B3_a_build_that_only_reads_the_charts_symbol_says_nothing_of_flat(conv, clean_env, model, words):
    assert dc.relative_symbols(_one(NOT_RELATIVE[words])) == []
    model([emits(_one(NOT_RELATIVE[words]))])
    r = conv.converse(words, user_id="u1", view=empty_view(0), chart=SPY_CHART)
    assert r["ok"] is True and "draws flat" not in r["reply"], (r.get("gate"), r.get("reason"))


def test_REVIEW_B3_relative_means_the_charts_own_bars_over_or_minus_that_symbol():
    assert dc.relative_symbols(_one(op("/", CLOSE, _sym("SPY")))) == ["SPY"]
    assert dc.relative_symbols(_one(op("*", op("-", CLOSE, _sym("SPY")), num(100)))) == ["SPY"]
    assert pa.relative_symbols(RS_SCRIPT) == ["SPY"]
    assert pa.relative_symbols('x = request.security("SPY", "D", ta.rsi(close, 14))\nplot(x)\n') == []
    from api.services import script_js_conversation as sjs
    assert sjs.relative_symbols("const spy = bar.symbol('SPY', 'close'); bar.plot('rs', bar.close / spy)") == ["SPY"]
    assert sjs.relative_symbols("bar.plot('r', bar.symbol('SPY', 'close'))") == []
    assert sjs.relative_symbols("const spy = bar.symbol('SPY', 'close'); bar.plot('r', spy)") == []   # held, never divided


def test_REVIEW_B3_a_pine_script_that_reads_spys_rsi_on_spy_says_nothing_of_flat(conv, clean_env, model, lane):
    rsi = ('//@version=5\nindicator("SPY RSI", overlay=false)\nr = request.security("SPY", timeframe.period, '
           'ta.rsi(close, 14))\nplot(r, "RSI")\n')
    model([pine_writes(rsi, reply="SPY's RSI, with a label of its value.")])
    r = conv.converse("Show a label with SPY's RSI", user_id="u1", view=empty_view(0), chart=SPY_CHART, admin=True,
                      accepts=["note.by", "offer", "script"])
    assert r["ok"] is True and "draws flat" not in r["reply"], (r.get("gate"), r.get("reason"))


# ── 6. the built-in shortcut is for the bare name; anything more is the model's decision ───────────────────────────

from api.services import named_indicators as ni  # noqa: E402

BARE = ["UCT RS line vs QQQ", "ATR bands on NVDA", "HV 20", "add ATR Bands (20, 2.5) in a pane below please",
        "historical volatility 20 day on the weekly", "can you add my UCT RS line against SPY on the daily, thanks",
        "show $nvda ATR Bands 14 x 2",
        # (review of #3886) units, an index benchmark and a purpose are the bare name too
        "plot dollar volume in millions", "uct rs line vs the nasdaq", "atr bands asap", "ATR bands for swing trading"]
COMPOUND = ["ATR bands, and give the upper one a glow so I can see it", "UCT RS line vs QQQ plus how many days since its high",
            "ATR bands but make the upper one thicker", "historical volatility next to its one year median"]


@pytest.mark.parametrize("words", BARE)
def test_CONTROL_the_bare_name_with_settings_ticker_timeframe_and_polite_words_keeps_the_shortcut(words):
    u = dc.understand_turn(words, DAILY)
    assert not u.get("customised_built_in"), (words, u.get("customised_built_in"))


@pytest.mark.parametrize("words", COMPOUND)
def test_THE_FINDING_a_compound_ask_no_reader_names_is_never_the_shortcut(words):
    u = dc.understand_turn(words, DAILY)
    assert u.get("built_in") is None, (words, u.get("built_in"))


@pytest.mark.parametrize("words", [COMPOUND[0], COMPOUND[2]])
def test_THE_FINDING_a_compound_ask_no_part_reader_sees_goes_to_the_model_with_the_built_ins_facts(words):
    """No positive reader names a part in these (`asks_beyond_built_in` is False): before round 6 they got the one-tap
    offer of the bare built-in. They are more than the bare name, so the model decides."""
    assert dc.asks_beyond_built_in(words, ni.entry("builtin_atr_bands")) is False
    assert dc.understand_turn(words, DAILY).get("customised_built_in") == "builtin_atr_bands"


def test_the_model_is_told_the_built_ins_parts_settings_and_the_rule():
    said = dc.built_in_facts("builtin_bollinger_percent_b")
    assert "Bollinger %B draws" in said and "guide levels at 0, 1" in said and dc.BUILT_IN_DECISION_RULE in said
    assert dc.built_in_facts("not_an_entry") == "" and dc.built_in_facts(None) == ""
    request = sc._request_text("ATR bands with a glow", DAILY, built_in="builtin_atr_bands")
    assert dc.built_in_facts("builtin_atr_bands") in request
    assert dc.built_in_facts("builtin_atr_bands") not in sc._request_text("ATR bands with a glow", DAILY)
    assert "use_built_in" in sc.TOOL["input_schema"]["properties"]


def _decides(use, reply="ATR Bands covers that."):
    answer = {"disposition": "unsupported", "reply": reply, "not_built": [], **({"use_built_in": True} if use else {})}
    return _B(content=[_B(type="tool_use", id="tu_s", name=sc.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=40))


def test_when_the_model_says_the_built_in_covers_it_the_door_offers_it_with_what_the_call_cost(conv, clean_env, model, lane):
    client = model([_decides(True)])
    r = conv.converse(COMPOUND[0], user_id="u1", view=empty_view(0), chart=DAILY, admin=True,
                      accepts=["note.by", "offer", "script"], addable=["atrBands"])
    assert len(client.calls) == 1 and dc.BUILT_IN_DECISION_RULE in json.dumps(client.calls[0]["messages"])
    assert r["ok"] is True and r["turn"] == "offer" and r.get("offer") and r["answered_by"] == "model"
    assert r["cost_usd"] > 0 and r["attempts"] == 1


def test_CONTROL_when_the_model_builds_the_build_stands(conv, clean_env, model, lane):
    model([pine_writes('//@version=5\nindicator("ATR glow", overlay=true)\nplot(ta.atr(14))\n', reply="ATR bands with a glow.")])
    r = conv.converse(COMPOUND[0], user_id="u1", view=empty_view(0), chart=DAILY, admin=True,
                      accepts=["note.by", "offer", "script"], addable=["atrBands"])
    assert r["ok"] is True and r["turn"] == "script" and "offer" not in r


def test_CONTROL_the_bare_name_is_still_offered_with_no_model_call(conv, clean_env, model, lane):
    client = model([])
    r = conv.converse("ATR bands on NVDA", user_id="u1", view=empty_view(0), chart=DAILY, admin=True,
                      accepts=["note.by", "offer", "script"], addable=["atrBands"])
    assert client.calls == [] and r["turn"] == "offer"


def test_use_built_in_counts_only_for_the_built_in_the_turn_was_told_of():
    assert ni.built_in(ni.entry("builtin_atr_bands"))["indicator"] == "atrBands"
    import inspect
    src = inspect.getsource(sc.script_turn)
    assert 'if built_in and isinstance(answer, dict) and answer.get("use_built_in") is True and not prior:' in src


def test_a_house_terms_built_in_is_offered_for_its_bare_name_only():
    assert dc.understand_turn("mansfield relative strength", DAILY).get("house_built_in") is not None
    glow = dc.understand_turn("mansfield relative strength, and give it a glow so it stands out", DAILY)
    assert glow.get("house_built_in") is None


# ── review of #3886, B2: a part the door's readers SAW is never the model's to wave through ─────────────────────────

SEEN_PARTS = ["ATR bands that flash when price pierces them", "Plot ATR Bands in orange with dashed lines",
              "Bollinger %B with horizontal lines at 0.2 and 0.8"]


@pytest.mark.parametrize("words", SEEN_PARTS)
def test_REVIEW_B2_a_part_the_readers_saw_gives_the_model_no_built_in_to_offer(words):
    u = dc.understand_turn(words, DAILY)
    assert u.get("customised_built_in") and u.get("beyond_built_in") is True, (words, u.get("customised_built_in"))
    assert dc.customised_built_in_read(words, DAILY) == (u["customised_built_in"], True)


def test_REVIEW_B2_the_model_saying_the_built_in_covers_it_is_ignored_and_never_offered(conv, clean_env, model, lane):
    client = model([_decides(True)])
    r = conv.converse(SEEN_PARTS[0], user_id="u1", view=empty_view(0), chart=DAILY, admin=True,
                      accepts=["note.by", "offer", "script"], addable=["atrBands"])
    assert "use_built_in" not in json.dumps(client.calls[0]["messages"]) or dc.BUILT_IN_DECISION_RULE not in json.dumps(
        client.calls[0]["messages"])
    assert dc.BUILT_IN_DECISION_RULE not in json.dumps(client.calls[0]["messages"])
    assert r.get("turn") != "offer" and "offer" not in r


def test_REVIEW_the_key_only_carries_the_earlier_word_and_the_note_says_so(conv, clean_env, model):
    lie = env(0, [{"op": "create", "name": "Levels", "placement": "price",
                   "outputs": [{"key": "pdh", "label": "High", "tree": HIGH}]}], reply="Levels.")
    model([emits(lie), emits(lie)])
    r = conv.converse("plot the prior day's high", user_id="u1", view=empty_view(0), chart=DAILY)
    assert r["ok"] is True and dc.PRIOR_KEY_NOTE.format(label="High", key="pdh") in r["reply"]


def test_REVIEW_a_raw_patch_resent_on_a_later_attempt_of_the_repair_turn_is_a_replay(conv, clean_env, model):
    from tests.test_converse_browser_refusal import refusal, WORDS, LINE
    wrong = env(0, [{**LINE, "outputs": [{"key": "ema", "tree": call("no_such_function", CLOSE)}]}])
    with pytest.raises(dc._Refused):                                    # (the premise: the door refuses it on its own)
        dc.check_envelope(wrong, 0, empty_view(0))
    model([emits(wrong), emits(wrong)])
    r = conv.converse(WORDS, user_id="u1", view=empty_view(0), browser_refusal=refusal())
    assert r["ok"] is False and r.get("gate") == "envelope:replayed", (r.get("gate"), r.get("reason"))


def test_REVIEW_a_build_with_no_fill_in_setting_gets_no_cant_read_sentence():
    """(review of #3886 / #3887) the door's reply names a figure only the member has ONLY when the build holds one."""
    said, mended = dc.mend_empty_reply(marked(None))
    assert mended and "can't read" not in said["reply"] and "settings" not in said["reply"]
