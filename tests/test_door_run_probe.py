"""(2026-12-21, triage theme 4) `door_run_probe`: an alert on a cross already past its trigger is said (set N N118), and
a "why did it not fire" question is handed what each named condition did since the newest signal (set m M032). Real
sandbox runs; every positive has a control beside it."""
import datetime as dt

import pytest

from api.services import door_run_probe as probe
from api.services import door_self_verify as dsv
from api.services import script_js_conversation as sjc
from api.services import script_server_lane as ssl

pytestmark = pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")

D0 = dt.date(2025, 1, 6)


def bars(closes):
    out, d = [], D0
    for c in closes:
        while d.weekday() > 4:
            d += dt.timedelta(days=1)
        out.append({"t": d.year * 10000 + d.month * 100 + d.day, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1000})
        d += dt.timedelta(days=1)
    return out


#: closes that cross 100 early (bar 20) and then stay above it to the end
ABOVE = bars([90.0] * 20 + [110.0] * 60)
#: closes that end back under 100
BELOW = bars([90.0] * 20 + [110.0] * 40 + [95.0] * 20)
CHART = {"sym": "AAPL", "tf": "D"}

HAND = """indicator({
  name: 'Close over level',
  pane: 'own',
  inputs: { lvl: { type: 'float', default: 100, label: 'Alert level' } },
  outputs: { v: { type: 'line', label: 'Close' } },
  compute(bar) {
    const i = bar.input
    const prev = bar.state.prev ?? null
    // the alert: the close crosses up to the level
    const hit = prev !== null && prev < i.lvl && bar.close >= i.lvl
    bar.state.prev = bar.close
    if (hit) bar.alert('Close reached ' + i.lvl)
    return { v: bar.close }
  },
})"""
HELPER = """indicator({
  name: 'Close over level',
  pane: 'own',
  inputs: { lvl: { type: 'float', default: 100, label: 'Alert level' } },
  outputs: { v: { type: 'line', label: 'Close' } },
  compute(bar) {
    const up = bar.ta.crossover('close', bar.input.lvl)
    const liquid = bar.volume > 10
    if (up && liquid) bar.alert('Close crossed up')
    return { v: bar.close }
  },
})"""
#: no cross at all: the alert fires on every bar at or above the level
LEVEL_ONLY = HAND.replace("prev !== null && prev < i.lvl && bar.close >= i.lvl", "bar.close >= i.lvl")
#: the alert can also fire another way
EITHER = HAND.replace("prev !== null && prev < i.lvl", "bar.volume > 1e9 || prev !== null && prev < i.lvl")


def checked(source, message, rows):
    return dsv.verify_js(source, message, CHART, bars=rows)


@pytest.mark.parametrize("source", [HAND, HELPER])
def test_an_alert_whose_cross_is_already_past_its_trigger_is_said(source):
    v = checked(source, "alert me when the close reaches 100", ABOVE)
    assert v.ran and v.facts.get("alert_met") == {"up": True, "value": 110.0, "level": 100.0}
    line = dsv.line_for(v) or ""
    assert ("UCT's check: this alert will not fire yet, because the number it watches is already at 110, above its "
            "level of 100; it fires only after that number drops below 100 and climbs back to it.") in line
    # the reply's own checks know the sentence as UCT's, by its lead
    from api.services import reply_claims
    assert reply_claims.DOOR_LINE.search(probe.alert_met_said(v.facts["alert_met"]))
    # the run the member's facts are of is the plain one: the recorders' messages never count as an alert
    alert = [e for e in v.facts["events"] if e["key"] == "__alert"]
    assert alert and alert[0]["count"] == 1


@pytest.mark.parametrize("source", [HAND, HELPER])
def test_CONTROL_a_cross_that_can_still_happen_says_nothing(source):
    v = checked(source, "alert me when the close reaches 100", BELOW)
    assert v.ran and "alert_met" not in v.facts and "will not fire yet" not in (dsv.line_for(v) or "")


@pytest.mark.parametrize("source", [LEVEL_ONLY, EITHER])
def test_CONTROL_an_alert_that_is_not_one_cross_says_nothing(source):
    v = checked(source, "alert me when the close reaches 100", ABOVE)
    assert v.ran and "alert_met" not in v.facts


def counted_runs(monkeypatch):
    runs = []
    real = ssl.run
    monkeypatch.setattr(ssl, "run", lambda src, *a, **k: (runs.append(src), real(src, *a, **k))[1])
    return runs


def test_CONTROL_a_turn_that_names_no_alert_runs_no_recorder(monkeypatch):
    runs = counted_runs(monkeypatch)
    v = checked(HAND, "make the line thicker", ABOVE)
    assert v.ran and "alert_met" not in v.facts and runs and not any("__uctP" in s for s in runs)


@pytest.mark.parametrize("source", [HAND, HELPER])
def test_an_alert_turn_costs_no_run_more_than_a_turn_without_one(monkeypatch, source):
    runs = counted_runs(monkeypatch)
    checked(source, "make the line thicker", ABOVE)
    plain = len(runs)
    del runs[:]
    v = checked(source, "alert me when the close reaches 100", ABOVE)
    assert "alert_met" in v.facts and len(runs) == plain
    assert sum("__uctP" in s for s in runs) == 1         # the recorder rode the run the facts are of


# (rig drive P5751, set N N118: the cross was read and 11 against 5 recorded in all three drives; in two the check had
# already used its seconds on the chart's longer history, so the second run was never made and nothing was said)
@pytest.mark.parametrize("source", [HAND, HELPER])
def test_the_sentence_does_not_depend_on_how_long_the_check_has_taken(monkeypatch, source):
    monkeypatch.setattr(probe, "PROBE_MAX_SPENT_S", -1.0)      # the clock has always run out
    v = checked(source, "alert me when the close reaches 100", ABOVE)
    assert v.facts.get("alert_met") == {"up": True, "value": 110.0, "level": 100.0}
    assert "this alert will not fire yet" in dsv.line_for(v)


#: a cross whose newest side is a call: the recorder would make the call a second time on the bar, so it does not ride
CALLS = HAND.replace("bar.close >= i.lvl", "Math.max(bar.close, 0) >= i.lvl")


def test_CONTROL_a_cross_that_reads_through_a_call_keeps_its_own_run_and_its_clock(monkeypatch):
    assert probe.alert_cross(CALLS)["kind"] == "hand" and not probe.rides(probe.alert_cross(CALLS))
    assert probe.rides(probe.alert_cross(HAND)) and probe.rides(probe.alert_cross(HELPER))
    assert probe.carried_plan(CALLS, "alert me when the close reaches 100") is None
    runs = counted_runs(monkeypatch)
    v = checked(CALLS, "alert me when the close reaches 100", ABOVE)
    assert v.facts.get("alert_met") == {"up": True, "value": 110.0, "level": 100.0}
    assert "__uctP" in runs[-1] and not any("__uctP" in s for s in runs[:-1])     # the last run, and only it
    monkeypatch.setattr(probe, "PROBE_MAX_SPENT_S", -1.0)
    assert "alert_met" not in checked(CALLS, "alert me when the close reaches 100", ABOVE).facts


def test_CONTROL_only_an_alert_turn_that_does_not_ask_why_rides():
    assert probe.carried_plan(HAND, "alert me when the close reaches 100") is not None
    for words in ("make the line thicker", "why did the alert not fire?", ""):
        assert probe.carried_plan(HAND, words) is None, words
    assert probe.carried_plan(LEVEL_ONLY, "alert me when the close reaches 100") is None


@pytest.mark.parametrize("source", [HAND, HELPER])
@pytest.mark.parametrize("rows", [ABOVE, BELOW])
def test_the_run_with_the_recorder_is_the_programs_own_run(source, rows):
    plain = ssl.run(source, rows)
    got, carried = probe.run_carrying(source, "alert me when the close reaches 100", lambda src: ssl.run(src, rows))
    assert carried is not None and carried["seen"] is not None
    assert got == plain                                 # every column, the drawings, the header, and the alerts
    assert got["alerts"] and not any(m.startswith(probe.MARK) for said in got["alerts"].values() for m in said)
    # CONTROL: a turn that names no alert is the plain run, nothing carried
    assert probe.run_carrying(source, "make it blue", lambda src: ssl.run(src, rows)) == (plain, None)


def test_a_run_the_recorder_breaks_is_made_again_plain_and_a_program_that_throws_still_throws():
    seen = []

    def run(src):
        seen.append("__uctP" in src)
        if "__uctP" in src:
            raise ssl.ScriptRefused(ssl.GUARD_RUN, "the recorder did not fit")
        return ssl.run(src, ABOVE)
    got, carried = probe.run_carrying(HAND, "alert me when the close reaches 100", run)
    assert seen == [True, False] and carried is None and got == ssl.run(HAND, ABOVE)

    def throws(src):
        raise ssl.ScriptRefused(ssl.GUARD_RUN, "x is not defined")
    with pytest.raises(ssl.ScriptRefused):
        probe.run_carrying(HAND, "alert me when the close reaches 100", throws)


def test_a_side_the_program_guards_does_not_stop_the_run_when_the_recorder_reads_it(monkeypatch):
    # `r` is null on the first bar and the program's own `r !== null &&` guards it; the recorder reads `r.c` unguarded
    guarded = (HAND.replace("const prev = bar.state.prev ?? null",
                            "const prev = bar.state.prev ?? null\n    const r = bar.index > 0 ? { c: bar.close } : null")
               .replace("prev !== null && prev < i.lvl && bar.close >= i.lvl", "r !== null && prev < i.lvl && r.c >= i.lvl"))
    assert probe.alert_cross(guarded)["a"] == "r.c"
    runs = counted_runs(monkeypatch)
    v = checked(guarded, "alert me when the close reaches 100", ABOVE)
    assert v.ran and not v.findings and v.facts.get("alert_met") == {"up": True, "value": 110.0, "level": 100.0}
    assert all("__uctP" in s for s in runs[:1]) and "try { __uctX(" in runs[0]


def test_CONTROL_the_cross_firing_on_the_newest_bar_is_not_called_silent():
    rows = bars([90.0] * 79 + [110.0])
    for source in (HAND, HELPER):
        v = checked(source, "alert me when the close reaches 100", rows)
        assert v.ran and "alert_met" not in v.facts


def test_a_cross_down_is_said_the_other_way_round():
    down = HAND.replace("prev < i.lvl && bar.close >= i.lvl", "prev > i.lvl && bar.close <= i.lvl")
    v = checked(down, "alert when the close drops to 100", bars([110.0] * 20 + [90.0] * 60))
    assert v.facts.get("alert_met") == {"up": False, "value": 90.0, "level": 100.0}
    assert ("already at 90, below its level of 100; it fires only after that number rises above 100 and falls back "
            "to it.") in dsv.line_for(v)


def test_the_switch_turns_it_off(monkeypatch):
    monkeypatch.setenv(probe.PROBE_ENV, "off")
    assert "alert_met" not in checked(HAND, "alert me when the close reaches 100", ABOVE).facts


# ------------------------------------------------------------------------------------- reading the alert's condition

def test_the_alerts_cross_is_read_only_where_it_is_plain():
    assert probe.alert_cross(HAND)["kind"] == "hand" and probe.alert_cross(HAND)["now"] == "bar.close >= i.lvl"
    assert probe.alert_cross(HELPER) == {"kind": "helper"}
    two_alerts = HAND.replace("return { v", "if (bar.close > 500) bar.alert('far')\n    return { v")
    unguarded = HAND.replace("if (hit) bar.alert", "bar.state.n = 1\n    bar.alert")
    after_another_if = HAND.replace("if (hit) bar.alert", "if (hit) bar.state.n = 1\n    bar.alert")
    same_bar = HAND.replace("prev < i.lvl", "bar.low < i.lvl")           # no earlier-bar side: not a cross
    two_helpers = HELPER.replace("const liquid = bar.volume > 10", "const liquid = bar.ta.crossunder('close', 5)")
    for source in (LEVEL_ONLY, EITHER, two_alerts, unguarded, after_another_if, same_bar, two_helpers):
        assert probe.alert_cross(source) is None, source
    alias = HAND.replace("const prev = bar.state.prev ?? null", "const s = bar.state").replace("prev !== null && prev <", "s.n != null && s.n <")
    assert probe.alert_cross(alias)["kind"] == "hand"                    # the earlier side kept in the script's state
    braces = HAND.replace("if (hit) bar.alert('Close reached ' + i.lvl)", "if (hit) {\n      bar.alert('x')\n    }")
    assert probe.alert_cross(braces)["kind"] == "hand"


def test_a_program_the_recorders_break_is_not_probed_and_nothing_is_said():
    # `hit` is assigned in the middle of an expression the line-reader takes for a statement of its own
    odd = HAND.replace("const hit = prev !== null && prev < i.lvl && bar.close >= i.lvl",
                       "let hit = false\n    const z = [1,\n    hit = prev !== null && prev < i.lvl && bar.close >= i.lvl\n    ]")
    v = checked(odd, "alert me when the close reaches 100", ABOVE)
    assert v.ran and "alert_met" not in v.facts and not v.findings


# ---------------------------------------------------------------------------------------------- why did it not fire

WHY = """indicator({
  name: 'Reclaim buy',
  pane: 'price',
  inputs: { len: { type: 'int', default: 10, label: 'Average length' } },
  outputs: { buy: { type: 'marker', label: 'Buy', position: 'below', shape: 'triangleUp' } },
  compute(bar) {
    const ma = bar.ta.sma('close', bar.input.len)
    const above = ma !== null && bar.close > ma
    const prevClose = bar.past('close', 1)
    const reclaim = above && prevClose !== null && prevClose <= 100
    const style = above ? { value: true } : false
    return { buy: reclaim }
  },
})"""


def test_a_why_question_is_handed_what_each_named_condition_did_since_the_newest_signal():
    v = checked(WHY, "why did it not fire in the last month?", ABOVE)
    held = v.facts.get("conditions")
    assert held and held["bars"] == 59 and held["since"] == str(dsv.bar_date(ABOVE[20]["t"]))
    rows = {r["name"]: r for r in held["rows"]}
    assert set(rows) == {"above", "reclaim"}            # `ma` is a number, `style` an object: neither is a yes/no
    assert rows["above"]["true"] == 8 and rows["above"]["of"] == 59       # the flat close: the average catches it up
    assert rows["reclaim"]["true"] == 0 and rows["reclaim"]["last"] == held["since"]
    text = dsv.run_facts_text(v.facts)
    assert "`reclaim` true on none of 59 (last true 3 Feb 2025)" in text and "`above` true on 8 of 59 (last " in text
    assert "on the 59 bars after the newest signal (3 Feb 2025)" in text


def test_CONTROL_a_turn_that_does_not_ask_why_carries_no_conditions():
    for words in ("make the triangle blue", "what does it read right now?", "alert me on a buy"):
        v = checked(WHY, words, ABOVE)
        assert v.ran and "conditions" not in v.facts and "own conditions" not in dsv.run_facts_text(v.facts)


def test_the_why_words():
    for said in ("why did it not fire in the last month?", "Why no signal on Tuesday", "why hasn't it triggered",
                 "how come nothing shows", "why are there so few arrows"):
        assert probe.WHY_NOT.search(said), said
    for said in ("why is the line red?", "make it fire more often", "what is it now"):
        assert not probe.WHY_NOT.search(said), said


def test_the_questions_note_tells_the_writer_to_answer_from_the_numbers():
    assert "why it did not fire" in sjc.RUN_FACTS_NOTE and "most likely" in sjc.RUN_FACTS_NOTE


def test_a_condition_read_more_than_once_a_bar_or_never_is_left_out():
    looped = WHY.replace("const style = above ? { value: true } : false",
                         "for (let k = 0; k < 2; k++) {\n      const again = bar.close > k\n    }")
    v = checked(looped, "why no signal?", ABOVE)
    assert "again" not in {r["name"] for r in v.facts["conditions"]["rows"]}


# ------------------------------------------------------------------------- a cross read once a session (set N N118)

SESSION = """indicator({
  name: 'Count alert',
  pane: 'own',
  inputs: { alertN: { type: 'int', default: 100, label: 'Alert at' } },
  outputs: { v: { type: 'line', label: 'Close' } },
  compute(bar) {
    const i = bar.input
    const nw = bar.session && bar.session.isNew && !bar.isFirst
    let hit = false
    if (nw) {
      const cnt = bar.close
      const prev = bar.state.prevCnt ?? null
      hit = prev !== null && prev < i.alertN && cnt >= i.alertN
      bar.state.prevCnt = cnt
      if (hit) bar.alert('Count reached ' + cnt)
    }
    return { v: bar.close }
  },
})"""


def intraday(day_closes, per_day=78):
    out = []
    start = dt.datetime(2026, 3, 2, 14, 30, tzinfo=dt.timezone.utc)
    for k, c in enumerate(day_closes):
        day = start + dt.timedelta(days=k)
        if day.weekday() > 4:
            continue
        for j in range(per_day):
            out.append({"t": int((day + dt.timedelta(minutes=5 * j)).timestamp()), "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1000})
    return out


def test_a_cross_read_once_a_session_is_judged_by_the_newest_sessions_reading():
    v = dsv.verify_js(SESSION, "alert me when the count reaches 100", {"sym": "SPY", "tf": "5"},
                      bars=intraday([90, 90, 110, 110, 110]))
    assert v.ran and v.facts.get("alert_met") == {"up": True, "value": 110.0, "level": 100.0}
    under = dsv.verify_js(SESSION, "alert me when the count reaches 100", {"sym": "SPY", "tf": "5"},
                          bars=intraday([90, 110, 110, 90, 90]))
    assert under.ran and "alert_met" not in under.facts


def test_a_count_is_said_as_a_count_and_a_price_with_its_cents():
    assert "already at 11, above its level of 5;" in probe.alert_met_said({"up": True, "value": 11.0, "level": 5.0})
    said = probe.alert_met_said({"up": True, "value": 75.3112, "level": 70.0})
    assert "already at 75.31, above its level of 70; it fires only after that number drops below 70 " in said
