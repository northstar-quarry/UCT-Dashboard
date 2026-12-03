"""LANE L1 (2026-12-01): the Create Indicator door's rules from the 2026-12-02 capability sweep on prod.

  * T117 "woody pivots": labelled PP / R1 / S1, the assumptions said "the last finished day's high and low", and every
    tree read the CURRENT bar. An assumption that says prior / previous / yesterday / last finished is held to the TREE
    (`check_prior_reads`), not only a label.
  * T198 "jobless claims 4 week average" = sma(claims, 4) on a daily chart, T199 Sahm's "3-month average" =
    sma(unemployment, 3): an average over BARS of a figure released once a week / month counts one release many times
    (`check_release_averages`, `envelope:release-average`).
  * T149: "only the first such close after each gap is marked" over `... && barssince(X, 300) == 0`, which is X itself
    (`check_first_claims`, `envelope:first-claim`).
  * T149 / T237 / T239 / T240: a first answer whose `reply` was the word "placeholder" cost the build its one repair.
    The model's copy of the contract says what `reply` IS (`REPLY_DESCRIPTION`).
  (The sweep's indicator names reach their checked library entries: `tests/test_named_l1_entries.py`.)

Every tree below is written here by hand in the shape the sweep recorded (no prod reply is stored in this repository).
Each rail has its CONTROL: the right build of the same request passes. No paid calls.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc

DAILY = {"sym": "AAPL", "tf": "D"}
WEEKLY = {"sym": "AAPL", "tf": "W"}


def S(name):
    return {"type": "series", "name": name}


def N(v):
    return {"type": "num", "value": v}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def back(n, x):
    return {"type": "offset", "value": n, "args": [x]}


def sym(ticker):
    return {"type": "sym", "value": ticker, "args": [S("close")]}


def create(outputs, placement="price", name="X"):
    return {"op": "create", "name": name, "placement": placement, "primary": outputs[0]["key"], "outputs": outputs}


def patch(*ops, reply="Built it.", assumptions=()):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "ops": list(ops),
            "reply": reply, "assumptions": list(assumptions)}


def refused_by(fn, *args):
    try:
        fn(*args)
    except dc._Refused as exc:
        return exc
    return None


# ── T117: an assumption that says "prior" is held to the tree ────────────────

def _woodie(h, l, o):
    pp = op("/", op("+", op("+", h, l), op("*", N(2), o)), N(4))
    return [{"key": "pp", "label": "PP", "tree": pp},
            {"key": "r1", "label": "R1", "tree": op("-", op("*", N(2), pp), l)},
            {"key": "s1", "label": "S1", "tree": op("-", op("*", N(2), pp), h)}]


SAID_PRIOR = [{"text": "Woodie's pivot uses the last finished day's high and low with today's open."}]


def test_THE_FINDING_pivots_said_to_read_the_last_finished_day_that_read_the_current_bar_are_refused():
    current = patch(create(_woodie(S("high"), S("low"), S("open"))), assumptions=SAID_PRIOR)
    got = refused_by(dc.check_prior_reads, current, "woody pivots", DAILY)
    assert got is not None and got.gate == "envelope:prior-as-current"
    assert "high[1]" in got.detail and "every formula in this change reads only the CURRENT bar" in got.detail


def test_an_assumption_about_one_output_is_held_to_that_output():
    built = patch(create([{"key": "pp", "label": "PP", "tree": back(1, S("high"))},
                          {"key": "hi", "label": "High", "tree": S("high")}]),
                  assumptions=[{"output": "hi", "text": "The prior day's high."}])
    got = refused_by(dc.check_prior_reads, built, "pivots", DAILY)
    assert got is not None and "the formula of 'hi' reads only the CURRENT bar" in got.detail


def test_CONTROL_pivots_on_the_bar_before_pass_and_a_sentence_about_the_last_bar_is_no_claim():
    prior = patch(create(_woodie(back(1, S("high")), back(1, S("low")), S("open"))), assumptions=SAID_PRIOR)
    assert refused_by(dc.check_prior_reads, prior, "woody pivots", DAILY) is None
    # "the last bar" is where a mark is drawn, not what is read
    marked = patch(create([{"key": "up", "label": "Up bar", "tree": op(">", S("close"), S("open"))}]),
                   assumptions=[{"text": "A dot marks the last bar when it closes up."}])
    assert refused_by(dc.check_prior_reads, marked, "mark up bars", DAILY) is None


# ── T198 / T199: averages of a release series average releases ───────────────

CLAIMS = sym("EV-FIC-D0")
UNEMPLOYMENT = sym("EV-FUR-D0")


def _avg_releases(r, n):
    terms = [call("valuewhenOccurrence", op("!=", r, back(1, r)), r, N(k)) for k in range(n)]
    total = terms[0]
    for t in terms[1:]:
        total = op("+", total, t)
    return op("/", total, N(n))


@pytest.mark.parametrize("tree, n, word", [
    (call("sma", CLAIMS, N(4)), 4, "week"),                                    # T198
    (op("-", call("sma", UNEMPLOYMENT, N(3)), call("lowest", call("sma", UNEMPLOYMENT, N(3)), N(252))), 3, "month"),
    (call("ema", sym("EV-FNI-Q0"), N(4)), 4, "quarter"),
])
def test_THE_FINDING_an_average_over_daily_bars_of_a_release_series_is_refused(tree, n, word):
    got = refused_by(dc.check_release_averages, patch(create([{"key": "a", "tree": tree}], placement="pane")), DAILY)
    assert got is not None and got.gate == "envelope:release-average"
    assert f"released once a {word}" in got.detail and "valuewhenOccurrence(" in got.detail
    assert f") / {n}" in got.detail


def test_CONTROL_releases_averaged_one_by_one_a_weekly_chart_and_a_daily_series_pass():
    by_release = patch(create([{"key": "a", "tree": _avg_releases(CLAIMS, 4)}], placement="pane"))
    assert refused_by(dc.check_release_averages, by_release, DAILY) is None
    weekly = patch(create([{"key": "a", "tree": call("sma", CLAIMS, N(4))}], placement="pane"))
    assert refused_by(dc.check_release_averages, weekly, WEEKLY) is None          # one bar IS one release
    assert refused_by(dc.check_release_averages, weekly, DAILY) is not None       # (the same tree, a daily chart)
    nightly = patch(create([{"key": "a", "tree": call("sma", sym("EV-FRR-D0"), N(10))}], placement="pane"))
    assert refused_by(dc.check_release_averages, nightly, DAILY) is None          # recorded every session


def test_the_release_series_are_read_off_the_catalogue():
    cadence = dc._release_cadences()
    assert cadence["EV-FIC-D0"] == ("W", "week") and cadence["EV-FUR-D0"] == ("M", "month")
    assert cadence["EV-FNI-Q0"] == (None, "quarter")
    assert "EV-FRR-D0" not in cadence and "EV-FTY-D0" not in cadence


# ── T149: "only the first" is a transition in the tree ──────────────────────

GAP = op("&&", op("!=", sym("EV-FRG-D0"), back(1, sym("EV-FRG-D0"))), op(">", sym("EV-FRG-D0"), N(0)))
WITHIN = op("&&", op("<=", call("barssince", GAP, N(300)), N(3)),
            op(">", S("close"), call("valuewhen", GAP, S("high"), N(300))))
FIRST_SAID = [{"output": "hit", "text": "Only the first such close after each gap is marked."}]


def test_THE_FINDING_only_the_first_said_over_a_condition_that_marks_every_bar_is_refused():
    every = op("&&", WITHIN, op("==", call("barssince", WITHIN, N(300)), N(0)))
    built = patch(create([{"key": "gap", "tree": GAP}, {"key": "hit", "tree": every}]), assumptions=FIRST_SAID)
    got = refused_by(dc.check_first_claims, built)
    assert got is not None and got.gate == "envelope:first-claim" and "ops[0].outputs[1]" in got.detail
    # a reply that says it does the same
    said = patch(create([{"key": "hit", "tree": every}]), reply="It marks only the first close above the gap high.")
    assert refused_by(dc.check_first_claims, said) is not None


@pytest.mark.parametrize("first", [
    op("&&", WITHIN, op("!", back(1, WITHIN))),                                                       # first of a run
    op("&&", WITHIN, op(">=", back(1, call("barssince", WITHIN, N(300))), call("barssince", GAP, N(300)))),
    call("crossOver", S("close"), call("valuewhen", GAP, S("high"), N(300))),
])
def test_CONTROL_a_first_bar_written_as_a_transition_passes(first):
    assert refused_by(dc.check_first_claims, patch(create([{"key": "hit", "tree": first}]), assumptions=FIRST_SAID)) is None


def test_CONTROL_no_claim_no_check():
    every = op("&&", WITHIN, op("==", call("barssince", WITHIN, N(300)), N(0)))
    assert refused_by(dc.check_first_claims, patch(create([{"key": "hit", "tree": every}]),
                                                   assumptions=[{"text": "Every close above the gap high is marked."}])) is None


# ── the reply the model writes ───────────────────────────────────────────────

def test_the_models_reply_field_says_what_it_is_and_invites_no_stand_in():
    reply = dc.composed_schema()["properties"]["reply"]
    assert reply["description"] == dc.REPLY_DESCRIPTION and reply["type"] == "string"
    words = dc.REPLY_DESCRIPTION.lower()
    assert "placeholder" not in words and "exactly as you write them" in words and "nothing fills this in" in words
    # what the model is handed is that copy
    assert dc.anthropic_tool()["input_schema"]["properties"]["reply"]["description"] == dc.REPLY_DESCRIPTION
    # and the guard that catches a stand-in still stands behind it
    with pytest.raises(dc._Refused) as caught:
        dc._refuse_a_placeholder_reply(patch(create([{"key": "a", "tree": S("close")}]), reply="placeholder"))
    assert caught.value.gate == "envelope:reply-placeholder"
