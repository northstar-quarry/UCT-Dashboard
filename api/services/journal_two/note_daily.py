"""Wave 6 (lane E, item 4) — the member's daily note.

"Today" (and Ctrl/Cmd+Alt+D) opens the member's note for today, creating it the
first time: titled `YYYY-MM-DD · Weekday`, in a root `Daily notes` folder made
on first use (simplify pass 2, A3: a member who already has a root `Daily` folder
keeps getting their notes there; it is never renamed and nothing is migrated). The day is the member's ET day, computed by the CLIENT (`todayET`,
lib/calendar.js) and sent here; this module only checks it is a real day.

⛔⛔ EXACTLY ONE PER MEMBER PER DAY, ENFORCED SERVER-SIDE — by the unique index
`idx_j2_notes_daily (user_id, daily_date)`, not by the "is there one yet?" read:
two tabs pressing Today at once can BOTH read "no note yet". The first write of
this transaction (the trashed-holder release) takes SQLite's write lock, so the
second tab waits there, then finds the first's Daily folder, and its insert is
refused by the index — and a refused insert is answered with the note that won,
so the member sees one note either way. (An explicit `BEGIN IMMEDIATE` was
tried and removed: no rail could tell it apart from this, so it was a second
guard nobody could prove.)

The member's daily template (a client preference, sent as `templateId`) seeds
the body and property values at CREATION only; opening the day's note again
never re-applies it over the member's words. A template deleted since makes a
plain daily note and says so (`templateMissing`) — Today must always work.

Since 2027-01-02 it is the ONE note of a day: the Calendar's day shows it and opens it
in place. Words that came to the Calendar another way wait there (calendar.waiting_words)
until the member writes on that day; `add_calendar_words` then puts them at the end of
the note. It only ever adds.

⛔ Nothing here writes `j2_notes` directly: the insert is `notes.create_note`
(with its day and properties, in one write — no later revision to land), the move's
change is `notes.update_note`, and the trashed-holder release is
`notes.release_trashed_daily_date`. The note-write rails (doorEnumeration) read
notes.py, and this keeps every write where they look.
"""
from __future__ import annotations

import json
import logging
import re
import sqlite3
from collections import Counter
from datetime import date
from typing import Any, Callable

from api.services.auth_db import get_connection

logger = logging.getLogger(__name__)

#: The folder a member's daily notes go in when they have none yet (simplify pass 2, A3: was "Daily", which sat
#: right under the panel row "Daily brief").
DAILY_FOLDER_NAME = "Daily notes"
#: Root folder names an existing member's daily notes already live in. Found before `DAILY_FOLDER_NAME` when the
#: member's most recent day does not already say which folder is theirs (final fix I2, `_daily_folder_id`), so a
#: member with both names never gets their days split.
LEGACY_DAILY_FOLDER_NAMES = ("Daily",)
_WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class DailyNoteError(ValueError):
    pass


def parse_day(raw: Any) -> date:
    """A strict `YYYY-MM-DD` that names a real day, or DailyNoteError."""
    if not isinstance(raw, str) or not _DATE_RE.match(raw):
        raise DailyNoteError("date must be YYYY-MM-DD")
    try:
        return date.fromisoformat(raw)
    except ValueError:
        raise DailyNoteError("date is not a real day") from None


def daily_title(day: date) -> str:
    """`2026-09-24 · Thursday` — English weekday names, never the server locale's."""
    return f"{day.isoformat()} · {_WEEKDAYS[day.weekday()]}"


def _daily_folder_id(user_id: str, conn: sqlite3.Connection) -> str:
    """The member's root daily folder, made on first use. In order:
    1. the root folder holding the member's most recent LIVE daily note (latest day), when that folder's name is one
       of the candidate names (legacy or new, any casing) -- final fix I2: a member whose days are in "Daily notes"
       keeps them there when a root "Daily" appears later (a vault import, their own folder), and the mirror;
    2. else a root folder named any legacy name (any casing they gave it; the oldest first);
    3. else one named `DAILY_FOLDER_NAME`, else a new `DAILY_FOLDER_NAME`.
    A most recent day in a folder the member renamed (or moved deeper) is not a daily folder any more: the name order
    decides. No rename, no migration. Inside the caller's transaction: no commit here.

    Follow-up B, item 4a: step 1 looks at the most recent live daily note ITSELF, wherever it is. It used to join
    root folders only, so a most recent day moved into a nested folder or to Unfiled was skipped and an OLDER day's
    root folder decided. Now such a day falls straight through to the name order; nothing older is looked at."""
    from api.services.journal_two import notes as notes_service

    candidates = {n.casefold() for n in (*LEGACY_DAILY_FOLDER_NAMES, DAILY_FOLDER_NAME)}
    latest = conn.execute(
        "SELECT f.id, f.name, f.parent_id FROM j2_notes n"
        " LEFT JOIN j2_note_folders f ON f.id = n.folder_id AND f.user_id = n.user_id"
        " WHERE n.user_id = ? AND n.daily_date IS NOT NULL AND n.deleted_at IS NULL"
        " ORDER BY n.daily_date DESC LIMIT 1",
        (user_id,),
    ).fetchone()
    if (latest and latest["id"] and not latest["parent_id"]
            and str(latest["name"]).casefold() in candidates):
        return latest["id"]
    for name in (*LEGACY_DAILY_FOLDER_NAMES, DAILY_FOLDER_NAME):
        row = conn.execute(
            "SELECT id FROM j2_note_folders WHERE user_id = ?"
            " AND (parent_id IS NULL OR parent_id = '') AND name = ? COLLATE NOCASE"
            " ORDER BY created_at, id LIMIT 1",
            (user_id, name),
        ).fetchone()
        if row:
            return row["id"]
    return notes_service.create_folder(user_id, DAILY_FOLDER_NAME, conn=conn)["id"]


def daily_note_exists(user_id: str, raw_date: Any) -> bool:
    """Final fix I3: is there a LIVE daily note for this member and day (archived counts: it still opens)? A plain
    read on its own connection, outside any write transaction, so the POST door can skip building the plan seed for
    a note it would only open. A bad day raises DailyNoteError, as the door itself would. A note made by another tab
    between this read and the door is still answered by the door (the seed is then dropped, as for any existing
    note)."""
    from api.services.journal_two import notes as notes_service

    iso = parse_day(raw_date).isoformat()
    conn = get_connection()
    try:
        return notes_service.find_daily_note_id(user_id, iso, conn) is not None
    finally:
        conn.close()


#: How much of the day's note a glance reads: enough for a card, never the note.
GLANCE_LINES = 12
GLANCE_CHARS = 240
_LINE_TYPES = frozenset({"paragraph", "heading"})


def _glance_lines(body: Any) -> list[dict[str, Any]]:
    """The first written lines of a stored body, in reading order: `{text, kind}` with kind `heading`, `task` (plus
    `done`) or `text`. An explicit stack, so no depth of nesting can overflow; a body of any other shape reads as
    nothing."""
    from api.services.journal_two import notes as notes_service

    out: list[dict[str, Any]] = []
    stack: list[tuple[Any, dict[str, Any] | None]] = [(body, None)]
    while stack and len(out) < GLANCE_LINES:
        node, task = stack.pop()
        if not isinstance(node, dict):
            continue
        kind = node.get("type")
        attrs = node.get("attrs") if isinstance(node.get("attrs"), dict) else {}
        if isinstance(kind, str) and kind in _LINE_TYPES:
            line = " ".join(notes_service.extract_plain_text({"type": "doc", "content": [node]}).split())
            if line:
                said: dict[str, Any] = {"text": line[:GLANCE_CHARS], "kind": "heading" if kind == "heading" else "text"}
                if task is not None:
                    said = {**said, **task}
                out.append(said)
            continue
        if kind == "taskItem":
            task = {"kind": "task", "done": attrs.get("checked") is True}
        children = node.get("content")
        if isinstance(children, list):
            stack.extend((child, task) for child in reversed(children))
    return out


#: The Calendar's day shows the whole note, up to a length nobody writes on one day.
WHOLE_LINES = 400


def _words(content: Any, titles: dict[str, str]) -> list[str]:
    """What is written in one paragraph, heading, caption or block of code, one entry for each line of it. A link to another note reads as
    that note's title: the link itself holds none."""
    from api.services.journal_two import note_citation_text as ct, notes as notes_service

    pieces: list[list[dict[str, Any]]] = [[]]
    for node in content if isinstance(content, list) else []:
        if not isinstance(node, dict):
            continue
        kind = ct.node_type(node)
        attrs = node.get("attrs") if isinstance(node.get("attrs"), dict) else {}
        if kind == "hardBreak":
            pieces.append([])
        elif kind == "noteLink":
            pieces[-1].append({"type": "text", "text": titles.get(str(attrs.get("noteId")), "linked note")})
        else:
            pieces[-1].append(node)
    read = (notes_service.extract_plain_text({"type": "doc", "content": [{"type": "paragraph", "content": p}]}) for p in pieces)
    return [line for text in read for line in (" ".join(raw.split()) for raw in text.splitlines()) if line]


def _whole_lines(body: Any, titles: dict[str, str] | None = None, limit: int = WHOLE_LINES) -> tuple[list[dict[str, Any]], bool]:
    """Everything that stands in a stored body, in reading order, for the Calendar's day, and whether there is more than `limit` of it. Each
    line is `{kind, text}`: `heading` (with `level`), `text`, `task` (with `done`), `item` (with `n` in a numbered list), `image` (with
    `src`, and the `width` and `align` its member gave it), `rule`, or `block` for what has no words of its own here (a chart, a file). A row
    of a table is one line, and its pictures stand under it. An explicit stack, as in `_glance_lines`."""
    from api.services.journal_two import note_citation_text as ct, notes as notes_service

    titles = titles or {}
    out: list[dict[str, Any]] = []
    stack: list[tuple[Any, dict[str, Any] | None]] = [(body, None)]
    while stack and len(out) <= limit:
        node, sign = stack.pop()
        if not isinstance(node, dict):
            continue
        kind = ct.node_type(node)
        attrs = node.get("attrs") if isinstance(node.get("attrs"), dict) else {}
        children = node.get("content") if isinstance(node.get("content"), list) else []
        if ct._is_textblock(node):
            level = attrs.get("level")
            plain = {"kind": "heading", "level": level if level in (1, 2, 3) else 3} if kind == "heading" else {"kind": "text"}
            for text in _words(children, titles):
                # The sign of a list stands at the first line of its item. Its later paragraphs are plain text.
                out.append({**(sign or plain), "text": text})
                if sign:
                    sign.clear()
        elif kind == "tableRow":
            inside = [_whole_lines(cell, titles, limit)[0] for cell in children]
            cells = [" ".join(line["text"] for line in lines if line["kind"] != "image").strip() for lines in inside]
            if any(cells):
                out.append({"kind": "text", "text": " \u00b7 ".join(c for c in cells if c)})
            out.extend(line for lines in inside for line in lines if line["kind"] == "image" or line == {"kind": "block", "text": ""})
        elif kind in ct._LEAF_TYPES:
            src = attrs.get("src")
            if kind == "horizontalRule":
                out.append({"kind": "rule", "text": ""})
            elif kind == "image" and isinstance(src, str) and re.match(r"(https?:)?/", src):
                wide, place = attrs.get("width"), attrs.get("align")
                out.append({"kind": "image", "src": src, "text": str(attrs.get("alt") or ""),
                            **({"width": wide} if isinstance(wide, int) and place != "full" else {}),
                            **({"align": place} if place in ("center", "right", "full") else {})})
            elif kind != "tableOfContents":
                said = " ".join(notes_service.extract_plain_text({"type": "doc", "content": [node]}).split())
                out.append({"kind": "block", "text": "" if re.fullmatch(r"\[[a-z -]+\]", said) else said.strip("[]")})
        else:
            first = attrs.get("start") if isinstance(attrs.get("start"), int) else 1
            signs: list[dict[str, Any] | None] = [sign] * len(children)
            if kind == "bulletList":
                signs = [{"kind": "item"} for _ in children]
            elif kind == "orderedList":
                signs = [{"kind": "item", "n": first + i} for i in range(len(children))]
            elif kind == "taskItem":
                signs = [{"kind": "task", "done": attrs.get("checked") is True}] * len(children)
            stack.extend(reversed(list(zip(children, signs))))
    return out[:limit], len(out) > limit


def _linked_ids(body: Any) -> list[str]:
    ids, stack = [], [body]
    while stack:
        node = stack.pop()
        if not isinstance(node, dict):
            continue
        attrs = node.get("attrs")
        if node.get("type") == "noteLink" and isinstance(attrs, dict):
            ids.append(attrs.get("noteId"))
        children = node.get("content")
        stack.extend(children if isinstance(children, list) else [])
    return ids


def daily_note_glance(user_id: str, raw_date: Any, *, full: bool = False) -> dict[str, Any] | None:
    """The day's note as a card shows it: `{id, title, lines, updatedAt}`, or None when there is none. A plain read: it
    never makes the note, its folder or anything else. A bad day raises DailyNoteError, as the door itself would.

    `full` (the Calendar's day): every line (`_whole_lines`), and `locked`, `shared` (somebody else can read it), `named` (the member gave it
    a title of its own) and `more` (it is longer than what is sent)."""
    from api.services.journal_two import note_publish, notes as notes_service
    from api.services.journal_two.note_personal_api import stored_doc

    day = parse_day(raw_date)
    iso = day.isoformat()
    conn = get_connection()
    try:
        note_id = notes_service.find_daily_note_id(user_id, iso, conn)
        if note_id is None:
            return None
        row = conn.execute("SELECT title, body_json, updated_at, locked FROM j2_notes WHERE id = ? AND user_id = ?",
                           (note_id, user_id)).fetchone()
        if row is None:
            return None
        body = stored_doc(row["body_json"])
        said = {"id": note_id, "title": row["title"], "updatedAt": row["updated_at"]}
        if not full:
            return {**said, "lines": _glance_lines(body)}
        linked = notes_service.resolve_note_link_targets(user_id, _linked_ids(body), conn=conn)
        shared = note_publish.others_can_read(conn, user_id, note_id)
    finally:
        conn.close()
    try:
        lines, more = _whole_lines(body, {i: n["title"] for i, n in linked.items()})
    except RecursionError:
        lines, more = [], True
    if body is None:
        lines = [{"kind": "block", "text": "This note can\u2019t be read right now."}]
    title = (row["title"] or "").strip()
    return {**said, "lines": lines, "locked": bool(row["locked"]), "shared": shared,
            "named": title not in ("", iso, daily_title(day)), "more": more}


def _answer(user_id: str, note_id: str, conn: sqlite3.Connection, *, created: bool, missing: bool) -> dict[str, Any]:
    from api.services.journal_two import notes as notes_service

    return {"note": notes_service.get_note(user_id, note_id, conn=conn),
            "created": created, "templateMissing": missing, "planSeeded": False}


def _text_of(node: Any) -> str:
    if not isinstance(node, dict):
        return ""
    if node.get("type") == "text":
        return str(node.get("text") or "")
    return "".join(_text_of(c) for c in node.get("content") or [])


def merge_seed(seed: list[dict], content: list[dict]) -> list[dict]:
    """The seed's blocks above the template's body -- unless the seed starts with a heading the template ALSO has
    (the "Daily prep" shape: its own "Today's plan"). Then the seed's checklist items join the template's first
    checklist under that heading (or a new one right after it), and no second heading is written (Tier 3b M9)."""
    if not seed or seed[0].get("type") != "heading":
        return [*seed, *content]
    title = _text_of(seed[0]).strip().lower()
    at = next((i for i, n in enumerate(content) if isinstance(n, dict) and n.get("type") == "heading"
               and _text_of(n).strip().lower() == title), None)
    if at is None:
        return [*seed, *content]
    items = [it for b in seed[1:] if b.get("type") == "taskList" for it in b.get("content") or []]
    others = [b for b in seed[1:] if b.get("type") != "taskList"]
    out = list(content)
    nxt = out[at + 1] if at + 1 < len(out) else None
    if items and isinstance(nxt, dict) and nxt.get("type") == "taskList":
        out[at + 1] = {**nxt, "content": [*items, *(nxt.get("content") or [])]}
    elif items:
        out.insert(at + 1, {"type": "taskList", "content": items})
    return [*others, *out] if others else out


def _seed_list(seed_blocks: Any) -> list[dict]:
    try:
        got = seed_blocks() if callable(seed_blocks) else seed_blocks
    except Exception:  # noqa: BLE001 -- the seed is a convenience; the day's note is not
        return []
    return [b for b in (got or []) if isinstance(b, dict)]


def open_daily_note(user_id: str, raw_date: Any, template_id: Any = None, *,
                    seed_blocks: Callable[[], list[dict]] | list[dict] | None = None) -> dict[str, Any]:
    """`seed_blocks` (the Today home, audit 2026-11-05 S18): blocks that START a note this call MAKES, above the
    template's body -- a list, or a function called only when the note is made (so an open of an existing note
    computes nothing). Never applied to a note that already exists, like the template itself. A seed that cannot
    be built is left out; the note is still made."""
    from api.services.journal_two import notes as notes_service
    from api.services.journal_two import note_templates

    day = parse_day(raw_date)
    iso = day.isoformat()
    conn = get_connection()
    try:
        existing = notes_service.find_daily_note_id(user_id, iso, conn)
        if existing:
            conn.rollback()  # nothing was written
            return _answer(user_id, existing, conn, created=False, missing=False)
        notes_service.release_trashed_daily_date(user_id, iso, conn)
        folder_id = _daily_folder_id(user_id, conn)
        payload: dict[str, Any] = {"title": daily_title(day), "folderId": folder_id}
        properties = None
        missing = False
        if isinstance(template_id, str) and template_id:
            tpl = note_templates.get_template(user_id, template_id, conn=conn)
            if tpl is None:
                missing = True
            else:
                # W11-R77: a template that is also a style's outline holds `{{block:...}}` lines; a daily note
                # composes no block, so it gets none of them (never raw placeholder text in a member's note).
                from api.services.journal_two import journal_styles as _js
                # W11-R79 (4a): and it ends on the paragraph TipTap's TrailingNode would add as it opens, so opening
                # it is not an edit (the one authority, journal_styles.with_trailing_paragraph).
                payload["bodyJson"] = _js.with_trailing_paragraph(_js.without_placeholder_lines(tpl["bodyJson"]))
                properties = tpl["properties"] or None
        seed = _seed_list(seed_blocks)
        if seed:
            from api.services.journal_two import journal_styles as _js
            body = payload.get("bodyJson") if isinstance(payload.get("bodyJson"), dict) else None
            rest = list(body.get("content") or []) if body else []
            payload["bodyJson"] = _js.with_trailing_paragraph({"type": "doc", "content": merge_seed(seed, rest)})
        try:
            note = notes_service.create_note(user_id, payload, conn=conn,
                                             daily_date=iso, properties=properties)
        except sqlite3.IntegrityError:
            # ⛔ The index refused a second note for this day: another request
            # won. Answer with ITS note — the member sees exactly one.
            conn.rollback()
            winner = notes_service.find_daily_note_id(user_id, iso, conn)
            if winner is None:
                raise
            return _answer(user_id, winner, conn, created=False, missing=False)
        # Final fix M4: `planSeeded` says whether today's plan lines went into the note this call made (the first run
        # says "Today's plan written" only then; an empty seed made a note with no plan).
        return {"note": note, "created": True, "templateMissing": missing, "planSeeded": bool(seed)}
    except BaseException:
        if conn.in_transaction:
            conn.rollback()
        raise
    finally:
        conn.close()


# ── The Calendar's words (2027-01-02) ────────────────────────────────────────

def _block(kind: str, text: str, **attrs: Any) -> dict[str, Any]:
    return {"type": kind, **({"attrs": attrs} if attrs else {}), "content": [{"type": "text", "text": text}]}


def add_calendar_words(user_id: str, raw_date: Any, *, pressed: bool = False) -> dict[str, Any]:
    """Put what still waits in the Calendar's texts of a day at the END of the day's note, once, and make the note when there is none. It only
    adds: each part under its own heading, one paragraph for each line. Answers `{state, note}`:

      done                          the words are in the note (`note` is all of it, as saved)
      nothing                       nothing waited, or every line stands in the note already
      locked, unreadable, full      this note cannot take them
      shared                        somebody else can read this note, and its member has not said yes to that (`pressed`)
      busy                          the database was busy

    In every state but the first two the words wait on. What is remembered (calendar.remember_moved) and the note are ONE transaction, so a
    crash leaves both or none, and of two presses at once the second waits at the lock and then finds nothing. The note gets no account:
    deleting an account with its data deletes the notes that carry it, and a day belongs to the member."""
    from api.services.journal_two import calendar as day_rows, note_publish, notes as notes_service
    from api.services.journal_two.note_personal_api import _is_empty_paragraph, stored_doc

    day = parse_day(raw_date)
    iso = day.isoformat()

    def said(state: str, note: dict[str, Any] | None = None) -> dict[str, Any]:
        return {"state": state, "note": note}

    conn = get_connection()
    try:
        notes_service._begin_immediate(conn)
        row = conn.execute("SELECT * FROM j2_day_notes WHERE user_id = ? AND date = ?", (user_id, iso)).fetchone()
        waiting = day_rows.waiting_words(row) if row else []
        if not waiting:
            return said("nothing")
        note_id = notes_service.find_daily_note_id(user_id, iso, conn)
        doc: dict[str, Any] = {}
        held = None
        if note_id:
            held = conn.execute("SELECT body_json, updated_at, locked FROM j2_notes WHERE id = ? AND user_id = ?",
                                (note_id, user_id)).fetchone()
            if held["locked"]:
                return said("locked")
            if not pressed and note_publish.others_can_read(conn, user_id, note_id):
                return said("shared")
            read = stored_doc(held["body_json"])
            if read is None:
                return said("unreadable")
            doc = read
        content = list(doc.get("content") or [])
        if len(content) == 1 and _is_empty_paragraph(content[0]):
            content = []
        # A part that its member has copied into the note by hand stands there already. A heading or a rule to tick with the same words is
        # not that, and neither is a line that an earlier press has put there: said again, it is said twice. Only words of the page's own
        # field (`notes`) come twice when nothing but an answer got lost.
        there = Counter(line["text"] for line in _whole_lines({"type": "doc", "content": content}, limit=100_000)[0] if line["kind"] in ("text", "item"))
        pressed_in = Counter(" ".join(line.split()) for column, _key, _heading in day_rows.DAY_PARTS for line in day_rows._lines(row[f"moved_{column}"]))
        by_hand = there - pressed_in
        blocks: list[dict[str, Any]] = []
        for _column, key, heading, lines in waiting:
            if not all(" ".join(line.split()) in (there if key == "notes" else by_hand) for line in lines):
                blocks += [_block("heading", heading, level=2), *(_block("paragraph", line) for line in lines)]
        day_rows.remember_moved(conn, user_id, iso, waiting)
        if not blocks:
            conn.commit()
            return said("nothing")
        if held is not None:
            rule = [{"type": "horizontalRule"}] if content else []
            # It commits both, as its last step. The note as it was goes into its History.
            return said("done", notes_service.update_note(
                user_id, note_id, {"bodyJson": {**doc, "type": "doc", "content": [*content, *rule, *blocks]}},
                conn=conn, expected_updated_at=held["updated_at"], force_version=True))
        notes_service.release_trashed_daily_date(user_id, iso, conn)
        note = notes_service.create_note(
            user_id, {"title": daily_title(day), "folderId": _daily_folder_id(user_id, conn), "bodyJson": {"type": "doc", "content": blocks}},
            conn=conn, daily_date=iso, made=(row["created_at"], row["updated_at"]), commit=False)
        conn.commit()
        notes_service._log_notebook_event(user_id, "notebook_note_created")
        return said("done", note)
    except notes_service.NoteValidationError as e:
        return said("full" if str(e) == notes_service.TOO_LONG_BODY_DETAIL else "unreadable")
    except sqlite3.OperationalError:
        logger.exception("[calendar] the words of a day could not be put into its note now")
        return said("busy")
    finally:
        if conn.in_transaction:
            conn.rollback()
        conn.close()
