"""⭐⭐ (2026-12-02) GENERAL CAUSES FOUND BY A FRESH, NEVER-SEEN VARIETY SET (the dev split only).

Each fix is a mechanism, never one request's answer. The texts below are paraphrases (the repo is public):

1. THE CHART'S TIMEFRAME WAS NEVER SAID. On a weekly chart "the last 52 weeks" became 251 bars (about five years); on a
   5 minute chart "yesterday's close" became close[1] (the bar five minutes earlier). Every turn now carries the chart's
   timeframe as a fact (`chart_turn_notes`: `this_chart`), and the instructions say to count lengths in those bars.
2. THE DOOR UNDERRATED ITS OWN VOCABULARY. "Make the ATR 14, keep the rest" on a Keltner Channel was refused because
   kcUpper ties the EMA's length to its range's; "move that alert to 10 and add one under -5" was refused as one alert
   per line, and neither half was done. The instructions now say: several alerts per output (cancel_request clears the
   pending ones), a formula function is a shorthand written out from its parts when one number changes, and the
   doable part is always built.
3. A DENIAL OF "ONLY THE FIRST" IS NOT A FIRST-ONLY CLAIM ("every bar is marked, not just the first of a run"). Held
   by `first_claim_clauses` on master; railed here with the variety set's shapes, at the door, in one call.
4. (client) the dock adds the kept name and labels only into the room the door's patch leaves under the op cap
   (`authoringSession.js::opsRoom`, railed in `readableName.test.js`).
5. "THE PRIOR DAY'S HIGH" IS ONE DAILY READ. tf(high[1], D) below a day is the day before yesterday; when the words
   name only the prior day the inner offset is taken out (`mend_prior_day_offset`).
"""
from __future__ import annotations

import json

import pytest

from api.services import definition_conversation as dc
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    call, conv, emits, empty_view, env, model, num, out, view,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CLOSE, HIGH, LOW, OPEN, VOLUME = ({"type": "series", "name": n} for n in ("close", "high", "low", "open", "volume"))
WEEKLY = {"sym": "TLT", "tf": "W"}
FIVE = {"sym": "SPY", "tf": "5"}
HOURLY = {"sym": "META", "tf": "60"}
DAILY = {"sym": "LLY", "tf": "D"}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def back(x, k=1):
    return {"type": "offset", "value": k, "args": [x]}


def daily(x):
    return {"type": "tf", "value": "D", "args": [x]}


def created(*trees, name="x", placement="price"):
    return env(0, [{"op": "create", "name": name, "placement": placement,
                    "outputs": [{"key": f"o{k}", "tree": t} for k, t in enumerate(trees)]}])


def first_tree(r):
    return r["envelope"]["ops"][0]["outputs"][0]["tree"]


# ── 1. the chart's timeframe, a fact of every turn ──────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("chart, said", [
    (WEEKLY, {"timeframe": "W", "one_bar": "one week", "a_year": "52 bars"}),
    (FIVE, {"timeframe": "5", "one_bar": "5 minutes", "a_session": "78 bars (regular hours)"}),
    (HOURLY, {"timeframe": "60", "one_bar": "60 minutes", "a_session": "about 6.5 bars (regular hours)"}),
    (DAILY, {"timeframe": "D", "one_bar": "one trading day", "a_year": "about 252 bars", "a_week": "5 bars"}),
    ({"sym": "X", "tf": "1D"}, {"timeframe": "D"}),
    ({"sym": "X", "tf": "M"}, {"timeframe": "M", "a_year": "12 bars"}),
])
def test_THE_FINDING_each_timeframe_is_said_as_what_one_bar_is_and_what_a_year_or_session_spans(chart, said):
    fact = dc.chart_turn_notes(chart)["this_chart"]
    for k, v in said.items():
        assert fact[k] == v, (chart, k, fact)


@pytest.mark.parametrize("chart", [FIVE, HOURLY])
def test_below_a_day_yesterday_is_a_daily_read_today_is_the_session_and_x1_is_the_bar_before(chart):
    fact = dc.chart_turn_notes(chart)["this_chart"]
    assert "tf(x, D)" in fact["yesterday"] and "no offset inside" in fact["yesterday"]
    assert "sessionOpen()" in fact["today"] and "sessionHigh()" in fact["today"]
    assert f"{chart['tf']} minutes earlier" in fact["previous_bar"] and "never yesterday" in fact["previous_bar"]


@pytest.mark.parametrize("chart", [None, {}, {"sym": "X"}, {"sym": "X", "tf": ""}, {"sym": "X", "tf": "Q"}, "D"])
def test_CONTROL_a_chart_that_does_not_say_its_timeframe_is_told_nothing(chart):
    assert dc.chart_turn_notes(chart) == {}


@pytest.mark.parametrize("chart, needle", [
    (WEEKLY, '"one_bar": "one week"'), (FIVE, '"previous_bar": "x[1] is the bar 5 minutes earlier'),
    (HOURLY, '"a_session": "about 6.5 bars'), (DAILY, '"a_year": "about 252 bars"'),
])
def test_the_turn_carries_the_fact_from_the_first_call(conv, clean_env, model, chart, needle):
    client = model([emits(created(call("sma", CLOSE, num(10))))])
    r = conv.converse("plot the 10 bar average of the close", user_id="u1", view=empty_view(0),
                      chart=chart)
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    first = client.calls[0]["messages"][0]["content"]
    assert '"this_chart"' in first and needle in first


def test_the_instructions_say_the_fact_and_to_count_in_its_bars(conv):
    prompt = conv.system_prompt()
    assert conv.THIS_CHART_RULE in prompt
    assert "`uct_language_notes.this_chart`" in prompt and "52 bars, never 252" in prompt


# ── 2. the door's own vocabulary ────────────────────────────────────────────────────────────────────────────────────

def test_the_instructions_say_several_alerts_a_shorthand_written_out_and_the_doable_part(conv):
    prompt = conv.system_prompt()
    for rule in (conv.SEVERAL_ALERTS_RULE, conv.SHORTHAND_RULE, conv.DOABLE_PART_RULE):
        assert rule in prompt
    assert "cancel_request" in conv.SEVERAL_ALERTS_RULE and "SEVERAL" in conv.SEVERAL_ALERTS_RULE
    assert "ema(close, 20) + 1.5 * atr(high, low, close, 14)" in conv.SHORTHAND_RULE


def test_two_alerts_on_one_line_after_clearing_the_pending_one_pass_the_door_in_one_call(conv, clean_env, model):
    pct = op("*", op("-", op("/", CLOSE, call("sma", CLOSE, num(200))), num(1)), num(100))
    ops = [{"op": "cancel_request", "kind": "alert", "output": "pct"},
           {"op": "request_alert", "output": "pct", "condition": "cross_above", "threshold": 10},
           {"op": "request_alert", "output": "pct", "condition": "cross_below", "threshold": -5}]
    scripted = env(1, ops, reply="The alert now fires above 10, and a second one fires below -5.")
    client = model([emits(scripted)])
    v = view(1, [out("pct", pct, label="Distance from 200 SMA", type_="series")], name="Distance from 200 SMA")
    r = conv.converse("move that alert to 10 and add another under -5", user_id="u1", view=v, chart=DAILY)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))
    assert [o["op"] for o in r["envelope"]["ops"]] == ["cancel_request", "request_alert", "request_alert"]


def test_a_keltner_band_written_out_with_its_own_atr_passes_the_shape_checks():
    mid = call("ema", CLOSE, num(20))
    atr = call("atr", HIGH, LOW, CLOSE, num(14))
    upper = op("+", mid, op("*", num(1.5), atr))
    lower = op("-", mid, op("*", num(1.5), atr))
    answer = created(upper, mid, lower)
    answer["reply"] = "The bands are now the 20 EMA plus and minus 1.5 times the 14 ATR."
    assert dc.check_formula_shapes(answer, "make the atr 14 long and keep the rest", DAILY, final=True,
                                   softened=[]) == answer


# ── 3. a denial of "only the first" is no first-only claim ──────────────────────────────────────────────────────────

SPIKE = op(">=", VOLUME, op("*", num(3), call("sma", VOLUME, num(20))))


@pytest.mark.parametrize("said", [
    "Each bar with volume at least three times its 20 day average gets a dot, not merely the first of a cluster.",
    "A dot goes on every qualifying bar rather than only the first of a streak.",
    "Every spike bar is flagged (not just the first one in a row).",
    "The marker shows on all spike bars and not only on the first.",
])
def test_THE_FINDING_a_denial_of_only_the_first_is_no_claim(said):
    assert dc.first_claim_clauses(said) == []


def test_CONTROL_a_plain_first_only_claim_is_still_one():
    assert dc.first_claim_clauses("Only the first spike bar of each cluster gets a dot.")


def test_a_build_that_marks_every_spike_and_says_so_with_a_denial_passes_in_one_call(conv, clean_env, model):
    answer = created(SPIKE)
    answer["ops"].append({"op": "set_marker", "output": "o0", "shape": "circle", "position": "belowBar"})
    answer["assumptions"] = [{"output": "o0", "text": "Every bar at three times the average is marked, not just the "
                                                    "first of a run."}]
    answer["reply"] = ("A dot marks each bar whose volume is at least three times its 20 day average. If you would "
                       "rather mark only the first bar of a cluster, say so.")
    client = model([emits(answer)])
    r = conv.converse("dot the bars where volume is three times its 20 day average", user_id="u1",
                      view=empty_view(0), chart=DAILY)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))


# ── 5. the prior day's value inside a daily read takes no offset ────────────────────────────────────────────────────

ABOVE_PDH = op(">", CLOSE, daily(back(HIGH)))


@pytest.mark.parametrize("words", [
    "flag hourly closes above the prior day's high", "close over yesterday's high", "a dot when price clears PDH",
    "close above the previous session's high", "close above the last finished day's high",
])
def test_THE_FINDING_the_prior_day_inside_a_daily_read_loses_its_inner_offset(words):
    mended, did = dc.mend_prior_day_offset(created(ABOVE_PDH), words, HOURLY)
    assert did is True
    assert mended["ops"][0]["outputs"][0]["tree"] == op(">", CLOSE, daily(HIGH))


def test_every_such_read_of_the_change_is_mended_together():
    mended, did = dc.mend_prior_day_offset(created(daily(back(HIGH)), daily(back(LOW))), "plot PDH and PDL", FIVE)
    assert did is True
    assert [o["tree"] for o in mended["ops"][0]["outputs"]] == [daily(HIGH), daily(LOW)]


@pytest.mark.parametrize("answer, words, chart, why", [
    (created(ABOVE_PDH), "flag closes above the prior day's high", DAILY, "a daily chart: x[1] IS yesterday there"),
    (created(ABOVE_PDH), "flag closes above the prior day's high", WEEKLY, "not below a day"),
    (created(ABOVE_PDH), "close above the high of the day before yesterday", HOURLY, "an earlier day is named"),
    (created(ABOVE_PDH), "close above the high from two sessions ago", HOURLY, "an earlier day is named"),
    (created(ABOVE_PDH), "close above the prior 2 days' high", HOURLY, "an earlier span is named"),
    (created(ABOVE_PDH), "close above the previous bar's high", HOURLY, "the words never name a day"),
    (created(op("-", daily(CLOSE), daily(back(CLOSE)))), "yesterday's change", HOURLY,
     "a plain daily read beside it: the offset is a deliberate second day"),
    (created(op("-", daily(OPEN), daily(back(CLOSE)))), "yesterday's opening gap", HOURLY,
     "a plain daily read beside it: the offset is a deliberate second day"),
    (created(op(">", CLOSE, daily(back(HIGH, 2)))), "close above the prior day's high", HOURLY, "an offset of 2"),
    (created(op(">", CLOSE, back(daily(HIGH)))), "close above the prior day's high", HOURLY,
     "the offset is outside the read"),
])
def test_CONTROL_what_the_mend_leaves_alone(answer, words, chart, why):
    assert dc.mend_prior_day_offset(answer, words, chart) == (answer, False), why


def test_at_the_door_the_mended_read_ships_in_one_call_and_is_recorded(conv, clean_env, model):
    client = model([emits(created(ABOVE_PDH))])
    r = conv.converse("mark when the hourly close is above the prior day's high", user_id="u1",
                      view=empty_view(0), chart=HOURLY)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))
    assert first_tree(r) == op(">", CLOSE, daily(HIGH))
    assert conv.MEND_PRIOR_DAY_OFFSET in json.dumps(r.get("usage") or {}), r.get("usage")
