"""Member blocks (iOS app program PR-6, App Store Guideline 1.2).

A block hides the blocked member's content from the BLOCKER, on every read a member has:
  board thread list + thread view, Floor feed, Floor post view (a blocked reply collapses),
  Floor search, notifications, activity, chat messages, chat search, chat @-autocomplete, the
  mention inbox and the member profile card.
Each read is checked BOTH ways: the blocker no longer sees B, and a third member still does
(a filter that hid B from everyone would pass a one-sided test). No notification or mention
reaches a member from someone they blocked. Flag off: the routes answer 404 and every read is
unchanged, stored blocks included. Mentors cannot be blocked; the cap is 500.
"""
from __future__ import annotations

import json

import pytest
from httpx import ASGITransport, AsyncClient


def _doc(text: str, mention: str | None = None) -> str:
    content = [{"type": "text", "text": text}]
    if mention:
        content.append({"type": "userMention", "attrs": {"userId": mention, "label": "x"}})
    return json.dumps({"type": "doc", "content": [{"type": "paragraph", "content": content}]})


BODY = _doc("hello from the floor")


def _member(n: str) -> dict:
    return {"id": f"u-{n}", "email": f"{n}@x.com", "display_name": n.upper(),
            "role": "member", "plan": "pro", "email_verified": True}


A, B, C = _member("a"), _member("b"), _member("c")      # A blocks B; C is the control
ADMIN = {"id": "u-admin", "email": "adm@x.com", "display_name": "Mentor",
         "role": "admin", "plan": "free", "email_verified": True}
PEOPLE = {u["id"]: u for u in (A, B, C, ADMIN)}


@pytest.fixture
def env(monkeypatch, tmp_path):
    monkeypatch.setenv("COMMUNITY_DB_PATH", str(tmp_path / "community.db"))
    monkeypatch.setenv("COMMUNITY_ENABLED", "1")
    monkeypatch.setenv("COMMUNITY_CHAT_ENABLED", "1")
    monkeypatch.setenv("UGC_BLOCK_ENABLED", "1")
    monkeypatch.delenv("UGC_FILTER_ENABLED", raising=False)
    from api.services import community_store
    community_store._init_db()
    from api.routers import community
    monkeypatch.setattr(community, "_author_map", lambda ids: {
        i: {"name": PEOPLE[i]["display_name"], "is_mentor": PEOPLE[i]["role"] == "admin"}
        for i in ids if i in PEOPLE})
    emails: list[list[str]] = []
    monkeypatch.setattr(community, "_notify_offline_mentions",
                        lambda ids, sender, slug: emails.append(list(ids)))
    from api.main import app
    from api.middleware.auth_middleware import get_current_user, get_current_user_with_plan

    def client(user):
        app.dependency_overrides[get_current_user] = lambda: user
        app.dependency_overrides[get_current_user_with_plan] = lambda: user
        return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")

    community_store.set_ack(A["id"]); community_store.set_ack(B["id"]); community_store.set_ack(C["id"])
    yield {"client": client, "store": community_store, "emails": emails}
    app.dependency_overrides.clear()


async def _get(env, user, url, **params):
    async with env["client"](user) as ac:
        r = await ac.get(url, params=params)
    return r


async def _block(env, who=A, whom=B):
    async with env["client"](who) as ac:
        return await ac.post(f"/api/community/blocks/{whom['id']}")


# ── the routes ──────────────────────────────────────────────────────────────────────────

@pytest.mark.asyncio
async def test_block_list_and_unblock(env):
    assert (await _block(env)).status_code == 200
    assert (await _block(env)).status_code == 200            # idempotent
    got = (await _get(env, A, "/api/community/blocks")).json()["blocks"]
    assert [(b["member_id"], b["name"]) for b in got] == [("u-b", "B")]
    async with env["client"](A) as ac:
        assert (await ac.delete("/api/community/blocks/u-b")).status_code == 200
    assert (await _get(env, A, "/api/community/blocks")).json()["blocks"] == []


@pytest.mark.asyncio
async def test_a_mentor_yourself_or_a_stranger_cannot_be_blocked(env):
    assert (await _block(env, A, ADMIN)).status_code == 403
    assert (await _block(env, A, A)).status_code == 400
    async with env["client"](A) as ac:
        assert (await ac.post("/api/community/blocks/u-nobody")).status_code == 404
    assert env["store"].blocked_ids(A["id"]) == set()


def test_the_cap_is_500(env):
    s = env["store"]
    for i in range(s.BLOCK_CAP):
        s.block_member("u-a", f"u-x{i}")
    with pytest.raises(ValueError, match="cap"):
        s.block_member("u-a", "u-one-more")
    assert s.block_member("u-a", "u-x0") is False            # a repeat is not a new block


@pytest.mark.asyncio
async def test_flag_off_routes_404_and_reads_unchanged(env, monkeypatch):
    s = env["store"]
    tid = s.create_floor_thread(B["id"], "b's post", body=BODY)
    await _block(env)
    monkeypatch.setenv("UGC_BLOCK_ENABLED", "0")
    assert (await _get(env, A, "/api/community/blocks")).status_code == 404
    assert (await _block(env, A, C)).status_code == 404
    feed = (await _get(env, A, "/api/community/floor/feed")).json()["threads"]
    assert [t["id"] for t in feed] == [tid]
    assert (await _get(env, A, "/api/community/status")).json()["block_enabled"] is False
    assert s.blocked_ids(A["id"]) == {B["id"]}               # kept, not deleted


# ── every read, both ways ───────────────────────────────────────────────────────────────

def _seed(s):
    tb = s.create_floor_thread(B["id"], "by b needle", body=BODY)
    tc = s.create_floor_thread(C["id"], "by c needle", body=BODY)
    pb = s.create_floor_post(tc, B["id"], _doc("b replies needle"))
    pc = s.create_floor_post(tc, C["id"], _doc("c replies"), parent_post_id=pb)
    bb = s.create_thread("trade-ideas", B["id"], "board by b needle", body=BODY)
    bc = s.create_thread("trade-ideas", C["id"], "board by c needle", body=BODY)
    bpb = s.create_post(bc, B["id"], _doc("board reply by b"))
    mb = s.create_message("trading-floor", B["id"], _doc("chat by b needle"))
    mc = s.create_message("trading-floor", C["id"], _doc("chat by c needle"))
    s.add_event("reply", actor_id=B["id"], thread_id=tc, post_id=pb, target_user_id=A["id"])
    s.add_event("reply", actor_id=C["id"], thread_id=tc, post_id=pc, target_user_id=A["id"])
    s.add_event("reply", actor_id=B["id"], thread_id=tc, post_id=pb, target_user_id=C["id"])
    s.create_message("trading-floor", B["id"], _doc("hey", mention=A["id"]), mention_user_ids=[A["id"]])
    s.create_message("trading-floor", C["id"], _doc("yo", mention=A["id"]), mention_user_ids=[A["id"]])
    return dict(tb=tb, tc=tc, pb=pb, pc=pc, bb=bb, bc=bc, bpb=bpb, mb=mb, mc=mc)


async def _views(env, user, ids):
    v = {}
    v["feed"] = {t["id"] for t in (await _get(env, user, "/api/community/floor/feed")).json()["threads"]}
    v["floor_search"] = {t["id"] for t in (await _get(env, user, "/api/community/floor/search", q="needle")).json()["threads"]}
    d = (await _get(env, user, f"/api/community/floor/threads/{ids['tc']}")).json()
    v["detail_blocked"] = {p["id"] for p in d["posts"] if p.get("blocked")}
    v["detail_bodies"] = {p["id"]: p["body"] for p in d["posts"]}
    v["b_post_status"] = (await _get(env, user, f"/api/community/floor/threads/{ids['tb']}")).status_code
    v["board"] = {t["id"] for t in (await _get(env, user, "/api/community/threads", space="trade-ideas")).json()["threads"]}
    bd = (await _get(env, user, f"/api/community/threads/{ids['bc']}")).json()
    v["board_blocked"] = {p["id"] for p in bd["posts"] if p.get("blocked")}
    v["board_b_status"] = (await _get(env, user, f"/api/community/threads/{ids['bb']}")).status_code
    v["notif_actors"] = {n["actor"]["name"] for n in (await _get(env, user, "/api/community/floor/notifications")).json()["notifications"]}
    v["activity_actors"] = {e["actor"]["name"] for e in (await _get(env, user, "/api/community/floor/activity")).json()["activity"] if e.get("actor")}
    v["chat"] = {m["author_id"] for m in (await _get(env, user, "/api/community/chat/channels/trading-floor/messages")).json()["messages"]}
    cs = (await _get(env, user, "/api/community/chat/search", q="needle")).json()
    v["chat_search"] = {m["author_id"] for m in cs["messages"]}
    v["chat_search_threads"] = {t["id"] for t in cs["threads"]}
    v["mentions"] = {m["author_id"] for m in (await _get(env, user, "/api/community/chat/mentions")).json()["mentions"]}
    v["profile"] = (await _get(env, user, f"/api/community/members/{B['id']}")).status_code
    return v


@pytest.mark.asyncio
async def test_a_block_hides_b_from_a_on_every_read_and_from_nobody_else(env, monkeypatch):
    from api.services import community_badges, community_store
    monkeypatch.setattr(community_badges, "badges_for", lambda ids: {})
    monkeypatch.setattr(community_store, "member_activity", lambda mid: {})
    s = env["store"]
    ids = _seed(s)
    before_a = await _views(env, A, ids)
    assert ids["tb"] in before_a["feed"] and "B" in before_a["notif_actors"] and B["id"] in before_a["mentions"]
    assert (await _block(env)).status_code == 200
    a = await _views(env, A, ids)
    c = await _views(env, C, ids)
    # A no longer sees B anywhere ...
    assert ids["tb"] not in a["feed"] and ids["tc"] in a["feed"]
    assert ids["tb"] not in a["floor_search"] and ids["tc"] in a["floor_search"]
    assert a["detail_blocked"] == {ids["pb"]} and a["detail_bodies"][ids["pb"]] == ""
    assert a["detail_bodies"][ids["pc"]] != ""                # C's reply to B's comment stays
    assert a["b_post_status"] == 404
    assert ids["bb"] not in a["board"] and ids["bc"] in a["board"]
    assert a["board_blocked"] == {ids["bpb"]} and a["board_b_status"] == 404
    assert a["notif_actors"] == {"C"}
    assert "B" not in a["activity_actors"] and "C" in a["activity_actors"]
    assert a["chat"] == {C["id"]} and a["chat_search"] == {C["id"]}
    assert ids["bb"] not in a["chat_search_threads"] and ids["bc"] in a["chat_search_threads"]
    assert a["mentions"] == {C["id"]}
    assert a["profile"] == 404
    # ... and C, who blocked nobody, sees everything exactly as A did before.
    assert ids["tb"] in c["feed"] and c["detail_blocked"] == set() and c["b_post_status"] == 200
    assert ids["bb"] in c["board"] and c["board_blocked"] == set()
    assert "B" in c["notif_actors"] and "B" in c["activity_actors"]
    assert B["id"] in c["chat"] and B["id"] in c["chat_search"] and c["profile"] == 200
    # unblock restores A's view
    async with env["client"](A) as ac:
        await ac.delete(f"/api/community/blocks/{B['id']}")
    after = await _views(env, A, ids)
    assert after["feed"] == before_a["feed"] and after["chat"] == before_a["chat"]


@pytest.mark.asyncio
async def test_autocomplete_skips_a_blocked_member(env, monkeypatch):
    from api.routers import community

    class _Conn:
        def execute(self, *a):
            class _R:
                def fetchall(self_inner):
                    return [{"id": u["id"], "display_name": u["display_name"], "email": u["email"],
                             "role": u["role"]} for u in (B, C)]
            return _R()

        def close(self):
            pass

    import api.services.auth_db as auth_db
    monkeypatch.setattr(auth_db, "get_connection", lambda: _Conn())
    names = lambda r: [m["id"] for m in r.json()["members"]]  # noqa: E731
    assert names(await _get(env, A, "/api/community/chat/members", q="x")) == [B["id"], C["id"]]
    await _block(env)
    assert names(await _get(env, A, "/api/community/chat/members", q="x")) == [C["id"]]
    assert community  # imported for the patch target's module


# ── nothing reaches A from B ────────────────────────────────────────────────────────────

@pytest.mark.asyncio
async def test_no_floor_notification_reaches_a_from_b(env):
    s = env["store"]
    ta = s.create_floor_thread(A["id"], "a's post", body=BODY)
    await _block(env)
    async with env["client"](B) as ac:
        assert (await ac.post(f"/api/community/floor/threads/{ta}/posts", json={"body": BODY})).status_code == 200
        assert (await ac.post("/api/community/floor/reactions",
                              json={"target_type": "thread", "target_id": ta, "emoji": "🔥"})).status_code == 200
    async with env["client"](C) as ac:
        assert (await ac.post(f"/api/community/floor/threads/{ta}/posts", json={"body": BODY})).status_code == 200
    with s.get_connection() as conn:
        rows = conn.execute("SELECT actor_id FROM floor_events WHERE target_user_id=?", (A["id"],)).fetchall()
    assert [r[0] for r in rows] == [C["id"]]


@pytest.mark.asyncio
async def test_no_mention_row_or_email_reaches_a_from_b(env):
    s = env["store"]
    await _block(env)
    async with env["client"](B) as ac:
        r = await ac.post("/api/community/chat/channels/trading-floor/messages",
                          json={"body": _doc("look", mention=A["id"])})
    assert r.status_code == 200
    async with env["client"](C) as ac:
        await ac.post("/api/community/chat/channels/trading-floor/messages",
                      json={"body": _doc("look", mention=A["id"])})
    assert [m["author_id"] for m in s.list_mentions(A["id"])] == [C["id"]]
    assert env["emails"] == [[A["id"]]]                       # C's mention emailed, B's not


def test_status_exposes_the_switch(env):
    from api.routers import community
    assert community._blocks_on() is True


def test_account_deletion_erases_blocks_both_ways_and_filter_hits(env, monkeypatch):
    from api.services import community_erasure
    monkeypatch.setenv("COMMUNITY_UPLOAD_DIR", str(env["store"]._db_path()) + "-uploads")
    s = env["store"]
    s.block_member(A["id"], B["id"])      # A blocked B
    s.block_member(B["id"], C["id"])      # B blocked C
    s.block_member(A["id"], C["id"])      # unrelated to B: stays
    s.record_filter_hit(B["id"], "floor_post", "block", "hate", "abcdef012345", "log")
    s.record_filter_hit(C["id"], "floor_post", "block", "hate", "abcdef012345", "log")
    out = community_erasure.purge_user(B["id"])
    assert out["ok"], out
    with s.get_connection() as conn:
        blocks = sorted(tuple(r) for r in conn.execute("SELECT blocker_id, blocked_id FROM member_blocks"))
        hits = [r[0] for r in conn.execute("SELECT user_id FROM ugc_filter_hits")]
    assert blocks == [(A["id"], C["id"])]
    assert hits == [C["id"]]
