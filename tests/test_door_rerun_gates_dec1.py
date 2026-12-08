"""THE CREATE INDICATOR DOOR, AFTER THE TARGETED RE-SWEEP (prod e837932befbb, 2026-12-01).

Each rail below fails on the code the re-sweep measured and passes here. Every tree is written in the shape the sweep
recorded (no prod reply is stored); no paid call is made (the scripted stub of ``test_p2_truth_server``).

  * S257: the prior-day gate judged the member's words ("5 min chart") while the mend and the browser judged the chart
    (daily): the repair asked for tf(close, D), the mend made it `close`, the gate refused it. One source now: a chart
    that states days is days, and a prior-day daily read on it is the bar before;
  * S097: the lookback cap refused valuewhen(isfirst, close, 5000) and the rolling-base repair taught `lastbarindex`,
    which the repaint lint refuses. The start is now cum(isfirst ? close : 0), which every gate accepts;
  * S020: a 416-character assumption killed a right answer at the schema: it is shortened;
  * S029: the Schaff Trend Cycle's checked tree, copied exactly, was refused (the library writes `stochPine`, the match
    read only the house name `stoch`); an added zero term is also read past;
  * S129: the high tight flag is one checked tree from the house detector's constants (an UP pole, a 3 to 25 bar flag);
  * S010: a trade signal marks the bar its condition becomes true;
  * S101 / S084: a request that is a question only by its '?' gets UCT's standard benchmark; standard windows are rules;
  * S086: "intraday intensity" is Bollinger's 21-bar Intraday Intensity %, the per-bar form is named per bar;
  * S109 / S129: what the house detector tests and the chart formula does not is said, never dropped;
  * S150: a question never offers "the VIX index itself"; S184: a current-only read says it shades no past bar;
  * S212: "new highs minus new lows" gets no lookback note.
"""
from __future__ import annotations

import json
import math

import pytest

from api.services import ast_interpret
from api.services import data_catalogue
from api.services import definition_conversation as dc
from api.services import named_indicators as ni
from api.services import trader_terms
from tests.test_p2_truth_server import CLOSE, conv, emits, empty_view, env, model  # noqa: F401
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

DAILY = {"sym": "AAPL", "tf": "D"}
FIVE = {"sym": "AAPL", "tf": "5"}


def S(name):
    return {"type": "series", "name": name}


def N(v):
    return {"type": "num", "value": v}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def daily(x):
    return {"type": "tf", "value": "D", "args": [x]}


def create(outputs, placement="price", name="X"):
    return {"op": "create", "name": name, "placement": placement, "primary": outputs[0]["key"], "outputs": outputs}


def patch(*ops, **extra):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "ops": list(ops),
            "reply": extra.pop("reply", "Built it."), **extra}


def refused_by(fn, *args):
    try:
        fn(*args)
    except dc._Refused as exc:
        return exc
    return None


def notes(r):
    return [a["text"] for a in (r.get("envelope") or {}).get("assumptions") or [] if a.get("by") == "uct"]


# ── S257: one source for the timeframe ───────────────────────────────────────

S257_WORDS = "gap fill from yesterday close on 5 min chart"
S257 = patch(create([
    {"key": "prevClose", "label": "Yesterday's close", "tree": daily(S("close"))},
    {"key": "filled", "label": "Gap filled", "tree": op("&&", op("<=", S("low"), daily(S("close"))),
                                                         op(">=", S("high"), daily(S("close"))))}]))


def test_THE_FINDING_S257_on_a_daily_chart_the_prior_day_repair_asks_for_the_bar_before():
    yesterday = patch(create([{"key": "prevClose", "label": "Yesterday's close", "tree": S("close")}]))
    got = refused_by(dc.check_prior_reads, yesterday, S257_WORDS, DAILY)
    assert got is not None and "close[1]" in got.detail and "tf(close, D)" not in got.detail
    # CONTROL: on a chart below a day it is still the daily read
    assert "tf(close, D)" in refused_by(dc.check_prior_reads, yesterday, S257_WORDS, FIVE).detail


def test_THE_FINDING_S257_the_daily_read_of_a_prior_day_line_is_mended_to_the_bar_before_everywhere():
    mended, did = dc.mend_daily_read_on_days(S257, DAILY)
    assert did
    outs = mended["ops"][0]["outputs"]
    bar_before = {"type": "offset", "value": 1, "args": [S("close")]}
    assert outs[0]["tree"] == bar_before
    assert outs[1]["tree"]["args"][0]["args"][1] == bar_before            # the same read in the gap test too
    assert refused_by(dc.check_prior_reads, mended, S257_WORDS, DAILY) is None
    # CONTROL: a daily read that is not a prior-day line is still the value itself
    sma = patch(create([{"key": "s", "label": "50 day", "tree": daily(call("sma", S("close"), N(50)))}]))
    assert dc.mend_daily_read_on_days(sma, DAILY)[0]["ops"][0]["outputs"][0]["tree"] == call("sma", S("close"), N(50))


def test_AT_THE_DOOR_S257_builds_in_one_call_and_says_it_is_built_for_this_daily_chart(conv, clean_env, model):
    client = model([emits(S257)])
    r = conv.converse(S257_WORDS, user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("diagnostic"))
    assert dc.DAYS_CHART_NOTE in notes(r)


# ── S097: one common start the gates accept ──────────────────────────────────

def test_THE_FINDING_S097_the_lookback_repair_teaches_a_start_the_next_gates_accept():
    first = call("valuewhen", S("isfirst"), S("close"), N(5000))
    try:
        dc._check_tree("ops[0].outputs[0].tree", op("/", S("close"), first))
        raise AssertionError("not refused")
    except dc._Refused as got:
        assert got.gate == "budget:lookback" and dc.FIRST_BAR_START in got.detail
        assert "lastbarindex" not in got.detail
    start = call("cum", op("?:", S("isfirst"), S("close"), N(0)))
    rebased = patch(create([{"key": "sym", "tree": op("*", N(100), op("/", S("close"), start))}], placement="pane"))
    assert refused_by(dc.check_rolling_base, rebased) is None
    dc._check_tree("sym", rebased["ops"][0]["outputs"][0]["tree"])         # budget, schema and the repaint lint
    bars = [{"t": i, "o": 10 + i, "h": 11 + i, "l": 9 + i, "c": 10 + i, "v": 100} for i in range(4)]
    got = ast_interpret.interpret(rebased["ops"][0]["outputs"][0]["tree"], bars, {}, None, None, {})
    assert [round(v, 6) for v in got] == [100.0, 110.0, 120.0, 130.0]  # every bar over the first loaded bar's close


def test_CONTROL_the_lastbarindex_start_the_old_repair_taught_is_refused_by_the_repaint_lint():
    old = call("valuewhen", op("==", S("barindex"), op("-", S("lastbarindex"), N(252))), S("close"), N(253))
    assert refused_by(dc._check_tree, "t", op("/", S("close"), old)).gate == "lint:repaint"


# ── S020: an over-long assumption is shortened ───────────────────────────────

def test_THE_FINDING_S020_an_assumption_over_the_schema_limit_is_shortened_not_refused(conv, clean_env, model):
    long = ("All eight criteria of the trend template: close above the 150 and 200 day averages, 150 above 200, the "
            "200 day average rising (higher than 21 bars ago, about one month), 50 above 150 and 200, close above the "
            "50, at least 30% above the 52 week low, within 25% of the 52 week high, and UCT's RS Rating at least 70; "
            "each is a separate test and all must hold on the same bar for the light to show.")
    assert len(long) > dc.ASSUMPTION_MAX_CHARS
    mended, did = dc.mend_assumption_lengths(patch(create([{"key": "a", "tree": CLOSE}]), assumptions=[{"text": long}]))
    assert did and len(mended["assumptions"][0]["text"]) <= dc.ASSUMPTION_MAX_CHARS
    assert mended["assumptions"][0]["text"].endswith((".", "…"))
    # (2026-12-02 final sweep, T237) the Trend Template is a house term now: the change builds Minervini's own rule
    from api.services import trader_terms
    template = trader_terms.firm_tree(trader_terms.term("trend_template"))
    client = model([emits(env(0, [{"op": "create", "name": "Template", "outputs": [{"tree": template}]}],
                              assumptions=[{"text": long}], reply="Built it."))])
    r = conv.converse("minervini trend template", user_id="u1", view=empty_view(0), chart=DAILY)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("diagnostic"))


# ── S029: the checked tree, copied exactly, is the named indicator ───────────

def test_THE_FINDING_S029_the_schaff_trend_cycle_copied_exactly_is_held():
    e = ni.entry("schaff_trend_cycle")
    stc = patch(create([{"key": "stc", "label": "STC", "tree": e["outputs"][0]["tree"]}], placement="pane"))
    assert refused_by(dc.check_named, stc, empty_view(0), [e]) is None


def test_an_added_zero_term_around_a_checked_formula_is_no_longer_the_named_line_and_the_repair_says_add_nothing():
    """⚰️ Until E1 (2026-12-02) a `+ 0 * volume[20]` warm-up term around the checked formula still HELD it (the match
    read anywhere inside the tree). It changes the line (twenty more blank bars) and it is the same hole a
    double-smoothed signal wrapped around a checked SMI went through: a line named for a checked indicator is now that
    checked formula at its root (`check_named_lines_exact`). The repair already said "Add NOTHING"; it is now held."""
    e = ni.entry("chaikin_money_flow")
    plus_zero = op("+", e["outputs"][0]["tree"], op("*", N(0), {"type": "offset", "value": 20, "args": [S("volume")]}))
    got = refused_by(dc.check_named, patch(create([{"key": "cmf", "tree": plus_zero}], placement="pane")),
                     empty_view(0), [e])
    assert got is not None and got.gate == "named:formula" and "is not its checked formula" in got.detail
    assert refused_by(dc.check_named, patch(create([{"key": "cmf", "tree": e["outputs"][0]["tree"]}], placement="pane")),
                      empty_view(0), [e]) is None
    wrong = patch(create([{"key": "cmf", "tree": call("sma", S("close"), N(20))}], placement="pane"))
    got = refused_by(dc.check_named, wrong, empty_view(0), [e])
    assert got is not None and got.gate == "named:formula" and "Add NOTHING" in got.detail


# ── S129: the high tight flag is one checked tree ────────────────────────────

def _htf(bars):
    tree = trader_terms.firm_tree(trader_terms.term("high_tight_flag"))
    return ast_interpret.interpret(tree, bars, {}, None, None, {})


def _bars(closes):
    return [{"t": i, "o": c, "h": c * 1.01, "l": c * 0.99, "c": c, "v": 1000} for i, c in enumerate(closes)]


def test_THE_FINDING_S129_the_high_tight_flag_is_an_up_pole_then_a_flag_of_3_to_25_bars():
    flat = [10.0] * 40
    pole = [10.0 + i * 0.5 for i in range(25)]               # 10 -> 22: a 120% move up in 25 bars
    flag = [21.5, 21.2, 21.0, 21.3, 21.1]                     # 5 bars, no new high, shallow
    got = _htf(_bars(flat + pole + flag))
    assert got[-1] == 1                                       # pole up, flag of 5 bars
    assert _htf(_bars(flat + pole + flag[:2]))[-1] == 0      # the high only 2 bars back: no flag yet
    down = list(reversed(pole))                               # the same range as a DOWN move: no pole
    assert _htf(_bars(flat + down + [10.2, 10.1, 10.3]))[-1] == 0
    # a spike, a fall to the range's low AFTER the high, and a rebound near the high: the range and the close pass,
    # but the move into the high is not an up pole (the low comes after it)
    spike = [12.0] * 60 + [22.5, 18.0, 15.0, 13.0, 11.5, 11.0, 14.0, 17.0, 19.0, 20.0]
    assert _htf(_bars(spike))[-1] == 0
    deep = flag + [17.0]                                      # the close more than 25% of the pole below its high
    assert _htf(_bars(flat + pole + deep))[-1] == 0


def test_the_high_tight_flag_reaches_the_turn_as_its_firm_formula(conv, clean_env, model):
    client = model([emits(env(0, [{"op": "create", "name": "HTF", "outputs": [{"tree": CLOSE}]}], reply="Built it."))])
    conv.converse("high tight flag", user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    text = client.calls[0]["messages"][0]["content"]
    start = text.index("<uct_language_notes>") + len("<uct_language_notes>")
    rows = {row["term"]: row for row in json.loads(text[start:text.index("</uct_language_notes>")])["trader_terms"]}
    assert "highestbars(high, 65)" in rows["high_tight_flag"]["firm_formula"]
    assert "60%" in rows["high_tight_flag"]["not_built"]


# ── S010: a trade signal is a transition ─────────────────────────────────────

def _stack():
    e = lambda n: call("ema", S("close"), N(n))           # noqa: E731
    return op("&&", op(">", e(5), e(13)), op(">", e(13), e(34)))


def test_THE_FINDING_S010_a_buy_on_every_stacked_bar_is_refused_with_the_transition_as_its_repair():
    every = patch(create([{"key": "buy", "label": "Buy (stacked up)", "tree": _stack()}]))
    words = "triple ema crossover system 5 13 34 with buy when all stacked"
    got = refused_by(dc.check_signal_transitions, every, words)
    assert got is not None and got.gate == "envelope:signal-every-bar" and "X && !(offset 1 of X)" in got.detail
    first = patch(create([{"key": "buy", "label": "Buy", "tree": op("&&", _stack(), op(
        "!", {"type": "offset", "value": 1, "args": [_stack()]}))}]))
    assert refused_by(dc.check_signal_transitions, first, words) is None
    # CONTROL: the member asked for every bar
    assert refused_by(dc.check_signal_transitions, every, words + " on every bar") is None
    assert dc.SIGNAL_RULE in dc.system_prompt()


# ── S101 / S084: standards, never a question ─────────────────────────────────

def test_THE_FINDING_S101_a_request_that_is_a_question_by_its_mark_only_gets_the_standard_benchmark():
    words = "rs line slope up 20 days?"
    understood = dc.understand_turn(words, DAILY)
    # (2026-12-07 diag a8476a4, `build_question`) a question that asks for something built is a build ask, no longer
    # advisory: the benchmark is open until the standard fills it (was: door_question(...) is None)
    assert understood["terse_question"] and dc.door_question(understood, empty_view(0)) == "benchmark"
    message, filled, used = dc.standard_defaults(words, understood, empty_view(0), DAILY)
    assert [u[0] for u in used] == ["benchmark"] and "SPY" in message
    assert dc.door_question(filled, empty_view(0)) is None                  # filled with the standard, never asked
    # CONTROL: a real question is still the assistant's to answer
    asked = dc.understand_turn("what is the rs line compared with the market?", DAILY)
    assert not asked["terse_question"]
    assert dc.standard_defaults("what is the rs line compared with the market?", asked, empty_view(0), DAILY)[2] == []


def test_S084_the_standard_windows_are_in_the_instructions():
    assert dc.STANDARD_WINDOWS_RULE in dc.system_prompt() and "63 bars" in dc.STANDARD_WINDOWS_RULE


# ── S086: Intraday Intensity % ───────────────────────────────────────────────

def test_THE_FINDING_S086_intraday_intensity_is_the_21_bar_percent_and_the_per_bar_form_is_named_per_bar():
    by_phrase = dict(ni.phrases())
    assert by_phrase["intraday intensity"] == "intraday_intensity_percent"
    assert by_phrase["intraday intensity index"] == "intraday_intensity_index"
    pct = ni.entry("intraday_intensity_percent")
    assert pct["params"][0]["default"] == 21 and "(21)" in pct["outputs"][0]["label"]
    assert ni.entry("intraday_intensity_index")["outputs"][0]["label"] == "Intraday Intensity (per bar)"
    bars = [{"t": 0, "o": 10, "h": 11, "l": 9, "c": 11, "v": 100}, {"t": 1, "o": 10, "h": 10, "l": 10, "c": 10, "v": 50},
            {"t": 2, "o": 10, "h": 12, "l": 10, "c": 10, "v": 50}]
    tree = ni.tree_at(pct["outputs"][0], {"length": 3})
    got = ast_interpret.interpret(tree, bars, {}, None, None, {})
    assert math.isclose(got[-1], 100 * (100 - 50) / 200)                # the h == l bar adds 0 and keeps its volume


# ── S109 / S129: what the house detector tests and the formula does not is said ──

@pytest.mark.parametrize("words, term", [("VCP", "vcp"), ("high tight flag", "high_tight_flag")])
def test_THE_FINDING_S109_the_gap_to_the_house_detector_is_said(words, term):
    hits = trader_terms.found(words)
    said = [n["text"] for n in trader_terms.door_notes(hits, words)]
    assert any(s.startswith("Not tested here:") for s in said), said
    assert all(len(s) <= dc.ASSUMPTION_MAX_CHARS for s in said)
    assert "volume" in trader_terms.term("vcp")["definition"]              # the VCP's volume dry-up is built


# ── S150: a choice offers only what a formula reads ──────────────────────────

def test_THE_FINDING_S150_an_index_no_formula_reads_is_never_offered_and_vvix_is():
    # (2026-12-02, owner ruling: VIX spot is a read now, CBOE:VIX, so "the VIX index itself" is kept:
    # tests/test_door_sweep_dec2.py; the S&P 500 index's own letters are still no read)
    ask = {"disposition": "clarify", "ops": [], "questions": [{"id": "q", "text": "Which line?", "choices": [
        "The XND index itself", "Cboe's VIX of VIX (VVIX)", "VIX COT commercials"]}]}
    got, dropped = dc.mend_unbuildable_choices(ask)
    assert got["questions"][0]["choices"] == ["Cboe's VIX of VIX (VVIX)", "VIX COT commercials"]
    # (lane D1: SPX is a read now, INDEX:SPX; XND is NDX over 100, no read)
    assert [d["what"] for d in dropped] == ["XND"]
    assert data_catalogue.unreadable_indexes("Add a shaded band") == []    # a word is not a symbol


# ── S184 / S212: caveats ─────────────────────────────────────────────────────

def test_THE_FINDING_S184_a_current_only_read_says_it_shades_no_past_bar():
    window = patch(create([{"key": "pre", "tree": op("&&", op(">", {"type": "sym", "value": "EV-FNE-D0",
                                                                     "args": [S("close")]}, N(0)),
                                                        op("<=", {"type": "sym", "value": "EV-FNE-D0",
                                                                  "args": [S("close")]}, N(5)))}]))
    said = dc.current_read_notes(window)
    assert len(said) == 1 and "past bars stay blank" in said[0]["text"]
    assert dc.current_read_notes(patch(create([{"key": "c", "tree": CLOSE}]))) == []


def test_THE_FINDING_S212_new_highs_minus_new_lows_gets_no_lookback_note(conv, clean_env, model):
    client = model([emits(env(0, [{"op": "create", "name": "NH-NL", "outputs": [{"tree": CLOSE}]}], reply="Built it."))])
    r = conv.converse("new highs minus new lows", user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 1
    assert not any("Looking back" in n for n in notes(r)), notes(r)
    # CONTROL: a bare breakout still gets UCT's standard window
    u = dc.understand_turn("mark new highs", DAILY)
    assert dc.door_question(u, empty_view(0)) == "breakout_window"
