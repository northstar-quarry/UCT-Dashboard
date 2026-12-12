"""A TOTAL THAT RESETS IS CARRIED FROM ITS RESET (2026-12-12, canary session_seasonal-006, lane L).

"reset each year" was written as an accum over 300 bars: on 5-minute bars, four sessions under the label year to date.
Held: the prompt names `cumSince` for every total since an event; an accum that sums less than its calendar period is
rewritten to it exactly, with no call; a year of 5-minute bars is calculated on daily bars, which reach January; where the
indicator must stay on the chart's bars the line counts from the first loaded bar and is named and said so. The rewrite is checked on the engine's own numbers. No paid calls.
"""
from __future__ import annotations

import json
import math
import pathlib

import pytest

from api.services import ast_interpret as ai
from api.services import definition_conversation as dc
from tests.test_p2_truth_server import emits, env, model, conv  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


def ser(n):
    return {"type": "series", "name": n}


def num(v):
    return {"type": "num", "value": v}


def op(name, *a):
    return {"type": "op", "name": name, "args": list(a)}


def call(name, *a):
    return {"type": "call", "name": name, "args": list(a)}


def prev(x):
    return {"type": "offset", "value": 1, "args": [x]}


NEW_YEAR = op("!=", ser("year"), prev(ser("year")))
GAIN = op("-", ser("close"), ser("open"))


def since(x=GAIN, e=NEW_YEAR):
    return call("cumSince", x, e)


def rolled(window=300, e=NEW_YEAR, fresh=GAIN, added=GAIN, flip=False):
    carried = op("+", added, ser("self")) if flip else op("+", ser("self"), added)
    return call("accum", fresh, op("?:", e, fresh, carried), num(window))


def patch(tree, *ops):
    return env(0, [{"op": "create", "name": "YTD", "placement": "pane", "outputs": [
        {"key": "v", "label": "YTD", "tree": tree}]}, *ops], reply="The year to date total.")


def tree_of(e):
    return e["ops"][0]["outputs"][0]["tree"]


DAILY_CALC = {"op": "set_calculation_timeframe", "timeframe": "D"}


def test_THE_RULE_names_cumsince_for_every_reset_and_accum_for_a_fixed_length():
    rule = dc.TOTAL_SINCE_RULE
    for part in ("cumSince(x, E)", "never with isfirst in E", "set_calculation_timeframe D", "finished day", "a second indicator", "never \"YTD\"", "each is blank", "cummaxSince(x, E) / cumminSince(x, E)",
                 "each earnings report", "fixed number of bars"):
        assert part in rule, part
    assert dc.system_prompt().count(rule) == 1


@pytest.mark.parametrize("flip", [False, True])
def test_THE_CASE_a_year_summed_over_300_minute_bars_is_carried_from_the_reset(flip):
    got, n = dc.mend_period_totals(patch(rolled(flip=flip)), {"tf": "30"})
    assert n == 1 and tree_of(got) == since()


def test_a_total_that_starts_at_zero_keeps_its_own_first_value():
    got, n = dc.mend_period_totals(patch(rolled(fresh=num(0))), {"tf": "30"})
    assert n == 1 and tree_of(got) == since(op("?:", NEW_YEAR, num(0), GAIN))


@pytest.mark.parametrize("e", [op("||", ser("isfirst"), NEW_YEAR), op("||", NEW_YEAR, ser("isfirst"))])
def test_THE_CASE_a_part_of_a_year_is_never_drawn_under_its_name(e):
    got, n = dc.mend_period_totals(patch(since(e=e)), {"tf": "D"})
    assert n == 1 and tree_of(got) == since()


@pytest.mark.parametrize("tree,chart", [
    (rolled(), {"tf": "D"}),                                                         # 300 daily bars hold a year
    (rolled(40, ser("sessionfirst")), {"tf": "15"}),                                 # 26 bars hold a session
    (rolled(e=op(">", ser("close"), prev(ser("high")))), {"tf": "5"}),               # not the calendar: the model's own
    (call("accum", GAIN, op("?:", NEW_YEAR, GAIN, op("+", op("*", ser("self"), num(0.9)), GAIN)), num(300)), {"tf": "5"}),
    (call("accum", GAIN, op("?:", NEW_YEAR, GAIN, op("+", ser("close"), GAIN)), num(300)), {"tf": "5"}),   # reads no total
    (since(e=op("||", ser("isfirst"), op(">", ser("close"), ser("open")))), {"tf": "D"}),       # "since it began" may be meant
    (since(), {"tf": "D"})])
def test_CONTROL_any_other_shape_is_left_as_it_is(tree, chart):
    e = patch(tree)
    got, n = dc.mend_period_totals(e, chart)
    assert n == 0 and got is e


def test_CONTROL_calculated_on_daily_bars_the_window_holds_the_year():
    e = patch(rolled(), DAILY_CALC)
    assert dc.mend_period_totals(e, {"tf": "5"})[1] == 0


# ── the rewrite, on the engine's numbers ─────────────────────────────────────────────────────────────────────────────
def test_THE_NUMBERS_the_rewrite_is_the_total_since_january_where_the_window_is_a_rolling_sum():
    day, start = 86400, 1_700_000_000                       # 2023-11-14: the year turns inside the bars
    bars = [{"t": start + i * day, "o": 100.0, "h": 102.0, "l": 99.0, "c": 100.0 + (i % 7) * 0.25, "v": 1000 + i}
            for i in range(300)]
    run = lambda t: ai.interpret(t, bars)                                              # noqa: E731
    years = run(ser("year"))
    turn = next(i for i in range(1, len(years)) if years[i] != years[i - 1])
    want = [math.fsum(b["c"] - b["o"] for b in bars[turn:i + 1]) for i in range(turn, len(bars))]
    carried, window = run(since()), run(rolled(50))
    assert carried[-1] == pytest.approx(want[-1]) and carried[turn] == pytest.approx(want[0])
    assert all(v is None or v != v for v in carried[:turn])                           # blank before the first reset
    assert abs(window[-1] - want[-1]) > 1                                             # the rolling sum is another number


# ── on minute bars ───────────────────────────────────────────────────────────────────────────────────────────────────
QUARTER = op("&&", ser("monthfirst"), op("||", op("==", ser("month"), num(1)), op("==", ser("month"), num(4))))
PARTIAL = op("||", ser("isfirst"), NEW_YEAR)
DAILY_READ = {"type": "tf", "value": "D", "args": [since()]}


@pytest.mark.parametrize("tree", [rolled(200), since(), since(e=PARTIAL)])
def test_THE_CASE_a_year_on_5_minute_bars_is_calculated_on_daily_bars(tree):
    """A 5-minute chart holds about seven months: on its bars a strict year to date is blank, a rolling sum wrong."""
    got, n = dc.mend_period_totals(patch(tree), {"tf": "5"})
    assert n and tree_of(got) == since() and got["ops"][-1] == DAILY_CALC
    said = dc.with_partial_totals_named(got, {"tf": "5"})
    assert said["reply"].endswith("so on this 5-minute chart it runs through the last finished day.")
    assert said["ops"][0]["outputs"][0]["label"] == "YTD"                       # it is the whole year: the name is true
    again = {**got, "reply": "It holds the total through the last finished day."}
    assert dc.with_partial_totals_named(again, {"tf": "5"})["reply"] == again["reply"]                  # never twice


def test_THE_CASE_a_years_high_on_5_minute_bars_is_calculated_on_daily_bars_too():
    """An accum of 300 five-minute bars is four sessions' high; 300 daily bars hold the year."""
    high = call("accum", ser("high"), op("?:", NEW_YEAR, ser("high"), call("max", ser("self"), ser("high"))), num(300))
    got, n = dc.mend_period_totals(patch(high), {"tf": "5"})
    assert n and tree_of(got) == call("cummaxSince", ser("high"), NEW_YEAR) and got["ops"][-1] == DAILY_CALC


MARK = {"op": "set_marker", "output": "v", "shape": "arrowUp"}


def line(tree, **presentation):
    return {"definition": {"outputs": [{"key": "o", "type": "series", "tree": tree,
                                        "presentation": {"style": "line", "paints": [], **presentation}}]}}


ADD = env(1, [{"op": "add_output", "key": "v", "label": "YTD", "tree": since()}], reply="x")


@pytest.mark.parametrize("e,view", [
    (ADD, line(ser("close"), style="markers")), (ADD, line(ser("close"), paints=[{"when": "x"}])),
    (ADD, {"definition": {**line(ser("close"))["definition"], "table": {"cells": []}}}),
    (patch(since(), MARK), None),                                                         # a mark does not move to daily
    (patch(since(op("*", ser("regularhours"), GAIN))), None),                              # reads the session
    (patch(since({"type": "sym", "value": "SPY", "args": [ser("close")]})), None),          # reads another symbol
    (env(1, [{"op": "add_output", "key": "v", "label": "YTD", "tree": since()}], reply="x"),
     {"definition": {"outputs": [{"key": "o", "type": "series", "tree": ser("sessionfirst")}]}}),    # the bench is intraday
    (env(1, [{"op": "add_output", "key": "v", "label": "YTD", "tree": since()}], reply="x"),
     {"definition": {"outputs": [{"key": "o", "type": "condition", "tree": ser("close")}]}})])
def test_CONTROL_an_indicator_that_needs_the_charts_own_bars_stays_on_them(e, view):
    got, _n = dc.mend_period_totals(e, {"tf": "5"}, view)
    assert DAILY_CALC not in got["ops"] and "isfirst" in str(got)


def test_CONTROL_the_same_edit_on_a_bench_of_plain_lines_moves():
    got, _n = dc.mend_period_totals(ADD, {"tf": "5"}, line(ser("close")))
    assert got["ops"][-1] == DAILY_CALC


# ── the turns a real browser sent ────────────────────────────────────────────────────────────────────────────────────
TURNS = {t["run"]: t for t in json.loads((pathlib.Path(__file__).parent / "fixtures/door/yearly_reset_browser_turns.json")
                                         .read_text(encoding="utf-8"))["turns"]}


def shipped(run):
    t = TURNS[run]
    got, n = dc.mend_period_totals(t["envelope"], t["chart"], t["view"])
    return n, dc.with_partial_totals_named(got, t["chart"], t["view"])


def test_THE_RAIL_the_saved_turn_moves_to_daily_bars_with_the_browsers_own_view():
    """(lane audit, 2026-12-12) a hand-written view said type "value"; the browser says "series", so the move never ran."""
    n, out = shipped("A0-rep2")
    trees = [o["tree"] for o in out["ops"] if "tree" in o]
    assert n and DAILY_CALC in out["ops"] and len(trees) == 2
    assert all("cumSince" in str(t) and "accum" not in str(t) and "isfirst" not in str(t) for t in trees)
    reply = out["reply"]
    assert "through the last finished day" in reply and reply.count("daily") == 1                 # said once, not offered too
    assert "warm-up" not in reply and "four sessions" not in reply and "Want me to" not in reply
    assert "restart at zero on the first bar of each calendar year" in reply                      # the rest is kept


def test_THE_RAIL_a_bench_already_on_daily_bars_only_loses_the_partial_start():
    _n, out = shipped("A2m-rep1")
    assert TURNS["A2m-rep1"]["view"]["requests"]["calculationTimeframe"] == "D"
    assert "isfirst" not in str([o.get("tree") for o in out["ops"]]) and DAILY_CALC not in out["ops"]
    was = TURNS["A2m-rep1"]["envelope"]["reply"]
    assert "partial year" in was and "partial" not in out["reply"]                  # that start is gone: it is untrue now
    assert out["reply"].endswith("It starts at the first new year in the loaded history.") and "orange" in out["reply"]


def test_only_the_sentences_the_change_made_untrue_are_cut():
    e = {**patch(since(e=PARTIAL)), "reply": "Green above zero. The earliest year can be partial. It uses daily bars."}
    got, _n = dc.mend_period_totals(e, {"tf": "D"})
    assert got["reply"] == "Green above zero. It uses daily bars. It starts at the first new year in the loaded history."


def test_THE_RAIL_a_build_that_reads_the_session_stays_and_is_named_for_what_it_counts():
    _n, out = shipped("A2m-rep2")
    assert DAILY_CALC not in out["ops"] and "open a daily chart" in out["reply"]
    labels = [o["label"] for o in out["ops"] if o["op"] == "rename_output"]
    assert len(labels) == 2 and all(x.endswith("first bar") for x in labels)


LIVE = {"key": "v", "label": "Total since the chart's first bar", "tree": since(e=PARTIAL)}


def test_CONTROL_a_sum_that_fades_means_something_else_on_daily_bars():
    fading = call("accum", GAIN, op("?:", NEW_YEAR, GAIN, op("*", ser("self"), num(0.9))), num(300))
    e = patch(fading)
    assert dc.mend_period_totals(e, {"tf": "5"}) == (e, 0)


def test_CONTROL_a_total_asked_for_with_todays_bars_stays_on_the_charts_bars():
    e = env(0, [{"op": "create", "name": "Live total", "placement": "pane", "outputs": [LIVE]}], reply="x")
    assert dc.mend_period_totals(e, {"tf": "5"}) == (e, 0)


@pytest.mark.parametrize("tree", [rolled(), since(), since(e=PARTIAL)])
def test_where_it_must_stay_it_is_drawn_from_the_first_bar_and_says_so(tree):
    got, _n = dc.mend_period_totals(patch(tree, MARK), {"tf": "5"})
    assert tree_of(got) == since(e=PARTIAL)
    said = dc.with_partial_totals_named(got, {"tf": "5"})
    assert "start of the year" in said["reply"] and "open a daily chart for the whole year" in said["reply"]
    assert "moves as older bars load" in said["reply"]
    assert said["ops"][0]["outputs"][0]["label"] == said["ops"][0]["name"] == dc.PARTIAL_TOTAL_LABEL      # never "YTD"


@pytest.mark.parametrize("e,tf,word", [(op("||", ser("isfirst"), QUARTER), "1", "quarter"),
                                       (op("||", ser("isfirst"), ser("monthfirst")), "1", "month")])
def test_the_sentence_names_the_period(e, tf, word):
    assert f"start of the {word}" in dc.with_partial_totals_named(patch(since(e=e)), {"tf": tf})["reply"]


OVERNIGHT = {"key": "a", "label": "Overnight return %", "tree": since(e=PARTIAL)}


def test_THE_NAME_each_line_keeps_its_own_words_where_they_name_no_period():
    e = env(0, [{"op": "create", "name": "Overnight vs intraday", "placement": "pane", "outputs": [
        OVERNIGHT, {"key": "b", "label": "YTD return", "tree": since(e=PARTIAL)},
        {"key": "c", "label": "Yearly total", "tree": since(e=PARTIAL)},
        {"key": "d", "label": "Close", "tree": ser("close")}]}], reply="x")
    create = dc.with_partial_totals_named(e, {"tf": "5"})["ops"][0]
    assert [o["label"] for o in create["outputs"]] == [
        "Overnight return % since first bar", dc.PARTIAL_TOTAL_LABEL, dc.PARTIAL_TOTAL_LABEL + " (2)", "Close"]
    assert create["name"] == "Overnight vs intraday" and e["ops"][0]["outputs"][1]["label"] == "YTD return"


def test_THE_NAME_an_edit_of_a_line_renames_the_line_and_an_indicator_named_for_the_period():
    view = {"definition": {"name": {"untrusted_text": "YTD returns"}, "outputs": [
        {"key": "v", "label": {"untrusted_text": "Total " + "x" * 60}}]}}
    e = env(1, [{"op": "set_output_tree", "output": "v", "tree": since(e=PARTIAL)}], reply="x")
    ops = dc.with_partial_totals_named(e, {"tf": "5"}, view)["ops"]
    assert ops[1]["op"] == "rename_output" and ops[1]["label"].endswith(" since first bar") and len(ops[1]["label"]) <= 60
    assert ops[2] == {"op": "rename_definition", "name": dc.PARTIAL_TOTAL_LABEL}
    given = env(1, [*e["ops"], {"op": "rename_output", "output": "v", "label": "YTD"}], reply="x")
    ops = dc.with_partial_totals_named(given, {"tf": "5"}, {"definition": {"name": "Returns", "outputs": []}})["ops"]
    assert [o["op"] for o in ops] == ["set_output_tree", "rename_output"] and ops[1]["label"] == dc.PARTIAL_TOTAL_LABEL


def test_A_WRONG_LABEL_IS_WORSE_THAN_NO_LINE_another_text_naming_the_period_draws_nothing():
    table = {"op": "set_table", "position": "top_right", "cells": [{"text": "YTD %", "row": 0, "column": 0}]}
    with pytest.raises(dc._Refused) as got:
        dc.with_partial_totals_named(patch(since(e=PARTIAL), table), {"tf": "5"})
    assert got.value.gate == dc.PERIOD_REACH_GATE and dc.PERIOD_REACH_GATE in dc._TERMINAL_GATES
    assert "open a daily chart" in dc.REFUSALS[dc.PERIOD_REACH_GATE]
    dc.with_partial_totals_named(patch(since(), table), {"tf": "D"})                  # CONTROL: the whole year is there


@pytest.mark.parametrize("e,chart", [
    (patch(since()), {"tf": "D"}), ({**patch(since(e=PARTIAL), DAILY_CALC), "reply": "It runs through the last finished day."}, {"tf": "5"}),
    (patch(DAILY_READ), {"tf": "5"}),
    (patch(since(e=ser("monthfirst"))), {"tf": "5"}), (patch(since(e=ser("sessionfirst"))), {"tf": "1"}),
    (patch(since(e=op(">", ser("close"), ser("open")))), {"tf": "1"}), (patch(since()), {"tf": "60"})])
def test_CONTROL_a_total_its_bars_do_reach_is_strict_and_says_nothing(e, chart):
    got, _n = dc.mend_period_totals(e, chart)
    assert dc.with_partial_totals_named(got, chart) == got and "isfirst" not in str(got)


def test_a_total_read_on_daily_bars_is_left_to_that_read():
    e = patch(DAILY_READ)
    assert dc.mend_period_totals(e, {"tf": "5"}) == (e, 0)


def test_THE_DOOR_mends_it_in_one_call_and_says_what_it_counts(conv, clean_env, model):
    from tests.test_p2_truth_server import empty_view
    client = model([emits(patch(rolled()))])
    r = conv.converse("add up close minus open and start again each January", user_id="u1", view=empty_view(0),
                      chart={"sym": "SPY", "tf": "5"}, admin=True)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))
    assert DAILY_CALC in r["envelope"]["ops"] and "through the last finished day" in r["reply"], r["reply"]


def test_CONTROL_the_door_on_a_daily_chart_draws_the_whole_year_and_adds_nothing(conv, clean_env, model):
    from tests.test_p2_truth_server import empty_view
    model([emits(patch(since()))])
    r = conv.converse("add up close minus open and start again each January", user_id="u1", view=empty_view(0),
                      chart={"sym": "SPY", "tf": "D"}, admin=True)
    assert r["ok"] is True and tree_of(r["envelope"]) == since() and "daily chart" not in r["reply"]


# ── the highest and lowest since an event (#4955) ────────────────────────────────────────────────────────────────────
def extreme(fn, x, window=300, e=NEW_YEAR):
    return call("accum", x, op("?:", e, x, call(fn, ser("self"), x)), num(window))


DROP = op("*", num(100), call("cumminSince", op("-", op("/", ser("close"), call("cummaxSince", ser("close"), NEW_YEAR)), num(1)),
                              NEW_YEAR))


def test_THE_PROMPT_teaches_the_since_functions_and_no_accum_for_a_high_or_low():
    said = dc.system_prompt()
    assert "100 * cumminSince(close / cummaxSince(close, E) - 1, E)" in said
    for old in ("accum(high, year != offset 1 of year", "accum(close, E ? close : max(self, close), 300)"):
        assert old not in said, old
    assert "accum(close - 2 * atr(" in said                          # a stop moves by its own rule: it stays an accum


@pytest.mark.parametrize("fn,since_fn,x", [("max", "cummaxSince", "high"), ("min", "cumminSince", "low")])
def test_a_high_or_low_kept_over_less_than_its_period_is_carried_from_the_reset(fn, since_fn, x):
    got, n = dc.mend_period_totals(patch(extreme(fn, ser(x))), {"tf": "30"})
    assert n == 1 and tree_of(got) == call(since_fn, ser(x), NEW_YEAR)
    e = patch(extreme(fn, ser(x)))                                                    # CONTROL: 300 daily bars hold the year
    assert dc.mend_period_totals(e, {"tf": "D"}) == (e, 0)


def test_the_partial_start_leaves_a_high_too_and_a_line_that_must_stay_is_named_a_high():
    strict, n = dc.mend_period_totals(patch(call("cummaxSince", ser("high"), PARTIAL)), {"tf": "D"})
    assert n == 1 and tree_of(strict) == call("cummaxSince", ser("high"), NEW_YEAR)
    kept, _n = dc.mend_period_totals(patch(call("cummaxSince", ser("high"), NEW_YEAR), MARK), {"tf": "5"})
    out = dc.with_partial_totals_named(kept, {"tf": "5"})
    assert out["ops"][0]["outputs"][0]["label"] == out["ops"][0]["name"] == "High since the chart's first bar"
    assert "so the line is the high since the chart's first bar" in out["reply"]


def test_a_drop_is_no_one_kind_and_is_named_a_value():
    live = json.loads(json.dumps(DROP).replace(json.dumps(NEW_YEAR), json.dumps(PARTIAL)))
    out = dc.with_partial_totals_named(patch(live), {"tf": "5"})
    assert out["ops"][0]["outputs"][0]["label"] == "Value since the chart's first bar"


def test_a_drop_since_january_on_minute_bars_is_calculated_on_daily_bars():
    got, n = dc.mend_period_totals(patch(DROP), {"tf": "5"})
    assert n and tree_of(got) == DROP and got["ops"][-1] == DAILY_CALC


def test_THE_NUMBERS_the_largest_drop_since_january_equals_a_count_by_hand():
    day, start = 86400, 1_700_000_000
    closes = [100 + 12 * math.sin(i / 9) + i * 0.05 for i in range(420)]
    bars = [{"t": start + i * day, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1000} for i, c in enumerate(closes)]
    years, got = ai.interpret(ser("year"), bars), ai.interpret(DROP, bars)
    turns = [i for i in range(1, len(years)) if years[i] != years[i - 1]]
    assert len(turns) == 2 and all(v is None or v != v for v in got[:turns[0]])
    for i in (turns[0], turns[0] + 40, turns[1] - 1, turns[1], len(bars) - 1):
        first, top, worst = max(t for t in turns if t <= i), 0.0, 0.0
        for c in closes[first:i + 1]:
            top = max(top, c)
            worst = min(worst, 100 * (c / top - 1))
        assert got[i] == pytest.approx(worst, abs=1e-9), i


def test_THE_RAIL_the_saved_browser_turn_takes_the_nested_drop_in_one_call(conv, clean_env, model):
    """(canary session_seasonal-020, "add max drawdown YTD") one running value inside another was refused, or written as a
    cummax of close plus ten million times the year; with no script lane needed now, the plain form is accepted."""
    q = json.loads((pathlib.Path(__file__).parent / "fixtures/door/drop_since_january_browser_turn.json")
                   .read_text(encoding="utf-8"))["request"]
    answer = env(q["view"]["revision"], [{"op": "create", "name": "Max drawdown YTD", "placement": "pane", "outputs": [
        {"key": "drop", "label": "Max drawdown YTD %", "tree": DROP}]}], reply="The largest drop from a high so far this year.")
    client = model([emits(answer)])
    r = conv.converse(q["message"], user_id="u1", admin=True, **{k: v for k, v in q.items() if k != "message"})
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))
    assert r["envelope"]["ops"][0]["outputs"][0]["tree"] == DROP
