"""What changed in a member's account, and since when: the cheap version probe (Lane X2, 2026-12-20).

An open desktop and an open phone each read the member's preferences once per page load. Before this, a change made
on one device (the linked symbol, a drawing, the Today layout, a flag, a watchlist) reached the other only after a
reload. Now every open page asks ``GET /api/auth/preferences/version`` on focus, on app resume and every 60 s while
visible: one indexed read that answers ``{"v": <int>, "changed": [...], "src": {...}}`` in well under 200 bytes, and
the page re-reads ONLY the keys named (``GET /api/auth/preferences?keys=a,b``), never the whole blob.

HOW A CHANGE IS COUNTED: SQLite triggers, so every writer is covered without being edited. ``set_user_preference``,
the workspace-document heal, the journal tour merge, a flagged-list sync, a watchlist edit from any router, a script:
whatever changes a row of ``user_preferences``, ``watchlists`` or ``watchlist_items`` bumps the member's counter in
the SAME transaction (a write that rolls back un-counts itself).

  member_sync_head(user_id, v)                    one counter per member, +1 per changed row
  member_sync_scope(user_id, scope, v, at, src)   the counter value at which each scope last changed

A scope is a preference key (``today_layout``) or a server table, spelled with an ``@`` no preference key can start
with (keys are allow-listed): ``@watchlists`` (the member's own lists and their rows) or ``@flagged`` (the flagged
list). Prebuilt lists are not member data and are not counted. ``at`` is unix milliseconds, for a page's first probe
(``?at=``: everything changed since the page loaded). ``src`` is the client class that made the last change, stamped
by ``POST /api/auth/preferences`` (``stamp_source``): it is what lets an open desktop say "On your iPhone: AAPL".

An UPDATE that writes the same value back (``ON CONFLICT DO UPDATE`` with an equal value) is not a change.

Knobs (docs/feature_flags.json):
  * ``MEMBER_SYNC_PROBE_ENABLED`` (default 1): 0 = the probe answers 404, and every page stops asking until its next
    load. Read per request.
  * ``MEMBER_SYNC_TRIGGERS`` (default 1): read at start-up by ``ensure_schema``. 0 DROPS the triggers (the tables
    stay); 1 (re)creates them. The recovery path and the re-enable path are the same switch plus a restart.
"""
from __future__ import annotations

import os
import re
from typing import Any

#: unix milliseconds, from SQLite's own clock (the same clock for every writer)
_NOW_MS = "CAST(ROUND((julianday('now') - 2440587.5) * 86400000.0) AS INTEGER)"

_TABLES = """
CREATE TABLE IF NOT EXISTS member_sync_head (
    user_id TEXT PRIMARY KEY,
    v       INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS member_sync_scope (
    user_id TEXT NOT NULL,
    scope   TEXT NOT NULL,
    v       INTEGER NOT NULL,
    at      INTEGER NOT NULL,
    src     TEXT,
    PRIMARY KEY (user_id, scope)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_member_sync_scope_v ON member_sync_scope(user_id, v);
"""

#: every trigger this module owns (the drop path names them, so it can never miss one)
TRIGGERS = (
    "member_sync_pref_ins", "member_sync_pref_upd", "member_sync_pref_del",
    "member_sync_wl_ins", "member_sync_wl_upd", "member_sync_wl_del",
    "member_sync_wli_ins", "member_sync_wli_upd", "member_sync_wli_del",
)


def _bump(user_expr: str, scope_expr: str, source: str = "") -> str:
    """Two statements: +1 on the member's counter, then the scope takes the new value. `source` (optional) is a
    `FROM ... WHERE ...` the two expressions are read from (a row of watchlists for an item's change)."""
    if source:
        head = (f"INSERT INTO member_sync_head (user_id, v) SELECT {user_expr}, 1 {source} "
                "ON CONFLICT(user_id) DO UPDATE SET v = v + 1;")
        scope = (f"INSERT INTO member_sync_scope (user_id, scope, v, at, src) "
                 f"SELECT {user_expr}, {scope_expr}, (SELECT h.v FROM member_sync_head h WHERE h.user_id = {user_expr}), "
                 f"{_NOW_MS}, NULL {source} "
                 "ON CONFLICT(user_id, scope) DO UPDATE SET v = excluded.v, at = excluded.at, src = NULL;")
    else:
        head = (f"INSERT INTO member_sync_head (user_id, v) VALUES ({user_expr}, 1) "
                "ON CONFLICT(user_id) DO UPDATE SET v = v + 1;")
        scope = (f"INSERT INTO member_sync_scope (user_id, scope, v, at, src) "
                 f"VALUES ({user_expr}, {scope_expr}, (SELECT v FROM member_sync_head WHERE user_id = {user_expr}), "
                 f"{_NOW_MS}, NULL) "
                 "ON CONFLICT(user_id, scope) DO UPDATE SET v = excluded.v, at = excluded.at, src = NULL;")
    return f"{head}\n  {scope}"


def _list_scope(row: str) -> str:
    return f"CASE WHEN {row}.is_flagged_list = 1 THEN '@flagged' ELSE '@watchlists' END"


def _item_source(row: str) -> str:
    # the list the item belongs to, when it is a member's own (a prebuilt list's rows are not member data)
    return f"FROM watchlists w WHERE w.id = {row}.watchlist_id AND COALESCE(w.is_prebuilt, 0) = 0"


def _trigger_sql() -> list[str]:
    out = [
        f"""CREATE TRIGGER IF NOT EXISTS member_sync_pref_ins AFTER INSERT ON user_preferences BEGIN
  {_bump('NEW.user_id', 'NEW.pref_key')}
END;""",
        f"""CREATE TRIGGER IF NOT EXISTS member_sync_pref_upd AFTER UPDATE ON user_preferences
  WHEN OLD.pref_value IS NOT NEW.pref_value OR OLD.pref_key IS NOT NEW.pref_key OR OLD.user_id IS NOT NEW.user_id BEGIN
  {_bump('NEW.user_id', 'NEW.pref_key')}
END;""",
        f"""CREATE TRIGGER IF NOT EXISTS member_sync_pref_del AFTER DELETE ON user_preferences BEGIN
  {_bump('OLD.user_id', 'OLD.pref_key')}
END;""",
        f"""CREATE TRIGGER IF NOT EXISTS member_sync_wl_ins AFTER INSERT ON watchlists
  WHEN COALESCE(NEW.is_prebuilt, 0) = 0 BEGIN
  {_bump('NEW.user_id', _list_scope('NEW'))}
END;""",
        f"""CREATE TRIGGER IF NOT EXISTS member_sync_wl_upd AFTER UPDATE ON watchlists
  WHEN COALESCE(NEW.is_prebuilt, 0) = 0 BEGIN
  {_bump('NEW.user_id', _list_scope('NEW'))}
END;""",
        f"""CREATE TRIGGER IF NOT EXISTS member_sync_wl_del AFTER DELETE ON watchlists
  WHEN COALESCE(OLD.is_prebuilt, 0) = 0 BEGIN
  {_bump('OLD.user_id', _list_scope('OLD'))}
END;""",
    ]
    for name, row in (("ins", "NEW"), ("upd", "NEW"), ("del", "OLD")):
        event = {"ins": "INSERT", "upd": "UPDATE", "del": "DELETE"}[name]
        out.append(f"""CREATE TRIGGER IF NOT EXISTS member_sync_wli_{name} AFTER {event} ON watchlist_items BEGIN
  {_bump('w.user_id', _list_scope('w'), _item_source(row))}
END;""")
    return out


def triggers_wanted() -> bool:
    return str(os.environ.get("MEMBER_SYNC_TRIGGERS", "1")).strip().lower() not in ("0", "false", "no", "off")


def probe_enabled() -> bool:
    return str(os.environ.get("MEMBER_SYNC_PROBE_ENABLED", "1")).strip().lower() not in ("0", "false", "no", "off")


def ensure_schema(conn) -> None:
    """Create the two tables, then create (or, with MEMBER_SYNC_TRIGGERS=0, drop) the triggers. Idempotent."""
    conn.executescript(_TABLES)
    if triggers_wanted():
        for sql in _trigger_sql():
            conn.execute(sql)
    else:
        for name in TRIGGERS:
            conn.execute(f"DROP TRIGGER IF EXISTS {name}")
    conn.commit()


# ── the probe ────────────────────────────────────────────────────────────────

#: at most this many scopes in one answer; past it the answer says `more` and the page reads them in the next probe
MAX_CHANGED = 64


def changes(conn, user_id: str, since: int | None = None, at: int | None = None) -> dict[str, Any]:
    """`{v, changed, src}`: the member's counter, and the scopes changed after counter value `since` (or, for a page's
    first probe, at or after unix-ms `at`). Neither given: no list, only `v` (a baseline)."""
    row = conn.execute("SELECT v FROM member_sync_head WHERE user_id = ?", (user_id,)).fetchone()
    head = int(row[0]) if row else 0
    out: dict[str, Any] = {"v": head, "changed": []}
    if since is not None:
        rows = conn.execute(
            "SELECT scope, v, src FROM member_sync_scope WHERE user_id = ? AND v > ? ORDER BY v LIMIT ?",
            (user_id, int(since), MAX_CHANGED + 1)).fetchall()
    elif at is not None:
        rows = conn.execute(
            "SELECT scope, v, src FROM member_sync_scope WHERE user_id = ? AND at >= ? ORDER BY v LIMIT ?",
            (user_id, int(at), MAX_CHANGED + 1)).fetchall()
    else:
        return out
    if len(rows) > MAX_CHANGED:
        rows = rows[:MAX_CHANGED]
        out["v"] = int(rows[-1][1])    # the page resumes after the last one it was told about
        out["more"] = True
    out["changed"] = [r[0] for r in rows]
    src = {r[0]: r[2] for r in rows if r[2]}
    if src:
        out["src"] = src
    return out


_IPAD = re.compile(r"\biPad\b")


def client_class(user_agent: Any) -> str:
    """Who made a change, for the words "On your iPhone": 'iphone' | 'ipad' | 'android' | 'desktop' | 'browser'.
    UX only (the user agent is spoofable; client_platform's rule)."""
    from api.services import client_platform
    plat = client_platform.platform_of_user_agent(user_agent)
    ua = user_agent if isinstance(user_agent, str) else ""
    if plat == "ios":
        return "ipad" if _IPAD.search(ua) else "iphone"
    if plat == "android":
        return "android"
    if plat == "desktop" or "Electron/" in ua:
        return "desktop"
    return "browser"


def stamp_source(user_id: str, scope: str, src: str) -> None:
    """Record which client class made the change the trigger just counted. Never raises: a label, never the data."""
    try:
        from api.services.auth_db import get_connection
        conn = get_connection()
        try:
            conn.execute("UPDATE member_sync_scope SET src = ? WHERE user_id = ? AND scope = ?", (src, user_id, scope))
            conn.commit()
        finally:
            conn.close()
    except Exception as e:  # noqa: BLE001
        print(f"[member-sync] source stamp skipped: {e}")
