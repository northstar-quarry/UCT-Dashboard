"""
Journal 2.0 — Accounts (multi-portfolio model).

Each account is a self-contained trading book with its own settings
(accountSize, defaultStop, breakevenRange, setups, shareJournalData)
and its own balance baseline. j2_positions and j2_trades are stamped
with an `account_id` foreign key.

Migration: on first call to get_or_migrate_default_account() for a user,
creates a "Default" account from their existing j2_settings row + bulk-
assigns all their existing positions and trades to that account.
Idempotent — safe to call repeatedly.

Spec: docs/superpowers/specs/2026-04-18-accounts-design.md
"""

from __future__ import annotations

import json
import re
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from api.services.auth_db import get_connection
from api.services.journal_two import timeutil
from api.services.journal_two.account_results import closed_results
from api.services.journal_two.filters import FilterSpec
from api.services.placeholder_stop import is_placeholder_stop


# 12-color curated palette — keys map to hex client-side.
COLOR_PALETTE = {
    "blue", "purple", "teal", "magenta", "orange", "lime",
    "cyan", "pink", "slate", "sky", "emerald", "amber",
}
_PALETTE_ROTATION = [
    "blue", "purple", "teal", "magenta", "orange", "lime",
    "cyan", "pink", "slate", "sky", "emerald", "amber",
]


class AccountValidationError(ValueError):
    """Raised when account-CRUD payload is malformed."""


class AccountConflictError(Exception):
    """409: account name collision OR has dependent rows when deleting."""

    def __init__(self, message: str, *, payload: dict[str, Any] | None = None):
        super().__init__(message)
        self.payload = payload or {}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


# ── Settings defaults (mirrors single-row j2_settings shape) ──────────────────


_DEFAULT_ACCOUNT_SIZE = 100_000.0


def member_set_account_size(size, marked=None) -> float | None:
    """The size the MEMBER set, or None when it is unset. The ONE authority for account size.

    Every reader asks it, through `own_account_size` / `account_size_of` (a settings dict or a
    j2_accounts row) or the read-only `read_member_account_size` / `account_size_basis`; unset
    means voice_position_sizing.UNSET_ACCOUNT_SIZE (100,000), flagged default, and a surface that
    shows a number on it says so with voice_position_sizing.default_size_sentence().
    tests/test_account_size_authority.py fails on a module outside this file that reads the raw
    size itself.

    `marked` is the member-set marker (j2_accounts.account_size_set; `accountSizeSet` in a
    settings dict). Marked = the member's size, whatever its value, so a member who types exactly
    100,000 counts as set. Unmarked = the old rule: missing, zero, NaN, non-numeric, or exactly
    `_DEFAULT_ACCOUNT_SIZE` (the placeholder the Default-row migration
    writes) is unset. A write marks it when it changes the stored size (`marked_after_write`), a
    broker sync always does, and db._backfill_account_size_marker marked every pre-marker row
    whose size was not the placeholder."""
    try:
        v = float(size)
    except (TypeError, ValueError):
        return None
    # Base's rule, unchanged except for the marker: a NEGATIVE size (a broker's margin debt) is
    # still the member's and is returned, so the `size > 0` checks it switches off stay off.
    if not v or v != v:
        return None
    if v == _DEFAULT_ACCOUNT_SIZE and not marked:
        return None
    return v


#: The settings-dict key carrying the member-set marker (j2_accounts.account_size_set).
ACCOUNT_SIZE_SET_KEY = "accountSizeSet"


def _size_and_marker(src) -> tuple[Any, Any]:
    """(size, marker) from a settings dict (camelCase) or a j2_accounts row (snake_case)."""
    if src is None:
        return None, None
    try:
        keys = set(src.keys())
    except AttributeError:
        return None, None
    if "accountSize" in keys:
        return src["accountSize"], (src[ACCOUNT_SIZE_SET_KEY] if ACCOUNT_SIZE_SET_KEY in keys else None)
    if "account_size" in keys:
        return src["account_size"], (src["account_size_set"] if "account_size_set" in keys else None)
    return None, None


def own_account_size(src) -> float | None:
    """The size the member SET on this account (a settings dict or a j2_accounts row), or None.
    The one reader every module outside accounts.py asks (rail: tests/test_account_size_authority.py)."""
    size, marked = _size_and_marker(src)
    return member_set_account_size(size, marked)


def account_size_of(src) -> tuple[float, bool]:
    """(size, is_default) for an enforcement reader: exactly the size base read
    (`float(raw or 0)`), except that the unset placeholder is the ONE default
    (voice_position_sizing.UNSET_ACCOUNT_SIZE, equal to it), flagged. A size of 0 or less, or no
    settings at all, stays 0 / itself, never the default, so the checks base switched off stay
    off (fix round 2, finding 3)."""
    return _enforcement_size(src)


#: The PUT body key the settings modal sends when the member saved the size field (fix 1).
ACCOUNT_SIZE_TOUCHED_KEY = "accountSizeTouched"


def size_touched(payload) -> bool:
    """True only when the request says the member saved the size field (a literal True)."""
    return isinstance(payload, dict) and payload.get(ACCOUNT_SIZE_TOUCHED_KEY) is True


def marked_after_write(prior, new_size, touched: bool = False) -> bool:
    """The marker a settings write leaves: set when the member saved the size field (`touched`,
    even at an unchanged value), when the write CHANGES the stored size, or when it was already
    set. `prior` is the stored settings dict, or None when there is none yet (the seed default).
    The legacy j2_settings PUT carries it in its JSON; the Default-row migration reads it."""
    size, marked = _size_and_marker(prior if prior else {"accountSize": _DEFAULT_ACCOUNT_SIZE})
    if marked or touched:
        return True
    try:
        return float(new_size) != float(size)
    except (TypeError, ValueError):
        return True


def _unset_account_size() -> float:
    from api.services.voice_position_sizing import UNSET_ACCOUNT_SIZE
    return UNSET_ACCOUNT_SIZE


def _marker_for_seed(size, marked=None) -> int | None:
    """The marker a newly written row carries: 1 when the size is the member's own, else NULL
    (unmarked, read by the old rule)."""
    return 1 if member_set_account_size(size, marked) is not None else None


def _size_columns(conn: sqlite3.Connection) -> str:
    """The size columns a read-only SELECT can name on this schema (the marker may predate it)."""
    cols = {r[1] for r in conn.execute("PRAGMA table_info(j2_accounts)")}
    return "account_size, account_size_set" if "account_size_set" in cols else "account_size"


def grading_account_size(
    user_id: str | None,
    conn: sqlite3.Connection | None = None,
    *,
    account_id: str | None = None,
) -> tuple[float, bool, str | None]:
    """READ-ONLY: (size, is_default, note) for a grade (grade_ticker / grade_watchlist) when the
    caller knows the member: their own size on `account_id` (the unified '_all_' scope or no id =
    their Default account), else UNSET_ACCOUNT_SIZE flagged default. A size of 0 or less is not a
    size a trade can be graded on, so it is the default too (fix round 2, finding 7), with its
    own wording (R2-2): the member has a size, it is not positive. `note` is None on their own."""
    from api.services.voice_position_sizing import default_size_sentence, nonpositive_size_sentence
    if not user_id:
        return _unset_account_size(), True, default_size_sentence()
    acct = None if (not account_id or account_id == "_all_") else account_id
    try:
        row = _member_size_row(user_id, conn, account_id=acct)
    except Exception:  # noqa: BLE001 -- an unreadable size grades on the default, never fails a grade
        row = None
    own = own_account_size(row) if row else None
    if own is not None and own > 0:
        return float(own), False, None
    return _unset_account_size(), True, (
        nonpositive_size_sentence() if _is_nonpositive_size(row, own) else default_size_sentence())


def _is_nonpositive_size(row, own) -> bool:
    """The member HAS a size and it is 0 or less: a negative one the predicate returns, or a 0 the
    member-set marker says is theirs (a broker sync at net-liq 0; base reads 0 as unset, so the
    predicate does too, and the marker is what tells the two apart)."""
    if own is not None:
        return own <= 0
    size, marked = _size_and_marker(row)
    try:
        return bool(marked) and float(size) == 0
    except (TypeError, ValueError):
        return False


def _size_rows(conn: sqlite3.Connection, where: str, params: tuple) -> list[dict]:
    """j2_accounts size rows as plain dicts, whatever the connection's row_factory."""
    cur = conn.execute(f"SELECT {_size_columns(conn)} FROM j2_accounts WHERE {where}", params)
    names = [d[0] for d in cur.description]
    return [dict(zip(names, tuple(r))) for r in cur.fetchall()]


def read_member_account_size(
    user_id: str,
    conn: sqlite3.Connection | None = None,
    *,
    account_id: str | None = None,
) -> float | None:
    """READ-ONLY, one SELECT: the member's own size on `account_id`, or (no id) on their Default
    account, else the oldest. None when it is unset or there is no account. Never migrates (not
    `get_or_migrate_default_account`, which inserts a row and reassigns the member's trades)."""
    row = _member_size_row(user_id, conn, account_id=account_id)
    return own_account_size(row) if row else None


def _member_size_row(user_id: str, conn: sqlite3.Connection | None = None, *,
                     account_id: str | None = None) -> dict | None:
    """READ-ONLY, one SELECT: the size row read_member_account_size reads, or None."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        if account_id:
            rows = _size_rows(conn, "id = ? AND user_id = ?", (account_id, user_id))
        else:
            rows = _size_rows(
                conn, "user_id = ? ORDER BY (CASE WHEN name = 'Default' THEN 0 ELSE 1 END),"
                " created_at ASC LIMIT 1", (user_id,))
        return rows[0] if rows else None
    finally:
        if owned:
            conn.close()


def _enforcement_size(src) -> tuple[float, bool]:
    """(size, is_default) exactly as base enforcement read it (`float(raw or 0)`), except that an
    unset size is the ONE default (UNSET_ACCOUNT_SIZE, equal to the base placeholder), flagged.
    A non-positive size stays what it is, so the checks it switched off stay off."""
    size, marked = _size_and_marker(src)
    own = member_set_account_size(size, marked)
    if own is not None:
        return float(own), False
    try:
        v = float(size or 0)
    except (TypeError, ValueError):
        v = 0.0
    if v > 0:
        return _unset_account_size(), True
    return v, False


def account_size_basis(
    user_id: str,
    conn: sqlite3.Connection | None = None,
    *,
    account_id: str | None = None,
) -> tuple[float, bool]:
    """READ-ONLY: (size, is_default) for the calendar P&L %, with base arithmetic (fix round 2):
    one account = its size; All Accounts (no id, or an id naming no account of this member) =
    the SUM over every account, placeholder included (an unset account adds the default, which
    equals the base placeholder); a zero sum falls back to the legacy j2_settings size, then to
    the default. `is_default` is True when any term was the default."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        if account_id:
            one = _size_rows(conn, "id = ? AND user_id = ?", (account_id, user_id))
            if one:
                return _enforcement_size(one[0])
        terms = [_enforcement_size(r) for r in _size_rows(conn, "user_id = ?", (user_id,))]
        total = sum(v for v, _d in terms)
        if total:
            return float(total), any(d for _v, d in terms)
        legacy = conn.execute(
            "SELECT data FROM j2_settings WHERE user_id = ?", (user_id,),
        ).fetchone()
        if legacy is None:
            return _unset_account_size(), True
        try:
            data = json.loads(tuple(legacy)[0])
        except (TypeError, ValueError):
            return _unset_account_size(), True
        if not isinstance(data, dict) or not isinstance(data.get("accountSize"), (int, float)):
            return _unset_account_size(), True
        return _enforcement_size(data)
    finally:
        if owned:
            conn.close()


def _default_settings_block() -> dict[str, Any]:
    """Settings dict used when creating a new account from scratch
    (no copy-source). Matches the system defaults that single-row
    j2_settings used pre-migration."""
    return {
        "accountSize": _DEFAULT_ACCOUNT_SIZE,
        "defaultStop": {"mode": "custom"},
        "positionClosing": "FIFO",
        "breakevenRange": {"enabled": False, "unit": "$", "value": 0},
        "setups": [],
        # P5-A2: per-setup rule labels {setupName: [{id, label}]}
        "setupRules": {},
        "shareJournalData": False,
        "tradingMode": "both",
        "defaultSizePct": None,
        "defaultRMultipleTarget": None,
        "maxRiskPerTradePct": None,
        # Phase B — Session Discipline
        "dailyLossLimitPct": None,
        "coolingOffMinutesAfterLoss": None,
        "noTradeWindowsET": [],
        "aPlusSetups": [],
        "aPlusRiskMultiplier": None,
        "regimeSizeMultipliers": {},
        "mistakeTags": [],
        "emotionTags": [],
        "lossStreakThreshold": None,
        "winStreakThreshold": None,
        "staleHoldDaysThreshold": None,
        "traderProfile": "",
        "compassEnabled": True,
    }


# ── Migration ─────────────────────────────────────────────────────────────────


def _next_default_color(conn: sqlite3.Connection, user_id: str) -> str:
    """Pick the next color in rotation that isn't already in use by this
    user. Falls back to slate if all 12 are taken."""
    used = {
        r["color"]
        for r in conn.execute(
            "SELECT color FROM j2_accounts WHERE user_id = ?", (user_id,)
        ).fetchall()
    }
    for c in _PALETTE_ROTATION:
        if c not in used:
            return c
    return "slate"


def get_or_migrate_default_account(
    user_id: str,
    conn: sqlite3.Connection | None = None,
) -> dict[str, Any]:
    """Return the user's "Default" account, creating it (and migrating
    legacy data) on first call. Idempotent.

    Migration steps:
      1. If user has any j2_accounts row, return their first one (or
         "Default" if it exists). NO migration runs.
      2. Else: create "Default" from j2_settings (or system defaults if
         no settings row exists), bulk-assign all j2_positions and
         j2_trades for this user to it. Single transaction.
    """
    owned = conn is None
    conn = conn or get_connection()
    try:
        existing = conn.execute(
            """
            SELECT * FROM j2_accounts
             WHERE user_id = ?
             ORDER BY (CASE WHEN name='Default' THEN 0 ELSE 1 END), created_at ASC
             LIMIT 1
            """,
            (user_id,),
        ).fetchone()
        if existing:
            return _row_to_account(existing)

        # First-time migration. Read existing j2_settings (if any) to
        # carry over user's accountSize / defaultStop / breakevenRange /
        # setups / shareJournalData.
        settings_row = conn.execute(
            "SELECT data FROM j2_settings WHERE user_id = ?", (user_id,),
        ).fetchone()
        if settings_row:
            try:
                settings = json.loads(settings_row["data"]) or {}
            except json.JSONDecodeError:
                settings = {}
        else:
            settings = {}
        block = _default_settings_block()
        block.update({k: settings.get(k, v) for k, v in block.items()})

        new_id = str(uuid.uuid4())
        now = _now_iso()
        # ⛔ INSERT-OR-IGNORE THEN READ, IN ONE SHORT TRANSACTION. A brand-new member's first
        # page fires several requests at once and every one of them comes through here. Each
        # read "no account yet" above, each INSERTed 'Default', and all but the first met
        # UNIQUE(user_id, name): an IntegrityError answered as a 500 (seen on
        # GET /accounts/comparison). Now the write lock is taken first (BEGIN IMMEDIATE, so the
        # second request waits for the first's commit), the insert is OR IGNORE, and the row
        # that is THERE is read back and used -- for the answer and for the legacy rows below,
        # which must never be assigned to an id that was not stored.
        try:
            if not conn.in_transaction:
                conn.execute("BEGIN IMMEDIATE")
            conn.execute(
                """
                INSERT OR IGNORE INTO j2_accounts (
                    id, user_id, name, color, broker, starting_balance,
                    account_size, default_stop, position_closing,
                    breakeven_range, setups, share_journal_data,
                    trading_mode, account_size_set,
                    created_at, updated_at
                ) VALUES (?, ?, 'Default', 'blue', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    new_id, user_id,
                    float(block["accountSize"]),  # starting_balance = current accountSize as a sane default
                    float(block["accountSize"]),
                    json.dumps(block["defaultStop"]),
                    block["positionClosing"],
                    json.dumps(block["breakevenRange"]),
                    json.dumps(block["setups"]),
                    1 if block.get("shareJournalData") else 0,
                    block.get("tradingMode", "both"),
                    _marker_for_seed(block["accountSize"], settings.get(ACCOUNT_SIZE_SET_KEY)),
                    now, now,
                ),
            )
            # The account that is stored: ours, or the one another request made first.
            row = conn.execute(
                "SELECT * FROM j2_accounts WHERE user_id = ? AND name = 'Default'", (user_id,),
            ).fetchone()
            stored_id = row["id"]
            # Bulk-assign legacy rows
            conn.execute(
                "UPDATE j2_positions SET account_id = ? "
                "WHERE user_id = ? AND account_id IS NULL",
                (stored_id, user_id),
            )
            conn.execute(
                "UPDATE j2_trades SET account_id = ? "
                "WHERE user_id = ? AND account_id IS NULL",
                (stored_id, user_id),
            )
            conn.commit()
        except Exception:
            conn.rollback()
            # The lock could not be had in time (another first request holds it), or the
            # write failed. If the account exists by now, that IS the answer; only a member
            # who still has none sees the error.
            row = conn.execute(
                "SELECT * FROM j2_accounts WHERE user_id = ?"
                " ORDER BY (CASE WHEN name='Default' THEN 0 ELSE 1 END), created_at ASC LIMIT 1",
                (user_id,),
            ).fetchone()
            if row is None:
                raise

        return _row_to_account(row)
    finally:
        if owned:
            conn.close()


# ── CRUD ──────────────────────────────────────────────────────────────────────


def list_accounts(
    user_id: str,
    conn: sqlite3.Connection | None = None,
) -> list[dict[str, Any]]:
    """All accounts for a user, ordered by created_at."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        rows = conn.execute(
            "SELECT * FROM j2_accounts WHERE user_id = ? ORDER BY created_at ASC",
            (user_id,),
        ).fetchall()
        return [_row_to_account(r) for r in rows]
    finally:
        if owned:
            conn.close()


def get_account(
    user_id: str,
    account_id: str,
    conn: sqlite3.Connection | None = None,
) -> dict[str, Any] | None:
    """One account, or None if missing / belongs to another user."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        row = conn.execute(
            "SELECT * FROM j2_accounts WHERE id = ? AND user_id = ?",
            (account_id, user_id),
        ).fetchone()
        return _row_to_account(row) if row else None
    finally:
        if owned:
            conn.close()


def _validate_create_payload(payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise AccountValidationError("payload must be an object")
    name = payload.get("name", "")
    if not isinstance(name, str):
        raise AccountValidationError("name must be a string")
    name = name.strip()
    if not name or len(name) > 60:
        raise AccountValidationError("name must be 1-60 chars")
    color = payload.get("color")
    if color not in COLOR_PALETTE:
        raise AccountValidationError(f"color must be one of {sorted(COLOR_PALETTE)}")
    broker = payload.get("broker")
    if broker is not None and not isinstance(broker, str):
        raise AccountValidationError("broker must be string or null")
    if isinstance(broker, str):
        broker = broker.strip() or None
    starting = payload.get("startingBalance")
    if not isinstance(starting, (int, float)) or starting <= 0:
        raise AccountValidationError("startingBalance must be > 0")
    return {
        "name": name,
        "color": color,
        "broker": broker,
        "starting_balance": float(starting),
    }


def create_account(
    user_id: str,
    payload: dict[str, Any],
    conn: sqlite3.Connection | None = None,
) -> dict[str, Any]:
    """Create a new account. Optional `copySettingsFrom` (existing
    account_id) clones that account's settings; otherwise system defaults."""
    validated = _validate_create_payload(payload)
    copy_from = payload.get("copySettingsFrom")

    owned = conn is None
    conn = conn or get_connection()
    try:
        # Name uniqueness check
        existing = conn.execute(
            "SELECT id FROM j2_accounts WHERE user_id = ? AND name = ?",
            (user_id, validated["name"]),
        ).fetchone()
        if existing:
            raise AccountConflictError(
                f"An account named '{validated['name']}' already exists"
            )

        # Settings to seed. Carry every Phase A–G column from the source
        # account so a copied account doesn't silently lose user-configured
        # guards, taxonomies, and multipliers. share_journal_data and
        # trader_profile are intentionally NOT copied (privacy + per-account
        # coach memory).
        def _src(src_row, col, default):
            if src_row is None:
                return default
            return src_row[col] if col in src_keys else default

        if copy_from:
            src = conn.execute(
                "SELECT * FROM j2_accounts WHERE id = ? AND user_id = ?",
                (copy_from, user_id),
            ).fetchone()
            if src is None:
                raise AccountValidationError("copySettingsFrom: account not found")
            src_keys = src.keys() if hasattr(src, "keys") else []
            settings = {
                "account_size": float(src["account_size"]),
                "default_stop": src["default_stop"],
                "position_closing": src["position_closing"],
                "breakeven_range": src["breakeven_range"],
                "setups": src["setups"],
                # P5-A2: carry per-setup rules alongside setups (consistent clone)
                "setup_rules": _src(src, "setup_rules", "{}"),
                "trading_mode": _src(src, "trading_mode", "both"),
                # Phase A
                "default_size_pct": _src(src, "default_size_pct", None),
                "default_r_multiple_target": _src(src, "default_r_multiple_target", None),
                "max_risk_per_trade_pct": _src(src, "max_risk_per_trade_pct", None),
                # Phase B
                "daily_loss_limit_pct": _src(src, "daily_loss_limit_pct", None),
                "cooling_off_minutes_after_loss": _src(src, "cooling_off_minutes_after_loss", None),
                "no_trade_windows_et": _src(src, "no_trade_windows_et", "[]"),
                # Phase C
                "a_plus_setups": _src(src, "a_plus_setups", "[]"),
                "a_plus_risk_multiplier": _src(src, "a_plus_risk_multiplier", None),
                # Phase D
                "regime_size_multipliers": _src(src, "regime_size_multipliers", "{}"),
                # Phase E
                "mistake_tags": _src(src, "mistake_tags", "[]"),
                "emotion_tags": _src(src, "emotion_tags", "[]"),
                # Phase F
                "loss_streak_threshold": _src(src, "loss_streak_threshold", None),
                "win_streak_threshold": _src(src, "win_streak_threshold", None),
                "stale_hold_days_threshold": _src(src, "stale_hold_days_threshold", None),
                # The member-set marker travels with the size it describes.
                "account_size_set": _src(src, "account_size_set", None),
                # share_journal_data, trader_profile: intentionally NOT copied
            }
        else:
            block = _default_settings_block()
            settings = {
                "account_size": float(block["accountSize"]),
                "default_stop": json.dumps(block["defaultStop"]),
                "position_closing": block["positionClosing"],
                "breakeven_range": json.dumps(block["breakevenRange"]),
                "setups": json.dumps(block["setups"]),
                "setup_rules": json.dumps(block["setupRules"]),
                "trading_mode": block.get("tradingMode", "both"),
                # All Phase A–F defaults are None/empty in _default_settings_block
                "default_size_pct": None,
                "default_r_multiple_target": None,
                "max_risk_per_trade_pct": None,
                "daily_loss_limit_pct": None,
                "cooling_off_minutes_after_loss": None,
                "no_trade_windows_et": "[]",
                "a_plus_setups": "[]",
                "a_plus_risk_multiplier": None,
                "regime_size_multipliers": "{}",
                "mistake_tags": "[]",
                "emotion_tags": "[]",
                "loss_streak_threshold": None,
                "win_streak_threshold": None,
                "stale_hold_days_threshold": None,
                "account_size_set": None,
            }

        new_id = str(uuid.uuid4())
        now = _now_iso()
        conn.execute(
            """
            INSERT INTO j2_accounts (
                id, user_id, name, color, broker, starting_balance,
                account_size, default_stop, position_closing,
                breakeven_range, setups, setup_rules, share_journal_data,
                trading_mode,
                default_size_pct, default_r_multiple_target, max_risk_per_trade_pct,
                daily_loss_limit_pct, cooling_off_minutes_after_loss, no_trade_windows_et,
                a_plus_setups, a_plus_risk_multiplier,
                regime_size_multipliers,
                mistake_tags, emotion_tags,
                loss_streak_threshold, win_streak_threshold, stale_hold_days_threshold,
                account_size_set,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?,
                      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                      ?, ?, ?)
            """,
            (
                new_id, user_id, validated["name"], validated["color"],
                validated["broker"], validated["starting_balance"],
                settings["account_size"], settings["default_stop"],
                settings["position_closing"], settings["breakeven_range"],
                settings["setups"], settings["setup_rules"],
                settings["trading_mode"],
                settings["default_size_pct"], settings["default_r_multiple_target"], settings["max_risk_per_trade_pct"],
                settings["daily_loss_limit_pct"], settings["cooling_off_minutes_after_loss"], settings["no_trade_windows_et"],
                settings["a_plus_setups"], settings["a_plus_risk_multiplier"],
                settings["regime_size_multipliers"],
                settings["mistake_tags"], settings["emotion_tags"],
                settings["loss_streak_threshold"], settings["win_streak_threshold"], settings["stale_hold_days_threshold"],
                _marker_for_seed(settings["account_size"], settings["account_size_set"]),
                now, now,
            ),
        )
        conn.commit()

        row = conn.execute(
            "SELECT * FROM j2_accounts WHERE id = ?", (new_id,)
        ).fetchone()
        return _row_to_account(row)
    finally:
        if owned:
            conn.close()


def update_account(
    user_id: str,
    account_id: str,
    patch: dict[str, Any],
    conn: sqlite3.Connection | None = None,
) -> dict[str, Any] | None:
    """Update name / color / broker / starting_balance. Settings are
    updated via the per-account settings endpoint (separate concern)."""
    if not isinstance(patch, dict):
        raise AccountValidationError("patch must be an object")

    owned = conn is None
    conn = conn or get_connection()
    try:
        row = conn.execute(
            "SELECT * FROM j2_accounts WHERE id = ? AND user_id = ?",
            (account_id, user_id),
        ).fetchone()
        if row is None:
            return None

        sets = []
        params: list[Any] = []
        if "name" in patch:
            n = patch["name"]
            if not isinstance(n, str) or not n.strip() or len(n.strip()) > 60:
                raise AccountValidationError("name must be 1-60 chars")
            n = n.strip()
            # Uniqueness when renaming
            if n != row["name"]:
                clash = conn.execute(
                    "SELECT id FROM j2_accounts WHERE user_id = ? AND name = ?",
                    (user_id, n),
                ).fetchone()
                if clash:
                    raise AccountConflictError(
                        f"An account named '{n}' already exists"
                    )
            sets.append("name = ?"); params.append(n)
        if "color" in patch:
            c = patch["color"]
            if c not in COLOR_PALETTE:
                raise AccountValidationError(f"color must be one of {sorted(COLOR_PALETTE)}")
            sets.append("color = ?"); params.append(c)
        if "broker" in patch:
            b = patch["broker"]
            if b is not None and not isinstance(b, str):
                raise AccountValidationError("broker must be string or null")
            if isinstance(b, str):
                b = b.strip() or None
            sets.append("broker = ?"); params.append(b)
        if "startingBalance" in patch:
            s = patch["startingBalance"]
            if not isinstance(s, (int, float)) or s <= 0:
                raise AccountValidationError("startingBalance must be > 0")
            sets.append("starting_balance = ?"); params.append(float(s))

        if not sets:
            return _row_to_account(row)

        sets.append("updated_at = ?"); params.append(_now_iso())
        params.extend([account_id, user_id])
        conn.execute(
            f"UPDATE j2_accounts SET {', '.join(sets)} "
            f"WHERE id = ? AND user_id = ?",
            params,
        )
        conn.commit()
        new_row = conn.execute(
            "SELECT * FROM j2_accounts WHERE id = ?", (account_id,)
        ).fetchone()
        return _row_to_account(new_row)
    finally:
        if owned:
            conn.close()


# Every table that stamps rows with (user_id, account_id). When an account is
# purged, all of its data is removed from each of these. j2_option_legs is not
# listed — it cascades from j2_option_strategies (PRAGMA foreign_keys=ON).
_ACCOUNT_SCOPED_TABLES = (
    "j2_positions",
    "j2_trades",
    "j2_option_strategies",
    "j2_broker_trades_aside",
    "j2_notes",
    "j2_coach_outputs",
    "j2_chat_messages",
    "j2_onboarding_responses",
    "j2_verdicts",
    "j2_trade_reviews",
    "j2_interventions",
    "j2_profile_suggestions",
)


def _purge_account_scoped_data(
    conn: sqlite3.Connection, user_id: str, account_id: str
) -> dict[str, int]:
    """Delete every (user_id, account_id) row across all account-scoped
    tables. Caller owns the transaction. Tolerates schema drift: a table
    missing entirely (or lacking an account_id column) is skipped."""
    deleted: dict[str, int] = {}
    for table in _ACCOUNT_SCOPED_TABLES:
        exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?",
            (table,),
        ).fetchone()
        if not exists:
            continue
        cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        if "account_id" not in cols or "user_id" not in cols:
            continue
        n = conn.execute(
            f"DELETE FROM {table} WHERE user_id = ? AND account_id = ?",
            (user_id, account_id),
        ).rowcount
        if n:
            deleted[table] = n
    return deleted


def _drop_broker_mapping(
    conn: sqlite3.Connection, user_id: str, account_id: str
) -> None:
    """Remove any broker mapping that points at an account being deleted, plus
    its per-connection derived ledgers.

    Without this the j2_broker_accounts row survives pointing at a row that no
    longer exists — and it is NOT inert: on the next reconnect
    `map_snaptrade_account` matches it by (user_id, snaptrade_account_id),
    takes the 'existing' branch, and only refreshes descriptive fields, so the
    missing j2_account is never recreated and every balance write silently
    updates zero rows. Dropping the mapping makes a reconnect rebuild cleanly.

    The raw activity ledger (`j2_broker_activities`) is deliberately KEPT: a
    user may have moved this account's imported trades elsewhere before
    deleting it, and those trades were reconstructed from that ledger — it is
    their provenance. When the broker is linked again, what it sends once more
    goes over to the new link (activities_store.store_activities). Only the
    balance-display artifacts, which are meaningless once the connection is
    gone, are dropped alongside the mapping.

    Which account it was stays known (connections.end_link): its broker is still
    connected, and SnapTrade goes on naming it.

    Caller owns the transaction. Tolerates schema drift."""
    from api.services.journal_two.broker import connections
    for link in _links(conn, user_id, account_id):
        for table in ("j2_broker_equity_snapshots", "j2_broker_cash_flows"):
            try:
                conn.execute(
                    f"DELETE FROM {table} WHERE user_id = ? AND broker_account_id = ?",
                    (user_id, link),
                )
            except sqlite3.OperationalError:
                pass
        connections.end_link(conn, link, "account deleted")


def _links(conn: sqlite3.Connection, user_id: str, account_id: str) -> list[str]:
    """The broker connections that write into this account."""
    try:
        return [r["id"] for r in conn.execute(
            "SELECT id FROM j2_broker_accounts WHERE user_id = ? AND j2_account_id = ?", (user_id, account_id))]
    except sqlite3.OperationalError:
        return []  # broker sync tables not present in this schema revision


def _held(conn: sqlite3.Connection, user_id: str, account_id: str) -> tuple[int, int]:
    """(open, finished) trades of one account, shares and options alike. A position that was closed is there as its trades. (Until 2026-12-30
    it was counted as one still open: an account whose trades had all been deleted could not be deleted itself.)"""
    def count(table: str, only: str = "") -> int:
        return conn.execute(
            f"SELECT COUNT(*) FROM {table} WHERE user_id = ? AND account_id = ? {only}",
            (user_id, account_id),
        ).fetchone()[0]
    return (
        count("j2_positions", "AND closed_at IS NULL") + count("j2_option_strategies", "AND status = 'open'"),
        count("j2_trades") + count("j2_option_strategies", "AND status != 'open'"),
    )


def _refuse_if_it_holds_trades(conn: sqlite3.Connection, user_id: str, account_id: str) -> None:
    pos_count, trade_count = _held(conn, user_id, account_id)
    if pos_count > 0 or trade_count > 0:
        raise AccountConflictError(
            "Account has positions or trades — move them first.",
            payload={
                "openPositionCount": pos_count,
                "tradeCount": trade_count,
            },
        )


def delete_account(
    user_id: str,
    account_id: str,
    conn: sqlite3.Connection | None = None,
    *,
    purge: bool = False,
) -> bool:
    """Delete an account.

    By default, deletes ONLY if it has zero positions and zero trades, option
    trades counted (`_held`) — raises AccountConflictError with counts otherwise
    (the caller is expected to move trades elsewhere first). Until 2026-12-28 the
    count left options out: an account with nothing else read as empty, and its
    option trades stayed behind on an account that no longer existed.

    When ``purge=True``, the account's positions, trades, option
    strategies and all coach artifacts are deleted along with it — no
    move required. Either way, the user's last remaining account cannot
    be deleted.
    """
    owned = conn is None
    conn = conn or get_connection()
    try:
        row = conn.execute(
            "SELECT id FROM j2_accounts WHERE id = ? AND user_id = ?",
            (account_id, user_id),
        ).fetchone()
        if row is None:
            return False

        # Block deleting the user's last remaining account (checked before
        # any destructive purge so we never wipe data then refuse).
        remaining = conn.execute(
            "SELECT COUNT(*) AS n FROM j2_accounts WHERE user_id = ?",
            (user_id,),
        ).fetchone()["n"]
        if remaining <= 1:
            raise AccountConflictError(
                "Cannot delete your only account. Create another first."
            )

        if not purge:
            _refuse_if_it_holds_trades(conn, user_id, account_id)

        from api.services.journal_two.broker import activities_store
        with activities_store.at_rest(_links(conn, user_id, account_id)):      # else a sync puts its trades into an account that is gone
            try:
                conn.execute("BEGIN IMMEDIATE")      # it reads first: see broker/activities_store.store_activities
                if purge:
                    _purge_account_scoped_data(conn, user_id, account_id)
                else:
                    # Counted once more: a sync may have written the first trades of a new link while this waited for it.
                    # Until 2026-12-30 they stayed behind in an account that was gone.
                    _refuse_if_it_holds_trades(conn, user_id, account_id)
                _drop_broker_mapping(conn, user_id, account_id)
                conn.execute(
                    "DELETE FROM j2_accounts WHERE id = ? AND user_id = ?",
                    (account_id, user_id),
                )
                conn.commit()
            except Exception:
                conn.rollback()
                raise
        return True
    finally:
        if owned:
            conn.close()


def _leave_their_broker(conn: sqlite3.Connection, user_id: str, account_id: str) -> None:
    """What a broker sent to this account is moved to another: `source` 'moved' (trade_refs.FROM_A_BROKER). It is no broker's any more, so no
    sync takes it away or changes it, and none brings it back. It keeps the broker's name for it, under which its screenshots are filed.

    Until 2026-12-30 it stayed a broker's: the next sync of the broker behind the other account did not know it, and deleted it. The entry
    price stands for "no stop" on a broker's row alone, so an open position without one has 0 now, like one typed in. The broker's last
    price goes, because nobody refreshes it; except an option's that has run out, which is worth nothing until its member ends it. An open
    position is changed now: what is bought after that is another one (broker/open_positions.moved_away)."""
    whose = "WHERE user_id = ? AND account_id = ? AND source = 'broker'"
    for p in conn.execute(f"SELECT id, stop_price, entry_price FROM j2_positions {whose}", (user_id, account_id)).fetchall():
        if is_placeholder_stop(p["stop_price"], p["entry_price"]):
            conn.execute("UPDATE j2_positions SET stop_price = 0 WHERE id = ?", (p["id"],))
    conn.execute(f"UPDATE j2_positions SET updated_at = ? {whose}", (_now_iso(), user_id, account_id))
    for table, last_price in (
        ("j2_trades", ""),
        ("j2_positions", ", broker_price = NULL, broker_price_session = NULL, broker_price_prev = NULL, broker_price_prev_session = NULL"),
        ("j2_option_strategies", ", broker_current_value = CASE WHEN broker_current_value = 0 THEN 0 END, broker_current_value_prev = NULL, "
                                 "broker_current_value_prev_session = NULL"),
    ):
        conn.execute(f"UPDATE {table} SET source = 'moved'{last_price} {whose}", (user_id, account_id))


def _one_at_the_broker(conn: sqlite3.Connection, user_id: str, source_id: str, target_id: str) -> bool:
    """Are these two one account at the broker, and is the second one linked? Linked again under another id, or connected anew because its
    connection was broken, it became a second one here, "Schwab ••1234 (2)", with the whole history once more. Its broker and number say so:
    the link has them, or `broker_label`; the name that it bears is asked only of one that was cut off before that was kept."""
    from api.services.journal_two.broker import connections

    def label(account_id: str) -> str | None:
        link = conn.execute("SELECT brokerage_name, account_number_masked FROM j2_broker_accounts WHERE user_id = ? AND j2_account_id = ?",
                            (user_id, account_id)).fetchone()
        if link or account_id == target_id:
            return connections._account_name(link) if link and link["account_number_masked"] else None
        left = conn.execute("SELECT broker_label, name FROM j2_accounts WHERE id = ? AND snaptrade_account_ref IS NOT NULL", (account_id,)).fetchone()
        return left and (left["broker_label"] or re.sub(r" \(\d+\)$", "", left["name"]))
    return label(target_id) is not None and label(target_id) == label(source_id)


def _open_shares_join(conn: sqlite3.Connection, user_id: str, source_id: str, target_id: str, link_id: str) -> None:
    """The open positions that the broker sent to `source` go on in `target`, under a name of its link. One that both have is one row at once,
    the one with something of the member's on it (open_positions.row_of), or what is on both (`_write_on_one`). It has the numbers of the
    broker's next list."""
    from api.services.journal_two.broker import open_positions
    opens = conn.execute("SELECT id, symbol, side FROM j2_positions WHERE user_id = ? AND account_id = ? AND source = 'broker' AND closed_at IS NULL",
                         (user_id, source_id)).fetchall()
    conn.execute("UPDATE j2_positions SET account_id = ? WHERE user_id = ? AND account_id = ? AND source = 'broker'", (target_id, user_id, source_id))
    named = open_positions._named(conn, user_id)
    for p in opens:
        called = open_positions.name(link_id, p["symbol"], p["side"])
        conn.execute("UPDATE j2_positions SET external_id = ? WHERE id = ? AND closed_at IS NULL", (f"{called}:{p['id']}", p["id"]))      # no two have one name
        rows = open_positions._rows(conn, user_id, target_id, "symbol = ? AND side = ? AND closed_at IS NULL", p["symbol"], p["side"])
        if len(rows) > 1 and all(open_positions._has_words(r) or r["id"] in named for r in rows):
            _write_on_one(conn, user_id, target_id, rows, {o["id"] for o in opens}, named)
        open_positions.row_of(conn, user_id, {"id": link_id, "j2AccountId": target_id}, p["symbol"], p["side"], called=called, bought=None, average=None)


def _write_on_one(conn: sqlite3.Connection, user_id: str, target_id: str, rows: list[dict], came: set[str], named: set[str]) -> None:
    """Something of the member's is on both of these open positions, which are one: the row that goes on has all of it, as a trade would
    (hand_over._given). A trade that is sold out of it asks the older row alone (open_positions.hand_on), and what the member had read on the
    position until then was gone. Not when `target` knows that the one which `came` was sold since: what it holds now is another purchase."""
    from api.services.journal_two.broker import hand_over, open_positions
    it, own = next((r for r in rows if r["id"] in came), rows[0]), next((r for r in rows if r["id"] not in came), rows[-1])
    sold = open_positions._sold_out_of(it, [dict(t) for t in conn.execute(
        "SELECT * FROM j2_trades WHERE user_id = ? AND account_id = ? AND source = 'broker' AND symbol = ? AND side = ?",
        (user_id, target_id, it["symbol"], it["side"]))], None, False)
    if sold and sum(t["shares"] for t in sold) > it["shares"] - 1e-6:
        lately = (datetime.now(timezone.utc) - timedelta(days=open_positions._WAITS_DAYS - 5)).isoformat()      # nobody asks one that is gone for longer
        open_positions.goes(conn, it, max(sold[-1]["exit_date"], lately))
        return
    words = {r["id"]: open_positions._words(r) for r in rows}
    given = hand_over._given(list(words.values()), first=words[own["id"]])
    beside = [next((r[c] for r in (own, *rows) if r[c] not in (None, 0, "", "{}")), own[c]) for c in ("context_at_entry", "breakeven_stop", "raise_to_breakeven")]
    goes_on = next((r for r in rows if r["id"] in named), rows[0])      # a note finds it by its id
    # The numbers are those of `target`, whose link goes on: beside an older entry price its stop could look like none (placeholder_stop).
    facts = ("entry_date", "entry_estimated", "shares", "original_shares", "entry_price", "broker_price", "broker_price_session", "broker_price_prev",
             "broker_price_prev_session")
    conn.executemany("UPDATE j2_positions SET setup = NULL, notes = NULL, stop_price = entry_price, context_at_entry = '{}', breakeven_stop = NULL, "
                     "raise_to_breakeven = 0 WHERE id = ?", [(r["id"],) for r in rows])
    conn.execute("UPDATE j2_positions SET setup = ?, notes = ?, stop_price = ?, context_at_entry = ?, breakeven_stop = ?, raise_to_breakeven = ?, "
                 f"updated_at = ?, {', '.join(f'{c} = ?' for c in facts)} WHERE id = ?",
                 (given["setup"], given["notes"], given["original_stop"] if hand_over._real_stop(given) else own["entry_price"], *beside,
                  max(r["updated_at"] for r in rows), *(own[c] for c in facts), goes_on["id"]))


def _open_options_join(conn: sqlite3.Connection, user_id: str, opens: list[dict], there: list[dict]) -> list[tuple[str, str]]:
    """The open options among those: what the member wrote on one goes to what `there` tells of the same purchase, still held or ended since,
    and it goes itself. One that `there` knows nothing of stays where it is. Returns the names whose screenshots' files have to move."""
    from api.services.journal_two.broker import fill_match, hand_over

    def one_purchase(o: dict, n: dict) -> tuple | None:
        known = hand_over._stood_for(o, n) if hand_over._listed(o) else hand_over._one_lot(o, n)
        if known or hand_over._listed(n):      # the broker's list says only that so many are held
            return 0 if known else 1, 0, *hand_over._options_near(o, n)
        return None
    files, done = [], set()
    for size in (hand_over._size, hand_over._any_size):
        left = ([t for t in ts if t["id"] not in done] for ts in (opens, there))
        for olds, news in fill_match.matches(*left, same=hand_over._contract, size=size, apart=one_purchase):
            done.update(t["id"] for t in (*olds, *news))
            conn.execute("PRAGMA defer_foreign_keys = ON")      # a leg names its trade: see hand_over._replaced
            conn.executemany("DELETE FROM j2_option_legs WHERE strategy_id = ?", [(o["id"],) for o in olds])
            conn.executemany("DELETE FROM j2_option_strategies WHERE id = ?", [(o["id"],) for o in olds])
            files += hand_over._options_take(conn, user_id, olds, [{**n, "made": False} for n in news], "")
    return files


def _join_their_broker(conn: sqlite3.Connection, user_id: str, source_id: str, target_id: str) -> tuple[list[set[str]], list[tuple[str, str]]]:
    """What the broker sent to `source` goes to `target`, which is the same account there (`_one_at_the_broker`), and stays the broker's, as
    when it is linked again. Until 2026-12-30 all of it became the member's own, as in any other account, and stood there twice for good.

    What nobody would find again does not: a trade with something of the member's on it, or bought before the first record of `target`, which
    has another one that ended that day but not the very same; and an open option of which `target` knows nothing, once it has records. They
    are the member's own from now on (`_leave_their_broker`).

    Returns the names of the share trades and of the option trades that are there once now: all others are second ones, which give what the
    member wrote on them to the first and go (hand_over.shares, hand_over.options). And the names whose screenshots' files have to move."""
    from api.services.journal_two.broker import fill_match, hand_over
    link = conn.execute("SELECT id, created_at FROM j2_broker_accounts WHERE user_id = ? AND j2_account_id = ? ORDER BY created_at",
                        (user_id, target_id)).fetchone()
    _open_shares_join(conn, user_id, source_id, target_id, link["id"])
    begins = conn.execute("SELECT MIN(occurred_at) FROM j2_broker_activities WHERE user_id = ? AND broker_account_id = ?", (user_id, link["id"])).fetchone()[0]
    once, files = [], []
    for table, select, same in (("j2_trades", "SELECT * FROM j2_trades", lambda t: (t["symbol"], t["side"])),
                                ("j2_option_strategies", f"SELECT * FROM ({hand_over.OPTIONS})", hand_over._contract)):
        theirs, there = ([dict(r) for r in conn.execute(
            f"{select} WHERE user_id = ? AND account_id = ? AND source = 'broker' AND external_id IS NOT NULL", (user_id, a))] for a in (source_id, target_id))
        opens, theirs = ([t for t in theirs if (t.get("status") == "open" and begins is not None) == is_open] for is_open in (True, False))
        if opens:
            files += _open_options_join(conn, user_id, opens, there)
        twins = {t["id"] for olds, _news in fill_match.matches(theirs, there, same=same, size=hand_over._size, apart=hand_over._twin, at=hand_over._ended,
                                                               around=lambda t: (hand_over._ended(t),)) for t in olds}
        that_day = {(same(t), hand_over._ended(t)) for t in there if t.get("status") != "open"}
        names, go = {t["external_id"] for t in there}, []
        for t in theirs:
            known = (same(t), hand_over._ended(t)) in that_day
            if known and t["id"] not in twins and (timeutil.instant(t["entry_date"]) < timeutil.instant(begins) or hand_over._written_on(t)
                                                   or hand_over._real_stop(t) or hand_over._counts(t) is not None or hand_over._is_named(conn, user_id, t)):
                continue
            go.append((target_id, link["created_at"][:19], t["id"]))
            if not known:
                names.add(t["external_id"])
        # from before the link of `target`, as after a new link: its next sync does not miss them (hand_over._settle)
        conn.executemany(f"UPDATE {table} SET account_id = ?, created_at = MIN(created_at, ?) WHERE id = ?", go)
        once.append(names)
    return once, files


def move_all_to(
    user_id: str,
    source_id: str,
    target_id: str,
    conn: sqlite3.Connection | None = None,
) -> dict[str, int]:
    """Atomically reassign everything traded in `source` to `target`: positions, trades
    and option trades, with the notes and Compass reviews written about them. The counts
    are what a member calls positions and trades, options included. What a broker sent is
    the member's own from now on (`_leave_their_broker`), except when the two are one
    account at the broker (`_join_their_broker`)."""
    if source_id == target_id:
        raise AccountValidationError("source and target must differ")

    owned = conn is None
    conn = conn or get_connection()
    try:
        # Both must belong to the user
        for acc_id in (source_id, target_id):
            row = conn.execute(
                "SELECT id FROM j2_accounts WHERE id = ? AND user_id = ?",
                (acc_id, user_id),
            ).fetchone()
            if row is None:
                raise AccountValidationError(f"account {acc_id} not found")

        from api.services.journal_two.broker import activities_store, hand_over
        one = _one_at_the_broker(conn, user_id, source_id, target_id)
        links = _links(conn, user_id, source_id) + (_links(conn, user_id, target_id) if one else [])
        with activities_store.at_rest(links):      # else a sync goes on writing what is moved already
            try:
                conn.execute("BEGIN IMMEDIATE")      # it reads first: see broker/activities_store.store_activities
                pos, tr = _held(conn, user_id, source_id)
                once, files = _join_their_broker(conn, user_id, source_id, target_id) if one else ([], [])
                _leave_their_broker(conn, user_id, source_id)
                for table in ("j2_positions", "j2_trades", "j2_option_strategies",
                              "j2_trade_reviews", "j2_verdicts", "j2_notes"):
                    conn.execute(
                        f"UPDATE {table} SET account_id = ? "
                        "WHERE user_id = ? AND account_id = ?",
                        (target_id, user_id, source_id),
                    )
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            hand_over.move_files(user_id, files)
            for second_ones_go, names in zip((hand_over.shares, hand_over.options), once):
                second_ones_go(user_id, target_id, names, {}, conn=conn)
        return {"movedPositions": pos, "movedTrades": tr}
    finally:
        if owned:
            conn.close()


# ── Comparison aggregation ────────────────────────────────────────────────────


def comparison(
    user_id: str,
    conn: sqlite3.Connection | None = None,
    *,
    spec: FilterSpec | None = None,
) -> dict[str, Any]:
    """Per-account aggregate metrics for the Comparison view.

    Scope (Task A4): a passed ``spec`` scopes each account's trade-derived
    metrics (via ``closed_results`` in ``_account_metrics``) — the full non-date +
    date facets. Broker equity/return resolution is unchanged (account-row based,
    not trade-derived). Absent ``spec`` → behavior identical to before."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        from api.services.journal_two.broker.balance_resolver import resolve_equity
        accounts = list_accounts(user_id, conn=conn)
        out = []
        for a in accounts:
            metrics = _account_metrics(
                user_id, a["id"], a["startingBalance"], conn, spec=spec,
            )
            # Balance resolver chokepoint: broker-linked accounts report real
            # broker equity; manual accounts keep startingBalance + realized P&L
            # (identical to the prior currentBalance math → no regression).
            eq = resolve_equity(a, realized_pnl=metrics["totalPnl"])
            # Broker accounts report the cash-flow-adjusted TWR (deposit/
            # withdrawal-neutral); manual accounts keep the realized-P&L return.
            total_return = metrics["totalReturn"]
            if eq["source"] == "broker":
                try:
                    from api.services.journal_two.broker.performance_service import (
                        account_performance,
                    )
                    perf = account_performance(user_id, a["id"], "ALL", conn=conn)
                    if perf.get("timeWeighted") is not None:
                        total_return = perf["timeWeighted"]
                except Exception:
                    pass  # fall back to realized-P&L return on any hiccup
            out.append({
                "id": a["id"],
                "name": a["name"],
                "color": a["color"],
                "currentBalance": eq["equity"],
                "balanceSource": eq["source"],
                "brokerCash": eq["cash"],
                "brokerBuyingPower": eq["buyingPower"],
                "brokerMarketValue": eq["marketValue"],
                "balanceSyncedAt": eq["syncedAt"],
                "startingBalance": a["startingBalance"],
                "totalReturn": total_return,
                "totalPnl": metrics["totalPnl"],
                "tradeCount": metrics["tradeCount"],
                "shareTradeCount": metrics["shareTradeCount"],
                "winRate": metrics["winRate"],
                "profitFactor": metrics["profitFactor"],
                "maxDrawdown": metrics["maxDrawdown"],
                "maxDrawdownPct": metrics["maxDrawdownPct"],
                "avgWin": metrics["avgWin"],
                "avgLoss": metrics["avgLoss"],
                "expectancy": metrics["expectancy"],
            })
        return {"accounts": out}
    finally:
        if owned:
            conn.close()


def _account_metrics(
    user_id: str,
    account_id: str,
    starting_balance: float,
    conn: sqlite3.Connection,
    *,
    spec: FilterSpec | None = None,
) -> dict[str, Any]:
    # Shares and option trades alike, net of fees, as the calendar counts them (account_results). A trade left out
    # of the statistics (phantom short / user opt-out) is left out; the trade list still shows it.
    rows = closed_results(conn, user_id, account_id, spec=spec)

    if not rows:
        return {
            "currentBalance": starting_balance,
            "totalReturn": 0.0,
            "totalPnl": 0.0,
            "tradeCount": 0,
            "shareTradeCount": 0,
            "winRate": None,
            "profitFactor": None,
            "maxDrawdown": 0.0,
            "maxDrawdownPct": 0.0,
            "avgWin": None,
            "avgLoss": None,
            "expectancy": None,
        }

    pnls = [r["net"] for r in rows]
    wins = [p for p, r in zip(pnls, rows) if r["result"] == "Win"]
    losses = [p for p, r in zip(pnls, rows) if r["result"] == "Loss"]
    bes = [p for p, r in zip(pnls, rows) if r["result"] == "BE"]

    total_pnl = sum(pnls)
    current_balance = starting_balance + total_pnl
    total_return = total_pnl / starting_balance if starting_balance > 0 else 0.0

    win_loss_total = len(wins) + len(losses)
    win_rate = len(wins) / win_loss_total if win_loss_total > 0 else None

    avg_win = sum(wins) / len(wins) if wins else None
    avg_loss = sum(losses) / len(losses) if losses else None

    # The one profit factor (journal_two.measures._profit_factor): a win that its fees ate up adds nothing to what was won. Here it took
    # its loss off, and the same trades read 1.50 on Accounts and 2.00 on Insights (2026-12-30).
    sum_wins = sum(p for p in wins if p > 0)
    sum_losses = abs(sum(p for p in losses if p < 0))
    profit_factor = sum_wins / sum_losses if sum_losses > 1e-9 else None        # none lost: no end to it, said as None

    expectancy = total_pnl / len(pnls) if pnls else None

    # Drawdown: running peak vs current, walked DAY BY DAY on the ET trading day (the one drawdown
    # rule: two trades of one day are that day's net, never a dip between them).
    by_day: dict[str, float] = {}
    for r in rows:
        by_day[r["day"]] = by_day.get(r["day"], 0.0) + r["net"]
    peak = starting_balance
    max_dd = 0.0
    max_dd_pct = 0.0
    running = starting_balance
    for _day, p in sorted(by_day.items()):
        running += p
        if running > peak:
            peak = running
        dd = running - peak
        dd_pct = (dd / peak) if peak > 0 else 0.0
        if dd < max_dd:
            max_dd = dd
            max_dd_pct = dd_pct

    return {
        "currentBalance": current_balance,
        "totalReturn": total_return,
        "totalPnl": total_pnl,
        "tradeCount": len(pnls),
        "shareTradeCount": sum(not r["option"] for r in rows),     # what the first edge report is made of
        "winRate": win_rate,
        "profitFactor": profit_factor,
        "maxDrawdown": max_dd,
        "maxDrawdownPct": max_dd_pct,
        "avgWin": avg_win,
        "avgLoss": avg_loss,
        "expectancy": expectancy,
    }


# ── Goal progress (current-period P&L vs target) ────────────────────────────


def goal_progress(
    user_id: str,
    account_id: str,
    conn: sqlite3.Connection | None = None,
    *,
    spec: FilterSpec | None = None,
) -> dict[str, Any] | None:
    """Return current Daily/Weekly/Monthly/Yearly P&L totals + each
    goal's percentage. The trades are the calendar's own (account_results:
    shares and options, net of fees, on the ET day they were closed), so a goal
    agrees with the calendar beside it. A passed ``spec`` filters them.
    """
    from datetime import date as Date, timedelta
    from api.services.journal_two.calendar import ET

    owned = conn is None
    conn = conn or get_connection()
    try:
        acc = get_account(user_id, account_id, conn=conn)
        if not acc:
            return None

        now_et = datetime.now(ET)
        today_et = now_et.date()
        # Week starts Monday
        monday = today_et - timedelta(days=today_et.weekday())
        month_start = today_et.replace(day=1)
        year_start = today_et.replace(month=1, day=1)

        # In the first days of January this week began last year.
        rows = closed_results(conn, user_id, account_id, spec=spec,
                              since=min(year_start, monday).isoformat())

        daily_pnl = 0.0
        weekly_pnl = 0.0
        monthly_pnl = 0.0
        yearly_pnl = 0.0
        for r in rows:
            d = Date.fromisoformat(r["day"])
            pnl = r["net"]
            if d >= year_start:
                yearly_pnl += pnl
            if d >= month_start:
                monthly_pnl += pnl
            if d >= monday:
                weekly_pnl += pnl
            if d == today_et:
                daily_pnl += pnl

        goals = acc.get("goals") or {}

        def pct(pnl, target):
            if not target or target <= 0:
                return None
            return round(pnl / target, 4)

        return {
            "accountId": account_id,
            "periods": {
                "daily":   {"pnl": round(daily_pnl, 2),   "target": goals.get("daily"),   "progress": pct(daily_pnl, goals.get("daily"))},
                "weekly":  {"pnl": round(weekly_pnl, 2),  "target": goals.get("weekly"),  "progress": pct(weekly_pnl, goals.get("weekly"))},
                "monthly": {"pnl": round(monthly_pnl, 2), "target": goals.get("monthly"), "progress": pct(monthly_pnl, goals.get("monthly"))},
                "yearly":  {"pnl": round(yearly_pnl, 2),  "target": goals.get("yearly"),  "progress": pct(yearly_pnl, goals.get("yearly"))},
            },
        }
    finally:
        if owned:
            conn.close()


# ── Per-account settings ─────────────────────────────────────────────────────


def get_account_settings(
    user_id: str,
    account_id: str | None = None,
    conn: sqlite3.Connection | None = None,
) -> dict[str, Any] | None:
    """Return the settings block for one account. If account_id is None,
    returns the user's Default account (auto-creates via migration)."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        if account_id:
            acc = get_account(user_id, account_id, conn=conn)
            if not acc:
                return None
        else:
            acc = get_or_migrate_default_account(user_id, conn=conn)
        return _account_to_settings(acc, conn=conn)
    finally:
        if owned:
            conn.close()


def words_of_all_accounts(user_id: str, conn: sqlite3.Connection | None = None) -> dict[str, list[str]]:
    """The setups and tags of all the member's accounts, each once, the oldest account's first: what a page offers while "All accounts" is
    chosen. {} without an account. ⛔ Not the setups' rules: a tick is stored by its rule's id, and every account has its own."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        every = [_account_to_settings(a, conn=conn) for a in list_accounts(user_id, conn=conn)]
    finally:
        if owned:
            conn.close()
    if not every:
        return {}
    return {k: list(dict.fromkeys(w for s in every for w in (s.get(k) or []))) for k in ("setups", "mistakeTags", "emotionTags")}


def upsert_account_settings(
    user_id: str,
    account_id: str,
    payload: dict[str, Any],
    conn: sqlite3.Connection | None = None,
) -> dict[str, Any]:
    """Update one account's settings. Reuses validators from the legacy
    settings service so the existing canonical shape rules apply."""
    from api.services.journal_two import settings as legacy_settings

    # Reuse legacy validators (per-stop, per-breakeven, per-setups)
    full_validated = legacy_settings.validate_settings_payload(payload)

    owned = conn is None
    conn = conn or get_connection()
    try:
        row = conn.execute(
            "SELECT id FROM j2_accounts WHERE id = ? AND user_id = ?",
            (account_id, user_id),
        ).fetchone()
        if row is None:
            raise AccountValidationError("Account not found")

        now = _now_iso()
        conn.execute(
            """
            UPDATE j2_accounts
               SET account_size_set = CASE WHEN ? THEN 1 WHEN account_size = ? THEN account_size_set
                                           ELSE 1 END,
                   account_size = ?, default_stop = ?, position_closing = ?,
                   breakeven_range = ?, setups = ?, setup_rules = ?,
                   share_journal_data = ?,
                   trading_mode = ?,
                   default_size_pct = ?,
                   default_r_multiple_target = ?,
                   max_risk_per_trade_pct = ?,
                   daily_loss_limit_pct = ?,
                   cooling_off_minutes_after_loss = ?,
                   no_trade_windows_et = ?,
                   a_plus_setups = ?,
                   a_plus_risk_multiplier = ?,
                   regime_size_multipliers = ?,
                   mistake_tags = ?,
                   emotion_tags = ?,
                   loss_streak_threshold = ?,
                   win_streak_threshold = ?,
                   stale_hold_days_threshold = ?,
                   compass_enabled = ?,
                   updated_at = ?
             WHERE id = ? AND user_id = ?
            """,
            (
                # A save marks the size set only when it CHANGES it: the settings modal PUTs the whole
                # block on every save, so an untouched placeholder must not read as the member's choice.
                # SQLite evaluates every SET expression against the row as it was, so the CASE reads
                # the OLD size.
                # The member saved the size field (the modal's accountSizeTouched): set, whatever
                # the value -- this is how typing exactly the placeholder counts.
                1 if size_touched(payload) else 0,
                float(full_validated["accountSize"]),
                float(full_validated["accountSize"]),
                json.dumps(full_validated["defaultStop"]),
                full_validated["positionClosing"],
                json.dumps(full_validated["breakevenRange"]),
                json.dumps(full_validated["setups"]),
                json.dumps(full_validated.get("setupRules", {})),
                1 if full_validated.get("shareJournalData") else 0,
                full_validated.get("tradingMode", "both"),
                full_validated.get("defaultSizePct"),
                full_validated.get("defaultRMultipleTarget"),
                full_validated.get("maxRiskPerTradePct"),
                full_validated.get("dailyLossLimitPct"),
                full_validated.get("coolingOffMinutesAfterLoss"),
                json.dumps(full_validated.get("noTradeWindowsET", [])),
                json.dumps(full_validated.get("aPlusSetups", [])),
                full_validated.get("aPlusRiskMultiplier"),
                json.dumps(full_validated.get("regimeSizeMultipliers", {})),
                json.dumps(full_validated.get("mistakeTags", [])),
                json.dumps(full_validated.get("emotionTags", [])),
                full_validated.get("lossStreakThreshold"),
                full_validated.get("winStreakThreshold"),
                full_validated.get("staleHoldDaysThreshold"),
                1 if full_validated.get("compassEnabled", True) else 0,
                now, account_id, user_id,
            ),
        )
        if full_validated.get("shareJournalData"):
            _begin_sharing(conn, user_id, account_id, now)
        conn.commit()
        acc = get_account(user_id, account_id, conn=conn)
        return _account_to_settings(acc, conn=conn)
    finally:
        if owned:
            conn.close()


# ── Row → dict ───────────────────────────────────────────────────────────────


def _row_to_account(row: sqlite3.Row) -> dict[str, Any]:
    keys = row.keys() if hasattr(row, "keys") else []
    goals_raw = row["goals"] if "goals" in keys else None
    try:
        goals = json.loads(goals_raw) if goals_raw else {}
    except (TypeError, json.JSONDecodeError):
        goals = {}
    # What a share of this account is worked out from (account_size_basis adds these up for All Accounts), and whether
    # it is the default because the member set none.
    size, size_is_default = _enforcement_size(row)
    return {
        "id": row["id"],
        "userId": row["user_id"],
        "accountSize": size,
        "accountSizeIsDefault": size_is_default,
        "name": row["name"],
        "color": row["color"],
        "broker": row["broker"],
        "startingBalance": float(row["starting_balance"]),
        "goals": goals,
        "compassEnabled": (
            bool(row["compass_enabled"]) if "compass_enabled" in keys else True
        ),
        # What its lists show: "both", "shares" or "options" (with All Accounts chosen each row goes by its own account).
        "tradingMode": (row["trading_mode"] if "trading_mode" in keys else None) or "both",
        # Broker-sync balance fields (null on manual accounts; populated by the
        # broker balances sync). Consumed by balance_resolver.
        "balanceSource": row["balance_source"] if "balance_source" in keys else "manual",
        "brokerTotalEquity": row["broker_total_equity"] if "broker_total_equity" in keys else None,
        "brokerCash": row["broker_cash"] if "broker_cash" in keys else None,
        "brokerBuyingPower": row["broker_buying_power"] if "broker_buying_power" in keys else None,
        "brokerMarketValue": row["broker_market_value"] if "broker_market_value" in keys else None,
        "brokerBalanceSyncedAt": row["broker_balance_synced_at"] if "broker_balance_synced_at" in keys else None,
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


# ── Goals (Phase 4) ──────────────────────────────────────────────────────────


_GOAL_KEYS = {"daily", "weekly", "monthly", "yearly"}


def update_goals(
    user_id: str,
    account_id: str,
    goals: dict[str, Any],
    conn: sqlite3.Connection | None = None,
) -> dict[str, Any] | None:
    """Set this account's Daily/Weekly/Monthly/Yearly target $ values.
    Unrecognized keys are dropped; non-numeric values raise."""
    if not isinstance(goals, dict):
        raise AccountValidationError("goals must be an object")
    cleaned: dict[str, float] = {}
    for k, v in goals.items():
        if k not in _GOAL_KEYS:
            continue
        if v is None or v == "":
            continue
        if not isinstance(v, (int, float)):
            raise AccountValidationError(f"goals.{k} must be a number")
        if v < 0:
            raise AccountValidationError(f"goals.{k} must be >= 0")
        cleaned[k] = float(v)

    owned = conn is None
    conn = conn or get_connection()
    try:
        row = conn.execute(
            "SELECT id FROM j2_accounts WHERE id = ? AND user_id = ?",
            (account_id, user_id),
        ).fetchone()
        if row is None:
            return None
        conn.execute(
            "UPDATE j2_accounts SET goals = ?, updated_at = ? "
            "WHERE id = ? AND user_id = ?",
            (json.dumps(cleaned), _now_iso(), account_id, user_id),
        )
        conn.commit()
        return get_account(user_id, account_id, conn=conn)
    finally:
        if owned:
            conn.close()


def _sharing_began(conn: sqlite3.Connection, user_id: str) -> bool:
    """Has this member ever turned community sharing on where it is read (community.shared_only)? Until then every
    account's switch reads as off, which is the truth: one that stands on from before 2026-12-28 has shared nothing
    so far, and must not begin to by itself."""
    return conn.execute(
        "SELECT 1 FROM j2_settings WHERE user_id = ? AND json_extract(data, '$.shareJournalData') = 1",
        (user_id,),
    ).fetchone() is not None


def _begin_sharing(conn: sqlite3.Connection, user_id: str, account_id: str, now: str) -> None:
    """The member turned this account's switch on. From the first time on each account's own switch decides; the
    others, which have been read as off until now, go off in the table too."""
    if _sharing_began(conn, user_id):
        return
    from api.services.journal_two.settings import default_settings_data
    conn.execute("UPDATE j2_accounts SET share_journal_data = 0 WHERE user_id = ? AND id <> ?", (user_id, account_id))
    conn.execute(
        "INSERT OR IGNORE INTO j2_settings (id, user_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        (str(uuid.uuid4()), user_id, json.dumps(default_settings_data()), now, now),
    )
    conn.execute(
        "UPDATE j2_settings SET data = json_set(data, '$.shareJournalData', json('true')), updated_at = ?"
        " WHERE user_id = ?", (now, user_id),
    )


def _account_to_settings(acc: dict[str, Any], *, conn: sqlite3.Connection | None = None) -> dict[str, Any]:
    """Translate a j2_accounts row to the canonical settings shape that
    PortfolioSettingsModal + downstream services expect.

    Accepts an optional `conn` to reuse the caller's transaction context.
    When called without `conn`, opens its own connection."""
    if acc is None:
        return None
    # Re-fetch the full row to get the settings columns (acc was built from
    # _row_to_account which strips them — separation of concerns).
    owned = conn is None
    conn = conn or get_connection()
    try:
        row = conn.execute(
            "SELECT * FROM j2_accounts WHERE id = ?", (acc["id"],)
        ).fetchone()
        if row is None:
            return None
        keys = row.keys() if hasattr(row, "keys") else []
        return {
            "id": row["id"],
            "userId": row["user_id"],
            "accountId": row["id"],
            "accountName": row["name"],
            "accountSize": float(row["account_size"]),
            # The member-set marker (raw); readers ask own_account_size / account_size_of, never this.
            ACCOUNT_SIZE_SET_KEY: bool(row["account_size_set"]) if "account_size_set" in keys else False,
            # The predicate's answer, so a client never re-derives "unset" from the value: True =
            # the size above is not the member's, and readers use defaultAccountSize, labelled.
            "accountSizeIsDefault": own_account_size(row) is None,
            "defaultAccountSize": _unset_account_size(),
            "defaultStop": json.loads(row["default_stop"]),
            "positionClosing": row["position_closing"],
            "breakevenRange": json.loads(row["breakeven_range"]),
            "setups": json.loads(row["setups"]),
            "setupRules": json.loads(row["setup_rules"]) if "setup_rules" in keys else {},
            "shareJournalData": bool(row["share_journal_data"]) and _sharing_began(conn, row["user_id"]),
            "tradingMode": row["trading_mode"] if "trading_mode" in keys else "both",
            "defaultSizePct": row["default_size_pct"] if "default_size_pct" in keys else None,
            "defaultRMultipleTarget": row["default_r_multiple_target"] if "default_r_multiple_target" in keys else None,
            "maxRiskPerTradePct": row["max_risk_per_trade_pct"] if "max_risk_per_trade_pct" in keys else None,
            "dailyLossLimitPct": row["daily_loss_limit_pct"] if "daily_loss_limit_pct" in keys else None,
            "coolingOffMinutesAfterLoss": row["cooling_off_minutes_after_loss"] if "cooling_off_minutes_after_loss" in keys else None,
            "noTradeWindowsET": json.loads(row["no_trade_windows_et"]) if "no_trade_windows_et" in keys else [],
            "aPlusSetups": json.loads(row["a_plus_setups"]) if "a_plus_setups" in keys else [],
            "aPlusRiskMultiplier": row["a_plus_risk_multiplier"] if "a_plus_risk_multiplier" in keys else None,
            "regimeSizeMultipliers": json.loads(row["regime_size_multipliers"]) if "regime_size_multipliers" in keys else {},
            "mistakeTags": json.loads(row["mistake_tags"]) if "mistake_tags" in keys else [],
            "emotionTags": json.loads(row["emotion_tags"]) if "emotion_tags" in keys else [],
            "lossStreakThreshold": row["loss_streak_threshold"] if "loss_streak_threshold" in keys else None,
            "winStreakThreshold": row["win_streak_threshold"] if "win_streak_threshold" in keys else None,
            "staleHoldDaysThreshold": row["stale_hold_days_threshold"] if "stale_hold_days_threshold" in keys else None,
            "traderProfile": row["trader_profile"] if "trader_profile" in keys else "",
            "compassEnabled": bool(row["compass_enabled"]) if "compass_enabled" in keys else True,
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
        }
    finally:
        if owned:
            conn.close()
