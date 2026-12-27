"""Support, Release 1 ("Nobody waits"): the owner's digest, the overdue alarm and the honest number.

Pinned here, service side (the routes are in tests/test_support_conversation.py):
- business hours skip Saturday and Sunday in New York, and one business day is 24 of them;
- what counts as waiting on us: a conversation whose last word is the member's; the oldest wait first, and never
  cut by a list limit;
- new feedback (the last 30 days, not answered, not put aside) is counted BESIDE who is waiting and never as
  waiting: it is listed after the conversations, is never overdue, and never raises the alarm;
- the morning digest goes out once per ET day, on weekdays, AND on a quiet day ("nothing waiting"), so a
  silent morning means the job is broken;
- the alarm goes out only when something has waited more than a business day, once per ET day, on its own claim;
- SUPPORT_DIGEST_POST=off silences both jobs and nothing else;
- the two jobs keep their own clock (08:00 and 16:30 New York, weekdays), in web's jobs process and never as a
  scheduled job beside member requests;
- the same clock runs the picture sweep (Release 3) at 03:00 New York, once a day, weekends too, whatever
  SUPPORT_DIGEST_POST says, and the two posts' own hours are what they were;
- no embed and no push carries a member's email, whatever the member typed into their name or subject;
- "answered within one business day" counts a conversation nobody answered as a miss;
- a screenshot over 40 megapixels is refused before it is decoded, and a stored one carries no EXIF or GPS.

Every value here is synthetic (example.com addresses, made-up names).
"""

import io
import json
import pathlib
import re
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from api.services import auth_db, support_attachments, support_digest, support_handoff, support_notices
from api.services.auth_db import get_connection
from api.services.auth_service import (
    add_ticket_message, answered_within_business_day, create_ticket, create_user, get_ticket_stats,
    mark_feedback_read, mark_feedback_replied, submit_feedback, update_ticket_status,
)


def utc(*parts):
    return datetime(*parts, tzinfo=timezone.utc)


# New York is UTC-5 in December. 2026-12-18 is a Friday, 12-21 a Monday, 12-22 a Tuesday.
TUESDAY_10_ET = utc(2026, 12, 22, 15, 0)
SATURDAY_10_ET = utc(2026, 12, 19, 15, 0)
BASE = "https://dash.test"


@pytest.fixture()
def db(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth_test.db"))
    auth_db.init_db()
    monkeypatch.setenv("DASHBOARD_URL", BASE)
    monkeypatch.delenv("SUPPORT_DIGEST_POST", raising=False)


@pytest.fixture()
def out(db, monkeypatch):
    """What left the building: the Discord embeds and the pushes, captured instead of sent."""
    from api.services import discord_notify, push_fanout
    embeds, pushes = [], []
    monkeypatch.setattr(discord_notify, "_send_webhook", lambda embed: embeds.append(embed))
    monkeypatch.setattr(discord_notify, "DISCORD_ADMIN_WEBHOOK", "https://discord.test/hook")
    monkeypatch.setattr(push_fanout, "dispatch", lambda user_id, title, body, url=None, **kw: pushes.append(
        dict(user_id=user_id, title=title, body=body, url=url, **kw)) or True)
    return embeds, pushes


def _sql(statement, args=()):
    conn = get_connection()
    try:
        conn.execute(statement, args)
        conn.commit()
    finally:
        conn.close()


def _user(name=None, role="member"):
    u = create_user(f"{role}-{uuid.uuid4().hex[:8]}@example.com", "pw12345", display_name=name)
    if role != "member":
        _sql("UPDATE users SET role = ? WHERE id = ?", (role, u["id"]))
    return u


def _stamp(t: datetime) -> str:
    return t.strftime("%Y-%m-%d %H:%M:%S")


def _ticket(user, subject, opened: datetime, *later, category="question"):
    """A conversation opened at `opened`, then one message per (role, when) in `later`."""
    t = create_ticket(user["id"], subject, "first message", category)
    _sql("UPDATE support_tickets SET created_at = ?, updated_at = ? WHERE id = ?", (_stamp(opened), _stamp(opened), t["id"]))
    _sql("UPDATE ticket_messages SET created_at = ? WHERE id = ?", (_stamp(opened), t["message_id"]))
    for role, when in later:
        m = add_ticket_message(t["id"], user["id"], "text", sender_role=role)
        _sql("UPDATE ticket_messages SET created_at = ? WHERE id = ?", (_stamp(when), m["id"]))
    return t["id"]


def _feedback(user, kind, page, sent: datetime, message="the member's own words"):
    fb = submit_feedback(user["id"], user["email"], page, message, kind=kind)
    _sql("UPDATE feedback SET created_at = ? WHERE id = ?", (_stamp(sent), fb["id"]))
    return fb["id"]


def _news_stamp(whats_new, week):
    """The stamp the owner's editor shows for a week of "What's new": a publish names what was read."""
    return next(w["stamp"] for w in whats_new.admin_view()["weeks"] if w["week"] == week)


def _runs():
    conn = get_connection()
    try:
        return sorted(tuple(r) for r in conn.execute("SELECT day, kind FROM support_digest_runs").fetchall())
    except Exception:       # the table is made at the first claim
        return []
    finally:
        conn.close()


# ── Business hours ───────────────────────────────────────────────────────────

def test_business_hours_skip_the_weekend():
    friday_3pm, monday_10am = utc(2026, 12, 18, 20, 0), utc(2026, 12, 21, 15, 0)
    assert support_digest.business_hours_waited(friday_3pm, monday_10am) == 19.0      # 9 on Friday + 10 on Monday
    assert support_digest.business_hours_waited(utc(2026, 12, 19, 12, 0), utc(2026, 12, 20, 12, 0)) == 0.0   # Sat to Sun
    assert support_digest.business_hours_waited(utc(2026, 12, 22, 14, 0), utc(2026, 12, 22, 16, 30)) == 2.5
    assert support_digest.business_hours_waited(monday_10am, friday_3pm) == 0.0       # never negative


def test_one_business_day_is_24_business_hours_and_new_york_decides_the_weekend():
    # Friday noon to Monday noon is one business day, not three days.
    assert support_digest.business_hours_waited(utc(2026, 12, 18, 17, 0), utc(2026, 12, 21, 17, 0)) == 24.0
    # 02:00 UTC on a Saturday is still Friday evening in New York: that hour counts.
    assert support_digest.business_hours_waited(utc(2026, 12, 19, 2, 0), utc(2026, 12, 19, 3, 0)) == 1.0
    # A stamp with no zone is UTC, the way auth.db writes them.
    assert support_digest.business_hours_waited(datetime(2026, 12, 22, 14, 0), utc(2026, 12, 22, 15, 0)) == 1.0


# ── What is waiting on us ────────────────────────────────────────────────────

def test_what_is_waiting_is_the_members_last_word_and_unanswered_feedback(db):
    pat, nameless, admin = _user("Pat Member"), _user(None), _user("Owner Person", role="admin")
    froze = _ticket(pat, "Chart froze", utc(2026, 12, 18, 20, 0))                              # Friday 15:00 ET
    billing = _ticket(nameless, "Billing question", utc(2026, 12, 22, 13, 0))                  # today 08:00 ET
    _ticket(pat, "Answered", utc(2026, 12, 21, 14, 0), ("admin", utc(2026, 12, 21, 15, 0)))    # our word is last
    again = _ticket(pat, "Wrote again", utc(2026, 12, 17, 14, 0), ("admin", utc(2026, 12, 17, 15, 0)),
                    ("user", utc(2026, 12, 21, 20, 0)))                                        # waits since Monday 15:00 ET
    noted = _ticket(pat, "Only a note", utc(2026, 12, 21, 21, 0), ("note", utc(2026, 12, 21, 22, 0)))
    closed = _ticket(pat, "Closed", utc(2026, 12, 15, 14, 0))
    update_ticket_status(closed, "resolved")
    bug = _feedback(pat, "bug", "/charts?sym=NVDA", utc(2026, 12, 18, 14, 0))                  # Friday 09:00 ET: the oldest stamp here
    answered = _feedback(pat, "idea", "/screener", utc(2026, 12, 21, 14, 0))
    mark_feedback_replied(answered, again)
    aside = _feedback(pat, "praise", "/charts", utc(2026, 12, 21, 15, 0))
    assert mark_feedback_read(aside) is True                                                   # "No reply needed"
    _feedback(pat, "idea", "/breadth", TUESDAY_10_ET - timedelta(days=31))                     # past the 30 days

    items = support_digest.waiting_items(TUESDAY_10_ET)

    # Who is waiting comes first (the longest wait on top), then the new feedback, whatever its age.
    assert [i["id"] for i in items] == [froze, again, noted, billing, bug]
    by_id = {i["id"]: i for i in items}
    assert by_id[froze] == {
        "id": froze, "kind": "conversation", "no": 1001, "name": "Pat", "subject": "Chart froze",
        "waiting_since": "2026-12-18T20:00:00Z", "business_hours_waited": 43.0, "overdue": True,
        "url": f"/admin?section=support&t={froze}",
    }
    # Release 2: each conversation carries the number its member was given (in the order they were opened).
    assert [by_id[t]["no"] for t in (froze, billing, again, noted)] == [1001, 1002, 1004, 1005]
    assert by_id[again]["waiting_since"] == "2026-12-21T20:00:00Z"                             # since they wrote again
    assert (by_id[again]["business_hours_waited"], by_id[again]["overdue"]) == (19.0, False)
    assert by_id[noted]["waiting_since"] == "2026-12-21T21:00:00Z"                             # a note is not an answer
    assert (by_id[billing]["name"], by_id[billing]["overdue"]) == ("A member", False)
    assert by_id[bug] == {
        "id": bug, "kind": "feedback", "no": None, "name": "Pat", "subject": "Bug on /charts",   # feedback has no number
        "waiting_since": "2026-12-18T14:00:00Z", "business_hours_waited": 49.0, "overdue": False,   # never overdue
        "url": "/admin?section=support",
    }
    told = json.dumps(items)
    assert "@" not in told and "the member's own words" not in told and admin["email"] not in told


def test_the_digest_keeps_the_ten_longest_waits_and_counts_the_rest(db):
    pat = _user("Pat Member")
    ids = [_ticket(pat, f"Question {n}", utc(2026, 12, 21, 14, n)) for n in range(12)]

    d = support_digest.build_digest(TUESDAY_10_ET)

    assert set(d) == {"day", "waiting", "feedback", "overdue", "oldest_waiting_since", "items", "more", "handoff",
                      "discord", "whats_new"}
    assert (d["day"], d["waiting"], d["feedback"], d["overdue"], d["more"]) == ("2026-12-22", 12, 0, 12, 2)
    assert [i["id"] for i in d["items"]] == ids[:10]
    assert d["oldest_waiting_since"] == "2026-12-21T14:00:00Z"
    assert support_digest.build_digest(TUESDAY_10_ET - timedelta(days=30))["oldest_waiting_since"] is not None


def test_nothing_waiting_is_an_answer_too(db):
    assert support_digest.build_digest(TUESDAY_10_ET) == {
        "day": "2026-12-22", "waiting": 0, "feedback": 0, "overdue": 0, "oldest_waiting_since": None, "items": [],
        "more": 0,
        # Release 5: where the hand-offs to the developers stand. Nothing sent is an answer too.
        "handoff": {"queued": 0, "picked": 0, "merged": 0, "live_untold": [], "stuck": []},
        # Release 6: the Discord reports nobody has marked, and the week of "What's new" still in draft.
        "discord": {"new": 0, "oldest": None}, "whats_new": None}


def test_the_oldest_wait_is_never_cut_by_a_list_limit(db):
    # The admin list keeps the newest 200; the digest must not, or the conversation that has waited longest is
    # the first one it stops mentioning.
    pat = _user("Pat Member")
    oldest = _ticket(pat, "The forgotten one", utc(2026, 12, 1, 14, 0))
    conn = get_connection()
    try:
        for n in range(201):                                        # one transaction: 201 newer waits
            conn.execute("INSERT INTO support_tickets (id, user_id, subject, category, created_at, updated_at)"
                         " VALUES (?, ?, ?, 'question', '2026-12-21 14:00:00', '2026-12-21 14:00:00')",
                         (f"newer-{n}", pat["id"], f"Newer {n}"))
            conn.execute("INSERT INTO ticket_messages (id, ticket_id, sender_id, sender_role, message, created_at)"
                         " VALUES (?, ?, ?, 'user', 'x', '2026-12-21 14:00:00')", (f"newer-msg-{n}", f"newer-{n}", pat["id"]))
        conn.commit()
    finally:
        conn.close()

    d = support_digest.build_digest(TUESDAY_10_ET)

    assert (d["waiting"], d["more"]) == (202, 192)
    assert d["items"][0]["id"] == oldest and d["oldest_waiting_since"] == "2026-12-01T14:00:00Z"


# ── The morning digest ──────────────────────────────────────────────────────

def test_the_morning_digest_goes_out_once_a_day(out):
    embeds, pushes = out
    pat, owner, second = _user("Pat Member"), _user("Owner Person", role="admin"), _user(None, role="admin")
    froze = _ticket(pat, "Chart froze", utc(2026, 12, 18, 20, 0))
    _ticket(pat, "Second thing", utc(2026, 12, 22, 14, 0))

    first = support_digest.run_morning_digest(TUESDAY_10_ET)

    assert first == {"ok": True, "sent": True, "discord": True, "pushed": 2}
    assert len(embeds) == 1                                                       # ONE embed, not one per item
    assert embeds[0]["title"] == "Support: 2 waiting on us"
    lines = embeds[0]["description"].split("\n")
    assert lines[0] == f"R-1001 Pat: Chart froze (1d) [Open]({BASE}/admin?section=support&t={froze})"   # its number leads
    assert lines[1].startswith("R-1002 Pat: Second thing (1h) [Open](")
    assert lines[2:] == ["1 waiting more than a business day.", f"[Open the inbox]({BASE}/admin?section=support)"]
    assert sorted(p["user_id"] for p in pushes) == sorted([owner["id"], second["id"]])    # every admin, no member
    assert {(p["title"], p["body"], p["url"]) for p in pushes} == {
        ("Support: 2 waiting on us", "R-1001 Pat, 1 day, and 1 more", "/admin?section=support")}   # no subject on a phone

    again = support_digest.run_morning_digest(TUESDAY_10_ET + timedelta(hours=1))

    assert again == {"ok": True, "sent": False, "reason": "already-sent"}
    assert len(embeds) == 1 and len(pushes) == 2                                  # the second call sent nothing
    assert support_digest.run_morning_digest(TUESDAY_10_ET + timedelta(days=1))["sent"] is True   # a new ET day
    assert len(embeds) == 2


def test_a_quiet_day_still_posts(out):
    embeds, pushes = out
    owner = _user("Owner Person", role="admin")

    result = support_digest.run_morning_digest(TUESDAY_10_ET)

    assert result == {"ok": True, "sent": True, "discord": True, "pushed": 1}
    assert [e["title"] for e in embeds] == ["Support: nothing waiting"]
    assert [(p["user_id"], p["title"], p["url"]) for p in pushes] == [
        (owner["id"], "Support: nothing waiting", "/admin?section=support")]


def test_neither_job_runs_on_a_weekend(out):
    embeds, pushes = out
    _user("Owner Person", role="admin")
    _ticket(_user("Pat Member"), "Chart froze", utc(2026, 12, 14, 14, 0))             # long overdue

    assert support_digest.run_morning_digest(SATURDAY_10_ET) == {"ok": True, "sent": False, "reason": "weekend"}
    assert support_digest.run_overdue_alarm(SATURDAY_10_ET) == {"ok": True, "sent": False, "reason": "weekend"}
    assert embeds == [] and pushes == [] and _runs() == []


def test_the_push_opens_the_one_conversation_that_waits(out):
    _, pushes = out
    pat = _user("Pat Member")
    _user("Owner Person", role="admin")
    only = _ticket(pat, "Chart froze", utc(2026, 12, 22, 14, 0))
    _feedback(pat, "idea", "/screener", utc(2026, 12, 22, 14, 30))                    # feedback is not a conversation

    support_digest.run_morning_digest(TUESDAY_10_ET)
    assert pushes[-1]["url"] == f"/admin?section=support&t={only}"

    _ticket(pat, "A second one", utc(2026, 12, 23, 14, 0))
    support_digest.run_morning_digest(TUESDAY_10_ET + timedelta(days=1))
    assert pushes[-1]["url"] == "/admin?section=support"                              # two wait: the inbox


def test_new_feedback_is_counted_beside_who_is_waiting_and_never_as_waiting(out):
    # Nobody is waiting on a thank-you note. Feedback is something to read: its own count, listed after the
    # conversations, never overdue, and gone from the digest once it is answered or put aside.
    embeds, pushes = out
    pat = _user("Pat Member")
    _user("Owner Person", role="admin")
    praise = _feedback(pat, "praise", "/charts", utc(2026, 12, 14, 14, 0))            # last Monday: six business days
    bug = _feedback(pat, "bug", "/screener?x=1", utc(2026, 12, 22, 14, 0))

    d = support_digest.build_digest(TUESDAY_10_ET)
    assert (d["waiting"], d["feedback"], d["overdue"], d["oldest_waiting_since"]) == (0, 2, 0, None)
    assert support_digest.run_overdue_alarm(TUESDAY_10_ET) == {"ok": True, "sent": False, "reason": "nothing-overdue"}
    assert embeds == [] and pushes == []                                              # week-old feedback is no alarm

    support_digest.send_digest_now(TUESDAY_10_ET)
    assert embeds[-1]["title"] == "Support: 2 new feedback"
    assert embeds[-1]["description"].split("\n") == [
        f"Pat, feedback: Praise on /charts (6d) [Open]({BASE}/admin?section=support)",
        f"Pat, feedback: Bug on /screener (1h) [Open]({BASE}/admin?section=support)",
        f"[Open the inbox]({BASE}/admin?section=support)"]
    assert (pushes[-1]["title"], pushes[-1]["body"], pushes[-1]["url"]) == (
        "Support: 2 new feedback", "Pat, feedback: Praise on /charts, 6 days, and 1 more", "/admin?section=support")

    froze = _ticket(pat, "Chart froze", utc(2026, 12, 22, 14, 0))
    support_digest.send_digest_now(TUESDAY_10_ET)
    assert embeds[-1]["title"] == "Support: 1 waiting on us, 2 new feedback"
    lines = embeds[-1]["description"].split("\n")
    assert lines[0] == f"R-1001 Pat: Chart froze (1h) [Open]({BASE}/admin?section=support&t={froze})"    # who waits leads
    assert "waiting more than a business day" not in embeds[-1]["description"]        # the old praise is not late
    assert (pushes[-1]["body"], pushes[-1]["url"]) == (
        "R-1001 Pat, 1 hour. 2 new feedback", f"/admin?section=support&t={froze}")

    assert mark_feedback_read(praise) is True                                         # "No reply needed"
    mark_feedback_replied(bug, froze)                                                 # answered
    update_ticket_status(froze, "resolved")
    support_digest.send_digest_now(TUESDAY_10_ET)
    assert (embeds[-1]["title"], embeds[-1]["description"]) == ("Support: nothing waiting", support_digest.NOTHING_WAITING)


def test_putting_feedback_aside_only_changes_new_feedback(db):
    pat = _user("Pat Member")
    answered = _feedback(pat, "idea", "/screener", utc(2026, 12, 21, 14, 0))
    mark_feedback_replied(answered, "a-ticket")

    assert mark_feedback_read(answered) is True                                       # it exists...
    conn = get_connection()
    try:
        assert conn.execute("SELECT status, ticket_id FROM feedback WHERE id = ?", (answered,)).fetchone()[:] == (
            "replied", "a-ticket")                                                    # ...and stays answered
    finally:
        conn.close()
    assert mark_feedback_read("no-such-feedback") is False


# ── The overdue alarm ───────────────────────────────────────────────────────

def test_the_alarm_only_goes_out_when_something_is_overdue(out):
    embeds, pushes = out
    pat = _user("Pat Member")
    _user("Owner Person", role="admin")
    fresh = _ticket(pat, "Asked this morning", utc(2026, 12, 22, 14, 0))

    assert support_digest.run_overdue_alarm(TUESDAY_10_ET) == {"ok": True, "sent": False, "reason": "nothing-overdue"}
    assert embeds == [] and pushes == [] and _runs() == []                            # and the day is not used up

    late = _ticket(pat, "Chart froze", utc(2026, 12, 18, 20, 0))
    result = support_digest.run_overdue_alarm(TUESDAY_10_ET)

    assert result == {"ok": True, "sent": True, "discord": True, "pushed": 1}
    assert [e["title"] for e in embeds] == ["Support: 1 waiting more than a business day"]
    assert f"t={late})" in embeds[0]["description"] and fresh not in embeds[0]["description"]   # only what is late
    assert (pushes[0]["title"], pushes[0]["url"]) == (
        "Support: 1 waiting more than a business day", f"/admin?section=support&t={late}")
    assert support_digest.run_overdue_alarm(TUESDAY_10_ET)["reason"] == "already-sent"
    assert len(embeds) == 1 and len(pushes) == 1


def test_the_digest_and_the_alarm_each_have_their_own_day(out):
    embeds, _ = out
    _user("Owner Person", role="admin")
    _ticket(_user("Pat Member"), "Chart froze", utc(2026, 12, 18, 20, 0))

    assert support_digest.run_morning_digest(TUESDAY_10_ET)["sent"] is True
    assert support_digest.run_overdue_alarm(TUESDAY_10_ET)["sent"] is True            # the morning's claim is not its claim
    assert [e["title"] for e in embeds] == ["Support: 1 waiting on us", "Support: 1 waiting more than a business day"]
    assert _runs() == [("2026-12-22", "alarm"), ("2026-12-22", "digest")]


# ── The switch, and the button that ignores it ──────────────────────────────

def test_off_silences_both_jobs_and_uses_up_neither_day(out, monkeypatch):
    embeds, pushes = out
    _user("Owner Person", role="admin")
    _ticket(_user("Pat Member"), "Chart froze", utc(2026, 12, 18, 20, 0))

    monkeypatch.setenv("SUPPORT_DIGEST_POST", " OFF ")
    assert support_digest.run_morning_digest(TUESDAY_10_ET) == {"ok": True, "sent": False, "reason": "post-off"}
    assert support_digest.run_overdue_alarm(TUESDAY_10_ET) == {"ok": True, "sent": False, "reason": "post-off"}
    assert embeds == [] and pushes == [] and _runs() == []

    monkeypatch.setenv("SUPPORT_DIGEST_POST", "0")                                    # only the word off is off
    assert support_digest.run_morning_digest(TUESDAY_10_ET)["sent"] is True
    assert support_digest.run_overdue_alarm(TUESDAY_10_ET)["sent"] is True
    assert len(embeds) == 2


def test_send_now_is_a_person_asking(out, monkeypatch):
    embeds, pushes = out
    _user("Owner Person", role="admin")
    _ticket(_user("Pat Member"), "Chart froze", utc(2026, 12, 18, 20, 0))
    monkeypatch.setenv("SUPPORT_DIGEST_POST", "off")
    support_digest._claim("2026-12-19", support_digest.KIND_DIGEST, SATURDAY_10_ET)   # "already sent today"

    result = support_digest.send_digest_now(SATURDAY_10_ET)                           # a Saturday, switched off, claimed

    assert result == {"ok": True, "discord": True, "pushed": 1}
    assert [e["title"] for e in embeds] == ["Support: 1 waiting on us"] and len(pushes) == 1


def test_the_result_says_only_where_it_really_went(out, monkeypatch):
    from api.services import discord_notify, push_fanout
    _user("Owner Person", role="admin")
    monkeypatch.setattr(discord_notify, "DISCORD_ADMIN_WEBHOOK", "")                  # no webhook set
    monkeypatch.setattr(push_fanout, "dispatch", lambda *a, **k: False)               # no device takes pushes

    assert support_digest.send_digest_now(TUESDAY_10_ET) == {"ok": True, "discord": False, "pushed": 0}


def test_one_channel_failing_does_not_cost_the_other(out, monkeypatch):
    from api.services import discord_notify, push_fanout
    embeds, pushes = out
    _user("Owner Person", role="admin")

    def broken(*a, **k):
        raise RuntimeError("down")

    monkeypatch.setattr(discord_notify, "_send_webhook", broken)
    assert support_digest.send_digest_now(TUESDAY_10_ET) == {"ok": True, "discord": False, "pushed": 1}
    assert len(pushes) == 1

    monkeypatch.setattr(discord_notify, "_send_webhook", lambda embed: embeds.append(embed))
    monkeypatch.setattr(push_fanout, "dispatch", broken)
    assert support_digest.send_digest_now(TUESDAY_10_ET) == {"ok": True, "discord": True, "pushed": 0}
    assert len(embeds) == 1


def test_a_job_never_raises_into_the_clock(out, monkeypatch):
    def broken(now=None):
        raise RuntimeError("database is locked")

    monkeypatch.setattr(support_digest, "waiting_items", broken)
    assert support_digest.run_morning_digest(TUESDAY_10_ET) == {"ok": False, "sent": False}
    assert support_digest.run_overdue_alarm(TUESDAY_10_ET) == {"ok": False, "sent": False}
    assert _runs() == []                                                              # a failed build keeps the day


# ── The clock ───────────────────────────────────────────────────────────────

def test_the_windows_open_at_eight_and_at_half_past_four_new_york_on_weekdays():
    def at(hour, minute, day=22):                                     # December: New York is UTC-5
        return utc(2026, 12, day, hour, minute)

    assert support_digest.due(at(12, 59)) == []                       # 07:59
    assert support_digest.due(at(13, 0)) == ["digest"]                # 08:00
    assert support_digest.due(at(14, 59)) == ["digest"]               # 09:59: a late start still sends
    assert support_digest.due(at(15, 0)) == []                        # 10:00: the morning is over
    assert support_digest.due(at(21, 29)) == []                       # 16:29
    assert support_digest.due(at(21, 30)) == ["alarm"]                # 16:30
    assert support_digest.due(at(22, 59)) == ["alarm"]
    assert support_digest.due(at(23, 0)) == []                        # 18:00
    assert support_digest.due(at(13, 0, day=19)) == []                # a Saturday
    assert support_digest.due(utc(2026, 7, 7, 12, 0)) == ["digest"]   # a Tuesday in July: 08:00 there is 12:00 UTC


def test_a_tick_asks_each_job_once_a_day_and_asks_again_after_a_failure(out, monkeypatch):
    embeds, _ = out
    _user("Owner Person", role="admin")
    done = {}
    eight = utc(2026, 12, 22, 13, 0)

    assert support_digest.tick(eight - timedelta(minutes=5), done) == {} and embeds == []        # 07:55
    assert support_digest.tick(eight, done)["digest"]["sent"] is True and len(embeds) == 1       # 08:00: the real job

    asked = []
    monkeypatch.setattr(support_digest, "run_morning_digest", lambda now=None: asked.append(now) or {"ok": True, "sent": False})
    assert support_digest.tick(eight + timedelta(minutes=5), done) == {} and asked == []         # it answered today

    # The next morning it is asked again. A run that failed is not remembered: the next tick tries it again.
    monkeypatch.setattr(support_digest, "run_morning_digest", lambda now=None: asked.append(now) or {"ok": False, "sent": False})
    tomorrow = eight + timedelta(days=1)
    support_digest.tick(tomorrow, done)
    support_digest.tick(tomorrow + timedelta(minutes=5), done)
    assert asked == [tomorrow, tomorrow + timedelta(minutes=5)]

    looked = []
    monkeypatch.setattr(support_digest, "run_overdue_alarm",
                        lambda now=None: looked.append(now) or {"ok": True, "sent": False, "reason": "nothing-overdue"})
    half_past_four = utc(2026, 12, 23, 21, 30)
    assert list(support_digest.tick(half_past_four, done)) == ["alarm"]                          # the alarm's turn only
    support_digest.tick(half_past_four + timedelta(minutes=5), done)
    assert looked == [half_past_four]                                 # "nothing overdue" at 16:30 is the day's answer


def test_sweep_runs_once_a_day_in_its_window_weekends_too_and_ignores_the_post_switch(out, monkeypatch):
    embeds, pushes = out
    swept = []
    monkeypatch.setattr(support_attachments, "sweep_expired",
                        lambda now=None, **kw: swept.append(now) or {"ok": True, "deleted": 2, "failed": 0})

    def at(hour, minute, day=22):                                     # December: New York is UTC-5
        return utc(2026, 12, day, hour, minute)

    assert support_digest.sweep_due(at(7, 59)) is False               # 02:59
    assert support_digest.sweep_due(at(8, 0)) is True                 # 03:00
    assert support_digest.sweep_due(at(9, 59)) is True                # 04:59: a late start still sweeps
    assert support_digest.sweep_due(at(10, 0)) is False               # 05:00
    assert support_digest.sweep_due(at(8, 0, day=19)) is True         # a Saturday
    assert support_digest.sweep_due(at(8, 0, day=20)) is True         # a Sunday
    assert support_digest.sweep_due(utc(2026, 7, 7, 7, 0)) is True    # a Tuesday in July: 03:00 there is 07:00 UTC
    assert support_digest.sweep_due(utc(2026, 7, 7, 8, 0)) is True and support_digest.sweep_due(utc(2026, 7, 7, 9, 0)) is False

    # The switch that silences the two posts does not stop a deletion.
    monkeypatch.setenv("SUPPORT_DIGEST_POST", "off")
    done = {}
    saturday = at(8, 0, day=19)
    five = timedelta(minutes=5)
    assert support_digest.tick(saturday - five, done) == {} and swept == []
    assert support_digest.tick(saturday, done) == {"sweep": {"ok": True, "deleted": 2, "failed": 0, "swept": True}}
    assert swept == [saturday] and ("2026-12-19", "sweep") in _runs()
    assert support_digest.tick(saturday + five, done) == {} and swept == [saturday]         # it answered today
    # Another process the same night (its own memory): the day is already claimed in auth.db.
    assert support_digest.tick(saturday + 2 * five, {}) == {"sweep": {"ok": True, "swept": False, "reason": "already-swept"}}
    assert swept == [saturday]
    # The next night, a Sunday, it runs again.
    sunday = at(8, 0, day=20)
    assert list(support_digest.tick(sunday, done)) == ["sweep"] and swept == [saturday, sunday]
    assert embeds == [] and pushes == []                              # it posts nothing, anywhere

    # A night that fails never raises into the clock. Its day stays claimed: the next night tries again.
    def broken(now=None, **kw):
        raise RuntimeError("volume read-only")
    monkeypatch.setattr(support_attachments, "sweep_expired", broken)
    monday = at(8, 0, day=21)
    assert support_digest.tick(monday, done) == {"sweep": {"ok": False, "swept": False}}
    assert support_digest.tick(monday + five, done) == {"sweep": {"ok": True, "swept": False, "reason": "already-swept"}}
    assert support_digest.tick(monday + 2 * five, done) == {}


def test_due_is_unchanged_by_the_sweep(out, monkeypatch):
    from datetime import time
    assert support_digest.WINDOWS == (("digest", time(8, 0), time(10, 0)), ("alarm", time(16, 30), time(18, 0)))
    assert support_digest.SWEEP_WINDOW == (time(3, 0), time(5, 0))
    assert support_digest.due(utc(2026, 12, 22, 8, 0)) == []          # 03:00 on a Tuesday: the sweep's hour is no post's
    assert support_digest.due(utc(2026, 12, 19, 8, 0)) == []          # 03:00 on a Saturday
    assert support_digest.due(utc(2026, 12, 19, 13, 0)) == []         # 08:00 on a Saturday: the weekday rule holds
    assert support_digest.due(utc(2026, 12, 22, 13, 0)) == ["digest"]
    assert support_digest.due(utc(2026, 12, 22, 21, 30)) == ["alarm"]

    # At the posts' hours the sweep is not asked, and at the sweep's hour no post is.
    swept, asked = [], []
    monkeypatch.setattr(support_attachments, "sweep_expired", lambda now=None, **kw: swept.append(now) or {"ok": True, "deleted": 0, "failed": 0})
    monkeypatch.setattr(support_digest, "run_morning_digest", lambda now=None: asked.append("digest") or {"ok": True, "sent": False})
    monkeypatch.setattr(support_digest, "run_overdue_alarm", lambda now=None: asked.append("alarm") or {"ok": True, "sent": False})
    assert list(support_digest.tick(utc(2026, 12, 22, 13, 0), {})) == ["digest"]
    assert list(support_digest.tick(utc(2026, 12, 22, 21, 30), {})) == ["alarm"]
    assert swept == [] and asked == ["digest", "alarm"]
    assert list(support_digest.tick(utc(2026, 12, 22, 8, 0), {})) == ["sweep"]
    assert len(swept) == 1 and asked == ["digest", "alarm"]


def test_the_clock_starts_once_in_a_process_and_outlives_a_bad_look(monkeypatch):
    looks, naps = [], []

    def bad_then_fine(now=None, done=None):
        looks.append(done)
        if len(looks) == 1:
            raise RuntimeError("database is locked")
        return {}

    monkeypatch.setattr(support_digest, "tick", bad_then_fine)
    support_digest._loop(sleep=naps.append, passes=3)
    assert len(looks) == 3 and looks[0] is looks[1] is looks[2] and looks[0] == {}    # one memory for the loop's life
    assert len(naps) == 3 and all(0 < nap <= support_digest.TICK_S + 1 for nap in naps)

    started = []

    class Thread:
        def __init__(self, target=None, daemon=None, name=None):
            started.append((target, daemon, name))

        def start(self):
            pass

    monkeypatch.setattr(support_digest.threading, "Thread", Thread)
    monkeypatch.setattr(support_digest, "_started", False)
    assert support_digest.start_in_jobs() is True and support_digest.start_loop() is False
    assert started == [(support_digest._loop, True, "support-digest")]


def test_the_clock_is_a_jobs_process_task_and_the_leader_only_stands_in():
    # A new scheduled job does not go beside member requests (tests/test_web_jobs_census.py): the clock is a
    # jobs-process task, and web's leader runs the same loop only when no jobs process has it.
    from api.services import jobs_split
    assert jobs_split.starter(support_digest.JOB_NAME) is support_digest.start_in_jobs
    assert support_digest.JOB_NAME in jobs_split.MOVED_BY_DEFAULT
    main = (pathlib.Path(support_digest.__file__).parents[1] / "main.py").read_text(encoding="utf-8")
    assert "if _js_sd.leader_runs(_support_digest.JOB_NAME):" in main
    assert "_js.on_handback(_js_sdg.JOB_NAME, _js_sdg.start_loop)" in main
    assert "run_morning_digest" not in main and "run_overdue_alarm" not in main      # never an add_job on the leader


# ── No email, anywhere ──────────────────────────────────────────────────────

def test_no_embed_or_push_carries_an_email_whatever_the_member_typed(out):
    embeds, pushes = out
    typed_an_address = _user("pat.member@example.com")                # a display name that is itself an address
    _user("Owner Person", role="admin")
    tid = _ticket(typed_an_address, "Write to me at pat.member@example.com please", utc(2026, 12, 18, 20, 0))
    _feedback(typed_an_address, "bug", "/charts?email=pat.member@example.com", utc(2026, 12, 18, 21, 0))

    built = [
        support_notices.new_ticket_embed("pat.member@example.com", "Mail pat.member@example.com", "bug", tid, BASE),
        support_notices.reply_embed("pat.member@example.com", "Mail pat.member@example.com", "bug", tid, BASE),
        support_notices.reply_embed("Pat Member", "Re: @pat", None, tid, BASE, reopened=True),
        support_notices.bad_rating_embed(1042, tid, BASE),
        support_notices.feedback_embed("pat.member@example.com", "bug", "/charts?email=pat.member@example.com", BASE),
        support_notices.new_ticket_embed("pat.member@example.com", "Mail pat.member@example.com", "bug", tid, BASE,
                                         public_no=1042, kind="problem"),
        support_notices.reply_embed("pat.member@example.com", "Mail pat.member@example.com", "bug", tid, BASE,
                                    public_no=1042, kind="problem"),
    ]
    support_digest.run_morning_digest(TUESDAY_10_ET)
    support_digest.run_overdue_alarm(TUESDAY_10_ET)

    assert len(embeds) == 2 and len(pushes) == 2
    for payload in built + embeds + pushes:
        assert "@" not in json.dumps(payload), payload
    assert embeds[0]["description"].startswith("R-1001 A member: Write to me at (email) please (1d) [Open](")
    # ...and what a notice is FOR is still there: who (a first name), what about, and the way in.
    assert built[3]["description"] == "R-1042 · rated not good"         # a rating's comment is never posted
    assert built[0]["description"] == "**A member** submitted: Mail (email)"
    # Release 2: with its number, and what kind of report it is.
    assert built[5]["description"] == "**A member** reported a problem: R-1042 · Mail (email)"
    assert built[6]["description"] == "**A member** replied to: R-1042 · Mail (email)"
    assert built[0]["fields"] == [
        {"name": "Category", "value": "bug", "inline": True},
        {"name": "Open", "value": f"{BASE}/admin?section=support&t={tid}", "inline": False}]
    assert {f["name"]: f["value"] for f in built[4]["fields"]} == {
        "Kind": "Bug", "Page": "/charts", "Open": f"{BASE}/admin?section=support"}


def test_a_first_name_is_the_first_word_or_a_member():
    assert support_notices.first_name("Pat Member") == "Pat"
    assert support_notices.first_name("  Pat  ") == "Pat"
    for no_name in (None, "", "   ", "pat.member@example.com", "pat@example.com Member"):
        assert support_notices.first_name(no_name) == "A member"


def test_what_a_member_typed_never_becomes_a_link_in_discord(out):
    # Every notice carries a real link into the admin console. A name or subject typed as a link must not draw a
    # second one beside it for the owner to click.
    embeds, pushes = out
    lure = "[Open](https://elsewhere.example/admin)"
    member = _user(lure + " Member")
    _user("Owner Person", role="admin")
    tid = _ticket(member, lure + " here", utc(2026, 12, 22, 14, 0))
    support_digest.run_morning_digest(TUESDAY_10_ET)
    built = embeds + [
        support_notices.new_ticket_embed(lure, lure, lure, tid, BASE),
        support_notices.reply_embed(lure, lure, lure, tid, BASE),
        support_notices.feedback_embed(lure, "bug", "/" + lure, BASE),
    ]
    assert len(built) == 4
    for embed in built:
        text = "\n".join([embed["description"]] + [f["value"] for f in embed.get("fields", [])])
        links = re.findall(r"(?<!\\)\[[^\]]*\]\(([^)\s]+)\)", text)                # an unescaped [label](url)
        assert all(u.startswith(BASE + "/admin?section=support") for u in links), text
        # ...and no bare web address either: Discord makes a link of one by itself.
        assert all(u.startswith(BASE) for u in re.findall(r"[A-Za-z]+://\S+", text)), text
        assert "elsewhere.example" in text                                         # shown as typed, just not as a link
    assert embeds[0]["description"].count("[Open](") == 1                          # the one real way in
    # A "not good" rating posts no word a member typed at all: its number, the rating and the way in.
    assert support_notices.bad_rating_embed(1042, tid, BASE) == {
        "title": "Support rated: not good", "description": "R-1042 · rated not good",
        "fields": [{"name": "Open", "value": f"{BASE}/admin?section=support&t={tid}", "inline": False}],
        "color": support_notices.RED}
    assert support_notices.bad_rating_embed(None, tid, BASE)["description"] == "A conversation · rated not good"
    assert pushes[0]["body"] == f"R-1001 {lure}, 1 hour"                           # a phone shows text raw: no backslashes


def test_the_phone_is_told_the_number_the_name_and_the_wait_and_none_of_the_members_words(out):
    # A push travels through Apple and Google and lands on a lock screen. A report's subject is the member's own
    # first words, so the push carries none of it. The team's own Discord room keeps the first line.
    embeds, pushes = out
    pat = _user("Pat Member")
    _user("Owner Person", role="admin")
    _ticket(pat, "My broker password stopped working", utc(2026, 12, 18, 20, 0))       # Friday 15:00 ET: 43 business hours
    _ticket(pat, "It happened on the screener too", utc(2026, 12, 22, 10, 0))          # today 05:00 ET: 5 hours
    _ticket(_user("Sam Other"), "And one more thing", utc(2026, 12, 22, 14, 30))       # half an hour ago

    support_digest.run_morning_digest(TUESDAY_10_ET)

    assert [p["body"] for p in pushes] == ["R-1001 Pat, 1 day, and 2 more"]
    assert embeds[0]["description"].split("\n")[0].startswith("R-1001 Pat: My broker password stopped working (1d) [Open](")
    # Every line a push can be made of, and the wait said in full.
    said = [support_digest._pushed(i) for i in support_digest.waiting_items(TUESDAY_10_ET)]
    assert said == ["R-1001 Pat, 1 day", "R-1002 Pat, 5 hours", "R-1003 Sam, under 1 hour"]
    assert [support_digest._wait_words(h) for h in (0.5, 1, 5, 23.9, 24, 47, 48, 240)] == [
        "under 1 hour", "1 hour", "5 hours", "23 hours", "1 day", "1 day", "2 days", "10 days"]
    unnumbered = support_digest._item("t9", support_digest.CONVERSATION, "Pat Member", "Typed words", None, TUESDAY_10_ET)
    assert support_digest._pushed(unnumbered) == "Pat, under 1 hour"                  # a row no migration numbered


def test_masking_an_address_does_not_slow_down_with_what_a_member_pastes():
    # An unbounded address pattern over 80,000 characters with no space in them held the web process for ten
    # seconds, and a rating comment had no limit: one request from any member.
    import time
    pasted = "x" * 40_000
    started = time.perf_counter()
    assert support_notices.plain(pasted, 300) == "x" * 300
    support_notices.bad_rating_embed(1042, "t1", BASE)                  # (it no longer carries the comment at all)
    support_notices.feedback_embed("Pat Member", "bug", "/" + pasted, BASE)
    support_notices.new_ticket_embed(pasted, pasted, pasted, "t1", BASE)
    assert time.perf_counter() - started < 0.5
    # ...and an address is still masked, however long its first half is.
    assert support_notices.plain("write to pat.member@example.com today") == "write to (email) today"
    assert "@" not in support_notices.plain("write to " + "a" * 90 + "@example.com today")


def test_every_feedback_kind_has_a_label():
    from api.services.auth_service import FEEDBACK_KINDS
    assert set(support_notices.FEEDBACK_KIND_LABEL) == set(FEEDBACK_KINDS)


# ── The honest number ───────────────────────────────────────────────────────

def test_on_time_counts_a_conversation_nobody_answered_as_a_miss(db):
    pat, admin = _user("Pat Member"), _user("Owner Person", role="admin")
    _ticket(pat, "Answered in two hours", utc(2026, 12, 21, 14, 0), ("admin", utc(2026, 12, 21, 16, 0)))      # in time
    _ticket(pat, "Nobody answered", utc(2026, 12, 17, 15, 0))                                                # a MISS
    _ticket(pat, "Asked an hour ago", utc(2026, 12, 22, 14, 0))                                              # left out
    _ticket(pat, "Friday 3pm, Monday 10am", utc(2026, 12, 18, 20, 0), ("admin", utc(2026, 12, 21, 15, 0)))   # in time
    _ticket(pat, "Answered two days on", utc(2026, 12, 14, 15, 0), ("admin", utc(2026, 12, 16, 15, 0)))      # late
    _ticket(admin, "The owner testing", utc(2026, 12, 10, 15, 0))                                            # not a member
    _ticket(pat, "Last summer", TUESDAY_10_ET - timedelta(days=100))                                         # past 90 days
    withdrawn = _ticket(pat, "Never mind", utc(2026, 12, 17, 16, 0))                                         # last Thursday
    update_ticket_status(withdrawn, "resolved", resolved_by="member")
    _sql("UPDATE support_tickets SET updated_at = ? WHERE id = ?", ("2026-12-17 18:00:00", withdrawn))       # closed it 2h on
    from_feedback = _ticket(pat, "Your feedback: nice", utc(2026, 12, 21, 15, 0), ("admin", utc(2026, 12, 21, 15, 0)))
    mark_feedback_replied(_feedback(pat, "praise", "/", utc(2026, 12, 20, 15, 0)), from_feedback)            # born answered

    assert answered_within_business_day(now=TUESDAY_10_ET) == {"pct": 50, "answered_in_time": 2, "total": 4}


def test_on_time_is_in_the_stats_and_null_when_nothing_counts(db):
    pat, admin = _user("Pat Member"), _user("Owner Person", role="admin")
    assert get_ticket_stats()["on_time"] is None
    t = create_ticket(pat["id"], "Just asked", "hello", "question")
    assert get_ticket_stats()["on_time"] is None                      # still inside its first business day
    add_ticket_message(t["id"], admin["id"], "On it.", sender_role="admin")
    assert get_ticket_stats()["on_time"] == {"pct": 100, "answered_in_time": 1, "total": 1}


# ── Pictures ────────────────────────────────────────────────────────────────

@pytest.fixture()
def message(db, tmp_path, monkeypatch):
    """A member's message that a picture can be attached to, with the files under tmp_path."""
    monkeypatch.setattr(support_attachments, "ATTACH_DIR", tmp_path / "attachments")
    user = _user("Pat Member")
    t = create_ticket(user["id"], "Chart froze", "see the picture", "bug")
    return user["id"], t["id"], t["message_id"], tmp_path / "attachments"


def test_a_picture_over_40_megapixels_is_refused_before_it_is_decoded(message, monkeypatch):
    from PIL import Image, ImageFile
    user_id, ticket_id, message_id, folder = message
    huge = io.BytesIO()
    Image.new("1", (8000, 5001)).save(huge, format="PNG")             # 40,008,000 pixels in a few kilobytes
    assert len(huge.getvalue()) < support_attachments.MAX_SOURCE_BYTES     # the byte cap does not see it
    decoded = []
    load = ImageFile.ImageFile.load
    monkeypatch.setattr(ImageFile.ImageFile, "load", lambda self, *a, **k: decoded.append(self.size) or load(self, *a, **k))

    with pytest.raises(ValueError) as refused:
        support_attachments.save_attachment(user_id, ticket_id, message_id, huge.getvalue())

    assert str(refused.value) == "Image must be under 40 megapixels"
    assert decoded == []                                               # refused from the header alone
    assert list(folder.glob("*.webp")) == []
    assert support_attachments.get_attachments_for_ticket(ticket_id) == []


def test_a_stored_picture_carries_no_exif_or_gps(message):
    from PIL import Image
    user_id, ticket_id, message_id, folder = message
    exif = Image.Exif()
    exif[0x010F] = "SyntheticCam"                                      # Make
    gps = exif.get_ifd(0x8825)
    gps[1], gps[2] = "N", (41.0, 30.0, 0.0)                            # a made-up latitude
    photo = io.BytesIO()
    Image.new("RGB", (64, 48), (200, 30, 30)).save(photo, format="JPEG", exif=exif)
    sent = Image.open(io.BytesIO(photo.getvalue()))
    assert sent.getexif().get_ifd(0x8825)[2] == (41.0, 30.0, 0.0)      # control: what was sent does carry it

    row = support_attachments.save_attachment(user_id, ticket_id, message_id, photo.getvalue())

    stored = (folder / row["filename"]).read_bytes()
    kept = Image.open(io.BytesIO(stored))
    assert (kept.format, kept.size) == ("WEBP", (64, 48))
    assert dict(kept.getexif()) == {} and dict(kept.getexif().get_ifd(0x8825)) == {}
    assert b"EXIF" not in stored and b"SyntheticCam" not in stored and b"XMP " not in stored and b"ICCP" not in stored


def test_a_sideways_phone_photo_is_stored_upright(message):
    # A phone keeps a portrait photo on its side and says which way is up in EXIF. The EXIF is dropped (above), so
    # the pixels are turned first.
    from PIL import Image
    user_id, ticket_id, message_id, folder = message
    sideways = Image.new("RGB", (64, 48), (200, 30, 30))                # red...
    sideways.paste((30, 30, 200), (32, 0, 64, 48))                     # ...with a blue right half
    exif = Image.Exif()
    exif[0x0112] = 6                                                   # Orientation: a quarter turn clockwise to view
    photo = io.BytesIO()
    sideways.save(photo, format="JPEG", exif=exif, quality=95)

    row = support_attachments.save_attachment(user_id, ticket_id, message_id, photo.getvalue())

    kept = Image.open(folder / row["filename"]).convert("RGB")
    assert (row["width"], row["height"]) == kept.size == (48, 64)       # turned, not left on its side
    top, bottom = kept.getpixel((24, 8)), kept.getpixel((24, 56))
    assert top[0] > top[2] and bottom[2] > bottom[0]                   # the red half is the top now


def test_only_the_four_picture_formats_are_ever_decoded(message):
    # Pillow picks a decoder from the file's own bytes, whatever type the browser claimed, and it knows dozens.
    from PIL import Image
    user_id, ticket_id, message_id, folder = message
    for fmt in ("BMP", "TIFF"):
        other = io.BytesIO()
        Image.new("RGB", (40, 30), (200, 30, 30)).save(other, format=fmt)
        assert Image.open(io.BytesIO(other.getvalue())).size == (40, 30)    # control: Pillow itself reads it
        with pytest.raises(ValueError) as refused:
            support_attachments.save_attachment(user_id, ticket_id, message_id, other.getvalue())
        assert str(refused.value) == support_attachments.UNREADABLE_SENTENCE
    with pytest.raises(ValueError) as refused:
        support_attachments.save_attachment(user_id, ticket_id, message_id, b"not a picture at all")
    assert str(refused.value) == "That image could not be read. Send a PNG, JPEG, WebP or GIF."   # a sentence, no trace
    assert list(folder.glob("*.webp")) == []
    for fmt in support_attachments.ALLOWED_FORMATS:
        allowed = io.BytesIO()
        Image.new("RGB", (40, 30), (200, 30, 30)).save(allowed, format=fmt)
        assert support_attachments.save_attachment(user_id, ticket_id, message_id, allowed.getvalue())["width"] == 40


# ── Release 5: the hand-off to the developers ───────────────────────────────

NO_HANDOFF_NEWS = {"queued": 0, "picked": 0, "merged": 0, "live_untold": [], "stuck": []}
MONDAY_10_ET = utc(2026, 12, 21, 15, 0)
TELL = " " + chr(0xB7) + " {n} fixed, tell the reporter"


def _no(ticket_id):
    conn = get_connection()
    try:
        return conn.execute("SELECT public_no FROM support_tickets WHERE id = ?", (ticket_id,)).fetchone()[0]
    finally:
        conn.close()


def _handed(user, subject, queued: datetime, answered: bool = True):
    """A report the owner sent to the developers at queued: (its id, its number). We answered it a minute after it
    came in, so it is not also waiting on us. A report from an admin account is the owner's own."""
    opened = queued - timedelta(hours=1)
    tid = _ticket(user, subject, opened, *([("admin", opened + timedelta(minutes=1))] if answered else []), category="bug")
    support_handoff.queue(tid, by="owner-1", note="See the page details", now=queued)
    return tid, _no(tid)


def _fix_live(no, live: datetime, merged: datetime = None):
    support_handoff.mark_fixed(no, 6301, "4f2a91c8d0", now=merged or live - timedelta(hours=1))
    if live:
        support_handoff.mark_live(no, None, None, "served", now=live)


def test_digest_lists_live_and_not_told(db):
    pat, owner = _user("Pat Member"), _user("Owner Person", role="admin")
    froze, froze_no = _handed(pat, "Chart froze at the open", utc(2026, 12, 17, 15, 0))
    _fix_live(froze_no, MONDAY_10_ET)                                              # live for 24 business hours
    twice, twice_no = _handed(owner, "Digest posts twice", utc(2026, 12, 21, 15, 0))  # the owner's own report
    _fix_live(twice_no, utc(2026, 12, 22, 13, 0))                                  # live for two hours
    told, told_no = _handed(pat, "Told already", utc(2026, 12, 16, 15, 0))
    _fix_live(told_no, utc(2026, 12, 17, 15, 0))
    support_handoff.note_reply(told, "fixed", True)                                # its reporter was told: done
    back, _ = _handed(pat, "Taken back", utc(2026, 12, 15, 15, 0))
    support_handoff.take_back(back)
    _handed(pat, "Just sent", utc(2026, 12, 22, 14, 0))
    _, picked_no = _handed(pat, "Picked up", utc(2026, 12, 22, 14, 0))
    support_handoff.mark_picked(picked_no, "session one", now=utc(2026, 12, 22, 14, 30))
    _, merged_no = _handed(pat, "Fix merged", utc(2026, 12, 22, 13, 0))
    _fix_live(merged_no, None, merged=utc(2026, 12, 22, 14, 30))

    rows = support_handoff.digest_rows(TUESDAY_10_ET)

    assert set(rows) == {"queued", "picked", "merged", "live_untold", "stuck"}
    assert (rows["queued"], rows["picked"], rows["merged"], rows["stuck"]) == (1, 1, 1, [])
    assert rows["live_untold"] == [                                                # the oldest first
        {"id": froze, "no": froze_no, "who": "Pat", "subject": "Chart froze at the open", "self": False,
         "since": "2026-12-21T15:00:00Z", "why": "live 1 day"},
        {"id": twice, "no": twice_no, "who": "Owner", "subject": "Digest posts twice", "self": True,
         "since": "2026-12-22T13:00:00Z", "why": "live 2 hours"}]
    d = support_digest.build_digest(TUESDAY_10_ET)
    assert d["handoff"] == rows
    assert (d["waiting"], d["feedback"], d["items"]) == (0, 0, [])                 # none of them is waiting on us
    told_to = json.dumps(rows)
    assert "@" not in told_to and "first message" not in told_to and "See the page details" not in told_to


def test_an_admins_own_report_is_never_waiting_on_us(db):
    pat, owner = _user("Pat Member"), _user("Owner Person", role="admin")
    theirs = _ticket(pat, "Chart froze", utc(2026, 12, 18, 20, 0))
    mine = _ticket(owner, "Digest posts twice", utc(2026, 12, 14, 14, 0))             # six business days, unanswered

    assert [i["id"] for i in support_digest.waiting_items(TUESDAY_10_ET)] == [theirs]
    d = support_digest.build_digest(TUESDAY_10_ET)
    assert (d["waiting"], d["overdue"], d["oldest_waiting_since"]) == (1, 1, "2026-12-18T20:00:00Z")
    assert get_ticket_stats()["waiting"] == 1
    _sql("UPDATE users SET role = 'member' WHERE id = ?", (owner["id"],))             # control: the same report, a member's
    assert [i["id"] for i in support_digest.waiting_items(TUESDAY_10_ET)] == [mine, theirs]
    assert get_ticket_stats()["waiting"] == 2


def test_stuck_rules(db):
    pat = _user("Pat Member")
    # Queued, by the clock of when it was sent. Three business days is 72 business hours.
    _, over = _handed(pat, "Queued 73 hours", utc(2026, 12, 17, 14, 0))               # Thursday 09:00 ET
    _, at = _handed(pat, "Queued 72 hours", utc(2026, 12, 17, 15, 0))                 # exactly three: not yet
    _, picked = _handed(pat, "Picked, queued 96 hours", utc(2026, 12, 16, 15, 0))
    support_handoff.mark_picked(picked, "session one", now=utc(2026, 12, 22, 14, 0))  # picked up an hour ago: still stuck
    _, weekend = _handed(pat, "Queued on Friday", utc(2026, 12, 18, 15, 0))           # four days on the wall, two in business
    # Merged and not marked live: more than one business day.
    _, merged_over = _handed(pat, "Merged 25 hours", utc(2026, 12, 16, 15, 0))
    _fix_live(merged_over, None, merged=utc(2026, 12, 21, 14, 0))
    _, merged_at = _handed(pat, "Merged 24 hours", utc(2026, 12, 16, 15, 0))
    _fix_live(merged_at, None, merged=MONDAY_10_ET)
    # Live and not told: more than one business day. Friday 15:00 ET to Tuesday 10:00 ET is 43 business hours.
    _, live_over = _handed(pat, "Live since Friday", utc(2026, 12, 16, 15, 0))
    _fix_live(live_over, utc(2026, 12, 18, 20, 0))
    _, live_at = _handed(pat, "Live 24 hours", utc(2026, 12, 16, 15, 0))
    _fix_live(live_at, MONDAY_10_ET)
    # Told, and taken back: never stuck, however old.
    told, told_no = _handed(pat, "Told long ago", utc(2026, 12, 1, 15, 0))
    _fix_live(told_no, utc(2026, 12, 2, 15, 0))
    support_handoff.note_reply(told, "fixed", True)
    back, _ = _handed(pat, "Taken back long ago", utc(2026, 12, 1, 15, 0))
    support_handoff.take_back(back)

    rows = support_handoff.digest_rows(TUESDAY_10_ET)

    assert [(i["no"], i["why"]) for i in rows["stuck"]] == [                           # the oldest first
        (picked, "queued 4 business days"),
        (over, "queued 3 business days"),
        (live_over, "live, not told for 1 business day"),
        (merged_over, "merged, not marked live for 1 business day")]
    assert [i["since"] for i in rows["stuck"]] == [
        "2026-12-16T15:00:00Z", "2026-12-17T14:00:00Z", "2026-12-18T20:00:00Z", "2026-12-21T14:00:00Z"]
    assert all(set(i) == {"id", "no", "who", "subject", "self", "since", "why"} for i in rows["stuck"])
    assert [(i["no"], i["why"]) for i in rows["live_untold"]] == [(live_over, "live 1 day"), (live_at, "live 1 day")]
    assert (rows["queued"], rows["picked"], rows["merged"]) == (3, 1, 2)
    # A day later the ones that were exactly at the line are over it.
    later = support_handoff.digest_rows(TUESDAY_10_ET + timedelta(days=1))
    assert {(i["no"], i["why"]) for i in later["stuck"]} == {
        (picked, "queued 5 business days"), (over, "queued 4 business days"), (at, "queued 4 business days"),
        (live_over, "live, not told for 2 business days"), (live_at, "live, not told for 2 business days"),
        (merged_over, "merged, not marked live for 2 business days"),
        (merged_at, "merged, not marked live for 2 business days")}
    # A weekend is not business time: Friday's is exactly three business days on Wednesday morning.
    assert weekend not in [i["no"] for i in support_handoff.digest_rows(utc(2026, 12, 23, 15, 0))["stuck"]]
    assert weekend in [i["no"] for i in support_handoff.digest_rows(utc(2026, 12, 23, 16, 0))["stuck"]]


def test_the_phone_count_leaves_out_the_owners_own_fixed_reports(out):
    # Release 5 fix round: "tell the reporter" about his own report would be telling himself. The room still lists it.
    embeds, pushes = out
    owner = _user("Owner Person", role="admin")
    mine, mine_no = _handed(owner, "Digest posts twice", utc(2026, 12, 17, 15, 0))
    _fix_live(mine_no, MONDAY_10_ET)

    assert support_digest.run_morning_digest(TUESDAY_10_ET)["sent"] is True

    assert "Fixed and live, reporter not told yet (1)" in embeds[0]["description"].split("\n")
    assert [p["body"] for p in pushes] == [support_digest.NOTHING_WAITING]


def _row(n, who="Pat", subject="Chart froze", own=False, why="live 1 day"):
    return {"id": f"t-{n}", "no": 1000 + n, "who": who, "subject": subject, "self": own,
            "since": "2026-12-21T15:00:00Z", "why": why}


def test_digest_embed_blocks_and_their_caps(monkeypatch):
    embed = lambda items=(), **handoff: support_digest.digest_embed(   # noqa: E731
        {**support_digest._shape(list(items), TUESDAY_10_ET), "handoff": {**NO_HANDOFF_NEWS, **handoff}}, BASE)
    link = lambda n: f"[Open]({BASE}/admin?section=support&t=t-{n})"   # noqa: E731
    inbox = f"[Open the inbox]({BASE}/admin?section=support)"
    nothing = {"title": "Support: nothing waiting", "description": support_digest.NOTHING_WAITING,
               "color": support_notices.GOLD}

    # A day with nothing to say about hand-offs reads exactly as it did before this release.
    assert support_digest.digest_embed(support_digest._shape([], TUESDAY_10_ET), BASE) == nothing   # built without the key
    assert embed() == nothing and embed(queued=3, picked=1, merged=2) == nothing

    # Each block only when it has rows, after who is waiting.
    both = embed(live_untold=[_row(42)], stuck=[_row(38, why="queued 4 business days")])
    assert both["title"] == "Support: nothing waiting"
    assert both["description"].split("\n") == [
        support_digest.NOTHING_WAITING,
        "Fixed and live, reporter not told yet (1)",
        f"R-1042 Pat: Chart froze (live 1 day) {link(42)}",
        "Stuck with the developers (1)",
        f"R-1038 queued 4 business days {link(38)}",
        inbox]
    assert embed(stuck=[_row(38, why="queued 4 business days")])["description"].split("\n") == [
        support_digest.NOTHING_WAITING, "Stuck with the developers (1)", f"R-1038 queued 4 business days {link(38)}", inbox]
    assert embed(live_untold=[_row(43, who="Owner", subject="Digest posts twice", own=True, why="live 2 hours")])[
        "description"].split("\n")[1:3] == [
        "Fixed and live, reporter not told yet (1)", f"R-1043 Yours: Digest posts twice (live 2 hours) {link(43)}"]

    waiting = [support_digest._item("c-1", support_digest.CONVERSATION, "Sam Other", "Billing question",
                                    "2026-12-18 20:00:00", TUESDAY_10_ET, ticket_id="c-1", no=1001)]
    after = embed(waiting, live_untold=[_row(42)])
    assert after["title"] == "Support: 1 waiting on us"
    assert after["description"].split("\n") == [
        f"R-1001 Sam: Billing question (1d) [Open]({BASE}/admin?section=support&t=c-1)",
        "1 waiting more than a business day.",
        "Fixed and live, reporter not told yet (1)",
        f"R-1042 Pat: Chart froze (live 1 day) {link(42)}",
        inbox]

    # At most five rows in a block, then how many more.
    many = embed(live_untold=[_row(n) for n in range(1, 8)],
                 stuck=[_row(n, why="queued 3 business days") for n in range(11, 17)])["description"].split("\n")
    assert many[1] == "Fixed and live, reporter not told yet (7)"
    assert many[2:7] == [f"R-100{n} Pat: Chart froze (live 1 day) {link(n)}" for n in range(1, 6)]
    assert many[7:9] == ["and 2 more", "Stuck with the developers (6)"]
    assert many[9:14] == [f"R-10{n} queued 3 business days {link(n)}" for n in range(11, 16)]
    assert many[14:] == ["and 1 more", inbox]
    five = embed(live_untold=[_row(n) for n in range(1, 6)])["description"].split("\n")
    assert len(five) == 8 and "more" not in "".join(five)                        # exactly five: no "and 0 more"

    # What a member typed never becomes a link of its own beside the real one.
    lure = "[Open](https://elsewhere.example/admin)"
    drawn = embed(live_untold=[_row(1, who=lure, subject=lure)])["description"]
    links = re.findall(r"(?<!\\)\[[^\]]*\]\(([^)\s]+)\)", drawn)
    assert links == [f"{BASE}/admin?section=support&t=t-1", f"{BASE}/admin?section=support"]
    assert all(u.startswith(BASE) for u in re.findall(r"[A-Za-z]+://\S+", drawn)) and "elsewhere.example" in drawn

    # Inside Discord's limit: lines leave from the end of the last block, whole. Never who is waiting, never the
    # way into the inbox, and a block that lost every row loses its heading too.
    crowd = [support_digest._item(f"c-{n}", support_digest.CONVERSATION, "Sam Other", "w" * 80, "2026-12-22 14:00:00",
                                  TUESDAY_10_ET, ticket_id="c" * 140 + str(n), no=1000 + n) for n in range(10)]
    news = dict(live_untold=[_row(n, subject="s" * 80) for n in range(1, 8)],
                stuck=[_row(n, why="queued 3 business days") for n in range(11, 17)])
    fitted = embed(crowd, **news)["description"]
    monkeypatch.setattr(support_digest, "EMBED_TEXT_MAX", 10 ** 6)
    whole = embed(crowd, **news)["description"].split("\n")
    assert len("\n".join(whole)) > 3900 >= len(fitted)                           # control: it did not fit
    kept = fitted.split("\n")
    assert len(whole) == 25 and kept == whole[:17] + [inbox]                     # ten waiting, the first block whole
    assert kept[10] == "Fixed and live, reporter not told yet (7)" and kept[16] == "and 2 more"
    assert "Stuck with the developers" not in fitted


def test_push_body_counts_fixed(out, monkeypatch):
    embeds, pushes = out
    quiet = support_digest.NOTHING_WAITING
    assert support_digest.push_body([]) == support_digest.push_body([], fixed=0) == quiet
    assert support_digest.push_body([], 2) == quiet + TELL.format(n=2)
    assert support_digest.push_body([], 2).endswith(" " + chr(0xB7) + " 2 fixed, tell the reporter")   # spelled out
    assert support_digest.push_body([], fixed=-1) == quiet
    two = [support_digest._item(f"c-{n}", support_digest.CONVERSATION, "Sam Other", "Typed words", "2026-12-18 20:00:00",
                                TUESDAY_10_ET, ticket_id=f"c-{n}", no=1000 + n) for n in (1, 2)]
    praise = support_digest._item("f-1", "feedback", "Sam Other", "Praise on /charts", "2026-12-21 15:00:00", TUESDAY_10_ET)
    assert support_digest.push_body(two) == "R-1001 Sam, 1 day, and 1 more"       # as it was
    assert support_digest.push_body(two, fixed=1) == "R-1001 Sam, 1 day, and 1 more" + TELL.format(n=1)
    assert support_digest.push_body(two + [praise], fixed=3) == "R-1001 Sam, 1 day, and 1 more. 1 new feedback" + TELL.format(n=3)
    assert support_digest.push_body([praise], fixed=1) == support_digest._pushed(praise) + TELL.format(n=1)

    # Through the morning job: the block in the room, the count on the phone, and none of the member's words there.
    pat, owner = _user("Pat Member"), _user("Owner Person", role="admin")
    froze, froze_no = _handed(pat, "Chart froze at the open", utc(2026, 12, 17, 15, 0))
    _fix_live(froze_no, MONDAY_10_ET)

    assert support_digest.run_morning_digest(TUESDAY_10_ET) == {"ok": True, "sent": True, "discord": True, "pushed": 1}

    assert embeds[0]["title"] == "Support: nothing waiting"
    assert embeds[0]["description"].split("\n") == [
        quiet, "Fixed and live, reporter not told yet (1)",
        f"R-{froze_no} Pat: Chart froze at the open (live 1 day) [Open]({BASE}/admin?section=support&t={froze})",
        f"[Open the inbox]({BASE}/admin?section=support)"]
    assert [(p["user_id"], p["title"], p["body"], p["url"]) for p in pushes] == [
        (owner["id"], "Support: nothing waiting", quiet + TELL.format(n=1), "/admin?section=support")]
    # The afternoon alarm is what it was: a fix that is live and untold does not raise it.
    assert support_digest.run_overdue_alarm(TUESDAY_10_ET) == {"ok": True, "sent": False, "reason": "nothing-overdue"}
    assert len(embeds) == 1 and len(pushes) == 1

    # A hand-off store that cannot be read costs the digest that part, never the digest.
    def away(now=None):
        raise RuntimeError("the hand-off store is away")
    monkeypatch.setattr(support_handoff, "digest_rows", away)
    assert support_digest.build_digest(TUESDAY_10_ET)["handoff"] == NO_HANDOFF_NEWS
    assert support_digest.send_digest_now(TUESDAY_10_ET)["ok"] is True
    assert (embeds[-1]["title"], embeds[-1]["description"], pushes[-1]["body"]) == ("Support: nothing waiting", quiet, quiet)


# ── Release 6: Discord reports and the week of "What's new" ──────────────────

# A sentence nobody else would write: what a person typed in Discord must never be in a digest.
DISCORD_WORDS = "The orange fox chart froze when I pressed the purple button"
FRIDAY_8_ET = utc(2026, 12, 25, 13, 0)
NO_DISCORD_NEWS = {"new": 0, "oldest": None}
INBOX_LINE = f"[Open the inbox]({BASE}/admin?section=support)"


def _discord_report(n, sent: datetime, status="new"):
    from api.services import discord_reports
    stored = discord_reports.store("problem", DISCORD_WORDS, user_id=f"40{n:02d}", name="Pat in the trading room",
                                   guild_id="1", channel_id="2", interaction_id=f"90{n:02d}", now=sent)
    if status != "new":
        _sql("UPDATE discord_reports SET status = ?, marked_at = created_at WHERE public_no = ?", (status, stored["no"]))
    return stored["no"]


def test_digest_counts_unmarked_discord_reports(out):
    embeds, pushes = out
    _user("Owner Person", role="admin")
    _discord_report(1, utc(2026, 12, 20, 15, 0))                    # a Sunday: two New York days before the Tuesday
    _discord_report(2, utc(2026, 12, 22, 14, 0))
    _discord_report(3, utc(2026, 12, 21, 15, 0))
    _discord_report(4, utc(2026, 12, 1, 15, 0), status="handled")   # marked: not counted, however old

    d = support_digest.build_digest(TUESDAY_10_ET)
    assert d["discord"] == {"new": 3, "oldest": "2026-12-20T15:00:00Z"}
    line = f"From Discord, not marked yet: 3 (oldest 2 days) [Open]({BASE}/admin?section=support#from-discord)"
    post = support_digest.digest_embed(d, BASE)
    # Not "waiting on us": the counts and the title are what they were, and the line sits before the inbox link.
    assert (d["waiting"], d["feedback"], d["overdue"], post["title"]) == (0, 0, 0, "Support: nothing waiting")
    assert post["description"].split("\n") == [support_digest.NOTHING_WAITING, line, INBOX_LINE]
    # A count and an age: never what anybody typed, their name or their id.
    told = json.dumps(d) + json.dumps(post)
    assert DISCORD_WORDS not in told and "trading room" not in told and "4001" not in told

    # Through the morning job, after who is waiting.
    pat = _user("Pat Member")
    _ticket(pat, "Where is my invoice", utc(2026, 12, 22, 14, 0))
    assert support_digest.run_morning_digest(TUESDAY_10_ET)["sent"] is True
    assert embeds[0]["title"] == "Support: 1 waiting on us"
    assert embeds[0]["description"].split("\n")[-2:] == [line, INBOX_LINE]
    assert DISCORD_WORDS not in json.dumps(embeds) + json.dumps(pushes)
    assert "Discord" not in pushes[0]["body"]                       # the phone is told what it was always told

    # The age in words, and no line at all once every report is marked.
    said = lambda oldest, day: support_digest._discord_line({"day": day, "discord": {"new": 1, "oldest": oldest}}, BASE)   # noqa: E731
    assert "1 (oldest today)" in said("2026-12-22T14:00:00Z", "2026-12-22")
    assert "1 (oldest 1 day)" in said("2026-12-21T15:00:00Z", "2026-12-22")
    assert "1 (oldest 1 day)" in said("2026-12-22T03:00:00Z", "2026-12-22")     # 22:00 on the 21st in New York
    assert said(None, "2026-12-22").startswith("From Discord, not marked yet: 1 [Open]")
    _sql("UPDATE discord_reports SET status = 'no_reply', marked_at = created_at")
    quiet = support_digest.build_digest(TUESDAY_10_ET)
    assert quiet["discord"] == NO_DISCORD_NEWS
    assert "Discord" not in support_digest.digest_embed(quiet, BASE)["description"]


def test_discord_reports_never_raise_the_alarm(out):
    embeds, pushes = out
    _user("Owner Person", role="admin")
    for n in range(5):
        _discord_report(n, utc(2026, 12, 1, 15, n))                 # three weeks old, and nobody marked them
    d = support_digest.build_digest(TUESDAY_10_ET)
    assert (d["discord"]["new"], d["waiting"], d["overdue"], d["items"]) == (5, 0, 0, [])
    assert support_digest.waiting_items(TUESDAY_10_ET) == []
    assert support_digest.run_overdue_alarm(TUESDAY_10_ET) == {"ok": True, "sent": False, "reason": "nothing-overdue"}
    assert embeds == [] and pushes == []
    # With a conversation that IS overdue the alarm says what it always said, and nothing about Discord.
    pat = _user("Pat Member")
    _ticket(pat, "Where is my invoice", utc(2026, 12, 17, 15, 0))
    assert support_digest.run_overdue_alarm(TUESDAY_10_ET)["sent"] is True
    assert embeds[0]["title"] == "Support: 1 waiting more than a business day"
    assert "Discord" not in json.dumps(embeds) + json.dumps(pushes)


def test_the_whats_new_line_shows_only_on_friday(out):
    embeds, pushes = out
    from api.services import whats_new
    assert support_digest.build_digest(FRIDAY_8_ET)["whats_new"] is None        # nothing is drafted
    for n in range(5):
        whats_new.add_entry("2026-12-21", ("new", "improved", "fixed")[n % 3], f"Line number {n}", now=TUESDAY_10_ET)
    whats_new.add_entry("2026-12-28", "new", "A line for next week", now=TUESDAY_10_ET)
    waiting = {"week": "2026-12-21", "label": "Week of December 21", "lines": 5}
    line = ("What's new: 5 lines drafted for the week of December 21, not published."
            f" [Open]({BASE}/admin?section=support#whats-new-editor)")
    for day in range(21, 28):                                       # Monday to Sunday
        d = support_digest.build_digest(utc(2026, 12, day, 13, 0))
        assert d["whats_new"] == waiting                            # the admin's own look says it any day
        said = support_digest.digest_embed(d, BASE)["description"].split("\n")
        assert (line in said) == (day == 25), day                   # the post says it on Friday only
    friday = support_digest.digest_embed(support_digest.build_digest(FRIDAY_8_ET), BASE)
    assert friday["title"] == "Support: nothing waiting"            # it is something to read, not somebody waiting
    assert friday["description"].split("\n") == [support_digest.NOTHING_WAITING, line, INBOX_LINE]
    # Friday in NEW YORK: 03:00 UTC on Saturday is still Friday evening there, and on Friday still Thursday.
    assert line in support_digest.digest_embed(support_digest.build_digest(utc(2026, 12, 26, 3, 0)), BASE)["description"]
    assert line not in support_digest.digest_embed(support_digest.build_digest(utc(2026, 12, 25, 3, 0)), BASE)["description"]

    # One line is "1 line". A published week is no longer waiting: the next draft is, and then nothing.
    whats_new.publish("2026-12-21", stamp=_news_stamp(whats_new, "2026-12-21"), now=TUESDAY_10_ET)
    d = support_digest.build_digest(FRIDAY_8_ET)
    assert d["whats_new"] == {"week": "2026-12-28", "label": "Week of December 28", "lines": 1}
    assert ("What's new: 1 line drafted for the week of December 28, not published."
            in support_digest.digest_embed(d, BASE)["description"])
    whats_new.publish("2026-12-28", stamp=_news_stamp(whats_new, "2026-12-28"), now=TUESDAY_10_ET)
    d = support_digest.build_digest(FRIDAY_8_ET)
    assert d["whats_new"] is None and "What's new" not in support_digest.digest_embed(d, BASE)["description"]
    assert embeds == [] and pushes == []                            # building a digest sends nothing


def test_a_failing_read_leaves_its_line_out(out, monkeypatch, caplog):
    embeds, pushes = out
    from api.services import discord_reports, whats_new
    _user("Owner Person", role="admin")
    _discord_report(1, utc(2026, 12, 21, 15, 0))
    whats_new.add_entry("2026-12-21", "fixed", "The chart keeps its place", now=TUESDAY_10_ET)
    whole = support_digest.digest_embed(support_digest.build_digest(FRIDAY_8_ET), BASE)["description"]
    assert "From Discord" in whole and "What's new" in whole        # the control: both lines are there

    def away(now=None):
        raise RuntimeError(f"the store is away: {DISCORD_WORDS}")   # an error that carries what it was handed
    monkeypatch.setattr(discord_reports, "counts", away)
    d = support_digest.build_digest(FRIDAY_8_ET)
    said = support_digest.digest_embed(d, BASE)["description"]
    assert d["discord"] == NO_DISCORD_NEWS and "From Discord" not in said and "What's new" in said
    monkeypatch.setattr(whats_new, "draft_waiting", away)
    d = support_digest.build_digest(FRIDAY_8_ET)
    assert d["whats_new"] is None
    assert support_digest.digest_embed(d, BASE)["description"] == support_digest.NOTHING_WAITING
    # The digest still goes out, and the error's own text is not logged: only the kind of error.
    assert support_digest.run_morning_digest(FRIDAY_8_ET) == {"ok": True, "sent": True, "discord": True, "pushed": 1}
    assert embeds[0]["description"] == support_digest.NOTHING_WAITING
    assert "RuntimeError" in caplog.text and DISCORD_WORDS not in caplog.text
    # A digest built without the two keys reads as it always did.
    assert support_digest.digest_embed(support_digest._shape([], FRIDAY_8_ET), BASE)["description"] == support_digest.NOTHING_WAITING
    # ...and the Discord report sweep is not part of what a look at the clock returns.
    assert list(support_digest.tick(utc(2026, 12, 26, 8, 0), {})) == ["sweep"]
