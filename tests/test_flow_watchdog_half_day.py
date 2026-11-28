"""The flow freeze-watchdog must not watch past a half-day's 13:00 close.

2026-11-27 (half-day): the fixed 15:55 window end read the post-close quiet
as a FREEZE, force-exited flow-worker twice, and left it CRASHED ~26 h.
"""
from datetime import datetime
from zoneinfo import ZoneInfo

from api import flow_watchdog as fw

ET = ZoneInfo("America/New_York")


def _at(y, m, d, hh, mm):
    return datetime(y, m, d, hh, mm, tzinfo=ET)


def test_half_day_window_ends_before_1pm_close():
    # 2026-11-27 is a 13:00 early close in market_calendar.json.
    assert fw._in_watch_window(_at(2026, 11, 27, 12, 50))
    assert fw._in_watch_window(_at(2026, 11, 27, 12, 55))
    # The exact minutes the watchdog fired on 11/27.
    assert not fw._in_watch_window(_at(2026, 11, 27, 13, 54))
    assert not fw._in_watch_window(_at(2026, 11, 27, 14, 5))


def test_full_day_window_unchanged():
    assert fw._in_watch_window(_at(2026, 11, 24, 15, 55))
    assert not fw._in_watch_window(_at(2026, 11, 24, 15, 56))
    assert not fw._in_watch_window(_at(2026, 11, 24, 9, 31))
    assert fw._in_watch_window(_at(2026, 11, 24, 9, 32))


def test_holiday_never_watches():
    # Thanksgiving 2026-11-26: full closure.
    assert not fw._in_watch_window(_at(2026, 11, 26, 11, 0))


def test_christmas_eve_half_day():
    assert fw._in_watch_window(_at(2026, 12, 24, 12, 55))
    assert not fw._in_watch_window(_at(2026, 12, 24, 13, 30))


def test_broken_calendar_falls_back_to_full_day(monkeypatch):
    from api.services import session_calendar as sc

    def boom(_d):
        raise RuntimeError("calendar unreadable")

    monkeypatch.setattr(sc, "close_time", boom)
    assert fw._in_watch_window(_at(2026, 11, 27, 15, 55))
    assert not fw._in_watch_window(_at(2026, 11, 27, 15, 56))
