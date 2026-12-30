"""Shares of which the broker's records do not tell where they came from.

The records begin some day, and the account did years before. What was held then is sold one day, and the records say "sold ten" of a stock that
was never bought: a short sale, as far as they go. The next purchase then closed that short, the next sale opened another one, and every later
trade in the stock stood upside down (until 2026-12-30). The same with shares that came without a purchase: given by the broker, moved over from
elsewhere, born of a split or a merger nobody booked.

The broker's list of holdings tells. What it names, less what the records account for by then, is what nobody told of. A sale takes from the
purchases we know first, then from those, and only then it is a short one (fifo.py). So nothing changes where the records explain it all.

What the lists said is kept (`j2_broker_accounts.holdings_seen`), and read again with each rebuild, not the outcome: the record of a sale, or
years of older history, may come days after the list. Pure functions, but for `read`.
"""

from __future__ import annotations

import json
import sqlite3
from bisect import bisect_left
from datetime import datetime, timezone

from api.services.auth_db import get_connection
from api.services.journal_two import timeutil
from api.services.journal_two.broker.fill_match import ordinal

_DAY = 86400.0
#: by then the broker has sent the records of all that its list of holdings knew
_SETTLED = 4 * _DAY
#: lists older than this are only kept as far as something would read differently without them, and no more than so many of one stock
_KEPT, _MOST = 10 * _DAY, 60
#: brokers round parts of a share as they like
_SAME = 0.001


class Moves:
    """What the records say was bought (above 0) and sold of one stock, in its order: [(when, how many)]."""

    def __init__(self, moves: list[tuple[str, float]]):
        rows = sorted((timeutil.place_in_day(when, 1), units) for when, units in moves)
        self.places = [(ordinal(day), no_moment, at) for (day, no_moment, at), _units in rows]
        self.days = [day for day, _no_moment, _at in self.places]
        self.at = [None if no_moment else at for _day, no_moment, at in self.places]
        self.units = [units for _place, units in rows]
        self.sums = [0.0]
        for units in self.units:
            self.sums.append(self.sums[-1] + units)

    def untold(self, listed: float, when: str) -> list[float]:
        """How many of `listed`, the broker's number of that moment, these do not account for (below 0: they say more than it). First as if it
        knew of all that was done before, then of all but the last, all but the last two, ...: a broker's list may be a day older than it says,
        and of a record that has the day alone nobody knows whether it was before or after a list of that day."""
        made, day = timeutil.instant(when), ordinal(timeutil.compute_trading_day_et(when))
        i = bisect_left(self.days, day - 1)
        known, maybe = self.sums[i], []
        while i < len(self.days) and self.days[i] <= day:
            if self.at[i] is not None and self.at[i] <= made - _DAY:
                known += self.units[i]
            elif self.at[i] is None or self.at[i] <= made + 60:
                maybe.append(self.units[i])
            i += 1
        out = [listed - known - sum(maybe)]
        for units in reversed(maybe):
            out.append(out[-1] + units)
        return out

    def before(self, when: str | None) -> tuple[int, int]:
        """How many of these were before that moment (None: before all of them), those of its day that have no clock left out and counted in."""
        if when is None:
            return 0, 0
        day = ordinal(timeutil.compute_trading_day_et(when))
        n = bisect_left(self.places, (day, 0, timeutil.instant(when)))
        return n, n + bisect_left(self.days, day + 1) - bisect_left(self.places, (day, 1))

    def deepest(self, when: str) -> float:
        """The most that was ever sold beyond what had been bought, by then."""
        i = bisect_left(self.days, ordinal(timeutil.compute_trading_day_et(when)) + 1)
        return -min(self.sums[:i + 1])


def _among(level: float, could: list[float]) -> bool:
    return any(abs(level - n) <= _SAME for n in could)


def came(runs: list[list], moves: Moves) -> tuple[list[tuple[str | None, float, bool]], bool]:
    """([(after which list, or None: before all records; how many came, below 0: went; is that certain?)], do they explain the newest list?).
    `runs`: what the lists said of one stock: [[from, to, how many], ...], the oldest first."""
    points = [(when, units) for first, last, units in runs for when in dict.fromkeys((first, last))]
    at = [timeutil.instant(when) for when, _units in points]
    open_ends = [moves.untold(units, when) for when, units in points]
    # Fewer than the records say: a sale that is not booked yet, or never. Only when the broker itself says "sold short" is it more than that.
    could = [[n if n > 1e-6 or (n < -1e-6 and units < 0) else 0.0 for n in ends] for ends, (_when, units) in zip(open_ends, points)]
    level, out = 0.0, []
    for i, (when, _units) in enumerate(points):
        def agree(n: float) -> int:      # how many of the next lists say so too
            return next((k for k, c in enumerate(could[i + 1:]) if not _among(n, c)), len(points))
        new = max(could[i], key=lambda n: (agree(n), -could[i].index(n)))
        # More was sold than had been bought, and the first list is met exactly when so many were there before. Otherwise it takes a short sale,
        # and a list that is older than it says, or a record that is missing. The next list will tell; until then the simple reading holds.
        sure = not i and could[i][0] >= moves.deepest(when) - _SAME > 0
        if agree(level) >= agree(new) + sure if _among(level, could[i]) else any(
                _among(level, c) and not any(_among(n, c) for n in could[i]) and t - at[i] < _SETTLED for t, c in zip(at[i + 1:], could[i + 1:])):
            continue      # nothing new, or one list that says something else than those before and after it
        certain = at[-1] - at[i] >= _SETTLED
        if i and not certain and abs(new) < abs(level):
            continue      # fewer: the record of the sale is on its way
        # The first list of a new link may know a purchase of which the record is on its way too. Then these were not there before all records,
        # and a real short sale of last year is not to be explained by them.
        after = points[i - 1][0] if i else (when if not certain and 0 < new < moves.deepest(when) - _SAME else None)
        if abs(new - level) > 1e-6:
            out.append((after, new - level, certain))
        level = new
    return out, _among(level, open_ends[-1])


def _effect(runs: list[list], moves: Moves) -> tuple[dict, bool]:
    """`came`, as far as it matters to the trades: between two records it is all the same when."""
    changes, fits = came(runs, moves)
    out: dict[tuple[int, int], float] = {}
    for after, units, _certain in changes:
        out[moves.before(after)] = out.get(moves.before(after), 0.0) + units
    return {place: round(units, 6) for place, units in out.items() if abs(units) > 1e-6}, fits


def _runs(seen: dict, stock: str) -> list[list]:
    return seen["stocks"].get(stock) or [[seen["first"], seen["last"], 0.0]]


def with_list(seen: dict | None, held: dict[str, float], when: str) -> dict:
    """What is known of the lists, with this one: {first, last, stocks: {stock: runs}}. A stock without runs was in none of them."""
    held = {s: units for s, units in held.items() if abs(units) > 1e-9}
    if not seen:
        return {"first": when, "last": when, "stocks": {s: [[when, when, units]] for s, units in held.items()}}
    stocks = {}
    for s in {*seen["stocks"], *held}:
        runs, units = [list(r) for r in _runs(seen, s)], held.get(s, 0.0)
        if abs(runs[-1][2] - units) <= 1e-9:
            runs[-1][1] = when
        else:
            runs.append([when, when, units])
        stocks[s] = runs
    return {"first": seen["first"], "last": when, "stocks": stocks}


def _shortened(seen: dict, of: dict[str, Moves]) -> dict:
    """Without the old lists that make no difference. (The number of a money fund is another one every night, and no record says why.)"""
    newest, stocks = timeutil.instant(seen["last"]), {}
    for s, runs in seen["stocks"].items():
        moves = of.get(s) or Moves([])
        for k in range(len(runs) - 2, -1, -1):
            if newest - timeutil.instant(runs[k][1]) <= _KEPT:
                continue
            less = runs[:k] + runs[k + 1:]
            if (k and len(runs) > _MOST) or _effect(less, moves) == _effect(runs, moves):
                runs = less
        if len(runs) > 1 or runs[0][2] or _effect(runs, moves) != _effect([[seen["first"], seen["last"], 0.0]], moves):
            stocks[s] = runs
    return {**seen, "stocks": stocks}


def read(user_id: str, broker_account_id: str, movements: list[tuple[str, str, float]], listed: tuple[dict[str, float], str | None] | None = None,
         conn: sqlite3.Connection | None = None) -> tuple[list[dict], set[str] | None]:
    """(what came and went without a record, for fifo.reconstruct_trades; the stocks of which the newest list is explained by that and the
    records, None as long as no list is known).

    `movements`: [(stock, when, how many, below 0 for a sale)], all that the records say. `listed`: the broker's list, {stock: how many}, and
    when the broker made it, if it says so: it is kept."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        within = conn.in_transaction
        link = conn.execute("SELECT holdings_seen FROM j2_broker_accounts WHERE id = ? AND user_id = ?", (broker_account_id, user_id)).fetchone()
        seen = json.loads(link["holdings_seen"]) if link and link["holdings_seen"] else None
        if link is None or (seen is None and listed is None):
            return [], None
        of: dict[str, list] = {}
        for stock, when, units in movements:
            of.setdefault(stock, []).append((when, units))
        moves = {s: Moves(m) for s, m in of.items()}
        if listed is not None:
            held, made = listed
            now = datetime.now(timezone.utc).isoformat()
            when = made if made and timeutil.instant(made) < timeutil.instant(now) else now
            if seen and timeutil.instant(when) <= timeutil.instant(seen["last"]):      # the list we know, or it says nothing new about its time
                same = all(abs(_runs(seen, s)[-1][2] - held.get(s, 0.0)) <= 1e-9 for s in {*seen["stocks"], *held})
                when = None if same else now
            if when:
                seen = _shortened(with_list(seen, held, when), moves)
                conn.execute("UPDATE j2_broker_accounts SET holdings_seen = ? WHERE id = ? AND user_id = ?",
                             (json.dumps(seen, separators=(",", ":")), broker_account_id, user_id))
                if not within:
                    conn.commit()
        out, explained = [], set()
        for s in sorted({*moves, *seen["stocks"]}):
            changes, fits = came(_runs(seen, s), moves.get(s) or Moves([]))
            out += [{"row": 0, "symbol": s, "kind": "untold", "delta": units, "price": None, "date": after, "certain": certain}
                    for after, units, certain in changes]
            if fits:
                explained.add(s)
        return out, explained
    finally:
        if owned:
            conn.close()
