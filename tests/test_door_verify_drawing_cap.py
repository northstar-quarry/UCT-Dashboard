"""(2026-12-11, class-slice grade: event_memory-012) A JAVASCRIPT BUILD THAT KEEPS ONE DRAWING PER EVENT AND NEVER FREES THEM
passed the self-check on 260 bars (37 + 46 gap lines alive) and was refused on the member's chart, which holds ~1,500
daily bars: `script:object-cap`, more than 500 drawings at once. Two holes, one class:

* a run refused by a drawing cap was SKIPPED (`engine:refused`), said nothing and was never repaired;
* the check's window is shorter than the chart's: drawings alive at the end of the check's run, scaled to the chart's
  history (`confirm_cap`), that would pass the cap are run again on the longer history.

Either way the cap refusal was a finding (`runtime-error`, its own sentence), so the lane's one repair carried it.

⭐⭐ (2026-12-22) THE CHART NO LONGER REFUSES THEM: it keeps the newest of each kind (`prelude.js::__oadd`) and the run says how
many are missing (`dropped`). So the same builds draw, and the check finds no stopped run; what it says of a missing count is
the door's own rule, not this file's."""
from __future__ import annotations

import pytest

from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl
from tests.test_door_self_verify import _bars

quickjs = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
CHART = {"sym": "AAPL", "tf": "D"}

#: one line per bar, never removed: 260 alive after 260 bars (under the cap), 1,500 on the chart (over it)
PER_EVENT = """indicator({ name: 'Per event', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [],
  outputs: { a: { type: 'line' } },
  compute(bar) {
    if (bar.index > 0) bar.line('g' + bar.index, bar.index - 1, bar.close, bar.index, bar.close, { color: '#2962ff' })
    return { a: bar.close } } })"""
#: the same, keeping only the newest 20 (the old one removed as each new one is drawn)
RECYCLED = """indicator({ name: 'Recycled', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [],
  outputs: { a: { type: 'line' } },
  compute(bar) {
    if (bar.index > 0) bar.line('g' + bar.index, bar.index - 1, bar.close, bar.index, bar.close, { color: '#2962ff' })
    if (bar.index > 20) bar.remove('g' + (bar.index - 20))
    return { a: bar.close } } })"""


def _store(monkeypatch, short=260, long=1500):
    asked = []
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(_bars(short)))

    def history(sym, tf, cap):
        asked.append(cap)
        return list(_bars(min(cap, long)))
    monkeypatch.setattr(dsv, "read_history", history)
    return asked


@quickjs
def test_IT_RUNS_drawings_past_the_cap_on_the_chart_are_drawn_not_a_stopped_run(monkeypatch):
    asked = _store(monkeypatch)
    v = dsv.verify_js(PER_EVENT, "draw a line at each close", CHART)
    assert v.ran and not [f for f in v.findings if f.code == "runtime-error"], v.findings
    assert asked                                        # (the longer history was still run: the chart's own bars)


@quickjs
def test_IT_RUNS_a_run_past_the_cap_on_the_checks_own_bars_is_checked_not_skipped():
    v = dsv.verify_js(PER_EVENT, "draw a line at each close", CHART, bars=_bars(600))
    assert v.ran and not [f for f in v.findings if f.code == "runtime-error"], (v.skipped, v.findings)
    out = ssl.run(PER_EVENT, _bars(600))
    assert out["dropped"] == {"line": 599 - ssl.drawing_caps()["maxDrawings"]}


@quickjs
def test_CONTROL_drawings_recycled_under_the_cap_are_not_a_finding(monkeypatch):
    _store(monkeypatch)
    v = dsv.verify_js(RECYCLED, "draw a line at each close", CHART)
    assert v.ran and not [f for f in v.findings if f.code == "runtime-error"], v.findings


@quickjs
def test_CONTROL_a_slow_short_run_is_not_run_again_for_a_late_throw(monkeypatch):
    asked = _store(monkeypatch)
    monkeypatch.setattr(dsv, "LONGER_RUN_MAX_S", 0.0)
    v = dsv.verify_js(RECYCLED, "draw a line at each close", CHART)
    # 20 alive of 260 and no time for it: no longer run. (2027-01-02: the store is asked how many bars the chart holds, so the reply
    # can say what the run fell short of; nothing is run on them)
    assert v.ran and asked == [12500] and v.facts["bars"] == 260


# ⭐⭐ (2026-12-14, set d event_memory-D001 / picture-D003) A PROGRAM THAT THROWS ONLY FURTHER BACK than the check's 260 bars
# threw on the member's chart (a step returned an object only after the first 10% gap): the longer run catches it.
LATE_THROW = """indicator({ name: 'Late throw', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [],
  outputs: { a: { type: 'step' } },
  compute(bar) {
    if (bar.index === 400) bar.state.hit = bar.close
    return { a: bar.state.hit == null ? null : { value: bar.state.hit, color: '#ff9800' } } } })"""
NO_THROW = LATE_THROW.replace("{ value: bar.state.hit, color: '#ff9800' }", "bar.state.hit")


@quickjs
def test_IT_RUNS_a_throw_only_on_the_charts_longer_history_is_a_finding(monkeypatch):
    _store(monkeypatch)
    v = dsv.verify_js(LATE_THROW, "a floor at a gap", CHART)
    assert v.ran and [f.code for f in v.findings] == ["runtime-error"], (v.skipped, v.findings)
    assert "1500 bars" in v.findings[0].sentence and "returned an object" in v.findings[0].sentence


@quickjs
def test_IT_RUNS_a_prelude_refusal_on_the_checks_own_bars_is_a_finding_not_a_skip():
    v = dsv.verify_js(LATE_THROW.replace("=== 400", "=== 50"), "a floor at a gap", CHART, bars=_bars(260))
    assert v.ran and [f.code for f in v.findings] == ["runtime-error"], (v.skipped, v.findings)


@quickjs
def test_CONTROL_the_same_program_returning_a_number_is_not(monkeypatch):
    _store(monkeypatch)
    v = dsv.verify_js(NO_THROW, "a floor at a gap", CHART)
    assert v.ran and not [f for f in v.findings if f.code == "runtime-error"], v.findings


def test_the_projection_scales_the_drawings_alive_to_the_charts_history():
    cap = ssl.drawing_caps()["maxDrawings"]
    m = dsv.CAP_PROJECTION_MARGIN
    assert dsv.drawings_may_pass_cap(260, 260, "D") and not dsv.drawings_may_pass_cap(20, 260, "D")
    assert dsv.drawings_may_pass_cap(cap // m, 1500, "D") and not dsv.drawings_may_pass_cap(cap // m - 1, 1500, "D")
    assert not dsv.drawings_may_pass_cap(0, 260, "D")
    # (event_memory-012 rerun) 83 gap lines alive on 260 bars scaled to 479 under a straight line, and the chart
    # refused the build at its 1,062nd bar: the longer run is made
    assert dsv.drawings_may_pass_cap(83, 260, "D")


def test_THE_RULE_a_drawing_per_event_is_freed_in_the_script_lanes_only():
    from api.services import door_build_rules as rules
    r = rules.DRAWING_LIFECYCLE_RULE
    assert all(p in r for p in ("FREED WHEN ITS EVENT RESOLVES", "bar.remove(id)", "line.delete",
                                "capped to the newest N",
                                f"keeps the newest {ssl.drawing_caps()['maxDrawings']} drawings of each kind"))
    assert r in rules.text("js") and r in rules.text("script") and r not in rules.text("formula")
