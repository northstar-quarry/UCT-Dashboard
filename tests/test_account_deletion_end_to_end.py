"""Account deletion, END TO END: a real account, every store, the real deletion, then a search.

Lane X, 2026-12-21. The public page (https://uctintelligence.com/delete-account) and the Privacy Policy
say a deleted account's data is erased. The other erasure rails each prove one store against the list of
tables that store's purge names; none of them can see a table nobody listed. This one does not start from
a list. In a sandbox (tmp paths only, no network, never a shared data root):

  1. two members are created by the product's own `create_user`, in a fresh auth.db built by the product's
     own `init_db`, and every other store is built by its own module;
  2. EVERY table of EVERY database is seeded for both members from its live schema: each column that can
     name a member (any spelling the account-deletion census knows) gets their id or their email, and each
     table that only hangs off a member's row by a declared key gets a row hanging off theirs. The two
     stores that keep a member under a keyed hash get the real hash. Their files are written too: profile
     picture, support image, journal attachments, community uploads, the retired trade log;
  3. one member deletes their account through the product's own self-serve door: the request, the 30-day
     wait (nothing is erased on day 29), the executor on day 30;
  4. then EVERY cell of EVERY table of EVERY database, every file name and the bytes of every other file
     are searched for that member's id, email, and each keyed hash of their id.

Nothing may be found, except where `ALLOWED_AFTER` names the place and says why. The other member's rows,
counted the same way before and after, must be exactly what they were.

The SnapTrade half runs against a fake SnapTrade that is DOWN when the deletion happens: the revoke must
survive that, be sent again, and the queue row must leave only when SnapTrade's own user list no longer
holds the member.
"""
from __future__ import annotations

import importlib
import json
import re
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from tests.test_alert_erasure import _MEMBER_COLUMNS, _OVERRIDES  # the census's own spellings, never a copy

from api.services import account_tombstones as at

#: Columns that name a member in the stores the census's CREATE TABLE read does not reach by name
#: (community.db's two-sided tables). The census's own set, plus these.
_MORE_MEMBER_COLUMNS = {"actor_id", "target_user_id", "blocker_id", "blocked_id", "reporter_id"}
MEMBER_COLUMNS = _MEMBER_COLUMNS | _MORE_MEMBER_COLUMNS
_EMAIL_COLUMNS = {"email", "user_email", "admin_email"}

#: (database file, table) -> why a deleted member's id may still be there. Nothing else may hold it.
ALLOWED_AFTER = {
    ("auth.db", "account_tombstones"): "the deletion marker: the member's id and the time, nothing else; it is "
                                       "what makes a restored backup delete them again (stated on the page)",
}
#: Tables whose member column is a keyed hash, seeded by hand below instead of by the generic filler. And one the filler
#: must not write at all: discord_reports' `discord_user_id` is a DISCORD id, never a member's (tests/test_alert_erasure.py
#: KNOWN_UNPURGED says why and when its rows are deleted), so a member id written there would be a row no deletion owns.
_HAND_SEEDED = {"ai_search_log.db": {"ai_search_log", "ai_search_usage", "ai_search_feedback"},
                "auth.db": {"discord_reports"}}
#: Tables the generic filler must not write: virtual tables and their shadow tables, SQLite's own.
_SKIP_PREFIXES = ("sqlite_",)

T0 = datetime(2026, 12, 21, 15, 0, tzinfo=timezone.utc)


# ── the sandbox: every store at a tmp path, built by its own module ──────────────────────────

class World:
    def __init__(self, tmp: Path):
        self.tmp = tmp
        self.data = tmp / "data"
        self.data.mkdir()
        self.setup_errors: dict[str, str] = {}
        self.dbs: dict[str, Path] = {}

    def attempt(self, name: str, fn) -> None:
        try:
            fn()
        except Exception as e:  # noqa: BLE001 -- recorded; the must-have list below decides
            self.setup_errors[name] = f"{type(e).__name__}: {e}"

    def db_files(self) -> list[Path]:
        return sorted(p for p in self.tmp.rglob("*.db") if p.is_file())


@pytest.fixture
def world(tmp_path, monkeypatch):
    w = World(tmp_path)
    d = w.data
    for v in ("AUTHDB_BACKUP_ENABLED", "ACCOUNT_DELETION_GRACE_DAYS", "STRIPE_SECRET_KEY"):
        monkeypatch.delenv(v, raising=False)
    env = {
        at.LOCAL_STORE_ENV: str(tmp_path / "tombstones"),
        "AUTH_DB_PATH": str(d / "auth.db"),
        "DATA_DIR": str(d),
        "ACCOUNT_SELF_DELETE_ENABLED": "1",
        "COMMUNITY_DB_PATH": str(d / "community.db"),
        "COMMUNITY_UPLOAD_DIR": str(d / "community_uploads"),
        "J2_ATTACHMENT_ROOT": str(d / "j2_attachments"),
        "TRADES_FILE": str(d / "trades.json"),
        "THEME_SETS_DB_PATH": str(d / "theme_sets.db"),
        "PATTERN_DB_PATH": str(d / "patterns.db"),
        "PATTERN_VISION_DB_PATH": str(d / "pattern_vision.db"),
        "HUB_REPORTS_DB_PATH": str(d / "hub_reports.db"),
        "CLIENT_ERRORS_DB_PATH": str(d / "client_errors.db"),
        "FLOW_EXPLAIN_DB_PATH": str(d / "flow_explain.db"),
        "BREADTH_CUSTOM_DB": str(d / "breadth_custom.db"),
        "INDICATOR_DEMAND_DB_PATH": str(d / "indicator_demand.db"),
        "AI_SEARCH_LOG_DB_PATH": str(d / "ai_search_log.db"),
        "CHART_IQ_FEEDBACK_DB": str(d / "chart_iq_feedback.db"),
        "AI_SEARCH_MEMBER_DB_PATH": str(d / "ai_search_member.db"),
        "MEMBER_SERIES_DB_PATH": str(d / "member_series.db"),
        "SCREENER_DB_PATH": str(d / "screener.db"),
        "PUSH_SECRET": "end-to-end-test-secret",
        "SNAPTRADE_CLIENT_ID": "test-client",
        "SNAPTRADE_CONSUMER_KEY": "test-key",
    }
    for k, v in env.items():
        monkeypatch.setenv(k, v)

    from api.services import auth_db
    importlib.reload(auth_db)
    auth_db.init_db()
    from api.services import totp_service
    monkeypatch.setattr(totp_service, "_schema_ready", False)

    # Each store's own path authority, then its own schema.
    def attr(module, name, value):
        monkeypatch.setattr(importlib.import_module(module), name, value)

    for module, name, file in (
        ("api.services.workspace_doc_store", "_DB_PATH", "workspace_docs.db"),
        ("api.services.charts_layout_service", "_DB_PATH", "charts_layouts.db"),
        ("api.services.wire_feedback_store", "_DB_PATH", "wire_feedback.db"),
        ("api.services.education_service", "_DB_PATH", "education.db"),
        ("api.services.uct_agent.store", "_DB_PATH", "uct_agent.db"),
        ("api.services.study_store", "_DB_PATH", "study.db"),
        ("api.services.user_definitions", "_DB_PATH", "user_definitions.db"),
        ("api.services.alert_taxonomy.db", "DB_PATH", "alert_taxonomy.db"),
        ("api.services.calendar_alerts", "_DB_PATH", "calendar_alerts.db"),
        ("api.services.transcript_keyword_alerts", "DB_PATH", "transcript_alerts.db"),
        ("api.services.catalyst.store", "_DB_PATH", "catalysts.db"),
    ):
        w.attempt(f"path:{module}", lambda m=module, n=name, f=file: attr(m, n, str(d / f)))
    w.attempt("path:avatar", lambda: attr("api.routers.avatar", "AVATAR_DIR", d / "avatars"))
    w.attempt("path:support", lambda: attr("api.services.support_attachments", "ATTACH_DIR",
                                           d / "support_attachments"))
    w.attempt("path:agent-ready", lambda: attr("api.services.uct_agent.store", "_READY", False))
    w.attempt("path:theme-sets", lambda: attr("api.services.theme_sets", "_inited", False))
    # breadth_custom remembers, per process, that it has built its two schemas: a fresh file needs them again.
    w.attempt("path:breadth-metrics", lambda: attr("api.services.breadth_custom", "_metrics_ready", False))
    w.attempt("path:breadth-minutes", lambda: attr("api.services.breadth_custom", "_schema_ready", False))

    def build():
        from api.services import (workspace_doc_store, artifact_versions, charts_layout_service, theme_sets,
                                  wire_feedback_store, education_service, hub_reports, client_errors,
                                  indicator_demand, ai_search_log, study_store, user_definitions,
                                  member_series, ai_search_member, rare_preview, breadth_custom,
                                  community_store, alert_sound_store, table_test)
        from api.services.pattern_engine import pattern_db
        from api.services.pattern_vision import store as pv
        from api.services.uct_agent import store as agent
        from api.services.chart_iq import feedback as ciq
        from api import flow_explain
        steps = {
            "workspace_docs": lambda: workspace_doc_store._connect().close(),
            "artifact_versions": lambda: artifact_versions._connect().close(),
            "charts_layouts": charts_layout_service._init_db,
            "theme_sets": theme_sets.init_db,
            "wire_feedback": wire_feedback_store._init_db,
            "education": education_service._init_db,
            "patterns": pattern_db.init_db,
            "pattern_vision": pv.init_db,
            "rare_preview": lambda: rare_preview._connect().close(),
            "hub_reports": hub_reports.init_db,
            "client_errors": lambda: client_errors._connect().close(),
            "flow_explain": lambda: flow_explain._connect().close(),
            "breadth_metrics": lambda: breadth_custom._mconn().close(),
            "indicator_demand": lambda: indicator_demand.connect().close(),
            "ai_search_log": lambda: (ai_search_log._reset_for_tests(), ai_search_log._ensure_init()),
            "study": study_store.init_db,
            "user_definitions": user_definitions._init_db,
            "uct_agent": lambda: agent._connect().close(),
            "chart_iq_feedback": lambda: ciq._conn().close(),
            "member_series": lambda: member_series._connect().close(),
            "ai_search_member": lambda: (ai_search_member._reset_for_tests(), ai_search_member._ensure_init()),
            "community": community_store._init_db,
            # 2026-12-29: beside auth.db, and in DATA_DIR. Each opener builds its own schema.
            "alert_sounds": lambda: alert_sound_store._conn().close(),
            "table_tests": lambda: table_test._db().close(),
        }
        for name, fn in steps.items():
            w.attempt(f"build:{name}", fn)

        def alert_stores():
            from tests import test_alert_erasure as tae
            from api.services import alert_erasure as ae
            from api.services.screener import rs_screen_alerts, screen_alerts, spec_alerts
            from api.services import list_alerts
            for m in (screen_alerts, spec_alerts, rs_screen_alerts, list_alerts):
                m._done.clear()
            tae._build_schemas({s.name: d / s.db for s in ae.STORES})
        w.attempt("build:alert-stores", alert_stores)

        def lazy_auth_tables():
            """auth.db tables their own modules create on first use."""
            from api.services import (inbound_alerts, alert_durability, web_push, app_push, device_login,
                                      member_sync, member_drafts, member_places, app_extensions, ai_consent,
                                      indicator_support, app_live_activity)
            from api.services.auth_db import ensure_session_evictions, get_connection
            from api.services.journal_two.broker import pending_revokes
            # ai_consent remembers, per PROCESS, that it built its table: in a fresh auth.db it must build it
            # again. (Found 2026-12-22: with any test that touched AI consent earlier in the same process,
            # this fixture silently left the table out and the must-seed check below went red.)
            ai_consent._reset_for_tests()
            conn = get_connection()
            try:
                for m in (inbound_alerts, alert_durability, web_push, app_push, device_login, totp_service,
                          app_extensions, app_live_activity):
                    conn.executescript(m._SCHEMA)
                for ensure in (member_sync.ensure_schema, ensure_session_evictions, member_drafts.ensure_schema,
                               pending_revokes.ensure_table, at.ensure_table, ai_consent._ensure,
                               indicator_support.ensure_schema):
                    ensure(conn)
                conn.executescript(member_places._SCHEMA)
                conn.commit()
            finally:
                conn.close()
        w.attempt("build:lazy-auth-tables", lazy_auth_tables)

    build()
    # ⛔ NO NETWORK, EVER: SnapTrade is a fake from the first line of every test here. The credentials above
    # only make `is_configured()` true; with no fake installed the real SDK would call SnapTrade's API.
    from api.services.journal_two.broker import snaptrade_client as snap
    w.snaptrade = _FakeSnapTrade(set())
    snap.configure(w.snaptrade)
    monkeypatch.setattr(snap, "_retry_sleep", _no_sleep)
    from api.services import account_deletion as ad
    w.sent, w.discord, w.pings = [], [], []
    monkeypatch.setattr(ad, "_send", lambda to, subject, html: w.sent.append((to, subject)))
    monkeypatch.setattr(ad, "_ops_ping", w.pings.append)
    monkeypatch.setattr(ad, "_discord", w.discord.append)
    yield w
    snap.reset()


# ── seeding from the live schema ─────────────────────────────────────────────────────────────

def _tables(conn) -> list[str]:
    return [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
            if not r[0].startswith(_SKIP_PREFIXES)]


def _virtual(conn) -> set[str]:
    names = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE sql LIKE 'CREATE VIRTUAL%'")}
    return {t for t in _tables(conn) if any(t == v or t.startswith(v + "_") for v in names)}


def _value(col: str, ctype: str, member: dict, table: str, n: int, mark: bool = False):
    if col.lower() in _EMAIL_COLUMNS:
        return member["email"]
    if col.lower() == "member_key":
        return member["keys"].get(table, member["id"])
    if col.lower() in MEMBER_COLUMNS:
        return member["id"]
    ctype = (ctype or "").upper()
    if "INT" in ctype or "REAL" in ctype or "NUM" in ctype:
        return 1000 + n
    if mark:
        # A row that only HANGS off a member's row has no member column of its own (a voice transcript, a
        # message on their ticket): its text names them, so the search finds the row if it outlives them.
        return f"{table}.{col} of {member['id']} {uuid.uuid4().hex[:8]}"
    return f"{table}.{col}.{n}.{uuid.uuid4().hex[:8]}"


_CHECK_IN = re.compile(r"CHECK\s*\(\s*[\"`]?(\w+)[\"`]?\s+IN\s*\(\s*'([^']*)'", re.I)


def _allowed_values(conn, table: str) -> dict:
    """{column: a value its CHECK (col IN (...)) accepts}, read from the table's own DDL."""
    row = conn.execute("SELECT sql FROM sqlite_master WHERE name = ?", (table,)).fetchone()
    return {m.group(1): m.group(2) for m in _CHECK_IN.finditer((row[0] if row else "") or "")}


def _insert(conn, table: str, member: dict, fixed: dict, n: int, mark: bool = False) -> bool:
    fixed = {**_allowed_values(conn, table), **_OVERRIDES.get(table, {}), **fixed}
    cols = conn.execute(f'PRAGMA table_info("{table}")').fetchall()
    pk = [c for c in cols if c[5]]
    solo_int_pk = len(pk) == 1 and "INT" in (pk[0][2] or "").upper()
    row = {}
    for _cid, name, ctype, notnull, _dflt, is_pk in cols:
        if name in fixed:
            row[name] = fixed[name]
        elif name.lower() in MEMBER_COLUMNS or name.lower() in _EMAIL_COLUMNS:
            row[name] = _value(name, ctype, member, table, n)
        elif is_pk and solo_int_pk:
            continue
        elif notnull or is_pk or (mark and "TEXT" in (ctype or "").upper()):
            row[name] = _value(name, ctype, member, table, n, mark)
    try:
        conn.execute(f'INSERT INTO "{table}" ({",".join(chr(34) + c + chr(34) for c in row)}) '
                     f'VALUES ({",".join("?" * len(row))})', tuple(row.values()))
        return True
    except sqlite3.Error:
        return False


def _seed_db(path: Path, members: list[dict], skip: set[str]) -> dict:
    """One row per member in every table that can name them, then one per member in every table that hangs
    off such a table by a declared foreign key. Returns {"direct": [...], "hanging": [...], "failed": [...]}."""
    out = {"direct": [], "hanging": [], "failed": []}
    conn = sqlite3.connect(path, timeout=10)
    try:
        conn.execute("PRAGMA foreign_keys=OFF")
        virtual = _virtual(conn)
        # Never seeded: the account rows (made by `create_user`), and the two tables the deletion itself
        # writes -- its marker, and its queue of SnapTrade revokes (a seeded row there would be an order to
        # revoke the OTHER member's brokerage link).
        tables = [t for t in _tables(conn) if t not in virtual and t not in skip
                  and t not in ("users", at.TABLE, "j2_broker_pending_revokes")]
        seeded: dict[str, dict] = {}                     # table -> {member id: rowid}
        for t in tables:
            names = {c[1].lower() for c in conn.execute(f'PRAGMA table_info("{t}")')}
            if not names & (MEMBER_COLUMNS | _EMAIL_COLUMNS):
                continue
            ok = True
            for n, m in enumerate(members):
                if _insert(conn, t, m, {}, n):
                    seeded.setdefault(t, {})[m["id"]] = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
                else:
                    ok = False
            (out["direct"] if ok else out["failed"]).append(t)
        # A member's row that also points at another table by a declared key points at THEIR row there (a
        # reply on their own ticket, an attachment on their own message): what the product writes.
        for t in list(seeded):
            for fk in conn.execute(f'PRAGMA foreign_key_list("{t}")').fetchall():
                parent, col, to_col = fk[2], fk[3], fk[4]
                if parent == "users" or parent not in seeded or parent == t or col.lower() in MEMBER_COLUMNS:
                    continue
                if not to_col:
                    pks = [c[1] for c in conn.execute(f'PRAGMA table_info("{parent}")') if c[5]]
                    if len(pks) != 1:
                        continue
                    to_col = pks[0]
                for m in members:
                    mine, theirs = seeded[t].get(m["id"]), seeded[parent].get(m["id"])
                    if mine is None or theirs is None:
                        continue
                    try:
                        conn.execute(f'UPDATE "{t}" SET "{col}" = (SELECT "{to_col}" FROM "{parent}" WHERE rowid = ?) '
                                     f'WHERE rowid = ?', (theirs, mine))
                    except sqlite3.Error:
                        pass
        for _ in range(3):                               # chains: a row hanging off a row hanging off theirs
            for t in tables:
                if t in seeded:
                    continue
                for fk in conn.execute(f'PRAGMA foreign_key_list("{t}")').fetchall():
                    parent, col, to_col = fk[2], fk[3], fk[4]
                    if parent not in seeded:
                        continue
                    if not to_col:
                        pks = [c[1] for c in conn.execute(f'PRAGMA table_info("{parent}")') if c[5]]
                        if len(pks) != 1:
                            continue
                        to_col = pks[0]
                    ok = True
                    for n, m in enumerate(members):
                        rowid = seeded[parent].get(m["id"])
                        got = conn.execute(f'SELECT "{to_col}" FROM "{parent}" WHERE rowid = ?', (rowid,)).fetchone()
                        if got is None or not _insert(conn, t, m, {col: got[0]}, n, mark=parent not in _kept_rows()):
                            ok = False
                            continue
                        seeded.setdefault(t, {})[m["id"]] = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
                    (out["hanging"] if ok else out["failed"]).append(t)
                    break
        conn.commit()
    finally:
        conn.close()
    return out


def _kept_rows() -> set[str]:
    """Tables whose rows a deletion KEEPS on purpose, with the member's identity removed (community posts shown
    as "Former member", anonymised feedback and page views, the shared limits). Read from the erasure code. A
    row hanging off one of those is kept with it, so it is not given the member's mark."""
    from api.services import community_erasure as ce, member_store_erasure as mse
    from api.services.journal_two import account_purge
    return ({t for t, _c in ce.COMMUNITY_FORMER_MEMBER} | {t for t, _c in ce.COMMUNITY_ANONYMISED}
            | {t for t, _cols in account_purge._ANONYMISED} | {t for t, _c, _h in account_purge._STAFF_CLEARED}
            | {t for pairs in mse.ANONYMISED.values() for t, _c in pairs})


def _tokens(member: dict) -> list[str]:
    return [member["id"], member["email"], *member["keys"].values(), *member["buckets"]]


def _hits(world: World, member: dict) -> dict:
    """{(db file, table): cells} naming the member anywhere in any database, plus file names and file bytes."""
    tokens = [t for t in _tokens(member) if t]
    found: dict = {}
    for path in world.db_files():
        conn = sqlite3.connect(path, timeout=10)
        try:
            for t in _tables(conn):
                try:
                    rows = conn.execute(f'SELECT * FROM "{t}"').fetchall()
                except sqlite3.Error:
                    continue
                n = sum(1 for row in rows for cell in row
                        if cell is not None and any(tok in (cell.decode("utf-8", "ignore") if isinstance(cell, bytes)
                                                            else str(cell)) for tok in tokens))
                if n:
                    found[(path.name, t)] = n
        finally:
            conn.close()
    for path in sorted(world.tmp.rglob("*")):
        rel = path.relative_to(world.tmp).as_posix()
        if rel.startswith("tombstones/"):
            continue                                       # the off-site deletion marker (ALLOWED_AFTER)
        if any(tok in rel for tok in tokens):
            found[("file name", rel)] = 1
        if path.is_file() and path.suffix not in (".db", ".db-wal", ".db-shm") and path.stat().st_size < 2_000_000:
            data = path.read_bytes()
            if any(tok.encode() in data for tok in tokens):
                found[("file bytes", rel)] = 1
    return found


def _member(email: str) -> dict:
    from api.services import auth_service, indicator_demand, indicator_support, ai_search_log
    user = auth_service.create_user(email, "A-long-test-password-2026", "Test Member")
    uid = user["id"]
    days = ["2026-10-01", "2026-12-20", "2026-12-21"]
    return {"id": uid, "email": email,
            "keys": {"demand_rows": indicator_demand.member_key(uid),
                     "trouble_events": indicator_demand.member_key(uid),
                     "edit_events": indicator_demand.member_key(uid),
                     "learning_members": indicator_demand.member_key(uid),
                     "indicator_gap_hits": indicator_support.member_key(uid)},
            "days": days, "buckets": [ai_search_log._user_bucket(uid, day) for day in days]}


def _seed_ai_search_log(path: Path, members: list[dict]) -> None:
    conn = sqlite3.connect(path)
    try:
        for m in members:
            for day, bucket in zip(m["days"], m["buckets"]):
                aid = f"ans-{uuid.uuid4().hex}"
                conn.execute("INSERT INTO ai_search_log (answer_id, ts, day_et, query, answer, freshness, "
                             "user_bucket) VALUES (?, ?, ?, 'what is a gap', 'a gap is', 'evergreen', ?)",
                             (aid, f"{day}T15:00:00+00:00", day, bucket))
                conn.execute("INSERT INTO ai_search_feedback (answer_id, kind, ts) VALUES (?, 'up', ?)", (aid, day))
                conn.execute("INSERT INTO ai_search_usage (day_et, bucket, units) VALUES (?, ?, 3)", (day, bucket))
        conn.commit()
    finally:
        conn.close()


def _seed_files(world: World, members: list[dict]) -> None:
    d = world.data
    rows = []
    for m in members:
        uid = m["id"]
        for rel in (f"avatars/{uid}.webp", f"support_attachments/{uid}_t1_m1_abc.webp",
                    f"j2_attachments/{uid}/notes/n1/img/a.png", f"j2_attachments/{uid}/trades/t1/shot.png",
                    f"community_uploads/{uid}/a.png"):
            p = d / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(b"\x89PNG not a real image")
        rows.append({"user_id": uid, "sym": "AAA", "note": f"a trade of {m['email']}"})
    (d / "trades.json").write_text(json.dumps(rows), encoding="utf-8")


class _FakeSnapTrade:
    """SnapTrade's side: the users it holds, and whether it answers."""

    def __init__(self, users):
        self.users, self.down, self.deletes = set(users), False, []
        self.authentication = self

    def delete_snap_trade_user(self, user_id):
        self.deletes.append(user_id)
        if self.down:
            raise ConnectionError("SnapTrade is down")
        self.pending = user_id                     # accepted: SnapTrade deletes asynchronously
        return {"status": "deleted", "userId": user_id}

    def list_snap_trade_users(self):
        if self.down:
            raise ConnectionError("SnapTrade is down")
        return sorted(self.users)

    def finish(self):
        self.users.discard(getattr(self, "pending", None))


# ── the proof ────────────────────────────────────────────────────────────────────────────────

MUST_BUILD = ("build:workspace_docs", "build:charts_layouts", "build:theme_sets", "build:wire_feedback",
              "build:education", "build:patterns", "build:pattern_vision", "build:hub_reports",
              "build:client_errors", "build:flow_explain", "build:breadth_metrics", "build:indicator_demand",
              "build:ai_search_log", "build:study", "build:user_definitions", "build:uct_agent",
              "build:chart_iq_feedback", "build:member_series", "build:ai_search_member", "build:community",
              "build:alert_sounds", "build:table_tests",
              "build:alert-stores", "build:lazy-auth-tables")
#: Non-vacuity: tables that MUST have been seeded for both members, by name, across the stores.
MUST_SEED = {
    "auth.db": {"sessions", "user_preferences", "watchlists", "watchlist_items", "j2_notes", "j2_trades",
                "j2_broker_users", "j2_broker_accounts", "voice_sessions", "voice_transcripts",
                "support_tickets", "ticket_messages", "ticket_attachments", "report_context", "activity_log",
                "page_views",
                "feedback", "waitlist", "ltr_call_requests", "ai_consent", "app_extension_tokens",
                "app_share_receipts", "app_push_devices", "app_live_activities", "web_push_subscriptions",
                "member_drafts",
                "member_places", "session_evictions", "user_alerts", "deletion_requests",
                "indicator_gap_hits", "subscriptions"},
    "workspace_docs.db": {"workspace_doc_versions", "artifact_versions", "workspace_key_guard"},
    "charts_layouts.db": {"charts_layouts", "chart_layout_shares"},
    "theme_sets.db": {"theme_sets"},
    "wire_feedback.db": {"wire_feedback"},
    "education.db": {"edu_video_notes", "edu_video_progress"},
    "patterns.db": {"pattern_feedback"},
    "pattern_vision.db": {"pattern_feedback", "pattern_exemplars", "gold_review_corrections"},
    "hub_reports.db": {"hub_reports"},
    "client_errors.db": {"client_errors"},
    "flow_explain.db": {"flow_explain_user_requests"},
    "breadth_custom_metrics.db": {"metric"},
    "indicator_demand.db": {"demand_rows", "trouble_events", "edit_events", "learning_members"},
    "community.db": {"posts", "floor_votes", "mentions"},
    "study.db": {"study_profile"},
    "uct_agent.db": {"agent_conversations", "agent_turns"},
    "ai_search_member.db": {"ais_threads", "ais_saved"},
    "user_definitions.db": {"user_definitions"},
    "alert_taxonomy.db": {"alert_predicates", "alert_fires"},
    "alert_sounds.db": {"alert_sounds"},
    "table_tests.db": {"table_tests"},
}


def test_a_deleted_account_leaves_nothing_in_any_store_and_the_other_member_is_untouched(world, monkeypatch):
    from api.services import account_deletion as ad
    from api.services.auth_db import get_connection
    from api.services.journal_two.broker import pending_revokes, snaptrade_client as snap

    assert not [k for k in MUST_BUILD if k in world.setup_errors], world.setup_errors
    gone = _member(f"gone-{uuid.uuid4().hex[:10]}@example.test")
    stays = _member(f"stays-{uuid.uuid4().hex[:10]}@example.test")
    members = [gone, stays]

    # 2. every table of every database, from its live schema
    seeded: dict[str, dict] = {}
    for path in world.db_files():
        seeded[path.name] = _seed_db(path, members, _HAND_SEEDED.get(path.name, set()))
    _seed_ai_search_log(world.data / "ai_search_log.db", members)
    _seed_files(world, members)
    for db, tables in MUST_SEED.items():
        have = set(seeded.get(db, {}).get("direct", [])) | set(seeded.get(db, {}).get("hanging", []))
        assert tables <= have, f"{db}: not seeded {sorted(tables - have)}; failed {seeded.get(db, {}).get('failed')}"
    total = sum(len(s["direct"]) + len(s["hanging"]) for s in seeded.values())
    assert total > 250, f"only {total} tables seeded"

    before_gone, before_stays = _hits(world, gone), _hits(world, stays)
    assert len(before_gone) > 250 and ("file name", f"data/avatars/{gone['id']}.webp") in before_gone
    assert ("ai_search_log.db", "ai_search_log") in before_gone                    # found by the daily hash

    # SnapTrade holds both members, and is DOWN on the day of the deletion.
    fake = world.snaptrade
    fake.users.update({gone["id"], stays["id"]})

    # 3. the member's own door: the request, the wait, the executor
    conn = get_connection()
    try:
        user = dict(conn.execute("SELECT id, email, display_name FROM users WHERE id = ?", (gone["id"],)).fetchone())
        # the generic seed wrote a deletion request of its own; the member's request must be the only open one
        conn.execute("DELETE FROM deletion_requests WHERE user_id = ?", (gone["id"],))
        conn.commit()
        out = ad.schedule(conn, user, "leaving", now=T0)
    finally:
        conn.close()
    assert out["status"] == "scheduled" and out["grace_days"] == 30
    assert world.discord and gone["email"] not in " ".join(world.discord) and gone["id"] not in " ".join(world.discord)
    assert ad.execute_due(now=T0 + timedelta(days=29, hours=23)) == {"completed": 0, "failed": 0, "skipped": 0}
    during = _hits(world, gone)
    assert ("auth.db", "users") in during and ("workspace_docs.db", "workspace_doc_versions") in during
    assert ("auth.db", "sessions") not in during                                   # signed out at the request

    # The deletion may be the FIRST thing to open a store in a fresh process (a deploy between the request and
    # day 30): a store whose opener takes its own lock on first use must not be opened under that same lock.
    from api.services import indicator_demand
    monkeypatch.setattr(indicator_demand, "_INIT_FOR", None)

    fake.down = True
    done = ad.execute_due(now=T0 + timedelta(days=30, minutes=1))
    assert done == {"completed": 1, "failed": 0, "skipped": 0}, done
    assert [s for _to, s in world.sent][-1] == "Your UCT Intelligence account has been deleted"

    # 4. the search. The SnapTrade revoke is still owed (SnapTrade was down): that one row, and nothing else.
    after = _hits(world, gone)
    owed = after.pop(("auth.db", pending_revokes.TABLE), 0)
    assert owed == 1 and set(fake.deletes) == {gone["id"]}, (owed, fake.deletes)   # tried (with its retries), kept
    left = {k: v for k, v in after.items() if k not in ALLOWED_AFTER}
    assert not left, "a deleted member is still named in:\n  " + "\n  ".join(
        f"{db} :: {what} ({n})" for (db, what), n in sorted(left.items()))
    assert after == {("auth.db", at.TABLE): 1}, after

    # the other member: every cell and file that named them still does
    assert _hits(world, stays) == before_stays

    # the SnapTrade half finishes on its own: sent again, accepted, then confirmed against SnapTrade's list
    later = T0 + timedelta(days=30, hours=1)
    first = pending_revokes.run_due(now=later)
    assert first["failed"] == 1 and first["skipped"] is None, first            # still down: kept, backed off
    assert pending_revokes.run_due(now=later + timedelta(minutes=5)) == {
        "confirmed": 0, "accepted": 0, "waiting": 0, "failed": 0, "skipped": None}   # backed off: not due yet
    fake.down = False
    assert pending_revokes.run_due(now=later + timedelta(hours=2))["accepted"] == 1
    assert pending_revokes.run_due(now=later + timedelta(hours=3))["waiting"] == 1  # accepted, still listed
    fake.finish()
    assert pending_revokes.run_due(now=later + timedelta(hours=4))["confirmed"] == 1
    assert fake.users == {stays["id"]}
    assert _hits(world, gone) == {("auth.db", at.TABLE): 1}
    assert not world.pings


async def _no_sleep(_s):
    return None


def test_a_restored_backup_deletes_the_member_again(world):
    """The backups: a copy of auth.db and of each backed-up member store taken BEFORE the deletion still
    holds the member. Restoring one replays the tombstones, and the member is gone from the copy too."""
    from api.services import member_store_erasure as mse, store_backup
    from api.services.auth_db import get_connection
    from api.services import account_deletion as ad

    gone, stays = _member(f"gone-{uuid.uuid4().hex[:10]}@example.test"), _member(f"stays-{uuid.uuid4().hex[:10]}@example.test")
    for path in world.db_files():
        _seed_db(path, [gone, stays], _HAND_SEEDED.get(path.name, set()))
    backed_up = {s.name for s in store_backup.STORES}
    replayed = [s for s in mse.STORES if s.name in backed_up]
    assert {s.name for s in replayed} == set(mse.BACKED_UP) and len(replayed) >= 7
    backup = world.tmp / "backup"
    backup.mkdir()
    for name in ["auth.db", *(s.db for s in replayed)]:
        src = sqlite3.connect(world.data / name)
        dst = sqlite3.connect(backup / name)
        with dst:
            src.backup(dst)
        src.close()
        dst.close()

    conn = get_connection()
    try:
        ad.delete_account_now(conn, gone["id"], actor="test")
    finally:
        conn.close()

    restored = World(backup)                                       # search the restored copies only
    restored.tmp = backup
    assert len(_hits(restored, gone)) > 100                        # the backup still holds them
    k = sqlite3.connect(backup / "auth.db")
    k.row_factory = sqlite3.Row
    try:
        rep = at.replay_on_db(k, [gone["id"]])
    finally:
        k.close()
    assert rep["replayed"] == [gone["id"]] and rep["still_present"] == [], rep
    for store in replayed:
        assert store.name in at.STORE_REPLAYS, store.name
        k = sqlite3.connect(backup / store.db)
        try:
            rep = at.STORE_REPLAYS[store.name](k, [gone["id"]])
        finally:
            k.close()
        assert rep["errors"] == [] and rep["still_present"] == [], (store.name, rep)
    # The restored copy still had the member's SnapTrade row, so the replay queued their revoke again
    # (a row in the restored database, never a network call): the one other place their id may be.
    left = {k_: v for k_, v in _hits(restored, gone).items()
            if k_ not in ALLOWED_AFTER and k_ != ("auth.db", "j2_broker_pending_revokes")}
    assert ("auth.db", "j2_broker_pending_revokes") in _hits(restored, gone)
    assert not left, f"a restored backup still names the deleted member in: {left}"
    assert _hits(restored, stays)                                  # and still holds the other member


def test_the_search_can_fail(world):
    """The rail can go red: a member table no purge knows about is found by name."""
    gone = _member(f"gone-{uuid.uuid4().hex[:10]}@example.test")
    from api.services.auth_db import get_connection
    from api.services import account_deletion as ad
    k = sqlite3.connect(world.data / "theme_sets.db")
    k.execute("CREATE TABLE brand_new_feature (id INTEGER PRIMARY KEY, who TEXT, body TEXT)")
    k.execute("INSERT INTO brand_new_feature (who, body) VALUES (?, 'x')", (gone["id"],))
    k.commit()
    k.close()
    conn = get_connection()
    try:
        ad.delete_account_now(conn, gone["id"], actor="test")
    finally:
        conn.close()
    left = {k_: v for k_, v in _hits(world, gone).items() if k_ not in ALLOWED_AFTER}
    assert left == {("theme_sets.db", "brand_new_feature"): 1}, left


def test_a_late_write_for_a_deleted_member_is_swept_from_the_backed_up_member_stores(world):
    """A store that was busy when the deletion ran, or a write that landed just after it: the 6-hourly
    tombstone sweep re-runs the purge on every backed-up member store for every tombstoned account."""
    from api.services import account_deletion as ad, member_store_erasure as mse, tombstone_sweep
    from api.services.auth_db import get_connection
    gone, stays = _member(f"gone-{uuid.uuid4().hex[:10]}@example.test"), _member(f"stays-{uuid.uuid4().hex[:10]}@example.test")
    conn = get_connection()
    try:
        ad.delete_account_now(conn, gone["id"], actor="test")
    finally:
        conn.close()
    late = [s for s in mse.STORES if s.name in mse.BACKED_UP]
    for store in late:                                     # the late writes, in every backed-up member store
        _seed_db(world.data / store.db, [gone, stays], set())
    named = {db for (db, _t) in _hits(world, gone)}
    assert {s.db for s in late} <= named, named
    rep = tombstone_sweep.sweep()
    assert rep["errors"] == [], rep["errors"]
    assert set(mse.BACKED_UP) <= set(rep["stores"]), sorted(rep["stores"])
    assert _hits(world, gone) == {("auth.db", at.TABLE): 1}
    assert {db for (db, _t) in _hits(world, stays)} >= {s.db for s in late}
