"""Relative date WINDOWS for table conditions (design §2.7, S5): `this_week` and `next_week`. Resolved by code on the
NYSE calendar, never by the model.

* `this_week` is the ET trading week (Monday to Friday) that contains today. When no session is left in that week on
  or after today (a weekend, or a holiday Friday), it is the NEXT trading week, and the window says so (`shifted`).
* `next_week` is the trading week after `this_week`'s own week.
* The window is the Monday-to-Friday span (an earnings date is a weekday); `sessions` counts the trading days in it.
* Today is `today.now_et()` (the one clock, patched by tests), not the snapshot date. A date column is compared as an
  absolute ISO date (`next_earnings_date`), never `days_to_earnings`, which counts from the snapshot and can be a day off
  (inventory §15(b) step 4).
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Optional

TOKENS = ("this_week", "next_week")
LABELS = {"this_week": "this week", "next_week": "next week"}


def _is_session(d: date) -> bool:
    if d.weekday() >= 5:
        return False
    try:
        from api.services import session_calendar as sc
        if sc.covers(d):
            return bool(sc.is_trading_day(d))
    except Exception:  # noqa: BLE001 - without the calendar, a weekday is a session
        pass
    return True


def _week(monday: date) -> tuple:
    days = [monday + timedelta(days=i) for i in range(5)]
    return days, [d for d in days if _is_session(d)]


def resolve(token: str, now: Optional[datetime] = None) -> Optional[dict]:
    """{"token", "label", "from", "to", "today", "sessions", "shifted"} or None for an unknown token."""
    if token not in TOKENS:
        return None
    if now is None:
        from api.services.uct_agent.study import today as T
        now = T.now_et()
    today = now.date() if isinstance(now, datetime) else now
    monday = today - timedelta(days=today.weekday())
    days, sessions = _week(monday)
    shifted = not any(d >= today for d in sessions)
    if shifted:
        monday += timedelta(days=7)
        days, sessions = _week(monday)
    if token == "next_week":
        monday += timedelta(days=7)
        days, sessions = _week(monday)
    return {"token": token, "label": LABELS[token], "from": days[0].isoformat(), "to": days[-1].isoformat(),
            "today": today.isoformat(), "sessions": len(sessions), "shifted": shifted}
