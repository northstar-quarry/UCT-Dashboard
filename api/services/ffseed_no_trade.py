"""THE CANDLES NOBODY TRADED (2026-12-30, FFSEED_NO_TRADE = 0 | dry | 1, off by default): left out of the device packs.

WHY. On 12-30 two charts painted from their device copy (ESBA, ARTC at 1h) drew candles `/api/bars` does not have: flat,
0 to 3 shares. The vendor's minute files hold no trade in the whole time of any of them: this worker once stored them from
the live tape (trades of a few shares, or of part of one), and bars-api's rows of those days were made from the vendor's
bars since. The list names 411 of the 14,494 main copies at 5, 15, 30 or 60
minutes, and 5,050 of the wider list's. None is newer than 2026-12-12, so a fixed list is the whole answer.

THE LIST (`api/data/ffseed_no_trade.json`, times only, no price and no volume) names a candle when BOTH hold:
  * the vendor's minute files have no trade of the ticker in the candle's whole time (and have one within 30 days on
    either side: a renamed or a reused ticker proves nothing);
  * bars-api's own answer, asked once for that copy, reaches back past the candle and does not have it.
Never the first alone: bars-api still draws most of these candles (143 of ESBA's 179 at 1h), and a copy without them
would be the wrong one.
  {"v": 1, "made": day, "count": {tf: [copies, candles]}, "tfs": {tf: {ticker: "t0 d1 d2 ..."}}}
  t0 = the first candle's start in units of 300 s, d = the step to the next one, all in base 36.

WHAT IT DOES. `ffseed.build_tf` reads a listed series through `LeaveOut.read`, which hands on the rows without the listed
ones. So the record is cut from what is left and fills its depth with older rows; what says whether every stored row was
read (`raw`) stays as it was. No store is written, no row is deleted, and nothing but the regular-session packs (main and
ext) at 5, 15, 30 and 60 minutes is touched. (The extended copies hold only the newest sessions,
and the last listed day, 2026-12-11, is about to leave them.)

ALL OR NOTHING. A list that cannot be read, that holds another number of candles than it says, a candle off the 5-minute
grid, out of order or past `END_T`, or more candles than FFSEED_NO_TRADE_MAX: nothing is left out and the build's line
says why (`say`: one line a build, with the copies and candles of each pack). `dry` counts what `1` would leave out.
WAY BACK (review of #6932): FFSEED_NO_TRADE=0 TOGETHER WITH ONE_WRITER_CARRY_DAYS=0 on the worker for that one build,
then the second is taken away again. The candles are back in the packs then, so `one_writer.changed_days` reads their days
as changed: it would carry the worker's rows of up to 30 days a series, and bars-api (ONE_WRITER_INSTALL=1) would write
the listed candles as missing ones, after which `/api/bars` itself draws them. The same holds for any other night the list
stops being used (a worker rolled back to a commit without it). Switching it on carries nothing.
"""
from __future__ import annotations

import json
import logging
import os
from functools import lru_cache
from typing import Callable, Dict, FrozenSet, List, Optional, Tuple

log = logging.getLogger(__name__)
ENV = "FFSEED_NO_TRADE"
MAX_ENV = "FFSEED_NO_TRADE_MAX"
#: more candles than this in the list: nothing is left out
MAX_CANDLES = 600_000
PATH = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data", "ffseed_no_trade.json")
TFS = ("5", "15", "30", "60")
UNIT = 300
#: no listed candle starts before 2025-01-01 or after 2026-12-12 (ET): the vendor's files were read for that time alone
FIRST_T, END_T = 1735707600, 1797138000


def mode() -> str:
    """"off" (the default) | "dry" | "on". Only the exact values arm it."""
    return {"1": "on", "dry": "dry"}.get(os.environ.get(ENV, "0").strip().lower(), "off")


def limit() -> int:
    try:
        return int(os.environ.get(MAX_ENV, "").strip() or MAX_CANDLES)
    except ValueError:
        return 0                                            # a limit nobody can read allows nothing


def times(text: str) -> List[int]:
    """The candle starts one entry of the list names. ValueError when it is not a list of rising times on the grid."""
    out, t = [], 0
    for i, x in enumerate(text.split(" ")):
        step = int(x, 36)
        if step <= 0:
            raise ValueError(f"step {i} is {step}")
        t += step
        out.append(t * UNIT)
    if out[0] < FIRST_T or out[-1] >= END_T:
        raise ValueError("a candle outside the days the files were read for")
    return out


@lru_cache(maxsize=2)
def _load(path: str) -> dict:
    """The list, every entry of it checked. Raises when any part of it is not what it says."""
    with open(path, encoding="ascii") as fh:
        got = json.load(fh)
    if got["v"] != 1:
        raise ValueError(f"version {got['v']!r}")
    n = 0
    for tf, names in got["tfs"].items():
        if tf not in TFS:
            raise ValueError(f"timeframe {tf!r}")
        held = sum(len(times(text)) for text in names.values())
        if [len(names), held] != list(got["count"][tf]):
            raise ValueError(f"tf={tf}: {len(names)} copies and {held} candles, it says {got['count'][tf]}")
        n += held
    return {"made": str(got["made"]), "n": n, "tfs": got["tfs"]}


class LeaveOut:
    """One pack's listed candles. `on`: they are left out; else (dry) they are only counted."""

    def __init__(self, tf: str, names: Dict[str, str], stats: dict, on: bool):
        self.tf, self.names, self.stats, self.on = tf, names, stats, on
        self.held: Tuple[str, FrozenSet[int]] = ("", frozenset())     # the series read last, its listed candles in this store

    def read(self, read: Callable) -> Callable:
        """`read(sym, tf, count)` without the listed candles (in dry: as it came)."""
        def rows(sym: str, tf: str, count: int):
            served, raw = read(sym, tf, count)
            text = self.names.get(str(sym).upper()) if tf == self.tf else None
            if not text:
                self.held = (sym, frozenset())
                return served, raw
            gone = set(times(text))
            self.held = (sym, frozenset(int(b["t"]) for b in served if int(b["t"]) in gone))
            if self.on and self.held[1]:
                served = [b for b in served if int(b["t"]) not in gone]
            return served, raw
        return rows

    def packed(self, sym: str, bars: List[dict]) -> None:
        """`sym`'s record is in the pack: count the listed candles from its first bar on."""
        if self.held[0] != sym or not self.held[1]:
            return
        n = sum(t >= int(bars[0]["t"]) for t in self.held[1])
        if n:
            self.stats["no_trade"] += n
            self.stats["no_trade_copies"] += 1


def begin(tf: str, stats: dict) -> Optional[LeaveOut]:
    """The listed candles of pack `tf`, or None: the switch is off, the timeframe has none, or the list is not to be
    trusted (`stats["no_trade_none"]` says why). Off: `stats` holds no new key. Never raises."""
    how = mode()
    if how == "off" or tf not in TFS:
        return None
    try:
        got, most = _load(PATH), limit()
        if got["n"] > most:
            raise ValueError(f"it holds {got['n']} candles, the limit is {most}")
        names = got["tfs"].get(tf) or {}
    except Exception as e:  # noqa: BLE001 - never sinks a build: nothing is left out, and it is said
        stats["no_trade_none"] = f"{type(e).__name__}: {e}"[:200]
        return None
    stats.update(no_trade=0, no_trade_copies=0, no_trade_how=how, no_trade_list=f"{got['made']}, {got['n']} candles")
    return LeaveOut(tf, names, stats, how == "on")


def entry(stats: dict) -> Optional[dict]:
    """What a pack's manifest entry says of it, or None (off)."""
    if "no_trade_none" in stats:
        return {"none": stats["no_trade_none"]}
    if "no_trade" not in stats:
        return None
    return {"how": stats["no_trade_how"], "copies": stats["no_trade_copies"], "candles": stats["no_trade"],
            "list": stats["no_trade_list"]}


def say(build: str, manifest: dict) -> Optional[str]:
    """The build's one line, from its packs' entries. None when it is off."""
    got = [(prefix + tf, e["no_trade"]) for box, prefix in (("tfs", ""), ("ext", "ext/"))
           for tf, e in (manifest.get(box) or {}).items() if e.get("no_trade")]
    if not got:
        return None
    none = sorted({e["none"] for _k, e in got if "none" in e})
    said = [(k, e) for k, e in got if "none" not in e]
    line = f"[ffseed-no-trade] build={build}: "
    if none:
        line += f"NOTHING IS LEFT OUT of {len(got) - len(said)} packs, the list was not used ({'; '.join(none)}) "
    if said:
        dry = said[0][1]["how"] == "dry"
        line += (f"{sum(e['candles'] for _k, e in said)} candles of {sum(e['copies'] for _k, e in said)} copies "
                 f"{'would be left out (dry: nothing is)' if dry else 'left out'}: "
                 + ", ".join(f"{k} {e['copies']}/{e['candles']}" for k, e in said)
                 + f" (copies/candles; list of {said[0][1]['list']}, limit {limit()})")
    log.warning(line.rstrip())
    return line.rstrip()
