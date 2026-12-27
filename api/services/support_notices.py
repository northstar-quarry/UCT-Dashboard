"""What the admin Discord channel is told about support, built here so a test can read the payload.

The four notices `api/routers/auth.py` sends (a new conversation, a member's reply, a "not good"
rating, new feedback), and the small helpers the daily digest shares (`support_digest.py`).
Since Release 2 a conversation's notice leads its subject with the number ("R-1042"): `number_tag`.
Release 5 adds a fifth, sent when a fix is marked live (`fix_live_embed`, api/routers/support_handoff.py).

⛔ NEVER THE MEMBER'S EMAIL. The channel is somebody else's service. A notice names the member by
first name, says what it is about and links to the conversation in the admin console, where the
member is one click away behind the admin sign-in. Text a member typed (a subject) has any address
in it masked too, so nothing built here carries an "@".

⛔ A RATING'S COMMENT IS NEVER POSTED. The Privacy page promises this channel a first name and the
first line of a message. A "not good" notice carries the conversation's number, the rating and the
link (`bad_rating_embed`); the comment is read in the inbox.

⛔ MEMBER TEXT IS NEVER A LINK. Every notice carries a real link into the admin console, so a name
or subject typed as `[Open](https://elsewhere)` must not draw a second one beside it: what a
member typed goes into an embed through `md`, which takes the brackets' meaning away, and breaks
a bare web address too (Discord turns one into a link by itself).

⛔ THE WORK NEVER GROWS WITH WHAT A MEMBER PASTES. `plain` looks at a slice, and the address
pattern is bounded: an unbounded one over a long comment with no space in it held the whole web
process for seconds (review, 2026-12-23).

Also here, because every support door shares them and this module imports nothing of ours: the two rules for
text somebody typed (`clean_typed`, `subject_from_words`).

Pure: no database, no network, no environment read except `dashboard_url`.
"""
from __future__ import annotations

import os
import re

NO_NAME = "A member"
ADMIN_SUPPORT_PATH = "/admin?section=support"
GOLD = 0xC9A84C
RED = 0xE8665A

FEEDBACK_KIND_LABEL = {"idea": "Idea", "bug": "Bug", "praise": "Praise", "other": "Other"}

# Bounded on both sides (64 is the longest local part an address may have): see the header.
_EMAIL = re.compile(r"\S{1,64}@\S{1,255}")
# The same pattern by a public name: support_handoff masks a developers' brief with it (one pattern, two readers).
EMAIL_PATTERN = _EMAIL
# A web address's scheme and its "://". Bounded too.
_SCHEME = re.compile("([A-Za-z][A-Za-z0-9+.-]{1,15})://")
_ZERO_WIDTH_SPACE = chr(0x200B)
_MD_LINK_CHARS = re.compile(r"([\\\[\]])")

# Half of a UTF-16 pair with no other half. A str can hold one (a JSON escape makes it) and UTF-8 cannot
# encode it, so the database refuses the row and the answer cannot be sent: a 500 for a character nobody sees.
_LONE_SURROGATE = re.compile("[" + chr(0xD800) + "-" + chr(0xDFFF) + "]")
_REPLACEMENT = chr(0xFFFD)
_ELLIPSIS = chr(0x2026)

SUBJECT_FROM_WORDS_MAX = 80
_SUBJECT_WORD_REACH = 30      # how far back from the limit a cut looks for a space before it cuts mid-word


def clean_typed(text) -> str:
    """Text a member or the team typed, as it may be stored and sent back: every lone surrogate becomes
    U+FFFD (the replacement character). Nothing else is touched. "" for anything that is not a str."""
    if not isinstance(text, str):
        return ""
    return _LONE_SURROGATE.sub(_REPLACEMENT, text) if _LONE_SURROGATE.search(text) else text


def subject_from_words(text, limit: int = SUBJECT_FROM_WORDS_MAX) -> str:
    """The subject made from what somebody typed: the first line, on one line (whitespace collapsed).

    Longer than `limit`: cut at the last space that fits and end with the one-character ellipsis, so it reads
    as cut and never stops mid-word; a hard cut only when there is no space in the last 30 characters (one
    very long word). Never longer than `limit` in total, the ellipsis included.

    ⛔ THE ONE HELPER: every place a subject is made from words calls it (a report's subject, the subject of
    a reply to feedback, the reply email's subject line), so they cannot cut three different ways."""
    lines = clean_typed(text).strip().splitlines()
    line = " ".join((lines[0] if lines else "").split())
    if len(line) <= limit:
        return line
    room = max(limit - 1, 0)                     # the ellipsis takes one
    kept = line[:room]
    if line[room] != " ":                        # the cut falls inside a word: back up to the space before it
        space = kept.rfind(" ")
        if space != -1 and space >= room - _SUBJECT_WORD_REACH:
            kept = kept[:space]
    return kept.rstrip(" ,;:") + _ELLIPSIS


def first_name(display_name) -> str:
    """The first word of the member's display name, else "A member". A display name that is itself
    an address (some members type one) reads as no name."""
    words = str(display_name or "").split()
    if not words or "@" in words[0]:
        return NO_NAME
    return words[0][:40]


def plain(text, limit: int = 200) -> str:
    """Member-typed text for a notice: one line, capped, addresses masked. Only the first `limit * 4`
    characters are ever read: nothing past them could be shown, and see the header."""
    s = " ".join(str(text or "")[:limit * 4].split())
    return _EMAIL.sub("(email)", s).replace("@", "(at)")[:limit]


def md(text) -> str:
    """`text` for a Discord embed: a backslash before each bracket (and each backslash), so it reads
    the same and can never form a `[label](url)` link; and a zero-width space inside a web address's "://", so
    it reads the same and Discord does not make it a link. For embeds only: a push shows it raw."""
    escaped = _MD_LINK_CHARS.sub(r"\\\1", str(text or ""))
    return _SCHEME.sub(lambda m: m.group(1) + ":" + _ZERO_WIDTH_SPACE + "//", escaped)


# What Discord reads as formatting in a line of text: bold and italic (* and _), strikethrough (~), a spoiler
# (|), code (the backtick), and, at the start of a line, a heading (#), a quote (>) and a list (-).
_MD_FORMAT_CHARS = re.compile("([*_~|" + chr(0x60) + "#>-])")


def md_title(text) -> str:
    """A report's title for a Discord embed, shown exactly as it was typed: md() (no link, no web address),
    and a backslash before every mark Discord would read as formatting, so a title cannot make itself bold,
    italic, struck, a spoiler, code, a heading, a quote or a list item. For embeds only."""
    return _MD_FORMAT_CHARS.sub(r"\\\1", md(text))


def feedback_page(page) -> str:
    """The page feedback was sent from: its path only (a query string can carry anything)."""
    return plain(str(page or "")[:480].split("?")[0].split("#")[0], 120)


def feedback_subject(kind, page) -> str:
    """What a digest line says about feedback: its kind and page, never the member's words."""
    label = FEEDBACK_KIND_LABEL.get(kind) or "Feedback"
    where = feedback_page(page)
    return f"{label} on {where}" if where else label


def support_path(ticket_id=None) -> str:
    """The admin deep link, site-relative: the inbox, or one conversation in it."""
    return ADMIN_SUPPORT_PATH + (f"&t={ticket_id}" if ticket_id else "")


def dashboard_url() -> str:
    """The site's address, read per call (same variable and default as the auth router's)."""
    return (os.environ.get("DASHBOARD_URL") or "http://localhost:5173").rstrip("/")


def _open_field(base_url: str, ticket_id=None) -> dict:
    return {"name": "Open", "value": str(base_url or "").rstrip("/") + support_path(ticket_id), "inline": False}


def _category_field(category) -> dict:
    return {"name": "Category", "value": md(plain(category, 40)) or "general", "inline": True}


def _who(display_name) -> str:
    return f"**{md(first_name(display_name))}**"


_MIDDLE_DOT = chr(0xB7)


def number_tag(public_no) -> str:
    """How the team writes a conversation's number: "R-1042". "" without one (feedback, a row not yet numbered).
    It is the member's own number ("Report 1042" on their pages), so a number a member quotes finds it."""
    return f"R-{public_no}" if isinstance(public_no, int) and not isinstance(public_no, bool) and public_no > 0 else ""


def _numbered(public_no, subject) -> str:
    """The number, a middle dot and the subject ("R-1042 · Chart froze"), or the subject alone."""
    tag = number_tag(public_no)
    return (f"{tag} {_MIDDLE_DOT} " if tag else "") + md(plain(subject))


# What the member did, by the kind of report (auth_service.REPORT_KINDS); anything else was "submitted".
_KIND_VERB = {"problem": "reported a problem", "idea": "shared an idea", "question": "asked a question"}


def new_ticket_embed(display_name, subject, category, ticket_id, base_url: str, public_no=None, kind=None) -> dict:
    return {
        "title": "\U0001F3AB New report",
        "description": f"{_who(display_name)} {_KIND_VERB.get(kind, 'submitted')}: {_numbered(public_no, subject)}",
        "fields": [_category_field(category), _open_field(base_url, ticket_id)],
        "color": GOLD,
    }


def reply_embed(display_name, subject, category, ticket_id, base_url: str, *, reopened: bool = False,
                public_no=None, kind=None) -> dict:
    # `kind` is taken so both notices are called alike; a reply reads the same whatever was first sent.
    return {
        "title": "\U0001F501 Reopened" if reopened else "\U0001F4AC New reply",
        "description": f"{_who(display_name)} replied to: {_numbered(public_no, subject)}",
        "fields": [_category_field(category), _open_field(base_url, ticket_id)],
        "color": GOLD,
    }


def bad_rating_embed(public_no, ticket_id, base_url: str) -> dict:
    """A member rated how we handled a conversation "not good": its number, the rating and the link, and
    nothing a member typed (the header says why). The comment, if there is one, is in the inbox."""
    return {
        "title": "Support rated: not good",
        "description": f"{number_tag(public_no) or 'A conversation'} {_MIDDLE_DOT} rated not good",
        "fields": [_open_field(base_url, ticket_id)],
        "color": RED,
    }


# What an admin's phone is told when a member writes. A push travels through Apple and Google and lands on a
# lock screen: it carries the conversation's number and a first name, and never a word the member typed.
ADMIN_PUSH_BODY = "Open the inbox to read it."


def admin_push_title(label, display_name, *, reply: bool = False) -> str:
    """The title of that push: "Report 1042: new from Sam", or for a reply "Report 1042: reply from Sam".
    `label` is what the member's pages call the conversation (auth_service.member_label); without one the
    title starts "Support". A member with no usable name is "a member"."""
    name = first_name(display_name)
    who = "a member" if name == NO_NAME else name
    return f"{str(label or '').strip() or 'Support'}: {'reply' if reply else 'new'} from {who}"


# Release 5: what the owner is told when a fix is live. His own report has nobody to tell.
FIX_LIVE_TEXT = "One tap tells the reporter."
FIX_LIVE_TEXT_OWN = "Yours. One tap closes it."


def fix_live_embed(public_no, subject, ticket_id, self_filed, base_url=None) -> dict:
    """A fix went live (Release 5): the owner is told once, in the admin room, that one tap now tells the
    reporter (his own report: that one tap closes it). The title is the number. The report's first line is a
    field of its own, masked like every subject here and escaped as a title (md_title: no link, no mention, and
    no bold, italic, spoiler, heading, quote or code either), and the link opens that report in the admin
    console. `base_url`: the site's address; `dashboard_url()` when it is not given."""
    fields = []
    said = md_title(plain(subject))
    if said:
        fields.append({"name": "Report", "value": said, "inline": False})
    fields.append(_open_field(dashboard_url() if base_url is None else base_url, ticket_id))
    return {
        "title": f"{number_tag(public_no) or 'A report'} {_MIDDLE_DOT} fixed and live",
        "description": FIX_LIVE_TEXT_OWN if self_filed else FIX_LIVE_TEXT,
        "fields": fields,
        "color": GOLD,
    }


def feedback_embed(display_name, kind, page, base_url: str) -> dict:
    """New feedback: who, what kind, from which page, and the inbox. Not the member's words: they
    are read in the console."""
    return {
        "title": "New feedback",
        "description": f"{_who(display_name)} sent feedback",
        "fields": [
            {"name": "Kind", "value": FEEDBACK_KIND_LABEL.get(kind) or "Not said", "inline": True},
            {"name": "Page", "value": md(feedback_page(page)) or "Not said", "inline": True},
            _open_field(base_url),
        ],
        "color": GOLD,
    }
