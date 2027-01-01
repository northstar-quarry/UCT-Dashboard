"""
Compass Chat tool catalog.

Each tool is a dict in TOOLS with:
  - name (str)
  - description (str, used in Anthropic tool definition)
  - input_schema (JSON Schema for args)
  - requires_confirm (bool)
  - executor (callable: user_id, account_id, args, conn -> dict)
  - preview (callable, action tools only)

The orchestrator (coach_chat.py) reads this catalog to assemble the
`tools=` parameter for Anthropic, and dispatches tool calls to the
executor / preview functions.
"""
from __future__ import annotations
import json
import os
import sqlite3
from datetime import datetime, time, timezone, timedelta, date
from typing import Any, Callable

from api.services.auth_db import get_connection
from api.services.placeholder_stop import had_no_stop
from api.services.notebook_flags import flag_on
from api.services.journal_two import accounts as accounts_service
from api.services.journal_two import coach_data_assembler, coach_words
from api.services.journal_two.calendar import et_today
from api.services.journal_two.coach_scope import is_unified
from api.services.journal_two.filters import DAY_SQL
from api.services.journal_two.timeutil import ET, compute_hour_et, compute_trading_day_et


_UNIFIED_REJECT = {
    "ok": False,
    "error": (
        "This action targets one account's settings. "
        "Switch the account selector to a single account, then try again."
    ),
}


def _asks(narration: str, confirm_label: str, *, warnings: list[str] | None = None, elevated: bool = False, **more) -> dict:
    """What the card says that asks the member. A preview with an `error` instead has nothing to ask about: the chat
    gives that answer to Compass, and no card is shown."""
    return {"narration": narration, "contextual_warnings": warnings or [], "confirm_label": confirm_label,
            "elevated": elevated, **more}


def _one_account(preview: Callable[..., dict]) -> Callable[..., dict]:
    """A question about one account's own settings: with "All accounts" chosen there is none to change."""
    def ask(*, account_id, **more) -> dict:
        if is_unified(account_id):
            return {"error": _UNIFIED_REJECT["error"]}
        return preview(account_id=account_id, **more)
    return ask


def _date_from_for_period(period: str) -> str | None:
    period = (period or "").lower()
    today = date.today()
    if period == "today":
        return today.isoformat()
    if period == "week":
        return (today - timedelta(days=7)).isoformat()
    if period == "month":
        return (today - timedelta(days=30)).isoformat()
    if period == "ytd":
        return date(today.year, 1, 1).isoformat()
    return None  # 'all'


def _trades_range_to_iso(days: int) -> tuple[datetime, datetime]:
    """From the New York midnight `days` days ago (0: today alone) to two days from now.

    It begins with a whole day. Until 2026-12-30 it began at this hour, `days` days ago: a trade stored with its date alone counts on
    its whole day, so "how did I do today" would have held yesterday's trades of an account that a file or a broker fills."""
    first = date.fromisoformat(et_today()) - timedelta(days=max(0, int(days)))
    start = datetime.combine(first, time(), ET).astimezone(timezone.utc)
    # End is 48 hours ahead of now so trades logged with same-day or next-day
    # ISO timestamps (e.g. due to timezone offsets) are always captured.
    return start, datetime.now(timezone.utc) + timedelta(days=2)


def _range_said(start: datetime) -> str:
    """The days that were looked at. They end today: the two days more above are slack, not days there can be trades on."""
    return f"{compute_trading_day_et(start.isoformat())} to {et_today()}"


def _exec_list_recent_trades(*, user_id, account_id, args, conn=None) -> dict:
    days = int(args.get("days", 30))
    start, end = _trades_range_to_iso(days)
    trades = coach_data_assembler._trades_in_range(
        conn or get_connection(), user_id, account_id, start, end,
    )
    if args.get("symbol"):
        sym = args["symbol"].upper()
        trades = [t for t in trades if (t.get("symbol") or "").upper() == sym]
    if args.get("setup"):
        trades = [t for t in trades if t.get("setup") == args["setup"]]
    if args.get("result"):
        trades = [t for t in trades if t.get("result") == args["result"]]
    if args.get("regime"):
        # j2_trades.regime holds classify_regime's lowercase ids; the schema offers the
        # member word (YELLOW) and the id spelling (AMBER), so both are mapped to the id
        # before comparing. A value that is neither is compared raw, as it always was.
        from api.services.journal_two import regime as regime_service
        want = regime_service.regime_id_for(args["regime"])
        if want is None:
            trades = [t for t in trades if t.get("regime") == args["regime"]]
        else:
            trades = [t for t in trades
                      if regime_service.regime_id_for(t.get("regime")) == want]
    limit = int(args.get("limit", 100))
    trades = trades[-limit:] if len(trades) > limit else trades
    return {
        "count": len(trades),
        "range": _range_said(start),
        "trades": trades,
    }


def _exec_get_aggregates(*, user_id, account_id, args, conn=None) -> dict:
    period = (args.get("period") or "week").lower()
    today = date.fromisoformat(et_today())
    days_map = {
        "today": 0, "week": 7, "month": 30,
        "ytd": (today - date(today.year, 1, 1)).days,
        "all": 3650,
    }
    days = days_map.get(period, 7)
    start, end = _trades_range_to_iso(days)
    trades = coach_data_assembler._trades_in_range(conn or get_connection(), user_id, account_id, start, end)
    agg = coach_data_assembler._aggregate_trades(trades)
    out = {"aggregates": agg, "period": period, "range": _range_said(start)}
    breakdown_by = args.get("breakdown_by")
    if breakdown_by:
        out["breakdown"] = _breakdown_trades(trades, breakdown_by)
    return out


def _breakdown_trades(trades: list[dict], dimension: str) -> list[dict]:
    buckets: dict[str, list[dict]] = {}
    for t in trades:
        key = _bucket_key(t, dimension)
        if key is None:
            continue
        buckets.setdefault(key, []).append(t)
    out = []
    for k, group in buckets.items():
        # Its `r_count`: the trades avg_r is a mean over (those carrying an r_multiple), so a merge of
        # two buckets can weight avg_r correctly (personal_edge, review M-B).
        out.append({"key": k, **coach_data_assembler._aggregate_trades(group)})
    out.sort(key=lambda b: b.get("net_pnl_dollar") or 0, reverse=True)
    return out


def _weekday(iso) -> str | None:
    """The New York weekday, "Mon". A trade typed with its day only is on that day."""
    day = compute_trading_day_et(iso)
    return ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][date.fromisoformat(day).weekday()] if day else None


def _hour(iso) -> str | None:
    """The New York hour, "09:00". None for a trade typed with its day only: nobody knows its hour."""
    hour = compute_hour_et(iso)
    return None if hour is None else f"{hour:02d}:00"


def _bucket_key(t: dict, dimension: str) -> str | None:
    if dimension == "setup":
        return t.get("setup") or "(no setup)"
    if dimension == "symbol":
        return (t.get("symbol") or "").upper() or None
    if dimension == "regime":
        # the market's regime is recorded for share trades only: an option trade is in no group, not in "none was recorded"
        return None if t.get("option") else t.get("regime") or "(no regime)"
    if dimension == "day_of_week":
        return _weekday(t.get("exit_date"))
    if dimension == "hour":
        return _hour(t.get("exit_date"))
    if dimension == "mistake":
        tags = t.get("mistake_tags") or []
        return tags[0] if tags else None
    if dimension == "emotion":
        tags = t.get("emotion_tags") or []
        return tags[0] if tags else None
    return None


def _exec_get_open_positions(*, user_id, account_id, args, conn=None) -> dict:
    rows = coach_data_assembler._open_positions(conn or get_connection(), user_id, account_id)
    over = [r for r in rows if r.get("expired")]      # held no more: their last day is over, and the member has not ended them yet
    held = [r for r in rows if not r.get("expired")]
    return {"count": len(held), "positions": held, **({"past_their_last_day_and_not_closed_yet": over} if over else {})}


def _exec_get_trader_profile(*, user_id, account_id, args, conn=None) -> dict:
    c = conn or get_connection()
    if is_unified(account_id):
        from api.services.journal_two import unified_coach
        state = unified_coach.get_or_create(c, user_id)
        return {
            "profile_markdown": state["traderProfile"],
            "exists": bool(state["traderProfile"]),
        }
    row = c.execute(
        "SELECT trader_profile FROM j2_accounts WHERE id = ? AND user_id = ?",
        (account_id, user_id),
    ).fetchone()
    if row is None:
        return {"profile_markdown": "", "exists": False}
    return {"profile_markdown": row["trader_profile"] or "", "exists": True}


def _exec_get_recent_recaps(*, user_id, account_id, args, conn=None) -> dict:
    kind = (args.get("kind") or "all").lower()
    limit = int(args.get("limit", 10))
    sql = """SELECT id, account_id, output_type, body, summary, metadata, created_at
             FROM j2_coach_outputs
             WHERE user_id = ? AND account_id = ? AND forgotten = 0 AND body != ''"""
    params: list = [user_id, account_id]
    if kind == "eod":
        sql += " AND output_type = 'eod_recap'"
    elif kind == "weekly":
        sql += " AND output_type = 'weekly_review'"
    elif kind == "all":
        sql += " AND output_type IN ('eod_recap', 'weekly_review')"
    sql += " ORDER BY created_at DESC LIMIT ?"
    params.append(limit)
    c = conn or get_connection()
    rows = c.execute(sql, params).fetchall()
    shares_only = coach_data_assembler.counted_shares_only(c, user_id)
    out = []
    for r in rows:
        try:
            meta = json.loads(r["metadata"]) if r["metadata"] else {}
        except (TypeError, json.JSONDecodeError):
            meta = {}
        out.append({
            "id": r["id"],
            "kind": r["output_type"],
            "day_or_week": meta.get("day") or meta.get("week_start"),
            "summary": r["summary"] or "",
            "body": r["body"] or "",
            **({"counted": "share trades only"} if shares_only(r, meta) else {}),
        })
    return {"count": len(out), "recaps": out}


def _exec_get_account_settings(*, user_id, account_id, args, conn=None) -> dict:
    settings = accounts_service.get_account_settings(user_id, account_id, conn=conn) or {}
    return {"settings": settings}


def _exec_get_setup_stats(*, user_id, account_id, args, conn=None) -> dict:
    days = int(args.get("days", 180))
    start, end = _trades_range_to_iso(days)
    trades = coach_data_assembler._trades_in_range(conn or get_connection(), user_id, account_id, start, end)
    if args.get("setup"):
        trades = [t for t in trades if t.get("setup") == args["setup"]]
    breakdown = _breakdown_trades(trades, "setup")
    return {"setups": [{"setup": b["key"], **{k: v for k, v in b.items() if k != "key"}} for b in breakdown]}


def _exec_find_arcs(*, user_id, account_id, args, conn=None) -> dict:
    lookback = int(args.get("lookback_days", 10))
    start, end = _trades_range_to_iso(lookback)
    trades = coach_data_assembler._trades_in_range(conn or get_connection(), user_id, account_id, start, end)
    arcs = coach_data_assembler._detect_recent_arcs(trades, today_date=end.date())
    return {"arcs": arcs}


def _confidence_for(n: int) -> str:
    """Sample-size confidence: <5 = low, 5-19 = medium, 20+ = high."""
    if n < 5:
        return "low"
    if n < 20:
        return "medium"
    return "high"


def _exec_analyze_time_of_day(*, user_id, account_id, args, conn=None) -> dict:
    days = int(args.get("days", 180))
    start, end = _trades_range_to_iso(days)
    trades = coach_data_assembler._trades_in_range(conn or get_connection(), user_id, account_id, start, end)
    if args.get("setup"):
        trades = [t for t in trades if t.get("setup") == args["setup"]]
    if args.get("symbol"):
        sym = args["symbol"].upper()
        trades = [t for t in trades if (t.get("symbol") or "").upper() == sym]
    buckets: dict[str, list[dict]] = {}
    for t in trades:
        key = _hour(t.get("entry_date"))
        if key is not None:
            buckets.setdefault(key, []).append(t)
    out_buckets = {k: coach_data_assembler._aggregate_trades(v) for k, v in buckets.items()}
    n = sum(len(v) for v in buckets.values())
    return {"buckets": out_buckets, "days": days, "confidence": _confidence_for(n)}


def _exec_analyze_day_of_week(*, user_id, account_id, args, conn=None) -> dict:
    days = int(args.get("days", 180))
    start, end = _trades_range_to_iso(days)
    trades = coach_data_assembler._trades_in_range(conn or get_connection(), user_id, account_id, start, end)
    if args.get("setup"):
        trades = [t for t in trades if t.get("setup") == args["setup"]]
    buckets: dict[str, list[dict]] = {}
    for t in trades:
        key = _weekday(t.get("entry_date"))
        if key is not None:
            buckets.setdefault(key, []).append(t)
    out = {k: coach_data_assembler._aggregate_trades(v) for k, v in buckets.items()}
    n = sum(len(v) for v in buckets.values())
    return {"buckets": out, "days": days, "confidence": _confidence_for(n)}


def _exec_analyze_hold_duration(*, user_id, account_id, args, conn=None) -> dict:
    days = int(args.get("days", 180))
    start, end = _trades_range_to_iso(days)
    trades = coach_data_assembler._trades_in_range(conn or get_connection(), user_id, account_id, start, end)
    if args.get("setup"):
        trades = [t for t in trades if t.get("setup") == args["setup"]]
    winners = [t for t in trades if t.get("result") == "Win"]
    losers = [t for t in trades if t.get("result") == "Loss"]

    def _stats(group: list[dict]) -> dict:
        # an option the broker held before it was connected: how long is not known, and is not 0 days
        holds = sorted(float(t["hold_days"]) for t in group if t.get("hold_days") is not None)
        if not holds:
            return {"count": 0, "avg_days": None, "median_days": None}
        avg = sum(holds) / len(holds)
        median = holds[len(holds) // 2]
        return {"count": len(holds), "avg_days": round(avg, 1), "median_days": round(median, 1)}

    w = _stats(winners)
    l = _stats(losers)
    # Losers held clearly longer than winners, and by more than a day, is the one habit these averages can show. Until 2026-12-30 winners
    # held long beside losers cut fast were "cutting winners short", and losers held 8 days beside winners of the same day were "balanced".
    hint = None
    if w["avg_days"] is not None and l["avg_days"] is not None:
        hint = "holding_losers" if l["avg_days"] > max(w["avg_days"] * 1.5, w["avg_days"] + 1) else "balanced"
    n = w["count"] + l["count"]
    return {"winners": w, "losers": l, "hint": hint, "days": days, "confidence": _confidence_for(n)}


def _exec_analyze_sequence(*, user_id, account_id, args, conn=None) -> dict:
    prior_outcome = args.get("prior_outcome", "Win")
    n = int(args.get("n", 3))
    days = int(args.get("days", 180))
    start, end = _trades_range_to_iso(days)
    trades = coach_data_assembler._trades_in_range(conn or get_connection(), user_id, account_id, start, end)      # oldest first
    # each trade once: one that stands behind three wins was counted three times, and its loss with it (until 2026-12-30)
    places = {j for i, t in enumerate(trades) if t.get("result") == prior_outcome for j in range(i + 1, i + 1 + n)}
    agg = coach_data_assembler._aggregate_trades([t for j, t in enumerate(trades) if j in places])
    trade_count = agg.get("trade_count", 0)
    return {"prior_outcome": prior_outcome, "n": n, **agg, "confidence": _confidence_for(trade_count)}


def _size_fields(is_default: bool) -> dict:
    """The default-size flag + the shared sentence, added to a tool result whose numbers rest on
    the account size (accounts.account_size_of is the one authority)."""
    from api.services.voice_position_sizing import default_size_sentence
    return {"account_size_is_default": bool(is_default),
            "account_size_note": default_size_sentence() if is_default else None}


def _risks(trades: list[dict], account_size: float) -> list[tuple[float, dict]]:
    """Each trade with what it risked to its first stop, in percent of the account. One opened without a stop (a broker's
    import holds its entry price in that place) has no such figure: it is left out, never counted as 0%."""
    out = []
    for t in trades:
        shares, entry, stop = (float(t.get(k) or 0) for k in ("shares", "entry_price", "original_stop"))
        if shares > 0 and not had_no_stop(stop, entry):
            out.append((shares * abs(entry - stop) / account_size * 100.0, t))
    return out


def _exec_analyze_sizing_curve(*, user_id, account_id, args, conn=None) -> dict:
    days = int(args.get("days", 180))
    start, end = _trades_range_to_iso(days)
    trades = coach_data_assembler._trades_in_range(conn or get_connection(), user_id, account_id, start, end)
    settings = accounts_service.get_account_settings(user_id, account_id, conn=conn) or {}
    # No settings (the unified '_all_' scope) or a size of 0 or less is 0 here, as on base, so the
    # curve answers "not configured" instead of bucketing every account on one size (fix round 2).
    account_size, size_is_default = accounts_service.account_size_of(settings)
    if account_size <= 0:
        return {"buckets": [], "note": "account size not configured"}
    rows = _risks(trades, account_size)
    buckets: dict[int, list[dict]] = {}
    for risk_pct, t in rows:
        buckets.setdefault(int(risk_pct // 0.5), []).append(t)
    out = [{"band": f"{n * 0.5:.1f}-{n * 0.5 + 0.5:.1f}%", **coach_data_assembler._aggregate_trades(group)}
           for n, group in sorted(buckets.items())]
    return {"buckets": out, "days": days, "account_size": account_size, "confidence": _confidence_for(len(rows)),
            **_size_fields(size_is_default)}


def _exec_analyze_correlation(*, user_id, account_id, args, conn=None) -> dict:
    positions = coach_data_assembler._open_positions(conn or get_connection(), user_id, account_id)
    open_count = sum(1 for p in positions if not p.get("expired"))
    return {"open_positions_overlap": {"sector": None, "theme": None}, "open_count": open_count,
            "note": "How the open positions overlap by sector or theme is not known here, only how many are open.",
            "confidence": _confidence_for(open_count)}


def _exec_compare_setups(*, user_id, account_id, args, conn=None) -> dict:
    setup_a = args.get("setup_a")
    setup_b = args.get("setup_b")
    days = int(args.get("days", 180))
    start, end = _trades_range_to_iso(days)
    trades = coach_data_assembler._trades_in_range(conn or get_connection(), user_id, account_id, start, end)

    def _stats_for_setup(setup_name: str) -> dict:
        group = [t for t in trades if t.get("setup") == setup_name]
        agg = coach_data_assembler._aggregate_trades(group)
        return {"setup": setup_name, **agg}

    a = _stats_for_setup(setup_a)
    b = _stats_for_setup(setup_b)
    n = a.get("trade_count", 0) + b.get("trade_count", 0)
    return {"setup_a": a, "setup_b": b, "days": days, "confidence": _confidence_for(n)}


def _exec_get_trade_by_id(*, user_id, account_id, args, conn=None) -> dict:
    trade_id = args.get("trade_id")
    if not trade_id:
        return {"error": "trade_id required"}
    c = conn or get_connection()
    row = c.execute(
        """SELECT id, symbol, side, shares, entry_price, exit_price, entry_date, exit_date,
                  original_stop, setup, notes, pnl_dollar, fees, pnl_percent, r_multiple,
                  hold_days, result, mistake_tags, emotion_tags, regime
           FROM j2_trades WHERE id = ? AND user_id = ?""",
        (trade_id, user_id),
    ).fetchone()
    if row is None:
        return {"error": f"trade {trade_id} not found"}
    out = dict(row)
    # Its P&L is what it made after its fees, as in the list of trades (_trades_in_range).
    if out["pnl_dollar"] is not None:
        out["gross_pnl_dollar"] = out["pnl_dollar"]
        out["pnl_dollar"] = out["pnl_dollar"] - (out["fees"] or 0)
    try:
        out["mistake_tags"] = json.loads(out.get("mistake_tags") or "[]")
        out["emotion_tags"] = json.loads(out.get("emotion_tags") or "[]")
    except (TypeError, json.JSONDecodeError):
        pass
    return {"trade": out}


def _record_trade_lesson_preview(*, user_id, account_id, args, conn=None) -> dict:
    lesson = (args.get("lesson") or "").strip()[:1000]
    named = _trade_named(conn, user_id, args.get("trade_id"))
    if named is None:
        return {"error": "trade not found"}
    if not lesson:
        return {"error": "there is no lesson to save"}
    return _asks(f"Add this lesson to the notes of your {named}: “{lesson}”", "Add it")


def _record_trade_lesson_execute(*, user_id, account_id, args, conn=None) -> dict:
    trade_id = args.get("trade_id")
    lesson = (args.get("lesson") or "").strip()
    if not trade_id or not lesson:
        return {"ok": False, "error": "trade_id and lesson required"}
    c = conn or get_connection()
    row = c.execute(
        "SELECT notes FROM j2_trades WHERE id = ? AND user_id = ?",
        (trade_id, user_id),
    ).fetchone()
    if row is None:
        return {"ok": False, "error": "trade not found"}
    prev = (row["notes"] or "").strip()
    lesson = f"Compass lesson, {coach_words.day(et_today())}: {lesson}"
    appended = f"{prev}\n\n{lesson}" if prev else lesson
    c.execute(
        "UPDATE j2_trades SET notes = ? WHERE id = ? AND user_id = ?",
        (appended, trade_id, user_id),
    )
    c.commit()
    return {"ok": True, "summary": "The lesson is in the notes of the trade."}


def _exec_search_conversation(*, user_id, account_id, args, conn=None) -> dict:
    query = (args.get("query") or "").strip()
    limit = int(args.get("limit", 10))
    if not query:
        return {"matches": [], "count": 0}
    c = conn or get_connection()
    # Simple LIKE search on content; case-insensitive
    rows = c.execute(
        """SELECT id, role, content, created_at FROM j2_chat_messages
           WHERE user_id = ? AND account_id = ?
             AND role IN ('user', 'assistant', 'summary')
             AND forgotten = 0
             AND content IS NOT NULL
             AND lower(content) LIKE lower(?)
           ORDER BY created_at DESC LIMIT ?""",
        (user_id, account_id, f"%{query}%", limit),
    ).fetchall()
    out = []
    for r in rows:
        snippet = (r["content"] or "")[:300]
        out.append({"id": r["id"], "role": r["role"], "snippet": snippet, "created_at": r["created_at"]})
    return {"matches": out, "count": len(out), "query": query}


def _exec_check_profile_divergence(*, user_id, account_id, args, conn=None) -> dict:
    """Compare claimed risk-per-trade in profile vs actual recent trades.
    Surfaces drift Compass might want to flag."""
    c = conn or get_connection()
    days = int(args.get("days", 30))
    settings = accounts_service.get_account_settings(user_id, account_id, conn=c) or {}
    claimed_risk_pct = settings.get("maxRiskPerTradePct")
    account_size, size_is_default = accounts_service.account_size_of(settings)
    divergences = []
    if claimed_risk_pct is not None and account_size > 0:
        start, end = _trades_range_to_iso(days)
        trades = coach_data_assembler._trades_in_range(c, user_id, account_id, start, end)
        actual_risk_pcts = [risk for risk, _ in _risks(trades, account_size)]
        if actual_risk_pcts:
            avg_actual = sum(actual_risk_pcts) / len(actual_risk_pcts)
            if avg_actual > float(claimed_risk_pct) * 1.3:
                divergences.append({
                    "field": "risk_per_trade",
                    "claimed": float(claimed_risk_pct),
                    "actual_avg": round(avg_actual, 2),
                    "n_trades": len(actual_risk_pcts),
                    "note": f"Your max risk per trade is {coach_words.number(claimed_risk_pct)}%. Your last {len(actual_risk_pcts)} trades risked {avg_actual:.1f}% on average.",
                })
    return {"divergences": divergences, "checked_days": days, **_size_fields(size_is_default)}


# ── Action tools (preview + execute halves) ──────────────────────────────────


def _trade_named(conn, user_id: str, trade_id) -> str | None:
    """A trade in words, "META trade of December 25"; None when the member has none with this id."""
    row = (conn or get_connection()).execute(
        f"SELECT symbol, {DAY_SQL} AS day FROM j2_trades WHERE id = ? AND user_id = ?", (trade_id, user_id),
    ).fetchone()
    return None if row is None else f"{row['symbol']} trade of {coach_words.day(row['day'])}"


def _tag_trade_preview(*, user_id, account_id, args, conn=None) -> dict:
    named = _trade_named(conn, user_id, args.get("trade_id"))
    if named is None:
        return {"error": "trade not found"}
    pieces = [f"the {kind}{'s' if len(tags) > 1 else ''} {coach_words.quoted(map(coach_words.tag, tags))}"
              for kind, tags in (("mistake", args.get("mistake_tags") or []), ("feeling", args.get("emotion_tags") or [])) if tags]
    if not pieces:
        return {"error": "no tags were given"}
    return _asks(f"Add to your {named}: {' and '.join(pieces)}.", "Add to the trade")


def _tag_trade_execute(*, user_id, account_id, args, conn=None) -> dict:
    trade_id = args.get("trade_id")
    mistake = args.get("mistake_tags") or []
    emotion = args.get("emotion_tags") or []
    c = conn or get_connection()
    row = c.execute(
        "SELECT mistake_tags, emotion_tags FROM j2_trades WHERE id = ? AND user_id = ?",
        (trade_id, user_id),
    ).fetchone()
    if row is None:
        return {"ok": False, "error": "trade not found"}
    try:
        existing_m = json.loads(row["mistake_tags"] or "[]")
    except (TypeError, json.JSONDecodeError):
        existing_m = []
    try:
        existing_e = json.loads(row["emotion_tags"] or "[]")
    except (TypeError, json.JSONDecodeError):
        existing_e = []
    new_m = list(dict.fromkeys(existing_m + mistake))
    new_e = list(dict.fromkeys(existing_e + emotion))
    c.execute(
        "UPDATE j2_trades SET mistake_tags = ?, emotion_tags = ? WHERE id = ? AND user_id = ?",
        (json.dumps(new_m), json.dumps(new_e), trade_id, user_id),
    )
    c.commit()
    return {"ok": True, "summary": f"The trade now has {coach_words.quoted(map(coach_words.tag, [*mistake, *emotion]))}."}


def _set_weekly_focus_preview(*, user_id, account_id, args, conn=None) -> dict:
    text = (args.get("text") or "").strip()[:500]
    if not text:
        return {"error": "there is no focus to set"}
    return _asks(f"Make this your focus for the week: “{text}”", "Set the focus")


def _set_weekly_focus_execute(*, user_id, account_id, args, conn=None) -> dict:
    text = (args.get("text") or "")[:500]
    c = conn or get_connection()
    row = c.execute(
        """SELECT id, metadata FROM j2_coach_outputs
           WHERE user_id = ? AND account_id = ? AND output_type = 'weekly_review' AND forgotten = 0
           ORDER BY created_at DESC LIMIT 1""",
        (user_id, account_id),
    ).fetchone()
    now_iso = datetime.now(timezone.utc).isoformat()
    if row is None:
        import uuid as _uuid
        review_id = str(_uuid.uuid4())
        meta = {"week_start": datetime.now(timezone.utc).date().isoformat(),
                "this_weeks_focus": text, "key_observations": [], **coach_data_assembler.COUNTS_ALL}
        c.execute(
            """INSERT INTO j2_coach_outputs
               (id, user_id, account_id, output_type, body, summary, metadata, forgotten, created_at)
               VALUES (?, ?, ?, 'weekly_review', '', '', ?, 0, ?)""",
            (review_id, user_id, account_id, json.dumps(meta), now_iso),
        )
    else:
        try:
            meta = json.loads(row["metadata"] or "{}")
        except (TypeError, json.JSONDecodeError):
            meta = {}
        meta["this_weeks_focus"] = text
        c.execute(
            "UPDATE j2_coach_outputs SET metadata = ? WHERE id = ?",
            (json.dumps(meta), row["id"]),
        )
    c.commit()
    return {"ok": True, "summary": f"Your focus for the week: “{text}”"}


@_one_account
def _mute_setup_preview(*, user_id, account_id, args, conn=None) -> dict:
    setup = args.get("setup_name")
    if not setup:
        return {"error": "setup_name required"}
    until = args.get("until_date") or (date.today() + timedelta(days=14)).isoformat()
    return _asks(f"Mute {setup} until {coach_words.day(until)}. Until then Compass's check before a trade says no to it.",
                 "Mute it", resolved_args={"setup_name": setup, "until_date": until})


def _mute_setup_execute(*, user_id, account_id, args, conn=None) -> dict:
    if is_unified(account_id):
        return _UNIFIED_REJECT
    setup = args.get("setup_name")
    until = args.get("until_date") or (date.today() + timedelta(days=14)).isoformat()
    c = conn or get_connection()
    row = c.execute("SELECT muted_setups FROM j2_accounts WHERE id = ? AND user_id = ?",
                    (account_id, user_id)).fetchone()
    try:
        current = json.loads(row["muted_setups"]) if row else []
    except (TypeError, json.JSONDecodeError):
        current = []
    current = [m for m in current if m.get("setup_name") != setup]
    current.append({"setup_name": setup, "until_date": until})
    c.execute("UPDATE j2_accounts SET muted_setups = ? WHERE id = ? AND user_id = ?",
              (json.dumps(current), account_id, user_id))
    c.commit()
    return {"ok": True, "summary": f"{setup} is muted until {coach_words.day(until)}."}


@_one_account
def _unmute_setup_preview(*, user_id, account_id, args, conn=None) -> dict:
    setup = args.get("setup_name")
    if not setup:
        return {"error": "setup_name required"}
    return _asks(f"Unmute {setup}: Compass's check before a trade no longer says no to it.", "Unmute it")


def _unmute_setup_execute(*, user_id, account_id, args, conn=None) -> dict:
    if is_unified(account_id):
        return _UNIFIED_REJECT
    setup = args.get("setup_name")
    c = conn or get_connection()
    row = c.execute("SELECT muted_setups FROM j2_accounts WHERE id = ? AND user_id = ?",
                    (account_id, user_id)).fetchone()
    try:
        current = json.loads(row["muted_setups"]) if row else []
    except (TypeError, json.JSONDecodeError):
        current = []
    current = [m for m in current if m.get("setup_name") != setup]
    c.execute("UPDATE j2_accounts SET muted_setups = ? WHERE id = ? AND user_id = ?",
              (json.dumps(current), account_id, user_id))
    c.commit()
    return {"ok": True, "summary": f"{setup} is no longer muted."}


@_one_account
def _set_a_plus_setups_preview(*, user_id, account_id, args, conn=None) -> dict:
    add = coach_words.listed(args.get("add") or [])
    remove = coach_words.listed(args.get("remove") or [])
    if not add and not remove:
        return {"error": "no setup to add or to remove was given"}
    words = (f"Add {add} to your A+ setups and take {remove} off them." if add and remove
             else f"Add {add} to your A+ setups." if add else f"Take {remove} off your A+ setups.")
    return _asks(words, "Change the list")


def _set_a_plus_setups_execute(*, user_id, account_id, args, conn=None) -> dict:
    if is_unified(account_id):
        return _UNIFIED_REJECT
    add = args.get("add") or []
    remove = args.get("remove") or []
    c = conn or get_connection()
    row = c.execute("SELECT a_plus_setups FROM j2_accounts WHERE id = ? AND user_id = ?",
                    (account_id, user_id)).fetchone()
    try:
        current = json.loads(row["a_plus_setups"]) if row else []
    except (TypeError, json.JSONDecodeError):
        current = []
    for s in add:
        if s not in current:
            current.append(s)
    current = [s for s in current if s not in remove]
    c.execute("UPDATE j2_accounts SET a_plus_setups = ? WHERE id = ? AND user_id = ?",
              (json.dumps(current), account_id, user_id))
    c.commit()
    return {"ok": True, "summary": f"Your A+ setups: {', '.join(current)}." if current else "You have no A+ setups now."}


# Mapping from camelCase API field → snake_case j2_accounts column
_DISCIPLINE_FIELD_MAP = {
    "maxRiskPerTradePct": "max_risk_per_trade_pct",
    "dailyLossLimitPct": "daily_loss_limit_pct",
    "coolingOffMinutesAfterLoss": "cooling_off_minutes_after_loss",
    "aPlusRiskMultiplier": "a_plus_risk_multiplier",
}


@_one_account
def _update_discipline_setting_preview(*, user_id, account_id, args, conn=None) -> dict:
    field = args.get("field")
    new_value = args.get("value")
    if field not in _DISCIPLINE_FIELD_MAP or new_value is None:
        return {"error": f"field must be one of {sorted(_DISCIPLINE_FIELD_MAP)}, with a value"}
    settings = accounts_service.get_account_settings(user_id, account_id, conn=conn) or {}
    current = settings.get(field)
    name, now, then = coach_words.setting(field), current is not None and coach_words.setting_value(field, current), coach_words.setting_value(field, new_value)
    if now == then:
        return {"error": f"the {name} is {then} already"}
    warnings: list[str] = []
    loosening = False
    if field in {"maxRiskPerTradePct", "dailyLossLimitPct"} and current is not None and new_value > current:
        loosening = True
    if field == "coolingOffMinutesAfterLoss" and current is not None and new_value < current:
        loosening = True
    if loosening:
        breach_count = _count_recent_breaches(conn or get_connection(), user_id, account_id, field, current, 30)
        if breach_count > 0:
            warnings.append(f"You went over {now} on {breach_count} trade{'' if breach_count == 1 else 's'} in the last 30 days.")
            if accounts_service.account_size_of(settings)[1]:   # the count rests on the default size
                warnings.append(_size_fields(True)["account_size_note"])
        warnings.append("This loosens a limit you set for yourself.")
    return _asks(
        f"Change your {name} from {now} to {then}." if now else f"Set your {name} to {then}.",
        "Yes, shorten it" if loosening and field == "coolingOffMinutesAfterLoss" else "Yes, raise it" if loosening else "Change it" if now else "Set it",
        warnings=warnings, elevated=loosening,
    )


def _count_recent_breaches(conn, user_id, account_id, field, current_value, days) -> int:
    if current_value is None or field != "maxRiskPerTradePct":
        return 0
    start, end = _trades_range_to_iso(days)
    trades = coach_data_assembler._trades_in_range(conn, user_id, account_id, start, end)
    settings = accounts_service.get_account_settings(user_id, account_id, conn=conn) or {}
    account_size, _is_default = accounts_service.account_size_of(settings)
    if account_size <= 0:
        return 0
    return sum(risk > float(current_value) for risk, _ in _risks(trades, account_size))


def _update_discipline_setting_execute(*, user_id, account_id, args, conn=None) -> dict:
    field = args.get("field")
    value = args.get("value")
    if is_unified(account_id):
        return _UNIFIED_REJECT
    if field not in _DISCIPLINE_FIELD_MAP:
        return {"ok": False, "error": f"field must be one of {sorted(_DISCIPLINE_FIELD_MAP.keys())}"}
    column = _DISCIPLINE_FIELD_MAP[field]
    c = conn or get_connection()
    c.execute(f"UPDATE j2_accounts SET {column} = ? WHERE id = ? AND user_id = ?",
              (value, account_id, user_id))
    c.commit()
    return {"ok": True, "summary": f"Your {coach_words.setting(field)} is now {coach_words.setting_value(field, value)}."}


@_one_account
def _schedule_paper_only_day_preview(*, user_id, account_id, args, conn=None) -> dict:
    try:
        d = date.fromisoformat(str(args.get("date"))).isoformat()
    except ValueError:
        return {"error": "date must be a day as YYYY-MM-DD"}
    return _asks(f"Make {coach_words.day(d)} a paper-only day. On that day Compass's check before a trade says no to every live trade.",
                 "Make it paper-only")


def _schedule_paper_only_day_execute(*, user_id, account_id, args, conn=None) -> dict:
    if is_unified(account_id):
        return _UNIFIED_REJECT
    d = args.get("date")
    c = conn or get_connection()
    row = c.execute("SELECT paper_only_days FROM j2_accounts WHERE id = ? AND user_id = ?",
                    (account_id, user_id)).fetchone()
    try:
        current = json.loads(row["paper_only_days"]) if row else []
    except (TypeError, json.JSONDecodeError):
        current = []
    current = [x for x in current if x.get("date") != d]
    current.append({"date": d, "reason": "compass_chat"})
    c.execute("UPDATE j2_accounts SET paper_only_days = ? WHERE id = ? AND user_id = ?",
              (json.dumps(current), account_id, user_id))
    c.commit()
    return {"ok": True, "summary": f"{coach_words.day(d)} is a paper-only day."}


# ── Pattern Engine bridge (text mode) ────────────────────────────────────────
# Read access to the 50-detector pattern engine. Same logic as the voice
# tools in voice_tool_impls.py (the bridge ones); duplicated here because
# the Compass Chat text path uses its own tool catalog. Detection runs on
# the background universe-scan job; these tools just query the fresh
# pattern_detections table.


def _pattern_pe_load() -> None:
    try:
        import api.routers.patterns  # noqa: F401
    except Exception:  # noqa: BLE001
        pass


def _pattern_name(pid: str) -> str:
    try:
        from api.routers.patterns import _PATTERN_METADATA
        return _PATTERN_METADATA.get(pid, {}).get(
            "name", pid.replace("_", " ").title())
    except Exception:
        return pid.replace("_", " ").title()


def _exec_find_patterns_on_ticker(*, user_id, account_id, args, conn=None) -> dict:
    _pattern_pe_load()
    sym = (args.get("symbol") or "").strip().upper()
    if not sym:
        return {"ok": False, "error": "symbol required"}
    tf = (args.get("tf") or "D").strip().upper()
    min_conf = float(args.get("min_conf") or 50)
    min_conf = max(0.0, min(100.0, min_conf))
    try:
        from api.services.pattern_engine import memory as _pe_memory
        rows = _pe_memory.get_active_detections(sym=sym, tf=tf, min_conf=min_conf)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": str(e)}
    top = sorted(rows, key=lambda r: r.get("confidence") or 0, reverse=True)[:5]
    return {"ok": True, "symbol": sym, "tf": tf, "count": len(rows),
            "detections": [{
                "id": r.get("id"), "pattern_id": r.get("pattern_id"),
                "pattern_name": _pattern_name(r.get("pattern_id") or ""),
                "confidence": r.get("confidence"), "direction": r.get("direction"),
                "status": r.get("status"), "levels": r.get("levels") or {},
                "detected_at": r.get("detected_at"),
            } for r in top]}


def _exec_scan_active_patterns(*, user_id, account_id, args, conn=None) -> dict:
    _pattern_pe_load()
    import time as _t, json as _j
    pattern_ids = [t.strip() for t in (args.get("types") or "").split(",") if t.strip()] or None
    tf = (args.get("tf") or "D").strip().upper()
    min_conf = max(50.0, min(100.0, float(args.get("min_conf") or 70)))
    cat = (args.get("category") or "").strip().lower() or None
    cap = max(1, min(200, int(args.get("limit") or 20)))
    recent_cutoff = int(_t.time()) - 7 * 24 * 60 * 60

    # Pattern tables live in their own DB (pattern_db), never the caller's
    # auth.db connection — ignore `conn` here.
    from api.services.pattern_engine.pattern_db import get_connection as _pattern_conn
    # The unary `+` keeps status/tf/pattern_id/category out of index selection: SQLite then walks
    # idx_pd_detected over the 7-day window, not every active row ever stored (`pattern_join`).
    sql = """SELECT id, sym, tf, pattern_id, category, direction, confidence,
                    status, levels_json, detected_at
               FROM pattern_detections
              WHERE +tf = ? AND +status IN ('forming','ready','triggered')
                AND confidence >= ? AND detected_at >= ?"""
    params: list = [tf, min_conf, recent_cutoff]
    if pattern_ids:
        sql += f" AND +pattern_id IN ({','.join('?' * len(pattern_ids))})"
        params.extend(pattern_ids)
    if cat:
        sql += " AND +category = ?"
        params.append(cat)
    # ⛔ internal/admin-only detectors never reach a Compass caller.
    from api.services.pattern_engine.detectors.registry import INTERNAL_PATTERN_IDS
    _internal = sorted(INTERNAL_PATTERN_IDS)
    sql += f" AND pattern_id NOT IN ({','.join('?' * len(_internal))})"
    params.extend(_internal)
    sql += " ORDER BY detected_at DESC, confidence DESC LIMIT ?"
    params.append(cap)
    c = _pattern_conn()
    try:
        rows = c.execute(sql, params).fetchall()
    finally:
        c.close()
    out = []
    for r in rows:
        try:
            lvls = _j.loads(r["levels_json"] or "{}")
        except Exception:
            lvls = {}
        out.append({
            "id": r["id"], "sym": r["sym"], "tf": r["tf"],
            "pattern_id": r["pattern_id"],
            "pattern_name": _pattern_name(r["pattern_id"]),
            "category": r["category"], "direction": r["direction"],
            "confidence": r["confidence"], "status": r["status"],
            "levels": {"entry": lvls.get("entry"), "stop": lvls.get("stop"),
                       "target": lvls.get("target_primary")},
            "detected_at": r["detected_at"],
        })
    return {"ok": True, "count": len(out), "detections": out,
            "filters": {"types": pattern_ids, "tf": tf, "min_conf": min_conf,
                        "category": cat, "limit": cap}}


def _exec_list_pattern_types(*, user_id, account_id, args, conn=None) -> dict:
    _pattern_pe_load()
    cat = (args.get("category") or "").strip().lower() or None
    try:
        from api.services.pattern_engine.detectors.registry import list_public_pattern_ids
        from api.routers.patterns import _PATTERN_METADATA
        ids = list_public_pattern_ids()  # internal/admin-only ids never listed
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": str(e)}
    items = []
    for pid in ids:
        meta = _PATTERN_METADATA.get(pid, {})
        item_cat = (meta.get("category") or "uncategorized").lower()
        if cat and item_cat != cat:
            continue
        items.append({
            "id": pid,
            "name": meta.get("name", pid.replace("_", " ").title()),
            "category": item_cat,
            "direction": (meta.get("direction") or "neutral").lower(),
        })
    by_cat: dict[str, int] = {}
    for it in items:
        by_cat[it["category"]] = by_cat.get(it["category"], 0) + 1
    return {"ok": True, "count": len(items), "patterns": items,
            "by_category": by_cat}


# Built as a plain dict under its own name, then wrapped ONCE at the end of the
# module (`TOOLS = _GatedToolRegistry(...)`): rebinding `TOOLS` itself made the
# master deploy gate's tests/test_no_shadowed_definitions.py red.
_TOOLS_UNGATED: dict[str, dict[str, Any]] = {
    "list_recent_trades": {
        "name": "list_recent_trades",
        "description": "Fetch closed trades from the journal, optionally filtered by days, symbol, setup, result, or regime.",
        "requires_confirm": False,
        "executor": _exec_list_recent_trades,
        "input_schema": {
            "type": "object",
            "properties": {
                "days": {"type": "integer", "default": 30, "minimum": 0, "maximum": 365,
                         "description": "How many days back, in whole New York days. 0 is today alone."},
                "symbol": {"type": "string"},
                "setup": {"type": "string"},
                "result": {"type": "string", "enum": ["Win", "Loss", "BE"]},
                # AMBER stays LAST as a back-compat alias of YELLOW (the stored id's
                # spelling): the executor maps both to the same rows.
                "regime": {"type": "string", "enum": ["GREEN", "YELLOW", "ORANGE", "RED", "AMBER"],
                           "description": "Exposure tier at entry. Use YELLOW for the 50-89 tier; "
                                          "its stored id `amber` is accepted as the same tier."},
                "limit": {"type": "integer", "default": 100, "maximum": 500},
            },
        },
    },
    "get_aggregates": {
        "name": "get_aggregates",
        "description": "Compute aggregate stats for a period, optionally with a breakdown by dimension.",
        "requires_confirm": False,
        "executor": _exec_get_aggregates,
        "input_schema": {
            "type": "object",
            "properties": {
                "period": {"type": "string", "enum": ["today", "week", "month", "ytd", "all"], "default": "week"},
                "breakdown_by": {"type": "string", "enum": ["setup", "symbol", "regime", "day_of_week", "hour", "mistake", "emotion"]},
            },
        },
    },
    "get_open_positions": {
        "name": "get_open_positions",
        "description": "List currently open positions (overnight bets): share positions, and option trades (`option` says what kind; `expired`: its last day is over and it is held no more, only not closed in the journal yet).",
        "requires_confirm": False,
        "executor": _exec_get_open_positions,
        "input_schema": {"type": "object", "properties": {}},
    },
    "get_trader_profile": {
        "name": "get_trader_profile",
        "description": "Read the markdown Trader Profile for the current account.",
        "requires_confirm": False,
        "executor": _exec_get_trader_profile,
        "input_schema": {"type": "object", "properties": {}},
    },
    "get_recent_recaps": {
        "name": "get_recent_recaps",
        "description": "Fetch recent Compass recaps (EOD daily and/or Weekly Review).",
        "requires_confirm": False,
        "executor": _exec_get_recent_recaps,
        "input_schema": {
            "type": "object",
            "properties": {
                "kind": {"type": "string", "enum": ["eod", "weekly", "all"], "default": "all"},
                "limit": {"type": "integer", "default": 10, "maximum": 50},
            },
        },
    },
    "get_account_settings": {
        "name": "get_account_settings",
        "description": "Fetch the account's discipline + sizing settings.",
        "requires_confirm": False,
        "executor": _exec_get_account_settings,
        "input_schema": {"type": "object", "properties": {}},
    },
    "get_setup_stats": {
        "name": "get_setup_stats",
        "description": "Per-setup performance breakdown over a lookback window.",
        "requires_confirm": False,
        "executor": _exec_get_setup_stats,
        "input_schema": {
            "type": "object",
            "properties": {
                "setup": {"type": "string"},
                "days": {"type": "integer", "default": 180, "minimum": 7, "maximum": 730},
            },
        },
    },
    "find_arcs": {
        "name": "find_arcs",
        "description": "Run multi-day arc detectors and return non-empty arcs.",
        "requires_confirm": False,
        "executor": _exec_find_arcs,
        "input_schema": {
            "type": "object",
            "properties": {"lookback_days": {"type": "integer", "default": 10, "minimum": 5, "maximum": 30}},
        },
    },
}

_TOOLS_UNGATED.update({
    "analyze_time_of_day": {
        "name": "analyze_time_of_day",
        "description": "Bucket trades by hour-of-entry (ET) and return per-hour win rate and R.",
        "requires_confirm": False,
        "executor": _exec_analyze_time_of_day,
        "input_schema": {
            "type": "object",
            "properties": {
                "setup": {"type": "string"},
                "symbol": {"type": "string"},
                "days": {"type": "integer", "default": 180, "minimum": 7, "maximum": 730},
            },
        },
    },
    "analyze_day_of_week": {
        "name": "analyze_day_of_week",
        "description": "Bucket trades by weekday (Mon–Sun) and return per-day win rate and R.",
        "requires_confirm": False,
        "executor": _exec_analyze_day_of_week,
        "input_schema": {
            "type": "object",
            "properties": {
                "setup": {"type": "string"},
                "days": {"type": "integer", "default": 180, "minimum": 7, "maximum": 730},
            },
        },
    },
    "analyze_hold_duration": {
        "name": "analyze_hold_duration",
        "description": "Compare how long winners and losers were held. `hint` is holding_losers when losers were held clearly longer than winners, else balanced.",
        "requires_confirm": False,
        "executor": _exec_analyze_hold_duration,
        "input_schema": {
            "type": "object",
            "properties": {
                "setup": {"type": "string"},
                "days": {"type": "integer", "default": 180, "minimum": 7, "maximum": 730},
            },
        },
    },
    "analyze_sequence": {
        "name": "analyze_sequence",
        "description": "Aggregate the trades that came within N trades after a Win (or Loss), each counted once — reveals revenge-trading or overconfidence patterns.",
        "requires_confirm": False,
        "executor": _exec_analyze_sequence,
        "input_schema": {
            "type": "object",
            "properties": {
                "prior_outcome": {"type": "string", "enum": ["Win", "Loss"]},
                "n": {"type": "integer", "default": 3, "minimum": 1, "maximum": 10},
                "days": {"type": "integer", "default": 180},
            },
            "required": ["prior_outcome"],
        },
    },
    "analyze_sizing_curve": {
        "name": "analyze_sizing_curve",
        "description": "Bucket trades by per-trade risk % and return P&L by bucket. Reveals optimal position-size band.",
        "requires_confirm": False,
        "executor": _exec_analyze_sizing_curve,
        "input_schema": {
            "type": "object",
            "properties": {"days": {"type": "integer", "default": 180}},
        },
    },
    "analyze_correlation": {
        "name": "analyze_correlation",
        "description": "Inspect open-position correlations (sector / theme overlap). v1 returns counts only.",
        "requires_confirm": False,
        "executor": _exec_analyze_correlation,
        "input_schema": {"type": "object", "properties": {}},
    },
    "compare_setups": {
        "name": "compare_setups",
        "description": "Side-by-side stats for two named setups.",
        "requires_confirm": False,
        "executor": _exec_compare_setups,
        "input_schema": {
            "type": "object",
            "properties": {
                "setup_a": {"type": "string"},
                "setup_b": {"type": "string"},
                "days": {"type": "integer", "default": 180},
            },
            "required": ["setup_a", "setup_b"],
        },
    },
})

# ── Onboarding tools ────────────────────────────────────────────────────────


_ONBOARDING_CATEGORIES = (
    "identity", "account", "style", "setups", "sizing",
    "strengths", "weaknesses", "psychology", "process", "goals",
)


def _get_current_session_id(conn, user_id: str, account_id: str) -> str | None:
    row = conn.execute(
        "SELECT onboarding_session_id FROM j2_accounts WHERE id = ? AND user_id = ?",
        (account_id, user_id),
    ).fetchone()
    if row is None:
        return None
    return row["onboarding_session_id"]


def _exec_get_onboarding_progress(*, user_id, account_id, args, conn=None) -> dict:
    c = conn or get_connection()
    sid = _get_current_session_id(c, user_id, account_id)
    if sid is None:
        return {
            "session_id": None,
            "started_at": None,
            "questions_asked": 0,
            "categories_covered": [],
            "categories_remaining": list(_ONBOARDING_CATEGORIES),
        }
    rows = c.execute(
        """SELECT category, asked_at FROM j2_onboarding_responses
           WHERE user_id = ? AND account_id = ? AND session_id = ?
           ORDER BY asked_at ASC""",
        (user_id, account_id, sid),
    ).fetchall()
    covered: list[str] = []
    seen: set[str] = set()
    for r in rows:
        if r["category"] not in seen:
            seen.add(r["category"])
            covered.append(r["category"])
    remaining = [cat for cat in _ONBOARDING_CATEGORIES if cat not in seen]
    started_at = rows[0]["asked_at"] if rows else None
    return {
        "session_id": sid,
        "started_at": started_at,
        "questions_asked": len(rows),
        "categories_covered": covered,
        "categories_remaining": remaining,
    }


def _exec_record_onboarding_answer(*, user_id, account_id, args, conn=None) -> dict:
    import uuid as _uuid
    category = args.get("category")
    question = (args.get("question") or "").strip()
    answer = (args.get("answer") or "").strip()
    if category not in _ONBOARDING_CATEGORIES:
        return {"ok": False, "error": f"unknown category: {category}"}
    if not question or not answer:
        return {"ok": False, "error": "question and answer required"}
    c = conn or get_connection()
    sid = _get_current_session_id(c, user_id, account_id)
    if sid is None:
        return {"ok": False, "error": "no active onboarding session"}
    c.execute(
        """INSERT INTO j2_onboarding_responses
           (id, user_id, account_id, session_id, category, question, answer, asked_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
        (str(_uuid.uuid4()), user_id, account_id, sid, category,
         question, answer, datetime.now(timezone.utc).isoformat()),
    )
    c.commit()
    return {"ok": True, "summary": f"Logged {category} answer."}


_TOOLS_UNGATED.update({
    "get_onboarding_progress": {
        "name": "get_onboarding_progress",
        "description": "Returns which onboarding categories have been answered in the current session and how many questions have been asked.",
        "requires_confirm": False,
        "executor": _exec_get_onboarding_progress,
        "input_schema": {"type": "object", "properties": {}},
    },
    "record_onboarding_answer": {
        "name": "record_onboarding_answer",
        "description": "Record a question + the trader's answer to the onboarding archive. Silent write — does NOT require user confirmation. Call this after each substantive answer.",
        "requires_confirm": False,
        "executor": _exec_record_onboarding_answer,
        "input_schema": {
            "type": "object",
            "properties": {
                "category": {"type": "string", "enum": list(_ONBOARDING_CATEGORIES)},
                "question": {"type": "string"},
                "answer": {"type": "string"},
            },
            "required": ["category", "question", "answer"],
        },
    },
})

_TOOLS_UNGATED.update({
    "tag_trade": {
        "name": "tag_trade",
        "description": "Append mistake and/or emotion tags to a closed trade. Requires the trade id.",
        "requires_confirm": True,
        "executor": _tag_trade_execute, "preview": _tag_trade_preview,
        "input_schema": {
            "type": "object",
            "properties": {
                "trade_id": {"type": "string"},
                "mistake_tags": {"type": "array", "items": {"type": "string"}},
                "emotion_tags": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["trade_id"],
        },
    },
    "set_weekly_focus": {
        "name": "set_weekly_focus",
        "description": "Set this week's focus — a short directive the next Weekly Review reads back.",
        "requires_confirm": True,
        "executor": _set_weekly_focus_execute, "preview": _set_weekly_focus_preview,
        "input_schema": {
            "type": "object",
            "properties": {"text": {"type": "string", "maxLength": 500}},
            "required": ["text"],
        },
    },
    "mute_setup": {
        "name": "mute_setup",
        "description": "Mute a setup for a period — Pre-Trade Verdict will reject entries.",
        "requires_confirm": True,
        "executor": _mute_setup_execute, "preview": _mute_setup_preview,
        "input_schema": {
            "type": "object",
            "properties": {
                "setup_name": {"type": "string"},
                "until_date": {"type": "string", "format": "date"},
            },
            "required": ["setup_name"],
        },
    },
    "unmute_setup": {
        "name": "unmute_setup",
        "description": "Remove a setup from the muted list.",
        "requires_confirm": True,
        "executor": _unmute_setup_execute, "preview": _unmute_setup_preview,
        "input_schema": {
            "type": "object",
            "properties": {"setup_name": {"type": "string"}},
            "required": ["setup_name"],
        },
    },
    "set_a_plus_setups": {
        "name": "set_a_plus_setups",
        "description": "Add or remove setups from the A+ whitelist.",
        "requires_confirm": True,
        "executor": _set_a_plus_setups_execute, "preview": _set_a_plus_setups_preview,
        "input_schema": {
            "type": "object",
            "properties": {
                "add": {"type": "array", "items": {"type": "string"}},
                "remove": {"type": "array", "items": {"type": "string"}},
            },
        },
    },
    "update_discipline_setting": {
        "name": "update_discipline_setting",
        "description": "Update one of: maxRiskPerTradePct, dailyLossLimitPct, coolingOffMinutesAfterLoss, aPlusRiskMultiplier. Loosening triggers elevated warning with breach data.",
        "requires_confirm": True,
        "executor": _update_discipline_setting_execute, "preview": _update_discipline_setting_preview,
        "input_schema": {
            "type": "object",
            "properties": {
                "field": {"type": "string", "enum": ["maxRiskPerTradePct", "dailyLossLimitPct", "coolingOffMinutesAfterLoss", "aPlusRiskMultiplier"]},
                "value": {"type": "number"},
            },
            "required": ["field", "value"],
        },
    },
    "schedule_paper_only_day": {
        "name": "schedule_paper_only_day",
        "description": "Mark a date as paper-only. Pre-Trade Verdict will reject live entries on that day.",
        "requires_confirm": True,
        "executor": _schedule_paper_only_day_execute, "preview": _schedule_paper_only_day_preview,
        "input_schema": {
            "type": "object",
            "properties": {"date": {"type": "string", "format": "date"}},
            "required": ["date"],
        },
    },
})


@_one_account
def _propose_account_settings_preview(*, user_id, account_id, args, conn=None) -> dict:
    limits = [f"{'the' if field == 'coolingOffMinutesAfterLoss' else 'your'} {coach_words.setting(field)} to {coach_words.setting_value(field, args[field])}"
              for field in ("maxRiskPerTradePct", "dailyLossLimitPct", "coolingOffMinutesAfterLoss") if args.get(field) is not None]
    said = ([f"Set {coach_words.listed(limits)}."] if limits else [])
    if args.get("aPlusSetups"):
        said.append(f"Your A+ setups: {coach_words.listed(args['aPlusSetups'])}.")
    if not said:
        return {"error": "no settings were given"}
    return _asks(" ".join(said), "Save these settings")


def _propose_account_settings_execute(*, user_id, account_id, args, conn=None) -> dict:
    if is_unified(account_id):
        return _UNIFIED_REJECT
    c = conn or get_connection()
    field_map = {
        "maxRiskPerTradePct": "max_risk_per_trade_pct",
        "dailyLossLimitPct": "daily_loss_limit_pct",
        "coolingOffMinutesAfterLoss": "cooling_off_minutes_after_loss",
    }
    updates = []
    values: list = []
    for camel, snake in field_map.items():
        if camel in args and args[camel] is not None:
            updates.append(f"{snake} = ?")
            values.append(args[camel])
    if args.get("aPlusSetups"):
        updates.append("a_plus_setups = ?")
        values.append(json.dumps(args["aPlusSetups"]))
    if not updates:
        return {"ok": False, "error": "no fields supplied"}
    values.extend([account_id, user_id])
    c.execute(
        f"UPDATE j2_accounts SET {', '.join(updates)} WHERE id = ? AND user_id = ?",
        values,
    )
    c.commit()
    return {"ok": True, "summary": "Your settings are saved."}


def _complete_onboarding_preview(*, user_id, account_id, args, conn=None) -> dict:
    profile = (args.get("trader_profile") or "").strip()
    focus = (args.get("this_weeks_focus") or "").strip()
    if not profile:
        return {"error": "trader_profile is required"}
    return _asks("Save this as your profile, what Compass knows about you." + (f" Your focus for the week: “{focus}”" if focus else ""),
                 "Save it", profile=profile)


def _complete_onboarding_execute(*, user_id, account_id, args, conn=None) -> dict:
    profile = args.get("trader_profile") or ""
    focus = (args.get("this_weeks_focus") or "").strip()
    if not profile.strip():
        return {"ok": False, "error": "trader_profile is required"}
    c = conn or get_connection()
    if is_unified(account_id):
        from api.services.journal_two import unified_coach
        unified_coach.update_state(
            c, user_id,
            trader_profile=profile, onboarded=True, onboarding_mode=False,
        )
    else:
        c.execute(
            """UPDATE j2_accounts
               SET trader_profile = ?, onboarded = 1, onboarding_mode = 0
               WHERE id = ? AND user_id = ?""",
            (profile, account_id, user_id),
        )
    if focus:
        # Reuse the existing set_weekly_focus executor for consistency.
        _set_weekly_focus_execute(user_id=user_id, account_id=account_id,
                                  args={"text": focus}, conn=c)
    c.commit()
    return {"ok": True, "summary": "Your profile is saved."}


_TOOLS_UNGATED.update({
    "get_trade_by_id": {
        "name": "get_trade_by_id",
        "description": "Fetch one specific trade by its id. Use this when the user references a specific trade or you want full details after listing.",
        "requires_confirm": False,
        "executor": _exec_get_trade_by_id,
        "input_schema": {
            "type": "object",
            "properties": {"trade_id": {"type": "string"}},
            "required": ["trade_id"],
        },
    },
    "record_trade_lesson": {
        "name": "record_trade_lesson",
        "description": "Append a coaching lesson to a specific trade's notes field. Use this when the user wants to capture an insight about a specific trade for future review.",
        "requires_confirm": True,
        "executor": _record_trade_lesson_execute,
        "preview": _record_trade_lesson_preview,
        "input_schema": {
            "type": "object",
            "properties": {
                "trade_id": {"type": "string"},
                "lesson": {"type": "string", "maxLength": 1000},
            },
            "required": ["trade_id", "lesson"],
        },
    },
    "search_conversation": {
        "name": "search_conversation",
        "description": "Search your past chat messages for keywords. Useful when the user asks 'what did we discuss about X last week' or you need to recall an earlier commitment.",
        "requires_confirm": False,
        "executor": _exec_search_conversation,
        "input_schema": {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "limit": {"type": "integer", "default": 10, "maximum": 50},
            },
            "required": ["query"],
        },
    },
    "check_profile_divergence": {
        "name": "check_profile_divergence",
        "description": "Compare what the trader's profile claims about their style/rules vs what their actual recent trades show. Surfaces drift Compass should flag to the trader.",
        "requires_confirm": False,
        "executor": _exec_check_profile_divergence,
        "input_schema": {
            "type": "object",
            "properties": {"days": {"type": "integer", "default": 30, "minimum": 7, "maximum": 180}},
        },
    },
})

def _exec_list_pending_profile_suggestions(*, user_id, account_id, args, conn=None) -> dict:
    from api.services.journal_two import profile_suggestions as ps
    return ps.list_pending(user_id=user_id, account_id=account_id, conn=conn)


def _update_trader_profile_preview(*, user_id, account_id, args, conn=None) -> dict:
    new_profile = (args.get("trader_profile") or "").strip()
    if not new_profile:
        return {"error": "trader_profile required"}
    return _asks("Save this as your profile, in place of what Compass knows about you now.", "Save it", profile=new_profile)


def _update_trader_profile_execute(*, user_id, account_id, args, conn=None) -> dict:
    new_profile = (args.get("trader_profile") or "").strip()
    if not new_profile:
        return {"ok": False, "error": "trader_profile required"}
    c = conn or get_connection()
    if is_unified(account_id):
        from api.services.journal_two import unified_coach
        unified_coach.update_state(c, user_id, trader_profile=new_profile)
        return {"ok": True, "summary": "Your profile is saved."}
    c.execute(
        "UPDATE j2_accounts SET trader_profile = ? WHERE id = ? AND user_id = ?",
        (new_profile, account_id, user_id),
    )
    c.commit()
    return {"ok": True, "summary": "Your profile is saved."}


def _resolve_profile_suggestion_preview(*, user_id, account_id, args, conn=None) -> dict:
    from api.services.journal_two import profile_suggestions as ps
    said = next((s for s in ps.list_pending(user_id=user_id, account_id=account_id, conn=conn)["suggestions"]
                 if s["id"] == args.get("suggestion_id")), None)
    if said is None:
        return {"error": "suggestion not found"}
    return _asks(f"Take this off the list of what Compass wants to ask you: {ps.for_the_member(said)}", "Take it off")


def _resolve_profile_suggestion_execute(*, user_id, account_id, args, conn=None) -> dict:
    sid = args.get("suggestion_id")
    if not sid:
        return {"ok": False, "error": "suggestion_id required"}
    from api.services.journal_two import profile_suggestions as ps
    n = ps.resolve_suggestion(sid, user_id=user_id, conn=conn)
    if n == 0:
        return {"ok": False, "error": "suggestion not found"}
    return {"ok": True, "summary": "It is off the list."}


_TOOLS_UNGATED.update({
    "list_pending_profile_suggestions": {
        "name": "list_pending_profile_suggestions",
        "description": "List pending profile-refinement suggestions auto-created when the trader marked a recap unhelpful. Use this at the start of a chat turn to see if there's accumulated feedback to address.",
        "requires_confirm": False,
        "executor": _exec_list_pending_profile_suggestions,
        "input_schema": {"type": "object", "properties": {}},
    },
    "update_trader_profile": {
        "name": "update_trader_profile",
        "description": "Save a refined Trader Profile. Use this AFTER the trader has confirmed the new profile content in chat. The user gets a Confirm card to review the change.",
        "requires_confirm": True,
        "executor": _update_trader_profile_execute,
        "preview": _update_trader_profile_preview,
        "input_schema": {
            "type": "object",
            "properties": {"trader_profile": {"type": "string"}},
            "required": ["trader_profile"],
        },
    },
    "resolve_profile_suggestion": {
        "name": "resolve_profile_suggestion",
        "description": "Mark a profile suggestion as resolved (used after Compass has discussed it with the trader and applied any update_trader_profile changes).",
        "requires_confirm": True,
        "executor": _resolve_profile_suggestion_execute,
        "preview": _resolve_profile_suggestion_preview,
        "input_schema": {
            "type": "object",
            "properties": {"suggestion_id": {"type": "string"}},
            "required": ["suggestion_id"],
        },
    },
})


def _exec_pre_trade_verdict(*, user_id, account_id, args, conn=None) -> dict:
    from api.services.journal_two import pre_trade_verdict as ptv
    return ptv.generate_verdict(
        user_id=user_id, account_id=account_id, params=args, conn=conn,
    )


_TOOLS_UNGATED.update({
    "pre_trade_verdict": {
        "name": "pre_trade_verdict",
        "description": "Run a pre-trade verdict on a proposed trade. Returns GO/HOLD/SKIP + paragraph + factors. Use this when the trader asks 'can I take this trade?' or similar.",
        "requires_confirm": False,
        "executor": _exec_pre_trade_verdict,
        "input_schema": {
            "type": "object",
            "properties": {
                "symbol": {"type": "string"},
                "side": {"type": "string", "enum": ["Long", "Short"]},
                "shares": {"type": "number"},
                "entry_price": {"type": "number"},
                "stop_price": {"type": "number"},
                "target_price": {"type": "number"},
                "setup": {"type": "string"},
            },
            "required": ["symbol", "side", "shares", "entry_price", "stop_price"],
        },
    },
})

def _exec_check_active_interventions(*, user_id, account_id, args, conn=None) -> dict:
    from api.services.journal_two import interventions as iv
    return {"interventions": iv.evaluate_interventions(
        user_id=user_id, account_id=account_id, conn=conn,
    )}


_TOOLS_UNGATED.update({
    "check_active_interventions": {
        "name": "check_active_interventions",
        "description": "Check which Compass intervention rules are currently active (e.g., rapid_fire_trading, daily_loss_approach, loss_streak, cooling_off_active). Use this at the start of a turn when the trader seems to be making decisions under pressure or asks 'should I take this?'.",
        "requires_confirm": False,
        "executor": _exec_check_active_interventions,
        "input_schema": {"type": "object", "properties": {}},
    },
})

_TOOLS_UNGATED.update({
    "propose_account_settings": {
        "name": "propose_account_settings",
        "description": "Propose initial discipline settings (max risk, daily loss limit, cooling-off, A+ setups) inferred from interview answers. Trader sees a preview card; one Confirm applies all supplied fields atomically.",
        "requires_confirm": True,
        "executor": _propose_account_settings_execute,
        "preview": _propose_account_settings_preview,
        "input_schema": {
            "type": "object",
            "properties": {
                "maxRiskPerTradePct": {"type": "number"},
                "dailyLossLimitPct": {"type": "number"},
                "coolingOffMinutesAfterLoss": {"type": "integer"},
                "aPlusSetups": {"type": "array", "items": {"type": "string"}},
            },
        },
    },
    "complete_onboarding": {
        "name": "complete_onboarding",
        "description": "Finalize the onboarding interview. Writes the trader_profile markdown, sets onboarded=1, exits onboarding_mode, optionally seeds this_weeks_focus.",
        "requires_confirm": True,
        "executor": _complete_onboarding_execute,
        "preview": _complete_onboarding_preview,
        "input_schema": {
            "type": "object",
            "properties": {
                "trader_profile": {"type": "string"},
                "this_weeks_focus": {"type": "string"},
            },
            "required": ["trader_profile"],
        },
    },
    "find_patterns_on_ticker": {
        "name": "find_patterns_on_ticker",
        "description": "Active chart patterns currently detected on a single ticker (Bull Flag, VCP, High Tight Flag, Cup & Handle, candlestick reversals, etc.) with confidence, direction, status, and entry/stop/target levels. Use when the trader asks 'is NVDA in a bull flag?', 'what patterns on TSLA?', 'show me setups on AAPL'.",
        "requires_confirm": False,
        "executor": _exec_find_patterns_on_ticker,
        "input_schema": {
            "type": "object",
            "properties": {
                "symbol": {"type": "string", "description": "Ticker, e.g. NVDA."},
                "tf": {"type": "string", "description": "Timeframe: D, W, 60, 30, 15, 5. Default D."},
                "min_conf": {"type": "number", "description": "Minimum confidence 0-100. Default 50."},
            },
            "required": ["symbol"],
        },
    },
    "scan_active_patterns": {
        "name": "scan_active_patterns",
        "description": "Universe scan — what chart patterns have fired across the market in the last 7 days. Filter by pattern types, timeframe, confidence floor, or category (classical/candlestick/uct/structure). Use when the trader asks 'what flags fired today?', 'show me VCPs', 'any breakouts setting up?'.",
        "requires_confirm": False,
        "executor": _exec_scan_active_patterns,
        "input_schema": {
            "type": "object",
            "properties": {
                "types": {"type": "string", "description": "Comma-separated pattern_ids (e.g. 'bull_flag,vcp')."},
                "tf": {"type": "string", "description": "Timeframe. Default D."},
                "min_conf": {"type": "number", "description": "Minimum confidence 50-100. Default 70."},
                "category": {"type": "string", "enum": ["classical", "candlestick", "uct", "structure"]},
                "limit": {"type": "integer", "default": 20, "maximum": 200},
            },
        },
    },
    "list_pattern_types": {
        "name": "list_pattern_types",
        "description": "List the chart patterns the engine can detect (50 across classical, candlestick, UCT-specific, and structure categories). Use when the trader asks 'what patterns can you detect?', 'what does the engine know?'.",
        "requires_confirm": False,
        "executor": _exec_list_pattern_types,
        "input_schema": {
            "type": "object",
            "properties": {
                "category": {"type": "string", "enum": ["classical", "candlestick", "uct", "structure"]},
            },
        },
    },
})


# ---------------------------------------------------------------------------
# Brain bridge tools (mentor initiative) — same facade the voice side uses,
# so voice and text can never diverge. Dark until BRAIN_TOOLS_ENABLED=1.
# ---------------------------------------------------------------------------

def _exec_ask_the_brain(*, user_id, account_id, args, conn=None) -> dict:
    from api.services import brain_kb_service
    return brain_kb_service.ask_the_brain(str(args.get("question", "")), k=int(args.get("k", 6)))


def _exec_lookup_playbook(*, user_id, account_id, args, conn=None) -> dict:
    from api.services import brain_service
    return brain_service.lookup_playbook(str(args.get("setup_name", "")))


def _exec_setup_winrate(*, user_id, account_id, args, conn=None) -> dict:
    from api.services import brain_service
    return brain_service.setup_winrate(str(args.get("setup", "")), str(args.get("regime", "ALL")))


def _exec_find_historical_analogs(*, user_id, account_id, args, conn=None) -> dict:
    from api.services import brain_service
    return brain_service.find_historical_analogs(
        str(args.get("setup_type", "")), str(args.get("regime", "")),
        str(args.get("sector", "")), int(args.get("limit", 5)))


def _exec_size_a_trade(*, user_id, account_id, args, conn=None) -> dict:
    from api.services import brain_service
    return brain_service.size_a_trade(
        entry=float(args.get("entry", 0)), stop=float(args.get("stop", 0)),
        account=float(args.get("account", 0)), regime=str(args.get("regime", "")),
        grade=str(args.get("grade", "A")), risk_pct=float(args.get("risk_pct", 1.0)))


def _exec_grade_ticker(*, user_id, account_id, args, conn=None) -> dict:
    from api.services import grade_ticker as _gt
    given = args.get("account_size")
    if given:   # a size the model was handed wins; else the member's (finding 7)
        return _gt.grade_ticker(str(args.get("symbol", "")), account_size=given,
                                account_size_is_default=False)
    size, is_default, note = accounts_service.grading_account_size(user_id, account_id=account_id)
    return _gt.grade_ticker(str(args.get("symbol", "")), account_size=size,
                            account_size_is_default=is_default, account_size_note=note)


def _exec_portfolio_heat(*, user_id, account_id, args, conn=None) -> dict:
    from api.services import portfolio_heat as _ph
    return _ph.portfolio_heat(user_id, account_id=account_id,
                              account_size=args.get("account_size"))


def _exec_grade_watchlist(*, user_id, account_id, args, conn=None) -> dict:
    from api.services import grade_watchlist as _gw
    return _gw.grade_watchlist(user_id, account_id=account_id, symbols=args.get("symbols"),
                               source=str(args.get("source") or "watchlist"),
                               account_size=args.get("account_size"))


def _voice_delegate(tool_name):
    def _exec(*, user_id, account_id, args, conn=None) -> dict:
        from api.services import voice_tools
        return voice_tools.dispatch(tool_name, dict(args or {}), user={"id": user_id})
    return _exec


_BRAIN_TOOLS = {
    "ask_the_brain": {
        "name": "ask_the_brain",
        "description": "Semantic search over the firm's full knowledge base (8,500+ entries)."
                       " Returns cited passages to reason from for any craft/methodology question.",
        "requires_confirm": False,
        "executor": _exec_ask_the_brain,
        "input_schema": {"type": "object", "properties": {
            "question": {"type": "string"}, "k": {"type": "integer", "default": 6}},
            "required": ["question"]},
    },
    "lookup_playbook": {
        "name": "lookup_playbook",
        "description": "Exact setup-template lookup (48 firm templates): entry, stop, max stop %,"
                       " invalidation, common mistakes, win-rate. Accepts aliases.",
        "requires_confirm": False,
        "executor": _exec_lookup_playbook,
        "input_schema": {"type": "object", "properties": {
            "setup_name": {"type": "string"}}, "required": ["setup_name"]},
    },
    "setup_winrate": {
        "name": "setup_winrate",
        "description": "Win-rate/expectancy for a setup, optionally per regime (GREEN/YELLOW/"
                       "ORANGE/RED or ALL).",
        "requires_confirm": False,
        "executor": _exec_setup_winrate,
        "input_schema": {"type": "object", "properties": {
            "setup": {"type": "string"}, "regime": {"type": "string", "default": "ALL"}},
            "required": ["setup"]},
    },
    "find_historical_analogs": {
        "name": "find_historical_analogs",
        "description": "Historical analogs for a setup in a regime: what happened before.",
        "requires_confirm": False,
        "executor": _exec_find_historical_analogs,
        "input_schema": {"type": "object", "properties": {
            "setup_type": {"type": "string"}, "regime": {"type": "string"},
            "sector": {"type": "string"}, "limit": {"type": "integer", "default": 5}},
            "required": ["setup_type"]},
    },
    "size_a_trade": {
        "name": "size_a_trade",
        "description": "Risk-first position sizing from the firm's regime-by-grade table."
                       " Requires a stop; account risk hard-capped at 2%.",
        "requires_confirm": False,
        "executor": _exec_size_a_trade,
        "input_schema": {"type": "object", "properties": {
            "entry": {"type": "number"}, "stop": {"type": "number"},
            "account": {"type": "number"}, "regime": {"type": "string"},
            "grade": {"type": "string", "default": "A"},
            "risk_pct": {"type": "number", "default": 1.0}},
            "required": ["entry", "stop", "account"]},
    },
    "portfolio_heat": {
        "name": "portfolio_heat",
        "requires_confirm": False,
        "executor": _exec_portfolio_heat,
        "description": "Read the trader's current portfolio heat: open risk-heat vs the 10% "
                       "aggregate cap, notional exposure vs the regime ceiling, per-position "
                       "at-risk, sector concentration, and any positions with no real stop. "
                       "Use for 'what's my heat / am I too exposed / most at risk'. State-read only.",
        "input_schema": {"type": "object", "properties": {"account_size": {"type": "number"}}},
    },
    "grade_watchlist": {
        "name": "grade_watchlist",
        "requires_confirm": False,
        "executor": _exec_grade_watchlist,
        "description": "Grade a LIST of names to a per-name GO/HOLD/SKIP grid, ranked through the "
                       "trader's own per-setup edge, with a list-level verdict (0-GO on a hostile "
                       "regime), sector-correlation flags, and a behavioral note. source = "
                       "watchlist|flagged|positions|scan, or pass explicit symbols. Use for "
                       "'grade my watchlist / rank these / what's in play'.",
        "input_schema": {"type": "object", "properties": {
            "symbols": {"type": "array", "items": {"type": "string"}},
            "source": {"type": "string"}, "account_size": {"type": "number"}}},
    },
    "grade_ticker": {
        "name": "grade_ticker",
        "description": "Grade a ticker as a trade RIGHT NOW: returns a decisive "
                       "GO/HOLD/SKIP verdict with regime, setup + grade, entry, stop, "
                       "size %, and account-risk % — all tool-sourced. Use this for any "
                       "'call this trade' / 'should I buy/short X' / 'grade X' question.",
        "requires_confirm": False,
        "executor": _exec_grade_ticker,
        "input_schema": {"type": "object", "properties": {
            "symbol": {"type": "string"},
            "account_size": {"type": "number"}}, "required": ["symbol"]},
    },
    # Voice↔text parity: the golden set's Rung-1 facts need these in chat too.
    "get_quote": {
        "name": "get_quote",
        "description": "Live quote: last price, percent change, direction for a symbol.",
        "requires_confirm": False,
        "executor": _voice_delegate("get_quote"),
        "input_schema": {"type": "object", "properties": {
            "symbol": {"type": "string"}}, "required": ["symbol"]},
    },
    "get_regime": {
        # PACKET-W CP1 (fingerprint 425778f2c): this description was wrong --
        # it described journal_two's own four-tier Exposure Backdrop
        # (green/amber/orange/red), but the tool this dict wires (via
        # _voice_delegate) is voice_regime_classifier's independent 5-way
        # market classification, matching its real description at
        # voice_tool_impls.py's get_regime registration.
        "name": "get_regime",
        "description": "Current market regime — one of bull_trend, bull_correction, distribution, chop, bear_trend — plus confidence and the breadth/VIX/MA signals driving the call. Always check this before recommending a setup; the same setup behaves very differently across regimes.",
        "requires_confirm": False,
        "executor": _voice_delegate("get_regime"),
        "input_schema": {"type": "object", "properties": {}},
    },
    "get_breadth": {
        "name": "get_breadth",
        "description": "Today's market breadth reading.",
        "requires_confirm": False,
        "executor": _voice_delegate("get_breadth"),
        "input_schema": {"type": "object", "properties": {}},
    },
    # Chat parity (closes exam gap R1-06/R1-07) — these already existed
    # unconditionally in the voice registry; delegate rather than duplicate.
    "get_movers": {
        "name": "get_movers",
        "description": "Top market movers — gainers or losers.",
        "requires_confirm": False,
        "executor": _voice_delegate("get_movers"),
        "input_schema": {"type": "object", "properties": {
            "direction": {"type": "string", "enum": ["gainers", "losers"],
                          "description": "Which direction. Defaults to gainers."},
            "count": {"type": "integer", "description": "How many to include (default 3, max 5)."},
        }},
    },
    "get_earnings_intel": {
        "name": "get_earnings_intel",
        "description": "Analyst consensus and price target for a ticker (Finnhub).",
        "requires_confirm": False,
        "executor": _voice_delegate("get_earnings_intel"),
        "input_schema": {"type": "object", "properties": {
            "symbol": {"type": "string"},
        }},
    },
    "get_earnings_this_week": {
        "name": "get_earnings_this_week",
        "description": "Tickers reporting earnings before the bell and after close for the week.",
        "requires_confirm": False,
        "executor": _voice_delegate("get_earnings_this_week"),
        "input_schema": {"type": "object", "properties": {
            "count": {"type": "integer", "description": "How many per bucket (default 8, max 20)."},
        }},
    },
}

if os.environ.get("BRAIN_TOOLS_ENABLED", "0") == "1":
    _TOOLS_UNGATED.update(_BRAIN_TOOLS)


# ── Wave 7 lane H (H4): search_my_notes — TEXT CHAT ONLY, DARK ────────────────
#
# ⛔⛔ READ PER CALL, NEVER AT IMPORT. `_BRAIN_TOOLS` above is decided once, when
# this module is imported, so flipping BRAIN_TOOLS_ENABLED needs a restart.
# This tool's gate is read on EVERY access to the registry (so the model only
# ever sees the tool while it is on) and again inside the tool itself (so a
# call that raced a flip is refused, not served).
#
# ⛔ VOICE IS DELIBERATELY NOT BUILT (ruling D-H4): registering it with the
# voice agent would hand note text to OpenAI Realtime, which keeps data for up
# to 30 days — deferred with semantic search's zero-retention condition.

NOTES_TOOL_GATE = "COMPASS_NOTES_TOOL_ENABLED"
_NOTES_TOOL_LIMIT = 8
_NOTES_TOOL_SNIPPET = 400
_NOTES_TOOL_OFF = "Searching your notes isn't available right now."


def notes_tool_enabled() -> bool:
    """The gate, read PER CALL. Unset, or anything but an on-value, is OFF."""
    # Task 14b: the ONE parse (`flag_on`), now that the auth payload carries this gate
    # (`compass_notes_tool_enabled`) -- the payload and this tool can never disagree.
    return flag_on(NOTES_TOOL_GATE, False)


def _exec_search_my_notes(*, user_id, account_id, args, conn=None) -> dict:
    """Search the member's OWN Notebook for what they wrote about something.

    Text chat only — the voice registration is not built this wave (ruling
    D-H4: it would send note text to OpenAI Realtime). Retrieval is
    `ask_retrieval.retrieve(user_id, query, limit=8)` — the same member-scoped
    retrieval Ask Notebook runs — projected through
    `ask_service.public_source`, then narrowed again to what a coach needs:
    a title, a snippet of at most 400 characters and the note id. ⛔ Never a
    whole body. ⛔ The member's own notes only: every retrieval query carries
    `user_id`.
    """
    if not notes_tool_enabled():
        return {"ok": False, "error": _NOTES_TOOL_OFF}
    query = str((args or {}).get("query") or "").strip()
    if not query:
        return {"ok": False, "error": "What should I look for in your notes?"}
    from api.services.journal_two import ask_retrieval, ask_service
    # Its own connection, never the chat's: retrieval sets a row factory on the
    # connection it is handed.
    found = ask_retrieval.retrieve(user_id, query[:500], limit=_NOTES_TOOL_LIMIT)
    results = []
    for n, item in enumerate((found.get("evidence") or [])[:_NOTES_TOOL_LIMIT], 1):
        src = ask_service.public_source(n, item)
        nav = src.get("navigation") or {}
        results.append({
            "n": n,
            "title": src.get("label") or "",
            "snippet": (src.get("snippet") or "")[:_NOTES_TOOL_SNIPPET],
            "note_id": nav.get("note_id"),
            "type": src.get("type"),
        })
    return {"ok": True, "query": query, "results": results,
            "no_answer": bool(found.get("no_answer")), "count": len(results)}


_TOOLS_UNGATED["search_my_notes"] = {
    "name": "search_my_notes",
    "description": (
        "Search the trader's OWN Notebook — the notes they wrote, documents they "
        "attached and passages they saved — for what they wrote about something. "
        "Returns titles, short snippets and note ids, never whole notes. Use for "
        "'what did I write about X', 'find my notes on Y', 'did I have a plan for Z'. "
        "Quote only what the snippets say."
    ),
    "requires_confirm": False,
    "executor": _exec_search_my_notes,
    "input_schema": {"type": "object", "properties": {
        "query": {"type": "string", "description": "What to look for, in the trader's words."}},
        "required": ["query"]},
}


# ── TSDR trader archive (owner ruling 2026-10-15) — chat AND voice, DARK by flag ──
#
# ONE implementation (api/services/wisdom/archive/tools.py) serves both Compass surfaces;
# the voice twins are registered in voice_tool_impls.py and chat reaches the archive THROUGH
# them, so voice_tool_impls is the one Compass door into the wisdom package (R50
# DECLARED_DOORS) and the two surfaces can never diverge. Gated by WISDOM_ARCHIVE_ENABLED,
# read PER CALL by the registry below (hidden while off) and again inside the tool (a
# call that raced a flip is refused). Read-only, bounded output.

def _archive_tool_enabled() -> bool:
    from api.services import voice_tool_impls as _vti
    return _vti._archive_tool_gate()


def _exec_trader_archive_search(*, user_id, account_id, args, conn=None) -> dict:
    from api.services import voice_tool_impls as _vti
    return _vti._trader_archive_search(query=str((args or {}).get("query") or ""))


def _exec_trader_archive_ticker(*, user_id, account_id, args, conn=None) -> dict:
    from api.services import voice_tool_impls as _vti
    return _vti._trader_archive_ticker(symbol=str((args or {}).get("symbol") or ""))


def _exec_trader_archive_setup(*, user_id, account_id, args, conn=None) -> dict:
    from api.services import voice_tool_impls as _vti
    return _vti._trader_archive_setup(setup=str((args or {}).get("setup") or ""))


def _exec_trader_archive_rhymes(*, user_id, account_id, args, conn=None) -> dict:
    from api.services import voice_tool_impls as _vti
    try:
        limit = int((args or {}).get("limit") or 8)
    except (TypeError, ValueError):
        limit = 8
    return _vti._trader_archive_rhymes(limit=limit)


_TOOLS_UNGATED["trader_archive_search"] = {
    "name": "trader_archive_search",
    "description": (
        "Search the UCT team's TSDR trader archive (dated posts, lessons and scored calls by "
        "TSDR, Bracco, Manrav, Chartmaster, Jersace and AtTheAsk) for a topic, setup or ticker. "
        "Returns up to 6 posts with trader, date, record id, a short excerpt and any scored call "
        "outcome. Use for 'what did the traders say about X', 'has TSDR talked about Y setup'. "
        "Cite trader + date; these are historical posts, never current advice."
    ),
    "requires_confirm": False,
    "executor": _exec_trader_archive_search,
    "input_schema": {"type": "object", "properties": {
        "query": {"type": "string", "description": "Topic, setup or ticker to look for."}},
        "required": ["query"]},
}

_TOOLS_UNGATED["trader_archive_ticker"] = {
    "name": "trader_archive_ticker",
    "description": (
        "Everything the UCT trading team posted about one ticker in the TSDR trader archive: "
        "post count, call count, scored-call summary (mean r20), the most recent posts and calls "
        "with their outcomes. Use for 'what did the traders say about NVDA', 'did TSDR call TSLA'. "
        "Cite trader + date; historical, never current advice."
    ),
    "requires_confirm": False,
    "executor": _exec_trader_archive_ticker,
    "input_schema": {"type": "object", "properties": {
        "symbol": {"type": "string", "description": "Ticker, e.g. NVDA."}},
        "required": ["symbol"]},
}


_TOOLS_UNGATED["trader_archive_setup"] = {
    "name": "trader_archive_setup",
    "description": (
        "The UCT team's playbook for one setup (kicker, oops reversal, EP, launch pad, slingshot, "
        "HVE, flag, pullback...) from the TSDR trader archive: definition and aliases, its measured "
        "record across every archived call (win rate, edge versus the same stock, z), the contexts "
        "it worked best and worst in, the traders' own teachings (record ids) and its best and worst "
        "calls. Use for 'what makes a good kicker', 'does the oops setup work', 'show me launch pad "
        "examples'. Cite trader + date + record id; measured after the fact, never current advice."
    ),
    "requires_confirm": False,
    "executor": _exec_trader_archive_setup,
    "input_schema": {"type": "object", "properties": {
        "setup": {"type": "string", "description": "Setup name or a question naming it, e.g. 'oops reversal'."}},
        "required": ["setup"]},
}


_TOOLS_UNGATED["trader_archive_rhymes"] = {
    "name": "trader_archive_rhymes",
    "description": (
        "THIS RHYMES: today's active scanner detections that match a setup in the UCT team's TSDR "
        "trader archive, each with the setup's measured record (win rate, edge versus the same stock, "
        "z verdict), the ticker's own team history and the closest past team calls of that setup in "
        "the same market state. Use for 'what's rhyming today', 'which of today's setups has the team "
        "traded before'. Display only: cite trader + date + record id; never a signal or advice."
    ),
    "requires_confirm": False,
    "executor": _exec_trader_archive_rhymes,
    "input_schema": {"type": "object", "properties": {
        "limit": {"type": "integer", "description": "How many hits, 1-8. Defaults to 8."}},
        "required": []},
}


# ── UCT Relative Strength read tools (unit 4-07) — chat AND voice, DARK by flag ──
#
# ONE implementation (api/services/rs_read_tools.py); the voice twins are registered in
# voice_tool_impls.py and chat reaches them THROUGH the voice registry (`_voice_delegate`),
# so the two surfaces can never diverge. Gated by RS_COMPASS_TOOLS_ENABLED, read PER CALL
# by the registry below (hidden while off) and again by voice dispatch (a call that raced
# a flip is refused). The description and schema are rs_read_tools' constants.

def _rs_tools_enabled() -> bool:
    from api.services import voice_tool_impls as _vti
    return _vti._rs_tools_gate()


def _rs_tool_entry(name: str, description: str, properties: dict, required: list) -> dict:
    return {"name": name, "description": description, "requires_confirm": False,
            "executor": _voice_delegate(name),
            "input_schema": {"type": "object", "properties": dict(properties), "required": list(required)}}


def _rs_tool_entries() -> dict:
    from api.services import rs_read_tools as _rs_rt
    return {
        "get_rs_reading": _rs_tool_entry("get_rs_reading", _rs_rt.READING_DESCRIPTION,
                                         _rs_rt.READING_PARAMETERS, ["ticker"]),
        "explain_rs": _rs_tool_entry("explain_rs", _rs_rt.EXPLAIN_DESCRIPTION,
                                     _rs_rt.EXPLAIN_PARAMETERS, ["term"]),
    }


_TOOLS_UNGATED.update(_rs_tool_entries())


# ── The five RS screens as lists (RS screens unit U11) — chat AND voice, DARK ──
#
# ONE implementation (api/services/rs_screens_service.py: each list is the screen's own
# starter spec run through the scan); the voice twins are registered in
# voice_tool_impls.py and chat reaches them THROUGH the voice registry
# (`_voice_delegate`, which hands the member's id on as the user), so the two surfaces
# can never diverge. THREE GATES, read PER CALL by the registry below and again by voice
# dispatch: RS_COMPASS_TOOLS_ENABLED, the two tools' own RS_SCREEN_TOOLS_ENABLED, AND the
# RS screens being on (voice_tool_impls._rs_screens_gate). The descriptions and schemas are built by the
# service from the screens' own definitions.

def _rs_screens_enabled() -> bool:
    from api.services import voice_tool_impls as _vti
    return _vti._rs_screens_gate()


def _rs_screen_tool_entries() -> dict:
    from api.services import rs_screens_service as _rs_sc
    return {
        "rs_screen": _rs_tool_entry("rs_screen", _rs_sc.screen_description(),
                                    _rs_sc.screen_parameters(), ["screen"]),
        "rs_screen_check": _rs_tool_entry("rs_screen_check", _rs_sc.check_description(),
                                          _rs_sc.CHECK_PARAMETERS, ["ticker"]),
    }


_TOOLS_UNGATED.update(_rs_screen_tool_entries())


class _GatedToolRegistry(dict):
    """TOOLS, with some entries visible only while their gate is ON — checked
    on EVERY access, so a flip changes what the next request sees with no
    restart. Every entry without a gate behaves exactly as in a plain dict.

    ⛔ The views it returns are real set-like views (a caller does
    `expected - TOOLS.keys()`), built fresh per access over the visible set."""

    def __init__(self, base: dict, gated: dict[str, Callable[[], bool]]):
        super().__init__(base)
        self._gated = dict(gated)

    def _visible(self, key) -> bool:
        gate = self._gated.get(key)
        return gate is None or bool(gate())

    def _snapshot(self) -> dict:
        return {k: v for k, v in super().items() if self._visible(k)}

    def __getitem__(self, key):
        if not self._visible(key):
            raise KeyError(key)
        return super().__getitem__(key)

    def get(self, key, default=None):
        return super().get(key, default) if self._visible(key) else default

    def __contains__(self, key) -> bool:
        return super().__contains__(key) and self._visible(key)

    def __iter__(self):
        return iter(self._snapshot())

    def __len__(self) -> int:
        return len(self._snapshot())

    def keys(self):
        return self._snapshot().keys()

    def values(self):
        return self._snapshot().values()

    def items(self):
        return self._snapshot().items()

    # Fix round 1 (review M-8): `repr()` and `==` read the UNFILTERED entries --
    # measured: both showed the gated tool while its gate was off. No caller
    # does either today, which is when a hole is cheapest to close. (`copy()`
    # and `dict(TOOLS)` were measured NOT to leak: CPython merges a dict
    # subclass whose `__iter__` is overridden through its own `keys()`, so no
    # override is added for them -- test_compass_notes_tool.py pins the
    # behaviour, so an interpreter that stops doing that goes red.)
    def __repr__(self) -> str:
        return repr(self._snapshot())

    def __eq__(self, other) -> bool:
        mine = self._snapshot()
        return mine == (other._snapshot() if isinstance(other, _GatedToolRegistry) else other)

    def __ne__(self, other) -> bool:
        return not self.__eq__(other)

    __hash__ = None


TOOLS = _GatedToolRegistry(_TOOLS_UNGATED, {"search_my_notes": notes_tool_enabled,
                                             "trader_archive_search": _archive_tool_enabled,
                                             "trader_archive_ticker": _archive_tool_enabled,
                                             "trader_archive_setup": _archive_tool_enabled,
                                             "trader_archive_rhymes": _archive_tool_enabled,
                                             "get_rs_reading": _rs_tools_enabled,
                                             "explain_rs": _rs_tools_enabled,
                                             "rs_screen": _rs_screens_enabled,
                                             "rs_screen_check": _rs_screens_enabled})
