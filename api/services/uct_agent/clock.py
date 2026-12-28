"""The date and the US market's state, told to the planner with every question.

It was told neither. Live 2026-12-27, a Sunday: "gold miners are down today", and no way to judge how far off a report is.
One sentence the SERVER writes from the shared session calendar (session_calendar.py), never the browser and never a model.
Fails open: a calendar that cannot be read leaves the date alone, and nothing here can fail a member's question.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")


def _now() -> datetime:
    return datetime.now(ET)


def _day(d: date) -> str:
    return f"{d:%A}, {d:%B} {d.day}, {d.year}"


def _nearest(d: date, step: int) -> date | None:
    from api.services import session_calendar as sc
    for _ in range(10):
        d += timedelta(days=step)
        if sc.is_trading_day(d):
            return d
    return None


def line(now: datetime | None = None) -> str:
    now = (now or _now()).astimezone(ET)
    today = now.date()
    said = f"It is {_day(today)}, {now.hour % 12 or 12}:{now:%M %p} Eastern."
    try:
        from api.services import session_calendar as sc
        state = sc.session_at(now)
        if state == "rth":
            return f"{said} The US market is open."
        last = today if state == "post" or (sc.is_trading_day(today) and now >= sc.close_time(today)) else _nearest(today, -1)
        nxt = today if state == "pre" or (sc.is_trading_day(today) and now < sc.close_time(today)) else _nearest(today, 1)
        if last is None or nxt is None:
            return said
        what = {"pre": "in pre-market trading; the regular session has not opened", "post": "closed, in after-hours trading"}.get(state, "closed")
        return (f"{said} The US market is {what}. The last finished session was {_day(last)}; the next one opens {_day(nxt)}."
                + ("" if last == today else " Prices and moves for \"today\" are that last session's: call it by its day, never \"today\"."))
    except Exception:  # noqa: BLE001 - the date alone is still right
        return said
