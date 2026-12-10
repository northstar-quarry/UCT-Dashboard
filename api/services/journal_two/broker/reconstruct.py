"""Reconstruct broker trades from a stream of SnapTrade activities.

Pipeline:
  activities → adapter.partition → fifo.reconstruct_trades(allow_shorts=True)
            → deterministic external_id per round-trip → bulk_insert (skip dups)

Idempotency: each reconstructed round-trip gets a STABLE fingerprint derived
from (broker account, symbol, side, dates, shares, prices) plus an ordinal
that disambiguates genuinely-identical round-trips. Because FIFO walks the
same sorted fills every run, the ordinals are stable, so re-running over the
same activity history imports zero duplicate trades.

Open positions (FIFO leftovers) and option events are returned for the
holdings reconciliation (Phase 3) and option reconstruction (Phase 4); this
module only writes equity/short round-trip trades.
"""

from __future__ import annotations

import hashlib
import sqlite3
from typing import Any

from api.services.auth_db import get_connection
from api.services.journal_two import trades as trades_service
from api.services.journal_two.broker import snaptrade_adapter as adapter
from api.services.journal_two import fifo


def _fingerprint(broker_account_id: str, t: dict, ordinal: int) -> str:
    base = "|".join(str(x) for x in (
        broker_account_id, t["symbol"], t["side"], t["entryDate"], t["exitDate"],
        t["shares"], t["entryPrice"], t["exitPrice"], ordinal,
    ))
    return "bk:" + hashlib.sha1(base.encode("utf-8")).hexdigest()


def assign_external_ids(broker_account_id: str, trades: list[dict]) -> None:
    """Stamp a stable externalId on each reconstructed trade in place.
    Identical round-trips are disambiguated by a deterministic ordinal."""
    seen: dict[str, int] = {}
    for t in trades:
        key = "|".join(str(x) for x in (
            t["symbol"], t["side"], t["entryDate"], t["exitDate"],
            t["shares"], t["entryPrice"], t["exitPrice"],
        ))
        n = seen.get(key, 0)
        seen[key] = n + 1
        t["externalId"] = _fingerprint(broker_account_id, t, n)


def _daily_close_near(symbol: str, date_iso: str) -> float | None:
    """Best-effort split-adjusted daily close on/just before `date_iso` —
    the basis estimate for a share transfer-in whose activity carries no
    price (the true basis lives in the sending account's history). Never
    raises; returns None when bars are unavailable (offline/tests)."""
    try:
        from datetime import date as _date, timedelta
        from api.services import massive
        d = _date.fromisoformat(date_iso[:10])
        bars = massive.get_daily_agg(
            symbol, (d - timedelta(days=7)).isoformat(), d.isoformat(),
            adjusted=True, map_symbol=True,
        )
        closes = [b.get("c") for b in (bars or []) if b.get("c")]
        return float(closes[-1]) if closes else None
    except Exception:
        return None


def _resolve_transfer_basis(adjustments: list[dict], price_fn) -> None:
    """Fill in a per-share price for transfer adjustments that lack one.
    Transfers-IN need it as the FIFO lot basis; transfers-OUT need it so the
    cash-flow ledger can value the outgoing shares as an external flow."""
    for a in adjustments:
        if a["kind"] == "transfer" and not a.get("price"):
            p = price_fn(a["symbol"], a["date"])
            if p and p > 0:
                a["price"] = p


def _history_truncated(
    user_id: str, broker_account_id: str, fills: list, conn=None,
) -> bool:
    """True when the broker's own ``first_transaction_date`` (persisted by a
    PRIOR sync via connections.record_holdings_meta) is EARLIER than the
    earliest activity in this reconstruction — i.e. our window starts
    mid-story, so a SELL on a flat book can legitimately be closing a position
    opened BEFORE the window (the phantom-short cause).

    Conservative by construction: an unknown/absent first_transaction_date
    returns False, so a genuine intraday/swing short is NEVER mislabeled.
    Never raises.
    """
    from api.services.journal_two.broker import connections
    try:
        acct = connections.get_broker_account(user_id, broker_account_id, conn=conn)
    except Exception:  # noqa: BLE001 — advisory signal only
        return False
    ftd = (acct or {}).get("firstTransactionDate")
    if not ftd:
        return False
    earliest = min((f.date[:10] for f in fills if getattr(f, "date", None)), default=None)
    if not earliest:
        return False
    return str(ftd)[:10] < earliest


def _enrich_precise_times(
    user_id: str,
    broker_account_id: str,
    activities: list[dict],
    conn: sqlite3.Connection | None,
) -> list[dict]:
    """Re-apply real execution times to date-only activity stamps.

    Date-only brokers (the Schwab family) stamp every transaction at
    midnight UTC — but the Recent Orders rail SAW the true execution time in
    its provisional row, and prune_provisional preserved it in
    j2_broker_precise_times keyed by the real activity's match key. This
    swaps the timestamp back in (a COPY — the raw ledger is never mutated),
    so trades reconstruct with real entry/exit times, hour-of-day analytics
    stop being silently empty for these members, and the trading-day spine
    gets a real clock instead of a fallback. No memo → unchanged."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        rows = conn.execute(
            "SELECT match_key, precise_ts FROM j2_broker_precise_times "
            "WHERE user_id = ? AND broker_account_id = ?",
            (user_id, broker_account_id),
        ).fetchall()
    finally:
        if owned:
            conn.close()
    if not rows:
        return activities
    memo = {r["match_key"]: r["precise_ts"] for r in rows}

    def _contract_key(act: dict) -> str:
        osym = act.get("option_symbol")
        if not isinstance(osym, dict):
            return ""
        return "|".join([
            str(osym.get("strike_price") or osym.get("strike") or ""),
            str(osym.get("expiration_date") or osym.get("expiration") or "")[:10],
            str(osym.get("option_type") or osym.get("type") or "")[:1].upper(),
        ])

    out = []
    for act in activities:
        if not isinstance(act, dict):
            out.append(act)
            continue
        stamped = str(adapter.normalize_date(act) or "")
        if "T00:00:00" not in stamped:
            out.append(act)          # already has a real clock
            continue
        try:
            units = round(abs(float(act.get("units") or 0)), 4)
        except (TypeError, ValueError):
            units = 0.0
        key = "|".join([
            (adapter.extract_symbol(act) or "").upper(),
            str(act.get("type") or "").upper(),
            str(units),
            stamped[:10],
            _contract_key(act),
        ])
        precise = memo.get(key)
        if precise:
            out.append({**act, "trade_date": precise})
        else:
            out.append(act)
    return out


def reconstruct_account(
    user_id: str,
    broker_account_id: str,
    j2_account_id: str,
    activities: list[dict],
    settings: dict[str, Any],
    conn: sqlite3.Connection | None = None,
    transfer_price_fn=None,
) -> dict[str, Any]:
    """Reconstruct + persist equity/short round-trip trades from this
    account's activities. Returns a summary including the leftover open
    positions and the option events (for later phases)."""
    activities = _enrich_precise_times(user_id, broker_account_id, activities, conn)
    part = adapter.partition(activities)
    adjustments = part["share_adjustments"]
    if adjustments:
        _resolve_transfer_basis(adjustments, transfer_price_fn or _daily_close_near)
    fifo_out = fifo.reconstruct_trades(
        part["equity_fills"], allow_shorts=True, adjustments=adjustments
    )
    trades = fifo_out["trades"]
    assign_external_ids(broker_account_id, trades)

    # FIX-C — turn fifo's phantomShortSuspect SIGNAL into an analytics exclusion,
    # but ONLY when the activity history is PROVABLY truncated (the broker's own
    # first_transaction_date predates our earliest activity). The trade is still
    # imported and still shown in the trade list/export — only stat aggregates
    # skip it, and the user can un-flag it. external_id is unaffected (it hashes
    # only symbol/side/dates/shares/prices), so idempotency is preserved.
    truncated = _history_truncated(
        user_id, broker_account_id, part["equity_fills"], conn=conn
    )
    phantom_suspects = 0
    for t in trades:
        flagged = bool(t.get("phantomShortSuspect")) and truncated
        t["analyticsExcluded"] = flagged
        if flagged:
            phantom_suspects += 1

    ins = trades_service.bulk_insert_trades(
        user_id, trades, settings, conn=conn,
        account_id=j2_account_id, source="broker",
    )

    # Single-leg option strategies (incl. expiration/assignment/exercise).
    from api.services.journal_two.broker import option_reconstruct
    opt_res = option_reconstruct.reconstruct_options(
        user_id, broker_account_id, j2_account_id, part["option_events"], conn=conn
    )

    # Corrections heal: because reconstruction runs over the FULL (already
    # ledger-healed) activity history every sync, the trade/strategy sets above
    # are the COMPLETE desired state. Prune any broker-sourced rows for this
    # account that are no longer desired — i.e. their source activity was
    # voided/amended at the broker. Manual rows (source != 'broker') are never
    # touched. Unchanged rows keep their id (and any linked Compass reviews).
    desired_trade_exts = {t["externalId"] for t in trades}
    pruned_trades = _prune_broker_trades(user_id, j2_account_id, desired_trade_exts, conn=conn)
    pruned_options = _prune_broker_option_strategies(
        user_id, j2_account_id, opt_res.get("desiredExternalIds", set()), conn=conn
    )

    return {
        "imported": ins["imported"],
        "skipped": ins["skipped"],
        "tradesReconstructed": len(trades),
        "prunedTrades": pruned_trades,
        "prunedOptions": pruned_options,
        "openPositions": fifo_out["open_positions"],
        "phantomShortSuspects": phantom_suspects,
        "historyTruncated": truncated,
        "optionEvents": part["option_events"],
        "optionsImported": opt_res["imported"],
        "optionsSkipped": opt_res["skipped"],
        "cashCount": len(part["cash"]),
        "transferCount": len(part["transfers"]),
        "shareAdjustments": len(adjustments),
        "fifoErrors": fifo_out["errors"],
        "skippedActivities": part["skipped"],
    }


def _prune_broker_trades(user_id, j2_account_id, desired_exts, conn=None) -> int:
    """Delete broker-sourced trades for the account whose external_id is no
    longer in the desired set (voided/amended source activities)."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        rows = conn.execute(
            "SELECT id, external_id FROM j2_trades "
            "WHERE user_id = ? AND account_id = ? AND source = 'broker' "
            "AND external_id IS NOT NULL",
            (user_id, j2_account_id),
        ).fetchall()
        stale = [r["id"] for r in rows if r["external_id"] not in desired_exts]
        if stale:
            _hand_over_then_delete(conn, user_id, j2_account_id, stale, desired_exts)
        return len(stale)
    finally:
        if owned:
            conn.close()


#: what the MEMBER added to a trade (everything else on the row is the broker's fact)
_MEMBER_TEXT = ("setup", "notes", "mistake_tags", "emotion_tags")


def _hand_over_then_delete(conn, user_id, j2_account_id, stale_ids, desired_exts) -> int:
    """Delete the trades that are no longer desired, but first hand each one's identity to the
    trade that REPLACED it. Returns how many were handed over.

    A fill first arrives from the recent-orders poll (provisional), the trade built from it gets
    an id hashed from its dates and prices, and the member may tag it, write on it or have it
    reviewed the same afternoon. When the broker's official record lands with a slightly
    different time or price, the hash changes: until 2026-12-09 the tagged row was deleted and
    an empty one took its place. Now the replacement (same account, symbol, side, shares and
    New York day, itself untouched by the member, each used once) TAKES THE OLD ROW'S ID, so
    everything keyed by the trade id (reviews, links, notes that cite it) still points at it,
    and takes the member's setup, notes, tags, real stop and hand exclusion. The broker's own
    facts (prices, times, result) are the new row's. No replacement: deleted as before (the
    fill was voided at the broker)."""
    marks = ",".join("?" for _ in stale_ids)
    old_rows = conn.execute(f"SELECT * FROM j2_trades WHERE id IN ({marks})", list(stale_ids)).fetchall()
    fresh = conn.execute(
        "SELECT * FROM j2_trades WHERE user_id = ? AND account_id = ? AND source = 'broker' "
        "AND external_id IS NOT NULL ORDER BY created_at DESC, id",
        (user_id, j2_account_id)).fetchall()
    stale_set = set(stale_ids)
    free = [r for r in fresh if r["id"] not in stale_set and r["external_id"] in desired_exts
            and not any((r[c] or "") not in ("", "[]") for c in _MEMBER_TEXT)]
    handed = 0
    conn.execute("BEGIN")
    try:
        for o in old_rows:
            conn.execute("DELETE FROM j2_trades WHERE id = ?", (o["id"],))
            heir = next((n for n in free
                         if n["symbol"] == o["symbol"] and n["side"] == o["side"]
                         and abs(float(n["shares"]) - float(o["shares"])) < 1e-9
                         and n["trading_day_et"] == o["trading_day_et"]), None)
            if heir is None:
                continue
            free.remove(heir)
            # a broker import stores the entry price as a placeholder stop: only a stop the
            # member really set travels, with the R it gives
            real_stop = o["original_stop"] is not None and o["original_stop"] != o["entry_price"]
            by_hand = bool(o["analytics_excluded"]) and (o["analytics_excluded_reason"] in (None, "manual"))
            conn.execute(
                "UPDATE j2_trades SET id = ?, created_at = ?, setup = ?, notes = ?, mistake_tags = ?, "
                "emotion_tags = ?, original_stop = ?, r_multiple = ?, analytics_excluded = ?, "
                "analytics_excluded_reason = ? WHERE id = ?",
                (o["id"], o["created_at"], o["setup"], o["notes"], o["mistake_tags"], o["emotion_tags"],
                 o["original_stop"] if real_stop else heir["original_stop"],
                 o["r_multiple"] if real_stop else heir["r_multiple"],
                 1 if by_hand else heir["analytics_excluded"],
                 "manual" if by_hand else heir["analytics_excluded_reason"],
                 heir["id"]))
            handed += 1
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return handed


def _prune_broker_option_strategies(user_id, j2_account_id, desired_exts, conn=None) -> int:
    """Delete broker-sourced option strategies (legs cascade) no longer desired."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        rows = conn.execute(
            "SELECT id, external_id FROM j2_option_strategies "
            "WHERE user_id = ? AND account_id = ? AND source = 'broker' "
            "AND external_id IS NOT NULL",
            (user_id, j2_account_id),
        ).fetchall()
        # `desired_exts` covers only ACTIVITY-derived ids ('bkopt:…'). Carried-in
        # holdings-sourced strategies ('bkoptpos:…') are owned by
        # `reconcile_option_holdings` — pruning them here deleted + recreated
        # every carried lot each sync (new id, entry re-stamped, user
        # enrichments lost).
        stale = [
            r["id"] for r in rows
            if r["external_id"] not in desired_exts
            and not str(r["external_id"]).startswith("bkoptpos:")
        ]
        if stale:
            conn.executemany("DELETE FROM j2_option_strategies WHERE id = ?", [(i,) for i in stale])
            conn.commit()
        return len(stale)
    finally:
        if owned:
            conn.close()
