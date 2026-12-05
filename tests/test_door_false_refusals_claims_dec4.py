"""⭐⭐ (2026-12-04) FALSE REFUSALS AND FALSE CLAIMS, MEASURED ON A VERIFY RUN AND A FRONTIER RUN (prod 9e14a5412d).

Each fix gives the model facts and rules, repairs where it can, and never cuts a member's build. Texts are paraphrased:

1. (T077) A GATE THAT READ ONE TREE. Volume coloured up/down "against the previous close" keeps close[1] in the colour
   states of the plain volume output; the prior-value gate read only that output's own tree and refused a right build.
   It now reads every tree that decides how the output is drawn (`_trees_about`).
2. (a sealed follow-up) AN UNASKED RENAME REFUSED A BUILDABLE EDIT. The rename is now taken out by the door, the edit
   ships, and the door says the name was kept (`mend_output_renames`; railed in test_converse_output_rename_guard.py).
3. (T149) A DRAFT SENT AS THE ANSWER, TWICE. A primary line left at 0, a call left empty, a reply "placeholder" then
   "Working draft.", and an unknown name read as a series. The draft's parts are now named with what finishes each
   (`stub_parts`, a soft `envelope:stub-answer`); a constant made the primary beside a VISIBLE computed line is re-pointed
   (`mend_constant_primary`); an unknown name is answered with the indicator's own keys (`unknown_name_repair`).
4. (a sealed run) A COMPOUND ASK OFFERED THE BARE BUILT-IN. A requested part read POSITIVELY (a joined noun, a joined
   condition, a computation the planner reads) makes it the member's own build; a benchmark, a ticker, a timeframe, a
   number or a polite word never does (review of #3869, B2: a closed word list over-reached).
5. (T265 / T277) A REFUSAL BLAMED ON THE ENGINE, OFFERING A CHART UCT DOES NOT SERVE. An index outside the US and an
   exchange's own crypto feed are catalogue FACTS handed to every lane with their rule (`markets_not_served`); nothing
   refuses by regex (review of #3869, B3).
6. (a sealed follow-up) A REMOVAL THE REPLY CLAIMED AND THE PATCH NEVER MADE. A removal verb with a DISPLAY as its
   object, over a patch that removes nothing drawn from a view that drew something, is sent back with what is still
   drawn; on the last attempt the build ships and the reply is corrected (`check_removal_claims`, soft; `REMOVAL_RULE`).

No paid calls: every model call is a scripted stub.
"""
from __future__ import annotations

import json

import pytest

from api.services import data_catalogue
from api.services import definition_conversation as dc
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    call, conv, emits, empty_view, env, model, num, op, out, view,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CLOSE, OPEN, HIGH, LOW, VOLUME = ({"type": "series", "name": n} for n in ("close", "open", "high", "low", "volume"))
DAILY = {"sym": "NVDA", "tf": "D"}


def back(x, k=1):
    return {"type": "offset", "value": k, "args": [x]}


# ── 1. the prior-value gate reads every tree that draws the output (T077) ──────────────────────────────────────────

def volume_coloured(up_when, down_when):
    return env(0, [
        {"op": "create", "name": "Volume up and down", "placement": "pane", "primary": "vol",
         "outputs": [{"key": "vol", "label": "Volume", "tree": VOLUME},
                     {"key": "spike", "label": "Spike", "hidden": True,
                      "tree": op(">", VOLUME, back(call("highest", VOLUME, num(10))))}]},
        {"op": "set_style", "output": "vol", "style": "histogram"},
        {"op": "set_color_states", "output": "vol", "states": [{"color": "#089981", "when": up_when},
                                                                 {"color": "#F23645", "when": down_when}],
         "otherwise": "#787B86"},
    ], assumptions=[{"text": "Up and down days are measured against the previous close.", "output": "vol"}],
        reply="Volume bars are green on up days and red on down days.")


def test_THE_FINDING_a_previous_close_in_the_colour_states_answers_the_assumption():
    answer = volume_coloured(op(">", CLOSE, back(CLOSE)), op("<", CLOSE, back(CLOSE)))
    dc.check_prior_reads(answer, "colour volume bars up/down", DAILY)       # passes: close[1] is in the states


def test_CONTROL_an_assumption_of_the_previous_close_over_trees_of_the_current_bar_only_is_still_refused():
    answer = volume_coloured(op(">", CLOSE, OPEN), op("<", CLOSE, OPEN))
    with pytest.raises(dc._Refused) as got:
        dc.check_prior_reads(answer, "colour volume bars up/down", DAILY)
    assert got.value.gate == "envelope:prior-as-current"


def test_CONTROL_REVIEW_S2_an_assumption_about_the_whole_change_still_reads_only_the_labelled_lines():
    """(T117) "the last finished day's values" with no output named, over a change where NOTHING reads an earlier value
    (its lines nor its colours: 2026-12-04, T077's colour states are read for the whole change too), is refused."""
    answer = volume_coloured(op(">", CLOSE, OPEN), op("<", CLOSE, OPEN))
    answer["assumptions"] = [{"text": "Pivots use the last finished day's high and low."}]
    answer["ops"][0]["outputs"][1]["tree"] = op(">", VOLUME, num(1000))    # every LINE reads only the current bar
    with pytest.raises(dc._Refused) as got:
        dc.check_prior_reads(answer, "pivot points", DAILY)
    assert got.value.gate == "envelope:prior-as-current"


def test_the_trees_about_an_output_are_its_own_its_states_and_the_output_its_rule_follows():
    states = volume_coloured(op(">", CLOSE, back(CLOSE)), op("<", CLOSE, back(CLOSE)))
    by_key = {"vol": VOLUME, "spike": {"type": "num", "value": 1}}
    assert len(dc._trees_about(states, "vol", by_key)) == 3                  # its tree and two states
    rule = env(1, [{"op": "set_color_rule", "output": "vol", "rule": "condition", "when": "spike"}])
    assert dc._trees_about(rule, "vol", by_key) == [VOLUME, {"type": "num", "value": 1}]


# ── 3. a draft is named part by part; an unknown name is answered with the indicator's keys (T149) ────────────────

def draft(reply, primary_tree=None, extra=()):
    gap = op(">", OPEN, back(HIGH))
    outputs = [{"key": "gapUp", "label": "Gap up day", "hidden": True, "tree": gap},
               *extra,
               {"key": "reclaim", "label": "Closed above the gap day's high within 3 days",
                "tree": primary_tree or num(0)}]
    return env(0, [{"op": "create", "name": "Gap up reclaim", "placement": "price", "primary": "reclaim",
                    "outputs": outputs}], reply=reply)


@pytest.mark.parametrize("reply", ["placeholder", "Working draft.", "draft", "WIP", "to be filled in"])
def test_THE_FINDING_a_placeholder_reply_is_told_to_finish_each_part_of_the_draft(reply):
    with pytest.raises(dc._Refused) as got:
        dc.check_envelope(draft(reply), 0, empty_view(0))
    assert got.value.gate == "envelope:reply-placeholder"
    assert "'reclaim'" in got.value.detail and "PRIMARY line" in got.value.detail and "constant 0" in got.value.detail


def test_THE_FINDING_a_draft_with_a_real_sounding_reply_is_still_sent_back():
    with pytest.raises(dc._Refused) as got:
        dc._refuse_a_stub_answer(draft("This marks gap ups that closed above the gap day's high within three days."),
                                 "gap ups that closed above the gap day's high")
    assert got.value.gate == "envelope:stub-answer" and got.value.gate in dc.SOFT_GATES
    assert "applied exactly as it is sent" in got.value.detail and "'reclaim'" in got.value.detail


LEVEL = env(0, [{"op": "create", "name": "150 cross", "placement": "price", "primary": "lvl",
                 "outputs": [{"key": "lvl", "label": "Level", "tree": num(150)},
                             {"key": "x", "label": "Crosses above", "tree": op(">", CLOSE, num(150))}]}],
            reply="A line at 150 with a mark where the close crosses it.")


def test_CONTROL_REVIEW_S1_a_level_line_beside_its_crosses_is_never_a_draft():
    assert dc.stub_parts(LEVEL, "a line at 150 and mark where close crosses it") == []
    assert dc.stub_parts(LEVEL) == []                       # (a visible computed line: re-pointed, never a draft part)
    mended, did = dc.mend_constant_primary(LEVEL, "draw a level and mark the crosses")
    assert did and mended["ops"][0]["primary"] == "x" and mended["ops"][0]["outputs"] == LEVEL["ops"][0]["outputs"]
    same, did = dc.mend_constant_primary(LEVEL, "a line at 150 and mark where close crosses it")
    assert not did and same == LEVEL                        # the member named 150: the constant is the request


def test_REVIEW_S1_at_the_door_a_level_made_primary_beside_its_crosses_is_re_pointed_in_one_call(conv, clean_env, model):
    client = model([emits(LEVEL)])
    r = conv.converse("draw a level and mark the crosses", user_id="u1", view=empty_view(0), chart=DAILY)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))
    assert r["envelope"]["ops"][0]["primary"] == "x" and dc.MEND_CONSTANT_PRIMARY in (r["usage"].get("mended") or "")


def test_REVIEW_S1_on_the_last_attempt_a_draft_ships_with_the_doors_line(conv, clean_env, model):
    stub = draft("This marks gap ups that closed above the gap day's high within three days.")
    model([emits(stub), emits(stub)])
    r = conv.converse("gap ups that closed above the gap day's high within 3 days", user_id="u1",
                      view=empty_view(0), chart=DAILY)
    assert r["ok"] is True and "envelope:stub-answer" in (r.get("softened") or []), (r.get("gate"), r.get("reason"))
    reply = r["envelope"]["reply"]
    assert "may be unfinished" in reply and "Closed above the gap day's high within 3 days" in reply, reply
    for internal in ("ops[", "outputs[", "PRIMARY", "stand-in", "tree"):     # (re-review N3) never internal text
        assert internal not in reply, (internal, reply)


def test_an_empty_call_is_named_with_what_finishes_it():
    parts = dc.stub_parts(env(0, [{"op": "create", "name": "x", "placement": "pane",
                                    "outputs": [{"key": "a", "tree": call("rsi")}]}]))
    assert parts and "rsi() is called with no arguments" in parts[0]


@pytest.mark.parametrize("answer", [
    env(0, [{"op": "create", "name": "Line", "placement": "price", "outputs": [{"key": "l", "tree": num(100)}]}],
        reply="A line at 100."),
    env(0, [{"op": "create", "name": "RSI", "placement": "pane", "primary": "r",
             "outputs": [{"key": "r", "tree": call("rsi", CLOSE, num(14))}, {"key": "mid", "tree": num(50)}]}],
        reply="RSI 14 with a line at 50."),
])
def test_CONTROL_a_constant_that_is_the_request_is_no_draft(answer):
    dc.check_envelope(answer, 0, empty_view(0))
    assert dc.stub_parts(answer) == []


def test_THE_FINDING_an_unknown_name_is_answered_with_the_closest_output_and_how_to_read_it():
    said = dc.unknown_name_repair("'gapUpRef' is not one of close, high", ["gapUp", "gapHigh", "reclaim"], [])
    assert "'gapUp'" in said and '{"type":"series","name":"gapUp"}' in said and "exactly as declared" in said


def test_at_the_envelope_check_an_unknown_name_is_answered_with_the_indicators_own_key():
    answer = env(0, [{"op": "create", "name": "RSI cross", "placement": "pane", "primary": "rsiVal",
                      "outputs": [{"key": "rsiVal", "tree": call("rsi", CLOSE, num(14))},
                                  {"key": "hot", "tree": op(">", {"type": "series", "name": "rsiValue"}, num(70))}]}],
                 reply="RSI 14 and where it is above 70.")
    with pytest.raises(dc._Refused) as got:
        dc.check_envelope(answer, 0, empty_view(0))
    assert got.value.gate == "schema:name" and "'rsiVal'" in got.value.detail, got.value.detail


def test_CONTROL_a_name_far_from_every_key_lists_the_keys_and_a_reason_of_another_shape_is_left_alone():
    said = dc.unknown_name_repair("'zzz' is not one of a", ["gapUp"], ["risk"])
    assert "gapUp, risk" in said
    assert dc.unknown_name_repair("a different reason", ["gapUp"]) == "a different reason"


def test_at_the_door_the_draft_gets_its_precise_repair_and_the_finished_indicator_ships(conv, clean_env, model):
    finished = draft("Marks gap ups that closed above the gap day's high within three days.",
                     primary_tree=op("&&", op("<=", call("barssince", {"type": "series", "name": "gapUp"}, num(3)),
                                              num(3)),
                                     op(">", CLOSE, call("valuewhen", {"type": "series", "name": "gapUp"}, HIGH,
                                                         num(300)))))
    client = model([emits(draft("Working draft.")), emits(finished)])
    r = conv.converse("gap ups that closed above the gap day's high within 3 days", user_id="u1",
                      view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 2 and r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "PRIMARY line" in json.dumps(client.calls[1]["messages"])


# ── 4. a compound ask: a requested part, read positively, is the member's own build (a sealed run) ───────────────

@pytest.mark.parametrize("words", [
    "atr bands and the macd", "atr bands that flash when price pierces them", "dollar volume colored by sector strength",
    "chaikin oscillator with divergence arrows", "dollar volume with a 50 day average",
    "dollar volume where it doubles",
])
def test_THE_FINDING_a_joined_part_or_condition_is_the_members_own_build(words):
    u = dc.understand_turn(words, DAILY)
    assert u.get("built_in") is None and u.get("customised_built_in"), (words, u.get("built_in"))


#: (review of #3869, B2) every phrasing the closed word list flipped to a custom build
NEVER_A_PART = [
    "uct rs line vs qqq", "uct relative strength versus the S&P 500", "ATR bands on NVDA", "atr bands for SPY",
    "atr bands on the 1 hour", "atr bands 4h", "atr bands 15 min", "atr bands intraday", "I'd like ATR bands",
    "atr bands thx", "give me some atr bands", "atr bands set to 21", "enable atr bands", "turn on atr bands",
    "insert atr bands", "make me atr bands", "add two atr bands", "slap on atr bands", "atr bands overlaid on the candles",
    "historical volatility 10 day lookback", "HV 20", "hist volatility",
    "ma envelope 10 percent",
    "add the RS line where the RSI used to be", "same as when they were on my old chart",
    # (review of #3886) a unit of the built-in's own number is its bare name too
    "dollar volume in millions",
]
#: ⭐⭐ (2026-12-04 sealed run, round 6, coordinator's ruling) MORE THAN THE BARE NAME IS THE MODEL'S DECISION. These were
#: held to the one-tap offer because no positive reader found a part in them. The shortcut is now for a request that is
#: essentially the name (`bare_built_in_request`); for these the model decides, told the built-in's parts and settings
#: and to offer it only if it covers everything asked (`built_in_facts`). They are not called parts: they are words a
#: rule cannot settle, and the model may still offer the built-in for any of them.
MORE_THAN_THE_NAME = [
    # (re-review of #3869, N1) a "where" / "once" / "when" with no event, and a verb the built-in owns
    "put dollar volume in the pane where the volume is",
    "add rs rating once the chart loads", "atr bands that change with volatility", "rs phases that highlight leaders",
    "uct rs exit warnings that mark the warnings",
    # (#3869 follow-up) an event needs an indicator or price subject, and a present one
    "add dollar volume when the market closes", "show atr bands once I hit refresh",
    "atr bands, where the bands touched last week",
]


@pytest.mark.parametrize("words", NEVER_A_PART)
def test_CONTROL_REVIEW_B2_a_benchmark_ticker_timeframe_number_or_polite_word_is_never_a_part(words):
    u = dc.understand_turn(words, DAILY)
    assert not u.get("customised_built_in"), (words, u.get("customised_built_in"))


@pytest.mark.parametrize("words", MORE_THAN_THE_NAME)
def test_ROUND6_more_than_the_bare_name_is_the_models_decision_never_the_shortcut(words):
    u = dc.understand_turn(words, DAILY)
    assert u.get("built_in") is None and u.get("customised_built_in"), (words, u.get("built_in"))
    assert dc.built_in_facts(u["customised_built_in"]).count("use_built_in") == 2      # the facts and the rule


@pytest.mark.parametrize("words", [
    # (review of #3876) a past or -ing event, a ticker, and the built-in's own reading as the subject
    "atr bands, mark days when price closed above the upper band", "atr bands, alert when price crossed the upper band",
    "atr bands when NVDA closes above the upper band", "rs rating where the rating goes above 90",
    "historical volatility when hv crosses 40", "bollinger %b when %b is above 1",
    "uct rs line when the rs line makes a new high",
])
def test_REVIEW_3876_a_rule_on_an_event_is_never_offered_the_bare_built_in(words):
    u = dc.understand_turn(words, DAILY)
    assert u.get("built_in") is None and u.get("house_built_in") is None, (words, u.get("built_in"))


def test_CONTROL_the_closed_word_list_is_gone():
    assert not hasattr(dc, "words_beyond_built_in") and not hasattr(dc, "_COVERED_WORDS")


# ── 5. a market UCT serves no bars for is a FACT for the lanes, never a refusal (T265 / T277) ─────────────────────

@pytest.mark.parametrize("words, kind", [
    ("hang seng index", "an index outside the US (its own level)"),
    ("plot the nikkei 225", "an index outside the US (its own level)"),
    ("coinbase premium index btc", "an exchange's own crypto feed"),
    ("binance btc funding rate", "an exchange's own crypto feed"),
])
def test_THE_FINDING_the_market_is_a_fact_every_lane_is_handed_with_its_rule(words, kind):
    assert [m["kind"] for m in data_catalogue.markets_not_served(words)] == [kind]
    note = data_catalogue.markets_not_served_notes(words)["markets_not_served"]
    assert note["rule"] == data_catalogue.MARKETS_NOT_SERVED_RULE and "never offer" in note["rule"]
    facts = data_catalogue.script_lane_facts(words)
    assert kind in facts and "never blame the formula or script engine" in facts


@pytest.mark.parametrize("words", [
    "hang seng index", "coinbase premium index btc", "FXI relative strength vs the Hang Seng", "plot DAX",
    "CAC 40 vs SPY", "I trade BTC on Coinbase, add a 20 EMA",
])
def test_THE_REVIEW_B3_no_regex_refuses_a_market_the_model_decides(words):
    assert dc.unheld_market_turn(words) is None
    assert data_catalogue.unheld_markets(words) == []       # the door's own refusal is for currency pairs and futures


@pytest.mark.parametrize("words", [
    "iShares nikkei 225 ETF", "ftse 100 etf", "hang seng index etf", "hang seng index fund", "euro stoxx 50 etf",
    "VEA vanguard ftse developed markets etf", "I trade BTC on Coinbase, add a 20 EMA",
    "I asked Gemini for a BTC indicator", "Coinbase Stock vs BTC", "bitcoin price", "the 20 EMA",
])
def test_CONTROL_a_fund_that_tracks_an_index_or_an_exchange_in_passing_names_no_market(words):
    assert data_catalogue.markets_not_served(words) == []


def test_CONTROL_N2_a_bare_capitalised_name_that_is_a_us_ticker_uct_serves_names_no_market(monkeypatch):
    """(#3869 follow-up) DAX is also a US-listed ETF: exempt only because the symbol universe serves it."""
    monkeypatch.setattr(data_catalogue, "_served_us_ticker", lambda w: w.upper() == "DAX")
    assert data_catalogue.markets_not_served("plot DAX with a 20 ema") == []
    assert data_catalogue.markets_not_served("DAX index") != []          # its own word: the index


@pytest.mark.parametrize("words", ["plot the FTSE 100", "KOSPI with a 50 sma", "CAC 40 vs SPY"])
def test_FOLLOWUP_a_capitalised_index_that_is_no_served_ticker_is_still_named(words, monkeypatch):
    monkeypatch.setattr(data_catalogue, "_served_us_ticker", lambda w: w.upper() in ("DAX", "CAC"))
    assert [m["kind"] for m in data_catalogue.markets_not_served(words)] == ["an index outside the US (its own level)"]


def test_a_capitalised_index_with_its_own_word_is_still_the_index():
    assert [m["kind"] for m in data_catalogue.markets_not_served("DAX index")] == ["an index outside the US (its own level)"]


def test_the_formula_turn_carries_the_fact_in_its_notes(conv, clean_env, model):
    client = model([emits(env(0, [], disposition="unsupported",
                              reply="UCT does not carry the Hang Seng's own level, so nothing was built."))])
    conv.converse("hang seng index", user_id="u1", view=empty_view(0), chart=DAILY)
    assert "markets_not_served" in json.dumps(client.calls[0]["messages"])


def test_CONTROL_the_futures_and_currency_refusal_is_unchanged():
    assert "Commitments of Traders" in data_catalogue.market_refusal(data_catalogue.unheld_markets("ES futures"))


# ── 6. a removal the reply claims is one the patch makes (a sealed follow-up) ─────────────────────────────────────

def two_colour_view():
    price = out("line", call("ema", CLOSE, num(21)), label="EMA 21", type_="series")
    price["presentation"]["colorRule"] = {"rule": "states"}
    helper = out("up", op(">", CLOSE, call("ema", CLOSE, num(21))), label="Above", type_="condition")
    helper["presentation"]["hidden"] = True
    v = view(1, [price, helper], name="EMA 21")
    v["definition"]["placement"] = "price"
    return v


CLAIMS_REMOVED = "I removed the two-colour display, so the line is one colour now."


@pytest.mark.parametrize("ops", [
    [{"op": "remove_output", "output": "up"}],                                # only the hidden helper
    [{"op": "set_style", "output": "line", "width": 2}],                      # nothing removed at all
])
def test_THE_FINDING_a_removal_claimed_over_a_patch_that_removes_nothing_drawn_is_sent_back(ops):
    with pytest.raises(dc._Refused) as got:
        dc.check_removal_claims(env(1, ops, reply=CLAIMS_REMOVED), two_colour_view())
    assert got.value.gate == "envelope:removal-unmade"
    assert "'ema 21' with its colours by state" in got.value.detail.lower() and "states []" in got.value.detail


def test_FOLLOWUP_a_display_hidden_for_now_is_a_claim():
    assert dc.removal_claims({"reply": "The dots are hidden for now."}) == ["The dots are hidden for now."]
    # CONTROL (review of #3876): hidden for a timeframe is a rule of where it draws, never a removal
    assert dc.removal_claims({"reply": "The dots are hidden for the weekly chart only."}) == []


@pytest.mark.parametrize("ops, reply", [
    ([{"op": "set_color_states", "output": "line", "states": []}], CLAIMS_REMOVED),
    ([{"op": "set_color_rule", "output": "line", "rule": "none"}], CLAIMS_REMOVED),
    ([{"op": "remove_output", "output": "line"}], "I removed the EMA line."),
    ([{"op": "set_style", "output": "line", "width": 2}], "If you want the colours removed, say so."),
    # (a removal verb over a display, in an offer: the clause's own condition makes it no claim)
    ([{"op": "set_style", "output": "line", "width": 2}],
     "If I removed the colours, the line would be one colour: say so if you want that."),
    ([{"op": "set_style", "output": "line", "width": 2}], "The line is thicker now."),
])
def test_CONTROL_a_real_removal_an_offer_or_no_claim_passes(ops, reply):
    dc.check_removal_claims(env(1, ops, reply=reply), two_colour_view())


@pytest.mark.parametrize("reply", [
    "It marks where the close dropped below the 50-day.", "It marks bars that took out the prior high.",
    "It marks where price cleared the 52-week high.", "I dropped the RSI length to 10.",
    "I removed the volume condition.",
    # (re-review of #3869, F1) "hidden divergence" is a trading term; "hidden when" is a rule; "nothing was removed"
    "Added hidden divergence arrows.", "Arrows mark hidden divergences on the line.",
    "Labels are hidden when the line is flat.", "The colours stay; nothing was removed from the line.",
])
def test_CONTROL_REVIEW_B4_a_trading_verb_or_a_setting_is_no_removal_claim(reply):
    assert dc.removal_claims({"reply": reply}) == []
    dc.check_removal_claims(env(1, [{"op": "set_style", "output": "line", "width": 2}], reply=reply),
                            two_colour_view())


@pytest.mark.parametrize("ops", [
    [{"op": "remove_clause", "clause": "up#0"}],
    [{"op": "set_output_tree", "output": "up", "tree": op(">", CLOSE, num(1))}],
])
def test_CONTROL_REVIEW_B4_a_condition_taken_out_or_a_line_rewritten_is_an_honest_removal(ops):
    dc.check_removal_claims(env(1, ops, reply="I removed the colours from the volume condition."), two_colour_view())


def test_CONTROL_REVIEW_B4_a_fresh_build_on_an_empty_view_is_never_judged():
    build = env(0, [{"op": "create", "name": "x", "placement": "price", "outputs": [{"key": "a", "tree": CLOSE}]}],
                reply="I removed the shading from the old version and drew the close line.")
    dc.check_removal_claims(build, empty_view(0))


def test_on_the_last_attempt_the_build_ships_and_the_reply_says_what_is_still_drawn(conv, clean_env, model):
    fake = env(1, [{"op": "remove_output", "output": "up"}], reply=CLAIMS_REMOVED)
    client = model([emits(fake), emits(fake)])
    r = conv.converse("take the two colours off", user_id="u1", view=two_colour_view(), chart=DAILY)
    assert len(client.calls) == 2 and r["ok"] is True and r["envelope"]["ops"], (r.get("gate"), r.get("reason"))
    assert "envelope:removal-unmade" in (r.get("softened") or []) or "removal-unmade" in json.dumps(r.get("usage"))
    reply = r["envelope"]["reply"]
    assert "I removed the two-colour display" not in reply and "Still drawn after this change" in reply, reply
    assert "states []" in json.dumps(client.calls[1]["messages"])


def test_the_instructions_say_how_to_remove_what_is_drawn(conv):
    prompt = conv.system_prompt()
    assert dc.REMOVAL_RULE in prompt and "TO REMOVE WHAT IS DRAWN, REMOVE WHAT DRAWS IT" in prompt
