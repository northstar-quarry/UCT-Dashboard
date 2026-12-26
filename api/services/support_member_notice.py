"""A one-line notice the owner posts for members ("Charts are slow right now. We are on it.").

Shown where a member goes to report something: the Help menu, the report panel and the Support page. All three read
it from GET /api/support/status (api/routers/support_status.py), which needs no sign-in, so the line must be fit for
anyone to read.

- ONE row at most (support_member_notice, id 1). Posting again replaces it.
- It clears itself NOTICE_HOURS after it was posted: a notice nobody remembered to take down must not stand for days.
- The table holds nothing about a member, and not who posted it: that goes to the activity log (the route writes it).
"""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone

from api.services.auth_db import ensure_support_ready, get_connection
from api.services.support_notices import clean_typed

NOTICE_MIN = 3
NOTICE_MAX = 160
NOTICE_HOURS = 24
NOTICE_LENGTH = f"A notice needs {NOTICE_MIN} to {NOTICE_MAX} characters"

_STAMP = "%Y-%m-%d %H:%M:%S"          # as SQLite's CURRENT_TIMESTAMP writes it: UTC, and it sorts as text
_SPACE = re.compile(r"\s+")


def _utc(now: datetime | None = None) -> datetime:
    return now.astimezone(timezone.utc) if now else datetime.now(timezone.utc)


def clean_notice(text) -> str:
    """The notice as it is stored: on one line, whitespace collapsed, nothing at either end."""
    return _SPACE.sub(" ", clean_typed(text)).strip()


def get_notice(now: datetime | None = None) -> dict | None:
    """The notice members read right now: {"text", "posted_at", "expires_at"}, or None (none posted, or its
    hours are over). A store that cannot be read answers None: a status board never fails over its notice."""
    try:
        conn = get_connection()
    except Exception:  # noqa: BLE001
        return None
    try:
        row = conn.execute("SELECT text, posted_at, expires_at FROM support_member_notice WHERE id = 1").fetchone()
    except Exception:  # noqa: BLE001 -- the table is not there yet (a start-up that could not migrate)
        return None
    finally:
        conn.close()
    if not row or str(row["expires_at"]) <= _utc(now).strftime(_STAMP):
        return None
    return {"text": row["text"], "posted_at": row["posted_at"], "expires_at": row["expires_at"]}


def set_notice(text, now: datetime | None = None, hours: int = NOTICE_HOURS) -> dict:
    """Post the notice (replacing the one that stands). ValueError(NOTICE_LENGTH) for too little or too much."""
    line = clean_notice(text)
    if not NOTICE_MIN <= len(line) <= NOTICE_MAX:
        raise ValueError(NOTICE_LENGTH)
    ensure_support_ready()
    at = _utc(now)
    posted, expires = at.strftime(_STAMP), (at + timedelta(hours=hours)).strftime(_STAMP)
    conn = get_connection()
    try:
        conn.execute(
            "INSERT INTO support_member_notice (id, text, posted_at, expires_at) VALUES (1, ?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET text = excluded.text, posted_at = excluded.posted_at, "
            "expires_at = excluded.expires_at",
            (line, posted, expires),
        )
        conn.commit()
    finally:
        conn.close()
    return {"text": line, "posted_at": posted, "expires_at": expires}


def clear_notice() -> bool:
    """Take the notice down. True when there was one (standing or already over)."""
    ensure_support_ready()
    conn = get_connection()
    try:
        cur = conn.execute("DELETE FROM support_member_notice WHERE id = 1")
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()
