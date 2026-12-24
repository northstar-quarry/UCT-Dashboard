"""(2026-12-21, shortfall triage theme 1: 53 grade notes "follow-up parts never exercised") ON A FOLLOW-UP, EVERY PART THE
CHANGE ADDED OR ALTERED IS CHECKED, AND ONLY A PART THAT IS NOT WORKING IS SAID.

`door_selfcheck_followup.with_changed_parts` runs the previous program on the same bars, compares the two runs output by
output, marks each changed part as working or not, and puts the changed markers first among the events (those not
working first of all). The first cut of this said every changed part ("`Level band` has a value on 260 bars (newest
70.00)", "Checked on the same bars for this change: 6 labels are on the chart"); two rig drives read worse for it, so a
part that works now says nothing, and one that does not is said once, in a sentence that carries its own bars."""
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
#: what no reply may hold of a part that works: this check's own arithmetic, or a sentence that leans on another
NEVER_SAID = ("has a value on", "(newest", "same bars", " are on the chart", " is on the chart", "is drawn at",
              "for this change", "from this change")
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
def test_THE_CASE_every_part_a_follow_up_added_is_checked_and_a_working_part_says_nothing(bars):
    plain = dsv.line_for(dsv.verify_js(ADDED, "add a slow average, an exit marker, a floor level and a label", CHART))
    v = _checked(ADDED, PRIOR)
    assert v.ran and v.ok, (v.skipped, v.findings)
    parts = {p["key"]: p for p in v.facts["changed"]}
    assert set(parts) == {"slow", "dn", "floor", "__drawings"} and all(p["new"] and p["ok"] for p in parts.values())
    assert parts["slow"]["kind"] == "line" and parts["slow"]["values"] == v.facts["bars"] - 49
    assert parts["dn"]["kind"] == "event" and parts["dn"]["on"] > 0
    assert parts["floor"] == {"key": "floor", "label": "Floor", "new": True, "kind": "level", "at": 10.3, "ok": True}
    assert parts["__drawings"]["count"] == 1 and parts["__drawings"]["kinds"] == ["label"]
    assert [e["key"] for e in v.facts["events"]] == ["dn", "up"]            # the changed marker first
    line = dsv.line_for(v)
    assert "`Exit` fired" in line and "`Close above` fired" in line and line.index("`Exit`") < line.index("`Close above`")
    assert not [w for w in NEVER_SAID if w in line], line
    assert "`Slow average`" not in line and "`Floor`" not in line and " label" not in line
    # the line is the check's own, with this turn's marker named first: nothing is added to it
    lead = plain.split("`")[0]
    clauses = lambda text: sorted(text[len(lead):].rstrip(".").split("; "))  # noqa: E731
    assert line.startswith(lead) and clauses(line) == clauses(plain) and line != plain
    assert line.count("`Exit`") == 1 and line.count("On the last") == 1 and fu.changed_line(v.facts) is None


#: the same follow-up, with an exit that can never fire (beside an entry that fires a few times only: the check's own
#: `never-fires` finding needs ten fires beside a silent marker)
RARE_PRIOR = PRIOR.replace("bar.index % 40 === 5", "bar.index % 150 === 5")
SILENT_EXIT = ADDED.replace("bar.index % 40 === 5", "bar.index % 150 === 5").replace("dn: bar.index % 60 === 9", "dn: bar.close < 0")
#: ...and with the same exit beside an entry that fires often: the check's own finding
BUSY_PRIOR = PRIOR.replace("bar.index % 40 === 5", "bar.index % 10 === 5")
SILENT_EXIT_BUSY = ADDED.replace("bar.index % 40 === 5", "bar.index % 10 === 5").replace("dn: bar.index % 60 === 9", "dn: bar.close < 0")


@sandbox
def test_THE_CASE_an_added_marker_that_never_fires_is_said_first_and_once(bars):
    v = _checked(SILENT_EXIT, RARE_PRIOR)
    assert v.ran and v.ok, (v.skipped, v.findings)
    parts = {p["key"]: p for p in v.facts["changed"]}
    assert parts["dn"]["ok"] is False and parts["dn"]["on"] == 0 and parts["slow"]["ok"] and parts["floor"]["ok"]
    assert [e["key"] for e in v.facts["events"]][0] == "dn"
    line = dsv.line_for(v)
    assert line.startswith("On the last ") and "`Exit` has not fired" in line and line.count("`Exit`") == 1
    assert not [w for w in NEVER_SAID if w in line], line
    assert fu.changed_line(v.facts) is None                                 # the check's line has said it: not twice


@sandbox
def test_THE_CASE_an_added_marker_silent_beside_busy_ones_is_still_the_checks_own_finding(bars):
    """The failing part goes to the repair (and is said by `off_line`) exactly as on a first build: this module does
    not stand between a finding and its repair."""
    v = _checked(SILENT_EXIT_BUSY, BUSY_PRIOR)
    assert [(f.code, f.key) for f in v.findings] == [("never-fires", "dn")] and "changed" not in v.facts
    assert "`Exit` never fired" in dsv.line_for(v) and "`Exit`" in dsv.repair_note(v.facts, v.findings)


@sandbox
def test_THE_CASE_a_changed_length_is_a_changed_line_and_nothing_is_said_of_it(bars):
    plain = dsv.line_for(dsv.verify_js(LONGER, "make the average 50 long", CHART))
    v = _checked(LONGER, PRIOR, "make the average 50 long")
    assert [(p["key"], p["new"], p["ok"]) for p in v.facts["changed"]] == [("ma", False, True)]
    assert dsv.line_for(v) == plain and "`Average`" not in plain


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
    part = {"key": key, "label": label, "kind": kind, "new": True, **kw}
    return {**part, "ok": fu.works(part)}


def reply_claims_door_line(line):
    from api.services import reply_claims
    return bool(reply_claims.DOOR_LINE.match(line))


#: (the dock's side of the same sentence: `dockText.followupCheck.test.js` holds this text, and that the dock keeps it whole)
SILENT_ARROW_SAID = "On the last 1500 daily bars, ending 11 Dec, from this change: `Stop out` has not fired."


def test_a_part_that_is_not_working_and_that_the_line_has_not_named_is_said_in_one_sentence_with_its_own_bars():
    # an arrow and a bar colour are no event of the check's line; a line of another type than the check's own may be blank
    arrow = {**FACTS, "changed": [_part("stop", "event", on=0, label="Stop out")]}
    assert fu.changed_line(arrow) == SILENT_ARROW_SAID
    several = {**FACTS, "changed": [_part("stop", "event", on=0, label="Stop out"), _part("slow", "line", values=0),
                                    _part("tint", "event", on=0, colours=True, label="Trend tint"),
                                    _part("__alert", "alert", on=0, label="Alert"), _part("x", "line", values=0, label="Other")]}
    said = fu.changed_line(several)
    assert said == ("On the last 1500 daily bars, ending 11 Dec, from this change: `Stop out` has not fired; `Slow` has no "
                    "value on any bar; `Trend tint` has not coloured a bar; and 2 more parts of it did nothing.")
    for line in (fu.changed_line(arrow), said):
        assert reply_claims_door_line(line) and dsv.member_safe(line) and "same bars" not in line
    # a name the member would not say is never said: the part is said by what it is
    raw = {**FACTS, "changed": [_part("x", "event", on=0, label="close_gt_sma(20)"), _part("y", "line", values=0, label="a_b")]}
    assert fu.changed_line(raw) == ("On the last 1500 daily bars, ending 11 Dec, from this change: a marker it added has "
                                    "not fired; a line it added has no value on any bar.")
    # the alert, when the line's two events are others
    alert = {**FACTS, "events": FACTS["events"] + [{"key": "__alert", "label": "Alert", "count": 0, "on": 0, "last": None,
                                                     "unmarked": True}],
             "changed": [_part("__alert", "alert", on=0, label="Alert")]}
    assert fu.changed_line(alert) == "On the last 1500 daily bars, ending 11 Dec, from this change: the alert has not fired."
    # the whole line: the check's own sentence, then this one, each with its bars
    whole = dsv.line_for(dsv.Verdict(ran=True, facts=arrow))
    assert whole.endswith(SILENT_ARROW_SAID) and whole.count("`Stop out`") == 1


@pytest.mark.parametrize("part", [
    _part("slow", "line", values=1451, last=187.2), _part("band", "line", values=260, last=70.0),
    _part("flag", "line", values=1500, last=0), _part("floor", "level", at=1.2),
    {"key": "__drawings", "label": "", "kind": "drawings", "new": True, "count": 6, "kinds": ["label"], "rows": 0, "ok": True},
    _part("a", "event", on=4), _part("d", "event", on=800), _part("__alert", "alert", on=13, label="Alert"),
    _part("__alert", "alert", on=0, live_only=True, label="Alert")],
    ids=["line", "fill", "zero-now", "level", "drawings", "marker", "state", "alert", "alert-where-the-chart-ends"])
def test_CONTROL_a_part_that_works_is_never_said(part):
    """The rig's own notes: "`Level band` has a value on 260 bars (newest 70.00)", "(newest 0)", "6 labels are on the
    chart" (the member's chart, which calculates on more bars, drew 12)."""
    assert part["ok"] and fu.changed_line({**FACTS, "changed": [part]}) is None
    with_part = dsv.line_for(dsv.Verdict(ran=True, facts={**FACTS, "changed": [part]}))
    assert with_part == dsv.line_for(dsv.Verdict(ran=True, facts=dict(FACTS)))
    assert not [w for w in NEVER_SAID if w in with_part]


def test_CONTROL_a_silent_part_the_line_has_already_named_is_not_said_again():
    # `Exit` is the line's third marker and silent: the check says so itself (`SILENT_MARKS_SAID`)
    third = {**FACTS, "changed": [_part("c", "event", on=0)]}
    assert "`Exit` has not fired" in dsv.verified_line(FACTS) and fu.changed_line(third) is None
    assert dsv.line_for(dsv.Verdict(ran=True, facts=third)).count("`Exit`") == 1
    # the alert, named by the line; the one unnamed event of a run ("it has not fired"); a quiet signal
    alert = {**FACTS, "events": [{"key": "__alert", "label": "Alert", "count": 0, "on": 0, "last": None, "unmarked": True}],
             "changed": [_part("__alert", "alert", on=0, label="Alert")]}
    assert "`Alert` has not fired" in dsv.verified_line(alert) and fu.changed_line(alert) is None
    lone = {**FACTS, "events": [{"key": "x", "label": "close_gt_sma(20)", "count": 0, "on": 0, "last": None}],
            "changed": [_part("x", "event", on=0, label="close_gt_sma(20)")]}
    assert "it has not fired" in dsv.verified_line(lone) and fu.changed_line(lone) is None
    quiet = {**FACTS, "quiet": "`Exit` never fired in the 17 sessions checked", "changed": [_part("c", "event", on=0)]}
    assert fu.changed_line(quiet) is None
    # ...and one it has NOT named is still said under a quiet line
    other = {**quiet, "changed": [_part("stop", "event", on=0, label="Stop out")]}
    assert fu.changed_line(other) == SILENT_ARROW_SAID


def test_CONTROL_the_sentence_is_silent_when_there_is_nothing_to_say():
    assert fu.changed_line(FACTS) is None and fu.changed_line({**FACTS, "changed": []}) is None
    assert fu.changed_line(None) is None and fu.changed_line({"changed": [_part("c", "event", on=0)]}) is None
    assert fu.changed_line({**FACTS, "changed": ["odd", 7]}) is None


def test_which_parts_work():
    assert fu.works({"kind": "line", "values": 3}) and not fu.works({"kind": "line", "values": 0})
    assert fu.works({"kind": "event", "on": 1}) and not fu.works({"kind": "event", "on": 0})
    assert fu.works({"kind": "alert", "on": 2}) and not fu.works({"kind": "alert", "on": 0})
    assert fu.works({"kind": "alert", "on": 0, "live_only": True})         # cannot fire on a finished bar: not judged
    assert fu.works({"kind": "level", "at": 1.0}) and fu.works({"kind": "drawings", "count": 1})
    line, mark = {"type": "line", "label": "A"}, {"type": "marker", "label": "M"}
    old = _run({"a": [1.0, 2.0, None], "m": [0, 1, 0]}, {"a": line, "m": mark})
    gone = _run({"a": [None, None, None], "m": [0, 0, 0], "c": [0, 0, 0]},
                {"a": {**line, "type": "fill"}, "m": mark, "c": {"type": "barcolor", "label": "C"}})
    assert [(p["key"], p["kind"], p["ok"]) for p in fu.changed_parts(gone, old, 3)] == [
        ("a", "line", False), ("m", "event", False), ("c", "event", False)]
    assert fu.changed_parts(gone, old, 3)[2].get("colours") is True
    # the alert: one the program can make on a finished bar and did not, and one made only where the chart ends
    silent = fu.changed_parts(old, old, 3, "a; if (x) bar.alert('x')", "a")[0]
    live = fu.changed_parts(old, old, 3, "a; if (bar.isLast) bar.alert('x')", "a")[0]
    assert (silent["ok"], live["ok"], live.get("live_only")) == (False, True, True)


def test_changed_markers_go_first_and_an_asked_alert_stays_first():
    alert = {"key": "__alert", "label": "Alert", "count": 1}
    assert [e["key"] for e in fu._events_first(FACTS["events"], ["c"])] == ["c", "a", "b", "d"]
    assert [e["key"] for e in fu._events_first([alert] + FACTS["events"], ["c"])] == ["__alert", "c", "a", "b", "d"]
    assert [e["key"] for e in fu._events_first(FACTS["events"] + [alert], ["__alert"])] == ["__alert", "a", "b", "c", "d"]
    # among the changed ones, those that are not working come first: the line's two names then include them
    assert [e["key"] for e in fu._events_first(FACTS["events"], ["a", "b", "c"], ["c"])] == ["c", "a", "b", "d"]
    assert [e["key"] for e in fu._events_first(FACTS["events"], ["a"], ["c"])] == ["a", "b", "c", "d"]   # silent, not changed


def _turn(model, monkeypatch, source, prior, reply):
    from api.services import script_js_conversation as sjs
    monkeypatch.setattr(dsv, "verify_js", REAL_VERIFY)
    model["answers"].append({"disposition": "script", "name": "Averages", "source": source, "reply": reply})
    return sjs.js_turn("add a slow average, an exit marker, a floor level and a label", user_id="u1", chart=CHART,
                       cap_usd=3.0, calls=[], revision=0, contract_id="uct.authoring.patch/1", trace={},
                       prior={"source": prior, "name": "Averages"})


@sandbox
def test_THE_TURN_a_follow_up_checks_what_the_change_added_and_the_reply_names_this_turns_marker(model, bars, monkeypatch):  # noqa: F811
    out = _turn(model, monkeypatch, ADDED, PRIOR, "Added a slow average, an exit marker, a floor level and a label on the newest bar.")
    assert out["ok"] and out["script"]["source"] == ADDED
    assert [(p["key"], p["ok"]) for p in out["verified"]["changed"]] == [("slow", True), ("dn", True), ("floor", True),
                                                                         ("__drawings", True)]
    # (2026-12-23) the count is routine: on the answer (`verified.line`), never in the reply (`door_reply_lines`)
    assert "`Exit` fired" in out["verified"]["line"] and "Exit fired" not in out["reply"]
    assert not [w for w in NEVER_SAID if w in out["reply"]], out["reply"]
    assert not [w for w in NEVER_SAID if w in (out["verified"]["line"] or "")]


@sandbox
def test_THE_TURN_a_follow_up_whose_added_marker_never_fires_says_so_once(model, bars, monkeypatch):  # noqa: F811
    out = _turn(model, monkeypatch, SILENT_EXIT, RARE_PRIOR, "Added a slow average, an exit marker, a floor level and a label.")
    assert out["ok"] and out["script"]["source"] == SILENT_EXIT
    assert dict((p["key"], p["ok"]) for p in out["verified"]["changed"])["dn"] is False
    assert out["reply"].count("Exit has not fired") == 1 and "On the last " in out["reply"]   # (2026-12-23) plain
    assert not [w for w in NEVER_SAID if w in out["reply"]], out["reply"]


@sandbox
def test_CONTROL_THE_TURN_a_first_build_of_the_same_program_says_no_such_thing(model, bars, monkeypatch):  # noqa: F811
    from api.services import script_js_conversation as sjs
    monkeypatch.setattr(dsv, "verify_js", REAL_VERIFY)
    model["answers"].append({"disposition": "script", "name": "Averages", "source": ADDED,
                             "reply": "Plots two averages, an entry and an exit marker, a floor level and a label."})
    out = sjs.js_turn("two averages with entry and exit markers, a floor and a label", user_id="u1", chart=CHART,
                      cap_usd=3.0, calls=[], revision=0, contract_id="uct.authoring.patch/1", trace={})
    assert out["ok"] and "this change" not in out["reply"] and "changed" not in (out.get("verified") or {})
    assert not [w for w in NEVER_SAID if w in out["reply"]], out["reply"]
