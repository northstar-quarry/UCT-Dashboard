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
