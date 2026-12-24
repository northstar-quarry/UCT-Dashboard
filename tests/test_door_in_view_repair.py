"""(2026-12-23) `door_in_view_repair`: ONE repair for drawings off the first view, only for the two causes the program's
own code names (removed on a break; a level latched at the start of history), and the honest sentence otherwise.

Every program and bar series here is this file's own (small, synthetic)."""
from __future__ import annotations

import datetime as dt
import math

import pytest

from api.services import definition_conversation as dconv
from api.services import door_in_view as div
from api.services import door_in_view_repair as R
from api.services import door_self_verify as dsv
from api.services import reply_claims
from api.services import script_server_lane as ssl
from tests.test_door_events_parts import model  # noqa: F401 -- fixture by name
from tests.test_member_words_are_plain import not_plain

REAL_VERIFY = dsv.verify_js
DAY = 86400
T0 = int(dt.datetime(2021, 1, 4, tzinfo=dt.timezone.utc).timestamp())
CHART = {"sym": "AAPL", "tf": "D"}
N = 800
sandbox = pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")


def _series(close):
    return [{"t": T0 + i * DAY, "o": close(i), "h": close(i) + 1, "l": close(i) - 1, "c": close(i) + (i % 5) * 0.1,
             "v": 1000 + i} for i in range(N)]


#: a steady rise, 100 to about 260: a level from its first bars is far below the newest bars' prices
RISING = _series(lambda i: 100 + i * 0.2)
#: a steady fall: a high is never closed above
FALLING = _series(lambda i: 300 - i * 0.2)
#: a range, about 95 to 105 all the way: a level from its first bars is at the prices on screen
RANGE = _series(lambda i: 100 + 5 * math.sin(i / 9))


def _program(body):
    return ("indicator({ name: 'Levels', pane: 'price', inputs: {}, outputs: { v: { type: 'value', label: 'Close' } }, "
            "compute(bar) { " + body + " } })")


#: a line from the high of every 40th bar, taken off when a close goes above it (the deletion the old contract taught)
REMOVED = _program(
    "const st = bar.state; if (!st.l) st.l = []; "
    "st.l = st.l.filter(l => { if (bar.close > l.hi) { bar.remove(l.id); return false } return true }); "
    "if (bar.index % 40 === 0) st.l.push({ id: 'r' + bar.index, x: bar.index, hi: bar.high }); "
    "for (const l of st.l) bar.line(l.id, l.x, l.hi, bar.index, l.hi, {}); return { v: bar.close }")
#: the same, written the other way round: still taken off on the break
REMOVED_AGAIN = REMOVED.replace("{ bar.remove(l.id); return false }", "{ bar.remove(l.id);  return false }")
#: the repair: a broken line ends at its break bar and stays
ENDED = _program(
    "const st = bar.state; if (!st.l) st.l = []; "
    "st.l = st.l.filter(l => { if (bar.close > l.hi) { bar.line(l.id, l.x, l.hi, bar.index, l.hi, { style: 'dashed' }); "
    "return false } return true }); "
    "if (bar.index % 40 === 0) st.l.push({ id: 'r' + bar.index, x: bar.index, hi: bar.high }); "
    "for (const l of st.l) bar.line(l.id, l.x, l.hi, bar.index, l.hi, {}); return { v: bar.close }")
#: the high of the third bar, kept as a level to the newest bar and never replaced
LATCHED = _program("const st = bar.state; if (bar.index === 3) st.lv = bar.high; "
                   "if (st.lv) bar.line('lv', 3, st.lv, bar.index, st.lv, {}); return { v: bar.close }")
#: its repair: the level of the newest 60 bars' high
WINDOWED = _program("const hi = bar.ta.highest('high', 60); "
                    "if (bar.isLast && hi !== null) bar.line('lv', bar.index - 59, hi, bar.index, hi, {}); return { v: bar.close }")
#: removed on the break too, but the run makes only two
TWO_ONLY = REMOVED.replace("bar.index % 40 === 0", "(bar.index === 700 || bar.index === 760)")
#: a flat line from the third bar at a price no bar there traded at: moved there later, not latched
SET_LATER = _program("if (bar.index >= 3) bar.line('lv', 3, 50, bar.index, 50, {}); return { v: bar.close }")
#: a rare box long ago, nothing removed
RARE = _program("if (bar.index === 300) bar.box('z', 290, bar.high, 300, bar.low, {}); return { v: bar.close }")
ASK = "After every 40th bar draw a line at its high until price closes above it"


@pytest.fixture
def bars(monkeypatch):
    monkeypatch.delenv(div.ENV, raising=False)
    monkeypatch.delenv(R.ENV, raising=False)
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: RISING)
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: RISING[-cap:])
    return RISING


def _checked(source, rows=RISING, ask=ASK):
    return REAL_VERIFY(source, ask, CHART, bars=list(rows))


def _found(source, rows=RISING, ask=ASK, earlier=()):
    return [f["code"] for f in R.findings(_checked(source, rows, ask).facts, source, ask, earlier)]


# ------------------------------------------------------------------------------------------- the program's code
@pytest.mark.parametrize("body", [
    "if (bar.close > l.hi) { bar.remove(l.id) }",                                       # the drawing's own record
    "const lv = ln.y1 + ln.m * (bar.index - ln.x1)\nif (bar.close > lv) { bar.remove(ln.id); t.ln = null }",  # a local
    "if (isDem ? bar.close < z.bot : bar.close > z.top) { bar.remove(z.id); continue }",   # either side of a zone
    "bar.line('tl-' + h, st.i, st.p, bar.index, y, {})\nconst y = st.p + st.sl * (bar.index - st.i)\n"
    "if (bar.close > y) { bar.remove('tl-' + h); st.on = false }",                       # the id the line was drawn with
    "if (bar.close <= lv.y) bar.line(lv.id, lv.x, lv.y, bar.index, lv.y, {})\nelse { bar.remove(lv.id) }",  # the else
])
def test_a_removal_on_a_break_of_that_same_drawing_is_read_off_the_code(body):
    assert R.removes_on_break(f"indicator({{ compute(bar) {{ {body} }} }})")


@pytest.mark.parametrize("body", [
    "while (st.keep.length > I.keep) bar.remove(st.keep.shift())",                       # makes room for a newer one
    "if (s.n > i.keep) { bar.remove('gl' + (s.n - i.keep)) }",                           # a count
    "if (bar.index === 760) bar.remove('t')",                                            # a bar
    "if (t.ln) bar.remove(t.ln.id)",                                                     # replaced by a newer line
    "if (l.done) bar.remove(l.id)",                                                      # a flag
    "if (bar.close > st.top) { bar.remove(other.id) }",                                  # a break of ANOTHER drawing
    "if (bar.close > l.hi) { l.broken = true } // bar.remove(l.id)",                     # a comment
    "bar.remove(l.id)",                                                                  # no condition at all
])
def test_CONTROL_a_removal_that_is_not_a_break_of_that_drawing_is_not(body):
    assert not R.removes_on_break(f"indicator({{ compute(bar) {{ {body} }} }})")


# ---------------------------------------------------------------------------------------------- the scope words
@pytest.mark.parametrize("words", ["remove the line once price closes above it", "delete broken levels",
                                   "make it disappear when broken", "only the unbroken trendlines",
                                   "show only active levels", "Erase a zone once it fails"])
def test_a_member_who_asked_for_broken_ones_to_go_is_read_so(words):
    assert R.asked_removal(words)


@pytest.mark.parametrize("words", ["draw a red line until price closes above it", "retire a line when price breaks it",
                                   "Keep at most 3 live lines", "mark the active base"])
def test_CONTROL_a_line_drawn_until_a_break_is_not_an_ask_to_remove_it(words):
    assert not R.asked_removal(words)


@pytest.mark.parametrize("words", ["the all-time low as a line", "the highest close ever", "its price since the IPO",
                                   "the low of its whole history", "the all time high"])
def test_a_member_who_asked_for_an_all_time_level_is_read_so(words):
    assert R.asked_all_time(words)


@pytest.mark.parametrize("words", ["the high of the first day that gapped up", "every time it gaps, a line",
                                   "the 52-week high"])
def test_CONTROL_a_first_event_or_a_window_is_not_an_all_time_ask(words):
    assert not R.asked_all_time(words)


def test_the_scope_words_are_read_on_earlier_turns_too():
    assert R.asked_removal("make it red", ["remove a zone once price closes through it"])
    assert R.asked_all_time("make it thicker", ["draw the all-time high"])


# ------------------------------------------------------------------------------------------------- the findings
@sandbox
def test_a_build_that_removes_its_lines_on_the_break_and_shows_none_is_found(bars):
    check = _checked(REMOVED).facts[R.FACT]
    assert check["made"] == N // 40 and check["in_view"] == 0 and check["first"] == dsv.FIRST_VIEW_BARS["D"]
    assert _found(REMOVED) == [R.REMOVED]


@sandbox
def test_a_level_latched_at_the_start_of_history_and_off_the_prices_is_found(bars):
    check = _checked(LATCHED).facts[R.FACT]
    assert check["latched"] == [{"k": "line", "x": 3, "y": RISING[3]["h"], "on": dsv._said_on(dsv.session_date(RISING, 3), RISING)}]
    assert check["view_hi"] < 270 and check["view_lo"] > 200
    assert _found(LATCHED, ask="Draw the high of the third bar as a line") == [R.LATCHED]


@sandbox
@pytest.mark.parametrize("source, rows, ask, why", [
    (RARE, RISING, ASK, "a rare rule with nothing removed"),
    (REMOVED, RISING, "draw a line at each 40th high and remove it once price closes above it", "removal asked for"),
    (LATCHED, RISING, "draw the all-time low of the first bars as a line", "an all-time level asked for"),
    (LATCHED, RANGE, ASK, "a level inside the prices on screen"),
    (REMOVED, FALLING, ASK, "drawings in view: none is ever broken"),
    (ENDED, RISING, ASK, "the broken lines end and stay"),
    (WINDOWED, RISING, ASK, "a level from the asked window"),
    (TWO_ONLY, RISING, ASK, "removed on the break, two made"),
    (SET_LATER, RISING, ASK, "a level not taken from the bars it starts on"),
])
def test_CONTROL_neither_finding_fires(bars, source, rows, ask, why):
    assert _found(source, rows, ask) == [], why


@sandbox
def test_CONTROL_a_removal_on_break_with_lines_in_view_is_not_found(bars):
    check = _checked(REMOVED, FALLING).facts[R.FACT]
    assert check["in_view"] >= R.IN_VIEW_MIN


# ------------------------------------------------------------------------------------------------------ the words
@sandbox
@pytest.mark.parametrize("source, ask", [(REMOVED, ASK), (LATCHED, "Draw the high of the third bar as a line")])
def test_the_repair_names_the_fact_and_the_sentence_is_plain_and_UCTs_own(bars, source, ask):
    verdict = _checked(source, ask=ask)
    found = R.findings(verdict.facts, source, ask)
    note = R.repair_note(verdict.facts, found)
    assert note.startswith("[js:in-view] ")
    if found[0]["code"] == R.REMOVED:
        assert f"made {N // 40} drawings and none of them is on the newest 126 daily bars" in note
        assert "End a broken line at its break bar and keep it" in note
    else:
        assert f"its line at {div.price(RISING[3]['h'])} was taken on {found[0]['levels'][0]['on']}" in note
        assert "Compute it from the window the member asked for" in note
    line = R.said_line(verdict.facts, found)
    assert line and not not_plain(line) and reply_claims.DOOR_LINE.match(line)


# ------------------------------------------------------------------------------------------------------- the turn
def _turn(model, monkeypatch, answers, ask=ASK, trace=None):  # noqa: F811
    from api.services import script_js_conversation as sjs
    monkeypatch.setattr(dsv, "verify_js", REAL_VERIFY)
    model["answers"] += [{"disposition": "script", "name": "Levels", "source": source,
                          "reply": "It draws a line at each level until a close goes above it."} for source in answers]
    return sjs.js_turn(ask, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace if trace is not None else {})


def _told(messages):
    return " ".join(str(m["content"]) for m in messages[-1:])


@sandbox
@pytest.mark.parametrize("first, fixed, code", [(REMOVED, ENDED, R.REMOVED), (LATCHED, WINDOWED, R.LATCHED)])
def test_THE_TURN_a_finding_takes_exactly_one_repair_and_the_fixed_build_ships(model, bars, monkeypatch, first, fixed, code):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [first, fixed], trace=trace)
    assert out["ok"] and out["script"]["source"] == fixed and len(model["messages"]) == 2
    assert trace["js"]["in_view_repaired"] == [code] and "in_view_said" not in trace["js"]
    assert "[js:in-view]" in _told(model["messages"][1])
    assert "js:in_view_repaired" in dconv.routes_of(trace)


@sandbox
def test_THE_TURN_with_no_call_left_the_build_ships_with_the_sentence(model, bars, monkeypatch):  # noqa: F811
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *a, **k: False)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *a, **k: False)
    trace = {}
    out = _turn(model, monkeypatch, [REMOVED], trace=trace)
    assert out["ok"] and out["script"]["source"] == REMOVED and len(model["messages"]) == 1
    assert trace["js"]["in_view_said"] == [R.REMOVED] and "in_view_repaired" not in trace["js"]
    said = div.sentence(out["verified"][div.FACT])               # #5987's own sentence, said first and once
    assert said and out["reply"].startswith(said) and out["reply"].count(said) == 1
    assert "js:in_view_said" in dconv.routes_of(trace)


@sandbox
def test_THE_TURN_with_no_call_left_a_latched_level_gets_the_doors_sentence(model, bars, monkeypatch):  # noqa: F811
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *a, **k: False)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *a, **k: False)
    trace = {}
    ask = "Draw the high of the third bar as a line"
    out = _turn(model, monkeypatch, [LATCHED], ask=ask, trace=trace)
    assert len(model["messages"]) == 1 and trace["js"]["in_view_said"] == [R.LATCHED]
    assert div.sentence(out["verified"].get(div.FACT)) in out["reply"] or \
        R.said_line(out["verified"], R.findings(out["verified"], LATCHED, ask)) in out["reply"]


@sandbox
def test_THE_TURN_a_repair_that_does_not_move_them_ships_with_the_sentence(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [REMOVED, REMOVED_AGAIN], trace=trace)
    assert out["ok"] and len(model["messages"]) == 2 and out["script"]["source"] == REMOVED_AGAIN
    assert trace["js"]["in_view_repaired"] == [R.REMOVED] and trace["js"]["in_view_said"] == [R.REMOVED]
    said = div.sentence(out["verified"][div.FACT])
    assert said and out["reply"].count(said) == 1


@sandbox
def test_THE_TURN_CONTROL_a_build_in_view_takes_no_repair(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [ENDED, REMOVED], trace=trace)
    assert out["script"]["source"] == ENDED and len(model["messages"]) == 1
    assert "in_view_repaired" not in trace["js"] and "in_view_said" not in trace["js"]


@sandbox
def test_THE_TURN_CONTROL_a_member_who_asked_for_removal_takes_no_repair(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [REMOVED, ENDED], ask=ASK + ", and remove it then", trace=trace)
    assert out["script"]["source"] == REMOVED and len(model["messages"]) == 1
    assert "in_view_repaired" not in trace["js"] and "in_view_said" not in trace["js"]


# --------------------------------------------------------------------------------------------- the kill switch
@sandbox
@pytest.mark.parametrize("source", [REMOVED, ENDED, LATCHED, WINDOWED, RARE])
@pytest.mark.parametrize("rows", [RISING, FALLING, RANGE], ids=["rising", "falling", "range"])
def test_KILL_SWITCH_off_is_5987_as_it_was_on_every_fixture(bars, monkeypatch, source, rows):
    on = _checked(source, rows)
    monkeypatch.setenv(R.ENV, "off")
    off = _checked(source, rows)
    assert R.FACT not in off.facts and R.findings(on.facts, source, ASK) == []
    assert off.facts == {k: v for k, v in on.facts.items() if k != R.FACT}
    assert [f.code for f in off.findings] == [f.code for f in on.findings]
    assert R.with_said("It draws lines.", on, source, ASK) == "It draws lines."


@sandbox
@pytest.mark.parametrize("first, fixed", [(REMOVED, ENDED), (LATCHED, WINDOWED)])
def test_THE_TURN_KILL_SWITCH_off_is_the_turn_as_it_was(model, bars, monkeypatch, first, fixed):  # noqa: F811
    monkeypatch.setenv(R.ENV, "off")
    trace = {}
    out = _turn(model, monkeypatch, [first, fixed], trace=trace)
    assert out["script"]["source"] == first and len(model["messages"]) == 1
    assert "in_view_repaired" not in trace["js"] and "in_view_said" not in trace["js"]
    assert R.FACT not in out["verified"]


@sandbox
def test_only_the_doors_check_counts_what_a_run_made(monkeypatch):
    import contextvars
    monkeypatch.delenv(div.ENV, raising=False)

    def watched():
        div.watch()
        return ssl.run(REMOVED, RISING)
    kept = contextvars.Context().run(watched)
    assert kept["drawings"]["drew"]["made"] == {"line": N // 40}
    monkeypatch.setenv(R.ENV, "off")
    assert "made" not in contextvars.Context().run(watched)["drawings"]["drew"]


# ------------------------------------------------------------------------------------- at the chart's own depth
def _deep_rows(n=3000):
    rows = []
    for i in range(n):
        c = 10 + i * 0.08 - (30 if 2400 <= i < 2450 else 0)
        rows.append({"t": T0 - 4000 * DAY + i * DAY, "o": c, "h": c + 0.5, "l": c - 0.5, "c": c,
                     "v": 9000 if i in (5, 2300) else 1000})
    return rows


DEEP = _deep_rows()
#: the low of the first day on heavy volume, kept until a close below it (on the chart's 3,000 bars: the low of bar 5,
#: never broken; on the check's 1,500: a level of bar 2,300, broken in the dip)
FIRST_HEAVY = _program("const s = bar.state; "
                       "if (s.lv != null) { bar.line('g' + s.n, s.x, s.lv, bar.index, s.lv, {}); if (bar.close < s.lv) s.lv = null } "
                       "if (s.lv == null && !s.done && bar.volume > 5000) { s.n = (s.n || 0) + 1; s.lv = bar.low; s.x = bar.index; "
                       "s.done = true; bar.line('g' + s.n, s.x, s.lv, bar.index, s.lv, {}) } return { v: bar.close }")


@sandbox
def test_a_level_latched_on_the_charts_own_depth_is_found_from_the_deep_run(monkeypatch):
    from api.services import door_chart_depth as dcd
    monkeypatch.delenv(div.ENV, raising=False)
    monkeypatch.delenv(R.ENV, raising=False)
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: DEEP[-1500:])
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: DEEP[-cap:])
    ask = "Remember the low of the first heavy-volume day and draw it until price closes below it"
    verdict = REAL_VERIFY(FIRST_HEAVY, ask, CHART)
    assert verdict.facts.get("depth", {}).get("bars") == len(DEEP)        # the deep run's facts were adopted
    assert [f["code"] for f in R.findings(verdict.facts, FIRST_HEAVY, ask)] == [R.LATCHED]
    assert verdict.facts[R.FACT]["latched"][0]["x"] == 5 and verdict.facts[R.FACT]["bars"] == len(DEEP)
    monkeypatch.setenv(R.ENV, "off")                                      # off: the deep run's facts as #5987 had them
    off = REAL_VERIFY(FIRST_HEAVY, ask, CHART)
    assert R.FACT not in off.facts and off.facts["depth"]["bars"] == len(DEEP)
    assert dcd.CHART_BARS["D"] > len(DEEP)
