"""
Compass Overview — aggregates state from across all coaching surfaces
for a single horizontal command-center card.
"""
from __future__ import annotations
import json
import os
from datetime import datetime, timezone, timedelta, time
from typing import Any

from api.services.auth_db import get_connection
from api.services.journal_two import accounts as accounts_service
from api.services.journal_two import coach_data_assembler
from api.services.journal_two.account_results import closed_results


def _get_conn(conn=None):
    if conn is not None:
        return conn, False
    import sqlite3 as _sq
    path = os.environ.get("AUTH_DB_PATH") or "/data/auth.db"
    c = _sq.connect(path)
    c.row_factory = _sq.Row
    return c, True


def _eod_recap_eta() -> str | None:
    """Next EOD recap scheduled time (4:30 PM ET Mon-Fri). Returns ISO or None on weekends."""
    try:
        from zoneinfo import ZoneInfo
        et = ZoneInfo("America/New_York")
        now_et = datetime.now(et)
        weekday = now_et.weekday()  # 0=Mon..6=Sun
        if weekday >= 5:  # Sat/Sun — next Monday
            days_until_mon = 7 - weekday
            target = (now_et + timedelta(days=days_until_mon)).replace(
                hour=16, minute=30, second=0, microsecond=0,
            )
        else:
            target = now_et.replace(hour=16, minute=30, second=0, microsecond=0)
            if target <= now_et:
                # Past 4:30 PM ET today — next is tomorrow if weekday, else Monday
                next_day = now_et + timedelta(days=1)
                while next_day.weekday() >= 5:
                    next_day += timedelta(days=1)
                target = next_day.replace(hour=16, minute=30, second=0, microsecond=0)
        return target.astimezone(timezone.utc).isoformat()
    except Exception:
        return None



def profile_plain(profile: str) -> str:
    """The stored profile (a markdown document) as one readable run of text for a short excerpt.

    The document's own title, its "Last updated" line and its rules (`---`) are chrome, not content; a section
    heading becomes a bold lead-in ("**Trading style.** No trades on record."), never a bare word run into the
    next sentence.
    """
    import re as _re
    out: list[str] = []
    for i, raw in enumerate((profile or "").splitlines()):
        line = raw.strip()
        if not line or _re.fullmatch(r"[-*_\s]{3,}", line):
            continue
        m = _re.match(r"^(#{1,6})\s*(.*)$", line)
        if m:
            if len(m.group(1)) == 1:
                continue  # the document's title
            out.append(f"**{m.group(2).strip().rstrip(':.')}.**")
            continue
        if _re.match(r"^[_*]*last updated", line, _re.I):
            continue
        out.append(line)
    return " ".join(out)

def _totals(rows: list[dict]) -> dict:
    """How many finished trades, how many won and lost, what they made and their average R."""
    rs = [r["r"] for r in rows if r["r"] is not None]
    return {
        "trade_count": len(rows),
        "wins": sum(r["result"] == "Win" for r in rows),
        "losses": sum(r["result"] == "Loss" for r in rows),
        "net_pnl_dollar": round(sum(r["net"] for r in rows), 2),
        "avg_r": sum(rs) / len(rs) if rs else None,
    }


def get_overview(*, user_id: str, account_id: str, conn=None) -> dict:
    """Aggregate everything Compass knows about the trader's CURRENT state."""
    _conn, _close = _get_conn(conn)
    try:
        # Trader profile excerpt
        acc_row = _conn.execute(
            "SELECT trader_profile, onboarded FROM j2_accounts WHERE id = ? AND user_id = ?",
            (account_id, user_id),
        ).fetchone()
        profile = (acc_row["trader_profile"] if acc_row else "") or ""
        flat = profile_plain(profile)
        profile_excerpt = flat[:250] + ("…" if len(flat) > 250 else "")
        onboarded = bool(acc_row and int(acc_row["onboarded"] or 0))

        # This week's focus (from latest weekly_review's metadata)
        this_weeks_focus = None
        wr_row = _conn.execute(
            """SELECT metadata FROM j2_coach_outputs
               WHERE user_id = ? AND account_id = ? AND output_type='weekly_review' AND forgotten=0
               ORDER BY created_at DESC LIMIT 1""",
            (user_id, account_id),
        ).fetchone()
        if wr_row:
            try:
                meta = json.loads(wr_row["metadata"] or "{}")
                this_weeks_focus = meta.get("this_weeks_focus")
            except (TypeError, json.JSONDecodeError):
                pass

        # Week so far (Mon → now, ET) and today, as the calendar counts them: shares and options, net of fees
        from zoneinfo import ZoneInfo
        et = ZoneInfo("America/New_York")
        now_et = datetime.now(et)
        wtd_start_et = now_et - timedelta(days=now_et.weekday())
        today_iso = now_et.date().isoformat()
        monday_iso = wtd_start_et.date().isoformat()
        scope = coach_data_assembler.resolve_account_scope(_conn, user_id, account_id)
        week = [r for a in scope for r in closed_results(_conn, user_id, a, since=monday_iso) if r["day"] <= today_iso]
        # a trade without a stop has its stop-free R, as everywhere Compass reads one
        true_r = coach_data_assembler._true_r_by_ref(_conn, user_id, [r["ref"] for r in week if r["r"] is None and r["ref"]])
        week = [{**r, "r": r["r"] if r["r"] is not None else true_r.get(r["ref"])} for r in week]
        wtd_agg = _totals(week)
        today_agg = _totals([r for r in week if r["day"] == today_iso])
        today_start = now_et.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)
        eod_row = _conn.execute(
            """SELECT id FROM j2_coach_outputs
               WHERE user_id = ? AND account_id = ? AND output_type='eod_recap' AND forgotten=0
                 AND json_extract(metadata, '$.day') = ?
               ORDER BY created_at DESC LIMIT 1""",
            (user_id, account_id, today_iso),
        ).fetchone()
        has_eod_recap_today = bool(eod_row)

        # Regime
        regime_label = None
        try:
            from api.services.journal_two import regime as regime_service
            info = regime_service.get_current_regime() or {}
            regime_label = info.get("regime")
        except Exception:
            pass

        # Active interventions — the FULL list (CoachStrip renders one row per
        # intervention + dismisses by id) plus the derived count. Read-only:
        # list_active does NO rule evaluation, so surfacing it on Today via the
        # overview poll keeps Today side-effect-free. Folded here so Today drops
        # its separate 60s interventions poller (P0 poller collapse).
        active_interventions: list[dict] = []
        try:
            from api.services.journal_two import interventions as iv
            active_interventions = iv.list_active(
                user_id=user_id, account_id=account_id, conn=_conn,
            )
        except Exception:
            active_interventions = []
        active_interventions_count = len(active_interventions)

        # Recent 3 trade reviews. One is filed under its trade's own account, never under all of them together: with "All accounts" chosen
        # none was ever shown (until 2026-12-30).
        recent_reviews_rows = _conn.execute(
            f"""SELECT tr.id, tr.body, tr.summary, tr.created_at, tr.trade_id,
                      COALESCE(t.symbol, o.underlying) AS symbol, COALESCE(t.r_multiple, o.r_multiple) AS r_multiple,
                      COALESCE(t.result, o.result) AS result, t.id IS NULL AS is_option
               FROM j2_trade_reviews tr
               LEFT JOIN j2_trades t ON t.id = tr.trade_id AND t.user_id = tr.user_id
               LEFT JOIN j2_option_strategies o ON o.id = tr.trade_id AND o.user_id = tr.user_id
               WHERE tr.user_id = ? AND tr.account_id IN ({",".join("?" * len(scope))}) AND tr.forgotten = 0
                 AND COALESCE(t.id, o.id) IS NOT NULL     -- a trade that was deleted since has no name and no page
               ORDER BY tr.created_at DESC LIMIT 3""",
            (user_id, *scope),
        ).fetchall()
        recent_reviews = []
        for r in recent_reviews_rows:
            recent_reviews.append({
                "id": r["id"], "trade_id": r["trade_id"],
                "symbol": r["symbol"], "r_multiple": r["r_multiple"],
                "result": r["result"], "is_option": bool(r["is_option"]), "summary": (r["summary"] or r["body"] or "")[:160],
                "created_at": r["created_at"],
            })

        # Pending profile suggestions count
        pending_suggestions_count = 0
        try:
            from api.services.journal_two import profile_suggestions as ps
            pending_suggestions_count = len(ps.list_pending(
                user_id=user_id, account_id=account_id, conn=_conn,
            )["suggestions"])
        except Exception:
            pass

        # ── Folded coach-strip signals (P0 poller collapse) ──────────────────
        # Today's CoachStrip used to run SEPARATE 60s pollers for nudges and
        # broker-review (interventions folded above), and GoalProgress a 30s
        # poller. get_overview already computes goal + nudges for the celebration
        # fold below, so compute them ONCE here — ALWAYS, independent of the
        # celebrations flag, since CoachStrip's advisory rows must render even
        # when celebrations are killed — and carry them in the payload. The
        # single 60s overview poll now feeds all of it, so Today collapses to ≤4
        # recurring requests/user (positions · options · discipline · overview).
        # Every sub-read is defensive: a failure degrades that one field only.
        nudges_state = None
        try:
            from api.services.journal_two import nudges as nudges_service
            nudges_state = nudges_service.get_nudges_state(
                user_id, account_id, conn=_conn, limit=60,
            )
        except Exception:
            nudges_state = None

        goal_progress = None
        try:
            goal_progress = accounts_service.goal_progress(
                user_id, account_id, conn=_conn,
            )
        except Exception:
            goal_progress = None

        # Broker-imported items still needing a setup tag (user-wide — mirrors
        # /api/j2/broker/unreviewed exactly). Two cheap COUNTs on the shared
        # connection; fully defensive (older schemas may lack `source`).
        broker_unreviewed_count = 0
        try:
            t_row = _conn.execute(
                "SELECT COUNT(*) AS n FROM j2_trades WHERE user_id = ? "
                "AND source IN ('broker', 'moved') AND (setup IS NULL OR setup = '') "
                "AND exit_date >= date('now', '-14 days')",
                (user_id,),
            ).fetchone()
            p_row = _conn.execute(
                "SELECT COUNT(*) AS n FROM j2_positions WHERE user_id = ? "
                "AND source IN ('broker', 'moved') AND closed_at IS NULL AND (setup IS NULL OR setup = '')",
                (user_id,),
            ).fetchone()
            broker_unreviewed_count = (
                int((t_row["n"] if t_row else 0) or 0)
                + int((p_row["n"] if p_row else 0) or 0)
            )
        except Exception:
            broker_unreviewed_count = 0

        # Celebration moments (P6-7) — positive CoachStrip rows, once-per via
        # calendar_seen. Cheap: reuses the shared connection; each achievement
        # fires at most once ever. Defensive — never breaks the overview payload.
        #
        # get_overview is polled ~every 60s per user (the documented 524-outage
        # hot path), so ALL of the backend celebration-detection cost is gated by
        # a cheap env flag (default ON) — a server operator can zero it out with
        # no deploy dependency on the per-browser `celebrate` FE flag — and the
        # streak read is BOUNDED (newest 60 closed trades) so detection can never
        # trigger the unbounded full-account history scan.
        celebrations: list[dict] = []
        if os.getenv("J2_CELEBRATIONS_ENABLED", "1") != "0":
            try:
                from api.services.journal_two import celebrations as celebrations_service
                from api.services.journal_two import discipline as discipline_service
                # goal + nudges are computed ONCE above (payload fold) and reused
                # here — celebration detection must not re-run get_nudges_state
                # (the report-card asserts a single bounded limit=60 read).
                goal = goal_progress
                # All accounts together have no lock of their own: a day on which one of them was locked or warned was praised as
                # "no discipline breaches" (until 2026-12-30).
                discipline_state = {"locked": any(
                    discipline_service.compute_discipline_state(user_id, a, conn=_conn)["locked"] for a in scope)}
                # Clean-day celebration must reflect whether ANY discipline
                # intervention fired TODAY — cooling-off / no-trade-window locks
                # EXPIRE by EOD, so the instantaneous `discipline.locked` misses a
                # transient breach earlier in the session. Bounded one-row COUNT
                # over today's ET window (today_start is ET-midnight in UTC; fired_at
                # is UTC ISO). A failed read → treat as "fired" so a clean day is
                # never falsely awarded.
                intervention_fired_today = True
                try:
                    warned = coach_data_assembler.filed_under(_conn, user_id, account_id)
                    iv_row = _conn.execute(
                        f"""SELECT COUNT(*) AS n FROM j2_interventions
                           WHERE user_id = ? AND account_id IN ({",".join("?" * len(warned))}) AND fired_at >= ?""",
                        (user_id, *warned, today_start.isoformat()),
                    ).fetchone()
                    intervention_fired_today = int(
                        (iv_row["n"] if iv_row else 0) or 0
                    ) > 0
                except Exception:
                    intervention_fired_today = True
                celebrations = celebrations_service.detect(
                    user_id, account_id,
                    goal=goal,
                    nudges=nudges_state,
                    discipline=discipline_state,
                    today_date=today_iso,
                    traded_today=(today_agg.get("trade_count", 0) or 0) > 0,
                    day_complete=has_eod_recap_today,
                    intervention_fired_today=intervention_fired_today,
                )
            except Exception:
                celebrations = []

        return {
            "profile_excerpt": profile_excerpt,
            "onboarded": onboarded,
            "this_weeks_focus": this_weeks_focus,
            "week_to_date": {
                "trade_count": wtd_agg.get("trade_count", 0),
                "wins": wtd_agg.get("wins", 0),
                "losses": wtd_agg.get("losses", 0),
                "net_pnl_dollar": wtd_agg.get("net_pnl_dollar"),
                "avg_r": wtd_agg.get("avg_r"),
                "range": f"{monday_iso} to {today_iso}",
            },
            "today": {
                "date": today_iso,
                "trade_count": today_agg.get("trade_count", 0),
                "net_pnl_dollar": today_agg.get("net_pnl_dollar"),
                "has_eod_recap": has_eod_recap_today,
                "eod_recap_eta_utc": _eod_recap_eta(),
            },
            "regime": regime_label,
            "active_interventions_count": active_interventions_count,
            "pending_profile_suggestions_count": pending_suggestions_count,
            "recent_trade_reviews": recent_reviews,
            "celebrations": celebrations,
            # P0 poller collapse — folded so Today's CoachStrip + GoalProgress
            # read these from the single 60s overview poll instead of 3-4
            # separate pollers.
            "nudges": nudges_state,
            "interventions": active_interventions,
            "broker_unreviewed_count": broker_unreviewed_count,
            "goal_progress": goal_progress,
        }
    finally:
        if _close:
            _conn.close()
