"""The regular session's calendar, and nothing else: Eastern time, the open and close minutes, which days trade.

Shared by the device seed's builder (`ffseed`, which re-exports these names) and the bars serve path
(`bars_rth_window`). It starts no thread and imports only `nyse_calendar`: bars-api must never reach `ffseed` for a
date, because the builder starts threads that would sit on bars-api's serving CPU
(tests/test_bars_spawns_leave_serving_cpu.py).
"""
from __future__ import annotations

from datetime import date

from api.services.nyse_calendar import NYSE_EARLY_CLOSES_YYYYMMDD, NYSE_HOLIDAYS_YYYYMMDD

RTH_OPEN_MIN = 9 * 60 + 30
RTH_CLOSE_MIN = 16 * 60
RTH_EARLY_CLOSE_MIN = 13 * 60

try:
    from zoneinfo import ZoneInfo
    ET = ZoneInfo("America/New_York")
except Exception:  # pragma: no cover - a host without tz data: no calendar
    ET = None


def rth_close_min(ymd: int) -> int:
    """The regular close (ET minute of the day) of the session `ymd` (YYYYMMDD): 13:00 on an early close."""
    return RTH_EARLY_CLOSE_MIN if int(ymd) in NYSE_EARLY_CLOSES_YYYYMMDD else RTH_CLOSE_MIN


def is_trading_day(d: date) -> bool:
    return d.weekday() < 5 and int(d.strftime("%Y%m%d")) not in NYSE_HOLIDAYS_YYYYMMDD
