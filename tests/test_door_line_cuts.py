"""(2026-12-26) `door_line_cuts`: a line the member said may never cut a candle, that a bar's high (or, under price, its
low) crosses between its two ends, gets ONE repair with the count and one example; a build that still cuts ships with one
plain sentence. Flat levels, boxes, lines not taken from a high or a low, the bar a line ends on, a member who said
nothing of it, and a wick after the last pivot where the member said a close ends the line are all left alone.

Every program and bar series here is this file's own (small, synthetic)."""
from __future__ import annotations

import datetime as dt

import pytest

from api.services import definition_conversation as dconv
from api.services import door_build_rules as rules
from api.services import door_in_view as div
from api.services import door_line_cuts as C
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


def _rows(**at):
    """Flat candles (high 101, low 99) with the named bars' highs and lows set: ``h300=103``."""
    rows = [{"t": T0 + i * DAY, "o": 100.0, "h": 101.0, "l": 99.0, "c": 100.2, "v": 1000 + i} for i in range(N)]
    for key, v in at.items():
        rows[int(key[1:])][key[0]] = v
    return rows


#: a falling line over price from the high of bar 300 (103), 0.01 a bar: bar 340's high (102.6) is ON it (its second
#: pivot), bar 350's wick (102.8) crosses it (the line is at 102.5 there), its close (100.2) stays under it
ROWS = _rows(h300=103.0, h340=102.6, h350=102.8, l300=97.0, l360=97.2)
#: ...and one more wick between the two pivots: bar 320's high 103.0, the line at 102.8
ROWS_BETWEEN = _rows(h300=103.0, h320=103.0, h340=102.6, h350=102.8, l300=97.0, l360=97.2)
#: no wick crosses anything
ROWS_CLEAN = _rows(h300=103.0, h340=102.6, l300=97.0)


def _program(body):
    return ("indicator({ name: 'Lines', pane: 'price', inputs: {}, outputs: { v: { type: 'value', label: 'Close' } }, "
            "compute(bar) { if (bar.isLast) { const H = bar.past('high', bar.index - 300), "
            "L = bar.past('low', bar.index - 300); " + body + " } return { v: bar.close } } })")


#: the falling line, carried to the newest bar
OVER = _program("bar.line('t', 300, H, bar.index, H - 0.01 * (bar.index - 300), {});")
#: the same line, ended on bar 350 (the bar whose wick crosses it): the member's own "until price breaks it"
OVER_TO_BREAK = _program("bar.line('t', 300, H, 350, H - 0.5, {});")
#: from bar 300's high to bar 340's, carried on to the right
OVER_EXTENDED = _program("bar.line('t', 300, H, 340, H - 0.4, { extend: 'right' });")
#: a rising line under price from bar 300's low (97): bar 360's low (97.2) is under it (97.6 there)
UNDER = _program("bar.line('u', 300, L, bar.index, L + 0.01 * (bar.index - 300), {});")
#: a flat level at bar 340's high (102.6), under bar 350's wick (102.8): a level, never judged
FLAT = _program("const P = bar.past('high', bar.index - 340); bar.line('f', 340, P, bar.index, P, {});")
#: a box over the same bars: never judged
BOX = _program("bar.box('b', 300, 102.7, bar.index, 102.0, {});")
#: the line 2 above the high: not taken from a candle, never judged
LOOSE = _program("bar.line('t', 300, H + 2, bar.index, H + 2 - 0.01 * (bar.index - 300), {});")
#: the repair: the line ends at bar 350, the first bar whose high crosses it
FIXED = OVER_TO_BREAK
ASK = "Draw a falling line from the bar 300 high that never cuts through a candle, kept until price breaks it"


@pytest.fixture
def bars(monkeypatch):
    monkeypatch.delenv(div.ENV, raising=False)
    monkeypatch.delenv(C.ENV, raising=False)
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    return _use(monkeypatch, ROWS)


def _use(monkeypatch, rows):
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: rows)
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: rows[-cap:])
    return rows


def _checked(source, ask=ASK, rows=ROWS):
    return REAL_VERIFY(source, ask, CHART, bars=list(rows))


def _found(source, ask=ASK, earlier=(), rows=ROWS):
    return C.finding(_checked(source, ask, rows).facts, ask, earlier)


# ------------------------------------------------------------------------------------------------- the member's words
@pytest.mark.parametrize("words", [
    ASK, "trendlines that don't go through any candles", "draw it without crossing any bars",
    "no wick may pierce the line", "lines that never cross a candle's high", "connect the lows without cutting the lows",
])
def test_a_member_who_said_a_line_may_not_cut_a_candle_is_read_so(words):
    assert C.asked_no_cut(words)


@pytest.mark.parametrize("words", [
    "draw falling trendlines across the swing highs", "mark the cross of the 9 and 21 ema", "no signal on inside bars",
    "cut the line when price closes above it", "do not show the highs table", "plot a 20 ema",
])
def test_CONTROL_other_words_say_no_such_thing(words):
    assert not C.asked_no_cut(words)


@pytest.mark.parametrize("words", ["keep it until a close breaks it", "retire it when price closes above it",
                                   "end it on a close through it", "until the daily close is above the line"])
def test_a_member_who_said_a_close_ends_it_is_read_so(words):
    assert C.asked_close_end(words)


@pytest.mark.parametrize("words", [ASK, "close to the swing highs", "retire a line when price breaks it"])
def test_CONTROL_no_close_end(words):
    assert not C.asked_close_end(words)


# ------------------------------------------------------------------------------------------------------ the finding
@sandbox
def test_a_wick_through_a_line_over_price_is_found_with_one_example(bars):
    fact = _checked(OVER).facts[C.FACT]
    assert fact["lines"] == 1 and fact["all"]["cuts"] == 1 and fact["all"]["cut_lines"] == 1
    found = _found(OVER)
    assert found["code"] == C.CODE and found["cuts"] == 1 and found["side"] == "over"
    assert found["y"] == pytest.approx(102.5) and found["p"] == 102.8
    assert found["on"] == dsv._said_on(dsv.session_date(ROWS, 350), ROWS)


@sandbox
def test_a_wick_under_a_line_under_price_is_found(bars):
    found = _found(UNDER, "connect the lows with a rising line that never cuts a candle")
    assert found and found["side"] == "under" and found["cuts"] == 1
    assert found["y"] == pytest.approx(97.6) and found["p"] == 97.2


@sandbox
def test_a_line_carried_on_is_checked_along_its_extension(bars):
    found = _found(OVER_EXTENDED)
    assert found and found["cuts"] == 1 and found["p"] == 102.8


@sandbox
@pytest.mark.parametrize("source, why", [
    (OVER_TO_BREAK, "a line that ends on the bar whose wick crosses it"),
    (FLAT, "a flat level"),
    (BOX, "a box"),
    (LOOSE, "a line not taken from a high or a low"),
])
def test_CONTROL_no_fact(bars, source, why):
    assert C.FACT not in _checked(source).facts, why
    assert _found(source) is None, why


@sandbox
def test_CONTROL_no_wick_no_fact(bars, monkeypatch):
    _use(monkeypatch, ROWS_CLEAN)
    assert C.FACT not in _checked(OVER, rows=ROWS_CLEAN).facts


@sandbox
@pytest.mark.parametrize("ask", ["Draw a falling line from the bar 300 high, kept until price breaks it",
                                 "trendlines across the swing highs"])
def test_CONTROL_a_member_who_said_nothing_of_cutting_gets_no_finding(bars, ask):
    assert C.FACT in _checked(OVER, ask).facts                     # the fact is there; the member's words are not
    assert _found(OVER, ask) is None


@sandbox
def test_CONTROL_a_close_end_leaves_a_wick_after_the_last_pivot_alone(bars, monkeypatch):
    """The member said a close ends it: bar 350's wick (after the pivot at 340) is the member's own rule; a wick between
    the two pivots (bar 320) is still a cut."""
    ask = "a falling line from the bar 300 high without cutting the highs in between, extended until a close above it"
    assert C.asked_no_cut(ask) and C.asked_close_end(ask)
    assert _found(OVER, ask) is None
    _use(monkeypatch, ROWS_BETWEEN)
    found = _found(OVER, ask, rows=ROWS_BETWEEN)
    assert found and found["cuts"] == 1 and found["p"] == 103.0 and found["y"] == pytest.approx(102.8)
    assert _found(OVER, rows=ROWS_BETWEEN)["cuts"] == 2              # without the close words: both wicks


@sandbox
def test_an_earlier_turns_words_count(bars):
    assert _found(OVER, "make it red", [ASK]) is not None
    assert _found(OVER, "make it red", ["trendlines across the swing highs"]) is None


# ------------------------------------------------------------------------------------------------------- the words
@sandbox
def test_the_repair_carries_the_count_and_an_example_and_the_line_is_plain(bars):
    found = _found(OVER)
    note = C.repair_note(found)
    assert note.startswith("[js:line-cuts] ") and "1 bar between a line's two ends has its high above the line" in note
    assert f"on {found['on']} a line is at 102.5 and that bar's high is 102.8" in note
    assert "never its close" in note
    line = C.said_line(found)
    assert line and not not_plain(line) and reply_claims.DOOR_LINE.match(line)
    assert "1 candle crosses its lines" in line and "a line is at 102.5 and that bar's high is 102.8" in line


def test_the_note_rides_the_turns_one_repair_call():
    facts = {C.FACT: {"lines": 1, "bars": 400, "tf": "D", "to": "2022-02-07",
                      "all": {"cuts": 3, "cut_lines": 1, "side": "over", "at": 350, "on": "4 Feb", "y": 10.0, "p": 11.0},
                      "between": None}}
    trace = {}
    got = C.also_note("Fix the table.", facts, ASK, (), trace)
    assert got.startswith("Fix the table. [js:line-cuts] ")
    assert "3 bars between a line's two ends have their high above the line" in got and trace == {C.REPAIRED: True}
    quiet = {}
    assert C.also_note("Fix the table.", facts, "trendlines over the highs", (), quiet) == "Fix the table." and not quiet
    assert C.also_note("Fix the table.", facts, "keep it until a close breaks it, never cutting a candle", (),
                       quiet) == "Fix the table." and not quiet    # a close end, and no cut between the pivots


# ------------------------------------------------------------------------------------------------------- the turn
def _turn(model, monkeypatch, answers, ask=ASK, trace=None, reply="It draws a falling line over the candles."):  # noqa: F811
    from api.services import script_js_conversation as sjs
    monkeypatch.setattr(dsv, "verify_js", REAL_VERIFY)
    model["answers"] += [{"disposition": "script", "name": "Lines", "source": source,
                          "reply": reply if i == 0 else "It draws a falling line over the candles."}
                         for i, source in enumerate(answers)]
    return sjs.js_turn(ask, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace if trace is not None else {})


def _told(messages):
    return " ".join(str(m["content"]) for m in messages[-1:])


@sandbox
def test_THE_TURN_a_cut_line_takes_exactly_one_repair_and_the_fixed_build_ships(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [OVER, FIXED], trace=trace)
    assert out["ok"] and out["script"]["source"] == FIXED and len(model["messages"]) == 2
    assert trace["js"][C.REPAIRED] is True and C.SAID not in trace["js"]
    assert "[js:line-cuts]" in _told(model["messages"][1])
    assert "candle crosses its lines" not in out["reply"]
    assert "js:line_cuts_repaired" in dconv.routes_of(trace)


@sandbox
def test_THE_TURN_a_repair_that_still_cuts_ships_with_one_plain_line_and_no_second_repair(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [OVER, OVER_EXTENDED, FIXED], trace=trace)
    assert len(model["messages"]) == 2 and out["script"]["source"] == OVER_EXTENDED
    assert trace["js"][C.REPAIRED] is True and trace["js"][C.SAID] is True
    line = C.said_line(C.finding(out["verified"], ASK))
    assert line and out["reply"].count(line) == 1
    assert "js:line_cuts_said" in dconv.routes_of(trace)


@sandbox
def test_THE_TURN_with_no_call_left_the_build_ships_with_one_line(model, bars, monkeypatch):  # noqa: F811
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *a, **k: False)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *a, **k: False)
    trace = {}
    out = _turn(model, monkeypatch, [OVER], trace=trace)
    assert out["ok"] and out["script"]["source"] == OVER and len(model["messages"]) == 1
    assert trace["js"][C.SAID] is True and C.REPAIRED not in trace["js"]
    assert "1 candle crosses its lines" in out["reply"]


@sandbox
def test_THE_TURN_a_reply_repair_that_took_the_call_leaves_the_cut_said_not_repaired(model, bars, monkeypatch):  # noqa: F811
    """The turn's budget: a reply that claims a part the program does not have takes the second call first; no third
    call is made for the cut, which is said."""
    trace = {}
    out = _turn(model, monkeypatch, [OVER, OVER, FIXED], trace=trace,
                reply="It draws a falling line over the candles. It plots a histogram of volume.")
    assert len(model["messages"]) == 2 and trace["js"].get("reply_fidelity") is True
    assert C.REPAIRED not in trace["js"] and trace["js"][C.SAID] is True
    assert "1 candle crosses its lines" in out["reply"]


@sandbox
@pytest.mark.parametrize("first, ask", [
    (OVER, "Draw a falling line from the bar 300 high, kept until price breaks it"),     # no such words
    (OVER_TO_BREAK, ASK),                                                                 # nothing cuts
    (FLAT, ASK),                                                                          # a level
])
def test_THE_TURN_CONTROL_no_repair_and_no_line(model, bars, monkeypatch, first, ask):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [first, FIXED], ask=ask, trace=trace)
    assert C.REPAIRED not in trace["js"] and C.SAID not in trace["js"]
    assert not any("[js:line-cuts]" in _told(m) for m in model["messages"]) and "crosses its lines" not in out["reply"]
    assert out["script"]["source"] == first and len(model["messages"]) == 1


# --------------------------------------------------------------------------------------------- the kill switch
@sandbox
@pytest.mark.parametrize("source", [OVER, UNDER, OVER_EXTENDED, OVER_TO_BREAK, FLAT])
def test_KILL_SWITCH_off_leaves_the_facts_and_findings_as_they_were(bars, monkeypatch, source):
    on = _checked(source)
    monkeypatch.setenv(C.ENV, "off")
    off = _checked(source)
    assert C.FACT not in off.facts and C.finding(on.facts, ASK) is None
    assert off.facts == {k: v for k, v in on.facts.items() if k != C.FACT}
    assert [f.code for f in off.findings] == [f.code for f in on.findings]
    assert C.with_said("It draws a line.", on, ASK) == "It draws a line."


@sandbox
def test_THE_TURN_KILL_SWITCH_off_is_the_turn_as_it_was(model, bars, monkeypatch):  # noqa: F811
    monkeypatch.setenv(C.ENV, "off")
    trace = {}
    out = _turn(model, monkeypatch, [OVER, FIXED], trace=trace)
    assert out["script"]["source"] == OVER and len(model["messages"]) == 1
    assert C.REPAIRED not in trace["js"] and C.SAID not in trace["js"]
    assert C.FACT not in out["verified"] and "crosses its lines" not in out["reply"]


# ---------------------------------------------------------------------------------------------------- the rule
def test_THE_RULE_a_named_end_is_the_only_end_and_a_cut_is_read_on_the_high(monkeypatch):
    r = rules.LINE_END_RULE
    assert all(p in r for p in ("is its only end", "drawn beside it, never in its place", "newest-N cap",
                                "named in the reply", "each bar's high", "low (under price), never its close"))
    assert r in rules.text("js") and r in rules.text("script") and r not in rules.text("formula")
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    assert r not in rules.js_core_text()
    for named in (ASK, "falling trendlines across the swing highs", "keep it until a close breaks it"):
        assert r in rules.js_gated_text(named), named
    for named in ("plot a 20 ema", "trail the stop under each new swing low until it is hit", "mark breakouts"):
        assert r not in rules.js_gated_text(named), named
