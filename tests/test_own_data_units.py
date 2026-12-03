"""⭐⭐ (2026-12-02, hidden set H14) A MEMBER'S OWN JOURNAL SERIES IS NEVER A PRICE, IN EVERY LANE THAT READS ONE.

THE FINDING (a sealed hidden-set run; the request is paraphrased here, the repo is public). A member asked for a line at
the average cost of their position, taken from their broker account. The build read the journal series
``MY:OWN_ENTRIES`` / ``MY:OWN_EXITS`` and drew them as an "Avg cost" line over the candles. Those series are COUNTS
(positions opened, exits recorded that session), so the line sat at about 1, and the reply was the lane's bare default
("Here is the indicator") with nothing about UCT being unable to read the broker account. An earlier run declined
honestly and offered a typed-in price.

HOW EACH LANE READS THE SERIES (before -> after):
  * the formula lane (a patch): ``sym('MY:OWN_ENTRIES', close)`` nodes. Before: any use passed. After:
    ``check_own_data_units`` refuses, HARD, a count / shares / P&L / R / percent added to, compared or crossed with, or
    either-or'd with a price, drawn over the candles, or labelled with a price word;
  * the JavaScript lane: ``bar.data('MY:OWN_ENTRIES')`` in a program. Before: shipped as written (an empty reply became
    "Here is the indicator. Your chart runs it now."). After: the program is read into the formula lane's tree shape
    (``own_data_units.js_problems``) and held to the same rule: sent back once, refused on the last call;
  * the Pine lane reads no own-data series (``request.security('MY:OWN_ENTRIES', ...)`` names no ticker it serves), so
    there is nothing of its to hold.
The catalogue the model reads says each series' unit ("a count, not a price") and that no series holds the member's
average cost or fill prices, in both lanes that read them.

No paid calls: every model call is a scripted stub.
"""
from __future__ import annotations

import json

import pytest

from api.services import definition_conversation as dc
from api.services import member_own_data as own
from api.services import own_data_units as units
from api.services import script_js_conversation as sjs
from tests.test_door_fill_in_settings import FILLED, REPLY as TYPED_REPLY
from tests.test_door_sweep_themes_b_e import js_model  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import CLOSE, call, conv, emits, empty_view, env, model, num  # noqa: F401
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CHART = {"sym": "AAPL", "tf": "D"}
#: the request, paraphrased
WORDS = "draw a line at the average cost of my position, from my broker account"
GATE = "envelope:own-data-not-a-price"


def S(name):
    return {"type": "series", "name": name}


def mine(name):
    return {"type": "sym", "value": f"MY:{name}", "args": [CLOSE]}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def created(tree, *, placement="price", label="Line", name="My indicator", **extra):
    return env(0, [{"op": "create", "name": name, "placement": placement,
                    "outputs": [{"key": "a", "label": label, "tree": tree, **extra}]}], reply="Built.")


def refused_by(answer):
    try:
        dc.check_own_data_units(answer)
    except dc._Refused as exc:
        return exc
    return None


def says_the_repair(text):
    """The three things the repair must say (the task's words): counts, not fill prices; no broker average cost; a
    typed price."""
    return ("holds counts, not the prices of their fills" in text and "cannot read their broker's average cost" in text
            and "setting the member types their average cost into" in text)


# ═══ 1. every series has a unit, and none is a price ═══════════════════════════════════════════════════════════════

def test_every_catalog_series_has_a_unit_and_none_is_a_price():
    assert set(own.CATALOG) == set(own.UNITS), "a catalog series without a unit (or a unit without a series)"
    assert set(own.UNITS.values()) <= {"count", "shares", "dollars", "r", "percent"}
    assert set(own.UNITS.values()) == set(own.UNIT_WORDS)
    assert all(w.endswith("not a price") for w in own.UNIT_WORDS.values())
    # the classification the finding asked for, by name
    assert {k for k, v in own.UNITS.items() if v == "count"} == {"OWN_ENTRIES", "OWN_EXITS", "OWN_ALERTS"}
    assert own.UNITS["OWN_SHARES"] == "shares" and own.UNITS["OWN_PNL"] == own.UNITS["OWN_CUM_PNL"] == "dollars"
    assert own.UNITS["OWN_WINRATE"] == own.UNITS["OWN_WL_A50"] == own.UNITS["OWN_WL_LIST"] == "percent"


@pytest.mark.parametrize("ticker,unit", [
    ("MY:OWN_ENTRIES", "count"), ("MY:OWN_ENTRIES@AAPL", "count"), ("MY:OWN_AVG_R_VCP", "r"),
    ("MY:OWN_WL_A50_LEADERS", "percent"), ("MY:OWN_WL_A200", "percent"), ("my:own_shares", "shares"),
    ("MY:VIX_TERM", None), ("AAPL", None), ("MY:OWN_NOPE", None), (None, None)])
def test_unit_of_reads_every_form_a_formula_or_a_program_writes(ticker, unit):
    assert own.unit_of(ticker) == unit


def test_the_catalogue_the_model_reads_says_each_unit_and_that_no_series_is_a_price():
    reads = {r["ticker"]: r["means"] for r in dc.own_data_turn_notes()["own_data_reads"]}
    assert reads["MY:OWN_ENTRIES"].endswith("a count, not a price")
    assert reads["MY:OWN_EXITS"].endswith("a count, not a price")
    assert reads["MY:OWN_SHARES"].endswith("a number of shares, not a price")
    assert reads["MY:OWN_PNL"].endswith("dollars of profit or loss, not a price")
    assert reads["MY:OWN_WINRATE"].endswith("a percent from 0 to 100, not a price")
    note = dc.own_data_turn_notes()["own_data_not_prices"]
    assert note == own.NO_PRICE_NOTE and "average cost" in note and "cannot read their broker account" in note
    assert "uct_language_notes.own_data_not_prices" in dc.system_prompt()
    # the formula turn's own-data rule: every series is NEVER a price, and the win rate IS served now
    rule = dc.OWN_DATA_REQUEST_RULE
    assert "NEVER a price" in rule and "average cost" in rule and "MY:OWN_WINRATE" in rule
    assert "its win or loss and its win rate" not in rule                      # the stale claim is gone
    # the JavaScript lane is told the same, from the same source
    text = sjs._request_text("plot my entries", CHART)
    assert "MY:OWN_ENTRIES (a count, not a price)" in text and own.NO_PRICE_NOTE in text


# ═══ 2. the formula lane: the failing shapes, refused ══════════════════════════════════════════════════════════════

FORMULA_FAILS = {
    "THE_FINDING_avg_cost_line_over_the_candles": created(mine("OWN_ENTRIES"), label="Avg cost", name="Average cost"),
    "entries_less_exits_as_a_cost": created(op("-", mine("OWN_ENTRIES"), mine("OWN_EXITS")), label="Avg cost"),
    "a_count_drawn_over_the_candles_unlabelled": created(mine("OWN_EXITS")),
    "a_count_labelled_a_price_on_the_price_chart": created(mine("OWN_ENTRIES"), label="Entry price"),
    "close_less_a_count": created(op("-", CLOSE, mine("OWN_EXITS")), placement="pane"),
    "a_count_plus_the_close": created(op("+", mine("OWN_ALERTS"), CLOSE), placement="pane"),
    "shares_above_an_average_of_price": created(op(">", mine("OWN_SHARES"), call("sma", CLOSE, num(20))),
                                                placement="pane"),
    "a_count_crossing_the_close": created(call("crossover", mine("OWN_ENTRIES"), CLOSE), placement="pane"),
    "max_of_a_count_and_the_low": created(call("max", mine("OWN_ENTRIES"), S("low")), placement="pane"),
    "either_a_count_or_the_close": created(op("?:", op(">", mine("OWN_ENTRIES"), num(0)), mine("OWN_ENTRIES"), CLOSE),
                                           placement="pane"),
    "shares_over_the_candles": created(mine("OWN_SHARES"), label="Shares"),
    "pnl_over_the_candles": created(mine("OWN_CUM_PNL"), label="Cumulative P&L"),
    "winrate_added_to_the_close": created(op("+", CLOSE, mine("OWN_WINRATE")), placement="pane"),
    "smoothed_count_as_a_basis": created(call("ema", mine("OWN_ENTRIES"), num(5)), label="Cost basis"),
    "shares_against_a_bollinger_band": created(op(">", mine("OWN_SHARES"), call("bbUpper", CLOSE, num(20), num(2))),
                                               placement="pane"),
    "a_count_against_a_donchian_channel": created(op("<", mine("OWN_ENTRIES"), call("donchianLower", num(20))),
                                                  placement="pane"),
    "a_count_less_the_negated_close": created(op("-", mine("OWN_ENTRIES"), op("-", CLOSE)), placement="pane"),
}


@pytest.mark.parametrize("answer", list(FORMULA_FAILS.values()), ids=list(FORMULA_FAILS))
def test_THE_RULE_a_journal_series_used_as_a_price_is_refused_in_the_formula_lane(answer):
    got = refused_by(answer)
    assert got is not None and got.gate == GATE
    assert says_the_repair(got.for_model()), got.for_model()


def test_THE_FINDING_the_repair_names_what_it_found():
    got = refused_by(FORMULA_FAILS["THE_FINDING_avg_cost_line_over_the_candles"])
    told = got.for_model()
    assert "MY:OWN_ENTRIES (a count, not a price)" in told and "over the candles" in told
    assert "labels MY:OWN_ENTRIES (a count, not a price) with the price word 'cost'" in told
    assert "avgCost > 0 ? avgCost : 0 / 0" in told


def test_it_is_a_HARD_gate_the_last_attempt_never_ships_it():
    assert GATE in dc.GUARD_REFUSALS and GATE not in dc.SOFT_GATES and GATE == units.GATE
    with pytest.raises(dc._Refused):
        dc.fail_soft(FORMULA_FAILS["THE_FINDING_avg_cost_line_over_the_candles"], dc.check_own_data_units, final=True,
                     softened=[])


# ═══ 3. the formula lane: what stays legal ═════════════════════════════════════════════════════════════════════════

FORMULA_CONTROLS = {
    "mark_sessions_where_I_bought": created(op(">", mine("OWN_ENTRIES"), num(0)), label="Bought", name="My buys"),
    # (review of #3793, F2) a price word OFF the price chart names a level of the series' own unit
    "pnl_level_in_its_own_pane": created(mine("OWN_CUM_PNL"), placement="pane", label="P&L level"),
    "pnl_vs_break_even_in_its_own_pane": created(mine("OWN_CUM_PNL"), placement="pane", label="P&L vs break-even"),
    "win_rate_level": created(mine("OWN_WINRATE"), placement="pane", label="Win rate level"),
    "entries_per_price_bar": created(mine("OWN_ENTRIES"), placement="pane", label="Entries per price bar"),
    "a_count_labelled_a_price_in_its_own_pane": created(mine("OWN_ENTRIES"), placement="pane", label="Entry price"),
    "the_close_on_a_session_I_bought": created(op("?:", op(">", mine("OWN_ENTRIES"), num(0)), CLOSE,
                                                  op("/", num(0), num(0))), label="Close on buy days"),
    "shares_in_their_own_pane": created(mine("OWN_SHARES"), placement="pane", label="Shares held"),
    "cumulative_pnl_in_its_own_pane": created(mine("OWN_CUM_PNL"), placement="pane", label="Cumulative P&L"),
    "winrate_in_a_percent_pane": created(mine("OWN_WINRATE"), placement="pane", label="Win rate %"),
    "winrate_against_50": created(op(">", mine("OWN_WINRATE"), num(50)), placement="pane", label="Above 50%"),
    "position_value_is_shares_times_close": created(op("*", mine("OWN_SHARES"), CLOSE), placement="pane",
                                                    label="Position value"),
    "a_hidden_count_on_price": created(mine("OWN_ENTRIES"), label="Entries", hidden=True),
    "the_typed_in_average_cost": env(0, [FILLED], reply=TYPED_REPLY),
    "an_ordinary_ema": created(call("ema", CLOSE, num(20)), label="EMA 20 level"),
}


@pytest.mark.parametrize("answer", list(FORMULA_CONTROLS.values()), ids=list(FORMULA_CONTROLS))
def test_CONTROL_what_is_not_a_price_use_stays_legal_in_the_formula_lane(answer):
    assert refused_by(answer) is None


def test_CONTROL_a_colour_state_over_my_entries_is_a_mark():
    answer = env(0, [{"op": "set_color_states", "channel": "bgcolor",
                      "states": [{"when": op(">", mine("OWN_ENTRIES"), num(0)), "color": "#26a69a33"}]}], reply="Shaded.")
    assert refused_by(answer) is None
    mixed = env(0, [{"op": "set_color_states", "channel": "bgcolor",
                     "states": [{"when": op(">", mine("OWN_ENTRIES"), CLOSE), "color": "#26a69a33"}]}], reply="Shaded.")
    assert refused_by(mixed) is not None


# ═══ 4. the JavaScript lane: the failing shapes, refused; the controls, legal ══════════════════════════════════════

def program(compute, *, outputs, pane="price", name="My indicator", data=("MY:OWN_ENTRIES",)):
    return (f"indicator({{ name: '{name}', pane: '{pane}', data: [{', '.join(repr(d) for d in data)}],\n"
            f"  inputs: {{ avgCost: {{ type: 'float', default: 0, label: 'Your average cost' }} }},\n"
            f"  outputs: {{ {outputs} }},\n  compute(bar) {{\n{compute}\n  }},\n}})")


#: the shape of the hidden-set build: a running "cost" from the entries and exits, drawn over the candles
JS_FINDING = program(
    "    const buys = bar.data('MY:OWN_ENTRIES')\n"
    "    const sells = bar.data('MY:OWN_EXITS') ?? 0\n"
    "    if (buys === null) return { cost: null }\n"
    "    bar.state.cost = buys > 0 ? (bar.state.cost ?? 0) + buys - sells : bar.state.cost\n"
    "    return { cost: bar.state.cost ?? null }",
    outputs="cost: { type: 'line', label: 'Avg cost', color: '#ff9800' }", name="Average cost",
    data=("MY:OWN_ENTRIES", "MY:OWN_EXITS"))

JS_FAILS = {
    "THE_FINDING_a_running_cost_from_counts": (JS_FINDING, "price"),
    "a_count_drawn_over_the_candles": (program("    return { e: bar.data('MY:OWN_ENTRIES') }",
                                               outputs="e: { type: 'line', label: 'Entries' }"), "price"),
    "close_less_a_count": (program("    const e = bar.data('MY:OWN_ENTRIES')\n    return { d: bar.close - e }",
                                   outputs="d: { type: 'line', label: 'Distance' }", pane="own"), "own"),
    "a_count_above_an_average_of_price": (program(
        "    const avg = bar.ta.sma('close', 20)\n    const e = bar.data('MY:OWN_ENTRIES') * 2\n    return { m: e > avg }",
        outputs="m: { type: 'marker', label: 'Above' }", pane="own"), "own"),
    "a_level_drawn_at_a_count": (program(
        "    const e = bar.data('MY:OWN_ENTRIES')\n    if (bar.isLast) bar.line('cost', bar.index - 5, e, bar.index, e, {})",
        outputs=""), "price"),
    "shares_over_the_candles": (program("    return { s: bar.data('MY:OWN_SHARES') }",
                                        outputs="s: { type: 'line', label: 'Shares' }", data=("MY:OWN_SHARES",)),
                                "price"),
}


@pytest.mark.parametrize("source,pane", list(JS_FAILS.values()), ids=list(JS_FAILS))
def test_THE_RULE_a_journal_series_used_as_a_price_is_refused_in_the_javascript_lane(source, pane):
    got = sjs.own_units_problem({"disposition": "script", "source": source, "name": "x"})
    assert got, source
    assert sjs.declared_pane(source) == pane


JS_CONTROLS = {
    # (review of #3793, F2) a price word in a pane of its own names a level of the series' own unit
    "a_count_labelled_a_price_in_its_own_pane": program("    const e = bar.data('MY:OWN_ENTRIES')\n    return { e }",
                                                        outputs="e: { type: 'line', label: 'Entry price' }", pane="own"),
    "entries_at_this_price_in_its_own_pane": program("    const e = bar.data('MY:OWN_ENTRIES')\n    return { e }",
                                                     outputs="e: { type: 'histogram', label: 'Entries at this price' }",
                                                     pane="own"),
    "pnl_vs_break_even_in_its_own_pane": program("    return { p: bar.data('MY:OWN_CUM_PNL') }",
                                                 outputs="p: { type: 'line', label: 'P&L vs break-even' }", pane="own",
                                                 data=("MY:OWN_CUM_PNL",)),
    "a_price_line_beside_marks_of_my_buys": program(
        "    const e = bar.data('MY:OWN_ENTRIES')\n    const avg = bar.ta.ema('close', 20)\n"
        "    return { avg: avg, buy: e > 0 }",
        outputs="avg: { type: 'line', label: 'EMA 20' }, buy: { type: 'marker', label: 'Bought' }", name="Buys and EMA"),
    # (F5) two block-scoped `const v`: one a member series in its own branch, one the EMA that is drawn
    "two_block_scoped_names": program(
        "    if (bar.isFirst) {\n      const v = bar.data('MY:OWN_ENTRIES')\n      bar.state.n = v\n    }\n"
        "    {\n      const v = bar.ta.ema('close', 20)\n      return { line: v }\n    }",
        outputs="line: { type: 'line', label: 'EMA' }", name="EMA"),
    "mark_sessions_where_I_bought": program(
        "    const e = bar.data('MY:OWN_ENTRIES')\n    return { buy: e !== null && e > 0, bg: e > 0 ? true : null }",
        outputs="buy: { type: 'marker', label: 'Bought', position: 'below' }, bg: { type: 'background', color: '#26a69a22' }",
        name="My buys"),
    "shares_in_their_own_pane": program("    return { s: bar.data('MY:OWN_SHARES') }",
                                        outputs="s: { type: 'histogram', label: 'Shares held' }", pane="own",
                                        data=("MY:OWN_SHARES",)),
    "cumulative_pnl_in_its_own_pane": program("    return { p: bar.data('MY:OWN_CUM_PNL') }",
                                              outputs="p: { type: 'line', label: 'Cumulative P&L' }", pane="own",
                                              data=("MY:OWN_CUM_PNL",)),
    "winrate_in_a_percent_pane": program("    const w = bar.data('MY:OWN_WINRATE')\n    return { w, hot: w > 50 }",
                                         outputs="w: { type: 'line', label: 'Win rate %' }, hot: { type: 'marker' }",
                                         pane="own", data=("MY:OWN_WINRATE",)),
    "position_value": program("    const s = bar.data('MY:OWN_SHARES')\n    return { v: s === null ? null : s * bar.close }",
                              outputs="v: { type: 'line', label: 'Position value' }", pane="own",
                              data=("MY:OWN_SHARES",)),
    "the_typed_in_average_cost": program(
        "    return { cost: bar.input.avgCost > 0 ? bar.input.avgCost : null }",
        outputs="cost: { type: 'line', label: 'Avg cost' }", name="My average cost", data=()),
}


@pytest.mark.parametrize("source", list(JS_CONTROLS.values()), ids=list(JS_CONTROLS))
def test_CONTROL_what_is_not_a_price_use_stays_legal_in_the_javascript_lane(source):
    assert sjs.own_units_problem({"disposition": "script", "source": source, "name": "x"}) == []


def test_CONTROL_a_program_that_reads_no_own_series_is_never_read():
    assert units.js_problems("indicator({ name: 'Cost', pane: 'price', outputs: { c: { type: 'line', label: 'Cost' } }, "
                             "compute(bar) { return { c: bar.close } } })", pane="price") == []
    assert sjs.own_units_problem({"disposition": "unsupported", "source": JS_FINDING}) == []


# ═══ 3b. (review of #3793, F1) set_marker / set_style hidden / set_paint: the patch's own ops decide what is a line ═══

ENTRIES = mine("OWN_ENTRIES")


def entries_op(*outputs, placement="price", name="My entries"):
    return {"op": "create", "name": name, "placement": placement, "outputs": list(outputs)}


#: A: the schema's own textFrom recipe -- the count is the marker's text, hidden as a line
RECIPE_A = env(0, [entries_op({"key": "n", "label": "Entries", "tree": ENTRIES},
                              {"key": "buy", "label": "Bought", "tree": op(">", ENTRIES, num(0))}),
                   {"op": "set_marker", "output": "buy", "shape": "arrowUp", "textFrom": "n"},
                   {"op": "set_style", "output": "n", "hidden": True}], reply="Marks your buys with the count.")
#: B: the count itself drawn as markers
RECIPE_B = env(0, [entries_op({"key": "buy", "label": "Bought", "tree": ENTRIES}),
                   {"op": "set_marker", "output": "buy", "shape": "arrowUp"}], reply="Marks your buys.")


@pytest.mark.parametrize("answer", [RECIPE_A, RECIPE_B], ids=["A_textFrom_recipe", "B_count_as_markers"])
def test_F1_a_count_drawn_as_marks_on_the_price_chart_lands_on_the_final_attempt(answer):
    assert refused_by(answer) is None
    dc.fail_soft(answer, dc.check_own_data_units, final=True, softened=[])          # never raises


@pytest.mark.parametrize("extra", [
    {"op": "set_paint", "output": "buy", "channel": "bgcolor", "color": "#26a69a33"},
    {"op": "set_color_states", "output": "buy", "channel": "bgcolor", "states": [{"when": op(">", ENTRIES, num(0)),
                                                                                 "color": "#26a69a33"}]},
], ids=["set_paint", "set_color_states_channel"])
def test_F1_a_count_that_only_paints_the_background_lands(extra):
    assert refused_by(env(0, [entries_op({"key": "buy", "label": "Bought", "tree": ENTRIES}), extra])) is None


@pytest.mark.parametrize("ops", [
    [{"op": "set_marker", "output": "buy", "shape": "arrowUp"}, {"op": "remove_marker", "output": "buy"}],
    [{"op": "set_marker", "output": "buy", "shape": "arrowUp"}, {"op": "set_style", "output": "buy", "style": "line"}],
    [{"op": "set_style", "output": "buy", "hidden": True}, {"op": "set_style", "output": "buy", "hidden": False}],
    [{"op": "set_paint", "output": "buy", "channel": "bgcolor", "color": "#26a69a33"},
     {"op": "remove_paint", "output": "buy", "channel": "bgcolor"}],
], ids=["marker_removed", "restyled_as_a_line", "hidden_then_shown", "paint_removed"])
def test_F1_CONTROL_a_mark_taken_back_draws_the_count_as_a_line_again(ops):
    got = refused_by(env(0, [entries_op({"key": "buy", "label": "Bought", "tree": ENTRIES}), *ops]))
    assert got is not None and got.gate == GATE


# ═══ 3c. (review of #3793, F3) an edit is judged on the indicator as the patch leaves it ═══════════════════════════

def bench(placement, outputs):
    v = empty_view(3)
    v["empty"] = False
    v["definition"] = {"name": {"untrusted_text": "Mine"}, "placement": placement, "primary": outputs[0][0],
                       "outputs": [{"key": k, "label": {"untrusted_text": k}, "tree": t,
                                    "presentation": {"style": "line", "hidden": False}} for k, t in outputs],
                       "memberInputs": []}
    return v


ON_PRICE = bench("price", [("ema", call("ema", CLOSE, num(20)))])
IN_PANE = bench("pane", [("ema", call("ema", CLOSE, num(20)))])


def refused_on(answer, view):
    try:
        dc.check_own_data_units(answer, view)
    except dc._Refused as exc:
        return exc
    return None


F3_FAILS = {
    "created_in_a_pane_then_moved_onto_price": (env(0, [entries_op({"key": "n", "tree": ENTRIES}, placement="pane"),
                                                        {"op": "set_placement", "target": "price"}]), None),
    "set_output_tree_puts_a_count_into_a_price_line": (env(3, [{"op": "set_output_tree", "output": "ema",
                                                                "tree": ENTRIES}]), ON_PRICE),
    "add_output_puts_a_count_onto_a_price_indicator": (env(3, [{"op": "add_output", "key": "n", "tree": ENTRIES}]),
                                                       ON_PRICE),
    "a_bench_count_in_a_pane_moved_onto_price": (env(3, [{"op": "set_placement", "target": "price"}]),
                                                 bench("pane", [("n", ENTRIES)])),
}


@pytest.mark.parametrize("answer,view", list(F3_FAILS.values()), ids=list(F3_FAILS))
def test_F3_an_edit_or_a_move_that_draws_a_count_on_price_is_refused(answer, view):
    got = refused_on(answer, view)
    assert got is not None and got.gate == GATE


@pytest.mark.parametrize("answer,view", [
    (env(3, [{"op": "add_output", "key": "n", "tree": ENTRIES}]), IN_PANE),
    (env(3, [{"op": "set_output_tree", "output": "ema", "tree": ENTRIES}]), IN_PANE),
    (env(3, [{"op": "set_placement", "target": "pane"}]), bench("price", [("n", ENTRIES)])),
    (env(3, [{"op": "add_output", "key": "n", "tree": ENTRIES}, {"op": "set_marker", "output": "n", "shape": "circle"}]),
     ON_PRICE),
    (env(3, [{"op": "set_style", "output": "ema", "color": "#ff0000"}]), ON_PRICE),
], ids=["added_in_a_pane", "set_tree_in_a_pane", "moved_off_price", "added_as_marks", "unrelated_restyle"])
def test_F3_CONTROL_an_edit_that_keeps_the_count_off_the_price_scale_lands(answer, view):
    assert refused_on(answer, view) is None


def test_F3_AT_THE_DOOR_the_bench_reaches_the_gate(conv, clean_env, model):
    client = model([emits(env(3, [{"op": "add_output", "key": "n", "label": "Entries", "tree": ENTRIES}], reply="Added."))]
                   * dc.MAX_MODEL_CALLS)
    r = conv.converse("add my entries to this", user_id="u1", view=ON_PRICE, chart=CHART)
    assert r["ok"] is False and GATE in json.dumps(r), r


# ═══ 4b. (review of #3793, F4) the JavaScript reader FAILS CLOSED on the price pane ═══════════════════════════════

def priced(compute, outputs="cost: { type: 'line', label: 'Line' }", pane="'price'", head=""):
    return (f"{head}indicator({{ name: 'X', pane: {pane}, data: ['MY:OWN_ENTRIES'],\n  outputs: {{ {outputs} }},\n"
            f"  compute(bar) {{\n{compute}\n  }},\n}})")


E = "    const e = bar.data('MY:OWN_ENTRIES')\n"
F4_FAILS = {
    "an_arrow_helper": priced(E + "    const lvl = (v) => v\n    return { cost: lvl(e) }"),
    "a_function_declaration": priced(E + "    function lvl(v) { return v }\n    return { cost: lvl(e) }"),
    "an_array_element": priced("    const arr = [bar.data('MY:OWN_ENTRIES')]\n    return { cost: arr[0] }"),
    "bracketed_state": priced(E + "    bar.state['c'] = e\n    return { cost: bar.state['c'] }"),
    "a_drawing_helper": priced(E + "    const draw = (y) => bar.line('l', bar.index - 1, y, bar.index, y, {})\n"
                                   "    draw(e)", outputs=""),
    "an_array_element_as_a_y": priced("    const ys = [bar.data('MY:OWN_ENTRIES')]\n"
                                      "    bar.line('l', bar.index - 1, ys[0], bar.index, ys[0], {})", outputs=""),
    "destructuring": priced("    const { e } = { e: bar.data('MY:OWN_ENTRIES') }\n    return { cost: e }"),
    "a_computed_id": priced("    const ID = 'MY:OWN_ENTRIES'\n    return { cost: bar.data(ID) }"),
    "a_returned_object_by_name": priced(E + "    const out = { cost: e }\n    return out"),
    "a_pane_by_name": priced(E + "    return { cost: e }", pane="P", head="const P = 'price'\n"),
    "a_fill_from_a_count_to_the_close": priced(E + "    return { e }",
                                               outputs="e: { type: 'value' }, band: { type: 'fill', between: ['e', 'close'] }"),
}


@pytest.mark.parametrize("source", list(F4_FAILS.values()), ids=list(F4_FAILS))
def test_F4_what_the_reader_cannot_read_on_the_price_pane_is_refused(source):
    assert sjs.own_units_problem({"disposition": "script", "source": source, "name": "x"}), source


@pytest.mark.parametrize("source", [
    priced("    const e = bar.data('MY:OWN_ENTRIES')\n    const lvl = (v) => v\n    return { cost: lvl(e) }", pane="'own'"),
    priced(E + "    return { cost: bar.close, band: true }",
           outputs="cost: { type: 'line' }, band: { type: 'fill', between: ['cost', 'close'] }"),
    priced(E + "    const c = bar.input.avgCost\n    return { cost: c > 0 ? c : null, buy: e > 0 }",
           outputs="cost: { type: 'line', label: 'Avg cost' }, buy: { type: 'marker' }"),
    priced(E + "    bar.state.lvl = bar.high > (bar.state.lvl ?? 0) ? bar.high : bar.state.lvl\n"
               "    return { cost: bar.state.lvl, buy: e > 0 }",
           outputs="cost: { type: 'line', label: 'Running high' }, buy: { type: 'marker' }"),
], ids=["a_helper_in_its_own_pane", "a_fill_between_prices", "a_typed_cost_beside_marks", "a_price_kept_in_state"])
def test_F4_CONTROL_a_readable_price_or_a_helper_off_the_price_pane_lands(source):
    assert sjs.own_units_problem({"disposition": "script", "source": source, "name": "x"}) == []


def test_F4_AT_THE_JS_TURN_an_unreadable_program_gets_one_repair_then_the_gate(js_model):
    js_model["answers"] += [js_answer(F4_FAILS["an_arrow_helper"]), js_answer(F4_FAILS["an_arrow_helper"])]
    r = sjs.js_turn(WORDS, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1")
    assert r["ok"] is False and r["gate"] == GATE and len(js_model["messages"]) == 2


# ═══ 4c. (re-review of #3793, N2 / N3) a helper's own return is not compute's; the unreadable case says so ═════════

N2_IS_BUY = priced("    const isBuy = (x) => { return x !== null && x > 0 }\n" + E +
                   "    return { ema: bar.ta.ema('close', 21), buy: isBuy(e) }",
                   outputs="ema: { type: 'line', label: 'EMA 21' }, buy: { type: 'marker', label: 'Bought' }")
N2_PIVOT = priced("    function piv(h, l, c) { return (h + l + c) / 3 }\n" + E +
                  "    return { pivot: piv(bar.high, bar.low, bar.close), buy: e > 0 }",
                  outputs="pivot: { type: 'line', label: 'Pivot' }, buy: { type: 'marker', label: 'Bought' }")


@pytest.mark.parametrize("source", [N2_IS_BUY, N2_PIVOT], ids=["a_helper_feeding_a_marker", "a_pivot_helper_beside_marks"])
def test_N2_CONTROL_a_helper_that_only_feeds_a_mark_or_reads_prices_lands(source):
    assert sjs.own_units_problem({"disposition": "script", "source": source, "name": "x"}) == []


@pytest.mark.parametrize("source", [
    priced("    function lvl(v) { return v }\n" + E + "    return { cost: lvl(e) }"),
    priced("    const lvl = (v) => { return v * 1 }\n" + E + "    return { cost: lvl(e) }"),
    priced("    function lvl(v) { if (v > 0) { return v } return null }\n" + E + "    return { cost: lvl(e) }"),
], ids=["a_function_feeding_the_line", "a_block_arrow_feeding_the_line", "a_helper_with_two_returns"])
def test_N2_a_helper_that_feeds_a_drawn_price_line_is_still_refused(source):
    assert sjs.own_units_problem({"disposition": "script", "source": source, "name": "x"}), source


def test_N3_an_unreadable_program_gets_its_own_repair_never_the_average_cost_one():
    found = units.js_problems(F4_FAILS["an_array_element"], pane="price")
    assert found and units.unreadable_only(found)
    told = units.repair(found, "js")
    assert "Write each drawn value directly in compute" in told
    assert "average cost" not in told and "holds counts" not in told
    # CONTROL: a member series drawn as a price still gets the average-cost repair
    own = units.js_problems(JS_FINDING, pane="price")
    assert not units.unreadable_only(own) and says_the_repair(units.repair(own, "js"))


def test_N3_AT_THE_JS_TURN_the_member_reads_that_the_program_could_not_be_checked(js_model):
    js_model["answers"] += [js_answer(F4_FAILS["an_array_element"]), js_answer(F4_FAILS["an_array_element"])]
    r = sjs.js_turn(WORDS, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1")
    assert r["ok"] is False and r["gate"] == GATE and r["reason"] == units.UNREAD_MEMBER
    assert "Write each drawn value directly in compute" in str(js_model["messages"][1][-1])
    assert "count from your journal" not in r["reason"]


def test_F5_CONTROL_the_same_name_in_the_drawn_block_is_still_refused():
    source = program("    if (bar.isFirst) {\n      const v = bar.ta.ema('close', 20)\n      bar.state.n = v\n    }\n"
                     "    {\n      const v = bar.data('MY:OWN_ENTRIES')\n      return { line: v }\n    }",
                     outputs="line: { type: 'line', label: 'Line' }", name="X")
    assert sjs.own_units_problem({"disposition": "script", "source": source, "name": "x"})


# ═══ 5. the JavaScript turn: sent back once, refused on the last call ═════════════════════════════════════════════

def js_answer(source, reply="", name="Average cost"):
    return {"disposition": "script", "name": name, "source": source, "reply": reply, "not_built": []}


TYPED_JS = JS_CONTROLS["the_typed_in_average_cost"]
TYPED_JS_REPLY = "UCT cannot read your broker's average cost, so type yours into the setting and the line appears."


def test_AT_THE_JS_TURN_the_finding_is_sent_back_and_the_typed_price_answers(js_model):
    js_model["answers"] += [js_answer(JS_FINDING), js_answer(TYPED_JS, TYPED_JS_REPLY, name="My average cost")]
    trace = {}
    r = sjs.js_turn(WORDS, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1", trace=trace)
    assert r["ok"] and len(js_model["messages"]) == 2 and "MY:OWN" not in r["script"]["source"]
    sent_back = str(js_model["messages"][1][-1])
    assert f"[js:{GATE}]" in sent_back and says_the_repair(sent_back) and "bar.input.avgCost" in sent_back
    assert trace["js"]["own_data_not_a_price"] is True


def test_AT_THE_JS_TURN_the_finding_twice_is_refused_never_shipped(js_model):
    js_model["answers"] += [js_answer(JS_FINDING), js_answer(JS_FINDING)]
    r = sjs.js_turn(WORDS, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1")
    assert r["ok"] is False and r["gate"] == GATE and r["reason"] == dc.REFUSALS[GATE]
    assert "Here is the indicator" not in json.dumps(r)


# ═══ 6. at the door, end to end ═══════════════════════════════════════════════════════════════════════════════════

THE_BAD_BUILD = env(0, [{"op": "create", "name": "Average cost", "placement": "price",
                         "outputs": [{"key": "cost", "label": "Avg cost",
                                      "tree": op("-", mine("OWN_ENTRIES"), mine("OWN_EXITS"))}]}],
                    reply="Here is the indicator.")
DECLINE_REPLY = ("UCT cannot read your broker's average cost, and your journal holds counts of entries and exits, not "
                 "your fills' prices. Type your average cost into a setting instead and I can draw it.")


def test_AT_THE_DOOR_the_finding_is_sent_back_and_the_typed_price_build_lands(conv, clean_env, model):
    client = model([emits(THE_BAD_BUILD), emits(env(0, [FILLED], reply=TYPED_REPLY))])
    r = conv.converse(WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and len(client.calls) == 2, (r.get("gate"), r.get("diagnostic"))
    assert GATE in json.dumps(r.get("refused_attempts"))
    assert "MY:OWN" not in json.dumps(r["envelope"]["ops"])
    sent_back = json.dumps(client.calls[1]["messages"])
    assert GATE in sent_back and "holds counts, not the prices of their fills" in sent_back
    assert "cannot read their broker's average cost" in sent_back


def test_AT_THE_DOOR_the_finding_is_sent_back_and_an_honest_decline_lands(conv, clean_env, model):
    client = model([emits(THE_BAD_BUILD), emits(env(0, [], disposition="unsupported", reply=DECLINE_REPLY))])
    r = conv.converse(WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    assert len(client.calls) == 2 and r.get("disposition") == "unsupported", r
    assert "broker" in json.dumps(r) and GATE in json.dumps(r.get("refused_attempts"))


def test_AT_THE_DOOR_the_finding_built_every_time_is_refused_by_its_own_sentence(conv, clean_env, model):
    client = model([emits(THE_BAD_BUILD)] * dc.MAX_MODEL_CALLS)
    r = conv.converse(WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is False and r["gate"] == GATE and r["reason"] == dc.REFUSALS[GATE], r
    assert len(client.calls) == dc.MAX_MODEL_CALLS


def route(formula):
    return dc._with_script_lane(formula, WORDS, user_id="u1", view=empty_view(0), authoring=None, snippets=None,
                                chart=CHART, cap_usd=3.0, calls=[], trace={}, admin=True, accepts=["script", "js"],
                                script_refusal=None, cancelled=None)


@pytest.fixture
def lanes_open(monkeypatch):
    from api.services import script_conversation as sc
    monkeypatch.setattr(sc, "lane_open", lambda accepts, admin: True)
    monkeypatch.setattr(sjs, "accepts_js", lambda accepts: True)
    monkeypatch.setattr(sc, "script_turn", lambda *a, **k: pytest.fail("the Pine lane is never asked for the journal"))


DECLINED = {"ok": True, "turn": "noop", "disposition": "unsupported", "reply": DECLINE_REPLY}


def test_THE_ROUTE_the_formula_lane_declines_javascript_builds_the_finding_twice_and_the_decline_stands(js_model,
                                                                                                    lanes_open):
    """The hidden-set path: the formula lane declined (it is told the journal serves no price), the turn went on to the
    JavaScript lane, and ITS program drew the counts as a cost. Now that program is refused and the decline stands."""
    js_model["answers"] += [js_answer(JS_FINDING), js_answer(JS_FINDING)]
    assert route(lambda: dict(DECLINED)) == DECLINED
    assert len(js_model["messages"]) == 2


def test_THE_ROUTE_javascript_repaired_into_the_typed_price_lands(js_model, lanes_open):
    js_model["answers"] += [js_answer(JS_FINDING), js_answer(TYPED_JS, TYPED_JS_REPLY, name="My average cost")]
    got = route(lambda: dict(DECLINED))
    assert got["ok"] is True and got["turn"] == "js" and "broker" in got["reply"]
    assert "MY:OWN" not in got["script"]["source"]


# ═══ 6. (follow-up review of #3799) the JavaScript reader's fail-open holes: B1 / B2 / B3 / B4, and candles ════════
# Each hole drew a member series (or a price) through a helper the reader read WRONG; each now reads unknown (refused
# on the price pane as unreadable) or reads true. Every rail has a CONTROL that stays legal.

FU_MARK = "cost: { type: 'line', label: 'Line' }, buy: { type: 'marker' }"
FU_FAILS = {
    # B1: a helper reassigned after its call (read through against the names known so far, it read as the close)
    "B1_a_helper_reassigned_after_its_call": priced(
        E + "    let f = (v, c) => c\n    const out = f(e, bar.close)\n    f = (v, c) => v\n    return { cost: out }"),
    "B1_a_drawing_y_helper_reassigned_after_its_call": priced(
        E + "    let g = (v, c) => c\n    bar.line('l', bar.index - 1, g(e, bar.close), bar.index, g(e, bar.close), {})\n"
            "    g = (v, c) => v", outputs=""),
    # B2: a parameter that shadows an outer name (it was read as the outer `v`: the close)
    "B2_a_parameter_shadowing_an_outer_name": priced(
        E + "    const v = bar.close\n    const keep = (v) => { bar.state.c = v; return 0 }\n    keep(e)\n"
            "    return { cost: bar.state.c }"),
    "B2_in_an_expression_body": priced(
        E + "    const v = bar.close\n    const keep = (v) => (bar.state.c = v, 0)\n    keep(e)\n"
            "    return { cost: bar.state.c }"),
    # B3: a spread argument (which parameter it fills is unknown)
    "B3_a_spread_argument": priced(E + "    const f = (a, b) => b\n    return { cost: f(...[bar.close, e]) }"),
    # a helper calling itself never reads through
    "a_helper_calling_itself": priced(E + "    const f = (v) => f(v)\n    return { cost: f(bar.close) }"),
}


@pytest.mark.parametrize("source", list(FU_FAILS.values()), ids=list(FU_FAILS))
def test_FOLLOWUP_each_fail_open_hole_is_refused_on_the_price_pane(source):
    found = units.js_problems(source, pane=sjs.declared_pane(source))
    assert found and units.unreadable_only(found), found


@pytest.mark.parametrize("source", [
    # B1 CONTROL: a helper assigned ONCE still reads through to the close
    priced(E + "    const f = (v, c) => c\n    const out = f(e, bar.close)\n    return { cost: out, buy: e > 0 }",
           outputs=FU_MARK),
    # B2 CONTROL: a parameter named like an outer name leaves the outer name its own
    priced(E + "    const v = bar.close\n    const dbl = (v) => v * 2\n    return { cost: v, buy: dbl(e) > 0 }",
           outputs=FU_MARK),
    # an arrow's expression body ends at its line: the next const is the block's own
    priced(E + "    const f = v => v * 2\n    const g = bar.close\n    return { cost: g, buy: e > 0 }", outputs=FU_MARK),
    # B3 CONTROL: a spread into a marker is no drawn line
    priced(E + "    const any = (...xs) => xs.length\n    return { cost: bar.close, buy: any(...[e]) > 0 }", outputs=FU_MARK),
], ids=["B1_a_helper_assigned_once", "B2_a_parameter_beside_its_outer_name", "an_expression_body_ends_at_its_line",
        "B3_a_spread_into_a_marker"])
def test_FOLLOWUP_CONTROL_what_the_holes_never_touched_stays_legal(source):
    assert units.js_problems(source, pane=sjs.declared_pane(source)) == []


@pytest.mark.parametrize("source", [
    priced(E + "    const out = lvl(bar.close)\n    return { cost: out, buy: e > 0 }\n    function lvl(v) { return v }",
           outputs=FU_MARK),
    priced(E + "    return { cost: mid(bar.high, bar.low), buy: e > 0 }\n    function mid(a, b) { return (a + b) / 2 }",
           outputs=FU_MARK),
    priced(E + "    const h = (x) => g(x)\n    return { cost: h(bar.close), buy: e > 0 }\n    function g(v) { return v }",
           outputs=FU_MARK),
], ids=["a_helper_declared_below_its_call", "two_parameters", "a_helper_naming_one_declared_later"])
def test_FOLLOWUP_B4_a_helper_declared_after_its_call_reads_through_and_lands(source):
    """B4: the second pass reads a helper declared below its call (it was refused as unreadable)."""
    assert units.js_problems(source, pane=sjs.declared_pane(source)) == []


def test_FOLLOWUP_B4_CONTROL_a_helper_declared_after_its_call_still_draws_the_count_and_is_refused_as_a_count():
    source = priced(E + "    return { cost: lvl(e) }\n    function lvl(v) { return v }")
    found = units.js_problems(source, pane="price")
    assert found and not units.unreadable_only(found)
    assert any("draws MY:OWN_ENTRIES" in f for f in found), found
    # ...and in its own pane a helper declared later that subtracts the count from the close is still caught
    mixed = priced(E + "    return { cost: d(bar.close, e) }\n    function d(a, b) { return a - b }", pane="'own'")
    assert units.js_problems(mixed, pane="own") == ["MY:OWN_ENTRIES (a count, not a price) is subtracted from a price"]


CANDLES = "k: { type: 'candles', label: 'Bars' }"


@pytest.mark.parametrize("source", [
    priced(E + "    return { k: { open: bar.open, high: bar.high, low: bar.low, close: e } }", outputs=CANDLES),
    priced(E + "    return { k: bar.isFirst ? null : { open: e, high: e, low: e, close: e } }", outputs=CANDLES),
    priced(E + "    const c = [bar.open, bar.high, bar.low, bar.close]\n    return { k: c, buy: e > 0 }",
           outputs=CANDLES + ", buy: { type: 'marker' }"),
    priced(E + "    return { k: { open: bar.open, high: bar.high, low: bar.low, close: bar.close + e } }", outputs=CANDLES,
           pane="'own'"),
    priced(E + "    return { k: { open: bar.open, high: bar.high, low: bar.low, close: e } }", outputs=CANDLES,
           pane="'own'"),
], ids=["a_count_as_a_candles_close_over_the_candles", "candles_of_a_count_over_the_candles",
        "candles_not_an_object_literal", "a_count_added_to_a_close_in_its_own_pane",
        "a_count_and_prices_in_one_candle_in_its_own_pane"])
def test_FOLLOWUP_a_candles_output_is_judged_like_a_drawn_line(source):
    """Before: a 'candles' output was never judged (its four values were skipped). Now each is a drawn value."""
    assert units.js_problems(source, pane=sjs.declared_pane(source)), source


@pytest.mark.parametrize("source", [
    priced(E + "    return { k: { open: bar.open, high: bar.high, low: bar.low, close: bar.close }, buy: e > 0 }",
           outputs=CANDLES + ", buy: { type: 'marker' }"),
    priced("    const p = bar.data('MY:OWN_PNL')\n    return { k: { open: p, high: p, low: p, close: p } }",
           outputs=CANDLES, pane="'own'"),
    priced(E + "    return { k: e > 0 ? { open: bar.open, high: bar.high, low: bar.low, close: bar.close } : null }",
           outputs=CANDLES),
], ids=["price_candles_beside_marks", "pnl_candles_in_their_own_pane", "price_candles_on_sessions_with_an_entry"])
def test_FOLLOWUP_CONTROL_candles_of_prices_or_in_their_own_pane_land(source):
    assert units.js_problems(source, pane=sjs.declared_pane(source)) == []
