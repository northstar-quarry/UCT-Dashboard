"""Finished option trades, counted beside the share trades.

Every statistic of "your closed trades" counts both kinds. (Until 2026-12-30 Performance, Insights, the playbook and Compass read
j2_trades alone, next to a calendar, goals and balances that count both: a member with 44 share trades and 6 option trades saw two
net results for one month.)

The two kinds stand in two tables, and two things differ between them:

* `j2_trades.pnl_dollar` is the result BEFORE fees; `j2_option_strategies.pnl_dollar` is the result AFTER them, and the fees stand in
  two columns (entry and exit). `as_trade` puts the fees back on, so that `pnl_dollar - fees` is the net result of either kind;
* the ids are the tables' own, so one id can name a share trade and an option trade. `as_trade` names an option trade "opt:<id>";
  `strategy_id` is the table's own.

What an option trade does not have is None: shares, prices, a stop, a mistake, a feeling, the market's state that day, a price path.
A rule that would read this as something forgotten ("No stop set", "No mistake tagged") leaves option trades out and says so.

R is the stored one and nothing else: the result against the most the trade could lose (options.compute_max_risk). There is no
stop-free R for an option trade: one that expired has none, so an average over the others would leave out the worst losses.
"""
from __future__ import annotations

import sqlite3
from datetime import date, timedelta
from typing import Any, Iterable

from api.services.journal_two import timeutil
from api.services.journal_two.calculations import hold_days
from api.services.journal_two.filters import OPTION_SIDE_SQL, FilterSpec, strategies_where
from api.services.journal_two.trade_refs import trade_ref_for_row
from api.services.journal_two.option_names import STRATEGY_LABELS
from api.services.journal_two.options import exit_is_date_only

#: What makes an option trade's id its own among the share trades' ids.
ID_PREFIX = "opt:"

#: The finished option trades every page counts, as a condition over j2_option_strategies: over, and with a day it was closed on. (A broker
#: can send a sale without any date. No page can put it on a day, so no result holds it, and a bare count must not hold it either: My
#: Playbook said "2 trades without a setup" where one could be found.)
FINISHED_SQL = "status != 'open' AND COALESCE(trading_day_et, closed_at) IS NOT NULL"

_COLUMNS = ("id", "account_id", "underlying", "strategy_type", "net_entry", "fees", "exit_fees", "entry_date", "closed_at", "net_exit",
            "pnl_dollar", "pnl_percent", "r_multiple", "result", "status", "setup", "source", "external_id", "trading_day_et")


def columns(alias: str = "") -> str:
    """The columns `as_trade` reads, and the side by the trade log's rule, for a SELECT over j2_option_strategies."""
    t = f"{alias}." if alias else ""
    return ", ".join(t + c for c in _COLUMNS) + f", {OPTION_SIDE_SQL.format(t=t)} AS side"


def is_option(row: Any) -> bool:
    """Is this row (a dict or a sqlite3.Row) an option trade that `as_trade` made?"""
    return "strategy_id" in row.keys() and bool(row["strategy_id"])


def kind(row: Any) -> str:
    """What kind of option trade it is, as every screen says it: "Call debit spread"."""
    return STRATEGY_LABELS.get(row["strategy_type"], "Option trade")


def ref(row: Any) -> str:
    """What an option trade's own records (its price moves, its screenshots) are filed under: always "id:<its id>", a broker's too
    (excursion_engine). `trade_refs.trade_ref_for_row` answers "ext:<external id>" for a broker's row, which finds none of them."""
    return f"id:{row['strategy_id']}"


def close_day(row: Any) -> str | None:
    """The New York day a finished option trade counts on: the stamped one, else the day of `closed_at` by the one rule that stamps it
    (timeutil.compute_trading_day_et). Never `calendar.to_et_date`: it moves a close at midnight UTC to the day before (W10-R52)."""
    keys = row.keys()
    stamped = row["trading_day_et"] if "trading_day_et" in keys else None
    if stamped:
        return str(stamped)[:10]
    closed = row["closed_at"] if "closed_at" in keys else None
    return timeutil.compute_trading_day_et(closed) if closed else None


def place(day: Any, closed: Any, opened: Any, *, option: bool, ref: str, own_id: Any) -> tuple:
    """Where a closed trade stands among the others, oldest first: `filters.close_order` in Python, for share trades and option trades
    together. Of two trades opened and closed at the same moments the option trade comes first. `ref`: what its notes are filed under
    (`trade_ref_for_row`); `own_id`: its id in its own table."""
    return (str(day or "")[:10], timeutil.instant(closed), timeutil.instant(opened), not option,
            ref[4:] if ref.startswith("ext:") else "", str(own_id))


def opened(s: Any) -> str | None:
    """When it was opened, or None: one that was only ever seen in the broker's list of holdings carries the moment it was first seen there
    (options.py `entryEstimated`), and nobody knows since when it was held."""
    return None if str(s["external_id"] or "").startswith("bkoptpos:") else s["entry_date"]


def _held(entry: Any, closed: Any) -> int | None:
    try:
        return hold_days(entry, closed) if entry and closed else None
    except (TypeError, ValueError):
        return None


def as_trade(s: Any) -> dict[str, Any]:
    """A finished option trade (`columns`) in the columns of a share trade."""
    fees = float(s["fees"] or 0) + float(s["exit_fees"] or 0)
    net = None if s["pnl_dollar"] is None else float(s["pnl_dollar"])
    # None: only the day is known. A close by hand is stored at noon, an import without a time at midnight UTC; neither is a time
    hour = None if exit_is_date_only(s) else timeutil.compute_hour_et(s["closed_at"])
    return {
        "id": f"{ID_PREFIX}{s['id']}", "strategy_id": s["id"], "strategy_type": s["strategy_type"], "account_id": s["account_id"],
        "symbol": s["underlying"], "side": s["side"], "setup": s["setup"] if (s["setup"] or "").strip() else None,
        "result": s["result"], "net": net, "fees": fees, "pnl_dollar": None if net is None else round(net + fees, 6),
        # a return on nothing paid and nothing received is no return: close_strategy stores 0 there
        "pnl_percent": s["pnl_percent"] if s["net_entry"] else None,
        "r_multiple": s["r_multiple"], "entry_date": opened(s), "exit_date": s["closed_at"], "trading_day_et": close_day(s),
        "first_seen": s["entry_date"],          # its place among trades closed at the same moment (`place`), known or not
        "timed": hour is not None, "hour_et": hour,
        "hold_days": _held(opened(s), s["closed_at"]), "source": s["source"], "external_id": s["external_id"],
        "shares": None, "entry_price": None, "exit_price": None, "original_stop": None, "regime": None,
        "mistake_tags": None, "emotion_tags": None, "analytics_excluded": 0,
    }


def _day_before(day: str) -> str | None:
    try:
        return (date.fromisoformat(day) - timedelta(days=1)).isoformat()
    except ValueError:
        return None


def finished(conn: sqlite3.Connection, user_id: str, *, account_id: str | None = None, spec: FilterSpec | None = None,
             since: str | None = None) -> list[dict[str, Any]]:
    """A member's finished option trades as they are stored, each with its `side` and its `day`, oldest first.

    `spec` is the member's filter by the trade log's rule (`filters.strategies_where`); its dates ask for the day of the close, as the
    calendar does, and are compared as text, as `trades_where` compares a share trade's. "The last N trades" are the newest of both
    kinds together, so that is `with_options`' to cut. `since`: nothing closed before that New York day. A trade that names no day of
    its close is left out, as the calendar leaves it out."""
    sql = f"SELECT {columns()} FROM j2_option_strategies WHERE user_id = ? AND {FINISHED_SQL}"
    params: list[Any] = [user_id]
    if account_id:
        sql += " AND account_id = ?"
        params.append(account_id)
    lo = max((d for d in (since, spec.date_from if spec else None) if d), default=None)
    hi = spec.date_to if spec else None
    early = _day_before(lo) if lo else None
    if early:                                           # a day early, for a row whose day is not stamped yet; the exact day is asked below
        sql += " AND COALESCE(trading_day_et, substr(closed_at, 1, 10)) >= ?"
        params.append(early)
    frag, extra = strategies_where(spec)
    out = []
    for r in conn.execute(f"{sql} {frag}", params + extra).fetchall():
        day = close_day(r)
        if day is None or (lo and day < lo) or (hi and day > hi):
            continue
        out.append({**dict(r), "day": day})
    out.sort(key=lambda r: place(r["day"], r["closed_at"], r["entry_date"], option=True, ref=trade_ref_for_row(r), own_id=r["id"]))
    return out


def closed(conn: sqlite3.Connection, user_id: str, *, account_id: str | None = None, spec: FilterSpec | None = None,
           since: str | None = None) -> list[dict[str, Any]]:
    """The same trades in the columns of a share trade, oldest first."""
    return [as_trade(s) for s in finished(conn, user_id, account_id=account_id, spec=spec, since=since)]


def _place(r: Any) -> tuple:
    option = is_option(r)
    return place(r["trading_day_et"] or timeutil.compute_trading_day_et(r["exit_date"]), r["exit_date"], r["first_seen" if option else "entry_date"],
                 option=option, ref=trade_ref_for_row(r), own_id=r["strategy_id"] if option else r["id"])


def with_options(shares: list, options: Iterable[dict[str, Any]], *, last_n: int | None = None) -> list:
    """Share trades and option trades in one list, oldest first (`place`).

    `shares` come in `filters.close_order`; a member without option trades gets that very list back. `last_n`: the newest N of both kinds
    together; `shares` holds the newest N share trades already (`trades_where`)."""
    options = list(options)
    if not options:
        return shares
    both = sorted([*shares, *options], key=_place)
    return both[-last_n:] if last_n else both
