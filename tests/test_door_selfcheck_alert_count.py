"""(2026-12-20, set m M028 / set d alerts-D004: 50 grade notes) the self-check says how often a script's `bar.alert(...)` was
called, as it says how often a marker fired: "`Alert` fired 3 times, most recently ..."."""
import datetime as dt

from api.services import door_self_verify as dsv

DAY = 86400
T0 = int(dt.datetime(2026, 1, 5, tzinfo=dt.timezone.utc).timestamp())
BARS = [{"t": T0 + i * DAY, "o": 10, "h": 11, "l": 9, "c": 10, "v": 100} for i in range(40)]
META = {"outputs": {"rsi": {"type": "line", "label": "RSI"}, "back": {"type": "value", "label": "Crossed back"}}}


def test_the_alert_calls_are_an_event_the_check_line_says():
    facts = dsv._facts("AAPL", "D", BARS, META, {"rsi": [50] * 40, "back": [0] * 40}, True, {5: ["x"], 20: ["y"], 33: ["z"]})
    ev = [e for e in facts["events"] if e["key"] == "__alert"]
    assert ev and ev[0]["count"] == 3 and ev[0]["back"] == 6
    line = dsv.verified_line(facts) or ""
    assert "`Alert` fired 3 times" in line


def test_CONTROLS_no_alerts_bad_keys_and_empty_messages_add_nothing():
    for alerts in (None, {}, {"5": ["x"]}, {99: ["x"]}, {5: []}):
        facts = dsv._facts("AAPL", "D", BARS, META, {"rsi": [50] * 40}, True, alerts)
        assert not [e for e in facts["events"] if e["key"] == "__alert"]
    assert "__alert" not in str(dsv._facts("AAPL", "D", BARS, META, {"rsi": [50] * 40}, True))   # the old call shape


def test_an_alert_far_back_is_never_something_to_scroll_back_on_the_chart_for():
    """(2026-12-21, rig P5663mx6) an alert draws nothing: the line says when it fired, never "scroll back on the chart to see"."""
    long_bars = [{"t": T0 + i * DAY, "o": 10, "h": 11, "l": 9, "c": 10, "v": 100} for i in range(800)]
    facts = dsv._facts("AAPL", "D", long_bars, META, {"rsi": [50] * 800, "back": [0] * 800}, True, {5: ["x"], 20: ["y"]})
    line = dsv.verified_line(facts) or ""
    assert "`Alert` fired 2 times" in line and "scroll back" not in line, line


def test_CONTROL_a_marker_far_back_still_says_scroll_back():
    long_bars = [{"t": T0 + i * DAY, "o": 10, "h": 11, "l": 9, "c": 10, "v": 100} for i in range(800)]
    back = [0] * 800
    back[5] = 1
    meta = {"outputs": {"rsi": {"type": "line", "label": "RSI"}, "back": {"type": "marker", "label": "Crossed back"}}}
    facts = dsv._facts("AAPL", "D", long_bars, meta, {"rsi": [50] * 800, "back": back}, True, None)
    line = dsv.verified_line(facts) or ""
    assert "scroll back on the chart to see" in line, line
