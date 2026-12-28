"""Release 6: the weekly "What's new". Product news in three groups (New, Improved, Fixed), one plain line each.

Who writes a line: the owner, in the small editor in the Support inbox, and a coding session, through the
machine door (api/routers/whats_new.py, the PUSH_SECRET bearer). Who makes a week visible: the owner, and only
the owner, with his own signed-in press. Members see a week only after that.

⛔ NOTHING HERE SENDS BY ITSELF. A session, a job and the machine door can only DRAFT lines. Publishing, taking
a week back and the Discord post exist only as the owner's routes; this module has no scheduled work and no
caller that publishes. The Discord post is ONE message to the room the app already announces in
(alert_taxonomy.channels purpose "desk", ruling R6-1), sent inside the owner's press and only when he ticked
the box, at most once per week (discord_at), with every mention switched off.

⛔ PUBLISH SENDS ONLY WHAT THE OWNER READ. His read of a week carries a stamp of its lines as they stood
(lines_stamp), and a publish must hand that stamp back. A line added, changed, moved or removed since then
gives the week another stamp: the publish is refused with 409, nothing is published and nothing is posted,
and he reads the week again. The check and the publish are one write transaction, and the Discord post is
built from the lines that transaction read.

⛔ NO MEMBER DATA. The tables hold product news. A line never carries an address or a mention (an "@" is
refused at every door), "credit" is a yes or no that shows "from a member's report" and never a name, and
"ref" is a private note for the owner ("R-1042", "PR 6301") that members are never sent.

A week is named by its Monday in New York ("2026-12-21").
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Optional
from zoneinfo import ZoneInfo

import requests

from api.services import support_notices
from api.services.alert_taxonomy import channels
from api.services.auth_db import get_connection
from api.services.discord_reports import without_invisible

log = logging.getLogger(__name__)

_ET = ZoneInfo("America/New_York")

GROUPS = (("new", "New"), ("improved", "Improved"), ("fixed", "Fixed"))      # the order members read them in
GROUP_KEYS = tuple(key for key, _ in GROUPS)
LINE_MIN, LINE_MAX = 3, 160
WEEK_LINES_MAX = 30
REF_MAX = 40
MEMBER_WEEKS = 26            # how many published weeks a member is sent
ADMIN_MORE_WEEKS = 12        # the editor: this week, then this many more
DRAFT_WEEKS = 12             # the machine door's list: at most this many draft weeks
OWNER, SESSION = "owner", "session"
DRAFT, PUBLISHED = "draft", "published"
POSITION_MAX = 9999

# How far from this week a NEW week may be started. The owner: a year back, eight weeks ahead (a week that
# already exists is always his to edit). A session: four weeks back, one ahead, and nowhere else.
OWNER_REACH = (52, 8)
DOOR_REACH = (4, 1)
# A line a session drafts with NO week named goes to this week, or past the published weeks to the first one that
# is not: at most this many weeks ahead. It was one, and then a week published early left the door with nowhere to
# put a line until Monday ("That week is published", the final walk 2026-12-28). A week a session NAMES is still
# held to DOOR_REACH.
DOOR_MOVE_WEEKS = 4

# The Discord post (spec B9, ruling R6-1).
WEBHOOK_PURPOSE = "desk"     # alert_taxonomy.channels: the room the app already announces in
POST_NAME = "UCT Intelligence"
POST_MAX = 2000
POST_TIMEOUT_S = 10
POST_MORE = "More in the app."
CREDIT_WORDS = "from a member's report"

# The refusals, each a sentence the editor or the tool shows as it is.
LINE_LENGTH = "A line needs 3 to 160 characters"
LINE_ADDRESS = "A line cannot carry an address or a mention"
DRAFT_LINK = "A drafted line cannot carry a link"     # the door's sentence for a link, and for an invite sent through the door
LINE_INVITE = "A line cannot carry a Discord invite"  # the owner's own line: he may link anywhere else, never an invite
UNKNOWN_GROUP = "Unknown group"
WEEK_FULL = "That week is full"
BAD_WEEK = "Bad week"
BAD_CREDIT = "credit must be true or false"
BAD_POSITION = "Bad position"
NOTE_LENGTH = "A note can be at most 40 characters"
NOTE_ADDRESS = "A note cannot carry an address or a mention"
NOTE_LINK = "A note cannot carry a link"
LINE_NOT_FOUND = "Line not found"
WEEK_NOT_FOUND = "Week not found"
NOTHING_TO_PUBLISH = "Nothing to publish"
WEEK_CHANGED = "This week changed since you last read it. Read it again, then publish."
ALREADY_POSTED = "Already posted in Discord"
PUBLISH_FIRST = "Publish the week first"
WEEK_PUBLISHED = "That week is published"
NOT_A_SESSIONS_DRAFT = "Only a session's own draft in an unpublished week can be removed"

SKIPPED, POSTED, FAILED, ALREADY, NOT_SET_UP = "skipped", "posted", "failed", "already", "not_set_up"
# The request left and no answer came back (a timeout, a connection that broke): Discord may have taken the post.
UNKNOWN = "unknown"


class Refused(Exception):
    """A rule said no. status is the HTTP status the routes answer with, sentence what they say."""

    def __init__(self, status: int, sentence: str):
        super().__init__(sentence)
        self.status, self.sentence = status, sentence


# ─── time: which week ───────────────────────────────────────────────────────

def _utc(t: Optional[datetime]) -> datetime:
    if t is None:
        return datetime.now(timezone.utc)
    return (t if t.tzinfo else t.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)


def _stamp(t: datetime) -> str:
    """A time the way auth.db writes one (CURRENT_TIMESTAMP): UTC, to the second."""
    return _utc(t).strftime("%Y-%m-%d %H:%M:%S")


def week_of(now: Optional[datetime] = None) -> str:
    """The week `now` is in: its Monday in New York, as "YYYY-MM-DD"."""
    day = _utc(now).astimezone(_ET).date()
    return (day - timedelta(days=day.weekday())).isoformat()


def _next(week: str) -> str:
    return (date.fromisoformat(week) + timedelta(days=7)).isoformat()


_WEEK = re.compile(r"\d{4}-\d{2}-\d{2}")
_MONTHS = ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
           "November", "December")


def parse_week(week) -> date:
    """A week's Monday as a date. Anything that is not "YYYY-MM-DD", not a real day or not a Monday: Bad week."""
    if not isinstance(week, str) or not _WEEK.fullmatch(week):
        raise Refused(400, BAD_WEEK)
    try:
        day = date.fromisoformat(week)
    except ValueError:
        raise Refused(400, BAD_WEEK)
    if day.weekday() != 0:
        raise Refused(400, BAD_WEEK)
    return day


def _within(week: str, now: Optional[datetime], reach) -> bool:
    """Whether a week is close enough to this one to be started: at most reach[0] weeks back and reach[1] ahead."""
    weeks = (parse_week(week) - date.fromisoformat(week_of(now))).days // 7
    return -reach[0] <= weeks <= reach[1]


def date_words(week: str, now: Optional[datetime] = None) -> str:
    """"December 21", and with the year when it is not this year (New York's): "December 21, 2025"."""
    day = date.fromisoformat(week)
    words = f"{_MONTHS[day.month - 1]} {day.day}"
    return words if day.year == _utc(now).astimezone(_ET).year else f"{words}, {day.year}"


def week_label(week: str, now: Optional[datetime] = None) -> str:
    return f"Week of {date_words(week, now)}"


# ─── the rules for what a line may hold ─────────────────────────────────────

# Characters with no place in one plain line: controls, the bidirectional overrides and isolates, and the two
# Unicode line separators. Each becomes a space, and runs of whitespace become one.
_UNSEEN = set(range(0, 32)) | {127} | set(range(0x80, 0xA0)) | set(range(0x202A, 0x202F)) \
    | set(range(0x2066, 0x206A)) | {0x2028, 0x2029}
_LINK = re.compile(r"http|://|www\.", re.IGNORECASE)
# A Discord invite needs no "http" to be one. No line carries it, the owner's included: the post escapes marks,
# not addresses.
_INVITE = re.compile(r"discord\.gg/|discord\.com/invite", re.IGNORECASE)
_READ_MAX = 2000             # nothing longer than this is even cleaned: it cannot be a line or a note


def _one_line(text: str) -> str:
    # Characters nobody can see (zero-width, direction controls) are taken out first, so a text made only of
    # them is empty and is refused as an empty one; the other unseen ones part two words, as before.
    cleaned = "".join(" " if ord(ch) in _UNSEEN else ch for ch in without_invisible(support_notices.clean_typed(text)))
    return " ".join(cleaned.split())


def clean_line(text, *, door: bool = False) -> str:
    """One line as it is stored: trimmed, on one line, whitespace collapsed, unseen characters gone. Refused
    (400) when it is not 3 to 160 characters or holds an "@" or a Discord invite; through the machine door also
    when it holds any link."""
    if not isinstance(text, str) or len(text) > _READ_MAX:
        raise Refused(400, LINE_LENGTH)
    line = _one_line(text)
    if not LINE_MIN <= len(line) <= LINE_MAX:
        raise Refused(400, LINE_LENGTH)
    if "@" in line:
        raise Refused(400, LINE_ADDRESS)
    if door and (_LINK.search(line) or _INVITE.search(line)):
        raise Refused(400, DRAFT_LINK)
    if _INVITE.search(line):
        raise Refused(400, LINE_INVITE)
    return line


def clean_ref(text) -> str:
    """A session's private note for the owner ("R-1042", "PR 6301"): one line, at most REF_MAX characters, and
    like a line it never carries an address or a link. Nothing at all is fine."""
    if text is None:
        return ""
    if not isinstance(text, str) or len(text) > _READ_MAX:
        raise Refused(400, NOTE_LENGTH)
    ref = _one_line(text)
    if len(ref) > REF_MAX:
        raise Refused(400, NOTE_LENGTH)
    if "@" in ref:
        raise Refused(400, NOTE_ADDRESS)
    if _LINK.search(ref):
        raise Refused(400, NOTE_LINK)
    return ref


def clean_group(grp) -> str:
    if not isinstance(grp, str) or grp not in GROUP_KEYS:
        raise Refused(400, UNKNOWN_GROUP)
    return grp


def clean_credit(credit) -> bool:
    """True or false. Nothing given is false. Anything else is refused: a yes is never guessed."""
    if credit is None:
        return False
    if isinstance(credit, bool):
        return credit
    raise Refused(400, BAD_CREDIT)


def clean_position(position) -> int:
    if isinstance(position, bool) or not isinstance(position, int) or not 0 <= position <= POSITION_MAX:
        raise Refused(400, BAD_POSITION)
    return position


# ─── the store ──────────────────────────────────────────────────────────────

def _open():
    from api.services.auth_db import ensure_support_ready
    ensure_support_ready()                 # the tables are the support migration's: see auth_db._RELEASE_6_DDL
    return get_connection()


_ENTRY_COLUMNS = "id, week, grp, line, credit, source, ref, position"
# New, Improved, Fixed, and inside a group the owner's order, then the order the lines were written in.
_ENTRY_ORDER = ("ORDER BY CASE grp WHEN 'new' THEN 0 WHEN 'improved' THEN 1 ELSE 2 END,"
                " position ASC, created_at ASC, rowid ASC")


def _entry(r) -> dict:
    """A line as the owner's editor reads it."""
    return {"id": r["id"], "grp": r["grp"], "line": r["line"], "credit": bool(r["credit"]), "source": r["source"],
            "ref": r["ref"], "position": r["position"]}


def _door_entry(r) -> dict:
    """A line as the machine door answers it."""
    return {"id": r["id"], "grp": r["grp"], "line": r["line"], "credit": bool(r["credit"]), "source": r["source"],
            "ref": r["ref"]}


def _entries(conn, week: str) -> list:
    return conn.execute(f"SELECT {_ENTRY_COLUMNS} FROM whats_new_entries WHERE week = ? {_ENTRY_ORDER}",
                        (week,)).fetchall()


def _week_row(conn, week: str):
    return conn.execute("SELECT week, status, published_at, discord_at FROM whats_new_weeks WHERE week = ?",
                        (week,)).fetchone()


def lines_stamp(entries) -> str:
    """What a week's lines are right now, as one short opaque text: each line in the order it is read, by its id,
    its group, its text and its credit. An add, an edit, a move, a credit change or a delete gives another one.
    The owner's read of a week carries it and his publish hands it back (publish): only what he read goes out."""
    seen = [[e["id"], e["grp"], e["line"], 1 if e["credit"] else 0] for e in entries]
    return hashlib.sha256(json.dumps(seen, ensure_ascii=True, separators=(",", ":")).encode("ascii")).hexdigest()[:20]


def _week(conn, row, now: Optional[datetime]) -> dict:
    """A week as the owner's editor reads it, with the stamp of its lines as they stand."""
    entries = _entries(conn, row["week"])
    return {"week": row["week"], "label": week_label(row["week"], now), "status": row["status"],
            "published_at": row["published_at"], "discord_at": row["discord_at"], "stamp": lines_stamp(entries),
            "entries": [_entry(e) for e in entries]}


def _grouped(entries) -> list:
    """Lines as a member reads them: New, Improved, Fixed in that order, a group with no lines left out, and of
    each line only its text and whether it is credited."""
    groups = []
    for key, label in GROUPS:
        items = [{"line": e["line"], "credit": bool(e["credit"])} for e in entries if e["grp"] == key]
        if items:
            groups.append({"key": key, "label": label, "items": items})
    return groups


def _begin(conn) -> None:
    conn.execute("BEGIN IMMEDIATE")


def _insert(conn, week: str, grp: str, line: str, credit: bool, source: str, ref: str, now: datetime) -> str:
    """Add one line at the end of its group. The caller holds the transaction and has checked the rules."""
    if conn.execute("SELECT COUNT(*) FROM whats_new_entries WHERE week = ?", (week,)).fetchone()[0] >= WEEK_LINES_MAX:
        raise Refused(409, WEEK_FULL)
    last = conn.execute("SELECT MAX(position) FROM whats_new_entries WHERE week = ? AND grp = ?",
                        (week, grp)).fetchone()[0]
    entry_id = str(uuid.uuid4())
    conn.execute(
        "INSERT INTO whats_new_entries (id, week, grp, line, credit, source, ref, position, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (entry_id, week, grp, line, 1 if credit else 0, source, ref, 0 if last is None else min(last + 1, POSITION_MAX),
         _stamp(now), _stamp(now)))
    return entry_id


def _entry_by_id(conn, entry_id: str):
    return conn.execute(f"SELECT {_ENTRY_COLUMNS} FROM whats_new_entries WHERE id = ?", (entry_id,)).fetchone()


# ─── what members read ──────────────────────────────────────────────────────

def member_view(now: Optional[datetime] = None) -> dict:
    """{"latest", "weeks"}: the published weeks that have lines, newest first, at most MEMBER_WEEKS. Never a
    draft, a private note, where a line came from or an id."""
    conn = _open()
    try:
        weeks = [r["week"] for r in conn.execute(
            "SELECT w.week FROM whats_new_weeks w WHERE w.status = 'published'"
            " AND EXISTS (SELECT 1 FROM whats_new_entries e WHERE e.week = w.week)"
            " ORDER BY w.week DESC LIMIT ?", (MEMBER_WEEKS,)).fetchall()]
        out = [{"week": week, "label": week_label(week, now), "groups": _grouped(_entries(conn, week))}
               for week in weeks]
    finally:
        conn.close()
    return {"latest": out[0]["week"] if out else None, "weeks": out}


# ─── the owner's editor ─────────────────────────────────────────────────────

def webhook() -> str:
    """The announcements room's webhook, read NOW through the one channel registry (never kept from import):
    blanking the variable switches the post off at the next press."""
    return (channels.resolve_webhook(WEBHOOK_PURPOSE) or "").strip()


def admin_view(now: Optional[datetime] = None) -> dict:
    """{"this_week", "discord_ready", "weeks"}: this week first (even when nothing is written for it yet: it is
    not stored until a line is), then the ADMIN_MORE_WEEKS newest others."""
    this_week = week_of(now)
    conn = _open()
    try:
        row = _week_row(conn, this_week)
        first = _week(conn, row, now) if row else {
            "week": this_week, "label": week_label(this_week, now), "status": DRAFT, "published_at": None,
            "discord_at": None, "stamp": lines_stamp([]), "entries": []}
        others = conn.execute(
            "SELECT week, status, published_at, discord_at FROM whats_new_weeks WHERE week != ?"
            " ORDER BY week DESC LIMIT ?", (this_week, ADMIN_MORE_WEEKS)).fetchall()
        weeks = [first] + [_week(conn, r, now) for r in others]
    finally:
        conn.close()
    return {"this_week": this_week, "discord_ready": bool(webhook()), "weeks": weeks}


def add_entry(week, grp, line, credit=None, now: Optional[datetime] = None) -> dict:
    """The owner adds a line. The week is made, as a draft, when it does not exist yet."""
    parse_week(week)
    grp, line, credit, now = clean_group(grp), clean_line(line), clean_credit(credit), _utc(now)
    conn = _open()
    try:
        _begin(conn)
        try:
            if _week_row(conn, week) is None:
                if not _within(week, now, OWNER_REACH):
                    raise Refused(400, BAD_WEEK)
                conn.execute("INSERT INTO whats_new_weeks (week, status, created_at) VALUES (?, 'draft', ?)",
                             (week, _stamp(now)))
            entry_id = _insert(conn, week, grp, line, credit, OWNER, "", now)
            conn.commit()
        except BaseException:
            conn.rollback()
            raise
        return _entry(_entry_by_id(conn, entry_id))
    finally:
        conn.close()


def patch_entry(entry_id: str, *, grp=None, line=None, credit=None, position=None,
                now: Optional[datetime] = None) -> dict:
    """The owner changes a line: any of its group, its text, its credit and its place. A line moved to another
    group goes to that group's end unless a place is given. A session's draft whose text, group or credit he
    really changes becomes his line: a session can no longer remove it (delete_draft)."""
    changes: dict = {}
    if grp is not None:
        changes["grp"] = clean_group(grp)
    if line is not None:
        changes["line"] = clean_line(line)
    if credit is not None:
        changes["credit"] = 1 if clean_credit(credit) else 0
    if position is not None:
        changes["position"] = clean_position(position)
    conn = _open()
    try:
        _begin(conn)
        try:
            held = _entry_by_id(conn, entry_id)
            if held is None:
                raise Refused(404, LINE_NOT_FOUND)
            if "grp" in changes and changes["grp"] != held["grp"] and "position" not in changes:
                last = conn.execute("SELECT MAX(position) FROM whats_new_entries WHERE week = ? AND grp = ?",
                                    (held["week"], changes["grp"])).fetchone()[0]
                changes["position"] = 0 if last is None else min(last + 1, POSITION_MAX)
            if held["source"] == SESSION and any(
                    name in changes and changes[name] != held[name] for name in ("grp", "line", "credit")):
                changes["source"] = OWNER
            if changes:
                sets = ", ".join(f"{column} = ?" for column in changes)
                conn.execute(f"UPDATE whats_new_entries SET {sets}, updated_at = ? WHERE id = ?",
                             (*changes.values(), _stamp(_utc(now)), entry_id))
            conn.commit()
        except BaseException:
            conn.rollback()
            raise
        return _entry(_entry_by_id(conn, entry_id))
    finally:
        conn.close()


def delete_entry(entry_id: str) -> None:
    conn = _open()
    try:
        cur = conn.execute("DELETE FROM whats_new_entries WHERE id = ?", (entry_id,))
        if not cur.rowcount:
            conn.rollback()
            raise Refused(404, LINE_NOT_FOUND)
        conn.commit()
    finally:
        conn.close()


# ─── publishing, and the one Discord post (the owner's press only) ──────────

def _escape(line: str) -> str:
    """A line for the Discord post, shown as it was written: support_notices.md (no link of its own, no web
    address Discord would link), then a backslash before every mark Discord reads as formatting (bold, italic,
    strikethrough, spoiler, code, heading, quote, list) and before "<", so nothing a line holds can draw a
    mention, a channel, a timestamp or an emoji of its own."""
    return _FORMAT.sub(r"\\\1", support_notices.md(line))


_FORMAT = re.compile("([*_~|" + chr(0x60) + "#><-])")
_BULLET = chr(0x2022)


def post_text(week: str, entries, base_url: str, now: Optional[datetime] = None) -> str:
    """The Discord post for a week (spec B9): plain text, at most POST_MAX characters. Too long: whole lines
    leave from the end (a group left with no line leaves too) and "More in the app." is said before the last
    line."""
    head = f"**What's new this week** (week of {date_words(week, now)})"
    foot = f"In the app: Help, then What's new. <{base_url}>"
    blocks = [[f"**{g['label']}**"] + [
        f"{_BULLET} {_escape(i['line'])}" + (f" ({CREDIT_WORDS})" if i["credit"] else "") for i in g["items"]]
        for g in _grouped(entries)]
    cut = False

    def text() -> str:
        return "\n".join([head] + [line for block in blocks for line in block] + ([POST_MORE] if cut else []) + [foot])

    while len(text()) > POST_MAX and blocks:
        cut = True
        blocks[-1].pop()
        if len(blocks[-1]) <= 1:                  # only its heading is left
            blocks.pop()
    return text()[:POST_MAX]


# Errors that prove the request never reached Discord: the connection was never made, or the address could not
# be used at all. Every other error may have come after Discord took the post.
_NEVER_LEFT = (requests.exceptions.ConnectTimeout, requests.exceptions.InvalidURL, requests.exceptions.MissingSchema,
               requests.exceptions.InvalidSchema)


def _send(url: str, content: str) -> str:
    """ONE post to the announcements room. POSTED on a 2xx answer. FAILED when Discord answered with anything
    else (a clear refusal) or the request never left. UNKNOWN when it left and no answer came back (a timeout,
    a connection that broke, an error we cannot place): Discord may have taken it, so it is never called
    failed. Never raises, and never logs the address (a webhook's address is its credential)."""
    try:
        r = requests.post(url, json={"username": POST_NAME, "content": content, "allowed_mentions": {"parse": []}},
                          timeout=POST_TIMEOUT_S, allow_redirects=False)
    except _NEVER_LEFT as e:
        log.warning("[whats-new] the Discord post could not be sent (%s)", type(e).__name__)
        return FAILED
    except Exception as e:  # noqa: BLE001
        log.warning("[whats-new] Discord did not answer the post (%s): it may or may not be there", type(e).__name__)
        return UNKNOWN
    if 200 <= r.status_code < 300:
        return POSTED
    log.warning("[whats-new] Discord did not take the post (HTTP %s)", r.status_code)
    return FAILED


def _post_once(week: str, now: datetime, entries=None) -> str:
    """Post the week in Discord, at most once ever. The week's discord_at is taken BEFORE the post goes out, so
    two presses at once cannot both post; a post Discord did not take, or did not answer, gives it back, so it
    can be tried again (after a look in the room, when the answer is UNKNOWN). `entries` are the lines a
    publish read inside its own transaction: the post is built from them. Without them (the owner's "try
    again" on a published week) the lines are read here."""
    url = webhook()
    if not url:
        return NOT_SET_UP
    claim = _stamp(now)
    conn = _open()
    try:
        cur = conn.execute("UPDATE whats_new_weeks SET discord_at = ? WHERE week = ? AND discord_at IS NULL",
                           (claim, week))
        conn.commit()
        if not cur.rowcount:
            return ALREADY
        if entries is None:
            entries = _entries(conn, week)
    finally:
        conn.close()
    said = _send(url, post_text(week, entries, support_notices.dashboard_url(), now))
    if said == POSTED:
        return POSTED
    conn = _open()
    try:
        conn.execute("UPDATE whats_new_weeks SET discord_at = NULL WHERE week = ? AND discord_at = ?", (week, claim))
        conn.commit()
    finally:
        conn.close()
    return said


def _read_week(week: str, now: Optional[datetime]) -> dict:
    conn = _open()
    try:
        return _week(conn, _week_row(conn, week), now)
    finally:
        conn.close()


def publish(week, post: bool = False, stamp=None, now: Optional[datetime] = None) -> dict:
    """The owner publishes a week: members see it from now. published_at is kept from the first time. With
    `post` (the box he ticked, and only a real True) the week is also posted in Discord, once. A post that fails
    never undoes the publish. {"ok", "week", "discord"}.

    `stamp` is the stamp of the week as he last read it (lines_stamp, in his editor's read). When it is missing
    or is not the week's stamp NOW, the week changed after he read it: 409, nothing is published and nothing is
    posted. The look and the publish are ONE write transaction, so a line that lands between them cannot slip
    in, and the Discord post is built from the lines that transaction read."""
    parse_week(week)
    now = _utc(now)
    conn = _open()
    try:
        _begin(conn)
        try:
            if _week_row(conn, week) is None:
                raise Refused(404, WEEK_NOT_FOUND)
            entries = _entries(conn, week)
            if not isinstance(stamp, str) or stamp != lines_stamp(entries):
                raise Refused(409, WEEK_CHANGED)
            if not entries:
                raise Refused(400, NOTHING_TO_PUBLISH)
            conn.execute("UPDATE whats_new_weeks SET status = 'published', published_at = COALESCE(published_at, ?)"
                         " WHERE week = ?", (_stamp(now), week))
            conn.commit()
        except BaseException:
            conn.rollback()
            raise
    finally:
        conn.close()
    said = _post_once(week, now, entries) if post is True else SKIPPED
    return {"ok": True, "week": _read_week(week, now), "discord": said}


def post_again(week, now: Optional[datetime] = None) -> dict:
    """The owner tries the Discord post again for a published week that was never posted. {"discord"}."""
    parse_week(week)
    now = _utc(now)
    conn = _open()
    try:
        row = _week_row(conn, week)
        if row is None:
            raise Refused(404, WEEK_NOT_FOUND)
        if row["status"] != PUBLISHED:
            raise Refused(400, PUBLISH_FIRST)
        if row["discord_at"]:
            raise Refused(409, ALREADY_POSTED)
        if not conn.execute("SELECT COUNT(*) FROM whats_new_entries WHERE week = ?", (week,)).fetchone()[0]:
            raise Refused(400, NOTHING_TO_PUBLISH)
    finally:
        conn.close()
    said = _post_once(week, now)
    if said == ALREADY:                           # another press got there between the look and the post
        raise Refused(409, ALREADY_POSTED)
    return {"discord": said}


def unpublish(week, now: Optional[datetime] = None) -> dict:
    """The owner hides a week from members again. discord_at is kept, so it is never posted twice; a post that
    went out stays in Discord. {"ok", "week"}."""
    parse_week(week)
    conn = _open()
    try:
        cur = conn.execute("UPDATE whats_new_weeks SET status = 'draft' WHERE week = ?", (week,))
        if not cur.rowcount:
            conn.rollback()
            raise Refused(404, WEEK_NOT_FOUND)
        conn.commit()
    finally:
        conn.close()
    return {"ok": True, "week": _read_week(week, now)}


# ─── the machine door: a session drafts, and nothing else ───────────────────

def drafts(now: Optional[datetime] = None) -> dict:
    """{"this_week", "weeks"}: the draft weeks that have lines, newest first. Product news only."""
    conn = _open()
    try:
        weeks = [r["week"] for r in conn.execute(
            "SELECT w.week FROM whats_new_weeks w WHERE w.status = 'draft'"
            " AND EXISTS (SELECT 1 FROM whats_new_entries e WHERE e.week = w.week)"
            " ORDER BY w.week DESC LIMIT ?", (DRAFT_WEEKS,)).fetchall()]
        out = [{"week": week, "status": DRAFT, "entries": [_door_entry(e) for e in _entries(conn, week)]}
               for week in weeks]
    finally:
        conn.close()
    return {"this_week": week_of(now), "weeks": out}


def draft(grp, line, credit=None, ref=None, week=None, now: Optional[datetime] = None) -> dict:
    """A session drafts one line. {"entry", "week", "created", "moved"}.

    No week given: this week, or the first week after it that is not published, at most DOOR_MOVE_WEEKS ahead
    ("moved" True; 409 only when every one of them is published). A week that is given must be near this one
    (DOOR_REACH) and not published (409). The same group and line already in that
    week, compared without case: the line that is there comes back with "created" False and nothing is stored."""
    grp, line, credit, ref, now = clean_group(grp), clean_line(line, door=True), clean_credit(credit), clean_ref(ref), _utc(now)
    moved = False
    if week is not None:
        parse_week(week)
        if not _within(week, now, DOOR_REACH):
            raise Refused(400, BAD_WEEK)
    conn = _open()
    try:
        _begin(conn)
        try:
            if week is None:
                week = week_of(now)
                for _ in range(DOOR_MOVE_WEEKS):
                    row = _week_row(conn, week)
                    if row is None or row["status"] != PUBLISHED:
                        break
                    week, moved = _next(week), True
            row = _week_row(conn, week)
            if row is not None and row["status"] == PUBLISHED:
                raise Refused(409, WEEK_PUBLISHED)
            if row is None:
                conn.execute("INSERT INTO whats_new_weeks (week, status, created_at) VALUES (?, 'draft', ?)",
                             (week, _stamp(now)))
            same = [e for e in _entries(conn, week) if e["grp"] == grp and e["line"].casefold() == line.casefold()]
            if same:
                conn.rollback()
                return {"entry": _door_entry(same[0]), "week": week, "created": False, "moved": moved}
            entry_id = _insert(conn, week, grp, line, credit, SESSION, ref, now)
            conn.commit()
        except BaseException:
            conn.rollback()
            raise
        return {"entry": _door_entry(_entry_by_id(conn, entry_id)), "week": week, "created": True, "moved": moved}
    finally:
        conn.close()


def delete_draft(entry_id: str) -> None:
    """A session removes a line: only one a session drafted, and only while its week is not published."""
    conn = _open()
    try:
        _begin(conn)
        try:
            held = conn.execute(
                "SELECT e.source, w.status FROM whats_new_entries e JOIN whats_new_weeks w ON w.week = e.week"
                " WHERE e.id = ?", (entry_id,)).fetchone()
            if held is None:
                raise Refused(404, LINE_NOT_FOUND)
            if held["source"] != SESSION or held["status"] != DRAFT:
                raise Refused(409, NOT_A_SESSIONS_DRAFT)
            conn.execute("DELETE FROM whats_new_entries WHERE id = ?", (entry_id,))
            conn.commit()
        except BaseException:
            conn.rollback()
            raise
    finally:
        conn.close()


# ─── what the Friday digest says (support_digest.py) ────────────────────────

def draft_waiting(now: Optional[datetime] = None) -> Optional[dict]:
    """The oldest week that has lines and is still a draft: {"week", "label", "lines"}, or None."""
    conn = _open()
    try:
        row = conn.execute(
            "SELECT w.week AS week, COUNT(e.id) AS n FROM whats_new_weeks w JOIN whats_new_entries e ON e.week = w.week"
            " WHERE w.status = 'draft' GROUP BY w.week ORDER BY w.week ASC LIMIT 1").fetchone()
    finally:
        conn.close()
    if row is None:
        return None
    return {"week": row["week"], "label": week_label(row["week"], now), "lines": int(row["n"])}
