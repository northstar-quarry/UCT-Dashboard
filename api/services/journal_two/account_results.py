"""What an account made: its finished trades, shares and options alike, as the calendar counts them.

One authority for an account's result, so the goals, the balances and the daily loss limit can never disagree with the
calendar beside them: a result is what is left after fees, it counts on the New York day the trade was closed, and a
trade left out of the statistics is left out here too, except where a loss limit asks (`money`). (Until 2026-12-28 each of
the three summed share trades alone: a member who trades options saw this month's goal at -$173 next to a calendar that
said +$1,246, and the loss limit never saw an option's loss, a fee, or a trade logged with only its date.)
"""
from __future__ import annotations

import sqlite3
from datetime import date, timedelta
from typing import Any

from api.services.journal_two.filters import ANALYTICS_INCLUDED_SQL, MONEY_INCLUDED_SQL, FilterSpec, strategies_where, trades_where
from api.services.journal_two.options import exit_is_date_only
from api.services.journal_two.timeutil import compute_trading_day_et
from api.services.journal_two.trade_refs import trade_ref_for_row

_SHARES = ("SELECT id, external_id, source, pnl_dollar - COALESCE(fees, 0) AS net, result, r_multiple,"
           "       exit_date AS closed_at, trading_day_et"
           "  FROM j2_trades WHERE user_id = ? AND account_id = ? ")
# an option trade's result is stored after its fees
_OPTIONS = ("SELECT id, external_id, source, pnl_dollar AS net, result, r_multiple, closed_at, trading_day_et, status"
            "  FROM j2_option_strategies WHERE user_id = ? AND account_id = ? AND status != 'open'")


def closed_results(conn: sqlite3.Connection, user_id: str, account_id: str, *,
                   spec: FilterSpec | None = None, since: str | None = None, money: bool = False) -> list[dict[str, Any]]:
    """One account's finished trades, oldest first: `{day, net, result, r, ref, closed_at, timed, option}`.
    `r` is the stop's own R; `ref` names the trade where the stop-free R is kept (j2_trade_excursions); `option` tells an
    option trade from a share trade, and `timed` is False for one that was closed with its date only (stored at noon): it has
    no place among the others of its day.

    `spec` is the member's filter, the same one the trade log and the calendar follow. `since` is a New York day:
    nothing closed before it is read. `money` is for a loss limit: a trade the member left out of the statistics counts
    too (filters.MONEY_INCLUDED_SQL)."""
    last_n = spec.last_n if spec is not None else None
    if last_n is not None:
        spec = spec.model_copy(update={"last_n": None})     # "the last N" are the newest of both kinds together: below
    out: list[dict[str, Any]] = []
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
        for r in conn.execute(f"{sql} {frag}", params + extra).fetchall():
            day = r["trading_day_et"] or compute_trading_day_et(r["closed_at"])
            if day is None or (since and day < since):
                continue
            if spec is not None and ((spec.date_from and day < spec.date_from) or (spec.date_to and day > spec.date_to)):
                continue
            out.append({"day": day, "net": float(r["net"] or 0), "result": r["result"], "closed_at": r["closed_at"],
                        "timed": not (option and exit_is_date_only(r)), "option": option,
                        "r": None if r["r_multiple"] is None else float(r["r_multiple"]), "ref": trade_ref_for_row(r)})
    out.sort(key=lambda r: (r["day"], r["closed_at"] or ""))
    return out[-last_n:] if last_n is not None else out


def day_net(conn: sqlite3.Connection, user_id: str, account_id: str, day: str) -> float:
    """What the account made or lost on one New York day, after fees, for its loss limit: the calendar's figure, with the
    trades the member left out of the statistics by hand."""
    return sum(r["net"] for r in closed_results(conn, user_id, account_id, since=day, money=True) if r["day"] == day)


def newest_loss_at(conn: sqlite3.Connection, user_id: str, account_id: str) -> str | None:
    """When the account's newest losing trade was closed, shares or options (the stored moment), or None.

    An option trade closed by hand has only its date and is stored at noon: a loss of 9:45 held the pause until after noon, and one
    of 2 PM started none. It names no moment, so it is passed over, as every rule about times does (`options.exit_is_date_only`)."""
    mine = (user_id, account_id)
    share = conn.execute("SELECT MAX(exit_date) AS at FROM j2_trades WHERE user_id = ? AND account_id = ? AND result = 'Loss' " + MONEY_INCLUDED_SQL, mine).fetchone()["at"]
    option = next((r["closed_at"] for r in conn.execute(
        "SELECT status, closed_at FROM j2_option_strategies"
        " WHERE user_id = ? AND account_id = ? AND result = 'Loss' AND status != 'open' ORDER BY closed_at DESC", mine)
        if not exit_is_date_only(r)), None)
    return max((at for at in (share, option) if at), default=None)
