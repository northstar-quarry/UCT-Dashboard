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
from api.services.journal_two import timeutil
from api.services.journal_two import trades as trades_service
from api.services.journal_two.broker import activities_store, fill_match, hand_over, untold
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


def _clocks(activities: list[dict], own: dict[str, list[str]], waited: dict[str, dict[str, str]], memo: dict[str, str]) -> dict[int, str]:
    """When each record that has the day alone was filled, as far as we know, by its place in `activities`. A clock is one record's and no
    other's. First come those with a fill of their own, then those that waited when the broker was linked again (by words and price: each
    record's own, else the earliest left), and last the older ones, which name a record by its words alone: equal orders of a day go on having
    one between them, for without it an order dated by its settlement stands a day after the sale of what it bought. The version before gave
    them to records up to two days off. So a day counts only if it is one this broker gives: the day of the trade, or a later one if it dates
    by settlement (what most of its records say), never an earlier one."""
    alone = [i for i, act in enumerate(activities) if isinstance(act, dict) and "T00:00:00" in str(adapter.normalize_date(act) or "")]
    ident = {i: str(activities[i].get("id") or "") for i in alone}
    clocks = {i: min(own[ident[i]], key=timeutil.instant) for i in alone if ident[i] in own}

    def same_moment(one: str, other: str) -> bool:
        return abs(timeutil.instant(one) - timeutil.instant(other)) <= fill_match.SAME_MOMENT_SECONDS

    def later(i: int, clock: str) -> int:
        """By how many days the record is dated after that clock. The night session from 8 PM on is the next day's."""
        apart = (fill_match.ordinal(adapter.normalize_date(activities[i])) or 0) - (fill_match.ordinal(timeutil.compute_trading_day_et(clock)) or 0)
        return 0 if apart == 1 and (timeutil.compute_hour_et(clock) or 0) >= 20 else apart

    if waited:
        left = {i: waited.get(fill_match.clock_key(activities[i], priced=True), {}) for i in alone}
        for i in [i for i in alone if left[i]]:
            if ident[i] in left[i]:
                clocks.setdefault(i, left[i].pop(ident[i]))
            elif i in clocks:      # its fill was seen again after the broker was linked again
                for name in [name for name, clock in left[i].items() if same_moment(clock, clocks[i])][:1]:
                    del left[i][name]
        for i in [i for i in alone if i not in clocks and left[i]]:
            if left[i]:
                clocks[i] = left[i].pop(min(left[i], key=lambda name: timeutil.instant(left[i][name])))
    if memo:
        known, asking = {}, {}
        for i in alone:
            words = fill_match.clock_key(activities[i])
            if i in clocks:
                known.setdefault(words, []).extend(own.get(ident[i]) or [clocks[i]])
            elif words in memo:
                asking.setdefault(words, []).append(i)
        older = {i: memo[words] for words, of in asking.items() if not any(same_moment(memo[words], clock) for clock in known.get(words, ())) for i in of}
        apart = {i: later(i, clock) for i, clock in older.items()}
        dated = [later(i, clock) for i, clock in clocks.items()] + [*apart.values()]
        by_trade, by_settlement = sum(d == 0 for d in dated), sum(d > 0 for d in dated)
        clocks.update({i: clock for i, clock in older.items()
                       if (apart[i] == 0 and by_trade >= by_settlement) or (apart[i] > 0 and by_trade <= by_settlement)})
    return clocks


def _enrich_precise_times(
    user_id: str,
    broker_account_id: str,
    activities: list[dict],
    conn: sqlite3.Connection | None,
) -> list[dict]:
    """Re-apply real execution times to date-only activity stamps.

    Date-only brokers (the Schwab family) stamp every transaction at
    midnight UTC — but the Recent Orders rail SAW the true execution time in
    its provisional row, and prune_provisional wrote down which record took
    that row's place, and when it was filled (j2_broker_fill_records). This
    swaps the timestamp back in (a COPY — the raw ledger is never mutated),
    so trades reconstruct with real entry/exit times, hour-of-day analytics
    stop being silently empty for these members, and the trading-day spine
    gets a real clock instead of a fallback. A record with no fill of its own
    is looked up in j2_broker_precise_times (`_clocks`). No memo → unchanged."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        own: dict[str, list[str]] = {}
        for r in conn.execute("SELECT record_id, filled_at FROM j2_broker_fill_records WHERE user_id = ? AND broker_account_id = ? "
                              "AND filled_at NOT LIKE '%T00:00:00%'", (user_id, broker_account_id)):
            own.setdefault(r["record_id"], []).append(r["filled_at"])
        memo: dict[str, str] = {}
        waited: dict[str, dict[str, str]] = {}      # {words and price: {the record as the link before this one called it: its clock}}
        for r in conn.execute("SELECT match_key, precise_ts FROM j2_broker_precise_times WHERE user_id = ? AND broker_account_id = ?",
                              (user_id, broker_account_id)):
            words, priced, its = r["match_key"].partition("|@")
            if priced:
                price, _, record_id = its.partition("|")
                waited.setdefault(f"{words}|@{price}", {})[record_id] = r["precise_ts"]
            else:
                memo[words] = r["precise_ts"]
    finally:
        if owned:
            conn.close()
    if not own and not memo and not waited:
        return activities
    out = list(activities)
    for i, clock in _clocks(activities, own, waited, memo).items():
        out[i] = {**activities[i], "trade_date": clock}
    return out


def _fees_follow(user_id: str, j2_account_id: str, trades: list[dict], conn: sqlite3.Connection | None) -> set[str]:
    """The external ids of the account's trades that are there already. Such a row stays as it is (a trade the member counts again, against
    the import, goes on counting); only its fees follow the broker's record. The fills caught on the day name none, and at a broker that
    sends the day alone the record gives the same trade, which kept "no fees" for good (until 2026-12-30). One that was moved to another
    account is there as well, and stays as it is altogether."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        there = {r["external_id"]: round(float(r["fees"] or 0), 2) for r in conn.execute(
            "SELECT external_id, fees FROM j2_trades WHERE user_id = ? AND account_id = ? AND source = 'broker' AND external_id IS NOT NULL",
            (user_id, j2_account_id))}
        moved = {r["external_id"] for r in conn.execute("SELECT external_id FROM j2_trades WHERE user_id = ? AND source = 'moved'", (user_id,))}
        booked = {t["externalId"]: round(float(t.get("fees") or 0), 2) for t in trades}
        late = [(fees, user_id, ext) for ext, fees in booked.items() if fees and fees != there.get(ext, fees)]
        for part in activities_store.in_portions(late):
            conn.executemany("UPDATE j2_trades SET fees = ? WHERE user_id = ? AND external_id = ?", part)
            conn.commit()
        return set(there) | moved
    finally:
        if owned:
            conn.close()


def _held_now(fifo_out: dict, explained: set[str]) -> dict[str, float]:
    """{stock: how many are held after all that the records tell, below 0 for sold short}, for those of which we know what was there before."""
    held = dict(fifo_out["spare"])
    for p in fifo_out["open_positions"]:
        held[p["symbol"]] = held.get(p["symbol"], 0.0) + (p["shares"] if p["side"] == "Long" else -p["shares"])
    return {s: round(held.get(s, 0.0), 4) for s in explained}


def reconstruct_account(
    user_id: str,
    broker_account_id: str,
    j2_account_id: str,
    activities: list[dict],
    settings: dict[str, Any],
    conn: sqlite3.Connection | None = None,
    transfer_price_fn=None,
    listed: tuple[dict[str, dict], str | None] | None = None,
) -> dict[str, Any]:
    """Reconstruct + persist equity/short round-trip trades from this
    account's activities. Returns a summary including the leftover open
    positions and the option events (for later phases).

    `listed`: what the broker says is held, {stock: {units, below 0 for sold
    short, average}}, and when it made that list: shares nobody told of show
    there (broker/untold.py). The look for new fills asks for none and goes by
    the lists before."""
    activities = _enrich_precise_times(user_id, broker_account_id, activities, conn)
    part = adapter.partition(activities)
    purchases, dividends = adapter.share_income(activities, part["equity_fills"])
    fills = part["equity_fills"] + purchases
    adjustments = part["share_adjustments"]
    if adjustments:
        _resolve_transfer_basis(adjustments, transfer_price_fn or _daily_close_near)
    adjustments = adjustments + dividends
    movements = adapter.share_movements(fills, adjustments)
    cost = [(f.price, f.price + (f.fee or 0.0) / f.shares) if f.shares else () for f in fills] + [()] * len(adjustments)
    came, explained = untold.read(user_id, broker_account_id, [(*m, *c) for m, c in zip(movements, cost)], listed, conn)
    fifo_out = fifo.reconstruct_trades(fills, allow_shorts=True, adjustments=adjustments + came)
    trades = fifo_out["trades"]
    assign_external_ids(broker_account_id, trades)

    # FIX-C — turn fifo's phantomShortSuspect SIGNAL into an analytics exclusion,
    # but ONLY when the activity history is PROVABLY truncated (the broker's own
    # first_transaction_date predates our earliest activity). The trade is still
    # imported and still shown in the trade list/export — only stat aggregates
    # skip it, and the user can un-flag it. external_id is unaffected (it hashes
    # only symbol/side/dates/shares/prices), so idempotency is preserved.
    # Where the broker's list of holdings is explained there is nothing to
    # suspect: what was held before the records is known, and was sold first
    # (unless nobody can say yet whether it was there before them).
    truncated = _history_truncated(
        user_id, broker_account_id, part["equity_fills"], conn=conn
    )
    phantom_suspects = 0
    clear = (explained or set()) - {a["symbol"] for a in came if a["certain"] is None}
    for t in trades:
        flagged = bool(t.get("phantomShortSuspect")) and truncated and t["symbol"] not in clear
        t["analyticsExcluded"] = flagged
        if flagged:
            phantom_suspects += 1

    # Corrections heal: because reconstruction runs over the FULL (already
    # ledger-healed) activity history every sync, the trade/strategy sets above
    # are the COMPLETE desired state. Prune any broker-sourced rows for this
    # account that are no longer desired — i.e. their source activity was
    # voided/amended at the broker. Manual rows (source != 'broker') are never
    # touched. Unchanged rows keep their id (and any linked Compass reviews), and
    # one that replaces another takes its place, with the member's work (hand_over):
    # the new ones are stored there, so that both happen or neither does.
    desired = {t["externalId"] for t in trades}
    had = _fees_follow(user_id, j2_account_id, trades, conn)
    new = {t["externalId"]: t for t in trades if t["externalId"] not in had}
    since = hand_over.linked_at(broker_account_id, conn)
    how = {"account_id": j2_account_id, "source": "broker"}
    if new:      # read before the lock is taken
        how["regime_for_day"] = trades_service._import_regime_lookup("broker")
    ins = {"imported": 0, "skipped": len(trades) - len(new)}

    def store(c, ids) -> None:
        for k, n in trades_service.bulk_insert_trades(user_id, [new[ext] for ext in ids], settings, conn=c, **how).items():
            ins[k] += n

    pruned_trades = hand_over.shares(user_id, j2_account_id, desired, new, since, conn=conn, store=store)

    # Single-leg option strategies (incl. expiration/assignment/exercise), the same way.
    from api.services.journal_two.broker import option_reconstruct
    opt_res = option_reconstruct.reconstruct_options(
        user_id, broker_account_id, j2_account_id, part["option_events"], conn=conn, since=since
    )

    return {
        "imported": ins["imported"],
        "skipped": ins["skipped"],
        "tradesReconstructed": len(trades),
        "prunedTrades": pruned_trades,
        "prunedOptions": opt_res["pruned"],
        "openPositions": fifo_out["open_positions"],
        "heldNow": _held_now(fifo_out, explained or set()),
        "movements": movements,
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
