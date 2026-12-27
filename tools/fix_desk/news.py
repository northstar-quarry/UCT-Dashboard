# -*- coding: utf-8 -*-
"""The fix desk's "news" commands: a coding session drafts lines for the weekly What's new (Support, Release 6).

    python -m tools.fix_desk news list
    python -m tools.fix_desk news add --group fixed --line "..." [--credit] [--ref R-1042] [--week 2026-12-21]
    python -m tools.fix_desk news remove ID

What holds here:

* The tool only drafts. A draft shows to nobody until the owner publishes its week in the admin inbox. No
  command here publishes, unpublishes or posts, and the door these calls go to has no such route.
* A session writes the line in its own words, never a member's: a brief's warning already says so, and every
  member reads the line once the owner publishes it.
* Every call goes through the fix desk's one client (client.py): the same checked address, the same bearer, no
  redirect followed, the same redaction. A line's id is checked before it goes into a path.
* What the door sends back is checked before a word of it is printed, and then printed one cleaned line at a
  time (briefs._one_line). An answer that is not in the door's shape "could not be read": it is never printed
  as it came.
"""
from __future__ import annotations

import re
from datetime import date
from typing import Any, Callable

from tools.fix_desk import briefs
from tools.fix_desk.client import UNREADABLE, DeskError, line_id

#: The three groups, in the order members read them (GROUPS in api/services/whats_new.py).
GROUPS = (("new", "New"), ("improved", "Improved"), ("fixed", "Fixed"))
_LABELS = dict(GROUPS)
_MONTHS = ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
           "November", "December")
_WEEK = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
COMMAND = "python -m tools.fix_desk news"
NONE_DRAFTED = "No lines are drafted."


def commands(sub: Any) -> None:
    """Put "news" and its three commands on the fix desk's parser. There is no fourth."""
    news = sub.add_parser("news", help="draft a line for the weekly What's new. The owner publishes it")
    what = news.add_subparsers(dest="news", required=True, metavar="what")
    what.add_parser("list", help="the weeks that are not published yet, and their lines")
    add = what.add_parser("add", help="draft one line, in your own words")
    add.add_argument("--group", required=True, choices=[key for key, _label in GROUPS], help="where the line goes")
    add.add_argument("--line", required=True, help="the line, in your own words. Never a member's")
    add.add_argument("--credit", action="store_true", help="tag the line as coming from a member's report")
    add.add_argument("--ref", default="", help="a private note for the owner, like R-1042. Members never see it")
    add.add_argument("--week", default=None, help="the week's Monday, like 2026-12-21 (default: this week)")
    remove = what.add_parser("remove", help="take back a line a session drafted")
    remove.add_argument("id", help='the line\'s id, from "news list"')


def hint(ref: str, own: bool = False) -> str:
    """The one line "live" prints once a fix is marked live. own: the report is the owner's own and no
    member's, so the hint leaves --credit out."""
    return f"Draft a What's new line: {COMMAND} add --group fixed {'' if own else '--credit '}--ref {ref} --line ..."


def week_words(week: Any) -> str:
    """"December 21" from a week's Monday as the door sends it ("2026-12-21")."""
    if not isinstance(week, str) or not _WEEK.fullmatch(week):
        raise DeskError(UNREADABLE)
    try:
        day = date.fromisoformat(week)
    except ValueError:
        raise DeskError(UNREADABLE) from None
    return f"{_MONTHS[day.month - 1]} {day.day}"


def _entry(row: Any) -> tuple[str, str]:
    """(id, group label) of one line as the door sent it. A line whose id is no id, whose group this tool does
    not know or whose text is not text is an answer that could not be read."""
    if not isinstance(row, dict) or not isinstance(row.get("line"), str):
        raise DeskError(UNREADABLE)
    grp = row.get("grp")
    if not isinstance(grp, str) or grp not in _LABELS:
        raise DeskError(UNREADABLE)
    return line_id(row.get("id"), UNREADABLE), _LABELS[grp]


def add(client: Any, group: str, line: str, credit: bool, ref: str, week: Any, say: Callable[[str], None]) -> int:
    """Draft one line. The door picks the week when none is named, and says where the line went."""
    body = {"grp": group, "line": line, "credit": bool(credit), "ref": ref or ""}
    if week is not None:
        body["week"] = week
    answer = client.draft(body)
    entry_id, label = _entry(answer.get("entry"))
    words = week_words(answer.get("week"))
    if answer.get("created") is False:              # the same line is already in that week: nothing was stored
        say(f"That line is already under {label} for the week of {words}. Nothing was added.")
        return 0
    if answer.get("moved") is True:
        say(f"That week is published, so the line went to the week of {words}.")
    say(f"Drafted under {label} for the week of {words}. The owner publishes it.")
    say(f"To take it back: {COMMAND} remove {entry_id}")
    return 0


def listing(client: Any, say: Callable[[str], None]) -> int:
    """The weeks that are not published yet and their lines, one line each: id, group, the line, and in brackets
    what the owner should know (the credit tag, the private note, whose line it is)."""
    answer = client.drafts()
    weeks = answer.get("weeks")
    if not isinstance(weeks, list):
        raise DeskError(UNREADABLE)
    rows = []                                       # nothing is printed until the whole answer has been checked
    for week in weeks:
        if not isinstance(week, dict) or not isinstance(week.get("entries"), list):
            raise DeskError(UNREADABLE)
        this = " (this week)" if week.get("week") == answer.get("this_week") else ""
        rows.append(f"Week of {week_words(week.get('week'))}{this}")
        for row in week["entries"]:
            entry_id, label = _entry(row)
            note = briefs._one_line(row.get("ref"), 40) if isinstance(row.get("ref"), str) else ""
            notes = [words for words in ("from a member's report" if row.get("credit") is True else "",
                                         f"note {note}" if note else "",
                                         "" if row.get("source") == "session" else "the owner's line") if words]
            rows.append(f"  {entry_id}  {label:<9} {briefs._one_line(row['line'], 160)}"
                        + (f" ({'; '.join(notes)})" if notes else ""))
    for row in rows or [NONE_DRAFTED]:
        say(row)
    return 0


def remove(client: Any, entry_id: Any, say: Callable[[str], None]) -> int:
    """Take back one line a session drafted. The door refuses the owner's lines and a published week."""
    entry_id = line_id(entry_id)                    # refused here, before any call: it goes into a path
    if client.undraft(entry_id).get("ok") is not True:
        raise DeskError(UNREADABLE)
    say(f"Removed draft line {entry_id}.")
    return 0


def run(client: Any, args: Any, say: Callable[[str], None]) -> int:
    if args.news == "list":
        return listing(client, say)
    if args.news == "add":
        return add(client, args.group, args.line, args.credit, args.ref, args.week, say)
    return remove(client, args.id, say)
