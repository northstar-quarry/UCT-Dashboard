"""(2026-12-12, canary A2m volatility_regime-004) "its settings `len`, `low`, `mid` change nothing on the chart" was said of
settings that work: the check read the source for `<owner>.len` and did not know the owner `i` of
`const st = bar.state, i = bar.input`. It now speaks only when moving the setting moved nothing."""
import math

import pytest

from api.services import door_lints, door_self_verify as dsv

CHART = {"sym": "AAPL", "tf": "D"}
BARS = [{"o": 100 + 8 * math.sin(i / 5), "h": 102 + 8 * math.sin(i / 5), "l": 98 + 8 * math.sin(i / 5),
         "c": 100 + 8 * math.sin(i / 5 + 0.2), "v": 1000 + i, "t": 1_700_000_000 + i * 86400} for i in range(80)]


def _js(read, inputs="len: { type: 'int', default: 5, min: 1, max: 50 },\n  mult: { type: 'float', default: 2 },",
        out="x: bar.ta.sma('close', len) * mult"):
    return ("indicator({ name: 'T', pane: 'own', inputs: {\n  " + inputs + "\n},\n outputs: { x: { type: 'line' } },\n"
            " compute(bar) {\n  " + read + "\n  return { " + out + " }\n } })")


#: every way a script in the canary's arms reached its inputs, and the one the old list missed first
READS = {
    "second declarator": ("const st = bar.state, i = bar.input", "x: bar.ta.sma('close', i.len) * i.mult"),
    "alias": ("const i = bar.input", "x: bar.ta.sma('close', i.len) * i.mult"),
    "alias of the bar": ("const b = bar, i = b.input", "x: b.ta.sma('close', i.len) * i.mult"),
    "destructured": ("const { len, mult } = bar.input", "x: bar.ta.sma('close', len) * mult"),
    "renamed": ("const { len: n, mult: m } = bar.input", "x: bar.ta.sma('close', n) * m"),
    "bracketed": ("const i = bar.input", "x: bar.ta.sma('close', i['len']) * i[\"mult\"]"),
    "optional": ("const i = bar.input", "x: bar.ta.sma('close', i?.len) * i?.mult"),
}


@pytest.mark.parametrize("how", list(READS))
def test_a_setting_the_script_reads_is_never_said_to_do_nothing(how):
    read, out = READS[how]
    src = _js(read, out=out)
    v = dsv.verify_js(src, "a smoothed close", CHART, bars=BARS)
    assert "inert-setting" not in [f.code for f in v.findings], how


def test_a_comment_marker_inside_a_string_hides_no_read():
    pine = "//@version=5\nindicator('p')\nlen = input.int(20)\nplot(close, title='https://x.y'), plot(ta.sma(close, len))\n"
    assert door_lints.inert_settings("pine", pine) == []
    assert door_lints.inert_settings("pine", pine.replace("ta.sma(close, len)", "close")) == ["len"]      # CONTROL
    assert door_lints.inert_settings("pine", pine.replace("ta.sma(close, len)", "close /* len */")) == ["len"]


def test_a_read_before_a_colon_is_a_read_and_an_output_of_the_same_name_is_not():
    cond = _js("const i = bar.input", out="x: bar.close > 1 ? i.len : i.mult")
    assert door_lints.inert_settings("js", cond) == []
    same = _js("const i = bar.input", out="x: i.len, mult: 1")
    assert door_lints.inert_settings("js", same) == ["mult"]


needs_engine = pytest.mark.skipif(not __import__("api.services.script_server_lane", fromlist=["x"]).available(), reason="no quickjs here")


@needs_engine
def test_THE_PROOF_a_setting_that_moves_nothing_is_said():
    src = _js("const { len } = bar.input", out="x: bar.ta.sma('close', len)")
    assert dsv.js_unread(src, CHART, ["mult"], BARS) == ["mult"]
    v = dsv.verify_js(src, "a smoothed close", CHART, bars=BARS)
    assert [f.code for f in v.findings] == ["inert-setting"] and "`mult`" in v.findings[0].sentence


@needs_engine
def test_THE_PROOF_a_misread_name_is_stopped_by_the_run():
    """even if the source reading names a working setting, the changed run answers differently and nothing is said"""
    src = _js("const i = bar.input", out="x: bar.ta.sma('close', i.len) * i.mult")
    assert dsv.js_unread(src, CHART, ["len", "mult"], BARS) == []


@needs_engine
def test_THE_PROOF_a_setting_only_a_drawing_reads_is_read():
    src = _js("const { len, mult } = bar.input\n  if (bar.isLast) bar.label('a', bar.index, bar.close, 'x' + mult)",
              out="x: bar.ta.sma('close', len)")
    assert dsv.js_unread(src, CHART, ["mult"], BARS) == []


def test_nothing_is_said_when_it_cannot_be_run(monkeypatch):
    from api.services import script_server_lane as ssl
    monkeypatch.setattr(ssl, "available", lambda: False)
    assert dsv.js_unread(_js("", out="x: bar.close"), CHART, ["len"], BARS) == []


def test_the_values_tried_stay_in_range_and_never_repeat_the_default():
    assert dsv._moved_values({"type": "int", "default": 5, "min": 4, "max": 6}) == [6, 4]
    assert dsv._moved_values({"type": "bool", "default": True}) == [False]
    assert dsv._moved_values({"type": "string", "default": "a", "options": ["a", "b"]}) == ["b"]
    assert dsv._moved_values({"type": "int", "default": 5, "min": 5, "max": 5}) == []
