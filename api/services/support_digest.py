"""Support: the owner's morning digest and the overdue alarm (Release 1, "Nobody waits").

A conversation used to wait because nothing told the owner twice: one Discord embed when it was
opened, fire-and-forget, and a count that showed only on /admin. This module says what is waiting
on us, where the owner already looks:

* 08:00 ET on weekdays (`run_morning_digest`): ONE Discord embed and a push to every admin.
  ⛔ IT POSTS ON QUIET DAYS TOO ("Support: nothing waiting"), so a silent morning means the job is
  broken, never that nobody wrote.
* 16:30 ET on weekdays (`run_overdue_alarm`): the same two channels, only when a conversation has
  waited more than a business day.
* Each goes out once per ET day: the day is claimed in `support_digest_runs` (auth.db) BEFORE
  anything is sent, so two processes, or a second run of the job, cannot both post.
* ``SUPPORT_DIGEST_POST=off`` silences both jobs (read per call; its row is under `knobs` in
  docs/feature_flags.json). The admin button (`send_digest_now`) is a person asking: it ignores
  the claim, the switch and the weekday.
* The two jobs keep their own clock ("the clock", at the end): a loop in web's jobs process, never
  an APScheduler job beside member requests.
* The same clock runs a third job that posts nothing (Release 3, `run_picture_sweep`): at 03:00 ET, every
  day of the week, a report's picture is deleted 180 days after its conversation closed
  (`support_attachments.sweep_expired`), and so is its recording
  (`support_recordings.sweep_expired_recordings`: the same job, the same night's claim, the two counts added
  together). It is a promise about deletion, so the switch that silences the posts does not stop it.

Two counts, never added together (`waiting_items`, `_shape`):

* WAITING ON US: every unresolved conversation where the member wrote last
  (`auth_service.get_waiting_tickets`, the same test as the admin badge, so the digest's number is the
  number on the inbox). Only a conversation can be overdue, and only these raise the alarm.
* NEW FEEDBACK: feedback from the last 30 days that nobody has answered or put aside ("No reply needed"
  in the inbox). Nobody is waiting on a thank-you note, so feedback is something to read: it is listed
  in the morning digest after the conversations, and it never raises the afternoon alarm.

Release 5 adds a third thing to the MORNING digest only, after those two (`_handoff_blocks`): the fixes that
are live with the reporter not told yet, and the hand-offs to the developers that are stuck
(`support_handoff.digest_rows`). Same job, same window, same claim; the afternoon alarm is not changed. An
admin's own report is never "waiting on us" (auth_service._NOT_AN_ADMINS_OWN): it shows here instead.

Release 6 adds two closing lines to the MORNING digest (`_closing_lines`), each only when it has something to
say: how many reports sent with /report in Discord nobody has marked yet (a COUNT and an age, never a word
anybody typed there), and, on Fridays only, that a week of "What's new" has lines and is still a draft. Neither
is "waiting on us" and neither raises the afternoon alarm. The same 03:00 clock that deletes old pictures also
deletes old Discord reports (`run_discord_sweep`, ruling R6-2): no scheduled job of its own.

⛔ NO MEMBER EMAIL, ANYWHERE: a first name, what it is about, and a link into the admin console
(`support_notices`). A feedback line says its kind and page, never the member's words.

"Business hours" skip Saturdays and Sundays in New York and nothing else. There is no holiday
calendar here (the calendars in this repo answer "is the exchange open", which is another
question), so a public holiday counts as a working day and an item can read overdue a day early.
One business day is 24 business hours.
"""
from __future__ import annotations

import logging
import os
import threading
import time as _time
from datetime import date, datetime, time, timedelta, timezone
from typing import Optional
from zoneinfo import ZoneInfo

from api.services import auth_service, support_handoff, support_notices
from api.services.auth_db import get_connection

log = logging.getLogger(__name__)

POST_OFF_ENV = "SUPPORT_DIGEST_POST"      # "off" silences the two scheduled sends
BUSINESS_DAY_HOURS = 24
FEEDBACK_WINDOW_DAYS = 30
DIGEST_ITEMS = 10
HANDOFF_ROWS = 5                          # each hand-off block lists this many, then "and 3 more"
EMBED_TEXT_MAX = 3900                     # Discord refuses a description over 4096
RUNS_RETAIN_DAYS = 90
KIND_DIGEST, KIND_ALARM = "digest", "alarm"
KIND_SWEEP = "sweep"                      # the nightly delete of old report pictures and recordings: it posts nothing
KIND_DISCORD_SWEEP = "discord-sweep"      # the nightly delete of old Discord reports (Release 6): it posts nothing
CONVERSATION, FEEDBACK = "conversation", "feedback"   # an item's kind
# The notification switch the admin's push answers to. There is no support category (the set is
# closed: each one is a channel in the phone apps), so it rides "Account and security": on by
# default, and the one category quiet hours never hold back.
PUSH_CATEGORY = "account_security"
_ET = ZoneInfo("America/New_York")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS support_digest_runs (
    day     TEXT,
    kind    TEXT,
    sent_at TEXT,
    PRIMARY KEY (day, kind)
)
"""


# ─── business time ──────────────────────────────────────────────────────────

def _utc(t: Optional[datetime]) -> datetime:
    """`t` in UTC (a naive time is UTC, as auth.db stores them); the current time when None."""
    if t is None:
        return datetime.now(timezone.utc)
    return (t if t.tzinfo else t.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)


def business_hours_waited(since: datetime, now: datetime) -> float:
    """Hours from `since` to `now`, not counting Saturdays and Sundays in New York. Pure.
    Weekends only: there is no holiday calendar (module header)."""
    since, now = _utc(since), _utc(now)
    if now <= since:
        return 0.0
    seconds = 0.0
    day, last = since.astimezone(_ET).date(), now.astimezone(_ET).date()
    while day <= last:
        if day.weekday() < 5:
            start = datetime.combine(day, time.min, tzinfo=_ET).astimezone(timezone.utc)
            end = datetime.combine(day + timedelta(days=1), time.min, tzinfo=_ET).astimezone(timezone.utc)
            lo, hi = max(since, start), min(now, end)
            if hi > lo:
                seconds += (hi - lo).total_seconds()
        day += timedelta(days=1)
    return seconds / 3600.0


def _today_et(now: datetime) -> str:
    return now.astimezone(_ET).strftime("%Y-%m-%d")


def _is_weekday(now: datetime) -> bool:
    return now.astimezone(_ET).weekday() < 5


def _iso(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


# ─── what is waiting ────────────────────────────────────────────────────────

def _item(item_id, kind: str, display_name, subject: str, stamp, now: datetime, ticket_id=None, no=None) -> dict:
    since = auth_service._parse_ts(stamp) or now
    hours = business_hours_waited(since, now)
    return {
        "id": item_id,
        "kind": kind,
        "no": no,                                          # the member-facing number; None for feedback
        "name": support_notices.first_name(display_name),
        "subject": subject,
        "waiting_since": _iso(since.astimezone(timezone.utc)),
        "business_hours_waited": round(hours, 1),
        "overdue": kind == CONVERSATION and hours > BUSINESS_DAY_HOURS,   # feedback is never overdue (header)
        "url": support_notices.support_path(ticket_id),
    }


def waiting_items(now: Optional[datetime] = None) -> list[dict]:
    """What the inbox owes a reply or a look: the conversations where the member wrote last (longest wait
    first), THEN the new feedback from the last 30 days (oldest first). Conversations lead whatever their
    age, so a cut list keeps them. Names are first names; no email (header)."""
    now = _utc(now)
    waiting = [_item(t["id"], CONVERSATION, t.get("display_name"), support_notices.plain(t.get("subject")),
                     t.get("waiting_since"), now, ticket_id=t["id"], no=t.get("public_no"))
               for t in auth_service.get_waiting_tickets()]
    feedback = [_item(f["id"], FEEDBACK, f.get("display_name"),
                      support_notices.feedback_subject(f.get("kind"), f.get("page")), f.get("created_at"), now)
                for f in auth_service.get_unanswered_feedback(FEEDBACK_WINDOW_DAYS, now)]
    waiting.sort(key=lambda i: i["waiting_since"])
    feedback.sort(key=lambda i: i["waiting_since"])
    return waiting + feedback


def _conversations(items: list[dict]) -> list[dict]:
    return [i for i in items if i["kind"] == CONVERSATION]


def _shape(items: list[dict], now: datetime) -> dict:
    """`waiting` counts conversations and `feedback` counts new feedback; `items` lists both (conversations
    first) and `more` is how many of either the list left out."""
    waiting = _conversations(items)
    return {
        "day": _today_et(now),
        "waiting": len(waiting),
        "feedback": len(items) - len(waiting),
        "overdue": sum(1 for i in waiting if i["overdue"]),
        "oldest_waiting_since": waiting[0]["waiting_since"] if waiting else None,
        "items": items[:DIGEST_ITEMS],
        "more": max(0, len(items) - DIGEST_ITEMS),
    }


def _handoff_rows(now: datetime) -> dict:
    """Where the hand-offs to the developers stand (support_handoff.digest_rows). The digest never fails over
    this part: when it cannot be read the digest says nothing about hand-offs, and the rest goes out."""
    try:
        return support_handoff.digest_rows(now)
    except Exception:  # noqa: BLE001
        log.exception("[support-digest] the hand-offs could not be read")
        return {"queued": 0, "picked": 0, "merged": 0, "live_untold": [], "stuck": []}


def _discord_counts(now: datetime) -> dict:
    """How many reports sent with /report in Discord nobody has marked, and when the oldest was sent in
    (Release 6, discord_reports.counts). ⛔ A COUNT AND A TIME: what a person typed in Discord is never read
    here, so it can never reach a post, a push or a log line. The digest never fails over this part: when it
    cannot be read the digest says nothing about Discord, and the rest goes out."""
    try:
        from api.services import discord_reports
        return discord_reports.counts(now)
    except Exception as e:  # noqa: BLE001
        log.error("[support-digest] the Discord reports could not be counted (%s)", type(e).__name__)
        return {"new": 0, "oldest": None}


def _whats_new_waiting(now: datetime) -> Optional[dict]:
    """The oldest week of "What's new" that has lines and is still a draft (Release 6, whats_new.draft_waiting),
    or None. The digest never fails over this part either."""
    try:
        from api.services import whats_new
        return whats_new.draft_waiting(now)
    except Exception as e:  # noqa: BLE001
        log.error("[support-digest] What's new could not be read (%s)", type(e).__name__)
        return None


def _beside(now: datetime) -> dict:
    """What the digest carries beside who is waiting: the hand-offs (Release 5), the Discord reports nobody has
    marked and the week of "What's new" still in draft (Release 6). Each is read on its own."""
    return {"handoff": _handoff_rows(now), "discord": _discord_counts(now), "whats_new": _whats_new_waiting(now)}


def build_digest(now: Optional[datetime] = None) -> dict:
    """What is waiting on us right now: the admin GET, and what the morning post says. `handoff` (Release 5)
    is where the hand-offs to the developers stand; `discord` and `whats_new` (Release 6) are the count of
    Discord reports nobody has marked and the week of "What's new" still in draft, or None."""
    now = _utc(now)
    return {**_shape(waiting_items(now), now), **_beside(now)}


# ─── what is said (pure, so a test reads the payload) ───────────────────────

NOTHING_WAITING = "Nobody is waiting on a reply, and there is no new feedback."


def _age(hours: float) -> str:
    """A wait in business time: "under 1h", "5h", "2d" (a day is 24 business hours)."""
    if hours < 1:
        return "under 1h"
    if hours < BUSINESS_DAY_HOURS:
        return f"{int(hours)}h"
    return f"{int(hours // BUSINESS_DAY_HOURS)}d"


def _wait_words(hours: float) -> str:
    """The same wait, said in full for a phone: "under 1 hour", "5 hours", "1 day", "2 days"."""
    if hours < 1:
        return "under 1 hour"
    n, unit = (int(hours), "hour") if hours < BUSINESS_DAY_HOURS else (int(hours // BUSINESS_DAY_HOURS), "day")
    return f"{n} {unit}" + ("" if n == 1 else "s")


def _pushed(item: dict) -> str:
    """What a PHONE is told about one item: "R-1042 Pat, 1 day". ⛔ NO MEMBER WORDS: a push travels through Apple
    and Google and lands on a lock screen, so it carries the number, the first name and the wait, and never the
    subject (a report's subject is the member's own first words). Feedback has no number and no subject of its
    own: it says its kind and page, which support_notices.feedback_subject builds from neither."""
    wait = _wait_words(item["business_hours_waited"])
    if item["kind"] != CONVERSATION:
        return f"{item['name']}, feedback: {item['subject'][:80]}, {wait}"
    tag = support_notices.number_tag(item.get("no"))
    return f"{tag + ' ' if tag else ''}{item['name']}, {wait}"


def _said(item: dict) -> str:
    """"R-1042 Pat: Chart froze (1d)": the number the member was given leads, so the line and what they quote match.
    For the team's own Discord room only (it keeps the first line). A phone gets _pushed."""
    who = item["name"] if item["kind"] == CONVERSATION else f"{item['name']}, feedback"
    tag = support_notices.number_tag(item.get("no"))
    return f"{tag + ' ' if tag else ''}{who}: {item['subject'][:80]} ({_age(item['business_hours_waited'])})"


def _title(waiting: int, feedback: int) -> str:
    """"Support: 2 waiting on us", "Support: 2 waiting on us, 1 new feedback", "Support: 1 new feedback"."""
    parts = ([f"{waiting} waiting on us"] if waiting else []) + ([f"{feedback} new feedback"] if feedback else [])
    return "Support: " + (", ".join(parts) or "nothing waiting")


def _line(item: dict, base_url: str) -> str:
    # md(): what the member typed must not draw a link of its own beside the real one.
    return f"{support_notices.md(_said(item))} [Open]({base_url}{item['url']})"


def _inbox_line(base_url: str) -> str:
    return f"[Open the inbox]({base_url}{support_notices.support_path()})"


def _open_link(item: dict, base_url: str) -> str:
    return f"[Open]({base_url}{support_notices.support_path(item['id'])})"


def _handoff_block(heading: str, items: list[dict], said, base_url: str) -> list[str]:
    """One hand-off block of the morning post: its heading with the count, at most HANDOFF_ROWS rows, then how
    many more. Nothing at all when it has no rows."""
    if not items:
        return []
    lines = [f"{heading} ({len(items)})"]
    lines += [f"{support_notices.md(said(i))} {_open_link(i, base_url)}" for i in items[:HANDOFF_ROWS]]
    if len(items) > HANDOFF_ROWS:
        lines.append(f"and {len(items) - HANDOFF_ROWS} more")
    return lines


def _live_said(item: dict) -> str:
    """"R-1042 Pat: Chart froze (live 1 day)". The owner's own report reads "Yours" where the name would be."""
    tag = support_notices.number_tag(item.get("no"))
    who = "Yours" if item.get("self") else item["who"]
    return f"{tag + ' ' if tag else ''}{who}: {item['subject'][:80]} ({item['why']})"


def _stuck_said(item: dict) -> str:
    """"R-1038 queued 4 business days"."""
    return f"{support_notices.number_tag(item.get('no'))} {item['why']}".strip()


def _handoff_blocks(handoff: dict, base_url: str) -> list[list[str]]:
    """The two hand-off blocks (Release 5), each only when it has rows: the fixes that are live with the
    reporter not told yet, then the hand-offs that are stuck with the developers."""
    blocks = (_handoff_block("Fixed and live, reporter not told yet", handoff.get("live_untold") or [], _live_said, base_url),
              _handoff_block("Stuck with the developers", handoff.get("stuck") or [], _stuck_said, base_url))
    return [block for block in blocks if block]


def _fitted(lines: list[str], blocks: list[list[str]], last: str) -> str:
    """The description: who is waiting, then the hand-off blocks, then the closing line. Over EMBED_TEXT_MAX,
    lines leave from the end of the last block, whole, until it fits (a block left with only its heading leaves
    too). Who is waiting is never shortened to make room for a block, and the closing line is never dropped for
    one. With no block left the text is cut the way it always was."""
    blocks = [list(block) for block in blocks]

    def text() -> str:
        return "\n".join(lines + [line for block in blocks for line in block] + [last])

    while len(text()) > EMBED_TEXT_MAX and blocks:
        blocks[-1].pop()
        if len(blocks[-1]) <= 1:                  # only its heading is left
            blocks.pop()
    return text()[:EMBED_TEXT_MAX]


def _days_since(stamp, day: str) -> Optional[int]:
    """Whole New York days from a UTC stamp to the digest's day. None when either cannot be read."""
    try:
        then = datetime.fromisoformat(str(stamp).replace("Z", "+00:00"))
        then = then if then.tzinfo else then.replace(tzinfo=timezone.utc)
        return max(0, (date.fromisoformat(day) - then.astimezone(_ET).date()).days)
    except (TypeError, ValueError):
        return None


def _discord_line(d: dict, base_url: str) -> Optional[str]:
    """"From Discord, not marked yet: 3 (oldest 2 days)", only when there is one. ⛔ A count and an age: the
    digest never quotes what a person typed in Discord."""
    discord = d.get("discord") or {}
    try:
        new = int(discord.get("new") or 0)
    except (TypeError, ValueError):
        return None
    if new <= 0:
        return None
    days = _days_since(discord.get("oldest"), d["day"])
    age = "" if days is None else " (oldest today)" if days == 0 else f" (oldest {days} day{'' if days == 1 else 's'})"
    return (f"From Discord, not marked yet: {new}{age}"
            f" [Open]({base_url}{support_notices.ADMIN_SUPPORT_PATH}#from-discord)")


def _whats_new_line(d: dict, base_url: str) -> Optional[str]:
    """"What's new: 5 lines drafted for the week of December 21, not published." On a FRIDAY in New York only,
    and only when a week that has lines is still a draft."""
    waiting = d.get("whats_new")
    try:
        if not isinstance(waiting, dict) or date.fromisoformat(d["day"]).weekday() != 4:
            return None
        count = int(waiting.get("lines") or 0)
        label = str(waiting.get("label") or "")
    except (TypeError, ValueError):
        return None
    if count <= 0 or not label:
        return None
    week = label[0].lower() + label[1:]           # "Week of December 21" said inside a sentence
    return (f"What's new: {count} line{'' if count == 1 else 's'} drafted for the {support_notices.md(week)},"
            f" not published. [Open]({base_url}{support_notices.ADMIN_SUPPORT_PATH}#whats-new-editor)")


def _closing_lines(d: dict, base_url: str) -> list[str]:
    """Release 6's lines, after the hand-off blocks and before the inbox link. Like that link they are one line
    each and never dropped to make room for a block."""
    return [line for line in (_discord_line(d, base_url), _whats_new_line(d, base_url)) if line]


def digest_embed(d: dict, base_url: str) -> dict:
    """The morning post. It says so when nothing waits: a quiet day still posts. After who is waiting and the
    new feedback come the hand-off blocks (_handoff_blocks), then Release 6's lines (_closing_lines), when the
    digest carries them. ⛔ Neither changes the title or "waiting on us": they are something to read."""
    blocks = _handoff_blocks(d.get("handoff") or {}, base_url)
    closing = _closing_lines(d, base_url)
    if not d["waiting"] and not d["feedback"] and not blocks and not closing:
        return {"title": _title(0, 0), "description": NOTHING_WAITING, "color": support_notices.GOLD}
    lines = [_line(i, base_url) for i in d["items"]]
    if d["more"]:
        lines.append(f"... and {d['more']} more")
    if d["overdue"]:
        lines.append(f"{d['overdue']} waiting more than a business day.")
    if not lines:                         # nobody is waiting, and a fix is live or a hand-off is stuck
        lines.append(NOTHING_WAITING)
    last = "\n".join(closing + [_inbox_line(base_url)])
    return {"title": _title(d["waiting"], d["feedback"]), "description": _fitted(lines, blocks, last),
            "color": support_notices.GOLD}


def alarm_embed(d: dict, base_url: str) -> dict:
    """The afternoon alarm: only the conversations that have waited more than a business day (the
    oldest, so the first of `items`)."""
    late = [i for i in d["items"] if i["overdue"]]
    lines = [_line(i, base_url) for i in late]
    if d["overdue"] > len(late):
        lines.append(f"... and {d['overdue'] - len(late)} more")
    lines.append(_inbox_line(base_url))
    return {"title": f"Support: {d['overdue']} waiting more than a business day",
            "description": "\n".join(lines)[:EMBED_TEXT_MAX], "color": support_notices.RED}


_MIDDLE_DOT = chr(0xB7)


def push_body(items: list[dict], fixed: int = 0) -> str:
    """The push's second line: the longest wait and how many more are waiting, then how much feedback is new
    ("R-1042 Pat, 1 day, and 3 more"). With nobody waiting, the oldest new feedback and how many more.
    `fixed` (Release 5): how many fixes are live with the reporter not told yet; above zero the line ends
    " · 2 fixed, tell the reporter". Never a word the member typed (_pushed)."""
    told = f" {_MIDDLE_DOT} {fixed} fixed, tell the reporter" if fixed > 0 else ""
    if not items:
        return NOTHING_WAITING + told
    waiting = _conversations(items)
    feedback = len(items) - len(waiting)
    if not waiting:
        return _pushed(items[0]) + (f", and {feedback - 1} more" if feedback > 1 else "") + told
    rest = len(waiting) - 1
    return (_pushed(waiting[0]) + (f", and {rest} more" if rest else "")
            + (f". {feedback} new feedback" if feedback else "") + told)


def push_url(items: list[dict]) -> str:
    """Where the push opens: the inbox, or the conversation itself when exactly one waits."""
    conversations = [i for i in items if i["kind"] == "conversation"]
    return conversations[0]["url"] if len(conversations) == 1 else support_notices.support_path()


# ─── sending ────────────────────────────────────────────────────────────────

def post_enabled() -> bool:
    return (os.environ.get(POST_OFF_ENV) or "").strip().lower() != "off"


def _claim(day: str, kind: str, now: datetime) -> bool:
    """Take today's one send of `kind`. False when it is already taken, here or in another process."""
    cutoff = (now.astimezone(_ET).date() - timedelta(days=RUNS_RETAIN_DAYS)).isoformat()
    conn = get_connection()
    try:
        conn.execute(_SCHEMA)
        cur = conn.execute("INSERT OR IGNORE INTO support_digest_runs (day, kind, sent_at) VALUES (?, ?, ?)",
                           (day, kind, _iso(now)))
        claimed = (cur.rowcount or 0) == 1
        conn.execute("DELETE FROM support_digest_runs WHERE day < ?", (cutoff,))
        conn.commit()
        return claimed
    finally:
        conn.close()


def _claimed(day: str, kind: str) -> bool:
    """Whether today's one run of `kind` is already taken, here or in another process. A look: it takes nothing."""
    conn = get_connection()
    try:
        conn.execute(_SCHEMA)
        return conn.execute("SELECT 1 FROM support_digest_runs WHERE day = ? AND kind = ?", (day, kind)).fetchone() is not None
    finally:
        conn.close()


def _send(embed: dict, body: str, url: str, tag: str) -> dict:
    """ONE Discord embed and one push per admin (the push's title is the embed's). Each channel is on
    its own: a failure in one never costs the other. `discord` and `pushed` mean handed over, not
    delivered: both senders are fire-and-forget."""
    discord, pushed = False, 0
    try:
        from api.services import discord_notify
        discord_notify._send_webhook(embed)
        discord = bool(discord_notify.DISCORD_ADMIN_WEBHOOK)
    except Exception:  # noqa: BLE001
        log.exception("[support-digest] Discord post failed")
    try:
        from api.services import push_fanout
        for user_id in auth_service.get_admin_user_ids():
            if push_fanout.dispatch(user_id, embed["title"], body, url, tag=tag, category=PUSH_CATEGORY):
                pushed += 1
    except Exception:  # noqa: BLE001
        log.exception("[support-digest] push failed")
    return {"discord": discord, "pushed": pushed}


def _send_digest(items: list[dict], now: datetime) -> dict:
    beside = _beside(now)
    embed = digest_embed({**_shape(items, now), **beside}, support_notices.dashboard_url())
    # The push is not changed by Release 6: a phone is told who is waiting and how many fixes are live.
    # The owner's own reports are left out of that count: "tell the reporter" would be telling himself.
    untold = [row for row in beside["handoff"]["live_untold"] if not row.get("self")]
    return _send(embed, push_body(items, fixed=len(untold)), push_url(items), "support-digest")


def run_morning_digest(now: Optional[datetime] = None) -> dict:
    """The 08:00 ET job: weekdays, once per ET day, quiet days included. Never raises."""
    try:
        now = _utc(now)
        if not _is_weekday(now):
            return {"ok": True, "sent": False, "reason": "weekend"}
        if not post_enabled():
            return {"ok": True, "sent": False, "reason": "post-off"}
        items = waiting_items(now)
        if not _claim(_today_et(now), KIND_DIGEST, now):
            return {"ok": True, "sent": False, "reason": "already-sent"}
        went = _send_digest(items, now)
        log.info("[support-digest] morning digest: %d waiting, discord=%s, pushed=%d",
                 len(items), went["discord"], went["pushed"])
        return {"ok": True, "sent": True, **went}
    except Exception:  # noqa: BLE001
        log.exception("[support-digest] morning digest failed")
        return {"ok": False, "sent": False}


def run_overdue_alarm(now: Optional[datetime] = None) -> dict:
    """The 16:30 ET job: weekdays, once per ET day, and only when a conversation has waited more than
    a business day (new feedback never raises it). Never raises."""
    try:
        now = _utc(now)
        if not _is_weekday(now):
            return {"ok": True, "sent": False, "reason": "weekend"}
        if not post_enabled():
            return {"ok": True, "sent": False, "reason": "post-off"}
        items = waiting_items(now)
        late = [i for i in items if i["overdue"]]
        if not late:
            return {"ok": True, "sent": False, "reason": "nothing-overdue"}
        if not _claim(_today_et(now), KIND_ALARM, now):
            return {"ok": True, "sent": False, "reason": "already-sent"}
        embed = alarm_embed(_shape(items, now), support_notices.dashboard_url())
        went = _send(embed, push_body(late), push_url(late), "support-alarm")
        log.info("[support-digest] overdue alarm: %d overdue, discord=%s, pushed=%d",
                 len(late), went["discord"], went["pushed"])
        return {"ok": True, "sent": True, **went}
    except Exception:  # noqa: BLE001
        log.exception("[support-digest] overdue alarm failed")
        return {"ok": False, "sent": False}


def run_picture_sweep(now: Optional[datetime] = None) -> dict:
    """The 03:00 ET job: delete the pictures of reports closed 180 days ago (support_attachments.sweep_expired),
    then their recordings (support_recordings.sweep_expired_recordings: the same rules, the same night).
    Every day of the week, once per ET day: the day is claimed FIRST, so two processes cannot both sweep, and a
    night that fails is tried again the next night (nothing is deleted early by waiting a day).
    What it answers is what it always answered: `deleted` and `failed` count both kinds together, and `ok` is
    True only when both passes were. A picture that would not go does not stop the recordings' pass.
    ⛔ SUPPORT_DIGEST_POST is not read here: that switch silences posts, and this is a promise about deletion.
    Never raises."""
    try:
        now = _utc(now)
        if not _claim(_today_et(now), KIND_SWEEP, now):
            return {"ok": True, "swept": False, "reason": "already-swept"}
        from api.services import support_attachments, support_recordings
        went = support_attachments.sweep_expired(now)
        also = support_recordings.sweep_expired_recordings(now)
        return {**went, "ok": bool(went.get("ok")) and bool(also.get("ok")),
                "deleted": went.get("deleted", 0) + also.get("deleted", 0),
                "failed": went.get("failed", 0) + also.get("failed", 0), "swept": True}
    except Exception:  # noqa: BLE001
        log.exception("[support-digest] picture and recording sweep failed")
        return {"ok": False, "swept": False}


def run_discord_sweep(now: Optional[datetime] = None) -> dict:
    """The same 03:00 ET clock, for Discord reports (Release 6, ruling R6-2): a marked report is deleted 180
    days after it was marked, and one nobody marked 365 days after it was sent in, and none is kept more than
    545 days (discord_reports.sweep). Every day of the week, once per ET day. The sweep runs FIRST and the night
    is claimed only when it did not raise, so a sweep that failed runs again at the next tick and the day on
    the card ("Deleted on ...") stays true. A night that is already claimed is not swept again. Two processes
    that both find it unclaimed both sweep, which is safe: the second finds nothing left to delete. It posts
    nothing and tells nobody.
    ⛔ SUPPORT_DIGEST_POST is not read here: this is a promise about deletion. Never raises."""
    try:
        now = _utc(now)
        day = _today_et(now)
        if _claimed(day, KIND_DISCORD_SWEEP):
            return {"ok": True, "swept": False, "reason": "already-swept"}
        from api.services import discord_reports
        deleted = discord_reports.sweep(now)
        _claim(day, KIND_DISCORD_SWEEP, now)
        return {"ok": True, "swept": True, "deleted": deleted}
    except Exception as e:  # noqa: BLE001
        log.error("[support-digest] the Discord report sweep failed (%s)", type(e).__name__)
        return {"ok": False, "swept": False}


def send_digest_now(now: Optional[datetime] = None) -> dict:
    """The admin's "Send today's digest now": the morning post, built live and sent whatever the
    day's claim, the switch and the weekday say (a person asked). Raises when it cannot be built:
    the route answers for that."""
    now = _utc(now)
    return {"ok": True, **_send_digest(waiting_items(now), now)}


# ─── the clock ──────────────────────────────────────────────────────────────
#
# ⛔ NOT an APScheduler job on web's leader: new scheduled work does not go beside member requests
# (tests/test_web_jobs_census.py). The two jobs run from a loop of their own in web's jobs process
# (jobs_split "support_digest"); the leader runs the same loop only when no jobs process has the
# task, or after a hand-back (api/main.py).

JOB_NAME = "support_digest"
TICK_S = 300
# (kind, opens, closes) in New York. A window, not an instant: a deploy that restarts the process
# across 08:00 does not cost the day its digest, and a run that failed is tried again at the next
# tick. Once a job has answered for the day, later ticks do not ask it again.
WINDOWS = (
    (KIND_DIGEST, time(8, 0), time(10, 0)),
    (KIND_ALARM, time(16, 30), time(18, 0)),
)
# The picture sweep's window, in New York, EVERY day of the week (a deletion does not wait for Monday). It is
# kept apart from WINDOWS on purpose: `due` and its weekday rule are the two posts', and stay as they were.
SWEEP_WINDOW = (time(3, 0), time(5, 0))

_started = False
_start_lock = threading.Lock()


def due(now: Optional[datetime] = None) -> list[str]:
    """The jobs whose window `now` is inside. None on a Saturday or Sunday."""
    now = _utc(now)
    if not _is_weekday(now):
        return []
    clock = now.astimezone(_ET).time()
    return [kind for kind, opens, closes in WINDOWS if opens <= clock < closes]


def sweep_due(now: Optional[datetime] = None) -> bool:
    """True while `now` is inside the picture sweep's window (03:00 to 05:00 New York), on any day."""
    opens, closes = SWEEP_WINDOW
    return opens <= _utc(now).astimezone(_ET).time() < closes


def tick(now: Optional[datetime] = None, done: Optional[dict] = None) -> dict:
    """One look at the clock: run each due job that has not answered today, and return what ran.
    `done` (kind -> ET day) is the loop's memory. A job that answered (ok) is not asked again that
    day, "nothing overdue" at 16:30 included; one that failed is left out and tried at the next tick.
    The picture sweep comes after the two posts, when it is due and has not answered today. The Discord report
    sweep (Release 6) rides the same window after it; it has its own claim and its own memory in `done`, and
    it is NOT part of what this returns: what ran is the two posts and the picture sweep, as before."""
    now = _utc(now)
    done = {} if done is None else done
    today, ran = _today_et(now), {}
    for kind in due(now):
        if done.get(kind) == today:
            continue
        ran[kind] = run_morning_digest(now) if kind == KIND_DIGEST else run_overdue_alarm(now)
        if ran[kind].get("ok"):
            done[kind] = today
    if sweep_due(now) and done.get(KIND_SWEEP) != today:
        ran[KIND_SWEEP] = run_picture_sweep(now)
        if ran[KIND_SWEEP].get("ok"):
            done[KIND_SWEEP] = today
    if sweep_due(now) and done.get(KIND_DISCORD_SWEEP) != today:
        if run_discord_sweep(now).get("ok"):
            done[KIND_DISCORD_SWEEP] = today
    return ran


def _loop(sleep=None, passes: Optional[int] = None) -> None:
    """Look at once (a process that starts inside a window sends), then on every five-minute mark of
    the wall clock. `sleep` and `passes` are for tests."""
    sleep = sleep or _time.sleep
    done: dict = {}
    looked = 0
    while passes is None or looked < passes:
        looked += 1
        try:
            tick(done=done)
        except Exception:  # noqa: BLE001 - the loop outlives one bad look
            log.exception("[support-digest] tick failed")
        sleep(TICK_S - _time.time() % TICK_S + 1)


def start_loop() -> bool:
    """Start the clock in THIS process; False when it already runs here. The leader's door
    (api/main.py: no jobs process has the task, or it was handed back)."""
    global _started
    with _start_lock:
        if _started:
            return False
        _started = True
    from api.services import bars_cpu_pin as _cpu_pin
    threading.Thread(target=_cpu_pin.bg(_loop), daemon=True, name="support-digest").start()
    return True


def start_in_jobs() -> bool:
    """jobs_split starter (`support_digest`): the clock in web's jobs process. Everything the two
    posts read and write is auth.db on the shared volume, and no request path reads anything this
    process holds (the admin's own digest is built live from the same tables). The picture sweep
    deletes rows in auth.db and files on the shared volume, which request paths read on every call."""
    return start_loop()
