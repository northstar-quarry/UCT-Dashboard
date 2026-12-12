"""⭐⭐ (2026-12-12, fix lane G, canary A0 "wrong logic") the plausibility checks of `door_semantic_checks`: each finds its
own class with the evidence in the sentence, and says nothing where the ask sets no expectation. Synthetic columns,
programs and patches only."""
from __future__ import annotations

import datetime as dt

import pytest

from api.services import door_self_verify as dsv
from api.services import door_semantic_checks as sem

REGIME = "Trend regime with hysteresis: Uptrend, Downtrend, neutral otherwise"


def _daily(n, start=dt.date(2020, 1, 6)):
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append({"t": d.year * 10000 + d.month * 100 + d.day, "o": 100.0, "h": 101.0, "l": 99.0, "c": 100.0, "v": 1e6})
        d += dt.timedelta(days=1)
    return out


def _meta(key="x", type_="line", label="Regime"):
    return {"pane": "pane", "outputs": {key: {"type": type_, "label": label}}}


def _codes(found):
    return [f.code for f in found]


# ── a state no bar reaches ──

LOCKED_OUT = [0.0] * 30 + ([1.0] * 40 + [-1.0] * 40) * 4


def test_A_STATE_seen_only_before_the_first_change_is_unreachable():
    found = sem.check_unreachable(_meta(), {"x": LOCKED_OUT}, True)
    assert _codes(found) == ["state-unreachable"] and found[0].bars == [29]
    assert "0 only on its first 30 bars" in found[0].sentence and "over 8 changes" in found[0].sentence


@pytest.mark.parametrize("col, states", [
    (LOCKED_OUT + [0.0] * 10 + [1.0] * 10, True),                       # re-entered later
    ([float(i // 30) for i in range(240)], True),                        # a count that only climbs
    ([0.0] * 30 + [1.0] * 40 + [-1.0] * 40 + [1.0] * 40, True),          # too few changes to say never
    ([0.0] * 30 + ([1.5] * 40 + [-1.0] * 40) * 4, True),                 # not a state code
    ([0.0] * 30 + ([1.0] * 40 + [2.0] * 40) * 4, True),                  # 0 is "not started yet", a lowest code
    (LOCKED_OUT, False),                                                  # the ask names no states
])
def test_CONTROLS_a_state_that_may_still_be_reached(col, states):
    assert sem.check_unreachable(_meta(), {"x": col}, states) == []


def test_A_STATE_WRITTEN_IN_THE_FORMULA_and_never_taken():
    num = lambda v: {"type": "num", "value": v}                                                                # noqa: E731
    own, cond = {"type": "series", "name": "self"}, {"type": "series", "name": "close"}
    pick = lambda a, b: {"type": "op", "name": "?:", "args": [cond, a, b]}                                      # noqa: E731
    down = {"type": "op", "name": "u-", "args": [num(1)]}
    tree = {"type": "call", "name": "accum", "args": [num(0), pick(num(1), pick(down, pick(own, num(0)))), num(300)]}
    built = {"ops": [{"op": "create", "outputs": [{"key": "x", "tree": tree}]}]}
    assert sem.declared_states(built) == {"x": {0.0, 1.0, -1.0}}
    col, bars = [None] * 30 + LOCKED_OUT[30:], _daily(len(LOCKED_OUT))
    found = sem.run_checks(_meta(), {"x": col}, bars, REGIME, True, built)
    assert _codes(found) == ["state-unreachable"] and "never takes the value 0 over 8 changes" in found[0].sentence
    assert sem.run_checks(_meta(), {"x": col}, bars, REGIME, True) == []                  # nothing says 0 was meant
    tree["args"][1] = pick(num(1), cond)
    assert sem.declared_states(built) == {}                                                # a computed branch


# ── an event with a calendar ──

def _marks(n, at):
    return [1.0 if i in set(at) else 0.0 for i in range(n)]


def _rate(label, at, words, n=1500, type_="marker"):
    return sem.check_event_rate(_meta("e", type_, label), {"e": _marks(n, at)}, _daily(n), words)


def test_ONE_REPORT_IN_SIX_YEARS_and_A_HALF_DAY_EVERY_SESSION_are_implausible():
    few = _rate("Earnings bar", [1400], "a label on each earnings bar")
    assert _codes(few) == ["event-rate"] and "marks 1 session in 5.7 years" in few[0].sentence and few[0].bars == [1400]
    assert "missing most of them" in few[0].sentence
    many = _rate("Half-day session", range(0, 1500, 2), "shade the half days", type_="background")
    assert _codes(many) == ["event-rate"] and "sessions that are not one" in many[0].sentence


def test_A_SHORT_INTRADAY_RUN_is_judged_by_session():
    bars = [{"t": int(dt.datetime(2026, 12, 7 + d, 14 + h, tzinfo=dt.timezone.utc).timestamp())}
            for d in range(5) for h in range(7)]
    meta = _meta("h", "background", "Half day")
    every = sem.check_event_rate(meta, {"h": [1.0] * 35}, bars, "shade half-days")
    assert _codes(every) == ["event-rate"] and "marks 5 sessions in 5 sessions" in every[0].sentence
    one = sem.check_event_rate(meta, {"h": [1.0] * 7 + [None] * 28}, bars, "shade half-days")
    assert one == []                                                      # seven bars of ONE half day


@pytest.mark.parametrize("label, at, words", [
    ("Earnings bar", range(0, 1500, 63), "a label on each earnings bar"),             # quarterly
    ("Earnings bar", [], "a label on each earnings bar"),                             # none: an ETF, or never-fires
    ("Earnings bar", [1400], "mark the last earnings report"),                        # one was asked
    ("Earnings bar", [1400], "mark earnings when the gap is above 20%"),              # a subset was asked
    ("5 sessions after earnings", range(700), "shade the 5 days after earnings"),     # a window, not the event
    ("Pocket pivot", range(0, 1500, 2), "mark pocket pivots"),                        # no calendar: never judged
    ("Squeeze on", range(1200), "mark squeeze bars"),
])
def test_CONTROLS_a_plausible_rate_a_subset_a_window_and_an_event_with_no_calendar(label, at, words):
    assert _rate(label, at, words) == []


def test_A_HIDDEN_OUTPUT_is_never_judged_its_column_is_not_in_the_run():
    meta = {"outputs": {"h": {"type": "marker", "label": "Earnings bar", "hidden": True}}}
    assert sem.check_event_rate(meta, {"h": _marks(1500, [1400])}, _daily(1500), "mark each earnings bar") == []


# ── a partial period against whole ones ──

TWO = {"outputs": {"t": {"type": "line", "label": "Today"}, "a": {"type": "line", "label": "Average"}}}
VS = "average volume by bucket vs today's volume"


def _buckets(today, n=30):
    """``n`` six-bar periods: the average steps once a period, today's is ``today(period, bar)``"""
    return {"a": [600.0 + p for p in range(n) for _ in range(6)], "t": [today(p, b) for p in range(n) for b in range(6)]}


def test_A_RUNNING_TOTAL_against_whole_periods():
    found = sem.check_partial(TWO, _buckets(lambda p, b: 100.0 * (b + 1)), VS)
    assert _codes(found) == ["partial-vs-full"] and "`Today` starts each period at about 16% of `Average`" in found[0].sentence


@pytest.mark.parametrize("today, words", [
    (lambda p, b: 620.0 + p, VS),                                         # whole against whole
    (lambda p, b: 600.0 + (p * 7 + b) % 5, VS),                           # a bar's own value against an average
    (lambda p, b: 1000.0 * p + b, VS),                                    # a price climbing past a stepped level
    (lambda p, b: 100.0 * (b + 1), "plot volume since the bucket opened"),   # no comparison asked
])
def test_CONTROLS_like_with_like_and_no_comparison(today, words):
    assert sem.check_partial(TWO, _buckets(today), words) == []


# ── what an edit changed ──

def _wk(step):
    return {"a": [float(i // step) for i in range(200)]}


def test_SMOOTH_ASKED_and_the_value_still_steps():
    meta = {"outputs": {"a": {"type": "line", "label": "10-week SMA"}}}
    found = sem.check_still_steps(meta, _wk(5), "make them smooth instead of steps")
    assert _codes(found) == ["still-steps"] and "only 39 of 200 bars" in found[0].sentence
    assert sem.check_still_steps(meta, _wk(1), "make them smooth") == []                   # it moves every bar
    assert sem.check_still_steps(meta, _wk(100), "make them smooth") == []                 # a level
    assert sem.check_still_steps(meta, _wk(5), "make the colours blend smoothly") == []
    assert sem.check_still_steps(meta, _wk(5), "make them thicker") == []


# ── completed drawings that vanish ──

def _js(clear):
    return ("indicator({ name: 'Bases', pane: 'price', outputs: { done: { type: 'marker', label: 'Base complete' } }, "
            "compute(bar) { const st = bar.state; if (!st.ids) st.ids = []; let done = false; "
            "if (bar.index % 50 === 10) { const id = 'b' + bar.index; st.ids.push(id, id + 'L'); "
            "bar.box(id, bar.index - 5, bar.high, bar.index, bar.low); bar.label(id + 'L', bar.index, bar.high, '1'); "
            "done = true } " + clear + " return { done } } })")


ERASES = _js("if (bar.index % 50 === 30) { for (const id of st.ids) bar.remove(id); st.ids = [] }")
CAPPED = _js("while (st.ids.length > 2) bar.remove(st.ids.shift());")
BASES = "Draw each base, boxed and numbered"


def test_A_COMPLETED_DRAWING_ERASED_LATER_is_found_by_the_run():
    v = dsv.verify_js(ERASES, BASES, {"sym": "AAPL", "tf": "D"}, bars=_daily(240))
    hit = [f for f in v.findings if f.code == "drawings-vanish"]
    assert len(hit) == 1, (v.skipped, v.findings)
    assert "the 2 drawings standing when it last fired are all gone" in hit[0].sentence and hit[0].bars == [210]


@pytest.mark.parametrize("source, words", [(CAPPED, BASES), (_js(""), BASES), (ERASES, "Draw each base until it breaks")])
def test_CONTROLS_a_cap_no_removal_and_a_removal_the_member_asked_for(source, words):
    v = dsv.verify_js(source, words, {"sym": "AAPL", "tf": "D"}, bars=_daily(240))
    assert v.ran and "drawings-vanish" not in _codes(v.findings)


def test_AN_EDIT_is_never_sent_back_for_logic_it_did_not_mention():
    v = dsv.verify_js(ERASES, "make the boxes blue", {"sym": "AAPL", "tf": "D"}, bars=_daily(240), prior=ERASES + " ")
    assert v.ran and "drawings-vanish" not in _codes(v.findings)


def test_AN_EDIT_THAT_COMPLETES_THE_DRAWING_FIRST_is_judged_on_it():
    never = ERASES.replace("% 50 === 10", "% 50 === 99")
    v = dsv.verify_js(ERASES, "allow 8-25%", {"sym": "AAPL", "tf": "D"}, bars=_daily(240), prior=never)
    assert "drawings-vanish" in _codes(v.findings)


# ── what the build is made of ──

def _patch(*ops):
    return {"ops": [{"op": "create", "name": "x", "outputs": [
        {"key": "m", "label": "MACD"}, {"key": "s", "label": "Histogram slope (9)", "hidden": True}]}, *ops]}


CELL = {"op": "set_table", "cells": [{"row": 0, "col": 1, "output": "s"}]}
LINES = "a MACD plus a fourth line that is the histogram's own 9 bar slope"


def test_AN_ASKED_TABLE_the_build_never_makes_on_every_lane():
    ask = "Make a table of drawdown stats"
    assert _codes(sem.built_checks("formula", _patch(), ask)) == ["table-missing"]
    assert _codes(sem.built_checks("js", "bar.label('a', 1, 2, 'x')", ask)) == ["table-missing"]
    assert _codes(sem.built_checks("pine", "plot(close)", ask)) == ["table-missing"]


def test_CONTROLS_a_table_made_not_asked_or_taken_away():
    ask = "Make a table of drawdown stats"
    assert sem.built_checks("formula", _patch(CELL), ask) == []
    assert sem.built_checks("js", "bar.table('t', 'top_right', [])", ask) == []
    assert sem.built_checks("pine", "t = table.new(position.top_right, 1, 1)", ask) == []
    assert sem.built_checks("pine", "plot(close)", "remove the table") == []
    assert sem.built_checks("formula", {"ops": [{"op": "set_style", "output": "m"}]}, "make the table green") == []


def test_AN_ASKED_LINE_that_is_only_a_table_number():
    found = sem.built_checks("formula", _patch(CELL), LINES)
    assert _codes(found) == ["part-table-only"] and "`Histogram slope (9)`" in found[0].sentence
    working = {"plots": [{"key": "s", "label": "Histogram slope (9)", "hidden": True}]}
    edit = {"ops": [CELL]}
    assert _codes(sem.built_checks("formula", edit, "put the slope on its own scale", working)) == ["part-table-only"]


def test_CONTROLS_a_drawn_line_an_asked_table_and_a_number_nobody_asked_drawn():
    shown = {"op": "set_style", "output": "s", "hidden": False}
    assert sem.built_checks("formula", _patch(shown, CELL), LINES) == []
    assert sem.built_checks("formula", _patch(CELL), LINES + ", in a table") == []
    assert sem.built_checks("formula", _patch(CELL), "a MACD with its signal line") == []


# ── the roof ──

def test_THE_VERDICT_AND_THE_REPAIR_carry_every_code():
    v = dsv.with_lints(dsv.Verdict(ran=True), "formula", _patch(), "a table of drawdown stats")
    assert "table-missing" in _codes(v.findings)
    for code, repair in sem.REPAIRS.items():
        note = dsv.repair_note({}, [dsv.Finding(code, "x", "it is off")])
        assert repair in note and "keep everything else" in note
    assert not any(r in dsv.repair_note({}, [dsv.Finding("plots-flat", "x", "flat")]) for r in sem.REPAIRS.values())


def test_AN_UNREACHABLE_STATE_is_advice_on_the_whole_history_and_never_a_repair():
    meta, cols, rows = _meta(), {"x": LOCKED_OUT}, _daily(len(LOCKED_OUT))
    other = dsv.Finding("marks-crowded", "m", "marks many bars")
    v = dsv.Verdict(ran=True, advice=[other])
    dsv.add_plausibility(v, meta, cols, rows, REGIME, True)
    assert v.findings == [] and _codes(v.advice) == ["state-unreachable", "marks-crowded"]
    assert "no bar can reach it" in dsv.advice_line(v) and "state-unreachable" not in sem.REPAIRS
    short = dsv.Verdict(ran=True)
    dsv.add_plausibility(short, meta, cols, rows, REGIME, False)
    assert short.findings == [] and short.advice == []
    assert dsv.wants_history(REGIME) and dsv.wants_history("mark earnings") and not dsv.wants_history("plot the 20 EMA")


def test_THE_RUN_CHECKS_reach_the_verdict():
    v = dsv.Verdict(ran=True)
    dsv.add_plausibility(v, TWO, _buckets(lambda p, b: 100.0 * (b + 1)), _daily(180), VS, True)
    assert _codes(v.findings) == ["partial-vs-full"]
