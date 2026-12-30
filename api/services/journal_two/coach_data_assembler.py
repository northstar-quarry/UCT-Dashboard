"""
Compass — week-data assembler.

Takes a (user_id, account_id, week_start) and returns the full structured
dict the Coach prompt needs. Reads from the DB + delegates to existing
Phase A–F services. NEVER calls the LLM.

Output shape:
{
    "trader_profile": str,
    "memory": [{"week_start": str, "summary": str, "key_observations": [str]}],
    "week": {
        "range": "2026-05-04 to 2026-05-08",
        "trades": [trade dict, ...],
        "aggregates": {wins, losses, bes, trade_count, win_rate, avg_r,
                       r_count, profit_factor, net_pnl_dollar, process_score_avg},
        "discipline_events": {risk_cap_breaches, daily_loss_lockouts, cooling_off_fires,
                              no_trade_window_blocks, a_plus_taken, risk_cap_overrides},
        "setup_performance": [{setup, trade_count, win_rate, avg_r, r_count, total_r, net_pnl_dollar}, ...],
        "psychology": {emotion_breakdown: [...], mistake_breakdown: [...]},
        "regime_by_day": [{date, regime}],
        "vs_last_week": {net_pnl_dollar_delta, prior_net_pnl_dollar,
                         trade_count_delta, prior_trade_count, win_rate_delta,
                         process_score_delta},
    },
    "feedback_signals": [{week_start, summary}],
}
"""

from __future__ import annotations

import json
import sqlite3
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Callable

from api.services.auth_db import get_connection
from api.services.placeholder_stop import is_placeholder_stop
from api.services.journal_two import accounts as accounts_service, coach_words, option_trades, regime as regime_service
from api.services.journal_two.account_results import closed_results, closings
from api.services.journal_two.coach_scope import filed_under, is_unified, resolve_account_scope
from api.services.journal_two.filters import OPTION_SIDE_SQL, close_order
from api.services.journal_two.timeutil import ET, compute_hour_et, compute_trading_day_et, instant
from api.services.journal_two.trade_refs import trade_ref_for_row


#: What Compass writes into the metadata of a review or a recap since it counts a period as the calendar does: the trades of its New York
#: days, shares and options (`closed_in_range`). One without it counted share trades alone, and not always by the same days (review_drafts.py).
COUNTS_ALL = {"counts": "shares and options"}


def counts_all(meta: dict | None) -> bool:
    """Did Compass count every closed trade of the period when it wrote this (its metadata)?"""
    return (meta or {}).get("counts") == COUNTS_ALL["counts"]


def assemble_week(
    *,
    user_id: str,
    account_id: str,
    week_start: str,        # ISO date "YYYY-MM-DD" for the Monday
    conn: sqlite3.Connection | None = None,
) -> dict[str, Any]:
    """Build the full structured payload for the Weekly Review prompt."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        # ONE DEFINITION: a week is Monday to Friday by NEW YORK days, the same day every other
        # Journal surface files a trade under. (It was UTC: a Friday after-hours exit past 8 PM
        # New York is already Saturday in UTC and fell out of its own week.) Built per ET day, so
        # the bounds stay at ET midnight across a daylight-saving change.
        # The weekend after it belongs to it: a broker dates an option's expiry on the Saturday, and until 2026-12-30 such a trade
        # was in no review, and then in the next one's "prior week".
        week_start_dt, week_end_dt = _et_bounds(week_start, 7)   # exclusive: Mon..Sun
        week_end_str = (datetime.fromisoformat(week_start).date() + timedelta(days=4)).isoformat()

        trader_profile = _read_trader_profile(conn, user_id, account_id)
        memory = _recent_coach_memory(conn, user_id, account_id, limit=3)
        trades = _trades_in_range(conn, user_id, account_id, week_start_dt, week_end_dt)
        aggregates = _aggregate_trades(trades)
        setup_perf = _setup_performance(trades)
        psychology = _psychology_breakdown(trades)
        regime_by_day = _regime_by_day(trades)
        discipline_events = _discipline_events(conn, user_id, account_id, week_start_dt, week_end_dt)
        prior_trades = _trades_in_range(
            conn, user_id, account_id,
            _et_bounds((datetime.fromisoformat(week_start).date() - timedelta(days=7)).isoformat(), 5)[0],
            week_start_dt,
        )
        vs_last = _vs_last_week(aggregates, _aggregate_trades(prior_trades))
        feedback_signals = _feedback_signals(conn, user_id, account_id)

        # Phase G v2: pull EOD summaries from this week for the Weekly prompt.
        weekly_eod_context = _eod_summaries_in_week(
            conn, user_id, account_id, week_start, week_end_str,
        )

        return {
            "trader_profile": trader_profile,
            "memory": memory,
            "week": {
                "range": f"{week_start} to {week_end_str}",
                "trades": trades,
                "aggregates": aggregates,
                "discipline_events": discipline_events,
                "setup_performance": setup_perf,
                "psychology": psychology,
                "regime_by_day": regime_by_day,
                "vs_last_week": vs_last,
            },
            "feedback_signals": feedback_signals,
            "weekly_eod_context": weekly_eod_context,
        }
    finally:
        if owned:
            conn.close()


def _et_bounds(day_iso: str, days: int) -> tuple[datetime, datetime]:
    """[ET midnight of `day_iso`, ET midnight `days` later), as UTC datetimes."""
    from datetime import time
    from zoneinfo import ZoneInfo

    et = ZoneInfo("America/New_York")
    d = datetime.fromisoformat(day_iso).date()
    start = datetime.combine(d, time(0, 0), tzinfo=et)
    end = datetime.combine(d + timedelta(days=days), time(0, 0), tzinfo=et)
    return start.astimezone(timezone.utc), end.astimezone(timezone.utc)


def _true_r_by_ref(conn, user_id: str, refs: list[str]) -> dict[str, float]:
    """The stop-free true R of each trade that has one (`j2_trade_excursions`), by trade ref."""
    out: dict[str, float] = {}
    refs = list(dict.fromkeys(refs))
    for i in range(0, len(refs), 400):
        part = refs[i:i + 400]
        try:
            rows = conn.execute(
                "SELECT trade_ref, true_r FROM j2_trade_excursions WHERE user_id = ?"
                f" AND trade_ref IN ({','.join('?' * len(part))})", [user_id, *part]).fetchall()
        except sqlite3.OperationalError as e:
            if "no such table" in str(e).lower():
                return out
            raise
        out.update({r["trade_ref"]: float(r["true_r"]) for r in rows if r["true_r"] is not None})
    return out


def _read_trader_profile(conn, user_id: str, account_id: str) -> str:
    if is_unified(account_id):
        from api.services.journal_two import unified_coach
        return unified_coach.get_or_create(conn, user_id)["traderProfile"]
    row = conn.execute(
        "SELECT trader_profile FROM j2_accounts WHERE id = ? AND user_id = ?",
        (account_id, user_id),
    ).fetchone()
    if not row:
        return ""
    keys = row.keys() if hasattr(row, "keys") else []
    return row["trader_profile"] if "trader_profile" in keys else ""


def counted_shares_only(conn, user_id: str) -> Callable[[Any, dict], bool]:
    """Did Compass count share trades alone in this review or recap (its row and its metadata), while option trades were closed in that
    account and that period? Then its figures are not the ones of today, and whoever reads the two side by side has to be told."""
    days: dict[str, set[str]] | None = None

    def left_some_out(row: Any, meta: dict) -> bool:
        nonlocal days
        first = str(meta.get("day") or meta.get("week_start") or "")[:10]
        if not first or counts_all(meta):
            return False
        if days is None:
            days = defaultdict(set)
            for t in option_trades.finished(conn, user_id):
                days[t["account_id"]].add(t["day"])
        try:
            last = first if meta.get("day") else (date.fromisoformat(first) + timedelta(days=6)).isoformat()
        except ValueError:
            return False
        # of all accounts together: the ones Compass counts, as in its figures
        return any(first <= d <= last for a in resolve_account_scope(conn, user_id, row["account_id"]) for d in days.get(a, ()))

    return left_some_out


def _recent_coach_memory(conn, user_id: str, account_id: str, limit: int) -> list[dict]:
    """The last weekly reviews: of the newest weeks, and of one week the coach's own before those of single accounts. A focus that was set
    before the first review is filed as a review without words, and is none."""
    ids = filed_under(conn, user_id, account_id)
    placeholders = ",".join("?" * len(ids))
    rows = conn.execute(
        f"""
        SELECT account_id, summary, metadata FROM j2_coach_outputs
         WHERE user_id = ? AND account_id IN ({placeholders})
           AND output_type = 'weekly_review' AND forgotten = 0 AND body != ''
         ORDER BY json_extract(metadata, '$.week_start') DESC, account_id = ? DESC, created_at DESC LIMIT ?
        """,
        [user_id, *ids, account_id, limit],
    ).fetchall()
    shares_only = counted_shares_only(conn, user_id)
    out = []
    for r in rows:
        try:
            meta = json.loads(r["metadata"]) if r["metadata"] else {}
        except (TypeError, json.JSONDecodeError):
            meta = {}
        out.append({
            "week_start": meta.get("week_start"),
            "summary": r["summary"] or "",
            "key_observations": meta.get("key_observations") or [],
            "shares_only": shares_only(r, meta),
        })
    return out


def _closed_in(t: Any, start: datetime, end: datetime) -> bool:
    """Was this trade closed in [start, end)? By its moment, when it has one. One stored with its date alone has none and counts on
    its New York day, as in the calendar. (It stands at midnight UTC, which is the evening before in New York: until 2026-12-30 the
    recap of a day held the next day's trades of such an account, and a Monday's trades were in no week at all.)"""
    if compute_hour_et(t["exit_date"]) is not None and ("timed" not in t.keys() or t["timed"]):
        return start.timestamp() <= instant(t["exit_date"]) < end.timestamp()
    day = t["trading_day_et"] or compute_trading_day_et(t["exit_date"])
    if not day:
        return False
    first = date.fromisoformat(str(day)[:10])
    return datetime.combine(first, time(), ET) < end and datetime.combine(first + timedelta(days=1), time(), ET) > start


def closed_in_range(
    conn, user_id: str, account_id: str,
    start: datetime, end: datetime, *, limit: int | None = None,
) -> list:
    """The trades Compass counts for [start, end), shares and options (`option_trades`), oldest first, each in the columns of a share
    trade. A review draft of the same period lists the same ones (`review_drafts._fetch_days_trades`; a test holds the two together).
    `limit`: the NEWEST that many."""
    ids = resolve_account_scope(conn, user_id, account_id)
    if not ids:
        return []
    placeholders = ",".join("?" * len(ids))
    # a day more on either side, for the trades that have no moment; `_closed_in` asks exactly
    start_iso = (start - timedelta(days=1)).isoformat()
    end_iso = (end + timedelta(days=1)).isoformat()
    rows = conn.execute(
        f"""
        SELECT t.id, t.external_id, t.symbol, t.side, t.shares, t.entry_price, t.exit_price,
               t.entry_date, t.exit_date,
               t.original_stop, t.setup, t.notes, t.pnl_dollar, t.fees, t.pnl_percent,
               t.r_multiple, t.hold_days, t.result,
               t.mistake_tags, t.emotion_tags, t.regime, t.source,
               t.account_id, t.trading_day_et
          FROM j2_trades t
         WHERE t.user_id = ? AND t.account_id IN ({placeholders})
           AND t.exit_date >= ? AND t.exit_date < ?
           -- FIX-C: coaching aggregates must not be fed unvouched trades
           -- (phantom short / user opt-out). The trade list still shows them.
           AND (t.analytics_excluded IS NULL OR t.analytics_excluded = 0)
         ORDER BY {close_order("t.", newest_first=bool(limit))} {"LIMIT ?" if limit else ""}
        """,
        [user_id, *ids, start_iso, end_iso, *([int(limit)] if limit else [])],
    ).fetchall()
    if limit:
        rows = list(reversed(rows))
    options = [o for a in ids for o in option_trades.closed(conn, user_id, account_id=a, since=start_iso[:10])]
    rows = option_trades.with_options([r for r in rows if _closed_in(r, start, end)], [o for o in options if _closed_in(o, start, end)])
    return rows[-limit:] if limit else rows


def _trades_in_range(
    conn, user_id: str, account_id: str,
    start: datetime, end: datetime, *, limit: int | None = None,
) -> list[dict]:
    """Closed trades in [start, end), oldest first. `limit` keeps only the NEWEST that many (still
    returned oldest first), so a request-path caller reads a bounded number of rows.

    An option trade says what it is in `option` ("Call debit spread"; None on a share trade) and has None for what it does not
    have: shares, prices, a stop, a market regime. No reader may take that for something the member forgot."""
    rows = closed_in_range(conn, user_id, account_id, start, end, limit=limit)
    # ONE DEFINITION (analytics._effective_r_map, the widgets' R): a trade's R is its stop-based
    # R when it has a real stop, else the stop-free true R. A broker import stores no stop, so
    # without this every R figure the coach reads was starved on a synced book.
    # An option trade's R is its own, the result against the most it could lose, or none.
    refs = [None if option_trades.is_option(r) else trade_ref_for_row(r) for r in rows]
    true_r = _true_r_by_ref(conn, user_id, [ref for r, ref in zip(rows, refs) if ref and r["r_multiple"] is None])
    accounts = {a["id"]: a["name"] for a in conn.execute("SELECT id, name FROM j2_accounts WHERE user_id = ?", (user_id,))}
    option_notes = {s["id"]: s["notes"] for s in conn.execute(
        "SELECT id, notes FROM j2_option_strategies WHERE user_id = ? AND status != 'open' AND notes IS NOT NULL", (user_id,))
    } if None in refs else {}
    out = []
    for r, ref in zip(rows, refs):
        option = ref is None
        out.append({
            "symbol": r["symbol"],
            "option": option_trades.kind(r) if option else None,
            "side": r["side"],
            "shares": float(r["shares"]) if r["shares"] is not None else None,
            "entry_price": float(r["entry_price"]) if r["entry_price"] is not None else None,
            "exit_price": float(r["exit_price"]) if r["exit_price"] is not None else None,
            "entry_date": r["entry_date"],
            # closed by its date alone: the day, and not the noon it is stored at
            "exit_date": r["trading_day_et"] if option and not r["timed"] else r["exit_date"],
            "original_stop": float(r["original_stop"]) if r["original_stop"] is not None else None,
            "setup": r["setup"],
            "notes": option_notes.get(r["strategy_id"]) if option else r["notes"],
            # One definition (journal_two.measures): a trade's result is NET, what it made after
            # its fees. Every reader of this row (the totals, the arcs, the coach's prompts) calls
            # this figure the trade's P&L, so it is the net one; the gross is kept beside it.
            "pnl_dollar": (float(r["pnl_dollar"]) - float(r["fees"] or 0))
            if r["pnl_dollar"] is not None else None,
            "gross_pnl_dollar": float(r["pnl_dollar"]) if r["pnl_dollar"] is not None else None,
            "fees": float(r["fees"] or 0),
            "pnl_percent": float(r["pnl_percent"]) if r["pnl_percent"] is not None else None,
            "r_multiple": (float(r["r_multiple"]) if r["r_multiple"] is not None
                           else true_r.get(ref)),
            "r_source": (("max_risk" if option else "stop") if r["r_multiple"] is not None
                         else "true_r" if ref in true_r else None),
            "hold_days": r["hold_days"],
            "result": r["result"],
            "mistake_tags": _parse_json_list(r["mistake_tags"]),
            "emotion_tags": _parse_json_list(r["emotion_tags"]),
            "regime": r["regime"],
            "process_score": None,    # j2 doesn't yet store process_score per trade
            "account_id": r["account_id"],
            "account_name": accounts.get(r["account_id"]),
            # 'broker' = auto-imported (no pre-trade plan was recorded), so the
            # coach should not fault a missing setup/stop on these rows.
            "source": r["source"],
            "imported": r["source"] == "broker",
        })
    return out


def _parse_json_list(raw) -> list[str]:
    if not raw:
        return []
    try:
        v = json.loads(raw)
        return v if isinstance(v, list) else []
    except (TypeError, json.JSONDecodeError):
        return []


def _aggregate_trades(trades: list[dict]) -> dict:
    if not trades:
        return {
            "trade_count": 0, "wins": 0, "losses": 0, "bes": 0,
            "win_rate": None, "avg_r": None, "r_count": 0, "profit_factor": None,
            "net_pnl_dollar": 0.0, "process_score_avg": None,
        }
    wins = sum(1 for t in trades if t["result"] == "Win")
    losses = sum(1 for t in trades if t["result"] == "Loss")
    bes = sum(1 for t in trades if t["result"] == "BE")
    decisive = wins + losses
    win_rate = (wins / decisive) if decisive > 0 else None
    rs = [t["r_multiple"] for t in trades if t["r_multiple"] is not None]
    avg_r = (sum(rs) / len(rs)) if rs else None
    pnls = [t["pnl_dollar"] for t in trades if t["pnl_dollar"] is not None]
    # No percent beside it: until 2026-12-30 the returns of the single trades were added up here, which is a return on nothing, and
    # Compass read "+$1046.00 (-0.04%)" as the headline of a member's week.
    net_pnl = sum(pnls) if pnls else 0.0
    # The one profit factor (measures._profit_factor): a win or a loss is the trade's STORED
    # result (a breakeven is on neither side); capped at 5, and 5 with wins and no losses.
    sum_wins = sum(p for p in (t["pnl_dollar"] or 0 for t in trades if t["result"] == "Win") if p > 0)
    sum_losses = abs(sum(p for p in (t["pnl_dollar"] or 0 for t in trades if t["result"] == "Loss") if p < 0))
    if sum_losses <= 1e-9:
        profit_factor = 5.0 if sum_wins > 0 else None
    else:
        profit_factor = min(sum_wins / sum_losses, 5.0)
    return {
        "trade_count": len(trades),
        "wins": wins, "losses": losses, "bes": bes,
        # `r_count`: over how many of the trades the average is taken. An option trade a broker imported has no R.
        "win_rate": win_rate, "avg_r": avg_r, "r_count": len(rs), "profit_factor": profit_factor,
        "net_pnl_dollar": round(net_pnl, 2),
        "process_score_avg": None,
    }


def _setup_performance(trades: list[dict]) -> list[dict]:
    bucket: dict[str, list[dict]] = defaultdict(list)
    for t in trades:
        setup = t.get("setup") or "(no setup)"
        bucket[setup].append(t)
    out = []
    for setup, items in bucket.items():
        agg = _aggregate_trades(items)
        rs = [t["r_multiple"] for t in items if t["r_multiple"] is not None]
        out.append({
            "setup": setup,
            "trade_count": agg["trade_count"],
            "win_rate": agg["win_rate"],
            "avg_r": agg["avg_r"],
            "r_count": agg["r_count"],
            # None where no trade of it has an R: a 0 is a result, and stood before every setup that lost
            "total_r": round(sum(rs), 4) if rs else None,
            "net_pnl_dollar": agg["net_pnl_dollar"],
        })
    # The best first: by total R, then the setups that have none, by what they made
    out.sort(key=lambda x: (x["total_r"] is not None, x["total_r"] or 0.0, x["net_pnl_dollar"]), reverse=True)
    return out


def _psychology_breakdown(trades: list[dict]) -> dict:
    emo_bucket: dict[str, list[dict]] = defaultdict(list)
    mis_bucket: dict[str, list[dict]] = defaultdict(list)
    for t in trades:
        for tag in t.get("emotion_tags") or []:
            emo_bucket[tag].append(t)
        for tag in t.get("mistake_tags") or []:
            mis_bucket[tag].append(t)
    def _summary(items):
        agg = _aggregate_trades(items)
        rs = [t["r_multiple"] for t in items if t["r_multiple"] is not None]
        return {
            "trade_count": agg["trade_count"],
            "win_rate": agg["win_rate"],
            "total_r": round(sum(rs), 4) if rs else None,
            "net_pnl_dollar": agg["net_pnl_dollar"],
        }
    return {
        "emotion_breakdown": [
            {"tag": tag, **_summary(items)} for tag, items in emo_bucket.items()
        ],
        "mistake_breakdown": [
            {"tag": tag, **_summary(items)} for tag, items in mis_bucket.items()
        ],
    }


def _regime_by_day(trades: list[dict]) -> list[dict]:
    by_date: dict[str, str] = {}
    for t in trades:
        if not t.get("exit_date"):
            continue
        try:
            d = datetime.fromisoformat(str(t["exit_date"]).replace("Z", "+00:00")).date().isoformat()
        except ValueError:
            continue
        if d not in by_date and t.get("regime"):
            by_date[d] = t["regime"]
    return [{"date": d, "regime": r} for d, r in sorted(by_date.items())]


def _discipline_events(conn, user_id, account_id, start, end) -> dict:
    """Infer Phase A-F discipline events for the week. These are derived
    from existing trade data + account settings — there is no separate
    event-log table in v1.

    - risk_cap_breaches: trades where actual $-risk-as-%-of-account exceeded
      the configured cap (per the trade's setup, accounting for A+ elevation).
    - risk_cap_overrides: same count (every breach IS an override).
    - a_plus_taken: trades whose setup is in the user's aPlusSetups list.
    - daily_loss_lockouts: # days where realized P&L within the week
      breached the user's dailyLossLimitPct.
    - cooling_off_fires: # losing closings in the week that started a
      pause, when the setting is enabled.
    - no_trade_window_blocks: not directly observable from trade data;
      reported as 0 until a future polish introduces a discipline-events
      log table.

    Unified mode (account_id == '_all_'): sum counters across each
    enabled account using that account's own risk caps / daily-loss limit.
    """
    if is_unified(account_id):
        ids = resolve_account_scope(conn, user_id, account_id)
        if not ids:
            return {
                "risk_cap_breaches": 0, "risk_cap_overrides": 0,
                "daily_loss_lockouts": 0, "cooling_off_fires": 0,
                "no_trade_window_blocks": 0, "a_plus_taken": 0,
            }
        agg = {
            "risk_cap_breaches": 0, "risk_cap_overrides": 0,
            "daily_loss_lockouts": 0, "cooling_off_fires": 0,
            "no_trade_window_blocks": 0, "a_plus_taken": 0,
        }
        size_is_default = False
        for aid in ids:
            part = _discipline_events(conn, user_id, aid, start, end)
            for k in agg:
                agg[k] += part.get(k, 0)
            size_is_default = size_is_default or bool(part.get("account_size_is_default"))
        return {**agg, "account_size_is_default": size_is_default}

    settings = accounts_service.get_account_settings(user_id, account_id, conn=conn) or {}
    # The one authority: an unset size is UNSET_ACCOUNT_SIZE, flagged default (accounts.py).
    account_size, size_is_default = accounts_service.account_size_of(settings)
    cap_pct = settings.get("maxRiskPerTradePct")
    a_plus_setups = set(settings.get("aPlusSetups") or [])
    a_plus_mult = float(settings.get("aPlusRiskMultiplier") or 1.0)
    daily_loss_pct = settings.get("dailyLossLimitPct")
    cooling_off_min = settings.get("coolingOffMinutesAfterLoss")

    # Shares and options. An option trade has no shares and no stop, so no risk cap.
    rows = closed_in_range(conn, user_id, account_id, start, end)

    # The days at the limit and the pauses, as the account itself was locked (account_results.day_net, newest_loss_at): after fees, and with
    # the trades the member left out of the statistics by hand, which does not bring the money back. (Until 2026-12-30 the review of a week
    # with a locked day could say "0 days at the limit".) A trade closed by its date alone names no moment and starts no pause, and legs
    # closed with one order took one loss together, or none.
    first, last = (d.astimezone(ET).date().isoformat() for d in (start, end - timedelta(microseconds=1)))
    closed = [t for t in closed_results(conn, user_id, account_id, since=first, money=True) if t["day"] <= last]
    cooling_off_fires = 0 if cooling_off_min is None else sum(t["timed"] and t["result"] == "Loss" for t in closings(closed))
    # Day → cumulative pnl
    daily_pnl: dict[str, float] = {}
    for t in closed:
        daily_pnl[t["day"]] = daily_pnl.get(t["day"], 0.0) + t["net"]

    a_plus_taken = 0
    risk_cap_breaches = 0
    for r in rows:
        setup = r["setup"] or ""
        if setup in a_plus_setups:
            a_plus_taken += 1
        # Risk cap check (only when both cap configured and we can compute)
        if cap_pct is not None and account_size > 0:
            shares = float(r["shares"] or 0)
            entry = float(r["entry_price"] or 0)
            stop = r["original_stop"]
            if shares > 0 and entry > 0 and stop is not None:
                stop_f = float(stop)
                per_share_risk = (entry - stop_f) if (r["side"] or "Long") == "Long" else (stop_f - entry)
                if per_share_risk > 0:
                    dollar_risk = shares * per_share_risk
                    risk_pct = (dollar_risk / account_size) * 100.0
                    effective_cap = float(cap_pct) * (a_plus_mult if setup in a_plus_setups else 1.0)
                    if risk_pct > effective_cap:
                        risk_cap_breaches += 1

    daily_loss_lockouts = 0
    if daily_loss_pct is not None and account_size > 0:
        threshold = -float(daily_loss_pct) * account_size / 100.0
        daily_loss_lockouts = sum(1 for v in daily_pnl.values() if v <= threshold)

    return {
        "risk_cap_breaches": risk_cap_breaches,
        "risk_cap_overrides": risk_cap_breaches,
        "daily_loss_lockouts": daily_loss_lockouts,
        "cooling_off_fires": cooling_off_fires,
        "no_trade_window_blocks": 0,
        "a_plus_taken": a_plus_taken,
        "account_size_is_default": size_is_default,
    }


def _vs_last_week(curr: dict, prior: dict) -> dict:
    return {
        "prior_net_pnl_dollar": prior.get("net_pnl_dollar", 0.0),
        "net_pnl_dollar_delta": round(
            (curr.get("net_pnl_dollar") or 0) - (prior.get("net_pnl_dollar") or 0), 2,
        ),
        "prior_trade_count": prior.get("trade_count", 0),
        "trade_count_delta": (curr.get("trade_count", 0) - prior.get("trade_count", 0)),
        "win_rate_delta": (
            round(((curr.get("win_rate") or 0) - (prior.get("win_rate") or 0)) * 100, 1)
            if curr.get("win_rate") is not None and prior.get("win_rate") is not None
            else None
        ),
        "process_score_delta": None,
    }


def _feedback_signals(conn, user_id, account_id) -> list[dict]:
    ids = filed_under(conn, user_id, account_id)
    placeholders = ",".join("?" * len(ids))
    rows = conn.execute(
        f"""
        SELECT summary, metadata FROM j2_coach_outputs
         WHERE user_id = ? AND account_id IN ({placeholders})
           AND feedback = 'unhelpful' AND forgotten = 0
         ORDER BY created_at DESC LIMIT 5
        """,
        [user_id, *ids],
    ).fetchall()
    out = []
    for r in rows:
        try:
            meta = json.loads(r["metadata"]) if r["metadata"] else {}
        except (TypeError, json.JSONDecodeError):
            meta = {}
        out.append({"week_start": meta.get("week_start"), "summary": r["summary"]})
    return out


def _eod_summaries_in_week(
    conn: sqlite3.Connection, user_id: str, account_id: str,
    week_start: str, week_end: str,
) -> list[dict]:
    """Return EOD recap summaries from this week (used by Weekly Review prompt)."""
    ids = filed_under(conn, user_id, account_id)
    placeholders = ",".join("?" * len(ids))
    rows = conn.execute(
        f"""
        SELECT summary, metadata FROM j2_coach_outputs
         WHERE user_id = ? AND account_id IN ({placeholders})
           AND output_type = 'eod_recap' AND forgotten = 0
           AND json_extract(metadata, '$.day') BETWEEN ? AND ?
         ORDER BY json_extract(metadata, '$.day') ASC
        """,
        [user_id, *ids, week_start, week_end],
    ).fetchall()
    out = []
    for r in rows:
        try:
            meta = json.loads(r["metadata"]) if r["metadata"] else {}
        except (TypeError, json.JSONDecodeError):
            meta = {}
        out.append({"day": meta.get("day"), "summary": r["summary"] or ""})
    return out


# ── Phase G v2: assemble_day + multi-day arc detection ──────────────────────


def assemble_day(
    *,
    user_id: str,
    account_id: str,
    day_iso: str,           # "YYYY-MM-DD" — the trader's calendar day in ET
    conn: sqlite3.Connection | None = None,
) -> dict[str, Any]:
    """Build the structured payload for an EOD Recap prompt.

    Mirrors `assemble_week` but scoped to a single ET calendar day plus
    week-to-date + multi-day arc detection.
    """
    owned = conn is None
    conn = conn or get_connection()
    try:
        from datetime import time
        from zoneinfo import ZoneInfo

        et = ZoneInfo("America/New_York")
        day_date = datetime.fromisoformat(day_iso).date()
        day_start_et = datetime.combine(day_date, time(0, 0), tzinfo=et)
        day_end_et = day_start_et + timedelta(days=1)
        day_start_utc = day_start_et.astimezone(timezone.utc)
        day_end_utc = day_end_et.astimezone(timezone.utc)

        # Trader profile
        trader_profile = _read_trader_profile(conn, user_id, account_id)

        # Memory — last 2 EOD summaries + last weekly summary + this_weeks_focus
        eod_summaries = _recent_eod_summaries(conn, user_id, account_id, limit=2, before_day=day_iso)
        last_weekly = _last_weekly_summary_and_focus(conn, user_id, account_id)

        # Today's trades + aggregates
        trades = _trades_in_range(conn, user_id, account_id, day_start_utc, day_end_utc)
        aggregates = _aggregate_trades(trades)

        # Today's discipline events
        discipline_events = _discipline_events(
            conn, user_id, account_id, day_start_utc, day_end_utc,
        )

        # Open positions
        open_positions = _open_positions(conn, user_id, account_id)

        # Week-to-date
        wtd_start = day_start_et - timedelta(days=day_start_et.weekday())
        wtd_trades = _trades_in_range(
            conn, user_id, account_id,
            wtd_start.astimezone(timezone.utc),
            day_end_utc,
        )
        wtd_agg = _aggregate_trades(wtd_trades)

        # Vs yesterday
        yesterday_et = day_start_et - timedelta(days=1)
        y_trades = _trades_in_range(
            conn, user_id, account_id,
            yesterday_et.astimezone(timezone.utc),
            day_start_utc,
        )
        prior_day_net = _aggregate_trades(y_trades).get("net_pnl_dollar", 0.0)

        # Multi-day arcs
        rolling_window = _trades_in_range(
            conn, user_id, account_id,
            (day_start_et - timedelta(days=10)).astimezone(timezone.utc),
            day_end_utc,
        )
        recent_arcs = _detect_recent_arcs(rolling_window, today_date=day_date)

        feedback_signals = _eod_feedback_signals(conn, user_id, account_id)

        return {
            "trader_profile": trader_profile,
            "memory": {
                "recent_eod_summaries": eod_summaries,
                "last_weekly_summary": last_weekly.get("summary", ""),
                "last_weekly_shares_only": last_weekly.get("shares_only", False),
                "this_weeks_focus": last_weekly.get("this_weeks_focus"),
            },
            "today": {
                "date": day_iso,
                "trades": trades,
                "aggregates": aggregates,
                "discipline_events": discipline_events,
                "open_positions": open_positions,
            },
            "week_to_date": {
                "range": f"{wtd_start.date().isoformat()} to {day_iso}",
                "trade_count": wtd_agg.get("trade_count", 0),
                "net_pnl_dollar": wtd_agg.get("net_pnl_dollar", 0.0),
                "wins": wtd_agg.get("wins", 0),
                "losses": wtd_agg.get("losses", 0),
            },
            "vs_yesterday": {
                "prior_day_net_pnl_dollar": prior_day_net,
            },
            "recent_arcs": recent_arcs,
            "feedback_signals": feedback_signals,
        }
    finally:
        if owned:
            conn.close()


def _recent_eod_summaries(
    conn: sqlite3.Connection, user_id: str, account_id: str, *,
    limit: int, before_day: str,
) -> list[dict]:
    """Return the last N EOD recap summaries for this account, excluding the
    recap for `before_day` itself: of the newest days, and of one day the
    coach's own before those of single accounts."""
    ids = filed_under(conn, user_id, account_id)
    placeholders = ",".join("?" * len(ids))
    rows = conn.execute(
        f"""
        SELECT account_id, summary, metadata FROM j2_coach_outputs
         WHERE user_id = ? AND account_id IN ({placeholders})
           AND output_type = 'eod_recap' AND forgotten = 0
           AND json_extract(metadata, '$.day') < ?
         ORDER BY json_extract(metadata, '$.day') DESC, account_id = ? DESC, created_at DESC LIMIT ?
        """,
        [user_id, *ids, before_day, account_id, limit],
    ).fetchall()
    shares_only = counted_shares_only(conn, user_id)
    out: list[dict] = []
    for r in rows:
        try:
            meta = json.loads(r["metadata"]) if r["metadata"] else {}
        except (TypeError, json.JSONDecodeError):
            meta = {}
        out.append({"day": meta.get("day"), "summary": r["summary"] or "", "shares_only": shares_only(r, meta)})
    return out


def _last_weekly_summary_and_focus(
    conn: sqlite3.Connection, user_id: str, account_id: str,
) -> dict:
    """Return {summary, this_weeks_focus} from the weekly reviews. The focus is the one of the coach that is asked, as the Compass page shows
    it: of all accounts together before that of a single one. The summary is that of the newest week, its own review before another."""
    ids = filed_under(conn, user_id, account_id)
    placeholders = ",".join("?" * len(ids))
    reviews = []
    for r in conn.execute(
        f"""
        SELECT account_id, summary, metadata FROM j2_coach_outputs
         WHERE user_id = ? AND account_id IN ({placeholders})
           AND output_type = 'weekly_review' AND forgotten = 0
         ORDER BY account_id = ? DESC, created_at DESC
        """,
        [user_id, *ids, account_id],
    ).fetchall():
        try:
            reviews.append((r, json.loads(r["metadata"]) if r["metadata"] else {}))
        except (TypeError, json.JSONDecodeError):
            reviews.append((r, {}))
    if not reviews:
        return {"summary": "", "this_weeks_focus": None}
    # a focus can be set without any review: its row has no summary
    row, meta = max(reviews, key=lambda x: (bool(x[0]["summary"]), str(x[1].get("week_start") or "")))
    return {
        "summary": row["summary"] or "",
        "this_weeks_focus": reviews[0][1].get("this_weeks_focus"),
        "shares_only": counted_shares_only(conn, user_id)(row, meta),
    }


#: From then on an option's last day is over (New York; options on SPY and the indexes trade until 4:15 PM).
_OPTIONS_SHUT = time(16, 15)


def _is_over(last_day: Any) -> bool:
    """Is an option's last day over? Its trade stays 'open' until the member closes it as expired, or the broker's record does."""
    now, day = datetime.now(ET), str(last_day or "")[:10]
    today = now.date().isoformat()
    return bool(day) and (day < today or (day == today and now.time() >= _OPTIONS_SHUT))


def _open_positions(conn: sqlite3.Connection, user_id: str, account_id: str) -> list[dict]:
    """Open positions (closed_at IS NULL) for this account, then its open option trades, each oldest first.

    In unified mode (account_id == '_all_'), unions positions across every
    enabled account and tags each with account_id + account_name so the
    coach prompt can attribute statements.

    An option trade says what it is in `option` ("Call debit spread"; no share position has that field), how many `contracts` it is
    and when it `expires`, and has None for what it does not have: shares, an entry price, a stop. One whose last day is over is
    `expired`: it is held no more, only its row still stands open. Until 2026-12-30 option trades were not in here, and Compass said
    "nothing held overnight" to a member with three of them open.

    What a broker already held when it was connected has no known opening day (the row stores the day of the first sync): its
    `entry_date` and its `days_held` are None. `days_held` counts days of New York, as a calendar does: bought yesterday is 1.
    """
    ids = resolve_account_scope(conn, user_id, account_id)
    if not ids:
        return []
    placeholders = ",".join("?" * len(ids))
    rows = conn.execute(
        f"""
        SELECT p.symbol, p.side, p.shares, p.entry_price, p.stop_price,
               CASE WHEN p.entry_estimated = 1 THEN NULL ELSE p.entry_date END AS entry_date, p.account_id, a.name AS account_name
          FROM j2_positions p
          LEFT JOIN j2_accounts a ON a.id = p.account_id
         WHERE p.user_id = ? AND p.account_id IN ({placeholders}) AND p.closed_at IS NULL
         ORDER BY p.entry_date ASC
        """,
        [user_id, *ids],
    ).fetchall()
    today = datetime.now(ET).date()

    def days_since(entry_date: Any) -> int | None:
        opened = compute_trading_day_et(entry_date)
        return max(0, (today - date.fromisoformat(opened[:10])).days) if opened else None

    out: list[dict] = []
    for r in rows:
        out.append({
            "symbol": r["symbol"],
            "side": r["side"],
            "shares": float(r["shares"]) if r["shares"] is not None else None,
            "entry_price": float(r["entry_price"]) if r["entry_price"] is not None else None,
            # A position logged without a stop is stored with 0, a broker's with its entry price: neither is a stop.
            "stop_price": None if is_placeholder_stop(r["stop_price"], r["entry_price"]) else float(r["stop_price"]),
            "entry_date": r["entry_date"],
            "days_held": days_since(r["entry_date"]),
            "unrealized_r": None,        # v2: live price integration deferred
            "current_price": None,
            "account_id": r["account_id"],
            "account_name": r["account_name"],
        })
    for s in conn.execute(
        f"""
        SELECT s.underlying, s.strategy_type, s.net_entry, s.account_id, a.name AS account_name,
               CASE WHEN s.external_id LIKE 'bkoptpos:%' THEN NULL ELSE s.entry_date END AS entry_date,
               {OPTION_SIDE_SQL.format(t="s.")} AS side,
               (SELECT MIN(l.qty) FROM j2_option_legs l WHERE l.strategy_id = s.id) AS contracts,
               (SELECT MIN(l.expiration) FROM j2_option_legs l WHERE l.strategy_id = s.id) AS first_day,
               (SELECT MAX(l.expiration) FROM j2_option_legs l WHERE l.strategy_id = s.id) AS last_day
          FROM j2_option_strategies s
          LEFT JOIN j2_accounts a ON a.id = s.account_id
         WHERE s.user_id = ? AND s.account_id IN ({placeholders}) AND s.status = 'open'
         ORDER BY s.entry_date ASC
        """,
        [user_id, *ids],
    ).fetchall():
        paid, over = float(s["net_entry"] or 0), _is_over(s["last_day"])
        out.append({
            "symbol": s["underlying"], "option": option_trades.kind(s), "side": s["side"], "contracts": s["contracts"],
            **({"paid_dollar": paid} if paid >= 0 else {"received_dollar": -paid}),
            "expires": s["last_day"] if _is_over(s["first_day"]) else s["first_day"], **({"expired": True} if over else {}),
            "shares": None, "entry_price": None, "stop_price": None, "entry_date": s["entry_date"],
            "days_held": days_since(s["entry_date"]),
            "unrealized_r": None, "current_price": None, "account_id": s["account_id"], "account_name": s["account_name"],
        })
    return out


def _eod_feedback_signals(conn, user_id, account_id) -> list[dict]:
    """Recent EOD recaps the user marked unhelpful."""
    ids = filed_under(conn, user_id, account_id)
    placeholders = ",".join("?" * len(ids))
    rows = conn.execute(
        f"""
        SELECT summary, metadata FROM j2_coach_outputs
         WHERE user_id = ? AND account_id IN ({placeholders})
           AND output_type = 'eod_recap'
           AND feedback = 'unhelpful' AND forgotten = 0
         ORDER BY created_at DESC LIMIT 3
        """,
        [user_id, *ids],
    ).fetchall()
    out = []
    for r in rows:
        try:
            meta = json.loads(r["metadata"]) if r["metadata"] else {}
        except (TypeError, json.JSONDecodeError):
            meta = {}
        out.append({"day": meta.get("day"), "summary": r["summary"]})
    return out


# ── Arc detectors ──────────────────────────────────────────────────────────


def _detect_recent_arcs(rolling_window_trades: list[dict], *, today_date) -> list[str]:
    """Run all arc detectors, cap at 3, sort by significance. The member reads them too ("Good and bad runs" in the chat)."""
    arcs: list[tuple[int, str]] = []   # (priority, text)

    # ── Detector A: consecutive setup losses ──
    if rolling_window_trades:
        recent = rolling_window_trades[-10:]
        if recent and recent[-1]["result"] == "Loss":
            setup = recent[-1].get("setup")
            streak_syms: list[str] = []
            for t in reversed(recent):
                if t.get("setup") == setup and t.get("result") == "Loss":
                    streak_syms.append(t.get("symbol") or "?")
                else:
                    break
            if len(streak_syms) >= 3 and setup:
                streak_syms_quote = ", ".join(streak_syms[::-1])
                arcs.append((10, f"{len(streak_syms)} losses in a row on {setup} ({streak_syms_quote})"))

    # ── Detector B: repeated mistake tag (the last 15 trades) ──
    from collections import Counter
    tag_count: Counter[str] = Counter()
    last_15 = rolling_window_trades[-15:]
    for t in last_15:
        for tag in t.get("mistake_tags") or []:
            tag_count[tag] += 1
    for tag, n in tag_count.most_common(2):
        if n >= 3:
            arcs.append((8, f"the mistake “{coach_words.tag(tag)}” is on {n} of the last {len(last_15)} trades"))

    # ── Detector C: days since last winner ──
    days_back = 0
    seen_winner = False
    for t in reversed(rolling_window_trades):
        if t.get("result") == "Win":
            seen_winner = True
            break
        days_back += 1
    if not seen_winner and days_back >= 3:
        arcs.append((6, f"no winner in the last {days_back} trades"))

    # ── Detector D: cumulative drawdown approach ──
    made = sum(t.get("pnl_dollar") or 0 for t in last_15 if t.get("exit_date"))
    if made <= -1000:
        arcs.append((5, f"the last {len(last_15)} trades lost ${-made:,.0f} together"))

    # ── Detector E: regime-mismatch streak ──
    last_10 = rolling_window_trades[-10:]
    # stored in small letters (regime.classify_regime): asked for in capitals, this run was never found (until 2026-12-30)
    hostile_regimes = [t for t in last_10 if regime_service.regime_id_for(t.get("regime")) in ("orange", "red")]
    if len(hostile_regimes) >= 3:
        arcs.append((4, f"{len(hostile_regimes)} of the last {len(last_10)} trades were taken while the market regime was orange or red"))

    # (Detector F: consecutive discipline-cap breaches — deferred; needs accountSize injection.)

    arcs.sort(key=lambda x: -x[0])
    return [text for _, text in arcs[:3]]
