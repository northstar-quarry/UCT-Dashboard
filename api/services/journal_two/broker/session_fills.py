"""What a linked account bought and sold in the session the pages show: the parts of "Today" that no row of the open book can tell.

"Today" is what is held now at its price now, less what was held at the close before at that close, and the money that went out and came in between.
One holding is one row, with one average. So 50 shares bought today beside 100 older ones counted from the close before as well, and what was sold
today stood in no row any more: its gain or loss was missing from the account's own figure until the next morning (until 2027-01-02). The broker's
records tell both. They are the ones that move the cash (live_cash.py) and the rows (recent_orders.py), so all three speak of the same moment.

Every piece of a holding has one beginning and one end. Of each we say how many shares it is, and:

    opened   still held, bought (or sold short) in this session: the price, the moment, and the session it was bought in;
    closed   gone in this session: the price it ended at after its fee, the moment, the session, and where it began: in this session as well, at its
             own price with its fee; else None: it began at the close before, which the page knows.

The oldest shares go first, as everywhere in the journal (fifo.py). Whichever went, the sum over all pieces is the same.

Shares that an exercised or assigned option brought or took come and go at the close before, like shares held for long, and the option has the way from
there to its strike (option_marks.py). Together that is what both did, and the shares' own line reads like any other: +$100, not +$1,100.

Nothing here is guessed: a fill without a clock has None for its moment, and one that the row does not know of yet is left out. Read only.
"""

from __future__ import annotations

import json
import sqlite3
from collections import Counter, deque
from datetime import date, datetime, timedelta
from typing import Any

from api.services import crypto_rows
from api.services.auth_db import get_connection
from api.services.journal_two import timeutil, trading_days
from api.services.journal_two.broker import option_marks, snaptrade_adapter as adapter

_EPS = 1e-6
#: records are asked for from so many days before the session: one dated on the holiday or the weekend after it, or on the evening before, is of it
_EARLIER = 4
#: so far may the price of shares that an option brought stand from its strike: some brokers put the fee into it
_AT_THE_STRIKE = 0.25


def _reach(since: date) -> str:
    return (since - timedelta(days=_EARLIER)).isoformat()


def session_of(stamp: str | None) -> date | None:
    """The session a fill belongs to. From 20:00 New York on stocks trade for the next day, and what is filled on a day without a session is the next
    one's. A stamp of the day alone is that day; on a day without a session it was booked late, and is the one before it."""
    day, no_moment, at = timeutil.place_in_day(stamp, 1)
    try:
        day = date.fromisoformat(day)
    except ValueError:
        return None
    if no_moment:
        return trading_days.session_on_or_before(day)
    return trading_days.session_on_or_after((datetime.fromtimestamp(at, timeutil.ET) + timedelta(hours=4)).date())


def _records(conn: sqlite3.Connection, user_id: str, broker_account_id: str, since: date) -> tuple[list[dict], list[dict]]:
    """The shares bought and sold since then, oldest first: [{symbol, coin, units (below 0 for a sale), price, fee, date, stored}]. And the options that
    were exercised or assigned since then."""
    from api.services.journal_two.broker import reconstruct      # it imports half the folder
    rows = conn.execute(
        "SELECT raw_json, created_at FROM j2_broker_activities WHERE user_id = ? AND broker_account_id = ? AND occurred_at >= ? "
        "ORDER BY occurred_at, external_id", (user_id, broker_account_id, _reach(since))).fetchall()
    acts, stored = [], []
    for r in rows:
        try:
            acts.append(json.loads(r["raw_json"]))
        except (TypeError, ValueError):
            continue
        stored.append(r["created_at"])
    if not acts:
        return [], []
    acts = reconstruct._enrich_precise_times(user_id, broker_account_id, acts, conn)
    part = adapter.partition(acts)
    fills = part["equity_fills"] + adapter.share_income(acts, part["equity_fills"])[0]
    fills.sort(key=lambda f: (timeutil.place_in_day(f.date, -1 if f.action == "Buy" else 1), f.action != "Buy", f.row))      # fifo.py's order
    return [{"symbol": f.symbol, "coin": adapter.is_coin(acts[f.row - 1]), "units": f.shares if f.action == "Buy" else -f.shares, "price": f.price, "fee": f.fee / f.shares,
             "date": f.date, "stored": stored[f.row - 1]} for f in fills if f.shares > 0 and f.price > 0], [
        e for e in part["option_events"] if e["eventKind"] in ("option_exercise", "option_assignment") and e["contracts"] and session_of(e["date"])]


def contract_of(underlying: str, strike: float, last_day: str, kind: str) -> tuple[str, float, str, str]:
    return underlying, round(float(strike), 3), str(last_day)[:10], kind


def struck(conn: sqlite3.Connection, user_id: str, since: date) -> dict[tuple, float | None]:
    """How many of which contracts were exercised or assigned in these days, {(journal account, contract, session): how many}. None: one on an index, it
    ends in cash. The others of a contract may have run out, and have brought no shares."""
    out: dict[tuple, float | None] = {}
    for link in conn.execute("SELECT id, j2_account_id FROM j2_broker_accounts WHERE user_id = ?", (user_id,)).fetchall():
        for e in _records(conn, user_id, link["id"], since)[1]:
            its = link["j2_account_id"], contract_of(e["underlying"], e["strike"], e["expiration"], e["contractType"]), session_of(e["date"])
            out[its] = None if adapter.ends_in_cash(e["underlying"]) else (out.get(its) or 0.0) + e["contracts"]
    return out


def _without_deliveries(fills: list[dict], ends: list[dict]) -> list[dict]:
    """The fills without the shares that an option brought or took: a hundred of each contract, at its strike, from the day before its record to four
    days after it. No record ties the two together. Of several that would do, the one nearest to the strike; then one without a clock, for a delivery
    has none: with a clock, only one at the strike itself may be it. (Ten cents beside it, the member has bought them, and the delivery is on its way.)"""
    left = [dict(f) for f in fills]
    for e in ends:
        way = (1 if e["contractType"] == "call" else -1) * (1 if e["eventKind"] == "option_exercise" else -1)
        want, strike, day = 0.0 if adapter.ends_in_cash(e["underlying"]) else 100.0 * e["contracts"], float(e["strike"]), session_of(e["date"])
        near = [f for f in left if f["symbol"] == e["underlying"] and f["units"] * way > 0 and abs(f["price"] - strike) <= (_AT_THE_STRIKE if _moment(f) is None else 0.005)
                and -1 <= (session_of(f["date"]) - day).days <= _EARLIER]
        for f in sorted(near, key=lambda f: (round(abs(f["price"] - strike), 2), _moment(f) is not None, abs((session_of(f["date"]) - day).days))):
            n = min(want, abs(f["units"]))
            f["units"] -= way * n
            want -= n
    return [f for f in left if abs(f["units"]) > _EPS]


def _in_the_row(row: dict, fills: list[dict], listed_at: float) -> list[dict]:
    """Those of them that the row knows of. A row moves with its records, but for one whose first purchase they do not tell (`entry_estimated`): that
    follows the broker's list of holdings, and during the day only where the books can say how many there are (recent_orders.py)."""
    late = [f for f in fills if row["entry_estimated"] and timeutil.instant(f["date"]) > listed_at]
    if abs(sum(f["units"] for f in late)) <= _EPS or timeutil.instant(row["updated_at"]) >= max(timeutil.instant(f["stored"]) for f in late):
        return fills
    return [f for f in fills if f not in late]


def pieces(held: float, fills: list[dict]) -> tuple[list[dict], list[dict]]:
    """(opened, closed) of one stock. `held`: how many there are now, below 0 when sold short. `fills`: all since the session began, in order."""
    queue: deque[dict] = deque()
    old = round(held - sum(f["units"] for f in fills), 6)
    if abs(old) > _EPS:
        queue.append({"units": old, "fill": None})
    closed = []      # a price keeps 12 decimals: 20,000,000 of a coin at $0.00000449 came to $80.00 and not to $89.80 with six
    for f in fills:
        left = f["units"]
        while abs(left) > _EPS and queue and queue[0]["units"] * left < 0:
            first = queue[0]
            n = min(abs(first["units"]), abs(left))
            way, own = (1 if first["units"] > 0 else -1), first["fill"]
            closed.append({
                "symbol": f["symbol"], "side": "Long" if way > 0 else "Short", "shares": round(n, 6),
                "from": None if own is None else round(own["price"] + way * own["fee"], 12), "fromAt": own and _moment(own), "fromDay": own and _day(own),
                "to": round(f["price"] - way * f["fee"], 12), "at": _moment(f), "day": _day(f)})
            first["units"] -= way * n
            left += way * n
            if abs(first["units"]) <= _EPS:
                queue.popleft()
        if abs(left) > _EPS:
            queue.append({"units": left, "fill": f})
    opened = [{"shares": round(abs(q["units"]), 6), "price": q["fill"]["price"], "at": _moment(q["fill"]), "day": _day(q["fill"])}
              for q in queue if q["fill"] is not None]
    return opened, closed


def _moment(f: dict) -> int | None:
    _day_of, no_moment, at = timeutil.place_in_day(f["date"], 1)
    return None if no_moment else int(at)


def _day(f: dict) -> str | None:
    day = session_of(f["date"])
    return day and day.isoformat()


def _was_short(conn: sqlite3.Connection, user_id: str, link: sqlite3.Row, symbol: str, since: date) -> bool:
    """Did a purchase of these days cover a short sale from before? One the book does not show (yet) looks like it. Where there was one, its trade says so;
    or the broker's list did, when it was sold short before the records begin."""
    if conn.execute("SELECT 1 FROM j2_trades WHERE user_id = ? AND account_id = ? AND source = 'broker' AND side = 'Short' AND symbol = ? AND exit_date >= ?",
                    (user_id, link["j2_account_id"], symbol, _reach(since))).fetchone():
        return True
    lists = conn.execute("SELECT holdings_seen FROM j2_broker_accounts WHERE id = ?", (link["id"],)).fetchone()[0]
    return any(run[2] < 0 and run[1][:10] >= _reach(since) for run in (json.loads(lists)["stocks"].get(symbol, []) if lists else ()))


def of_accounts(conn: sqlite3.Connection, user_id: str) -> dict[str, dict[str, Any]]:
    """{journal account: {"opened": {row id: [piece]}, "closed": [piece]}} of the member's linked accounts, for the session the pages show. A later
    one counts too: filled in the evening for the next session, it belongs to that one and is here already."""
    since = option_marks._session_shown(option_marks._now_et())
    out: dict[str, dict[str, Any]] = {}
    for link in conn.execute("SELECT b.id, b.j2_account_id, a.broker_balance_synced_at AS listed_at FROM j2_broker_accounts b "
                             "JOIN j2_accounts a ON a.id = b.j2_account_id AND a.user_id = b.user_id WHERE b.user_id = ?", (user_id,)).fetchall():
        mine = out.setdefault(link["j2_account_id"], {"opened": {}, "closed": []})
        records, ends = _records(conn, user_id, link["id"], since)
        # ⛔ (2027-01-02) A coin comes under the name its broker has for it, mostly "BTC", and that is the ticker of a fund: 0.1 of it sold at $95,000
        # counted from the fund's close, as +$9,495.80. So its fills say nothing here, unless its name is that of its pair, whose price we have.
        records = [f for f in records if not f["coin"] or crypto_rows.pair_shaped(f["symbol"])]
        by_symbol: dict[str, list[dict]] = {f["symbol"]: [] for f in records if (session_of(f["date"]) or date.min) >= since}
        taken = Counter()      # shares that an option took: more than were held, and there was a short holding that no trade tells of
        for f in records:
            taken[f["symbol"]] -= f["units"]
        for f in _without_deliveries(records, ends):
            taken[f["symbol"]] += f["units"]
            if (session_of(f["date"]) or date.min) >= since:
                by_symbol[f["symbol"]].append(f)
        if not by_symbol:
            continue
        rows: dict[str, list[dict]] = {}
        for r in conn.execute("SELECT id, symbol, side, shares, entry_estimated, updated_at FROM j2_positions WHERE user_id = ? AND account_id = ? "
                              "AND source = 'broker' AND closed_at IS NULL", (user_id, link["j2_account_id"])):
            rows.setdefault(r["symbol"], []).append(dict(r))
        for symbol, fills in by_symbol.items():
            its = rows.get(symbol, [])
            if len(its) > 1:
                continue      # held long and short at once: nobody can say which of them a fill was
            row, held = (its[0], its[0]["shares"] * (1 if its[0]["side"] == "Long" else -1)) if its else (None, 0.0)
            opened, closed = pieces(held, _in_the_row(row, fills, timeutil.instant(link["listed_at"])) if row else fills)
            if row:
                mine["opened"][row["id"]] = opened      # none as well: a holding that an option brought today is not one bought today
            mine["closed"] += [c for c in closed if c["side"] == "Long" or c["from"] is not None
                               or taken[symbol] > _EPS or _was_short(conn, user_id, link, symbol, since)]
    return out


def price_of_the_last(conn: sqlite3.Connection, user_id: str, broker_account_id: str, symbol: str, units: float) -> float | None:
    """What the last so many shares of a stock were bought for, each (`units` below 0: sold short). None when the records of these days have fewer."""
    left, paid = abs(units), 0.0
    for f in reversed(_records(conn, user_id, broker_account_id, option_marks._session_shown(option_marks._now_et()))[0]):
        if f["symbol"] == symbol and f["units"] * units > 0:
            n = min(left, abs(f["units"]))
            left, paid = left - n, paid + n * f["price"]
            if left <= _EPS:
                return paid / abs(units)
    return None


def annotate_positions(user_id: str, positions: list[dict], conn: sqlite3.Connection | None = None) -> list[dict]:
    """`openedInSession` on each holding in whose stock there was a fill in the session shown (and on no other): its shares that were bought then."""
    if not any(p.get("source") == "broker" for p in positions):
        return positions
    owned = conn is None
    conn = conn or get_connection()
    try:
        opened = {row_id: lots for its in of_accounts(conn, user_id).values() for row_id, lots in its["opened"].items()}
    finally:
        if owned:
            conn.close()
    for p in positions:
        if p["id"] in opened:
            p["openedInSession"] = opened[p["id"]]
    return positions


def annotate_accounts(user_id: str, accounts: list[dict], conn: sqlite3.Connection | None = None) -> list[dict]:
    """`closedInSession` (the pieces) and `optionsClosedInSession` (how many; what they made is option_marks.py's) on each linked account, empty ones
    as well: a page that finds them there need not work out by itself what was sold."""
    if not any(a.get("balanceSource") == "broker" for a in accounts):
        return accounts
    owned = conn is None
    conn = conn or get_connection()
    try:
        by_account = of_accounts(conn, user_id)
        ended = Counter(r["account_id"] for r in option_marks.ended_rows(conn, user_id))
    finally:
        if owned:
            conn.close()
    for a in accounts:
        if a.get("balanceSource") == "broker" and a.get("id") in by_account:
            a["closedInSession"] = by_account[a["id"]]["closed"]
            a["optionsClosedInSession"] = ended[a["id"]]
    return accounts
