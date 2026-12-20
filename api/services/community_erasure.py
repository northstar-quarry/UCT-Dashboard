"""Account deletion for The Floor / community store (`community.db`).

⛔⛔ THE GAP THIS CLOSES (iOS app program PR-7a, 2026-12-19). `journal_two.account_purge.purge_user_data`
runs its SQL on the auth.db connection it is handed. The Floor lives in its OWN SQLite file
(`community_store._db_path()`, `/data/community.db`), so no statement on that connection reached it:
a deleted member kept every vote, reaction, bookmark, read marker, notification, report they filed and
image they uploaded, and every post kept their member id. `tests/test_alert_erasure.py`'s census
carried all of it as "UNPURGED member data: community.db".

⭐ THE RULING (owner decision 2026-12-19, UCT iOS app plan v2 section 2): a deleted member's Floor and
chat POSTS ARE KEPT, so a conversation other members replied to still reads; the author is shown as
"Former member" in a muted color. Everything else of theirs is removed:

  * FORMER_MEMBER: `threads.author_id`, `posts.author_id`, `messages.author_id` are set to
    `FORMER_MEMBER_ID`. ⛔ Never NULL: a NULL author is how the store marks a SYSTEM / UCT Mentor
    thread or message (it renders as "UCT Mentor"), and `posts.author_id` is NOT NULL. The router
    renders the sentinel (and any author id with no account row) as "Former member"
    (`api/routers/community.py::_attach_authors`). Before the reassignment, the images the member
    uploaded are cut out of those bodies (`_strip_own_images`): the files are deleted below, and a
    kept post must not point at a missing file or carry the member's id in an image URL.
  * DELETE by `user_id` (`COMMUNITY_TABLES`): their reactions, votes, emoji reactions, bookmarks,
    read markers, poll votes, acknowledgement, mute row and call-record opt-in. A Floor vote is
    also a term in the denormalised `score` of the post it was cast on, so each affected thread
    and post is re-scored from the votes that remain (`_rescore`), the same SUM `toggle_vote` uses.
  * DELETE by another member key (`COMMUNITY_KEYED`): the notification events they caused
    (`floor_events.actor_id`) or received (`floor_events.target_user_id`), and their file
    attachments (`floor_attachments.owner_id`).
  * ANONYMISE (`COMMUNITY_ANONYMISED`): a report they FILED stays, so moderation of the reported
    content is not lost, with `reporter_id` cleared ('' where NOT NULL).
  * Their chat @-mention inbox rows (`mentions.mentioned_user_id`) are deleted too. They are
    reported under `mentions_to_member_deleted`, not in `rows_deleted`: a table called `mentions`
    already exists in another store (buzz_store's public social mentions) and the account-deletion
    census is keyed by table NAME, so listing it here would mark that one "purged".
  * ON DISK: the member's upload directory `<COMMUNITY_UPLOAD_DIR>/<user_id>` (Floor/chat images)
    and any attachment file under the upload root. `purge_rows` (what a restore and the tombstone
    sweep replay) never touches a filesystem.

The pattern is `member_store_erasure`'s: the store is opened through ITS OWN module's connection,
under ITS OWN write lock, with its path read at CALL time; a file that does not exist holds nobody
and is never created. community.db IS backed up (`store_backup.STORES`, "community"), so a restore
replays this through `account_tombstones.STORE_REPLAYS["community"]`, and the 6-hourly tombstone
sweep replays it on the live store (a late writer).

The literal tuples below are read by AST (`tools/account_deletion_manifest.py`): they are the ONE
list of what this purge deletes, clears and reassigns.
"""
from __future__ import annotations

import contextlib
import json
import logging
import os
import shutil
import sqlite3
from typing import Any, Iterable

log = logging.getLogger("community_erasure")

#: What a kept post's author id becomes. Not a member id (ours are UUIDs), never NULL (= UCT Mentor).
FORMER_MEMBER_ID = "former-member"
#: How the Floor names it (api/routers/community.py, app/src/floor2/util.jsx).
FORMER_MEMBER_NAME = "Former member"

#: community.db -- one `DELETE ... WHERE user_id = ?` each.
COMMUNITY_TABLES = (
    "reactions",
    "message_reactions",
    "poll_votes",
    "floor_votes",
    "floor_reactions",
    "floor_bookmarks",
    "read_state",
    "chat_read_state",
    "acks",
    "muted_users",
    "call_record_optin",
)

#: community.db -- (table, column holding the member's id): `DELETE FROM <t> WHERE <col> = ?`.
COMMUNITY_KEYED = (
    ("floor_events", "actor_id"),
    ("floor_events", "target_user_id"),
    ("floor_attachments", "owner_id"),
    # iOS PR-6: blocks in BOTH directions (who they blocked, and who blocked them) and the
    # content filter's hit log (no text, but keyed to the member).
    ("member_blocks", "blocker_id"),
    ("member_blocks", "blocked_id"),
    ("ugc_filter_hits", "user_id"),
)

#: community.db -- (table, column): the row stays, the member's id is cleared ('' where NOT NULL).
COMMUNITY_ANONYMISED = (
    ("reports", "reporter_id"),
    ("chat_reports", "reporter_id"),
)

#: community.db -- (table, column): the row stays, the author becomes FORMER_MEMBER_ID.
COMMUNITY_FORMER_MEMBER = (
    ("threads", "author_id"),
    ("posts", "author_id"),
    ("messages", "author_id"),
)

#: Chat @-mentions OF the member (their mention inbox). See the module docstring for why this is
#: not in COMMUNITY_KEYED.
_MENTIONS_SQL = "DELETE FROM mentions WHERE mentioned_user_id = ?"


def _rowcount(cur) -> int:
    return cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0


def _image_prefix(user_id: str) -> str:
    return f"/api/community/images/{user_id}/"


def _strip_nodes(node: Any, prefix: str) -> tuple[Any, int]:
    """A TipTap node with every image node whose src is under `prefix` removed. Returns (node, cut)."""
    if isinstance(node, dict):
        cut = 0
        kids = node.get("content")
        if isinstance(kids, list):
            kept = []
            for child in kids:
                if (isinstance(child, dict) and str(child.get("type", "")).lower().endswith("image")
                        and str((child.get("attrs") or {}).get("src") or "").startswith(prefix)):
                    cut += 1
                    continue
                child, n = _strip_nodes(child, prefix)
                cut += n
                kept.append(child)
            if cut:
                node = {**node, "content": kept}
        return node, cut
    return node, 0


def _strip_own_images(conn: sqlite3.Connection, user_id: str, errors: list[str]) -> int:
    """Cut the member's own uploaded images out of the bodies of their threads, posts and messages
    (TipTap JSON). A body that is not JSON keeps its text; a plain-text URL to the image is removed."""
    prefix = _image_prefix(user_id)
    cut_total = 0
    for table, col in COMMUNITY_FORMER_MEMBER:
        try:
            rows = conn.execute(
                f"SELECT id, body FROM {table} WHERE {col} = ? AND body LIKE ?",
                (user_id, f"%{prefix}%")).fetchall()
        except sqlite3.Error as e:
            if "no such table" not in str(e).lower():
                errors.append(f"community.db {table} (images): {e}")
            continue
        for row_id, body in rows:
            try:
                doc = json.loads(body)
                new, cut = _strip_nodes(doc, prefix)
                new_body = json.dumps(new, separators=(",", ":"))
            except (TypeError, ValueError):
                cut, new_body = body.count(prefix), body
            if prefix in new_body:                     # a link or a text URL left behind
                new_body = new_body.replace(prefix, "/api/community/images/" + FORMER_MEMBER_ID + "/")
                cut = cut or 1
            if cut:
                conn.execute(f"UPDATE {table} SET body = ? WHERE id = ?", (new_body, row_id))
                cut_total += cut
    return cut_total


def _rescore(conn: sqlite3.Connection, user_id: str) -> list[tuple[str, int]]:
    """The (target_type, target_id) the member voted on. Read BEFORE their votes are deleted."""
    try:
        return [(t, int(i)) for t, i in conn.execute(
            "SELECT target_type, target_id FROM floor_votes WHERE user_id = ?", (user_id,)).fetchall()]
    except sqlite3.Error:
        return []


def _apply_rescore(conn: sqlite3.Connection, targets: list[tuple[str, int]], errors: list[str]) -> None:
    for target_type, target_id in targets:
        table = "threads" if target_type == "thread" else "posts" if target_type == "post" else None
        if table is None:
            continue
        try:
            score = conn.execute(
                "SELECT COALESCE(SUM(dir), 0) FROM floor_votes WHERE target_type=? AND target_id=?",
                (target_type, target_id)).fetchone()[0]
            conn.execute(f"UPDATE {table} SET score=? WHERE id=?", (score, target_id))
        except sqlite3.Error as e:
            if "no such" not in str(e).lower():
                errors.append(f"community.db rescore {table} {target_id}: {e}")


def purge_rows(user_id: str, conn: sqlite3.Connection) -> dict[str, Any]:
    """The DATABASE half: every community.db row of the member, on `conn`, then ONE commit.
    Nothing on disk. This is what a restore and the tombstone sweep replay. Idempotent."""
    uid = str(user_id)
    errors: list[str] = []
    deleted: dict[str, int] = {}
    anonymised: dict[str, int] = {}
    reassigned: dict[str, int] = {}

    def _run(table: str, sql: str, params: tuple) -> int:
        try:
            return _rowcount(conn.execute(sql, params))
        except sqlite3.Error as e:
            if "no such table" not in str(e).lower():
                errors.append(f"community.db {table}: {e}")
                log.warning("community purge failed on %s for %s: %s", table, uid, e)
            return 0

    images_cut = _strip_own_images(conn, uid, errors)
    for table, col in COMMUNITY_FORMER_MEMBER:
        reassigned[table] = reassigned.get(table, 0) + _run(
            table, f"UPDATE {table} SET {col} = ? WHERE {col} = ?", (FORMER_MEMBER_ID, uid))
    voted_on = _rescore(conn, uid)
    for table in COMMUNITY_TABLES:
        deleted[table] = deleted.get(table, 0) + _run(table, f"DELETE FROM {table} WHERE user_id = ?", (uid,))
    for table, col in COMMUNITY_KEYED:
        deleted[table] = deleted.get(table, 0) + _run(table, f"DELETE FROM {table} WHERE {col} = ?", (uid,))
    _apply_rescore(conn, voted_on, errors)
    for table, col in COMMUNITY_ANONYMISED:
        anonymised.setdefault(table, 0)
        try:
            notnull = {c[1] for c in conn.execute(f'PRAGMA table_info("{table}")') if c[3]}
            blank = "''" if col in notnull else "NULL"
            anonymised[table] += _rowcount(conn.execute(
                f'UPDATE "{table}" SET "{col}" = {blank} WHERE "{col}" = ?', (uid,)))
        except sqlite3.Error as e:
            if "no such table" not in str(e).lower():
                errors.append(f"community.db {table}.{col}: {e}")
    mentions = _run("mentions", _MENTIONS_SQL, (uid,))
    try:
        conn.commit()
    except sqlite3.Error as e:
        errors.append(f"community.db commit: {e}")
    return {"ok": not errors, "rows_deleted": deleted, "rows_anonymised": anonymised,
            "rows_reassigned": reassigned, "images_cut_from_bodies": images_cut,
            "mentions_to_member_deleted": mentions, "errors": errors}


def still_present(conn: sqlite3.Connection, user_ids: Iterable[str]) -> list[str]:
    """The ids that still own, author or are named in any community.db row this purge covers."""
    pairs = ([(t, "user_id") for t in COMMUNITY_TABLES] + list(COMMUNITY_KEYED)
             + list(COMMUNITY_ANONYMISED) + list(COMMUNITY_FORMER_MEMBER)
             + [("mentions", "mentioned_user_id")])
    out = set()
    for uid in user_ids:
        for table, col in pairs:
            try:
                if conn.execute(f"SELECT 1 FROM {table} WHERE {col} = ? LIMIT 1", (uid,)).fetchone():
                    out.add(uid)
                    break
            except sqlite3.Error:
                continue
    return sorted(out)


def members_in(conn: sqlite3.Connection) -> list[str]:
    """Every member id a copy of community.db names (a restored copy's population)."""
    out: set[str] = set()
    pairs = [(t, "user_id") for t in COMMUNITY_TABLES] + list(COMMUNITY_KEYED) + list(COMMUNITY_FORMER_MEMBER)
    for table, col in pairs:
        try:
            out.update(r[0] for r in conn.execute(f"SELECT DISTINCT {col} FROM {table} WHERE {col} IS NOT NULL"))
        except sqlite3.Error:
            continue
    out.discard(FORMER_MEMBER_ID)
    out.discard("")
    return sorted(str(u) for u in out)


def replay(conn: sqlite3.Connection, user_ids: Iterable[str], *, verify_authors: bool = True) -> dict[str, Any]:
    """`account_tombstones.STORE_REPLAYS["community"]`: the DB half for every tombstoned id on `conn`
    (a restored copy, or the live store under the tombstone sweep). `verify_authors` is the
    saved-indicator store's; nothing to do here."""
    ids = sorted({str(u) for u in user_ids if u})
    replayed, errors, deleted = [], [], 0
    for uid in ids:
        try:
            rep = purge_rows(uid, conn)
        except Exception as e:  # noqa: BLE001 -- reported; still_present says what it means
            errors.append(f"{uid}: {type(e).__name__}: {e}")
            continue
        errors.extend(f"{uid}: {e}" for e in rep["errors"])
        deleted += sum(rep["rows_deleted"].values())
        replayed.append(uid)
    return {"replayed": replayed, "errors": errors, "rows_deleted": deleted,
            "authors_scrubbed": 0, "still_present": still_present(conn, ids)}


# ── the live half ────────────────────────────────────────────────────────────────────────

def live_path() -> str:
    from api.services import community_store
    return community_store._db_path()


@contextlib.contextmanager
def live_connection():
    """The LIVE store under its own write lock; yields None when the file does not exist (it holds
    nobody, and opening it would create it). Keep the block short: the Floor's writers wait on it."""
    from api.services import community_store
    path = community_store._db_path()
    if not path or not os.path.exists(path):
        yield None
        return
    with community_store._WRITE_LOCK, contextlib.closing(community_store.get_connection()) as conn:
        yield conn


def _upload_root() -> str:
    from api.routers.community import _upload_dir
    return _upload_dir()


def _remove_files(user_id: str, attachment_paths: list[str], errors: list[str]) -> int:
    """The member's upload directory and their attachment files under the upload root."""
    removed = 0
    try:
        root = os.path.realpath(_upload_root())
        udir = os.path.realpath(os.path.join(root, user_id))
        if udir.startswith(root + os.sep) and os.path.isdir(udir):
            shutil.rmtree(udir, ignore_errors=True)
            removed += 1
        for p in attachment_paths:
            rp = os.path.realpath(p if os.path.isabs(p) else os.path.join(root, p))
            if rp.startswith(root + os.sep) and os.path.isfile(rp):
                os.remove(rp)
                removed += 1
    except Exception as e:  # noqa: BLE001 -- disk cleanup never masks the DB purge's result
        errors.append(f"community uploads: {type(e).__name__}: {e}")
    return removed


def purge_user(user_id: str) -> dict[str, Any]:
    """The live purge for one member: the rows (`purge_rows`), then their files. Never raises."""
    if not user_id:
        return {"ok": False, "rows_deleted": {}, "rows_anonymised": {}, "rows_reassigned": {},
                "errors": ["no user id"]}
    uid = str(user_id)
    empty = {"rows_deleted": {t: 0 for t in (*COMMUNITY_TABLES, *(t for t, _c in COMMUNITY_KEYED))},
             "rows_anonymised": {t: 0 for t, _c in COMMUNITY_ANONYMISED},
             "rows_reassigned": {t: 0 for t, _c in COMMUNITY_FORMER_MEMBER}}
    try:
        with live_connection() as conn:
            if conn is None:
                rep = {"ok": True, "absent": True, **empty, "errors": []}
                attachments: list[str] = []
            else:
                try:
                    attachments = [r[0] for r in conn.execute(
                        "SELECT path FROM floor_attachments WHERE owner_id = ?", (uid,)).fetchall()]
                except sqlite3.Error:
                    attachments = []
                rep = purge_rows(uid, conn)
    except Exception as e:  # noqa: BLE001 -- reported, never raised into the account deletion
        log.warning("community purge could not open the store for %s: %s", uid, e)
        return {"ok": False, **empty, "files_removed": 0, "errors": [f"community.db: {type(e).__name__}: {e}"]}
    errors = list(rep["errors"])
    rep["files_removed"] = _remove_files(uid, attachments, errors)
    rep["errors"] = errors
    rep["ok"] = not errors
    return rep
