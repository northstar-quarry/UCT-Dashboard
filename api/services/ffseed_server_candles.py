"""A WRONG CANDLE OF A WIDER COPY TAKES THE SERVER'S PRICES (2026-12-31, chart speed; FFSEED_SERVER_CANDLES = 0 | dry | 1,
off by default).

WHY. A press paints the device's copy first and the server's answer a moment later: a candle that differs between the two
changes under the member's eyes. The wider list's packs are made of this worker's own rows, and its 30m and 1h of the
months up to 2026-12-08 hold candles that were never traded like that: the vendor's 15m of those days had prints its
minute files do not have. bars-api has made its 15m, 30m and 1h of those days again from its 5m since; this store has
not, and the night comparison (`pack_reconcile`) asks the vendor about the 300 largest names a run, never about a thin one.
Build 20261231T0243Z against the vendor's minute files, the newest 600 candles of each copy: 4,806 of 9,731 copies at 1h
and 3,146 at 30m hold at least one such candle (91 at 15m, 84 at 5m, 319 at 1m).

WHAT. Behind the short copies of a wider pack (`ffseed_short_copies`), each copy the list names is asked of the public door
once, by the page's own first read. A CANDLE THAT BOTH HOLD TAKES THE ANSWER'S PRICES AND VOLUME, AND NOTHING ELSE CHANGES:
no candle comes, none goes, the copy keeps its marks. So a server that holds less of the series, or lacks a candle, is no
reason against it (of 471 copies that differed on 12-31 the server's whole record would have been refused for 185).
Never touched: a candle the list says stays, a candle of a day after the list's last one (`until`), a copy a step before
this one took from the server, the main list's packs (`ffseed_served` is theirs).

THE LIST (`api/data/ffseed_server_candles.json`: tickers and times, no price and no volume)
  {"v": 1, "made": day, "until": day, "count": {tf: [copies, times]}, "tfs": {tf: {ticker: "" or "t0 d1 d2 ..."}}}
names a copy when, by the vendor's minute files, bars-api is right on more of its candles than the copy is. The times
behind a ticker are the candles that STAY AS THE COPY HAS THEM: there the server is further from those files than the copy.
t0 = the candle's start in minutes, d = the step to the next one, all in base 36. THE ORDER of a timeframe's tickers is the
order they are asked in: the copies with a wrong candle in the first view stand first, so what the seconds do not reach is
the least of it. ALL OR NOTHING: a list that is not there, cannot be read or does not hold what it says takes nothing, and
the build's line says why.

REFUSED, and the copy stays as it was: `scale` (somewhere along the copy the two are not on one price scale: in 25 candles
in a row that both hold, the middle one of the closes' ratios is off by more than CLOSE_TOL), `basis` (a known split does
not show), `known_wrong` (the known-wrong list names a bar of the result), `no_common_candle`, `same` (nothing to change),
and the reasons of the read (`ffseed_left_out.Reads`).

⛔ IT LASTS ONE BUILD. Every build starts from this worker's own rows again. The reads of a pack stand before its upload and
those of every pack before `latest.json`, so the whole build is out later by what they take (one read a copy, at most
FFSEED_SERVER_CANDLES_BUDGET_S seconds a build, of which each pack has its share by the number of its listed copies, and
what the packs before it left): meant for a build that has the time (a weekend's), off on a trading night.

⛔ THE ONE WRITER keeps off these copies (`one_writer.server_names`): it never gives bars-api this worker's rows of a ticker
the list names, in the build that used it nor for the days in which the next build differs from it.

WAY BACK: FFSEED_SERVER_CANDLES=0 (or no list): the next build is the worker's own rows, as before this module.
"""
from __future__ import annotations

import contextlib
import json
import logging
import os
import re
import threading
from datetime import date, datetime, timedelta
from functools import lru_cache
from typing import Dict, FrozenSet, Iterable, List, Optional, Tuple

from api.services import ffseed_format as fmt, ffseed_left_out as lo, ffseed_served as served

log = logging.getLogger(__name__)

ENV = "FFSEED_SERVER_CANDLES"
#: (docs/feature_flags.json) the default and the values
SERVER_CANDLES_MODE_FLAGS = {"FFSEED_SERVER_CANDLES": ("0", ("0", "dry", "1"))}
BUDGET_S = 2400                     # the longest these reads may take in one build, in all (FFSEED_SERVER_CANDLES_BUDGET_S)
PATH = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data", "ffseed_server_candles.json")
TFS = ("1", "5", "15", "30", "60")
BLOCK = 25                          # so many candles in a row are one look at the price scale
_TICKER = re.compile(r"[A-Z0-9.\-]+$")


def mode() -> str:
    """"off" (the default), "dry" (all of it, and the pack stays as it is) or "on". Only the exact values arm it."""
    v = os.environ.get(ENV, SERVER_CANDLES_MODE_FLAGS[ENV][0]).strip().lower()
    return {"1": "on", "dry": "dry"}.get(v, "off")


def budget_s() -> float:
    return lo._number("FFSEED_SERVER_CANDLES_BUDGET_S", BUDGET_S)


# ---- the list ------------------------------------------------------------------------------------------------

def times(text: str) -> List[int]:
    """The candle starts (unix s) behind one ticker. ValueError when they are not rising times on whole minutes."""
    out, t = [], 0
    for i, x in enumerate(text.split()):
        step = int(x, 36)
        if step <= 0:
            raise ValueError(f"step {i} is {step}")
        t += step
        out.append(t * 60)
    return out


@lru_cache(maxsize=2)
def _load(path: str) -> dict:
    """The list, every entry of it checked. Raises when any part of it is not what it says."""
    from zoneinfo import ZoneInfo
    with open(path, encoding="ascii") as fh:
        got = json.load(fh)
    if got["v"] != 1:
        raise ValueError(f"version {got['v']!r}")
    after = date.fromisoformat(got["until"]) + timedelta(days=1)
    end = int(datetime(after.year, after.month, after.day, tzinfo=ZoneInfo("America/New_York")).timestamp())
    for tf, names in got["tfs"].items():
        if tf not in TFS:
            raise ValueError(f"timeframe {tf!r}")
        n = 0
        for sym, text in names.items():
            stay = times(text)
            if not _TICKER.match(sym) or (stay and stay[-1] >= end):
                raise ValueError(f"tf={tf} {sym!r}: no ticker, or a time behind the last day")
            n += len(stay)
        if [len(names), n] != list(got["count"][tf]):
            raise ValueError(f"tf={tf}: {len(names)} copies and {n} times, it says {got['count'][tf]}")
    return {"made": str(got["made"]), "end": end, "tfs": got["tfs"], "copies": sum(len(x) for x in got["tfs"].values())}


def names(key: str) -> FrozenSet[str]:
    """The tickers the list names for the pack `key` (`ext/60`); none for a pack of the main list."""
    return frozenset(_load(PATH)["tfs"].get(served.tf_of(key)) or ()) if served.is_ext(key) else frozenset()


# ---- one copy ------------------------------------------------------------------------------------------------

def off_scale(both: List[Tuple[dict, dict]]) -> bool:
    """Are the copy and the answer on two price scales anywhere along `both` (each candle of the two, oldest first)?"""
    for i in range(0, len(both), BLOCK):
        part = both[max(0, min(i, len(both) - BLOCK)):][:BLOCK]          # (the last look has as many candles as the others)
        ratios = sorted(float(b["c"]) / float(a["c"]) for a, b in part if a["c"])
        if not ratios or served._close_apart(ratios[len(ratios) // 2], 1.0):
            return True
    return False


def mended(mine: List[dict], answer: list, tf: str, end: int, stay: Iterable[int]) -> Tuple[List[dict], List[Tuple[dict, dict]]]:
    """(the copy `mine` with the answer's row in the place of each candle that both hold, those pairs): not from `end` on,
    and not the candles `stay`."""
    stay = frozenset(stay)
    theirs = {b["t"]: b for b in served._clean(answer, tf) if b["t"] < end and b["t"] not in stay}
    return [theirs.get(b["t"], b) for b in mine], [(b, theirs[b["t"]]) for b in mine if b["t"] in theirs]


def changed(a: dict, b: dict) -> bool:
    return any(a[k] != b[k] for k in "ohlcv")


def same_candles_fault(old: bytes, tr: dict, new: bytes, syms: Iterable[str]) -> Optional[str]:
    """Why the records of `syms` in the pack `new` do not hold the very candles they held in `old` (its trailer: `tr`), by
    time, or None. Read from the final bytes."""
    after = fmt.read_trailer(new)
    for sym in syms:
        a, b = fmt.decode_symbol_fast(old, tr, sym), fmt.decode_symbol_fast(new, after, sym)
        if a["t"].tolist() != b["t"].tolist():
            return f"{sym}: a candle came or went"
    return None


class Run(lo.Run):
    """One build's listed copies: the left-out names' step (`ffseed_left_out.Run`) on copies the pack holds. A record is
    encoded as soon as it is judged: thousands of them are never in memory as rows."""
    TAG = "ffseed-server-candles"
    THREADS = 4
    LAST = ("listed", "asked", "taken", "candles", "refused", "result")

    def __init__(self, asof: date, build: str, keys: Iterable[str], store_only: Iterable[str] = (), *, how: str, **kw):
        self.list = {"made": None, "end": 0, "tfs": {}, "copies": 0}
        try:
            self.list = _load(PATH)
        except Exception as e:  # noqa: BLE001 - never sinks a build: nothing is taken, and it is said
            log.warning("[%s] %s build=%s: NOTHING is taken, the list was not used (%s)", self.TAG, how, build,
                        f"{type(e).__name__}: {e}"[:200])
        rule = lo.Rule(lo._first_read, self._judge)
        super().__init__(asof, build, {k: [] for k in keys}, store_only, how=how,
                         rule_of={f"{served.EXT}/{tf}": rule for tf in self.list["tfs"]}, **kw)
        self._secs = self.budget = budget_s()
        self._names = self.list["copies"]
        #: the packs still to come, each with its listed copies: what is left of the seconds is shared by these numbers
        self._ahead = {k: len(names(k)) for k in keys if self.rule(k) is not None}
        self._n: Dict[str, int] = {}                  # {ticker: its candles that change}, of the pack in hand

    def _judge(self, ctx: lo.Ctx, sym: str, payloads: List[dict]):
        """The copy of `sym` with the server's candles in it, or why it stays as it is (the module doc)."""
        from api.services import ffseed
        j, tf = payloads[0], ctx.frame
        if j.get("filling") is True:
            return lo.Later("filling")
        mine = ctx.copy(sym)
        rows, both = mended(mine, j["bars"], tf, self.list["end"], times(self.list["tfs"][tf][sym]))
        if not both:
            return "no_common_candle"
        n = sum(changed(a, b) for a, b in both)
        if not n:
            return "same"
        if off_scale(both):
            return "scale"
        if ffseed.unapplied_splits(sym, rows):
            return "basis"
        if served.known_wrong(sym, tf, rows):
            return "known_wrong"
        self._n[sym] = n
        return lo.Take(rows, ctx.marks(sym))

    def _fill(self, key: str, data: bytes, stats: dict, one_source) -> Tuple[bytes, dict, FrozenSet[str]]:
        same = (data, stats, frozenset())
        rule = self.rule(key)
        if rule is None:
            return same
        tr = fmt.read_trailer(data)
        tf, depth = tr["tf"], int(tr["depth"])
        if tf != served.tf_of(key):
            self.report[key] = {"result": f"not taken: a pack of {tf} that is not this key's"}
            return same
        ctx = lo.Ctx(self.asof, key, depth, lake=self._lake)
        ctx.copy = lambda sym: fmt.read_served(data, sym, tr)
        ctx.marks = lambda sym: {k: box[sym] if isinstance(box, dict) else True
                                 for k in served._MARKS for box in (tr.get(k) or (),) if sym in box}
        was = stats.get("left_out") or {"taken": 0, "whole": 0, "lake": 0, "names": []}
        no = self._store_only | {str(s).upper() for s in was["names"]}        # (a step before took these from the server)
        ask = [s for s in self.list["tfs"][tf] if s in tr["symbols"] and s.upper() not in no]    # (in the list's order)
        listed = sum(self._ahead.values())                                   # (this pack's and those still to come)
        secs = self._secs * self._ahead.pop(key, 0) / max(1, listed)
        donor = fmt.PackBuilder(tf, asof=tr["asof"], build=tr["build"], depth=depth, comp=tr["comp"],
                                whole=tr.get("whole") is True)
        judged: Dict[str, bytes] = {}
        marks: Dict[str, dict] = {}
        why: Dict[str, List[str]] = {}
        candles, lock, self._n = [0], threading.Lock(), {}

        def put(sym: str, take: lo.Take) -> None:
            with lock:
                fault = lo._put(donor, sym, take)
                if fault is None:
                    judged[sym], marks[sym] = served._digest(take.rows, tf), take.marks
                    candles[0] += self._n[sym]
                else:
                    why.setdefault(fault, []).append(sym)
        got = lo.read_judge(key, ask, ctx, rule, budget_s=secs, cap=self._names,
                            reads=self._reads, threads=self.THREADS, on_take=put,
                            front=getattr(getattr(one_source, "reader", None), "front", None) or contextlib.nullcontext)
        self.reads_s += got.n["secs"]
        self._secs = max(0.0, self._secs - got.n["secs"])
        for sym, g in got.items():
            if g is not True:
                why.setdefault(str(g), []).append(sym)
        self.report[key] = {
            "listed": len(ask), "asked": int(got.n["asked"]), "taken": len(judged), "candles": candles[0],
            "refused": {k: len(v) for k, v in sorted(why.items())},
            "examples": {k: v[:lo.EXAMPLES] for k, v in sorted(why.items())},
            "secs": got.n["secs"], "gets": int(got.n["gets"]), "fetches": int(got.n["fetches"]), "again": int(got.n["again"])}
        if not judged:
            return self._say(key, "nothing to change", same)
        new = fmt.splice(data, donor.finish(), judged)
        fault = lo.added_fault(data, new, judged, marks, judged) or same_candles_fault(data, tr, new, judged)
        if fault:
            return self._say(key, f"NOT changed: {fault}", same)
        if self.dry:
            return self._say(key, "dry: nothing is changed", same)
        # (every count of the pack stands: no candle came or went. The box is read by the one writer, `server_names`; the
        # tickers are the list's: thousands of them stay out of the manifest)
        st = dict(stats, left_out=dict(was, server_candles={"list": self.list["made"], "copies": len(judged),
                                                            "candles": candles[0]}))
        return self._say(key, "changed", (new, st, frozenset(s.upper() for s in judged)))
