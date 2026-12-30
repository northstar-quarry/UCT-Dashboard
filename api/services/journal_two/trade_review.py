"""
Per-trade Compass post-mortem.

One row per (user, trade) in `j2_trade_reviews`. Idempotent by default;
pass regenerate=True to overwrite.
"""
from __future__ import annotations
from api.services import llm_models
import json
import os
import sqlite3
import uuid
from datetime import datetime, timezone, timedelta
from typing import Any

from api.services.auth_db import get_connection
from api.services.journal_two import accounts as accounts_service
from api.services.journal_two import coach_data_assembler, coach_words
from api.services.journal_two import options as options_service
from api.services.journal_two import regime as regime_service
from api.services.journal_two.trade_refs import REVIEWED_TRADE_IS_THERE
from api.services.placeholder_stop import is_placeholder_stop


class AnthropicReviewClient:
    DEFAULT_MODEL = llm_models.SONNET

    def __init__(self, api_key: str | None = None):
        import anthropic
        from api.services import llm_timeouts
        key = api_key or os.environ.get("ANTHROPIC_API_KEY")
        if not key:
            raise RuntimeError("ANTHROPIC_API_KEY not set")
        # BOUNDED — request path (the 🧭 button on TradeDrawer), 600 max_tokens.
        self._client = anthropic.Anthropic(
            api_key=key,
            timeout=llm_timeouts.seconds("COMPASS_TRADE_REVIEW_LLM_TIMEOUT_SECS",
                                         llm_timeouts.REQUEST_PATH),
            max_retries=0,
        )

    def write_review(self, *, system_prompt: str, user_message: str,
                     user_id: str = "unknown") -> dict:
        msg = self._client.messages.create(
            model=self.DEFAULT_MODEL,
            max_tokens=600,
            **llm_models.plain(self.DEFAULT_MODEL, temperature=0.4),
            metadata={"user_id": f"compass_trade_review:{user_id}"},
            system=[{"type": "text", "text": system_prompt,
                     "cache_control": {"type": "ephemeral"}}],
            messages=[{"role": "user", "content": user_message}],
        )
        body = llm_models.text_of(msg)
        return {"body": body}


def _get_conn(conn=None):
    if conn is not None:
        return conn, False
    import sqlite3 as _sq
    path = os.environ.get("AUTH_DB_PATH") or "/data/auth.db"
    c = _sq.connect(path)
    c.row_factory = _sq.Row
    return c, True


def _trade_row_to_dict(row) -> dict:
    out = dict(row)
    for k in ("mistake_tags", "emotion_tags"):
        try:
            out[k] = json.loads(out.get(k) or "[]")
        except (TypeError, json.JSONDecodeError):
            out[k] = []
    return out


def _share_lines(trade: dict) -> list[str]:
    stop = None if is_placeholder_stop(trade.get("original_stop"), trade.get("entry_price")) else trade["original_stop"]
    return [
        f"- Symbol: {trade.get('symbol')}",
        f"- Side: {trade.get('side')}",
        f"- Shares: {trade.get('shares')}",
        f"- Entry: {trade.get('entry_price')} on {trade.get('entry_date')}",
        f"- Exit: {trade.get('exit_price')} on {trade.get('exit_date')}",
        f"- Stop: {'(none recorded)' if stop is None else stop}",
        f"- Setup: {trade.get('setup') or '(unspecified)'}",
        f"- Result: {trade.get('result')}",
        f"- R-multiple: {trade.get('r_multiple')}",
        f"- $P&L after fees: {round((trade.get('pnl_dollar') or 0) - (trade.get('fees') or 0), 2)}",
        f"- Hold days: {trade.get('hold_days')}",
        # F-O8-SERVER: the model reads the member word (amber's is Yellow); the
        # stored id is still what metadata below records.
        f"- Regime: {regime_service.regime_word(trade.get('regime')) or trade.get('regime') or 'unknown'}",
        f"- Trader's notes: {trade.get('notes') or '(none)'}",
        f"- Mistake tags: {trade.get('mistake_tags')}",
        f"- Emotion tags: {trade.get('emotion_tags')}",
    ]


def _money(n: float) -> str:
    return f"${abs(n):,.2f}"


def _option_trade(conn, strategy_id: str, user_id: str) -> tuple[dict, list[str]] | None:
    """A CLOSED option strategy of this member, as (the trade, the lines that describe it), or None.

    An option trade is a row of j2_option_strategies, never of j2_trades: looked for only there, its
    review could not be written, and the button on every closed option trade failed."""
    s = options_service.get_strategy(user_id, strategy_id, conn=conn)
    if s is None or s["status"] == "open":
        return None
    # One that was only ever seen in the broker's list of holdings carries the day it was first seen there. Compass was told that it had
    # been opened then and held for that long, and quoted it (until 2026-12-30).
    opened, closed = "" if s["entryEstimated"] else (s["entryDate"] or "")[:10], (s["closedAt"] or "")[:10]
    try:
        held = (datetime.fromisoformat(closed) - datetime.fromisoformat(opened)).days
    except ValueError:
        held = None
    debit = s["netEntry"] >= 0
    lines = [
        f"- Underlying: {s['underlying']}",
        f"- Option strategy: {s['strategyType'].replace('_', ' ')} ({s['direction']})",
        *(f"- Leg: {'bought' if leg['side'] == 'buy' else 'sold'} {leg['qty']} x {leg['strike']:g} {leg['contractType']} "
          f"expiring {leg['expiration']}, opened at {leg['entryPrice']}, ended at {leg['exitPrice']}" for leg in s["legs"]),
        f"- Opened: {opened or 'before the broker was connected, the day is not known'}, {'paid' if debit else 'received'} {_money(s['netEntry'])}",
        f"- Ended: {closed}, {s['status']}",
        f"- Setup: {s['setup'] or '(unspecified)'}",
        f"- Result: {s['result']}",
        f"- R-multiple: {s['rMultiple']}",
        f"- $P&L after fees: {s['pnlDollar']}",
        f"- Hold days: {'not known' if held is None else held}",
        f"- Trader's notes: {s['notes'] or '(none)'}",
    ]
    return {"setup": s["setup"], "regime": None}, lines


def generate_review(
    *,
    user_id: str,
    account_id: str,
    trade_id: str,
    client=None,
    conn=None,
    regenerate: bool = False,
) -> dict:
    """Generate (or return existing) post-mortem for a closed trade."""
    _conn, _close = _get_conn(conn)
    try:
        # Idempotency check
        if not regenerate:
            existing = _conn.execute(
                """SELECT id, body, summary, metadata, feedback, created_at, trade_id
                   FROM j2_trade_reviews
                   WHERE user_id = ? AND trade_id = ? AND forgotten = 0""",
                (user_id, trade_id),
            ).fetchone()
            if existing:
                return _row_to_dict(existing)

        # Fetch trade
        trade_row = _conn.execute(
            """SELECT id, symbol, side, shares, entry_price, exit_price,
                      entry_date, exit_date, original_stop, setup, notes,
                      pnl_dollar, fees, pnl_percent, r_multiple, hold_days, result,
                      mistake_tags, emotion_tags, regime
               FROM j2_trades WHERE id = ? AND user_id = ?""",
            (trade_id, user_id),
        ).fetchone()
        option = None if trade_row is not None else _option_trade(_conn, trade_id, user_id)
        if trade_row is None and option is None:
            return {"error": f"trade {trade_id} not found"}
        trade = option[0] if option else _trade_row_to_dict(trade_row)
        about = option[1] if option else _share_lines(trade)

        # Setup 90d context
        from api.services.journal_two import coach_prompts
        end = datetime.now(timezone.utc)
        start = end - timedelta(days=90)
        recent_trades = coach_data_assembler._trades_in_range(_conn, user_id, account_id, start, end)
        setup_name = trade.get("setup")
        setup_trades = [t for t in recent_trades if t.get("setup") == setup_name] if setup_name else recent_trades
        setup_agg = coach_data_assembler._aggregate_trades(setup_trades)

        # Trader profile
        profile_row = _conn.execute(
            "SELECT trader_profile FROM j2_accounts WHERE id = ? AND user_id = ?",
            (account_id, user_id),
        ).fetchone()
        profile = (profile_row["trader_profile"] or "")[:1500] if profile_row else ""

        # Build user message
        parts = [
            "# Trade post-mortem request",
            "",
            "## The trade",
            *about,
            "",
            f"## Setup performance over last 90 days ({setup_name or 'all'})",
            f"- Trades: {setup_agg.get('trade_count', 0)}",
            f"- Wins/Losses: {setup_agg.get('wins', 0)}/{setup_agg.get('losses', 0)}",
            f"- Avg R: {coach_prompts.average_r(setup_agg)}",
            f"- Net P&L: {coach_prompts._signed_money(setup_agg.get('net_pnl_dollar'))}",
            f"- Profit factor: {coach_words.profit_factor(setup_agg.get('profit_factor'))}",
            "",
        ]
        if profile:
            parts.append("## Trader profile")
            parts.append(profile)
            parts.append("")
        parts.append("Write the post-mortem. Be Compass.")
        user_message = "\n".join(parts)

        system_prompt = getattr(
            coach_prompts, "COMPASS_TRADE_REVIEW_PROMPT",
            "You are Compass. Write a 3-5 sentence post-mortem on this trade. Cite at least one specific data point and end with one specific takeaway."
        )

        active_client = client or AnthropicReviewClient()
        response = active_client.write_review(
            system_prompt=system_prompt, user_message=user_message,
            user_id=user_id,
        )
        body = (response.get("body") or "").strip()
        summary = body[:200] if body else ""

        # Persist (UNIQUE constraint REPLACES on conflict)
        rid = str(uuid.uuid4())
        now_iso = datetime.now(timezone.utc).isoformat()
        meta = json.dumps({"setup": setup_name, "regime": trade.get("regime"),
                           "regenerated": bool(regenerate)})
        _conn.execute(
            """INSERT OR REPLACE INTO j2_trade_reviews
               (id, user_id, account_id, trade_id, body, summary, metadata,
                feedback, forgotten, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0, ?)""",
            (rid, user_id, account_id, trade_id, body, summary, meta, now_iso),
        )
        _conn.commit()
        return {
            "id": rid, "body": body, "summary": summary,
            "metadata": json.loads(meta), "feedback": None,
            "created_at": now_iso, "trade_id": trade_id,
        }
    finally:
        if _close:
            _conn.close()


def list_reviews(*, user_id: str, account_id: str, limit: int = 50, trade_id: str | None = None, conn=None) -> dict:
    """The latest reviews of an account; with `trade_id` the one of that trade, whichever account it was written in. One of a trade that
    was deleted since is not listed: the voice read it out as "your latest review"."""
    _conn, _close = _get_conn(conn)
    try:
        rows = _conn.execute(
            f"""SELECT id, body, summary, metadata, feedback, created_at, trade_id
               FROM j2_trade_reviews r
               WHERE user_id = ? AND {'trade_id' if trade_id else 'account_id'} = ? AND forgotten = 0 AND {REVIEWED_TRADE_IS_THERE}
               ORDER BY created_at DESC LIMIT ?""",
            (user_id, trade_id or account_id, limit),
        ).fetchall()
        return {"reviews": [_row_to_dict(r) for r in rows]}
    finally:
        if _close:
            _conn.close()


def get_review(review_id: str, *, user_id: str, conn=None) -> dict | None:
    _conn, _close = _get_conn(conn)
    try:
        row = _conn.execute(
            """SELECT id, body, summary, metadata, feedback, created_at, trade_id
               FROM j2_trade_reviews
               WHERE id = ? AND user_id = ? AND forgotten = 0""",
            (review_id, user_id),
        ).fetchone()
        return _row_to_dict(row) if row else None
    finally:
        if _close:
            _conn.close()


def set_feedback(review_id: str, *, feedback: str, user_id: str, conn=None) -> int:
    _conn, _close = _get_conn(conn)
    try:
        cur = _conn.execute(
            "UPDATE j2_trade_reviews SET feedback = ? WHERE id = ? AND user_id = ?",
            (feedback, review_id, user_id),
        )
        _conn.commit()

        # Active feedback trimming
        if feedback == "unhelpful" and cur.rowcount > 0:
            try:
                row = _conn.execute(
                    "SELECT account_id, body FROM j2_trade_reviews WHERE id = ?",
                    (review_id,),
                ).fetchone()
                if row and row["account_id"]:
                    from api.services.journal_two import profile_suggestions as ps
                    ps.auto_create_from_unhelpful_feedback(
                        user_id=user_id, account_id=row["account_id"],
                        source_type="trade_review", source_id=review_id,
                        source_body=row["body"] or "",
                        conn=_conn,
                    )
            except Exception:
                pass

        return cur.rowcount
    finally:
        if _close:
            _conn.close()


def forget_review(review_id: str, *, user_id: str, conn=None) -> int:
    _conn, _close = _get_conn(conn)
    try:
        cur = _conn.execute(
            "UPDATE j2_trade_reviews SET forgotten = 1 WHERE id = ? AND user_id = ?",
            (review_id, user_id),
        )
        _conn.commit()
        return cur.rowcount
    finally:
        if _close:
            _conn.close()


def replaces_forgotten(user_id: str, trade_id: str, conn=None) -> bool:
    """Would a generate for this trade re-buy a review the member forgot? See
    `coach.replaces_forgotten`: forget + generate is the regenerate door."""
    _conn, _close = _get_conn(conn)
    try:
        row = _conn.execute(
            "SELECT forgotten FROM j2_trade_reviews WHERE user_id = ? AND trade_id = ?",
            (user_id, trade_id),
        ).fetchone()
        return bool(row and row[0])
    finally:
        if _close:
            _conn.close()


def _row_to_dict(row) -> dict:
    if row is None:
        return None
    try:
        meta = json.loads(row["metadata"]) if row["metadata"] else {}
    except (TypeError, json.JSONDecodeError):
        meta = {}
    return {
        "id": row["id"], "body": row["body"], "summary": row["summary"] or "",
        "metadata": meta, "feedback": row["feedback"],
        "created_at": row["created_at"], "trade_id": row["trade_id"],
    }
