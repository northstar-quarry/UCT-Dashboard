"""The numbers of a stock that no table holds: worked out from the rows as they are now. `on_lists` (how many of the ready-made
lists it is on) and `its_group` (how the stocks of its group move today). Here is what both are made of.

A RULE about such a number is answered with the names of the stocks that pass it, so it holds in every place that builds a
WHERE. ONE ANSWER serves everybody while the data has not moved (`query._snapshot_stamp`, the key the menu's counts use): one
thread works it out, and the others that ask meanwhile get its answer.
"""
from __future__ import annotations

import copy
import threading
import time

#: How long an answer is kept while the data has not moved (the takeovers left out can change without it).
KEEP_S = 60.0

#: {op: (the numbers it needs, does n pass)}
_OPS = {
    "gte": (("min",), lambda n, f: n >= f["min"]), "gt": (("min",), lambda n, f: n > f["min"]),
    "lte": (("max",), lambda n, f: n <= f["max"]), "lt": (("max",), lambda n, f: n < f["max"]),
    "between": (("min", "max"), lambda n, f: f["min"] <= n <= f["max"]), "eq": (("value",), lambda n, f: n == f["value"]),
}


def holds(rule, field):
    """`n -> bool` for one rule of a screen (`{"key": ..., "op": "gte", "min": 4}`) about `field`, or a sentence a member can read."""
    need, test = _OPS.get(rule.get("op"), ((), None))
    if test is None:
        raise ValueError(f"bad op {rule.get('op')} for {field['key']}")
    if any(isinstance(rule.get(k), bool) or not isinstance(rule.get(k), (int, float)) for k in need):
        raise ValueError(f"{field['label']} needs a number.")
    return lambda n: test(n, rule)


def plain(overlay):
    """The live values and nothing of the screen that asks: not the one pattern it is about, nor its extended hours, nor these
    numbers themselves. One answer then serves every member."""
    own = copy.copy(overlay)
    own.own_pivot = own.lists = own.groups = None
    own.pm_on, own.pm_params = False, []
    return own


class Kept:
    """The last answer of one of them, with the data it was worked out from. ⛔ Never changed by a caller: it is the kept one."""

    def __init__(self, work_out):
        self._work_out, self._last, self._one_at_a_time = work_out, None, threading.Lock()

    def _still(self, stamp):
        last = self._last
        return last[2] if last and last[0] == stamp and time.monotonic() - last[1] < KEEP_S else None

    def now(self, conn, overlay):
        from . import query, snapshot_db
        if conn is None:
            with snapshot_db.connect() as own:
                return self.now(own, overlay)
        overlay = plain(overlay)
        stamp = query._snapshot_stamp(conn, overlay)
        if stamp is None:
            return self._work_out(conn, overlay)
        got = self._still(stamp)
        if got is None:
            with self._one_at_a_time:
                got = self._still(stamp)
                if got is None:
                    got = self._work_out(conn, overlay)
                    self._last = (stamp, time.monotonic(), got)
        return got

    def forget(self):
        """For tests: the next question is worked out again."""
        self._last = None
