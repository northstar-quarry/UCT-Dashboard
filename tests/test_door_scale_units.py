"""(2026-12-11, lane V, dev set A aesthetics) Different units on one scale, and raw digits on an axis.

- two drawn lines in ONE own pane whose names say different units (a bar count beside a percent: event_memory-017), or
  whose typical sizes differ by `SCALE_SPREAD` (10x) or more (an oscillator beside its summation index: breadth-002),
  share a scale they cannot both be read on: a FINDING (`scale-mixed`), repaired by giving the odd one its own pane;
- an own-pane line of `RAW_DIGITS_AT` (1e5) or more prints raw digits on its axis (volume-023: 22297738.50): ADVICE,
  never a repair (rescaling the numbers would change what the member reads); the reply names the Format setting.
"""
from __future__ import annotations

from api.services import door_self_verify as v


def _pane(**outs):
    return {"pane": "own", "outputs": {k: {"type": t, "label": lab} for k, (t, lab) in outs.items()}}


COUNT = [57 + i for i in range(160)]                              # 57..216 bars since
PCT = [4.2 + (i % 37) for i in range(160)]                        # 4..40 percent: same size class (5x), other unit
OSC = [(-80 + (i * 7) % 150) for i in range(160)]                 # -80..70
SUMM = [(-900 + (i * 13) % 1000) for i in range(160)]            # -900..100: ~13x the oscillator


def test_THE_FINDING_a_count_and_a_percent_on_one_scale():
    meta = _pane(bars=("line", "Bars since 500 (RSI 14 crosses above 30)"), gain=("line", "% gain since"))
    found = v.check_units(meta, {"bars": COUNT, "gain": PCT})
    assert [f.code for f in found] == ["scale-mixed"]
    assert "a count and the other a percent" in found[0].sentence and "its own pane" in found[0].sentence


def test_THE_FINDING_sizes_ten_times_apart_on_one_scale():
    meta = _pane(osc=("histogram", "McClellan Oscillator"), summ=("line", "McClellan Summation Index"))
    assert [f.code for f in v.check_units(meta, {"osc": OSC, "summ": SUMM})] == ["scale-mixed"]


def test_CONTROL_same_unit_and_size_share_a_scale():
    meta = _pane(vpr=("histogram", "Volume per point of range"), avg=("line", "20-bar average"))
    big = [3.5e6 + i * 1.2e5 for i in range(160)]
    avg = [6.1e6 + i * 2e4 for i in range(160)]
    assert v.check_units(meta, {"vpr": big, "avg": avg}) == []


def test_CONTROL_the_spread_is_ten_times_not_less():
    meta = _pane(a=("line", "A"), b=("line", "B"))
    assert v.check_units(meta, {"a": [9.0] * 20, "b": [1.0] * 20}) == []           # 9x: shares
    assert [f.code for f in v.check_units(meta, {"a": [10.0] * 20, "b": [1.0] * 20})] == ["scale-mixed"]


def test_CONTROL_the_price_pane_and_hidden_lines_are_not_this_checks():
    meta = _pane(bars=("line", "Bars since"), gain=("line", "% gain"))
    assert v.check_units({**meta, "pane": "price"}, {"bars": COUNT, "gain": PCT}) == []
    meta["outputs"]["gain"]["hidden"] = True
    assert v.check_units(meta, {"bars": COUNT, "gain": PCT}) == []


def test_THE_UNITS_by_name():
    assert [v.unit_of(x) for x in ("% gain since", "Put/call ratio", "Dark-pool block prints", "Dollar volume",
                                   "Volume per point of range", "RSI 14")] == \
        ["percent", "ratio", "count", "money", "volume", None]


def test_THE_RUN_CHECKS_include_the_units_finding():
    meta = _pane(bars=("line", "Bars since"), gain=("line", "% gain since"))
    assert "scale-mixed" in [f.code for f in v.run_checks(meta, {"bars": COUNT, "gain": PCT}, [], v.Intent())]


def test_THE_ADVICE_raw_digits_are_offered_a_format_never_repaired():
    meta = _pane(vpr=("histogram", "Volume per point of range"))
    col = [3.5e6 + i * 1.2e5 for i in range(160)]
    assert v.check_units(meta, {"vpr": col}) == [] and v.run_checks(meta, {"vpr": col}, [], v.Intent()) == []
    advice = v.run_advice(meta, {"vpr": col}, v.Intent())
    assert [f.code for f in advice] == ["raw-digits"] and "K / M / B" in advice[0].sentence


def test_CONTROL_a_small_line_has_no_raw_digits():
    meta = _pane(rsi=("line", "RSI"))
    assert v.check_raw_digits(meta, {"rsi": [30 + i % 40 for i in range(160)]}) == []
    assert v.check_raw_digits(meta, {"rsi": [99_999.0] * 20}) == []
