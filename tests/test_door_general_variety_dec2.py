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
from tests.test_script_conversation import ACCEPTS, CHART, GOOD, lane, writes  # noqa: F401 -- `lane` is a fixture
from api.services import script_conversation as sc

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
    (FIVE, {"timeframe": "5", "one_bar": "5 minutes"}),
    (HOURLY, {"timeframe": "60", "one_bar": "60 minutes"}),
    (DAILY, {"timeframe": "D", "one_bar": "one trading day", "a_year": "about 252 bars", "a_week": "5 bars"}),
    ({"sym": "X", "tf": "1D"}, {"timeframe": "D"}),
    ({"sym": "X", "tf": "M"}, {"timeframe": "M", "a_year": "12 bars"}),
])
def test_THE_FINDING_each_timeframe_is_said_as_what_one_bar_is_and_what_a_year_or_session_spans(chart, said):
    fact = dc.chart_turn_notes(chart)["this_chart"]
    for k, v in said.items():
        assert fact[k] == v, (chart, k, fact)


@pytest.mark.parametrize("chart, count", [(FIVE, "78 bars"), (HOURLY, "about 6.5 bars")])
def test_REVIEW_H6_a_sessions_bar_count_is_said_to_vary_and_never_to_be_counted_on(chart, count):
    session = dc.chart_turn_notes(chart)["this_chart"]["a_session"]
    assert session.startswith(count + " of regular hours on a full day")
    assert "the count varies (half days, extended hours)" in session and "never a fixed count" in session
    assert "sessionOpen()" in session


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
    (HOURLY, '"a_session": "about 6.5 bars of regular hours'), (DAILY, '"a_year": "about 252 bars"'),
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


def test_REVIEW_H5_yesterday_is_written_as_the_daily_read_and_a_calculation_timeframe_is_the_whole_indicator(conv):
    prompt = conv.system_prompt()
    assert "values are DAILY values: tf(x, D), the last finished day with no offset inside" in prompt
    assert "set_calculation_timeframe D is for a WHOLE indicator on daily bars" in prompt
    assert "values are DAILY values: set_calculation_timeframe D" not in prompt


# ── 2. the door's own vocabulary ────────────────────────────────────────────────────────────────────────────────────

def test_the_instructions_say_several_alerts_and_cancel_only_what_is_pending(conv):
    rule = conv.SEVERAL_ALERTS_RULE
    assert rule in conv.system_prompt()
    assert "SEVERAL" in rule and "cancel_request" in rule
    # (review of #3764, H2) cancel only over a pending alert the view lists; a saved one is changed in Alerts
    assert "ONLY when `uct_indicator_data.requests.alerts` lists a pending alert on that output" in rule
    assert "never cancel_request" in rule and "a SAVED alert is changed or deleted in Alerts" in rule


def test_the_instructions_say_a_shorthand_is_written_out_changing_only_that_number(conv):
    rule = conv.SHORTHAND_RULE
    assert rule in conv.system_prompt()
    # (review of #3764, H4) Keltner's range is an EMA of TRUE RANGE (callExpansions.js), never Wilder's ATR
    assert "ema(close, 20) + 1.5 * ema(TR, 14)" in rule and "atr(" not in rule
    assert "TR = max(high - low, max(abs(high - close[1]), abs(low - close[1])))" in rule


def test_REVIEW_H1_the_instructions_build_only_parts_that_stand_alone_and_the_stand_in_rules_win(conv):
    rule = conv.DOABLE_PART_RULE
    assert rule in conv.system_prompt()
    for part in ("BUILD THE PARTS THAT STAND ALONE", "its own line, marker or alert",
                 "Never build anything IN PLACE OF the part that cannot be built",
                 "data UCT does not hold", "what the other parts are computed from", "a script could build it",
                 "the stand-in and unsupported rules win", "answer `unsupported`"):
        assert part in rule, part
    assert "never refuse the whole for one piece" not in rule      # the old, unbounded wording


PCT = op("*", op("-", op("/", CLOSE, call("sma", CLOSE, num(200))), num(1)), num(100))
NEW_ALERTS = [{"op": "request_alert", "output": "pct", "condition": "cross_above", "threshold": 10},
              {"op": "request_alert", "output": "pct", "condition": "cross_below", "threshold": -5}]
CANCEL = {"op": "cancel_request", "kind": "alert", "output": "pct"}


def pct_view(pending):
    v = view(1, [out("pct", PCT, label="Distance from 200 SMA", type_="series")], name="Distance from 200 SMA")
    v["requests"] = {"alerts": pending, "infoValues": []}
    return v


def test_two_alerts_on_one_line_after_clearing_the_pending_one_pass_the_door_in_one_call(conv, clean_env, model):
    """(review of #3764, H2) the view CARRIES the pending alert the browser's cancel_request needs."""
    scripted = env(1, [CANCEL] + NEW_ALERTS, reply="The alert now fires above 10, and a second one fires below -5.")
    client = model([emits(scripted)])
    v = pct_view([{"plotKey": "pct", "condition": "cross_above", "threshold": 8}])
    r = conv.converse("move that alert to 10 and add another under -5", user_id="u1", view=v, chart=DAILY)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))
    assert [o["op"] for o in r["envelope"]["ops"]] == ["cancel_request", "request_alert", "request_alert"]


def test_REVIEW_H2_CONTROL_a_cancel_with_nothing_pending_is_refused_and_the_repair_without_it_builds(
        conv, clean_env, model):
    """The browser throws `request:none` for it; the door now refuses it first, so the model gets its repair."""
    bad = env(1, [CANCEL] + NEW_ALERTS, reply="The alert now fires above 10, and a second one fires below -5.")
    good = env(1, NEW_ALERTS, reply="A new alert fires above 10 and another below -5. Change or delete your saved "
                                    "alert at 8 in Alerts.")
    client = model([emits(bad), emits(good)])
    r = conv.converse("move that alert to 10 and add another under -5", user_id="u1", view=pct_view([]), chart=DAILY)
    assert r["ok"] is True and len(client.calls) == 2, (r.get("gate"), r.get("reason"))
    assert [o["op"] for o in r["envelope"]["ops"]] == ["request_alert", "request_alert"]
    assert "no pending alert request" in json.dumps(client.calls[1]["messages"])


@pytest.mark.parametrize("ops, pending, refused", [
    ([CANCEL], [], True),                                                         # nothing pending at all
    ([CANCEL], [{"plotKey": "other", "triggerPolicy": "is_true"}], True),        # pending, on another output
    ([CANCEL], [{"plotKey": "pct", "condition": "above", "threshold": 8}], False),
    (NEW_ALERTS[:1] + [CANCEL], [], False),                                       # requested earlier in the same patch
    ([CANCEL, CANCEL], [{"plotKey": "pct", "condition": "above", "threshold": 8}], True),   # the first took it away
    ([{"op": "cancel_request", "kind": "info_value", "output": "pct"}],
     [{"plotKey": "pct", "condition": "above", "threshold": 8}], True),          # an alert is no header value
])
def test_REVIEW_H2_the_cancel_gate_judges_the_patch_in_order_against_the_views_pending_lists(ops, pending, refused):
    try:
        dc.check_envelope(env(1, ops), 1, pct_view(pending))
        got = None
    except dc._Refused as exc:
        got = exc
    assert (got is not None) is refused, got
    if refused:
        assert got.gate == "envelope:reference" and "cancel_request" in got.detail


def test_CONTROL_a_view_that_lists_no_pending_requests_is_never_judged():
    v = pct_view([])
    del v["requests"]
    dc.check_envelope(env(1, [CANCEL]), 1, v)                # an older client: the browser's to decide


def test_a_keltner_band_written_out_with_an_ema_of_true_range_passes_the_shape_checks():
    tr = call("max", op("-", HIGH, LOW), call("max", call("abs", op("-", HIGH, back(CLOSE))),
                                              call("abs", op("-", LOW, back(CLOSE)))))
    mid = call("ema", CLOSE, num(20))
    rng = call("ema", tr, num(14))
    answer = created(op("+", mid, op("*", num(1.5), rng)), mid, op("-", mid, op("*", num(1.5), rng)))
    answer["reply"] = "The bands are now the 20 EMA plus and minus 1.5 times the 14 bar EMA of true range."
    assert dc.check_formula_shapes(answer, "make the range 14 long and keep the rest", DAILY, final=True,
                                   softened=[]) == answer


# ── H1 at the door: a decline still reaches the script lane; data nobody holds builds nothing ──

DECLINES = env(0, [], disposition="unsupported",
               reply="A formula here cannot find the most recent bar that closed above today's close, so nothing "
                     "was built. A script can do both parts.")
BOTH = "paint the bars above the 20 SMA, and mark the latest bar that closed higher than today's close"


def test_REVIEW_H1_a_decline_of_a_request_with_a_part_a_script_needs_still_reaches_the_script_lane(
        conv, clean_env, model, lane):
    client = model([emits(DECLINES), writes()])
    r = conv.converse(BOTH, user_id="u1", view=empty_view(0), chart=CHART, admin=True, accepts=ACCEPTS)
    assert [c["tools"][0]["name"] for c in client.calls] == [conv.TOOL_NAME, sc.TOOL_NAME]
    assert r["ok"] is True and r["turn"] == "script" and r["script"]["pine"] == GOOD
    assert conv.DOABLE_PART_RULE in client.calls[0]["system"][0]["text"]     # it was told the bounded rule


ORDER_BOOK = "plot the order book imbalance with its 10 period average"
SPREAD = call("sma", op("-", call("sma", VOLUME, num(10)), VOLUME), num(10))


def labelled(tree, label, name="x", reply=None, placement="pane"):
    e = env(0, [{"op": "create", "name": name, "placement": placement,
                 "outputs": [{"key": "o0", "label": label, "tree": tree}]}])
    if reply is not None:
        e["reply"] = reply
    return e


# ⭐⭐ (re-review N4) a REAL fake: a line LABELLED as the order book over a volume formula
FAKE = labelled(SPREAD, "Order book imbalance", reply="Plotted the imbalance and its 10 period average.")


def test_REVIEW_H1_a_line_named_for_the_order_book_is_sent_back_and_the_decline_is_the_answer(conv, clean_env, model):
    said = env(0, [], disposition="unsupported", reply="UCT does not hold the order book (Level 2 depth), so "
                                                       "nothing was built.")
    client = model([emits(FAKE), emits(said)])
    r = conv.converse(ORDER_BOOK, user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 2 and r["ok"] is True and not (r.get("envelope") or {}).get("ops"), r.get("gate")
    assert "envelope:no-data-build" in json.dumps(r.get("refused_attempts"))


def test_REVIEW_H1_a_line_named_for_the_order_book_twice_ships_nothing(conv, clean_env, model):
    model([emits(FAKE), emits(FAKE)])
    r = conv.converse(ORDER_BOOK, user_id="u1", view=empty_view(0), chart=DAILY)
    assert r["ok"] is False and r["gate"] == "envelope:no-data-build"


# ── N4: the gate judges the BUILD, never the member's words ─────────────────────────────────────────────────────────

EMA20 = labelled(call("ema", CLOSE, num(20)), "EMA 20", name="20 EMA", placement="price", reply="Plotted the 20 EMA.")
GAPS = labelled(op(">", OPEN, back(HIGH)), "Gap up", name="Gap ups", placement="price", reply="Marked every gap up.")
PROBES = [   # paraphrased: an OHLCV build beside a mention of the book, or a "level 2" that is a price level
    ("plot the 20 EMA and the depth of the order book", EMA20),
    ("plot the 20 EMA; I read Level 2 on my own", EMA20),
    ("a 20 EMA, I have no need for level 2 data", EMA20),
    ("a 20 EMA line, since UCT holds no order book", EMA20),
    ("mark the gap ups, I confirm them on the order book", GAPS),
    ("pivot points with support level 2 and resistance level 2", EMA20),
    ("draw the fib and mark level 2", EMA20),
    ("RSI level two crossing", EMA20),
]


@pytest.mark.parametrize("words, answer", PROBES)
def test_CONTROL_a_price_and_volume_build_beside_a_mention_of_the_book_lands_first_time(
        conv, clean_env, model, words, answer):
    client = model([emits(answer)])
    r = conv.converse(words, user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 1 and r["ok"] is True and r["envelope"]["ops"], r.get("gate")
    assert "envelope:no-data-build" not in json.dumps(r.get("refused_attempts"))


def test_CONTROL_the_member_is_told_plainly_the_book_is_not_held_when_the_ema_lands(conv, clean_env, model):
    model([emits(EMA20)])
    r = conv.converse(PROBES[0][0], user_id="u1", view=empty_view(0), chart=DAILY)
    assert r["ok"] is True and "order book" in r["envelope"]["reply"].lower(), r["envelope"]["reply"]


@pytest.mark.parametrize("words", [
    "pivot points with support level 2 and resistance level 2", "draw the fib and mark level 2",
    "RSI level two crossing", "Level 2 support", "resistance at level 2"])
def test_REVIEW_N4_a_level_two_that_is_a_price_level_is_not_the_order_book(words):
    from api.services import data_catalogue
    assert "order_book" not in [f["id"] for f in data_catalogue.impossible_asked(words)]


@pytest.mark.parametrize("words", [
    "a level 2 order book heatmap", "show level II quotes", "the bids on level 2", "level-two depth", "market depth",
    "plot the 20 EMA; I read Level 2 on my own", "Book pressure", "L2 Imbalance"])
def test_CONTROL_level_two_beside_data_quotes_book_depth_bid_or_ask_is_still_the_order_book(words):
    from api.services import data_catalogue
    assert "order_book" in [f["id"] for f in data_catalogue.impossible_asked(words)]


def notes_of(sent):
    text = sent["messages"][0]["content"]
    start = text.index("<uct_language_notes>") + len("<uct_language_notes>")
    return json.loads(text[start:text.index("</uct_language_notes>")])


# ⭐⭐ (re-review N4b) a bare "level 2" asked for is the order book: the turn is still told it is not held (master's
# `impossible_data` note), and the built answer still says so
@pytest.mark.parametrize("words", ["show me level 2", "plot the level 2 imbalance", "put level II on the chart"])
def test_REVIEW_N4b_a_bare_level_two_request_is_told_the_book_is_not_held(conv, clean_env, model, words):
    client = model([emits(EMA20)])
    r = conv.converse(words, user_id="u1", view=empty_view(0), chart=DAILY)
    got = notes_of(client.calls[0]).get("impossible_data") or []
    assert "order_book" in [g["family"] for g in got], got
    assert r["ok"] is True and "order book" in r["envelope"]["reply"].lower(), r["envelope"]["reply"]


SAYS = labelled(call("ema", CLOSE, num(20)), "EMA 20", name="20 EMA", placement="price",
                reply="Plotted the 20 EMA. It is weighted by the order book depth.")


def test_REVIEW_N4_a_reply_that_presents_the_book_is_sent_back(conv, clean_env, model):
    honest = labelled(call("ema", CLOSE, num(20)), "EMA 20", name="20 EMA", placement="price",
                      reply="Plotted the 20 EMA. UCT does not hold the order book.")
    client = model([emits(SAYS), emits(honest)])
    r = conv.converse("the 20 EMA", user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 2 and r["ok"] is True and r["envelope"]["ops"]
    assert "envelope:no-data-build" in json.dumps(r.get("refused_attempts"))


def test_REVIEW_N4_on_the_last_attempt_the_valid_build_lands_and_the_claim_is_cut_for_the_honest_line(
        conv, clean_env, model):
    model([emits(SAYS), emits(SAYS)])
    r = conv.converse("the 20 EMA", user_id="u1", view=empty_view(0), chart=DAILY)
    assert r["ok"] is True and r["envelope"]["ops"], r.get("gate")
    assert "envelope:no-data-build" in (r.get("softened") or [])
    reply = r["envelope"]["reply"]
    assert "weighted by" not in reply and "UCT does not hold the order book" in reply, reply


@pytest.mark.parametrize("answer", [
    labelled(SPREAD, "Cumulative delta estimate", reply="An estimate from price and volume."),  # order flow HAS a stand-in
    labelled(SPREAD, "Volume spread average", reply="Plotted the 10 period average of volume."),
    env(0, [], disposition="unsupported", reply="UCT does not hold the order book."),             # nothing built
    labelled(SPREAD, "Volume spread average", reply="Built from volume. UCT does not hold the order book."),
    EMA20,
    # (re-review N4b) a price level named "level 2", a spread estimate, a pullback's depth, order-flow imbalance
    labelled(call("ema", CLOSE, num(20)), "Level 2 support", reply="Plotted the level."),
    labelled(SPREAD, "Bid/ask spread (est.)", reply="An estimate from the bar's range."),
    labelled(SPREAD, "Pullback depth", reply="Plotted the depth of the pullback."),
    labelled(SPREAD, "Order flow imbalance", reply="An estimate from price and volume."),
])
def test_CONTROL_what_the_no_data_gate_leaves_alone(answer):
    dc.check_no_data_builds(answer)


@pytest.mark.parametrize("answer", [
    FAKE,
    labelled(SPREAD, "Volume avg", name="Level 2 depth", reply="Built."),                          # the NAME
    env(0, [{"op": "create", "name": "x", "placement": "pane", "outputs": [{"key": "o0", "tree": SPREAD}]},
            {"op": "add_output", "key": "o1", "label": "Market depth", "tree": SPREAD}], reply="Built."),
    # (re-review N4b) the fakes a narrowed "level 2" let through, each over a volume formula
    labelled(SPREAD, "Book pressure", reply="Built."),
    labelled(SPREAD, "Level 2 imbalance", reply="Built."),
    labelled(SPREAD, "Level II pressure", reply="Built."),
    labelled(SPREAD, "Volume avg", name="L2 Imbalance", reply="Built."),
])
def test_REVIEW_N4_a_name_or_label_that_presents_the_book_is_refused_even_on_the_last_attempt(answer):
    with pytest.raises(dc._Refused) as raised:
        dc.check_no_data_builds(answer)
    assert raised.value.gate == "envelope:no-data-build"
    with pytest.raises(dc._Refused):
        dc.fail_soft(answer, dc.check_no_data_builds, final=True, softened=[])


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
    # (review of #3764, H3) more ways to name an earlier day
    (created(ABOVE_PDH), "close above the session before yesterday's high", HOURLY, "the session before yesterday"),
    (created(ABOVE_PDH), "close above the high of the day prior to yesterday", HOURLY, "prior to yesterday"),
    (created(ABOVE_PDH), "close above the day-before's high, not yesterday's", HOURLY, "the hyphenated day-before"),
    (created(ABOVE_PDH), "close above the high of the session before last", HOURLY, "before last"),
    (created(ABOVE_PDH), "close above yesterday's range from 2 sessions prior", HOURLY, "N sessions prior"),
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
