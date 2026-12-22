"""(2026-12-21, rig grades on N118: "self-check dates are given in UTC, a day late") THE DAY A MEMBER IS TOLD IS THE
EXCHANGE'S OWN SESSION DAY, from one helper (`door_self_verify.session_date`).

`bar_date` dates one key alone and takes an instant at midnight UTC for a daily bar. Among intraday bars that instant is
the 19:00 New York bar of the evening before (extended hours, in winter time): a mark on that bar was said a day late,
and so was "ending 12 Dec" where it is the last bar of Friday 11 Dec."""
import datetime as dt
import zoneinfo

from api.services import door_self_verify as dsv

NY = zoneinfo.ZoneInfo("America/New_York")
DAY = 86400


def _at(y, m, d, hh, mm=0):
    return int(dt.datetime(y, m, d, hh, mm, tzinfo=NY).timestamp())


def _bar(t):
    return {"t": t, "o": 10, "h": 11, "l": 9, "c": 10, "v": 100}


#: Friday 11 Dec 2026, 60-minute bars with extended hours: 04:00 to 19:00 New York (19:00 EST is midnight UTC)
HOURLY = [_bar(_at(2026, 12, 11, h)) for h in range(4, 20)]
#: daily bars keyed at midnight UTC, the way the daily store hands them over
DAILY = [_bar(int(dt.datetime(2026, 12, 7 + i, tzinfo=dt.timezone.utc).timestamp())) for i in range(5)]
META = {"outputs": {"sig": {"type": "marker", "label": "Late print"}, "ma": {"type": "line", "label": "Average"}}}


def test_THE_CASE_the_evening_bar_at_midnight_utc_is_dated_by_its_new_york_session():
    assert HOURLY[-1]["t"] % DAY == 0                                  # the fixture is the case: an instant at midnight UTC
    assert str(dsv.bar_date(HOURLY[-1]["t"])) == "2026-12-12"          # one key alone reads as a daily bar of the 12th
    assert str(dsv.session_date(HOURLY)) == "2026-12-11" and str(dsv.session_date(HOURLY, len(HOURLY) - 1)) == "2026-12-11"


def test_the_line_names_the_session_day_for_the_bars_end_and_for_a_mark_on_the_evening_bar():
    fired = [0] * len(HOURLY)
    fired[-1] = 1
    facts = dsv._facts("SPY", "60", HOURLY, META, {"sig": fired, "ma": [10.0] * len(HOURLY)}, False,
                       {len(HOURLY) - 1: ["late"]})
    assert facts["to"] == "2026-12-11" and facts["from"] == "2026-12-11"
    assert [e["last"] for e in facts["events"]] == ["11 Dec", "11 Dec"]   # the marker, and the alert on the same bar
    line = dsv.verified_line(facts) or ""
    assert "ending 11 Dec" in line and "12 Dec" not in line, line
    assert dsv.last_values(META, {"ma": [10.0] * len(HOURLY)}, HOURLY)["last_on"] == "2026-12-11"


def test_the_newest_drawing_is_dated_by_its_session_too():
    said = dsv.drawn_fact({"newest": {"x": len(HOURLY) - 1, "kind": "label"}}, HOURLY)
    assert said and said["last"] == "11 Dec"


def test_CONTROL_daily_bars_at_midnight_utc_keep_their_own_date():
    assert [str(dsv.session_date(DAILY, i)) for i in range(5)] == [f"2026-12-{7 + i:02d}" for i in range(5)]
    facts = dsv._facts("AAPL", "D", DAILY, META, {"sig": [0, 0, 0, 0, 1], "ma": [10.0] * 5}, False)
    assert facts["to"] == "2026-12-11" and facts["events"][0]["last"] == "11 Dec"


def test_CONTROL_daily_store_keys_and_other_intraday_bars_read_as_before():
    keyed = [{"t": 20261209}, {"t": 20261210}, {"t": 20261211}]
    assert str(dsv.session_date(keyed)) == "2026-12-11" and str(dsv.session_date(keyed, 0)) == "2026-12-09"
    for i, b in enumerate(HOURLY[:-1]):                                # every bar inside the day: New York's day, as `bar_date`
        assert dsv.session_date(HOURLY, i) == dsv.bar_date(b["t"]) == dt.date(2026, 12, 11)
    ms = [_bar(b["t"] * 1000) for b in HOURLY]                         # millisecond keys
    assert str(dsv.session_date(ms)) == "2026-12-11"


def test_CONTROL_one_bar_alone_and_bad_input_never_raise():
    assert str(dsv.session_date([HOURLY[-1]])) == "2026-12-12"         # no neighbour says intraday: `bar_date`'s reading
    assert dsv.session_date([]) is None and dsv.session_date([{"t": None}]) is None and dsv.session_date(None) is None
    assert dsv.session_date(DAILY, 99) is None


def test_a_summer_session_has_no_bar_at_midnight_utc_and_reads_as_before():
    summer = [_bar(_at(2026, 7, 10, h)) for h in range(4, 20)]         # 19:00 EDT is 23:00 UTC
    assert all(b["t"] % DAY for b in summer) and str(dsv.session_date(summer)) == "2026-07-10"
