"""
Intervention rule engine — detects tilt patterns at decision points.

4 rules with cooldowns:
- rapid_fire_trading: 3+ trades closed in last 60 min (1 hr cooldown)
- daily_loss_approach: net daily P&L past 75% of dailyLossLimitPct (4 hr cooldown)
- loss_streak: 3+ consecutive losses today (2 hr cooldown)
- cooling_off_active: within coolingOffMinutesAfterLoss of last loss (auto-clears)

evaluate_interventions returns active (non-dismissed, within-cooldown)
interventions. Persists new firings to j2_interventions; reuses existing
firings within cooldown rather than duplicating.
"""
from __future__ import annotations
import json
import os
import sqlite3
import uuid
from datetime import datetime, timezone, timedelta
from typing import Any

from api.services.auth_db import get_connection
from api.services.journal_two import accounts as accounts_service
from api.services.journal_two import coach_words
from api.services.journal_two.account_results import closed_results, newest_loss_at
from api.services.journal_two.calendar import et_today
from api.services.journal_two.coach_scope import is_unified, resolve_account_scope
from api.services.journal_two.timeutil import ET


COOLDOWNS_MIN = {
    "rapid_fire_trading": 60,
    "daily_loss_approach": 240,
    "loss_streak": 120,
    "cooling_off_active": 0,  # auto-clears via dynamic check
    # Portfolio-level (unified '_all_' scope) — higher thresholds since they
    # aggregate every account.
    "portfolio_rapid_fire": 60,
    "portfolio_daily_loss": 240,
    "portfolio_loss_streak": 120,
}


def _get_conn(conn=None):
    if conn is not None:
        return conn, False
    import sqlite3 as _sq
    path = os.environ.get("AUTH_DB_PATH") or "/data/auth.db"
    c = _sq.connect(path)
    c.row_factory = _sq.Row
    return c, True


def _active_firing(conn, *, user_id: str, account_id: str, rule: str) -> dict | None:
    """Return the most recent non-dismissed firing of `rule` whose cooldown hasn't expired."""
    now_iso = datetime.now(timezone.utc).isoformat()
    row = conn.execute(
        """SELECT id, severity, message, factors, fired_at, cooldown_until
           FROM j2_interventions
           WHERE user_id = ? AND account_id = ? AND rule = ?
             AND dismissed_at IS NULL
             AND cooldown_until > ?
           ORDER BY fired_at DESC LIMIT 1""",
        (user_id, account_id, rule, now_iso),
    ).fetchone()
    if row is None:
        return None
    try:
        factors = json.loads(row["factors"] or "[]")
    except (TypeError, json.JSONDecodeError):
        factors = []
    return {
        "id": row["id"], "rule": rule,
        "severity": row["severity"], "message": row["message"],
        "factors": factors, "fired_at": row["fired_at"],
        "cooldown_until": row["cooldown_until"],
    }


def _record_firing(
    conn, *, user_id: str, account_id: str, rule: str,
    severity: str, message: str, factors: list,
) -> dict:
    iid = str(uuid.uuid4())
    now = datetime.now(timezone.utc)
    cooldown_min = COOLDOWNS_MIN.get(rule, 60)
    cooldown_until = (now + timedelta(minutes=cooldown_min)).isoformat()
    fired_at = now.isoformat()
    conn.execute(
        """INSERT INTO j2_interventions
           (id, user_id, account_id, rule, severity, message, factors,
            fired_at, cooldown_until, dismissed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)""",
        (iid, user_id, account_id, rule, severity, message,
         json.dumps(factors), fired_at, cooldown_until),
    )
    conn.commit()
    return {
        "id": iid, "rule": rule, "severity": severity, "message": message,
        "factors": factors, "fired_at": fired_at, "cooldown_until": cooldown_until,
    }


def _check_rapid_fire(conn, *, user_id, account_id) -> dict | None:
    """3+ closed trades in last 60 min."""
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=60)).isoformat()
    n = conn.execute(
        """SELECT COUNT(*) AS n FROM j2_trades
           WHERE user_id = ? AND account_id = ? AND exit_date >= ?""",
        (user_id, account_id, cutoff),
    ).fetchone()["n"]
    if n >= 3:
        return {
            "severity": "warning",
            "message": f"You've closed {n} trades in the last hour. Compass thinks you're hunting — slow down.",
            "factors": [f"{n} closed trades in last 60 minutes"],
        }
    return None


# ⛔ Bucketing a trade into "today" is a TWO-sided question, and both sides
# have to speak the same calendar. Until 2026-09-02 both sides here spoke
# UTC: `substr(exit_date,1,10)` on the row, `datetime.now(timezone.utc)` on
# the comparison. UTC midnight is 8pm ET, so a member trading the evening
# session rolled onto a new "day" mid-session and the consecutive-loss
# counter reset under them -- the step-away warning going quiet exactly when
# tilt is likeliest. Every other module in journal_two (accounts, analytics,
# calendar) already buckets on the ET trading-session day; this was the
# holdout.
#
# Since 2026-12-29 the day and the money are `account_results.closed_results`, the rule of the daily loss limit's lock:
# shares and options, after fees. Before, a member who trades options was never warned here, and a trade's fees were not
# in "You're down $540 today".
def _closed_today(conn, user_id: str, account_ids: list[str]) -> list[dict]:
    """What was closed today in these accounts, the newest first."""
    today = et_today()
    rows = [r for a in account_ids for r in closed_results(conn, user_id, a, since=today, money=True) if r["day"] == today]
    return sorted(rows, key=lambda r: r["closed_at"] or "", reverse=True)


def _losses_in_a_row(rows: list[dict]) -> int:
    """How many of today's newest trades lost. One closed with its date only has no place in the row."""
    n = 0
    for r in rows:
        if not r["timed"]:
            continue
        if r["result"] != "Loss":
            break
        n += 1
    return n


def _check_daily_loss_approach(conn, *, user_id, account_id) -> dict | None:
    """Net daily P&L past 75% of dailyLossLimitPct."""
    settings = accounts_service.get_account_settings(user_id, account_id, conn=conn) or {}
    account_size, size_is_default = accounts_service.account_size_of(settings)
    limit_pct = settings.get("dailyLossLimitPct")
    if limit_pct is None or account_size <= 0:
        return None
    threshold_dollar = -0.75 * float(limit_pct) * account_size / 100.0
    net = sum(r["net"] for r in _closed_today(conn, user_id, [account_id]))
    if net <= threshold_dollar:
        return {
            "severity": "danger",
            "message": f"You're down ${abs(net):,.0f} today — past 75% of your {coach_words.number(limit_pct)}% daily loss limit. Compass strongly recommends stepping away.",
            "factors": [
                f"down ${abs(net):,.0f} today",
                f"75% of the limit is ${abs(threshold_dollar):,.0f}",
            ] + _default_size_factor(size_is_default),
        }
    return None


def _default_size_factor(is_default: bool) -> list[str]:
    """The shared default-size sentence as a factor, when the threshold rests on it."""
    if not is_default:
        return []
    from api.services.voice_position_sizing import default_size_sentence
    return [default_size_sentence()]


def _check_loss_streak(conn, *, user_id, account_id) -> dict | None:
    """3+ consecutive losses today (no winner since the streak started)."""
    streak = _losses_in_a_row(_closed_today(conn, user_id, [account_id]))
    if streak >= 3:
        return {
            "severity": "danger",
            "message": f"{streak} consecutive losses today. Compass strongly suggests stepping away before the next trade.",
            "factors": [f"{streak} consecutive losses today"],
        }
    return None


def _check_cooling_off_active(conn, *, user_id, account_id) -> dict | None:
    """Within coolingOffMinutesAfterLoss of last closed loss."""
    settings = accounts_service.get_account_settings(user_id, account_id, conn=conn) or {}
    cooling_min = settings.get("coolingOffMinutesAfterLoss")
    if cooling_min is None or int(cooling_min) <= 0:
        return None
    # The lock's own rule for the newest loss (discipline), an option trade's too.
    at = newest_loss_at(conn, user_id, account_id)
    try:
        lost = datetime.fromisoformat(str(at).replace("Z", "+00:00"))
    except ValueError:
        return None
    lost = lost if lost.tzinfo else lost.replace(tzinfo=timezone.utc)
    if lost < datetime.now(timezone.utc) - timedelta(minutes=int(cooling_min)):
        return None
    # Cooling-off ALWAYS fires while a recent loss is within window (no cooldown).
    # We deliberately bypass _active_firing for this rule.
    return {
        "severity": "warning",
        "message": f"Cooling-off active — you took a loss in the last {cooling_min} minutes. Pause before the next entry.",
        "factors": [f"last loss at {lost.astimezone(ET):%H:%M} New York time"],
    }


RULE_CHECKS = {
    "rapid_fire_trading": _check_rapid_fire,
    "daily_loss_approach": _check_daily_loss_approach,
    "loss_streak": _check_loss_streak,
    "cooling_off_active": _check_cooling_off_active,
}


# ── Portfolio-level rules (unified '_all_' scope) ────────────────────────────
#
# Same tilt patterns, but aggregated across every compass_enabled account.
# Thresholds are raised vs. the single-account rules because a multi-account
# trader naturally has more total activity. account_id is always '_all_' here,
# so firings persist + cooldown under the unified bucket.


def _check_portfolio_rapid_fire(conn, *, user_id, account_id) -> dict | None:
    """6+ closed trades across ALL accounts in the last 60 min."""
    ids = resolve_account_scope(conn, user_id, account_id)
    if not ids:
        return None
    ph = ",".join("?" * len(ids))
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=60)).isoformat()
    n = conn.execute(
        f"""SELECT COUNT(*) AS n FROM j2_trades
            WHERE user_id = ? AND account_id IN ({ph}) AND exit_date >= ?""",
        [user_id, *ids, cutoff],
    ).fetchone()["n"]
    if n >= 6:
        return {
            "severity": "warning",
            "message": f"You've closed {n} trades across your accounts in the last hour. Compass thinks you're hunting — slow down everywhere.",
            "factors": [f"{n} closed trades across all accounts in last 60 minutes"],
        }
    return None


def _check_portfolio_daily_loss(conn, *, user_id, account_id) -> dict | None:
    """Aggregate today's realized P&L across all accounts past 75% of the
    SUM of each account's own dailyLossLimit threshold. Only accounts that
    actually set a dailyLossLimitPct contribute to the threshold."""
    ids = resolve_account_scope(conn, user_id, account_id)
    if not ids:
        return None
    total_threshold = 0.0
    have_any_limit = False
    any_default = False
    for aid in ids:
        s = accounts_service.get_account_settings(user_id, aid, conn=conn) or {}
        acct_size, acct_default = accounts_service.account_size_of(s)
        lim = s.get("dailyLossLimitPct")
        if lim is not None and acct_size > 0:
            have_any_limit = True
            any_default = any_default or acct_default
            total_threshold += -0.75 * float(lim) * acct_size / 100.0
    if not have_any_limit:
        return None
    net = sum(r["net"] for r in _closed_today(conn, user_id, ids))
    if net <= total_threshold:
        return {
            "severity": "danger",
            "message": f"You're down ${abs(net):,.0f} across your accounts today — past 75% of your combined daily loss limits. Compass strongly recommends stepping away.",
            "factors": [
                f"down ${abs(net):,.0f} today, all accounts together",
                f"75% of their limits is ${abs(total_threshold):,.0f}",
            ] + _default_size_factor(any_default),
        }
    return None


def _check_portfolio_loss_streak(conn, *, user_id, account_id) -> dict | None:
    """4+ consecutive losses today across ALL accounts (global exit_date order,
    no winner since the streak started anywhere)."""
    ids = resolve_account_scope(conn, user_id, account_id)
    if not ids:
        return None
    streak = _losses_in_a_row(_closed_today(conn, user_id, ids))
    if streak >= 4:
        return {
            "severity": "danger",
            "message": f"{streak} consecutive losses across your accounts today. Compass strongly suggests stepping away before the next trade — anywhere.",
            "factors": [f"{streak} consecutive losses across all accounts today"],
        }
    return None


UNIFIED_RULE_CHECKS = {
    "portfolio_rapid_fire": _check_portfolio_rapid_fire,
    "portfolio_daily_loss": _check_portfolio_daily_loss,
    "portfolio_loss_streak": _check_portfolio_loss_streak,
}


def evaluate_interventions(
    *, user_id: str, account_id: str, conn=None,
) -> list[dict]:
    """Run all rule checks. Return active firings (existing within-cooldown
    or newly fired). Cooling-off bypasses cooldown semantics and fires
    every time the underlying condition is true."""
    _conn, _close = _get_conn(conn)
    try:
        active: list[dict] = []
        rule_checks = UNIFIED_RULE_CHECKS if is_unified(account_id) else RULE_CHECKS
        for rule, check_fn in rule_checks.items():
            # Cooling-off is special — always re-evaluate fresh, no cooldown
            if rule == "cooling_off_active":
                detected = check_fn(_conn, user_id=user_id, account_id=account_id)
                if detected:
                    # Find existing un-dismissed firing or insert new
                    existing = _conn.execute(
                        """SELECT id, severity, message, factors, fired_at, cooldown_until
                           FROM j2_interventions
                           WHERE user_id = ? AND account_id = ? AND rule = ?
                             AND dismissed_at IS NULL
                           ORDER BY fired_at DESC LIMIT 1""",
                        (user_id, account_id, rule),
                    ).fetchone()
                    if existing:
                        try:
                            factors = json.loads(existing["factors"] or "[]")
                        except (TypeError, json.JSONDecodeError):
                            factors = []
                        active.append({
                            "id": existing["id"], "rule": rule,
                            "severity": existing["severity"],
                            "message": existing["message"],
                            "factors": factors,
                            "fired_at": existing["fired_at"],
                            "cooldown_until": existing["cooldown_until"],
                        })
                    else:
                        rec = _record_firing(
                            _conn, user_id=user_id, account_id=account_id, rule=rule,
                            **detected,
                        )
                        active.append(rec)
                continue

            # Standard rules — respect cooldown
            existing = _active_firing(_conn, user_id=user_id, account_id=account_id, rule=rule)
            if existing:
                active.append(existing)
                continue

            detected = check_fn(_conn, user_id=user_id, account_id=account_id)
            if detected:
                rec = _record_firing(
                    _conn, user_id=user_id, account_id=account_id, rule=rule,
                    **detected,
                )
                active.append(rec)
        return active
    finally:
        if _close:
            _conn.close()


def dismiss_intervention(*, intervention_id: str, user_id: str, conn=None) -> int:
    _conn, _close = _get_conn(conn)
    try:
        now_iso = datetime.now(timezone.utc).isoformat()
        cur = _conn.execute(
            "UPDATE j2_interventions SET dismissed_at = ? WHERE id = ? AND user_id = ?",
            (now_iso, intervention_id, user_id),
        )
        _conn.commit()
        return cur.rowcount
    finally:
        if _close:
            _conn.close()


def list_active(*, user_id: str, account_id: str, conn=None) -> list[dict]:
    """Read-only: list currently active interventions WITHOUT evaluating new rules."""
    _conn, _close = _get_conn(conn)
    try:
        now_iso = datetime.now(timezone.utc).isoformat()
        rows = _conn.execute(
            """SELECT id, rule, severity, message, factors, fired_at, cooldown_until
               FROM j2_interventions
               WHERE user_id = ? AND account_id = ?
                 AND dismissed_at IS NULL
                 AND cooldown_until > ?
               ORDER BY fired_at DESC""",
            (user_id, account_id, now_iso),
        ).fetchall()
        out = []
        for r in rows:
            try:
                factors = json.loads(r["factors"] or "[]")
            except (TypeError, json.JSONDecodeError):
                factors = []
            out.append({
                "id": r["id"], "rule": r["rule"],
                "severity": r["severity"], "message": r["message"],
                "factors": factors, "fired_at": r["fired_at"],
                "cooldown_until": r["cooldown_until"],
            })
        return out
    finally:
        if _close:
            _conn.close()
