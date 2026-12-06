"""One global routing rule per member, with suspend (FT-036, Bloomberg MRUL).

A member says, once, where their S7 alerts go -- email on/off, push on/off,
webhook on/off -- and can SUSPEND every alert without losing a single
definition. This is the per-USER half of SPEC-S7 §5.5's routing design; the
per-trigger-type override table (`alert_routing_prefs`) stays deferred.

THE RULES.
  * ⛔ SUSPEND NEVER DELETES AND NEVER STOPS EVALUATION. Predicates keep their
    rows, sweeps keep running, and every fire is still RECORDED in
    `alert_fires` (the durable S7 record) -- suspend only withholds the
    notification, and the fire carries `{"routing": "suspended"}` as its
    delivery outcome so "it fired while you were suspended" stays answerable.
    Resume is one write; nothing has to be rebuilt.
  * The in-app record is not routable: it is the member's own copy of the
    alert, and `deliver_alert_payload` re-sends when zero channels report OK.
  * DARK: `ALERT_ROUTING_RULE_ENABLED` (default off, read per call). Off,
    `effective()` answers None and delivery is byte-identical to before --
    a stored rule is kept, never applied, never deleted.
  * A missing row is the default rule (everything on, not suspended).
  * QUIET HOURS (Settings > Notifications, 2026-12-06): an optional daily window,
    minutes after midnight US/Eastern, that may cross midnight. Inside it
    `channels_allowed()` drops push and email, the interruptions; the fire is
    still recorded, the in-app copy still lands, webhooks (machines) still go.
    Every delivery path already filters through `channels_allowed()`, so this
    is the one place the window applies. Off by default (both NULL).

Stored in `alert_taxonomy.db` beside the fires it governs.
"""
from __future__ import annotations

import os
import time
from dataclasses import dataclass, asdict
from typing import Optional

from api.services.alert_taxonomy import db as _db

FLAG = "ALERT_ROUTING_RULE_ENABLED"
ROUTABLE = ("email", "push", "webhook")

_DDL = """
CREATE TABLE IF NOT EXISTS alert_routing_rule (
    user_id       TEXT PRIMARY KEY,
    email         INTEGER NOT NULL DEFAULT 1,
    push          INTEGER NOT NULL DEFAULT 1,
    webhook       INTEGER NOT NULL DEFAULT 1,
    suspended_at  REAL,
    updated_at    REAL NOT NULL
);
"""
QUIET_HELD = ("email", "push")
_ET = None


def _et():
    global _ET
    if _ET is None:
        from zoneinfo import ZoneInfo
        _ET = ZoneInfo("America/New_York")
    return _ET


def is_enabled() -> bool:
    return os.environ.get(FLAG, "0").strip() == "1"


@dataclass
class Rule:
    email: bool = True
    push: bool = True
    webhook: bool = True
    suspended_at: Optional[float] = None
    quiet_start: Optional[int] = None   # minutes after midnight, US/Eastern
    quiet_end: Optional[int] = None

    def in_quiet_hours(self, now: float | None = None) -> bool:
        s, e = self.quiet_start, self.quiet_end
        if s is None or e is None or s == e:
            return False
        from datetime import datetime
        t = datetime.fromtimestamp(time.time() if now is None else now, _et())
        m = t.hour * 60 + t.minute
        return s <= m < e if s < e else (m >= s or m < e)

    @property
    def suspended(self) -> bool:
        return self.suspended_at is not None

    def channels_allowed(self, now: float | None = None) -> frozenset:
        held = QUIET_HELD if self.in_quiet_hours(now) else ()
        return frozenset(c for c in ROUTABLE if getattr(self, c) and c not in held)

    def as_dict(self) -> dict:
        return {**asdict(self), "suspended": self.suspended, "quiet_now": self.in_quiet_hours()}


def _conn(db_path: str | None):
    c = _db.connect(db_path)
    _db.init_db(c)
    c.executescript(_DDL)
    cols = {r[1] for r in c.execute("PRAGMA table_info(alert_routing_rule)")}
    for col in ("quiet_start", "quiet_end"):
        if col not in cols:
            c.execute(f"ALTER TABLE alert_routing_rule ADD COLUMN {col} INTEGER")
    return c


def get(user_id: str, *, db_path: str | None = None) -> Rule:
    c = _conn(db_path)
    try:
        r = c.execute("SELECT * FROM alert_routing_rule WHERE user_id = ?", (str(user_id),)).fetchone()
    finally:
        c.close()
    if not r:
        return Rule()
    return Rule(bool(r["email"]), bool(r["push"]), bool(r["webhook"]), r["suspended_at"],
                r["quiet_start"], r["quiet_end"])


def _upsert(user_id: str, rule: Rule, db_path: str | None) -> Rule:
    c = _conn(db_path)
    try:
        c.execute(
            "INSERT INTO alert_routing_rule (user_id, email, push, webhook, suspended_at,"
            " quiet_start, quiet_end, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET"
            " email=excluded.email, push=excluded.push, webhook=excluded.webhook,"
            " suspended_at=excluded.suspended_at, quiet_start=excluded.quiet_start,"
            " quiet_end=excluded.quiet_end, updated_at=excluded.updated_at",
            (str(user_id), int(rule.email), int(rule.push), int(rule.webhook),
             rule.suspended_at, rule.quiet_start, rule.quiet_end, time.time()))
        c.commit()
    finally:
        c.close()
    return rule


def set_channels(user_id: str, *, email: bool | None = None, push: bool | None = None,
                 webhook: bool | None = None, db_path: str | None = None) -> Rule:
    rule = get(user_id, db_path=db_path)
    if email is not None:
        rule.email = bool(email)
    if push is not None:
        rule.push = bool(push)
    if webhook is not None:
        rule.webhook = bool(webhook)
    return _upsert(user_id, rule, db_path)


def set_quiet_hours(user_id: str, start: int | None, end: int | None, *,
                    db_path: str | None = None) -> Rule:
    """Both None clears the window; otherwise both are minutes 0..1439 (US/Eastern)."""
    if (start is None) != (end is None):
        raise ValueError("Give both a start and an end, or neither")
    for v in (start, end):
        if v is not None and not (0 <= int(v) <= 1439):
            raise ValueError("Times are minutes after midnight, 0 to 1439")
    rule = get(user_id, db_path=db_path)
    rule.quiet_start = None if start is None else int(start)
    rule.quiet_end = None if end is None else int(end)
    return _upsert(user_id, rule, db_path)


def suspend(user_id: str, *, db_path: str | None = None) -> Rule:
    rule = get(user_id, db_path=db_path)
    if rule.suspended_at is None:
        rule.suspended_at = time.time()
    return _upsert(user_id, rule, db_path)


def resume(user_id: str, *, db_path: str | None = None) -> Rule:
    rule = get(user_id, db_path=db_path)
    rule.suspended_at = None
    return _upsert(user_id, rule, db_path)


def effective(user_id: str, *, db_path: str | None = None) -> Optional[Rule]:
    """The rule delivery must honour, or None while the surface is dark (and
    on any store error -- a routing lookup that fails must not cost the member
    the alert, so it fails to the pre-routing behaviour)."""
    if not is_enabled() or not user_id:
        return None
    try:
        return get(user_id, db_path=db_path)
    except Exception:  # noqa: BLE001
        return None
