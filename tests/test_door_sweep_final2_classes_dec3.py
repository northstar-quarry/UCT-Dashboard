"""(2026-12-03 regression re-check of the Create Indicator door) six classes of fault, each held as a rule about the SHAPE
of what was built or said, never one request.

  1. A NUMBER USED AS A YES/NO (T057). "Within the last N bars" written as a bare ``barssince(X, n)`` under ``&&``: a count
     is 0 (NO) on its event bar and YES on every other, so the signal was the opposite of the words.
     ``check_yes_no_conditions`` asks the formula table's own ``yields`` resolver (``scan_definition.is_boolean_tree``).
     HARD.
  2. A TIME WINDOW COUNTED AS STAMP GAPS (T122, the JavaScript lane). "30 minutes below" on 5-minute bars counted the
     minutes between bar stamps from 0 and needed 7 closes. A contract rule (rule 13): N minutes on M-minute bars is N / M
     closes. Prompt rule, railed on its text.
  3. A NAMED SMOOTHING SWAPPED FOR A LOOKALIKE (T046). Twiggs Money Flow was built with a 21-bar EMA; Twiggs' published
     smoothing is Wilder's. It is now a checked library entry, so the named-formula gate holds its smoothing.
  4. AN INVENTED READ SUFFIX (T177). ``<read>@<the chart's own symbol>`` is the plain read (mended, never refused); a
     schema refusal tells the model the exact spelling; the member never reads "the change format".
  5. A DECLINE'S REASON CUT TO A FRAGMENT (T287). The held-data corrector cut the reason's opening sentence by its words
     ("Fund holdings data."). A decline's reason is never cut now.
  6. ASKED WHAT THE WORDS ALREADY SAID (T242). A prompt rule (what the words state is settled; default the rest and say
     so), railed on its text.

Every request below is paraphrased; every tree is written here by hand in the shape the grading recorded. No paid calls.
"""
from __future__ import annotations

import pathlib
import time

import anthropic
import httpx
import pytest

from api.services import data_catalogue as cat
from api.services import definition_conversation as dc
from api.services import named_indicators as ni
from tests.test_door_variety_rule_classes_dec2 import N, S, back, call, create, marker, one, op, patch, refused_by
from tests.test_p2_truth_server import conv, emits, empty_view, env, model, out, view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

ROOT = pathlib.Path(__file__).resolve().parents[1]
CHART = {"sym": "AAPL", "tf": "D"}
GATE = "envelope:number-as-yes-no"


# ── 1. a number used as a yes/no ─────────────────────────────────────────────

RS = op("/", S("close"), {"type": "sym", "value": "SPY", "args": [S("close")]})
RS_HIGH = op(">=", RS, call("highest", RS, N(252)))
H52 = call("highest", S("high"), N(252))
BAND = op("&&", op("<=", op("*", N(0.85), H52), S("close")), op("<=", S("close"), op("*", N(0.95), H52)))
#: what the re-check built: the count bare under &&, its "< 5" dropped
T057_BUILD = op("&&", call("barssince", RS_HIGH, N(5)), BAND)
T057_RIGHT = op("&&", op("<", call("barssince", RS_HIGH, N(500)), N(5)), BAND)


@pytest.mark.parametrize("tree, said", [
    (T057_BUILD, "COUNT of bars"),                                                   # the finding
    (op("!", call("barssince", RS_HIGH, N(5))), "COUNT of bars"),                    # under !
    (op("||", BAND, call("barssince", RS_HIGH, N(5))), "COUNT of bars"),             # under ||, second
    (op("?:", call("barssince", RS_HIGH, N(5)), N(1), N(0)), "COUNT of bars"),        # as the ?: condition
    (op("&&", call("valuewhen", RS_HIGH, S("close"), N(5)), BAND), "held since"),     # a value held since an event
    (op("&&", S("close"), BAND), "a number"),                                        # a price
    (op("&&", op("-", S("close"), S("open")), BAND), "a number"),                    # arithmetic
    (op("&&", call("sma", S("volume"), N(50)), BAND), "a number"),                    # an average
    (op("&&", back(1, call("barssince", RS_HIGH, N(5))), BAND), "COUNT of bars"),     # under an offset
    (op("&&", N(5), BAND), "a number"),                                               # a literal other than 0 / 1
])
def test_THE_FINDING_a_number_where_a_yes_no_belongs_is_refused(tree, said):
    got = refused_by(dc.check_yes_no_conditions, one("Signal", tree))
    assert got is not None and got.gate == GATE, tree
    assert said in got.detail and "must be a yes/no" in got.detail


def test_THE_REPAIR_writes_the_comparison_the_words_mean():
    detail = refused_by(dc.check_yes_no_conditions, one("Signal", T057_BUILD)).detail
    assert "within the last N bars, this one included: barssince(X, n) < N" in detail
    assert "barssince(X, n) == 0" in detail and "barssince(X, n) >= N" in detail
    assert "NO on the event bar and YES on every other bar" in detail


@pytest.mark.parametrize("tree", [
    T057_RIGHT,                                                                      # the comparison the words mean
    op("&&", call("crossOver", S("close"), call("sma", S("close"), N(20))), call("rising", S("close"), N(3))),
    op("?:", RS_HIGH, N(1), N(0)),                                                   # cond ? 1 : 0
    op("&&", op("?:", RS_HIGH, N(1), N(0)), BAND),                                   # ... used as a yes/no
    op("&&", S("showSignals"), BAND),                                                # a member's 0/1 setting
    op("&&", {"type": "sym", "value": "SCR:STAGE2", "args": [S("close")]}, BAND),    # a UCT data flag (1 / 0)
    op("&&", op("!", call("na", call("pivothigh", S("high"), N(5), N(5)))), BAND),   # !na(...)
    op("&&", back(1, RS_HIGH), BAND),                                                # a yes/no a bar back
    op("&&", N(1), BAND),                                                            # a 0/1 literal
    op("&&", {"type": "tf", "value": "W", "args": [RS_HIGH]}, BAND),                  # a yes/no on weekly bars
    op("?:", BAND, S("close"), op("/", N(0), N(0))),                                 # a value where, else blank
    # a latch: a running value that starts as a yes/no and steps as one ("in a long" until the exit)
    op("&&", call("accum", N(0), op("?:", RS_HIGH, N(1), op("?:", op("<", S("close"), H52), N(0), S("self"))), N(300)),
       BAND),
])
def test_CONTROL_a_yes_no_by_the_table_a_setting_a_data_flag_and_a_latch_pass(tree):
    assert refused_by(dc.check_yes_no_conditions, one("Signal", tree)) is None, tree


UP = op(">", S("close"), S("open"))
#: a running value's own name, with its keys in the other order (a model's JSON keeps no key order)
SELF_REORDERED = {"name": "self", "type": "series"}


@pytest.mark.parametrize("tree", [
    op("&&", op("?:", S("useFilter"), S("trendOk"), N(1)), UP),                    # an output read by its key, or 1
    op("&&", op("?:", S("useWeekly"), S("weeklySig"), S("dailySig")), UP),          # one of two outputs by a setting
    op("&&", op("?:", S("useStage"), {"type": "sym", "value": "SCR:STAGE2", "args": [S("close")]}, N(1)), UP),
    op("&&", op("?:", S("useA"), S("flagB"), N(1)), UP),                            # a setting's own 0/1
    op("&&", op("?:", op(">", S("volume"), N(0)), call("crossOver", S("close"), call("sma", S("close"), N(20))),
                op("/", N(0), N(0))), UP),                                          # a cross, else blank
    op("&&", call("accum", N(0), op("?:", RS_HIGH, N(1), op("?:", op("<", S("close"), H52), N(0), SELF_REORDERED)),
                  N(300)), UP),                                                     # the latch, keys reordered
])
def test_REVIEW_F1_CONTROL_a_choice_between_untyped_leaves_passes_as_each_leaf_does_alone(tree):
    """(review of #3809, F1) a leaf no table can type is a 0/1 to the resolver wherever it sits: inside a ?: under &&
    exactly as bare."""
    assert refused_by(dc.check_yes_no_conditions, one("Signal", tree)) is None, tree


@pytest.mark.parametrize("tree", [
    op("&&", op("?:", S("useA"), call("barssince", RS_HIGH, N(5)), N(1)), UP),      # a count in one arm
    op("&&", op("?:", S("useA"), S("close"), N(1)), UP),                            # a price in one arm
    op("&&", op("?:", S("useA"), op("-", S("close"), S("open")), N(1)), UP),        # arithmetic in one arm
    op("&&", call("accum", N(0), op("+", S("self"), N(1)), N(300)), UP),            # a running COUNT is no latch
])
def test_REVIEW_F1_a_number_in_any_arm_is_still_refused(tree):
    got = refused_by(dc.check_yes_no_conditions, one("Signal", tree))
    assert got is not None and got.gate == GATE, tree


def _coloured(when):
    return patch(create([{"key": "line", "label": "Line", "tree": call("sma", S("close"), N(20))}]),
                 {"op": "set_color_states", "output": "line", "states": [{"when": when, "color": "#089981"}],
                  "otherwise": "#f23645"})


def test_REVIEW_F3_a_colour_state_drawn_on_a_number_is_refused_and_on_an_output_key_is_not():
    got = refused_by(dc.check_yes_no_conditions, _coloured(op("-", S("close"), S("open"))))
    assert got is not None and got.gate == GATE and "colour state" in got.detail
    assert refused_by(dc.check_yes_no_conditions, _coloured(S("bullish"))) is None          # another output, by key
    assert refused_by(dc.check_yes_no_conditions, _coloured(UP)) is None                    # a comparison


def test_a_marker_or_a_yes_no_alert_on_a_count_is_refused_and_on_a_pivot_price_is_not():
    count = call("barssince", RS_HIGH, N(5))
    got = refused_by(dc.check_yes_no_conditions, patch(create([{"key": "sig", "label": "S", "tree": count}]), marker("sig")))
    assert got is not None and got.gate == GATE and "marker" in got.detail
    alert = {"op": "request_alert", "output": "sig", "triggerPolicy": "becomes_true"}
    got = refused_by(dc.check_yes_no_conditions, patch(create([{"key": "sig", "label": "S", "tree": count}]), alert))
    assert got is not None and "alert" in got.detail
    # CONTROLS: a pivot's price is blank off its event (the marker marks the pivots); a yes/no; a number alert
    pivot = call("pivothigh", S("high"), N(5), N(5))
    assert refused_by(dc.check_yes_no_conditions, patch(create([{"key": "p", "label": "P", "tree": pivot}]), marker("p"))) is None
    assert refused_by(dc.check_yes_no_conditions, patch(create([{"key": "s", "label": "S", "tree": RS_HIGH}]), marker("s"))) is None
    numeric = {"op": "request_alert", "output": "v", "condition": "above", "threshold": 5}
    assert refused_by(dc.check_yes_no_conditions, patch(create([{"key": "v", "label": "V", "tree": count}]), numeric)) is None


def test_every_checked_library_formula_passes_so_the_named_gate_and_this_one_never_disagree():
    for e in ni.entries():
        for o in e["outputs"]:
            assert refused_by(dc.check_yes_no_conditions, patch(create([{"key": "x", "label": "x", "tree": o["tree"]}],
                                                                       placement="pane"))) is None, (e["id"], o["key"])


# ── 1b. (review of #3809) what the gate typed as untyped, and what it typed as a number ──

DOWN = op("<", S("close"), S("open"))
PRICE_LINE = {"key": "priceLine", "label": "SMA 20", "tree": call("sma", S("close"), N(20))}
COUNT_OUT = {"key": "cnt", "label": "Bars since up", "tree": call("barssince", UP, N(50))}
BOOL_OUT = {"key": "bullish", "label": "Bullish", "tree": op("&&", UP, op(">", S("close"), call("sma", S("close"), N(50))))}
ON = {"key": "on", "label": "Use it", "type": "bool", "default": True}


def _sig(tree, *others, inputs=None):
    """One create: the outputs ``others`` and a signal ``sig`` reading them by key."""
    return patch(create([*others, {"key": "sig", "label": "Signal", "tree": tree}], inputs=inputs))


def _dr(ticker):
    return {"type": "sym", "value": ticker, "args": [S("close")]}


@pytest.mark.parametrize("envelope", [
    _sig(op("&&", S("priceLine"), UP), PRICE_LINE),                                       # an output holding a price
    _sig(op("&&", S("cnt"), UP), COUNT_OUT),                                              # an output holding a count
    _sig(op("&&", op("?:", S("on"), S("priceLine"), N(1)), UP), PRICE_LINE, inputs=[ON]),  # ... in one arm of a ?:
    _sig(op("&&", back(1, S("cnt")), UP), COUNT_OUT),                                     # ... a bar back
    _sig(op("||", DOWN, S("mid")), PRICE_LINE,                                            # through a chain of keys
         {"key": "mid", "label": "Mid", "tree": S("priceLine")}),
    _sig(op("!", S("cnt")), COUNT_OUT),                                                   # under !
    _sig(op("?:", S("cnt"), N(1), N(0)), COUNT_OUT),                                      # as a ?: condition
])
def test_GAP1_an_output_read_by_its_key_is_typed_as_its_tree(envelope):
    """(review of #3809, gap 1) an output key was a 0/1 to the resolver whatever it held: ``priceLine && up`` over an
    SMA passed. A key is now the tree it names."""
    got = refused_by(dc.check_yes_no_conditions, envelope)
    assert got is not None and got.gate == GATE, envelope
    assert "must be a yes/no" in got.detail


def test_GAP1_a_view_output_read_by_its_key_is_typed_as_its_tree():
    working = view(1, [out("priceLine", call("sma", S("close"), N(20)), label="SMA 20")], name="SMA")
    add = patch({"op": "add_output", "key": "sig", "label": "Signal", "tree": op("&&", S("priceLine"), UP)})
    got = refused_by(dc.check_yes_no_conditions, add, working)
    assert got is not None and got.gate == GATE
    # this change's own tree for the key comes first: the same key re-written as a yes/no passes
    both = patch({"op": "set_output_tree", "output": "priceLine", "tree": UP},
                 {"op": "add_output", "key": "sig", "label": "Signal", "tree": op("&&", S("priceLine"), UP)})
    assert refused_by(dc.check_yes_no_conditions, both, working) is None
    # CONTROL: a view's yes/no output passes
    bool_view = view(1, [out("bullish", BOOL_OUT["tree"], label="Bullish")], name="B")
    add = patch({"op": "add_output", "key": "sig", "label": "Signal", "tree": op("&&", S("bullish"), UP)})
    assert refused_by(dc.check_yes_no_conditions, add, bool_view) is None


def test_GAP1_a_marker_or_a_colour_state_on_a_key_holding_a_count_is_refused():
    got = refused_by(dc.check_yes_no_conditions, patch(create([COUNT_OUT, {"key": "sig", "label": "S", "tree": S("cnt")}]),
                                                       marker("sig")))
    assert got is not None and got.gate == GATE and "marker" in got.detail
    working = view(1, [out("cnt", COUNT_OUT["tree"], label="Count")], name="Count")
    got = refused_by(dc.check_yes_no_conditions, patch(marker("cnt")), working)     # a marker added on a view's count
    assert got is not None and got.gate == GATE and "marker" in got.detail
    coloured = patch(create([COUNT_OUT, PRICE_LINE]), {"op": "set_color_states", "output": "priceLine",
                                                       "states": [{"when": S("cnt"), "color": "#089981"}],
                                                       "otherwise": "#f23645"})
    got = refused_by(dc.check_yes_no_conditions, coloured)
    assert got is not None and "colour state" in got.detail
    # CONTROLS: a marker on a key holding a yes/no, on a view's yes/no, and a pivot's price read by its key
    assert refused_by(dc.check_yes_no_conditions, patch(create([BOOL_OUT, {"key": "sig", "label": "S",
                                                                           "tree": S("bullish")}]), marker("sig"))) is None
    bool_view = view(1, [out("bullish", BOOL_OUT["tree"], label="Bullish")], name="B")
    assert refused_by(dc.check_yes_no_conditions, patch(marker("bullish")), bool_view) is None
    pivot = {"key": "ph", "label": "Pivot", "tree": call("pivothigh", S("high"), N(5), N(5))}
    assert refused_by(dc.check_yes_no_conditions, patch(create([pivot, {"key": "sig", "label": "S", "tree": S("ph")}]),
                                                        marker("sig"))) is None


@pytest.mark.parametrize("envelope", [
    _sig(op("&&", S("bullish"), UP), BOOL_OUT),                                           # a yes/no output key
    _sig(op("&&", op("?:", S("on"), S("bullish"), N(1)), UP), BOOL_OUT, inputs=[ON]),      # ... or 1, by a setting
    _sig(op("&&", back(1, S("bullish")), UP), BOOL_OUT),                                  # ... a bar back
    _sig(op("&&", S("on"), UP), inputs=[ON]),                                             # a setting
    _sig(op("&&", op("!", S("on")), UP), inputs=[ON]),                                    # !setting
    # a setting named like an output is the setting's (a member's 0/1)
    patch(create([{"key": "on", "label": "On", "tree": call("sma", S("close"), N(20))},
                  {"key": "sig", "label": "S", "tree": op("&&", S("on"), UP)}], inputs=[ON])),
    # a cycle of keys (refused by the schema elsewhere) never loops here: untyped, it passes
    patch(create([{"key": "a", "label": "A", "tree": op("&&", S("b"), UP)},
                  {"key": "b", "label": "B", "tree": op("&&", S("a"), UP)}])),
])
def test_GAP1_CONTROL_a_yes_no_output_key_a_setting_and_a_cycle_pass(envelope):
    assert refused_by(dc.check_yes_no_conditions, envelope) is None, envelope


def _chain(depth):
    """``sig = k1 && up``, ``k1 = k2``, ..., ``k<depth> = barssince(up, 50)``: a count ``depth`` keys away."""
    outs = [{"key": f"k{i}", "label": f"K{i}", "tree": S(f"k{i + 1}")} for i in range(1, depth)]
    outs.append({"key": f"k{depth}", "label": "Count", "tree": call("barssince", UP, N(50))})
    return patch(create([*outs, {"key": "sig", "label": "S", "tree": op("&&", S("k1"), UP)}]))


def test_GAP1_a_chain_of_keys_is_followed_as_far_as_one_indicator_holds_outputs():
    assert dc._OUTPUT_KEY_DEPTH == 16                                     # the view's maxOutputs: no real chain is cut
    got = refused_by(dc.check_yes_no_conditions, _chain(dc._OUTPUT_KEY_DEPTH))
    assert got is not None and got.gate == GATE
    assert refused_by(dc.check_yes_no_conditions, _chain(dc._OUTPUT_KEY_DEPTH + 1)) is None   # past the cap: untyped


def test_GAP1_a_cycle_of_keys_is_followed_once_round_never_to_the_cap(monkeypatch):
    """``a`` reads ``b`` and ``b`` reads ``a`` (the schema refuses the cycle elsewhere): the walk stops at the first key
    already on its path, not after ``_OUTPUT_KEY_DEPTH`` turns."""
    outputs = {"a": op("&&", S("b"), UP), "b": op("&&", S("a"), UP)}
    calls = []
    real = dc._typed_for_yes_no

    def counted(node, *rest):
        calls.append(node)
        return real(node, *rest)

    monkeypatch.setattr(dc, "_typed_for_yes_no", counted)
    dc._typed_for_yes_no(S("a"), outputs)
    followed = [n for n in calls if any(n is t for t in outputs.values())]
    assert len(followed) == 2, len(followed)                             # a's tree, b's tree, then a again: untyped


@pytest.mark.parametrize("tree", [
    call("nz", back(1, UP), N(0)),                                                        # nz(cond[1], 0)
    call("nz", back(1, UP), N(1)),
    call("max", UP, DOWN),                                                                # max of two yes/no
    call("min", UP, DOWN),                                                                # min of two yes/no
    call("valuewhen", UP, op(">", S("volume"), N(0)), N(0)),                              # a past yes/no
    call("valuewhenOccurrence", UP, op(">", S("volume"), N(0)), N(1)),
    call("boolNaWithheld", UP, S("close")),                                               # the yes/no, masked
])
def test_GAP2_CONTROL_a_function_handing_back_one_of_its_yes_no_values_is_a_yes_no(tree):
    """(review of #3809, gap 2) these were refused (only the ``!= 0`` repair recovered them), and each is correct as
    written: the answer is one of its yes/no values."""
    assert refused_by(dc.check_yes_no_conditions, one("Signal", op("&&", tree, UP))) is None, tree
    assert refused_by(dc.check_yes_no_conditions, patch(create([{"key": "s", "label": "S", "tree": tree}]),
                                                        marker("s"))) is None, tree


@pytest.mark.parametrize("tree", [
    call("nz", S("close"), N(0)),                                                         # a price, or 0
    call("nz", back(1, UP), N(5)),                                                        # a yes/no, or 5
    call("max", UP, S("close")),                                                          # the larger of a yes/no and a price
    call("min", call("barssince", UP, N(50)), N(1)),                                      # a count, capped
    call("valuewhen", UP, S("close"), N(0)),                                              # a past price
    call("valuewhenOccurrence", UP, S("high"), N(1)),
    call("boolNaWithheld", S("close"), UP),                                               # a price, masked by a yes/no
])
def test_GAP2_a_function_handing_back_a_number_is_still_refused(tree):
    got = refused_by(dc.check_yes_no_conditions, one("Signal", op("&&", tree, UP)))
    assert got is not None and got.gate == GATE, tree


@pytest.mark.parametrize("ticker", ["EV-FOR-D0", "COT:A6:COMM", "FRED:BAMLC0A0CM", "ECON:USCORECPINSA", "SCR:BETA"])
def test_GAP3_a_bare_numeric_data_read_is_refused(ticker):
    """(review of #3809, gap 3) every data read was a 0/1 to the resolver: ``sym('EV-FOR-D0', close) && close > open``
    passed. Only a screener read (typed by the table's own column: ``SCR:BETA`` is a number) or a financial read whose
    catalog unit is a flag may be a 1 / 0."""
    assert ticker in dc.formula_data_reads()
    assert dc._catalog_field_unit(dc.formula_data_reads()[ticker].get("field")) != dc.FLAG_UNIT
    got = refused_by(dc.check_yes_no_conditions, one("Signal", op("&&", _dr(ticker), UP)))
    assert got is not None and got.gate == GATE, ticker
    # CONTROL: the comparison the words mean passes
    assert refused_by(dc.check_yes_no_conditions, one("Signal", op("&&", op(">", _dr(ticker), N(0)), UP))) is None


@pytest.mark.parametrize("ticker", ["SCR:STAGE2", "SCR:STAGE4", "SCR:PATTERN_ENGINE_VCP", "SCR:INDEX_SP500",
                                    "MY:OWN_ENTRIES", "EV-FUM-D0"])
def test_GAP3_CONTROL_a_screener_flag_and_a_journal_series_pass(ticker):
    """(review of #3816, F1) and ``EV-FUM-D0``, the UCT 20 membership: a financial read whose catalog unit is a flag."""
    assert refused_by(dc.check_yes_no_conditions, one("Signal", op("&&", _dr(ticker), UP))) is None, ticker


LATCH2 = call("accum2", N(0), N(300), N(0), N(0), op("?:", UP, N(1), op("?:", DOWN, N(0), S("state1"))), S("state2"))


@pytest.mark.parametrize("tree", [
    op(">", S("close"), call("sma", S("close"), N(20))),                                  # a comparison
    call("crossOver", S("close"), call("sma", S("close"), N(20))),                        # a cross
    S("showSignals"),                                                                     # a setting
    op("!", S("showSignals")),                                                            # !setting
    op("?:", UP, N(1), N(0)),                                                             # cond ? 1 : 0
    _dr("SCR:STAGE2"),                                                                    # a screener flag
    call("accum", N(0), op("?:", UP, N(1), op("?:", DOWN, N(0), S("self"))), N(300)),      # a latch
    LATCH2,                                                                               # a latch of two states
    S("sessionfirst"),                                                                    # a clock yes/no
    S("nr7"),                                                                             # a screener yes/no scalar
    {"type": "ltf", "value": "5", "args": [UP]},                                          # ltf(cond)
    {"type": "sym", "value": "SPY", "args": [UP]},                                        # sym('SPY', cond)
])
def test_CONTROL_every_yes_no_the_gate_must_never_refuse(tree):
    assert refused_by(dc.check_yes_no_conditions, one("Signal", op("&&", tree, BAND))) is None, tree
    assert refused_by(dc.check_yes_no_conditions, one("Signal", op("?:", tree, N(1), N(0)))) is None, tree


def test_CONTROL_a_marker_on_a_value_where_else_blank_passes():
    where_low = op("?:", UP, S("low"), op("/", N(0), N(0)))                              # cond ? low : 0/0
    assert refused_by(dc.check_yes_no_conditions, patch(create([{"key": "m", "label": "M", "tree": where_low}]),
                                                        marker("m"))) is None
    assert refused_by(dc.check_yes_no_conditions, patch(create([{"key": "m", "label": "M", "tree": where_low},
                                                                {"key": "s", "label": "S", "tree": S("m")}]),
                                                        marker("s"))) is None


def test_LIBRARY_every_entry_built_whole_passes():
    """Every checked library entry, built as the library writes it (all its outputs under their own keys, its params
    as settings): 0 refusals, so the named-formula gate and this one never disagree."""
    refused = []
    entries = ni.entries()
    for e in entries:
        outs = [{"key": o["key"], "label": o["key"], "tree": o["tree"]} for o in e["outputs"]]
        inputs = [{"key": p["key"], "label": p["key"], "type": "int", "default": p.get("default")}
                  for p in e.get("params") or [] if isinstance(p, dict) and p.get("key")]
        if refused_by(dc.check_yes_no_conditions, patch(create(outs, placement="pane", inputs=inputs))) is not None:
            refused.append(e["id"])
    assert len(entries) >= 79 and refused == [], refused


def test_AT_THE_DOOR_the_view_reaches_the_gate(conv, clean_env, model):
    """The door hands the view to the gate. (Reads of another output's key inside a tree are inlined by ``mend``
    before the gate runs; a marker ADDED on a view's existing output is not, and master let a marker on a view's count
    through.) The arrow on the count is repaired to the comparison the words mean."""
    working = view(1, [out("cnt", call("barssince", UP, N(50)), label="Bars since up", type_="value")], name="Count")
    first = patch(marker("cnt"), reply="Adds an arrow on the up bars.")
    second = patch({"op": "add_output", "key": "upNow", "label": "Up bar", "tree": op("==", S("cnt"), N(0))},
                   marker("upNow"), reply="Adds an arrow on the up bars.")
    first["baseRevision"] = second["baseRevision"] = 1
    client = model([emits(first), emits(second)])
    r = conv.converse("add an arrow on the up bars", user_id="u1", view=working, chart=CHART)
    assert r["ok"] is True and len(client.calls) == 2, (r.get("gate"), r.get("diagnostic"))
    assert r["usage"]["repair_gate"] == GATE


def test_AT_THE_DOOR_a_value_keeping_function_over_yes_no_is_built_first_time(conv, clean_env, model):
    """(gap 2) ``nz(up[1], 0) && up`` was refused on every attempt (a HARD gate that misjudges dead-ends a correct
    build); it is built on the first."""
    built = patch(create([{"key": "sig", "label": "Two up bars", "tree": op("&&", call("nz", back(1, UP), N(0)), UP)}]),
                  reply="Marks a second up bar in a row.")
    client = model([emits(built)])
    r = conv.converse("mark two up bars in a row", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("diagnostic"))


def test_AT_THE_DOOR_a_bare_event_read_is_repaired_to_the_comparison(conv, clean_env, model):
    """(gap 3) a bare numeric data read under && passed at the door; it is repaired."""
    first = patch(create([{"key": "sig", "label": "S", "tree": op("&&", _dr("EV-FOR-D0"), UP)}]), reply="Marks it.")
    second = patch(create([{"key": "sig", "label": "S", "tree": op("&&", op(">", _dr("EV-FOR-D0"), N(0)), UP)}]),
                   reply="Marks it.")
    client = model([emits(first), emits(second)])
    r = conv.converse("mark up bars while the read is above zero", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and len(client.calls) == 2, (r.get("gate"), r.get("diagnostic"))
    assert r["usage"]["repair_gate"] == GATE


def test_THE_GATE_is_hard_with_a_sentence_of_its_own():
    assert GATE in dc.GUARD_REFUSALS and GATE not in dc.SOFT_GATES
    assert "number" in dc.GUARD_REFUSALS[GATE] and "yes or no" in dc.GUARD_REFUSALS[GATE]


def test_AT_THE_DOOR_a_bare_count_is_repaired_to_the_comparison(conv, clean_env, model):
    first = env(0, [create([{"key": "sig", "label": "RS high, off the high", "tree": T057_BUILD}])],
                reply="Marks a fresh RS-line high in the last 5 sessions while price is 5-15% under its 52-week high.")
    second = env(0, [create([{"key": "sig", "label": "RS high, off the high", "tree": T057_RIGHT}])],
                 reply="Marks a fresh RS-line high in the last 5 sessions while price is 5-15% under its 52-week high.")
    client = model([emits(first), emits(second)])
    r = conv.converse("relative strength line at a fresh 52 week high within the past 5 sessions while price sits 5 to "
                      "15% under its high", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and len(client.calls) == 2, r
    assert r["usage"]["repair_gate"] == GATE


# ── 2. a time window below a day is a count of closes (the JavaScript lane's contract) ──

def test_THE_CONTRACT_says_a_time_window_is_n_over_m_closes_never_stamp_gaps():
    text = (ROOT / "api/data/script_lane_contract.md").read_text(encoding="utf-8")
    rule = next(line for line in text.splitlines() if line.startswith("13. "))
    assert "N minutes on M-minute bars is N / M bars, each a CLOSE" in rule
    assert "6 closes below it" in rule and "Never time the streak by the minutes BETWEEN bar stamps" in rule
    assert "needs one bar more than asked" in rule and "30 minutes, 6 bars on a 5-minute chart" in rule


def test_THE_CONTRACT_reaches_the_lanes_prompt():
    from api.services import script_js_conversation as js
    assert "A TIME WINDOW BELOW A DAY IS A COUNT OF CLOSES" in js.contract()


# ── 3. a named smoothing is the published one ────────────────────────────────

def _ad(trh, trl):
    return op("?:", op("==", trh, trl), N(0),
              op("*", op("/", op("-", op("-", S("close"), trl), op("-", trh, S("close"))), op("-", trh, trl)), S("volume")))


TRH = call("max", S("high"), back(1, S("close")))
TRL = call("min", S("low"), back(1, S("close")))
#: what the re-check built: Twiggs' true range, smoothed with a 21-bar EMA
T046_BUILD = op("/", call("ema", _ad(TRH, TRL), N(21)), call("ema", S("volume"), N(21)))


def test_twiggs_money_flow_is_a_checked_entry_with_wilders_smoothing():
    e = ni.entry("twiggs_money_flow")
    assert e is not None and e in ni.entries()
    formula = e["outputs"][0]["formula"]
    assert formula.startswith("rma(") and "/ rma(volume, {length})" in formula and "ema(" not in formula.replace("rma(", "")
    assert e["params"][0]["default"] == 21
    assert "Wilder" in e["evidence"]["published"]["says"] and e["evidence"]["published"]["by"] == "Colin Twiggs"


def test_the_words_reach_the_entry(conv):
    r = conv.understand_turn("twiggs money flow 21", CHART)
    assert r["refusal"] is None and [x["id"] for x in r["named"]] == ["twiggs_money_flow"], r


def test_the_checked_formula_is_accepted_and_the_ema_lookalike_is_not(conv):
    e = ni.entry("twiggs_money_flow")
    own = e["outputs"][0]
    conv.check_named(patch(create([{"key": own["key"], "label": own["label"], "tree": own["tree"]}], placement="pane")),
                     None, [e])
    with pytest.raises(conv._Refused) as caught:
        conv.check_named(patch(create([{"key": "tmf", "label": "TMF", "tree": T046_BUILD}], placement="pane")), None, [e])
    assert caught.value.gate == conv.NAMED_GATE


def test_CONTROL_the_entry_with_rma_written_by_hand_is_accepted(conv):
    e = ni.entry("twiggs_money_flow")
    rma_build = op("/", call("rma", _ad(TRH, TRL), N(21)), call("rma", S("volume"), N(21)))
    conv.check_named(patch(create([{"key": "tmf", "label": "Twiggs Money Flow", "tree": rma_build}], placement="pane")),
                     None, [e])


# ── 4. a read pinned to the chart's own symbol ───────────────────────────────

def _read(value):
    return {"type": "sym", "value": value, "args": [S("close")]}


def _ratio_patch(value):
    return patch(create([{"key": "ratio", "label": "P/C OI", "tree": _read(value)},
                         {"key": "avg20", "label": "20-day average", "tree": call("sma", _read(value), N(20))}],
                        placement="pane"), reply="A put/call open interest ratio with its 20-day average.")


def _values(envelope):
    return [n["value"] for _w, t in dc._trees_of(envelope) for n in dc._walk(t) if n.get("type") == "sym"]


def test_THE_FINDING_a_read_pinned_to_the_charts_own_symbol_is_the_plain_read():
    mended, n = dc.mend_chart_symbol_reads(_ratio_patch("EV-FOR-D0@AAPL"), CHART)
    assert n == 2 and _values(mended) == ["EV-FOR-D0", "EV-FOR-D0"]
    assert dc.check_envelope(mended, 0, None) is not None
    with pytest.raises(dc._Refused) as caught:                                     # as written, the schema refuses it
        dc.check_envelope(_ratio_patch("EV-FOR-D0@AAPL"), 0, None)
    assert caught.value.gate == "envelope:schema"


@pytest.mark.parametrize("value", [
    "EV-FOR-D0@NVDA",          # another symbol's pin: refused by name, never rewritten to this chart's
    "EV-FRA-D0@AAPL",          # a read the vocabulary serves for a symbol pin: valid as written, left alone
    "MY:OWN_ENTRIES@AAPL",     # a member's journal series: its own chart-scoped form, never touched
    "EV-FOR-D0",               # already plain
    "AAPL",                    # a ticker
])
def test_CONTROL_another_symbol_a_valid_pin_and_the_journal_form_are_left_as_written(value):
    envelope = _ratio_patch(value)
    mended, n = dc.mend_chart_symbol_reads(envelope, CHART)
    assert n == 0 and mended is envelope


def test_THE_REPAIR_says_another_symbols_read_is_not_served_and_never_offers_the_charts_own():
    """(review of #3809, F4) an NVDA pin on an AAPL chart is told it is not served, never handed AAPL's spelling (which
    would build AAPL's ratio under an NVDA label)."""
    with pytest.raises(dc._Refused) as caught:
        dc.check_envelope(_ratio_patch("EV-FOR-D0@NVDA"), 0, None)
    assert caught.value.gate == "envelope:schema"
    assert "of another symbol (NVDA) is not served" in caught.value.detail
    assert "do not substitute the chart's symbol" in caught.value.detail
    assert "sym('EV-FOR-D0', close)" not in caught.value.detail


def test_THE_REPAIR_names_the_plain_spelling_for_a_pin_written_in_the_wrong_case():
    with pytest.raises(dc._Refused) as caught:
        dc.check_envelope(_ratio_patch("ev-for-d0@aapl"), 0, None)
    assert caught.value.gate == "envelope:schema" and "sym('EV-FOR-D0', close)" in caught.value.detail


def test_THE_REPAIR_names_the_symbol_spelling_of_a_read_served_for_another_symbol():
    with pytest.raises(dc._Refused) as caught:
        dc.check_envelope(_ratio_patch("EV-FRA-D0@nvda"), 0, None)
    assert "EV-FRA-D0@<SYMBOL> in capitals" in caught.value.detail and "sym('EV-FRA-D0', close)" in caught.value.detail


def test_THE_MEMBER_never_reads_the_plumbings_change_format():
    said = dc.REFUSALS["envelope:schema"]
    assert "change format" not in said and "I changed nothing" in said          # (2026-12-09, audit D10) first person
    assert dc._Refused("envelope:schema", "ops/0: x").reason == said


def test_AT_THE_DOOR_the_pinned_read_builds_and_says_it_was_mended(conv, clean_env, model):
    answer = _ratio_patch("EV-FOR-D0@AAPL")
    client = model([emits(answer)])
    r = conv.converse("put call open interest ratio for aapl, plus a 20 day average", user_id="u1",
                      view=empty_view(0), chart=CHART)
    assert r["ok"] is True and len(client.calls) == 1, r
    assert dc.MEND_CHART_SYMBOL_READ in (r["usage"].get("mended") or ""), r["usage"]
    assert _values(r["envelope"]) == ["EV-FOR-D0", "EV-FOR-D0"]


# ── 5. a decline's reason is never cut ───────────────────────────────────────

#: the shape of the re-check's decline: a label-like opening, the true absence, then the offer (paraphrased)
DECLINE = ("Single-fund holdings: UCT reads no 13F filings by fund, so one mutual fund's position in AAPL cannot be "
           "charted. The closest is AAPL's institutional ownership summed across all institutions, never one fund's; "
           "say the word and I'll build it.")


@pytest.mark.parametrize("reason", [
    DECLINE,
    "Fund holdings data: UCT holds no 13F filings, so the fund's AAPL position can't be shown. The closest is the "
    "all-institution total.",
    "UCT has no 13F data here, so a single fund's stake can't be drawn. The closest is the aggregate.",
    "Options chains by strike are not served — UCT has no open interest this engine can read. Closest: realised volatility.",
])
def test_THE_FINDING_a_declines_reason_is_kept_whole_and_uct_adds_its_line_after(reason):
    out = dc.with_held_data_said({"ok": False, "gate": "script:unsupported", "reason": reason})
    assert out["reason"].startswith(reason)                    # every sentence as written, separators included
    tail = out["reason"][len(reason):]
    assert tail == "" or tail.startswith(" UCT does hold")


def test_CONTROL_an_answers_false_claim_is_still_taken_out():
    reply = "This engine doesn't have institutional ownership or 13F data. I built the volume line instead."
    out = dc.with_held_data_said({"ok": True, "turn": "js", "reply": reply, "envelope": {"reply": reply, "ops": []}})
    assert "doesn't have institutional ownership" not in out["reply"] and "(EV-FHS-D0)" in out["reply"]
    assert out["envelope"]["reply"] == out["reply"]


def test_the_corrector_keeps_a_spaced_dash_between_sentences_it_leaves():
    text = "Gamma by strike is not served — Nothing else is missing. UCT has no short interest data."
    fixed, claims = cat.corrected(text)
    assert [c["ticker"] for c in claims] == ["EV-FSI-D0"]
    assert fixed.startswith("Gamma by strike is not served — Nothing else is missing.")
    kept, _ = cat.corrected(text, cut=False)
    assert kept.startswith(text + " UCT does hold")


# ── 6. what the words already say is never asked ─────────────────────────────

def test_THE_PROMPT_says_what_the_words_state_is_settled_and_the_rest_is_defaulted():
    text = dc.CONVERSE_SYSTEM_PROMPT
    assert "WHAT THE WORDS ALREADY STATE IS SETTLED: never ask about a part of the rule the request says" in text
    assert "give each part the words leave open its common default, say each default in `assumptions`" in text
    assert any("WHAT THE WORDS ALREADY STATE IS SETTLED" in b.get("text", "") for b in dc.system_blocks())


# ══ 2026-12-03 regression re-check 3 (prod 9f4eac781e): T165, T199, T129 ══════════════════════════════════════════
# T096 (a bar k back against a window ending on it) and T042 (a script's flag tested but never set) are held beside
# their own checks, in `tests/test_door_variety_rule_classes_dec2.py`.

REQ = httpx.Request("POST", "https://api.anthropic.com/v1/messages")
H20 = call("highest", S("high"), N(20))
BREAKOUT_GATE = "envelope:breakout-includes-bar"
BAD_BO = env(0, [create([{"key": "bo", "label": "Breakout", "tree": op(">", S("close"), H20)}])],
             reply="Marks a close above the 20-bar high.")
GOOD_BO = env(0, [create([{"key": "bo", "label": "Breakout", "tree": op(">", S("close"), back(1, H20))}])],
              reply="Marks a close above the high of the 20 bars before.")
BO_WORDS = "mark a close above the 20 bar high"


def status(code):
    return anthropic.APIStatusError("provider status", response=httpx.Response(code, request=REQ), body=None)


def unreached(cause):
    exc = anthropic.APIConnectionError(request=REQ)
    exc.__cause__ = cause
    return exc


def timed_out(cause):
    exc = anthropic.APITimeoutError(request=REQ)
    exc.__cause__ = cause
    return exc


class Provider:
    """The provider, scripted: each item is an answer, an exception the call raises, or a function of the timeout the
    call carried (so a slow call honours its bound as the SDK does). Records each call and its timeout."""

    def __init__(self, items, timeout=60.0):
        self.items, self.calls, self.timeouts, self.timeout, self._next = list(items), [], [], timeout, None
        self.messages = self

    def with_options(self, **kw):
        self._next = kw.get("timeout")
        return self

    def create(self, **kwargs):
        self.calls.append(kwargs)
        self.timeouts.append(self._next)
        item = self.items.pop(0)
        if isinstance(item, BaseException):
            raise item
        return item(self._next) if callable(item) else item


@pytest.fixture
def provider(monkeypatch, conv):
    def arm(items, timeout=60.0):
        client = Provider(items, timeout)
        monkeypatch.setattr("api.services.engine._get_anthropic_client", lambda: client, raising=True)
        monkeypatch.setattr(conv, "TRANSPORT_BACKOFF_S", 0.0)
        return client
    return arm


# ── 7. T165: a call that never reached the model is made once more ───────────────────────────────────────────────

@pytest.mark.parametrize("failure", [status(529), status(503), unreached(httpx.ConnectError("refused")),
                                     timed_out(httpx.ConnectTimeout("no connection"))],
                         ids=["overloaded", "unavailable", "connect-refused", "connect-timeout"])
def test_RECHECK3_T165_a_call_that_failed_before_any_token_is_retried_once_and_builds(conv, clean_env, provider,
                                                                                     failure):
    client = provider([failure, emits(GOOD_BO)])
    r = conv.converse(BO_WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and len(client.calls) == 2, (r.get("gate"), r.get("reason"))
    assert r["usage"]["calls"] == 1                         # the failed attempt generated nothing and is no call


@pytest.mark.parametrize("failure", [timed_out(httpx.ReadTimeout("read")), unreached(httpx.ReadError("reset")),
                                     unreached(httpx.RemoteProtocolError("dropped")), status(500), status(502),
                                     status(400), RuntimeError("a defect")],
                         ids=["read-timeout", "reset-mid-answer", "dropped-mid-answer", "500", "502", "400", "other"])
def test_RECHECK3_T165_CONTROL_a_failure_after_the_request_was_sent_is_never_retried(conv, clean_env, provider,
                                                                                    failure):
    """A read timeout or a dropped answer may have generated (and billed) every token: a second try spends it twice."""
    client = provider([failure, emits(GOOD_BO)])
    r = conv.converse(BO_WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is False and r["gate"] == "model:transport" and len(client.calls) == 1


def test_RECHECK3_T165_ONE_retry_never_a_loop_and_none_without_room_in_the_turn(conv, clean_env, provider, monkeypatch):
    client = provider([status(529), status(529), emits(GOOD_BO)])
    r = conv.converse(BO_WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["gate"] == "model:transport" and len(client.calls) == 2
    monkeypatch.setattr(conv, "CALL_MIN_SECONDS", 1000.0)
    client = provider([status(529), emits(GOOD_BO)])
    r = conv.converse(BO_WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["gate"] == "model:transport" and len(client.calls) == 1


def test_RECHECK3_T165_the_retryable_class_is_named_once_and_the_connect_phase_is_short(conv, clean_env, provider):
    import api.services.definition_concierge as dco
    assert [dco.transport_retryable(e) for e in (status(529), status(500), unreached(httpx.ConnectError("x")),
                                                timed_out(httpx.ReadTimeout("x")), None)] == [True, False, True,
                                                                                               False, False]
    client = provider([emits(GOOD_BO)])
    conv.converse(BO_WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    sent = client.timeouts[0]
    assert sent.connect == conv.CONNECT_TIMEOUT_S and sent.read == 60.0          # the client's own minute stays


# ── 8. T199: a repair shares the turn's clock and knows it ───────────────────────────────────────────────────────

def test_RECHECK3_T199_no_room_for_a_repair_answers_with_the_gates_own_reason(conv, clean_env, provider, monkeypatch):
    monkeypatch.setattr(conv, "CALL_MIN_SECONDS", 1000.0)
    client = provider([emits(BAD_BO), emits(GOOD_BO)])
    r = conv.converse(BO_WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is False and r["gate"] == BREAKOUT_GATE and len(client.calls) == 1
    assert r["reason"] == dc._member_tree_phrase(BREAKOUT_GATE) and "took too long" not in r["reason"]


def test_RECHECK3_T199_no_room_for_a_repair_ships_a_wording_gates_build_with_its_disclosure(conv, clean_env, provider,
                                                                                          monkeypatch):
    from tests.test_door_final_two_dec2 import ASK_WORDS, DAILY, inside_break
    monkeypatch.setattr(conv, "CALL_MIN_SECONDS", 1000.0)
    client = provider([emits(inside_break())])
    r = conv.converse(ASK_WORDS, user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("diagnostic"))
    assert "envelope:reply-timeframe" in r.get("softened", []) and "built on this chart's own bars" in r["reply"]


def slow_repair(bound):
    """The fake slow repair: it would run far longer than the turn has left; the provider is handed the read bound the door
    set, and (as the SDK does at that bound) the call raises its read timeout. No wall clock is waited on."""
    def call(timeout):
        assert timeout is not None and timeout.read <= bound                   # never more than the turn has left
        raise timed_out(httpx.ReadTimeout("the repair ran out its share"))
    return call


def test_RECHECK3_T199_THE_FINDING_a_slow_repair_runs_out_its_share_and_the_gate_answers(conv, clean_env, provider,
                                                                                       monkeypatch):
    """A HARD gate's repair runs out its share: the member hears the first attempt's gate, never "took too long"."""
    monkeypatch.setattr(conv, "TURN_CEILING_S", 30.0)
    client = provider([emits(BAD_BO), slow_repair(30.0 - conv.TURN_MARGIN_S)])
    r = conv.converse(BO_WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    assert len(client.calls) == 2
    assert r["ok"] is False and r["gate"] == BREAKOUT_GATE, (r.get("gate"), r.get("reason"))
    assert r["reason"] == dc._member_tree_phrase(BREAKOUT_GATE)


def test_RECHECK3_T199_REVIEW_a_wording_gates_repair_that_runs_out_ships_its_first_attempt_softened(
        conv, clean_env, provider, monkeypatch):
    """(review of #3838, 1) More time never gives a worse answer: a WORDING gate's repair that runs out its share ships the
    first attempt softened with its disclosure, exactly as with no room for a repair."""
    from tests.test_door_final_two_dec2 import ASK_WORDS, DAILY, inside_break
    monkeypatch.setattr(conv, "TURN_CEILING_S", 30.0)
    client = provider([emits(inside_break()), slow_repair(30.0 - conv.TURN_MARGIN_S)])
    r = conv.converse(ASK_WORDS, user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 2, (r.get("gate"), r.get("diagnostic"))
    assert "envelope:reply-timeframe" in r.get("softened", []) and "built on this chart's own bars" in r["reply"]
    assert len(r["envelope"]["ops"]) == len(inside_break()["ops"])          # the first attempt's build, not a decline
    assert r["usage"]["calls"] == 1                         # the repair generated nothing kept


def test_RECHECK3_T199_REVIEW_a_repair_starts_with_the_margin_and_five_seconds_left():
    assert dc.CALL_MIN_SECONDS == dc.TURN_MARGIN_S + 5.0


def test_RECHECK3_T199_REVIEW_a_first_call_cut_short_by_the_turns_bound_is_the_turns_timeout(conv, clean_env, provider,
                                                                                            monkeypatch):
    """(review of #3838, 2) It is our own budget that ran out, never "could not be reached"."""
    monkeypatch.setattr(conv, "TURN_CEILING_S", 30.0)                     # 27 s of read bound, under the client's 60
    client = provider([slow_repair(30.0 - conv.TURN_MARGIN_S)])
    r = conv.converse(BO_WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is False and r["gate"] == conv.TIMEOUT_GATE and len(client.calls) == 1


def test_RECHECK3_T199_CONTROL_a_first_call_that_times_out_is_still_the_platforms_failure(conv, clean_env, provider):
    client = provider([timed_out(httpx.ReadTimeout("read"))])
    r = conv.converse(BO_WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["gate"] == "model:transport" and len(client.calls) == 1


def test_RECHECK3_T199_the_call_timeout_is_what_is_left_of_the_turn():
    class Client:
        timeout = 60.0
    assert dc._call_timeout(Client()).read == 60.0 and dc._call_timeout(object()) is None   # outside a turn: as before
    token = dc._TURN_DEADLINE.set(time.monotonic() + 30.0)
    try:
        sent = dc._call_timeout(Client())
        assert 26.0 < sent.read <= 30.0 - dc.TURN_MARGIN_S and sent.connect == dc.CONNECT_TIMEOUT_S
        assert dc.another_call_fits() is (30.0 >= dc.CALL_MIN_SECONDS)
    finally:
        dc._TURN_DEADLINE.reset(token)


# ── 9. T129: a timeframe the request names, and a choice with a standard default, are never asked ────────────────

T129_WORDS = "yesterday was an inside day; arrow on the 5 min chart when price takes out yesterday's high"


def test_RECHECK3_T129_THE_PROMPT_says_the_named_timeframe_wins_and_a_standard_default_is_an_assumption():
    text = dc.CONVERSE_SYSTEM_PROMPT
    assert "A TIMEFRAME THE REQUEST NAMES WINS OVER THE CHART'S" in text and "never ask which chart" in text
    assert "A CHOICE WITH A STANDARD DEFAULT IS AN ASSUMPTION, NEVER A QUESTION" in text
    assert "a break of a level is a CLOSE through it (crossOver(close, level)" in text
    assert "unless the member's earlier choice says otherwise" in text
    assert any("A TIMEFRAME THE REQUEST NAMES WINS" in b.get("text", "") for b in dc.system_blocks())


def test_RECHECK3_T129_the_turn_is_told_the_words_named_the_bars():
    got = dc.timeframe_named_notes(T129_WORDS, CHART)["timeframe_named"]
    assert got["words"] == "on the 5 min" and got["chart_timeframe"] == "D" and "never ask which chart" in got["rule"]
    assert dc.timeframe_named_notes(T129_WORDS, {"sym": "AAPL", "tf": "5"}) == {}        # the chart IS that timeframe
    assert dc.timeframe_named_notes("an intraday reversal after an inside day", CHART) == {}   # no chart named
    assert dc.timeframe_named_notes(T129_WORDS, {"sym": "AAPL"}) == {}                    # the chart's not said


@pytest.mark.parametrize("words", [
    "momentum on a 6m basis",                              # a period, not a chart
    "returns on 3m, 6m, 12m against SPY",                  # a list of periods
    "show 1m returns on the 1m",                           # a bare unit with no chart noun after it
    "draw the 30 minute bar's high as a line",             # one bar read
    "the 5 minute candle that broke out, marked",          # one bar read
])
def test_RECHECK3_T129_REVIEW_a_period_or_one_bar_read_is_no_named_chart(words):
    assert dc.timeframe_named_notes(words, CHART) == {}, words


@pytest.mark.parametrize("words, said", [
    ("arrow on the 5m chart when it breaks yesterday's high", "on the 5m"),
    ("mark breakouts on 15m candles", "on 15m"),
    ("an arrow on the 5 min when price breaks yesterday's high", "on the 5 min"),
    ("vwap reclaim on 5 minute bars", "on 5 minute"),
])
def test_RECHECK3_T129_REVIEW_CONTROL_a_chart_named_is_still_said(words, said):
    assert dc.timeframe_named_notes(words, CHART)["timeframe_named"]["words"] == said


def test_RECHECK3_T129_the_doors_own_questions_do_not_fire_on_a_named_timeframe():
    for words in (T129_WORDS, "inside day yesterday, then an arrow on the 5 min when price crosses yesterday's high"):
        assert dc.open_questions({"request_text": words}) == [], words
        assert dc.door_question({"request_text": words}, empty_view(0)) is None


def test_RECHECK3_T129_AT_THE_DOOR_the_note_reaches_the_model_and_one_call_builds(conv, clean_env, provider):
    from tests.test_door_final_two_dec2 import DAILY, HONEST_REPLY, inside_break
    client = provider([emits(inside_break(reply=HONEST_REPLY))])
    r = conv.converse(T129_WORDS, user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("diagnostic"))
    assert "timeframe_named" in str(client.calls[0]["messages"]) and "on the 5 min" in str(client.calls[0]["messages"])
