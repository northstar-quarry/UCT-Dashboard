"""Community reports (iOS app program PR-5, App Store Guideline 1.2).

Each clause below is a rail:
  * a report carries a reason CATEGORY (old clients file "other"), and the API's list of
    categories is the store's list;
  * a Floor post (a `threads` row) and a Floor comment (a `posts` row) are accepted by the one
    report door, and every report reaches the admin inbox;
  * one member is one voice: a repeat press returns the open report;
  * an item reported by UGC_AUTO_HIDE_REPORTS distinct members is HELD: gone from the feed,
    the thread view and search for members, its body kept; a moderator's "dismiss" brings it
    back as it was and "hide" removes it, and either decision closes EVERY open report on it;
  * a mentor's post is never auto-held; the knob's 0 turns auto-hide off and 1 is clamped to 2;
  * chat messages follow the same rules;
  * every report pings the ops channel with no member content or identity, and a report open
    for 20 hours pings exactly once more;
  * the community standards are versioned: agreement to an older version asks again.
"""
from __future__ import annotations

import time
import typing

import pytest
from httpx import ASGITransport, AsyncClient

BODY = '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"secret words"}]}]}'


def _member(n: str) -> dict:
    return {"id": f"u-m{n}", "email": f"m{n}@x.com", "display_name": f"M{n}",
            "role": "member", "plan": "pro", "email_verified": True}


A, B, C, D = (_member(x) for x in "abcd")
ADMIN = {"id": "u-admin", "email": "a@x.com", "display_name": "Adm",
         "role": "admin", "plan": "free", "email_verified": True}


@pytest.fixture
def env(monkeypatch, tmp_path):
    monkeypatch.setenv("COMMUNITY_DB_PATH", str(tmp_path / "community.db"))
    monkeypatch.setenv("COMMUNITY_ENABLED", "1")
    monkeypatch.setenv("COMMUNITY_CHAT_ENABLED", "1")
    monkeypatch.delenv("UGC_AUTO_HIDE_REPORTS", raising=False)
    from api.services import community_store, ugc_reports
    community_store._init_db()
    pings: list[str] = []
    monkeypatch.setattr(ugc_reports, "_ping_async", pings.append)
    monkeypatch.setattr(ugc_reports, "_is_admin", lambda uid: uid == ADMIN["id"])
    from api.main import app
    from api.middleware.auth_middleware import get_current_user, get_current_user_with_plan

    def client(user):
        app.dependency_overrides[get_current_user] = lambda: user
        app.dependency_overrides[get_current_user_with_plan] = lambda: user
        return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")

    yield {"client": client, "store": community_store, "pings": pings}
    app.dependency_overrides.clear()


async def _report(env, user, **payload):
    async with env["client"](user) as ac:
        return await ac.post("/api/community/reports", json=payload)


# ── category ─────────────────────────────────────────────────────────────────────────

def test_the_api_categories_are_the_stores_categories():
    from api.routers import community
    from api.services import community_store
    assert typing.get_args(community.ReportCategory) == community_store.REPORT_CATEGORIES


@pytest.mark.asyncio
async def test_a_report_stores_its_category_and_an_old_client_files_other(env):
    s = env["store"]
    t1 = s.create_floor_thread("u-x", "one", body=BODY)
    t2 = s.create_floor_thread("u-x", "two", body=BODY)
    assert (await _report(env, A, thread_id=t1, reason="pump", category="spam")).status_code == 200
    assert (await _report(env, A, thread_id=t2)).status_code == 200
    assert (await _report(env, B, thread_id=t2, category="made-up")).status_code == 422
    cats = {r["thread_id"]: r["category"] for r in s.list_reports("open")}
    assert cats == {t1: "spam", t2: "other"}


# ── Floor ids, the admin inbox, one voice per member ─────────────────────────────────

@pytest.mark.asyncio
async def test_a_floor_post_and_comment_reach_the_admin_inbox(env):
    s = env["store"]
    tid = s.create_floor_thread("u-x", "floor post", body=BODY)
    pid = s.create_floor_post(tid, "u-y", BODY)
    r1 = await _report(env, A, thread_id=tid, category="harassment")
    r2 = await _report(env, A, post_id=pid, category="hate", reason="slur")
    assert r1.status_code == r2.status_code == 200
    async with env["client"](ADMIN) as ac:
        inbox = (await ac.get("/api/community/admin/reports")).json()["reports"]
    got = {(r["thread_id"], r["post_id"], r["category"], r["reason"]) for r in inbox}
    assert got == {(tid, None, "harassment", ""), (None, pid, "hate", "slur")}


@pytest.mark.asyncio
async def test_a_removed_or_missing_item_cannot_be_reported(env):
    s = env["store"]
    tid = s.create_floor_thread("u-x", "gone", body=BODY)
    s.soft_delete_thread(tid)
    assert (await _report(env, A, thread_id=tid)).status_code == 404
    assert (await _report(env, A, post_id=987654)).status_code == 404
    assert (await _report(env, A)).status_code == 400


@pytest.mark.asyncio
async def test_one_member_is_one_voice(env):
    s = env["store"]
    tid = s.create_floor_thread("u-x", "t", body=BODY)
    first = (await _report(env, A, thread_id=tid)).json()["id"]
    again = (await _report(env, A, thread_id=tid, category="spam")).json()["id"]
    assert first == again
    assert s.open_reporter_count("thread", tid) == 1
    assert len(s.list_reports("open")) == 1


# ── auto-hide ────────────────────────────────────────────────────────────────────────

async def _feed_ids(env, user):
    async with env["client"](user) as ac:
        return [t["id"] for t in (await ac.get("/api/community/floor/feed")).json()["threads"]]


async def _search_ids(env, user, q):
    async with env["client"](user) as ac:
        return [t["id"] for t in (await ac.get("/api/community/floor/search",
                                               params={"q": q})).json()["threads"]]


@pytest.mark.asyncio
async def test_three_members_hold_a_post_and_dismiss_brings_it_back_unchanged(env):
    s = env["store"]
    tid = s.create_floor_thread("u-x", "pumpandump", body=BODY)
    for m in (A, B):
        await _report(env, m, thread_id=tid, category="spam")
    assert tid in await _feed_ids(env, D), "two reports must not hold it (threshold 3)"
    await _report(env, C, thread_id=tid, category="spam")
    assert tid not in await _feed_ids(env, D)
    assert tid not in await _search_ids(env, D, "pumpandump")
    async with env["client"](D) as ac:
        assert (await ac.get(f"/api/community/floor/threads/{tid}")).status_code == 404
    inbox = s.list_reports("open")
    assert len(inbox) == 3 and all(r["held"] for r in inbox)
    assert "hidden from members" in env["pings"][-1]

    async with env["client"](ADMIN) as ac:
        assert (await ac.patch(f"/api/community/admin/reports/{inbox[0]['id']}",
                               json={"action": "dismiss"})).status_code == 200
    assert tid in await _feed_ids(env, D)
    assert s.get_thread(tid)["body"] == BODY
    assert s.list_reports("open") == [] and len(s.list_reports("dismissed")) == 3


@pytest.mark.asyncio
async def test_hide_removes_a_held_comment_for_good_and_closes_every_report(env):
    s = env["store"]
    tid = s.create_floor_thread("u-x", "t", body=BODY)
    pid = s.create_floor_post(tid, "u-y", BODY)
    for m in (A, B, C):
        await _report(env, m, post_id=pid, category="harassment")
    async with env["client"](D) as ac:
        posts = (await ac.get(f"/api/community/floor/threads/{tid}")).json()["posts"]
    assert posts[0]["deleted"] is True and posts[0]["body"] == ""
    rid = s.list_reports("open")[0]["id"]
    async with env["client"](ADMIN) as ac:
        await ac.patch(f"/api/community/admin/reports/{rid}", json={"action": "hide"})
    assert s.get_post(pid)["deleted"] == 1
    assert s.release_item("post", pid) is False, "a removed item must never come back"
    assert s.list_reports("open") == [] and len(s.list_reports("hidden")) == 3


@pytest.mark.asyncio
async def test_a_mentors_post_is_never_auto_held(env):
    s = env["store"]
    tid = s.create_floor_thread(ADMIN["id"], "moderator notice", body=BODY)
    sys_tid = s.create_thread("questions", None, "system", body=BODY)
    for m in (A, B, C):
        await _report(env, m, thread_id=tid)
        await _report(env, m, thread_id=sys_tid)
    assert s.get_thread(tid) is not None and s.get_thread(sys_tid) is not None
    assert len(s.list_reports("open")) == 6


@pytest.mark.asyncio
@pytest.mark.parametrize("knob,held_after", [("0", None), ("1", 2), ("2", 2), ("garbage", 3)])
async def test_the_knob(env, monkeypatch, knob, held_after):
    monkeypatch.setenv("UGC_AUTO_HIDE_REPORTS", knob)
    s = env["store"]
    tid = s.create_floor_thread("u-x", "t", body=BODY)
    held_at = None
    for i, m in enumerate((A, B, C, D), start=1):
        await _report(env, m, thread_id=tid)
        if held_at is None and s.get_thread(tid) is None:
            held_at = i
    assert held_at == held_after


# ── chat ─────────────────────────────────────────────────────────────────────────────

@pytest.mark.asyncio
async def test_chat_reports_carry_a_category_and_hold_then_restore(env):
    s = env["store"]
    slug = next(iter(s.CHANNELS))
    mid = s.create_message(slug, "u-x", BODY)
    for m in (A, B, C):
        async with env["client"](m) as ac:
            r = await ac.post("/api/community/chat/reports",
                              json={"message_id": mid, "category": "sexual"})
            assert r.status_code == 200
    msgs = {m["id"]: m for m in s.list_messages(slug)}
    assert msgs[mid]["body"] == "" and msgs[mid]["deleted"]
    open_reports = s.list_chat_reports("open")
    assert {r["category"] for r in open_reports} == {"sexual"} and all(r["held"] for r in open_reports)
    async with env["client"](ADMIN) as ac:
        await ac.patch(f"/api/community/chat/admin/reports/{open_reports[0]['id']}",
                       json={"action": "dismiss"})
    assert s.get_message(mid)["body"] == BODY
    assert s.list_chat_reports("open") == []


# ── pings ────────────────────────────────────────────────────────────────────────────

@pytest.mark.asyncio
async def test_every_report_pings_ops_without_member_content_or_identity(env):
    s = env["store"]
    tid = s.create_floor_thread("u-author", "Title with words", body=BODY)
    await _report(env, A, thread_id=tid, reason="my private note", category="impersonation")
    assert len(env["pings"]) == 1
    text = env["pings"][0]
    for leak in ("secret words", "Title with words", "my private note", A["id"], A["email"],
                 "u-author"):
        assert leak not in text
    assert "Impersonation" in text and "24 hours" in text


def test_a_report_open_20_hours_pings_exactly_once(env):
    from api.services import ugc_reports
    s = env["store"]
    tid = s.create_floor_thread("u-x", "t", body=BODY)
    old = s.create_report(A["id"], "", thread_id=tid, category="spam")
    young = s.create_report(B["id"], "", thread_id=tid)
    closed = s.create_report(C["id"], "", thread_id=tid)
    s.set_report_status(closed, "dismissed")
    now = int(time.time())
    with s.get_connection() as conn:
        conn.execute("UPDATE reports SET created_at=? WHERE id IN (?, ?)",
                     (now - 21 * 3600, old, closed))
        conn.commit()
    sent: list[str] = []
    assert ugc_reports.sla_tick(now=now, ping=sent.append) == {"pinged": 1}
    assert f"#{old}" in sent[0] and "21 hours" in sent[0]
    assert ugc_reports.sla_tick(now=now + 3600, ping=sent.append) == {"pinged": 0}
    assert ugc_reports.sla_tick(now=now + 20 * 3600, ping=sent.append) == {"pinged": 1}
    assert f"#{young}" in sent[1]


def test_two_overlapping_ticks_ping_a_report_once(env, monkeypatch):
    """Two processes (or a tick that overran) can read the same overdue list; only the one that
    CLAIMS the report pings."""
    from api.services import ugc_reports
    s = env["store"]
    tid = s.create_floor_thread("u-x", "t", body=BODY)
    rid = s.create_report(A["id"], "", thread_id=tid)
    now = int(time.time()) + 21 * 3600
    stale = s.overdue_open_reports(ugc_reports.SLA_PING_AFTER_S, now=now)
    assert [r[1] for r in stale] == [rid]
    assert s.mark_sla_pinged("reports", rid, now=now) is True      # the other tick won
    monkeypatch.setattr(s, "overdue_open_reports", lambda *a, **k: stale)
    sent: list[str] = []
    assert ugc_reports.sla_tick(now=now, ping=sent.append) == {"pinged": 0} and sent == []


def test_the_reminder_job_registers_once_hourly():
    from api.services import ugc_reports

    class _S:
        jobs: list = []

        def add_job(self, fn, trigger, **kw):
            self.jobs.append({"trigger": trigger, **kw})

    sch = _S()
    assert ugc_reports.register_jobs(sch) is True
    job = sch.jobs[0]
    assert job["id"] == "ugc_report_sla_tick" and job["max_instances"] == 1
    # On the clock: the same minute of every hour, whenever the process started (an interval counts from boot, so on a day
    # with a site update every hour it never fired).
    import datetime as dt
    boot = dt.datetime(2026, 12, 23, 14, 5, tzinfo=dt.timezone.utc)
    first = job["trigger"].get_next_fire_time(None, boot)
    assert first == job["trigger"].get_next_fire_time(None, boot + dt.timedelta(minutes=30))
    assert job["trigger"].get_next_fire_time(first, first + dt.timedelta(seconds=1)) - first == dt.timedelta(hours=1)


# ── community standards version ──────────────────────────────────────────────────────

def test_an_agreement_to_older_standards_asks_again(env):
    s = env["store"]
    assert s.ACK_VERSION >= 2
    with s.get_connection() as conn:
        conn.execute("INSERT INTO acks (user_id, acked_at) VALUES (?, ?)", (A["id"], 1))
        conn.commit()
    assert s.has_ack(A["id"]) is False, "a version-1 agreement must ask again"
    s.set_ack(A["id"])
    assert s.has_ack(A["id"]) is True
    s.set_ack(A["id"])   # idempotent
    assert s.has_ack(A["id"]) is True
