"""Reconstruct single-leg option strategies from SnapTrade option events.

Per the v1 non-goal, we do NOT auto-group legs into multi-leg strategies
(verticals/condors) — every option contract round-trip becomes its own
single-leg strategy (long/short call/put). The user can merge legs later
via the manual options UI.

Per-contract FIFO (signed, like the equity engine): open events accumulate
lots; close events consume them oldest-first and emit a closed strategy.
Lifecycle events close the open position too, or the part of it that the
record of an assignment or exercise names:
  • expiration  -> closed worthless (exit price 0), status 'expired'
  • assignment  -> status 'assigned', option exit 0 (the resulting stock
                   leg arrives separately as an equity activity → handled
                   by the equity pipeline; double-counting avoided)
  • exercise    -> status 'closed', option exit 0 (stock leg via equity feed)
An option on an index ends in cash, however it ended: what it paid is its exit
(cash_settled.py).

Unclosed opens become status='open' strategies. Idempotent via a stable
external_id per strategy (re-running over the same events = 0 duplicates).
Reuses the calc helpers in options.py so P&L matches the manual options path.
"""

from __future__ import annotations

import bisect
import hashlib
import json
import math
import re
import sqlite3
import uuid
from collections import deque
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable, Iterable, Iterator, NamedTuple

from api.services.auth_db import get_connection
from api.services.journal_two import options as opt
from api.services.journal_two import timeutil, trade_refs
from api.services.journal_two.broker import activities_store, cash_settled, fill_match, hand_over, snaptrade_adapter as adapter
# Imported as a MODULE, not `from … import _opt_contract_multiplier`: a
# from-import binds the function object at import time and severs this module
# from any patch/redefinition of the authority (lesson_from_import_severs_a_
# module_from_its_guards). `balances` is the ONE authority on contract size.
from api.services.journal_two.broker import balances as _balances


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _strategy_type(side: str, contract_type: str) -> str:
    # side: 'buy'|'sell'; contract_type: 'call'|'put'
    if side == "buy":
        return "long_call" if contract_type == "call" else "long_put"
    return "short_call" if contract_type == "call" else "short_put"


def _direction(strategy_type: str) -> str:
    return {
        "long_call": "bullish", "short_put": "bullish",
        "long_put": "bearish", "short_call": "bearish",
    }[strategy_type]


def _contract_key(ev: dict) -> tuple:
    return (ev["underlying"], ev["strike"], ev["expiration"], ev["contractType"])


def _resolve_side_openclose(ev: dict, current: str | None) -> tuple[str, str]:
    """Return (side, open_close) for an event, inferring from the current
    per-contract position when the broker didn't give an explicit BUY_TO_OPEN
    etc. (some report plain BUY/SELL)."""
    side = ev.get("side")
    oc = ev.get("openClose")
    if oc in ("open", "close") and side in ("buy", "sell"):
        return side, oc
    # Infer: a buy opens when flat/long, closes when short; sell is the mirror.
    if side == "buy":
        return "buy", ("close" if current == "short" else "open")
    if side == "sell":
        return "sell", ("close" if current == "long" else "open")
    return side or "buy", "open"


def _names(account_id: str, s: dict, ordinals: Iterable[int]) -> Iterator[str]:
    """`_fingerprint` for several numbers: what stands before the number is worked out once. `named_as_open` asks for fifty of each option, and
    the public page does that for every one: a second for 3,000 of them."""
    begun = hashlib.sha1("|".join(str(x) for x in (
        account_id, s["underlying"], s["strike"], s["expiration"], s["contractType"],
        s["strategy_type"], s["entry_date"], s.get("closed_at"), s["qty"],
        s["entry_price"], s.get("exit_price"), s.get("status"), "",
    )).encode("utf-8"))
    for ordinal in ordinals:
        one = begun.copy()
        one.update(str(ordinal).encode("utf-8"))
        yield "bkopt:" + one.hexdigest()


def _fingerprint(account_id: str, s: dict, ordinal: int) -> str:
    return next(_names(account_id, s, (ordinal,)))


def named_as_open(broker_account_ids: Iterable[str], t: dict) -> bool:
    """Does a trade carry the name of one that the broker's records hold open? The name says how it ended (`_fingerprint`), so one that
    has ended and is still named so was ended by the member. `t`: a row as hand_over reads it."""
    opened = {**t, "strike": float(t["leg_strike"]), "expiration": t["leg_expiration"], "contractType": t["leg_type"],
              "qty": float(t["leg_record_qty"] or t["leg_qty"]),
              "entry_price": float(t["leg_entry"]), "closed_at": None, "exit_price": None, "status": "open"}
    return any(t["external_id"] == name for account_id in broker_account_ids for name in _names(account_id, opened, range(50)))


def _same_day_rank(ev: dict) -> int:
    """Tie-break for events sharing the same timestamp. Date-only brokers
    (Schwab reports every activity at midnight) lose intraday order, so row
    order is arbitrary — the explicit open/close labels are the only reliable
    sequencing signal: opens must replay before closes or a day-traded round
    trip strands the open AND fabricates a phantom lot from the close.
    Lifecycle events (expiration/assignment/exercise) settle after the day's
    trades."""
    if ev.get("eventKind") != "option_trade":
        return 3
    oc = ev.get("openClose")
    if oc == "open":
        return 0
    if oc == "close":
        return 2
    return 1  # unlabeled buy/sell — keep arrival order between the two


def _traded_on(ev: dict) -> str | None:
    """A broker that dates by settlement writes what was traded on an option's last day under the day after it: it was traded by then.
    Until 2026-12-30 the expiry stood before that purchase, and the trade stayed open; or it ended what had been sold as well."""
    when, last = ev.get("date"), str(ev.get("expiration") or "")[:10]
    late = ev.get("eventKind") == "option_trade" and last and timeutil.compute_hour_et(when) is None and str(when or "")[:10] > last
    return last if late else when


def reconstruct_options(
    user_id: str,
    broker_account_id: str,
    j2_account_id: str,
    option_events: list[dict],
    conn: sqlite3.Connection | None = None,
    since: str | None = None,
) -> dict[str, Any]:
    """Build + persist single-leg option strategies from option events.
    `since` (when this link to the broker was made): the ones that are not
    built any more go, and the ones that replace them take over, in the same
    transaction (hand_over.options); without it the new ones are only stored."""
    # Sort chronologically (None dates last), opens-before-closes within a
    # timestamp tie, stable by row. One with the day alone, beside others of
    # that day whose clock is known (the look for new fills saw them): an
    # opening is the first of the day, a closing the last, and what happened
    # to the option comes after them. Until 2026-12-30 midnight counted as
    # its hour: a sale nobody had seen during the day, or the expiration on
    # the day of the purchase, stood before the purchase and closed nothing.
    # The trade was missing.
    events = sorted(option_events, key=lambda e: (
        e.get("date") is None, *timeutil.place_in_day(_traded_on(e), _same_day_rank(e) - 1.5), _same_day_rank(e), e.get("row", 0)))

    # Per-contract state: open lots (all same side) + side label.
    lots: dict[tuple, deque] = {}
    side_of: dict[tuple, str | None] = {}

    built: list[dict] = []  # strategy dicts ready to insert
    orphan_closes = 0
    known = _from_lists(user_id, j2_account_id, conn)      # what only the broker's list knows, or knew
    from_lists = {key: r for key, rs in known.items() for r in rs if r["status"] == "open" and not r.get("set_aside")}
    ends: dict[tuple, list[_End]] = {}
    ran_out: dict[tuple, list] = {}      # when, how many its records name, how many of the lots here they ended

    for ev in events:
        key = _contract_key(ev)
        q = lots.setdefault(key, deque())
        side_of.setdefault(key, None)
        cur = side_of[key]
        kind = ev["eventKind"]
        qty = ev.get("contracts") or 0
        price = ev.get("price")
        fee = ev.get("fee") or 0.0
        date = ev.get("date")

        if kind in ("option_expiration", "option_assignment", "option_exercise"):
            # Close at 0 (premium realized at entry; any intrinsic value flows
            # through the stock leg separately). An assignment or an exercise
            # ends as many as its record says, the oldest first, and all when
            # it names no number; an expiration ends whatever is still open.
            # (Until 2026-12-30 three of ten assigned ended all ten, and the
            # buy-back of the other seven found nothing open: thrown away.)
            status = {"option_expiration": "expired",
                      "option_assignment": "assigned",
                      "option_exercise": "closed"}[kind]
            runs_out, ended = kind == "option_expiration", 0.0
            # ⛔ (2027-01-02) An SPX call that ended $12.50 in the money was a total loss here: no shares come that could hold what it made.
            # None: nobody knows. The trade's name says 0 all the same, and the amount follows once it is known, as the fees do.
            paid = cash_settled.paid(ev, cur == "long" if cur else None) if adapter.ends_in_cash(ev["underlying"]) else 0.0
            remaining = qty if qty > 0 and not runs_out else math.inf
            while q and remaining > 0:
                lot = q[0]
                take = min(lot["qty"], remaining)
                built.append({**_mk_strategy(ev, cur, {**lot, "qty": take}, exit_price=0.0,
                                             exit_date=date, exit_fee=0.0, status=status), "paid": paid})
                lot["qty"] -= take
                remaining, ended = remaining - take, ended + take
                if lot["qty"] <= 0:
                    q.popleft()
            if not q:
                side_of[key] = None
            if runs_out:
                its = ran_out.setdefault(key, [date, 0.0, 0.0, paid])
                its[1], its[2] = its[1] + (qty if qty > 0 else math.inf), its[2] + ended
            elif remaining > 0:
                ends.setdefault(key, []).append(_End(status, date, remaining, paid))
            continue

        # A broker that writes a plain SELL: beside a row from its list that is the end of some of those, not a short of its own. (Until
        # 2026-12-30 five that only the list knew, two of them sold, stood here as five held and two written.)
        plain = cur is None and ev.get("openClose") not in ("open", "close")
        listed = next((r for r in known.get(key, ()) if _may_end(r, date, plain=True)), None) if plain else None
        side, oc = _resolve_side_openclose(ev, ("long" if listed["leg_side"] == "buy" else "short") if listed else cur)
        if qty <= 0 or price is None:
            continue

        if oc == "close" and cur is None:
            # Explicit close with no open position — the opening trade is
            # outside the broker's history window (e.g. Schwab's ~4-year cap).
            # Never fabricate a phantom lot from it; the P&L of a trade whose
            # entry we can't see is unknowable, unless the broker's list had
            # named what it held, and what that had cost (`_end_rows`).
            orphan_closes += 1
            ends.setdefault(key, []).append(_End("closed", date, qty, price, fee, side))
            continue

        if cur is None or oc == "open":
            q.append({"qty": qty, "price": price, "date": date, "fee": fee / qty})      # for one contract: see _entry_fee
            side_of[key] = "long" if side == "buy" else "short"
            continue

        # Closing event — consume open lots FIFO, emit one strategy per lot.
        remaining = qty
        while remaining > 0 and q:
            lot = q[0]
            take = min(lot["qty"], remaining)
            built.append(_mk_strategy(ev, cur, {**lot, "qty": take},
                                      exit_price=price, exit_date=date,
                                      exit_fee=fee * (take / qty) if qty else 0.0,
                                      status="closed"))
            lot["qty"] -= take
            remaining -= take
            if lot["qty"] <= 0:
                q.popleft()
        if not q:
            side_of[key] = None
        if remaining > 1e-9:      # more than the records had told of
            ends.setdefault(key, []).append(_End("closed", date, remaining, price, fee * remaining / qty, side))

    # What ran out of a contract, beyond the lots here: that of a row only the list knew. (Until 2026-12-30 a list that was behind made a row
    # for five that had run out and were booked. The record of the five must not end them once more: every dollar would count twice.)
    for key, (date, named, ended, paid) in ran_out.items():
        beyond = named - ended if ended else math.inf
        if beyond > 1e-9:
            ends.setdefault(key, []).append(_End("expired", date, beyond, paid))

    # Leftover open lots → open strategies.
    open_built: list[dict] = []
    for key, q in lots.items():
        s = side_of.get(key)
        for lot in q:
            if lot["qty"] > 0:
                open_built.append(_mk_open_strategy(key, s, lot))

    # BROKER-CLOSED PIN (2026-08-26 incident, second defect): when the
    # holdings reconcile deleted a contract's open lots because the broker no
    # longer holds it (sale executed, activity T+1-delayed), this ledger-only
    # reconstruction would cheerfully re-emit them — and under the DAILY sync
    # cadence the resurrected rows then stand ALL DAY (the fills-rail rebuild
    # is the only thing that runs between syncs). The reconcile records a
    # zero-held pin per contract; while the ledger total is unchanged, the
    # open lots stay suppressed. Any ledger movement (the sale delivering, a
    # genuine re-buy via activities or the fills rail) invalidates the pin
    # instantly — real trades still apply in minutes.
    stale_pins = _hold_back_broker_closed(user_id, broker_account_id, open_built, from_lists, conn)

    res = _persist(user_id, broker_account_id, j2_account_id, built + open_built, conn, since)
    res["orphanCloses"] = orphan_closes
    if any(hand_over.list_memory(r)["ended"] or (key in ends and (r["status"] == "open" or _clicked_away(r))) for key in lots for r in known.get(key, ())):
        _end_rows(user_id, j2_account_id, {key: ends.get(key, []) for key in lots}, conn)
    if stale_pins:
        _drop_holdings_memos(user_id, broker_account_id, stale_pins, conn)
    return res


def _as_open(t: dict) -> dict:
    """A row as hand_over reads it, in the words of `_OPEN_BROKER_OPT_SQL`."""
    return {**t, "s_entry": t["entry_date"], "s_created": t["created_at"], "strike": t["leg_strike"], "expiration": t["leg_expiration"], "contract_type": t["leg_type"]}


def _from_lists(user_id: str, j2_account_id: str, conn: sqlite3.Connection | None) -> dict[tuple, list[dict]]:
    """The account's option trades that only the broker's list of holdings knew, by contract, the oldest first: those that stand here, open or ended,
    and then those that a list has left out since (`set_aside`)."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        rows = [dict(r) for r in conn.execute(hand_over.OPTIONS + "WHERE s.user_id = ? AND s.account_id = ? AND s.source = 'broker' "
                                              "AND s.external_id LIKE 'bkoptpos:%'", (user_id, j2_account_id))]
        rows += hand_over.left_out(conn, user_id, j2_account_id)
    finally:
        if owned:
            conn.close()
    out: dict[tuple, list[dict]] = {}
    for r in sorted(map(_as_open, rows), key=lambda r: (bool(r.get("set_aside")), hand_over.first_seen(r), r["row_no"])):
        out.setdefault(_contract(r), []).append(r)
    return out


class _End(NamedTuple):
    """What the records ended, and no opening record is known of. `side`: that of the trade; None when they ran out, were assigned or exercised.
    `price` None: an index option, and nobody knows what it paid."""
    how: str
    when: str
    many: float
    price: float | None = 0.0
    fee: float = 0.0
    side: str | None = None


def _may_end(row: dict, when: str | None, plain: bool = False) -> bool:
    """May a sale of that time be one of what a row from the list stands for? Not before the row was first seen, nor after a list had left it out, or
    it had ended: at that moment by its records, on that day by the member. A day alone may be the day it settled, but not of a `plain` one, which may
    as well open something new."""
    earliest, latest = hand_over.moment(when)
    if plain and earliest < latest:
        earliest = timeutil.day_span(when)[0]
    if row.get("set_aside"):
        until = timeutil.instant(row["set_aside"])
    elif row["status"] == "open":
        until = math.inf
    elif hand_over.list_memory(row)["ended"]:
        until = hand_over.moment(row["closed_at"])[1] + fill_match.SAME_MOMENT_SECONDS
    else:
        until = timeutil.day_span(row["closed_at"])[1]
    return latest >= hand_over.first_seen(row) and earliest <= until


def _surely_after(row: dict, end: _End) -> bool:
    """Was that surely after the row was first seen? With the day alone: a sale, when the row was there before that day's market opened; what becomes of
    an option on its last day comes after the market has shut."""
    if timeutil.compute_hour_et(end.when) is not None:
        return timeutil.instant(end.when) >= hand_over.first_seen(row)
    return timeutil.day_span(end.when)[0] + (17 if end.side is None else 9.5) * 3600 >= hand_over.first_seen(row)


def _its_end(row: dict, free: list[list]) -> tuple[list[tuple[_End, float]], float]:
    """Of the ends of its contract (`free`: [end, how many of it are of no other row], the oldest first) those of this row, and how many of it have not
    ended. It takes them until all are gone that lists have ever named of it: what a list took off it was sold as well (`went`). A row from before
    that was written down has only those since a list last named it."""
    memory, closes, its = hand_over.list_memory(row), "sell" if row["leg_side"] == "buy" else "buy", []
    many = abs(float(row["leg_qty"] or 0.0)) + (memory["went"] or 0.0)
    named = -math.inf if memory["went"] is not None else timeutil.instant(row["broker_mark_synced_at"])
    for e in free:
        end, left = e
        take = min(left, many)
        if (take > 1e-9 and end.side in (None, closes) and hand_over.moment(end.when)[1] > named and _may_end(row, end.when) and _surely_after(row, end)):
            its.append((end, take))
            e[1], many = left - take, many - take
    return its, many


def _counted_elsewhere(conn, row: dict, still: list[dict]) -> bool:
    """May the row stand for trades that have ended here themselves, told of since or sold just before the list named it? Only for those that were
    bought by the time it was first seen, and of the ones before it for those at its price: a day trade in the same contract is none of it."""
    of = _told(conn, row, [r for r in still if _contract(r) == _contract(row)])
    seen = min(hand_over.first_seen(row), timeutil.instant(row["broker_mark_synced_at"] or row["s_created"]))

    def at_its_price(t: dict) -> bool:
        return not row["leg_entry"] or abs((t["leg_entry"] or 0.0) - row["leg_entry"]) <= _ABOUT
    return (any(hand_over.moment(t["entry_date"])[0] <= seen for t in (*of["named"], *of["told"]))
            or any(hand_over.moment(t["closed_at"])[1] >= hand_over.first_seen(row) - hand_over.LIST_LAGS_DAYS * 86400 and at_its_price(t)
                   for t in of["before"]))


def _end_rows(user_id: str, j2_account_id: str, ends: dict[tuple, list[_End]], conn: sqlite3.Connection | None) -> None:
    """The records say how options ended that only the list knew: they were sold, ran out, were assigned or exercised, as those the records know of
    would. One that a list had left out before its record came stands here again, ended. What was paid for it the list had said. Until 2026-12-30
    nothing was made of it: the trade was gone, with its result and what the member had written on it, or stood open until they ended it.

    Only when all of it has ended: of fewer the next list says how many are left. Not while it would be counted twice (`_counted_elsewhere`), nor
    when nobody knows what it had cost. How the member ended one stays as they said (`_clicked_away`: they said nothing); the record of a sale that
    a look had seen first may name another price, and its fee.

    `ends`: of every contract that the records know. When they no longer end all of a row, it stands open again (`_open_again`)."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        with activities_store.writing(conn):
            still = [dict(r) for r in conn.execute(_OPEN_BROKER_OPT_SQL, (user_id, j2_account_id))]
            for key, rows in _from_lists(user_id, j2_account_id, conn).items():
                free = [[end, end.many] for end in ends.get(key, ())]
                for row in rows if key in ends else ():
                    held, memory, stands = abs(float(row["leg_qty"] or 0.0)), hand_over.list_memory(row), row["status"] == "open"
                    was = [[*e] for e in free]
                    its, short = _its_end(row, free)
                    if memory["ended"] and not stands and (short > 1e-9 or not its):      # the record may name a later moment than the look did
                        free = was
                        its, short = _its_end({**row, "status": "open"}, free)
                        if short > 1e-9 or not its:
                            _open_again(conn, row, memory)
                            continue
                    clicked = _clicked_away(row) and any(end.price for end, _many in its)
                    if (short > 1e-9 or not its or not (stands or memory["ended"] or clicked) or (its[-1][0].side and not row["leg_entry"])
                            or (stands and _counted_elsewhere(conn, row, still))):
                        continue
                    left, got, fees = held, 0.0, 0.0
                    for end, many in reversed(its):      # the last ones: what went before them a list has taken off it
                        take = min(left, many)
                        left, got, fees = left - take, got + take * (end.price or 0.0), fees + end.fee * take / end.many
                    last, price, fees = its[-1][0], round(got / held, 6), round(fees, 2)
                    typed = bool(row["leg_exit"]) and any(end.price is None for end, _many in its)
                    if typed:
                        price = row["leg_exit"]      # what its member typed
                    if not stands and (row["status"], row["closed_at"], row["leg_exit"], row["exit_fees"]) == (last.how, last.when, price, fees):
                        continue
                    if row.get("set_aside"):
                        hand_over.put_back(conn, row, _free_name(conn, user_id, row["external_id"]))
                    opt.write_end(conn, conn.execute("SELECT * FROM j2_option_strategies WHERE id = ?", (row["id"],)).fetchone(),
                                  conn.execute("SELECT * FROM j2_option_legs WHERE strategy_id = ?", (row["id"],)).fetchall(),
                                  [price], status=last.how, closed_at=last.when, exit_fees=fees)
                    conn.execute("UPDATE j2_option_strategies SET ended_by_member = ?, list_memory = ? WHERE id = ?",
                                 (0 if typed else None, json.dumps({**memory, "ended": True}), row["id"]))
    finally:
        if owned:
            conn.close()


def _clicked_away(row: dict) -> bool:
    """An index option that its member ended with the one click that writes 0 ("Close as expired"): they named no amount."""
    return row["status"] == "expired" and not row["leg_exit"] and adapter.ends_in_cash(row["underlying"])


def _open_again(conn, row: dict, memory: dict) -> None:
    """The records had ended this row, and do no longer: they know of a purchase by now that the look had missed, and count the sale as that one's.
    It would stand in both. The next list says what is left of the row."""
    opt.write_open(conn, row["id"])
    trade_refs.forget_measured(row["user_id"], f"id:{row['id']}", conn)
    conn.execute("UPDATE j2_option_strategies SET list_memory = ? WHERE id = ?", (json.dumps({**memory, "ended": False}), row["id"]))


def _free_name(conn, user_id: str, base: str) -> str:
    """The name of a row from the list; with a number behind it when another row of the contract has it."""
    return next(e for e in (base, *(f"{base}:{n}" for n in range(2, 100))) if conn.execute(
        "SELECT 1 FROM j2_option_strategies WHERE user_id = ? AND external_id = ?", (user_id, e)).fetchone() is None)


def _memo_key(key: tuple) -> str:
    """Canonical j2_broker_opt_holdings_memo contract key. The strike is
    normalized through float so an int-typed event strike (200) and the REAL
    the legs table returns (200.0) produce the same string."""
    underlying, strike, expiration, ctype = key
    try:
        strike = float(strike)
    except (TypeError, ValueError):
        pass
    return f"{underlying}|{strike}|{expiration}|{ctype}"


def _hold_back_broker_closed(
    user_id: str, broker_account_id: str, open_built: list[dict],
    from_lists: dict[tuple, sqlite3.Row], conn: sqlite3.Connection | None,
) -> list[str]:
    """Mark the open strategies of contracts pinned broker-closed (min_held 0
    at an unchanged ledger total) as `held_back`: not stored again, and their
    names still count as desired, so that one the member has ended (it is
    named as an open one is) stays. Returns stale_memo_keys: pins whose ledger
    total moved (or whose contract has no open lots left), to be deleted AFTER
    the persist transaction.

    The total is that of the lots bought before the pin. What was bought since
    says nothing about them, and stands beside it. When the broker's list names
    the contract again (`from_lists`: the rows it made), they may be the ones it
    had left out once, unless its price says that they are others. (Until
    2026-12-30 the pin went with either: in again on the day after it was sold,
    and what had been sold stood there as open once more.)"""
    owned = conn is None
    conn = conn or get_connection()
    try:
        memos = conn.execute(
            "SELECT contract_key, min_held, ledger_total, updated_at "
            "FROM j2_broker_opt_holdings_memo "
            "WHERE user_id = ? AND broker_account_id = ? AND min_held = 0",
            (user_id, broker_account_id),
        ).fetchall()
    finally:
        if owned:
            conn.close()
    if not memos:
        return []

    lots: dict[str, list[dict]] = {}
    for s in open_built:
        s["held_back"] = False
        lots.setdefault(_memo_key((s["underlying"], s["strike"], s["expiration"], s["contractType"])), []).append(s)
    rows = {_memo_key(key): r for key, r in from_lists.items()}

    stale: list[str] = []
    for m in memos:
        ck, pinned = m["contract_key"], timeutil.instant(m["updated_at"])
        old, row = [s for s in lots.get(ck, ()) if _bought_from(s) <= pinned], rows.get(ck)
        total = sum(s["qty"] if s["side"] == "buy" else -s["qty"] for s in old)
        again = row is not None and (not row["leg_entry"] or _cost_so(row["leg_entry"], [(s["entry_price"], s["qty"]) for s in old], _ABOUT))
        if old and abs(total - float(m["ledger_total"])) <= 1e-9 and not again:
            for s in old:
                s["held_back"] = True
        else:
            # No open lots for this contract any more (the closing activity
            # delivered), or the ledger moved since the pin: it no longer
            # describes reality; emit and drop it. The sale and a new purchase
            # of as many leave the total as it was (until 2026-12-30 the
            # purchase was held back in place of what had been sold).
            stale.append(ck)
    return stale


def _drop_holdings_memos(
    user_id: str, broker_account_id: str, contract_keys: list[str],
    conn: sqlite3.Connection | None,
) -> None:
    owned = conn is None
    conn = conn or get_connection()
    try:
        conn.executemany(
            "DELETE FROM j2_broker_opt_holdings_memo "
            "WHERE user_id = ? AND broker_account_id = ? AND contract_key = ?",
            [(user_id, broker_account_id, ck) for ck in contract_keys],
        )
        conn.commit()
    finally:
        if owned:
            conn.close()


def _entry_fee(lot) -> float:
    """What these contracts paid to be opened. A position closed in parts pays its entry fee once: until 2026-12-30 each part carried all
    of it (ten contracts sold one by one paid it ten times)."""
    return lot.get("fee", 0.0) * lot["qty"]


def _mk_strategy(ev, cur_side_label, lot, *, exit_price, exit_date, exit_fee, status) -> dict:
    side = "buy" if cur_side_label == "long" else "sell"
    stype = _strategy_type(side, ev["contractType"])
    return {
        "underlying": ev["underlying"], "strike": ev["strike"],
        "expiration": ev["expiration"], "contractType": ev["contractType"],
        "side": side, "strategy_type": stype, "direction": _direction(stype),
        "qty": lot["qty"], "entry_price": lot["price"], "entry_date": lot["date"],
        "entry_fee": _entry_fee(lot),
        "exit_price": exit_price, "closed_at": exit_date, "exit_fee": exit_fee,
        "status": status,
    }


def _mk_open_strategy(key, side_label, lot) -> dict:
    underlying, strike, expiration, ctype = key
    side = "buy" if side_label == "long" else "sell"
    stype = _strategy_type(side, ctype)
    return {
        "underlying": underlying, "strike": strike, "expiration": expiration,
        "contractType": ctype, "side": side, "strategy_type": stype,
        "direction": _direction(stype), "qty": lot["qty"], "entry_price": lot["price"],
        "entry_date": lot["date"], "entry_fee": _entry_fee(lot),
        "exit_price": None, "closed_at": None, "exit_fee": 0.0, "status": "open",
    }


def _persist(user_id, broker_account_id, j2_account_id, strategies, conn, since=None) -> dict[str, Any]:
    """Store the ones that are not there yet and let the others' fees follow the records. The names are read first, without the write lock:
    at most syncs nothing is new. With `since` the new ones are stored by the hand-over, in one transaction with what they replace."""
    owned = conn is None
    conn = conn or get_connection()
    seen: dict[str, int] = {}
    named: dict[str, dict] = {}
    pruned = 0
    try:
        for s in strategies:
            base = f'{s["underlying"]}|{s["strike"]}|{s["expiration"]}|{s["contractType"]}|{s["strategy_type"]}|{s["entry_date"]}|{s.get("closed_at")}|{s["qty"]}|{s["entry_price"]}|{s.get("exit_price")}|{s.get("status")}'
            n = seen.get(base, 0)
            seen[base] = n + 1
            named[_fingerprint(broker_account_id, s, n)] = s      # desired regardless of insert vs already-present
        there = {r["external_id"]: r for r in conn.execute(
            "SELECT s.id, s.external_id, s.status, s.net_entry, s.net_exit, s.fees, s.exit_fees, s.source, l.qty, l.record_qty, l.exit_price "
            "FROM j2_option_strategies s LEFT JOIN j2_option_legs l ON l.strategy_id = s.id WHERE s.user_id = ? AND s.external_id IS NOT NULL", (user_id,))}
        behind = [(there[ext]["id"], s) for ext, s in named.items() if ext in there and there[ext]["source"] == "broker"
                  and (_other_fees(there[ext], s) or _paid_otherwise(there[ext], s))]
        new = {ext: s for ext, s in named.items() if ext not in there and not s.get("held_back")}
        # Until 2026-12-31 a trade that was cut to what a list named did not say how many the records tell of. Its name does: of two it is another
        # one than of one. (`_whole_again`: what the next list makes of it.)
        cut = [(s["qty"], there[ext]["id"]) for ext, s in named.items() if s["status"] == "open" and ext in there and there[ext]["source"] == "broker"
               and (there[ext]["record_qty"] or there[ext]["qty"] or 0) < s["qty"] - 1e-9]

        near = opt.breakeven_range(conn, user_id, j2_account_id) if behind or new else {}

        def store(c, ids) -> None:
            for ext in ids:
                _insert_strategy(c, user_id, j2_account_id, new[ext], ext, near=near)

        for part in activities_store.in_portions(behind):
            with activities_store.writing(conn):
                for strategy_id, s in part:
                    _follow(conn, strategy_id, s, near)
        for part in activities_store.in_portions(cut):
            with activities_store.writing(conn):
                conn.executemany("UPDATE j2_option_legs SET record_qty = ? WHERE strategy_id = ?", part)
        if since is not None:
            pruned = hand_over.options(user_id, j2_account_id, set(named), new, since, conn=conn, store=store)
        else:
            for part in activities_store.in_portions(new):
                with activities_store.writing(conn):
                    store(conn, part)
    finally:
        if owned:
            conn.close()
    return {"imported": len(new), "skipped": sum(ext in there for ext in named), "built": len(strategies), "pruned": pruned,
            "desiredExternalIds": set(named), "newExternalIds": set(new)}


def _other_fees(known, s) -> tuple[float, float] | None:
    """The fees that the broker's records name of a trade that is known already, where it has others. One without fees says nothing, nor does one of
    another state (a trade the member closed by hand has the fees they wrote). The record of an index option's end never names one: what its member
    typed with the amount stays."""
    says, has = [(round(a or 0.0, 2), round(b or 0.0, 2)) for a, b in ((s.get("entry_fee"), s.get("exit_fee")), (known["fees"], known["exit_fees"]))]
    if not any(says) or known["status"] != s["status"]:
        return None
    if "paid" in s and adapter.ends_in_cash(s["underlying"]):
        says = says[0], has[1]
    return says if says != has else None


def _paid_otherwise(known, s) -> bool:
    """Is it known by now what an index option paid at its end, and the trade does not say so?"""
    return s.get("paid") is not None and known["status"] == s["status"] and abs((known["exit_price"] or 0.0) - s["paid"]) > 1e-6


def _follow(conn, strategy_id, s, near: dict) -> None:
    """The fees of a trade that is known already are the ones in the broker's record, and its result is the one after them. So is what an index
    option paid at its end.

    The fills caught on the day name no fees. At a broker that sends the day alone they and the record give one and the same trade, so it
    kept "no fees" for good; and a position closed in parts kept the whole entry fee on each part."""
    known = conn.execute("SELECT s.id, s.user_id, s.status, s.net_entry, s.net_exit, s.fees, s.exit_fees, l.exit_price FROM j2_option_strategies s "
                         "LEFT JOIN j2_option_legs l ON l.strategy_id = s.id WHERE s.id = ?", (strategy_id,)).fetchone()
    fees = known and _other_fees(known, s)
    if known is None or not (fees or _paid_otherwise(known, s)):      # the member may have closed it since it was read
        return
    entry, exit_ = fees or (round(known["fees"] or 0.0, 2), round(known["exit_fees"] or 0.0, 2))
    if s["status"] == "open":
        conn.execute("UPDATE j2_option_strategies SET fees = ?, updated_at = ? WHERE id = ?", (entry, _now_iso(), known["id"]))
        return
    net_entry, net_exit = known["net_entry"], known["net_exit"] or 0.0
    if _paid_otherwise(known, s):
        net_exit = opt.compute_net_exit([{"side": s["side"], "qty": s["qty"], "exit_price": s["paid"]}])
        conn.execute("UPDATE j2_option_legs SET exit_price = ? WHERE strategy_id = ?", (s["paid"], known["id"]))
        conn.execute("UPDATE j2_option_strategies SET ended_by_member = NULL WHERE id = ?", (known["id"],))      # no longer what the member typed
        trade_refs.forget_measured(known["user_id"], f"id:{known['id']}", conn)
    pnl = opt.compute_pnl(net_entry, net_exit, entry, exit_)
    conn.execute(
        "UPDATE j2_option_strategies SET fees = ?, exit_fees = ?, net_exit = ?, pnl_dollar = ?, pnl_percent = ?, result = ?, updated_at = ? WHERE id = ?",
        (entry, exit_, net_exit, pnl, round(pnl / abs(net_entry), 4) if net_entry else None,
         opt.result_of(near, pnl, net_entry), _now_iso(), known["id"]))


def _insert_strategy(conn, user_id, account_id, s, external_id, *,
                     multiplier: float = opt.STANDARD_CONTRACT_MULTIPLIER, near: dict | None = None) -> None:
    """Persist one single-leg strategy + its leg.

    `multiplier` is the contract size the BROKER reported for this contract
    (10 for a mini option). The activity path leaves it at the standard 100 —
    SnapTrade's activity events carry no mini flag — while the holdings path
    threads through the value `_holding_contract` read from `balances`.
    `near`: `opt.breakeven_range`, for one that has ended; read here when the caller has not.
    """
    leg = {
        "side": s["side"], "contract_type": s["contractType"], "strike": s["strike"],
        "expiration": s["expiration"], "qty": s["qty"], "entry_price": s["entry_price"],
        "exit_price": s.get("paid") or s["exit_price"],
    }
    net_entry = opt.compute_net_entry([leg], multiplier=multiplier)
    entry_fee = round(s.get("entry_fee", 0.0), 2)
    now = _now_iso()
    sid = str(uuid.uuid4())

    if s["status"] == "open":
        conn.execute(
            """
            INSERT INTO j2_option_strategies (
                id, user_id, account_id, underlying, strategy_type, direction,
                net_entry, fees, entry_date, setup, notes, context_at_entry,
                status, created_at, updated_at, source, external_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, '{}', 'open', ?, ?, 'broker', ?)
            """,
            (sid, user_id, account_id, s["underlying"], s["strategy_type"],
             s["direction"], net_entry, entry_fee, s["entry_date"], now, now, external_id),
        )
    else:
        net_exit = opt.compute_net_exit([leg], multiplier=multiplier)
        exit_fee = round(s.get("exit_fee", 0.0), 2)
        pnl = opt.compute_pnl(net_entry, net_exit or 0.0, entry_fee, exit_fee)
        pnl_pct = round(pnl / abs(net_entry), 4) if net_entry else None
        result = opt.result_of(opt.breakeven_range(conn, user_id, account_id) if near is None else near, pnl, net_entry)
        # DAY SPINE (2026-08-27 books-audit finding): broker strategies never
        # stamped trading_day_et, so every calendar surface fell back to
        # tz-converting closed_at — and Schwab stamps activities at MIDNIGHT
        # UTC, which converts to 8pm ET the PREVIOUS day: the member's option
        # P&L appeared one day early ($6,800 of the whale's losses on the
        # wrong calendar day vs their statements). compute_trading_day_et is
        # the ONE authority (date-only stamps keep their date; real
        # timestamps convert to ET) — the same rule the trades table has
        # used all along (5,742/5,742 stamped, strategies 5,343 NULL).
        from api.services.journal_two.timeutil import compute_trading_day_et
        trading_day = compute_trading_day_et(s.get("closed_at"))
        conn.execute(
            """
            INSERT INTO j2_option_strategies (
                id, user_id, account_id, underlying, strategy_type, direction,
                net_entry, fees, entry_date, setup, notes, context_at_entry,
                status, closed_at, net_exit, exit_fees, pnl_dollar, pnl_percent,
                r_multiple, result, created_at, updated_at, source, external_id,
                trading_day_et
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, '{}', ?, ?, ?, ?, ?, ?,
                      NULL, ?, ?, ?, 'broker', ?, ?)
            """,
            (sid, user_id, account_id, s["underlying"], s["strategy_type"],
             s["direction"], net_entry, entry_fee, s["entry_date"], s["status"],
             s["closed_at"], net_exit, exit_fee, pnl, pnl_pct, result, now, now,
             external_id, trading_day),
        )

    conn.execute(
        """
        INSERT INTO j2_option_legs (
            id, strategy_id, leg_index, side, contract_type, strike,
            expiration, qty, entry_price, exit_price
        ) VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?)
        """,
        (str(uuid.uuid4()), sid, s["side"], s["contractType"], s["strike"],
         s["expiration"], s["qty"], s["entry_price"], leg["exit_price"]),
    )


# ── Holdings-as-truth for OPEN options ───────────────────────────────────────

def _holding_contract(h: dict) -> dict | None:
    """Extract (underlying, strike, expiration, contractType, units, entry, mark)
    from a SnapTrade option-holding. Returns None if unparseable."""
    from api.services.journal_two.broker.snaptrade_adapter import normalize_symbol
    sym = h.get("symbol")
    osym = sym.get("option_symbol") if isinstance(sym, dict) else None
    if not isinstance(osym, dict):
        return None
    under = osym.get("underlying_symbol")
    if isinstance(under, dict):
        under = under.get("symbol") or under.get("raw_symbol")
    under = normalize_symbol(under)
    try:
        strike = float(osym.get("strike_price"))
    except (TypeError, ValueError):
        return None
    expiration = str(osym.get("expiration_date") or "").split("T")[0]
    ctype_raw = str(osym.get("option_type") or "").lower()
    if ctype_raw.startswith("c"):
        contract_type = "call"
    elif ctype_raw.startswith("p"):
        contract_type = "put"
    else:  # parse OCC ticker: ...YYMMDD[C|P]00110000
        t = str(osym.get("ticker") or "").replace(" ", "")
        m = re.search(r"\d{6}([CP])\d+", t)
        contract_type = {"C": "call", "P": "put"}.get(m.group(1)) if m else None
    if not under or not expiration or not contract_type:
        return None
    try:
        units = float(h.get("units"))
    except (TypeError, ValueError):
        return None
    if abs(units) < 1e-9:
        return None
    def _f(v):
        try:
            return float(v)
        except (TypeError, ValueError):
            return 0.0
    # SnapTrade option units quirk: `price` is PER-SHARE (e.g. 27.81) but
    # `average_purchase_price` is PER-CONTRACT (premium × contract size, e.g.
    # 1550). Our leg.entry_price + P&L math are per-share (× qty × multiplier),
    # so normalize the cost basis to per-share to match the activity convention.
    #
    # Contract size is NOT 100 by assumption — a mini option is 10 shares. Ask
    # the one authority (`balances`), which reads the broker's own
    # `is_mini_option` flag; a second implementation here is what made a mini
    # option's entry price read 10× low and its current value 10× high on the
    # same screen where `balances.option_market_value` had it right.
    multiplier = _balances._opt_contract_multiplier(h)
    paid = _f(h.get("average_purchase_price"))
    return {
        "underlying": under, "strike": strike, "expiration": expiration,
        "contractType": contract_type, "units": units,
        "multiplier": multiplier,
        # of a written one some write what was received, a negative number
        "entry_price": max(0.0, -paid if units < 0 and paid < 0 else paid) / float(multiplier),
        "mark": _f(h.get("price")),
    }


def held_by_contract(raw_option_holdings: list[dict] | None) -> dict[tuple, dict]:
    """The broker's list, by contract. What stands in two lines of it is one holding, at the average price of both, as in the account's value.
    (Until 2026-12-30 only the last line counted.)"""
    held: dict[tuple, dict] = {}
    for c in filter(None, map(_holding_contract, raw_option_holdings or [])):
        key = c["underlying"], c["strike"], c["expiration"], c["contractType"]
        was = held.get(key)
        if was and was["units"] * c["units"] > 0:
            units, paid = was["units"] + c["units"], [one["units"] * one["entry_price"] for one in (was, c)]
            c = {**c, "units": units, "entry_price": sum(paid) / units if all(paid) else 0.0}
        elif was:
            c = {**max(was, c, key=lambda one: abs(one["units"])), "units": was["units"] + c["units"]}
        held[key] = c
    return {key: c for key, c in held.items() if abs(c["units"]) > 1e-9}


#: `leg_qty`: how many the trade shows; `leg_record_qty`: how many the broker's records say, while it is cut to what the list still names;
#: `row_no`: a higher one was stored later
_OPEN_BROKER_OPT_SQL = """
    SELECT s.rowid AS row_no, s.id, s.user_id, s.account_id, s.external_id, s.status, s.underlying, s.net_entry,
           s.entry_date, s.entry_date AS s_entry, s.created_at, s.created_at AS s_created,
           s.broker_current_value, s.broker_mark_synced_at, s.listed_more_at, s.list_memory,
           l.id AS leg_id, l.strike, l.expiration, l.contract_type,
           l.qty AS leg_qty, l.record_qty AS leg_record_qty,
           l.entry_price AS leg_entry, l.side AS leg_side
    FROM j2_option_strategies s
    JOIN j2_option_legs l ON l.strategy_id = s.id
    WHERE s.user_id = ? AND s.account_id = ? AND s.source = 'broker'
      AND s.status = 'open' AND s.closed_at IS NULL
"""


def _is_carried(row) -> bool:
    return str(row["external_id"] or "").startswith("bkoptpos:")


def _contract(row) -> tuple:
    return row["underlying"], row["strike"], row["expiration"], row["contract_type"]


def _signed_qty(row) -> float:
    """How many the broker's records say. The trade itself may be cut to fewer."""
    q = abs(float(row["leg_record_qty"] or row["leg_qty"] or 0.0))
    return q if row["leg_side"] == "buy" else -q


def _bought_from(t) -> float:
    """When it was bought; one with the day alone, from the beginning of that day."""
    day_alone = timeutil.compute_hour_et(t["entry_date"]) is None
    return timeutil.day_span(t["entry_date"])[0] if day_alone else timeutil.instant(t["entry_date"])


def _bought(entry, named) -> tuple[float, float]:
    """When a trade was bought, at the earliest and at the latest (`hand_over.moment`). `named`: when a list named it: it was there by then."""
    earliest, latest = hand_over.moment(entry)
    return earliest, min(latest, timeutil.instant(named)) if named and earliest < latest else latest


def _list_knows(conn, broker_account_id: str, dated: bool = True) -> Callable:
    """(when bought, when a list last named it) -> must the broker's list of holdings know this purchase (True), can it not (False), or does
    nothing say so (None)? One from before the list was made, and one made since; when it does not say when that was (`dated`: did it, this
    time?), one that a list has named before, or that is older than these last days."""
    r = conn.execute("SELECT holdings_synced_at FROM j2_broker_accounts WHERE id = ?", (broker_account_id,)).fetchone() if dated else None
    made, lately = timeutil.instant(r["holdings_synced_at"] if r else None), timeutil.instant(_now_iso()) - hand_over.LIST_LAGS_DAYS * 86400

    def knows(entry, named) -> bool | None:
        earliest, latest = _bought(entry, named)
        if not math.isfinite(made):
            return True if named or latest <= lately else None
        return True if latest <= made else False if earliest > made else None

    return knows


#: so near is an average price that the broker has rounded: it gives what a whole contract cost, to the cent
_ROUNDED = 0.0006
#: and so near one that has the fees in it, or that is rounded to the cent of a share
_ABOUT = hand_over.AVERAGE_GIVE


def _give(units: float, many: float) -> float:
    """So far off may the price be that was worked out for `many` of the `units` contracts of a list, from its average: what is wrong with
    the average is wrong with all of them."""
    return _ABOUT * max(1.0, abs(units) / many)


def _order(t) -> tuple:
    """First bought, first sold. Two of one order (booked in pieces) in the order they were stored."""
    return t["entry_date"] or "", t["status"] == "open", t["created_at"] or "", t["row_no"]


def _cost_so(price: float, lots: list[tuple[float, float]], give: float, many: float = 1e-9) -> bool:
    """Is that a price at which these `lots` [(price, how many)] were bought, or one between them? And can so `many` of them have cost that on
    average?"""
    lots = sorted((paid or 0.0, abs(float(qty))) for paid, qty in lots if qty)

    def first(lots: list) -> float:      # what the first so many cost
        took = cost = 0.0
        for paid, qty in lots:
            took, cost = took + min(qty, many - took), cost + min(qty, many - took) * paid
        return cost / took
    return bool(lots) and first(lots) - give <= price <= first(lots[::-1]) + give


def _is_all_it_names(held: dict, ts: list, size: Callable = lambda t: float(t["leg_qty"] or 0.0)) -> bool:
    """Are these trades what the broker's list names of a contract: as many, at its average price?"""
    sizes = [abs(size(t)) for t in ts]
    many, paid = sum(sizes), sum(n * (t["leg_entry"] or 0.0) for n, t in zip(sizes, ts))
    return many > 0 and abs(many - abs(held["units"])) < 1e-9 and abs(paid / many - held["entry_price"]) <= _ROUNDED


def _whole_again(held: dict, ours: list[dict]) -> list[dict]:
    """The version before cut a trade to what a list had named that was behind, and put a row beside it for the rest when the next one named
    all of it. So they stood until the option ended. The trade is whole again (`whole_again`), and the row was the part that had been missing
    of it, when the list names as many as the records tell of, at an average that says no less for them than for what stands here. Otherwise
    the part was sold, its record is late, and the row is another purchase: then they stay as they are."""
    cut = [r for r in ours if not _is_carried(r) and (r["leg_record_qty"] or 0) > (r["leg_qty"] or 0) + 1e-9]
    if not cut or not any(_is_carried(r) and hand_over.list_memory(r)["went"] is None for r in ours):
        return ours

    def off(lots: list[tuple[float, float]]) -> float:
        return abs(sum(many * price for many, price in lots) / sum(many for many, _price in lots) - held["entry_price"])
    whole = [(abs(_signed_qty(r)), r["leg_entry"] or 0.0) for r in ours if not _is_carried(r)]
    as_is = [(abs(float(r["leg_qty"])), r["leg_entry"] or 0.0) for r in ours if r["leg_qty"]]
    so = bool(held["entry_price"]) and abs(sum(many for many, _price in whole) - abs(held["units"])) < 1e-9 and off(whole) <= max(_ROUNDED, min(_ABOUT, off(as_is)))
    return [{**r, "whole_again": True} if r in cut and so else {**r, "leg_record_qty": None} if r in cut else r for r in ours]


def _ended(conn, row, when: str) -> list[dict]:
    """The ended trades of its contract that were there before this row from the list (`when` '<='), or not ('>'). One that a record has
    replaced since is the same trade: it keeps the time it was first there."""
    return [dict(r) for r in conn.execute(
        hand_over.OPTIONS + f"WHERE s.user_id = ? AND s.account_id = ? AND s.source = 'broker' AND s.status != 'open' AND (s.created_at, s.rowid) {when} (?, ?) "
        "AND s.external_id NOT LIKE 'bkoptpos:%' AND s.underlying = ? AND l.strike = ? AND l.expiration = ? AND l.contract_type = ? AND l.side = ? "
        "ORDER BY s.rowid", (row["user_id"], row["account_id"], row["s_created"], row["row_no"], *_contract(row), row["leg_side"]))]


def _told(conn, row, group: list) -> dict[str, list]:
    """`told`: the trades that the records have told of since this row from the list was last named beside the others (`group`: all open
    trades of its contract). What it stood for is one of them, or, when a later list named more of it, one that has been `named` beside
    it since; or one that is `_whole_again`. `before`: those that were there before it, and have ended. One that stood here when the row came,
    or that a list left out while it stayed, was there before it too (`stood_beside`): it is none of them. (Until 2026-12-30 the next rebuild
    made it anew, it counted as told of since, and of two that were held the plan went to the one that had been sold.)"""
    at = timeutil.instant(row["broker_mark_synced_at"] or row["s_created"])
    later = [r for r in group if not _is_carried(r) and r["leg_side"] == row["leg_side"] and not hand_over.stood_beside(row, r)
             and (r.get("whole_again") or (r["s_created"], r["row_no"]) > (row["s_created"], row["row_no"]))]
    named = [r for r in later if timeutil.instant(r["broker_mark_synced_at"]) >= at and not r.get("whole_again")]
    since, seen = [(hand_over.stood_beside(row, t), t) for t in _ended(conn, row, ">")], hand_over.first_seen(row)
    return {"told": [r for r in later if r not in named] + [t for beside, t in since if not beside], "named": named,
            "before": _ended(conn, row, "<=") + [t for beside, t in since if beside and hand_over.moment(t["closed_at"])[0] <= seen
                                                  and not hand_over.was_off_the_list(row, t)]}


def _stood_in_for(conn, row, group: list, held: dict | None = None) -> dict[str, Any]:
    """The same by their ids, and how far off the row's price may be (`_give`) with what the list has of the contract now."""
    many = abs(float(row["leg_qty"] or 0.0)) or 1.0
    return {**{how: [t["id"] for t in ts] for how, ts in _told(conn, row, group).items()}, "give": _give(held["units"] if held else many, many)}


def _told_of(conn, row, group: list) -> float:
    """How many of what the row stands for have been told of since: bought by the time it was first seen, or a list last named more of it. While
    that is a part of them, the list has a purchase that nobody has told of, and what we know of cannot explain it, whatever its number and
    price.

    (Until 2026-12-30 one bought later counted too. It was as many at the same price: the row went, with its words.) Nor one that had
    ended some days before the row was first seen; and of what stood here when it came only the part that was sold just before that, which a
    list that is behind still has."""
    of, by = _told(conn, row, group), timeutil.instant(row["broker_mark_synced_at"] or row["s_created"])
    by = min(by, max(hand_over.first_seen(row), timeutil.instant(row["listed_more_at"])))
    since = hand_over.first_seen(row) - hand_over.LIST_LAGS_DAYS * 86400

    def its(t: dict) -> bool:
        return not hand_over.stood_beside(row, t) if t["status"] in ("open", "expired") else hand_over.moment(t["closed_at"])[1] >= since
    return sum(abs(_signed_qty(t)) for t in of["told"] + of["before"] if hand_over.moment(t["entry_date"])[0] <= by and its(t))


def not_listed_yet(conn, broker_account_id: str, rows: list, held: dict[tuple, dict], knows: Callable | None = None) -> set[str]:
    """Which of the account's open option trades (`rows`: all of them, `_OPEN_BROKER_OPT_SQL`) the broker's list of holdings (`held`, by
    contract) cannot know: bought after the list was made (`_list_knows`). Not one that explains a row from the list: the list had named the
    contract, and its own record came later. When a later list had named more of it, and just as many have been told of, bought by then, it
    is these. Where the day alone leaves that open, other trades may be all that the row stood for, or the list itself may say it: with the
    number and the average price of what the last ones had named, it knows of nothing else.

    Until 2026-12-30 an option bought since the list was made was taken for one that had ended. It was gone at the next sync, and stayed
    away until a list named it."""
    knows, of = knows or _list_knows(conn, broker_account_id), {}
    for r in rows:
        of.setdefault(_contract(r), []).append(dict(r))

    from_the_list = {key: [r for r in rs if _is_carried(r)] for key, rs in of.items()}
    as_before = {key for key, rs in from_the_list.items()
                 if rs and key in held and _is_all_it_names(held[key], [r for r in of[key] if r["broker_mark_synced_at"]])}

    def another(row: dict, r: dict) -> bool:
        """Is this purchase, made about when the row was first seen, not the one it stands for?"""
        stands_for = _stood_in_for(conn, row, of[_contract(row)], held.get(_contract(row)))
        its_own = hand_over.stood_for(conn, row["id"], stands_for["told"], stands_for["before"], give=stands_for["give"])
        return hand_over.another_purchase({**row, "give": stands_for["give"]}, r) or bool(its_own) and r["id"] not in {t["id"] for t in its_own[1]}

    def unknown(r: dict) -> bool:
        (earliest, latest), key = _bought(r["s_entry"], r["broker_mark_synced_at"]), _contract(r)
        for row in from_the_list[key]:
            seen = timeutil.instant(row["s_entry"])
            if latest <= seen or (earliest <= seen and key not in as_before and not another(row, r)):
                return False
            if latest <= timeutil.instant(row["listed_more_at"]) and abs(_told_of(conn, row, of[key]) - abs(float(row["leg_qty"] or 0.0))) <= 1e-9:
                return False
        return not knows(r["s_entry"], r["broker_mark_synced_at"])

    return {r["id"] for rs in of.values() for r in rs if not _is_carried(r) and unknown(r)}


def _as_listed(held: dict, ours: list, ended: list[dict], knows: Callable) -> tuple[float, set[str]] | None:
    """Which contracts the broker's list means, by its own number and average price. It has everything bought up to some hour, less what was
    sold first: in the order they were bought a run of `held["units"]` contracts, which ends with a whole purchase, and not before the last
    one it must know, nor after the first one it cannot (`knows`). The average price says which run. -> (how many of `ours`, the open
    trades, are held; which of them were bought since the list was made). `ended`: what has ended here and may still be on it. None: it
    does not say, because it has a purchase nobody has told us of, more than one run would do, or the broker reckons its average otherwise.
    Nor when it would have some of a trade that has ended here and not all of a row that only lists knew: the broker sold those from before
    the records first, the records tell only of the later purchase, and the number is right.

    Until 2026-12-30 the newest were taken for the ones it means, and what it had more stood beside them as a trade of its own. While the
    list went on naming what had been sold, that was one that never was, and what the member wrote on it was lost."""
    units, price, lots = abs(held["units"]), held["entry_price"], sorted([*ended, *ours], key=_order)
    if not lots or price <= 0:
        return None
    # All that is here and must be on it, and nothing else: the others were bought since. One of that day whose time nobody knows stands
    # before the rest of its day, and would be the one that was sold.
    its = [t for t in ours if knows(t["entry_date"], t["broker_mark_synced_at"])]
    if _is_all_it_names(held, its, _signed_qty):
        return round(sum(abs(_signed_qty(t)) for t in ours), 10), {t["id"] for t in ours} - {t["id"] for t in its}
    ends, paid, first, last = [0.0], [0.0], 1, len(lots)
    for i, t in enumerate(lots, 1):
        ends.append(ends[-1] + abs(_signed_qty(t)))
        paid.append(paid[-1] + abs(_signed_qty(t)) * (t["leg_entry"] or 0.0))
        known = knows(t["entry_date"], t["broker_mark_synced_at"])
        if known:
            first = i
        elif known is False:
            last = min(last, i - 1)

    def paid_for(first: float) -> float:
        i = max(0, min(bisect.bisect_right(ends, first), len(lots)) - 1)
        return paid[i] + (first - ends[i]) * (lots[i]["leg_entry"] or 0.0)

    def one_purchase(i: int) -> bool:
        return i < len(lots) and (lots[i]["entry_date"], lots[i]["leg_entry"]) == (lots[i - 1]["entry_date"], lots[i - 1]["leg_entry"])

    runs = [(abs((paid[i] - paid_for(ends[i] - units)) / units - price), ends[i])
            for i in range(first, last + 1) if ends[i] > units - 1e-9 and not one_purchase(i)]
    found = [end for gap, end in runs if gap <= _ROUNDED]
    if len(found) != 1:
        return None
    end, start, held_here = found[0], found[0] - units, [(i, t) for i, t in enumerate(lots) if t["status"] == "open"]
    if (any(_is_carried(t) and ends[i] < start - 1e-9 for i, t in held_here)
            and any(t["status"] != "open" and ends[i + 1] > start + 1e-9 and ends[i] < end - 1e-9 for i, t in enumerate(lots))):
        return None
    kept = round(sum(max(0.0, ends[i + 1] - max(ends[i], start)) for i, t in held_here), 10)
    return (kept, {t["id"] for i, t in held_here if ends[i] > end - 1e-9}) if kept or not ours else None


def _may_be_listed(conn, user_id: str, j2_account_id: str, held: dict) -> list[dict]:
    """The trades of a contract (`_holding_contract`) that the broker's list may still name although they have ended here, by their record or
    by the member ("Close as expired", "Close strategy"): when its last day has passed all of them, before that those that ended these last
    days, or that the member has ended these last days, whatever day they named. (The day a trade was written down says nothing about the
    day it ended: a history of years is imported in one night.)"""
    ended = [dict(r) for r in conn.execute(
        hand_over.OPTIONS + "WHERE s.user_id = ? AND s.account_id = ? AND s.source = 'broker' AND s.status != 'open' "
        "AND s.underlying = ? AND l.strike = ? AND l.expiration = ? AND l.contract_type = ? AND l.side = ?",
        (user_id, j2_account_id, held["underlying"], held["strike"], held["expiration"], held["contractType"], "buy" if held["units"] > 0 else "sell"))]
    if timeutil.is_over(held["expiration"]):
        return ended
    since = (date.fromisoformat(timeutil.compute_trading_day_et(_now_iso())) - timedelta(days=hand_over.LIST_LAGS_DAYS)).isoformat()
    return [t for t in ended if (t["closed_at"] or "")[:10] >= since
            or ((t["updated_at"] or "")[:10] >= since and hand_over.ended_by_hand(conn, user_id, t))]


def still_listed(conn, user_id: str, j2_account_id: str, held: dict) -> float:
    """How many of a contract those are (`_may_be_listed`); once its last day has passed, any number.

    Until 2026-12-30 they were added again as held. The member ended them a second time, and their result counted twice for good."""
    ended = _may_be_listed(conn, user_id, j2_account_id, held)
    return math.inf if ended and timeutil.is_over(held["expiration"]) else sum(abs(_signed_qty(t)) for t in ended)


def _new_on_it(held: dict, many: float, known: list[float], ended: list[dict], knows: Callable) -> tuple[float, list[float]]:
    """`many` contracts of a list are more than the open trades here (`known`: how many of those it has, and what they cost). How many of them
    does nobody know yet, and what is known by then? None of them when they may be some that `ended` here these last days. What was sold
    since the list was made is on it for certain. The others may be, as long as nothing says otherwise: neither their number, nor what they
    had cost. First bought, first sold: a list that is behind names the last of them. (Until 2026-12-30 the number alone decided. In again on
    the day after it was sold, the option was missing for a day.)"""
    if ended and timeutil.is_over(held["expiration"]):
        return 0.0, known
    surely = [t for t in ended if knows(t["entry_date"], t["broker_mark_synced_at"]) and knows(t["closed_at"], None) is False]
    for t in surely:
        many, known = many - abs(_signed_qty(t)), [known[0] + abs(_signed_qty(t)), known[1] + abs(_signed_qty(t)) * (t["leg_entry"] or 0.0)]
    if many <= 1e-9:
        return 0.0, known
    left, paid, each = many, 0.0, _own_price(held, many, known)
    for t in sorted((t for t in ended if t not in surely), key=_order, reverse=True):
        take = min(left, abs(_signed_qty(t)))
        left, paid = left - take, paid + take * (t["leg_entry"] or 0.0)
    if left <= 1e-9 and (each is None or abs(paid / many - each) <= _give(held["units"], many)):
        return 0.0, known
    return round(many, 10), known


def _own_price(held: dict, many: float, known: list[float]) -> float | None:
    """What was paid for each of `many` contracts that only the list knows: with the `known` ones (how many, and what they cost) it makes the
    list's average. None when it does not fit, neither with that nor with what one is worth now: a broker may reckon that otherwise. (Until
    2026-12-30 they had the average of all: of two at 1.00 and three more at 2.00 the three stood here at 1.60.)"""
    units, price = abs(held["units"]), held["entry_price"]
    if not price or abs(units - known[0] - many) > 1e-9:
        return None
    own = (units * price - known[1]) / many
    return round(own, 6) if any(p and 0.1 <= own / p <= 10 for p in (price, held["mark"])) else None


def _roll_option_marks(conn, j2_account_id: str, session: str) -> None:
    """Carry each broker strategy's mark into `broker_current_value_prev` when
    the SESSION turns over — run before this sync overwrites the marks.

    EVIDENCE ONLY, deliberately not consumed. On 2026-08-29 our option feed said
    the owner's SNAP Jan-2028 LEAP fell 675 -> 665 on Friday (−$10) while the
    broker's own marks said it ROSE 655 -> 665 (+$10) — a $20 swing on one
    wide-spread contract, and most of what still separates a closed-session
    Today from Robinhood's figure. A single Saturday cannot decide which prior
    mark is right, so this stores the broker's beside the one our feed reports
    and lets a few sessions settle it.

    ⛔ Do NOT wire this into Today without also moving the CURRENT side. The
    option's current value under broker marks is still our LIVE mark (a prior
    measured ruling — the broker itself re-marked to our 665 that evening).
    Taking the broker's PRIOR mark while keeping our CURRENT one puts two
    vendors on opposite ends of the subtraction: exactly the defect the equity
    fix removed.

    The current mark's session is DERIVED from `broker_mark_synced_at`, which
    all three write sites already stamp — no second time authority. A mark with
    no timestamp is SKIPPED, never guessed.
    """
    rows = conn.execute(
        "SELECT id, broker_current_value, broker_mark_synced_at "
        "FROM j2_option_strategies "
        "WHERE account_id = ? AND source = 'broker' AND status = 'open' "
        "AND broker_current_value IS NOT NULL",
        (j2_account_id,),
    ).fetchall()
    for r in rows:
        prev_session = timeutil.session_day_et(r["broker_mark_synced_at"])
        if not prev_session or prev_session == session:
            continue
        conn.execute(
            "UPDATE j2_option_strategies SET broker_current_value_prev = ?, "
            "broker_current_value_prev_session = ? WHERE id = ?",
            (r["broker_current_value"], prev_session, r["id"]),
        )


def reconcile_option_holdings(
    user_id: str, broker_account: dict, raw_option_holdings: list[dict],
    conn: sqlite3.Connection | None = None, *, dated: bool = True,
) -> dict[str, Any]:
    """Holdings-as-truth for OPEN options — the option analogue of
    balances.reconcile_positions. Guarantees every option contract the broker
    currently holds has an OPEN strategy in J2 even when its opening activity
    isn't in the ledger (late/never backfilled), and refreshes each open
    strategy's current market value (broker mark × qty × contract size — 100
    for a standard contract, 10 for a mini, per `balances`) so the UI can show
    Current + P&L like equity positions.

    Activity-reconstructed strategies take precedence (they carry the real
    entry); carried-in (holdings-sourced, external_id 'bkoptpos:') strategies
    only fill contracts activities don't cover and are removed once no longer
    held or once an activity strategy covers the same contract. Idempotent via a
    stable per-contract external_id.

    Two things the list says nothing about: an option bought since it was made
    (`not_listed_yet`), which stays beside what it names, and how an option
    ended that has run out, which stays, worth nothing, until its record comes
    or the member ends it. (Until 2026-12-30 both were taken off, and at a
    broker that books no expiry the loss was in no number.) `dated`: did the
    broker say when it made this list?"""
    j2_account_id = broker_account["j2AccountId"]
    broker_account_id = broker_account["id"]
    if raw_option_holdings is None:
        # The option-holdings FETCH failed — we cannot distinguish "closed at
        # the broker" from "unknown". Never mutate open strategies on missing
        # data; the next successful sync reconciles. (An EMPTY list is a
        # successful fetch that truly reports no open contracts.)
        return {"created": 0, "removed": 0, "valued": 0, "skipped": True}
    owned = conn is None
    conn = conn or get_connection()
    created = removed = valued = 0

    def _ended_by_hand(key) -> float:
        """How many of a contract the member has ended here, and the broker's records still hold open."""
        rows = [dict(r) for r in conn.execute(
            hand_over.OPTIONS + "WHERE s.user_id = ? AND s.account_id = ? AND s.source = 'broker' AND s.status != 'open' "
            "AND s.underlying = ? AND l.strike = ? AND l.expiration = ? AND l.contract_type = ?", (user_id, j2_account_id, *key))]
        return sum(_signed_qty(r) for r in rows if not _is_carried(r) and named_as_open([broker_account_id], r))

    try:
        conn.execute("BEGIN IMMEDIATE")      # it reads first: see activities_store.store_activities
        _roll_option_marks(conn, j2_account_id, timeutil.session_day_et(_now_iso()))
        # Current held contracts → {key: contract w/ signed units}.
        held = held_by_contract(raw_option_holdings)

        # Group open broker strategies by contract key. Reconciliation is
        # PER-CONTRACT-AGGREGATE, never per-row: the broker reports one held
        # quantity per contract, while the ledger can legitimately hold several
        # open lots of it. Comparing each lot to the held total individually
        # made two lots of 3 each "agree" with a held 3 — and each was stamped
        # the FULL held market value, double-counting the position in net-liq
        # (the 2026-08-20 reconnect bug).
        rows = conn.execute(_OPEN_BROKER_OPT_SQL, (user_id, j2_account_id)).fetchall()
        by_key: dict[tuple, list] = {}
        seen_strategy_ids: set = set()
        for r in rows:
            if r["id"] in seen_strategy_ids:
                continue  # defensive: one row per strategy (broker = single-leg)
            seen_strategy_ids.add(r["id"])
            by_key.setdefault(_contract(r), []).append(dict(r))

        now = _now_iso()
        knows = _list_knows(conn, broker_account_id, dated)
        unknown = not_listed_yet(conn, broker_account_id, rows, held, knows)

        def _delete(row) -> None:
            """What the member gave it waits for the closed trade. By its leg: it may go by the id of a row from the list by now."""
            now_by = conn.execute("SELECT strategy_id FROM j2_option_legs WHERE id = ?", (row["leg_id"],)).fetchone()
            hand_over.let_go(conn, user_id, now_by["strategy_id"])

        def _stamp(row, cv, *, named=True) -> None:
            """What it is worth. `named`: by this list; a trade it cannot know yet has its value and no stamp."""
            conn.execute(
                "UPDATE j2_option_strategies SET broker_current_value = ?, "
                "broker_mark_synced_at = ?, updated_at = ? WHERE id = ?",
                (round(cv, 2), now if named else row["broker_mark_synced_at"], now, row["id"]),
            )

        def _reseed(row, side, qty, entry, mult, mark, sign, whole=None) -> None:
            """`whole`: how many the broker's records say, when the list names fewer: they are given back when it does not any more. (Until
            2026-12-30 a lot cut once stayed cut, and its closing record, of the whole number, found no trade to replace.)"""
            net_entry = round(sign * qty * (entry or 0.0) * mult, 2)
            stype = _strategy_type(side, row["contract_type"])
            conn.execute(
                "UPDATE j2_option_legs SET side = ?, qty = ?, entry_price = ?, record_qty = ? "
                "WHERE id = ?",
                (side, qty, entry, whole if whole is not None and abs(whole - qty) > 1e-9 else None, row["leg_id"]),
            )
            conn.execute(
                "UPDATE j2_option_strategies SET strategy_type = ?, direction = ?, "
                "net_entry = ?, broker_current_value = ?, "
                "broker_mark_synced_at = ?, updated_at = ? WHERE id = ?",
                (stype, _direction(stype), net_entry,
                 round(sign * qty * mark * mult, 2), now, now, row["id"]),
            )

        def _remembers(strategy_id, beside=(), **what) -> None:
            """What this list says of a row that only lists know (hand_over.list_memory)."""
            so_far = hand_over.list_memory(conn.execute("SELECT list_memory FROM j2_option_strategies WHERE id = ?", (strategy_id,)).fetchone())
            conn.execute("UPDATE j2_option_strategies SET list_memory = ? WHERE id = ?",
                         (json.dumps({**so_far, "beside": sorted({*so_far["beside"], *beside}), **what}), strategy_id))

        def _unpin(key) -> None:
            """The list names it, and nothing stands for it here: when one before it had left it out, its lots come back with the next rebuild."""
            conn.execute("DELETE FROM j2_broker_opt_holdings_memo WHERE user_id = ? AND broker_account_id = ? AND contract_key = ?",
                         (user_id, broker_account_id, _memo_key(key)))

        def _pin_gone(key, group) -> None:
            """None of the open lots that the records tell of are held any more."""
            ledger_total = sum(_signed_qty(r) for r in group if not _is_carried(r))
            if abs(ledger_total) > 1e-9:
                conn.execute(
                    "INSERT OR REPLACE INTO j2_broker_opt_holdings_memo "
                    "(user_id, broker_account_id, contract_key, min_held, "
                    " ledger_total, updated_at) VALUES (?, ?, ?, 0, ?, ?)",
                    (user_id, broker_account_id, _memo_key(key),
                     ledger_total + _ended_by_hand(key), now),
                )

        def _settlement_pinned_units(key, units, group) -> float:
            """Effective held units for allocation, with SETTLEMENT PINNING.

            While a sale's activity is pending delivery, the ledger's open
            lots exceed the broker's held qty — and SnapTrade's fleet can
            answer DIFFERENT held counts sync to sync during that window
            (measured 2026-08-21: BA 3 and 5 alternating all day while the
            ledger said 6). Both answers are 'trims'; oscillating between
            them re-splits the member's lots every few minutes. The broker's
            own app shows the most-settled count, so we pin to the MINIMUM
            held seen for the contract — and the pin resets the moment the
            LEDGER total changes (the sale finally delivered, or a genuine
            new fill arrived via activities / the Recent Orders rail), so
            real trades still apply instantly. More than that, at an average
            price that so many of the ledger's lots cannot have, is no flapping:
            one was bought since, and nobody has told us of it yet. Nor is it when one
            of the lots was bought since: the sale has been delivered, and as
            many bought again leave the total as it was. (Until 2026-12-30
            three were shown as the two of the day before.)"""
            ledger_total = sum(_signed_qty(r) for r in group if not _is_carried(r))
            ckey = _memo_key(key)
            same_sign = (units > 0) == (ledger_total > 0)
            pending_sale = (same_sign and abs(units) < abs(ledger_total) - 1e-9
                            and abs(units) > 1e-9)
            if not pending_sale:
                # The pin at nothing stays while the broker holds the contract the other way round, and while none of the ledger's lots is
                # here: what the list names again may be another purchase (`_hold_back_broker_closed` says which).
                conn.execute(
                    "DELETE FROM j2_broker_opt_holdings_memo WHERE user_id = ? "
                    "AND broker_account_id = ? AND contract_key = ? "
                    "AND NOT (min_held = 0 AND (ledger_total * ? < 0 OR ?))",
                    (user_id, broker_account_id, ckey, units, all(map(_is_carried, group))),
                )
                return units
            row = conn.execute(
                "SELECT min_held, ledger_total, updated_at FROM j2_broker_opt_holdings_memo "
                "WHERE user_id = ? AND broker_account_id = ? AND contract_key = ?",
                (user_id, broker_account_id, ckey),
            ).fetchone()
            price, lots = held[key]["entry_price"], [r for r in group if not _is_carried(r)]
            if (row is not None and abs(float(row["ledger_total"]) - ledger_total) <= 1e-9
                    and (not price or _cost_so(price, [(r["leg_entry"], _signed_qty(r)) for r in lots], _ABOUT, abs(units)))
                    and all(_bought_from(r) <= timeutil.instant(row["updated_at"]) for r in lots)):
                pinned = min(abs(units), abs(float(row["min_held"])))
            else:
                pinned = abs(units)     # ledger changed (or first sighting) → reset
            conn.execute(
                "INSERT OR REPLACE INTO j2_broker_opt_holdings_memo "
                "(user_id, broker_account_id, contract_key, min_held, "
                " ledger_total, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (user_id, broker_account_id, ckey, pinned, ledger_total, now),
            )
            return pinned if units > 0 else -pinned

        for key in set(by_key) | set(held):
            c = held.get(key)
            group = by_key.get(key, [])
            if c is None and timeutil.is_over(key[2]):
                # It has run out: worth nothing, and still a trade that nobody has ended. The list named it to its last day (one that was
                # sold before went off it then, below); the broker's record ends it, or the member ("Close as expired").
                for r in sorted(group, key=_is_carried):
                    if _is_carried(r) and hand_over.from_holdings(conn, user_id, r["id"], **_stood_in_for(conn, r, group), stays=True):
                        removed += 1
                        continue
                    _stamp(r, 0.0)
                    valued += 1
                continue
            if c is None:
                # Broker no longer holds this contract → these lots are closed
                # at the broker (their closing activity may simply not have
                # been delivered yet — SnapTrade transactions lag ~a day).
                # Holdings-as-truth: remove the open rows, exactly as
                # balances.reconcile_positions does for equities. When the
                # closing activity lands, the reconstruction emits the real
                # CLOSED strategy with the true exit.
                # PIN the contract at zero-held meanwhile: the fills-rail's
                # ledger-only rebuild re-emits these open lots otherwise
                # (undelivered sale = the ledger still says open), and under
                # daily sync cadence the resurrected rows would stand all day
                # (2026-08-26). reconstruct_options suppresses pinned
                # contracts until the ledger total moves. That total is the
                # records': the whole of a lot that was cut here, and one the
                # member has ended by hand.
                # One bought since the list was made stays, and there is no pin.
                gone = [r for r in group if r["id"] not in unknown]
                if gone == group:
                    _pin_gone(key, group)
                for r in sorted(gone, key=_is_carried, reverse=True):      # what the member wrote on a row of the list goes to its trade first
                    if _is_carried(r):
                        hand_over.from_holdings(conn, user_id, r["id"], **_stood_in_for(conn, r, group))
                    else:
                        _delete(r)
                    removed += 1
                continue

            units = float(c["units"])
            sign = 1 if units > 0 else -1
            held_side = "buy" if sign > 0 else "sell"
            mark = c["mark"]
            mult = c["multiplier"]
            ours = _whole_again(c, [r for r in group if r["leg_side"] == held_side])
            group = [*ours, *(r for r in group if r["leg_side"] != held_side)]
            from_lists, all_of_them, means, lots = [r for r in ours if _is_carried(r)], sum(abs(_signed_qty(r)) for r in ours), None, set()
            # As many as the list has may be chance: a row from the list, told of since, beside some that were sold and are still on it. The
            # average price tells. (Until 2026-12-30 the row stood on beside its own purchase.)
            if abs(all_of_them - abs(units)) > 1e-9 or (from_lists and not _is_all_it_names(c, ours)):
                told = {r["id"]: _told_of(conn, r, group) for r in from_lists}
                # Of a row told of in full nothing is left. One that nobody has told of is a purchase like the others; when it was made it does
                # not say, but the ones that were here before it came first. (Until 2026-12-30 it was always the first that was sold: of three
                # at 5.00, and three more at 3.00 that only the list knew, those at 5.00 were sold, and the others went.)
                if all(not many or many > abs(float(r["leg_qty"] or 0.0)) - 1e-9 for r, many in zip(from_lists, told.values())):
                    lots = {r["id"] for r in from_lists if not told[r["id"]]}
                    maybe = _may_be_listed(conn, user_id, j2_account_id, c)
                    means = _as_listed(c, [r for r in ours if not _is_carried(r) or r["id"] in lots], maybe, knows)
                elif not _is_all_it_names(c, from_lists):
                    # Told of in part, but the list has no more than the purchases that stand open here, to the cent: nothing is left of the row.
                    since = {r["id"] for r in ours if not _is_carried(r) and knows(r["s_entry"], r["broker_mark_synced_at"]) is False}
                    its = [r for r in ours if not _is_carried(r)]
                    if _is_all_it_names(c, [r for r in its if r["id"] not in since]):
                        means = sum(abs(_signed_qty(r)) for r in its), since
                # As many as the list has, but by chance: its average is clearly another. A row that has been told of in full since the last
                # list was those, and what this one has beside them was bought since: that is another row.
                row = from_lists[0] if len(from_lists) == 1 and not means and abs(all_of_them - abs(units)) <= 1e-9 else None
                if row and row["leg_entry"] and c["entry_price"] and abs(hand_over._average(ours) - c["entry_price"]) > _ABOUT and hand_over.told_in_full(
                        conn, user_id, row["id"], _stood_in_for(conn, row, group)["told"]):
                    removed, all_of_them = removed + 1, all_of_them - abs(_signed_qty(row))
                    ours, group = ([r for r in rows if r is not row] for rows in (ours, group))
            if means:      # no row from the list is needed beside what we know
                held_units, beyond = sign * means[0], means[1]
            else:
                # Fewer than there are here, and some of these were bought since the list was made: they stand beside what it names.
                late = sum(abs(_signed_qty(r)) for r in ours if r["id"] in unknown)
                behind = late > 0 and abs(units) < all_of_them - 1e-9
                held_units, beyond = sign * min(abs(units) + late, all_of_them) if behind else units, unknown if behind else set()
            held_units = _settlement_pinned_units(key, held_units, group)
            held_qty = abs(held_units)
            on_it = [0.0, 0.0]      # how many of the trades we know the list names, and what was paid for them

            def _worth(r, qty, named=True) -> None:
                """The trade shows `qty` contracts, at the broker's mark. A row from the list has its price as soon as a list has one. When fewer
                are left at another price, they may have been bought since (`listed_more_at`)."""
                from_the_list, was = _is_carried(r), r["leg_entry"]
                if from_the_list and qty < abs(r["leg_qty"]) - 1e-9:
                    memory, fewer = hand_over.list_memory(r), abs(r["leg_qty"]) - qty
                    back = min(fewer, memory["grew"])      # a list had named so many more of it: they were never sold, or are a trade of their own
                    _remembers(r["id"], went=None if memory["went"] is None else memory["went"] + fewer - back, grew=memory["grew"] - back)
                if abs(qty - abs(float(r["leg_qty"] or 0.0))) > 1e-9 or (from_the_list and not was and c["entry_price"]):
                    price = (_own_price(c, qty, on_it) if from_the_list else None) or was or c["entry_price"] or 0.0
                    if from_the_list and not was and abs(qty - abs(float(r["leg_qty"] or 0.0))) <= 1e-9 and hand_over.list_memory(r)["first"]:
                        _remembers(r["id"], first=[qty, price])
                    _reseed(r, r["leg_side"], qty, price, mult, mark, 1 if r["leg_side"] == "buy" else -1, None if from_the_list else abs(_signed_qty(r)))
                    if from_the_list and was and abs(price - was) > _give(units, qty) + was * 0.0005:
                        conn.execute("UPDATE j2_option_strategies SET listed_more_at = ? WHERE id = ?", (now, r["id"]))
                else:
                    _stamp(r, (1 if r["leg_side"] == "buy" else -1) * qty * mark * mult, named=named and r["id"] not in beyond)

            # Held and written in one contract: what is not on the list's side has ended, and what it names is another trade. Except what was
            # bought (or written) since it was made. (Until 2026-12-30 the trade itself was turned round: bought back and bought today, with
            # this morning's list, the new one was the old one again, and stayed so.)
            for r in group:
                if r["leg_side"] == held_side:
                    continue
                if r["id"] in unknown:
                    _worth(r, abs(_signed_qty(r)), named=False)
                    valued += 1
                    continue
                if _is_carried(r):
                    hand_over.from_holdings(conn, user_id, r["id"], **_stood_in_for(conn, r, group))
                else:
                    _delete(r)
                removed += 1
            if all(r["leg_side"] != held_side and r["id"] not in unknown for r in group if not _is_carried(r)):
                _pin_gone(key, group)

            if abs(all_of_them - held_qty) <= 1e-9:
                # Aggregate agrees with the broker → refresh each lot's mark,
                # valued at the LOT's OWN quantity (never the held total).
                if not group:
                    _unpin(key)
                for r in sorted(ours, key=_is_carried):
                    _worth(r, abs(_signed_qty(r)))
                    valued += 1
                    on_it = [on_it[0] + abs(_signed_qty(r)), on_it[1] + abs(_signed_qty(r)) * (r["leg_entry"] or 0.0)]
                continue

            # Allocate the held quantity across matching lots NEWEST-first
            # (brokers close FIFO — oldest lots consumed first — so the newest
            # lots are the ones still open). Carried-in rows represent
            # pre-history lots, i.e. the OLDEST, regardless of their stamped
            # entry_date placeholder, unless the list's average says otherwise
            # (`lots`).
            ordered = sorted(ours, key=lambda r: (not _is_carried(r) or (means is not None and r["id"] in lots), *_order(r)), reverse=True)
            remaining, left_out = held_qty, []
            kept_carried, goes_on = None, False
            for r in ordered:
                take = min(abs(_signed_qty(r)), remaining)
                remaining = round(remaining - take, 10)
                if take <= 1e-9:
                    if _is_carried(r):      # its own records are here now
                        hand_over.from_holdings(conn, user_id, r["id"], **_stood_in_for(conn, r, group, c), explained=bool(means))
                    else:
                        _delete(r)
                        left_out.append(r)
                    removed += 1
                    continue
                fewer = abs(_signed_qty(r)) - take
                if _is_carried(r) and fewer > 1e-9 and hand_over.told_in_part(
                        conn, user_id, r["id"], _stood_in_for(conn, r, group)["told"], fewer, _own_price(c, take, on_it), _give(units, take)):
                    removed, remaining, goes_on = removed + 1, round(remaining + take, 10), True
                    continue
                _worth(r, take)
                valued += 1
                if _is_carried(r):
                    kept_carried = (r, take)
                elif r["id"] not in beyond:
                    on_it = [on_it[0] + take, on_it[1] + take * (r["leg_entry"] or 0.0)]
            if kept_carried is not None and remaining > 1e-9 and not goes_on and hand_over.told_in_full(
                    conn, user_id, kept_carried[0]["id"], _stood_in_for(conn, kept_carried[0], group)["told"]):
                removed, remaining, kept_carried = removed + 1, round(remaining + kept_carried[1], 10), None
            if kept_carried is not None:
                r, kept_qty = kept_carried
                # What a list leaves out while the row stays was here before it. At the row's own price it could be either.
                beside = [hand_over.purchase(t) for t in left_out if (t["s_created"], t["row_no"]) < (r["s_created"], r["row_no"])
                          and r["leg_entry"] and abs((t["leg_entry"] or 0.0) - r["leg_entry"]) > _give(units, kept_qty)]
                if beside:
                    _remembers(r["id"], beside=beside)
                was = [kept_qty, kept_qty * (r["leg_entry"] or 0.0)]
                on_it = [on_it[0] + was[0], on_it[1] + was[1]]
            if remaining > 1e-9 and not goes_on:      # when a row goes on with fewer (`told_in_part`) the list knows of a purchase
                remaining, on_it = _new_on_it(c, remaining, on_it, _may_be_listed(conn, user_id, j2_account_id, c), knows)
                if remaining <= 1e-9 and not group:
                    _unpin(key)
            if remaining > 1e-9:
                # Broker holds MORE than the ledger explains. Top up with a
                # carried-in lot for the remainder only.
                if kept_carried is not None:
                    entry = _own_price(c, kept_qty + remaining, [on_it[0] - was[0], on_it[1] - was[1]]) or r["leg_entry"] or c["entry_price"] or 0.0
                    _reseed(r, held_side, kept_qty + remaining, entry, mult, mark, sign)
                    _remembers(r["id"], grew=hand_over.list_memory(r)["grew"] + remaining)
                    conn.execute("UPDATE j2_option_strategies SET listed_more_at = ? WHERE id = ?", (now, r["id"]))
                else:
                    stype = _strategy_type(held_side, c["contractType"])
                    s = {
                        "underlying": c["underlying"], "strike": c["strike"],
                        "expiration": c["expiration"], "contractType": c["contractType"],
                        "side": held_side, "strategy_type": stype,
                        "direction": _direction(stype),
                        "qty": remaining, "entry_price": _own_price(c, remaining, on_it) or c["entry_price"],
                        "entry_date": _now_iso(),  # true open date unknown (no activity)
                        "entry_fee": 0.0, "exit_price": None, "closed_at": None,
                        "status": "open",
                    }
                    base = (f"bkoptpos:{broker_account_id}:{c['underlying']}:{c['strike']}:"
                            f"{c['expiration']}:{c['contractType']}:{held_side}")
                    # One that the member closed too early keeps its name, and the broker still holds the contract: this is another row. Under
                    # the same name it was refused, and with it everything this sync had to say about the account's other options (2026-12-30).
                    ext = _free_name(conn, user_id, base)
                    _insert_strategy(conn, user_id, j2_account_id, s, ext,
                                     multiplier=mult)
                    # What stands here, or stood here until this list, is not what it has more. At the same price it could be either.
                    paid, may_be_off = s["entry_price"] or 0.0, _give(units, remaining)
                    memory = {"first": [remaining, paid], "beside": sorted({hand_over.purchase(t) for t in ours if not _is_carried(t) and paid
                                                                           and abs((t["leg_entry"] or 0.0) - paid) > may_be_off})}
                    conn.execute(
                        "UPDATE j2_option_strategies SET broker_current_value = ?, "
                        "broker_mark_synced_at = ?, list_memory = ? "
                        "WHERE user_id = ? AND external_id = ?",
                        (round(sign * remaining * mark * mult, 2), now, json.dumps(memory), user_id, ext),
                    )
                    hand_over.named_again(conn, user_id, ext)
                    created += 1
                    valued += 1
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        if owned:
            conn.close()
    return {"created": created, "removed": removed, "valued": valued}
