"""(2026-12-11, 600 set A, fix lane G) A STATE MACHINE THAT NEVER LEAVES A STATE IS NOT WORKING.

state_machine-004's "Extended" had no exit and held 1,322 of 1,499 AAPL bars; state_machine-003's follow-through count,
measured from the wrong low, sat in "Rally Attempt" on 90% of them; a strict 1-2-3-4 stage cycle read Stage 3 through a
strong uptrend (state_machine-001, style_heavy-005). The door's check passed each ("1 line plots with values"). `check_states`
(the FTD gallery class: one colour on 90% of coloured bars) now also finds ONE UNBROKEN RUN over 60% of the bars and reads
a whole-number STATE CODE plot as a state, and a state machine is judged on the chart's longer history only. The passing
state machines of the set (at most 66% in one state) say nothing."""
from __future__ import annotations

from api.services import door_self_verify as dsv

ASK = "a trade-management state machine: Waiting, Triggered, Extended, Stopped, shown as bar colours"
STATES = dsv.intent_of(ASK)


def _meta(kind="barcolor"):
    return {"pane": "price", "outputs": {"st": {"type": kind, "label": "State"}}}


def _cycling(n=1500, period=40):
    """A machine that keeps moving: four states in turn."""
    return [float((i // period) % 4) for i in range(n)]


def test_THE_FINDING_a_machine_that_locks_after_moving_is_stuck():
    # moved for a while, then locked in "Extended": 71% in one run, under the 90% share (state_machine-004: 88%)
    col = [float(i // 20 % 2) for i in range(400)] + [3.0] * 30 + [2.0] * 1070
    found = dsv.check_states(_meta(), {"st": col}, STATES)
    assert [f.code for f in found] == ["state-stuck"] and "1070 bars in a row" in found[0].sentence


def test_THE_FINDING_a_machine_that_flickers_but_lives_in_one_state_is_stuck():
    col = []
    for i in range(1500):                                                     # 90% "Rally Attempt", short dips out
        col.append(1.0 if i % 20 else (0.0 if i % 40 else 2.0))
    found = dsv.check_states(_meta("value"), {"st": col}, STATES)
    assert [f.code for f in found] == ["state-stuck"] and "of its 1500" in found[0].sentence


def test_CONTROL_a_machine_that_keeps_moving_says_nothing():
    assert dsv.check_states(_meta(), {"st": _cycling()}, STATES) == []
    # a busy machine with one common state (66%, the set's passing maximum) is not stuck
    col = [0.0 if i % 3 else float(1 + (i // 3) % 2) for i in range(1500)]
    assert dsv.check_states(_meta("value"), {"st": col}, STATES) == []


def test_CONTROL_not_a_state_ask_not_a_state_output_or_too_few_bars():
    locked = [0.0] * 50 + [2.0] * 1450
    assert dsv.check_states(_meta(), {"st": locked}, dsv.intent_of("colour bars above the 50 SMA")) == []
    prices = [100.0 + i * 0.01 for i in range(1500)]                          # a price line is not a state code
    assert dsv.check_states(_meta("line"), {"st": prices[:50] + [7.5] * 1450}, STATES) == []
    assert dsv.check_states(_meta(), {"st": locked[:90]}, STATES) == []      # under STATE_STUCK_MIN_BARS
    assert dsv.check_states(_meta(), {"st": [2.0] * 1500}, STATES) == []   # one value: never moved


def test_THE_RULE_a_state_machine_is_judged_on_the_longer_history():
    short = [dsv.Finding("state-stuck", "st", "short"), dsv.Finding("plots-flat", "x", "flat")]
    longer = [dsv.Finding("state-stuck", "st", "long")]
    got = dsv.with_long_states(short, longer)
    assert [(f.code, f.sentence) for f in got] == [("plots-flat", "flat"), ("state-stuck", "long")]
    assert dsv.with_long_states(short, None) == [short[1]]                   # no longer run: nothing said of states


def test_THE_REPAIR_carries_the_stage_rule():
    from api.services import door_build_rules
    note = dsv.repair_note({}, [dsv.Finding("state-stuck", "st", "`State` stays in one state")])
    assert door_build_rules.STAGE_COUNTER_RULE in note
    assert door_build_rules.STAGE_COUNTER_RULE not in dsv.repair_note({}, [dsv.Finding("plots-flat", "x", "flat")])


def test_THE_WORDS_a_state_ask():
    for words in ("Weinstein stage analysis", "O'Neil market direction state", "a state machine"):
        assert dsv.intent_of(words).states, words
    for words in ("plot the 50 SMA", "mark breakouts above the pivot"):
        assert not dsv.intent_of(words).states, words


def test_IT_RUNS_the_js_lane_check_finds_a_locked_machine(monkeypatch):
    """The JavaScript lane, end to end on a synthetic history: a lock found on the longer run is said."""
    import pytest
    from api.services import script_server_lane as ssl
    if not ssl.available():
        pytest.skip("QuickJS not installed here (run on the remote-tests lane)")
    from tests.test_door_verify_every_lane import _bars
    rows = _bars(1500)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: rows[-260:])
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: rows[-cap:])
    src = ("indicator({ name: 'Lock', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [],\n"
           "  outputs: { paint: { type: 'barcolor', label: 'State' } },\n"
           "  compute(bar) { const s = bar.state; s.n = (s.n ?? 0) + 1;\n"
           "    return { paint: s.n < 200 ? (s.n % 20 < 10 ? '#787b86' : '#2962ff') : '#26a69a' } },\n})\n")
    v = dsv.verify_js(src, ASK, {"sym": "TEST", "tf": "D"})
    assert v.ran and "state-stuck" in [f.code for f in v.findings], (v.skipped, v.findings)
    ok = dsv.verify_js(src.replace("s.n < 200", "true"), ASK, {"sym": "TEST", "tf": "D"})       # CONTROL: it cycles
    assert "state-stuck" not in [f.code for f in ok.findings], ok.findings
