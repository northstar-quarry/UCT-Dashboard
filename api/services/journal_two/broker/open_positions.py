"""The open share positions of a broker's account: what becomes of a row, and of what the member wrote on it.

balances.py puts the broker's facts on a row: how many, what they cost, what one is worth. The row itself is the member's too. They give it a
setup, a note and a stop, tick their rules for it, link a thesis to it, and all of that hangs on its id.

  - One holding is one row, whoever tells of it: the look for new fills ('bkprov:'), the broker's list of holdings ('bkpos:'), or the next link
    to the broker (`row_of`). Until 2026-12-30 each of them made a row of its own, and the one before went with the member's words.
  - A trade that was sold out of it takes its words along (`hand_on`), as it always did when the member closed the position by hand.
  - One that the broker names no more is closed and not deleted when something of the member's is on it ('bkgone:', `goes`): a list may leave
    a stock out once, and the record of the sale may come a night later.
  - One that the member closed by hand stays closed as long as the broker's list may not know it yet, and then stands in nobody's way.
    Until 2026-12-30 its name was taken for good, and that stock never showed as open again. When the broker still holds the very same
    purchase after that, it was closed by mistake, and is opened again as it was.
  - One that was moved to another account is the member's own there, and does not stand in the broker's account once more (`moved_away`).
  - One that was sold and bought again before anybody asked is another one (`sold_out`).

All of it within the caller's write transaction.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from datetime import datetime, timedelta, timezone

from api.services.journal_two import timeutil, trade_refs
from api.services.journal_two.broker import fill_match, hand_over
from api.services.journal_two.trader_blocks import pre_entry_ref
from api.services.placeholder_stop import is_placeholder_stop

_GONE = "bkgone:"
_NAMES = ("bkpos:", "bkprov:")
#: a row that the broker names no more waits so long for the record of the sale, or for the next list that names it
_WAITS_DAYS = 35


def name(broker_account_id: str, symbol: str, side: str, listed: bool = True) -> str:
    """The name of a holding: the broker's list names it, or only a fill tells of it so far."""
    return f"{'bkpos' if listed else 'bkprov'}:{broker_account_id}:{symbol}:{side}"


def before(a, b) -> bool:
    """Was `a` before `b`? By the clock where both have one, otherwise by the day in New York: on one day nobody knows."""
    if timeutil.compute_hour_et(a) is not None and timeutil.compute_hour_et(b) is not None:
        return timeutil.instant(a) < timeutil.instant(b)
    first, then = timeutil.compute_trading_day_et(a), timeutil.compute_trading_day_et(b)
    return bool(first and then and first < then)


def _words(row: dict) -> dict:
    """What the member gave this position, as a trade has it."""
    return {"setup": row["setup"], "notes": row["notes"], "original_stop": row["stop_price"], "entry_price": row["entry_price"],
            "context_at_entry": row["context_at_entry"] or "{}"}


def _has_words(row: dict) -> bool:
    has = _words(row)
    return (any(not hand_over._empty(has[c]) for c in ("setup", "notes")) or hand_over._real_stop(has) or has["context_at_entry"] != "{}"
            or row["breakeven_stop"] is not None or bool(row["raise_to_breakeven"]))


def _named(conn: sqlite3.Connection, user_id: str) -> set[str]:
    """The positions that a note names, or for which rules were ticked before the entry."""
    ticked = pre_entry_ref("")
    return {r[0] for r in conn.execute("SELECT trade_ref FROM j2_note_embeds WHERE user_id = ? AND trade_ref_type = 'position'", (user_id,))} | {
        r[0][len(ticked):] for r in conn.execute("SELECT trade_ref FROM j2_trade_adherence WHERE user_id = ? AND trade_ref LIKE ?", (user_id, ticked + "%"))}


def _rows(conn: sqlite3.Connection, user_id: str, j2_account_id: str, only: str, *args) -> list[dict]:
    return [dict(r) for r in conn.execute(
        "SELECT * FROM j2_positions WHERE user_id = ? AND account_id = ? AND source = 'broker' AND external_id IS NOT NULL "
        f"AND {only} ORDER BY created_at, rowid", (user_id, j2_account_id, *args))]


def put_right(conn: sqlite3.Connection, user_id: str, broker_account: dict) -> None:
    """Which stock an open row stands for, long or short, and in whose account: the broker says so, and the row's name keeps it. Until 2026-12-30
    the edit window could change the side, and trades moved to another account took the row along, still as the broker's. Then the holding was
    not found under its name, the name was taken all the same, and no list of holdings got into that account any more.
    A row that only a fill told of, over a link that is gone, is the present link's: until then nobody asked about it again, and it stayed open."""
    links = {r["id"]: r["j2_account_id"] for r in conn.execute("SELECT id, j2_account_id FROM j2_broker_accounts WHERE user_id = ?", (user_id,))}
    links[broker_account["id"]] = broker_account["j2AccountId"]
    for r in conn.execute("SELECT id, symbol, side, account_id, external_id FROM j2_positions WHERE user_id = ? AND source = 'broker' "
                          "AND closed_at IS NULL AND external_id IS NOT NULL", (user_id,)).fetchall():
        link, _, what = r["external_id"].partition(":")[2].partition(":")
        symbol, _, side = what.rpartition(":")
        if link not in links and r["external_id"].startswith("bkprov:") and r["account_id"] == broker_account["j2AccountId"]:
            link = broker_account["id"]
            conn.execute("UPDATE OR IGNORE j2_positions SET external_id = ? WHERE id = ?", (name(link, symbol, side, listed=False), r["id"]))
        if symbol and link in links and (r["symbol"], r["side"], r["account_id"]) != (symbol, side, links[link]):
            conn.execute("UPDATE j2_positions SET symbol = ?, side = ?, account_id = ? WHERE id = ?", (symbol, side, links[link], r["id"]))


# ── one holding, one row ──────────────────────────────────────────────────────

def sold_out(row: dict, held: float | None, moves: list[tuple[str, float]] | tuple) -> str | None:
    """When was the last of what this open row stands for sold? What was bought after that is another holding. Between two looks for new fills,
    or on one day at a broker that is asked at night only, a stock is sold and bought again. (Until 2026-12-30 the setup, the note and the stop
    of the first one stayed on the second.) `held`: how many there are now, below 0: sold short; None: nobody can say. `moves`: what was bought
    and sold, [(when, how many)]. From today's number we count back: shares from before all records were sold too, and make no trade.
    None: it is still there, or nobody can say. Nobody can when the row was touched after the next purchase: what the member wrote on a row
    that did not know of the sale yet may be about either. And of what has the day alone nobody knows the order on that day. Then it goes on."""
    if held is None:
        return None
    way = 1 if row["side"] == "Long" else -1
    first = datetime.fromtimestamp(timeutil.instant(row["updated_at"]) - _WAITS_DAYS * 86400, timezone.utc).date().isoformat()      # no need to go further back
    left, out = held * way, None
    for when, units in sorted(((when, units * way) for when, units in moves if when[:10] >= first),
                              key=lambda m: (timeutil.place_in_day(m[0], -1 if m[1] > 0 else 1), m[1] < 0), reverse=True):
        if left <= 0.001 < left - units:
            out = when
        elif units > 0 and not before(row["updated_at"], when):
            break
        left -= units
    return out


def row_of(conn: sqlite3.Connection, user_id: str, broker_account: dict, symbol: str, side: str, *, called: str, bought: str | None,
           average: float | None, held: float | None = None, moves: list[tuple[str, float]] | tuple = ()) -> tuple[dict | None, bool]:
    """(the row this holding goes on under, `called` so from now on; or did the member close it by hand, and the broker's list does not know
    yet?). Neither: it is a new holding, and its name is free. `bought`: when the first of them was, as far as the books know, `average`:
    what they cost, as the broker says. One that was moved away counts as closed by hand. `held`, `moves`: see `sold_out`."""
    links = {r["id"] for r in conn.execute("SELECT id FROM j2_broker_accounts WHERE user_id = ?", (user_id,))} - {broker_account["id"]}

    def its_rows():
        return [r for r in _rows(conn, user_id, broker_account["j2AccountId"], "symbol = ? AND side = ?", symbol, side)
                if r["external_id"].split(":")[1] not in links]
    rows = its_rows()
    ended = {r["id"]: when for r in rows if r["closed_at"] is None and (when := sold_out(r, held, moves))}
    for r in rows:
        if r["id"] in ended:
            goes(conn, r, ended[r["id"]])
    rows = its_rows() if ended else rows
    there = sorted((r for r in rows if r["closed_at"] is None), key=lambda r: (not _has_words(r), r["external_id"] != called))
    for other in there[1:]:      # two rows for one holding: each link and each look made its own until 2026-12-30
        goes(conn, other)
    row, closed = (there or [None])[0], [r for r in reversed(rows) if r["closed_at"] is not None]
    if row is None:
        row = next((r for r in closed if r["external_id"].startswith(_GONE) and _goes_on(r, bought, average, held is not None)), None)
    if row is None and (moved_away(conn, user_id, broker_account["id"], symbol, side, bought) or any(
            _not_known_yet(conn, r, bought, average, held is not None) for r in closed if r["external_id"].startswith(_NAMES))):
        return None, True
    if row is None and held is not None:      # the member closed it, and it was never sold: the very same purchase is held to this day
        row = next((r for r in closed if r["external_id"].startswith(_NAMES)
                    and (bought == r["entry_date"] or hand_over._same_moment(bought, r["entry_date"]))), None)
    free_name(conn, user_id, called, but=row and row["id"])
    if row is not None and (row["external_id"] != called or row["closed_at"] is not None):
        conn.execute("UPDATE j2_positions SET external_id = ?, closed_at = NULL WHERE id = ?", (called, row["id"]))
    return row, False


def moved_away(conn: sqlite3.Connection, user_id: str, broker_account_id: str, symbol: str, side: str, bought: str | None) -> bool:
    """Has the member moved this holding to another account (accounts.move_all_to), where it is still open? Not what was `bought` since then, as
    the books say: that is another one."""
    moved = conn.execute(
        "SELECT MAX(updated_at) FROM j2_positions WHERE user_id = ? AND source = 'moved' AND closed_at IS NULL AND external_id IN (?, ?)",
        (user_id, *(name(broker_account_id, symbol, side, listed) for listed in (True, False)))).fetchone()[0]
    return moved is not None and not (bought and before(moved, bought))


def free_name(conn: sqlite3.Connection, user_id: str, called: str, but: str | None = None) -> None:
    """A position that was closed by hand, or moved to another account, keeps no other from its name."""
    conn.execute("UPDATE j2_positions SET external_id = NULL WHERE user_id = ? AND external_id = ? AND (closed_at IS NOT NULL OR source = 'moved') "
                 "AND id IS NOT ?", (user_id, called, but))


def _goes_on(row: dict, bought: str | None, average: float | None, sure: bool) -> bool:
    """The broker named it no more, and names it again within weeks: is it the same holding? It was bought before it was gone. The average price
    says so where the books do not know the purchase, or are not `sure`, as they have another number than the list: shares that were moved to
    another broker, or sold without a record, stay in them for good."""
    if timeutil.instant(row["closed_at"]) <= (datetime.now(timezone.utc) - timedelta(days=_WAITS_DAYS)).timestamp():
        return False
    if bought and sure:
        return bought == row["entry_date"] or before(bought, row["closed_at"])
    return average is not None and fill_match.same_price(average, row["entry_price"])


def _not_known_yet(conn: sqlite3.Connection, row: dict, bought: str | None, average: float | None, sure: bool) -> bool:
    """The member closed it by hand some days ago at most, and what the broker still lists is just that: the same purchase, or the same price. (Not
    both: the broker's average may have the fee in it, or be the one of all that was ever bought, where ours is of what is left.)"""
    sold = conn.execute("SELECT MAX(exit_date) FROM j2_trades WHERE user_id = ? AND position_id = ?", (row["user_id"], row["id"])).fetchone()[0] or row["closed_at"]
    day = fill_match.ordinal(timeutil.compute_trading_day_et(sold))
    today = fill_match.ordinal(timeutil.compute_trading_day_et(datetime.now(timezone.utc).isoformat()))
    if day is None or today - day > hand_over.LIST_LAGS_DAYS or (bought and bought != row["entry_date"] and not before(bought, sold)):
        return False
    return (sure and bought == row["entry_date"]) or average is None or fill_match.same_price(average, row["entry_price"])


def split(conn: sqlite3.Connection, row: dict, shares: float, entry: float) -> None:
    """Is this row's number another one now, and worth the same at the new entry price? Then the stock was split, or paid a dividend in shares, and the
    member's stops follow: they are prices, too. (Until 2026-12-30 a stop of 190 stayed beside a price of 100, and the trade got a wrong R from it.)
    Some shares more or less change what it is worth as much as their number. The member may have put the new stop in already: so after a split,
    other than after a small dividend, a stop only follows when it is on the wrong side of the price by now, or comes nearer to it."""
    was, ratio = row["original_shares"] * row["entry_price"], row["original_shares"] / shares if shares else 0.0
    if not was or abs(ratio - 1) < 1e-6 or abs(shares * entry / was - 1) > min(0.005, abs(ratio - 1) / 10):
        return

    def away(stop):
        return max(stop / entry, entry / stop)
    for which in ("stop_price", "breakeven_stop"):
        stop = row[which]
        if not stop or (which == "stop_price" and is_placeholder_stop(stop, row["entry_price"])):      # that one goes with the entry price
            continue
        beyond = which == "stop_price" and (stop > entry) == (row["side"] == "Long")
        if 0.9 <= ratio <= 1.11 or beyond or away(stop * ratio) < away(stop):
            conn.execute(f"UPDATE j2_positions SET {which} = ? WHERE id = ?", (round(stop * ratio, 4), row["id"]))


def closed_today(conn: sqlite3.Connection, user_id: str, broker_account_id: str, symbol: str, side: str, bought: str, units: float) -> bool:
    """Has the member closed just these by hand today, the same first purchase and as many? Then the broker's orders do not name the sale yet, and
    the look does not make the position again, as the night does not (`_not_known_yet`)."""
    today = timeutil.compute_trading_day_et(datetime.now(timezone.utc).isoformat())
    return any(timeutil.compute_trading_day_et(closed) == today and abs((by_hand or 0.0) - units) <= 0.001 for closed, by_hand in conn.execute(
        "SELECT p.closed_at, (SELECT SUM(t.shares) FROM j2_trades t WHERE t.user_id = p.user_id AND t.position_id = p.id AND t.source IS NULL) "
        "FROM j2_positions p WHERE p.user_id = ? AND p.source = 'broker' AND p.closed_at IS NOT NULL AND p.entry_date = ? AND p.external_id IN (?, ?)",
        (user_id, bought, *(name(broker_account_id, symbol, side, listed) for listed in (True, False)))))


def goes(conn: sqlite3.Connection, row: dict, sold: str | None = None) -> None:
    """The broker holds nothing of it any more. With something of the member's on it the row is closed, as one closed by hand is. `sold`: when
    the last of it was (`sold_out`), if that is known."""
    if not (_has_words(row) or row["id"] in _named(conn, row["user_id"])):
        conn.execute("DELETE FROM j2_positions WHERE id = ?", (row["id"],))
        return
    now = datetime.now(timezone.utc).isoformat()
    if not sold:
        last = conn.execute("SELECT MAX(exit_date) FROM j2_trades WHERE user_id = ? AND position_id = ?", (row["user_id"], row["id"])).fetchone()[0]
        sold = last if last and not before(last, row["updated_at"]) else None      # before that a part of it was sold, weeks ago perhaps
    conn.execute("UPDATE j2_positions SET closed_at = ?, external_id = ?, updated_at = ? WHERE id = ?",
                 (sold if sold and before(sold, now) else now, _GONE + row["id"], now, row["id"]))
    gave = sum(t["shares"] for t in conn.execute("SELECT shares, created_at FROM j2_trades WHERE user_id = ? AND position_id = ?", (row["user_id"], row["id"]))
               if timeutil.instant(t["created_at"]) >= timeutil.instant(row["updated_at"]))
    _has_left(conn, {**row, "closed_at": None}, gave, None)


def _has_left(conn: sqlite3.Connection, row: dict, gave: float, last: str | None) -> None:
    """So many of a position that is gone have a trade by now (`hand_on`). Its number is how many are left to find one for: with none it ended
    with the `last` of them, and a day trade in that stock, the same day, is none of it."""
    left = max(0.0, round(float(row["shares"] or 0) - gave, 4))
    over = last if last and left <= 1e-6 and row["closed_at"] and before(last, row["closed_at"]) else None
    conn.execute("UPDATE j2_positions SET shares = ?, closed_at = COALESCE(?, closed_at) WHERE id = ?", (left, over, row["id"]))


def let_names_go(conn: sqlite3.Connection, user_id: str, broker_account: dict, held: set[tuple[str, str]]) -> None:
    """What the member closed by hand, and the broker's list does not name either: the next purchase of that stock is another holding."""
    for r in _rows(conn, user_id, broker_account["j2AccountId"], "closed_at IS NOT NULL AND external_id NOT LIKE 'bkgone:%'"):
        if (r["symbol"], r["side"]) not in held:
            conn.execute("UPDATE j2_positions SET external_id = NULL WHERE id = ?", (r["id"],))


# ── what was sold out of it ───────────────────────────────────────────────────

def _sold_out_of(row: dict, trades: list[dict], over: str | None, sure: bool) -> list[dict]:
    """Which of these trades (of its account, stock and side) were sold out of this position: first seen after the row was there, ended after
    the position had begun, and bought before it was gone: `over`, None: it is still there. Is that not `sure`, then it is gone, too, when as
    many were sold as it had. On a day of which the broker gives no time, what was bought and sold is its own as long as it had some left."""
    began = row["created_at"] if row["entry_estimated"] else row["entry_date"]
    out, left = [], float(row["shares"] or 0)
    for t in sorted(trades, key=lambda t: (timeutil.instant(t["exit_date"]), timeutil.instant(t["entry_date"]))):
        if timeutil.instant(t["created_at"]) < timeutil.instant(row["created_at"]) or before(t["exit_date"], began) or (
                over and not before(t["entry_date"], over) and not (t["exit_date"] == over and left > 1e-6)):
            continue
        out.append(t)
        left -= float(t["shares"])
        if not sure and left <= 1e-6 and (over is None or before(t["exit_date"], over)):
            over = t["exit_date"]
    return out


def hand_on(conn: sqlite3.Connection, user_id: str, j2_account_id: str, count: Callable[[dict], float | None],
            moves: dict[str, list[tuple[str, float]]]) -> int:
    """What the member wrote on a position goes to every trade that was sold out of it, where the trade has nothing of the kind yet. The trade
    has the position's id from then on, and is not asked about again: what the member takes off it stays off. `count`: how many of a row's stock
    there are now, `moves`: {stock: what was bought and sold} (see `sold_out`). Returns how many got something."""
    since = (datetime.now(timezone.utc) - timedelta(days=_WAITS_DAYS)).isoformat()
    many, named = 0, _named(conn, user_id)
    for row in _rows(conn, user_id, j2_account_id, "(closed_at IS NULL OR (closed_at > ? AND external_id LIKE 'bkgone:%'))", since):
        words = _words(row)
        if not (_has_words(row) or row["id"] in named):
            continue
        trades = [dict(t) for t in conn.execute(
            "SELECT * FROM j2_trades WHERE user_id = ? AND account_id = ? AND source = 'broker' AND symbol = ? AND side = ? AND position_id LIKE 'manual-%'",
            (user_id, j2_account_id, row["symbol"], row["side"]))]
        held = None if row["closed_at"] else count(row)
        its = _sold_out_of(row, trades, row["closed_at"] or sold_out(row, held, moves.get(row["symbol"], ())), held is not None)
        if row["closed_at"] and its:
            _has_left(conn, row, sum(float(t["shares"]) for t in its), its[-1]["exit_date"])
        for t in its:
            stop, r = (t["original_stop"], t["r_multiple"]) if hand_over._real_stop(t) else hand_over._stop_and_r(t, words)
            conn.execute(
                "UPDATE j2_trades SET position_id = ?, setup = ?, notes = ?, original_stop = ?, r_multiple = ?, context_at_entry = ? WHERE id = ?",
                (row["id"], *(words[c] if hand_over._empty(t[c]) else t[c] for c in ("setup", "notes")), stop, r,
                 words["context_at_entry"] if (t["context_at_entry"] or "{}") == "{}" else t["context_at_entry"], t["id"]))
            if stop != t["original_stop"]:
                trade_refs.forget_measured(user_id, f"ext:{t['external_id']}", conn)
            many += 1
    return many
