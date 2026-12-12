"""⭐⭐ (2026-12-12, fix lane G) THE SELF-CHECK NEVER WARNS OF A FAULT THE BUILD DOES NOT HAVE.

Canary arm A2m (the shipping model): 5 of its 20 failing runs failed on UCT's own line under a working build. Three said
settings the program reads "change nothing on the chart" (the alias was the SECOND name in a `const`); two said a stop
line drawn only while a trade is open "is not working". Synthetic programs and columns."""
import pytest

from api.services import door_lints
from api.services import door_self_verify as dsv


def js(body, inputs="len: { type: 'int', default: 21 }, low: { type: 'float', default: 2 }"):
    return "indicator({ name: 'x', inputs: {\n" + inputs.replace("}, ", "},\n") + "\n}, outputs: {}, compute(bar) { " + body + " } })"


@pytest.mark.parametrize("body", [
    "const s = bar.state, i = bar.input, c = bar.close; return bar.ta.atr(i.len) * i.low",
    "const i = bar.input; return i.len + i.low",
    "let i; i = bar.input; return i.len + i['low']",
    "return bar.input.len + bar.input['low']",
    "const k = 'len'; const i = bar.input; return i[k]",                       # a computed key: cannot tell
    "return helper(bar.input)", "const i = bar.input; return helper(c, i)", "const o = { ...bar.input }; return o.len",
])
def test_A_SETTING_THE_PROGRAM_READS_is_never_called_inert(body):
    assert door_lints.inert_settings("js", js(body)) == []


def test_CONTROL_a_setting_never_read_still_is():
    assert door_lints.inert_settings("js", js("const s = bar.state, i = bar.input; return i.len * bar.low")) == ["low"]
    assert door_lints.inert_settings("js", js("return bar.close")) == ["len", "low"]


# ── a line drawn only from the build's own signals ──

NO = dsv.Intent()
META = {"outputs": {"low": {"type": "line", "label": "Gap day low"}, "buy": {"type": "marker", "label": "Buy"}}}


def _cols(runs, buys, n=400):
    low, buy = [None] * n, [None] * n
    for a, b in runs:
        low[a:b] = [100.0 + a] * (b - a)
    for i in buys:
        buy[i] = 1.0
    return {"low": low, "buy": buy}


def test_A_LINE_HELD_FROM_A_SIGNAL_is_working_however_few_trades():
    assert dsv.check_plots(META, _cols([(50, 56), (200, 203)], [50, 199]), NO) == []
    assert dsv.check_plots(META, _cols([(50, 51)], [50]), NO) == []


def test_CONTROLS_a_line_with_missing_data_is_still_found():
    codes = lambda c: [f.code for f in dsv.check_plots(META, c, NO)]                                        # noqa: E731
    assert codes(_cols([(50, 56), (200, 203)], [50])) == ["plots-sparse"]          # one run starts at no signal
    assert codes(_cols([(50, 51), (90, 91), (300, 301)], [])) == ["plots-sparse"]  # no signal at all


def test_A_CONFIRMED_SILENCE_is_said_in_the_longer_runs_numbers():
    short = [dsv.Finding("plots-sparse", "a", "1 of 260 bars"), dsv.Finding("look-ahead", "b", "x")]
    long = [dsv.Finding("plots-sparse", "a", "9 of 1499 bars")]
    assert [f.sentence for f in dsv.confirmed(short, long)] == ["9 of 1499 bars", "x"]
    assert [f.code for f in dsv.confirmed(short, [])] == ["look-ahead"] == [f.code for f in dsv.confirmed(short, None)]
