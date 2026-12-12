"""(2026-12-11, lane V, dev set A aesthetics) Two looks the member may change, said as ADVICE and never repaired.

- A price-pane LEVEL (an `hline`, or a flat or stepped line) at price size that sits off the bars in view is a RIGHT value
  out of sight: the price axis fits the candles ("Scale price chart only", ON by the owner's measured TradingView
  setting). It is advice `level-off-view`, naming the member's lever, never `off-price-scale` / `level-off-range`, whose
  repair would move a right number (event_memory-008 IPO-day high 757 over bars 727-740; long_conversation-008 52-week
  high; state_machine-004 pivot). A line of the WRONG SIZE, or a varying line mostly off the band, stays a finding.
- Text labels on one side closer than their widths at the default zoom overlap (`labels-overlap`, breadth-016).
- Both carry `Finding.bars`, the structured input the architecture lane's look round reads; it may act through
  presentation only.
"""
from __future__ import annotations

from api.services import door_self_verify as v

BARS = [{"o": 733, "h": 739 + (i % 3), "l": 727 + (i % 3), "c": 733} for i in range(200)]      # 727..741


def _price(**outs):
    return {"pane": "price", "outputs": outs}


def test_THE_ADVICE_a_level_above_the_bars_in_view():
    meta = _price(orh={"type": "line", "label": "IPO day OR high"})
    found = v.check_level_view(meta, {"orh": [757.51] * 200}, BARS)
    assert [f.code for f in found] == ["level-off-view"]
    assert "sits above the bars in view" in found[0].sentence and "Scale price chart only" in found[0].sentence
    assert found[0].bars == list(range(50, 200))                       # the bars in view where it is off


def test_THE_SPLIT_a_level_at_price_size_is_never_a_repair():
    meta = _price(orh={"type": "line", "label": "IPO day OR high"}, lvl={"type": "hline", "label": "Pivot", "price": 790.0})
    # a level that stepped once (never "flat"), off the price band on every bar: the old rule called it off-price-scale
    cols = {"orh": [760.0] * 100 + [765.5] * 100}
    assert v.check_scale(meta, cols, BARS) == []
    assert v.check_levels(meta, cols, BARS) == []
    assert v.run_checks(meta, cols, BARS, v.Intent()) == []
    advice = v.run_advice(meta, cols, v.Intent(), BARS)
    assert sorted(f.code for f in advice) == ["level-off-view", "level-off-view"]


def test_THE_STEPPED_level_counts_as_a_level():
    stepped = [59.3] * 120 + [66.7] * 80                                  # a 52-week high that stepped once
    assert v._is_level(stepped)
    assert not v._is_level([30 + (i % 40) for i in range(200)])          # an oscillator varies


def test_CONTROL_a_wrong_size_line_stays_a_finding():
    meta = _price(rsi={"type": "line", "label": "RSI"})
    assert [f.code for f in v.check_scale(meta, {"rsi": [55.0] * 200}, BARS)] == ["off-price-scale"]   # flat, but 55
    assert v.check_level_view(meta, {"rsi": [55.0] * 200}, BARS) == []


def test_CONTROL_a_varying_line_off_the_band_stays_a_finding():
    low = [{"o": 50, "h": 52, "l": 48, "c": 50}] * 60
    meta = _price(rsi={"type": "line", "label": "RSI"})
    assert [f.code for f in v.check_scale(meta, {"rsi": [30 + (i % 40) for i in range(60)]}, low)] == ["off-price-scale"]


def test_CONTROL_a_level_in_view_is_quiet():
    meta = _price(m={"type": "line", "label": "Pivot"}, h={"type": "hline", "label": "Mid", "price": 734.0})
    assert v.check_level_view(meta, {"m": [735.0] * 200}, BARS) == []
    assert v.check_level_view({**meta, "pane": "pane"}, {"m": [757.0] * 200}, BARS) == []


def _marks(text, position="aboveBar"):
    return {"pane": "price", "outputs": {"hs": {"type": "marker", "label": "Hindenburg", "text": text,
                                                "position": position}}}


def test_THE_ADVICE_labels_closer_than_their_width_overlap():
    col = [0] * 200
    for i in (150, 152, 154, 190):                                       # "HO" is ~3 bars wide at 6 px a bar
        col[i] = 1
    found = v.check_labels_overlap(_marks("HO"), {"hs": col})
    assert [f.code for f in found] == ["labels-overlap"]
    assert found[0].bars == [150, 152, 154]
    assert v.run_checks(_marks("HO"), {"hs": col}, [], v.Intent()) == []          # never a repair


def test_CONTROL_labels_apart_or_without_text_or_on_two_sides():
    col = [0] * 200
    for i in (150, 160, 170):
        col[i] = 1
    assert v.check_labels_overlap(_marks("HO"), {"hs": col}) == []
    bare = {"pane": "price", "outputs": {"a": {"type": "marker", "label": "A", "text": ""},
                                         "b": {"type": "marker", "label": "B"}}}
    same = [0] * 200
    same[150] = 1
    assert v.check_labels_overlap(bare, {"a": same, "b": list(same)}) == []      # marks with no text are not labels
    meta = {"pane": "price", "outputs": {"a": {"type": "marker", "label": "A", "text": "HO", "position": "aboveBar"},
                                         "b": {"type": "marker", "label": "B", "text": "HO", "position": "belowBar"}}}
    one, two = [0] * 200, [0] * 200
    one[150] = 1
    two[151] = 1
    assert v.check_labels_overlap(meta, {"a": one, "b": two}) == []


def test_THE_FINDING_SHAPE_has_bars_and_defaults_empty():
    assert v.Finding("x", "k", "s").bars == []
