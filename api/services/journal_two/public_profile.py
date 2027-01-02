"""Journal 2.0 — public track record (opt-in share link).

One row per user in `j2_public_profiles`; the unguessable token IS the
credential (the screener/notebook share posture). The public payload is
assembled from the SAME audited pipeline as everything else — get_analytics
for the curve/totals, the metrics registry for the ratios — so a shared
track record can never disagree with what the owner sees.

Owner decision 2026-08-22: the page shows ALL OF IT — stats, real dollars,
and recent trades. What it NEVER carries: email, account ids, broker names.

Owner decision 2027-01-01: finished option trades count too. A link made from
then on holds both kinds. One made before keeps to share trades, as its page
always said, until its member adds the others (`set_options`): a published
page never starts to show trades nobody agreed to publish.
Kill switch: J2_TRACK_RECORD_ENABLED=0 disables the PUBLIC read (existing
links 404) without touching the owner-side controls.
"""

from __future__ import annotations

import os
import secrets
import sqlite3
from datetime import datetime, timezone
from typing import Any

from api.services.auth_db import get_connection
from api.services.journal_two import analytics as analytics_service
from api.services.journal_two import option_trades
from api.services.journal_two import options as options_service
from api.services.journal_two.broker import hand_over
from api.services.journal_two.calendar import _row_et_day
from api.services.journal_two.filters import FilterSpec
from api.services.journal_two.metrics_registry import compute_metrics
from api.services.journal_two.option_names import option_face
from api.services.journal_two.trade_refs import FROM_A_BROKER

_RECENT_TRADES = 20


def enabled() -> bool:
    return os.environ.get("J2_TRACK_RECORD_ENABLED", "1") != "0"


# ── Owner-side controls ─────────────────────────────────────────────────────

#: The answer for a member without a link. `options`: what a link made now would count.
NO_LINK = {"enabled": False, "token": None, "createdAt": None, "options": True}


def get_state(user_id: str, conn: sqlite3.Connection | None = None) -> dict[str, Any]:
    own = conn is None
    conn = conn or get_connection()
    try:
        row = conn.execute(
            "SELECT token, created_at, options FROM j2_public_profiles WHERE user_id = ?",
            (user_id,),
        ).fetchone()
        if not row:
            return dict(NO_LINK)
        return {"enabled": True, "token": row["token"], "createdAt": row["created_at"], "options": bool(row["options"])}
    finally:
        if own:
            conn.close()


def create_or_rotate(user_id: str, conn: sqlite3.Connection | None = None, *, options: bool = False) -> dict[str, Any]:
    """Mint (or replace) the user's token. Rotating kills the old link, and the page behind it stays the same: what it counts is kept.
    `options`: a first link counts option trades too. The page asks for it; a tab opened before 2027-01-01 does not, and says that
    option trades are never on it."""
    own = conn is None
    conn = conn or get_connection()
    try:
        token = secrets.token_urlsafe(16)
        now = datetime.now(timezone.utc).isoformat()
        conn.execute(
            "INSERT INTO j2_public_profiles (user_id, token, created_at, options) "
            "VALUES (?, ?, ?, ?) "
            "ON CONFLICT(user_id) DO UPDATE SET token = excluded.token, "
            "created_at = excluded.created_at",
            (user_id, token, now, int(options)),
        )
        conn.commit()
        return get_state(user_id, conn)
    finally:
        if own:
            conn.close()


def set_options(user_id: str, options: bool, conn: sqlite3.Connection | None = None) -> dict[str, Any] | None:
    """Count the finished option trades on the member's page, or leave them out. The link stays. None: there is no link."""
    own = conn is None
    conn = conn or get_connection()
    try:
        found = conn.execute("UPDATE j2_public_profiles SET options = ? WHERE user_id = ?", (int(options), user_id)).rowcount
        conn.commit()
        return get_state(user_id, conn) if found else None
    finally:
        if own:
            conn.close()


def revoke(user_id: str, conn: sqlite3.Connection | None = None) -> None:
    own = conn is None
    conn = conn or get_connection()
    try:
        conn.execute("DELETE FROM j2_public_profiles WHERE user_id = ?", (user_id,))
        conn.commit()
    finally:
        if own:
            conn.close()


# ── The public payload ──────────────────────────────────────────────────────

def _recent(conn: sqlite3.Connection, user_id: str, t: Any) -> dict[str, Any]:
    """One line of the recent trades. An option trade has the name and the side the member's own trade log gives it ("NVDA Jan 15 $135C",
    "Long call"); no size and no price, as for shares."""
    name = {"symbol": t["symbol"], "side": t["side"]}
    if option_trades.is_option(t):
        whole = options_service.get_strategy(user_id, t["strategy_id"], conn=conn) or {}
        face = option_face(whole) if whole.get("legs") else {"symbol": f"{t['symbol']} {option_trades.kind(t).lower()}", "side": t["side"]}
        name = {"symbol": face["symbol"], "side": face["side"]}
    return {
        **name, "date": _row_et_day(t, "exit_date"),
        "netPnl": None if t["pnl_dollar"] is None else round(float(t["pnl_dollar"]) - float(t["fees"] or 0), 2),
        "result": t["result"], "rMultiple": t["r_multiple"],
    }


def _from_a_broker(conn: sqlite3.Connection, user_id: str, trades: list[Any]) -> int:
    """How many of them a broker reported: the page says that to strangers. Not one typed in or imported from a file, and not an option of the
    broker's that its member ended by hand, at a price of their own, until the broker books its end. Where the broker's record ended it at the
    amount that its member had typed (0, `_paid_as_typed`), that amount is the member's word."""
    by_hand = {option_trades.ID_PREFIX + s["id"] for s in map(dict, conn.execute(
        hand_over.OPTIONS + "WHERE s.user_id = ? AND s.status != 'open' AND s.source IS NOT NULL", (user_id,)))
               if s["ended_by_member"] is not None or not hand_over.list_memory(s)["ended"] and hand_over.ended_by_hand(conn, user_id, s)}
    return sum(1 for t in trades if t["source"] in FROM_A_BROKER and t["id"] not in by_hand)


def track_record(token: str, conn: sqlite3.Connection | None = None) -> dict[str, Any] | None:
    """Resolve a token → the public payload, or None (unknown/revoked token,
    or the kill switch is off — indistinguishable by design)."""
    if not enabled() or not token:
        return None
    own = conn is None
    conn = conn or get_connection()
    try:
        row = conn.execute(
            "SELECT p.user_id, p.options, u.display_name FROM j2_public_profiles p "
            "JOIN users u ON u.id = p.user_id WHERE p.token = ?",
            (token,),
        ).fetchone()
        if not row:
            return None
        uid = row["user_id"]
        name = (row["display_name"] or "").strip() or "UCT Trader"

        # One answer for every line of this page: the figures, the equity line, the count and the list hold option trades, or none does.
        counted = bool(row["options"])
        a = analytics_service.get_analytics(uid, options=counted, conn=conn)
        m = compute_metrics(
            uid, ["payoff_kelly", "risk_ratios", "consistency"],
            spec=FilterSpec(), options=counted, conn=conn,
        )["metrics"]

        curve = [
            {"date": p["date"], "equity": p["equity"]}
            for p in (a.get("equity") or {}).get("curve", [])
        ]

        # The very trades the figures above are made of, both kinds in the one order (oldest first): a trade the member left out of
        # their statistics is in none of them, so it is not in the list either.
        trades = option_trades.with_options(
            analytics_service._fetch_trades(conn, uid, account_id=None, spec=FilterSpec()), option_trades.closed(conn, uid) if counted else [])
        recent = [_recent(conn, uid, t) for t in reversed(trades[-_RECENT_TRADES:])]

        pk = m.get("payoff_kelly") or {}
        rr = m.get("risk_ratios") or {}
        cons = m.get("consistency") or {}
        total_pnl = round(sum(analytics_service._net_pnl(t) for t in trades), 2)

        return {
            "displayName": name,
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "optionsCounted": counted,
            "stats": {
                "tradeCount": a.get("tradeCount", 0),
                "optionTradeCount": a.get("strategyCount", 0),          # part of tradeCount
                "brokerTradeCount": _from_a_broker(conn, uid, trades),
                "totalPnl": total_pnl,
                "winRate": pk.get("winRate"),
                "payoff": pk.get("payoff"),
                "avgWin": pk.get("avgWin"),
                "avgLoss": pk.get("avgLoss"),
                "sharpe": rr.get("sharpe"),
                "annualizedReturn": rr.get("annualizedReturn"),
                "maxDrawdownPct": rr.get("maxDrawdownPct"),
                "profitableDayPct": cons.get("profitableDayPct"),
                "tradingDays": cons.get("tradingDays"),
            },
            "curve": curve,
            "recentTrades": recent,
        }
    finally:
        if own:
            conn.close()
