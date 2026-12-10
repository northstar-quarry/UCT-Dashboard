"""THE CREATE INDICATOR DOOR, LIVE VERIFY OF 2026-12-02 (prod 9651c4b61, with #3712 / #3743): T129, T211, T111.

  * T129 "inside day yesterday, then arrow on the 5 min when price breaks yesterday's high", on the sweep's DAILY chart.
    Both attempts were refused by ``envelope:never-together`` and the member got nothing. The GATE WAS RIGHT about what
    it saw, but what it saw was the DOOR'S OWN MEND: attempt 2 was the correct intraday form (``tf(inside, D) &&
    crossOver(close, tf(high, D))``) and ``mend_daily_read_on_days`` unwrapped each ``tf(x, D)`` on the daily chart to
    the same-bar ``x``, which asks one bar to be inside AND above its own high. The gate never compares tf reads (it
    sees only series nodes): run on the raw attempt it passes. Now a daily read that sits beside the chart's own bars,
    for a member whose words name a chart below a day, is the LAST FINISHED day there, so on daily bars it is ``x[1]``.
    And the never-together repair names the two-bar fix generically, with ``inside_day_breakout`` a house term so the
    model writes it on attempt 1.
  * T211 "quarterly gross margin trend (not ttm)" was built as 4 * TTM now - 3 * TTM a quarter ago, labelled
    "Quarterly gross margin (est, %)", and the reply said it IS the single-quarter margin. UCT holds no quarter's cost of
    goods or gross profit, so no difference of TTM readings recovers one. One rule for both lanes, a gate, and the last
    attempt fails soft with the door's sentence.
  * T111 the double bottom's stated reading (#3712) was built with two checks that always pass: "within 60 bars" as a
    bars-since of the newest pivot (always 0 on the bar it is confirmed) and "a higher high between" as the 60-bar
    highest high over the lows (always above them). The reading is ONE tree now, and every check is proved to fail.

No paid call is made; every tree and sentence of the verify run below is hand-copied.
"""
from __future__ import annotations

import json

import pytest

from api.services import ast_interpret
from api.services import data_catalogue
from api.services import definition_concierge
from api.services import definition_conversation as dc
from api.services import door_readings
from api.services import door_shape_gates as shapes
from api.services import script_js_conversation as sjs
from api.services import trader_terms
from tests.test_door_sweep_themes_b_e import (  # noqa: F401 -- fixtures by name
    AND, N, S, bar, call, create, door_notes, fires, js_model, offset, op, patch, refused_by, sym, tf)
from tests.test_p2_truth_server import conv, emits, empty_view, model  # noqa: F401
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

DAILY = {"sym": "AAPL", "tf": "D"}
FIVE = {"sym": "AAPL", "tf": "5"}

T129_WORDS = "inside day yesterday, then arrow on the 5 min when price breaks yesterday's high"


def formula(tree):
    return definition_concierge.formula_for(tree)


# ═══ T129: the door's own mend made the same-bar form ═════════════════════════════════════════════════════════════════

INSIDE = AND(op(">", S("high"), S("low")), op(">", S("volume"), N(0)), op("<=", S("high"), offset(1, S("high"))),
             op(">=", S("low"), offset(1, S("low"))))
ATTEMPT_1 = op("&&", tf("D", INSIDE),
               op("&&", op(">", S("close"), tf("D", S("high"))), op("<=", offset(1, S("close")), tf("D", S("high")))))
ATTEMPT_2 = op("&&", tf("D", INSIDE), call("crossOver", S("close"), tf("D", S("high"))))


def attempt(n):
    """The verify run's envelope of attempt ``n``, ops as recorded (the reply is not the finding: a stand-in)."""
    brk = {"key": "brk", "label": "Inside day break of yesterday's high", "tree": ATTEMPT_1 if n == 1 else ATTEMPT_2}
    outputs = [brk] if n == 1 else [{"key": "yhigh", "label": "Yesterday's high", "tree": tf("D", S("high"))}, brk]
    ops = [{"op": "create", "name": "Inside Day Breakout", "placement": "price", "primary": "brk", "outputs": outputs}]
    if n == 2:
        ops.append({"op": "set_style", "output": "yhigh", "hidden": True})
    ops.append({"op": "set_marker", "output": "brk", "shape": "arrowUp", "position": "belowBar", "color": "#089981"})
    return patch(*ops, reply="Marks the bar that breaks above yesterday's high after an inside day.")


def brk_tree(envelope):
    return next(o["tree"] for o in envelope["ops"][0]["outputs"] if o["key"] == "brk")


def mended(n, chart=DAILY, words=T129_WORDS):
    return dc.mend_daily_read_on_days(attempt(n), chart, words)


def test_THE_ROOT_CAUSE_T129_the_raw_attempts_never_reached_the_gate_as_one_bar():
    # the gate compares plain series only: a tf read is not one, so the raw attempts pass it
    assert shapes.never_together(ATTEMPT_1) is None and shapes.never_together(ATTEMPT_2) is None
    # it was the old mend (no words: a daily read on a daily chart is the value) that made the same-bar form
    old, unwrapped = dc.mend_daily_read_on_days(attempt(2), DAILY)
    assert unwrapped and shapes.never_together(brk_tree(old)) is not None
    got = refused_by(shapes.check_never_together, old)
    assert got is not None and got.gate == shapes.NEVER_TOGETHER_GATE


@pytest.mark.parametrize("n, want", [
    (1, "(((((high > low) && (volume > 0)) && (high <= high[1])) && (low >= low[1]))[1] "
        "&& ((close > high[1]) && (close[1] <= high[1])))"),
    (2, "(((((high > low) && (volume > 0)) && (high <= high[1])) && (low >= low[1]))[1] "
        "&& crossOver(close, high[1]))"),
])
def test_THE_FIX_T129_beside_the_charts_bars_the_daily_read_is_the_last_finished_day(n, want):
    env, unwrapped = mended(n)
    assert unwrapped
    tree = brk_tree(env)
    assert formula(tree) == want
    assert shapes.never_together(tree) is None and refused_by(shapes.check_never_together, env) is None
    # the same read is the same day everywhere in one build: the hidden "yesterday's high" line is yesterday's too
    if n == 2:
        assert formula(next(o["tree"] for o in env["ops"][0]["outputs"] if o["key"] == "yhigh")) == "high[1]"


@pytest.mark.parametrize("n", [1, 2])
def test_THE_VALUE_T129_the_mended_tree_fires_on_the_break_bar_only(n):
    env, _ = mended(n)
    bars = [bar(10, 12, 9, 11), bar(11, 11.5, 9.5, 10), bar(10.5, 11.8, 10.2, 11.6), bar(11.6, 12, 11.5, 11.9),
            bar(11.9, 11.95, 11.6, 11.7)]
    assert fires(brk_tree(env), bars) == [False, False, True, False, False]
    # and the same bars against the old mend's form: never
    old, _ = dc.mend_daily_read_on_days(attempt(n), DAILY)
    assert not any(fires(brk_tree(old), bars))


@pytest.mark.parametrize("words", [
    "close above the 50 day moving average",                          # no chart below a day named
    "inside day then breakout",
    "mark the daily high on my chart",
])
def test_CONTROL_T129_without_words_for_a_chart_below_a_day_the_old_mend_holds(words):
    env, unwrapped = dc.mend_daily_read_on_days(attempt(2), DAILY, words)
    # the inside day stays on this bar (S257 still makes the line called yesterday's high[1]), and the gate still
    # refuses that same-bar form: the shift is for a member who named a chart below a day, never a guess
    tree = brk_tree(env)
    assert unwrapped and ")[1] &&" not in formula(tree) and shapes.never_together(tree) is not None


def test_CONTROL_T129_a_daily_read_alone_on_a_daily_chart_is_still_the_value():
    # f34: tf(sma(close, 20), D) on daily bars, even when the words name a 5-minute chart, is the value (no chart bars)
    alone = patch(create([{"key": "m", "label": "Daily 20 SMA", "tree": tf("D", call("sma", S("close"), N(20)))}]))
    env, unwrapped = dc.mend_daily_read_on_days(alone, DAILY, T129_WORDS)
    assert unwrapped and formula(env["ops"][0]["outputs"][0]["tree"]) == "sma(close, 20)"


def test_CONTROL_T129_on_a_five_minute_chart_nothing_is_mended():
    env, unwrapped = dc.mend_daily_read_on_days(attempt(2), FIVE, T129_WORDS)
    assert not unwrapped and env == attempt(2)


def test_THE_REPAIR_T129_names_the_two_bar_fix_generically():
    same_bar = AND(op("<=", S("high"), offset(1, S("high"))), op(">=", S("low"), offset(1, S("low"))),
                   op(">", S("close"), offset(1, S("high"))))
    got = refused_by(shapes.check_never_together, patch(create([{"key": "s", "label": "S", "tree": same_bar}])))
    assert got is not None and shapes.TWO_BARS_REPAIR in got.detail
    for words in ('"then"', '"after"', '"next"', "x[1]", "crossOver(close, high[1])",
                  "high[1] <= high[2] && low[1] >= low[2] && crossOver(close, high[1])",
                  "tf(high <= high[1] && low >= low[1], D) && crossOver(close, tf(high, D))"):
        assert words in shapes.TWO_BARS_REPAIR, words


def test_THE_TERM_T129_inside_day_breakout_is_a_house_term_with_the_two_bar_tree():
    hits = trader_terms.found(T129_WORDS)
    assert "inside_day_breakout" in [h["id"] for h in hits]
    notes = trader_terms.turn_notes(hits, T129_WORDS, formula)["trader_terms"]
    row = next(r for r in notes if r["term"] == "inside_day_breakout")
    assert row["firm_formula"] == "(((high[1] <= high[2]) && (low[1] >= low[2])) && crossOver(close, high[1]))"
    assert row["bars"] == trader_terms.INSIDE_DAY_BREAK_BARS and "tf(high, D)" in row["bars"]
    # the firm tree itself fires on the break bar of an inside day, and the gate passes it
    tree = trader_terms.firm_tree(trader_terms.term("inside_day_breakout"))
    bars = [bar(10, 12, 9, 11), bar(11, 11.5, 9.5, 10), bar(10.5, 11.8, 10.2, 11.6)]
    assert fires(tree, bars) == [False, False, True] and shapes.never_together(tree) is None


@pytest.mark.parametrize("words", ["mark inside days and inside weeks", "inside day", "outside day reversal"])
def test_CONTROL_T129_other_inside_words_are_not_the_breakout(words):
    assert "inside_day_breakout" not in [h["id"] for h in trader_terms.found(words)]


def test_AT_THE_DOOR_T129_the_verify_runs_second_attempt_is_built_on_the_first_call(conv, clean_env, model):
    client = model([emits(attempt(2))])
    r = conv.converse(T129_WORDS, user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and r["disposition"] == "change" and len(client.calls) == 1, (r.get("gate"), r.get("diagnostic"))
    sent = str(client.calls[0]["messages"][0]["content"])
    assert "inside_day_breakout" in sent


def test_AT_THE_DOOR_T129_the_verify_runs_first_attempt_is_built_on_the_first_call(conv, clean_env, model):
    client = model([emits(attempt(1))])
    r = conv.converse(T129_WORDS, user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("diagnostic"))


# ═══ T211: a quarter's value from trailing twelve months ══════════════════════════════════════════════════════════════

T211_WORDS = "quarterly gross margin trend (not ttm)"
T211_REPLY = (
    "UCT's gross margin series is trailing twelve months only, so this derives an approximate single-quarter gross "
    "margin from consecutive TTM readings: each quarter's figure is four times the latest TTM less three times the TTM "
    "one quarter earlier, which is the single-quarter margin when quarterly revenue is steady, so read it as an estimate. "
    "Not included: UCT holds gross margin only as trailing twelve months, not single-quarter; the quarterly margin is "
    "derived from TTM changes.")
T211_SOURCE = """indicator({
  name: 'Quarterly gross margin trend',
  pane: 'own',
  data: ['EV-FGM-T0', 'EV-FGM-TB1', 'EV-FGM-TB4', 'EV-FGM-TB5'],
  outputs: {
    gq:   { type: 'histogram', label: 'Quarterly gross margin (est, %)', color: '#26a69a' },
    gqYoy:{ type: 'line', label: 'Same quarter a year ago (est, %)', color: '#ff9800' },
    ttm:  { type: 'line', label: 'TTM gross margin (%)', color: '#787b86' },
  },
  compute(bar) {
    const quarterly = (a, b) => (a === null || b === null ? null : 4 * a - 3 * b)
    const t0 = bar.data('EV-FGM-T0'), t1 = bar.data('EV-FGM-TB1')
    const t4 = bar.data('EV-FGM-TB4'), t5 = bar.data('EV-FGM-TB5')
    return { gq: quarterly(t0, t1), gqYoy: quarterly(t4, t5), ttm: t0 }
  },
})"""
HONEST_SOURCE = """indicator({
  name: 'Gross margin, TTM ladder',
  pane: 'own',
  data: ['EV-FGM-T0', 'EV-FGM-TB1', 'EV-FGM-TB4'],
  outputs: {
    yoy: { type: 'histogram', label: 'Quarter vs same quarter a year ago (pts, est.)' },
    ttm: { type: 'line', label: 'TTM gross margin (%)' },
    ttm4: { type: 'line', label: 'TTM gross margin a year ago (%)' },
  },
  compute(bar) {
    const t0 = bar.data('EV-FGM-T0'), t1 = bar.data('EV-FGM-TB1')
    return { yoy: t0 === null || t1 === null ? null : 4 * (t0 - t1), ttm: t0, ttm4: bar.data('EV-FGM-TB4') }
  },
})"""
HONEST_REPLY = (
    "UCT holds gross margin only as trailing twelve months, so a single quarter's gross margin cannot be recovered. "
    "This draws the TTM gross margin ladder and 4 x (TTM now - TTM a quarter ago): the newest quarter against the same "
    "quarter a year ago, in points, an estimate, exact when every quarter's revenue is the same. Not included: "
    "show a single "
    "quarter's gross margin; UCT holds it only as trailing twelve months.")
REVENUE_SOURCE = """indicator({
  name: 'Quarterly revenue',
  pane: 'own',
  data: ['EV-FRV-Q0', 'EV-FGM-T0'],
  outputs: { q: { type: 'histogram', label: 'Quarterly revenue' }, gm: { type: 'line', label: 'TTM gross margin (%)' } },
  compute(bar) { return { q: bar.data('EV-FRV-Q0'), gm: bar.data('EV-FGM-T0') } },
})"""


def script(source, reply, name=None):
    return {"disposition": "script", "name": name or source.split("name: '")[1].split("'")[0], "source": source,
            "reply": reply, "not_built": []}


def test_THE_FINDING_T211_the_verify_runs_program_presents_a_quarter_from_ttm():
    got = sjs.ttm_quarter_problem(script(T211_SOURCE, T211_REPLY))
    assert "Quarterly gross margin (est, %)" in got and "Quarterly gross margin trend" in got
    assert any("which is the single-quarter margin when quarterly revenue is steady" in s for s in got)
    # the reply's own "Not included:" line, which says it is NOT one, is no claim
    assert not any(s.startswith(("This does not", "Not included")) for s in got)


def test_CONTROL_T211_the_honest_ladder_passes():
    assert sjs.ttm_quarter_problem(script(HONEST_SOURCE, HONEST_REPLY)) == []


def test_CONTROL_T211_a_quarter_the_vocabulary_holds_is_a_quarter():
    # quarterly revenue IS held (EV-FRV-Q0): a "Quarterly revenue" beside a TTM margin is no claim
    assert sjs.ttm_quarter_problem(script(REVENUE_SOURCE, "Each quarter's revenue as reported, and the TTM gross "
                                                          "margin beside it.")) == []
    # and a quarterly gross margin over a read that is NOT held only as TTM is not this rule's
    assert data_catalogue.ttm_quarter_claims(["Quarterly gross margin"], ["EV-FRV-Q0"]) == []


def test_THE_RULE_T211_ttm_only_reads_are_derived_from_the_vocabulary():
    held = data_catalogue.ttm_only_reads()
    for read in ("EV-FGM-T0", "EV-FGM-TB1", "EV-FOM-T0", "EV-FNM-T0", "EV-FRE-T0", "EV-FFC-T0"):
        assert read in held, read
    for read in ("EV-FRV-T0", "EV-FRV-Q0", "EV-FNI-T0"):            # revenue and net income are held per quarter
        assert read not in held, read
    vocab = {"A-T0": {"field": "X", "period": "TTM"}, "A-Q0": {"field": "X", "period": "FQ"},
             "B-T0": {"field": "Y", "period": "TTM"}}
    assert data_catalogue.ttm_only_reads(vocab) == frozenset({"B-T0"})   # a field that gains quarters leaves


@pytest.mark.parametrize("said", [
    "Quarterly gross margin (est, %)",
    "This shows the quarterly gross margin.",
    "Each quarter's gross margin is estimated from the TTM readings.",
    "The single-quarter operating margin, derived from TTM.",
    "Gross margin for the quarter, backed out of TTM.",
    "QoQ net margin",
])
def test_THE_RULE_T211_ways_of_presenting_a_quarter_are_claims(said):
    assert data_catalogue.ttm_quarter_claims([said], ["EV-FGM-T0"]) == [said]


@pytest.mark.parametrize("said", [
    "Quarter vs same quarter a year ago (pts, est.)",
    "TTM gross margin (%)",
    "A single quarter's gross margin cannot be recovered from TTM readings.",
    "This is not the quarterly gross margin.",
    "The change in the quarterly gross margin against the same quarter a year ago, in points.",
    "Gross margin year-over-year change (pts)",
    "Not included: show a single quarter's gross margin; UCT holds it only as trailing twelve months.",
    "The quarterly report moved the TTM gross margin up.",
])
def test_PROBE_T211_honest_sentences_are_not_claims(said):
    assert data_catalogue.ttm_quarter_claims([said], ["EV-FGM-T0"]) == []


def test_THE_RULE_T211_is_handed_to_both_lanes():
    assert data_catalogue.TTM_QUARTER_RULE in sjs.system_blocks()[0]["text"]
    assert data_catalogue.TTM_QUARTER_RULE in dc.system_prompt()
    for words in ("4 * TTM now - 3 * TTM a quarter ago", "'quarter vs same quarter a year ago (pts, est.)'",
                  "Not included:"):
        assert words in data_catalogue.TTM_QUARTER_RULE, words


def test_AT_THE_SCRIPT_LANE_T211_the_claim_is_sent_back_once_and_the_honest_ladder_answers(js_model):
    js_model["answers"] += [script(T211_SOURCE, T211_REPLY), script(HONEST_SOURCE, HONEST_REPLY)]
    r = sjs.js_turn(T211_WORDS, user_id="u1", chart=DAILY, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1")
    assert r["ok"] and len(js_model["messages"]) == 2
    repair = str(js_model["messages"][1][-1])
    assert "[js:ttm-quarter]" in repair and "quarter a year ago (pts, est.)" in repair
    assert data_catalogue.TTM_QUARTER_NOTE not in r["reply"]


def test_AT_THE_SCRIPT_LANE_T211_the_last_attempt_fails_soft_with_the_doors_sentence(js_model):
    js_model["answers"] += [script(T211_SOURCE, T211_REPLY), script(T211_SOURCE, T211_REPLY)]
    trace = {}
    r = sjs.js_turn(T211_WORDS, user_id="u1", chart=DAILY, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1", trace=trace)
    assert r["ok"] and len(js_model["messages"]) == 2 and r["reply"].endswith(data_catalogue.TTM_QUARTER_NOTE)
    assert trace["js"].get("ttm_quarter_soft") is True


def test_CONTROL_AT_THE_SCRIPT_LANE_T211_the_honest_ladder_is_built_on_the_first_call(js_model):
    js_model["answers"] += [script(HONEST_SOURCE, HONEST_REPLY)]
    r = sjs.js_turn(T211_WORDS, user_id="u1", chart=DAILY, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1")
    assert r["ok"] and len(js_model["messages"]) == 1 and r["reply"] == HONEST_REPLY


# the formula lane: the same build written as a formula
DERIVED = op("-", op("*", N(4), sym("EV-FGM-T0")), op("*", N(3), sym("EV-FGM-TB1")))
YOY = op("*", N(4), op("-", sym("EV-FGM-T0"), sym("EV-FGM-TB1")))


def t211_formula(label="Quarterly gross margin (est, %)", tree=DERIVED, reply=T211_REPLY, name="Quarterly gross margin"):
    return patch(create([{"key": "gq", "label": label, "tree": tree},
                         {"key": "ttm", "label": "TTM gross margin (%)", "tree": sym("EV-FGM-T0")}],
                        placement="pane", name=name), reply=reply)


def test_THE_FINDING_T211_on_the_formula_lane_the_claim_is_refused_with_the_honest_build():
    got = refused_by(dc.check_ttm_quarter, t211_formula())
    assert got is not None and got.gate == shapes.TTM_QUARTER_GATE and shapes.TTM_QUARTER_GATE in dc.REFUSALS
    assert "quarter a year ago (pts, est.)" in got.detail and "Quarterly gross margin (est, %)" in got.detail
    # a WORDING gate (#3751 review, F6): on the last attempt fail_soft builds it with the door's sentence after the reply
    assert shapes.TTM_QUARTER_GATE in dc.SOFT_GATES and got.soft == {"note": data_catalogue.TTM_QUARTER_NOTE}
    softened = []
    built = dc.fail_soft(t211_formula(), dc.check_ttm_quarter, final=True, softened=softened)
    assert built["reply"].endswith(data_catalogue.TTM_QUARTER_NOTE) and softened == [shapes.TTM_QUARTER_GATE]
    assert built["reply"].startswith(T211_REPLY.strip()[:40])
    # before the last attempt it still refuses, through the same door
    assert refused_by(dc.fail_soft, t211_formula(), dc.check_ttm_quarter) is not None


def test_CONTROL_T211_on_the_formula_lane_the_honest_build_passes_and_is_not_noted():
    honest = t211_formula(label="Quarter vs same quarter a year ago (pts, est.)", tree=YOY, reply=HONEST_REPLY,
                          name="Gross margin, TTM ladder")
    assert refused_by(dc.check_ttm_quarter, honest) is None
    softened = []
    kept = dc.fail_soft(honest, dc.check_ttm_quarter, final=True, softened=softened)
    assert kept["reply"] == HONEST_REPLY and data_catalogue.TTM_QUARTER_NOTE not in kept["reply"] and softened == []
    # the same words over quarterly revenue are no claim
    revenue = patch(create([{"key": "q", "label": "Quarterly revenue", "tree": sym("EV-FRV-Q0")}], placement="pane",
                           name="Quarterly revenue"), reply="Each quarter's revenue as reported.")
    assert refused_by(dc.check_ttm_quarter, revenue) is None


def test_AT_THE_DOOR_T211_the_formula_claim_is_repaired_into_the_ladder(conv, clean_env, model):
    honest = t211_formula(label="Quarter vs same quarter a year ago (pts, est.)", tree=YOY, reply=HONEST_REPLY,
                          name="Gross margin, TTM ladder")
    client = model([emits(t211_formula()), emits(honest)])
    r = conv.converse(T211_WORDS, user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 2, (r.get("gate"), r.get("diagnostic"))
    assert "quarter a year ago (pts, est.)" in str(client.calls[1]["messages"])
    assert data_catalogue.TTM_QUARTER_NOTE not in door_notes(r) and data_catalogue.TTM_QUARTER_NOTE not in r["reply"]


def test_AT_THE_DOOR_T211_the_last_formula_attempt_is_built_with_the_doors_sentence(conv, clean_env, model):
    client = model([emits(t211_formula()), emits(t211_formula())])
    r = conv.converse(T211_WORDS, user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 2, (r.get("gate"), r.get("diagnostic"))
    assert r["reply"].endswith(data_catalogue.TTM_QUARTER_NOTE), r["reply"]


# ═══ T111: the double bottom's stated reading, every check able to fail ══════════════════════════════════════════════

def path(a, b, n):
    return [a + (b - a) * i / n for i in range(n)]


def bars_of(closes, lows):
    return [bar(c, c + 0.5, lows.get(i, c - 0.5), c) for i, c in enumerate(closes)]


def double(gap=40, peak=110, low2=94.0):
    closes = path(120, 100, 20) + path(100, peak, gap // 2) + path(peak, 100, gap - gap // 2) + path(100, 110, 25)
    return bars_of(closes, {20: 95, 20 + gap: low2})


def reading():
    return next(r for r in door_readings.load()["readings"] if r["id"] == "double_bottom_undercut")


def where(tree, bars):
    return [i for i, x in enumerate(fires(tree, bars)) if x]


CASES = {
    "the reading": (double(), [65]),
    "60 bars apart": (double(gap=60), [85]),
    "61 bars apart": (double(gap=61), []),
    "no rally between": (bars_of(path(120, 98, 20) + [97] * 40 + path(97, 110, 25), {20: 95, 60: 94}), []),
    "a rally under 5%": (bars_of(path(120, 98, 20) + path(97, 99.2, 20) + path(99.2, 97, 20) + path(97, 110, 25),
                                 {20: 95, 60: 94}), []),
    "undercut over 3%": (double(low2=92.1), []),
    "undercut of 3% exactly": (double(low2=92.15), [65]),
    "an equal low": (double(low2=95), []),
    "a higher low": (double(low2=96), []),
}


@pytest.mark.parametrize("case", list(CASES))
def test_THE_VALUE_T111_every_check_of_the_reading_can_fail(case):
    bars, want = CASES[case]
    assert where(reading()["tree"], bars) == want


def test_THE_FINDING_T111_the_two_old_checks_passed_where_the_reading_fails():
    low = offset(5, call("pivotlow", S("low"), N(5), N(5)))
    confirms = op("!", call("na", low))
    spaced = op("<=", call("barssince", confirms, N(200)), N(60))          # "within 60 bars": always 0 when confirmed
    rally = op(">", call("highest", S("high"), N(60)), low)                 # "a higher high between": always above
    for case in ("61 bars apart", "no rally between", "a rally under 5%"):
        bars, _ = CASES[case]
        on = [i for i, x in enumerate(fires(confirms, bars)) if x]
        second = on[-1]                                                     # the second low, confirmed
        assert len(on) == 2 and fires(spaced, bars)[second] and fires(rally, bars)[second], case
        assert where(reading()["tree"], bars) == [], case


def test_THE_BUILD_T111_the_model_is_handed_the_tree_printed():
    row = reading()
    built = next(r for r in door_readings.readings("double bottom undercut") if r["id"] == "double_bottom_undercut")
    assert built["build"] == door_readings.build_of(row) and built["build"].endswith(formula(row["tree"]))
    assert "barssince" not in built["build"] and "highest(" not in built["build"]
    assert "cumSince(1, " in built["build"]


def test_THE_SOURCE_T111_the_rally_is_the_house_detectors_smallest():
    from api.services.pattern_engine.detectors.classical import double_bottom
    assert double_bottom._MIN_RALLY_DEPTH == 0.05 and "1.05" in json.dumps(reading()["tree"])


def test_AT_THE_DOOR_T111_the_reading_tree_is_accepted():
    env = patch(create([{"key": "db", "label": "Double bottom undercut", "tree": reading()["tree"]}]),
                {"op": "set_marker", "output": "db", "shape": "arrowUp", "position": "belowBar"})
    out = dc.check_envelope(env, 0, empty_view(0))
    assert out["disposition"] == "change"


# ═══ REVIEW OF #3751: a house term or reading never overrides what the member's words say ═════════════════════════════

# F1: the inside-day breakout is read only for a break of the HIGH
@pytest.mark.parametrize("words", [
    "color the bar blue if there was an inside day yesterday",          # no break at all
    "short when price breaks the inside day low",
    "alert on a break of the inside day low",
    "inside day breakout to the downside",
    "inside day break lower",
    "inside day yesterday and today an outside day",
])
def test_REVIEW_F1_words_that_ask_no_break_of_the_high_are_not_the_breakout(words):
    assert "inside_day_breakout" not in [h["id"] for h in trader_terms.found(words)]


@pytest.mark.parametrize("words", [
    T129_WORDS,
    "inside day breakout",
    "arrow on a break of the inside day high",
    "inside day yesterday, alert when it breaks above the high",
])
def test_REVIEW_F1_CONTROL_a_break_of_the_high_is_still_the_breakout(words):
    assert "inside_day_breakout" in [h["id"] for h in trader_terms.found(words)]


@pytest.mark.parametrize("words, guard", [
    ("inside day yesterday, mark it", "requires"),                              # no break of the high named
    ("inside day breakout, or a break below the inside day low", "unless"),    # a break DOWN too, past every phrase guard
    ("inside day break lower, or a break above its high", "not_followed_by"),  # a break of the high named too
])
def test_REVIEW_F1_each_guard_alone_keeps_the_term_out(words, guard):
    t = trader_terms.term("inside_day_breakout")
    assert t.get(guard) and "inside_day_breakout" not in [h["id"] for h in trader_terms.found(words)]


# F2 / F3: what clears and what does not clear the TTM-quarter rule
@pytest.mark.parametrize("said", [
    "Quarterly gross margin (not TTM), estimated from consecutive TTM readings.",
    "Quarterly gross margin, no TTM smoothing.",
    "Quarterly gross margin vs TTM",
    "Quarterly gross margin, derived from the change in TTM",
    "Gross margin per quarter (est, %)",
    "Quarterly GM (est, %)",
    "Gross margin by quarter",
])
def test_REVIEW_F2_disowning_ttm_does_not_clear_a_quarter_claim(said):
    assert data_catalogue.ttm_quarter_claims([said], ["EV-FGM-T0"]) == [said]


@pytest.mark.parametrize("said", [
    "Shows the TTM gross margin for each quarter since 2020.",
    "TTM gross margin in the quarter it was reported.",
    "The quarterly gross margin ladder (TTM).",
    "The line steps up the quarter margins expanded.",
    "The last quarter ROE jumped on a trailing basis.",
])
def test_REVIEW_F3_ttm_set_on_the_field_or_a_quarter_as_a_time_is_no_claim(said):
    assert data_catalogue.ttm_quarter_claims([said], ["EV-FGM-T0"]) == []


def test_REVIEW_F3_CONTROL_the_verify_runs_reply_is_still_caught():
    # it names TTM ("from consecutive TTM readings"), but not ON the field: still a claim
    got = data_catalogue.ttm_quarter_claims([T211_REPLY], ["EV-FGM-T0"])
    assert len(got) == 1 and "which is the single-quarter margin" in got[0]


# F4: a bare "intraday" or a length in minutes is no chart below a day
@pytest.mark.parametrize("words", [
    "mark days with an intraday reversal: low under the daily 20 EMA but close back above it",
    "volume over the 30 minute average",
    "the intraday range against the daily ATR",
    "an intraday reversal off the daily low",
])
def test_REVIEW_F4_no_chart_below_a_day_named_leaves_a_daily_read_as_the_value(words):
    ema = tf("D", call("ema", S("close"), N(20)))
    tree = op("&&", op("<", S("low"), ema), op(">", S("close"), ema))
    env, unwrapped = dc.mend_daily_read_on_days(patch(create([{"key": "r", "label": "Reversal", "tree": tree}])),
                                                DAILY, words)
    assert unwrapped and formula(env["ops"][0]["outputs"][0]["tree"]) == "((low < ema(close, 20)) && (close > ema(close, 20)))"
    assert not dc.names_a_chart_below_a_day(words)


@pytest.mark.parametrize("words", [T129_WORDS, "on a 5 minute chart", "5-min bars", "on the hourly", "15m chart",
                                   "on intraday bars", "on the 5m"])
def test_REVIEW_F4_CONTROL_words_that_put_the_chart_below_a_day_do(words):
    assert dc.names_a_chart_below_a_day(words)


# F5: the member's own numbers are theirs, never the stated reading's
@pytest.mark.parametrize("words, rid", [
    ("double bottom undercut, lows within 30 bars and a 10% rally between", "double_bottom_undercut"),
    ("double bottom that undercuts the first by up to 1%, lows at most 20 bars apart", "double_bottom_undercut"),
    ("double bottom undercut on 3-bar pivots", "double_bottom_undercut"),
    ("wr7 over the last 10 bars", "wide_range_7"),
    ("Show HVY over 250 or 500 bars", "highest_volume"),
])
def test_REVIEW_F5_a_member_number_leaves_the_reading_to_the_member(words, rid):
    assert rid not in [r["id"] for r in door_readings.readings(words)]


@pytest.mark.parametrize("words, rid", [
    ("double bottom where the 2nd low undercuts the 1st a little", "double_bottom_undercut"),   # 2nd / 1st: no number
    ("double bottom undercut", "double_bottom_undercut"),
    ("wr7 wide range bars", "wide_range_7"),
    ("HVE HVY HVQ markers", "highest_volume"),
    ("highest volume in a year", "highest_volume"),
])
def test_REVIEW_F5_CONTROL_without_a_number_the_reading_stands(words, rid):
    assert rid in [r["id"] for r in door_readings.readings(words)]


def test_REVIEW_F5_every_reading_that_pins_a_number_yields_to_the_members():
    pinned = {"wide_range_7", "highest_volume", "double_bottom_undercut"}
    rows = {r["id"]: r for r in door_readings.load()["readings"]}
    assert pinned <= set(rows) and all(rows[i].get("unless") for i in pinned)


def test_REVIEW_F5_the_door_never_says_5_percent_of_a_build_with_another_number():
    tree = reading()["tree"]
    ten = json.loads(json.dumps(tree).replace('{"type": "num", "value": 1.05}', '{"type": "num", "value": 1.1}'))
    assert ten != tree

    def built(t):
        return patch(create([{"key": "db", "label": "Double bottom", "tree": t}]))
    assert door_readings.door_notes(built(tree), "double bottom undercut")            # the reading, built: said
    assert door_readings.door_notes(built(ten), "double bottom undercut") == []       # another number: never said


# F6: the last attempt's soft pass is on the turn's trace in both lanes
def test_REVIEW_F6_the_script_lane_records_the_softened_gate(js_model):
    js_model["answers"] += [script(T211_SOURCE, T211_REPLY), script(T211_SOURCE, T211_REPLY)]
    trace = {}
    r = sjs.js_turn(T211_WORDS, user_id="u1", chart=DAILY, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1", trace=trace)
    assert r["ok"] and shapes.TTM_QUARTER_GATE in trace.get("softened", "").split(",")


def test_REVIEW_F6_the_formula_lane_records_the_softened_gate(conv, clean_env, model, monkeypatch):
    seen = []
    turn = dc._converse_turn

    def keep(*a, **k):
        k["trace"] = k.get("trace") if k.get("trace") is not None else {}
        seen.append(k["trace"])
        return turn(*a, **k)
    monkeypatch.setattr(dc, "_converse_turn", keep)
    model([emits(t211_formula()), emits(t211_formula())])
    r = conv.converse(T211_WORDS, user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and seen and shapes.TTM_QUARTER_GATE in seen[-1].get("softened", "").split(",")


def test_REVIEW_F6_CONTROL_an_honest_build_softens_nothing(js_model):
    js_model["answers"] += [script(HONEST_SOURCE, HONEST_REPLY)]
    trace = {}
    sjs.js_turn(T211_WORDS, user_id="u1", chart=DAILY, cap_usd=3.0, calls=[], revision=0,
                contract_id="uct.authoring.patch/1", trace=trace)
    assert "softened" not in trace


# ═══ RE-REVIEW OF #3751: an `unless` reads only the words ABOUT its term, never the whole request ═════════════════════

# N1: a moving average, a bare "the 200 day", or the reading's own default is not the member's window
@pytest.mark.parametrize("words, rid", [
    ("double bottom undercut, only above the 200 day moving average", "double_bottom_undercut"),
    ("double bottom undercut with volume above its 50 day average", "double_bottom_undercut"),
    ("double bottom undercut with pivots of 5 bars", "double_bottom_undercut"),
    ("double bottom undercut, lows within 60 bars", "double_bottom_undercut"),
    ("wr7 bars above the 50 day sma", "wide_range_7"),
    ("wr7 over the last 7 bars", "wide_range_7"),
    ("hvq markers when price is above the 200 day", "highest_volume"),
    ("hvq markers when price is above the 200 day, and HVY", "highest_volume"),
    ("HVY over 252 bars", "highest_volume"),
])
def test_REVIEW_N1_an_ma_or_the_readings_own_number_keeps_the_reading(words, rid):
    assert rid in [r["id"] for r in door_readings.readings(words)]


@pytest.mark.parametrize("words, rid", [
    ("double bottom undercut on 10 bar pivots", "double_bottom_undercut"),
    ("double bottom undercut with pivots of 3", "double_bottom_undercut"),
    ("double bottom undercut, lows within 40 bars", "double_bottom_undercut"),
    ("wr7 over the last 10 days", "wide_range_7"),
    ("hvq over the last 100 days", "highest_volume"),
    ("HVY over 200 days", "highest_volume"),
])
def test_REVIEW_N1_CONTROL_the_members_own_window_still_drops_it(words, rid):
    assert rid not in [r["id"] for r in door_readings.readings(words)]


# N2: the breakout's `unless` reads the BREAK, not a stop, a short of the failure or a filter elsewhere in the request
@pytest.mark.parametrize("words", [
    "inside day breakout, stop below the inside day low",
    "inside day breakout with the inside day low as the stop",
    "go long on an inside day breakout, short the failure",
    "inside day breakout, only when not below the open",
    "price breaks the inside day to the upside",
])
def test_REVIEW_N2_a_stop_or_a_filter_elsewhere_keeps_the_breakout(words):
    assert "inside_day_breakout" in [h["id"] for h in trader_terms.found(words)]


@pytest.mark.parametrize("words", [
    "inside day breakout, or a break below the inside day low",
    "inside day breakdown",
    "price breaks the inside day to the downside",
    "inside day break of the low",
])
def test_REVIEW_N2_CONTROL_a_break_down_is_still_not_the_breakout(words):
    assert "inside_day_breakout" not in [h["id"] for h in trader_terms.found(words)]


# N3: one bar of the session, a reading of a bar, or "intraday candles" names no chart below a day
@pytest.mark.parametrize("words", [
    "days with long intraday candles",
    "the first 30 minutes bar volume",
    "the first 30 minute bars",
    "the 30 minute bar volume against the daily average",
])
def test_REVIEW_N3_a_session_bar_or_intraday_candles_name_no_chart(words):
    assert not dc.names_a_chart_below_a_day(words)
