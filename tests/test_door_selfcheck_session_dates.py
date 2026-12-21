"""(2026-12-20, set n capability-N118) the self-check dates an intraday bar by its New York session day: a distribution
day marked on Dec 10's 19:55 ET bar (00:55 UTC on Dec 11) was said in the reply as "11 Dec"."""
import datetime as dt

from api.services.door_self_verify import bar_date


def _unix(y, m, d, h, mi, tz="America/New_York"):
    import zoneinfo
    return int(dt.datetime(y, m, d, h, mi, tzinfo=zoneinfo.ZoneInfo(tz)).timestamp())


def test_a_late_session_bar_keeps_its_new_york_day():
    assert bar_date(_unix(2026, 12, 10, 19, 55)) == dt.date(2026, 12, 10)
    assert bar_date(_unix(2026, 12, 10, 19, 55) * 1000) == dt.date(2026, 12, 10)
    assert bar_date(_unix(2026, 7, 10, 20, 30)) == dt.date(2026, 7, 10)       # summer time too


def test_CONTROLS_daily_keys_keep_their_day():
    assert bar_date(20261210) == dt.date(2026, 12, 10)
    assert bar_date(int(dt.datetime(2026, 12, 10, tzinfo=dt.timezone.utc).timestamp())) == dt.date(2026, 12, 10)
    assert bar_date(_unix(2026, 12, 10, 9, 30)) == dt.date(2026, 12, 10)
    assert bar_date(None) is None and bar_date(True) is None
