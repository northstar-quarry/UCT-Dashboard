"""Server drafts: the words a member typed that have not landed yet, kept on the server per device (Lane X13).

THE GAP. A note's words reach the server through the editor's own autosave (800 ms after a keystroke). Until that
save lands, and whenever it cannot (a refused save, a conflict, a tab closed or crashed inside the window), the words
lived only in this browser's crash draft (`uct.j2.notedraft.<noteId>`), so a draft started on the desktop could not be
continued on the phone. The same for the widget a member was building (`uct.nb.widgetDraft.<uid>`).

THE MODEL: ONE ROW PER (member, kind, key, DEVICE). Each device writes ONLY its own row, so two devices can never
overwrite each other's words here: there is no write conflict to resolve, and nothing is ever last-write-wins across
devices. A reader takes the newest row (by the draft's own time) and OFFERS it through the editor's existing recovery
decision (`chooseLocalRecovery`): never applied, and a Restore is sent on the revision the words were typed on, so a
note that moved since answers 409 and the editor's reconcile forks, never clobbers (the notebook's single-writer rules
are untouched: this store never writes a note).

  * `rev` counts the writes of one row (revisioned); `client_at` is the draft's own time (ms), `src` the client class
    that wrote it ("On your iPhone").
  * kind `note`: the note must be the member's own and not in Trash (404 otherwise, so a draft can never name another
    account's note: the vault rule of #5560 holds on the server, too). A draft whose words EQUAL the note's is not
    kept (its words are already in the note) and that device's row, if any, goes with it.
  * kind `widget`: key `builder`, the one kept widget draft (`builderDraft.js`).
  * Caps: `MAX_PAYLOAD_BYTES` per draft, `MAX_ROWS_PER_MEMBER` rows. At the cap a write is REFUSED (413 / 409);
    nothing is ever evicted, so no member's words are dropped to make room.
  * Rows go when their words settle (the note saved them, the member restored or discarded the draft) and with the
    account: `user_id` REFERENCES users(id), so `auth._cascade_delete_user`'s foreign-key walk deletes them in the
    account's own transaction (`tests/test_member_drafts.py` proves it). The table lives in auth.db: `auth_db.init_db`
    creates it (`ensure_schema`) and the router hands every call an `auth_db.get_connection()`.

Kill switch `MEMBER_DRAFTS_ENABLED` (default 1, read per request): 0 = every route answers 404, pages stop mirroring
until their next load; every row is KEPT (a stop is never a delete: feedback_kill_switch_never_a_delete).
"""
from __future__ import annotations

import json
import os
import re
import time
from typing import Any

KINDS = ("note", "widget")
MAX_PAYLOAD_BYTES = 2 * 1024 * 1024
MAX_ROWS_PER_MEMBER = 500
_KEY = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
_DEVICE = re.compile(r"^[A-Za-z0-9_-]{6,64}$")

SCHEMA = """
CREATE TABLE IF NOT EXISTS member_drafts (
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL,
    draft_key   TEXT NOT NULL,
    device      TEXT NOT NULL,
    payload     TEXT NOT NULL,
    rev         INTEGER NOT NULL DEFAULT 1,
    client_at   INTEGER,
    src         TEXT,
    updated_at  INTEGER NOT NULL,
    PRIMARY KEY (user_id, kind, draft_key, device)
) WITHOUT ROWID;
"""


class DraftError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def enabled() -> bool:
    return os.environ.get("MEMBER_DRAFTS_ENABLED", "1").strip().lower() not in ("0", "false", "no", "off")


def ensure_schema(conn) -> None:
    conn.executescript(SCHEMA)
    conn.commit()


def _now_ms() -> int:
    return int(time.time() * 1000)


def _check(kind: Any, key: Any, device: Any = None) -> None:
    if kind not in KINDS:
        raise DraftError(404, "No such draft kind.")
    if not isinstance(key, str) or not _KEY.match(key):
        raise DraftError(400, "Bad draft key.")
    if device is not None and (not isinstance(device, str) or not _DEVICE.match(device)):
        raise DraftError(400, "Bad device id.")


def _own_note(conn, user_id: str, note_id: str):
    try:
        return conn.execute(
            "SELECT title, subtitle, body_json FROM j2_notes WHERE id = ? AND user_id = ? AND deleted_at IS NULL",
            (note_id, user_id)).fetchone()
    except Exception:  # noqa: BLE001 -- a schema without deleted_at (older test fixtures)
        return conn.execute("SELECT title, subtitle, body_json FROM j2_notes WHERE id = ? AND user_id = ?",
                            (note_id, user_id)).fetchone()


def _equals_note(note, payload: dict) -> bool:
    """The draft's words are the note's words: title, subtitle and body, the body compared as parsed JSON."""
    if (payload.get("title") or "") != (note[0] or ""):
        return False
    if (payload.get("subtitle") or "") != (note[1] or ""):
        return False
    try:
        return payload.get("bodyJson") == json.loads(note[2] or "null")
    except ValueError:
        return False


def _row(r) -> dict[str, Any]:
    return {"kind": r[0], "key": r[1], "device": r[2], "rev": r[3], "clientAt": r[4], "src": r[5],
            "updatedAt": r[6]}


def list_drafts(conn, user_id: str, kind: str | None = None) -> list[dict[str, Any]]:
    if kind is not None and kind not in KINDS:
        raise DraftError(404, "No such draft kind.")
    sql = ("SELECT kind, draft_key, device, rev, client_at, src, updated_at, LENGTH(payload) FROM member_drafts "
           "WHERE user_id = ?")
    args: list[Any] = [user_id]
    if kind:
        sql += " AND kind = ?"
        args.append(kind)
    sql += " ORDER BY updated_at DESC LIMIT 500"
    out = []
    for r in conn.execute(sql, args).fetchall():
        d = _row(r)
        d["bytes"] = r[7]
        out.append(d)
    return out


def read_draft(conn, user_id: str, kind: str, key: str) -> dict[str, Any] | None:
    """The newest row for (kind, key) across the member's devices, with its payload; None when there is none."""
    _check(kind, key)
    r = conn.execute(
        "SELECT kind, draft_key, device, rev, client_at, src, updated_at, payload FROM member_drafts "
        "WHERE user_id = ? AND kind = ? AND draft_key = ? "
        "ORDER BY COALESCE(client_at, updated_at) DESC, updated_at DESC LIMIT 1",
        (user_id, kind, key)).fetchone()
    if not r:
        return None
    d = _row(r)
    try:
        d["payload"] = json.loads(r[7])
    except ValueError:
        d["payload"] = None
    return d


def write_draft(conn, user_id: str, kind: str, key: str, device: str, payload: Any,
                client_at: Any = None, src: str | None = None) -> dict[str, Any]:
    """Keep this device's draft. Answers `{stored, rev}`; `stored` false with `equal` true when the words are already
    the note's (and this device's row, if any, is gone: its words are in the note)."""
    _check(kind, key, device)
    if not isinstance(payload, dict):
        raise DraftError(400, "A draft is a JSON object.")
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    if len(raw.encode("utf-8")) > MAX_PAYLOAD_BYTES:
        raise DraftError(413, "This draft is too large to keep on the server; it stays on this device.")
    at = client_at if isinstance(client_at, int) and not isinstance(client_at, bool) and client_at > 0 else None
    if kind == "note":
        note = _own_note(conn, user_id, key)
        if note is None:
            raise DraftError(404, "That note is not in your notebook.")
        if _equals_note(note, payload):
            conn.execute("DELETE FROM member_drafts WHERE user_id = ? AND kind = ? AND draft_key = ? AND device = ?",
                         (user_id, kind, key, device))
            conn.commit()
            return {"stored": False, "equal": True, "rev": None}
    exists = conn.execute(
        "SELECT rev FROM member_drafts WHERE user_id = ? AND kind = ? AND draft_key = ? AND device = ?",
        (user_id, kind, key, device)).fetchone()
    if exists is None:
        n = conn.execute("SELECT COUNT(*) FROM member_drafts WHERE user_id = ?", (user_id,)).fetchone()[0]
        if n >= MAX_ROWS_PER_MEMBER:
            raise DraftError(409, "You have too many unsaved drafts on the server; this one stays on this device.")
    now = _now_ms()
    conn.execute(
        "INSERT INTO member_drafts (user_id, kind, draft_key, device, payload, rev, client_at, src, updated_at) "
        "VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?) "
        "ON CONFLICT(user_id, kind, draft_key, device) DO UPDATE SET payload = excluded.payload, "
        "rev = member_drafts.rev + 1, client_at = excluded.client_at, src = excluded.src, "
        "updated_at = excluded.updated_at",
        (user_id, kind, key, device, raw, at, src, now))
    conn.commit()
    rev = conn.execute(
        "SELECT rev FROM member_drafts WHERE user_id = ? AND kind = ? AND draft_key = ? AND device = ?",
        (user_id, kind, key, device)).fetchone()[0]
    return {"stored": True, "rev": rev}


def settle_draft(conn, user_id: str, kind: str, key: str, device: str | None = None,
                 upto_rev: int | None = None) -> int:
    """The draft's words settled (the note saved them, or the member restored or discarded it): remove that device's
    row (`device`), or every device's row for the key when `device` is None. `upto_rev`: only while the row is still
    at most that revision, so a settle racing a newer write from the same device never removes the newer words.
    Answers the rows removed."""
    _check(kind, key, device)
    sql = "DELETE FROM member_drafts WHERE user_id = ? AND kind = ? AND draft_key = ?"
    args: list[Any] = [user_id, kind, key]
    if device is not None:
        sql += " AND device = ?"
        args.append(device)
    if isinstance(upto_rev, int) and not isinstance(upto_rev, bool):
        sql += " AND rev <= ?"
        args.append(upto_rev)
    cur = conn.execute(sql, args)
    conn.commit()
    return cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
