"""A read a JavaScript program makes and forgot to list is listed by code, never refused (`with_listed_reads`)."""
import pytest

from api.services import script_js_conversation as sjs
from tests.test_door_append_only import door  # noqa: F401 -- fixture by name
from tests.test_js_blank_on_probe import turn  # noqa: F401 -- fixture by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name

BODY = "outputs: { x: { type: 'line' } },\n  compute(bar) { return { x: %s } } })"


def _src(head, read):
    return "indicator({ name: 'r', " + head + BODY % read


@pytest.mark.parametrize("head,read,data,symbols", [
    ("", "bar.data('EV-FRD-D0')", ["EV-FRD-D0"], []),
    ("data: [], ", "bar.data('EV-FRD-D0')", ["EV-FRD-D0"], []),
    ("data: ['EV-FRG-D0',], ", "bar.data('EV-FRD-D0') + bar.data('EV-FRG-D0')", ["EV-FRG-D0", "EV-FRD-D0"], []),
    ("", "bar.symbol('SPY', 'close')", [], ["SPY"]),
    ("symbols: ['QQQ'], ", "bar.symbol('SPY', 'close') / bar.symbol('QQQ', 'close')", [], ["QQQ", "SPY"]),
    ("", "bar.symbol('SPY', 'close') + bar.data('EV-FRD-D0')", ["EV-FRD-D0"], ["SPY"]),
    ("", "bar.symbol('SPY', 'close', 'W') + bar.tf('W', 'close')", [], ["SPY"]),
])
def test_A_FORGOTTEN_READ_is_listed_and_the_program_passes(head, read, data, symbols):
    source = _src(head, read)
    assert sjs.shape_problem(source) is not None                                   # CONTROL: refused before
    out = sjs.with_listed_reads(source)
    assert (sjs.declared_data(out), sjs.declared_symbols(out)) == (data, symbols)
    assert sjs.shape_problem(out) is None
    assert sjs.with_listed_reads(out) == out
    assert BODY % read in out                                                      # the program itself, untouched


@pytest.mark.parametrize("source", [
    _src("data: ['EV-FRD-D0'], ", "bar.data('EV-FRD-D0')"),                         # listed already
    _src("", "bar.close /* bar.data('EV-FRD-D0') */"),                              # a comment reads nothing
    _src("", "\"bar.data('EV-FRD-D0')\".length"),                                   # nor does a text
    "", None, "const x = 1",
])
def test_NOTHING_ELSE_is_changed(source):
    assert sjs.with_listed_reads(source) == source


def test_AN_UNKNOWN_READ_keeps_its_named_refusal():
    source = _src("", "bar.data('NOT-A-READ')")
    assert sjs.with_listed_reads(source) == source
    assert "without listing it" in sjs.shape_problem(source)


def test_THE_TURN_ships_the_listed_program_in_one_call(turn):  # noqa: F811
    source = _src("", "bar.data('EV-FRD-D0')")
    client, r, trace = turn(source, None)
    assert r["ok"] is True and len(client.calls) == 1 and trace["listed_reads"] is True
    assert r["script"]["source"] == sjs.with_listed_reads(source) and r["script"]["data"] == ["EV-FRD-D0"]


@pytest.mark.parametrize("head,read,want", [
    ("", "bar.ta.periodReturn('M', 1)", ["D"]),
    ("timeframes: ['W'], ", "bar.ta.periodReturn(bar.input.by, 0) + bar.tf('W', 'close')", ["W", "D"]),
    ("timeframes: ['D'], ", "bar.ta.periodReturn('Y', 2)", ["D"]),
    ("", "bar.ta.periodReturn('M')", []),                                           # no count: it reads the chart's own bars
    ("", "\"periodReturn('M', 1)\".length", []),                                    # a text reads nothing
])
def test_A_PERIODS_RETURN_COUNTED_BACK_lists_the_days_it_reads(head, read, want):
    """(2026-12-22, set x X051) its closes are the days inside each bar on a weekly chart, so 'D' is declared on every chart."""
    assert sjs.declared_timeframes(sjs.with_listed_reads(_src(head, read))) == want


def test_THE_DAYS_INSIDE_A_WEEK_are_not_a_lower_timeframe_sent_back():
    weekly = {"tf": "W"}
    for read in ("bar.ta.periodReturn('M', 1)", "bar.ta.seasonality('month').rows[0].avgPct", "bar.intrabars('D', 'close').length"):
        assert sjs.timeframe_problem(_src("timeframes: ['D'], ", read), weekly) is None, read
    assert "below this chart's own timeframe" in sjs.timeframe_problem(_src("timeframes: ['D'], ", "bar.tf('D', 'close')"), weekly)
