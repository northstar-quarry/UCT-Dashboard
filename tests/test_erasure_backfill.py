"""The erasure backfill (`api/services/erasure_backfill.py`, `tools/erasure_backfill.py`): finishing the deletion
of accounts that were deleted before the purge reached every store.

Built on the end-to-end sandbox (`tests/test_account_deletion_end_to_end.py`): every store made by its own
module in tmp paths, every table of every database seeded for two members from the live schema, their files
written. One member is then deleted THE OLD WAY -- the account row and their voice sessions go, with foreign
keys off, and nothing else -- which is what a deletion before the purge existed left behind.

What these hold:
  * the default is a DRY RUN: it counts, names tables and ids, and changes nothing (no cell, no file, no backup);
  * `--apply` copies every database it will touch BEFORE the first delete, then leaves nothing of the deleted
    member anywhere, deletes the orphaned rows, keeps the tombstone's own time, never touches the other member,
    and a second run finds nothing to do;
  * an id that still has an account is refused and nothing is deleted;
  * a backup that cannot be made, or a database too large to copy, stops the run with nothing deleted;
  * an account deleted before tombstones existed is found by `--find-unknown` and acted on only when named.
No network: SnapTrade is the sandbox's fake.
"""
from __future__ import annotations

import sqlite3
import uuid

import pytest

from tests.test_alert_erasure import _MEMBER_COLUMNS
from tests.test_account_deletion_end_to_end import (  # noqa: F401  -- `world` is the fixture
    ALLOWED_AFTER, _HAND_SEEDED, _hits, _member, _seed_ai_search_log, _seed_db, _seed_files, world)

from api.services import account_tombstones as at
from api.services import erasure_backfill as eb
from api.services.journal_two.broker import pending_revokes

OLD = "2026-09-30T12:00:00+00:00"
#: The queue of SnapTrade revokes not yet confirmed: the one other place a deleted id is supposed to be.
PENDING = ("auth.db", pending_revokes.TABLE)
#: ⚠️ The backfill's one stated limit. These two tables hold an EMAIL ADDRESS and no account id, and an account
#: deleted long ago has no `users` row left to say what its address was, so its rows here cannot be found.
#: (A deletion since #5797 reads the address first and deletes them.) Named, so the limit cannot widen unseen.
BY_EMAIL_ONLY = {("auth.db", "waitlist"): 1, ("auth.db", "ltr_call_requests"): 1}


def _two_members(world):
    gone = _member(f"gone-{uuid.uuid4().hex[:10]}@example.test")
    stays = _member(f"stays-{uuid.uuid4().hex[:10]}@example.test")
    for path in world.db_files():
        _seed_db(path, [gone, stays], _HAND_SEEDED.get(path.name, set()))
    _seed_ai_search_log(world.data / "ai_search_log.db", [gone, stays])
    _seed_files(world, [gone, stays])
    return gone, stays


def _delete_the_old_way(world, member, *, tombstone=True):
    """The account row and the member's voice sessions go, foreign keys off: every other row, every file and
    the transcripts that hung off those sessions stay behind."""
    conn = sqlite3.connect(world.data / "auth.db")
    try:
        conn.execute("PRAGMA foreign_keys=OFF")
        conn.execute("DELETE FROM voice_sessions WHERE user_id = ?", (member["id"],))
        conn.execute("DELETE FROM users WHERE id = ?", (member["id"],))
        at.ensure_table(conn)
        conn.execute(f"DELETE FROM {at.TABLE} WHERE user_id = ?", (member["id"],))
        if tombstone:
            conn.execute(f"INSERT INTO {at.TABLE} (user_id, deleted_at, offsite_at) VALUES (?, ?, ?)",
                         (member["id"], OLD, OLD))
        conn.commit()
    finally:
        conn.close()


def _left(world, member):
    return {k: v for k, v in _hits(world, member).items() if k not in ALLOWED_AFTER and k != PENDING}


def _cli(argv):
    import importlib.util
    from pathlib import Path
    spec = importlib.util.spec_from_file_location(
        "erasure_backfill_cli", Path(__file__).resolve().parents[1] / "tools" / "erasure_backfill.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.main(argv)


def test_the_default_is_a_dry_run_that_counts_everything_and_changes_nothing(world, capsys, tmp_path_factory):
    gone, stays = _two_members(world)
    _delete_the_old_way(world, gone)
    before_gone, before_stays = _hits(world, gone), _hits(world, stays)
    files_before = sorted(p.relative_to(world.tmp).as_posix() for p in world.tmp.rglob("*") if p.is_file()
                          and p.suffix not in (".db-wal", ".db-shm"))

    plan = eb.plan()
    assert plan["targets"]["ids"] == [gone["id"]] and plan["targets"]["refused"] == []
    inv = plan["inventory"]
    assert inv["total_rows"] > 250 and inv["accounts_with_rows"] == 1 and inv["errors"] == [], inv["errors"]
    named = {(r["db"], r["table"]) for r in inv["rows"]}
    for must in (("client_errors.db", "client_errors"), ("hub_reports.db", "hub_reports"),
                 ("patterns.db", "pattern_feedback"), ("pattern_vision.db", "pattern_feedback"),
                 ("indicator_demand.db", "demand_rows"), ("ai_search_log.db", "ai_search_log"),
                 ("ai_search_log.db", "ai_search_usage"), ("flow_explain.db", "flow_explain_user_requests"),
                 ("breadth_custom_metrics.db", "metric"), ("auth.db", "j2_notes"), ("auth.db", "user_preferences"),
                 ("auth.db", "indicator_gap_hits"), ("community.db", "floor_votes")):
        assert must in named, f"the inventory did not count {must}"
    assert not {r["table"] for r in inv["rows"]} & eb.EXPECTED
    assert set(inv["files"]) == {"profile pictures", "support images", "journal attachment folders",
                                 "community upload folders", "retired trade log entries"}, inv["files"]
    assert plan["orphans"].get("voice_transcripts.session_id -> voice_sessions", 0) >= 1, plan["orphans"]
    assert plan["nothing_to_do"] is False

    assert _cli([]) == 1                                   # something to backfill: non-zero, and still a dry run
    out = capsys.readouterr().out
    assert out.startswith("DRY RUN: nothing was written.") and gone["id"] in out and "client_errors.user_id" in out
    assert gone["email"] not in out and stays["email"] not in out and stays["id"] not in out

    assert _hits(world, gone) == before_gone and _hits(world, stays) == before_stays
    assert sorted(p.relative_to(world.tmp).as_posix() for p in world.tmp.rglob("*") if p.is_file()
                  and p.suffix not in (".db-wal", ".db-shm")) == files_before       # no backup, no new file


def test_apply_backs_up_first_then_leaves_nothing_and_is_idempotent(world, capsys, tmp_path_factory):
    gone, stays = _two_members(world)
    _delete_the_old_way(world, gone)
    before_stays = _hits(world, stays)
    backups = tmp_path_factory.mktemp("backups") / "run-1"

    assert _cli(["--apply", "--backup-dir", str(backups)]) == 0
    out = capsys.readouterr().out
    assert "OK: nothing left behind." in out and "This copy still holds the erased accounts." in out
    assert gone["email"] not in out

    # the copies were taken BEFORE the first delete: they still hold the member, in every database touched
    assert (backups / "auth.db").is_file() and (backups / "client_errors.db").is_file()
    k = sqlite3.connect(backups / "auth.db")
    try:
        assert k.execute("SELECT COUNT(*) FROM j2_notes WHERE user_id = ?", (gone["id"],)).fetchone()[0] == 1
        assert k.execute("PRAGMA quick_check").fetchone()[0] == "ok"
    finally:
        k.close()

    assert _left(world, gone) == BY_EMAIL_ONLY, _left(world, gone)
    assert _hits(world, stays) == before_stays
    k = sqlite3.connect(world.data / "auth.db")
    try:
        assert eb.orphaned_dependents(k) == {}
        assert k.execute(f"SELECT deleted_at FROM {at.TABLE} WHERE user_id = ?", (gone["id"],)).fetchone()[0] == OLD
        assert k.execute("SELECT COUNT(*) FROM voice_transcripts").fetchone()[0] >= 1      # the other member's
    finally:
        k.close()

    # a second run: nothing to do, no second backup
    again = tmp_path_factory.mktemp("backups") / "run-2"
    assert _cli(["--apply", "--backup-dir", str(again)]) == 0
    assert not again.exists()
    assert _cli([]) == 0


def test_an_id_that_still_has_an_account_is_refused_and_nothing_is_deleted(world, capsys, tmp_path_factory):
    gone, stays = _two_members(world)
    _delete_the_old_way(world, gone)
    before_gone, before_stays = _hits(world, gone), _hits(world, stays)
    backups = tmp_path_factory.mktemp("backups") / "run"
    assert _cli(["--id", stays["id"]]) == 2
    assert _cli(["--apply", "--id", stays["id"], "--backup-dir", str(backups)]) == 2
    assert "still has an account" in capsys.readouterr().err
    with pytest.raises(ValueError):
        eb.apply([stays["id"]], backup_dir=backups)
    assert _hits(world, stays) == before_stays and _hits(world, gone) == before_gone and not backups.exists()
    # a tombstone whose account is still there (a deletion that was refused) is never a target either
    k = sqlite3.connect(world.data / "auth.db")
    k.execute(f"INSERT INTO {at.TABLE} (user_id, deleted_at) VALUES (?, ?)", (stays["id"], OLD))
    k.commit()
    k.close()
    plan = eb.plan()
    assert plan["targets"]["ids"] == [gone["id"]] and plan["targets"]["tombstoned_but_live"] == [stays["id"]]


def test_a_backup_that_cannot_be_made_stops_the_run_with_nothing_deleted(world, monkeypatch, tmp_path_factory, capsys):
    gone, stays = _two_members(world)
    _delete_the_old_way(world, gone)
    before = _hits(world, gone)
    # a database too large to copy, not named by the operator
    monkeypatch.setattr(eb, "MAX_BACKUP_BYTES", 1)
    backups = tmp_path_factory.mktemp("backups") / "too-big"
    assert _cli(["--apply", "--backup-dir", str(backups)]) == 2
    assert "nothing was deleted" in capsys.readouterr().err and not backups.exists()
    assert _hits(world, gone) == before
    # a copy that fails its check
    monkeypatch.setattr(eb, "MAX_BACKUP_BYTES", 4 * 1024 ** 3)

    def broken(names, dest, paths, **kw):
        raise eb.BackupFailed("auth.db: the copy failed its check: nothing was deleted")

    monkeypatch.setattr(eb, "backup", broken)
    with pytest.raises(eb.BackupFailed):
        eb.apply(backup_dir=tmp_path_factory.mktemp("backups") / "broken")
    assert _hits(world, gone) == before


def test_an_account_deleted_before_tombstones_existed_is_found_and_acted_on_only_when_named(
        world, capsys, tmp_path_factory):
    gone, stays = _two_members(world)
    _delete_the_old_way(world, gone, tombstone=False)
    found = eb.unknown_ids()
    assert gone["id"] in found["ids"] and stays["id"] not in found["ids"]
    assert found["ids"][gone["id"]][0] > 250
    plan = eb.plan()
    assert plan["targets"]["ids"] == [] and plan["inventory"]["total_rows"] == 0     # not a target unless named
    assert _cli(["--find-unknown"]) == 1                    # the orphaned transcripts alone are something to do
    assert gone["id"] in capsys.readouterr().out
    before_stays = _hits(world, stays)
    assert _cli(["--apply", "--id", gone["id"], "--backup-dir",
                 str(tmp_path_factory.mktemp("backups") / "run")]) == 0
    assert _left(world, gone) == BY_EMAIL_ONLY and _hits(world, stays) == before_stays
    k = sqlite3.connect(world.data / "auth.db")
    try:
        assert k.execute(f"SELECT COUNT(*) FROM {at.TABLE} WHERE user_id = ?", (gone["id"],)).fetchone()[0] == 1
    finally:
        k.close()
    assert gone["id"] not in eb.unknown_ids()["ids"]


def test_the_inventory_reads_every_spelling_the_census_knows():
    """One list of member columns, held to the census's: a spelling added there is counted here. The census's
    email columns and keyed-hash columns are not ids; the hashes have their own pass."""
    not_an_id = {"email", "user_email", "admin_email", "discord_user_id", "member_key", "user_bucket"}
    assert _MEMBER_COLUMNS - not_an_id <= eb.MEMBER_COLUMNS, sorted(_MEMBER_COLUMNS - not_an_id - eb.MEMBER_COLUMNS)


def test_the_inventory_connection_cannot_write(world):
    conn = eb._ro(str(world.data / "auth.db"))
    try:
        with pytest.raises(sqlite3.OperationalError):
            conn.execute("DELETE FROM users")
        with pytest.raises(sqlite3.OperationalError):
            conn.execute("CREATE TABLE x (y)")
    finally:
        conn.close()
    with pytest.raises(sqlite3.OperationalError):          # and it never creates a file that is not there
        eb._ro(str(world.data / "no-such-store.db"))
    assert not (world.data / "no-such-store.db").exists()


def test_an_account_that_exists_at_the_moment_of_its_delete_is_skipped(world, monkeypatch, tmp_path_factory):
    """The second look, taken immediately before each delete: the target list was read a moment earlier (a
    restore, a re-created account). Driven by handing `apply` a list that wrongly holds a live account."""
    gone, stays = _two_members(world)
    _delete_the_old_way(world, gone)
    before_stays = _hits(world, stays)
    real = eb.targets

    def stale(auth_conn, extra_ids=()):
        who = real(auth_conn, extra_ids)
        return {**who, "ids": sorted([*who["ids"], stays["id"]])}

    monkeypatch.setattr(eb, "targets", stale)
    report = eb.apply(backup_dir=tmp_path_factory.mktemp("backups") / "run")
    assert report["accounts"][stays["id"]] == "skipped: has an account" and report["ok"] is False
    assert report["accounts"][gone["id"]].startswith("done")
    assert _hits(world, stays) == before_stays and _left(world, gone) == BY_EMAIL_ONLY


def test_outside_a_deployed_service_the_tool_pins_the_sandbox_before_it_imports_the_app():
    """On a developer's machine `C:/data` is real. The tool arms the census (`import conftest`) before its first
    `api.*` import unless one of Railway's identity variables is set, and its list of those is conftest's."""
    import ast
    from pathlib import Path
    import conftest
    src = (Path(__file__).resolve().parents[1] / "tools" / "erasure_backfill.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    listed = next(ast.literal_eval(n.value) for n in tree.body if isinstance(n, ast.Assign)
                  and getattr(n.targets[0], "id", "") == "_RAILWAY_IDENTITY_ENV")
    assert tuple(listed) == tuple(conftest._RAILWAY_IDENTITY_ENV)
    module_level_api = [n for n in tree.body if isinstance(n, ast.ImportFrom) and (n.module or "").startswith("api")]
    assert not module_level_api, "an api import at module level runs before the pin"
    main = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "main")
    pin = min(n.lineno for n in ast.walk(main) if isinstance(n, ast.Import) and n.names[0].name == "conftest")
    first_api = min(n.lineno for n in ast.walk(main) if isinstance(n, ast.ImportFrom)
                    and (n.module or "").startswith("api"))
    assert pin < first_api
    guard = next(n for n in ast.walk(main) if isinstance(n, ast.If) and "_in_a_deployed_service" in ast.unparse(n.test))
    assert ast.unparse(guard.test) == "not _in_a_deployed_service()"
    assert any(isinstance(n, ast.Import) and n.names[0].name == "conftest" for n in guard.body)


def test_a_machine_with_no_account_database_has_nothing_to_do(world, monkeypatch, capsys):
    from api.services import auth_db
    monkeypatch.setattr(auth_db, "_DB_PATH", str(world.tmp / "nowhere" / "auth.db"))
    plan = eb.plan()
    assert plan["nothing_to_do"] is True and plan["targets"]["ids"] == [] and "no account database" in plan["note"]
    assert _cli([]) == 0 and "no account database" in capsys.readouterr().out
    assert not (world.tmp / "nowhere").exists()
