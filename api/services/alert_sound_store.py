# api/services/alert_sound_store.py — Alerts v2 (2026-12-28): a member's own alert sounds, kept on the server.
#
# A sound recorded with the microphone or uploaded in Alert settings used to live in ONE browser's IndexedDB, so the
# desktop app, the phone and a second browser never had it, and an alert set to play it fell back to the chime there.
# This store is the member's copy everywhere: id, name, kind, the audio's type and its bytes.
#
# ⛔ ITS OWN DATABASE FILE (`alert_sounds.db`, beside auth.db), never a table in auth.db: auth.db is on every
# request's path (sessions), and audio is the largest thing any member writes. A slow audio write must never hold the
# session lock.
# ⛔ SCOPED TO THE MEMBER IN EVERY QUERY. A sound id alone opens nothing: another member's id is the same "not found".
import os
import sqlite3
import time
import uuid

from api.services import auth_db

MAX_BYTES = 2 * 1024 * 1024            # the client's own cap (alerts2/alertSounds.js MAX_BYTES): ~8 s of audio
MAX_PER_MEMBER = 30
NAME_MAX = 40
KINDS = ("recorded", "uploaded")
MIME_OK = ("audio/webm", "audio/ogg", "audio/mpeg", "audio/mp4", "audio/wav", "audio/x-wav", "audio/aac", "audio/x-m4a")


def _db_path() -> str:
    return os.path.join(os.path.dirname(auth_db._DB_PATH), "alert_sounds.db")


def _conn() -> sqlite3.Connection:
    conn = sqlite3.connect(_db_path(), timeout=3, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS alert_sounds (
            id       TEXT PRIMARY KEY,
            user_id  TEXT NOT NULL,
            name     TEXT NOT NULL,
            kind     TEXT NOT NULL,
            mime     TEXT NOT NULL,
            size     INTEGER NOT NULL,
            audio    BLOB NOT NULL,
            created  REAL NOT NULL
        )""")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_alert_sounds_user ON alert_sounds(user_id)")
    return conn


class SoundRefused(ValueError):
    """A sound the store will not keep; the message is the member's sentence."""


def _clean_name(name) -> str:
    text = " ".join(str(name or "").split())[:NAME_MAX]
    return text or "My sound"


def _clean_mime(mime) -> str:
    base = str(mime or "").split(";")[0].strip().lower()
    if base not in MIME_OK:
        raise SoundRefused("That file is not a sound this app can play.")
    return base


def _meta(row) -> dict:
    return {"id": row["id"], "name": row["name"], "kind": row["kind"], "mime": row["mime"],
            "size": row["size"], "created": row["created"]}


def list_sounds(user_id: str) -> list[dict]:
    """The member's sounds, oldest first, without their audio."""
    conn = _conn()
    try:
        rows = conn.execute("SELECT id, name, kind, mime, size, created FROM alert_sounds WHERE user_id = ? "
                            "ORDER BY created", (user_id,)).fetchall()
        return [_meta(r) for r in rows]
    finally:
        conn.close()


def get_audio(user_id: str, sound_id: str):
    """(mime, bytes) of one of the member's sounds, or None."""
    conn = _conn()
    try:
        row = conn.execute("SELECT mime, audio FROM alert_sounds WHERE id = ? AND user_id = ?",
                           (sound_id, user_id)).fetchone()
        return (row["mime"], bytes(row["audio"])) if row else None
    finally:
        conn.close()


def add_sound(user_id: str, *, name, kind, mime, audio: bytes, sound_id: str | None = None) -> dict:
    """Keep one sound. `sound_id` lets a browser move a sound it already had (`mine:<id>`) without changing the id
    its alerts point at; it must be the client's own shape and not already taken."""
    if not audio:
        raise SoundRefused("That sound is empty.")
    if len(audio) > MAX_BYTES:
        raise SoundRefused("That sound is too long. Keep it under 8 seconds.")
    kind = kind if kind in KINDS else "uploaded"
    mime = _clean_mime(mime)
    sid = str(sound_id or "")
    if not (sid.startswith("mine:") and 6 <= len(sid) <= 40 and all(c.isalnum() or c in ":-_" for c in sid)):
        sid = f"mine:{uuid.uuid4().hex[:12]}"
    conn = _conn()
    try:
        count = conn.execute("SELECT COUNT(*) FROM alert_sounds WHERE user_id = ?", (user_id,)).fetchone()[0]
        if count >= MAX_PER_MEMBER:
            raise SoundRefused(f"You have {MAX_PER_MEMBER} sounds already. Delete one to add another.")
        taken = conn.execute("SELECT user_id FROM alert_sounds WHERE id = ?", (sid,)).fetchone()
        if taken:
            if taken["user_id"] != user_id:
                sid = f"mine:{uuid.uuid4().hex[:12]}"          # never reveal or touch another member's row
            else:
                row = conn.execute("SELECT id, name, kind, mime, size, created FROM alert_sounds WHERE id = ?",
                                   (sid,)).fetchone()
                return _meta(row)                                # already moved: the same answer, no second copy
        now = time.time()
        conn.execute("INSERT INTO alert_sounds (id, user_id, name, kind, mime, size, audio, created) "
                     "VALUES (?,?,?,?,?,?,?,?)", (sid, user_id, _clean_name(name), kind, mime, len(audio), audio, now))
        conn.commit()
        return {"id": sid, "name": _clean_name(name), "kind": kind, "mime": mime, "size": len(audio), "created": now}
    finally:
        conn.close()


def rename_sound(user_id: str, sound_id: str, name) -> dict | None:
    conn = _conn()
    try:
        cur = conn.execute("UPDATE alert_sounds SET name = ? WHERE id = ? AND user_id = ?",
                           (_clean_name(name), sound_id, user_id))
        conn.commit()
        if cur.rowcount != 1:
            return None
        row = conn.execute("SELECT id, name, kind, mime, size, created FROM alert_sounds WHERE id = ?",
                           (sound_id,)).fetchone()
        return _meta(row)
    finally:
        conn.close()


def delete_sound(user_id: str, sound_id: str) -> bool:
    conn = _conn()
    try:
        cur = conn.execute("DELETE FROM alert_sounds WHERE id = ? AND user_id = ?", (sound_id, user_id))
        conn.commit()
        return cur.rowcount == 1
    finally:
        conn.close()
