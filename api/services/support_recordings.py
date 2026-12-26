"""Support: the short screen recording a report can carry (the server half).

A report can carry ONE recording of the screen, beside its ONE picture (support_attachments.py). It is built the
same careful way, with what a video changes:

  * `recording_mode`: the off switch the report panel asks about (SUPPORT_RECORDING_MODE);
  * the file is stored AS IT CAME. There is no video tool on the server, so nothing is decoded and nothing is
    encoded again: the container is read from the file's first bytes (WebM / Matroska, or MP4) and anything else
    is refused. The stored type is what those bytes say, never what the browser claimed;
  * it lives in the pictures' folder (support_attachments owns the folder, its fallback and the file removal) and
    its row in `report_recordings` (auth.db). ONE per report: `ticket_id` is UNIQUE there, so a second upload
    stores nothing and is answered with the first, also when two uploads race;
  * `sweep_expired_recordings`: a recording is deleted 180 days after its conversation closed, by the picture
    sweep's rules. The row goes with the file; what is left is a word on the report's context row
    (`report_context.recording_flags`), so the team can still be told "it had a recording and it has expired".
    ⛔ NOT a word in `report_context.flags`: those are the picture's, every picture write replaces them whole, and
    the admin's "What was sent" hands them on as they are.
"""

from __future__ import annotations

import logging
import math
import os
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from api.services import support_attachments as att
from api.services.auth_db import ensure_support_ready, get_connection

log = logging.getLogger(__name__)

# The off switch (docs/feature_flags.json, under `knobs`). Read per call, so setting it needs no deploy.
RECORDING_MODE_ENV = "SUPPORT_RECORDING_MODE"
RECORDING_MODES = ("on", "off")

MAX_RECORDING_BYTES = 15 * 1024 * 1024  # 15 MB, as it came
# The one sentence for an upload over MAX_RECORDING_BYTES (the router's while-read cap answers 413 with it; the
# check in save_recording keeps it for a direct caller).
TOO_BIG_SENTENCE = "Recording must be under 15 MB"
# A file whose first bytes are neither container, and an empty one.
UNREADABLE_SENTENCE = "That recording could not be read."
# The longest recording the panel makes, with room for the browser's rounding. The browser says how long its
# recording is and nothing here can check it, so the number is kept for display only.
MAX_SECONDS = 35
# How long a report's recording is kept after its conversation closed: the picture's 180 days.
RECORDING_RETAIN_DAYS = att.PICTURE_RETAIN_DAYS

# What the first bytes say. WebM and Matroska open with the EBML mark; an MP4 has "ftyp" at byte 4.
_EBML_MARK = bytes((0x1A, 0x45, 0xDF, 0xA3))
WEBM, MP4 = "video/webm", "video/mp4"
# The stored type -> the file's extension. The only two types a row may hold and a route may serve.
EXTENSIONS = {WEBM: "webm", MP4: "mp4"}


def recording_mode() -> str:
    """Whether the report panel may offer a recording, as GET /api/auth/reports/options answers it: "on" or "off".
    Unset or empty is "on". ⛔ A value that is neither word is "off": a typing mistake in the variable must never
    leave recordings on."""
    raw = (os.environ.get(RECORDING_MODE_ENV) or "").strip().lower()
    if not raw:
        return "on"
    return raw if raw in RECORDING_MODES else "off"


def clean_seconds(value) -> int:
    """How long the browser said the recording is, as a whole number from 0 to MAX_SECONDS. Missing or unreadable
    is 0: a number kept for display never costs the member their recording."""
    try:
        seconds = float(str(value).strip())
    except (TypeError, ValueError):
        return 0
    if not math.isfinite(seconds):
        return 0
    return max(0, min(MAX_SECONDS, int(seconds)))


def container(raw_bytes: bytes) -> str | None:
    """The stored type the file's own first bytes name ("video/webm" or "video/mp4"), or None for anything else.
    The browser's claim and the file's name are never read."""
    head = bytes(raw_bytes[:8])
    if head[:4] == _EBML_MARK:
        return WEBM
    if len(head) == 8 and head[4:8] == b"ftyp":
        return MP4
    return None


def _no_table(error: sqlite3.OperationalError) -> bool:
    """True for a database from before recordings (the table, or the context's column, is not there yet)."""
    said = str(error).lower()
    return "no such table" in said or "no such column" in said


def recording_said(ticket_id: str, row: dict) -> dict:
    """A stored recording as the routes and the admin's "What was sent" say it. `message_id` is the report's first
    message, the one the recording hangs under."""
    return {"id": row["id"], "url": f"/api/auth/tickets/{ticket_id}/recordings/{row['filename']}",
            "bytes": row["bytes"], "seconds": row["seconds"], "mime": row["mime"],
            "amounts_hidden": bool(row["amounts_hidden"]), "message_id": row["message_id"]}


def _stored_row(conn, ticket_id: str) -> dict | None:
    try:
        row = conn.execute("SELECT * FROM report_recordings WHERE ticket_id = ?", (ticket_id,)).fetchone()
    except sqlite3.OperationalError as e:
        if not _no_table(e):
            raise
        return None
    return dict(row) if row else None


def get_recording(ticket_id: str) -> dict | None:
    """The report's recording as its report_recordings row, or None when it has none. Who may see it is the
    caller's to decide (ticket_owner)."""
    conn = get_connection()
    try:
        return _stored_row(conn, ticket_id)
    finally:
        conn.close()


def ticket_owner(ticket_id: str) -> str | None:
    """The member a conversation belongs to, or None when there is no such conversation."""
    conn = get_connection()
    try:
        row = conn.execute("SELECT user_id FROM support_tickets WHERE id = ?", (ticket_id,)).fetchone()
        return row["user_id"] if row else None
    finally:
        conn.close()


def save_recording(user_id: str, ticket_id: str, message_id: str, raw_bytes: bytes,
                   seconds=0, hidden: bool = False) -> tuple[dict, bool]:
    """Store the report's recording as it came and insert its row. Returns (the row, created).

    ONE per report. A report that already has one stores nothing and gets (the first, False). Two uploads that
    race both write a file; `ticket_id` is UNIQUE, so one insert loses, and the loser removes its own file and
    answers with the winner's row.

    Raises ValueError (the member's sentence) for an empty file, one over 15 MB, or one whose first bytes are not
    WebM or MP4; LookupError when the conversation went away while it was stored.

    Writes up to 15 MB to the volume, so it is slow and blocking: an async caller runs it in the threadpool (the
    upload route does)."""
    if not raw_bytes:
        raise ValueError(UNREADABLE_SENTENCE)
    if len(raw_bytes) > MAX_RECORDING_BYTES:
        raise ValueError(TOO_BIG_SENTENCE)
    mime = container(raw_bytes)
    if mime is None:
        raise ValueError(UNREADABLE_SENTENCE)

    ensure_support_ready()            # report_recordings is the support migration's table: see auth_db
    conn = get_connection()
    try:
        held = _stored_row(conn, ticket_id)
        if held:                      # it has its recording: nothing is written
            return held, False

        # The name is ours from end to end: who, which conversation, and a random part. Nothing of the browser's.
        filename = f"{user_id}_{ticket_id}_{uuid.uuid4().hex}.{EXTENSIONS[mime]}"
        try:
            (att._dir() / filename).write_bytes(raw_bytes)
        except BaseException:
            # ⛔ A write that failed part way (a full volume) leaves a part of a file and no row: it is taken back
            # here, for the same reason as below. Each "Try the recording again" would otherwise leave another.
            att._remove_stored_file(filename)
            raise
        row = {"id": str(uuid.uuid4()), "ticket_id": ticket_id, "message_id": message_id, "user_id": user_id,
               "filename": filename, "mime": mime, "bytes": len(raw_bytes), "seconds": clean_seconds(seconds),
               "amounts_hidden": 1 if hidden else 0}
        try:
            conn.execute(
                "INSERT INTO report_recordings "
                "(id, ticket_id, message_id, user_id, filename, mime, bytes, seconds, amounts_hidden) "
                "VALUES (:id, :ticket_id, :message_id, :user_id, :filename, :mime, :bytes, :seconds, :amounts_hidden)",
                row)
            # A report whose first recording expired has a recording again: the word about the old one goes.
            conn.execute("UPDATE report_context SET recording_flags = '' WHERE ticket_id = ? AND recording_flags != ''",
                         (ticket_id,))
            conn.commit()
        except sqlite3.IntegrityError:
            # The other upload's row is the report's (or the conversation is gone): ours is taken back.
            conn.rollback()
            att._remove_stored_file(filename)
            held = _stored_row(conn, ticket_id)
            if not held:
                raise LookupError("the conversation went away while its recording was stored") from None
            return held, False
        except BaseException:
            # ⛔ No file without a row: nothing would ever name it again, so no sweep would ever delete it.
            conn.rollback()
            att._remove_stored_file(filename)
            raise
        return row, True
    finally:
        conn.close()


def stored_file(ticket_id: str, filename: str, user_id: str = None) -> tuple[Path, dict] | None:
    """Resolve a stored recording: (the file's path, its row), or None. Enforces ownership (unless the caller is
    an admin at the router layer). Guards against path traversal the way the pictures do, and the name must be
    the one the conversation's row holds.

    The folders are read as they are, never through support_attachments._dir(): a read creates nothing."""
    if not filename or "/" in filename or "\\" in filename or ".." in filename:
        return None
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT r.*, t.user_id AS owner_id FROM report_recordings r "
            "JOIN support_tickets t ON r.ticket_id = t.id "
            "WHERE r.ticket_id = ? AND r.filename = ?",
            (ticket_id, filename),
        ).fetchone()
    except sqlite3.OperationalError as e:
        if not _no_table(e):
            raise
        return None
    finally:
        conn.close()
    if not row or (user_id and row["owner_id"] != user_id):
        return None
    if row["mime"] not in EXTENSIONS:             # a row edited by hand: never served under a type we did not store
        return None
    for folder in (att.ATTACH_DIR, att._fallback_dir()):
        path = Path(folder) / filename
        if path.is_file():
            return path, dict(row)
    return None


def delete_recording(ticket_id: str, user_id: str = None) -> bool:
    """Remove the report's recording: the file, then the row. Owner or admin only. True when it is gone; False
    when there was none, it is not theirs, or the file would not go (its row is kept: a row is never deleted
    while its bytes may still be on the volume). A recording that was removed leaves no word behind: the report
    reads as one that has none, and may be given one again."""
    conn = get_connection()
    try:
        try:
            row = conn.execute(
                "SELECT r.id, r.filename, t.user_id AS owner_id FROM report_recordings r "
                "JOIN support_tickets t ON r.ticket_id = t.id WHERE r.ticket_id = ?", (ticket_id,)).fetchone()
        except sqlite3.OperationalError as e:
            if not _no_table(e):
                raise
            return False
        if not row or (user_id and row["owner_id"] != user_id):
            return False
        if not att._remove_stored_file(row["filename"]):
            return False
        conn.execute("DELETE FROM report_recordings WHERE id = ?", (row["id"],))
        conn.commit()
        return True
    finally:
        conn.close()


def member_filenames(conn, user_id: str) -> set[str]:
    """The stored names of every recording a member sent, or that hangs on a conversation of theirs. For the
    account deletion (account_deletion.remove_member_files): it removes these files BEFORE the cascade deletes
    the rows that name them. Read on the caller's connection; nothing is written."""
    try:
        return {r[0] for r in conn.execute(
            "SELECT filename FROM report_recordings WHERE user_id = ? "
            "OR ticket_id IN (SELECT id FROM support_tickets WHERE user_id = ?)", (user_id, user_id)).fetchall()}
    except sqlite3.OperationalError as e:
        if not _no_table(e):
            raise
        return set()


# ── What the team is told ────────────────────────────────────────────────────

def report_recording_said(ticket_id: str) -> dict | None:
    """`recording` in the admin's "What was sent". Three answers:
      * a stored recording: where it is, its size, how long the browser said it is, its type, whether the
        member's amounts were hidden in it, and the message it hangs under (recording_said);
      * {"expired": True, "amounts_hidden": ...}: it was deleted 180 days after the conversation closed
        (sweep_expired_recordings), and what it was is still said;
      * None: the report never had one, or it was removed."""
    conn = get_connection()
    try:
        stored = _stored_row(conn, ticket_id)
        if stored:
            return recording_said(ticket_id, stored)
        try:
            gone = conn.execute("SELECT recording_flags FROM report_context WHERE ticket_id = ?", (ticket_id,)).fetchone()
        except sqlite3.OperationalError as e:
            if not _no_table(e):
                raise
            return None
    finally:
        conn.close()
    words = {w for w in ((gone["recording_flags"] if gone else "") or "").split(",") if w}
    if att.FLAG_EXPIRED in words:
        return {"expired": True, "amounts_hidden": att.FLAG_REDACTED in words}
    return None


# ── Keeping (180 days after the conversation closed) ─────────────────────────

def _expired_flags(hidden) -> str:
    """What report_context.recording_flags reads once the recording is deleted: "expired", keeping whether amounts
    were hidden in it (the picture's two words, in a column of the recording's own)."""
    return ",".join([att.FLAG_EXPIRED] + ([att.FLAG_REDACTED] if hidden else []))


def sweep_expired_recordings(now: datetime | None = None, days: int = RECORDING_RETAIN_DAYS, limit: int = 500) -> dict:
    """Delete the recordings of reports whose conversation has been closed for `days` days: the file, the row,
    and the word on the report's context row (it then reads "expired"). Returns {"ok", "deleted", "failed"};
    never raises. The picture sweep's rules (support_attachments.sweep_expired), one for one:

    * CLOSED FOR 180 DAYS is: status 'resolved' and updated_at older than that. Closing stamps updated_at and a
      member's reply reopens the conversation, so nothing is deleted early.
    * The file goes first. One that is already missing is fine. One that will not go (any other OSError) counts
      as failed and KEEPS its row, so the next day tries again: a row is never deleted while its bytes may still
      be on the volume.
    * One short commit per recording, oldest first, `limit` a run. `ok` is False when a recording would not go
      or the pass could not finish. The log line carries the two counts and nothing else.
    * A database from before recordings has none to delete: that is a pass that finished."""
    deleted = failed = 0
    finished = False
    try:
        cutoff = att._stamp((now or datetime.now(timezone.utc)) - timedelta(days=days))
        conn = get_connection()
        try:
            try:
                rows = conn.execute(
                    "SELECT r.id, r.filename, r.ticket_id, r.amounts_hidden FROM report_recordings r "
                    "JOIN support_tickets t ON t.id = r.ticket_id "
                    "WHERE t.status = 'resolved' AND t.updated_at < ? "
                    "ORDER BY r.created_at, r.rowid LIMIT ?",
                    (cutoff, int(limit))).fetchall()
            except sqlite3.OperationalError as e:
                if not _no_table(e):
                    raise
                rows = []
            for row in rows:
                if not att._remove_stored_file(row["filename"]):
                    failed += 1
                    continue
                conn.execute("DELETE FROM report_recordings WHERE id = ?", (row["id"],))
                conn.execute("UPDATE report_context SET recording_flags = ? WHERE ticket_id = ?",
                             (_expired_flags(row["amounts_hidden"]), row["ticket_id"]))
                conn.commit()
                deleted += 1
            finished = True
        finally:
            conn.close()
    except Exception:  # noqa: BLE001 -- the clock that calls this outlives a bad night
        log.exception("[support-recordings] sweep failed")
    log.info("[support-recordings] sweep: deleted=%d failed=%d", deleted, failed)
    return {"ok": finished and failed == 0, "deleted": deleted, "failed": failed}
