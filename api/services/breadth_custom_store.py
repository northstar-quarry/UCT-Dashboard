"""WHERE THE CREATED COLUMNS ARE KEPT, and how one is found and read: the store's path, a rule's key and the two reads a
chart needs. `breadth_custom` (the engine) and `breadth_custom_daily` (its histories) use these; `breadth_house` uses only
these, because a chart read reaches it inside the bars service, which must not carry the engine and what the engine
reads (a member's lists, the screener): `tests/test_bars_api_closure.py`. ⛔ This module imports nothing of ours."""
from __future__ import annotations

import contextlib
import hashlib
import json
import os
import sqlite3
from pathlib import Path

#: which way of building a history this code has. The breadth runner sends its own with everything it asks and posts, and is deployed by hand,
#: so it may be older than the site: a history an older one built is built once more, and the site's own columns are never handed to it.
#: Raise it with any change to what a past day answers. 2 (2026-12-26): every price on one basis after a dividend, a volume as it traded, index
#: members of the past, totals.
BASIS = 2

#: how a column is shown, not what it counts: never part of its key
PRESENTATION_KEYS = ("better", "show", "over")


def db_path() -> str:
    override = os.environ.get("BREADTH_CUSTOM_DB")
    if override:
        return override
    data = os.environ.get("DATA_DIR") or ("/data" if os.path.exists("/data") else None)
    if data:
        return str(Path(data) / "breadth_custom.db")
    local = Path(__file__).parent.parent.parent / "data" / "breadth_custom.db"
    local.parent.mkdir(exist_ok=True)
    return str(local)


def rule_key(rule: dict) -> str:
    counted = {k: v for k, v in rule.items() if k not in PRESENTATION_KEYS}
    return hashlib.sha1(json.dumps(counted, sort_keys=True).encode()).hexdigest()[:16]


@contextlib.contextmanager
def reading():
    """A read-only connection, or None where there is no store (the bars service, a fresh box): nothing is created."""
    p = db_path()
    if not os.path.exists(p):
        yield None
        return
    c = sqlite3.connect(f"file:{Path(p).as_posix()}?mode=ro", uri=True, timeout=5)
    try:
        yield c
    finally:
        c.close()


def series(c, key: str) -> list:
    """[[date, value], …] oldest first."""
    return [[d, v] for d, v in c.execute("SELECT date, value FROM metric_daily WHERE rule_key=? ORDER BY date", (key,))]


def basis(c, key: str) -> int:
    """The way the runner that last answered for this column builds (`BASIS`); 1 for one that never said."""
    try:
        r = c.execute("SELECT basis FROM metric_basis WHERE rule_key=?", (key,)).fetchone()
    except sqlite3.OperationalError:             # a store nothing has written to since this table came in
        return 1
    return r[0] if r else 1


def status(c, key: str) -> dict:
    r = c.execute("SELECT state, reason, first_date, last_date FROM metric_history WHERE rule_key=?", (key,)).fetchone()
    return {"state": r[0], "reason": r[1], "first": r[2], "last": r[3]} if r else {"state": None}
