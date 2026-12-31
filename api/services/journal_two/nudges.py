"""
Journal 2.0 — streak & stale-position nudges (Phase F).

Three ambient (non-blocking) signals rendered in the J2 header:

  - lossStreakCount: consecutive 'Loss' trades closed today (ET), by the rule of
                     Compass's own warning (account_results.losses_in_a_row).
                     Resets across day boundaries. Used to recommend a break.

  - winStreakCount:  consecutive 'Win' trades across the entire history
                     (no day restriction). Used to caution against euphoria.
                     Both count share trades and option trades.

  - staleCount:      open positions whose entry_date is older than
                     `staleHoldDaysThreshold` days AND have no notes.
"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from api.services.auth_db import get_connection
from api.services.journal_two import accounts as accounts_service
from api.services.journal_two.account_results import closed_results, losses_in_a_row, wins_in_a_row


ET = ZoneInfo("America/New_York")

DEFAULT_LOSS_STREAK = 3
DEFAULT_WIN_STREAK = 5
DEFAULT_STALE_DAYS = 30


def get_nudges_state(
    user_id: str,
    account_id: str,
    *,
    conn: sqlite3.Connection | None = None,
    now: datetime | None = None,
    limit: int | None = None,
) -> dict[str, Any]:
    """Return streak counts + stale-position count + resolved thresholds.

    `limit` caps the newest-first closed-trade scan.
    Default None = unbounded (the header nudge / router behavior). A bounded read
    (e.g. 60) is used by the celebration hot-path in `overview.get_overview`,
    where only the newest rows until a streak breaks are needed — a win/loss
    streak longer than the cap is implausible, so it simply caps there.
    """
    owned = conn is None
    conn = conn or get_connection()
    try:
        settings = accounts_service.get_account_settings(user_id, account_id, conn=conn)
        loss_threshold = (settings or {}).get("lossStreakThreshold") or DEFAULT_LOSS_STREAK
        win_threshold = (settings or {}).get("winStreakThreshold") or DEFAULT_WIN_STREAK
        stale_days = (settings or {}).get("staleHoldDaysThreshold") or DEFAULT_STALE_DAYS

        now_utc = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
        now_et = now_utc.astimezone(ET)

        rows = closed_results(conn, user_id, account_id, money=True, newest=limit)[::-1]     # newest first
        today = now_et.date().isoformat()
        loss_streak = losses_in_a_row([r for r in rows if r["day"] == today])
        win_streak = wins_in_a_row(rows)

        # Stale positions: open + entry_date older than stale_days + no notes.
        cutoff_utc = (now_utc - timedelta(days=int(stale_days))).isoformat()
        stale_row = conn.execute(
            """
            SELECT COUNT(*) AS n FROM j2_positions
             WHERE user_id = ? AND account_id = ? AND closed_at IS NULL
               AND entry_date < ?
               AND (notes IS NULL OR notes = '')
            """,
            (user_id, account_id, cutoff_utc),
        ).fetchone()
        stale_count = int((stale_row or {"n": 0})["n"])

        return {
            "lossStreakCount": loss_streak,
            "winStreakCount": win_streak,
            "staleCount": stale_count,
            "thresholds": {
                "loss": int(loss_threshold),
                "win": int(win_threshold),
                "staleDays": int(stale_days),
            },
        }
    finally:
        if owned:
            conn.close()

