"""M1 request ledger -- the flag and the CONTENT-FREE statistics store (owner-approved 11-28; AUDIT S9 / S10).

THE FLAG (read PER REQUEST, never cached -- like members_enabled):
  UCT_AGENT_LEDGER        'shadow' -> the browser may keep ledger rows and send their summaries. 'on' (M1 ON-2) -> the
                          same, plus the wrong-chart checks ENFORCE and the model is asked for step items. Anything else
                          (unset, empty, unknown) = off. Either value reaches ONLY an admin on the list below.
  UCT_AGENT_LEDGER_USERS  comma-separated user ids. REQUIRED: the ledger is honoured only for an ADMIN who is on this
                          list (owner-only first, D7 / S10), whatever UCT_AGENT_MEMBERS_ENABLED says. Unset = nobody.

THE STORE (table agent_ledger_stats, created on first write -- a server with the flag off never creates it):
  one row per closed ledger row: counts, fixed enums and timings only. No request text, no span, no market value, no
  ticker, no ref, and NO identifier (no user, conversation, turn or row id). The body is validated against a closed
  schema (extra keys, unknown enums, strings, out-of-range numbers -> refused); it mirrors
  app/src/agent/ledger/row.schema.json#/$defs/stats (tests/test_uct_agent_ledger_pr1.py checks the key sets).
  RETENTION: RETENTION_DAYS (30). A SCHEDULED prune runs daily (api.main.register_agent_ledger_prune_job, 03:40 ET), and
  every write and every read purges older rows first. The prune never creates the table (a server that never had the
  flag on keeps master's schema).
  ACCESS: written only for a request whose ledger_mode is on (admin + allowlist); read only by an admin. Both routes are
  behind require_admin_always (AUDIT P4).
"""
from __future__ import annotations

import contextlib
import json
import os
import time
from typing import Any

LEDGER_ENV = "UCT_AGENT_LEDGER"
LEDGER_USERS_ENV = "UCT_AGENT_LEDGER_USERS"
ACCEPTED = ("shadow", "on")                 # ON-2: 'on' only for an allowlisted ADMIN (ledger_mode); everyone else off
RETENTION_DAYS = 30
MAX_READ = 5000

ENTRIES = ("send", "undo", "approve", "dismiss", "choice", "openChart", "door", "busy", "notice")
PATHS = ("fast", "model", "card", "followup", "approved", "local", "v2", "undo", "error", "repair")
OUTCOME_KEYS = ("done", "asked", "refused", "unsupported", "unaccounted")
FINALS = ("done", "asked", "refused", "unsupported", "partial", "none")
CAUSES = ("applied", "noop", "answered", "undone", "undeclared", "question", "card", "pick", "rail", "policy", "protected", "stale",
          "excluded", "failed", "limit", "dependency", "stopped", "member-cancelled", "step-target", "verify-mismatch",
          "busy", "taken-back", "abandoned", "no-capability", "repair-dropped", "data-unavailable", "not-acted-on",
          "not-planned", "partial-planned")   # PR-A: the client's ledger/outcomes.js NOT_PLANNED_CAUSE (a pin holds the two lists together)
TOP_KEYS = ("v", "mode", "entry", "paths", "steps", "outcomes", "causes", "kinds", "unsaved", "final", "census", "ms")
CENSUS_KEYS = ("pushes", "records", "unattributed", "late")
MS_KEYS = ("elapsed", "output", "ledger_us")
OPTIONAL_KEYS = ("verify",)                 # rev 3 (PR4): absent unless a step carried a verification
VERIFY_KEYS = ("verified", "mismatch", "superseded", "unverifiable", "not_saved", "visible_ms", "verified_ms")
_VERIFY_COUNTS = VERIFY_KEYS[:5]
COUNT_MAX = 1_000_000
_KIND_CHARS = set("abcdefghijklmnopqrstuvwxyz0123456789()-")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS agent_ledger_stats (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at  INTEGER NOT NULL,
  stats_json  TEXT NOT NULL               -- the closed summary (validate_stats), nothing else
);
CREATE INDEX IF NOT EXISTS idx_agent_ledger_stats_at ON agent_ledger_stats(created_at);
"""


def _allowlist() -> set[str]:
    raw = str(os.environ.get(LEDGER_USERS_ENV) or "")
    return {x.strip() for x in raw.split(",") if x.strip()}


def ledger_mode(user: dict | None) -> str:
    """UCT_AGENT_LEDGER ('shadow' | 'on') only for an ADMIN on UCT_AGENT_LEDGER_USERS; else 'off'. The env and the list
    are read on EVERY call (never at import). The role is decisive: a member is 'off' whatever the list, the env, the
    browser or UCT_AGENT_MEMBERS_ENABLED say (S10; ON-2 R-ON-1)."""
    v = str(os.environ.get(LEDGER_ENV) or "").strip().lower()
    if v not in ACCEPTED:
        return "off"
    if not isinstance(user, dict) or user.get("role") != "admin":
        return "off"                         # members never, whatever UCT_AGENT_MEMBERS_ENABLED says (S10)
    uid = user.get("id")
    if uid is None or not str(uid).strip():  # AUDIT-2 N1: no id never matches (str(None) == "None" is not an id)
        return "off"
    if str(uid) not in _allowlist():
        return "off"
    if v == "on" and not _planner_v1():
        return "shadow"                      # AUDIT-2 F2: planner v2 has no items / enforcement path -- at most shadow
    return v


def _planner_v1() -> bool:
    """True only when the server runs planner v1 (UCT_AGENT_PLANNER != v2, read per call). Fails closed (False)."""
    try:
        from api.services.uct_agent import turn_v2
        return turn_v2.planner() == "v1"
    except Exception:  # noqa: BLE001 -- unknown planner: treat as v2 (the lower mode)
        return False


class StatsError(ValueError):
    pass


def _count(v: Any, mx: int = COUNT_MAX) -> int:
    if isinstance(v, bool) or not isinstance(v, int) or v < 0 or v > mx:
        raise StatsError("a count is out of range")
    return v


def _opt_ms(v: Any, mx: int) -> int | None:
    if v is None:
        return None
    return _count(v, mx)


def _counts(d: Any, keys_ok) -> dict:
    if not isinstance(d, dict) or len(d) > 128:
        raise StatsError("counts")
    out = {}
    for k, n in d.items():
        if not isinstance(k, str) or not keys_ok(k):
            raise StatsError("an unknown key")
        out[k] = _count(n)
    return out


def validate_stats(body: Any) -> dict:
    """The closed summary, or StatsError. Never returns a key the schema does not name."""
    if not isinstance(body, dict) or not (set(TOP_KEYS) <= set(body) <= set(TOP_KEYS) | set(OPTIONAL_KEYS)):
        raise StatsError("the summary's keys")
    if body["v"] != 1 or body["mode"] not in ACCEPTED or body["entry"] not in ENTRIES or body["final"] not in FINALS:
        raise StatsError("an unknown enum")
    paths = body["paths"]
    if not isinstance(paths, list) or len(paths) > len(PATHS) or any(p not in PATHS for p in paths):
        raise StatsError("paths")
    outcomes = body["outcomes"]
    if not isinstance(outcomes, dict) or set(outcomes) != set(OUTCOME_KEYS):
        raise StatsError("outcomes")
    census = body["census"]
    if not isinstance(census, dict) or set(census) != set(CENSUS_KEYS):
        raise StatsError("census")
    ms = body["ms"]
    if not isinstance(ms, dict) or set(ms) != set(MS_KEYS):
        raise StatsError("ms")
    verify = None
    if "verify" in body:
        vb = body["verify"]
        if not isinstance(vb, dict) or set(vb) != set(VERIFY_KEYS):
            raise StatsError("verify")
        verify = {k: _count(vb[k], 64) for k in _VERIFY_COUNTS}
        verify.update({"visible_ms": _opt_ms(vb["visible_ms"], 3_600_000), "verified_ms": _opt_ms(vb["verified_ms"], 3_600_000)})
    return {
        **({"verify": verify} if verify is not None else {}),
        "v": 1, "mode": body["mode"], "entry": body["entry"], "paths": list(paths),
        "steps": _count(body["steps"], 64),
        "outcomes": {k: _count(outcomes[k]) for k in OUTCOME_KEYS},
        "causes": _counts(body["causes"], lambda k: k in CAUSES),
        "kinds": _counts(body["kinds"], lambda k: 0 < len(k) <= 40 and set(k) <= _KIND_CHARS),
        "unsaved": _count(body["unsaved"], 64),
        "final": body["final"],
        "census": {k: _count(census[k]) for k in CENSUS_KEYS},
        "ms": {"elapsed": _opt_ms(ms["elapsed"], 3_600_000), "output": _opt_ms(ms["output"], 3_600_000),
               "ledger_us": _opt_ms(ms["ledger_us"], 1_000_000_000)},
    }


def _connect():
    from api.services.uct_agent import store
    conn = store._connect()                  # the Agent's own SQLite file (WAL, one write lock)
    conn.executescript(_SCHEMA)
    return conn


def _purge(c, now: int) -> None:
    c.execute("DELETE FROM agent_ledger_stats WHERE created_at < ?", (now - RETENTION_DAYS * 86400,))


def prune(now: int | None = None) -> int:
    """The scheduled retention pass: rows older than RETENTION_DAYS are deleted. → rows deleted (0 when no table)."""
    from api.services.uct_agent import store
    t = int(now if now is not None else time.time())
    with store._WRITE_LOCK, contextlib.closing(store._connect()) as c:
        if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_ledger_stats'").fetchone():
            return 0
        n = c.execute("DELETE FROM agent_ledger_stats WHERE created_at < ?", (t - RETENTION_DAYS * 86400,)).rowcount
        c.commit()
    return int(n or 0)


def add(stats: dict, now: int | None = None) -> None:
    from api.services.uct_agent import store
    t = int(now if now is not None else time.time())
    with store._WRITE_LOCK, contextlib.closing(_connect()) as c:
        _purge(c, t)
        c.execute("INSERT INTO agent_ledger_stats (created_at, stats_json) VALUES (?, ?)", (t, json.dumps(stats, sort_keys=True)))
        c.commit()


def rows(limit: int = 1000, now: int | None = None) -> list[dict]:
    from api.services.uct_agent import store
    t = int(now if now is not None else time.time())
    with store._WRITE_LOCK, contextlib.closing(_connect()) as c:
        _purge(c, t)
        c.commit()
        got = c.execute("SELECT created_at, stats_json FROM agent_ledger_stats ORDER BY id DESC LIMIT ?",
                        (max(1, min(MAX_READ, int(limit))),)).fetchall()
    return [{"at": r[0], **json.loads(r[1])} for r in got]
