"""Account deletion reaches The Floor's own database (`community.db`) -- iOS app program PR-7a.

Owner ruling 2026-12-19: a deleted member's Floor and chat POSTS ARE KEPT, shown as "Former member"
in a muted color; everything else of theirs goes (votes, reactions, bookmarks, read markers,
notifications, attachments, uploaded images, mention inbox) or loses their id (reports they filed).

What this file makes impossible:
  1. A community.db member row the purge misses, or one it touches for the WRONG member: every table
     is seeded for two members through the store's own schema, one is purged, both are counted.
  2. A kept post that still names the member, or one that turns into a "UCT Mentor" post (a NULL
     author is how the store marks the mentor).
  3. A score that still counts the deleted member's vote.
  4. Their uploaded images left on disk, or a kept post still pointing at one.
  5. A restore or a late writer bringing them back: `STORE_REPLAYS["community"]` and the tombstone
     sweep's live-store list both carry the store.
  6. The Floor naming a former member: the router answers "Former member", never the old name.
"""
from __future__ import annotations

import json
import sqlite3
import time

import pytest

GONE, STAYS = "member-gone-0001", "member-stays-0002"


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("COMMUNITY_DB_PATH", str(tmp_path / "community.db"))
    monkeypatch.setenv("COMMUNITY_UPLOAD_DIR", str(tmp_path / "uploads"))
    from api.services import community_store as cs
    cs._init_db()
    now = int(time.time())
    img = lambda uid: f"/api/community/images/{uid}/{'a' * 32}.webp"   # noqa: E731
    with cs.get_connection() as c:
        ids = {}
        for uid in (GONE, STAYS):
            body = json.dumps({"type": "doc", "content": [
                {"type": "paragraph", "content": [{"type": "text", "text": "hello from the desk"}]},
                {"type": "image", "attrs": {"src": img(uid)}}]})
            t = c.execute("INSERT INTO threads (space, title, author_id, body, created_at, last_activity_at)"
                          " VALUES ('trade-ideas', ?, ?, ?, ?, ?)", (f"t-{uid}", uid, body, now, now)).lastrowid
            p = c.execute("INSERT INTO posts (thread_id, author_id, body, created_at) VALUES (?, ?, ?, ?)",
                          (t, uid, body, now)).lastrowid
            m = c.execute("INSERT INTO messages (channel_slug, author_id, body, created_at) VALUES ('pulse', ?, ?, ?)",
                          (uid, "gm", now)).lastrowid
            ids[uid] = (t, p, m)
        # a mentor thread (NULL author) must stay the mentor's
        c.execute("INSERT INTO threads (space, title, author_id, created_at, last_activity_at)"
                  " VALUES ('mentor-desk', 'mentor', NULL, ?, ?)", (now, now))
        t_s, p_s, m_s = ids[STAYS]
        for uid in (GONE, STAYS):
            c.execute("INSERT INTO reactions (post_id, user_id, kind, created_at) VALUES (?, ?, 'fire', ?)", (p_s, uid, now))
            c.execute("INSERT INTO reports (post_id, reporter_id, reason, created_at) VALUES (?, ?, 'spam', ?)", (p_s, uid, now))
            c.execute("INSERT INTO read_state (user_id, thread_id, seen_at) VALUES (?, ?, ?)", (uid, t_s, now))
            c.execute("INSERT INTO muted_users (user_id, muted_at) VALUES (?, ?)", (uid, now))
            c.execute("INSERT INTO acks (user_id, acked_at) VALUES (?, ?)", (uid, now))
            c.execute("INSERT INTO message_reactions (message_id, user_id, kind, created_at) VALUES (?, ?, 'fire', ?)", (m_s, uid, now))
            c.execute("INSERT INTO mentions (message_id, mentioned_user_id, channel_slug, created_at) VALUES (?, ?, 'pulse', ?)", (m_s, uid, now))
            c.execute("INSERT INTO chat_read_state (user_id, channel_slug, seen_at) VALUES (?, 'pulse', ?)", (uid, now))
            c.execute("INSERT INTO chat_reports (message_id, reporter_id, created_at) VALUES (?, ?, ?)", (m_s, uid, now))
            c.execute("INSERT INTO poll_votes (message_id, user_id, option_key, created_at) VALUES (?, ?, 'a', ?)", (m_s, uid, now))
            c.execute("INSERT INTO call_record_optin (user_id, enabled, updated_at) VALUES (?, 1, ?)", (uid, now))
            c.execute("INSERT INTO floor_votes (target_type, target_id, user_id, dir, created_at) VALUES ('post', ?, ?, 1, ?)", (p_s, uid, now))
            c.execute("INSERT INTO floor_votes (target_type, target_id, user_id, dir, created_at) VALUES ('thread', ?, ?, 1, ?)", (t_s, uid, now))
            c.execute("INSERT INTO floor_reactions (target_type, target_id, user_id, emoji, created_at) VALUES ('post', ?, ?, 'x', ?)", (p_s, uid, now))
            c.execute("INSERT INTO floor_bookmarks (user_id, thread_id, created_at) VALUES (?, ?, ?)", (uid, t_s, now))
            c.execute("INSERT INTO floor_events (kind, actor_id, target_user_id, created_at) VALUES ('reply', ?, ?, ?)", (uid, STAYS, now))
            c.execute("INSERT INTO floor_events (kind, actor_id, target_user_id, created_at) VALUES ('reply', ?, ?, ?)", (STAYS, uid, now))
            c.execute("INSERT INTO floor_attachments (owner_id, name, path, created_at) VALUES (?, 'f.pdf', ?, ?)",
                      (uid, f"{uid}/f.pdf", now))
        c.execute("UPDATE posts SET score = 2 WHERE id = ?", (p_s,))
        c.execute("UPDATE threads SET score = 2 WHERE id = ?", (t_s,))
        c.commit()
    for uid in (GONE, STAYS):
        d = tmp_path / "uploads" / uid
        d.mkdir(parents=True)
        (d / f"{'a' * 32}.webp").write_bytes(b"x")
        (d / "f.pdf").write_bytes(b"x")
    return {"cs": cs, "ids": ids, "uploads": tmp_path / "uploads"}


_KEYS = {"reactions": "user_id", "message_reactions": "user_id", "poll_votes": "user_id",
         "floor_votes": "user_id", "floor_reactions": "user_id", "floor_bookmarks": "user_id",
         "read_state": "user_id", "chat_read_state": "user_id", "acks": "user_id",
         "muted_users": "user_id", "call_record_optin": "user_id", "floor_attachments": "owner_id",
         "mentions": "mentioned_user_id", "reports": "reporter_id", "chat_reports": "reporter_id",
         "threads": "author_id", "posts": "author_id", "messages": "author_id"}


def _counts(cs, uid):
    with cs.get_connection() as c:
        out = {t: c.execute(f"SELECT COUNT(*) FROM {t} WHERE {col} = ?", (uid,)).fetchone()[0]
               for t, col in _KEYS.items()}
        out["floor_events"] = c.execute(
            "SELECT COUNT(*) FROM floor_events WHERE actor_id = ? OR target_user_id = ?", (uid, uid)).fetchone()[0]
    return out


def test_every_community_row_of_the_member_goes_and_only_theirs(store):
    from api.services import community_erasure as ce
    cs = store["cs"]
    before_gone, before_stays = _counts(cs, GONE), _counts(cs, STAYS)
    assert all(v >= 1 for v in before_gone.values()), before_gone          # non-vacuity, per table
    rep = ce.purge_user(GONE)
    assert rep["ok"], rep["errors"]
    after_gone = _counts(cs, GONE)
    assert after_gone == {t: 0 for t in after_gone}, after_gone
    after_stays = _counts(cs, STAYS)
    # STAYS loses only the events the deleted member was the other party to
    assert after_stays == {**before_stays, "floor_events": before_stays["floor_events"] - 2}, after_stays


def test_their_posts_are_KEPT_as_former_member_and_the_mentor_stays_the_mentor(store):
    from api.services import community_erasure as ce
    cs = store["cs"]
    t, p, m = store["ids"][GONE]
    ce.purge_user(GONE)
    with cs.get_connection() as c:
        assert c.execute("SELECT author_id FROM threads WHERE id = ?", (t,)).fetchone()[0] == ce.FORMER_MEMBER_ID
        assert c.execute("SELECT author_id FROM posts WHERE id = ?", (p,)).fetchone()[0] == ce.FORMER_MEMBER_ID
        assert c.execute("SELECT author_id FROM messages WHERE id = ?", (m,)).fetchone()[0] == ce.FORMER_MEMBER_ID
        assert c.execute("SELECT COUNT(*) FROM threads WHERE author_id IS NULL").fetchone()[0] == 1
        body = c.execute("SELECT body FROM posts WHERE id = ?", (p,)).fetchone()[0]
        reports = c.execute("SELECT COUNT(*) FROM reports").fetchone()[0]
    assert "hello from" in body and GONE not in body, body     # the words stay, their id and image go
    assert reports == 2                                         # a report they filed is kept, unattributed


def test_the_score_no_longer_counts_their_vote(store):
    from api.services import community_erasure as ce
    cs = store["cs"]
    t_s, p_s, _m = store["ids"][STAYS]
    ce.purge_user(GONE)
    with cs.get_connection() as c:
        assert c.execute("SELECT score FROM posts WHERE id = ?", (p_s,)).fetchone()[0] == 1
        assert c.execute("SELECT score FROM threads WHERE id = ?", (t_s,)).fetchone()[0] == 1


def test_their_uploads_leave_the_disk_and_nobody_elses_do(store):
    from api.services import community_erasure as ce
    rep = ce.purge_user(GONE)
    assert not (store["uploads"] / GONE).exists()
    assert (store["uploads"] / STAYS / "f.pdf").exists()
    assert rep["files_removed"] >= 1


def test_a_store_that_does_not_exist_holds_nobody_and_is_never_created(tmp_path, monkeypatch):
    from api.services import community_erasure as ce
    path = tmp_path / "nope.db"
    monkeypatch.setenv("COMMUNITY_DB_PATH", str(path))
    monkeypatch.setenv("COMMUNITY_UPLOAD_DIR", str(tmp_path / "u"))
    rep = ce.purge_user(GONE)
    assert rep["ok"] and rep.get("absent"), rep
    assert not path.exists()


def test_the_account_purge_runs_it_and_reports_it(store):
    from api.services.journal_two import account_purge
    conn = sqlite3.connect(":memory:")
    try:
        report = account_purge.purge_user_data(GONE, conn)
    finally:
        conn.close()
    assert report["community"]["rows_deleted"]["floor_votes"] == 2, report["community"]
    assert _counts(store["cs"], GONE)["floor_votes"] == 0


def test_a_restore_replays_it_and_the_live_sweep_lists_the_store(store, tmp_path):
    from api.services import account_tombstones as at
    from api.services import community_erasure as ce
    from api.services import tombstone_sweep
    assert at.STORE_REPLAYS.get("community") is ce.replay
    assert "community" in tombstone_sweep._live_stores()
    with store["cs"].get_connection() as c:
        assert GONE in at.STORE_MEMBERS["community"](c)
        rep = at.STORE_REPLAYS["community"](c, [GONE])
    assert rep["replayed"] == [GONE] and rep["still_present"] == [], rep
    assert _counts(store["cs"], GONE)["posts"] == 0


def test_the_floor_names_a_former_member_and_never_their_old_name(monkeypatch):
    from api.routers import community as router
    from api.services.community_erasure import FORMER_MEMBER_ID
    monkeypatch.setattr(router, "_author_map", lambda ids: {i: {"name": "Old Name", "is_mentor": False} for i in ids})
    items = router._attach_authors([{"author_id": FORMER_MEMBER_ID}, {"author_id": STAYS}, {"author_id": None}])
    assert items[0]["author"] == {"name": "Former member", "is_mentor": False, "former": True}
    assert items[1]["author"]["name"] == "Old Name"
    assert items[2]["author"]["name"] == "UCT Mentor"
