"""⭐⭐ (2026-12-04) FALSE REFUSALS AND FALSE CLAIMS, MEASURED ON A VERIFY RUN AND A FRONTIER RUN (prod 9e14a5412d).

Each fix gives the model facts and rules, repairs where it can, and never cuts a member's build. Texts are paraphrased:

1. (T077) A GATE THAT READ ONE TREE. Volume coloured up/down "against the previous close" keeps close[1] in the colour
   states of the plain volume output; the prior-value gate read only that output's own tree and refused a right build.
   It now reads every tree that decides how the output is drawn (`_trees_about`).
2. (a sealed follow-up) AN UNASKED RENAME REFUSED A BUILDABLE EDIT. The rename is now taken out by the door, the edit
   ships, and the door says the name was kept (`mend_output_renames`; railed in test_converse_output_rename_guard.py).
3. (T149) A DRAFT SENT AS THE ANSWER, TWICE. A primary line left at 0, a call left empty, a reply "placeholder" then
   "Working draft.", and an unknown name read as a series. The draft's parts are now named with what finishes each
   (`stub_parts`, `envelope:stub-answer`), and an unknown name is answered with the indicator's own keys
   (`unknown_name_repair`).
4. (a sealed run) A COMPOUND ASK OFFERED THE BARE BUILT-IN. The built-in route now fails toward building: one word that
   is neither the built-in's own nor a way of asking for it is the member's own build (`words_beyond_built_in`).
5. (T265 / T277) A REFUSAL BLAMED ON THE ENGINE, OFFERING A CHART UCT DOES NOT SERVE. An index outside the US and an
   exchange's own crypto feed are catalogue facts now (`data_catalogue.unheld_markets`): refused by the door, with the
   data's reason and no chart offered; the script lanes are told the same fact.
6. (a sealed follow-up) A REMOVAL THE REPLY CLAIMED AND THE PATCH NEVER MADE. When the reply says something was removed
   and the patch removes nothing drawn, the model is told what is still drawn and how to remove it; on the last attempt
   the build ships and the reply is corrected (`check_removal_claims`, a soft wording gate; `REMOVAL_RULE`).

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


def test_THE_FINDING_a_draft_with_a_real_sounding_reply_is_still_a_draft():
    with pytest.raises(dc._Refused) as got:
        dc.check_envelope(draft("This marks gap ups that closed above the gap day's high within three days."), 0,
                          empty_view(0))
    assert got.value.gate == "envelope:stub-answer"
    assert "applied exactly as it is sent" in got.value.detail and "'reclaim'" in got.value.detail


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


# ── 4. a compound ask fails toward building (a sealed run) ────────────────────────────────────────────────────────

@pytest.mark.parametrize("words", [
    "atr bands and the macd", "atr bands that flash when price pierces them", "historical volatility percentile rank",
    "dollar volume colored by sector strength", "chaikin oscillator with divergence arrows",
])
def test_THE_FINDING_a_word_the_built_in_does_not_own_is_the_members_own_build(words):
    u = dc.understand_turn(words, DAILY)
    assert u.get("built_in") is None and u.get("customised_built_in"), (words, u.get("built_in"))


@pytest.mark.parametrize("words", [
    "atr bands", "add atr bands 14 2", "can you add the rs rating to my chart please", "plot historical volatility 20",
    "put dollar volume on my chart", "uct rs rating in a lower pane", "% from ma using simple moving average",
    "historical volatility using the standard deviation of log returns",
])
def test_CONTROL_asking_placing_and_its_own_words_keep_the_built_in(words):
    u = dc.understand_turn(words, DAILY)
    assert u.get("built_in") is not None and not u.get("customised_built_in"), (words, u.get("customised_built_in"))


def test_the_words_beyond_are_the_ones_nothing_covers():
    e = dc.named_indicators.entry("builtin_atr_bands")
    assert dc.words_beyond_built_in("add the ATR bands 14 and 2 in a lower pane please", e) == []
    assert dc.words_beyond_built_in("ATR bands that flash red", e) == ["flash", "red"]


# ── 5. a market UCT serves no bars for is the data's refusal, with no chart offered (T265 / T277) ─────────────────

@pytest.mark.parametrize("words, kind", [
    ("hang seng index", "an index outside the US"),
    ("plot the nikkei 225", "an index outside the US"),
    ("dax index with its 200 day average", "an index outside the US"),
    ("coinbase premium index btc", "an exchange's own crypto feed"),
    ("binance btc funding rate", "an exchange's own crypto feed"),
])
def test_THE_FINDING_an_index_outside_the_us_or_an_exchanges_feed_is_refused_by_the_door_with_the_datas_reason(
        words, kind):
    assert [m["kind"] for m in data_catalogue.unheld_markets(words)] == [kind]
    r = dc.unheld_market_turn(words)
    assert r is not None and r["ok"] is False and r["gate"] == dc.UNHELD_MARKET_GATE
    reason = r["reason"]
    assert reason.startswith("UCT does not serve price bars for") and "script" not in reason.lower()
    assert "chart of that" not in reason or "no chart" in reason.lower()


@pytest.mark.parametrize("words", [
    "VEA vanguard ftse developed markets etf", "coinbase stock vs btc", "plot COIN with a btc overlay", "bitcoin price",
    "SPY vs the dax etf", "the 20 EMA",
])
def test_CONTROL_a_us_fund_or_stock_and_the_crypto_uct_serves_are_never_held(words):
    assert data_catalogue.unheld_markets(words) == []


def test_the_script_lanes_are_told_the_fact_and_never_to_offer_a_chart_of_it():
    facts = data_catalogue.script_lane_facts("hang seng index")
    assert "an index outside the US" in facts and "never offer to open or plot it on a chart" in facts
    assert data_catalogue.script_lane_facts("the 20 EMA") == ""


def test_CONTROL_the_futures_and_currency_refusal_keeps_its_positioning_line():
    assert "Commitments of Traders" in data_catalogue.market_refusal(data_catalogue.unheld_markets("ES futures"))
    assert "Commitments of Traders" not in data_catalogue.market_refusal(data_catalogue.unheld_markets("hang seng index"))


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


@pytest.mark.parametrize("ops, reply", [
    ([{"op": "set_color_states", "output": "line", "states": []}], CLAIMS_REMOVED),
    ([{"op": "set_color_rule", "output": "line", "rule": "none"}], CLAIMS_REMOVED),
    ([{"op": "remove_output", "output": "line"}], "I removed the EMA line."),
    ([{"op": "set_style", "output": "line", "width": 2}], "If you want the colours removed, say so."),
    ([{"op": "set_style", "output": "line", "width": 2}], "The line is thicker now."),
])
def test_CONTROL_a_real_removal_an_offer_or_no_claim_passes(ops, reply):
    dc.check_removal_claims(env(1, ops, reply=reply), two_colour_view())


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
