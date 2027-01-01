"""(2026-12-11, 600 set A, fix lane G) A STATE MACHINE IS JUDGED ON THE CHART'S LONGER HISTORY.

One year of bars can be mostly a rule's warm-up: volatility_regime-001's background held one colour on 252 of 260 bars,
and the finding is gone on its longer history. (2026-12-12, gate audit on Opus 5.5) #4945's two other rules, one unbroken run over 60% of the bars
and a plotted whole-number state code, found nothing in 130 runs and are gone: only `check_states`' 90% share stands.
A look-ahead finding is not said again for a hidden helper of a line that already has one."""
from __future__ import annotations

from api.services import door_self_verify as dsv

ASK = "a trade-management state machine: Waiting, Triggered, Extended, Stopped, shown as bar colours"
STATES = dsv.intent_of(ASK)


def _meta(kind="barcolor"):
    return {"pane": "price", "outputs": {"st": {"type": kind, "label": "State"}}}


def _cycling(n=1500, period=40):
    """A machine that keeps moving: four states in turn."""
    return [float((i // period) % 4) for i in range(n)]


def test_THE_FINDING_a_machine_that_flickers_but_lives_in_one_state_is_stuck():
    col = []
    for i in range(1500):                                                     # 95% "Rally Attempt", short dips out
        col.append(1.0 if i % 20 else (0.0 if i % 40 else 2.0))
    found = dsv.check_states(_meta(), {"st": col}, STATES)
    assert [f.code for f in found] == ["state-stuck"] and "1425 of its 1463" in found[0].sentence


def test_THE_UNPROVEN_RULES_ARE_GONE_a_long_run_and_a_plotted_state_code_say_nothing():
    run = [float(i // 20 % 2) for i in range(400)] + [3.0] * 30 + [2.0] * 1070                     # 71% in one run
    assert dsv.check_states(_meta(), {"st": run}, STATES) == []
    assert dsv.check_states(_meta("value"), {"st": [1.0] * 50 + [2.0] * 1450}, STATES) == []      # 97%, not a colour
    assert dsv.check_states(_meta("line"), {"st": [1.0] * 50 + [2.0] * 1450}, STATES) == []


def test_CONTROL_a_bar_with_nothing_painted_is_no_state():
    rare = [0.0] * 1300 + ([1.0] * 5 + [2.0] * 5) * 20                        # off on 87%, two colours when on
    assert dsv.check_states(_meta("background"), {"st": rare + [0.0] * 600}, STATES) == []
    mostly = [0.0] * 300 + [1.0] * 40 + [2.0] * 1160                          # 97% of its PAINTED bars are one colour
    assert [f.code for f in dsv.check_states(_meta("background"), {"st": mostly}, STATES)] == ["state-stuck"]


def test_CONTROL_a_machine_that_keeps_moving_says_nothing():
    assert dsv.check_states(_meta(), {"st": _cycling()}, STATES) == []
    # a busy machine with one common state (66%, the set's passing maximum) is not stuck
    col = [0.0 if i % 3 else float(1 + (i // 3) % 2) for i in range(1500)]
    assert dsv.check_states(_meta(), {"st": col}, STATES) == []


def test_CONTROL_not_a_state_ask_not_a_state_output_or_too_few_bars():
    locked = [0.0] * 50 + [2.0] * 1450
    assert dsv.check_states(_meta(), {"st": locked}, dsv.intent_of("colour bars above the 50 SMA")) == []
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
           "    return { paint: s.n < 100 ? (s.n % 20 < 10 ? '#787b86' : '#2962ff') : '#26a69a' } },\n})\n")
    v = dsv.verify_js(src, ASK, {"sym": "TEST", "tf": "D"})
    assert v.ran and "state-stuck" in [f.code for f in v.findings], (v.skipped, v.findings)
    ok = dsv.verify_js(src.replace("s.n < 100", "true"), ASK, {"sym": "TEST", "tf": "D"})       # CONTROL: it cycles
    assert "state-stuck" not in [f.code for f in ok.findings], ok.findings


# ── look-ahead is said once ──

def _la(**hidden):
    return {"outputs": {k: {"type": "line", "label": k, "hidden": h} for k, h in hidden.items()}}


def test_A_HIDDEN_HELPER_does_not_repeat_the_drawn_lines_look_ahead():
    full, prefix = {"state": [1, 2, 3], "cs": [4, 5, 6]}, {"state": [1, 9], "cs": [4, 9]}
    assert [f.key for f in dsv.check_lookahead(_la(cs=True, state=False), full, prefix)] == ["state"]


def test_CONTROL_a_hidden_output_that_alone_changes_its_past_is_still_found():
    full, prefix = {"state": [1, 2, 3], "cs": [4, 5, 6]}, {"state": [1, 2], "cs": [4, 9]}
    assert [f.key for f in dsv.check_lookahead(_la(state=False, cs=True), full, prefix)] == ["cs"]
    two = {"a": [1, 9], "b": [1, 9]}                                          # two drawn lines: both are said
    assert [f.key for f in dsv.check_lookahead(_la(a=False, b=False), {"a": [1, 2], "b": [1, 2]}, two)] == ["a", "b"]


def test_CONTROL_a_state_that_gives_way_to_unpainted_bars_is_left_each_time():
    """(2027-01-01, state_machine-004) Waiting is unpainted: a trade is on for twenty bars, off for twenty, and now and then
    stopped. Nearly every PAINTED bar is the one state, and "almost never leaves" is false of it."""
    col = []
    for i in range(1500):
        col.append(0.0 if i % 40 < 20 else (3.0 if i % 400 == 399 else 1.0))
    painted = [v for v in col if v]
    assert painted.count(1.0) >= dsv.STATE_STUCK_SHARE * len(painted)          # CONTROL: one colour on nearly all of them
    assert dsv.check_states(_meta("background"), {"st": col}, STATES) == []
