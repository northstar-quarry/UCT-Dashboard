"""What an account made: its finished trades, shares and options alike, as the calendar counts them.

One authority for an account's result, so the goals, the balances and the daily loss limit can never disagree with the
calendar beside them: a result is what is left after fees, it counts on the New York day the trade was closed, and a
trade left out of the statistics is left out here too, except where a loss limit asks (`money`). (Until 2026-12-28 each of
the three summed share trades alone: a member who trades options saw this month's goal at -$173 next to a calendar that
said +$1,246, and the loss limit never saw an option's loss, a fee, or a trade logged with only its date.)
"""
from __future__ import annotations

import sqlite3
from datetime import date, datetime, time, timedelta, timezone
from typing import Any

from api.services.journal_two import option_trades
from api.services.journal_two.filters import (
    ANALYTICS_INCLUDED_SQL, MONEY_INCLUDED_SQL, FilterSpec, close_order, strategies_where, trades_where,
)
from api.services.journal_two.options import breakeven_range, exit_is_date_only, result_of
from api.services.journal_two.timeutil import ET, compute_hour_et, compute_trading_day_et, instant
from api.services.journal_two.trade_refs import FROM_A_BROKER, trade_ref_for_row

_SHARES = ("SELECT id, external_id, source, symbol, pnl_dollar - COALESCE(fees, 0) AS net, result, r_multiple,"
           "       entry_date, exit_date AS closed_at, trading_day_et, NULL AS net_entry"
           "  FROM j2_trades WHERE user_id = ? AND account_id = ? ")
# an option trade's result is stored after its fees
_OPTIONS = ("SELECT id, external_id, source, underlying AS symbol, pnl_dollar AS net, result, r_multiple, entry_date, closed_at,"
            "       trading_day_et, net_entry, status"
            "  FROM j2_option_strategies WHERE user_id = ? AND account_id = ? AND status != 'open'")


def closed_results(conn: sqlite3.Connection, user_id: str, account_id: str, *,
                   spec: FilterSpec | None = None, since: str | None = None, money: bool = False,
                   newest: int | None = None) -> list[dict[str, Any]]:
    """One account's finished trades, oldest first: `{day, net, result, r, ref, closed_at, timed, option, symbol, account, source, place, paid, near}`.
    `r` is the trade's own R; `ref` names a share trade where its stop-free R is kept (j2_trade_excursions), and is None for an
    option trade, which has none (option_trades); `option` tells an option trade from a share trade, and `timed` is False for one
    of which only the closing date is known (stored at midnight UTC, an option trade closed by hand at noon): it has no place among
    the others of its day. `place` puts trades of several accounts in the one order (option_trades.place); `paid` and `near`, what
    was paid for an option trade and the account's breakeven range, grade several legs as one (`closings`).

    `spec` is the member's filter, the same one the trade log and the calendar follow. `since` is a New York day:
    nothing closed before it is read. `money` is for a loss limit: a trade the member left out of the statistics counts
    too (filters.MONEY_INCLUDED_SQL). `newest`: that many of the newest, for a reader that needs no whole history."""
    last_n = spec.last_n if spec is not None else None
    if last_n is not None:
        spec = spec.model_copy(update={"last_n": None})     # "the last N" are the newest of both kinds together: below
    out: list[dict[str, Any]] = []
    near = breakeven_range(conn, user_id, account_id)
    for sql, closed, option, where in (
        (_SHARES + (MONEY_INCLUDED_SQL if money else ANALYTICS_INCLUDED_SQL), "exit_date", False, trades_where(spec, user_id=user_id, account_id=account_id, aggregate=True) if spec else ("", [])),
        (_OPTIONS, "closed_at", True, strategies_where(spec)),
    ):
        params: list[Any] = [user_id, account_id]
        if since:
            # a day early, for a row whose day is not stamped yet; the exact day is asked below
            sql += f" AND COALESCE(trading_day_et, substr({closed}, 1, 10)) >= ?"
            params.append((date.fromisoformat(since) - timedelta(days=1)).isoformat())
        frag, extra = where
        if newest:
            frag, extra = f"{frag} ORDER BY {close_order(closed=closed, newest_first=True)} LIMIT ?", [*extra, int(newest)]
        for r in conn.execute(f"{sql} {frag}", params + extra).fetchall():
            day = r["trading_day_et"] or compute_trading_day_et(r["closed_at"])
            if day is None or (since and day < since):
                continue
            if spec is not None and ((spec.date_from and day < spec.date_from) or (spec.date_to and day > spec.date_to)):
                continue
            ref = trade_ref_for_row(r)
            out.append({
                        "place": option_trades.place(day, r["closed_at"], r["entry_date"], option=option, ref=ref, own_id=r["id"]),
                        "day": day, "net": float(r["net"] or 0), "result": r["result"], "closed_at": r["closed_at"],
                        "timed": compute_hour_et(r["closed_at"]) is not None and not (option and exit_is_date_only(r)),
                        "option": option, "symbol": r["symbol"], "account": account_id, "source": r["source"],
                        "r": None if r["r_multiple"] is None else float(r["r_multiple"]), "ref": None if option else ref,
                        "paid": r["net_entry"], "near": near})
    rows = sorted(out, key=lambda r: r["place"])
    cut = min((n for n in (last_n, newest) if n is not None), default=None)
    return rows if cut is None else rows[-cut:]


def closings(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The same trades with what was closed in one go as one, for the rules about pace and streaks.

    A broker sends each contract as a trade of its own, so an iron condor closed with one order is four of them, in one account and one
    minute: "You've closed 4 trades in the last hour" after the only trade of the day. Together they won or lost by their sum, graded as
    one trade is. Only a time tells that legs were closed together: of a broker that sends the day alone, a winner and a loser of one
    day were one win, and "5 wins in a row" stood over five days with a loss each. Share trades and the option trades a member writes,
    which are whole, stay as they are."""
    groups: dict[Any, list[dict[str, Any]]] = {}
    for i, r in enumerate(rows):
        leg = r["option"] and r["source"] in FROM_A_BROKER and r["timed"]
        groups.setdefault((r["account"], r["symbol"], str(r["closed_at"])[:16]) if leg else i, []).append(r)
    out = []
    for legs in groups.values():
        first, net, paid = legs[0], sum(r["net"] for r in legs), sum(float(r["paid"] or 0) for r in legs)
        out.append(first if len(legs) == 1 else {**first, "net": net, "paid": paid, "result": result_of(first["near"], net, paid)})
    return out


def losses_in_a_row(rows: list[dict[str, Any]]) -> int:
    """How many of the newest of one day's trades lost (`rows` newest first). One known by its date only has no place among the
    others, so it is passed over, unless every trade of the day lost: then all of them stand in one row, whatever their order."""
    rows = closings(rows)
    if all(r["result"] == "Loss" for r in rows):
        return len(rows)
    n = 0
    for r in rows:
        if not r["timed"]:
            continue
        if r["result"] != "Loss":
            break
        n += 1
    return n


def wins_in_a_row(rows: list[dict[str, Any]]) -> int:
    """How many of the newest of these trades won (`rows` newest first), on any day. Of a trade closed with its date only nobody knows
    the place within its day: when such a one did not win, only the wins of later days are sure to stand in one row."""
    rows = closings(rows)
    unsure = {r["day"] for r in rows if not r["timed"] and r["result"] != "Win"}
    n = 0
    for r in rows:
        if r["result"] != "Win" or r["day"] in unsure:
            break
        n += 1
    return n


def closed_in_the_last_hour(conn: sqlite3.Connection, user_id: str, account_ids: list[str]) -> int:
    """How many trades were closed in these accounts in the last 60 minutes, shares and options; one closed with its date only names
    no moment. For the warnings about trading too fast, so a trade left out of the statistics counts too."""
    since = datetime.now(timezone.utc) - timedelta(minutes=60)
    day = since.astimezone(ET).date().isoformat()
    return len(closings([r for a in account_ids for r in closed_results(conn, user_id, a, since=day, money=True)
                         if r["timed"] and instant(r["closed_at"]) >= since.timestamp()]))


def day_net(conn: sqlite3.Connection, user_id: str, account_id: str, day: str) -> float:
    """What the account made or lost on one New York day, after fees, for its loss limit: the calendar's figure, with the
    trades the member left out of the statistics by hand."""
    return sum(r["net"] for r in closed_results(conn, user_id, account_id, since=day, money=True) if r["day"] == day)


def newest_loss(conn: sqlite3.Connection, user_id: str, account_id: str) -> dict[str, Any] | None:
    """The account's newest losing trade, shares or options, as `closed_results` tells it, for the pause after a loss; or None. `lost_at` is
    the moment from which the pause counts.

    Of a trade closed by hand, and of some brokers' trades, only the day is known. It was closed when that day began in New York at the
    earliest, and from then on the pause counts: one that is as long as a day holds for the day of such a loss, and a short one never keeps
    a member from writing down in the evening what they lost in the morning. (Until 2026-12-30 it counted from the hour such a trade is
    stored at. An option trade stands at noon: a loss of 9:45 held the pause until after noon, and one of 2 PM started none. A share trade
    stands at midnight UTC, and "last loss at 19:00" was the evening before.)

    Legs closed with one order are one trade here too (`closings`): an iron condor closed at a profit has two losing legs, and the member was
    told "you took a loss" and kept from the next trade (2026-12-30). Looked for on the last five days with an option trade that cost money,
    whatever its grade: two legs that each lost less than the breakeven range are a loss together. No pause is longer.

    A closing day that has not come yet (a wrong year typed, a calendar closed as expired while its far leg still ran) starts no pause: it
    would have kept the account shut until then (2026-12-30)."""
    today = datetime.now(ET).date().isoformat()

    def days(table: str, closed: str, which: str, most: int) -> set[str]:
        found: set[str] = set()
        for r in conn.execute(f"SELECT trading_day_et AS day, {closed} AS closed_at FROM {table} WHERE user_id = ? AND account_id = ? AND {which}"
                              f" ORDER BY COALESCE(trading_day_et, substr({closed}, 1, 10)) DESC", (user_id, account_id)):
            if day := r["day"] or compute_trading_day_et(r["closed_at"]):
                found.add(day)
            if sum(d <= today for d in found) == most:
                break
        return found

    # a later day's loss is the later one, and of one day the one with the later moment. (The text of two stamps does not say which is later:
    # a broker's keeps its own offset, and the pause was over 90 minutes early.)
    for day in sorted(days("j2_trades", "exit_date", "result = 'Loss' " + MONEY_INCLUDED_SQL, 1)
                      | days("j2_option_strategies", "closed_at", "pnl_dollar < 0 AND status != 'open'", 5), reverse=True):
        lost = [{**t, "lost_at": t["closed_at"] if t["timed"] else datetime.combine(date.fromisoformat(day), time(), ET).isoformat()}
                for t in closings([t for t in closed_results(conn, user_id, account_id, since=day, money=True) if t["day"] == day])
                if t["result"] == "Loss" and (t["timed"] or day <= today)]
        if lost:
            return max(lost, key=lambda t: instant(t["lost_at"]))
    return None


def newest_loss_at(conn: sqlite3.Connection, user_id: str, account_id: str) -> str | None:
    """From when on the pause after the account's newest loss counts (`newest_loss`), or None."""
    return (newest_loss(conn, user_id, account_id) or {}).get("lost_at")


def starts_pause(t: dict[str, Any], minutes: float) -> bool:
    """Was there a pause of so many minutes after this trade (`newest_loss`)? After a loss known by its day alone: when it is as long as a day."""
    return t["result"] == "Loss" and (t["timed"] or minutes >= 24 * 60)
