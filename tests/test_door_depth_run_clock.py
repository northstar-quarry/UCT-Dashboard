"""⭐⭐ (2026-12-23, rig set m capability-M001) THE DEEP RUN IS JUDGED ON THE RUNS' OWN TIMES.

A build that remembers the first event in history was told to the member at the date the newest 1,500 bars give it,
though the chart, as deep as the store, marks one decades earlier. `door_chart_depth.at_depth` exists for exactly
that, and was never asked: its gate read the check's first run as slow because the clock started with the check's own
setup (a process's first check loading its engine, reads still being gathered), while the run itself took a few
hundredths of a second. Each run's own time now decides (`door_chart_depth.affordable`).
"""
import time

import pytest

from api.services import door_chart_depth as depth
from api.services import door_self_verify as dsv
from api.services import door_selfcheck_data
from api.services import script_server_lane as ssl

N = 6000
CHART = {"sym": "QQQQ", "tf": "D"}


def _bars():
    out, close = [], 20.0
    for i in range(N):
        y, rest = divmod(i, 250)
        t = (1990 + y) * 10000 + (1 + rest // 21) * 100 + 1 + rest % 21
        jump = i in (100, 5000, 5600)                  # one jump in the early history, two inside the newest 1,500 bars
        o = close * (1.07 if jump else 1.001)
        close = o * 1.002
        out.append({"t": t, "o": o, "h": close * 1.01, "l": o * 0.99, "c": close, "v": 1000 + i})
    return out


BARS = _bars()
#: the first jump day ever, and its high held from then on: where the history starts decides which day it is
FIRST_EVER = """indicator({ name: 'First jump', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [],
  outputs: { mk: { type: 'marker', label: 'First jump day', position: 'below', shape: 'triangleUp' },
             lvl: { type: 'line', label: 'First jump high' } },
  compute(bar) {
    const s = bar.state, prev = bar.past('close', 1)
    let mk = false
    if (s.lvl == null && prev !== null && bar.open > prev * 1.05) { s.lvl = bar.high; mk = true }
    return { mk, lvl: s.lvl == null ? null : s.lvl }
  },
})"""


@pytest.fixture
def store(monkeypatch):
    held = {"asked": []}

    def history(sym, tf, cap):
        held["asked"].append(cap)
        return list(BARS[-cap:])
    monkeypatch.setattr(dsv, "read_history", history)
    for env in (depth.DEPTH_ENV, depth.SAID_ENV, depth.CLOCK_ENV):
        monkeypatch.delenv(env, raising=False)
    dsv.SKIPS.clear()
    ssl.run(FIRST_EVER, BARS[-300:])                   # the engine is loaded before any check is timed
    return held


@pytest.fixture
def slow_setup(monkeypatch):
    """The check's reads take 0.5 s to gather before its first run (a cold process, figures on their way)."""
    real = door_selfcheck_data.gathered

    def gathered(*a, **k):
        time.sleep(0.5)
        return real(*a, **k)
    monkeypatch.setattr(door_selfcheck_data, "gathered", gathered)


def _check():
    v = dsv._verify_js(FIRST_EVER, "remember the first jump day's high and draw it as a line", CHART)
    assert v.ran, v.skipped
    return v


def test_THE_CASE_a_slow_setup_does_not_keep_the_check_off_the_charts_depth(store, slow_setup):
    v = _check()
    assert v.facts["bars"] == N and v.facts.get("depth", {}).get("bars") == N
    ev = v.facts["events"][0]
    assert ev["count"] == 1 and ev["back"] == N - 1 - 100       # the chart's first jump, not the window's
    assert ev["last"] in dsv.line_for(v)


def test_CONTROL_the_kill_switch_keeps_the_old_gate(store, slow_setup, monkeypatch):
    monkeypatch.setenv(depth.CLOCK_ENV, "off")
    v = _check()
    assert "depth" not in v.facts and v.facts["bars"] < N
    assert v.facts["events"][0]["back"] < 1500                    # the window's own first jump: what was said before


def test_CONTROL_a_build_slow_on_its_own_runs_is_still_not_given_the_deep_run(store, slow_setup, monkeypatch):
    monkeypatch.setattr(dsv, "LONGER_RUN_MAX_S", 1e-6)           # no run of any build is this quick
    v = _check()
    assert "depth" not in v.facts and v.facts["bars"] < N


def test_CONTROL_without_the_slow_setup_nothing_changes(store):
    v = _check()
    assert v.facts["bars"] == N and v.facts["depth"]["bars"] == N


def test_CONTROL_a_check_handed_its_bars_makes_no_deep_run(store, slow_setup):
    v = dsv._verify_js(FIRST_EVER, "remember the first jump day's high", CHART, bars=list(BARS[-260:]))
    assert v.ran and "depth" not in v.facts


def test_affordable_reads_each_runs_own_time(monkeypatch):
    monkeypatch.delenv(depth.CLOCK_ENV, raising=False)
    assert depth.affordable([(260, 0.02)], 1500, True)
    assert not depth.affordable([(260, 0.3)], 1500, True)              # 1.5 s per 1,500 bars is 0.26 s for 260
    assert depth.affordable([(260, 0.3), (1500, 0.5)], 1500, True)     # the longer run was quick: the pace is known
    assert not depth.affordable([(260, 0.02)], 1500, False)            # bars handed in
    assert not depth.affordable([(0, 0.0), (260, float("nan")), ("x", 0.1), (260, -1.0)], 1500, True)
    assert not depth.affordable(None, 1500, True)
    monkeypatch.setenv(depth.CLOCK_ENV, "off")
    assert not depth.affordable([(260, 0.02)], 1500, True)
