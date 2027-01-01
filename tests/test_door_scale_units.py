"""(2026-12-11, lane V, dev set A aesthetics) Different units on one scale, and raw digits on an axis.

- two drawn lines in ONE own pane whose names say different units (a bar count beside a percent: event_memory-017) share
  a scale they cannot both be read on, and so do lines ten times apart in size (an oscillator beside its summation
  index: breadth-002): ONE check (`check_one_scale`, code `mixed-scale`), ADVICE only, silent when the member asked for
  the lines in one pane;
- an own-pane line of `RAW_DIGITS_AT` (1e5) or more prints raw digits on its axis (volume-023: 22297738.50): ADVICE,
  never a repair (rescaling the numbers would change what the member reads); the reply names the Format setting.
"""
from __future__ import annotations

import pytest

from api.services import door_self_verify as v


def _pane(**outs):
    return {"pane": "own", "outputs": {k: {"type": t, "label": lab} for k, (t, lab) in outs.items()}}


COUNT = [57 + i for i in range(160)]                              # 57..216 bars since
PCT = [4.2 + (i % 37) for i in range(160)]                        # 4..40 percent: same size class (5x), other unit
OSC = [(-80 + (i * 7) % 150) for i in range(160)]                 # -80..70
SUMM = [(-900 + (i * 13) % 1000) for i in range(160)]            # -900..100: ~13x the oscillator


def test_THE_FINDING_a_count_and_a_percent_on_one_scale():
    meta = _pane(bars=("line", "Bars since 500 (RSI 14 crosses above 30)"), gain=("line", "% gain since"))
    found = v.check_one_scale(meta, {"bars": COUNT, "gain": PCT})
    assert [f.code for f in found] == ["mixed-scale"]
    assert "(a count)" in found[0].sentence and "(a percent)" in found[0].sentence and "pane of its own" in found[0].sentence


def test_THE_ADVICE_sizes_ten_times_apart_names_the_small_line_and_is_never_a_repair():
    meta = _pane(osc=("histogram", "McClellan Oscillator"), summ=("line", "McClellan Summation Index"))
    cols = {"osc": OSC, "summ": SUMM}
    assert v.run_checks(meta, cols, [], v.Intent()) == []
    said = v.run_advice(meta, cols, v.Intent())
    assert [(f.code, f.key) for f in said] == [("mixed-scale", "osc")]
    assert "almost flat" in said[0].sentence and "pane of its own if you ask" in said[0].sentence
    # (multi_part-008: the old repair hid the line, and once its instruction to the model was shown to the member)
    assert not any(w in said[0].sentence for w in ("leave it out", "not_built", "`reply`", "as a number"))
    assert v.run_advice(meta, cols, v.intent_of("the oscillator and the summation index in one pane")) == []


def test_CONTROL_the_spread_is_ten_times_not_less():
    meta = _pane(a=("line", "A"), b=("line", "B"))
    assert v.check_one_scale(meta, {"a": [9.9] * 20, "b": [1.0, 0.9] * 10}) == []
    assert [f.key for f in v.check_one_scale(meta, {"a": [10.0] * 20, "b": [1.0, 0.9] * 10})] == ["b"]


def test_a_line_that_never_moves_is_not_offered_a_pane():
    """(2026-12-30) an RSI heatmap, ten rows drawn at the heights 1 to 10, ended on "RSI 5 row (up to 1) ... looks almost
    flat there; it can have a pane of its own if you ask"."""
    rows = {f"r{k}": ("line", f"RSI {k * 5} row") for k in range(1, 11)}
    assert v.check_one_scale(_pane(**rows), {f"r{k}": [float(k)] * 160 for k in range(1, 11)}) == []
    # a level beside a line that moves: the line that moves is still the one named
    meta = _pane(level=("line", "Level"), a=("line", "A"), b=("line", "B"))
    said = v.check_one_scale(meta, {"level": [0.1] * 20, "a": [50.0, 40.0] * 10, "b": [1.0, 0.9] * 10})
    assert [f.key for f in said] == ["b"]


def test_NO_LANE_SENDS_A_BUILD_BACK_for_the_scale_its_lines_share():
    """The formula lane's gate and the JavaScript lane's `[js:scale]` own-pane hint are gone: one check, advice."""
    from api.services import definition_conversation as dc
    from api.services import script_js_conversation as sjs
    from api.services import script_server_lane as ssl
    assert "envelope:mixed-scale" not in dc.GUARD_REFUSALS
    if not ssl.available():
        pytest.skip("no quickjs here")
    program = """indicator({ name: 'PF and trades', pane: 'own', inputs: {},
      outputs: { pf: { type: 'line' }, trades: { type: 'line' } },
      compute(bar) { return { pf: 1 + (bar.index % 5) * 0.1, trades: bar.index } } })"""
    assert sjs.program_check(program) == (None, None)


def test_CONTROL_same_unit_and_size_share_a_scale():
    meta = _pane(vpr=("histogram", "Volume per point of range"), avg=("line", "20-bar average"))
    big = [3.5e6 + i * 1.2e5 for i in range(160)]
    avg = [6.1e6 + i * 2e4 for i in range(160)]
    assert v.check_one_scale(meta, {"vpr": big, "avg": avg}) == []


def test_CONTROL_a_name_with_no_unit_is_never_mixed():
    meta = _pane(a=("line", "RSI 14"), b=("line", "% gain since"))
    assert v.check_one_scale(meta, {"a": COUNT, "b": PCT}) == []


def test_CONTROL_the_price_pane_and_hidden_lines_are_not_this_checks():
    meta = _pane(bars=("line", "Bars since"), gain=("line", "% gain"))
    assert v.check_one_scale({**meta, "pane": "price"}, {"bars": COUNT, "gain": PCT}) == []
    meta["outputs"]["gain"]["hidden"] = True
    assert v.check_one_scale(meta, {"bars": COUNT, "gain": PCT}) == []


def test_THE_UNITS_by_name():
    assert [v.unit_of(x) for x in ("% gain since", "Put/call ratio", "Dark-pool block prints", "Dollar volume",
                                   "Volume per point of range", "RSI 14")] == \
        ["percent", "ratio", "count", "money", "volume", None]


def test_THE_ADVICE_different_units_are_remarked_on_and_never_repaired():
    meta = _pane(bars=("line", "Bars since"), gain=("line", "% gain since"))
    cols = {"bars": COUNT, "gain": PCT}
    assert "mixed-scale" not in [f.code for f in v.run_checks(meta, cols, [], v.Intent())]
    assert [f.code for f in v.run_advice(meta, cols, v.Intent())] == ["mixed-scale"]


@pytest.mark.parametrize("words", ["bars since the cross and % gain since, all in one pane", "put both on the same panel",
                                   "plot them together", "overlay the % gain on the bar count",
                                   "show both in a single lower pane"])
def test_THE_ASK_for_one_pane_is_the_members_choice_and_nothing_is_said(words):
    meta = _pane(bars=("line", "Bars since"), gain=("line", "% gain since"))
    assert v.run_advice(meta, {"bars": COUNT, "gain": PCT}, v.intent_of(words)) == []


@pytest.mark.parametrize("words", ["bars since the cross and the % gain since", "show the percent gain and the bar count"])
def test_CONTROL_an_ask_that_names_no_shared_pane_still_gets_the_advice(words):
    meta = _pane(bars=("line", "Bars since"), gain=("line", "% gain since"))
    assert [f.code for f in v.run_advice(meta, {"bars": COUNT, "gain": PCT}, v.intent_of(words))] == ["mixed-scale"]


def test_THE_ADVICE_raw_digits_are_offered_a_format_never_repaired():
    meta = _pane(vpr=("histogram", "Volume per point of range"))
    col = [3.5e6 + i * 1.2e5 for i in range(160)]
    assert v.check_one_scale(meta, {"vpr": col}) == [] and v.run_checks(meta, {"vpr": col}, [], v.Intent()) == []
    advice = v.run_advice(meta, {"vpr": col}, v.Intent())
    assert [f.code for f in advice] == ["raw-digits"] and "K / M / B" in advice[0].sentence


def test_CONTROL_a_small_line_has_no_raw_digits():
    meta = _pane(rsi=("line", "RSI"))
    assert v.check_raw_digits(meta, {"rsi": [30 + i % 40 for i in range(160)]}) == []
    assert v.check_raw_digits(meta, {"rsi": [99_999.0] * 20}) == []
