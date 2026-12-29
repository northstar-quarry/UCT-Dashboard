"""
Release 6: the weekly "What's new". Product news in three groups, written by the owner or drafted by a coding
session, shown to members only after the owner publishes the week, and posted in Discord only when he ticks
the box.

What this file pins:

- a week is its Monday in New York; what a line may hold at every door (3 to 160 characters on one line, no
  address or mention, a known group, at most 30 a week);
- members read only published weeks, newest first, at most 26, and never a draft, a private note, where a line
  came from or an id; a member without a plan reads it too;
- publishing: it needs lines; without the tick nothing is posted; with the tick ONE message goes to the room
  the app announces in, mentions off, formatting marks escaped, at most 2000 characters cut by whole lines,
  and at most once per week ever; a post Discord does not take never undoes the publish and can be tried again;
- the owner's routes refuse a member and the smoke account, and take a JSON object or nothing;
- THE MACHINE DOOR CAN ONLY DRAFT: it needs the bearer and answers 401 before it reads a body; every text it
  writes is cleaned, capped and refused when it holds an address or a link; it cannot publish, unpublish or
  post (there is no such route behind it), and it removes only a session's own draft in an unpublished week;
- nothing but the owner's press publishes or posts: no job, no session.

Nothing here reaches Discord or any network: requests.post, the email sender, the admin webhook and the push
are spies. Every address is made up (the m@local.dev style); no real name, address or credential.
"""

import json
import logging
import pathlib
import re
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.middleware.auth_middleware import require_admin
from api.routers import indicator_support, whats_new as router
from api.routers.auth import get_current_user
from api.services import auth_db, email_service, support_digest, whats_new as svc
from api.services.alert_taxonomy import channels
from api.services.auth_db import get_connection
from api.services.auth_service import create_user

BASE = "https://dash.test"
MEMBERS = "/api/auth/whats-new"
ADMIN = "/api/auth/admin/whats-new"
DOOR = "/api/internal/whats-new"
# What PUSH_SECRET is set to in this file: plain words, joined, so nothing here reads as a credential.
OPAQUE = "-".join(("door", "words", "for", "the", "news", "tests"))
# The room's variable is named by the channel registry (purpose "desk"), never typed out here.
ROOM_VAR = next(name for name, (purpose, _) in channels.LEGACY_WEBHOOKS.items() if purpose == svc.WEBHOOK_PURPOSE)
ROOM = "https://discord.test/api/webhooks/1/made-up-room"
FIXED = datetime(2026, 12, 24, 15, 0, tzinfo=timezone.utc)       # a Thursday; every route reads this clock
STAMP = "2026-12-24 15:00:00"
THIS, NEXT, LAST = "2026-12-21", "2026-12-28", "2026-12-14"
LINE = "The chart keeps its place when you change timeframe"
BULLET, ZWSP, TICK = chr(0x2022), chr(0x200B), chr(0x60)
HEAD = "**What's new this week** (week of December 21)"
FOOT = f"In the app: Help, then What's new. <{BASE}>"
LINE_LENGTH = {"detail": "A line needs 3 to 160 characters"}
LINE_ADDRESS = {"detail": "A line cannot carry an address or a mention"}
DOOR_ENTRY_KEYS = ["id", "grp", "line", "credit", "source", "ref"]
ADMIN_ENTRY_KEYS = ["id", "grp", "line", "credit", "source", "ref", "position"]


class Who:
    def __init__(self, **accounts):
        self.__dict__.update(accounts)
        self.current = accounts["admin"]

    def as_(self, who):
        self.current = getattr(self, who)
        return self


def _sql(statement, args=()):
    conn = get_connection()
    try:
        conn.execute(statement, args)
        conn.commit()
    finally:
        conn.close()


def _all(statement, args=()):
    conn = get_connection()
    try:
        return [dict(r) for r in conn.execute(statement, args).fetchall()]
    finally:
        conn.close()


def _week_row(week=THIS):
    rows = _all("SELECT week, status, published_at, discord_at FROM whats_new_weeks WHERE week = ?", (week,))
    return rows[0] if rows else None


def _lines(week=None):
    where, args = ("WHERE week = ?", (week,)) if week else ("", ())
    return _all(f"SELECT week, grp, line, credit, source, ref, position FROM whats_new_entries {where}"
                " ORDER BY week, grp, position, rowid", args)


def _said(r):
    return r.status_code, r.json()


@pytest.fixture(autouse=True)
def fresh_rate_limits():
    from api.limiter import limiter
    from tests._support_limits import fresh
    fresh(limiter)
    yield
    limiter.reset()


@pytest.fixture()
def news(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth_test.db"))
    auth_db.init_db()
    monkeypatch.setenv("DASHBOARD_URL", BASE)
    monkeypatch.setenv("PUSH_SECRET", OPAQUE)
    monkeypatch.delenv(ROOM_VAR, raising=False)
    real_clock = svc._utc
    monkeypatch.setattr(svc, "_utc", lambda t=None: FIXED if t is None else real_clock(t))
    from api.services import discord_notify, push_fanout
    posts, answers, emails, pings, pushes = [], [204], [], [], []

    def post(url, **kw):
        """Discord's webhook, stood in for. answers holds what it says next: a status, or an error to raise."""
        posts.append((url, kw))
        answer = answers[0] if len(answers) == 1 else answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return SimpleNamespace(status_code=answer)
    monkeypatch.setattr(svc.requests, "post", post)
    monkeypatch.setattr(email_service, "send_email", lambda *a, **kw: emails.append((a, kw)) or True)
    monkeypatch.setattr(discord_notify, "_send_webhook", lambda *a, **kw: pings.append((a, kw)))
    monkeypatch.setattr(push_fanout, "dispatch", lambda *a, **kw: pushes.append((a, kw)) or True)
    member = create_user("m@local.dev", "pw12345", display_name="Sam Member")          # no plan at all
    admin = {**create_user("admin@local.dev", "pw12345", display_name="Owner Person"), "role": "admin"}
    smoke = {**create_user("smoke@local.dev", "pw12345", display_name="Smoke Robot"), "role": "admin"}
    _sql("UPDATE users SET role = 'admin' WHERE id IN (?, ?)", (admin["id"], smoke["id"]))
    monkeypatch.setenv("SMOKE_USER_ID", smoke["id"])
    who = Who(member=member, admin=admin, smoke=smoke)
    app.dependency_overrides[get_current_user] = lambda: who.current
    client = TestClient(app)
    bearer = {"Authorization": f"Bearer {OPAQUE}"}
    yield SimpleNamespace(
        client=client, who=who, posts=posts, answers=answers, emails=emails, pings=pings, pushes=pushes,
        bearer=bearer, room=lambda url=ROOM: monkeypatch.setenv(ROOM_VAR, url),
        draft=lambda **body: client.post(DOOR + "/drafts", headers=bearer, json=body),
        drafts=lambda: client.get(DOOR + "/drafts", headers=bearer),
        undraft=lambda entry_id: client.delete(f"{DOOR}/drafts/{entry_id}", headers=bearer))
    app.dependency_overrides.clear()


def _add(news, grp="fixed", line=LINE, week=THIS, credit=False):
    r = news.client.post(ADMIN + "/entries", json={"week": week, "grp": grp, "line": line, "credit": credit})
    assert r.status_code == 200, r.text
    return r.json()


def _stamp(week=THIS):
    """The stamp the owner's editor shows for a week right now (None for a week it does not list)."""
    return next((w.get("stamp") for w in svc.admin_view()["weeks"] if w["week"] == week), None)


def _publish(news, week=THIS, **body):
    """Publish the way the editor does: with the stamp of the week as it was last read, unless one is given."""
    body.setdefault("stamp", _stamp(week))
    return news.client.post(f"{ADMIN}/weeks/{week}/publish", json=body)


def _no_stamp(week):
    return {k: v for k, v in week.items() if k != "stamp"}


def _plain(r):
    """_said with each week's stamp left out: the stamp has its own tests (review finding 1, below)."""
    body = r.json()
    if isinstance(body.get("week"), dict):
        body["week"] = _no_stamp(body["week"])
    if isinstance(body.get("weeks"), list):
        body["weeks"] = [_no_stamp(w) for w in body["weeks"]]
    return r.status_code, body


def _editor_week(news, week=THIS):
    return next(w for w in news.client.get(ADMIN).json()["weeks"] if w["week"] == week)


# ── Which week, and what a line may hold ─────────────────────────────────────

def test_week_of_is_the_eastern_monday():
    utc = lambda *a: datetime(*a, tzinfo=timezone.utc)                     # noqa: E731
    assert svc.week_of(utc(2026, 12, 21, 5, 0)) == "2026-12-21"            # Monday 00:00 in New York
    assert svc.week_of(utc(2026, 12, 21, 4, 59)) == "2026-12-14"           # Sunday 23:59 in New York: last week still
    assert svc.week_of(utc(2026, 12, 28, 4, 59)) == "2026-12-21"           # the whole week, to Sunday night
    assert svc.week_of(utc(2026, 12, 24, 15, 0)) == "2026-12-21"
    assert svc.week_of(utc(2026, 3, 9, 3, 59)) == "2026-03-02"             # daylight time: midnight is 04:00 UTC
    assert svc.week_of(utc(2026, 3, 9, 4, 0)) == "2026-03-09"
    assert svc.week_of(datetime(2026, 12, 21, 5, 0)) == "2026-12-21"       # a time with no zone is read as UTC
    assert svc.week_label("2026-12-21", FIXED) == "Week of December 21"
    assert svc.week_label("2025-12-29", FIXED) == "Week of December 29, 2025"         # another year says so
    assert svc.week_label("2026-03-02", FIXED) == "Week of March 2"
    for bad in ("2026-12-22", "2026-12-20", "2026-13-01", "2026-02-30", "20261221", "2026-12-21 ", "", None, 5, ["2026-12-21"]):
        with pytest.raises(svc.Refused) as refused:
            svc.parse_week(bad)
        assert (refused.value.status, refused.value.sentence) == (400, "Bad week"), bad


def test_line_rules(news):
    override, separator = chr(0x202E), chr(0x2028)
    stored = _add(news, line="  The   chart\tkeeps \n its place  ")
    assert list(stored) == ADMIN_ENTRY_KEYS
    assert stored["line"] == "The chart keeps its place"                   # trimmed, on one line, single spaces
    # A direction control is taken out (it joins nothing and parts nothing); a separator and a control part two words.
    assert _add(news, line="Fix" + override + "ed" + separator + "now\x00\x07!")["line"] == "Fixed now !"
    assert _add(news, line="abc")["line"] == "abc" and len(_add(news, line="x" * 160)["line"]) == 160
    assert _add(news, line="Read the guide at https://dash.test/help")["source"] == "owner"   # the owner may link

    post = lambda **body: _said(news.client.post(ADMIN + "/entries", json={"week": THIS, "grp": "new", "line": LINE, **body}))   # noqa: E731
    for line in ("ab", " a  ", "", "x" * 161, None, 5, ["a line"], "x" * 5000):
        assert post(line=line) == (400, LINE_LENGTH), line
    for line in ("Write to m@local.dev for help", "Thanks @everyone", "@here it is", "Ask <@4001>"):
        assert post(line=line) == (400, LINE_ADDRESS), line
    for grp in ("bugs", "New", "", None, 3):
        assert post(grp=grp) == (400, {"detail": "Unknown group"}), grp
    for week in ("2026-12-22", "next week", None, "2020-01-06", "2027-06-07"):         # not a Monday, or too far away
        assert post(week=week) == (400, {"detail": "Bad week"}), week
    for credit in ("yes", 1, "true", [True]):
        assert post(credit=credit) == (400, {"detail": "credit must be true or false"}), credit
    assert len(_lines()) == 5                                               # nothing refused was stored

    # The same rules when a line is changed.
    patch = lambda **body: _said(news.client.patch(f"{ADMIN}/entries/{stored['id']}", json=body))   # noqa: E731
    assert patch(line="ab") == (400, LINE_LENGTH) and patch(line="m@local.dev wrote") == (400, LINE_ADDRESS)
    assert patch(grp="bugs") == (400, {"detail": "Unknown group"})
    assert patch(credit="yes") == (400, {"detail": "credit must be true or false"})
    for position in (-1, 10000, "2", 1.5, True):
        assert patch(position=position) == (400, {"detail": "Bad position"}), position
    assert patch(line="  Now   it reads better ")[1]["line"] == "Now it reads better"
    assert _said(news.client.patch(f"{ADMIN}/entries/no-such-line", json={"line": LINE})) == (404, {"detail": "Line not found"})
    assert _said(news.client.patch(f"{ADMIN}/entries/{'x' * 300}", json={"line": LINE})) == (404, {"detail": "Line not found"})


def test_week_cap(news):
    for n in range(30):
        _add(news, grp=("new", "improved", "fixed")[n % 3], line=f"Line number {n} of the week")
    full = (409, {"detail": "That week is full"})
    assert _said(news.client.post(ADMIN + "/entries", json={"week": THIS, "grp": "new", "line": LINE})) == full
    assert _said(news.draft(grp="fixed", line=LINE, week=THIS)) == full                # the door too
    assert len(_lines(THIS)) == 30 and svc.WEEK_LINES_MAX == 30
    assert _add(news, week=NEXT)["line"] == LINE                                       # another week has room


def test_invisible_characters_are_taken_out_of_a_line_before_it_is_measured(news):
    zwsp, zwj, lrm, override, joiner, isolate, bom = (
        "\N{ZERO WIDTH SPACE}", "\N{ZERO WIDTH JOINER}", "\N{LEFT-TO-RIGHT MARK}", "\N{RIGHT-TO-LEFT OVERRIDE}",
        "\N{WORD JOINER}", "\N{LEFT-TO-RIGHT ISOLATE}", "\N{ZERO WIDTH NO-BREAK SPACE}")
    hidden = zwsp + zwj + lrm + override + joiner + isolate + bom
    post = lambda line: _said(news.client.post(ADMIN + "/entries", json={"week": THIS, "grp": "new", "line": line}))   # noqa: E731
    seen = {"only invisible": post(hidden * 3), "one letter beside them": post("a" + hidden),
            "through the door": _said(news.draft(grp="new", line=zwsp * 5)),
            "inside words": post("Char" + zwsp + "ts load" + bom + " faster" + override)[1].get("line")}
    seen["stored"] = [e["line"] for e in _lines()]
    assert seen == {"only invisible": (400, LINE_LENGTH), "one letter beside them": (400, LINE_LENGTH),
                    "through the door": (400, LINE_LENGTH), "inside words": "Charts load faster",
                    "stored": ["Charts load faster"]}


def test_a_line_cannot_carry_a_discord_invite_at_either_door(news):
    link = (400, {"detail": "A drafted line cannot carry a link"})
    invite = (400, {"detail": "A line cannot carry a Discord invite"})          # the owner reads what is wrong with HIS line
    invites = ("Join us at discord.gg/abc123", "Join DISCORD.GG/abc", "See discord.com/invite/abc",
               "Discord.Com/Invite/xyz is open", "Join discord\N{ZERO WIDTH SPACE}.gg/abc")
    entry = _add(news)
    seen = {}
    for line in invites:
        seen[f"owner: {line!a}"] = _said(news.client.post(ADMIN + "/entries", json={"week": THIS, "grp": "new", "line": line}))
        seen[f"door: {line!a}"] = _said(news.draft(grp="new", line=line))
    seen["an edit"] = _said(news.client.patch(f"{ADMIN}/entries/{entry['id']}", json={"line": invites[0]}))
    refused = {name: (link if name.startswith("door") else invite) for name in seen}
    seen["stored"] = [e["line"] for e in _lines()]
    assert seen == {**refused, "stored": [LINE]}
    # The controls: the word alone is fine at both doors, and the owner may still link anywhere else.
    assert _add(news, grp="new", line="Discord reports reach the inbox")["line"] == "Discord reports reach the inbox"
    assert news.draft(grp="new", line="A discord.com page is not an invite").status_code == 200
    assert _add(news, line="Read the guide at https://dash.test/help")["source"] == "owner"


# ── What members read ────────────────────────────────────────────────────────

def test_members_see_only_published_weeks_and_never_ref_or_source(news):
    _add(news, grp="new", line="Crypto charts", week=LAST)
    _add(news, grp="fixed", line="Alerts arrive once", week=LAST, credit=True)
    _add(news, grp="new", line="Still being written")                                  # this week: a draft
    assert news.draft(grp="fixed", line="Drafted by a session", ref="R-1042 PR 6301", credit=True).status_code == 200
    news.who.as_("member")
    assert _said(news.client.get(MEMBERS)) == (200, {"latest": None, "weeks": []})     # nothing is published yet

    news.who.as_("admin")
    assert _publish(news, LAST).status_code == 200
    news.who.as_("member")
    r = news.client.get(MEMBERS)
    assert _said(r) == (200, {"latest": LAST, "weeks": [{"week": LAST, "label": "Week of December 14", "groups": [
        {"key": "new", "label": "New", "items": [{"line": "Crypto charts", "credit": False}]},
        {"key": "fixed", "label": "Fixed", "items": [{"line": "Alerts arrive once", "credit": True}]}]}]})
    for hidden in ("Still being written", "Drafted by a session", "R-1042", "6301", "session", "owner", "source",
                   '"ref"', '"id"', "draft", "position"):
        assert hidden not in r.text, hidden

    news.who.as_("admin")
    assert _publish(news, THIS).status_code == 200
    news.who.as_("member")
    body = news.client.get(MEMBERS).json()
    assert (body["latest"], [w["week"] for w in body["weeks"]]) == (THIS, [THIS, LAST])           # newest first
    assert [i for g in body["weeks"][0]["groups"] for i in g["items"]] == [
        {"line": "Still being written", "credit": False}, {"line": "Drafted by a session", "credit": True}]
    assert "R-1042" not in json.dumps(body)

    # A published week whose lines were all deleted is not shown, and at most 26 weeks are sent.
    _sql("DELETE FROM whats_new_entries WHERE week = ?", (THIS,))
    assert news.client.get(MEMBERS).json()["latest"] == LAST
    monday = datetime(2026, 12, 14)
    for n in range(1, 31):
        week = (monday - timedelta(days=7 * n)).date().isoformat()
        _sql("INSERT INTO whats_new_weeks (week, status, published_at) VALUES (?, 'published', ?)", (week, STAMP))
        _sql("INSERT INTO whats_new_entries (id, week, grp, line) VALUES (?, ?, 'new', ?)", (f"old-{n}", week, f"Older news {n}"))
    weeks = [w["week"] for w in news.client.get(MEMBERS).json()["weeks"]]
    assert len(weeks) == 26 == svc.MEMBER_WEEKS and weeks == sorted(weeks, reverse=True) and weeks[0] == LAST


def test_groups_keep_their_order_and_empty_groups_are_left_out(news):
    first = _add(news, grp="fixed", line="Fixed one")
    _add(news, grp="new", line="New one")
    second = _add(news, grp="fixed", line="Fixed two")
    third = _add(news, grp="fixed", line="Fixed three")
    assert [(e["grp"], e["position"]) for e in (first, second, third)] == [("fixed", 0), ("fixed", 1), ("fixed", 2)]
    _publish(news)
    groups = lambda: [(g["key"], g["label"], [i["line"] for i in g["items"]])               # noqa: E731
                      for g in news.client.get(MEMBERS).json()["weeks"][0]["groups"]]
    assert groups() == [("new", "New", ["New one"]), ("fixed", "Fixed", ["Fixed one", "Fixed two", "Fixed three"])]

    # A line the owner moves to another group goes to that group's end; a place he gives is kept.
    moved = news.client.patch(f"{ADMIN}/entries/{first['id']}", json={"grp": "improved"}).json()
    assert (moved["grp"], moved["position"], moved["line"]) == ("improved", 0, "Fixed one")
    assert news.client.patch(f"{ADMIN}/entries/{third['id']}", json={"position": 0}).json()["position"] == 0
    assert groups() == [("new", "New", ["New one"]), ("improved", "Improved", ["Fixed one"]),
                        ("fixed", "Fixed", ["Fixed three", "Fixed two"])]
    assert news.client.patch(f"{ADMIN}/entries/{second['id']}", json={"credit": True}).json()["credit"] is True
    assert _said(news.client.delete(f"{ADMIN}/entries/{second['id']}")) == (200, {"ok": True})
    assert _said(news.client.delete(f"{ADMIN}/entries/{second['id']}")) == (404, {"detail": "Line not found"})
    assert groups()[-1] == ("fixed", "Fixed", ["Fixed three"])


def test_a_member_without_a_plan_can_read_it(news):
    _add(news)
    _publish(news)
    news.who.as_("member")
    assert _all("SELECT COUNT(*) AS n FROM subscriptions WHERE user_id = ?", (news.who.member["id"],))[0]["n"] == 0
    r = news.client.get(MEMBERS)
    assert r.status_code == 200 and r.json()["latest"] == THIS
    app.dependency_overrides.clear()
    assert news.client.get(MEMBERS).status_code == 401                      # signed out is another matter


# ── The owner's editor ───────────────────────────────────────────────────────

def test_the_editor_shows_this_week_first_even_when_it_is_empty(news):
    empty = {"week": THIS, "label": "Week of December 21", "status": "draft", "published_at": None,
             "discord_at": None, "entries": []}
    assert _plain(news.client.get(ADMIN)) == (200, {"this_week": THIS, "discord_ready": False, "weeks": [empty]})
    assert _week_row() is None                                              # looking stores nothing
    entry = _add(news, credit=True)
    assert entry == {"id": entry["id"], "grp": "fixed", "line": LINE, "credit": True, "source": "owner", "ref": "",
                     "position": 0}
    monday = datetime(2026, 12, 21)
    for n in range(1, 16):
        _add(news, week=(monday - timedelta(days=7 * n)).date().isoformat(), line=f"Older news {n}")
    body = news.client.get(ADMIN).json()
    weeks = [w["week"] for w in body["weeks"]]
    assert weeks[0] == THIS and len(weeks) == 13 and weeks[1:] == sorted(weeks[1:], reverse=True)
    assert _no_stamp(body["weeks"][0]) == {**empty, "entries": [entry]}
    news.room()
    assert news.client.get(ADMIN).json()["discord_ready"] is True          # read when the route runs


def test_publish_needs_lines(news):
    assert _said(_publish(news)) == (404, {"detail": "Week not found"})
    entry = _add(news)
    news.client.delete(f"{ADMIN}/entries/{entry['id']}")
    assert _said(_publish(news)) == (400, {"detail": "Nothing to publish"})
    assert _said(_publish(news, "2026-12-22")) == (400, {"detail": "Bad week"})
    assert _week_row()["status"] == "draft" and news.posts == []
    assert _all("SELECT COUNT(*) AS n FROM activity_log WHERE action = 'whats_new_published'")[0]["n"] == 0


def test_publish_without_the_tick_posts_nothing(news):
    news.room()
    entry = _add(news)
    for body in ({"discord": False}, {}, {"discord": "true"}, {"discord": 1}, {"discord": None}, {"discord": [True]}):
        r = _publish(news, **body)
        assert _plain(r) == (200, {"ok": True, "discord": "skipped", "week": {
            "week": THIS, "label": "Week of December 21", "status": "published", "published_at": STAMP,
            "discord_at": None, "entries": [entry]}}), body
    assert news.posts == [] and news.pings == [] and news.emails == [] and news.pushes == []
    logged = _all("SELECT user_id, details FROM activity_log WHERE action = 'whats_new_published' ORDER BY rowid")
    assert logged[0] == {"user_id": news.who.admin["id"], "details": f"week={THIS}, discord=skipped"}
    # published_at is the FIRST time it was published.
    _sql("UPDATE whats_new_weeks SET published_at = '2026-12-22 09:00:00' WHERE week = ?", (THIS,))
    assert _publish(news).json()["week"]["published_at"] == "2026-12-22 09:00:00"


def test_publish_with_the_tick_posts_once_with_mentions_off(news):
    news.room()
    marks = "Read [this](https://evil.test) **now** <#123>"
    _add(news, grp="new", line=marks)
    _add(news, grp="new", line="A second new thing")
    _add(news, grp="fixed", line=LINE, credit=True)
    r = _publish(news, discord=True)
    assert r.status_code == 200 and r.json()["discord"] == "posted"
    assert r.json()["week"]["discord_at"] == STAMP and _week_row()["discord_at"] == STAMP
    content = "\n".join([
        HEAD, "**New**",
        BULLET + " Read \\[this\\](https:" + ZWSP + "//evil.test) \\*\\*now\\*\\* \\<\\#123\\>",
        BULLET + " A second new thing",
        "**Fixed**", BULLET + " " + LINE + " (from a member's report)", FOOT])
    assert news.posts == [(ROOM, {"json": {"username": "UCT Intelligence", "content": content,
                                           "allowed_mentions": {"parse": []}},
                                  "timeout": 10, "allow_redirects": False})]
    logged = _all("SELECT details FROM activity_log WHERE action = 'whats_new_published'")
    assert logged == [{"details": f"week={THIS}, discord=posted"}]
    assert news.pings == [] and news.emails == [] and news.pushes == []    # ONE post, and nothing else goes out

    # Publishing again, tick and all, never posts twice.
    assert _publish(news, discord=True).json()["discord"] == "already" and len(news.posts) == 1


def test_no_mark_in_a_line_changes_how_the_post_reads(news):
    line = "*b* _i_ ~~s~~ ||sp|| " + TICK + "code" + TICK + " # head > quote - item <t:1700000000> <:e:1> [x](y)"
    text = svc.post_text(THIS, [{"grp": "improved", "line": line, "credit": 0}], BASE, FIXED)
    body = text.split("\n")[2]
    assert body.startswith(BULLET + " ")
    assert not re.search(r"(?<!\\)[*_~|" + TICK + r"#><\[\]-]", body[2:])  # every mark has its backslash
    assert body[2:].replace("\\", "") == line                               # and the words are the same
    assert text.split("\n")[:2] == [HEAD, "**Improved**"] and text.split("\n")[-1] == FOOT


def test_a_failed_post_keeps_the_week_published_and_can_be_retried(news, caplog):
    caplog.set_level(logging.DEBUG)
    news.room()
    _add(news)
    news.answers[:] = [500]
    r = _publish(news, discord=True)
    assert (r.status_code, r.json()["discord"]) == (200, "failed")          # the publish stands
    assert (r.json()["week"]["status"], r.json()["week"]["discord_at"]) == ("published", None)
    assert _week_row() == {"week": THIS, "status": "published", "published_at": STAMP, "discord_at": None}
    news.who.as_("member")
    assert news.client.get(MEMBERS).json()["latest"] == THIS                # members see it all the same
    news.who.as_("admin")

    # The room could not be reached at all (the request never left), in an error that names the room.
    news.answers[:] = [svc.requests.exceptions.ConnectTimeout(f"could not reach {ROOM}")]
    assert _said(news.client.post(f"{ADMIN}/weeks/{THIS}/discord")) == (200, {"discord": "failed"})
    assert _week_row()["discord_at"] is None
    assert ROOM not in caplog.text and "made-up-room" not in caplog.text    # the room's address is never logged
    assert "ConnectTimeout" in caplog.text

    news.answers[:] = [204]
    assert _said(news.client.post(f"{ADMIN}/weeks/{THIS}/discord")) == (200, {"discord": "posted"})
    assert _week_row()["discord_at"] == STAMP and len(news.posts) == 3
    logged = _all("SELECT details FROM activity_log WHERE action = 'whats_new_discord_post' ORDER BY rowid")
    assert logged == [{"details": f"week={THIS}, discord=failed"}, {"details": f"week={THIS}, discord=posted"}]


def test_a_second_post_is_refused(news):
    news.room()
    _add(news)
    again = lambda week=THIS: _said(news.client.post(f"{ADMIN}/weeks/{week}/discord"))   # noqa: E731
    assert again() == (400, {"detail": "Publish the week first"})
    assert again(NEXT) == (404, {"detail": "Week not found"}) and again("someday") == (400, {"detail": "Bad week"})
    assert _publish(news, discord=True).json()["discord"] == "posted"
    assert again() == (409, {"detail": "Already posted in Discord"})
    assert len(news.posts) == 1

    # Two presses at once: the week is taken before the post goes out, so the second one posts nothing.
    _add(news, week=NEXT)
    _publish(news, NEXT)
    inner = []
    real = svc.requests.post

    def press_again_while_posting(url, **kw):
        inner.append(svc.publish(NEXT, True, _stamp(NEXT))["discord"])
        return real(url, **kw)
    svc.requests.post = press_again_while_posting
    try:
        assert again(NEXT) == (200, {"discord": "posted"})
    finally:
        svc.requests.post = real
    assert inner == ["already"] and len(news.posts) == 2


def test_blank_webhook_is_not_set_up(news):
    _add(news)
    for blank in (None, "", "   "):
        if blank is not None:
            news.room(blank)
        assert news.client.get(ADMIN).json()["discord_ready"] is False
        r = _publish(news, discord=True)
        assert (r.status_code, r.json()["discord"]) == (200, "not_set_up")
        assert (r.json()["week"]["status"], r.json()["week"]["discord_at"]) == ("published", None)
        assert _said(news.client.post(f"{ADMIN}/weeks/{THIS}/discord")) == (200, {"discord": "not_set_up"})
    assert news.posts == []
    news.room()                                                             # set later: the next press reads it
    assert _said(news.client.post(f"{ADMIN}/weeks/{THIS}/discord")) == (200, {"discord": "posted"})
    assert [url for url, _ in news.posts] == [ROOM]


def test_the_post_is_cut_to_2000_by_whole_lines(news):
    entries = [{"grp": ("new", "improved", "fixed")[n % 3], "line": f"{n:02d} " + "word " * 31, "credit": n % 2}
               for n in range(30)]
    for e in entries:
        e["line"] = e["line"].strip()
    text = svc.post_text(THIS, entries, BASE, FIXED)
    lines = text.split("\n")
    assert len(text) <= 2000 == svc.POST_MAX
    assert lines[0] == HEAD and lines[-2:] == ["More in the app.", FOOT]
    whole = {BULLET + " " + e["line"] + (" (from a member's report)" if e["credit"] else "") for e in entries}
    headings = {"**New**", "**Improved**", "**Fixed**"}
    body = lines[1:-2]
    assert body and all(line in whole or line in headings for line in body)             # never half a line
    assert all(body[i + 1] in whole for i, line in enumerate(body[:-1]) if line in headings)
    assert body[-1] in whole                                                # no heading is left with nothing under it
    assert len(body) < 33                                                   # and something really was left out
    # One more whole line would not have fitted.
    assert len(text) + 1 + min(len(w) for w in whole) > 2000 or len([b for b in body if b in whole]) == 30
    short = svc.post_text(THIS, entries[:3], BASE, FIXED)
    assert "More in the app." not in short and short.split("\n")[-1] == FOOT


def test_unpublish_hides_the_week_and_keeps_discord_at(news):
    news.room()
    entry = _add(news)
    assert _publish(news, discord=True).json()["discord"] == "posted"
    _sql("UPDATE whats_new_weeks SET published_at = '2026-12-22 09:00:00', discord_at = '2026-12-22 09:00:05' WHERE week = ?", (THIS,))
    r = news.client.post(f"{ADMIN}/weeks/{THIS}/unpublish")
    assert _plain(r) == (200, {"ok": True, "week": {
        "week": THIS, "label": "Week of December 21", "status": "draft", "published_at": "2026-12-22 09:00:00",
        "discord_at": "2026-12-22 09:00:05", "entries": [entry]}})
    news.who.as_("member")
    assert news.client.get(MEMBERS).json() == {"latest": None, "weeks": []}
    news.who.as_("admin")
    again = _publish(news, discord=True).json()                             # published again: it is not posted twice
    assert (again["discord"], again["week"]["published_at"], again["week"]["discord_at"]) == (
        "already", "2026-12-22 09:00:00", "2026-12-22 09:00:05")
    assert len(news.posts) == 1
    assert _said(news.client.post(f"{ADMIN}/weeks/{NEXT}/unpublish")) == (404, {"detail": "Week not found"})
    assert _said(news.client.post(f"{ADMIN}/weeks/someday/unpublish")) == (400, {"detail": "Bad week"})
    assert _all("SELECT details FROM activity_log WHERE action = 'whats_new_unpublished'") == [{"details": f"week={THIS}"}]


# ── Publish sends only what the owner read (review finding 1) ────────────────

WEEK_CHANGED = (409, {"detail": "This week changed since you last read it. Read it again, then publish."})


def test_publish_refuses_a_week_that_changed_since_the_owner_read_it(news):
    """The case the reviewer ran: he adds one line and reads the week, a session drafts a second line, and he
    presses Publish on what his screen holds. Nothing is published and nothing is posted."""
    news.room()
    _add(news)
    read = _editor_week(news)                                               # what his screen holds: one line
    assert news.draft(grp="new", line="A session drafted this after he read").status_code == 200
    answer = _said(_publish(news, discord=True, stamp=read.get("stamp")))
    news.who.as_("member")
    members = news.client.get(MEMBERS).json()
    news.who.as_("admin")
    seen = {"answer": answer, "status": _week_row()["status"], "members": members, "posts": len(news.posts),
            "logged": _all("SELECT COUNT(*) AS n FROM activity_log WHERE action = 'whats_new_published'")[0]["n"]}
    assert seen == {"answer": WEEK_CHANGED, "status": "draft", "members": {"latest": None, "weeks": []}, "posts": 0,
                    "logged": 0}
    # He reads again, sees both lines, and the same press goes through with both.
    again = _publish(news, discord=True, stamp=_editor_week(news)["stamp"])
    assert (again.status_code, again.json()["discord"], len(again.json()["week"]["entries"])) == (200, "posted", 2)
    assert "A session drafted this after he read" in news.posts[0][1]["json"]["content"]


def test_a_publish_without_the_stamp_of_the_week_is_refused(news):
    _add(news)
    _add(news, week=NEXT, line="Next week's line")
    bodies = {"no stamp": {"discord": False}, "nothing at all": {}, "an empty one": {"stamp": ""}, "a number": {"stamp": 7},
              "a list": {"stamp": ["x"]}, "another week's": {"stamp": _stamp(NEXT) or "none"},
              "the right one with a space": {"stamp": f" {_stamp()}"}}
    seen = {name: _said(news.client.post(f"{ADMIN}/weeks/{THIS}/publish", json=body)) for name, body in bodies.items()}
    seen["status"] = _week_row()["status"]
    assert seen == {**{name: WEEK_CHANGED for name in bodies}, "status": "draft"}


def test_the_stamp_follows_every_change_to_the_lines(news):
    """An add, an edit, a credit change, a move to another group, a move inside a group and a delete each give the
    week another stamp. Reading changes nothing, and what a publish answers carries the stamp of what went out."""
    patch = lambda entry, **body: news.client.patch(f"{ADMIN}/entries/{entry['id']}", json=body)   # noqa: E731
    stamps = [_stamp()]                                                     # a week with no lines has one too
    first = _add(news)
    stamps.append(_stamp())
    second = _add(news, grp="new", line="A second line")
    stamps.append(_stamp())
    for change in ({"line": "The chart keeps its place better"}, {"credit": True}, {"grp": "new"}, {"position": 0}):
        assert patch(first, **change).status_code == 200
        stamps.append(_stamp())
    news.client.delete(f"{ADMIN}/entries/{second['id']}")
    stamps.append(_stamp())
    published = _publish(news).json().get("week", {}).get("stamp")
    seen = {"each is a short text": [isinstance(s, str) and 8 <= len(s) <= 64 for s in stamps],
            "how many differ": len(set(stamps)),
            "a second read": [_stamp(), _editor_week(news).get("stamp"), published] == [stamps[-1]] * 3 and stamps[-1] is not None}
    assert seen == {"each is a short text": [True] * 8, "how many differ": 8, "a second read": True}


# ── The Discord post: no answer is not a refusal (review findings 4 and 5) ───

@pytest.mark.parametrize("error", ["ReadTimeout", "ConnectionError", "ChunkedEncodingError", "RuntimeError"])
def test_a_post_discord_did_not_answer_is_unknown_and_can_be_tried_again(news, caplog, error):
    """A timeout or a broken connection after the request left: Discord may have taken the post. The answer is
    "unknown", never "failed"; the week's claim is given back, so the owner can look in the room and try again."""
    caplog.set_level(logging.DEBUG)
    news.room()
    _add(news)
    kind = getattr(svc.requests.exceptions, error, RuntimeError)
    news.answers[:] = [kind(f"no answer from {ROOM}")]
    first = _publish(news, discord=True)
    after_publish = (_week_row()["status"], _week_row()["discord_at"])
    again = _said(news.client.post(f"{ADMIN}/weeks/{THIS}/discord"))
    seen = {"publish": (first.status_code, first.json()["discord"]), "week": after_publish, "again": again,
            "the room in the log": ROOM in caplog.text or "made-up-room" in caplog.text,
            "the kind of error in the log": error in caplog.text,
            "logged": [row["details"] for row in _all(
                "SELECT details FROM activity_log WHERE action IN ('whats_new_published', 'whats_new_discord_post')"
                " ORDER BY rowid")]}
    assert seen == {"publish": (200, "unknown"), "week": ("published", None), "again": (200, {"discord": "unknown"}),
                    "the room in the log": False, "the kind of error in the log": True,
                    "logged": [f"week={THIS}, discord=unknown"] * 2}
    news.answers[:] = [204]                                                 # the claim was given back: it can go
    assert _said(news.client.post(f"{ADMIN}/weeks/{THIS}/discord")) == (200, {"discord": "posted"})


@pytest.mark.parametrize("answer", [400, 404, 429, 500, "ConnectTimeout", "InvalidURL", "MissingSchema"])
def test_a_clear_refusal_or_a_request_that_never_left_stays_failed(news, answer):
    news.room()
    _add(news)
    news.answers[:] = [answer if isinstance(answer, int) else getattr(svc.requests.exceptions, answer)("no")]
    r = _publish(news, discord=True)
    assert (r.status_code, r.json()["discord"], _week_row()["discord_at"]) == (200, "failed", None)


# ── Who the owner's routes refuse ────────────────────────────────────────────

def _owner_calls(news, entry_id):
    """Every owner route that changes something: (name, call)."""
    c = news.client
    return [
        ("add", lambda: c.post(ADMIN + "/entries", json={"week": THIS, "grp": "new", "line": "Another line"})),
        ("change", lambda: c.patch(f"{ADMIN}/entries/{entry_id}", json={"line": "Changed by somebody"})),
        ("delete", lambda: c.delete(f"{ADMIN}/entries/{entry_id}")),
        ("publish", lambda: c.post(f"{ADMIN}/weeks/{THIS}/publish", json={"discord": True})),
        ("discord", lambda: c.post(f"{ADMIN}/weeks/{THIS}/discord")),
        ("unpublish", lambda: c.post(f"{ADMIN}/weeks/{THIS}/unpublish")),
    ]


def test_the_smoke_account_cannot_publish(news):
    news.room()
    entry = _add(news)
    before = (_week_row(), _lines())
    news.who.as_("smoke")
    said = {name: _said(call()) for name, call in _owner_calls(news, entry["id"])}
    cannot_publish = (403, {"detail": "The smoke account cannot publish"})
    cannot_write = (403, {"detail": "The smoke account cannot change What's new"})
    assert said == {"add": cannot_write, "change": cannot_write, "delete": cannot_write,
                    "publish": cannot_publish, "discord": cannot_publish, "unpublish": cannot_publish}
    assert (_week_row(), _lines()) == before and news.posts == []
    assert news.client.get(ADMIN).status_code == 200                        # it may look: product news only
    # ...and a published week stays published when it asks to hide it.
    news.who.as_("admin")
    _publish(news)
    news.who.as_("smoke")
    assert _said(news.client.post(f"{ADMIN}/weeks/{THIS}/unpublish")) == cannot_publish
    assert _week_row()["status"] == "published"


def test_admin_routes_refuse_a_member(news):
    news.room()
    entry = _add(news)
    before = (_week_row(), _lines())
    news.who.as_("member")
    calls = [("look", lambda: news.client.get(ADMIN))] + _owner_calls(news, entry["id"])
    assert {name: _said(call()) for name, call in calls} == {
        name: (403, {"detail": "Admin access required"}) for name, _ in calls}
    app.dependency_overrides.clear()                                        # and nobody at all
    assert {call().status_code for _, call in calls} == {401}
    assert (_week_row(), _lines()) == before and news.posts == []


def test_the_owners_routes_take_a_json_object_or_nothing(news):
    news.room()
    entry = _add(news)
    c, plain = news.client, {"Content-Type": "text/plain"}
    line = json.dumps({"week": THIS, "grp": "new", "line": "Sent as plain text"})
    refused = [
        c.post(ADMIN + "/entries", content=line, headers=plain), c.post(ADMIN + "/entries"),
        c.post(ADMIN + "/entries", json=[{"week": THIS}]), c.post(ADMIN + "/entries", data={"week": THIS}),
        c.patch(f"{ADMIN}/entries/{entry['id']}", content='{"line": "Sent as plain text"}', headers=plain),
        c.patch(f"{ADMIN}/entries/{entry['id']}"), c.patch(f"{ADMIN}/entries/{entry['id']}", json=["x"]),
        c.post(f"{ADMIN}/weeks/{THIS}/publish", content='{"discord": true}', headers=plain),
        c.post(f"{ADMIN}/weeks/{THIS}/publish"), c.post(f"{ADMIN}/weeks/{THIS}/publish", data={"discord": "true"}),
        c.post(f"{ADMIN}/weeks/{THIS}/publish", json=[True]),
        # The three that carry nothing: no body or a JSON object, and nothing else.
        c.post(f"{ADMIN}/weeks/{THIS}/unpublish", content="x=1", headers=plain),
        c.post(f"{ADMIN}/weeks/{THIS}/unpublish", data={"x": "1"}), c.post(f"{ADMIN}/weeks/{THIS}/unpublish", json=[1]),
        c.post(f"{ADMIN}/weeks/{THIS}/discord", data={"x": "1"}), c.post(f"{ADMIN}/weeks/{THIS}/discord", json="go"),
        c.post(f"{ADMIN}/weeks/{THIS}/discord", content="{not json", headers={"Content-Type": "application/json"}),
        c.request("DELETE", f"{ADMIN}/entries/{entry['id']}", data={"x": "1"}),
        c.request("DELETE", f"{ADMIN}/entries/{entry['id']}", content="x", headers=plain),
    ]
    assert [r.status_code for r in refused] == [422] * len(refused)
    assert _week_row()["status"] == "draft" and [e["line"] for e in _lines()] == [LINE] and news.posts == []
    # The control: what the screen sends is taken.
    assert _publish(news, discord=False).status_code == 200
    assert c.post(f"{ADMIN}/weeks/{THIS}/unpublish", json={}).status_code == 200
    assert _publish(news).status_code == 200
    assert c.post(f"{ADMIN}/weeks/{THIS}/unpublish").status_code == 200
    assert c.request("DELETE", f"{ADMIN}/entries/{entry['id']}", json={}).status_code == 200


# ── The machine door ─────────────────────────────────────────────────────────

DOOR_ROUTES = [("get", "/drafts", None), ("post", "/drafts", {"grp": "fixed", "line": LINE}),
               ("delete", "/drafts/{id}", None)]


@pytest.mark.parametrize("method,path,body", DOOR_ROUTES)
def test_the_door_needs_the_bearer(news, monkeypatch, method, path, body):
    drafted = news.draft(grp="new", line="A session wrote this").json()["entry"]
    before = _lines()
    url = DOOR + path.format(id=drafted["id"])
    call = lambda headers, **kw: getattr(news.client, method)(url, headers=headers, **(kw or ({"json": body} if body else {})))   # noqa: E731
    refused = (401, {"detail": "worker credential required"})

    for headers in ({}, {"Authorization": "Bearer wrong"}, {"Authorization": OPAQUE}, {"Authorization": f"Bearer {OPAQUE}x"},
                    {"Authorization": f"Bearer {OPAQUE[:-1]}"}, {"Authorization": f"Basic {OPAQUE}"}):
        r = call(headers)
        assert _said(r) == refused, headers
        assert OPAQUE not in r.text and "A session wrote this" not in r.text
    # 401 comes BEFORE the body is read: a body that is not JSON, with no credential, is not a 422 or a 400.
    if method == "post":
        for raw in (b"{not json", b"[1, 2", b"\xff\xfe", b"x" * 20000):
            r = news.client.post(url, headers={"Authorization": "Bearer wrong", "Content-Type": "application/json"}, content=raw)
            assert _said(r) == refused, raw[:12]
    # The owner's session is not the credential.
    news.who.as_("admin")
    assert _said(call({})) == refused
    # Unset, the door fails CLOSED, for yesterday's words and for an empty bearer alike.
    monkeypatch.setenv("PUSH_SECRET", "")
    assert _said(call({"Authorization": "Bearer "})) == refused and _said(call(news.bearer)) == refused
    monkeypatch.delenv("PUSH_SECRET")
    assert _said(call(news.bearer)) == refused
    assert _lines() == before


def test_the_door_reads_no_body_before_the_guard_and_uses_the_one_guard():
    door = [r for r in app.routes if getattr(r, "path", "").startswith(DOOR)]
    assert sorted((sorted(r.methods)[0], r.path) for r in door) == [
        ("DELETE", DOOR + "/drafts/{entry_id}"), ("GET", DOOR + "/drafts"), ("POST", DOOR + "/drafts")]
    for route in door:
        assert route.body_field is None, route.path                         # no route declares a body
        guards = [d.call for d in route.dependant.dependencies]
        assert indicator_support.require_push_secret in guards, route.path  # the SAME function object
        assert require_admin not in guards and get_current_user not in guards
    assert router.require_push_secret is indicator_support.require_push_secret
    # The body reader itself stands behind the guard.
    [post] = [r for r in door if "POST" in r.methods]
    [reader] = [d for d in post.dependant.dependencies if d.call is router._door_body]
    assert [d.call for d in reader.dependencies] == [indicator_support.require_push_secret]


def test_the_door_drafts_into_this_week_or_the_next(news):
    r = news.draft(grp="fixed", line=f"  {LINE}  ", credit=True, ref="R-1042")
    assert r.status_code == 200
    entry = r.json()["entry"]
    assert r.json() == {"entry": entry, "week": THIS, "created": True, "moved": False}
    assert entry == {"id": entry["id"], "grp": "fixed", "line": LINE, "credit": True, "source": "session", "ref": "R-1042"}
    assert list(entry) == DOOR_ENTRY_KEYS
    # The same group and line again, whatever its capitals: the line that is there comes back.
    same = news.draft(grp="fixed", line=LINE.upper(), ref="something else").json()
    assert same == {"entry": entry, "week": THIS, "created": False, "moved": False}
    assert news.draft(grp="new", line=LINE).json()["created"] is True       # another group is another line
    assert len(_lines()) == 2

    # What else a body carries is not read: a session cannot call itself the owner or publish by asking.
    sneaky = news.draft(grp="improved", line="Faster screens", source="owner", status="published", position=0,
                        published_at=STAMP, discord=True).json()
    assert sneaky["entry"]["source"] == "session" and _week_row()["status"] == "draft"
    assert _said(news.drafts()) == (200, {"this_week": THIS, "weeks": [{"week": THIS, "status": "draft", "entries": [
        news.draft(grp="new", line=LINE).json()["entry"], sneaky["entry"], entry]}]})

    # This week is published: a line with no week goes to the next one, and says so.
    svc.publish(THIS, False, _stamp())
    moved = news.draft(grp="fixed", line="Alerts arrive once").json()
    assert (moved["week"], moved["created"], moved["moved"]) == (NEXT, True, True)
    assert news.draft(grp="fixed", line="Sorting is kept", week=NEXT).json()["moved"] is False     # a week it named
    assert [w["week"] for w in news.drafts().json()["weeks"]] == [NEXT]     # a published week is not a draft
    assert _week_row(NEXT)["status"] == "draft" and news.posts == []
    # Nobody but the owner has seen any of it: a drafted line waits for his press.
    news.who.as_("member")
    shown = json.dumps(news.client.get(MEMBERS).json())
    assert "Alerts arrive once" not in shown and "Sorting is kept" not in shown and "R-1042" not in shown


def test_a_line_with_no_week_goes_past_every_published_week_and_is_never_stuck(news):
    """The dead end of 2026-12-28: this week AND next week published (he published next week early), and a line
    with no week was refused until Monday. It goes to the first week that is not published."""
    weeks = [THIS, NEXT, "2027-01-04", "2027-01-11", "2027-01-18"]
    news.who.as_("admin")
    for at, week in enumerate(weeks[:2]):
        assert news.client.post(f"{ADMIN}/entries", json={"week": week, "grp": "new", "line": f"Owner line {at}"}).status_code == 200
        svc.publish(week, False, _stamp(week))
    moved = news.draft(grp="fixed", line="Alerts arrive once").json()
    assert (moved["week"], moved["created"], moved["moved"]) == (weeks[2], True, True)
    assert _week_row(weeks[2])["status"] == "draft" and news.posts == []
    # the owner's editor lists that week, so he can read the line and publish it
    assert weeks[2] in [w["week"] for w in svc.admin_view()["weeks"]]
    # a week it NAMES is still held to one ahead
    assert _said(news.draft(grp="fixed", line="Sorting is kept", week=weeks[2])) == (400, {"detail": "Bad week"})
    # and it does not walk without end: four weeks ahead all published is the one refusal left
    for week in weeks[2:]:
        if _week_row(week) is None:
            news.who.as_("admin")
            assert news.client.post(f"{ADMIN}/entries", json={"week": week, "grp": "new", "line": "Owner line"}).status_code == 200
        svc.publish(week, False, _stamp(week))
    assert _said(news.draft(grp="fixed", line="One more")) == (409, {"detail": "That week is published"})


def test_the_door_refuses_a_published_week(news):
    _add(news)
    _publish(news)
    assert _said(news.draft(grp="fixed", line="Alerts arrive once", week=THIS)) == (409, {"detail": "That week is published"})
    for week in ("2026-12-22", "2026-11-16", "2027-01-11", "soon", 20261221, ["2026-12-21"]):   # not a Monday, or not near
        assert _said(news.draft(grp="fixed", line="Alerts arrive once", week=week)) == (400, {"detail": "Bad week"}), week
    assert [e["line"] for e in _lines()] == [LINE] and _week_row()["status"] == "published"
    assert _said(news.draft(grp="fixed", line="Alerts arrive once", week="2026-11-23"))[0] == 200   # four weeks back is near


def test_the_door_refuses_an_address_and_a_link(news):
    override, isolate, separator = chr(0x202E), chr(0x2066), chr(0x2029)
    link = (400, {"detail": "A drafted line cannot carry a link"})
    for line in ("See http://dash.test", "See HTTPS://dash.test/help", "Look at www.dash.test", "Open ftp://files.test",
                 "now with http2 support", "go to WWW.dash.test"):
        assert _said(news.draft(grp="fixed", line=line)) == link, line
    for line in ("Mail m@local.dev", "@everyone it is fixed", "thanks <@4001>"):
        assert _said(news.draft(grp="fixed", line=line)) == (400, LINE_ADDRESS), line
    for line in ("ab", "x" * 161, None, 7, {"text": LINE}):
        assert _said(news.draft(grp="fixed", line=line)) == (400, LINE_LENGTH), line
    assert _said(news.draft(grp="bugs", line=LINE)) == (400, {"detail": "Unknown group"})
    assert _said(news.draft(line=LINE)) == (400, {"detail": "Unknown group"})
    assert _said(news.draft(grp="fixed", line=LINE, credit="yes")) == (400, {"detail": "credit must be true or false"})
    # The private note is a text field too: capped, cleaned, and never an address or a link.
    note = lambda ref: _said(news.draft(grp="fixed", line=LINE, ref=ref))               # noqa: E731
    assert note("x" * 41) == (400, {"detail": "A note can be at most 40 characters"})
    assert note(41) == note(["R-1042"]) == (400, {"detail": "A note can be at most 40 characters"})
    assert note("ask m@local.dev") == (400, {"detail": "A note cannot carry an address or a mention"})
    for ref in ("https://github.test/pull/1", "see www.github.test", "PR at http://x"):
        assert note(ref) == (400, {"detail": "A note cannot carry a link"}), ref
    assert _lines() == []                                                   # nothing refused was stored
    for raw in (b"{not json", b"", b"[]", b'"a line"', b"7"):               # with the bearer, a bad body is told why
        r = news.client.post(DOOR + "/drafts", headers={**news.bearer, "Content-Type": "application/json"}, content=raw)
        assert _said(r) == (400, {"detail": "Unknown group"}), raw
    assert news.client.post(DOOR + "/drafts", headers=news.bearer, content=b"x" * 9000).status_code == 413

    # What is stored is on one line, with nothing unseen in it.
    stored = news.draft(grp="fixed", line="Charts" + override + " load\n" + isolate + "faster\x00" + separator + "now",
                        ref=" R-1042" + override + "\n PR 6301 ").json()["entry"]
    assert (stored["line"], stored["ref"]) == ("Charts load faster now", "R-1042 PR 6301")
    assert len(news.draft(grp="new", line=LINE, ref="x" * 40).json()["entry"]["ref"]) == 40


def test_the_door_has_no_publish_route(news):
    news.room()
    news.draft(grp="fixed", line=LINE)
    behind = sorted((m, r.path) for r in app.routes if getattr(r, "path", "").startswith("/api/internal/whats-new")
                    for m in r.methods)
    assert behind == [("DELETE", DOOR + "/drafts/{entry_id}"), ("GET", DOOR + "/drafts"), ("POST", DOOR + "/drafts")]
    app.dependency_overrides.clear()                                        # the bearer alone: nobody is signed in
    c, b = news.client, news.bearer
    owners = [c.post(f"{ADMIN}/weeks/{THIS}/publish", headers=b, json={"discord": True}),
              c.post(f"{ADMIN}/weeks/{THIS}/discord", headers=b), c.post(f"{ADMIN}/weeks/{THIS}/unpublish", headers=b),
              c.post(ADMIN + "/entries", headers=b, json={"week": THIS, "grp": "new", "line": "By the bearer"}),
              c.get(ADMIN, headers=b), c.get(MEMBERS, headers=b)]
    assert [r.status_code for r in owners] == [401] * 6                     # the credential is not a person
    guesses = [c.post(f"{DOOR}/weeks/{THIS}/publish", headers=b, json={"discord": True}),
               c.post(f"{DOOR}/weeks/{THIS}/discord", headers=b), c.post(f"{DOOR}/weeks/{THIS}/unpublish", headers=b),
               c.post(f"{DOOR}/publish", headers=b, json={"week": THIS}), c.post(f"{DOOR}/drafts/publish", headers=b),
               c.put(f"{DOOR}/drafts", headers=b, json={"status": "published"}),
               c.patch(f"{DOOR}/drafts", headers=b, json={"status": "published"})]
    assert {r.status_code for r in guesses} <= {404, 405}
    assert _week_row() == {"week": THIS, "status": "draft", "published_at": None, "discord_at": None}
    assert news.posts == [] and news.pings == [] and news.emails == [] and news.pushes == []


def test_the_door_removes_only_a_sessions_own_draft(news):
    mine = news.draft(grp="fixed", line="A session wrote this").json()["entry"]
    his = _add(news, line="The owner wrote this")
    only = (409, {"detail": "Only a session's own draft in an unpublished week can be removed"})
    assert _said(news.undraft(his["id"])) == only
    assert _said(news.undraft("no-such-line")) == _said(news.undraft("x" * 300)) == (404, {"detail": "Line not found"})
    _publish(news)
    assert _said(news.undraft(mine["id"])) == only                          # its week is published now
    assert len(_lines()) == 2
    news.client.post(f"{ADMIN}/weeks/{THIS}/unpublish")
    assert _said(news.undraft(mine["id"])) == (200, {"ok": True})
    assert [e["line"] for e in _lines()] == ["The owner wrote this"]
    assert _said(news.undraft(mine["id"])) == (404, {"detail": "Line not found"})


def test_a_line_the_owner_edited_is_his_and_a_session_cannot_remove_it(news):
    """The owner changes a session's draft (its text, its group or its credit): the line is his from then on.
    Moving it up or down, or saving it as it was, leaves it the session's."""
    only = (409, {"detail": "Only a session's own draft in an unpublished week can be removed"})
    gone = (200, {"ok": True})
    names = ("text", "group", "credit", "place", "saved as it was", "untouched")
    drafted = {name: news.draft(grp="fixed", line=f"A session wrote the {name} line").json()["entry"] for name in names}
    changes = {"text": {"line": "The owner reworded this"}, "group": {"grp": "new"}, "credit": {"credit": True},
               "place": {"position": 7},
               "saved as it was": {"line": drafted["saved as it was"]["line"], "grp": "fixed", "credit": False}}
    seen = {}
    for name, body in changes.items():
        seen[f"source after {name}"] = news.client.patch(f"{ADMIN}/entries/{drafted[name]['id']}", json=body).json()["source"]
    for name in names:
        seen[f"removing {name}"] = _said(news.undraft(drafted[name]["id"]))
    assert seen == {
        "source after text": "owner", "source after group": "owner", "source after credit": "owner",
        "source after place": "session", "source after saved as it was": "session",
        "removing text": only, "removing group": only, "removing credit": only,
        "removing place": gone, "removing saved as it was": gone, "removing untouched": gone}
    assert sorted(e["line"] for e in _lines()) == [
        "A session wrote the credit line", "A session wrote the group line", "The owner reworded this"]


# ── Where it is mounted, and who else could publish ──────────────────────────

def test_the_routes_are_mounted_on_the_real_app():
    mounted = {(m, r.path): r for r in app.routes if hasattr(r, "methods") for m in r.methods}
    owners = [("GET", ADMIN), ("POST", ADMIN + "/entries"), ("PATCH", ADMIN + "/entries/{entry_id}"),
              ("DELETE", ADMIN + "/entries/{entry_id}"), ("POST", ADMIN + "/weeks/{week}/publish"),
              ("POST", ADMIN + "/weeks/{week}/discord"), ("POST", ADMIN + "/weeks/{week}/unpublish"),
              ("GET", "/api/auth/admin/discord-reports"), ("POST", "/api/auth/admin/discord-reports/{report_id}/mark")]
    guards = lambda key: [d.call for d in mounted[key].dependant.dependencies]          # noqa: E731
    for key in owners:
        assert key in mounted and require_admin in guards(key), key
    assert get_current_user in guards(("GET", MEMBERS)) and require_admin not in guards(("GET", MEMBERS))
    for key in (("GET", DOOR + "/drafts"), ("POST", DOOR + "/drafts"), ("DELETE", DOOR + "/drafts/{entry_id}")):
        assert indicator_support.require_push_secret in guards(key), key
    ours = {key for key in mounted if "whats-new" in key[1] or "discord-reports" in key[1]}
    assert ours == set(owners) | {("GET", MEMBERS), ("GET", DOOR + "/drafts"), ("POST", DOOR + "/drafts"),
                                  ("DELETE", DOOR + "/drafts/{entry_id}")}


def test_only_the_owners_press_publishes_or_posts(news):
    """No job and no session publishes: the service is used by its own router and, to COUNT a draft, by the
    digest. The support clock at 08:00 on a Friday leaves a drafted week a draft and posts in no room."""
    api = pathlib.Path(svc.__file__).resolve().parents[1]
    users = sorted(p.relative_to(api).as_posix() for p in api.rglob("*.py")
                   if re.search(r"\bwhats_new\b", p.read_text(encoding="utf-8")) and p.name != "whats_new.py")
    assert users == ["main.py", "services/support_digest.py"]
    digest = pathlib.Path(support_digest.__file__).read_text(encoding="utf-8")
    assert re.findall(r"whats_new\.(\w+)\(", digest) == ["draft_waiting"]
    main = (api / "main.py").read_text(encoding="utf-8")
    assert set(re.findall(r"whats_new_router\.(\w+)", main)) == {"member_router", "admin_router", "internal_router"}
    assert not re.search(r"whats_new(_router)?\.(publish|post_again|unpublish|_post_once|_send)", main + digest)

    news.room()
    news.draft(grp="fixed", line=LINE)
    friday_morning = datetime(2026, 12, 25, 13, 0, tzinfo=timezone.utc)     # 08:00 in New York
    ran = support_digest.tick(friday_morning, {})
    assert ran["digest"]["sent"] is True
    assert "What's new: 1 line drafted" in json.dumps(news.pings)           # the owner is told, in the admin room
    assert _week_row() == {"week": THIS, "status": "draft", "published_at": None, "discord_at": None}
    assert news.posts == []                                                 # and nothing went to the announcements room
