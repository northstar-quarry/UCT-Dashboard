"""(2026-12-11, REPORT-1200 set A aesthetics, the lowest dimension) Clutter, number formats and scale, every lane.

- a MARK on a quarter or more of its bars, in runs, goes back to be one mark per occurrence (`check_crowded`), unless
  the member asked for every bar; a common pattern (marks mostly alone) is not clutter;
- a price-pane line that spends most of its bars off the price band is on the wrong scale (`check_scale`, widened from
  "wholly off" to "mostly off": an oscillator moved onto a low-priced stock's pane);
- every lane reads the clutter and number-format rules (`door_build_rules.CLUTTER_RULE`, `NUMBER_FORMAT_RULE`).
"""
from __future__ import annotations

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


def test_THE_RUN_CHECKS_include_the_crowded_finding():
    found = v.run_checks(MARK_META, {"sig": _runs(8, 8, 10)}, [], v.intent_of("mark it"))
    assert "marks-crowded" in [f.code for f in found]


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
