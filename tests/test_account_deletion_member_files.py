"""Account deletion removes the member's loose FILES, not only their rows (found 2026-12-21, the
Google Play / App Store data-disclosure audit).

Two kinds of member upload live in their own folders, outside auth.db and outside the journal
attachment tree, and no deletion step reached them:
  * the profile picture `<AVATAR_DIR>/<user_id>.webp`, which `/api/auth/avatar/{user_id}` serves to
    anyone with no session, so a deleted member's picture stayed public;
  * support-ticket images `<ATTACH_DIR>/<user_id>_<ticket>_<message>_<uuid>.webp`: the cascade deleted
    the `ticket_attachments` rows and left the bytes.
`account_deletion.remove_member_files` deletes both, inside the one door, before the cascade.

Mutation proof (each was run, and turned the named test red, before this file was committed):
  1. drop the avatar unlink                         -> test_the_door_removes_the_picture_and_the_support_images
  2. drop the rows query (prefix glob only)         -> test_staff_images_on_the_members_ticket_go_too
  3. drop the prefix glob (rows only)               -> test_a_file_whose_row_is_already_gone_is_still_removed
  4. match `{uid}*` instead of `{uid}_*`            -> test_another_members_files_are_never_touched
  5. call it after `_cascade_delete_user`           -> test_the_files_go_before_the_rows_that_name_them
  6. remove the call from `delete_account_now`      -> test_the_door_removes_the_picture_and_the_support_images
"""
from __future__ import annotations

import importlib

import pytest

from api.services import account_tombstones as at

UID = "11111111-aaaa-4bbb-8ccc-000000000001"
#: Shares UID's first 35 characters: a prefix match that forgot the `_` would take this member's files.
NEAR = UID + "9"
OTHER = "22222222-aaaa-4bbb-8ccc-000000000002"
STAFF = "33333333-aaaa-4bbb-8ccc-000000000003"


@pytest.fixture
def env(monkeypatch, tmp_path):
    for v in ("AUTHDB_BACKUP_ENABLED", at.LOCAL_STORE_ENV):
        monkeypatch.delenv(v, raising=False)
    monkeypatch.setenv(at.LOCAL_STORE_ENV, str(tmp_path / "store"))
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setenv("COMMUNITY_DB_PATH", str(tmp_path / "community.db"))
    from api.services import auth_db
    importlib.reload(auth_db)
    auth_db.init_db()
    from api.routers import avatar
    from api.services import account_deletion as ad
    from api.services import support_attachments as sa
    avatars, support, fallback = tmp_path / "avatars", tmp_path / "support", tmp_path / "support_fallback"
    for d in (avatars, support, fallback):
        d.mkdir()
    monkeypatch.setattr(avatar, "AVATAR_DIR", avatars)
    monkeypatch.setattr(sa, "ATTACH_DIR", support)
    monkeypatch.setattr(sa, "_fallback_dir", lambda: fallback)
    monkeypatch.setattr(ad, "_stripe", lambda: None)
    from api.services.journal_two.broker import service as broker
    monkeypatch.setattr(broker, "purge_on_account_deletion", lambda uid, conn: {})
    conn = auth_db.get_connection()
    for uid in (UID, NEAR, OTHER, STAFF):
        conn.execute("INSERT INTO users (id, email, password_hash, display_name) VALUES (?, ?, 'x', 'M')",
                     (uid, f"{uid[:8]}-{len(uid)}@example.com"))
    conn.commit()
    yield {"conn": conn, "ad": ad, "avatars": avatars, "support": support, "fallback": fallback}
    conn.close()
    importlib.reload(auth_db)


def _avatar(env, uid):
    p = env["avatars"] / f"{uid}.webp"
    p.write_bytes(b"RIFFavatar")
    return p


def _ticket(env, owner, tid):
    env["conn"].execute("INSERT INTO support_tickets (id, user_id, subject) VALUES (?, ?, 's')", (tid, owner))
    env["conn"].execute("INSERT INTO ticket_messages (id, ticket_id, sender_id, message) VALUES (?, ?, ?, 'm')",
                        (f"m-{tid}", tid, owner))
    env["conn"].commit()


def _image(env, uploader, tid, *, folder="support", row=True, tag="a"):
    name = f"{uploader}_{tid}_m-{tid}_{tag}.webp"
    p = env[folder] / name
    p.write_bytes(b"RIFFsupport")
    if row:
        env["conn"].execute(
            "INSERT INTO ticket_attachments (id, ticket_id, message_id, user_id, filename) VALUES (?, ?, ?, ?, ?)",
            (f"att-{name}", tid, f"m-{tid}", uploader, name))
        env["conn"].commit()
    return p


def test_the_door_removes_the_picture_and_the_support_images(env):
    pic = _avatar(env, UID)
    _ticket(env, UID, "t1")
    img = _image(env, UID, "t1")
    report = env["ad"].delete_account_now(env["conn"], UID, actor="test")
    assert report["deleted"] is True
    assert report["files"] == {"ok": True, "avatar": 1, "support_attachments": 1, "legacy_trades": 0, "errors": []}
    assert not pic.exists() and not img.exists()
    assert env["conn"].execute("SELECT COUNT(*) FROM users WHERE id = ?", (UID,)).fetchone()[0] == 0
    assert env["conn"].execute("SELECT COUNT(*) FROM ticket_attachments").fetchone()[0] == 0


def test_another_members_files_are_never_touched(env):
    _avatar(env, UID)
    _ticket(env, UID, "t1")
    _image(env, UID, "t1")
    kept = [_avatar(env, OTHER), _avatar(env, NEAR)]
    for owner, tid in ((OTHER, "t2"), (NEAR, "t3")):
        _ticket(env, owner, tid)
        kept.append(_image(env, owner, tid))
    out = env["ad"].remove_member_files(env["conn"], UID)
    assert (out["avatar"], out["support_attachments"], out["errors"]) == (1, 1, [])
    assert all(p.exists() for p in kept), [p.name for p in kept if not p.exists()]


def test_staff_images_on_the_members_ticket_go_too(env):
    """Their rows cascade with the ticket, so the bytes would be orphaned; the staff member's images on
    somebody else's ticket stay."""
    _ticket(env, UID, "t1")
    _ticket(env, OTHER, "t2")
    on_theirs = _image(env, STAFF, "t1")
    on_another = _image(env, STAFF, "t2")
    out = env["ad"].remove_member_files(env["conn"], UID)
    assert out["support_attachments"] == 1 and out["ok"]
    assert not on_theirs.exists() and on_another.exists()


def test_a_file_whose_row_is_already_gone_is_still_removed(env):
    """A re-run after a deletion that failed part-way, and the local-dev fallback folder."""
    orphan = _image(env, UID, "t9", row=False)
    in_fallback = _image(env, UID, "t9", folder="fallback", row=False, tag="b")
    out = env["ad"].remove_member_files(env["conn"], UID)
    assert out["support_attachments"] == 2 and not orphan.exists() and not in_fallback.exists()
    assert env["ad"].remove_member_files(env["conn"], UID) == {
        "ok": True, "avatar": 0, "support_attachments": 0, "legacy_trades": 0, "errors": []}   # idempotent


def test_the_files_go_before_the_rows_that_name_them(env, monkeypatch):
    _ticket(env, UID, "t1")
    _image(env, STAFF, "t1")          # only a ROW names this one: it has no UID prefix
    order: list[str] = []
    ad = env["ad"]
    from api.routers import auth
    real_files, real_cascade = ad.remove_member_files, auth._cascade_delete_user
    monkeypatch.setattr(ad, "remove_member_files", lambda c, u: order.append("files") or real_files(c, u))
    monkeypatch.setattr(auth, "_cascade_delete_user", lambda c, u: order.append("cascade") or real_cascade(c, u))
    report = ad.delete_account_now(env["conn"], UID, actor="test")
    assert order == ["files", "cascade"]
    assert report["files"]["support_attachments"] == 1
    assert list(env["support"].iterdir()) == []


@pytest.mark.parametrize("bad", ["", "*", "../x", "a", "u_1_2_3_4_5", "11111111-aaaa-4bbb-8ccc-00000000000?"])
def test_an_id_that_is_not_a_plain_member_id_touches_nothing(env, bad):
    kept = [_avatar(env, UID), _image(env, UID, "t1", row=False)]
    out = env["ad"].remove_member_files(env["conn"], bad)
    assert out["ok"] is False and out["avatar"] == 0 and out["support_attachments"] == 0
    assert all(p.exists() for p in kept)


def test_a_failure_here_never_stops_the_deletion(env, monkeypatch):
    def boom(conn, uid):
        raise OSError("volume read-only")
    monkeypatch.setattr(env["ad"], "remove_member_files", boom)
    report = env["ad"].delete_account_now(env["conn"], UID, actor="test")
    assert report["deleted"] is True and report["files"]["ok"] is False
    assert env["conn"].execute("SELECT COUNT(*) FROM users WHERE id = ?", (UID,)).fetchone()[0] == 0


def test_the_retired_trade_log_loses_the_members_entries_and_only_theirs(env, tmp_path, monkeypatch):
    """`TRADES_FILE` (/data/trades.json), the personal trade log retired 2026-06-02: nothing writes it, the
    data export still reads it, and each entry carries its member's `user_id`."""
    import json
    path = tmp_path / "trades.json"
    monkeypatch.setenv("TRADES_FILE", str(path))
    assert env["ad"].remove_member_files(env["conn"], UID)["legacy_trades"] == 0 and not path.exists()
    path.write_text(json.dumps([{"user_id": UID, "sym": "AAA"}, {"user_id": OTHER, "sym": "BBB"},
                                {"user_id": UID, "sym": "CCC"}]), encoding="utf-8")
    out = env["ad"].remove_member_files(env["conn"], UID)
    assert out["legacy_trades"] == 2 and out["ok"] is True
    assert json.loads(path.read_text(encoding="utf-8")) == [{"user_id": OTHER, "sym": "BBB"}]
    assert env["ad"].remove_member_files(env["conn"], UID)["legacy_trades"] == 0      # idempotent
    path.write_text("not json", encoding="utf-8")                                    # unreadable: reported, kept
    out = env["ad"].remove_member_files(env["conn"], UID)
    assert out["ok"] is False and path.read_text(encoding="utf-8") == "not json"
