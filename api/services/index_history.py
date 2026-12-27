"""WHO WAS IN AN INDEX ON A PAST DAY (owner 2026-12-26, breadth for scripts): the S&P 500, the Nasdaq 100 and the Dow.

Two things UCT already holds, put together:

  * today's members: the screener's nightly flags (`index_sp500` …), the same ones a Monitor column over an index reads;
  * every recorded change (`index_changes`: date, added, removed).

Today's list walked back through the changes is the list on any past day. `payload()` is what the website hands the
breadth runner; `Walk` is the runner's side.

A CHANGE RECORD SPELLS A COMPANY BY ITS LATEST TICKER (Facebook is META in 2013). `api/data/index_member_tickers.json`
holds the ticker each renamed member traded under before, proven from the daily files. Measured on every tenth session
since 2008: 99.4% or more of the S&P 500's members are found on every day (99.9% on average), the Dow's all of them.
A day on which fewer than `MATCHED_MIN` are found has no value at all.
"""
from __future__ import annotations

import bisect
import json
from pathlib import Path
from typing import Optional

#: Our universe id → `index_changes`' name for it.
INDEXES = {"sp500": "sp500", "ndx": "nasdaq100", "dow": "dow"}
#: A day's list is used only when at least this share of it is found among the stocks that traded.
MATCHED_MIN = 0.97
#: Fewest members a current list may have to be believed (a half-loaded screener table is not an index).
LEAST = {"sp500": 480, "ndx": 95, "dow": 29}


_TICKERS_PATH = Path(__file__).resolve().parents[1] / "data" / "index_member_tickers.json"
_tickers: Optional[dict] = None


def norm(t) -> str:
    return str(t or "").replace("-", ".").replace("/", ".").upper()


def ticker_on(t: str, d: str) -> str:
    """The ticker the member now spelled `t` traded under on day d."""
    global _tickers
    if _tickers is None:
        _tickers = json.loads(_TICKERS_PATH.read_text(encoding="utf-8"))["tickers"]
    for old, until in _tickers.get(t) or ():
        if d < until:
            return old
    return t


def payload() -> dict:
    """{"sp500": {"now": [tickers], "changes": [[date, added, removed], …]}, …}: the website's side. An index whose
    list or changes are not held is left out (the runner then leaves its days blank, never guesses)."""
    from api.services import breadth_custom as bc
    from api.services import index_changes
    held = index_changes.held_rows()
    rows = (bc._static_meta() or {}).get("rows") or {}
    out = {}
    for u, name in INDEXES.items():
        col = bc._INDEX_COLUMN[u]
        now = sorted(norm(t) for t, r in rows.items() if r.get(col) in (1, True, "1", "true", "True"))
        changes = [[c["date"], (c.get("added") or {}).get("sym"), (c.get("removed") or {}).get("sym")]
                   for c in held.get(name) or []]
        if len(now) >= LEAST[u] and changes:
            out[u] = {"now": now, "changes": changes}
    return out


class Walk:
    """One index, any past day. `lists` = its `payload` entry (None = unknown: every day is None)."""

    def __init__(self, lists: Optional[dict]):
        self._days: list = []                     # ascending dates from which each list held
        self._sets: list = []
        if not lists or not lists.get("now"):
            return
        cur = {norm(t) for t in lists["now"]}
        by_day: dict = {}
        for d, added, removed in lists.get("changes") or []:
            by_day.setdefault(d, []).append((norm(added) if added else None, norm(removed) if removed else None))
        days, sets = [], []
        for d in sorted(by_day, reverse=True):    # the list from d on, then the one before it
            days.append(d)
            sets.append(frozenset(cur))
            for added, removed in by_day[d]:
                cur.discard(added)
            for added, removed in by_day[d]:
                if removed:
                    cur.add(removed)
        # before the oldest recorded change nothing is known: a list is only as old as its record
        self._days, self._sets = days[::-1], sets[::-1]

    def listed(self, d: str) -> Optional[frozenset]:
        i = bisect.bisect_right(self._days, d) - 1
        return self._sets[i] if i >= 0 else None

    def members(self, d: str, traded) -> Optional[set]:
        """The members on d as the tickers that traded that day; None when d is not known well enough."""
        want = self.listed(d)
        if not want:
            return None
        out = {x for x in (ticker_on(t, d) for t in want) if x in traded}
        return out if len(out) >= MATCHED_MIN * len(want) else None
