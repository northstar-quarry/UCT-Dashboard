"""⭐⭐ (2026-12-12, fix lane G) THE SELF-CHECK NEVER WARNS OF A FAULT THE BUILD DOES NOT HAVE.

Canary arm A2m (the shipping model): 5 of its 20 failing runs failed on UCT's own line under a working build. Three said
settings the program reads "change nothing on the chart" (the alias was the SECOND name in a `const`); two said a stop
line drawn only while a trade is open "is not working". #4971 excused such a line through the build's signal outputs; a
strategy has none (its entries are orders), so the batch arm still said it. Synthetic programs and columns."""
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


# ── only a data series can be short of data ──

CLOSE = {"type": "series", "name": "close"}
UDR = {"type": "sym", "value": "VOL:UDR", "args": [CLOSE]}


def _call(name, *args, kind="call"):
    return {"type": kind, "name": name, "args": list(args)}


def _patch(tree, op="create"):
    out = {"key": "a", "label": "A", "tree": tree}
    return {"ops": [{"op": "create", "outputs": [out]}] if op == "create" else [{"op": op, **out}]}


@pytest.mark.parametrize("tree", [UDR, _call("sma", UDR, {"type": "num", "value": 10}), _call("/", UDR, CLOSE, kind="op")])
@pytest.mark.parametrize("op", ["create", "add_output"])
def test_A_SERIES_READ_AS_IT_COMES_can_be_short_of_data(tree, op):
    assert dsv.plain_read("formula", _patch(tree, op), "a")


def test_A_LINES_OWN_RULE_explains_its_gaps():
    held = _call("?:", _call(">", UDR, CLOSE, kind="op"), CLOSE, _call("na"), kind="op")
    assert not dsv.plain_read("formula", _patch(held), "a")                       # a read, drawn while a condition holds
    assert not dsv.plain_read("formula", _patch(_call("valuewhen", UDR, CLOSE)), "a")
    assert not dsv.plain_read("formula", _patch(_call("sma", CLOSE)), "a")         # the chart's own bars
    assert not dsv.plain_read("formula", _patch(UDR), "other") and not dsv.plain_read("formula", None, "a")
    assert not dsv.plain_read("pine", "plot(request.security('X', 'D', close))", "a")


SPARSE = dsv.Finding("plots-sparse", "a", "`A` has a value on only 5 of 1499 bars")


def test_THE_VERDICT_keeps_the_finding_for_a_data_series_only():
    flat = dsv.Finding("plots-flat", "b", "flat")
    strategy = """//@version=5\nstrategy("Gap", overlay=true)\nplot(strategy.position_size > 0 ? low : na, "Gap day low")\n"""
    for lane, built, left in (("pine", strategy, ["plots-flat"]), ("js", js("return bar.input.len + bar.input.low"), ["plots-flat"]),
                              ("formula", _patch(CLOSE), ["plots-flat"]), ("formula", _patch(UDR), ["plots-sparse", "plots-flat"])):
        v = dsv.with_lints(dsv.Verdict(ran=True, findings=[SPARSE, flat]), lane, built, "a gap strategy")
        assert [f.code for f in v.findings] == left, (lane, v.findings)


def test_A_CONFIRMED_SILENCE_is_said_in_the_longer_runs_numbers():
    short = [dsv.Finding("plots-sparse", "a", "1 of 260 bars"), dsv.Finding("look-ahead", "b", "x")]
    long = [dsv.Finding("plots-sparse", "a", "9 of 1499 bars")]
    assert [f.sentence for f in dsv.confirmed(short, long)] == ["9 of 1499 bars", "x"]
    assert [f.code for f in dsv.confirmed(short, [])] == ["look-ahead"] == [f.code for f in dsv.confirmed(short, None)]
