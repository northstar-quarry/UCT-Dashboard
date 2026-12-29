"""Support ticket image attachments.

Stores images at /data/support_attachments/ as WebP (Pillow-converted, max 2000px
long side, max 2 MB source). Metadata rows land in the `ticket_attachments` table
(id, ticket_id, message_id, user_id, filename, width, height, bytes, created_at).

Follows the same pattern as journal_screenshots + avatars — see api/routers/avatar.py.

Release 3 ("the picture"): a report can carry ONE picture of the page it was sent from. It is an ordinary
attachment under the report's first message, and the report's context row points at it
(`report_context.attachment_id`, with `flags` saying what kind of picture it is):
  * `picture_mode`: the off switch the report panel asks about (SUPPORT_PICTURE_MODE);
  * `report_picture` / `set_report_picture`: the pointer, set once (a second upload gets the first back);
  * `sweep_expired`: a report's picture is deleted 180 days after its conversation closed, and so is a picture
    the team attached under a reply in that conversation (2026-12-28).
"""

from __future__ import annotations

import io
import logging
import os
import re
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from api.services.auth_db import get_connection

log = logging.getLogger(__name__)

# `SUPPORT_ATTACHMENTS_DIR` is the override; its DEFAULT is the literal that
# has always been here, so production with nothing set is unchanged.
ATTACH_DIR = Path(os.environ.get(
    "SUPPORT_ATTACHMENTS_DIR", "/data/support_attachments"))
MAX_SOURCE_BYTES = 5 * 1024 * 1024  # 5 MB source cap
# The one sentence for an upload over MAX_SOURCE_BYTES (the router's while-read
# cap answers 413 with it; the check below keeps it for a direct caller).
TOO_BIG_SENTENCE = "Image must be under 5 MB"
# The byte cap does not cover this one: a small file can declare a huge canvas (5 MB of one flat
# colour decodes to gigabytes). Read from the header and refused BEFORE anything is decoded.
MAX_PIXELS = 40_000_000              # 40 megapixels
TOO_MANY_PIXELS_SENTENCE = "Image must be under 40 megapixels"
MAX_DIM = 2000                       # long-side pixel cap
# The only decoders a member's upload may reach. Pillow knows dozens of formats and picks one from the
# file's own bytes, whatever type the browser claimed; these four are what the upload door allows.
ALLOWED_FORMATS = ("JPEG", "PNG", "WEBP", "GIF")
UNREADABLE_SENTENCE = "That image could not be read. Send a PNG, JPEG, WebP or GIF."
ALLOWED_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif"}
MAX_PER_MESSAGE = 5                  # match journal_screenshots

# ── Release 3: the report's picture ──
# How long a report's picture is kept after its conversation closed (sweep_expired).
PICTURE_RETAIN_DAYS = 180
# What report_context.flags says about a picture: a comma list of these words.
FLAG_PICTURE, FLAG_REDACTED, FLAG_CHOSEN, FLAG_EXPIRED = "picture", "redacted", "chosen", "expired"
# The off switch (docs/feature_flags.json, under `knobs`). Read per call, so setting it needs no deploy.
PICTURE_MODE_ENV = "SUPPORT_PICTURE_MODE"
PICTURE_MODES = ("auto", "button", "off")


def picture_mode() -> str:
    """What the report panel may do about a picture, as GET /api/auth/reports/options answers it:
    "auto" (it may take one by itself where the device allows), "button" (only when the member asks) or
    "off" (no picture at all). Unset or empty is "auto". ⛔ A value that is none of the three is "button":
    a typing mistake in the variable must never leave automatic pictures on."""
    raw = (os.environ.get(PICTURE_MODE_ENV) or "").strip().lower()
    if not raw:
        return "auto"
    return raw if raw in PICTURE_MODES else "button"


def _fallback_dir() -> Path:
    """Local-dev fallback when /data isn't a real mount."""
    return Path(__file__).resolve().parent.parent.parent / "data" / "support_attachments"


def _dir() -> Path:
    # /data may exist on Windows (drive-root shim) but not be writable; fall
    # back to a repo-relative folder if /data doesn't accept a mkdir.
    try:
        ATTACH_DIR.mkdir(parents=True, exist_ok=True)
        # Cheap write probe: touch a marker on first use.
        (ATTACH_DIR / ".writable").touch()
        return ATTACH_DIR
    except Exception:
        fb = _fallback_dir()
        fb.mkdir(parents=True, exist_ok=True)
        return fb


# What a stored file's name may start with: an account id (a UUID). Anything else is never written into a name.
_NAME_PREFIX = re.compile(r"[A-Za-z0-9-]{1,64}")


def save_attachment(
    user_id: str,
    ticket_id: str,
    message_id: str,
    raw_bytes: bytes,
    *,
    filed_under: str | None = None,
) -> dict:
    """Convert to WebP, save, and insert the metadata row.

    Returns the row as a dict. Raises ValueError on validation failures
    (message > 2 MB, over 40 megapixels, unreadable image, per-message cap exceeded).

    `user_id` is who uploaded it: the row's `user_id`, and the only account delete_attachment lets remove it.
    `filed_under` (2026-12-27, the team's own picture under one of its replies): the account whose
    conversation it is, when that is not the uploader. It only names the FILE, which otherwise starts with the
    uploader's id. The member loads the picture by that name, so a name that began with a team member's
    account id would hand it to them; and account deletion finds a member's leftover files by this prefix
    (account_deletion.remove_member_files), so the team's pictures in their conversations go with the rest.

    Decodes and re-encodes the image, so it is slow and blocking: an async caller
    runs it in the threadpool (the upload route does).
    """
    if not raw_bytes:
        raise ValueError("Empty upload")
    if len(raw_bytes) > MAX_SOURCE_BYTES:
        raise ValueError(TOO_BIG_SENTENCE)

    # Enforce per-message cap BEFORE writing the file to disk.
    conn = get_connection()
    try:
        n = conn.execute(
            "SELECT COUNT(*) FROM ticket_attachments WHERE message_id = ?",
            (message_id,),
        ).fetchone()[0]
        if n >= MAX_PER_MESSAGE:
            raise ValueError(f"Maximum {MAX_PER_MESSAGE} attachments per message")

        from PIL import Image
        try:
            # The header only: nothing is decoded yet.
            img = Image.open(io.BytesIO(raw_bytes), formats=ALLOWED_FORMATS)
        except Image.DecompressionBombError:             # Pillow's own, far higher, refusal
            raise ValueError(TOO_MANY_PIXELS_SENTENCE)
        except Exception:
            raise ValueError(UNREADABLE_SENTENCE)
        # ⛔ BEFORE load(): decoding is what allocates the canvas.
        if img.width * img.height > MAX_PIXELS:
            raise ValueError(TOO_MANY_PIXELS_SENTENCE)
        try:
            img.load()
        except Exception:
            raise ValueError(UNREADABLE_SENTENCE)
        # A phone photo is stored sideways and says which way is up in its EXIF. The EXIF is dropped
        # below, so the pixels are turned first, or the picture would be kept on its side.
        try:
            from PIL import ImageOps
            img = ImageOps.exif_transpose(img) or img
        except Exception:                                # unreadable orientation: keep it as it came
            pass

        # Preserve alpha where present (PNG screenshots often have transparency).
        img = img.convert("RGBA" if img.mode in ("RGBA", "LA", "P") else "RGB")
        img.thumbnail((MAX_DIM, MAX_DIM), Image.LANCZOS)

        out_dir = _dir()
        att_id = str(uuid.uuid4())
        prefix = filed_under if filed_under and _NAME_PREFIX.fullmatch(filed_under) else user_id
        filename = f"{prefix}_{ticket_id}_{message_id}_{uuid.uuid4().hex}.webp"
        out_path = out_dir / filename

        buf = io.BytesIO()
        # ⛔ exif / xmp / icc_profile are written EMPTY on purpose: a phone photo says where it was
        # taken (GPS), when, and on what device, and none of that belongs in a support thread.
        # method=4 is the encoder's default: 6 costs about twice the CPU for a few percent of size.
        img.save(buf, format="WEBP", quality=85, method=4, exif=b"", xmp=b"", icc_profile=b"")
        final_bytes = buf.getvalue()
        out_path.write_bytes(final_bytes)

        conn.execute(
            "INSERT INTO ticket_attachments "
            "(id, ticket_id, message_id, user_id, filename, width, height, bytes) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (att_id, ticket_id, message_id, user_id, filename,
             img.width, img.height, len(final_bytes)),
        )
        conn.commit()

        return {
            "id": att_id,
            "ticket_id": ticket_id,
            "message_id": message_id,
            "filename": filename,
            "width": img.width,
            "height": img.height,
            "bytes": len(final_bytes),
        }
    finally:
        conn.close()


def get_attachments_for_ticket(ticket_id: str, user_id: str = None) -> list[dict]:
    """List every attachment on a ticket. If user_id is given, verify ownership
    (admins bypass this at the router layer)."""
    conn = get_connection()
    try:
        # Ownership check
        if user_id:
            owner = conn.execute(
                "SELECT user_id FROM support_tickets WHERE id = ?",
                (ticket_id,),
            ).fetchone()
            if not owner or owner[0] != user_id:
                return []
        rows = conn.execute(
            "SELECT * FROM ticket_attachments WHERE ticket_id = ? ORDER BY created_at ASC",
            (ticket_id,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def get_attachment_path(ticket_id: str, filename: str, user_id: str = None) -> Path | None:
    """Resolve a stored attachment. Enforces ownership (unless caller is admin
    at the router layer). Guards against path traversal."""
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT ta.filename, ta.user_id, t.user_id AS owner_id FROM ticket_attachments ta "
            "JOIN support_tickets t ON ta.ticket_id = t.id "
            "WHERE ta.ticket_id = ? AND ta.filename = ?",
            (ticket_id, filename),
        ).fetchone()
        if not row:
            return None
        if user_id and row["owner_id"] != user_id:
            return None
    finally:
        conn.close()
    # Reject any funny business in the filename.
    if "/" in filename or "\\" in filename or ".." in filename:
        return None
    for d in (_dir(), _fallback_dir(), ATTACH_DIR):
        path = d / filename
        if path.exists():
            return path
    return None


def delete_attachment(attachment_id: str, user_id: str = None) -> bool:
    """Remove an attachment. Owner or admin only."""
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT ta.filename, ta.user_id FROM ticket_attachments ta WHERE ta.id = ?",
            (attachment_id,),
        ).fetchone()
        if not row:
            return False
        if user_id and row["user_id"] != user_id:
            return False
        conn.execute("DELETE FROM ticket_attachments WHERE id = ?", (attachment_id,))
        # A report's picture that is deleted is no longer the report's picture: the pointer and what it said
        # about the picture go in the same commit as the row.
        _forget_report_picture(conn, attachment_id, "")
        conn.commit()
        # Remove the file if we can find it. This is best-effort; the DB row
        # is the source of truth.
        for d in (_dir(), _fallback_dir(), ATTACH_DIR):
            path = d / row["filename"]
            if path.exists():
                try: os.remove(path)
                except OSError: pass
                break
        return True
    finally:
        conn.close()


# ── Release 3: the report's picture (the pointer) ────────────────────────────

def _forget_report_picture(conn, attachment_id: str, flags: str) -> None:
    """The report that pointed at this attachment points at nothing, and its flags become `flags`. The caller
    commits. A database from before reports has no such table: nothing pointed at anything there."""
    try:
        conn.execute("UPDATE report_context SET attachment_id = NULL, flags = ? WHERE attachment_id = ?",
                     (flags, attachment_id))
    except sqlite3.OperationalError as e:
        if "no such table" not in str(e).lower():
            raise


def picture_flags(hidden: bool, source: str) -> str:
    """What report_context.flags says about a picture just stored: "picture", plus "redacted" when the member's
    amounts were hidden in it, plus "chosen" when the member chose the file (any other source is the page)."""
    words = [FLAG_PICTURE]
    if hidden:
        words.append(FLAG_REDACTED)
    if source == "chosen":
        words.append(FLAG_CHOSEN)
    return ",".join(words)


def has_report(ticket_id: str) -> bool:
    """True when the conversation is a report with a context row (the one place a picture's pointer lives)."""
    conn = get_connection()
    try:
        return conn.execute("SELECT 1 FROM report_context WHERE ticket_id = ?", (ticket_id,)).fetchone() is not None
    except sqlite3.OperationalError:          # a database from before reports
        return False
    finally:
        conn.close()


def report_picture(ticket_id: str) -> dict | None:
    """The report's picture: the stored attachment its context row points at, as a ticket_attachments row.
    None when it has none, and when the pointer names a row that is gone (or one on another conversation)."""
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT a.* FROM report_context rc JOIN ticket_attachments a "
            "ON a.id = rc.attachment_id AND a.ticket_id = rc.ticket_id WHERE rc.ticket_id = ?",
            (ticket_id,)).fetchone()
        return dict(row) if row else None
    except sqlite3.OperationalError:          # a database from before reports
        return None
    finally:
        conn.close()


def set_report_picture(ticket_id: str, attachment_id: str, flags: str) -> bool:
    """Point the report at its picture. ONCE: True when this call set it, False when the report already has a
    stored picture (two uploads raced, and the other one won) or has no context row. A pointer left on a row
    that is gone counts as none, so a report can never be stuck without a picture it may still be given."""
    conn = get_connection()
    try:
        cur = conn.execute(
            "UPDATE report_context SET attachment_id = ?, flags = ? WHERE ticket_id = ? AND ("
            "attachment_id IS NULL OR attachment_id NOT IN (SELECT id FROM ticket_attachments WHERE ticket_id = ?))",
            (attachment_id, flags, ticket_id, ticket_id))
        conn.commit()
        return (cur.rowcount or 0) == 1
    finally:
        conn.close()


# ── Release 3: keeping (180 days after the conversation closed) ──────────────

def _stamp(t: datetime) -> str:
    """A time as auth.db stores one (CURRENT_TIMESTAMP): 'YYYY-MM-DD HH:MM:SS', UTC. A naive time is UTC."""
    t = t if t.tzinfo else t.replace(tzinfo=timezone.utc)
    return t.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def _remove_stored_file(filename: str) -> bool:
    """Remove a stored picture's file from both folders. True when no copy is left (one that was never there
    is fine); False when a copy would not go.

    ⛔ The folders are read as they are, NEVER through _dir(): that creates the folder and writes a marker, and
    a sweep on a machine with no pictures must leave nothing behind. A name that is not a plain file name is
    not one this module wrote: no path is built from it."""
    if not filename or Path(filename).name != filename or filename in (".", ".."):
        return True
    gone = True
    for folder in (ATTACH_DIR, _fallback_dir()):
        try:
            os.remove(Path(folder) / filename)
        except FileNotFoundError:
            pass
        except OSError:
            gone = False
    return gone


def _expired_flags(flags: str) -> str:
    """What the flags read once the picture is deleted: "expired", keeping whether amounts were hidden in it
    and whether the member chose it (the owner's "What was sent" still says both)."""
    had = {f for f in (flags or "").split(",") if f}
    return ",".join([FLAG_EXPIRED] + [f for f in (FLAG_REDACTED, FLAG_CHOSEN) if f in had])


def sweep_expired(now: datetime | None = None, days: int = PICTURE_RETAIN_DAYS, limit: int = 500) -> dict:
    """Delete the pictures of reports whose conversation has been closed for `days` days: the file, the row,
    and the report's pointer (its flags then read "expired"). By the same clock, the pictures the TEAM attached
    under its replies in such a conversation. Returns {"ok", "deleted", "failed"}; never raises.

    * CLOSED FOR 180 DAYS is: status 'resolved' and updated_at older than that. Closing stamps updated_at and
      a member's reply reopens the conversation, so nothing is deleted early; a reply of ours after closing
      only keeps it longer.
    * ⛔ TWO KINDS AND NO OTHER. A report's picture (ruling R3-1): an attachment a report's context points at.
      And the team's picture under a reply (owner's go-ahead 2026-12-28): an attachment whose uploader is not
      the member the conversation belongs to. It can show the member's account as we saw it, so it is kept no
      longer than their report's picture. A screenshot the MEMBER attached, through the Support form or under
      a reply of theirs, is never swept, however old its conversation: it goes with their account.
    * The file goes first. One that is already missing is fine. One that will not go (any other OSError)
      counts as failed and KEEPS its row, so the next day tries again: a row is never deleted while its
      bytes may still be on the volume.
    * One short commit per picture, oldest first, `limit` a run. `ok` is False when a picture would not
      go or the pass could not finish. The log line carries the two counts and nothing else."""
    deleted = failed = 0
    finished = False
    try:
        cutoff = _stamp((now or datetime.now(timezone.utc)) - timedelta(days=days))
        conn = get_connection()
        try:
            rows = conn.execute(
                "SELECT a.id, a.filename, a.ticket_id FROM ticket_attachments a "
                "JOIN support_tickets t ON t.id = a.ticket_id "
                "WHERE t.status = 'resolved' AND t.updated_at < ? "
                "AND (a.id IN (SELECT attachment_id FROM report_context WHERE attachment_id IS NOT NULL) "
                "     OR (a.user_id IS NOT NULL AND t.user_id IS NOT NULL AND a.user_id != t.user_id)) "
                "ORDER BY a.created_at, a.rowid LIMIT ?",
                (cutoff, int(limit))).fetchall()
            for row in rows:
                if not _remove_stored_file(row["filename"]):
                    failed += 1
                    continue
                said = conn.execute("SELECT flags FROM report_context WHERE attachment_id = ?", (row["id"],)).fetchone()
                conn.execute("DELETE FROM ticket_attachments WHERE id = ?", (row["id"],))
                if said is not None:        # a report's picture: its pointer goes. The team's has no pointer.
                    _forget_report_picture(conn, row["id"], _expired_flags(said["flags"]))
                conn.commit()
                deleted += 1
            finished = True
        finally:
            conn.close()
    except Exception:  # noqa: BLE001 -- the clock that calls this outlives a bad night
        log.exception("[support-pictures] sweep failed")
    log.info("[support-pictures] sweep: deleted=%d failed=%d", deleted, failed)
    return {"ok": finished and failed == 0, "deleted": deleted, "failed": failed}
