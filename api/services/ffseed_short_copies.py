"""A SHORT COPY NOBODY CALLS WHOLE IS MADE FROM THE SERVER'S OWN ANSWER (2026-12-30, chart speed; FFSEED_SHORT_COPIES, off
by default).

WHY. A press paints at once from a device copy of COVER_ROWS regular rows, or from a shorter one its pack names whole
(`rth_whole`: nothing older exists). The worker names a copy by its own requests alone (`ffseed_intraday.whole_series`; at
1m `ffseed_onemin_depth.whole_names`). Where those reached less far back than the server's, a copy stays short and unnamed,
and the press waits for the network. Build 20261229T0754Z held 6,958 such copies: 4,057 of 1m, 98 of 5m, 811 of 15m, 906 of 30m
and 1,086 of 60m. Most of them are thin names of which nothing older exists at all.

WHAT (`judge`). Behind the left-out names of an intraday pack, main and ext, each such copy is asked of the public door
and judged as they are (`ffseed_left_out.intraday`: the same reads, the same second cut, the same check of the final
bytes). The record becomes the server's answer where the page would paint that at once:
  * at least COVER_ROWS regular rows, or
  * fewer, where NOTHING OLDER EXISTS, ON THE SERVER OR IN THE LAKE: `held_from` says the answer was not cut, and the history
    lake holds no older piece. Such a record is marked `rth_whole`.
  * FFSEED_SHORT_COPIES=lake: also with the history lake's older rows below the answer's, as the page joins them.
NO CANDLE EVER LEAVES A PACK HERE. Three reasons of its own refuse a record: `pack_older`, the pack's copy starts before it
does; `behind`, it ends before the copy does; `lacks_bar`, it lacks a candle the copy has in between (the one-source step's
word, `ffseed_served`; 81 of 471 answers on 2026-12-30, most of them where the lake has no candle of an hour with a handful
of shares). Taken all the same, 31 of those charts would have ended with fewer candles than they have today. A refused
copy, and one not reached, stays the worker's: short, unnamed, and the press waits as it does today.

⛔ THE MARK LIVES ONE BUILD. It says what the server and the lake held when they were asked. Every build starts from the
worker's own copies, which do not carry it, and asks again; a rebuild of the same session too: nothing is written down and
nothing is taken over (`CARRIES`). So once a gap is filled on the server, or its history gets deeper, the next build's
answer says so, and no copy calls itself whole on an earlier night's word.

HOW MANY. The most traded first, at most FFSEED_SHORT_COPIES_MAX a pack (so the 1m, the first pack and by far the largest
group, does not take the others' time) and FFSEED_SHORT_COPIES_BUDGET_S seconds of reading a build. THREADS reads are in
flight, all through the left-out names' own `Reads`: its pace, the vendor's pace, its pauses, its breaker, its market hours.
The packs FFSEED_LEFT_OUT_PACKS names are the packs of both.
⛔ The reads of a pack stand before its upload, and those of every pack before `latest.json`: the whole build is out later by
what they take. Meant for a build that has the time (a weekend's); on a trading night leave it off, or its budget small.

THE LINE of a pack: `short`, the copies in question; `taken`, of which `covers` have COVER_ROWS rows and `whole` nothing older
(`lake`: with the lake's rows below); `refused`, by reason. `dry` prints the same and adds nothing.

⛔ The rows of a taken record are the server's: the manifest names it under `left_out`, and the one writer never publishes this
worker's own rows of it (`one_writer.packed_symbols`).
"""
from __future__ import annotations

import os
from datetime import date
from typing import Dict, Iterable, List, Set

from api.services import ffseed_format as fmt, ffseed_left_out as lo, ffseed_served as served

ENV = "FFSEED_SHORT_COPIES"
#: (docs/feature_flags.json) the default and the values
SHORT_COPIES_MODE_FLAGS = {"FFSEED_SHORT_COPIES": ("0", ("0", "dry", "1", "lake"))}
BUDGET_S = 1200                     # the longest these reads may take in one build, in all (FFSEED_SHORT_COPIES_BUDGET_S)
MAX = 500                           # the copies asked of one pack (FFSEED_SHORT_COPIES_MAX)
_BARS = fmt.ENTRY_FIELDS.index("bars")


def mode() -> str:
    """"off" (the default), "dry", "on" (`1`: the server's rows alone) or "lake" (the lake's rows below them too), as
    `ffseed_left_out.mode`. Only the exact values arm it."""
    v = os.environ.get(ENV, SHORT_COPIES_MODE_FLAGS[ENV][0]).strip().lower()
    return {"1": "on", "lake": "lake", "dry": "dry"}.get(v, "off")


def budget_s() -> float:
    return lo._number("FFSEED_SHORT_COPIES_BUDGET_S", BUDGET_S)


def names_max() -> int:
    return int(lo._number("FFSEED_SHORT_COPIES_MAX", MAX))


def short(ctx: lo.Ctx, data: bytes, tr: dict) -> Set[str]:
    """The names of the intraday pack `data` whose copy makes a press wait: fewer than COVER_ROWS rows, and not named whole.
    `ctx.copy(sym)` gives `judge` the pack's own bars of one."""
    named = frozenset(tr.get("rth_whole") or ())
    ctx.copy = lambda sym: fmt.read_served(data, sym, tr)
    return {s for s, e in tr["symbols"].items() if e[_BARS] < lo.COVER_ROWS and s not in named}


def judge(ctx: lo.Ctx, sym: str, payloads: List[dict]):
    """The record of `sym` from the page's own first read of it, or why the pack's stays (the module doc)."""
    got = lo.intraday(ctx, sym, payloads)
    if isinstance(got, lo.Take):
        mine = ctx.copy(sym)
        if got.rows[0]["t"] > mine[0]["t"]:
            return "pack_older"
        if got.rows[-1]["t"] < mine[-1]["t"]:
            return "behind"
        if served._lacks(mine, got.rows):
            return "lacks_bar"
    return got


RULES: Dict[str, lo.Rule] = {tf: lo.Rule(lo._first_read, judge, short) for tf in ("1", "5", "15", "30", "60")}


class Run(lo.Run):
    """One build's short copies: the left-out names' step on the names the pack holds."""
    TAG = "ffseed-short-copies"
    THREADS = 4
    CARRIES = False
    RENEWS = tuple(RULES)
    LAST = ("short", "asked", "taken", "covers", "whole", "lake", "refused", "result")

    def __init__(self, asof: date, build: str, keys: Iterable[str], store_only: Iterable[str] = (), *, how: str, **kw):
        kw.setdefault("rule_of", RULES)
        super().__init__(asof, build, {k: [] for k in keys}, store_only, how=how, **kw)      # (no name a pack lacks)
        self._secs = self.budget = budget_s()
        self._names = names_max()

    def _fill(self, key, data, stats, one_source):
        self._names = names_max()                     # (a pack's own share)
        return super()._fill(key, data, stats, one_source)

    def _say(self, key, result, back):
        rep = self.report[key]
        of = rep.pop("renewed", None) or {"of": 0, "taken": 0}
        for k in ("left_out", "store_only", "kept"):
            rep.pop(k, None)
        rep.update(short=of["of"], taken=of["taken"])
        return super()._say(key, result, back)
