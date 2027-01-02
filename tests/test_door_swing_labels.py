"""`door_swing_labels`: HH, HL, LH and LL labels held to the prices they stand on, on runs of real programs."""
from __future__ import annotations

import math

import pytest

from api.services import door_self_verify as dsv
from api.services import door_swing_labels as sl
from api.services import script_server_lane as ssl

BARS = [{"t": 1_640_000_000 + i * 86_400, "o": c - 0.2, "h": c + 1, "l": c - 1, "c": c, "v": 1000}
        for i, c in enumerate(100 + 9 * math.sin(i / 4) + 5 * math.sin(i / 19) for i in range(240))]


def program(high="p.price < s.price ? 'HH' : 'LH'", low="p.price < s.price ? 'HL' : 'LL'", at="s.index, s.price", keep=""):
    return """indicator({name: 'Swings', pane: 'price', outputs: {last: {type: 'value'}}, compute(bar) {
      const sw = bar.ta.swings(3, 3, 20), s = sw[0], st = bar.state
      if (!s || st.at === s.index) return {last: null}
      st.at = s.index
      const p = sw.slice(1).find((x) => x.isHigh === s.isHigh)
      if (!p) return {last: null}
      const text = s.isHigh ? (%s) : (%s)
      %s bar.label('s' + s.index, %s, text, {style: s.isHigh ? 'down' : 'up'})
      return {last: s.price}
    }})""" % (high, low, keep, at)


def found(source):
    run = ssl.run(source, BARS)
    return run, sl.findings(run["drawings"], BARS)


def test_right_names_say_nothing():
    run, out = found(program())
    assert len(run["drawings"]["swings"]) > 10                # CONTROL: the labels were read
    assert out == []


def test_lows_named_the_wrong_way_round_are_found():
    _, out = found(program(low="p.price < s.price ? 'LL' : 'HL'"))
    assert [f.code for f in out] == [sl.CODE]
    assert "HL and LL labels say the opposite of what the prices of those lows do" in out[0].sentence
    assert "HH" not in out[0].sentence
    assert "`kind`" in out[0].detail


def test_both_sides_in_words_are_found():
    _, out = found(program(high="p.price < s.price ? 'Lower high' : 'Higher high'", low="p.price < s.price ? 'Lower low' : 'Higher low'"))
    assert "those highs" in out[0].sentence and "those lows" in out[0].sentence


def test_a_program_that_shows_only_some_of_its_swings_says_nothing():
    # only higher lows and lower highs are drawn: two that follow each other on the chart are not neighbours
    _, out = found(program(keep="if (text === 'HH' || text === 'LL') return {last: null};"))
    assert out == []


@pytest.mark.parametrize("rows", [
    [[1, False, True, 10.0], [2, False, True, 9.0], [3, False, True, 8.0]],                     # two wrong: too few
    [[i, False, True, 10.0 + i] for i in range(9)] + [[9 + i, False, True, 9.0 - i] for i in range(3)],   # three of eleven
])
def test_a_few_that_differ_say_nothing(rows):
    assert sl.findings({"swings": rows}, BARS) == []


def test_other_labels_are_not_read():
    assert sl.reads([{"kind": "label", "props": {"text": t, "x": 1, "y": 2}} for t in ("HHV", "Hello", "LLC", "Buy")]) == []
    assert sl.reads([{"kind": "label", "props": {"text": "HL 12.4", "x": 1, "y": 2}}]) == [[1, False, True, 2.0]]


def test_the_switch(monkeypatch):
    monkeypatch.setenv(sl.ENV, "0")
    assert found(program(low="p.price < s.price ? 'LL' : 'HL'"))[1] == []


def test_the_self_check_says_it_and_a_member_can_read_it():
    src = program(low="p.price < s.price ? 'LL' : 'HL'")
    run = ssl.run(src, BARS)
    intent = dsv.intent_of("label the swing highs and lows") if hasattr(dsv, "intent_of") else dsv.Intent()
    out = dsv.js_checks(src, run["meta"], run["columns"], BARS, intent, None, run["drawings"])
    hit = [f for f in out if f.code == sl.CODE]
    assert len(hit) == 1
    assert dsv.member_safe(hit[0].sentence)
    assert "HH and LH" not in dsv.repair_note({"bars": 240, "sym": "AAPL", "tf": "D"}, hit).split("labels say")[0]
