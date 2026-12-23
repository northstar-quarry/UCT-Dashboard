"""ONE RUN ON THE CHART'S LONGER HISTORY, NOT TWO (2026-12-22, `api/services/door_verify_reuse.py`).

`door_self_verify._verify_js` ran a build on the chart's longer history to catch a late throw, then ran the same program
on the same bars with the same reads again to count its signals there. The second run now takes the first one's result
when it is the same run by construction, and only then.

PROVED HERE (the sandbox's own runs, no model call, no network):
  * the verdict is identical with the reuse on and off: facts, findings, advice, record;
  * the long run is made once, not twice, and the reads are still asked for as often as before;
  * a program that reads the clock or a random number, another program text, other bars, other reads, a read that is a
    function, a NaN: each is run again."""
from __future__ import annotations

import pytest

from api.services import door_self_verify as dsv
from api.services import door_verify_reuse as reuse
from api.services import script_server_lane as ssl
from tests.test_door_run_probe import HAND
from tests.test_door_verify_counts_on_history import CHART, LONG, NEW_HIGH, PLAIN, _stub

pytestmark = pytest.mark.skipif(not ssl.available(), reason="the script sandbox is not installed here")

ASK = "mark new 52-week highs"
RANDOM_HIGH = NEW_HIGH.replace("return { c: bar.close,", "const jitter = Math.random() * 0; return { c: bar.close + jitter,")


def _runs(monkeypatch):
    """Every sandbox run the check makes, as (how many bars, the program)."""
    seen, real = [], ssl.run

    def run(source, bars, *args, **kwargs):
        seen.append((len(bars), source))
        return real(source, bars, *args, **kwargs)
    monkeypatch.setattr(ssl, "run", run)
    return seen


def _supplies(monkeypatch):
    """Every time the check asks for a run's reads, as how many bars it asked for."""
    asked = []
    monkeypatch.setattr(dsv, "js_supply", lambda source, sym, tf: (lambda rows: asked.append(len(rows)) or {}))
    return asked


def _open_gates(monkeypatch):
    """The check's own speed gates (a slow first run skips the look-ahead re-run and the longer run) are held open, so
    which runs are made depends on the build alone and never on how busy this machine is."""
    monkeypatch.setattr(dsv, "RERUN_SKIP_S", 1e9)
    monkeypatch.setattr(dsv, "LONGER_RUN_MAX_S", 1e9)


def _checked(monkeypatch, source, setting, ask=ASK):
    monkeypatch.setenv(reuse.ENV, setting)
    monkeypatch.setenv(dsv.WORK_ESTIMATE_ENV, "off")     # its own timing runs are not the two runs under test
    _open_gates(monkeypatch)
    _stub(monkeypatch)
    runs, supplies = _runs(monkeypatch), _supplies(monkeypatch)
    verdict = dsv.verify_js(source, ask, CHART)
    return verdict, list(runs), list(supplies)       # copies: a later check in the same test adds to neither


def _said(verdict):
    """Everything of a verdict a reply or a repair can read (its clock aside)."""
    return {"ran": verdict.ran, "skipped": verdict.skipped, "facts": verdict.facts, "advice": list(verdict.advice or []),
            "findings": [(f.code, f.key, f.sentence, f.detail, list(f.bars)) for f in verdict.findings], "record": verdict.record,
            "line": dsv.line_for(verdict)}


def test_the_verdict_is_identical_and_the_long_run_is_made_once(monkeypatch):
    twice, runs_off, supplies_off = _checked(monkeypatch, NEW_HIGH, "off")
    once, runs_on, supplies_on = _checked(monkeypatch, NEW_HIGH, "on")
    assert twice.ran and once.ran and once.facts["bars"] == 1500
    assert _said(once) == _said(twice)                                        # the answer is the same answer
    long_off = [n for n, src in runs_off if n == 1500 and src == NEW_HIGH]
    long_on = [n for n, src in runs_on if n == 1500 and src == NEW_HIGH]
    assert len(long_off) == 2, runs_off                                       # the duplicate was there
    assert len(long_on) == 1, runs_on                                         # and is gone
    assert [r for r in runs_on if r[0] != 1500] == [r for r in runs_off if r[0] != 1500]   # no other run moved
    assert supplies_on == supplies_off and supplies_on.count(1500) >= 2       # the reads are still asked for each time


def test_the_default_is_on(monkeypatch):
    monkeypatch.delenv(reuse.ENV, raising=False)
    assert reuse.on()
    _open_gates(monkeypatch)
    _stub(monkeypatch)
    runs = _runs(monkeypatch)
    monkeypatch.setenv(dsv.WORK_ESTIMATE_ENV, "off")
    assert dsv.verify_js(NEW_HIGH, ASK, CHART).ran
    assert len([n for n, src in runs if n == 1500 and src == NEW_HIGH]) == 1


def test_CONTROL_a_program_that_reads_a_random_number_is_run_both_times(monkeypatch):
    verdict, runs, _ = _checked(monkeypatch, RANDOM_HIGH, "on")
    assert verdict.ran and len([n for n, src in runs if n == 1500]) == 2, runs


ALERT_ASK = "alert me when the close reaches 100"


def test_CONTROL_a_run_that_carries_a_recorder_is_another_program_and_is_run(monkeypatch):
    """An alert turn's second long run carries `door_run_probe`'s cross recorder: its text differs from the first
    run's, so it is made, and the verdict (the recorder's facts included) is the same with the reuse on or off."""
    from api.services import door_run_probe
    plan = door_run_probe.carried_plan(HAND, ALERT_ASK)
    assert plan is not None and plan["source"] != HAND                  # the precondition: a recorder rides
    off, runs_off, _ = _checked(monkeypatch, HAND, "off", ALERT_ASK)
    on, runs_on, _ = _checked(monkeypatch, HAND, "on", ALERT_ASK)
    assert on.ran and _said(on) == _said(off)
    assert runs_on == runs_off                                                # every run, the recorder's included
    assert [n for n, src in runs_on if n == 1500 and src == plan["source"]]   # and it was a long one


def test_CONTROL_a_build_that_never_had_the_second_long_run_is_untouched(monkeypatch):
    # (2026-12-22) the run at the chart's depth (`door_chart_depth`, asked for with ``max_bars``) is another run with its
    # own clock, never the reuse's: this store holds 1,500 bars, so it is as long as the long run and is counted apart
    deep, real = [], ssl.run
    monkeypatch.setattr(ssl, "run", lambda source, bars, *a, **k: (k.get("max_bars") and deep.append(len(bars)),
                                                                   real(source, bars, *a, **k))[1])
    off, runs_off, _ = _checked(monkeypatch, PLAIN, "off", "a 10 day average")
    deep.clear()
    on, runs_on, _ = _checked(monkeypatch, PLAIN, "on", "a 10 day average")
    assert _said(on) == _said(off) and runs_on == runs_off and len(deep) <= 1
    assert len([n for n, _ in runs_on if n == 1500]) - len(deep) <= 1


# ------------------------------------------------------------------ the rule itself: the same run, or it is run
ROWS = [{"t": 1, "c": 1.0}, {"t": 2, "c": 2.0}]
RESULT = {"meta": {"outputs": {"a": {"type": "line"}}}, "columns": {"a": [1.0, None]}, "drawings": {"count": 0}}
GIVEN = {"ticker": "AAPL", "data_columns": {"earnings.eps": [None, 1.5]}}
EARLIER = reuse.made("indicator({})", ROWS, GIVEN, RESULT)


def test_the_same_run_is_handed_a_copy_of_its_result(monkeypatch):
    monkeypatch.delenv(reuse.ENV, raising=False)
    got = reuse.same(EARLIER, "indicator({})", ROWS, {"ticker": "AAPL", "data_columns": {"earnings.eps": [None, 1.5]}})
    assert got == RESULT and got is not RESULT
    got["columns"]["a"].append(9.0)
    got["meta"]["outputs"]["a"]["type"] = "marker"
    assert RESULT["columns"]["a"] == [1.0, None] and RESULT["meta"]["outputs"]["a"]["type"] == "line"


def _read(key):
    return {"v": [1.0]}


@pytest.mark.parametrize("why,source,rows,given", [
    ("another program (a recorder rides it)", "indicator({}) /*probe*/", ROWS, GIVEN),
    ("equal bars that are not the list the first run had", "indicator({})", [dict(r) for r in ROWS], GIVEN),
    ("another read value", "indicator({})", ROWS, {"ticker": "AAPL", "data_columns": {"earnings.eps": [None, 1.6]}}),
    ("another ticker", "indicator({})", ROWS, {"ticker": "MSFT", "data_columns": {"earnings.eps": [None, 1.5]}}),
    ("a read fewer", "indicator({})", ROWS, {"ticker": "AAPL"}),
    ("a read that is a function", "indicator({})", ROWS, {**GIVEN, "reads": {"read": lambda key: {"v": [1.0]}}}),
    ("no program", None, ROWS, GIVEN),
])
def test_CONTROL_anything_else_is_run(monkeypatch, why, source, rows, given):
    monkeypatch.delenv(reuse.ENV, raising=False)
    assert reuse.same(EARLIER, source, rows, given) is None, why


def test_CONTROL_a_function_read_never_matches_even_its_own_twin(monkeypatch):
    monkeypatch.delenv(reuse.ENV, raising=False)
    first = reuse.made("indicator({})", ROWS, {"reads": {"read": lambda key: {"v": [1.0]}}}, RESULT)
    assert reuse.same(first, "indicator({})", ROWS, {"reads": {"read": lambda key: {"v": [1.0]}}}) is None
    nan = reuse.made("indicator({})", ROWS, {"data_columns": {"x": [float("nan")]}}, RESULT)
    assert reuse.same(nan, "indicator({})", ROWS, {"data_columns": {"x": [float("nan")]}}) is None


def test_CONTROL_a_value_of_another_type_is_another_value(monkeypatch):
    """Python calls True equal to 1 and 1 equal to 1.0; a program does not read them the same."""
    monkeypatch.delenv(reuse.ENV, raising=False)
    first = reuse.made("indicator({})", ROWS, {"data_columns": {"x": [1, 0]}}, RESULT)
    assert reuse.same(first, "indicator({})", ROWS, {"data_columns": {"x": [1, 0]}}) == RESULT
    assert reuse.same(first, "indicator({})", ROWS, {"data_columns": {"x": [True, False]}}) is None
    assert reuse.same(first, "indicator({})", ROWS, {"data_columns": {"x": [1.0, 0.0]}}) is None
    assert reuse.same(first, "indicator({})", ROWS, {"data_columns": {"x": (1, 0)}}) is None


@pytest.mark.parametrize("text", ["compute(bar) { return { a: Math.random() } }", "const t = Date.now()",
                                  "new Date(bar.time).getDay()", "performance.now()", "Math . random ()"])
def test_CONTROL_a_program_that_reads_the_clock_or_chance_is_always_run(monkeypatch, text):
    monkeypatch.delenv(reuse.ENV, raising=False)
    first = reuse.made(text, ROWS, GIVEN, RESULT)
    assert reuse.same(first, text, ROWS, GIVEN) is None


@pytest.mark.parametrize("setting", ["off", "0", "false", "no", " OFF "])
def test_the_switch_turns_it_off(monkeypatch, setting):
    monkeypatch.setenv(reuse.ENV, setting)
    assert reuse.same(EARLIER, "indicator({})", ROWS, GIVEN) is None


def test_nothing_made_is_nothing_reused(monkeypatch):
    monkeypatch.delenv(reuse.ENV, raising=False)
    assert reuse.same(None, "indicator({})", ROWS, GIVEN) is None
    assert reuse.same(reuse.made("indicator({})", ROWS, GIVEN, None), "indicator({})", ROWS, GIVEN) is None
