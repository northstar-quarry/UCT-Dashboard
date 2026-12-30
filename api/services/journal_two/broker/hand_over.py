"""A rebuilt trade takes the place of the one it replaces, with everything the member gave it.

A broker's trades are built from the whole ledger at every sync, and a trade's external id is worked out from its dates, prices and number.
So the final record of a fill, a corrected one, an order booked in pieces, a close by hand that the broker books on another day or a new
link to the broker makes another trade, and the one before it goes. The new one takes the old one's id (reviews, notes and links name it),
setup, notes, tags, real stop and hand exclusion, and what is kept beside the trade under its lasting name (trade_refs.rename). The
broker's own facts (prices, times, result) are the new row's; an option the member has ended stays ended until the broker says how.

Which trade takes whose place is fill_match.matches' answer to "how near are these two" (`_shares_apart`, `_options_apart`). A trade nobody
replaces is deleted: the fill was voided at the broker. Two exceptions: one from an earlier link to the broker stays until the new link's
records know about it (`_stays`), and one that carries something of the member's is set aside for a while, in case its successor comes
later (`_set_aside`).

⛔ Under activities_store.rebuild_lock, in one write transaction: read, matched and written as one.
"""

from __future__ import annotations

import json
import math
import sqlite3
from datetime import datetime, timedelta, timezone

from api.services.auth_db import get_connection
from api.services.journal_two import calculations, options as options_service, timeutil, trade_refs
from api.services.journal_two.broker import fill_match
from api.services.placeholder_stop import had_no_stop

#: what the MEMBER added to a trade (everything else on the row is the broker's fact)
_WORDS = ("setup", "notes", "mistake_tags", "emotion_tags", "linked_playbook_id")
#: the member ends an option trade on its last day, or "as expired"; the broker books it on the Saturday, the Monday, after a holiday
_ENDS_WITHIN_DAYS = 7
#: a trade set aside waits so long for its successor
_WAITS_DAYS = 35

_OPTIONS = ("SELECT s.*, l.side AS leg_side, l.contract_type AS leg_type, l.strike AS leg_strike, l.expiration AS leg_expiration, "
            "l.qty AS leg_qty, l.entry_price AS leg_entry, l.exit_price AS leg_exit "
            "FROM j2_option_strategies s JOIN j2_option_legs l ON l.strategy_id = s.id AND l.leg_index = 0 ")


# ── how near two trades are ───────────────────────────────────────────────────

def _day(stamp) -> int | None:
    return fill_match.ordinal(timeutil.compute_trading_day_et(stamp)) if stamp else None


def _ended(t: dict) -> int | None:
    if t.get("status") == "open":
        return None
    return fill_match.ordinal(t["trading_day_et"]) or _day(t.get("exit_date") or t.get("closed_at"))


def _days(a: int | None, b: int | None) -> int | None:
    return abs(a - b) if a is not None and b is not None else None


def _seconds(a, b) -> float:
    gap = timeutil.instant(a) - timeutil.instant(b)
    return abs(gap) if math.isfinite(gap) else 0.0      # a stamp that cannot be read says nothing about how near the two are


def _prices(o: dict, n: dict, *names: str) -> float:
    return round(sum(abs(float(o[p]) - float(n[p])) for p in names if o[p] is not None and n[p] is not None), 6)


def _same_prices(o: dict, n: dict, *names: str) -> bool:
    """The same fill, only dated otherwise."""
    return all(o[p] is not None and n[p] is not None and fill_match.same_price(o[p], n[p]) for p in names)


def _shares_apart(o: dict, n: dict, made) -> tuple | None:
    """Two share trades of one symbol and side: closed on one New York day. Closed up to two days apart (a record dated the day it
    settles) only when this sync made the new one and the prices are the same."""
    ends, new = _days(_ended(o), _ended(n)), n["external_id"] in made
    if ends is None or ends > fill_match.SETTLES_WITHIN_DAYS or (not new and (ends or "set_aside" in o)):
        return None
    if ends and not _same_prices(o, n, "entry_price", "exit_price"):
        return None
    return (ends, not new, _days(_day(o["entry_date"]), _day(n["entry_date"])) or 0, _prices(o, n, "entry_price", "exit_price"),
            _seconds(o["exit_date"], n["exit_date"]) + _seconds(o["entry_date"], n["entry_date"]))


def _turned(o: dict, news: list[dict]) -> dict:
    """A day trade that was read the wrong way round, as the rebuilt one reads it: the same sale that day, once as the opening and once as
    the closing. Until 2026-12-30 a sale with the day alone stood before the purchase of that morning (fifo), and a long was a short."""
    def sale(t):
        return t["entry_price" if t["side"] == "Short" else "exit_price"]
    if not any(n["symbol"] == o["symbol"] and n["side"] != o["side"] and _days(_ended(o), _ended(n)) == 0 and abs(sale(n) - sale(o)) < 1e-6
               for n in news):
        return o
    return {**o, "side": "Long" if o["side"] == "Short" else "Short", "entry_price": o["exit_price"], "exit_price": o["entry_price"],
            "entry_date": o["exit_date"], "exit_date": o["entry_date"], "original_stop": o["original_stop"] if _real_stop(o) else o["exit_price"]}


def _from_the_list(t: dict) -> bool:
    """First seen in the broker's list of holdings: when it was opened the list does not say, its row has the day it was first seen."""
    return str(t.get("external_id") or "").startswith("bkoptpos:")


def _options_apart(o: dict, n: dict) -> tuple | None:
    """Two option trades of one contract and side: that ended the same way on one New York day (0), that were opened on one New York day,
    whatever became of them since (0 for one that was still open, 1), or both dated up to two days otherwise at the same prices (2)."""
    held, holds = o["status"] == "open", n["status"] == "open"
    opened, ended = _days(_day(o["entry_date"]), _day(n["entry_date"])), _days(_ended(o), _ended(n))
    if _from_the_list(o):
        seen, bought = _day(o["entry_date"]), _day(n["entry_date"])
        if seen is None or bought is None or bought > seen:
            return None
        opened = 0
    near = _prices(o, n, "leg_entry", "leg_exit"), _seconds(o["closed_at"], n["closed_at"]) + _seconds(o["entry_date"], n["entry_date"])
    if o["status"] == n["status"] and ended == 0:
        return (0, opened or 0, *near)
    if opened == 0 and (held or holds or (ended is not None and ended <= _ENDS_WITHIN_DAYS)):
        return (0, not holds, *near) if held else (1, ended or 0, *near)
    if (opened is not None and opened <= fill_match.SETTLES_WITHIN_DAYS and _same_prices(o, n, "leg_entry")
            and (held or holds or (ended is not None and ended <= fill_match.SETTLES_WITHIN_DAYS and _same_prices(o, n, "leg_exit")))):
        return (2, opened, *near)
    return None


# ── what goes along ───────────────────────────────────────────────────────────

def _empty(v) -> bool:
    return (v or "") in ("", "[]")


def _written_on(t: dict) -> bool:
    return any(not _empty(t.get(c)) for c in _WORDS)


def _real_stop(t: dict) -> bool:
    """A broker's import stores the entry price as a placeholder stop."""
    return "original_stop" in t and not had_no_stop(t["original_stop"], t["entry_price"])


def _stop_and_r(n: dict, given: dict) -> tuple:
    """The stop of the trade that takes over, and its R: the member's own stop, as long as it is one for this entry."""
    stop = given["original_stop"]
    if _real_stop(given) and (stop < n["entry_price"] if n["side"] == "Long" else stop > n["entry_price"]):
        return stop, calculations.trade_r_multiple(n["side"], n["entry_price"], n["exit_price"], stop)
    return n["original_stop"], n["r_multiple"]


def _size(t: dict) -> float:
    return abs(float((t["shares"] if "shares" in t else t["leg_qty"]) or 0))


def _given(olds: list[dict], first: dict | None = None) -> dict:
    """What the member gave these trades, as one: the largest that has anything of theirs (or `first`), and what only another one has."""
    first = first or max(olds, key=lambda o: (_written_on(o), _size(o)))
    given = dict(first)
    for o in olds:
        if o is first:
            continue
        if not _empty(o["notes"]) and o["notes"] != given["notes"]:
            given["notes"] = o["notes"] if _empty(given["notes"]) else f"{given['notes']}\n\n{o['notes']}"
        for c in _WORDS:
            if c != "notes" and c in given and _empty(given[c]):
                given[c] = o.get(c)
        if "original_stop" in given and not _real_stop(given) and _real_stop(o):
            given["original_stop"], given["entry_price"] = o["original_stop"], o["entry_price"]
    return given


def _born(given: dict, heir: dict, linked_at: str) -> str:
    """When the trade was first there. One from an earlier link counts from now on as this link's (`_stays` asks)."""
    return given["created_at"] if (given["created_at"] or "") >= linked_at else heir["created_at"]


def _rename(conn, user_id: str, olds: list[dict], given: dict, heir: dict, own_ref: str) -> list[tuple[str, str]]:
    """What is kept beside the trades moves along, and a review of one whose id is not kept. `own_ref`: the name the heir files its own
    things under. Returns the names whose screenshots' files have to move once this is committed."""
    others = [o for o in olds if o["id"] != given["id"]]
    for o in others:      # a trade has one review: the kept one's stays
        conn.execute("UPDATE OR IGNORE j2_trade_reviews SET trade_id = ? WHERE user_id = ? AND trade_id = ?", (given["id"], user_id, o["id"]))
    names = [(f"ext:{o['external_id']}", f"ext:{heir['external_id']}") for o in olds if o["external_id"]]
    names += [(f"id:{o['id']}", own_ref) for o in olds if o in others or not o["external_id"]]      # one typed in is filed under its id
    return [(was, now) for was, now in names if trade_refs.rename(user_id, was, now, conn)]


def _shares_take(conn, user_id: str, olds: list[dict], news: list[dict], linked_at: str) -> list[tuple[str, str]]:
    given, heir = _given(olds), max(news, key=_size)
    out_by_hand = any(o["analytics_excluded"] and o["analytics_excluded_reason"] in (None, "manual") for o in olds)
    for n in news:
        conn.execute(
            "UPDATE j2_trades SET id = ?, created_at = ?, setup = ?, notes = ?, mistake_tags = ?, emotion_tags = ?, original_stop = ?, "
            "r_multiple = ?, analytics_excluded = ?, analytics_excluded_reason = ? WHERE id = ?",
            (given["id"] if n is heir else n["id"], _born(given, n, linked_at), given["setup"], given["notes"] if n is heir else n["notes"],
             given["mistake_tags"], given["emotion_tags"], *_stop_and_r(n, given),
             1 if out_by_hand else n["analytics_excluded"], "manual" if out_by_hand else n["analytics_excluded_reason"], n["id"]))
    return _rename(conn, user_id, olds, given, heir, f"ext:{heir['external_id']}")


def _ended_by_hand(conn, user_id: str, t: dict) -> bool:
    """Did the member end this option trade, and no record of the broker's? The list of holdings ends none; an R is worked out only when
    the member closes one (`options.write_end`); and the others are still named as an open one is."""
    if t["status"] == "open" or _from_the_list(t) or t["r_multiple"] is not None:
        return t["status"] != "open"
    from api.services.journal_two.broker import option_reconstruct      # it imports this module
    return option_reconstruct.named_as_open([r["id"] for r in conn.execute("SELECT id FROM j2_broker_accounts WHERE user_id = ?", (user_id,))], t)


def _end_too(conn, user_id: str, olds: list[dict], news: list[dict]) -> None:
    """The member has ended the trade, and the broker's records tell only of its opening so far: what takes its place has ended as well,
    as the member said it, until the record of the end comes.

    Until 2026-12-30 an option marked as expired in the evening was open again in the morning, and the broker's list of holdings then took
    it away for the days until its end was booked."""
    still = [n for n in news if n["status"] == "open"]
    if not still or not all(_ended_by_hand(conn, user_id, o) for o in olds):
        return
    size, last = sum(map(_size, olds)), max(olds, key=lambda o: timeutil.instant(o["closed_at"]))
    price = round(sum(_size(o) * (o["leg_exit"] or 0) for o in olds) / size, 6)
    for n in still:
        options_service.write_end(
            conn, n, conn.execute("SELECT * FROM j2_option_legs WHERE strategy_id = ?", (n["id"],)).fetchall(), [price], status=last["status"],
            closed_at=last["closed_at"], exit_fees=round(sum(o["exit_fees"] or 0 for o in olds) * _size(n) / size, 2))


def _options_take(conn, user_id: str, olds: list[dict], news: list[dict], linked_at: str) -> list[tuple[str, str]]:
    _end_too(conn, user_id, olds, news)
    # the part that is still open stays the trade it was; otherwise the largest
    given, heir = _given(olds), max(news, key=lambda n: (n["status"] == "open", _size(n)))
    for n in news:
        conn.execute("UPDATE j2_option_strategies SET id = ?, created_at = ?, setup = ?, notes = ?, linked_playbook_id = ? WHERE id = ?",
                     (given["id"] if n is heir else n["id"], _born(given, n, linked_at), given["setup"],
                      given["notes"] if n is heir else n["notes"], given["linked_playbook_id"], n["id"]))
    conn.execute("UPDATE j2_option_legs SET strategy_id = ? WHERE strategy_id = ?", (given["id"], heir["id"]))
    return _rename(conn, user_id, olds, given, heir, f"id:{given['id']}")


# ── a trade nobody replaces (yet) ─────────────────────────────────────────────

def _is_named(conn, user_id: str, t: dict) -> bool:
    """Does something of the member's name this trade: a review, a note, a screenshot, ticked rules?"""
    own, refs = (t["id"], f"opt:{t['id']}"), (f"id:{t['id']}", f"ext:{t['external_id']}")
    return any(conn.execute(f"SELECT 1 FROM {table} WHERE user_id = ? AND {column} IN ({','.join('?' * len(names))}) LIMIT 1",
                            (user_id, *names)).fetchone()
               for table, column, names in (("j2_trade_reviews", "trade_id", own), ("j2_note_embeds", "trade_ref", own + refs),
                                            ("j2_trade_attachments", "trade_ref", refs), ("j2_trade_adherence", "trade_ref", refs)))


def _set_aside(conn, user_id: str, t: dict) -> None:
    """The trade goes; what the member gave it waits for its successor: the broker's record may come after the day's fill was given up,
    or after the broker's list of holdings said that an option is gone."""
    if _written_on(t) or _real_stop(t) or _is_named(conn, user_id, t):
        conn.execute("INSERT OR REPLACE INTO j2_broker_trades_aside (id, user_id, account_id, row_json, aside_at) VALUES (?, ?, ?, ?, ?)",
                     (t["id"], user_id, t["account_id"], json.dumps(t), datetime.now(timezone.utc).isoformat()))


def _waiting(conn, user_id: str, j2_account_id: str, options: bool) -> list[dict]:
    rows = [json.loads(r["row_json"]) for r in conn.execute(
        "SELECT row_json FROM j2_broker_trades_aside WHERE user_id = ? AND account_id = ? ORDER BY aside_at, id", (user_id, j2_account_id))]
    return [{**r, "set_aside": True} for r in rows if ("leg_qty" in r) == options]


def linked_at(broker_account_id: str, conn: sqlite3.Connection | None = None) -> str:
    """When this link to the broker was made."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        r = conn.execute("SELECT created_at FROM j2_broker_accounts WHERE id = ?", (broker_account_id,)).fetchone()
        return (r["created_at"] if r else None) or ""
    finally:
        if owned:
            conn.close()


def keep_one(conn, user_id: str, typed: dict, kept: dict) -> tuple[str, list[tuple[str, str]]]:
    """The member says that the trade they typed in and the broker's are the same one: the broker's stays, which the next sync knows,
    with what they gave either of them (its own words first). It goes by the typed one's id where something names that. Commits nothing;
    returns its id, and the names whose screenshots' files have to move."""
    given = _given([kept, typed], first=kept)
    if _is_named(conn, user_id, typed):
        given["id"] = typed["id"]
    conn.execute("DELETE FROM j2_trades WHERE id = ?", (typed["id"],))
    conn.execute("UPDATE j2_trades SET id = ?, setup = ?, notes = ?, mistake_tags = ?, emotion_tags = ?, original_stop = ?, r_multiple = ? WHERE id = ?",
                 (given["id"], given["setup"], given["notes"], given["mistake_tags"], given["emotion_tags"], *_stop_and_r(kept, given), kept["id"]))
    return given["id"], _rename(conn, user_id, [typed, kept], given, kept, trade_refs.trade_ref_for_row({**kept, "id": given["id"]}))


# ── the two of them ───────────────────────────────────────────────────────────

def _settle(conn, user_id: str, stale: list[dict], waiting: list[dict], news: list[dict], known: list[dict], since: str, *,
            table: str, same, apart, take, at=lambda t: None, around=lambda t: (None,)) -> tuple[int, list[tuple[str, str]], list]:
    """(how many went, the names whose files have to move, what was matched). `known`: what the broker's records hold now."""
    found = fill_match.matches(sorted(stale + waiting, key=lambda t: not _written_on(t)), news, same=same, size=_size, apart=apart, at=at, around=around)
    replaced = {o["id"] for olds, _news in found for o in olds}
    contracts, endings = {same(k) for k in known}, {(same(k), _ended(k)) for k in known}

    def _stays(t: dict) -> bool:
        """The member kept this trade when an earlier link to the broker was cut. The new link's first answer may be empty or short, so
        only one it knows better takes the trade away: one of the same kind that ended that day (of an open option: any). One from the
        broker's list of holdings that the member ended goes only when its own records take its place."""
        return _from_the_list(t) or (t["created_at"] or "") < since and (same(t) not in contracts if t.get("status") == "open" else (same(t), _ended(t)) not in endings)

    gone = [t for t in stale if t["id"] in replaced or not _stays(t)]
    for t in gone:
        if t["id"] not in replaced:
            _set_aside(conn, user_id, t)
    conn.executemany(f"DELETE FROM {table} WHERE id = ?", [(t["id"],) for t in gone])
    files = [f for olds, heirs in found for f in take(conn, user_id, olds, heirs, since)]
    conn.executemany("DELETE FROM j2_broker_trades_aside WHERE id = ?", [(i,) for i in replaced])
    conn.execute("DELETE FROM j2_broker_trades_aside WHERE user_id = ? AND aside_at < ?",
                 (user_id, (datetime.now(timezone.utc) - timedelta(days=_WAITS_DAYS)).isoformat()))
    return len(gone), files, found


def move_files(user_id: str, names: list[tuple[str, str]]) -> None:
    """The screenshots' files follow their trade's new name. After the commit: the rows are what counts, a file that stays can be found."""
    if names:
        from api.services.journal_two import trade_attachments      # it loads the calendar: only when there is something to move
        for was, now in names:
            trade_attachments.relocate_ref_dir(user_id, was, now)


def _in_one(conn, user_id: str, work) -> int:
    """`work(conn)` in one write transaction (what the member saves meanwhile waits, and is not lost), then the screenshots' files."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            conn.execute("PRAGMA defer_foreign_keys = ON")      # a leg names its trade: both have the old id again before the commit
            gone, files = work(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    finally:
        if owned:
            conn.close()
    move_files(user_id, files)
    return gone


def _nothing_to_do(user_id: str, j2_account_id: str, table: str, desired, made, since: str, conn) -> bool:
    """Read first, without the write lock: at most syncs no trade has to go. One that stays from an earlier link was settled when it
    stayed, and is looked at again only when there is something new."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        if made and any(conn.execute(f"SELECT 1 FROM {other} LIMIT 1", (user_id, j2_account_id)).fetchone() for other in (
                "j2_broker_trades_aside WHERE user_id = ? AND account_id = ?",
                f"{table} WHERE user_id = ? AND account_id = ? AND external_id LIKE 'bkoptpos:%'")):
            return False
        return not any(made or (r["created_at"] or "") >= since for r in conn.execute(
            f"SELECT external_id, created_at FROM {table} WHERE user_id = ? AND account_id = ? AND source = 'broker' AND external_id IS NOT NULL "
            "AND external_id NOT LIKE 'bkoptpos:%'", (user_id, j2_account_id)) if r["external_id"] not in desired)
    finally:
        if owned:
            conn.close()


def shares(user_id: str, j2_account_id: str, desired: set, made: set, since: str = "", conn: sqlite3.Connection | None = None) -> int:
    """The account's share trades that the rebuilt history does not hold go; the ones that replace them take over. `desired`: the external
    ids the history holds now, `made`: the ones this rebuild added, `since`: when this link to the broker was made. Returns how many went."""
    if _nothing_to_do(user_id, j2_account_id, "j2_trades", desired, made, since, conn):
        return 0
    mine = "user_id = ? AND account_id = ? AND source = 'broker' AND external_id IS NOT NULL"

    def work(conn):
        slim = [dict(r) for r in conn.execute(
            f"SELECT id, external_id, symbol, side, exit_date, trading_day_et FROM j2_trades WHERE {mine}", (user_id, j2_account_id))]
        waiting = _waiting(conn, user_id, j2_account_id, options=False)
        stale_ids = [r["id"] for r in slim if r["external_id"] not in desired]
        ends = [d for d in map(_ended, waiting + [r for r in slim if r["external_id"] not in desired]) if d is not None]
        reach = fill_match.SETTLES_WITHIN_DAYS
        near_ids = [r["id"] for r in slim if r["external_id"] in desired and ends and min(ends) - reach <= (_ended(r) or 0) <= max(ends) + reach]

        def full(ids):
            return [dict(r) for i in range(0, len(ids), 400) for r in conn.execute(
                f"SELECT * FROM j2_trades WHERE id IN ({','.join('?' * len(ids[i:i + 400]))}) ORDER BY exit_date, entry_date, id", ids[i:i + 400])]

        news = [t for t in full(near_ids) if not _written_on(t)]
        fresh = [t for t in news if t["external_id"] in made]
        gone, files, _found = _settle(
            conn, user_id, [_turned(t, fresh) for t in full(stale_ids)], waiting, news,
            [r for r in slim if r["external_id"] in desired], since, table="j2_trades",
            same=lambda t: (t["symbol"], t["side"]), apart=lambda o, n: _shares_apart(o, n, made), take=_shares_take,
            at=_ended, around=lambda t: [(_ended(t) or 0) + k for k in range(-reach, reach + 1)])
        return gone, files

    return _in_one(conn, user_id, work)


def _contract(t: dict) -> tuple:
    return t["underlying"], t["strategy_type"], t["leg_side"], t["leg_type"], t["leg_strike"], t["leg_expiration"]


def options(user_id: str, j2_account_id: str, desired: set, made: set, since: str = "", conn: sqlite3.Connection | None = None) -> int:
    """`shares` for option trades. Only a trade THIS rebuild made can take another's place: one of the same contract that was there before
    is another trade. Open ones read from the broker's list of holdings ('bkoptpos:') are option_reconstruct's; of one that the member has
    ended since, the record may still come."""
    if _nothing_to_do(user_id, j2_account_id, "j2_option_strategies", desired, made, since, conn):
        return 0

    def work(conn):
        rows = [dict(r) for r in conn.execute(
            _OPTIONS + "WHERE s.user_id = ? AND s.account_id = ? AND s.source = 'broker' AND s.external_id IS NOT NULL "
            "AND NOT (s.external_id LIKE 'bkoptpos:%' AND s.status = 'open') ORDER BY s.entry_date, s.id", (user_id, j2_account_id))]
        stale, waiting = [r for r in rows if r["external_id"] not in desired], _waiting(conn, user_id, j2_account_id, options=True)
        news = [r for r in rows if r["external_id"] in made and r["external_id"] in desired]
        gone, files, found = _settle(conn, user_id, stale, waiting, news, [r for r in rows if r["external_id"] in desired], since,
                                     table="j2_option_strategies", same=_contract, apart=_options_apart, take=_options_take)
        # a part of a position whose size had been set to what the broker still held: the numbers do not add up, the opening is the same
        matched = {n["id"] for _olds, heirs in found for n in heirs}
        for n in news:
            o = next((o for olds, _heirs in found for o in olds if n["id"] not in matched and not _empty(o["setup"]) and _contract(o) == _contract(n)
                      and _days(_day(o["entry_date"]), _day(n["entry_date"])) == 0 and _same_prices(o, n, "leg_entry")), None)
            if o:
                conn.execute("UPDATE j2_option_strategies SET setup = ?, linked_playbook_id = ? WHERE id = ?", (o["setup"], o["linked_playbook_id"], n["id"]))
        return gone, files

    return _in_one(conn, user_id, work)


def _option_rows(conn, ids: list[str]) -> list[dict]:
    return [dict(r) for i in ids for r in conn.execute(_OPTIONS + "WHERE s.id = ?", (i,))]


def let_go(conn, user_id: str, strategy_id: str) -> None:
    """An open option trade goes because the broker no longer holds the contract: the closing record will make the closed trade."""
    for t in _option_rows(conn, [strategy_id]):
        _set_aside(conn, user_id, t)
    conn.execute("DELETE FROM j2_option_legs WHERE strategy_id = ?", (strategy_id,))
    conn.execute("DELETE FROM j2_option_strategies WHERE id = ?", (strategy_id,))


def from_holdings(conn, user_id: str, carried_id: str, lot_ids: list[str]) -> None:
    """An option first seen in the broker's list of holdings now has its own opening records: the trades built from them take its place."""
    carried, lots = _option_rows(conn, [carried_id]), [t for t in _option_rows(conn, lot_ids) if not _written_on(t)]
    conn.execute("DELETE FROM j2_option_legs WHERE strategy_id = ?", (carried_id,))
    conn.execute("DELETE FROM j2_option_strategies WHERE id = ?", (carried_id,))
    if carried and lots and (_written_on(carried[0]) or _is_named(conn, user_id, carried[0])):
        conn.execute("PRAGMA defer_foreign_keys = ON")
        _options_take(conn, user_id, carried, lots, "")
