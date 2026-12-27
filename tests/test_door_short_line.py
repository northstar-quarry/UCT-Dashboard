"""(2026-12-24) `door_short_line`: a build whose only lines are one-bar flat stubs at the right edge gets ONE repair (or,
with no call left, one plain line), never both; per-event stubs, long or carried-on lines and a tick the member asked
for are left alone.

Every program and bar series here is this file's own (small, synthetic)."""
from __future__ import annotations

import datetime as dt

import pytest

from api.services import definition_conversation as dconv
from api.services import door_in_view as div
from api.services import door_short_line as S
from api.services import door_self_verify as dsv
from api.services import reply_claims
from api.services import script_server_lane as ssl
from tests.test_door_events_parts import model  # noqa: F401 -- fixture by name
from tests.test_member_words_are_plain import not_plain

REAL_VERIFY = dsv.verify_js
DAY = 86400
T0 = int(dt.datetime(2021, 1, 4, tzinfo=dt.timezone.utc).timestamp())
CHART = {"sym": "AAPL", "tf": "D"}
N = 400
sandbox = pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")
#: a slow rise with a small daily range: every line below is at the prices on screen (the latest close: `LOW`)
ROWS = [{"t": T0 + i * DAY, "o": 100 + i * 0.05, "h": 101 + i * 0.05, "l": 99 + i * 0.05, "c": 100.2 + i * 0.05,
         "v": 1000 + i} for i in range(N)]
LOW = ROWS[-1]["c"]


def _program(body):
    return ("indicator({ name: 'Stop', pane: 'price', inputs: {}, outputs: { v: { type: 'value', label: 'Close' } }, "
            "compute(bar) { " + body + " return { v: bar.close } } })")


#: the stop as a dash from the bar before to the newest bar, moved every bar (one id: made once)
STUB = _program("bar.line('stop', Math.max(0, bar.index - 1), bar.close, bar.index, bar.close, {});")
#: the same dash drawn on the newest bar only
STUB_LAST = _program("if (bar.isLast) bar.line('stop', bar.index, bar.close, bar.index, bar.close, {});")
#: the repair: the same price from 20 bars back to the newest bar
LONG = _program("if (bar.isLast) bar.line('stop', bar.index - 20, bar.close, bar.index, bar.close, {});")
#: one bar long, carried on to the right: seen across the chart
EXTENDED = _program("if (bar.isLast) bar.line('stop', bar.index - 1, bar.close, bar.index, bar.close, { extend: 'right' });")
#: a stub at each 40th bar's high, every one kept: the member's per-event rule
PER_EVENT = _program("if (bar.index > 0 && bar.index % 40 === 0) bar.line('s' + bar.index, bar.index - 1, bar.high, bar.index, bar.high, {});")
#: the same, keeping only the newest two: fewer stand than it made
PER_EVENT_TWO = _program(
    "if (bar.index > 0 && bar.index % 40 === 0) { bar.line('s' + bar.index, bar.index - 1, bar.high, bar.index, bar.high, {}); "
    "if (bar.index >= 80) bar.remove('s' + (bar.index - 80)); }")
#: four dashes on the newest bar
FOUR = _program("if (bar.isLast) { for (const k of [0, 1, 2, 3]) "
                "bar.line('l' + k, bar.index - 1, bar.close - k, bar.index, bar.close - k, {}); }")
#: three dashes on the newest bar: still found
THREE = FOUR.replace("[0, 1, 2, 3]", "[0, 1, 2]")
#: a one-bar line that slopes: not a level
SLOPED = _program("if (bar.isLast) bar.line('stop', bar.index - 1, bar.close, bar.index, bar.high, {});")
#: a dash beside a long line
MIXED = _program("if (bar.isLast) { bar.line('a', bar.index - 1, bar.close, bar.index, bar.close, {}); "
                 "bar.line('b', bar.index - 30, bar.high, bar.index, bar.high, {}); }")
ASK = "Draw my stop as a line at the latest close"


@pytest.fixture
def bars(monkeypatch):
    monkeypatch.delenv(div.ENV, raising=False)
    monkeypatch.delenv(S.ENV, raising=False)
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: ROWS)
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: ROWS[-cap:])
    return ROWS


def _checked(source, ask=ASK):
    return REAL_VERIFY(source, ask, CHART, bars=list(ROWS))


def _found(source, ask=ASK, earlier=()):
    return S.finding(_checked(source, ask).facts, ask, earlier)


# ------------------------------------------------------------------------------------------------- the finding
@sandbox
@pytest.mark.parametrize("source", [STUB, STUB_LAST])
def test_a_build_whose_only_line_is_a_one_bar_dash_is_found(bars, source):
    fact = _checked(source).facts[S.FACT]
    assert fact == {"made": 1, "levels": [round(LOW, 6)]}
    assert _found(source) == {"code": S.CODE, "levels": [round(LOW, 6)]}


@sandbox
def test_three_dashes_are_found_and_named_by_their_prices(bars):
    found = _found(THREE)
    assert found and found["levels"] == sorted(round(LOW - k, 6) for k in range(3))


@sandbox
@pytest.mark.parametrize("source, why", [
    (LONG, "a 20-bar line"),
    (EXTENDED, "a one-bar line carried on to the right"),
    (PER_EVENT, "a stub for every event, all kept"),
    (PER_EVENT_TWO, "a stub for every event, fewer standing than made"),
    (FOUR, "four dashes"),
    (SLOPED, "a one-bar line that slopes"),
    (MIXED, "a dash beside a long line"),
])
def test_CONTROL_no_finding(bars, source, why):
    assert S.FACT not in _checked(source).facts, why
    assert _found(source) is None, why


@pytest.mark.parametrize("words", ["Draw a tick at the latest close", "mark the stop with a small dash",
                                   "a short line at the entry", "put a stub at each pivot", "tick marks at the close"])
def test_a_member_who_asked_for_a_short_mark_is_read_so(words):
    assert S.asked_short(words)


@pytest.mark.parametrize("words", [ASK, "a dashed stop line on the chart", "Mark four setup bars", "the ticker's high",
                                   "Plot what the stock will close at tomorrow"])
def test_CONTROL_a_dashed_style_or_a_marker_verb_is_no_short_mark(words):
    assert not S.asked_short(words)


@sandbox
def test_CONTROL_the_member_who_asked_for_a_tick_gets_no_finding(bars):
    assert _found(STUB, "Draw a tick at the latest close") is None
    assert _found(STUB, "make it red", ["Draw a tick at the latest close"]) is None   # an earlier turn's words count too
    assert _found(STUB, "make it red", [ASK]) is not None


# ------------------------------------------------------------------------------------------------------ the words
@sandbox
def test_the_repair_names_the_line_and_asks_only_to_carry_it(bars):
    note = S.repair_note(_found(STUB))
    assert note == (f"[js:short-line] The program's line at {div.price(LOW)} is drawn one bar long with bar.line, a dash "
                    "at the chart's right edge that the member cannot read as a level. Draw each from an earlier bar "
                    "to the newest bar (or set extend: 'right') at the same price, and change nothing else.")
    line = S.said_line(_found(STUB))
    assert line and not not_plain(line) and reply_claims.DOOR_LINE.match(line)
    assert f"its line at {div.price(LOW)} is one bar long" in line


def test_the_note_rides_the_self_checks_one_call():
    facts = {S.FACT: {"made": 1, "levels": [99.5]}}
    trace = {}
    assert S.also_note("Fix the table.", facts, ASK, (), trace).startswith("Fix the table. [js:short-line] ")
    assert trace == {S.REPAIRED: True}
    quiet = {}
    assert S.also_note("Fix the table.", facts, "Draw a tick at the low", (), quiet) == "Fix the table." and not quiet
    assert S.also_note("Fix the table.", {}, ASK, (), quiet) == "Fix the table." and not quiet


# ------------------------------------------------------------------------------------------------------- the turn
def _turn(model, monkeypatch, answers, ask=ASK, trace=None):  # noqa: F811
    from api.services import script_js_conversation as sjs
    monkeypatch.setattr(dsv, "verify_js", REAL_VERIFY)
    model["answers"] += [{"disposition": "script", "name": "Stop", "source": source,
                          "reply": "It draws the stop as a line at the latest close."} for source in answers]
    return sjs.js_turn(ask, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace if trace is not None else {})


def _told(messages):
    return " ".join(str(m["content"]) for m in messages[-1:])


@sandbox
def test_THE_TURN_a_dash_takes_exactly_one_repair_and_the_fixed_build_ships(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [STUB, LONG], trace=trace)
    assert out["ok"] and out["script"]["source"] == LONG and len(model["messages"]) == 2
    assert trace["js"][S.REPAIRED] is True and S.SAID not in trace["js"]
    assert "[js:short-line]" in _told(model["messages"][1])
    assert "js:short_line_repaired" in dconv.routes_of(trace)


@sandbox
def test_THE_TURN_the_note_rides_the_self_checks_own_repair_call(model, bars, monkeypatch):  # noqa: F811
    """A build the self-check sends back for a finding of its own (the day's low read off one bar) carries this note in
    the same call: two calls in all, never a third."""
    trace = {}
    stub, fixed = STUB_LAST.replace("bar.close,", "bar.low,"), LONG.replace("bar.close,", "bar.low,")
    out = _turn(model, monkeypatch, [stub, fixed, LONG], ask="Draw a line at today's low as my stop", trace=trace)
    assert len(model["messages"]) == 2 and out["script"]["source"] == fixed
    assert "day-from-one-bar" in trace["js"]["verify_repaired"] and trace["js"][S.REPAIRED] is True
    assert "[js:short-line]" in _told(model["messages"][1]) and S.SAID not in trace["js"]


@sandbox
def test_THE_TURN_a_repair_that_leaves_the_dash_ships_with_no_line_and_no_second_repair(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [STUB, STUB_LAST, LONG], trace=trace)
    assert len(model["messages"]) == 2 and out["script"]["source"] == STUB_LAST
    assert trace["js"][S.REPAIRED] is True and S.SAID not in trace["js"]
    assert "one bar long" not in out["reply"]


@sandbox
def test_THE_TURN_with_no_call_left_the_build_ships_with_one_line(model, bars, monkeypatch):  # noqa: F811
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *a, **k: False)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *a, **k: False)
    monkeypatch.setenv("DOOR_SHORT_LINE_MEND", "off")   # (2026-12-27) the line where the mend is off or cannot be made
    trace = {}
    out = _turn(model, monkeypatch, [STUB], trace=trace)
    assert out["ok"] and out["script"]["source"] == STUB and len(model["messages"]) == 1
    assert trace["js"][S.SAID] is True and S.REPAIRED not in trace["js"]
    line = S.said_line(S.finding(out["verified"], ASK))
    assert line and out["reply"].count(line) == 1
    assert "js:short_line_said" in dconv.routes_of(trace)


@sandbox
@pytest.mark.parametrize("first, ask", [(LONG, ASK), (PER_EVENT, ASK), (STUB, "Draw a tick at the latest close")])
def test_THE_TURN_CONTROL_no_repair_and_no_line(model, bars, monkeypatch, first, ask):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [first, LONG], ask=ask, trace=trace)
    assert S.REPAIRED not in trace["js"] and S.SAID not in trace["js"]
    assert not any("[js:short-line]" in _told(m) for m in model["messages"]) and "one bar long" not in out["reply"]
    assert out["script"]["source"] == first and len(model["messages"]) == 1


# --------------------------------------------------------------------------------------------- the kill switch
@sandbox
@pytest.mark.parametrize("source", [STUB, STUB_LAST, THREE, LONG, PER_EVENT])
def test_KILL_SWITCH_off_leaves_the_facts_and_findings_as_they_were(bars, monkeypatch, source):
    on = _checked(source)
    monkeypatch.setenv(S.ENV, "off")
    off = _checked(source)
    assert S.FACT not in off.facts and S.finding(on.facts, ASK) is None
    assert off.facts == {k: v for k, v in on.facts.items() if k != S.FACT}
    assert [f.code for f in off.findings] == [f.code for f in on.findings]
    assert S.with_said("It draws a line.", on, ASK) == "It draws a line."


@sandbox
def test_THE_TURN_KILL_SWITCH_off_is_the_turn_as_it_was(model, bars, monkeypatch):  # noqa: F811
    monkeypatch.setenv(S.ENV, "off")
    trace = {}
    out = _turn(model, monkeypatch, [STUB, LONG], trace=trace)
    assert out["script"]["source"] == STUB and len(model["messages"]) == 1
    assert S.REPAIRED not in trace["js"] and S.SAID not in trace["js"]
    assert S.FACT not in out["verified"] and "one bar long" not in out["reply"]
