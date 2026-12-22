"""(2026-12-11, REPORT-1200 set A aesthetics, the lowest dimension) Clutter, number formats and scale, every lane.

- a MARK on a quarter or more of its bars, in runs, is ADVICE (`check_crowded` via `run_advice`): offered in the reply as
  the member's choice, NEVER repaired (2026-12-11, lane V: a repair rewrote signals on edits); unless the member asked
  for every bar; a common pattern (marks mostly alone) is not clutter;
- a price-pane line that spends most of its bars off the price band is on the wrong scale (`check_scale`, widened from
  "wholly off" to "mostly off": an oscillator moved onto a low-priced stock's pane);
- every lane reads the clutter and number-format rules (`door_build_rules.CLUTTER_RULE`, `NUMBER_FORMAT_RULE`).
"""
from __future__ import annotations

import pytest

from api.services import door_build_rules as rules
from api.services import door_self_verify as v

MARK_META = {"pane": "price", "outputs": {"sig": {"type": "marker", "label": "Above"}}}


def _runs(on, off, times):
    return ([1] * on + [0] * off) * times


def test_THE_FINDING_a_run_marked_bar_by_bar_is_crowded():
    col = _runs(8, 8, 10)                                    # half the bars, in runs of 8
    found = v.check_crowded(MARK_META, {"sig": col}, v.intent_of("mark when the close is above the 50 day"))
    assert [f.code for f in found] == ["marks-crowded"]
    assert "first bar of each run" in found[0].sentence


def test_CONTROL_a_common_pattern_marked_alone_is_not_clutter():
    col = _runs(1, 1, 80)                                     # half the bars, every mark alone (NR4-like)
    assert v.check_crowded(MARK_META, {"sig": col}, v.intent_of("mark NR4 days")) == []


def test_CONTROL_the_member_asked_for_every_bar():
    col = _runs(8, 8, 10)
    assert v.intent_of("mark every bar while the close is above the 50 day").every_bar
    assert v.check_crowded(MARK_META, {"sig": col}, v.intent_of("mark every bar while above")) == []


def test_CONTROL_a_rare_mark_and_an_every_bar_mark_are_other_findings():
    assert v.check_crowded(MARK_META, {"sig": _runs(3, 37, 4)}, v.Intent()) == []          # under a quarter
    assert v.check_crowded(MARK_META, {"sig": [1] * 160}, v.Intent()) == []                 # fires-every-bar's own


def test_THE_ADVICE_carries_the_crowded_check():
    found = v.run_advice(MARK_META, {"sig": _runs(8, 8, 10)}, v.intent_of("mark it"))
    assert [f.code for f in found] == ["marks-crowded"]


# ⭐⭐ (2026-12-11, lane V; attribution of #4870) THE REGRESSION. A crowded mark was a FINDING, so its repair note went back
# to the model and the model rewrote the SIGNAL on edits that never asked for it. Both cases from dev set A, as fixtures:
# multi_timeframe-013 (an edit to "two of three"; 117 fires became 9) and edit_followup-005 ("make the dots larger and
# use squares"; "Squeeze off" went from 217 fires to 4). A crowded mark is ADVICE: no repair, the build is left as it is,
# and the reply offers the first-bar version as the member's choice.
CASES = [
    ("multi_timeframe-013", "Make it true when at least two of the three hold instead of all three",
     {"pane": "price", "outputs": {"mtf": {"type": "marker", "label": "2 of 3 above"}}}, "mtf",
     ([1] * 13 + [0] * 7) * 9, 117),
    ("edit_followup-005", "Make the dots on the zero line larger and use squares instead of circles",
     {"pane": "own", "outputs": {"off": {"type": "marker", "label": "Squeeze off"}}}, "off",
     ([1] * 31 + [0] * 12) * 7, 217),
]


@pytest.mark.parametrize("case,message,meta,key,col,fires", CASES, ids=[c[0] for c in CASES])
def test_THE_REGRESSION_a_crowded_mark_on_an_edit_is_never_repaired(case, message, meta, key, col, fires):
    assert sum(col) == fires
    assert not v.intent_of(message).every_bar                     # the edit never asked for every bar
    advice = v.run_advice(meta, {key: col}, v.intent_of(message))
    assert [f.code for f in advice] == ["marks-crowded"]          # the check still sees it...
    found = v.run_checks(meta, {key: col}, [], v.intent_of(message))
    assert found == []                                            # ...but nothing goes back to be rewritten
    verdict = v.Verdict(ran=True, findings=found, advice=advice,
                        facts={"bars": len(col), "sym": "SPY", "tf": "1d", "events": [], "lines": 0})
    assert verdict.ok                                             # the build stands as built
    line = v.line_for(verdict)
    assert line.startswith("A choice for you") and "first bar of each run" in line   # the reply offers the thinning, never does it
    assert v.public_facts(verdict)["advice"] == ["marks-crowded"]
    assert v.public_facts(verdict)["findings"] == []


def test_CONTROL_a_real_finding_still_outranks_the_advice():
    found = [v.Finding("silent", "x", "`X` never fires")]
    advice = [v.Finding("marks-crowded", "y", "`Y` marks 90 of 160 bars")]
    verdict = v.Verdict(ran=True, findings=found, advice=advice, facts={})
    assert not verdict.ok and "never fires" in v.line_for(verdict) and "A choice" not in v.line_for(verdict)
    assert v.advice_line(v.Verdict(ran=True, facts={})) is None


def test_THE_RULE_an_edit_never_changes_what_a_signal_means():
    r = rules.EDIT_SCOPE_RULE                   # (2026-12-12) the one edit rule holds it
    for phrase in ("NEVER CHANGE WHAT A SIGNAL MEANS", "apply only to a mark the member asks for in this message",
                   "fires on exactly the same bars", "keep it as it is and say in the reply"):
        assert phrase in r
    for lane in ("formula", "js", "script"):
        assert r in rules.text(lane)


BARS = [{"o": 50, "h": 52, "l": 48, "c": 50}] * 60
OSC_META = {"pane": "price", "outputs": {"rsi": {"type": "line", "label": "RSI"}}}


def test_THE_FINDING_an_oscillator_mostly_off_a_low_priced_band_is_off_scale():
    rsi = [30 + (i % 40) for i in range(60)]                  # 30..69 over a 48..52 stock: mostly off the band
    assert [f.code for f in v.check_scale(OSC_META, {"rsi": rsi}, BARS)] == ["off-price-scale"]


def test_CONTROL_a_line_at_price_is_on_scale():
    ma = [49 + (i % 3) for i in range(60)]
    assert v.check_scale(OSC_META, {"rsi": ma}, BARS) == []


def test_THE_RULES_every_lane_reads_clutter_and_number_formats():
    for lane in ("formula", "js", "script"):
        text = rules.text(lane)
        assert rules.CLUTTER_RULE in text and rules.NUMBER_FORMAT_RULE in text


def test_events_are_kept_and_a_position_size_is_exact():
    """(2026-12-20, set N N296, N602, event_memory-D001) the 50 cap is for per-day drawings, never an event's mark; a
    share count to buy is exact, never '2.0K'."""
    assert "never capped at 50" in rules.CLUTTER_RULE and "EVENT" in rules.CLUTTER_RULE
    assert "keep at most the newest 50 labels" not in rules.CLUTTER_RULE
    assert "EXACT whole number" in rules.NUMBER_FORMAT_RULE and "1,250 shares" in rules.NUMBER_FORMAT_RULE
