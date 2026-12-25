"""Release 6: Discord /report. A person in one of our servers tells the team about a problem, an idea or a question.

The slash command opens a modal with one text box. On submit the person gets ONE private reply with a report
number from the same sequence as the app's own reports (support_ticket_numbers), and the report is stored in
its own table, discord_reports, which the owner reads in the Support inbox ("From Discord").

What this is NOT, on purpose:

* It is never a member conversation, it is never linked to an app account (there is no link between a Discord
  person and a member, and the table has no account column), and nobody is emailed, pushed or messaged about
  it. The private receipt is the only thing that goes out.
* What the person typed is NEVER logged, never sent to Discord again, never put in a notice or the digest
  (the digest counts, it does not quote), never passed to any model, and never answered through the machine
  door. Only the owner's signed-in list (api/routers/discord_reports.py) reads it back.

The three steps, and why they are split the way they are (spec D1):

* open_modal: a modal must be the FIRST answer to the command, so opening it does no slow work: no database,
  no network. Its only check is a courtesy one in memory (one person, 3 opens an hour, per process). That
  count is of forms OPENED, so its refusal says "opened": the person may have sent nothing at all.
* The submit is acknowledged privately at once by the router (a "thinking" reply only the sender sees), and
  run_submit_job does the work after the acknowledgement, like every other command of that router: the
  acknowledgement never waits on SQLite.
* run_submit_job counts the durable limits FROM THE TABLE (so they hold across processes and restarts), stores
  the row with its number in one transaction, and writes the private reply. It never raises.

Retention (ruling R6-2): a marked report is deleted 180 days after it was marked, and one that was never
marked 365 days after it was sent in. A row is never kept more than 545 days after it was sent, whatever its
mark says (a late mark, or mark, put back, mark again, cannot keep it longer). The sweep is this module's
sweep(); the 03:00 New York support clock runs it (support_digest.run_discord_sweep), so there is no
scheduled job of its own.
"""
from __future__ import annotations

import collections
import logging
import threading
import time as _time
import uuid
from datetime import datetime, time, timedelta, timezone
from typing import Optional
from zoneinfo import ZoneInfo

from api.services import support_notices
from api.services.auth_db import get_connection

log = logging.getLogger(__name__)


def _di():
    """api.services.discord_interactions, loaded when a Discord interaction is in hand and not before. The
    support clock counts and sweeps these rows from a process that serves no Discord command (support_digest),
    and it must not load the whole chart stack to do that."""
    from api.services import discord_interactions
    return discord_interactions


# ─── limits and sizes (constants, not environment variables: spec D2) ───────

USER_PER_HOUR = 3            # one Discord person: reports in any hour
USER_PER_DAY = 10            # one Discord person: reports in any 24 hours
ALL_PER_DAY = 200            # every person together: reports in any 24 hours
MODAL_OPENS_PER_HOUR = 3     # the courtesy check before the modal opens: in memory, per process
MODAL_WINDOW_S = 3600.0
_OPENS_MAX_PEOPLE = 5000     # how many people the courtesy check remembers at once

WORDS_MIN = 3
WORDS_MAX = 1500
NAME_MAX = 80

KEEP_MARKED_DAYS = 180       # ruling R6-2: after it was marked
KEEP_UNMARKED_DAYS = 365     # ruling R6-2: a report nobody marked, after it was sent in
KEEP_AT_MOST_DAYS = 545      # the upper bound: no row is kept longer than this after it was sent, marked or not
# The sweep runs on the support clock at 03:00 New York (support_digest.SWEEP_WINDOW; tests hold the two equal).
# delete_on is the day of the first sweep that will find the row old enough.
SWEEP_HOUR_ET = 3
_ET = ZoneInfo("America/New_York")

# The command's name and its one option, the private flag and "no mentions". Each is discord_interactions' own
# value (REPORT_COMMAND, REPORT_KIND_OPTION, EPHEMERAL, NO_MENTIONS), written here so this module loads without
# it; tests/test_discord_reports.py holds each pair equal.
COMMAND = "report"
KIND_OPTION = "kind"
EPHEMERAL = 64
NO_MENTIONS = {"parse": []}
CUSTOM_ID_PREFIX = "uct_report:"
WORDS_INPUT = "words"
KINDS = ("problem", "idea", "question")
DEFAULT_KIND = "problem"
NEW, NO_REPLY, HANDLED = "new", "no_reply", "handled"
MARKS = (NO_REPLY, HANDLED, NEW)
LIST_STATUSES = ("new", "marked", "all")
LIST_MAX = 200

# ─── every word a person in Discord reads (spec B2, B3) ─────────────────────

MODAL_COPY = {
    "problem": {"title": "Report a problem", "label": "What happened?",
                "placeholder": "What you did, what you expected, what you saw."},
    "idea": {"title": "Share an idea", "label": "What is your idea?",
             "placeholder": "What would make this better for you?"},
    "question": {"title": "Ask a question", "label": "What is your question?",
                 "placeholder": "Ask it the way you would ask a person."},
}
TOO_SHORT = "Write a few words first."


def app_link(kind: str) -> str:
    """Where the same report can be sent with a reply: the app's Support page with the report panel of that kind
    open. In angle brackets where it is said, so Discord draws no preview."""
    kind = kind if kind in KINDS else DEFAULT_KIND
    return f"{support_notices.dashboard_url()}/support?report={kind}"


def receipt(public_no: int, kind: str) -> str:
    return (f"Sent. Report {public_no}. We read every one.\n"
            f"Want a reply? Report it in the app: <{app_link(kind)}>")


def too_many_from_one(kind: str) -> str:
    return ("You have sent a lot of reports today. Please wait a while, or use the Help menu in the app: "
            f"<{app_link(kind)}>")


def opened_a_lot(kind: str) -> str:
    """The courtesy check's sentence. It counts forms OPENED, and the person may have sent nothing: it never says
    they sent a report. too_many_from_one stays for the durable limits, which count reports really stored."""
    return ("You have opened this a few times in the last hour. Please wait a while, or use the Help menu in the app: "
            f"<{app_link(kind)}>")


def too_many_from_everyone(kind: str) -> str:
    return f"We are getting a lot of reports right now. Please use the Help menu in the app: <{app_link(kind)}>"


def could_not_save(kind: str) -> str:
    return f"We couldn't save that. Please try again, or use the Help menu in the app: <{app_link(kind)}>"


class Limited(Exception):
    """A durable limit refused the report. who: "person" (this person sent too many) or "everyone" (the cap for
    every person together)."""

    def __init__(self, who: str):
        super().__init__(who)
        self.who = who


PERSON, EVERYONE = "person", "everyone"


# ─── reading an interaction ─────────────────────────────────────────────────

def _data(interaction: dict) -> dict:
    data = interaction.get("data") if isinstance(interaction, dict) else None
    return data if isinstance(data, dict) else {}


def is_ours(interaction: dict) -> bool:
    """The /report command (type 2) or the submit of its modal (type 5). Everything else is somebody else's."""
    if not isinstance(interaction, dict):
        return False
    itype, data = interaction.get("type"), _data(interaction)
    if itype == 2:
        return data.get("name") == COMMAND
    if itype == 5:
        return str(data.get("custom_id") or "").startswith(CUSTOM_ID_PREFIX)
    return False


def kind_of_command(interaction: dict) -> str:
    """The "kind" option of the command. Missing or unknown means a problem."""
    for option in _data(interaction).get("options") or []:
        if isinstance(option, dict) and option.get("name") == KIND_OPTION:
            value = option.get("value")
            return value if value in KINDS else DEFAULT_KIND
    return DEFAULT_KIND


def kind_of_submit(interaction: dict) -> str:
    """The kind the modal was opened for, from its custom_id. Unknown means a problem."""
    kind = str(_data(interaction).get("custom_id") or "")[len(CUSTOM_ID_PREFIX):]
    return kind if kind in KINDS else DEFAULT_KIND


def _inputs(components):
    """Every component of a submitted modal, the nested ones too (a row holds its inputs)."""
    for c in components if isinstance(components, list) else []:
        if not isinstance(c, dict):
            continue
        yield c
        yield from _inputs(c.get("components"))
        if isinstance(c.get("component"), dict):
            yield from _inputs([c["component"]])


# Characters nobody can see, which make a text read as empty or in another order when it is not: the zero-width
# ones and the direction marks (U+200B to U+200F), the direction embeddings and overrides (U+202A to U+202E),
# the word joiner, the invisible operators and the direction isolates (U+2060 to U+2069), and U+FEFF. They are
# taken out BEFORE a text is measured, so a report, a name or a line made only of them is an empty one.
INVISIBLE = frozenset(chr(c) for c in (0x200B, 0x200E, 0x200F, *range(0x202A, 0x202F), *range(0x2060, 0x206A), 0xFEFF))
# The two joiners (ZERO WIDTH NON-JOINER, ZERO WIDTH JOINER) shape real writing (Persian, Hindi) and hold an emoji
# together, so one stays where it has a character anybody can see on both sides. Anywhere else it goes.
_JOINERS = frozenset((chr(0x200C), chr(0x200D)))


def _seen(ch: str) -> bool:
    return bool(ch) and ch not in _JOINERS and not ch.isspace()


def without_invisible(text: str) -> str:
    kept = [ch for ch in text if ch not in INVISIBLE]
    out = []
    for i, ch in enumerate(kept):
        if ch in _JOINERS and not (_seen(kept[i - 1] if i else "") and _seen(kept[i + 1] if i + 1 < len(kept) else "")):
            continue
        out.append(ch)
    return "".join(out)


def typed_words(interaction: dict) -> str:
    """What the person typed in the box, cleaned for storing: a lone surrogate replaced (the database would
    refuse the row), characters nobody can see taken out (INVISIBLE), line endings made plain, control
    characters other than a line break and a tab removed, trimmed, cut to WORDS_MAX. Line breaks are kept: the
    owner reads the words the way they were typed."""
    raw = ""
    for c in _inputs(_data(interaction).get("components")):
        if c.get("custom_id") == WORDS_INPUT and isinstance(c.get("value"), str):
            raw = c["value"]
            break
    text = without_invisible(support_notices.clean_typed(raw)).replace("\r\n", "\n").replace("\r", "\n")
    text = "".join(ch for ch in text if ch in "\n\t" or ord(ch) >= 32 and ord(ch) != 127)
    return text.strip()[:WORDS_MAX].rstrip()


# Characters that have no place in a name on one line: controls, the bidirectional overrides and isolates, and
# the two Unicode line separators.
_UNSEEN = set(range(0, 32)) | {127} | set(range(0x80, 0xA0)) | set(range(0x202A, 0x202F)) \
    | set(range(0x2066, 0x206A)) | {0x2028, 0x2029}


def one_line(text, limit: int) -> str:
    """A short text on one line: characters nobody can see taken out, the other unseen ones made a space,
    whitespace collapsed, cut to limit. A name that is empty after that is no name: the next one is used."""
    cleaned = "".join(" " if ord(ch) in _UNSEEN else ch for ch in without_invisible(support_notices.clean_typed(text)))
    return " ".join(cleaned.split())[:limit].rstrip()


def name_at_the_time(interaction: dict) -> str:
    """The name the person showed in that server when they sent it: the server nickname, else their display
    name, else their username."""
    member = interaction.get("member") if isinstance(interaction.get("member"), dict) else {}
    user = member.get("user") if isinstance(member.get("user"), dict) else None
    user = user or (interaction.get("user") if isinstance(interaction.get("user"), dict) else {})
    for name in (member.get("nick"), user.get("global_name"), user.get("username")):
        said = one_line(name, NAME_MAX) if isinstance(name, str) else ""
        if said:
            return said
    return ""


def _snowflake(value) -> str:
    """A Discord id as digits, or "" for anything else (an id is only ever put in a discord.com address)."""
    s = str(value or "").strip()
    return s if s.isascii() and s.isdigit() and len(s) <= 25 else ""


# ─── step one: the command opens the modal (no database, no network) ────────

_OPENS: dict = {}
_OPENS_LOCK = threading.Lock()


def reset_for_tests() -> None:
    with _OPENS_LOCK:
        _OPENS.clear()


def modal_allowed(user_id: str, now: Optional[float] = None) -> bool:
    """The courtesy check: one person opens the modal MODAL_OPENS_PER_HOUR times in an hour, in this process.
    It is not the limit (the durable limits are counted from the table when a report is sent in); it only spares
    somebody typing into a box that would be refused. A person with no id is never counted."""
    if not user_id:
        return True
    now = _time.monotonic() if now is None else now
    with _OPENS_LOCK:
        seen = _OPENS.get(user_id)
        if seen is None:
            if len(_OPENS) >= _OPENS_MAX_PEOPLE:          # forget whoever has opened nothing for an hour
                for uid in [u for u, opens in _OPENS.items() if not opens or now - opens[-1] >= MODAL_WINDOW_S]:
                    del _OPENS[uid]
                if len(_OPENS) >= _OPENS_MAX_PEOPLE:      # still full: the memory starts again
                    _OPENS.clear()
            seen = _OPENS[user_id] = collections.deque()
        while seen and now - seen[0] >= MODAL_WINDOW_S:
            seen.popleft()
        if len(seen) >= MODAL_OPENS_PER_HOUR:
            return False
        seen.append(now)
        return True


def private_reply(content: str) -> dict:
    """An immediate reply only the sender sees, with every mention switched off."""
    return {"type": 4, "data": {"content": content, "flags": EPHEMERAL, "allowed_mentions": dict(NO_MENTIONS)}}


def modal(kind: str) -> dict:
    kind = kind if kind in KINDS else DEFAULT_KIND
    copy = MODAL_COPY[kind]
    return {"type": 9, "data": {
        "custom_id": f"{CUSTOM_ID_PREFIX}{kind}", "title": copy["title"],
        "components": [{"type": 1, "components": [
            {"type": 4, "custom_id": WORDS_INPUT, "style": 2, "label": copy["label"],
             "placeholder": copy["placeholder"], "min_length": WORDS_MIN, "max_length": WORDS_MAX,
             "required": True}]}]}}


def open_modal(interaction: dict, now: Optional[float] = None) -> dict:
    """The answer to /report: the modal for the kind they picked, or, for a person who has opened it
    MODAL_OPENS_PER_HOUR times this hour, the private "opened this a few times" sentence. Pure: it reads no
    database and calls nothing."""
    kind = kind_of_command(interaction)
    if not modal_allowed(_di().interaction_user_id(interaction), now):
        return private_reply(opened_a_lot(kind))
    return modal(kind)


# ─── step two: the submit is stored (after the acknowledgement) ─────────────

def _utc(t: Optional[datetime]) -> datetime:
    if t is None:
        return datetime.now(timezone.utc)
    return (t if t.tzinfo else t.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)


def _stamp(t: datetime) -> str:
    """A time the way auth.db writes one (CURRENT_TIMESTAMP): UTC, to the second, so two stamps compare as text."""
    return _utc(t).strftime("%Y-%m-%d %H:%M:%S")


def _parse(stamp) -> Optional[datetime]:
    try:
        d = datetime.fromisoformat(str(stamp).replace(" ", "T").replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def store(kind: str, words: str, *, user_id: str, name: str = "", guild_id: str = "", channel_id: str = "",
          interaction_id: Optional[str] = None, now: Optional[datetime] = None) -> dict:
    """Store one report and give it the next number of the reports' own sequence. {"no", "created"}.

    ONE connection and ONE transaction, taken for writing at its start: the repeat check, the limits, the number
    and the row. So two submits at once cannot both slip under a limit, a number is never used twice (a failed
    insert rolls the number back with it: one may be skipped), and a repeat of the same interaction stores
    nothing new and gets the first one's number back ("created" False).

    Raises Limited when a durable limit refuses it (nothing is stored), and whatever the database raises."""
    from api.services.auth_db import ensure_support_ready
    ensure_support_ready()                 # start-up could not migrate: do it now, or SupportNotReady
    kind = kind if kind in KINDS else DEFAULT_KIND
    now = _utc(now)
    hour_ago, day_ago = _stamp(now - timedelta(hours=1)), _stamp(now - timedelta(hours=24))
    interaction_id = str(interaction_id) if interaction_id else None
    conn = get_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            if interaction_id:
                held = conn.execute("SELECT public_no FROM discord_reports WHERE interaction_id = ?",
                                    (interaction_id,)).fetchone()
                if held:
                    conn.rollback()
                    return {"no": held[0], "created": False}

            def sent(since: str, by: Optional[str] = None) -> int:
                if by is None:
                    return conn.execute("SELECT COUNT(*) FROM discord_reports WHERE created_at > ?",
                                        (since,)).fetchone()[0]
                return conn.execute("SELECT COUNT(*) FROM discord_reports WHERE discord_user_id = ? AND created_at > ?",
                                    (by, since)).fetchone()[0]

            if sent(hour_ago, user_id) >= USER_PER_HOUR or sent(day_ago, user_id) >= USER_PER_DAY:
                raise Limited(PERSON)
            if sent(day_ago) >= ALL_PER_DAY:
                raise Limited(EVERYONE)
            public_no = conn.execute("INSERT INTO support_ticket_numbers DEFAULT VALUES").lastrowid
            conn.execute(
                "INSERT INTO discord_reports (id, public_no, kind, words, discord_user_id, discord_name, guild_id,"
                " channel_id, interaction_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)",
                (str(uuid.uuid4()), public_no, kind, words, user_id, name, guild_id, channel_id, interaction_id,
                 _stamp(now)))
            conn.commit()
            return {"no": public_no, "created": True}
        except BaseException:
            conn.rollback()
            raise
    finally:
        conn.close()


def _say(interaction: dict, kind: str, now: Optional[datetime]) -> tuple:
    """(what the private reply says for this submit, the report's number): the receipt and its number, or the
    sentence for why not and None."""
    words = typed_words(interaction)
    if len(words) < WORDS_MIN:
        return TOO_SHORT, None
    user_id = _snowflake(_di().interaction_user_id(interaction))
    if not user_id:
        return could_not_save(kind), None
    try:
        stored = store(kind, words, user_id=user_id, name=name_at_the_time(interaction),
                       guild_id=_snowflake(interaction.get("guild_id")),
                       channel_id=_snowflake(interaction.get("channel_id")),
                       interaction_id=_snowflake(interaction.get("id")) or None, now=now)
    except Limited as refused:
        return (too_many_from_one(kind) if refused.who == PERSON else too_many_from_everyone(kind)), None
    log.info("[discord-report] R-%s %s (%s)", stored["no"], "stored" if stored["created"] else "was already stored", kind)
    return receipt(stored["no"], kind), stored["no"]


def run_submit_job(app_id: str, token: str, interaction: dict, *, edit_fn=None, now: Optional[datetime] = None) -> None:
    """The work after the private acknowledgement: store the report and write the private reply (the receipt
    with its number, or the sentence for why it was not stored) through edit_original, which switches every
    mention off. It NEVER raises.

    ⛔ THE WORDS ARE NEVER LOGGED. A failure is logged as the kind of error and nothing else: an exception's own
    text can carry what was being written, so it is not printed either."""
    kind, number = DEFAULT_KIND, None
    try:
        kind = kind_of_submit(interaction)
        reply, number = _say(interaction, kind, now)
    except Exception as e:  # noqa: BLE001 - a background job never raises, and never prints what it was handed
        log.error("[discord-report] a report could not be stored (%s)", type(e).__name__)
        reply = could_not_save(kind)
    try:
        went = (edit_fn or _di().edit_original)(app_id, token, content=reply)
    except Exception as e:  # noqa: BLE001
        log.error("[discord-report] the private reply could not be written (%s)", type(e).__name__)
        return
    if went is False:
        # edit_original answers False when Discord did not take the reply; it does not raise. A stored report
        # stays stored, and the person is left on "thinking". One line, by the number and never by the words.
        log.warning("[discord-report] the private reply was not delivered (%s)",
                    f"R-{number}" if number is not None else "nothing was stored")


# ─── the owner's list (api/routers/discord_reports.py) ──────────────────────

def _open():
    from api.services.auth_db import ensure_support_ready
    ensure_support_ready()                 # the table is the support migration's: see auth_db._RELEASE_6_DDL
    return get_connection()


_COLUMNS = ("id, public_no, kind, words, discord_user_id, discord_name, guild_id, channel_id, status, marked_at,"
            " created_at")


def delete_on(status, marked_at, created_at) -> Optional[str]:
    """The day the row will be deleted, as a date in New York ("2027-06-21"): the day of the first 03:00 sweep
    after it is old enough. A marked row: KEEP_MARKED_DAYS after it was marked, or KEEP_AT_MOST_DAYS after it
    was sent in, whichever comes first. A row nobody marked: KEEP_UNMARKED_DAYS after it was sent in. None when
    its stamp cannot be read. sweep() below deletes by the same three numbers, so the date on the card is true."""
    sent = _parse(created_at)
    marked = _parse(marked_at) if status != NEW and marked_at else None
    if marked is not None:
        due = marked + timedelta(days=KEEP_MARKED_DAYS)
        if sent is not None:
            due = min(due, sent + timedelta(days=KEEP_AT_MOST_DAYS))
    elif sent is not None:
        due = sent + timedelta(days=KEEP_UNMARKED_DAYS)
    else:
        return None
    local = due.astimezone(_ET)
    day = local.date() if local.time() < time(SWEEP_HOUR_ET, 0) else local.date() + timedelta(days=1)
    return day.isoformat()


def _row(r) -> dict:
    user_id, guild, channel = _snowflake(r["discord_user_id"]), _snowflake(r["guild_id"]), _snowflake(r["channel_id"])
    return {
        "id": r["id"], "public_no": r["public_no"], "kind": r["kind"], "words": r["words"],
        "discord_user_id": r["discord_user_id"], "discord_name": r["discord_name"],
        "user_url": f"https://discord.com/users/{user_id}" if user_id else None,
        "channel_url": f"https://discord.com/channels/{guild}/{channel}" if guild and channel else None,
        "status": r["status"], "marked_at": r["marked_at"],
        "delete_on": delete_on(r["status"], r["marked_at"], r["created_at"]),
        "created_at": r["created_at"],
    }


def list_reports(status: str = NEW, limit: int = 100) -> dict:
    """{"new": how many are not marked, "reports": [...]}. New: oldest first. Marked: newest mark first. All:
    the new ones, then the marked ones. Raises ValueError for a status that is none of the three."""
    if status not in LIST_STATUSES:
        raise ValueError("Unknown status")
    limit = max(1, min(LIST_MAX, int(limit)))
    new_first = f"SELECT {_COLUMNS} FROM discord_reports WHERE status = 'new' ORDER BY created_at ASC, public_no ASC LIMIT ?"
    marked_first = (f"SELECT {_COLUMNS} FROM discord_reports WHERE status != 'new'"
                    " ORDER BY marked_at DESC, public_no DESC LIMIT ?")
    conn = _open()
    try:
        count = conn.execute("SELECT COUNT(*) FROM discord_reports WHERE status = 'new'").fetchone()[0]
        rows = []
        if status in ("new", "all"):
            rows += conn.execute(new_first, (limit,)).fetchall()
        if status in ("marked", "all") and len(rows) < limit:
            rows += conn.execute(marked_first, (limit - len(rows),)).fetchall()
    finally:
        conn.close()
    return {"new": count, "reports": [_row(r) for r in rows]}


def mark(report_id: str, as_: str, now: Optional[datetime] = None) -> Optional[dict]:
    """Mark one report "no_reply" or "handled", or put it back ("new", which clears when it was marked). The row
    as the list shows it, or None when there is no such report. Raises ValueError for an unknown mark.
    Moving between the two marks keeps the first mark's time: marking again does not keep a report longer."""
    if as_ not in MARKS:
        raise ValueError("Unknown mark")
    conn = _open()
    try:
        if as_ == NEW:
            cur = conn.execute("UPDATE discord_reports SET status = 'new', marked_at = NULL WHERE id = ?", (report_id,))
        else:
            cur = conn.execute("UPDATE discord_reports SET status = ?, marked_at = COALESCE(marked_at, ?) WHERE id = ?",
                               (as_, _stamp(_utc(now)), report_id))
        if not cur.rowcount:
            conn.rollback()
            return None
        conn.commit()
        row = conn.execute(f"SELECT {_COLUMNS} FROM discord_reports WHERE id = ?", (report_id,)).fetchone()
    finally:
        conn.close()
    return _row(row) if row else None


# ─── what the digest counts, and the sweep (support_digest.py) ──────────────

def counts(now: Optional[datetime] = None) -> dict:
    """{"new": how many are not marked, "oldest": when the oldest of them was sent in, or None}. A count and a
    time: never a word anybody typed."""
    conn = _open()
    try:
        n, oldest = conn.execute("SELECT COUNT(*), MIN(created_at) FROM discord_reports WHERE status = 'new'").fetchone()
    finally:
        conn.close()
    sent = _parse(oldest) if oldest else None
    return {"new": int(n or 0), "oldest": sent.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if sent else None}


def sweep(now: Optional[datetime] = None) -> int:
    """Delete what has been kept long enough (ruling R6-2): a marked report KEEP_MARKED_DAYS after it was
    marked or KEEP_AT_MOST_DAYS after it was sent in, whichever comes first, and a report nobody marked
    KEEP_UNMARKED_DAYS after it was sent in. How many rows went. Running it twice deletes nothing twice."""
    now = _utc(now)
    marked_before = _stamp(now - timedelta(days=KEEP_MARKED_DAYS))
    kept_before = _stamp(now - timedelta(days=KEEP_AT_MOST_DAYS))
    sent_before = _stamp(now - timedelta(days=KEEP_UNMARKED_DAYS))
    conn = _open()
    try:
        cur = conn.execute(
            "DELETE FROM discord_reports WHERE"
            " (status != 'new' AND marked_at IS NOT NULL AND (marked_at < ? OR created_at < ?))"
            " OR ((status = 'new' OR marked_at IS NULL) AND created_at < ?)",
            (marked_before, kept_before, sent_before))
        conn.commit()
        return int(cur.rowcount or 0)
    finally:
        conn.close()
