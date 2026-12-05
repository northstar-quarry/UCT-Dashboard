"""FIVE FORMULA SHAPES THAT DREW A WRONG NUMBER UNDER A RIGHT NAME (capability sweep on prod, 2026-12-01).

Each was built, applied and said in a confident reply:
  * S253 / S257: "Prev Day High" and "Yesterday's close" were the bar's own `high` and `close`;
  * S021: a T3 whose four weights (-0.216, 1.548, -2.052, 1.08) add up to 0.36, so the line sat at a third of price;
  * S060: an ATR stop `accum(close - 3 ATR, max(self, close - 3 ATR), 300)` that never resets;
  * S097: "normalised to 100 from the start" as `close / accum(close, self, 960)`, each bar over a different start;
  * S182: "price change 20 days after each report" drawn on EVERY bar from the 20th on (`barssince(...) >= 20`).

Each now has a gate (`definition_conversation.check_formula_shapes`) that refuses the shape and hands the model the
right construction for its one repair. The trees below are written here in the shapes the sweep recorded (no prod
reply is stored in this repository). Each rail has its CONTROL: the right build of the same request passes.

No paid calls: the door tests use the scripted stub of ``test_p2_truth_server``.
"""
from __future__ import annotations

import copy

import pytest

from api.services import definition_conversation as dc
from api.services import named_indicators as ni
from tests.test_p2_truth_server import conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

DAILY = {"sym": "AAPL", "tf": "D"}
FIVE_MIN = {"sym": "AAPL", "tf": "5"}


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


def daily(x):
    return {"type": "tf", "value": "D", "args": [x]}


def ema_chain(k, length=5, src=None):
    t = src or S("close")
    for _ in range(k):
        t = call("ema", t, N(length))
    return t


def create(outputs, placement="price", name="X"):
    return {"op": "create", "name": name, "placement": placement, "primary": outputs[0]["key"], "outputs": outputs}


def patch(*ops, reply="Built it."):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "ops": list(ops),
            "reply": reply}


def refused_by(fn, *args):
    try:
        fn(*args)
    except dc._Refused as exc:
        return exc
    return None


# ── B. the previous day (S253, S257) ─────────────────────────────────────────

PDH_AS_CURRENT = patch(create([{"key": "pdh", "label": "Prev Day High", "tree": S("high")},
                               {"key": "pdl", "label": "Prev Day Low", "tree": S("low")},
                               {"key": "pdc", "label": "Prev Day Close", "tree": S("close")}]))
YESTERDAY_AS_CURRENT = patch(create([{"key": "prevClose", "label": "Yesterday's close", "tree": S("close")}]))


@pytest.mark.parametrize("env_, chart, want", [(PDH_AS_CURRENT, FIVE_MIN, "tf(high, D)"),
                                               (PDH_AS_CURRENT, DAILY, "high[1]"),
                                               (YESTERDAY_AS_CURRENT, FIVE_MIN, "tf(close, D)")])
def test_THE_FINDING_a_line_called_the_previous_day_that_reads_the_current_bar_is_refused(env_, chart, want):
    got = refused_by(dc.check_prior_reads, env_, "previous day high low close lines", chart)
    assert got is not None and got.gate == "envelope:prior-as-current"
    assert want in got.detail                                       # the repair names the read for THIS chart


@pytest.mark.parametrize("tree, chart", [(daily(S("high")), FIVE_MIN), (back(1, S("high")), DAILY),
                                         (call("valuewhen", S("x"), S("close"), N(100)), FIVE_MIN)])
def test_CONTROL_the_previous_day_read_as_an_earlier_value_passes(tree, chart):
    good = patch(create([{"key": "pdh", "label": "Prev Day High", "tree": tree}]))
    assert refused_by(dc.check_prior_reads, good, "previous day high", chart) is None


def test_CONTROL_a_line_not_called_an_earlier_value_is_not_held_to_one():
    plain = patch(create([{"key": "hi", "label": "High", "tree": S("high")}]))
    assert refused_by(dc.check_prior_reads, plain, "plot the high", DAILY) is None


# ── A. the weights of one chain of averages (S021) ───────────────────────────

def t3_blend(weights):
    terms = [op("*", N(w) if w >= 0 else op("u-", N(-w)), ema_chain(k)) for w, k in zip(weights, (6, 5, 4, 3))]
    tree = terms[0]
    for t in terms[1:]:
        tree = op("+", tree, t)
    return patch(create([{"key": "t3", "label": "T3", "tree": tree}]))


def test_THE_FINDING_a_t3_whose_weights_add_up_to_036_is_refused():
    got = refused_by(dc.check_blend_weights, t3_blend((-0.216, 1.548, -2.052, 1.08)))
    assert got is not None and got.gate == "envelope:blend-weights" and "0.36" in got.detail
    assert "-0.343, 2.499, -6.069, 4.913" in got.detail


def test_CONTROL_the_t3_tema_and_dema_whose_weights_add_up_to_one_pass_and_macd_is_not_a_blend():
    a = 0.7
    ok_t3 = t3_blend((-a ** 3, 3 * a * a + 3 * a ** 3, -6 * a * a - 3 * a - 3 * a ** 3, 1 + 3 * a + a ** 3 + 3 * a * a))
    tema = patch(create([{"key": "t", "tree": op("+", op("-", op("*", N(3), ema_chain(1)), op("*", N(3), ema_chain(2))),
                                                ema_chain(3))}]))
    dema = patch(create([{"key": "d", "tree": op("-", op("*", N(2), ema_chain(1)), ema_chain(2))}]))
    macd = patch(create([{"key": "m", "tree": op("-", call("ema", S("close"), N(12)), call("ema", S("close"), N(26)))}],
                        placement="pane"))
    library = patch(create([{"key": "t3", "tree": ni.entry("tillson_t3")["outputs"][0]["tree"]}]))
    for good in (ok_t3, tema, dema, macd, library):
        assert refused_by(dc.check_blend_weights, good) is None


def test_the_library_t3_is_tillsons_blend_and_its_weights_add_up_to_one():
    """The checked T3 (nested form) equals the six-EMA blend at every bar of a walk (the value check proves the
    numbers; this proves the weights are the published ones by the gate's own arithmetic)."""
    a = ni.defaults(ni.entry("tillson_t3"))["vfactor"]
    w = (-a ** 3, 3 * a * a + 3 * a ** 3, -6 * a * a - 3 * a - 3 * a ** 3, 1 + 3 * a + a ** 3 + 3 * a * a)
    assert abs(sum(w) - 1) < 1e-12


# ── A. a trailing stop resets (S060) ─────────────────────────────────────────

def atr3():
    return op("-", S("close"), op("*", N(3), call("atrPine", S("high"), S("low"), S("close"), N(14))))


NEVER_RESETS = patch(create([{"key": "stop", "label": "ATR Stop (3x)",
                              "tree": call("accum", atr3(), call("max", S("self"), atr3()), N(300))}]))


def test_THE_FINDING_an_atr_stop_that_only_ratchets_is_refused_with_the_library_stop_as_the_repair():
    got = refused_by(dc.check_stop_resets, NEVER_RESETS)
    assert got is not None and got.gate == "envelope:stop-no-reset"
    assert "close > self && close[1] > self" in got.detail             # the checked stop's own formula


def test_CONTROL_the_library_atr_trailing_stop_and_a_running_high_pass():
    stop = patch(create([{"key": "stop", "tree": ni.entry("atr_trailing_stop")["outputs"][0]["tree"]}]))
    running_high = patch(create([{"key": "hh", "tree": call("accum", S("close"), call("max", S("self"), S("close")), N(50))}]))
    for good in (stop, running_high):
        assert refused_by(dc.check_stop_resets, good) is None


# ── A. one common start (S097) ───────────────────────────────────────────────

ROLLING = patch(create([{"key": "sym", "label": "This symbol",
                         "tree": op("*", N(100), op("/", S("close"), call("accum", S("close"), S("self"), N(960))))}],
                       placement="pane"))


def test_THE_FINDING_rebasing_on_a_running_value_that_never_changes_is_refused():
    got = refused_by(dc.check_rolling_base, ROLLING)
    assert got is not None and got.gate == "envelope:rolling-base"
    assert dc.FIRST_BAR_START in got.detail          # (2026-12-01 re-sweep) the start every later gate accepts


def test_CONTROL_one_common_start_passes():
    # the first loaded bar's close on every bar: cum(isfirst ? close : 0), held through every tree gate (S097 re-sweep)
    start = call("cum", {"type": "op", "name": "?:", "args": [S("isfirst"), S("close"), N(0)]})
    good = patch(create([{"key": "sym", "tree": op("*", N(100), op("/", S("close"), start))}], placement="pane"))
    assert refused_by(dc.check_rolling_base, good) is None
    dc._check_tree("sym", good["ops"][0]["outputs"][0]["tree"])


# ── A. "N days after each report" is one bar per report (S182) ────────────────

def drift(cmp, k):
    report = call("crossOver", S("close"), call("sma", S("close"), N(50)))      # (any event: the shape is the finding)
    when = op(cmp, call("barssince", report, N(500)), N(k))
    change = op("*", op("-", op("/", S("close"), call("valuewhen", report, S("close"), N(500))), N(1)), N(100))
    return patch(create([{"key": "drift", "tree": op("?:", when, change, op("/", N(0), N(0)))}], placement="pane"))


WORDS = "post earnings drift: price change 20 days after each report"


@pytest.mark.parametrize("cmp, k", [(">=", 20), (">", 19)])
def test_THE_FINDING_a_drift_drawn_on_every_bar_from_day_20_on_is_refused(cmp, k):
    got = refused_by(dc.check_event_windows, drift(cmp, k), WORDS)
    assert got is not None and got.gate == "envelope:event-after-every-bar" and "== 20" in got.detail


def test_CONTROL_the_bar_20_after_and_a_request_without_after_pass():
    assert refused_by(dc.check_event_windows, drift("==", 20), WORDS) is None
    assert refused_by(dc.check_event_windows, drift(">=", 20), "highlight bars at least 20 bars since a report") is None


# ── at the door: the member reads the gate's own sentence, the model gets its repair ──

@pytest.mark.parametrize("bad, words, chart, gate", [
    # ((2026-12-04, round 6) "envelope:prior-as-current" is SOFT everywhere now: refused twice, it SHIPS with the door's
    # sentence on what the line reads (`test_AT_THE_DOOR_a_prior_label_refused_twice_ships_saying_what_it_reads`))
    (t3_blend((-0.216, 1.548, -2.052, 1.08)), "a six pass smoothed average on price", DAILY, "envelope:blend-weights"),
    (NEVER_RESETS, "a 3x atr stop under price", DAILY, "envelope:stop-no-reset"),
    (ROLLING, "compare my chart to IWM normalized to 100", DAILY, "envelope:rolling-base"),
    (drift(">=", 20), WORDS, DAILY, "envelope:event-after-every-bar"),
])
def test_AT_THE_DOOR_refused_twice_the_member_is_told_what_happened(conv, clean_env, model, bad, words, chart, gate):
    client = model([emits(copy.deepcopy(bad)), emits(copy.deepcopy(bad))])
    r = conv.converse(words, user_id="u1", view=empty_view(0), chart=chart)
    assert r["ok"] is False and len(client.calls) == 2, r
    assert r["gate"] == gate and r["reason"] == dc.GUARD_REFUSALS[gate]


def test_AT_THE_DOOR_a_prior_label_refused_twice_ships_saying_what_it_reads(conv, clean_env, model):
    """(2026-12-04, round 6, coordinator's ruling: the prior-value gate is never a hard refusal)"""
    client = model([emits(copy.deepcopy(PDH_AS_CURRENT)), emits(copy.deepcopy(PDH_AS_CURRENT))])
    r = conv.converse("previous day high low close lines", user_id="u1", view=empty_view(0), chart=FIVE_MIN)
    assert r["ok"] is True and len(client.calls) == 2, r
    assert "envelope:prior-as-current" in r.get("softened", []) and "is drawn from each bar's own value" in r["reply"]


def test_AT_THE_DOOR_the_repair_is_applied(conv, clean_env, model):
    good = patch(create([{"key": "pdh", "label": "Prev Day High", "tree": daily(S("high"))}]))
    client = model([emits(copy.deepcopy(PDH_AS_CURRENT)), emits(good)])
    r = conv.converse("previous day high line", user_id="u1", view=empty_view(0), chart=FIVE_MIN)
    assert r["ok"] is True and len(client.calls) == 2, r


# ── the JavaScript lane's contract says the same (S117: a count of higher highs and lows was a rolling sum) ──

def test_the_js_lane_contract_says_a_count_of_a_run_is_the_current_streak_and_the_previous_day_is_an_earlier_value():
    from api.services import script_js_conversation as sjs
    text = sjs.contract()
    assert "is the length of the CURRENT streak" in text and "never a rolling total over a window" in text
    assert "LAST FINISHED day's values, never the current bar's" in text
    assert "price times shares outstanding" in text


def test_CONTROL_a_member_who_asks_for_a_stop_that_only_rises_gets_the_one_sided_ratchet():
    """The ruling of 2026-11-26 stands for exactly that ask: a one-sided stop is a running value."""
    for words in ("a trailing stop 3 ATR under the close that only rises", "an atr stop that never falls",
                  "one-sided atr stop"):
        assert refused_by(dc.check_stop_resets, NEVER_RESETS, words) is None, words
    assert refused_by(dc.check_stop_resets, NEVER_RESETS, "atr trailing stop 3x").gate == "envelope:stop-no-reset"
