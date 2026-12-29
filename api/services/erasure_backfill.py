"""Erasure BACKFILL: finish the deletion of accounts that were deleted before the purge reached every store.

WHY THIS EXISTS (Lane X, 2026-12-22). PR #5797 made an account deletion erase every store. An account deleted
BEFORE it kept whatever the purge of its day did not reach: rows in the stores #5797 added that the 6-hourly
tombstone sweep does not revisit (browser error reports, hub reports, pattern feedback, the AI Search log,
indicator demand, ...), and rows that only hung off the member's rows (`voice_transcripts`), which the cascade
orphaned instead of deleting. An account deleted before tombstones existed (2026-09-27) has no tombstone at
all, so no sweep knows it.

THREE THINGS, AND ONLY THESE:
  * `inventory(ids)` -- READ ONLY. Every store database is opened `mode=ro` and every table is counted for the
    given account ids, by every column that can name a member, the two keyed hashes, and the member's files.
    Counts only: never a row's content. `orphaned_dependents` counts rows whose declared ON DELETE CASCADE
    parent row no longer exists. `unknown_ids` finds account ids that own rows but have neither a `users` row
    nor a tombstone.
  * `apply(ids)` -- DESTRUCTIVE, and only ever called with `--apply` by `tools/erasure_backfill.py`. For each
    id it runs THE ONE DELETION DOOR (`account_deletion.delete_account_now`, with the id's existing tombstone
    kept), then deletes the orphaned dependents, then counts again.
  * a BACKUP first: every database the inventory found rows in (and auth.db, which the door always writes) is
    copied with SQLite's online backup API and `quick_check`ed before the first delete. A copy that cannot be
    made stops the run with nothing deleted.

⚠️ ONE LIMIT. `waitlist` and `ltr_call_requests` hold an email address and no account id. An account deleted
long ago has no `users` row left to say what its address was, so its rows there cannot be found by this tool.
(A deletion since #5797 reads the address first and deletes them.)

⛔ A LIVE ACCOUNT IS NEVER A TARGET. An id that still has a `users` row is refused, by name, before anything
runs and again immediately before its own deletion. The door would delete it.

⛔ THE BACKUP HOLDS THE ERASED ACCOUNTS. It is the undo for a wrong delete, not a record to keep: remove the
directory once the result is verified. It is not in the 14-day backup rotation.
"""
from __future__ import annotations

import datetime as _dt
import glob
import json
import logging
import os
import sqlite3
from pathlib import Path
from typing import Any, Iterable

log = logging.getLogger("erasure_backfill")

#: Every spelling of a column that holds an account id. `tests/test_erasure_backfill.py` holds this to the
#: account-deletion census's own set (tests/test_alert_erasure.py), so a new spelling there is counted here.
MEMBER_COLUMNS = frozenset({
    "user_id", "member_id", "owner_id", "owner_user_id", "author_id", "created_by", "subscriber_id", "viewer_id",
    "follower_id", "referred_user_id", "referrer_user_id", "owner", "by_user", "snaptrade_user_id", "sender_id",
    "mentioned_user_id", "added_by_user_id", "completed_by", "updated_by", "reviewed_by", "handled_by",
    "hidden_by", "resolved_by", "decided_by", "verified_by", "asked_by",
    # community.db's two-sided tables
    "actor_id", "target_user_id", "blocker_id", "blocked_id", "reporter_id",
})
#: Tables where a deleted account's id is SUPPOSED to be: the deletion marker, and the queue of SnapTrade
#: revokes not yet confirmed. Never counted as left behind.
EXPECTED = frozenset({"account_tombstones", "j2_broker_pending_revokes"})
#: A database larger than this is not copied whole by the backup step; a run that would delete from one stops
#: unless the operator names it (`allow_unbacked`). patterns.db is 28 GB on production.
MAX_BACKUP_BYTES = 4 * 1024 ** 3
_CHUNK = 400


# ── where the stores are: each from its own module, read at call time ───────────────────────

def store_paths() -> dict[str, str]:
    """{database file name: path} for auth.db and every store an account deletion reaches. A store whose
    module cannot say where it lives is left out and named in `errors` by the callers."""
    from api.services import auth_db
    out: dict[str, str] = {"auth.db": str(auth_db._DB_PATH)}

    def add(name: str, fn) -> None:
        try:
            p = fn()
            if p:
                out.setdefault(name, str(p))
        except Exception as e:  # noqa: BLE001 -- one store never hides the others
            log.warning("erasure backfill: no path for %s: %s", name, e)

    from api.services import alert_erasure, community_erasure, member_store_erasure, user_definitions_erasure
    for store in (*alert_erasure.STORES, *member_store_erasure.STORES):
        add(store.db, store.path)
    add("user_definitions.db", user_definitions_erasure.live_path)
    add("community.db", community_erasure.live_path)
    return out


def _ro(path: str) -> sqlite3.Connection:
    """Read only, for real: SQLite refuses every write on this connection, and never creates the file."""
    conn = sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True, timeout=3)
    conn.execute("PRAGMA query_only=1")
    return conn


def _tables(conn: sqlite3.Connection) -> list[str]:
    return [r[0] for r in conn.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")]


def _count_in(conn, table: str, col: str, values: dict[str, str]) -> tuple[int, set[str]]:
    """(rows, accounts) of `table` whose `col` is one of `values` (a value -> the account it stands for)."""
    keys, rows, accounts = list(values), 0, set()
    for i in range(0, len(keys), _CHUNK):
        chunk = keys[i:i + _CHUNK]
        marks = ",".join("?" * len(chunk))
        for value, n in conn.execute(
                f'SELECT "{col}", COUNT(*) FROM "{table}" WHERE "{col}" IN ({marks}) GROUP BY 1', chunk):
            rows += n
            accounts.add(values[value])
    return rows, accounts


# ── targets ─────────────────────────────────────────────────────────────────────────────────

def targets(auth_conn: sqlite3.Connection, extra_ids: Iterable[str] = ()) -> dict[str, Any]:
    """Who a backfill may act on: every tombstoned id with no `users` row, plus `extra_ids` (ids that own rows
    but were deleted before tombstones existed). `refused` names every id that still has a `users` row."""
    from api.services import account_tombstones as at
    try:
        tombs = at.tombstones_in(auth_conn)
    except sqlite3.Error:
        tombs = {}
    asked = [str(u).strip() for u in extra_ids if str(u).strip()]
    live = set(at.present_in(auth_conn, [*tombs, *asked]))
    ids = sorted({u for u in [*tombs, *asked] if u not in live})
    return {"ids": ids, "tombstones": dict(tombs), "refused": sorted(live & set(asked)),
            "tombstoned_but_live": sorted(live & set(tombs)), "without_tombstone": sorted(set(ids) - set(tombs))}


# ── the inventory (read only) ───────────────────────────────────────────────────────────────

def _hash_maps(ids: list[str]) -> dict[str, dict[str, str]]:
    """{database file: {keyed hash: account id}} for the stores that key a member by a hash of their id."""
    out: dict[str, dict[str, str]] = {}
    try:
        from api.services import indicator_demand
        out["indicator_demand.db"] = {indicator_demand.member_key(u): u for u in ids}
    except Exception as e:  # noqa: BLE001
        log.warning("erasure backfill: indicator_demand key: %s", e)
    try:
        from api.services import indicator_support
        out["auth.db"] = {indicator_support.member_key(u): u for u in ids}
    except Exception as e:  # noqa: BLE001
        log.warning("erasure backfill: indicator_support key: %s", e)
    return out


def _count_ai_search_log(conn, ids: list[str]) -> list[tuple[str, int, set[str]]]:
    """ai_search_log.db keys a member by a hash that changes every ET day: computed for every day it holds."""
    from api.services import ai_search_log
    found = []
    for table, col in (("ai_search_log", "user_bucket"), ("ai_search_usage", "bucket")):
        rows, accounts = 0, set()
        try:
            days = [r[0] for r in conn.execute(f"SELECT DISTINCT day_et FROM {table} WHERE day_et IS NOT NULL")]
        except sqlite3.Error:
            continue
        for day in days:
            buckets = {ai_search_log._user_bucket(u, day): u for u in ids}
            marks = ",".join("?" * len(buckets))
            for value, n in conn.execute(f"SELECT {col}, COUNT(*) FROM {table} WHERE day_et = ? AND {col} IN "
                                         f"({marks}) GROUP BY 1", [day, *buckets]):
                rows += n
                accounts.add(buckets[value])
        if rows:
            found.append((f"{table}.{col}", rows, accounts))
    return found


def _files(ids: list[str]) -> dict[str, dict[str, int]]:
    """{kind: {"files": n, "accounts": n}} for the member files a deletion removes. Names only, never read."""
    out: dict[str, dict[str, int]] = {}

    def note(kind: str, per_id: dict[str, int]) -> None:
        hit = {u: n for u, n in per_id.items() if n}
        if hit:
            out[kind] = {"files": sum(hit.values()), "accounts": len(hit)}

    try:
        from api.routers import avatar
        note("profile pictures", {u: int((Path(avatar.AVATAR_DIR) / f"{u}.webp").is_file()) for u in ids})
    except Exception:  # noqa: BLE001
        pass
    try:
        from api.services import support_attachments
        note("support images", {u: len(glob.glob(str(Path(support_attachments.ATTACH_DIR) / f"{glob.escape(u)}_*")))
                                for u in ids})
    except Exception:  # noqa: BLE001
        pass
    try:
        from api.services.journal_two.attachment_root import LEGACY_ATTACHMENT_ROOT, attachment_root
        note("journal attachment folders", {u: sum(int((root / u).is_dir()) for root in
                                                   (attachment_root(), LEGACY_ATTACHMENT_ROOT)) for u in ids})
    except Exception:  # noqa: BLE001
        pass
    try:
        from api.services import community_erasure
        note("community upload folders", {u: int((Path(community_erasure._upload_root()) / u).is_dir()) for u in ids})
    except Exception:  # noqa: BLE001
        pass
    try:
        rows = json.loads(Path(os.environ.get("TRADES_FILE", "/data/trades.json")).read_text(encoding="utf-8"))
        want = set(ids)
        per = {u: 0 for u in ids}
        for r in rows if isinstance(rows, list) else ():
            if isinstance(r, dict) and str(r.get("user_id")) in want:
                per[str(r.get("user_id"))] += 1
        note("retired trade log entries", per)
    except (OSError, ValueError):
        pass
    return out


def inventory(ids: Iterable[str], paths: dict[str, str] | None = None) -> dict[str, Any]:
    """What the given account ids still own, everywhere. READ ONLY. Returns
    {"rows": [{"db", "table", "column", "rows", "accounts"}], "files": {...}, "absent": [...], "errors": [...],
     "total_rows", "accounts_with_rows"}; `EXPECTED` tables are not counted."""
    ids = sorted({str(u) for u in ids if u})
    paths = store_paths() if paths is None else paths
    out: dict[str, Any] = {"rows": [], "files": {}, "absent": [], "errors": [], "total_rows": 0,
                           "accounts_with_rows": 0}
    if not ids:
        return out
    by_id = {u: u for u in ids}
    hashed = _hash_maps(ids)
    seen: set[str] = set()
    for name, path in sorted(paths.items()):
        if not os.path.exists(path):
            out["absent"].append(name)
            continue
        try:
            conn = _ro(path)
        except sqlite3.Error as e:
            out["errors"].append(f"{name}: {e}")
            continue
        try:
            for table in _tables(conn):
                if table in EXPECTED:
                    continue
                try:
                    cols = {r[1].lower() for r in conn.execute(f'PRAGMA table_info("{table}")')}
                except sqlite3.Error:
                    continue
                wanted = [(c, by_id) for c in sorted(cols & MEMBER_COLUMNS)]
                if "member_key" in cols and name in hashed:
                    wanted.append(("member_key", hashed[name]))
                for col, values in wanted:
                    try:
                        rows, accounts = _count_in(conn, table, col, values)
                    except sqlite3.Error as e:
                        out["errors"].append(f"{name} {table}.{col}: {e}")
                        continue
                    if rows:
                        out["rows"].append({"db": name, "table": table, "column": col, "rows": rows,
                                            "accounts": len(accounts)})
                        seen |= accounts
            if name == "ai_search_log.db":
                for label, rows, accounts in _count_ai_search_log(conn, ids):
                    table, col = label.split(".")
                    out["rows"].append({"db": name, "table": table, "column": col, "rows": rows,
                                        "accounts": len(accounts)})
                    seen |= accounts
        except Exception as e:  # noqa: BLE001 -- one store never hides the others
            out["errors"].append(f"{name}: {type(e).__name__}: {e}")
        finally:
            conn.close()
    out["files"] = _files(ids)
    out["total_rows"] = sum(r["rows"] for r in out["rows"])
    out["accounts_with_rows"] = len(seen)
    return out


def unknown_ids(paths: dict[str, str] | None = None) -> dict[str, Any]:
    """Account ids (UUID-shaped) that own rows in a member column but have NEITHER a `users` row NOR a
    tombstone: accounts deleted before tombstones existed. READ ONLY. {"ids": {id: [rows, places]}, "errors"}.
    These are candidates, never targets: an operator reads them and passes the ones that are accounts."""
    paths = store_paths() if paths is None else paths
    out: dict[str, Any] = {"ids": {}, "errors": []}
    auth = _ro(paths["auth.db"])
    try:
        known = {r[0] for r in auth.execute("SELECT id FROM users")}
        try:
            known |= {r[0] for r in auth.execute("SELECT user_id FROM account_tombstones")}
        except sqlite3.Error:
            pass
    finally:
        auth.close()
    for name, path in sorted(paths.items()):
        if not os.path.exists(path):
            continue
        try:
            conn = _ro(path)
        except sqlite3.Error as e:
            out["errors"].append(f"{name}: {e}")
            continue
        try:
            for table in _tables(conn):
                if table in EXPECTED:
                    continue
                try:
                    cols = {r[1].lower() for r in conn.execute(f'PRAGMA table_info("{table}")')}
                except sqlite3.Error:
                    continue
                for col in sorted(cols & MEMBER_COLUMNS):
                    try:
                        found = conn.execute(
                            f'SELECT "{col}", COUNT(*) FROM "{table}" WHERE length("{col}") = 36 AND '
                            f'substr("{col}", 9, 1) = \'-\' AND substr("{col}", 24, 1) = \'-\' GROUP BY 1').fetchall()
                    except sqlite3.Error as e:
                        out["errors"].append(f"{name} {table}.{col}: {e}")
                        continue
                    for value, n in found:
                        if value not in known:
                            entry = out["ids"].setdefault(value, [0, 0])
                            entry[0] += n
                            entry[1] += 1
        finally:
            conn.close()
    return out


# ── rows that hang off a row that is gone ───────────────────────────────────────────────────

def _cascade_keys(conn: sqlite3.Connection) -> list[tuple[str, str, str, str]]:
    """(child table, child column, parent table, parent column) for every declared ON DELETE CASCADE key whose
    parent is not `users` (a row of `users` going is the deletion itself, which the door handles)."""
    out = []
    for child in _tables(conn):
        for fk in conn.execute(f'PRAGMA foreign_key_list("{child}")').fetchall():
            parent, col, to_col = fk[2], fk[3], fk[4]
            if parent == "users" or (fk[6] or "").upper() != "CASCADE":
                continue
            if not to_col:
                pk = [c[1] for c in conn.execute(f'PRAGMA table_info("{parent}")').fetchall() if c[5]]
                if len(pk) != 1:
                    continue
                to_col = pk[0]
            out.append((child, col, parent, to_col))
    return out


def orphaned_dependents(conn: sqlite3.Connection) -> dict[str, int]:
    """{"child.column -> parent": rows} whose declared parent row no longer exists. With foreign keys ON,
    SQLite would have deleted every one of them; the account cascade runs with them OFF and, until #5797, left
    these behind (`voice_transcripts` whose `voice_sessions` row went with a deleted account)."""
    out: dict[str, int] = {}
    for child, col, parent, to_col in _cascade_keys(conn):
        try:
            n = conn.execute(f'SELECT COUNT(*) FROM "{child}" WHERE "{col}" IS NOT NULL AND "{col}" NOT IN '
                             f'(SELECT "{to_col}" FROM "{parent}")').fetchone()[0]
        except sqlite3.Error:
            continue
        if n:
            out[f"{child}.{col} -> {parent}"] = n
    return out


def delete_orphaned_dependents(conn: sqlite3.Connection) -> dict[str, int]:
    """Delete what `orphaned_dependents` counts, deepest chains included (repeated until nothing goes).
    One commit. Returns {"child.column -> parent": rows deleted}."""
    out: dict[str, int] = {}
    for _ in range(6):
        went = 0
        for child, col, parent, to_col in _cascade_keys(conn):
            try:
                cur = conn.execute(f'DELETE FROM "{child}" WHERE "{col}" IS NOT NULL AND "{col}" NOT IN '
                                   f'(SELECT "{to_col}" FROM "{parent}")')
            except sqlite3.Error:
                continue
            n = cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
            if n:
                key = f"{child}.{col} -> {parent}"
                out[key] = out.get(key, 0) + n
                went += n
        if not went:
            break
    conn.commit()
    return out


# ── the backup ──────────────────────────────────────────────────────────────────────────────

class BackupFailed(RuntimeError):
    """A database could not be copied. Nothing has been deleted."""


def backup(names: Iterable[str], dest: Path, paths: dict[str, str], *,
           allow_unbacked: Iterable[str] = ()) -> dict[str, Any]:
    """Copy each named database into `dest` with SQLite's online backup API (never a file copy of a WAL
    database) and `quick_check` the copy. Raises BackupFailed, with nothing deleted, on any failure, and on a
    database over MAX_BACKUP_BYTES that the operator did not name in `allow_unbacked`."""
    allow = set(allow_unbacked)
    made: dict[str, Any] = {"dir": str(dest), "copies": {}, "skipped": []}
    too_big = [n for n in names if n not in allow and os.path.getsize(paths[n]) > MAX_BACKUP_BYTES]
    if too_big:
        raise BackupFailed(f"{', '.join(sorted(too_big))} is larger than {MAX_BACKUP_BYTES >> 30} GiB and would not be "
                           "copied: nothing was deleted. Back it up another way, then name it with --allow-unbacked")
    dest.mkdir(parents=True, exist_ok=False)
    for name in sorted(set(names)):
        if name in allow:
            made["skipped"].append(name)
            continue
        target = dest / name
        try:
            src = _ro(paths[name])
            try:
                dst = sqlite3.connect(target)
                try:
                    src.backup(dst)
                    verdict = dst.execute("PRAGMA quick_check").fetchone()[0]
                finally:
                    dst.close()
            finally:
                src.close()
        except sqlite3.Error as e:
            raise BackupFailed(f"{name}: {e}: nothing was deleted") from e
        if verdict != "ok":
            raise BackupFailed(f"{name}: the copy failed its check ({verdict}): nothing was deleted")
        made["copies"][name] = target.stat().st_size
    return made


def default_backup_dir(now: _dt.datetime | None = None) -> Path:
    """`<the volume>/backups/erasure-backfill-<UTC stamp>`, beside auth.db (the repo's existing place)."""
    from api.services import auth_db
    now = now or _dt.datetime.now(_dt.timezone.utc)
    return Path(auth_db._DB_PATH).resolve().parent / "backups" / f"erasure-backfill-{now:%Y%m%dT%H%M%SZ}"


# ── apply ───────────────────────────────────────────────────────────────────────────────────

def plan(extra_ids: Iterable[str] = ()) -> dict[str, Any]:
    """The dry run: who would be acted on, what they still own, and the orphaned rows. READ ONLY."""
    paths = store_paths()
    if not os.path.exists(paths["auth.db"]):
        # No account database on this machine (a sandbox, a service with no volume): nobody to act on.
        who = {"ids": [], "tombstones": {}, "refused": [], "tombstoned_but_live": [], "without_tombstone": []}
        return {"targets": who, "inventory": inventory([], paths), "orphans": {}, "paths": paths,
                "nothing_to_do": True, "note": f"no account database at {paths['auth.db']}"}
    auth = _ro(paths["auth.db"])
    try:
        who = targets(auth, extra_ids)
        orphans = orphaned_dependents(auth)
    finally:
        auth.close()
    inv = inventory(who["ids"], paths)
    return {"targets": who, "inventory": inv, "orphans": orphans, "paths": paths,
            "nothing_to_do": not inv["total_rows"] and not inv["files"] and not orphans}


def apply(extra_ids: Iterable[str] = (), *, backup_dir: Path | None = None,
          allow_unbacked: Iterable[str] = (), now: _dt.datetime | None = None) -> dict[str, Any]:
    """⛔ DESTRUCTIVE. Back up, then finish each target's deletion through the one door, delete the orphaned
    dependents, and count again. Raises BackupFailed (nothing deleted) if a copy cannot be made, and
    ValueError (nothing deleted) if an id given by hand still has a `users` row."""
    from api.services import account_deletion, account_tombstones as at
    from api.services.auth_db import get_connection

    before = plan(extra_ids)
    who, paths = before["targets"], before["paths"]
    if who["refused"]:
        raise ValueError(f"refused: {who['refused']} still has an account. Nothing was deleted.")
    report: dict[str, Any] = {"before": before, "backup": None, "accounts": {}, "orphans_deleted": {},
                              "after": None, "ok": True}
    if before["nothing_to_do"]:
        report["after"] = before
        return report
    touched = sorted({"auth.db"} | {r["db"] for r in before["inventory"]["rows"]})
    report["backup"] = backup(touched, backup_dir or default_backup_dir(now), paths, allow_unbacked=allow_unbacked)

    conn = get_connection()
    try:
        for uid in who["ids"]:
            if at.present_in(conn, [uid]):                 # checked again, here, immediately before the delete
                report["accounts"][uid] = "skipped: has an account"
                report["ok"] = False
                continue
            try:
                done = account_deletion.delete_account_now(conn, uid, actor="erasure-backfill",
                                                           keep_existing_tombstone=True)
                purge = done.get("journal_two_purge") or {}
                report["accounts"][uid] = "done" if purge.get("ok", False) else f"done with errors: {purge.get('errors')}"
            except Exception as e:  # noqa: BLE001 -- one account never stops the others; said, and counted below
                try:
                    conn.rollback()
                except sqlite3.Error:
                    pass
                report["accounts"][uid] = f"failed: {getattr(e, 'detail', None) or e}"
                report["ok"] = False
        report["orphans_deleted"] = delete_orphaned_dependents(conn)
    finally:
        conn.close()
    report["after"] = plan(extra_ids)
    report["ok"] = report["ok"] and report["after"]["nothing_to_do"]
    return report
