"""(2026-12-11, gallery blind grade b32a7a: market-direction-ftd 30, anchored-vwap-earnings 45) two general classes.

* STAGE-SCOPED COUNTERS: the FTD's distribution days from the earlier decline stayed in its 25-bar window, so every
  follow-through turned red on the next bar and red held through whole uptrends. A rule every lane reads
  (`STAGE_COUNTER_RULE`) and a self-check (`check_states`): for an ask describing states that follow one another, a
  state colour on one value for nearly every coloured bar is a finding, repaired with that rule.
* ANCHORED FROM THE LATEST: "an anchored VWAP from the most recent earnings report" re-anchored at every report and its
  fallback at every new 63-bar volume high. A rule (`ANCHOR_LATEST_RULE`) and a lint (`anchor-moves`).
And the two gallery prompts say exactly what they mean, in trader language."""
import json
from pathlib import Path

from api.services import door_build_rules as rules
from api.services import door_lints
from api.services import door_self_verify as dsv

ROOT = Path(__file__).resolve().parents[1]
LANES = ("formula", "js", "script")
FTD_WORDS = ("Using SPY daily bars, build a market state background. Tint the background green from a follow-through "
             "day onward, and switch it to red when SPY closes below the low that started the rally")
AVWAP_WORDS = ("Draw one anchored VWAP line on the price chart that starts on the bar of the most recent earnings report; "
               "if none, anchor it once at the single largest-volume bar of the last 63 bars")


def test_THE_RULES_reach_every_lane():
    for r, phrases in ((rules.STAGE_COUNTER_RULE, ("RESTARTS WHEN THE STAGE IS ENTERED", "since the follow-through day",
                                                   "almost never leaves, is a bug")),
                       (rules.ANCHOR_LATEST_RULE, ("IS ONE LINE from that one anchor", "never restarts at older events",
                                                   "chosen once", "the reply says when it is used"))):
        assert all(p in r for p in phrases), [p for p in phrases if p not in r]
        assert all(r in rules.text(lane) for lane in LANES)


def _bg(colours):
    meta = {"outputs": {"bg": {"type": "background", "label": "Market state"}}}
    return meta, {"bg": colours}


def test_IT_FINDS_a_state_that_once_entered_almost_never_leaves():
    meta, cols = _bg([None] * 50 + [2.0] * 20 + [1.0] * 715)        # the FTD build: 20 green, 715 red
    found = dsv.check_states(meta, cols, dsv.intent_of(FTD_WORDS))
    assert [f.code for f in found] == ["state-stuck"] and "715 of its 735" in found[0].sentence
    assert "RESTARTS WHEN THE STAGE IS ENTERED" in dsv.repair_note({}, found)


def test_THE_RUN_reads_the_stuck_state_with_every_other_check():
    """(mutant GC-1) the stuck state is a finding of the run itself (`run_checks`), not only of its own function"""
    meta, cols = _bg([None] * 50 + [2.0] * 20 + [1.0] * 715)
    bars = [{"t": 20200101 + i, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1.0} for i in range(785)]
    assert "state-stuck" in [f.code for f in dsv.run_checks(meta, cols, bars, dsv.intent_of(FTD_WORDS))]


def test_CONTROLS_a_balanced_state_a_one_colour_paint_and_an_ask_with_no_states():
    meta, cols = _bg([2.0] * 300 + [1.0] * 400)
    assert dsv.check_states(meta, cols, dsv.intent_of(FTD_WORDS)) == []
    meta, cols = _bg([1.0] * 700)                                     # one colour: a highlight, not a state machine
    assert dsv.check_states(meta, cols, dsv.intent_of(FTD_WORDS)) == []
    meta, cols = _bg([2.0] * 20 + [1.0] * 715)
    assert dsv.check_states(meta, cols, dsv.intent_of("shade the background when RSI is above 70")) == []


def _vwap(anchor):
    return {"ops": [{"op": "create", "outputs": [{"key": "avw", "tree": {
        "type": "call", "name": "vwapAnchor", "args": [{"type": "series", "name": "close"}, anchor,
                                                        {"type": "series", "name": "volume"}]}}]}]}


VOL = {"type": "series", "name": "volume"}
MOVING = {"type": "op", "name": ">=", "args": [VOL, {"type": "call", "name": "highest",
                                                      "args": [VOL, {"type": "num", "value": 63}]}]}
EVERY = {"type": "op", "name": "<", "args": [{"type": "sym", "value": "EV-FRD-D0"},
                                              {"type": "offset", "value": 1, "args": [{"type": "sym", "value": "EV-FRD-D0"}]}]}
LATEST = {"type": "call", "name": "na", "args": [{"type": "offset", "value": 1,
                                                  "args": [{"type": "sym", "value": "EV-FRL-D0"}]}]}


def test_THE_LINT_an_anchor_that_moves_when_the_latest_was_asked():
    for anchor in (MOVING, EVERY):
        assert [x.code for x in door_lints.lints("formula", _vwap(anchor), AVWAP_WORDS)] == ["anchor-moves"]
    js = "const d = bar.data('UCT_EARNINGS_DAYS_SINCE'); if (d < bar.past('d', 1)) s.anchor = bar.index"
    assert [x.code for x in door_lints.lints("js", js, AVWAP_WORDS)] == ["anchor-moves"]


def test_CONTROLS_the_latest_read_each_report_asked_and_a_running_value():
    assert door_lints.lints("formula", _vwap(LATEST), AVWAP_WORDS) == []
    assert door_lints.lints("formula", _vwap(EVERY), "an anchored VWAP that restarts at each earnings report") == []
    assert door_lints.lints("formula", _vwap(EVERY), "plot the lowest low since the last earnings report") == []


def test_THE_GALLERY_PROMPTS_say_what_they_mean():
    entries = {e["id"]: e for e in json.loads((ROOT / "api/data/house_gallery.json").read_text(encoding="utf-8"))["entries"]}
    ftd = entries["market-direction-ftd"]["prompt"]
    # (2026-12-11, coordinator ruling) a three-state market direction traders recognise, plausible for SPY (simulated on
    # SPY 2021-26: 60% green, 9% yellow, 31% red)
    assert "three states" in ftd and "Yellow (under pressure)" in ftd and "show the count" in ftd
    assert "above its 50-day average" in ftd and "up at least 1.25% on higher volume" in ftd
    assert "Back to green only at a new follow-through day" in ftd and len(ftd) <= 600
    avwap = entries["anchored-vwap-earnings"]["prompt"]
    assert "one anchored VWAP line" in avwap and "does not restart at older reports" in avwap
    assert "anchor it once at the single largest-volume bar" in avwap


def test_THE_LINT_a_latch_set_to_1_is_a_latch_and_a_latest_only_read_is_not():
    """(gallery blind grade 3b30ab) the JavaScript `if (d !== null && !s.earn) { s.earn = 1 ... }` is the first-event
    latch (`js_set_once` reads it; `_JS_LATCH` reads `= true`); on the latest-only read (EV-FRL-D0) its first known bar
    IS the latest report, the house anchor"""
    js = "compute(bar){ const s = bar.state; const d = bar.data('EV-FRD-D0'); if (d !== null && !s.earn) { s.earn = 1 } }"
    assert [x.code for x in door_lints.lints("js", js, AVWAP_WORDS)] == ["first-event-latch"]
    assert door_lints.lints("js", js.replace("EV-FRD-D0", "EV-FRL-D0"), AVWAP_WORDS) == []


def test_THE_RULE_a_restart_needs_its_start_condition_again():
    r = rules.STAGE_REENTRY_RULE
    assert "must happen AGAIN after the failure" in r and "never a low or an arming left over" in r


#: (2026-12-11, gallery best-of-5) three of five AVWAP builds decided the fallback before the latest report was known
LATEST_JS = "const d = bar.data('EV-FRL-D0')\n"
EARLY = [LATEST_JS + "if (!s.earn && s.pv === undefined && bar.index >= n - 1) { s.pv = 0 }",
         LATEST_JS + "if (s.anchor == null && bar.index >= bar.count - lb) { s.anchor = bar.index }",
         LATEST_JS + "else if (s.mode === undefined && bar.index === Math.min(bar.input.fb - 1, bar.count - 1)) { }"]


def test_THE_LINT_a_fallback_for_the_latest_only_read_decided_by_a_bar_count():
    for js in EARLY:
        assert "fallback-early" in [x.code for x in door_lints.lints("js", js, AVWAP_WORDS)], js
    tree = {"type": "op", "name": "&&", "args": [{"type": "call", "name": "na", "args": [
        {"type": "sym", "value": "EV-FRL-D0", "args": [{"type": "series", "name": "close"}]}]}, MOVING]}
    assert "fallback-early" in [x.code for x in door_lints.lints("formula", _vwap(tree), AVWAP_WORDS)]
    assert "the LAST bar" in rules.ANCHOR_LATEST_RULE and "never by a bar" in rules.ANCHOR_LATEST_RULE


def test_CONTROLS_a_fallback_decided_on_the_last_bar_and_no_fallback():
    last = LATEST_JS + "if (!s.earn && bar.isLast && bar.index >= 62) { s.fallback = true }"
    assert "fallback-early" not in [x.code for x in door_lints.lints("js", last, AVWAP_WORDS)]
    assert "fallback-early" not in [x.code for x in door_lints.lints("formula", _vwap(LATEST), AVWAP_WORDS)]


def test_THE_RULE_a_running_sum_adds_only_the_bars_it_draws():
    """(gallery bo5b AVWAP grades) a hidden extra bar folded into the sum; missing prices back-filled as 0"""
    r = rules.RUNNING_SUM_RULE
    assert "ADDS ONLY THE BARS IT DRAWS" in r and "never one bar twice" in r and "never add it as 0" in r
    assert all(r in rules.text(lane) for lane in LANES)
