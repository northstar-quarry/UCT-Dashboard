"""A rebuilt trade takes the place of the one it replaces, with everything the member gave it.

A broker's trades are built from the whole ledger at every sync, and a trade's external id is worked out from its dates, prices and number.
So the final record of a fill, a corrected one, an order booked in pieces, a close by hand that the broker books on another day or a new
link to the broker makes another trade, and the one before it goes. The new one takes the old one's id (reviews, notes and links name it),
setup, notes, tags, real stop and hand exclusion, and what is kept beside the trade under its lasting name (trade_refs.rename). The
broker's own facts (prices, times, result) are the new row's; an option the member has ended stays ended until the broker says how.

Which trade takes whose place is fill_match.matches' answer to "how near are these two" (`_shares_apart`, `_options_apart` and the rules
after them). A trade nobody replaces is deleted: the fill was voided at the broker. Two exceptions: one from an earlier link to the broker
stays until the new link's records know about it (`_stays`), and one that carries something of the member's is set aside for a while, in
case its successor comes later (`_set_aside`).

⛔ Under activities_store.rebuild_lock, and what can replace each other in one write transaction: the new trades stored, read, matched and
written as one. Until 2026-12-30 they were stored first, by themselves: when the database was busy then, the sync ran again, took them for
known ones and gave them nothing. What cannot (`_apart`) goes in portions, so that a member with thousands of trades who links the broker
again keeps nobody from saving.
"""

from __future__ import annotations

import contextlib
import json
import math
import sqlite3
import uuid
from collections.abc import Callable, Iterator
from datetime import datetime, timedelta, timezone
from functools import lru_cache

from api.services.auth_db import get_connection
from api.services.journal_two import calculations, options as options_service, timeutil, trade_refs
from api.services.journal_two.broker import activities_store, cash_settled, fill_match
from api.services.journal_two.broker.snaptrade_adapter import ends_in_cash
from api.services.placeholder_stop import had_no_stop

#: what the MEMBER added to a trade (everything else on the row is the broker's fact)
_WORDS = ("setup", "notes", "mistake_tags", "emotion_tags", "linked_playbook_id")
#: the member ends an option trade on its last day, or "as expired"; the broker books it on the Saturday, the Monday, after a holiday
_ENDS_WITHIN_DAYS = 7
#: the broker's list of holdings goes on naming a contract for some days after it has ended here: over a weekend, or until the sale has settled
LIST_LAGS_DAYS = 4
#: an average price that has the broker's fees in it, or that is rounded to the cent of a share, may be so far off
AVERAGE_GIVE = 0.015
#: a trade set aside waits so long for its successor
_WAITS_DAYS = 35

#: an option trade with its leg. `leg_record_qty`: the number in the broker's records, while its list of holdings has cut the trade to fewer
OPTIONS = ("SELECT s.rowid AS row_no, s.*, l.side AS leg_side, l.contract_type AS leg_type, l.strike AS leg_strike, l.expiration AS leg_expiration, "
           "l.qty AS leg_qty, l.record_qty AS leg_record_qty, l.entry_price AS leg_entry, l.exit_price AS leg_exit "
           "FROM j2_option_strategies s JOIN j2_option_legs l ON l.strategy_id = s.id AND l.leg_index = 0 ")


# ── how near two trades are ───────────────────────────────────────────────────

#: worked out once for each stamp: a day of fifty trades is compared with the five days around it
_instant = lru_cache(maxsize=20_000)(timeutil.instant)


@lru_cache(maxsize=20_000)
def _day(stamp) -> int | None:
    return fill_match.ordinal(timeutil.compute_trading_day_et(stamp)) if stamp else None


def _ended(t: dict) -> int | None:
    if t.get("status") == "open":
        return None
    return fill_match.ordinal(t["trading_day_et"]) or _day(t.get("exit_date") or t.get("closed_at"))


def _days(a: int | None, b: int | None) -> int | None:
    return abs(a - b) if a is not None and b is not None else None


def _seconds(a, b) -> float:
    gap = _instant(a) - _instant(b)
    return abs(gap) if math.isfinite(gap) else 0.0      # a stamp that cannot be read says nothing about how near the two are


def _same_moment(a, b) -> bool:
    """Two stamps with a clock, of one fill: the broker's record of it names the seconds otherwise, not the minute."""
    return (timeutil.compute_hour_et(a) is not None and timeutil.compute_hour_et(b) is not None
            and abs(_instant(a) - _instant(b)) <= fill_match.SAME_MOMENT_SECONDS)


def _prices(o: dict, n: dict, *names: str) -> float:
    return round(sum(abs(float(o[p]) - float(n[p])) for p in names if o[p] is not None and n[p] is not None), 6)


def _same_prices(o: dict, n: dict, *names: str, same=fill_match.same_price) -> bool:
    """The same fill, only dated otherwise."""
    return all(o[p] is not None and n[p] is not None and same(o[p], n[p]) for p in names)


def _shares_apart(o: dict, n: dict) -> tuple | None:
    """Two share trades of one symbol and side, closed on one New York day or up to two days apart (a record may name the day it settled).
    A share trade is known by its sale, so the nearest were sold at the same moment and price, and bought at one price too (-2) or not
    (-1): a sale that nobody had seen puts the ones after it on other purchases. Where the clock says nothing: the very same prices (0),
    then the same sale (1), then any other of that day (2), and about the same prices on another day (3)."""
    ends = _days(_ended(o), _ended(n))
    if ends is None or ends > fill_match.SETTLES_WITHIN_DAYS or (ends and not _same_prices(o, n, "entry_price", "exit_price")):
        return None
    bought, sold = (_same_prices(o, n, p, same=fill_match.same_cent) for p in ("entry_price", "exit_price"))
    if sold and _same_moment(o["exit_date"], n["exit_date"]):
        how = -2 if bought else -1
    else:
        how = 0 if sold and bought else 3 if ends else 1 if sold else 2
    return ((how, ends, _days(_day(o["entry_date"]), _day(n["entry_date"])) or 0), ends, _prices(o, n, "entry_price", "exit_price"),
            _seconds(o["exit_date"], n["exit_date"]) + _seconds(o["entry_date"], n["entry_date"]))


def _shares_about(o: dict, n: dict) -> tuple | None:
    """`_shares_apart`, but only of a sale at that moment or at about that price. As many shares sold that day at another price are asked about
    after the same sale of more or fewer: in the first answer of a new link the older purchases may be missing, and 2 sold are 1."""
    return _shares_apart(o, n) if _same_moment(o["exit_date"], n["exit_date"]) or _same_prices(o, n, "exit_price") else None


def _shares_corrected(o: dict, n: dict) -> tuple | None:
    """The same trade, with another number in the broker's record."""
    return _shares_apart(o, n) if _same_prices(o, n, "entry_price", "exit_price") else None


def _shares_one_sale(o: dict, n: dict) -> tuple | None:
    """The very same sale, of more shares or fewer: a purchase before it was not known yet, and one that was changes what it cost."""
    if _days(_ended(o), _ended(n)) or not _same_prices(o, n, "exit_price", same=fill_match.same_cent):
        return None
    clocks = [timeutil.compute_hour_et(t["exit_date"]) is not None for t in (o, n)]
    return _shares_apart(o, n) if _same_moment(o["exit_date"], n["exit_date"]) or not all(clocks) else None


def _round_trip(o: dict, n: dict) -> tuple | None:
    """Bought in the very same order and sold in the very same one: that is the trade, whatever its number is now. A purchase that nobody had
    seen has its share of the sale first, and the sale ends fewer of the lot after it."""
    if "open" in (o["status"], n["status"]) or o["status"] != n["status"] or _from_the_list(o):
        return None
    gap, clocks = _options_apart(o, n), [timeutil.compute_hour_et(t["closed_at"]) is not None for t in (o, n)]
    return gap if gap and gap[0][0] in (-2, 0) and (_same_moment(o["closed_at"], n["closed_at"]) or not all(clocks)) else None


def _one_lot(o: dict, n: dict) -> tuple | None:
    """The same purchase (`_options_apart`), whatever became of it."""
    gap = _options_apart(o, n)
    return gap if gap and gap[0][0] < 2 else None


def _rest_of_it(o: dict, n: dict) -> tuple | None:
    """Bought in the very same order, and both are still held: that is the lot, whatever its number is now. Of a sale the purchase that nobody
    had seen has its share, and more of this one are left."""
    gap, clocks = _one_lot(o, n), [timeutil.compute_hour_et(t["entry_date"]) is not None for t in (o, n)]
    return gap if gap and o["status"] == n["status"] == "open" and (_same_moment(o["entry_date"], n["entry_date"]) or not all(clocks)) else None


def _one_again(_step, parts: list[dict], _whole: list[dict]) -> bool:
    """Parts of one purchase that are one trade by now: one was sold and one still held, until a sale that nobody had seen took its place in the
    order, and this one ended both. What was written on either is about this trade. (Until 2026-12-30 only the sold part's was kept.)"""
    return len(parts) > 1


def _twin(o: dict, n: dict) -> tuple | None:
    """The same trade once more, and both were there. Until 2026-12-30 the look read the fills of the day before again, after their records
    had come, and for some hours each trade stood there twice. Any other trade that was there before is another trade."""
    prices = [p for p in ("entry_price", "exit_price", "leg_entry", "leg_exit") if o.get(p) is not None or n.get(p) is not None]
    if "leg_exit" in prices and not (o["leg_exit"] and n["leg_exit"]) and ends_in_cash(o["underlying"]):
        prices.remove("leg_exit")      # an index option, and what it paid is known of one of the two only: no sync has reached the other since
    if ("set_aside" in o or _listed(o) or o.get("status") != n.get("status") or _days(_ended(o), _ended(n))
            or _days(_day(o["entry_date"]), _day(n["entry_date"])) or not _same_prices(o, n, *prices)):
        return None
    return 0, 0, _prices(o, n, *prices), _seconds(o["entry_date"], n["entry_date"])


def _stood_there_twice(o: dict, t: dict) -> bool:
    """One trade that was there from a look and from its record: until 2026-12-31 both stood here till the look was forgotten, the next morning
    or, where a record names the day it settles, for three days. An option trade is known by its purchase, a share trade by its sale: counted
    a second time, it took other shares and cost something else."""
    price, stamp = ("leg_entry", "entry_date") if "leg_entry" in o else ("exit_price", "exit_date")
    if _from_the_list(o) or _from_the_list(t) or not _same_prices(o, t, price, same=fill_match.same_cent):
        return False
    if _same_moment(o[stamp], t[stamp]):
        return True
    look, booked = (o, t) if timeutil.compute_hour_et(o[stamp]) is not None else (t, o)
    if timeutil.compute_hour_et(look[stamp]) is None or timeutil.compute_hour_et(booked[stamp]) is not None:
        return False
    return 0 <= (_day(booked[stamp]) or 0) - (_day(look[stamp]) or 0) <= fill_match.SETTLES_WITHIN_DAYS


def _there_twice(o: dict, n: dict) -> tuple | None:
    """`_stood_there_twice`, and one of the two stays. Of several it is the one that ended like it."""
    if "set_aside" in o or not _stood_there_twice(o, n):
        return None
    ended, prices = _days(_ended(o), _ended(n)) or 0, ("leg_entry", "leg_exit") if "leg_entry" in o else ("entry_price", "exit_price")
    return (o.get("status") != n.get("status"), ended), ended, _prices(o, n, *prices), _seconds(o["entry_date"], n["entry_date"])


def _left_of_two(o: dict, n: dict) -> tuple | None:
    """One like it in everything was there beside it, and nothing is written on that one: two parts of one sale, both out of one purchase, until
    an older purchase that was booked late got one of them. What was written stays with the one that is left."""
    gap = None if _written_on(n) else _twin(o, n)
    return gap if gap and gap[2] < 0.005 and all(_same_moment(o[c], n[c]) or not all(timeutil.compute_hour_et(t[c]) is not None for t in (o, n))
                                                 for c in ("entry_date", "closed_at")) else None


def _any_size(_t: dict) -> float:
    return 0.0


def _by(key, ts) -> dict:
    """The trades that are alike in `key`, in their order: a member with thousands of them is not compared one by one under the lock."""
    alike: dict = {}
    for t in ts:
        alike.setdefault(key(t), []).append(t)
    return alike


def _sale(t: dict) -> float:
    return t["entry_price" if t["side"] == "Short" else "exit_price"]


def _symbol_side_day(t: dict) -> tuple:
    return t["symbol"], t["side"], _ended(t)


def _turned(o: dict, news: dict) -> dict:
    """A day trade that was read the wrong way round, as the rebuilt one reads it: the same sale that day, once as the opening and once as
    the closing. Until 2026-12-30 a sale with the day alone stood before the purchase of that morning (fifo), and a long was a short.
    `news`: the rebuilt ones by `_symbol_side_day`. Asked only of what its own side has left over: of one sale that ends a long and begins
    a short both are there, and each has its own successor."""
    side, day = "Long" if o["side"] == "Short" else "Short", _ended(o)
    if day is None or _day(o["entry_date"]) != _day(o["exit_date"]) or not any(
            abs(_sale(n) - _sale(o)) < 1e-6 for n in news.get((o["symbol"], side, day), ())):
        return o
    return {**o, "side": side, "entry_price": o["exit_price"], "exit_price": o["entry_price"],
            "entry_date": o["exit_date"], "exit_date": o["entry_date"], "original_stop": o["original_stop"] if _real_stop(o) else o["exit_price"],
            "turned": True}


def _from_the_list(t: dict) -> bool:
    """First seen in the broker's list of holdings: when it was opened the list does not say, its row has the day it was first seen."""
    return str(t.get("external_id") or "").startswith("bkoptpos:")


def _listed(t: dict) -> bool:
    """One of those, and still open: it says only that so many are held. What the broker's records will tell of it is found by `_stood_for`."""
    return t.get("status") == "open" and _from_the_list(t)


def list_memory(row) -> dict:
    """What is known since of a row that only the broker's list knew. `went`: so many of it later lists named no more (None: it is from before
    2026-12-31, and nobody wrote that down), `grew`: so many more they named of it, until they are taken off again; `first`: how many the
    first list had of it, and at what price; `beside`: the purchases that were here before it was, `off`: those of them that a list had left
    out by then, and when; `ended`: by its records, not by the member."""
    return {"went": None if row["list_memory"] is None else 0.0, "grew": 0.0, "first": None, "beside": [], "off": {}, "ended": False,
            **json.loads(row["list_memory"] or "{}")}


def purchase(t, day: bool = True) -> str:
    """How `list_memory` knows a purchase again: by its day and its price. The next rebuild gives the trade another id and another age. Of one
    that only a list knew the day is not known (`day`)."""
    return f"{timeutil.compute_trading_day_et(t['entry_date']) if day else ''}|{round(float(t['leg_entry'] or 0.0), 2)}"


def stood_beside(row, t) -> bool:
    """Was this purchase here before the row from the list was? The list had named it beside the row, or had left it out: it is none of
    those that the row stands for."""
    beside = list_memory(row)["beside"]
    return bool(beside) and (purchase(t) in beside or purchase(t, day=False) in beside)


def was_off_the_list(row, t) -> bool:
    """Had a list left this purchase out before the row from the list came, and after it had ended? Then the lists knew of its end. (One that
    left it out while it was still held was behind, and says nothing.)"""
    off = list_memory(row)["off"]
    left_out = [off[p] for p in (purchase(t), purchase(t, day=False)) if p in off]
    return bool(left_out) and moment(t["closed_at"])[0] <= max(map(_instant, left_out))


def as_first_seen(o: dict) -> dict:
    """A row that later lists gave another number at another price, as the first one had it. (Until 2026-12-31 that was not kept: what was
    written on one at 2.00 found no trade, or a wrong one, when the list named five at 2.04 before its record came.)"""
    first = list_memory(o)["first"] if _from_the_list(o) and o.get("listed_more_at") else None
    return {**o, "leg_qty": first[0], "leg_entry": first[1]} if first else o


def _opened_apart(o: dict, n: dict) -> int | None:
    """So many days between the two purchases. One from the list was bought on the day it was first seen or before; a record with the day
    alone may name the day it settled."""
    seen, bought = _day(o["entry_date"]), _day(n["entry_date"])
    if not _from_the_list(o) or seen is None or bought is None:
        return _days(seen, bought)
    late = max(0, bought - seen)
    return late if late <= (fill_match.SETTLES_WITHIN_DAYS if timeutil.compute_hour_et(n["entry_date"]) is None else 0) else None


def _options_near(o: dict, n: dict) -> tuple[float, float]:
    return _prices(o, n, "leg_entry", "leg_exit"), _seconds(o["closed_at"], n["closed_at"]) + _seconds(o["entry_date"], n["entry_date"])


def _options_apart(o: dict, n: dict) -> tuple | None:
    """Two option trades of one contract and side. Of three kinds: that ended the same way on one New York day, or of which the old one
    was still open and both were opened on one day (0); opened on one day, whatever became of them since (1); both dated up to two days
    otherwise at about the same prices (2). An option trade is known by its purchase, so the nearest were bought at the same moment and
    price, and sold at one price too, as far as both went (-2), or not (-1): a sale that nobody had seen gives the contracts bought first to
    another sale, and all that follow. Where the clock says nothing: the very same prices (0), then the same purchase (1), then the same
    sale (2), any other (3), and the third kind (4)."""
    if _listed(o):
        return None
    held, holds = o["status"] == "open", n["status"] == "open"
    opened, ended, near = _opened_apart(o, n), _days(_ended(o), _ended(n)), _options_near(o, n)
    if _from_the_list(o) and (opened is None or _over_before(o, n) or not _stood_for_until_ended(o, n)):
        return None
    if o["status"] == n["status"] and ended == 0:
        kind, far = 0, opened or 0
    elif opened == 0 and (held or holds or (ended is not None and ended <= _ENDS_WITHIN_DAYS)):
        kind, far = (0, int(not holds)) if held else (1, ended or 0)
    elif (opened is not None and opened <= fill_match.SETTLES_WITHIN_DAYS and _same_prices(o, n, "leg_entry")
            and (held or holds or (ended is not None and ended <= fill_match.SETTLES_WITHIN_DAYS and _same_prices(o, n, "leg_exit")))):
        kind, far = 2, opened
    else:
        return None
    bought, sold = (_same_prices(o, n, p, same=fill_match.same_cent) for p in ("leg_entry", "leg_exit"))
    if bought and (sold or held or holds) and max(opened or 0, ended or 0) <= fill_match.SETTLES_WITHIN_DAYS:
        how = 0
    else:
        how = 4 if kind == 2 else 1 if bought else 2 if sold else 3
    if bought and not _from_the_list(o) and _same_moment(o["entry_date"], n["entry_date"]):
        how = -1 if how else -2
    return ((how, kind, far), kind, *near)


def moment(stamp) -> tuple[float, float]:
    """When an option was traded, at the earliest and at the latest: the day alone may be the day it settled, and no option trades after
    five in New York."""
    if timeutil.compute_hour_et(stamp) is not None:
        return _instant(stamp), _instant(stamp)
    start, _end = timeutil.day_span(stamp)
    return start - fill_match.SETTLES_WITHIN_DAYS * 86400, start + 17 * 3600


def another_purchase(o: dict, n: dict) -> bool:
    """As many as the row from the list has, and at another price: standing for this one alone, the row would have its price. A broker that
    gives no average says nothing of the price. `give`: so far off may it be, at one that has the fees in it, or rounds it."""
    price = o["leg_entry"] or 0.0
    if not price or abs(_size(o) - _size(n)) > 1e-9 or _same_prices(o, n, "leg_entry"):
        return False
    return abs(price - (n["leg_entry"] or 0.0)) > o.get("give", 0.0)


def _stood_for(o: dict, n: dict, seen: float | None = None) -> tuple | None:
    """A row from the broker's list and a trade that the records have told of since: is it the one the list had named? Then it was bought
    when the row was first seen, and had not ended. At the price of the row that is certain (0) or may be (1): the broker writes the day
    alone, or its list was some days behind. At another price (the list has the average of all that are held) certain (2), may be (3), but
    not of as many, unless what the records tell explains the whole list by now (`explained`). `seen`: when a list named so many of it,
    when that was later than the first time.

    Never one that was here before the row was: the list had named that one beside it.

    Until 2026-12-30 such a row was compared with open trades alone, and only by the list. Bought and sold in one night's records, the
    trade came without what the member had written; run out by then, the row stood open beside it, and its loss counted twice."""
    if not _listed(o) or (o.get("list_memory") and not o.get("sorted_out") and stood_beside(o, n)):
        return None
    (bought, by_then), first = moment(n["entry_date"]), seen is None
    if first:
        seen = first_seen(o)
    if bought > seen or not math.isfinite(by_then):
        return None
    certain = by_then <= seen
    if n["status"] not in ("open", "expired"):      # one that ran out was held to the end
        ended, over = moment(n["closed_at"])
        if over < seen - LIST_LAGS_DAYS * 86400:
            return None
        certain = certain and ended >= seen
    if first and not certain and not o.get("explained") and another_purchase(o, n):
        return None
    # of two at one price the one that is still held: a list went on naming the row
    price, seconds = _options_near(o, n)
    return (0 if certain else 1) + (0 if _same_prices(o, n, "leg_entry") else 2), 0, price, n["status"] != "open", seconds


def first_seen(row) -> float:
    """When a list named it for the first time, at the latest."""
    return _instant(row["entry_date"]) if timeutil.compute_hour_et(row["entry_date"]) is not None else timeutil.day_span(row["entry_date"])[1]


def _over_before(o: dict, n: dict) -> bool:
    """Had this trade surely ended before the row from the list was first seen? Then the row is another purchase, whose record is still to
    come. Not at the price the row had then: a list that was behind had named it. (At another price it is asked about again once nothing else
    has come for some days, `_overdue`, or when the row has another price since and nobody knows the first.) Until 2026-12-30 the plan for
    today's option went to yesterday's trade in it, when that was booked first."""
    was = as_first_seen(o)
    return (n["status"] not in ("open", "expired") and moment(n["closed_at"])[1] < first_seen(o)
            and not (_at_its_very_price(was, n) or _overdue(o) or (was is o and o.get("listed_more_at"))))


def _not_over_before(o: dict, n: dict) -> tuple | None:
    gap = _stood_for(o, n)
    return gap if gap and not _over_before(o, n) else None


def _stood_for_until_ended(o: dict, n: dict) -> tuple | None:
    """`_stood_for` of a row from the list that the member has ended since: no list says any more what it stood for. The records tell of its
    purchases, whenever they were made until a list last named more of it, or what was left at another price."""
    if o["status"] == "open":
        return None
    return _stood_for({**o, "status": "open"}, n, _instant(o["listed_more_at"]) if o.get("listed_more_at") else None)


def _at_its_average(_step, rows: list[dict], ts: list[dict]) -> bool:
    """All of them together cost on average what the row did."""
    row = rows[0]
    return fill_match.same_price(_average(ts), row["leg_entry"] or 0) or abs(_average(ts) - (row["leg_entry"] or 0)) <= row.get("give", 0.0)


def _as_the_list_said(_step, rows: list[dict], ts: list[dict]) -> bool:
    """What takes the place of a row from the list that has ended, sold on its day or bought on it, was surely bought by the time the row was first
    seen, or cost what the list had said. What was bought on the day after is another trade: a broker that writes the day alone may mean the day
    before, and three of that day, sold as the row was, had its words."""
    row = next((o for o in rows if _from_the_list(o) and o["leg_entry"]), None)
    return (row is None or all(moment(n["entry_date"])[1] <= first_seen(row) for n in ts) or fill_match.same_price(_average(ts), _average(rows))
            or abs(_average(ts) - _average(rows)) <= AVERAGE_GIVE)


def _surely_stood_for(o: dict, n: dict) -> tuple | None:
    """So near that no list has to confirm it: certain in time, or at the very same price. The day after, at a cent more, it is another
    purchase. (Of one that is set aside a list has said already that it is gone.)"""
    gap = _stood_for(o, n)
    return gap if gap and (gap[0] in (0, 2) or (gap[0] == 1 and _at_its_very_price(o, n)) or "set_aside" in o) else None


def _stood_for_fewer(o: dict, n: dict) -> tuple | None:
    """At the row's very price, and more of them: some were sold already, and the list knew it before the records did. Of a trade of fewer
    the row is not done with: the rest is still held."""
    gap = _stood_for(o, n)
    return gap if gap and gap[0] < 2 and ("set_aside" in o or (_size(n) >= _size(o) and _at_its_very_price(o, n))) else None


def _at_its_very_price(o: dict, n: dict) -> bool:
    return _same_prices(o, n, "leg_entry", same=fill_match.same_cent)


def _surely_by_then(o: dict, n: dict) -> tuple | None:
    """Surely bought by the day the row was first seen, whatever it cost and however many they are."""
    gap = _stood_for({**o, "explained": True}, n)
    return gap if gap and moment(n["entry_date"])[1] <= first_seen(o) and not _over_before(o, n) else None


def _first_size(t: dict) -> float:
    return _size(as_first_seen(t))


def _as_it_was_first(o: dict, n: dict) -> tuple | None:
    """Of a row that has another number and price by now: what it was when it was first seen, surely bought by then."""
    was = as_first_seen(o)
    return _surely_by_then(was, n) if was is not o else None


def _at_its_first_average(_step, rows: list[dict], ts: list[dict]) -> bool:
    return _at_its_average(_step, [*map(as_first_seen, rows)], ts)


def _bought_first(o: dict, n: dict) -> tuple | None:
    """Of a row that a later list gave another number at another price (`listed_more_at`): that is not what it was when it was first seen, so
    one from then comes before one at its very price that may be of the day after. (Until 2026-12-30, at brokers that write the day alone,
    what was written on two that were sold went to the one bought next.) One of fewer never takes a row's place."""
    return _surely_by_then(o, n) if o.get("listed_more_at") and _size(n) >= _size(o) - 1e-9 else None


def _bought_by_then(o: dict, n: dict) -> tuple | None:
    """Of a row that is set aside, and of a trade that nothing nearer has claimed: one that was surely bought by the day the row was first
    seen. A list that was behind had named some with it that were sold: then neither the number nor the price of the row was that of any
    purchase. (Until 2026-12-30 its words waited for one like it, and were lost.)"""
    return _surely_by_then(o, n) if "set_aside" in o else None


def _none_other_came(o: dict, n: dict) -> tuple | None:
    """`_bought_by_then`, of one that was there before, also before the row was. Told of as well, only later: the records had some days to tell
    of another."""
    return _bought_by_then({**o, "list_memory": None}, n) if _overdue(o) else None


def _overdue(t: dict) -> bool:
    """Has this row from the list been set aside for so long that no record will come for it any more?"""
    return "set_aside" in t and _listed(t) and _instant(t["set_aside"]) < datetime.now(timezone.utc).timestamp() - LIST_LAGS_DAYS * 86400


def _one_opening(o: dict, n: dict) -> tuple | None:
    """Two option trades opened on one day, whatever became of them. A position the member closed as one may have been sold on two days,
    or sold in part so far: only all of its parts together are the one that was there. Not one that had ended before the broker's list
    still named the contract: that was an earlier trade in it."""
    over = _ended(n)
    if _listed(o) or _opened_apart(o, n) != 0 or (_from_the_list(o) and (
            _over_before(o, n) or not _stood_for_until_ended(o, n) or (over is not None and over + LIST_LAGS_DAYS < _day(o["entry_date"])))):
        return None
    return 0, 0, n["status"] == "open", _days(_ended(o), over) or 0, *_options_near(o, n)


def _options_corrected(o: dict, n: dict) -> tuple | None:
    """The same opening, day and price, with another number: corrected by the broker, or cut here to what its list still named."""
    return _one_opening(o, n) if _same_prices(o, n, "leg_entry") else None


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


def _counts(t: dict) -> bool | None:
    """Did the member say whether this trade counts in the statistics (None: no)? What the import leaves out by itself has its own reason."""
    out, why = t.get("analytics_excluded"), t.get("analytics_excluded_reason")
    return not out if why == "manual" or (out and not why) else None


def _size(t: dict) -> float:
    """Its number, as the broker's records have it."""
    return abs(float((t["shares"] if "shares" in t else t.get("leg_record_qty") or t["leg_qty"]) or 0))


def _measured_alike(o: dict, n: dict) -> bool:
    """Do the best and the worst price, the exit efficiency and the R that were worked out for `o` hold for `n`? They come from its
    prices, its hours and its stop."""
    return (not o.get("turned") and all(o.get(c) == n.get(c) for c in ("entry_price", "exit_price", "original_stop", "leg_entry", "leg_exit"))
            and all(_instant(o.get(c)) == _instant(n.get(c)) for c in ("entry_date", "exit_date", "closed_at")))


def _both(first: str, other: str) -> str:
    """Two notes as one; what stands in both is said once. What was written when a position was opened goes along to every trade it makes
    (trade_refs.with_closing_words), so the parts of one have it in common, each with its own closing words behind it."""
    def holds(note: str, part: str) -> bool:
        return f"\n\n{part}\n\n" in f"\n\n{note}\n\n"
    if holds(first, other):
        return first
    if holds(other, first):
        return other
    opening = other.split(trade_refs.CLOSING_WORDS)[0]
    if first.split(trade_refs.CLOSING_WORDS)[0] != opening:
        return f"{first}\n\n{other}"
    rest = other[len(opening):]
    return first if f"{rest}\n\n" in f"{first}\n\n" else first + rest


def _given(olds: list[dict], first: dict | None = None) -> dict:
    """What the member gave these trades, as one: the largest that has anything of theirs (or `first`), and what only another one has."""
    first = first or max(olds, key=lambda o: (_written_on(o), _size(o)))
    given = dict(first)
    for o in olds:
        if o is first:
            continue
        if not _empty(o["notes"]) and o["notes"] != given["notes"]:
            given["notes"] = o["notes"] if _empty(given["notes"]) else _both(given["notes"], o["notes"])
        for c in _WORDS:
            if c != "notes" and c in given and _empty(given[c]):
                given[c] = o.get(c)
        if "original_stop" in given and not _real_stop(given) and _real_stop(o):
            given["original_stop"], given["entry_price"] = o["original_stop"], o["entry_price"]
    return given


def _born(given: dict, heir: dict, linked_at: str) -> str:
    """Since when the trade is there. One from an earlier link counts from now on as this link's (`_stays` asks); and one that was set aside
    is there since it is back: a row from the broker's list may have stood in for it."""
    return heir["created_at"] if "set_aside" in given or (given["created_at"] or "") < linked_at else given["created_at"]


def _heir(conn, user_id: str, olds: list[dict], news: list[dict], rank) -> tuple[dict, dict]:
    """(what these trades were given, as one; which of the new ones goes on under their id). One that was there before (not `made`) has
    its own words first, and keeps its own id when something names it, or when it has words and nothing names one of the others."""
    heir = max(news, key=rank)
    if heir["made"]:
        return _given(olds), heir
    given = _given([heir, *olds], first=heir)
    if not _is_named(conn, user_id, heir):
        given["id"] = next((o for o in olds if _is_named(conn, user_id, o)), heir if _written_on(heir) else _given(olds))["id"]
    return given, heir


def _worked_out_anew(conn, user_id: str, o: dict, n: dict, ref: str) -> None:
    """What was worked out for the trade `o`, filed under `ref`, goes when it does not hold for `n`: the best and the worst price of other
    hours, a plan matched by itself with a purchase of another day. It is worked out again, from what the broker has booked."""
    if not _measured_alike(o, n):
        trade_refs.forget_measured(user_id, ref, conn)
    if _days(_day(o["entry_date"]), _day(n["entry_date"])):
        trade_refs.forget_matched(user_id, ref, conn)


def _rename(conn, user_id: str, olds: list[dict], given: dict, heir: dict, own_ref: str) -> list[tuple[str, str]]:
    """What is kept beside the trades moves along, and a review of one whose id is not kept. `own_ref`: the name the heir files its own
    things under. Returns the names whose screenshots' files have to move once this is committed."""
    olds = olds if heir["made"] else [*olds, heir]
    others = [o for o in olds if o["id"] != given["id"]]
    for o in others:      # a trade has one review: the kept one's stays
        conn.execute("UPDATE OR IGNORE j2_trade_reviews SET trade_id = ? WHERE user_id = ? AND trade_id = ?", (given["id"], user_id, o["id"]))
        if conn.execute("SELECT 1 FROM j2_trade_reviews WHERE user_id = ? AND trade_id = ?", (user_id, o["id"])).fetchone():
            # The other's waits for a trade of its own: linked again before the sales are booked, two parts are one until they are.
            _set_aside(conn, user_id, {**o, **dict.fromkeys(c for c in _WORDS if c in o)})
    names = [(f"ext:{o['external_id']}", f"ext:{heir['external_id']}") for o in olds if o["external_id"]]
    names += [(f"id:{o['id']}", own_ref) for o in olds if o in others or o["source"] != "broker"]      # one that is no broker's is filed under its id
    heir["id"] = given["id"]
    return [(was, now) for was, now in names if trade_refs.rename(user_id, was, now, conn)]


def _planned(t: dict) -> bool:
    """Has it a position of the member's (`keep_one`), or Compass's answer to the plan? The import gives every trade a position of its own."""
    return not str(t["position_id"] or "manual-").startswith("manual-") or (t["context_at_entry"] or "{}") != "{}"


def _no_doubles(olds: list[dict]) -> list[dict]:
    """Those that a new trade takes over from. Of one that stood there twice (`_settle`) the other has given it what is written on it, and that
    is all: the member may have left it out of the statistics, or ended it, because it was one too many."""
    return [o for o in olds if not o.get("double")]


def _shares_take(conn, user_id: str, olds: list[dict], news: list[dict], linked_at: str) -> list[tuple[str, str]]:
    given, heir = _heir(conn, user_id, olds, news, _size)
    said = [counts for counts in map(_counts, _no_doubles(olds)) if counts is not None]
    plan = next(filter(_planned, olds), None)
    for n in news:
        has = given if n is heir or n["made"] else _given([n, given], first=n)
        stop, r = _stop_and_r(n, has)
        # one that was there counts or does not, as the member had it: its twin came later, by itself
        excluded = (int(not all(said)), "manual") if said and n["made"] else (n["analytics_excluded"], n["analytics_excluded_reason"])
        conn.execute(
            "UPDATE j2_trades SET id = ?, created_at = ?, setup = ?, notes = ?, mistake_tags = ?, emotion_tags = ?, original_stop = ?, "
            "r_multiple = ?, analytics_excluded = ?, analytics_excluded_reason = ? WHERE id = ?",
            (given["id"] if n is heir else n["id"], _born(has, n, linked_at), has["setup"], has["notes"] if n is heir else n["notes"],
             has["mistake_tags"], has["emotion_tags"], stop, r, *excluded, n["id"]))
        if plan and not _planned(n):      # the rules ticked before the entry are filed under the position
            conn.execute("UPDATE j2_trades SET position_id = ?, context_at_entry = ? WHERE id = ?",
                         (plan["position_id"], plan["context_at_entry"], given["id"] if n is heir else n["id"]))
        if stop != n["original_stop"]:
            trade_refs.forget_measured(user_id, f"ext:{n['external_id']}", conn)
        n["original_stop"] = stop
    for o in olds:
        _worked_out_anew(conn, user_id, o, heir, trade_refs.trade_ref_for_row(o))
    return _rename(conn, user_id, olds, given, heir, f"ext:{heir['external_id']}")


def ended_by_hand(conn, user_id: str, t: dict) -> bool:
    """Did the member end this option trade, and no record of the broker's? `options.write_end` says so since 2026-12-30. Of one ended
    before: the list of holdings ends none; an R is worked out only when the member closes one; and the others are still named as an open
    one is, as long as the broker is not linked again."""
    if t["status"] == "open" or t.get("ended_by_member") or _from_the_list(t) or t["r_multiple"] is not None:
        return t["status"] != "open"
    from api.services.journal_two.broker import option_reconstruct      # it imports this module
    return option_reconstruct.named_as_open([r["id"] for r in conn.execute("SELECT id FROM j2_broker_accounts WHERE user_id = ?", (user_id,))], t)


def _booked_as_another(conn, user_id: str, olds: list[dict], o: dict) -> bool:
    """Has the broker booked the sale that ended this trade, as the member said, with another lot of the contract? Asked only of one ended before
    that was written down: since then `_not_twice` sees to it on the night the sale is booked."""
    if o.get("ended_by_member") is not None:
        return False
    others = [t for t in (dict(r) for r in conn.execute(OPTIONS + "WHERE s.user_id = ? AND s.account_id = ? AND s.source = 'broker' AND s.status != 'open' "
                                                        "AND s.underlying = ?", (user_id, o["account_id"], _contract(o)[0])))
              if _contract(t) == _contract(o) and all(t["id"] != x["id"] for x in olds) and _one_sale(o, t) and _same_prices(o, t, "leg_exit")
              and not ended_by_hand(conn, user_id, t)]
    return sum(map(_size, others)) * 2 >= _size(o)


def _end_too(conn, user_id: str, olds: list[dict], news: list[dict]) -> None:
    """The member has ended the trade, and the broker's records tell only of its opening so far: what takes its place has ended as well,
    as the member said it, until the record of the end comes.

    Until 2026-12-30 an option marked as expired in the evening was open again in the morning, and the broker's list of holdings then took
    it away for the days until its end was booked."""
    still, olds = [n for n in news if n["status"] == "open"], _no_doubles(olds)
    if not still or not all(ended_by_hand(conn, user_id, o) and not _booked_as_another(conn, user_id, olds, o) for o in olds):
        return
    size, last = sum(map(_size, olds)), max(olds, key=lambda o: timeutil.instant(o["closed_at"]))
    price = round(sum(_size(o) * (o["leg_exit"] or 0) for o in olds) / size, 6)
    for n in still:
        options_service.write_end(
            conn, n, conn.execute("SELECT * FROM j2_option_legs WHERE strategy_id = ?", (n["id"],)).fetchall(), [price], status=last["status"],
            closed_at=last["closed_at"], exit_fees=round(sum(o["exit_fees"] or 0 for o in olds) * _size(n) / size, 2))


def _paid_as_typed(conn, user_id: str, olds: list[dict], news: list[dict]) -> None:
    """An index option ends in cash. Where neither the broker's record nor the index itself says how much (cash_settled.py), what the member typed
    stays. Until 2027-01-02 the record of its end made nothing of it. `ended_by_member` is 0 then: the record ended it, at the member's amount."""
    typed = [o for o in _no_doubles(olds) if o["leg_exit"] and (o.get("ended_by_member") == 0 or ended_by_hand(conn, user_id, o))]
    for n in news if typed else ():
        if n["status"] == "open" or n["leg_exit"] or not cash_settled.nobody_knows(n):
            continue
        price = round(sum(_size(o) * o["leg_exit"] for o in typed) / sum(map(_size, typed)), 6)
        options_service.write_end(
            conn, n, conn.execute("SELECT * FROM j2_option_legs WHERE strategy_id = ?", (n["id"],)).fetchall(), [price], status=n["status"],
            closed_at=n["closed_at"], exit_fees=n["exit_fees"] or round(sum(o["exit_fees"] or 0 for o in typed) * _size(n) / sum(map(_size, typed)), 2))
        conn.execute("UPDATE j2_option_strategies SET ended_by_member = 0, r_multiple = NULL WHERE id = ?", (n["id"],))


def _worth_the_same(conn, olds: list[dict], news: list[dict]) -> None:
    """What the broker's last list said a contract is worth holds for a part that is still open, until the next list: after the look for
    new fills that is tomorrow."""
    held = [o for o in olds if o["status"] == "open" and o.get("broker_mark_synced_at") and o["broker_current_value"] is not None and o["leg_qty"]]
    if not held:
        return
    each, seen = sum(o["broker_current_value"] for o in held) / sum(o["leg_qty"] for o in held), max(o["broker_mark_synced_at"] for o in held)
    conn.executemany("UPDATE j2_option_strategies SET broker_current_value = ?, broker_mark_synced_at = ? WHERE id = ? AND status = 'open' "
                     "AND broker_mark_synced_at IS NULL", [(round(each * n["leg_qty"], 2), seen, n["id"]) for n in news])


def _options_take(conn, user_id: str, olds: list[dict], news: list[dict], linked_at: str) -> list[tuple[str, str]]:
    _end_too(conn, user_id, olds, news)
    _paid_as_typed(conn, user_id, olds, news)
    _worth_the_same(conn, olds, news)
    # the part that is still open stays the trade it was; otherwise the largest. Of what a row from the broker's list stood for, a purchase made
    # before it was first seen: with a later list the row had more of them
    def rank(n):
        return all(moment(n["entry_date"])[1] <= first_seen(o) for o in olds if _from_the_list(o)), n["status"] == "open", _size(n)
    given, heir = _heir(conn, user_id, olds, news, rank)
    for n in news:
        has = given if n is heir or n["made"] else _given([n, given], first=n)
        conn.execute("UPDATE j2_option_strategies SET id = ?, created_at = ?, setup = ?, notes = ?, linked_playbook_id = ? WHERE id = ?",
                     (given["id"] if n is heir else n["id"], _born(has, n, linked_at), has["setup"],
                      has["notes"] if n is heir else n["notes"], has["linked_playbook_id"], n["id"]))
    conn.execute("UPDATE j2_option_legs SET strategy_id = ? WHERE strategy_id = ?", (given["id"], heir["id"]))
    for o in olds:
        _worked_out_anew(conn, user_id, o, heir, f"id:{o['id']}")
    return _rename(conn, user_id, olds, given, heir, f"id:{given['id']}")


def _one_sale(t: dict, n: dict) -> bool:
    """May what ended these two be one sale? On one New York day, or up to two days apart (a record may name the day it settled) at the
    same price. Contracts that ran out or were assigned were not sold: of four on their last day two may be sold, and two run out."""
    if t["status"] != n["status"] and {t["status"], n["status"]} & {"expired", "assigned"}:
        return False
    apart = _days(_ended(t), _ended(n)) or 0
    return not apart or (apart <= fill_match.SETTLES_WITHIN_DAYS and _same_prices(t, n, "leg_exit"))


def _not_twice(conn, user_id: str, j2_account_id: str, before: list[dict], found: list) -> None:
    """The member ended a lot by hand, and the broker's record of that sale ended another lot of the contract: first in, first out. It was
    one sale, so as many of the contracts that are ended by the member's word alone are open again, the newest first, and a review of
    them goes to the trade that the record ended. (`before`: the trades as they stood.) Until 2026-12-30 the sale counted twice."""
    replaced = {id(o) for olds, _heirs in found for o in olds}      # not by their ids: an heir has one of those by now
    over = _by(_contract, (t for t in before if t["status"] != "open"))
    for contract, booked in _by(_contract, (n for _olds, heirs in found for n in heirs if n["made"] and n["status"] != "open")).items():
        def near(ts, booked=booked):
            return [t for t in ts if any(_one_sale(t, n) for n in booked)]
        ended = near(over.get(contract, ()))
        said = [t for t in ended if ended_by_hand(conn, user_id, t)]
        if not said:
            continue
        anew = sum(map(_size, booked)) - sum(_size(t) for t in ended if id(t) in replaced and not any(t is s for s in said))
        now = near([dict(r) for r in conn.execute(OPTIONS + "WHERE s.user_id = ? AND s.account_id = ? AND s.source = 'broker' AND s.status != 'open' "
                                                  "AND s.underlying = ? ORDER BY s.rowid DESC", (user_id, j2_account_id, contract[0]))
                    if _contract(r) == contract])
        still = sorted((t for t in now if ended_by_hand(conn, user_id, t)), key=lambda t: timeutil.instant(t["entry_date"]), reverse=True)
        too_many = sum(map(_size, still)) - max(0.0, sum(map(_size, said)) - anew)
        for t in still:
            if too_many * 2 >= _size(t):      # a trade is open or ended, not half of it: whichever is nearer
                too_many -= _size(t)
                options_service.write_open(conn, t["id"])
                trade_refs.forget_measured(user_id, f"id:{t['id']}", conn)
                conn.execute("UPDATE OR IGNORE j2_trade_reviews SET trade_id = ? WHERE user_id = ? AND trade_id = ?", (booked[0]["id"], user_id, t["id"]))


# ── a trade nobody replaces (yet) ─────────────────────────────────────────────

def _is_named(conn, user_id: str, t: dict) -> bool:
    """Does something of the member's name this trade: a review, a note, a screenshot, ticked rules, the plan they chose for it?"""
    own, refs = (t["id"], f"opt:{t['id']}"), (f"id:{t['id']}", f"ext:{t['external_id']}")
    return any(conn.execute(f"SELECT 1 FROM {table} WHERE user_id = ? AND {column} IN ({','.join('?' * len(names))}) LIMIT 1",
                            (user_id, *names)).fetchone()
               for table, column, names in (("j2_trade_reviews", "trade_id", own), ("j2_note_embeds", "trade_ref", own + refs),
                                            ("j2_trade_attachments", "trade_ref", refs), ("j2_trade_adherence", "trade_ref", refs),
                                            ("(SELECT * FROM j2_trade_plan_links WHERE match_tier = 'member')", "trade_ref", refs)))


def _set_aside(conn, user_id: str, t: dict, bare: bool = False) -> None:
    """The trade goes; what the member gave it waits for its successor: the broker's record may come after the day's fill was given up,
    or after the broker's list of holdings said that an option is gone. One that only the list knew waits also when nothing is written on it
    (`bare`), for the record that says how it ended (`left_out`), and so does what `let_go` drops."""
    given = _written_on(t) or _real_stop(t) or _counts(t) is not None or _is_named(conn, user_id, t)
    if given or bare or _listed(t):
        name = t["id"] if given or _listed(t) else t["external_id"]      # what is only remembered is one row, however often the records make it again
        conn.execute("INSERT OR REPLACE INTO j2_broker_trades_aside (id, user_id, account_id, row_json, aside_at) VALUES (?, ?, ?, ?, ?)",
                     (name, user_id, t["account_id"], json.dumps({**t, "bare": not given}), datetime.now(timezone.utc).isoformat()))


def _waiting(conn, user_id: str, j2_account_id: str, options: bool, bare: bool = False) -> list[dict]:
    rows = [{**json.loads(r["row_json"]), "set_aside": r["aside_at"]} for r in conn.execute(
        "SELECT row_json, aside_at FROM j2_broker_trades_aside WHERE user_id = ? AND account_id = ? ORDER BY aside_at, rowid", (user_id, j2_account_id))]
    return [r for r in rows if ("leg_qty" in r) == options and (bare or not r.get("bare"))]


def left_out(conn, user_id: str, j2_account_id: str) -> list[dict]:
    """The options that only the broker's list knew and that one has left out since. How they ended no record has said yet."""
    return [t for t in _waiting(conn, user_id, j2_account_id, options=True, bare=True) if _listed(t)]


def put_back(conn, t: dict, external_id: str) -> None:
    """One of those stands here again, as it was when the list left it out, with what the member wrote on it."""
    row = {**t, "external_id": external_id}
    own = [c["name"] for c in conn.execute("PRAGMA table_info(j2_option_strategies)") if c["name"] in row]
    conn.execute(f"INSERT INTO j2_option_strategies ({', '.join(own)}) VALUES ({', '.join('?' * len(own))})", [row[c] for c in own])
    conn.execute("INSERT INTO j2_option_legs (id, strategy_id, leg_index, side, contract_type, strike, expiration, qty, entry_price) VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)",
                 (str(uuid.uuid4()), *(t[c] for c in ("id", "leg_side", "leg_type", "leg_strike", "leg_expiration", "leg_qty", "leg_entry"))))
    conn.execute("DELETE FROM j2_broker_trades_aside WHERE id = ?", (t["id"],))


@contextlib.contextmanager
def _on(conn: sqlite3.Connection | None) -> Iterator[sqlite3.Connection]:
    """The caller's connection, or one of our own."""
    if conn is not None:
        yield conn
        return
    with contextlib.closing(get_connection()) as own:
        yield own


def linked_at(broker_account_id: str, conn: sqlite3.Connection | None = None) -> str:
    """When this link to the broker was made."""
    with _on(conn) as conn:
        r = conn.execute("SELECT created_at FROM j2_broker_accounts WHERE id = ?", (broker_account_id,)).fetchone()
    return (r["created_at"] if r else None) or ""


def keep_one(conn, user_id: str, typed: dict, kept: dict) -> tuple[str, list[tuple[str, str]]]:
    """The member says that the trade they typed in and the broker's are the same one: the broker's stays, which the next sync knows,
    with what they gave either of them (its own words first). It goes by the typed one's id where something names that, and has its
    position: the rules ticked before the entry, a plan's link and Compass's answer to the plan hang on that. Commits nothing; returns
    its id, and the names whose screenshots' files have to move."""
    given = _given([kept, typed], first=kept)
    if _is_named(conn, user_id, typed):
        given["id"] = typed["id"]
    (stop, r), own = _stop_and_r(kept, given), trade_refs.trade_ref_for_row(kept)
    now = {**kept, "original_stop": stop, "made": False}
    for t, ref in ((typed, trade_refs.trade_ref_for_row(typed)), (kept, own)):
        _worked_out_anew(conn, user_id, t, now, ref)
    context = next((c for c in (kept["context_at_entry"], typed["context_at_entry"]) if c and c != "{}"), "{}")
    conn.execute("DELETE FROM j2_trades WHERE id = ?", (typed["id"],))
    conn.execute("UPDATE j2_trades SET id = ?, position_id = ?, context_at_entry = ?, setup = ?, notes = ?, mistake_tags = ?, emotion_tags = ?, "
                 "original_stop = ?, r_multiple = ? WHERE id = ?",
                 (given["id"], typed["position_id"] or kept["position_id"], context, given["setup"], given["notes"], given["mistake_tags"], given["emotion_tags"], stop, r, kept["id"]))
    return given["id"], _rename(conn, user_id, [typed], given, now, own)


# ── the two of them ───────────────────────────────────────────────────────────

def _settle(conn, user_id: str, stale: list[dict], waiting: list[dict], news: list[dict], since: str, rules: tuple, *,
            table: str, same, exactly, take, at=lambda t: None, around=lambda t: (None,)) -> tuple[int, list[tuple[str, str]], list]:
    """(how many went, the names whose files have to move, what was matched). `news`: what the broker's records hold now. `rules`: (may
    only trades made by this rebuild take the place, or only others; the number compared; how near two are; how to read the old ones, given
    what is left of both; a last word on what was found), each asked about what the ones before it left over. Of two equally near the one
    that was stored first is taken (the lists come in that order; by their ids it was one or the other). Before all of them, two that agree
    in `exactly`, everything the first rule compares: nothing is nearer, and a broker linked again gives every trade another name."""
    olds, alike = sorted(stale + waiting, key=lambda t: not _written_on(t)), _by(exactly, (n for n in news if n["made"]))
    twins = {key: iter(ts) for key, ts in alike.items()}
    found = [([o], [n]) for o in olds for n in [next(twins.get(exactly(o), iter(())), None)] if n]
    used = {t["id"] for pair in found for side in pair for t in side}
    for made, size, apart, *more in rules:
        there, here = [o for o in olds if o["id"] not in used], [n for n in news if n["made"] == made and n["id"] not in used]
        read, *fits = more or (None,)
        for pair in fill_match.matches(read(there, here) if read else there, here, same=same, size=size, apart=apart, at=at, around=around,
                                       **({"fits": fits[0]} if fits else {})):
            found.append(pair)
            used.update(t["id"] for side in pair for t in side)
    # Of one that stood there twice the nearer has its successor, and what is written on the other is about the same trade.
    pairs, too = _by(lambda pair: same(pair[1][0]), found), {}
    for o in (o for o in stale if o["id"] not in used and (o["created_at"] or "") >= since):
        its = [pair for pair in pairs.get(same(o), ()) if any(_stood_there_twice(o, t) for t in pair[0])]
        if its and (_written_on(o) or _real_stop(o) or _is_named(conn, user_id, o)):
            one = min(its, key=lambda pair, many=_size(o): abs(sum(map(_size, pair[0])) - many))
            too.setdefault(id(one), []).append({**o, "double": True})
    replaced = {o["id"] for them in (*(olds for olds, _heirs in found), *too.values()) for o in them}
    contracts, endings = {same(k) for k in news}, {(same(k), _ended(k)) for k in news}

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
    conn.executemany("DELETE FROM j2_broker_trades_aside WHERE id = ?", [(o["id"],) for them, _heirs in found for o in them if "set_aside" in o])
    files = [f for pair in found for f in take(conn, user_id, [*pair[0], *too.get(id(pair), ())], pair[1], since)]
    conn.execute("DELETE FROM j2_broker_trades_aside WHERE user_id = ? AND aside_at < ?",
                 (user_id, (datetime.now(timezone.utc) - timedelta(days=_WAITS_DAYS)).isoformat()))
    return len(gone), files, found


def move_files(user_id: str, names: list[tuple[str, str]]) -> None:
    """The screenshots' files follow their trade's new name. After the commit: the rows are what counts, a file that stays can be found."""
    if names:
        from api.services.journal_two import trade_attachments      # it loads the calendar: only when there is something to move
        for was, now in names:
            trade_attachments.relocate_ref_dir(user_id, was, now)


def _apart(ts: list[dict], key: Callable, day: Callable = lambda _t: 0) -> list[list[dict]]:
    """The trades in groups, so that none can take the place of one in another group: two that replace each other are alike in `key`, and
    ended (`day`) two days apart at most."""
    groups: list[list[dict]] = []
    for alike in _by(key, ts).values():
        last = -math.inf
        for t in sorted(alike, key=day):
            if day(t) - last > fill_match.SETTLES_WITHIN_DAYS:
                groups.append([])
            groups[-1].append(t)
            last = day(t)
    return groups


def _in(conn, select: str, names: list, *first) -> list[dict]:
    """The rows of `select`, which ends in "IN", for these names."""
    return [dict(r) for i in range(0, len(names), 400) for part in (names[i:i + 400],)
            for r in conn.execute(f"{select} ({','.join('?' * len(part))})", (*first, *part))]


def _replaced(user_id: str, j2_account_id: str, desired: set, new: dict[str, dict], since: str, conn, store, *, select: str, order: Callable,
              asks: tuple, looks: Callable, key: Callable, day: Callable = lambda _t: 0, settle: Callable) -> int:
    """The trades the rebuilt history does not hold go, and the new ones that replace them take over. Returns how many went.

    `key` and `day` say which can replace each other (`_apart`), from the columns in `asks`; `looks(trade)`: those of a new one.
    `settle(conn, stale, waiting, news)`: `_settle` for some of them. Read first, without the write lock: at most syncs no trade has to go.
    One that stays from an earlier link was settled when it stayed, and is looked at again only when there is something new."""
    with _on(conn) as conn:
        there = conn.execute(f"SELECT id, external_id, created_at, {', '.join(asks)} FROM ({select}) WHERE user_id = ? AND account_id = ? "
                             "AND source = 'broker' AND external_id IS NOT NULL", (user_id, j2_account_id)).fetchall()
        old = [dict(r) for r in there if r["external_id"] not in desired]
        waiting = _waiting(conn, user_id, j2_account_id, options="leg_side" in asks)
        if not (old or waiting) if new else all(_from_the_list(t) or (t["created_at"] or "") < since for t in old) and not any(map(_overdue, waiting)):
            for part in activities_store.in_portions(new):
                with activities_store.writing(conn):
                    store(conn, part)
            return 0

        groups = [g for g in _apart([*map(dict, there), *waiting, *({**dict(zip(asks, looks(t))), "external_id": ext} for ext, t in new.items())], key, day)
                  if any("id" not in t or ("set_aside" not in t and t["external_id"] not in desired) or _overdue(t) for t in g)]
        gone = 0
        for part in activities_store.in_portions(groups, len):
            ts = [t for g in part for t in g]
            waits, comes = [t for t in ts if "set_aside" in t], [t["external_id"] for t in ts if "id" not in t]
            stood = [t["external_id"] for t in ts if "id" in t and "set_aside" not in t]
            with activities_store.writing(conn):
                conn.execute("PRAGMA defer_foreign_keys = ON")      # a leg names its trade: both have the old id again before the commit
                if comes:
                    store(conn, comes)
                # as they are by now, and by the broker's name: "Keep one" may have given a trade the id of the typed one since
                rows = _in(conn, f"{select} WHERE user_id = ? AND external_id IN", stood + comes, user_id)
                rows = [{**t, "made": t["external_id"] in new} for t in sorted(rows, key=order)]
                went, files = settle(conn, [t for t in rows if t["external_id"] not in desired], waits, [t for t in rows if t["external_id"] in desired])
            gone += went
            move_files(user_id, files)
    return gone


def shares(user_id: str, j2_account_id: str, desired: set, new: dict[str, dict], since: str = "", conn: sqlite3.Connection | None = None, store=None) -> int:
    """The account's share trades that the rebuilt history does not hold go; the ones that replace them take over. `desired`: the external
    ids the history holds now, `new`: the trades this rebuild adds, by theirs, `store(conn, ids)`: writes some of those, `since`: when this
    link to the broker was made. Returns how many went."""
    reach = fill_match.SETTLES_WITHIN_DAYS

    def turned(olds, news):
        fresh = _by(_symbol_side_day, news)
        return [_turned(t, fresh) for t in olds]

    def settle(conn, stale, waiting, news):
        return _settle(
            conn, user_id, stale, waiting, news, since,
            ((True, _size, _shares_about), (True, _any_size, _shares_corrected), (True, _any_size, _shares_one_sale), (True, _size, _shares_apart),
             (True, _size, _shares_apart, turned), (True, _any_size, _shares_corrected, turned), (False, _size, _twin), (False, _any_size, _twin),
             (False, _size, _there_twice), (False, _any_size, _there_twice)),
            table="j2_trades", same=lambda t: (t["symbol"], t["side"]), take=_shares_take,
            exactly=lambda t: (t["symbol"], t["side"], _size(t), t["entry_price"], t["exit_price"], t["entry_date"], t["exit_date"]),
            at=_ended, around=lambda t: [(_ended(t) or 0) + k for k in range(-reach, reach + 1)])[:2]

    return _replaced(user_id, j2_account_id, desired, new, since, conn, store, select="SELECT rowid AS row_no, * FROM j2_trades",
                     order=lambda t: (t["exit_date"] or "", t["entry_date"] or "", t["row_no"]), settle=settle,
                     asks=("symbol", "exit_date", "trading_day_et"), looks=lambda t: (t["symbol"], t["exitDate"], None),
                     key=lambda t: t["symbol"], day=lambda t: _ended(t) or 0)      # not by the side: see `_turned`


def _contract(t: dict) -> tuple:
    return t["underlying"], t["strategy_type"], t["leg_side"], t["leg_type"], t["leg_strike"], t["leg_expiration"]


def options(user_id: str, j2_account_id: str, desired: set, new: dict[str, dict], since: str = "", conn: sqlite3.Connection | None = None, store=None) -> int:
    """`shares` for option trades. An open one from the broker's list of holdings ('bkoptpos:') goes when the trade it stood for is built:
    after all the others, which have their own successors. Whatever is not certain is left to the next list
    (option_reconstruct.reconcile_option_holdings)."""
    def settle(conn, stale, waiting, news):
        def told_of_first(_step, _rows, ts):
            """Purchases that no trade knew before. (A part of one that was known is no sign that the row's own will not come.)"""
            if not known:
                waits = _waiting(conn, user_id, j2_account_id, options=True, bare=True)
                known.append(_by(_contract, (o for o in (*stale, *waits, *(k for k in news if not k["made"])) if not _from_the_list(o))))
            return not any(_opened_apart(o, n) == 0 and _same_prices(o, n, "leg_entry") for n in ts for o in known[0].get(_contract(n), ()))
        known: list[dict] = []

        gone, files, found = _settle(
            conn, user_id, stale, waiting, news, since,
            ((True, _size, _round_trip), (True, _size, _one_lot, None, _one_again), (True, _any_size, _round_trip), (True, _size, _one_lot),
             (True, _any_size, _rest_of_it),
             (False, _size, _left_of_two), (True, _size, _options_apart, None, _as_the_list_said),
             (True, _size, _one_opening, None, _as_the_list_said), (True, _any_size, _options_corrected),
             (True, _size, _stood_for_until_ended, None, _at_its_average),
             (False, _size, _twin), (False, _any_size, _twin), (False, _size, _there_twice), (False, _any_size, _there_twice),
             (True, _first_size, _as_it_was_first, None, _at_its_first_average),
             (True, _any_size, _bought_first), (True, _size, _surely_stood_for), (True, _any_size, _stood_for_fewer),
             (True, _any_size, _bought_by_then, None, told_of_first), (False, _any_size, _none_other_came)),
            table="j2_option_strategies", same=_contract, take=_options_take,
            exactly=lambda t: (_contract(t), t["status"], _size(t), t["leg_entry"], t["leg_exit"], t["entry_date"], t["closed_at"]))
        # a part of a position whose size had been set to what the broker still held: the numbers do not add up, the opening is the same
        matched = {id(n) for _olds, heirs in found for n in heirs}
        gave = _by(_contract, (o for olds, _heirs in found for o in olds if not _empty(o["setup"]) and not _listed(o)))
        for n in (n for n in news if n["made"] and id(n) not in matched):
            o = next((o for o in gave.get(_contract(n), ()) if _opened_apart(o, n) == 0 and _same_prices(o, n, "leg_entry")), None)
            if o:
                conn.execute("UPDATE j2_option_strategies SET setup = ?, linked_playbook_id = ? WHERE id = ?", (o["setup"], o["linked_playbook_id"], n["id"]))
        _not_twice(conn, user_id, j2_account_id, stale + [n for n in news if not n["made"]], found)
        return gone, files

    return _replaced(user_id, j2_account_id, desired, new, since, conn, store, select=f"SELECT * FROM ({OPTIONS})",
                     order=lambda t: (t["entry_date"] or "", t["row_no"]), settle=settle, key=_contract,
                     asks=("underlying", "strategy_type", "leg_side", "leg_type", "leg_strike", "leg_expiration"),
                     looks=lambda s: (s["underlying"], s["strategy_type"], s["side"], s["contractType"], float(s["strike"]), s["expiration"]))


def _option_rows(conn, ids: list[str]) -> list[dict]:
    return [dict(r) for i in ids for r in conn.execute(OPTIONS + "WHERE s.id = ?", (i,))]


def let_go(conn, user_id: str, strategy_id: str) -> None:
    """An open option trade goes because the broker no longer holds the contract: the closing record will make the closed trade. Until it
    comes the records make the open one again every night: that it was known before is kept, whether something is written on it or not."""
    for t in _option_rows(conn, [strategy_id]):
        _set_aside(conn, user_id, t, bare=True)
    conn.execute("DELETE FROM j2_option_legs WHERE strategy_id = ?", (strategy_id,))
    conn.execute("DELETE FROM j2_option_strategies WHERE id = ?", (strategy_id,))


def _average(ts: list[dict]) -> float:
    """What was paid for each of these contracts."""
    return sum(_size(t) * float(t["leg_entry"] or 0) for t in ts) / sum(map(_size, ts))


def _among(conn, o: dict, ids, size: Callable, apart: Callable, fits: Callable = lambda *_found: True):
    """The trades among these that stand for the row `o`: ([o], [them]) or None."""
    return next(iter(fill_match.matches([o], [{**t, "made": False} for t in _option_rows(conn, list(ids))], same=_contract, size=size, apart=apart,
                                        fits=fits)), None)


def stood_for(conn, carried_id: str, told: list[str], before: list[str], explained: bool = False, give: float = 0.0):
    """What a row from the broker's list stood for, as far as number and price leave no doubt: one of the trades `told` of since, or several
    that are as many together at its average price. A list that was behind named with them some that had ended `before` the row was there,
    also when the one before it had left them out: what stood beside the row is not among these (`sorted_out`). `give`: see
    `another_purchase`."""
    o = {**_option_rows(conn, [carried_id])[0], "explained": explained, "give": give, "sorted_out": True}
    found = _among(conn, o, told, _first_size, _as_it_was_first, _at_its_first_average) or _among(conn, o, told, _size, _surely_stood_for)
    if not found:
        found = _among(conn, o, [*told, *before], _size, _stood_for, _at_its_average)
        found = found and (found[0], [t for t in found[1] if t["id"] in told] or found[1])
    return found


def _certain_in_time(o: dict, n: dict, seen: float | None = None) -> tuple | None:
    """`_stood_for`, of one that was surely bought by then, whatever its price."""
    gap = _stood_for(o, n, seen)
    return gap if gap and gap[0] in (0, 2) else None


def _makes_room(conn, user_id: str, o: dict, found) -> None:
    """The row `o` from the broker's list goes. What the member wrote on it goes to what was `found` to stand for it, or waits."""
    conn.execute("DELETE FROM j2_option_legs WHERE strategy_id = ?", (o["id"],))
    conn.execute("DELETE FROM j2_option_strategies WHERE id = ?", (o["id"],))
    if not found:
        _set_aside(conn, user_id, {k: v for k, v in o.items() if k != "explained"})      # that was said of this one list
    elif _written_on(o) or _is_named(conn, user_id, o):
        conn.execute("PRAGMA defer_foreign_keys = ON")
        _options_take(conn, user_id, *found, "")


def told_in_part(conn, user_id: str, carried_id: str, told: list[str], fewer: float, left_at: float | None, give: float = 0.0) -> bool:
    """A list names so many `fewer` of a row first seen in one before it, and the records have `told` of as many since, surely bought by
    then: those were part of it. The rest cost `left_at` each. At what the row's price leaves for them, or when the part has ended, the row
    is what it was, only smaller, and the part has its setup like every part of a trade. Otherwise what is left is another row: some that were
    sold and are still on the list, or were bought since. Then the part takes its place, with all that was written on it. So it does when
    they have told of more than went, or when a later list had named more of the row than the first: what is left was bought since. (Until
    2026-12-30 the words went to one more that was bought the next day.) They may even have told of more than the row had, when some that
    were known had been sold by then: only when what is left cost clearly something else, for the list may be older than the row. Did it go?"""
    o = _option_rows(conn, [carried_id])[0]
    found = _among(conn, {**o, "leg_qty": fewer}, told, _size, _certain_in_time)
    by = _instant(o["listed_more_at"]) if o.get("listed_more_at") else None
    part = found[1] if found else [{**n, "made": False} for n in _option_rows(conn, told) if _contract(n) == _contract(o) and _certain_in_time(o, n, by)]
    rest = _size(o) - sum(map(_size, part))
    its_own = not left_at or not o["leg_entry"] or fill_match.same_price(o["leg_entry"], left_at) or abs(o["leg_entry"] - left_at) <= give
    if not found and not (_size(o) - rest > fewer and (rest > -1e-9 or not its_own)):
        return False
    fits = all(n["status"] != "open" for n in part)
    if found and left_at is not None and not fits:
        each = (_size(o) * float(o["leg_entry"] or 0) - _average(part) * fewer) / rest
        fits = fill_match.same_price(each, left_at) or abs(each - left_at) <= give
    if fits and rest > 1e-9 and not o.get("listed_more_at"):
        conn.executemany("UPDATE j2_option_strategies SET setup = COALESCE(NULLIF(setup, ''), ?), linked_playbook_id = COALESCE(linked_playbook_id, ?) "
                         "WHERE id = ?", [(o["setup"], o["linked_playbook_id"], n["id"]) for n in part])
        return False
    _makes_room(conn, user_id, o, ([o], part))
    return True


def told_in_full(conn, user_id: str, carried_id: str, told: list[str]) -> bool:
    """A list names more of a row first seen in one before it, and the records have `told` of at least as many as it had since, surely bought by
    then, or by the time a list had last named more of it: it stood for those, and they take its place, with all that was written on it. What
    the list has beside them was bought since and is another row. (Until 2026-12-30 it was the same one, and its note went to what had been
    bought the day after.) Did it go?"""
    o = _option_rows(conn, [carried_id])[0]
    by = _instant(o["listed_more_at"]) if o.get("listed_more_at") else None
    part = [{**n, "made": False} for n in _option_rows(conn, told) if _contract(n) == _contract(o) and _certain_in_time(o, n, by)]
    if sum(map(_size, part)) < _size(o) - 1e-9:
        return False
    _makes_room(conn, user_id, o, ([o], part))
    return True


def named_again(conn, user_id: str, external_id: str) -> None:
    """The broker's list names an option that only it knows, and that one before it had left out: the row is the one it was, since when it
    was, with what the member wrote on it. (Until its record came, or for good, those words were nowhere.) At another price it was bought
    since, and what was left out before is none of it, whatever the records tell of that by and by. (Until 2026-12-31, when they were two
    nights late, the first purchase took both notes.)"""
    n = dict(conn.execute(OPTIONS + "WHERE s.user_id = ? AND s.external_id = ?", (user_id, external_id)).fetchone())
    waits = [t for t in _waiting(conn, user_id, n["account_id"], options=True, bare=True) if _contract(t) == _contract(n) and t["status"] == "open"]
    o = next((t for t in reversed(waits) if _listed(t) and _at_its_very_price(t, n)), None)
    if waits and not o:
        memory = list_memory(n)
        beside = {purchase(was, day=not _listed(t)): t["set_aside"] for t in waits for was in (t, as_first_seen(t)) if not _at_its_very_price(was, n)}
        conn.execute("UPDATE j2_option_strategies SET list_memory = ? WHERE id = ?", (json.dumps({
            **memory, "beside": sorted({*memory["beside"], *beside}), "off": {**memory["off"], **beside}}), n["id"]))
    if o:
        conn.execute("PRAGMA defer_foreign_keys = ON")
        _options_take(conn, user_id, [o], [{**n, "made": True, "entry_date": o["entry_date"]}], "")
        conn.execute("UPDATE j2_option_strategies SET created_at = ?, entry_date = ?, listed_more_at = ?, list_memory = ? WHERE id = ?",
                     (o["created_at"], o["entry_date"], o.get("listed_more_at"), o.get("list_memory"), o["id"]))
        conn.execute("DELETE FROM j2_broker_trades_aside WHERE id = ?", (o["id"],))


def from_holdings(conn, user_id: str, carried_id: str, told: list[str], *, named: tuple | list = (), stays: bool = False,
                  before: tuple | list = (), explained: bool = False, give: float = 0.0) -> bool:
    """The broker's list says that a row first seen in it stands for nothing any more: the trade it stood for takes its place, with what the
    member wrote on either. `told`: the trades of the contract that the records have told of since; the others were there while the row
    was, and are other purchases. (Until 2026-12-30 all of them got its setup, and the largest its id.) Except when a list had named more
    of it later (`listed_more_at`): then the first purchase may be `named` beside the row, which went on standing for the second.

    `before`, `give`: see `stood_for`. `explained`: the list has nothing that we do not know. Then no other record will come for the row, and a
    purchase surely made by the day it was first seen comes before the rest, also one `named` beside it since: the row had stood for that
    one, and went on for some that were sold or newly bought. `stays`: the list says nothing of the kind, the option has run out: only a
    trade of so many takes the row's place, or as many at its price, or any once at least as many have been told of. Did it go?"""
    o = {**_option_rows(conn, [carried_id])[0], "explained": explained, "give": give}

    def of(ids, size, apart):
        return _among(conn, o, ids, size, apart)

    more = _instant(o["listed_more_at"]) if o.get("listed_more_at") else None
    found = stood_for(conn, carried_id, told, [*before], explained, give)
    if explained and not found:
        found = of(told, _any_size, _certain_in_time) or of(named, _any_size, _certain_in_time)
    all_told = not stays or sum(_size(t) for t in _option_rows(conn, [*told]) if _stood_for(o, t)) > _size(o) - 1e-9
    found = (found or of(told, _size, _not_over_before) or of(told, _any_size, _stood_for_fewer)
             or (of(told, _any_size, _not_over_before) if all_told else None))
    if stays and not found and not (more and of(told, _size, lambda o, n: _stood_for(o, n, more))):
        return False
    if more and not found:
        found = of(named, _any_size, lambda o, n: (gap := _stood_for(o, n)) and gap[0] < 2 and gap or None)
    _makes_room(conn, user_id, o, found)
    return True
