"""(2026-12-24) `door_last_bar_drawing`: a drawing a program makes only on the newest bar, that the newest bar never reaches
because the chart's newest bar is outside the regular session and the program returns on such bars first. ONE repair
while a call fits, else one plain sentence; never for a drawing behind any other condition.

Every program and bar series here is this file's own (small, synthetic)."""
from __future__ import annotations

import datetime as dt
from zoneinfo import ZoneInfo

import pytest

from api.services import definition_conversation as dconv
from api.services import door_last_bar_drawing as L
from api.services import door_self_verify as dsv
from api.services import reply_claims
from api.services import script_server_lane as ssl
from tests.test_door_events_parts import model  # noqa: F401 -- fixture by name
from tests.test_member_words_are_plain import not_plain

REAL_VERIFY = dsv.verify_js
ET = ZoneInfo("America/New_York")
CHART = {"sym": "AAPL", "tf": "5"}
sandbox = pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")


def _session_bars(last="19:55", days=(1, 2, 3, 4, 5, 8)):
    """Five-minute bars 04:00 to 20:00 ET on six June 2026 weekdays, the last day cut after ``last``."""
    out, i = [], 0
    for n, day in enumerate(days):
        t = dt.datetime(2026, 6, day, 4, 0, tzinfo=ET)
        while t.hour < 20:
            if n == len(days) - 1 and t.strftime("%H:%M") > last:
                break
            p = 100 + (i % 37) * 0.1
            out.append({"t": int(t.timestamp()), "o": p, "h": p + 0.5, "l": p - 0.5, "c": p + 0.2, "v": 1000 + i})
            t += dt.timedelta(minutes=5)
            i += 1
    return out


AFTER_HOURS = _session_bars("19:55")
IN_SESSION = _session_bars("15:55")


def _program(body, param="b"):
    return ("indicator({ name: 'Session range', pane: 'price', inputs: {}, "
            "outputs: { m: { type: 'line', label: 'Mid' } }, compute(" + param + ") { " + body + " } })")


#: a label at the session's high on its session bars: the build has labels on the chart (a count by kind sees one)
_MARK = "if (s.minute === null || s.regular) b.label('hi', b.index, st.hi, 'High', {}); "
_KEEP = ("const st = b.state; if (st.d !== s.day) { st.d = s.day; st.hi = b.high; st.lo = b.low } "
         "else { st.hi = Math.max(st.hi, b.high); st.lo = Math.min(st.lo, b.low) }; const m = (st.hi + st.lo) / 2; " + _MARK)
_OUT = "if (s.minute !== null && !s.regular) return { m: null }; "
_SAY = "b.label('now', b.index, m, 'Range ' + (st.hi - st.lo).toFixed(2), {})"

#: the session's range kept on its bars; a readout on the newest bar, written AFTER the return for out-of-session bars
AFTER_RETURN = _program("const s = b.session; " + _OUT + _KEEP + "if (b.isLast) " + _SAY + "; return { m }")
#: the same readout in a block
IN_A_BLOCK = _program("const s = b.session; " + _OUT + _KEEP + "if (b.isLast) { const r = 1; " + _SAY + " }; return { m }")
#: the repair: the state is kept on session bars only, and the readout is drawn on the newest bar whatever its session
BEFORE_RETURN = _program("const s = b.session; const st = b.state; "
                         "if (s.minute === null || s.regular) { if (st.d !== s.day) { st.d = s.day; st.hi = b.high; "
                         "st.lo = b.low } else { st.hi = Math.max(st.hi, b.high); st.lo = Math.min(st.lo, b.low) } }; "
                         "const m = (st.hi + st.lo) / 2; " + _MARK + "if (b.isLast) " + _SAY + "; "
                         "if (s.minute !== null && !s.regular) return { m: null }; return { m }")
#: a readout behind another condition too: it may simply not occur
GATED = _program("const s = b.session; " + _OUT + _KEEP + "if (b.isLast && st.hi - st.lo > 1e9) " + _SAY
                 + "; return { m }")
#: ...or behind a condition inside the block
NESTED = _program("const s = b.session; " + _OUT + _KEEP + "if (b.isLast) { if (st.hi - st.lo > 1e9) " + _SAY
                  + " }; return { m }")
#: a readout the program never reaches on any bar: not the newest bar's session, so not this finding
NEVER = _program("const s = b.session; if (b.index >= 0) return { m: null }; " + _KEEP + "if (b.isLast) " + _SAY
                 + "; return { m }")
#: a label with an id built in code: not a readout this can name
BUILT_ID = AFTER_RETURN.replace("b.label('now',", "b.label('now' + s.day,")
ASK = "Show today's regular-session range in a label on the newest bar"


@pytest.fixture
def bars(monkeypatch):
    monkeypatch.delenv(L.ENV, raising=False)
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: AFTER_HOURS)
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: AFTER_HOURS[-cap:])
    return AFTER_HOURS


def _checked(source, rows=AFTER_HOURS, chart=CHART):
    return REAL_VERIFY(source, ASK, chart, bars=list(rows))


# ------------------------------------------------------------------------------------------------ the source
@pytest.mark.parametrize("source, param", [(AFTER_RETURN, "b"), (IN_A_BLOCK, "b"),
                                           (AFTER_RETURN.replace("b.", "bar.").replace("compute(b)", "compute(bar)"), "bar")])
def test_a_drawing_made_only_on_the_newest_bar_is_read_off_the_code(source, param):
    assert L.last_bar_drawings(source) == [("label", "now")]


@pytest.mark.parametrize("source", [GATED, NESTED, BUILT_ID, BEFORE_RETURN.replace("b.isLast", "b.index > 3"),
                                    AFTER_RETURN.replace("if (b.isLast) ", "b.isLast ? 0 : ")])
def test_CONTROL_a_drawing_behind_any_other_condition_or_with_a_built_id_is_not(source):
    assert L.last_bar_drawings(source) == []


# ------------------------------------------------------------------------------------------------ the fact
@sandbox
@pytest.mark.parametrize("source", [AFTER_RETURN, IN_A_BLOCK])
def test_a_readout_the_after_hours_newest_bar_never_reaches_is_found(bars, source):
    got = _checked(source).facts.get(L.FACT)
    assert got == {"drawings": [{"k": "label", "id": "now"}], "newest": "19:55", "session_last": "15:55"}
    assert L.findings({L.FACT: got}) == [{"code": "last-bar-unseen", "drawings": got["drawings"]}]


@sandbox
@pytest.mark.parametrize("source, rows, chart, why", [
    (BEFORE_RETURN, AFTER_HOURS, CHART, "drawn before the return: on the chart"),
    (AFTER_RETURN, IN_SESSION, CHART, "the newest bar is a session bar: drawn"),
    (GATED, AFTER_HOURS, CHART, "behind another condition: may simply not occur"),
    (NESTED, AFTER_HOURS, CHART, "behind a condition inside the block"),
    (NEVER, AFTER_HOURS, CHART, "not drawn on the session bars either: not this cause"),
    (BUILT_ID, AFTER_HOURS, CHART, "an id built in code"),
    (AFTER_RETURN, AFTER_HOURS, {"sym": "AAPL", "tf": "D"}, "not an intraday chart"),
])
def test_CONTROL_no_fact(bars, source, rows, chart, why):
    assert L.FACT not in _checked(source, rows, chart).facts, why


@sandbox
def test_the_repair_names_the_drawing_and_the_reason_and_the_sentence_is_plain_and_UCTs_own(bars):
    verdict = _checked(AFTER_RETURN)
    note = L.repair_note(verdict.facts)
    assert note.startswith("[js:last-bar] The program draws `label('now', ...)` only on the newest bar")
    assert "newest bar, 19:55 ET, is outside the regular session" in note and "15:55 ET, it is drawn" in note
    line = L.said_line(verdict.facts)
    assert line == (f"{dsv._checked_on(verdict.facts)}the label it draws on the newest bar is not on the chart: that bar "
                    "(19:55 ET) is outside the regular session, and the script stops before drawing it there.")
    assert not not_plain(line) and reply_claims.DOOR_LINE.match(line)
    trace = {}
    said = L.with_said("It labels the range.", verdict, trace)
    assert said == f"It labels the range. {line}" and trace == {"last_bar_said": True}
    assert L.with_said(said, verdict) == said                       # once


def test_only_the_doors_check_keeps_the_ids(monkeypatch):
    from api.services import door_in_view
    rows = [{"kind": "label", "id": "now"}, {"kind": "line", "id": 7}]
    # another test in the same process may have left the door's watch on in this context: state it, do not assume it
    monkeypatch.setattr(door_in_view, "watching", lambda: False)
    assert L.alive_ids(rows) is None                                # an alert's or a scan's run: nothing kept
    monkeypatch.setattr(door_in_view, "watching", lambda: True)
    assert L.alive_ids(rows) == ["7", "now"]
    assert L.alive_ids(rows * (L.IDS_MAX // 2 + 1)) is None         # too many to list whole: nothing said


# ------------------------------------------------------------------------------------------------------- the turn
def _turn(model, monkeypatch, answers, trace):  # noqa: F811
    from api.services import script_js_conversation as sjs
    monkeypatch.setattr(dsv, "verify_js", REAL_VERIFY)
    model["answers"] += [{"disposition": "script", "name": "Session range", "source": source,
                          "reply": "A label on the newest bar shows today's range."} for source in answers]
    return sjs.js_turn(ASK, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace)


@sandbox
def test_THE_TURN_the_finding_takes_exactly_one_repair_and_the_fixed_build_ships(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [AFTER_RETURN, BEFORE_RETURN], trace)
    assert out["ok"] and out["script"]["source"] == BEFORE_RETURN and len(model["messages"]) == 2
    assert trace["js"]["last_bar_repaired"] is True and "last_bar_said" not in trace["js"]
    assert "[js:last-bar]" in str(model["messages"][1][-1]["content"])
    assert "js:last_bar_repaired" in dconv.routes_of(trace)


@sandbox
def test_THE_TURN_with_no_call_left_the_build_ships_with_the_sentence(model, bars, monkeypatch):  # noqa: F811
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *a, **k: False)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *a, **k: False)
    trace = {}
    out = _turn(model, monkeypatch, [AFTER_RETURN], trace)
    assert out["ok"] and out["script"]["source"] == AFTER_RETURN and len(model["messages"]) == 1
    assert trace["js"]["last_bar_said"] is True and "last_bar_repaired" not in trace["js"]
    assert out["reply"].count(L.said_line(out["verified"])) == 1
    assert "js:last_bar_said" in dconv.routes_of(trace)


@sandbox
def test_THE_TURN_a_repair_that_does_not_move_it_ships_with_the_sentence_and_no_second_repair(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [AFTER_RETURN, IN_A_BLOCK, BEFORE_RETURN], trace)
    assert len(model["messages"]) == 2 and out["script"]["source"] in (AFTER_RETURN, IN_A_BLOCK)
    assert trace["js"]["last_bar_repaired"] is True and trace["js"]["last_bar_said"] is True
    assert out["reply"].count(L.said_line(out["verified"])) == 1


@sandbox
def test_THE_TURN_CONTROL_a_readout_on_the_chart_takes_no_repair_and_no_sentence(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [BEFORE_RETURN, AFTER_RETURN], trace)
    assert out["script"]["source"] == BEFORE_RETURN and len(model["messages"]) == 1
    assert "last_bar_repaired" not in trace["js"] and "last_bar_said" not in trace["js"]


# --------------------------------------------------------------------------------------------- the kill switch
@sandbox
@pytest.mark.parametrize("source", [AFTER_RETURN, BEFORE_RETURN, GATED])
def test_KILL_SWITCH_off_is_the_check_as_it_was(bars, monkeypatch, source):
    on = _checked(source)
    monkeypatch.setenv(L.ENV, "off")
    off = _checked(source)
    assert L.FACT not in off.facts and L.findings(off.facts) == [] and L.repair_note(on.facts) is None
    assert off.facts == {k: v for k, v in on.facts.items() if k != L.FACT}
    assert [f.code for f in off.findings] == [f.code for f in on.findings]


@sandbox
def test_THE_TURN_KILL_SWITCH_off_is_the_turn_as_it_was(model, bars, monkeypatch):  # noqa: F811
    monkeypatch.setenv(L.ENV, "off")
    trace = {}
    out = _turn(model, monkeypatch, [AFTER_RETURN, BEFORE_RETURN], trace)
    assert out["script"]["source"] == AFTER_RETURN and len(model["messages"]) == 1
    assert "last_bar_repaired" not in trace["js"] and "last_bar_said" not in trace["js"]
