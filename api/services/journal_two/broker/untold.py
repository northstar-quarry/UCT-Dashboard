"""Shares of which the broker's records do not tell where they came from.

The records begin some day, and the account did years before. What was held then is sold one day, and the records say "sold ten" of a stock that
was never bought: a short sale, as far as they go. The next purchase then closed that short, the next sale opened another one, and every later
trade in the stock stood upside down (until 2026-12-30). The same with shares that came without a purchase: given by the broker, moved over from
elsewhere, born of a split or a merger nobody booked.

The broker's list of holdings tells. What it names, less what the records account for by then, is what nobody told of. A sale takes from the
purchases we know first, then from those, and only then it is a short one (fifo.py). So nothing changes where the records explain it all.

The first list alone cannot tell whether they were there before all records. Somebody who really sells short has bought ten yesterday, and the
record is on its way: read as "ten were there before", every short trade of last year becomes a long one, the wrong way round. So what they
cost has to fit (`Moves.costs`), and trades that stood in the journal before the lists began are read anew only when the lists have said so for
days (`read`).

What the lists said is kept (`j2_broker_accounts.holdings_seen`), and read again with each rebuild, not the outcome: the record of a sale, or
years of older history, may come days after the list. Pure functions, but for `read`.
"""

from __future__ import annotations

import json
import sqlite3
from bisect import bisect_left
from datetime import date, datetime, timezone
from functools import lru_cache

from api.services.auth_db import get_connection
from api.services.journal_two import timeutil, trading_days
from api.services.journal_two.broker.fill_match import ordinal

_DAY = 86400.0
#: by then the broker has sent the records of all that its list of holdings knew
_SETTLED = 4 * _DAY
#: a trade that had stood in the journal for longer than this when the lists began is not read anew because of one list
_STOOD = 1.5 * _DAY
#: lists older than this are only kept of stocks that were traded and of which there were shares nobody told of, and no more than so many of one
_KEPT, _MOST = 10 * _DAY, 60
#: brokers round parts of a share as they like
_SAME = 0.001
#: and prices, up to this part of them
_ABOUT = 0.003


@lru_cache(maxsize=4096)
def _settles(day: int) -> int:
    """The day on which a trade of that day settles: the next session."""
    return trading_days.next_session_after(date.fromordinal(day)).toordinal()


class Moves:
    """What the records say was bought (above 0) and sold of one stock, in its order: [(when, how many, and at what price without and with its
    fee, if they say)]."""

    def __init__(self, moves: list[tuple]):
        rows = sorted(((timeutil.place_in_day(when, 1), units, prices) for when, units, *prices in moves), key=lambda row: (row[0], row[1] < 0, row[1]))
        self.places = [(ordinal(day), no_moment, at) for (day, no_moment, at), *_ in rows]
        self.days = [day for day, _no_moment, _at in self.places]
        self.at = [None if no_moment else at for _day, no_moment, at in self.places]
        self.units = [units for _place, units, _prices in rows]
        self.prices = [prices for *_, prices in rows]
        self.sums = [0.0]
        for units in self.units:
            self.sums.append(self.sums[-1] + units)
        # The order in which the trades are built (fifo.py): without a clock a purchase is the first of its day and a sale the last.
        self.turns = sorted(range(len(rows)), key=lambda i: (
            self.days[i], 0 if self.at[i] is not None else 1 if self.units[i] < 0 else -1, self.at[i] or 0.0, self.units[i] < 0))
        self.held, self.most, self.since = [0.0], [0.0], None
        for i in self.turns:
            self.held.append(self.held[-1] + self.units[i])
            self.most.append(max(self.most[-1], -self.held[-1]))
            if self.since is None and self.held[-1] < -_SAME:
                self.since = self.days[i]

    def _known(self, when: str) -> tuple[int, list[int], list[int]]:
        """What the broker's list of that moment knew: (so many of the first of these, these too, and these perhaps). A list may be a day older
        than it says. Of a record that has the day alone nobody knows whether it was before or after a list of that day, and the day may be
        that of settlement, the next session: what was bought in the evening would count twice until then."""
        made, day = timeutil.instant(when), ordinal(timeutil.compute_trading_day_et(when))
        n = i = bisect_left(self.days, day - 1)
        sure, maybe = [], []
        while i < len(self.days) and self.days[i] <= day:
            if self.at[i] is not None and self.at[i] <= made - _DAY:
                sure.append(i)
            elif self.at[i] is None or self.at[i] <= made + 60:
                maybe.append(i)
            i += 1
        while i < len(self.days) and self.days[i] <= _settles(day):
            if self.at[i] is None:
                maybe.append(i)
            i += 1
        return n, sure, maybe

    def untold(self, listed: float, when: str) -> list[float]:
        """How many of `listed`, the broker's number of that moment, these do not account for (below 0: they say more than it). First as if it
        knew of all that it can have known, then of all but the last, all but the last two, ...

        Where it says "sold short", the sale may have been the first of its day and the purchase that ended it came after the list: of records
        without a clock nobody knows. (Until 2027-01-02 shares that an assigned call took in the night, bought back at 9:35, stood in the account
        as "Short 100" until the next night.)"""
        n, sure, maybe = self._known(when)
        out = [listed - self.sums[n] - sum(self.units[i] for i in sure + maybe)]
        for i in reversed(maybe):
            out.append(out[-1] + self.units[i])
        if listed < 0:
            left = out[0]
            for i in sorted((i for i in maybe if self.at[i] is None), key=lambda i: (self.days[i], self.units[i] > 0), reverse=True):
                left += self.units[i]
                out.append(left)
        return out

    def before(self, when: str | None) -> tuple[int, int]:
        """How many of these were before that moment (None: before all of them), those of its day that have no clock left out and counted in."""
        if when is None:
            return 0, 0
        day = ordinal(timeutil.compute_trading_day_et(when))
        n = bisect_left(self.places, (day, 0, timeutil.instant(when)))
        return n, n + bisect_left(self.days, day + 1) - bisect_left(self.places, (day, 1))

    def between(self, new: float, listed: float, first: str, last: str) -> tuple[str, str]:
        """The broker said `listed` from `first` to `last`, and by the last of these lists `new` is what the records do not account for: (the
        last night on which it was not, the first on which it was). What came yesterday would else have come at any time since the first."""
        start, end = timeutil.instant(first), timeutil.instant(last)
        a, b = (bisect_left(self.days, ordinal(timeutil.compute_trading_day_et(when)) + n) for when, n in ((first, -1), (last, 1)))
        for day in sorted({day + n for day in self.days[a:b] for n in (0, 1)}, reverse=True):
            night = f"{date.fromordinal(day)}T06:00:00+00:00"
            if start < timeutil.instant(night) < end:
                if not _among(new, _could(self.untold(listed, night), listed)):
                    return night, last
                last = night
        return first, last

    def shortage(self, when: str) -> tuple[float, int | None]:
        """(the most that was ever sold beyond what had been bought by then, the day on which that began). Of that day without what came after
        the moment: a list knows nothing of it."""
        last, made = ordinal(timeutil.compute_trading_day_et(when)), timeutil.instant(when) + 60
        n = bisect_left(self.days, last)
        held, most, since = self.held[n], self.most[n], self.since if self.since is not None and self.since < last else None
        for i in self.turns[n:bisect_left(self.days, last + 1)]:
            if self.at[i] is not None and self.at[i] > made:
                continue
            held += self.units[i]
            most = max(most, -held)
            if since is None and held < -_SAME:
                since = last
        return most, since

    def sold_by(self, when: str) -> bool:
        return any(units < 0 for units in self.units[:bisect_left(self.days, ordinal(timeutil.compute_trading_day_et(when)) + 1)])

    def costs(self, when: str, before: float, unknown: int) -> tuple[float, float] | None:
        """(the least, the most) that one of those held at that list can have cost, had so many been there before all of these: whichever of them
        the broker sells first, they were bought since the last time that none was held. `unknown`: that many of the last the list did not know
        yet. None: nobody can say, for some of those from before may be among them, or some that came without a price."""
        n, sure, maybe = self._known(when)
        known, held, prices, clear, day = {*range(n), *sure, *maybe[:len(maybe) - unknown]}, before, [], before <= _SAME, None
        for i in self.turns:
            if i not in known:
                continue
            if held <= _SAME and self.days[i] != day:
                prices, clear = [], True
            day, held = self.days[i], held + self.units[i]
            if held <= _SAME and self.at[i] is not None:
                prices, clear = [], True      # without a clock any of that day's purchases can be the one that is still held
            elif self.units[i] > 0:
                prices, clear = prices + self.prices[i], clear and bool(self.prices[i])
        return (min(prices), max(prices)) if clear and prices else None


def _among(level: float, could: list[float]) -> bool:
    return any(abs(level - n) <= _SAME for n in could)


def _could(untold: list[float], listed: float) -> list[float]:
    """Fewer than the records say: a sale that is not booked yet, or never. Only when the broker itself says "sold short" is it more than that."""
    return [n if n > 1e-6 or (n < -1e-6 and listed < 0) else 0.0 for n in untold]


def came(runs: list[list], moves: Moves, stood: bool = False) -> tuple[list[tuple[str | None, float, bool | None]], bool]:
    """([(after which list, or None: before all records; how many came, below 0: went; is that certain? None: they came by the first list, and
    nobody knows when)], do they explain the newest list?). `runs`: what the lists said of one stock: [[from, to, how many, their average
    cost], ...], the oldest first. `stood`: had a trade by which more was sold than had been bought long stood in the journal by the first?"""
    points = [(when, run[2]) for run in runs for when in dict.fromkeys(run[:2])]
    at = [timeutil.instant(when) for when, _units in points]
    open_ends = [moves.untold(units, when) for when, units in points]
    could = [_could(ends, units) for ends, (_when, units) in zip(open_ends, points)]
    (first, listed), average = points[0], runs[0][3] if len(runs[0]) > 3 else None
    most, _since = moves.shortage(first)

    def says(k: int, n: float, exactly: bool = False) -> bool:      # can so many be what that list knows and the records do not?
        if n < 0:
            return _among(n, open_ends[k]) or (points[k][1] >= 0 and any(end < n for end in open_ends[k]))
        return _among(n, open_ends[k] if exactly else could[k])

    def cost_so(n: float) -> bool | None:      # had so many been there before all records, can what is held have cost what the first list says?
        if not average or listed <= 0:
            return None
        fits = [None if costs is None else costs[0] * (1 - _ABOUT) - 0.01 <= average <= costs[1] * (1 + _ABOUT) + 0.01
                for costs in (moves.costs(first, n, unknown) for unknown, end in enumerate(could[0]) if abs(end - n) <= _SAME)]
        return True if any(fits) else None if None in fits else False

    def before_all(n: float) -> bool:
        """Were these of the first list there before all records? It is met exactly when as many were there as was sold beyond what had been
        bought. Otherwise it takes a short sale, and a purchase whose record is on its way (or one that is missing), or a list that is older
        than it says. The first is by far the likelier, unless the price says no. But what has stood in the journal for long is not turned
        round because of one list."""
        if n < 0:
            return not moves.sold_by(first)      # else trades that ended well would be read the wrong way round
        if most <= _SAME:
            return True      # it makes no difference to any trade
        for_days, price = any(t - at[0] >= _SETTLED and says(k, n) for k, t in enumerate(at)), cost_so(n)
        if stood:
            return for_days and price is not False
        return for_days or (n >= most - _SAME and price is not False)

    level, out = 0.0, []
    for i, (when, units) in enumerate(points):
        # Nought is met by every list that says fewer than the records do. That is no reason to give up a number below zero that is met by it too.
        exactly = level < 0

        def agree(n: float) -> int:      # how many of the next lists say so too
            return next((k for k in range(len(points) - i - 1) if not says(i + 1 + k, n, exactly)), len(points))
        # Of what the first list can mean, the number that leaves nothing sold of which there was none, unless it says just what the records do.
        whole = [] if i or abs(open_ends[i][0]) <= _SAME else [n for n in could[i] if n >= most - _SAME > 0 and before_all(n)]
        new = max(could[i], key=lambda n: (agree(n), n in whole, -could[i].index(n)))
        sure = new in whole
        if agree(level) >= agree(new) + sure if says(i, level) else not sure and any(
                says(k, level) and not any(says(k, n, exactly) for n in could[i]) and at[k] - at[i] < _SETTLED for k in range(i + 1, len(points))):
            continue      # nothing new, or one list that says something else than those before and after it
        # Two lists that follow on each other say another number each. Where they say the same, it is the ends of many nights that said so.
        after, begun = moves.between(new, units, points[i - 1][0], when) if i and points[i - 1][1] == units else (points[i - 1][0], when) if i else (None, when)
        certain = at[-1] - timeutil.instant(begun) >= _SETTLED
        if i and not certain and abs(new) < abs(level):
            continue      # fewer: the record of the sale is on its way
        if not i and not before_all(new):
            after = when
        if abs(new - level) > 1e-6:
            out.append((after, new - level, None if not i and after and new > 0 else certain))
        level = new
    return out, _among(level, open_ends[-1])


def _effect(runs: list[list], moves: Moves, stood: bool = False) -> tuple[dict, bool]:
    """`came`, as far as it matters to the trades: between two records it is all the same when."""
    changes, fits = came(runs, moves, stood)
    out: dict[tuple[int, int], float] = {}
    for after, units, _certain in changes:
        out[moves.before(after)] = out.get(moves.before(after), 0.0) + units
    return {place: round(units, 6) for place, units in out.items() if abs(units) > 1e-6}, fits


def _runs(seen: dict, stock: str) -> list[list]:
    return seen["stocks"].get(stock) or [[seen["first"], seen["last"], 0.0]]


def with_list(seen: dict | None, held: dict[str, float], when: str, costs: dict[str, float] | None = None) -> dict:
    """What is known of the lists, with this one: {first, last, stocks: {stock: runs}}. A stock without runs was in none of them. `costs`: the
    average of what is held, where the broker gives one."""
    held = {s: units for s, units in held.items() if abs(units) > 1e-9}

    def begins(s: str, units: float) -> list:
        return [when, when, units, *([costs[s]] if costs and costs.get(s) else [])]
    if not seen:
        return {"first": when, "last": when, "stocks": {s: [begins(s, units)] for s, units in held.items()}}
    stocks = {}
    for s in {*seen["stocks"], *held}:
        runs, units = [list(r) for r in _runs(seen, s)], held.get(s, 0.0)
        if abs(runs[-1][2] - units) <= 1e-9:
            runs[-1][1] = when
        else:
            runs.append(begins(s, units))
        stocks[s] = runs
    return {"first": seen["first"], "last": when, "stocks": stocks}


def _shortened(seen: dict, of: dict[str, Moves], stood: set[str] = frozenset()) -> dict:
    """Without the old lists that make no difference. Where there were shares nobody told of, any of them may make one on another night: when the
    list knows a sale whose record is on its way. (The number of a money fund is another one every night, and there are no records of it.)"""
    newest, stocks = timeutil.instant(seen["last"]), {}
    for s, runs in seen["stocks"].items():
        what, old = (of.get(s) or Moves([]), s in stood), [k for k, run in enumerate(runs[:-1]) if newest - timeutil.instant(run[1]) > _KEPT]
        now = _effect(runs, *what) if old else None
        for k in reversed(old):
            less = runs[:k] + runs[k + 1:]
            if (k and len(runs) > _MOST) if now[0] and s in of else _effect(less, *what) == now:
                runs = less
        if len(runs) > 1 or runs[0][2] or runs[0][0] != seen["first"]:      # else it was in none of them, all the time
            stocks[s] = runs
    return {**seen, "stocks": stocks}


def _stood(conn: sqlite3.Connection, user_id: str, j2_account_id: str, seen: dict, moves: dict[str, Moves]) -> set[str]:
    """The stocks of which the first list knows more than the records do, and in which the sale that was the first of more than had been bought
    had long stood in the journal as a short one by then."""
    began = {}
    for s, m in moves.items():
        when, _to, units, *_ = _runs(seen, s)[0]
        since = m.shortage(when)[1]
        if since is not None and any(n > _SAME for n in m.untold(units, when)):
            began[s] = since
    if not began:
        return set()
    long_ago = datetime.fromtimestamp(timeutil.instant(seen["first"]) - _STOOD, timezone.utc).isoformat()
    return {t["symbol"] for t in conn.execute("SELECT symbol, entry_date FROM j2_trades WHERE user_id = ? AND account_id = ? AND source = 'broker' "
                                              "AND side = 'Short' AND created_at < ?", (user_id, j2_account_id, long_ago))
            if began.get(t["symbol"]) == ordinal(timeutil.compute_trading_day_et(t["entry_date"]))}


def read(user_id: str, broker_account_id: str, movements: list[tuple], listed: tuple[dict[str, dict], str | None] | None = None,
         conn: sqlite3.Connection | None = None) -> tuple[list[dict], set[str] | None]:
    """(what came and went without a record, for fifo.reconstruct_trades; the stocks of which the newest list is explained by that and the
    records, None as long as no list is known).

    `movements`: [(stock, when, how many, below 0 for a sale, and at what price without and with its fee, if it had one)], all that the records
    say. `listed`: the broker's list, {stock: {units, average}} (balances.held_by_symbol), and when the broker made it, if it says so: it is
    kept."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        within = conn.in_transaction
        link = conn.execute("SELECT holdings_seen, j2_account_id FROM j2_broker_accounts WHERE id = ? AND user_id = ?",
                            (broker_account_id, user_id)).fetchone()
        seen = json.loads(link["holdings_seen"]) if link and link["holdings_seen"] else None
        if link is None or (seen is None and listed is None):
            return [], None
        of: dict[str, list] = {}
        for stock, *move in movements:
            of.setdefault(stock, []).append(move)
        moves, stood = {s: Moves(m) for s, m in of.items()}, None
        if listed is not None:
            held, made = {s: h["units"] for s, h in listed[0].items()}, listed[1]
            now = datetime.now(timezone.utc).isoformat()
            when = made if made and timeutil.instant(made) < timeutil.instant(now) else now
            if seen and timeutil.instant(when) <= timeutil.instant(seen["last"]):      # the list we know, or it says nothing new about its time
                same = all(abs(_runs(seen, s)[-1][2] - held.get(s, 0.0)) <= 1e-9 for s in {*seen["stocks"], *held})
                when = None if same else now
            if when:
                seen = with_list(seen, held, when, {s: round(h["average"], 4) for s, h in listed[0].items() if h["average"] and h["units"] > 0})
                stood = _stood(conn, user_id, link["j2_account_id"], seen, moves)
                seen = _shortened(seen, moves, stood)
                conn.execute("UPDATE j2_broker_accounts SET holdings_seen = ? WHERE id = ? AND user_id = ?",
                             (json.dumps(seen, separators=(",", ":")), broker_account_id, user_id))
                if not within:
                    conn.commit()
        if stood is None:
            stood = _stood(conn, user_id, link["j2_account_id"], seen, moves)
        out, explained = [], set()
        for s in sorted({*moves, *seen["stocks"]}):
            changes, fits = came(_runs(seen, s), moves.get(s) or Moves([]), s in stood)
            out += [{"row": 0, "symbol": s, "kind": "untold", "delta": units, "price": None, "date": after, "certain": certain}
                    for after, units, certain in changes]
            if fits:
                explained.add(s)
        return out, explained
    finally:
        if owned:
            conn.close()
