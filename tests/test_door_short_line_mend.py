"""(2026-12-27) `door_short_line_mend`: a flat level line drawn one bar long at the newest bar, that the door would
otherwise only SAY is a dash (the turn's one repair went to another finding), is started 20 bars back with no model
call, and kept only when its run is clean; sloped lines, other ends, calls it cannot read, a tick the member asked for,
a repair already tried and the kill switch are left as they were.

Every program and bar series here is this file's own (small, synthetic)."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import definition_conversation as dconv
from api.services import door_self_verify as dsv
from api.services import door_short_line as S
from api.services import door_short_line_mend as M
from tests.test_door_events_parts import model  # noqa: F401 -- fixture by name
from tests.test_door_short_line import (ASK, CHART, LONG, ROWS, STUB, STUB_LAST, _program, bars,  # noqa: F401
                                        sandbox)

REAL_VERIFY = dsv.verify_js
BACK = "Math.max(0, bar.index - 20)"


def _line(x1, y1="stop", x2="bar.index", y2=None):
    return f"bar.line('stop', {x1}, {y1}, {x2}, {y1 if y2 is None else y2}, {{ style: 'dashed' }})"


# ---------------------------------------------------------------------------------------------- the rewrite
@pytest.mark.parametrize("x1", ["bar.index", "bar.index - 1", "bar.index-1", "Math.max(0, bar.index - 1)"])
def test_a_start_on_the_newest_bar_is_started_twenty_bars_back(x1):
    src = _program(f"const stop = bar.low; if (bar.isLast) {_line(x1)};")
    assert M.mended(src) == src.replace(_line(x1), _line(BACK))


@pytest.mark.parametrize("x1", ["x", "ix", "src[2] ?? bar.index", "Math.max(0, ai)", "st.ti"])
def test_any_other_plain_start_keeps_every_start_two_or_more_bars_back(x1):
    src = _program(f"if (bar.isLast) {_line(x1)};")
    x = x1 if x1.replace("_", "a").isalnum() else f"({x1})"
    assert M.mended(src) == src.replace(_line(x1), _line(f"({x} >= bar.index - 1 ? {BACK} : {x})"))


def test_every_flat_line_ending_on_the_newest_bar_is_given_its_length():
    src = _program(f"if (bar.isLast) {{ {_line('bar.index', 'a')}; {_line('bar.index', 'b')}; }}")
    assert M.mended(src) == src.replace(_line("bar.index", "a"), _line(BACK, "a")).replace(
        _line("bar.index", "b"), _line(BACK, "b"))


@pytest.mark.parametrize("body, why", [
    (_line("bar.index", "bar.close", y2="bar.high"), "a sloped line"),
    (_line("bar.index", x2="bar.index + 1"), "an end that is not the newest bar"),
    (_line("bar.index - 20"), "already twenty bars long"),
    (_line("pick()"), "a start that calls a function"),
    (_line("(x = bar.index)"), "a start that assigns"),
    (_line("x++"), "a start that changes a name"),
    ("// " + _line("bar.index"), "a line in a comment"),
    ("const s = \"" + _line("bar.index").replace("'", "") + "\";", "a line in a string"),
    ("obj.bar.line('stop', bar.index, 1, bar.index, 1, {});", "another object's line"),
    ("const L = bar.line; L('stop', bar.index, 1, bar.index, 1, {});", "a line read through another name"),
    ("bar.line('stop', bar.index, 1);", "a call with too few arguments"),
])
def test_CONTROL_nothing_else_is_rewritten(body, why):
    assert M.mended(_program(f"const stop = 1, x = 0; if (bar.isLast) {{ {body} }}")) is None, why


@pytest.mark.parametrize("tail, why", [("const t = `a ${bar.index}`;", "a template with a value in it"),
                                       ("const s = 'open", "an unclosed string"), ("/* open", "an unclosed comment")])
def test_CONTROL_a_source_the_reader_cannot_follow_is_left_alone(tail, why):
    assert M.mended(_program(f"const stop = 1; if (bar.isLast) {_line('bar.index')}; {tail}")) is None, why


def test_a_regex_or_a_division_is_read_as_what_it_is():
    src = _program(f"const r = /['\"]/g, h = bar.high / 2; if (bar.isLast) {_line('bar.index', 'h')};")
    assert M.mended(src) == src.replace(_line("bar.index", "h"), _line(BACK, "h"))


@pytest.mark.parametrize("env", [M.ENV, S.ENV])
def test_KILL_SWITCH_off_rewrites_nothing(monkeypatch, env):
    monkeypatch.setenv(env, "off")
    assert M.mended(_program(f"const stop = 1; if (bar.isLast) {_line('bar.index')};")) is None


# ----------------------------------------------------------------------------------------- what is kept
def _verdict(fact=True, codes=()):
    return SimpleNamespace(ran=True, facts={S.FACT: {"made": 1, "levels": [1.0]}} if fact else {},
                           findings=[SimpleNamespace(code=c) for c in codes])


DASH = _program(f"const stop = bar.low; if (bar.isLast) {_line('bar.index')};")


@pytest.mark.parametrize("after, problem, trace, ask, why", [
    (_verdict(fact=True), None, {}, ASK, "the mended run still holds the dash"),
    (_verdict(fact=False, codes=("new-finding",)), None, {}, ASK, "the mended run finds something new"),
    (_verdict(fact=False), "it does not compile", {}, ASK, "the mended program fails the lane's check"),
    (_verdict(fact=False), None, {S.REPAIRED: True}, ASK, "a repair for it was tried this turn"),
    (_verdict(fact=False), None, {}, "Draw a tick at the low", "the member asked for a tick"),
])
def test_CONTROL_the_mend_is_kept_only_when_its_run_is_clean(after, problem, trace, ask, why):
    answer = {"source": DASH}
    got = M.kept(answer, DASH, _verdict(fact=True, codes=("old",)), lambda s: after, lambda s: (problem, None), ask,
                 (), trace)
    assert got == DASH and answer["source"] == DASH and M.FLAG not in trace, why


def test_a_clean_mend_is_what_ships_and_is_traced():
    answer, trace = {"source": DASH}, {}
    got = M.kept(answer, DASH, _verdict(fact=True, codes=("old",)), lambda s: _verdict(fact=False, codes=("old",)),
                 lambda s: (None, None), ASK, (), trace)
    assert got == M.mended(DASH) == answer["source"] and trace == {M.FLAG: True}
    clean = lambda s: _verdict(fact=False)   # noqa: E731
    ok = lambda s: (None, None)   # noqa: E731
    assert M.kept({}, DASH, _verdict(fact=False), clean, ok, ASK) == DASH   # no dash, no mend
    assert M.kept({}, DASH, None, clean, ok, ASK) == DASH                   # no run made of it, no mend


# ---------------------------------------------------------------------------------------------- on the bars
@sandbox
@pytest.mark.parametrize("source", [STUB, STUB_LAST])
def test_ON_THE_BARS_the_mended_dash_is_a_level_twenty_bars_long(bars, source):
    fixed = M.mended(source)
    before, run = (REAL_VERIFY(s, ASK, CHART, bars=list(ROWS)) for s in (source, fixed))
    assert run.ran and S.FACT not in run.facts and not run.findings and S.FACT in before.facts
    assert before.record["drawings"]["placed"]["reach"] <= 1 and run.record["drawings"]["placed"]["reach"] == 20
    assert run.facts["last_values"] == before.facts["last_values"]     # the price it draws at is the same


@sandbox
def test_ON_THE_BARS_CONTROL_a_line_anchored_further_back_is_drawn_as_it_was(bars):
    src = _program("const st = bar.state; if (bar.index === 390) st.i = bar.index; "
                   f"if (bar.isLast) {_line('st.i', 'bar.close')};")
    fixed = M.mended(src)
    assert fixed and fixed != src
    before, after = (REAL_VERIFY(s, ASK, CHART, bars=list(ROWS)) for s in (src, fixed))
    assert before.record["drawings"]["placed"]["reach"] == 9
    assert before.record["drawings"] == after.record["drawings"] and before.facts == after.facts


# ------------------------------------------------------------------------------------------------- the turn
def _turn(model, monkeypatch, answers, ask, trace):  # noqa: F811
    from api.services import script_js_conversation as sjs
    monkeypatch.setattr(dsv, "verify_js", REAL_VERIFY)
    model["answers"] += [{"disposition": "script", "name": "Stop", "source": source,
                          "reply": "It draws the stop as a line at today's low."} for source in answers]
    return sjs.js_turn(ask, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace)


#: the first build draws no line and reads the day's low off one bar (a finding of the self-check's own: the turn's one
#: repair goes to it); the repair draws the stop as a dash on the newest bar
NO_LINE = _program("const lo = bar.low;")
DAY_DASH = _program("const stop = bar.day.low; if (bar.isLast) "
                    "bar.line('stop', bar.index, stop, bar.index, stop, { style: 'dashed' });")
DAY_ASK = "Draw a line at today's low as my stop"


@sandbox
def test_THE_TURN_a_dash_left_after_the_one_repair_ships_twenty_bars_long_and_unsaid(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [NO_LINE, DAY_DASH, LONG], DAY_ASK, trace)
    assert len(model["messages"]) == 2 and trace["js"].get("verify_repaired")
    assert out["script"]["source"] == M.mended(DAY_DASH) and BACK in out["script"]["source"]
    assert trace["js"][M.FLAG] is True and S.SAID not in trace["js"] and S.REPAIRED not in trace["js"]
    assert "one bar long" not in out["reply"] and S.FACT not in out["verified"]
    assert "js:short_line_mended" in dconv.routes_of(trace)


@sandbox
@pytest.mark.parametrize("env", [M.ENV, S.ENV])
def test_THE_TURN_KILL_SWITCH_off_ships_the_dash_as_it_was(model, bars, monkeypatch, env):  # noqa: F811
    monkeypatch.setenv(env, "off")
    trace = {}
    out = _turn(model, monkeypatch, [NO_LINE, DAY_DASH, LONG], DAY_ASK, trace)
    assert out["script"]["source"] == DAY_DASH and M.FLAG not in trace["js"]
    assert trace["js"].get(S.SAID) is (True if env == M.ENV else None)


@sandbox
@pytest.mark.parametrize("dash, ask", [
    (DAY_DASH.replace("bar.index, stop, bar.index", "pick(), stop, bar.index").replace(
        "const stop", "const pick = () => bar.index, stop"), DAY_ASK),
    (DAY_DASH, "Draw a tick at today's low as my stop"),
])
def test_THE_TURN_CONTROL_a_dash_it_cannot_mend_or_was_asked_for_ships_as_written(model, bars, monkeypatch, dash, ask):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [NO_LINE, dash, LONG], ask, trace)
    assert out["script"]["source"] == dash and M.FLAG not in trace["js"]
