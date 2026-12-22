"""(2026-12-21, rig grades on M028, N118, N158: "an alert added in a follow-up is never shown firing") A PROGRAM'S ALERT IS
ALWAYS COUNTED, AND SAID FIRST WHEN IT IS WHAT THE MEMBER ASKED FOR.

The check line named the alert only when it fired on the bars read (`_alert_event`), and the check reads one year unless
something else sends it to the chart's longer history. A program that calls `bar.alert(` and fired none is counted on
the longer history, said as "`Alert` has not fired" when it still fired none, and put first among the events when the
ask names an alert."""
import datetime as dt

import pytest

from api.services import door_self_verify as dsv

DAY = 86400
T0 = int(dt.datetime(2021, 1, 4, tzinfo=dt.timezone.utc).timestamp())
quickjs = pytest.mark.skipif(not __import__("importlib").util.find_spec("quickjs"), reason="quickjs not installed")


def _bars(n):
    return [{"t": T0 + i * DAY, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.0 + (i % 7) * 0.1, "v": 100 + i} for i in range(n)]


FACTS = {"sym": "AAPL", "tf": "D", "bars": 1500, "to": "2026-12-11", "lines": 1,
         "events": [{"key": "up", "label": "Cross up", "count": 4, "on": 4, "last": "3 Dec", "back": 6},
                    {"key": "dn", "label": "Cross down", "count": 5, "on": 5, "last": "1 Dec", "back": 8}]}
ALERTS = "indicator({ name: 'A', outputs: { v: { type: 'line' } }, compute(bar) { if (bar.close > 99) bar.alert('high'); return { v: bar.close } } })"
# (2026-12-22) the two runs below ask for "above 99": there the 99 is a setting, since as a bare number in the code it is
# also `hardcoded-asked` (the member named it), which is not what these tests are about
ALERTS_SET = ALERTS.replace("outputs:", "inputs: { level: { type: 'float', default: 99, label: 'Level' } }, outputs:").replace(
    "bar.close > 99", "bar.close > bar.input.level")
NO_ALERT = "indicator({ name: 'A', outputs: { v: { type: 'line' } }, compute(bar) { return { v: bar.close } } })"


def test_THE_CASE_an_alert_that_fired_on_no_bar_is_said_as_not_fired():
    facts = dsv.with_alert_said({**FACTS, "events": []}, ALERTS, "add an alert when it closes above 99")
    assert [e["key"] for e in facts["events"]] == ["__alert"] and facts["events"][0]["count"] == 0
    assert dsv.verified_line(facts) == "On the last 1500 daily bars, ending 11 Dec, `Alert` has not fired."


def test_THE_CASE_an_asked_alert_is_said_first_beside_two_markers():
    fired = {"key": "__alert", "label": "Alert", "count": 3, "on": 3, "last": "9 Dec", "back": 2, "unmarked": True}
    facts = dsv.with_alert_said({**FACTS, "events": FACTS["events"] + [fired]}, ALERTS, "alert me when it crosses up")
    assert [e["key"] for e in facts["events"]] == ["__alert", "up", "dn"]
    line = dsv.verified_line(facts)
    assert "`Alert` fired 3 times, most recently 9 Dec" in line and "`Cross up` fired 4 times" in line
    silent = dsv.with_alert_said(dict(FACTS), ALERTS, "Notify me on the cross")
    assert "`Alert` has not fired" in dsv.verified_line(silent)


def test_CONTROL_an_ask_that_names_no_alert_keeps_the_order_of_the_build():
    fired = {"key": "__alert", "label": "Alert", "count": 3, "on": 3, "last": "9 Dec", "back": 2, "unmarked": True}
    facts = dsv.with_alert_said({**FACTS, "events": FACTS["events"] + [fired]}, ALERTS, "make the arrows bigger")
    assert [e["key"] for e in facts["events"]] == ["up", "dn", "__alert"]
    assert "Alert" not in dsv.verified_line(facts)
    silent = dsv.with_alert_said(dict(FACTS), ALERTS, "make the arrows bigger")
    assert [e["key"] for e in silent["events"]] == ["up", "dn", "__alert"] and "Alert" not in dsv.verified_line(silent)


def test_CONTROL_a_program_that_calls_no_alert_is_left_as_it_is():
    for source in (NO_ALERT, NO_ALERT + "\n// bar.alert('x') was here", None, 7):
        assert dsv.with_alert_said(FACTS, source, "alert me when it crosses") is FACTS
        assert not dsv.alert_uncounted(FACTS, source)


def test_CONTROL_an_alert_made_only_on_the_charts_last_bar_is_never_said_as_silent():
    live = ALERTS.replace("if (bar.close > 99) bar.alert", "if (bar.isLast && bar.close > 99) bar.alert")
    block = ALERTS.replace("if (bar.close > 99) bar.alert('high');", "if (bar.isLast) { bar.alert('high') }")
    for source in (live, block):
        assert not dsv.calls_alert(source) and dsv.with_alert_said(FACTS, source, "alert me") is FACTS
    assert dsv.calls_alert(ALERTS) and dsv.calls_alert(ALERTS.replace("bar.alert(", "bar . alert ("))


def test_CONTROL_an_alert_already_counted_is_not_counted_twice():
    fired = {"key": "__alert", "label": "Alert", "count": 1, "on": 1, "last": "9 Dec", "back": 2, "unmarked": True}
    facts = dsv.with_alert_said({**FACTS, "events": [fired]}, ALERTS, "alert me")
    assert [e["count"] for e in facts["events"]] == [1] and not dsv.alert_uncounted(facts, ALERTS)


def test_the_run_facts_of_a_question_say_it_too():
    facts = dsv.with_alert_said({**FACTS, "events": []}, ALERTS, "add an alert")
    assert "Alert has not fired" in dsv.run_facts_text(facts)


@quickjs
def test_THE_RUN_an_alert_silent_on_the_short_year_is_counted_on_the_longer_history(monkeypatch):
    """The alert fires only on bar 100 of 1,200: the check's year (the last 260 bars) holds none of it."""
    bars = _bars(1200)
    bars[100]["c"] = 150.0
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: bars[-260:])
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: bars[-cap:])
    v = dsv.verify_js(ALERTS_SET, "add an alert when it closes above 99", {"sym": "AAPL", "tf": "D"})
    assert v.ran and v.facts["bars"] == 1200, (v.skipped, v.facts)
    assert [(e["key"], e["count"]) for e in v.facts["events"]] == [("__alert", 1)]
    assert "`Alert` fired once" in (dsv.line_for(v) or "")


@quickjs
def test_THE_RUN_an_alert_that_never_fires_is_said_and_is_no_finding(monkeypatch):
    bars = _bars(1200)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: bars[-260:])
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: bars[-cap:])
    v = dsv.verify_js(ALERTS_SET, "add an alert when it closes above 99", {"sym": "AAPL", "tf": "D"})
    assert v.ran and v.ok and v.facts["bars"] == 1200, (v.skipped, v.findings)
    assert "`Alert` has not fired" in (dsv.line_for(v) or "")


@quickjs
def test_CONTROL_THE_RUN_a_program_with_no_alert_is_checked_on_its_year_and_says_nothing(monkeypatch):
    bars = _bars(1200)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: bars[-260:])
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: bars[-cap:])
    v = dsv.verify_js(NO_ALERT, "plot the close", {"sym": "AAPL", "tf": "D"})
    assert v.ran and v.facts["bars"] == 260 and not v.facts["events"] and "Alert" not in (dsv.line_for(v) or "")
