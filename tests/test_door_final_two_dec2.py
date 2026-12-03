"""THE LAST TWO OF THE LIVE RE-CHECK (2026-12-02): a false refusal, and a reply about bars the chart does not have.

Paraphrased from the re-check's grades (the request texts are not copied here):

  * T081 (an alert when a daily data series turns positive) was REFUSED on both attempts, and the build was right:
    `X > 0 && !(offset(X, 1) > 0)` with a becomes-true alert.
      - attempt 1, `envelope:first-claim`: "marks the first bar it goes above zero" was held to a tree the first-bar
        recogniser did not read. "X and not X one bar back" is now read however the bar before is written:
        `!(x[1] > 0)`, `!(offset(x, 1) > 0)`, `x && !x[1]`, `offset(!(x > 0), 1)`, a compound X; a cross and
        `change(X) > 0` as before.
      - attempt 2, `envelope:prior-as-current`: "each session counts the filings of the prior day" was read as a claim
        that a line is the prior bar's VALUE. The gate now judges what the earlier word is ABOUT
        (`says_a_prior_value`): a bar's value, or nothing said (the bar itself), is a claim; a noun that names what a
        day's figure counts (filings, trades) is not.
      - why the last attempt did not ship: the gate was HARD (not in `SOFT_GATES`, no `soft`). An assumption's sentence
        is a WORDING claim (a data series may read the day before by its own lag, which no tree shows), so that branch
        now fails soft: the sentences saying it are cut. A LINE named for an earlier value stays hard.
  * T129 (inside day, then a break of yesterday's high, asked for a 5-minute chart on a DAILY chart) was built on the
    daily bars, rightly, and the reply said it marks "the first 5-minute bar" "on your 5-minute chart". New wording gate
    `envelope:reply-timeframe` (`check_reply_timeframe`): a reply or an assumption never describes bars shorter than
    this chart's own; refused for its repair, and on the last attempt those sentences are cut and the reply says what
    it is built on.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from tests.test_door_sweep_themes_b_e import AND, N, S, call, create, offset, op, patch, refused_by, sym  # noqa: F401
from tests.test_p2_truth_server import conv, emits, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

DAILY = {"sym": "AAPL", "tf": "D"}
WEEKLY = {"sym": "AAPL", "tf": "W"}
FIVE = {"sym": "AAPL", "tf": "5"}
FIFTEEN = {"sym": "AAPL", "tf": "15"}

SERIES = sym("EV-FIN-D0")
FIRST_SAID = "The alert marks only the first bar the reading turns above zero."


def NOT(x):
    return op("!", x)


def flip(tree, said=FIRST_SAID, label="Turns positive"):
    return patch(create([{"key": "line", "label": "Reading", "tree": SERIES},
                         {"key": "turn", "label": label, "tree": tree}], placement="pane"),
                 {"op": "request_alert", "output": "turn", "triggerPolicy": "becomes_true"},
                 assumptions=[{"output": "turn", "text": said}])


# ── T081 (1): "X and not X one bar back", however the bar before is written ─────────────────────────────────────────

UP = op(">", SERIES, N(0))
A, B = op(">", S("close"), N(10)), op(">", S("volume"), N(100))


@pytest.mark.parametrize("tree", [
    AND(UP, NOT(op(">", offset(1, SERIES), N(0)))),                        # THE FINDING: !(offset(x, 1) > 0)
    AND(NOT(op(">", offset(1, SERIES), N(0))), UP),                        # ... either side of the &&
    AND(op(">", S("close"), N(10)), NOT(op(">", offset(1, S("close")), N(10)))),   # !(x[1] > 0) of a price
    AND(UP, NOT(offset(1, UP))),                                           # x && !x[1]
    AND(UP, offset(1, NOT(UP))),                                           # offset(!(x > 0), 1)
    AND(AND(A, B), NOT(AND(op(">", offset(1, S("close")), N(10)), op(">", offset(1, S("volume")), N(100))))),
    AND(UP, op("<=", offset(1, SERIES), N(0))),                            # the comparison the other way (as before)
    call("crossOver", SERIES, N(0)),                                       # a cross (as before)
    op(">", call("change", UP), N(0)),                                     # change to true (as before)
])
def test_THE_FINDING_T081_every_form_of_the_first_bar_is_read_as_one(tree):
    assert dc._marks_a_first(tree)
    assert refused_by(dc.check_first_claims, flip(tree)) is None


@pytest.mark.parametrize("tree", [
    UP,                                                                    # every bar it holds
    AND(UP, NOT(op(">", offset(1, sym("EV-FIS-D0")), N(0)))),              # another series on the bar before
    AND(UP, NOT(op(">", offset(2, SERIES), N(0)))),                        # two bars back is not the bar before
    AND(UP, NOT(op(">", offset(1, SERIES), N(5)))),                        # another level on the bar before
    AND(UP, NOT(op(">", SERIES, N(5)))),                                   # no bar before at all
])
def test_CONTROL_T081_a_condition_that_marks_every_bar_is_still_refused(tree):
    got = refused_by(dc.check_first_claims, flip(tree))
    assert got is not None and got.gate == "envelope:first-claim"


# ── T081 (2): an earlier WORD is a claim about a value only when it is about one ──────────────────────────────────

@pytest.mark.parametrize("text", [
    "Each day's figure tallies the filings made on the previous day.",
    "Every session reflects the prior day's insider filings.",
    "Counts the trades reported yesterday.",
    "Sums the prior 5 days' purchases.",
    "The value updates prior to the open.",
    "Buys filed during the last finished day are included.",
])
def test_THE_FINDING_T081_what_a_days_figure_counts_is_no_earlier_value(text):
    assert not dc.says_a_prior_value(text)
    built = patch(create([{"key": "line", "label": "Reading", "tree": SERIES}], placement="pane"),
                  assumptions=[{"output": "line", "text": text}])
    assert refused_by(dc.check_prior_reads, built, "net buying", DAILY) is None


@pytest.mark.parametrize("text", [
    "The line is the prior day's high.",
    "Uses the last finished day's high and low with today's open.",
    "Takes yesterday's close.",
    "Compares the close with the high of the previous day.",
    "Fires on a close above the prior day.",
    "Only when yesterday was an inside day.",
    "Reads the previous bar.",
    "The PDH line.",
    "Holds the previous trading day's close.",
    "Compares the close with the high reported on the previous day.",      # a value, beside a word that counts
])
def test_CONTROL_T081_a_value_as_of_an_earlier_bar_is_still_a_claim(text):
    assert dc.says_a_prior_value(text)
    built = patch(create([{"key": "hi", "label": "Level", "tree": S("high")}]),
                  assumptions=[{"output": "hi", "text": text}])
    got = refused_by(dc.check_prior_reads, built, "levels", DAILY)
    assert got is not None and got.gate == "envelope:prior-as-current" and got.soft == {"cut": [text]}


def test_T081_why_the_last_attempt_did_not_ship_an_assumptions_claim_is_a_wording_gate_now():
    assert "envelope:prior-as-current" in dc.SOFT_GATES
    said = "The line is the prior day's high. It is drawn in blue."
    built = patch(create([{"key": "hi", "label": "Level", "tree": S("high")}]), reply="Built a level.",
                  assumptions=[{"output": "hi", "text": said}])
    with pytest.raises(dc._Refused):
        dc.check_formula_shapes(built, "levels", DAILY)                     # before the last attempt: repaired
    softened = []
    out = dc.check_formula_shapes(built, "levels", DAILY, final=True, softened=softened)
    assert softened == ["envelope:prior-as-current"]
    assert [a["text"] for a in out["assumptions"]] == ["It is drawn in blue."]   # the claim, whole, and nothing else
    assert out["ops"] == built["ops"]


def test_CONTROL_T081_a_line_named_for_an_earlier_value_stays_hard_on_the_last_attempt():
    named = patch(create([{"key": "pdh", "label": "Prev Day High", "tree": S("high")}]))
    got = refused_by(dc.check_prior_reads, named, "levels", DAILY)
    assert got is not None and got.soft is None
    with pytest.raises(dc._Refused) as hard:
        dc.check_formula_shapes(named, "levels", DAILY, final=True, softened=[])
    assert hard.value.gate == "envelope:prior-as-current"


# ── T129: a reply never describes a timeframe the build does not serve ────────────────────────────────────────────

INSIDE_BREAK = AND(offset(1, AND(op("<=", S("high"), offset(1, S("high"))), op(">=", S("low"), offset(1, S("low"))))),
                   call("crossOver", S("close"), offset(1, S("high"))))
MINUTE_REPLY = ("I put an arrow under the first 5-minute candle that closes through yesterday's high after an inside "
                "day. Both tests read the finished day, so they hold all session on your 5 min chart.")
HONEST_REPLY = ("I put an arrow under the day whose close crosses yesterday's high after an inside day. On this daily "
                "chart each bar is a day; ask again on a 5-minute chart to mark the break there.")
ASK_WORDS = "after an inside day, put an arrow on the 5 minute chart when price clears yesterday's high"


def inside_break(reply=MINUTE_REPLY, assumptions=()):
    return patch(create([{"key": "brk", "label": "Inside day break", "tree": INSIDE_BREAK}]),
                 {"op": "set_marker", "output": "brk", "shape": "arrowUp", "position": "belowBar", "color": "#089981"},
                 reply=reply, assumptions=list(assumptions))


def test_THE_FINDING_T129_a_reply_about_minute_bars_on_a_daily_chart_is_refused_for_its_repair():
    got = refused_by(dc.check_reply_timeframe, inside_break(), DAILY)
    assert got is not None and got.gate == "envelope:reply-timeframe" and got.gate in dc.SOFT_GATES
    assert "5-minute candle" in got.detail and "ask again on that chart" in got.detail
    assert got.soft["cut"] == [s.strip() + "." for s in MINUTE_REPLY.split(".") if s.strip()]
    assert got.gate in dc.GUARD_REFUSALS and dc.GUARD_REFUSALS[got.gate].startswith("the assistant described bars")


@pytest.mark.parametrize("said", [
    "The arrow is on the first 15m bar through the high.",
    "Read on hourly candles.",
    "Every 2 hour bar is checked.",
    "It marks intraday bars only.",
    "The break is the first 30-min close above the line.",
])
def test_THE_FINDING_T129_an_assumption_naming_shorter_bars_is_refused_too(said):
    got = refused_by(dc.check_reply_timeframe, inside_break(reply="Built it.", assumptions=[{"text": said}]), DAILY)
    assert got is not None and got.soft["cut"] == [said]


@pytest.mark.parametrize("reply, chart", [
    (HONEST_REPLY, DAILY),                                                       # an ask-again offer
    ("If you open it on a 5-minute chart, the break is marked there.", DAILY),    # a conditional
    ("This daily chart has no 5-minute bars, so it marks the day.", DAILY),       # a denial
    ("Marks the first 30 minutes of the session's range.", DAILY),                # a length, no bars
    ("Marks every 5-minute bar above the line.", FIVE),                           # the chart's own bars
    ("Reads the hourly bars' high.", FIVE),                                       # longer than the chart's
    ("Reads the 2-hour bars' high.", FIVE),                                       # hours are 60 minutes each
    ("Marks the first 5-minute bar.", {"sym": "AAPL"}),                           # the chart states no timeframe
    ("It marks intraday bars only.", FIVE),                                       # "intraday" below a day
])
def test_CONTROL_T129_offers_denials_lengths_and_served_bars_pass(reply, chart):
    assert refused_by(dc.check_reply_timeframe, inside_break(reply=reply), chart) is None


@pytest.mark.parametrize("chart, reply", [
    (WEEKLY, "Marks the first 5-minute bar."),
    (FIFTEEN, "Marks the first 5-minute bar."),
])
def test_THE_RULE_T129_any_bars_shorter_than_the_charts_own(chart, reply):
    assert refused_by(dc.check_reply_timeframe, inside_break(reply=reply), chart) is not None


def test_THE_RULE_T129_an_answer_that_is_no_change_is_not_held():
    answer = {**inside_break(), "disposition": "clarify", "ops": []}
    assert refused_by(dc.check_reply_timeframe, answer, DAILY) is None


def test_FAIL_SOFT_T129_the_last_attempt_ships_saying_what_it_is_built_on():
    softened = []
    said = "The break is the first 5-minute bar through yesterday's high."
    out = dc.check_formula_shapes(inside_break(assumptions=[{"output": "brk", "text": said}]), ASK_WORDS, DAILY,
                                  final=True, softened=softened)
    assert softened == ["envelope:reply-timeframe"]
    assert "5-minute" not in out["reply"] and "5 min" not in out["reply"] and out["reply"].strip()
    assert "built on this chart's own bars" in out["reply"]
    assert [a for a in out["assumptions"] if said in str(a.get("text"))] == []
    assert out["ops"] == inside_break()["ops"]


# ── AT THE DOOR ───────────────────────────────────────────────────────────────────────────────────────────────────

def test_AT_THE_DOOR_T081_the_right_build_ships_on_the_first_call(conv, clean_env, model):
    answer = flip(AND(UP, NOT(op(">", offset(1, SERIES), N(0)))))
    answer["assumptions"].append({"output": "line", "text": "Each session counts the filings of the prior day."})
    client = model([emits(answer)])
    r = conv.converse("alert me when the insider series turns positive", user_id="u1", view=empty_view(0),
                      chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and r["disposition"] == "change" and len(client.calls) == 1, (r.get("gate"),
                                                                                        r.get("diagnostic"))


def test_AT_THE_DOOR_T129_the_reply_is_repaired_to_the_charts_bars(conv, clean_env, model):
    client = model([emits(inside_break()), emits(inside_break(reply=HONEST_REPLY))])
    r = conv.converse(ASK_WORDS, user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 2, (r.get("gate"), r.get("diagnostic"))
    assert "5-minute candle" not in r["reply"] and "each bar is a day" in r["reply"]
    assert "envelope:reply-timeframe" in str(client.calls[1]["messages"]) or "shorter" in str(client.calls[1]["messages"])


def test_AT_THE_DOOR_T129_the_last_attempt_ships_without_the_minute_bars(conv, clean_env, model):
    client = model([emits(inside_break()), emits(inside_break())])
    r = conv.converse(ASK_WORDS, user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 2, (r.get("gate"), r.get("diagnostic"))
    assert "5-minute" not in r["reply"] and "5 min chart" not in r["reply"]
    assert "built on this chart's own bars" in r["reply"]
