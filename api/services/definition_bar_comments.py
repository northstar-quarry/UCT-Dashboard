"""H13 (2026-11-29) -- COMMENTS ON A BAR OF A SHARED INDICATOR.

A comment is a short note on one bar of one indicator ("it fired here and should not have"), kept per definition id
and bar time. WHO MAY READ AND WRITE A THREAD:

  * the indicator's AUTHOR, on their own definition;
  * a member it is SHARED WITH: a member holding a copy installed from the author's share link (the copy's
    server-recorded ``origin``: the author's id and definition id), while that link is still on. Their comment
    lands on the AUTHOR's thread, so the author and every member holding a copy read one conversation.

Nobody else: a member who holds no copy, or holds one whose link the author turned off, reads their own copy's
thread instead (they are its author). Nothing here takes a member id from the request: the server resolves the
caller and the thread from the caller's own stored copy.

PRIVACY. A comment is shown with ``by`` = ``you`` / ``author`` / ``member``, never another member's id or name. On
account deletion (`user_definitions_erasure.MEMBER_TABLES`) a member's own comments go, and so does every comment on
a thread whose author is the leaver (the indicator itself is gone; ``owner_id``, deleted there too).

A FIX FROM A COMMENT. ``can_propose`` is true for the author only. The builder then puts the comment into the
assistant's box (the member's own words, said as a comment on that bar); what comes back is a proposal like any
other, applied only when the author presses Apply, through the normal authoring door. Nothing here writes a
definition.

The statements live in this module (the store's content module is append-only by its own AST rail), on the store's
own connection and write lock, with the table self-ensured like `user_definition_relint.py`'s.
"""
from __future__ import annotations

import contextlib
import re
import time
from typing import Any, Optional

from api.services import user_definitions as ud

_SCHEMA = """
CREATE TABLE IF NOT EXISTS definition_bar_comments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id    TEXT    NOT NULL,
  def_id      TEXT    NOT NULL,
  bar_time    TEXT    NOT NULL,
  user_id     TEXT    NOT NULL,
  body        TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_definition_bar_comments_thread
  ON definition_bar_comments(owner_id, def_id, bar_time, id);
CREATE INDEX IF NOT EXISTS idx_definition_bar_comments_user
  ON definition_bar_comments(user_id);
"""

MAX_BODY_CHARS = 1000
#: the most comments one member may add to one thread in a day, and the most a thread holds
PER_MEMBER_PER_DAY = 50
PER_THREAD = 2000
#: a bar's time as the chart's bars carry it: a session date, or epoch seconds / milliseconds
_BAR_TIME = re.compile(r"^(?:\d{4}-\d{2}-\d{2}|\d{9,13})$")


class CommentRefused(Exception):
    """A refusal the member reads: ``status`` and a sentence."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def _ensure(c) -> None:
    ud._ensure(c)
    c.executescript(_SCHEMA)


def clean_bar_time(bar_time: Any) -> str:
    t = str(bar_time if bar_time is not None else "").strip()
    if not _BAR_TIME.match(t):
        raise CommentRefused(400, "That is not a bar of this chart.")
    return t


def clean_body(body: Any) -> str:
    text = body.strip() if isinstance(body, str) else ""
    if not text:
        raise CommentRefused(400, "Write the comment first.")
    if len(text) > MAX_BODY_CHARS:
        raise CommentRefused(400, f"A comment is at most {MAX_BODY_CHARS} characters.")
    return text


def thread_for(user_id: Any, def_id: str) -> dict:
    """``{owner_id, def_id, role}`` of the thread the caller's definition ``def_id`` belongs to.

    ``role`` is ``author`` (the caller's own definition, or a copy whose link is off) or ``member`` (a copy installed
    from a share link that is still on: the thread is the author's). Raises `CommentRefused` 404 when the caller holds
    no such definition."""
    uid = str(user_id or "")
    if not uid:
        raise CommentRefused(401, "Sign in to comment.")
    try:
        mine = ud.get(uid, def_id)
    except ValueError:
        mine = None
    if mine is None:
        raise CommentRefused(404, "You have no indicator with that id.")
    origin = (mine.get("definition") or {}).get("origin")
    present, author = ud._origin_author_of(mine.get("definition") or {})
    if present and author and str(author) != uid and isinstance(origin, dict) and origin.get("def_id"):
        src_id = str(origin["def_id"])
        try:
            alive = ud.get(str(author), src_id) is not None and ud.share_status(str(author), src_id) is not None
        except ValueError:
            alive = False
        if alive:
            return {"owner_id": str(author), "def_id": src_id, "role": "member"}
    return {"owner_id": uid, "def_id": def_id, "role": "author"}


def _by(row, uid: str) -> str:
    if row["user_id"] == uid:
        return "you"
    return "author" if row["user_id"] == row["owner_id"] else "member"


def _public(row, uid: str) -> dict:
    return {"id": int(row["id"]), "barTime": row["bar_time"], "body": row["body"], "by": _by(row, uid),
            "createdAt": int(row["created_at"]),
            # the caller may delete their own, and the author anything on their own thread
            "canDelete": row["user_id"] == uid or row["owner_id"] == uid}


def list_comments(user_id: Any, def_id: str, bar_time: Any = None) -> dict:
    """The thread's comments (one bar's, when ``bar_time`` is given), oldest first, and which bars have any."""
    thread = thread_for(user_id, def_id)
    uid = str(user_id)
    when = clean_bar_time(bar_time) if bar_time not in (None, "") else None
    with contextlib.closing(ud._connect()) as c:
        _ensure(c)
        args = [thread["owner_id"], thread["def_id"]]
        sql = "SELECT * FROM definition_bar_comments WHERE owner_id = ? AND def_id = ?"
        if when is not None:
            sql += " AND bar_time = ?"
            args.append(when)
        rows = c.execute(sql + " ORDER BY id LIMIT 500", args).fetchall()
        bars = [r[0] for r in c.execute(
            "SELECT DISTINCT bar_time FROM definition_bar_comments WHERE owner_id = ? AND def_id = ? "
            "ORDER BY bar_time", (thread["owner_id"], thread["def_id"])).fetchall()]
    return {"role": thread["role"], "canPropose": thread["role"] == "author",
            "comments": [_public(r, uid) for r in rows], "bars": bars}


def add_comment(user_id: Any, def_id: str, bar_time: Any, body: Any, *, now: Optional[float] = None) -> dict:
    thread = thread_for(user_id, def_id)
    uid = str(user_id)
    when = clean_bar_time(bar_time)
    text = clean_body(body)
    stamp = int(now if now is not None else time.time())
    with ud._WRITE_LOCK, contextlib.closing(ud._connect()) as c:
        _ensure(c)
        today = c.execute(
            "SELECT COUNT(*) FROM definition_bar_comments WHERE owner_id = ? AND def_id = ? AND user_id = ? "
            "AND created_at >= ?", (thread["owner_id"], thread["def_id"], uid, stamp - 86400)).fetchone()[0]
        if today >= PER_MEMBER_PER_DAY:
            raise CommentRefused(429, f"You have added {PER_MEMBER_PER_DAY} comments here today. Try again tomorrow.")
        held = c.execute("SELECT COUNT(*) FROM definition_bar_comments WHERE owner_id = ? AND def_id = ?",
                         (thread["owner_id"], thread["def_id"])).fetchone()[0]
        if held >= PER_THREAD:
            raise CommentRefused(409, "This indicator holds as many comments as it can. Delete an old one first.")
        cur = c.execute(
            "INSERT INTO definition_bar_comments (owner_id, def_id, bar_time, user_id, body, created_at) "
            "VALUES (?,?,?,?,?,?)", (thread["owner_id"], thread["def_id"], when, uid, text, stamp))
        c.commit()
        row = c.execute("SELECT * FROM definition_bar_comments WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _public(row, uid)


def delete_comment(user_id: Any, def_id: str, comment_id: Any) -> bool:
    """Delete one comment: the caller's own, or any on a thread the caller is the author of."""
    thread = thread_for(user_id, def_id)
    uid = str(user_id)
    try:
        cid = int(comment_id)
    except (TypeError, ValueError):
        raise CommentRefused(400, "That is not a comment.") from None
    with ud._WRITE_LOCK, contextlib.closing(ud._connect()) as c:
        _ensure(c)
        n = c.execute(
            "DELETE FROM definition_bar_comments WHERE id = ? AND owner_id = ? AND def_id = ? "
            "AND (user_id = ? OR owner_id = ?)", (cid, thread["owner_id"], thread["def_id"], uid, uid)).rowcount
        c.commit()
    return n > 0
