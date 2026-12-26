"""
Help made easier (2026-12-26): two things the server keeps for it.

1. "Yes, it's fixed". A report we closed as fixed asks its member one question. Their yes is stored, once per
   closing, so neither page asks again and the owner sees the loop closed. "Still wrong" has no route: it is a
   reply, and a reply reopens the report.
2. The owner's one-line notice for members ("Charts are slow right now. We are on it."), read by everyone
   through GET /api/support/status, which needs no sign-in.

What this file pins:

- the yes is the member's own (another member gets 404), only for a report closed as fixed (400 otherwise),
  written once, and it moves neither the list's order nor "New reply";
- a reopen clears it, and so does closing it again as something else, so the next fix asks again; a member's
  JSON says only fix_confirmed (true or false);
- a rating sent with no comment (the panel's one tap) keeps the comment on file while the rating is the same;
- the notice: 3 to 160 characters on one line; posting replaces; it is gone after 24 hours without anyone
  taking it down; the status board carries {text, posted_at} and nothing else of it, at once (not after the
  30 s cache);
- posting and taking down are a real admin's: a member and the smoke account are refused, and nothing changes.

Nothing here reaches a network: the email sender and the admin webhook are spies. Every address is made up
(the m@local.dev style).
"""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.routers import auth as auth_router
from api.routers import support_status
from api.routers.auth import get_current_user
from api.services import auth_db, support_member_notice as notices
from api.services.auth_db import get_connection
from api.services.auth_service import create_user

STATUS = "/api/support/status"
NOTICE = "/api/auth/admin/support/notice"
LINE = "Charts are slow right now. We are on it."
CONTEXT = {"v": 1, "page": {"path": "/charts", "name": "Charts"}}
NOT_FIXED = {"detail": "Only a report marked fixed can be confirmed"}


class Who:
    def __init__(self, **accounts):
        self.__dict__.update(accounts)
        self.current = accounts["member"]

    def as_(self, who):
        self.current = getattr(self, who)
        return self


@pytest.fixture(autouse=True)
def fresh_rate_limits():
    from api.limiter import limiter
    from tests._support_limits import fresh
    fresh(limiter)
    yield
    limiter.reset()


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth_test.db"))
    auth_db.init_db()
    sent, pings = [], []
    monkeypatch.setattr(auth_router, "send_support_reply_email", lambda *a, **kw: sent.append((a, kw)) or True)
    from api.services import discord_notify
    monkeypatch.setattr(discord_notify, "_send_webhook", lambda payload: pings.append(payload))
    member = create_user("m@local.dev", "pw12345", display_name="Pat Member")
    other = create_user("m2@local.dev", "pw12345", display_name="Sam Other")
    admin = {**create_user("admin@local.dev", "pw12345"), "role": "admin"}
    smoke = {**create_user("smoke@local.dev", "pw12345"), "role": "admin"}
    monkeypatch.setenv("SMOKE_USER_ID", smoke["id"])
    who = Who(member=member, other=other, admin=admin, smoke=smoke)
    app.dependency_overrides[get_current_user] = lambda: who.current
    support_status.forget_cached_status()
    yield SimpleNamespace(client=TestClient(app), who=who, sent=sent, pings=pings)
    app.dependency_overrides.clear()
    support_status.forget_cached_status()


def _row(ticket_id):
    conn = get_connection()
    try:
        return dict(conn.execute("SELECT * FROM support_tickets WHERE id = ?", (ticket_id,)).fetchone())
    finally:
        conn.close()


def _report(env, n=0, kind="problem"):
    env.who.as_("member")
    r = env.client.post("/api/auth/reports", json={
        "kind": kind, "message": "The chart froze at the open", "token": f"draft-token-{n:08d}", "context": CONTEXT})
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _team(env, ticket, verb, body):
    env.who.as_("admin")
    try:
        r = env.client.post(f"/api/auth/admin/tickets/{ticket}/{verb}", json=body)
        assert r.status_code == 200, r.text
        return r
    finally:
        env.who.as_("member")


def _fixed(env, n=0):
    ticket = _report(env, n)
    _team(env, ticket, "reply", {"outcome": "fixed"})
    return ticket


def _mine(env, ticket):
    return env.client.get(f"/api/auth/tickets/{ticket}").json()["ticket"]


def _listed(env, ticket):
    return next(t for t in env.client.get("/api/auth/tickets").json() if t["id"] == ticket)


def _yes(env, ticket):
    return env.client.post(f"/api/auth/tickets/{ticket}/fix-confirmed")


# ── "Yes, it's fixed" ────────────────────────────────────────────────────────────────────────────────────────

def test_a_fixed_report_asks_until_its_member_says_yes(env):
    ticket = _fixed(env)
    assert _mine(env, ticket)["status_word"] == "Fixed"
    assert _mine(env, ticket)["fix_confirmed"] is False and _listed(env, ticket)["fix_confirmed"] is False
    before = _row(ticket)

    r = _yes(env, ticket)

    assert (r.status_code, r.json()) == (200, {"ok": True, "fix_confirmed": True})
    after = _row(ticket)
    assert after["fix_confirmed_at"]
    # still closed, still "Fixed", and nothing that orders the list or lights "New reply" has moved
    assert (after["status"], after["outcome"], after["updated_at"]) == ("resolved", "fixed", before["updated_at"])
    assert _mine(env, ticket)["fix_confirmed"] is True and _listed(env, ticket)["fix_confirmed"] is True
    assert _mine(env, ticket)["status_word"] == "Fixed"


def test_the_yes_is_written_once(env):
    ticket = _fixed(env)
    assert _yes(env, ticket).status_code == 200
    first = _row(ticket)["fix_confirmed_at"]
    conn = get_connection()
    try:
        conn.execute("UPDATE support_tickets SET fix_confirmed_at = '2026-01-01 00:00:00' WHERE id = ?", (ticket,))
        conn.commit()
    finally:
        conn.close()
    assert first
    assert _yes(env, ticket).status_code == 200
    assert _row(ticket)["fix_confirmed_at"] == "2026-01-01 00:00:00"        # the second press changed nothing


def test_only_its_own_member_can_say_yes(env):
    ticket = _fixed(env)
    env.who.as_("other")
    r = _yes(env, ticket)
    assert (r.status_code, r.json()) == (404, {"detail": "Report not found"})
    assert _row(ticket)["fix_confirmed_at"] is None
    env.who.as_("member")
    assert _yes(env, "no-such-report").status_code == 404


@pytest.mark.parametrize("how", ["open", "answered", "member"])
def test_a_report_that_is_not_closed_as_fixed_cannot_be_confirmed(env, how):
    ticket = _report(env)
    if how == "answered":
        _team(env, ticket, "status", {"status": "resolved"})
    elif how == "member":
        assert env.client.post(f"/api/auth/tickets/{ticket}/resolve").status_code == 200
    r = _yes(env, ticket)
    assert (r.status_code, r.json()) == (400, NOT_FIXED)
    assert _row(ticket)["fix_confirmed_at"] is None
    assert _mine(env, ticket)["fix_confirmed"] is False


def test_still_wrong_is_a_reply_and_a_reopen_clears_the_yes(env):
    ticket = _fixed(env)
    assert _yes(env, ticket).status_code == 200
    env.pings.clear()

    r = env.client.post(f"/api/auth/tickets/{ticket}/messages", json={"message": "It is still wrong."})

    assert r.status_code == 200, r.text
    row = _row(ticket)
    assert (row["status"], row["outcome"], row["fix_confirmed_at"]) == ("open", None, None)
    assert _mine(env, ticket)["fix_confirmed"] is False
    assert len(env.pings) == 1                       # the team hears that it came back
    # fixed a second time: the question is asked again
    _team(env, ticket, "reply", {"outcome": "fixed"})
    assert _mine(env, ticket)["status_word"] == "Fixed" and _mine(env, ticket)["fix_confirmed"] is False


def test_the_team_reopening_it_clears_the_yes_too(env):
    ticket = _fixed(env)
    assert _yes(env, ticket).status_code == 200
    _team(env, ticket, "status", {"status": "open"})
    assert _row(ticket)["fix_confirmed_at"] is None


def test_the_admin_thread_says_when_the_member_confirmed(env):
    ticket = _fixed(env)
    assert _yes(env, ticket).status_code == 200
    env.who.as_("admin")
    thread = env.client.get(f"/api/auth/admin/tickets/{ticket}").json()
    assert thread["ticket"]["fix_confirmed_at"] == _row(ticket)["fix_confirmed_at"]


def test_a_stamp_left_on_a_report_closed_another_way_is_never_read_as_confirmed(env):
    ticket = _fixed(env)
    assert _yes(env, ticket).status_code == 200
    conn = get_connection()
    try:
        conn.execute("UPDATE support_tickets SET outcome = 'answered' WHERE id = ?", (ticket,))
        conn.commit()
    finally:
        conn.close()
    assert _mine(env, ticket)["fix_confirmed"] is False
    assert _listed(env, ticket)["fix_confirmed"] is False


def test_closed_again_as_something_else_the_yes_goes_and_the_next_fix_asks_again(env):
    ticket = _fixed(env)
    assert _yes(env, ticket).status_code == 200
    # the team closes it again, never opening it, as answered: the yes was said of the closing as fixed
    _team(env, ticket, "reply", {"outcome": "answered"})
    assert _row(ticket)["fix_confirmed_at"] is None
    _team(env, ticket, "reply", {"outcome": "fixed"})
    assert _mine(env, ticket)["status_word"] == "Fixed" and _mine(env, ticket)["fix_confirmed"] is False


def test_saving_the_same_closing_again_keeps_the_yes(env):
    ticket = _fixed(env)
    assert _yes(env, ticket).status_code == 200
    stamp = _row(ticket)["fix_confirmed_at"]
    _team(env, ticket, "status", {"status": "resolved"})          # no outcome named: it keeps "fixed"
    _team(env, ticket, "reply", {"outcome": "fixed"})
    assert _row(ticket)["fix_confirmed_at"] == stamp
    assert _mine(env, ticket)["fix_confirmed"] is True


# ── the one-tap rating ───────────────────────────────────────────────────────────────────────────────────────

def test_a_rating_with_no_comment_offered_keeps_the_comment_while_the_rating_is_the_same(env):
    ticket = _fixed(env)
    door = f"/api/auth/tickets/{ticket}/rating"
    assert env.client.post(door, json={"rating": 3, "comment": "fast, thank you"}).status_code == 200
    # the report panel's one tap sends the rating alone
    assert env.client.post(door, json={"rating": 3}).status_code == 200
    assert (_row(ticket)["rating"], _row(ticket)["rating_comment"]) == (3, "fast, thank you")
    # a rating that changed: the comment was said of the other one
    env.pings.clear()
    assert env.client.post(door, json={"rating": 1}).status_code == 200
    assert (_row(ticket)["rating"], _row(ticket)["rating_comment"]) == (1, None)
    assert len(env.pings) == 1                                   # a new "not good": the team hears
    assert env.client.post(door, json={"rating": 1}).status_code == 200
    assert len(env.pings) == 1                                   # the same thing said again: nobody is told twice
    # an empty comment that WAS offered (the Support page's form, its box cleared) still clears it
    assert env.client.post(door, json={"rating": 1, "comment": "slow"}).status_code == 200
    assert env.client.post(door, json={"rating": 1, "comment": ""}).status_code == 200
    assert _row(ticket)["rating_comment"] is None


# ── the notice ───────────────────────────────────────────────────────────────────────────────────────────────

def _board(env):
    r = env.client.get(STATUS)
    assert r.status_code == 200, r.text
    return r.json()


def test_no_notice_until_one_is_posted_and_the_board_needs_no_sign_in(env):
    app.dependency_overrides.clear()                 # nobody is signed in
    body = TestClient(app).get(STATUS).json()
    assert body["notice"] is None
    assert {"status", "label", "components"} <= set(body)


def test_the_owner_posts_a_line_and_everyone_reads_it_at_once(env):
    assert _board(env)["notice"] is None             # this answer is now in the 30 s cache
    env.who.as_("admin")

    r = env.client.post(NOTICE, json={"text": "  Charts are slow\n right now.   We are on it.  "})

    assert r.status_code == 200, r.text
    posted = r.json()["notice"]
    assert posted["text"] == LINE                    # one line, whitespace collapsed
    env.who.as_("member")
    assert _board(env)["notice"] == {"text": LINE, "posted_at": posted["posted_at"]}
    env.who.as_("admin")
    held = env.client.get(NOTICE).json()
    assert held == {"notice": posted, "hours": 24, "max": 160}


def test_posting_again_replaces_and_taking_down_clears_at_once(env):
    env.who.as_("admin")
    assert env.client.post(NOTICE, json={"text": LINE}).status_code == 200
    assert env.client.post(NOTICE, json={"text": "Alerts are delayed this morning."}).status_code == 200
    assert _board(env)["notice"]["text"] == "Alerts are delayed this morning."
    conn = get_connection()
    try:
        assert conn.execute("SELECT COUNT(*) FROM support_member_notice").fetchone()[0] == 1
    finally:
        conn.close()

    r = env.client.delete(NOTICE)

    assert (r.status_code, r.json()) == (200, {"ok": True})
    assert _board(env)["notice"] is None
    assert env.client.get(NOTICE).json()["notice"] is None
    assert env.client.delete(NOTICE).status_code == 200          # nothing to take down is not an error


@pytest.mark.parametrize("text", ["", "  ", "ab", "x" * 161, " \n ".join(["word"] * 60)])
def test_a_notice_needs_3_to_160_characters(env, text):
    env.who.as_("admin")
    r = env.client.post(NOTICE, json={"text": text})
    assert (r.status_code, r.json()) == (400, {"detail": "A notice needs 3 to 160 characters"})
    assert _board(env)["notice"] is None


def test_exactly_160_characters_is_taken(env):
    env.who.as_("admin")
    assert env.client.post(NOTICE, json={"text": "x" * 160}).status_code == 200
    assert len(_board(env)["notice"]["text"]) == 160


@pytest.mark.parametrize("who", ["member", "smoke"])
def test_a_member_and_the_smoke_account_can_neither_post_nor_take_down(env, who):
    env.who.as_("admin")
    assert env.client.post(NOTICE, json={"text": LINE}).status_code == 200
    env.who.as_(who)

    assert env.client.post(NOTICE, json={"text": "Mine now"}).status_code == 403
    assert env.client.delete(NOTICE).status_code == 403

    assert _board(env)["notice"]["text"] == LINE
    if who == "member":
        assert env.client.get(NOTICE).status_code == 403


def test_the_notice_clears_itself(env):
    posted = datetime(2026, 12, 26, 14, 0, tzinfo=timezone.utc)
    held = notices.set_notice(LINE, now=posted)
    assert (held["posted_at"], held["expires_at"]) == ("2026-12-26 14:00:00", "2026-12-27 14:00:00")
    assert notices.get_notice(now=posted + timedelta(hours=23, minutes=59))["text"] == LINE
    assert notices.get_notice(now=posted + timedelta(hours=24)) is None
    assert notices.get_notice(now=posted + timedelta(days=3)) is None
    # and a new one can be posted over the one that ran out
    assert notices.set_notice("Back to normal soon.", now=posted + timedelta(days=3))["text"] == "Back to normal soon."


def test_a_store_without_the_table_is_no_notice_and_the_board_still_answers(env):
    conn = get_connection()
    try:
        conn.execute("DROP TABLE support_member_notice")
        conn.commit()
    finally:
        conn.close()
    support_status.forget_cached_status()
    assert notices.get_notice() is None
    assert _board(env)["notice"] is None


def test_posting_and_taking_down_are_in_the_activity_log_and_not_in_the_table(env):
    env.who.as_("admin")
    assert env.client.post(NOTICE, json={"text": LINE}).status_code == 200
    assert env.client.delete(NOTICE).status_code == 200
    conn = get_connection()
    try:
        logged = [tuple(r) for r in conn.execute(
            "SELECT user_id, action FROM activity_log WHERE action LIKE 'support_notice_%' ORDER BY rowid").fetchall()]
        columns = [r[1] for r in conn.execute("PRAGMA table_info(support_member_notice)").fetchall()]
    finally:
        conn.close()
    assert logged == [(env.who.admin["id"], "support_notice_posted"), (env.who.admin["id"], "support_notice_cleared")]
    assert columns == ["id", "text", "posted_at", "expires_at"]
