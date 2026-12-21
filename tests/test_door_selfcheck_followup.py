"""(2026-12-21, shortfall triage theme 1: 53 grade notes "follow-up parts never exercised") ON A FOLLOW-UP, EVERY PART THE
CHANGE ADDED OR ALTERED IS COUNTED AND SAID.

The check line of a follow-up named the first two markers of the whole program, touched by this turn or not, and said
nothing of a line, a level or a drawing the change added. `door_selfcheck_followup.with_changed_parts` runs the previous
program on the same bars, compares the two runs output by output, puts the changed markers first among the events, and
`changed_line` says every other changed part once."""
from __future__ import annotations

import datetime as dt

import pytest

from api.services import door_self_verify as dsv
from api.services import door_selfcheck_followup as fu
from api.services import script_server_lane as ssl
from tests.test_door_events_parts import model  # noqa: F401 -- fixture by name

REAL_VERIFY = dsv.verify_js
DAY = 86400
T0 = int(dt.datetime(2021, 1, 4, tzinfo=dt.timezone.utc).timestamp())
CHART = {"sym": "AAPL", "tf": "D"}
sandbox = pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")


def _bars(n=400):
    return [{"t": T0 + i * DAY, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.0 + (i % 7) * 0.1, "v": 100 + i} for i in range(n)]


def _program(outputs, returns, extra="", inputs="len: { type: 'int', default: 20, label: 'Length' }"):
    return ("indicator({ name: 'Averages', pane: 'price', inputs: { " + inputs + " }, outputs: { " + outputs + " }, "
            "compute(bar) { " + extra + " return { " + returns + " } } })")


FAST = "ma: { type: 'line', label: 'Average', color: '#2962ff' }"
UP = "up: { type: 'marker', label: 'Close above', color: '#26a69a' }"
FAST_R = "ma: bar.ta.sma('close', bar.input.len)"
UP_R = "up: bar.index % 40 === 5"
PRIOR = _program(f"{FAST}, {UP}", f"{FAST_R}, {UP_R}")
#: the follow-up: a second average, an exit marker, a level and a label on the last bar
ADDED = _program(
    f"{FAST}, {UP}, slow: {{ type: 'line', label: 'Slow average' }}, dn: {{ type: 'marker', label: 'Exit' }}, "
    "floor: { type: 'hline', price: 'lvl', label: 'Floor' }",
    f"{FAST_R}, {UP_R}, slow: bar.ta.sma('close', bar.input.slow), dn: bar.index % 60 === 9",
    extra="if (bar.isLast) bar.label('tag', bar.index, bar.high, 'now');",
    inputs="len: { type: 'int', default: 20, label: 'Length' }, slow: { type: 'int', default: 50, label: 'Slow length' }, "
           "lvl: { type: 'float', default: 10.3, label: 'Floor' }")
RESTYLED = PRIOR.replace("#2962ff", "#ff9800").replace("label: 'Average'", "label: 'Mean'")
LONGER = PRIOR.replace("default: 20", "default: 50")


@pytest.fixture
def bars(monkeypatch):
    rows = _bars()
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: rows[-260:])
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: rows[-cap:])
    return rows


def _checked(source, prior, ask="add a slow average, an exit marker, a floor level and a label"):
    return fu.with_changed_parts(dsv.verify_js(source, ask, CHART), source, prior)


@sandbox
def test_THE_CASE_every_part_a_follow_up_added_is_counted_and_said(bars):
    v = _checked(ADDED, PRIOR)
    assert v.ran and v.ok, (v.skipped, v.findings)
    parts = {p["key"]: p for p in v.facts["changed"]}
    assert set(parts) == {"slow", "dn", "floor", "__drawings"} and all(p["new"] for p in parts.values())
    assert parts["slow"]["kind"] == "line" and parts["slow"]["values"] == v.facts["bars"] - 49
    assert parts["dn"]["kind"] == "event" and parts["floor"] == {"key": "floor", "label": "Floor", "new": True,
                                                                  "kind": "level", "at": 10.3}
    assert parts["__drawings"]["count"] == 1 and parts["__drawings"]["kinds"] == ["label"]
    assert [e["key"] for e in v.facts["events"]] == ["dn", "up"]            # the changed marker first
    line = dsv.line_for(v)
    assert "`Exit` fired" in line and "`Close above` fired" in line
    assert "Checked on the same bars for this change: `Slow average` has a value on" in line
    assert "`Floor` is drawn at 10.30; 1 label is on the chart." in line
    assert line.count("`Exit`") == 1 and line.count("On the last") == 1


@sandbox
def test_THE_CASE_a_changed_length_is_a_changed_line_and_its_unchanged_marker_is_not_said_again(bars):
    v = _checked(LONGER, PRIOR, "make the average 50 long")
    assert [(p["key"], p["new"]) for p in v.facts["changed"]] == [("ma", False)]
    line = dsv.line_for(v)
    assert "for this change: `Average` has a value on" in line and line.count("`Close above`") == 1


@sandbox
@pytest.mark.parametrize("source, prior", [(RESTYLED, PRIOR), (PRIOR, PRIOR), (PRIOR, None), (PRIOR, ""), (PRIOR, 7)],
                         ids=["restyle", "unchanged", "first-build", "empty-prior", "odd-prior"])
def test_CONTROL_a_restyle_an_unchanged_program_and_a_first_build_say_nothing_more(bars, source, prior):
    plain = dsv.verify_js(source, "plot it", CHART)
    v = _checked(source, prior, "plot it")
    assert "changed" not in v.facts and dsv.line_for(v) == dsv.line_for(plain)


@sandbox
def test_CONTROL_bars_that_are_not_the_checks_own_leave_the_verdict_alone(bars, monkeypatch):
    v = dsv.verify_js(ADDED, "add them", CHART)
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: bars[-cap - 1:-1])     # a store one day behind
    assert "changed" not in fu.with_changed_parts(v, ADDED, PRIOR).facts
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: [])
    assert "changed" not in fu.with_changed_parts(v, ADDED, PRIOR).facts


@sandbox
def test_CONTROL_a_prior_program_that_cannot_run_or_a_check_with_a_finding_is_left_alone(bars):
    v = dsv.verify_js(ADDED, "add them", CHART)
    assert "changed" not in fu.with_changed_parts(v, ADDED, "indicator({ nope").facts
    found = dsv.Verdict(ran=True, facts=dict(v.facts), findings=[dsv.Finding("plots-empty", "slow", "s")])
    assert "changed" not in fu.with_changed_parts(found, ADDED, PRIOR).facts
    unread = dsv.Verdict(ran=True, facts={**v.facts, "unread": ["X"]})
    assert "changed" not in fu.with_changed_parts(unread, ADDED, PRIOR).facts
    slow = dsv.Verdict(ran=True, facts=dict(v.facts), seconds=fu.CHECK_TOO_SLOW_S + 1)
    assert "changed" not in fu.with_changed_parts(slow, ADDED, PRIOR).facts
    for odd in (None, 7, dsv.Verdict()):
        assert fu.with_changed_parts(odd, ADDED, PRIOR) is odd


def _run(columns, outputs, drawings=None, alerts=None, inputs=None):
    return {"meta": {"outputs": outputs, "inputs": inputs or {}}, "columns": columns,
            "drawings": drawings or {"count": 0, "kinds": [], "tables": []}, "alerts": alerts or {}}


def test_what_counts_as_changed():
    line, mark = {"type": "line", "label": "A"}, {"type": "marker", "label": "M"}
    old = _run({"a": [1.0, 2.0, None], "m": [0, 1, 0]}, {"a": line, "m": mark})
    assert fu.changed_parts(old, old, 3) == []
    # a value moved, a marker moved, an output that became another type, a hidden one never
    moved = _run({"a": [1.0, 2.5, None], "m": [1, 0, 0]}, {"a": line, "m": mark})
    assert [(p["key"], p["kind"], p["new"]) for p in fu.changed_parts(moved, old, 3)] == [("a", "line", False), ("m", "event", False)]
    retyped = _run({"a": [1.0, 2.0, None], "m": [0, 1, 0]}, {"a": {**line, "type": "histogram"}, "m": mark})
    assert [p["key"] for p in fu.changed_parts(retyped, old, 3)] == ["a"]
    hidden = _run({"a": [1.0, 2.0, None], "m": [0, 1, 0], "h": [1, 1, 1]}, {"a": line, "m": mark, "h": {**line, "hidden": True}})
    assert fu.changed_parts(hidden, old, 3) == []
    # drawings: more of them, another kind, another table; none drawn is the check's own finding, never a part
    drew = _run(old["columns"], old["meta"]["outputs"], {"count": 2, "kinds": ["line"], "tables": []})
    assert fu.changed_parts(drew, old, 3)[0]["kind"] == "drawings" and fu.changed_parts(drew, drew, 3) == []
    assert fu.changed_parts(old, drew, 3) == []
    # the alert: other bars, or one more call in the source
    rang = _run(old["columns"], old["meta"]["outputs"], alerts={1: ["x"]})
    assert [p["kind"] for p in fu.changed_parts(rang, old, 3)] == ["alert"]
    assert [p["kind"] for p in fu.changed_parts(old, old, 3, "a; bar.alert('x')", "a")] == ["alert"]
    assert fu.changed_parts(old, old, 3, "a // bar.alert('x')", "a") == []
    # a level: the default of the setting it names
    level = lambda at: _run({}, {"l": {"type": "hline", "price": "lvl", "label": "L"}}, inputs={"lvl": {"default": at}})  # noqa: E731
    assert fu.changed_parts(level(2.0), level(2.0), 3) == [] and fu.changed_parts(level(3.0), level(2.0), 3)[0]["at"] == 3.0
    assert fu.changed_parts(None, old, 3) == [] and fu.changed_parts(old, None, 3) == []


FACTS = {"sym": "AAPL", "tf": "D", "bars": 1500, "to": "2026-12-11", "lines": 2,
         "events": [{"key": "a", "label": "Buy", "count": 4, "on": 4, "last": "3 Dec"},
                    {"key": "b", "label": "Sell", "count": 5, "on": 5, "last": "1 Dec"},
                    {"key": "c", "label": "Exit", "count": 0, "on": 0, "last": None},
                    {"key": "d", "label": "Trend", "count": 9, "on": 800, "last": "11 Dec"}]}


def _part(key, kind, **kw):
    label = next((e["label"] for e in FACTS["events"] if e["key"] == key), key.title())
    return {"key": key, "label": label, "kind": kind, "new": True, **kw}


def test_the_sentence_says_each_changed_part_the_line_has_not_named():
    facts = {**FACTS, "changed": [_part("a", "event"), _part("c", "event"), _part("d", "event"),
                                   _part("slow", "line", values=1451, last=187.2),
                                   _part("floor", "level", at=1.2)]}
    assert fu.changed_line(facts) == ("Checked on the same bars for this change: `Exit` has not fired; "
                                      "`Trend` is on for 800 bars; `Slow` has a value on 1,451 bars (newest 187.20); and 1 more.")
    alone = {**FACTS, "events": [], "changed": [_part("slow", "line", values=1451, last=187.2)]}
    assert fu.changed_line(alone) == ("On the last 1500 daily bars, ending 11 Dec, from this change: "
                                      "`Slow` has a value on 1,451 bars (newest 187.20).")
    assert reply_claims_door_line(fu.changed_line(alone))
    assert dsv.member_safe(fu.changed_line(facts))
    assert reply_claims_door_line(fu.changed_line(facts))


def reply_claims_door_line(line):
    from api.services import reply_claims
    return bool(reply_claims.DOOR_LINE.match(line))


def test_drawings_are_said_by_their_kind():
    said = lambda **kw: fu._said({"key": "__drawings", "label": "", "kind": "drawings", "new": True, **kw}, FACTS)  # noqa: E731
    assert said(count=1, kinds=["label"]) == "1 label is on the chart"
    assert said(count=12, kinds=["label"]) == "12 labels are on the chart"
    assert said(count=1, kinds=["box"]) == "1 box is on the chart" and said(count=3, kinds=["box"]) == "3 boxes are on the chart"
    assert said(count=7, kinds=["label", "line", "polyline"]) == "7 drawings are on the chart (labels, lines)"
    assert said(count=2, kinds=[]) == "2 drawings are on the chart"


def test_CONTROL_the_sentence_is_silent_when_there_is_nothing_more_to_say():
    assert fu.changed_line({**FACTS, "changed": [_part("a", "event"), _part("b", "event")]}) is None   # both named above
    assert fu.changed_line(FACTS) is None and fu.changed_line({**FACTS, "changed": []}) is None
    assert fu.changed_line({**FACTS, "changed": [_part("x", "line", values=0)]}) is None              # the check's finding
    assert fu.changed_line({**FACTS, "quiet": "q", "changed": [_part("c", "event")]}) is None
    assert fu.changed_line(None) is None and fu.changed_line({"changed": [_part("c", "event")]}) is None


def test_changed_markers_go_first_and_an_asked_alert_stays_first():
    alert = {"key": "__alert", "label": "Alert", "count": 1}
    assert [e["key"] for e in fu._events_first(FACTS["events"], ["c"])] == ["c", "a", "b", "d"]
    assert [e["key"] for e in fu._events_first([alert] + FACTS["events"], ["c"])] == ["__alert", "c", "a", "b", "d"]
    assert [e["key"] for e in fu._events_first(FACTS["events"] + [alert], ["__alert"])] == ["__alert", "a", "b", "c", "d"]


@sandbox
def test_THE_TURN_a_follow_up_reply_names_what_the_change_added(model, bars, monkeypatch):  # noqa: F811
    from api.services import script_js_conversation as sjs
    monkeypatch.setattr(dsv, "verify_js", REAL_VERIFY)
    model["answers"].append({"disposition": "script", "name": "Averages", "source": ADDED,
                             "reply": "Added a slow average, an exit marker, a floor level and a label on the newest bar."})
    out = sjs.js_turn("add a slow average, an exit marker, a floor level and a label", user_id="u1", chart=CHART,
                      cap_usd=3.0, calls=[], revision=0, contract_id="uct.authoring.patch/1", trace={},
                      prior={"source": PRIOR, "name": "Averages"})
    assert out["ok"] and out["script"]["source"] == ADDED
    assert "for this change: `Slow average` has a value on" in out["reply"] and "`Exit` fired" in out["reply"]
    assert [p["key"] for p in out["verified"]["changed"]] == ["slow", "dn", "floor", "__drawings"]


@sandbox
def test_CONTROL_THE_TURN_a_first_build_of_the_same_program_says_no_such_thing(model, bars, monkeypatch):  # noqa: F811
    from api.services import script_js_conversation as sjs
    monkeypatch.setattr(dsv, "verify_js", REAL_VERIFY)
    model["answers"].append({"disposition": "script", "name": "Averages", "source": ADDED,
                             "reply": "Plots two averages, an entry and an exit marker, a floor level and a label."})
    out = sjs.js_turn("two averages with entry and exit markers, a floor and a label", user_id="u1", chart=CHART,
                      cap_usd=3.0, calls=[], revision=0, contract_id="uct.authoring.patch/1", trace={})
    assert out["ok"] and "this change" not in out["reply"] and "changed" not in (out.get("verified") or {})
