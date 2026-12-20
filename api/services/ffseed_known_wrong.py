"""BARS A DEVICE PACK IS KNOWN TO HOLD WRONG (2026-12-10): corrected, or the ticker left out, until the store is repaired.

The packs are read from the worker's bars.db, and a device paints its pack first. Every intraday bar of the packs of
build 20261210T0144Z was compared with Massive's minute files. Two kinds were wrong there and right in `/api/bars`:
  * ROWS OF ANOTHER VENDOR on thinly traded tickers, stored before #4511: odd-lot prints drawn as bars and wicks;
  * THE VENDOR'S BAD PRINT of 2026-11-06 10:00 ET, a wick of up to 12%. bars-api's spike repair re-aggregated that bar
    from its trades; the repair does not run on the worker.

THE LIST (`api/data/ffseed_known_wrong.json`), by timeframe and ticker:
  "fix": {tf: {ticker: [[t, [o, h, l, c], [o, h, l, c, v]], ...]}}   the wrong bar, and what it must read (v: optional)
  "out": {tf: {ticker: [[t, [o, h, l, c]], ...]}}                    wrong bars with the ticker's pack left out
  "served": {tf: {ticker: [[t, [o, h, l, c], [o, h, l, c, v]], ...]}} as `fix`, for the PACKS ONLY (optional key):
                                                                      bars_own_wicks writes `fix` bars into the store
                                                                      and never reads this one
  "drop": {tf: {ticker: [[t, [o, h, l, c]], ...]}}                   bars the server does not hold at all: left out of
                                                                      the pack, the ticker packed (optional key)
BOTH COMPARE FIRST, to 4 decimals, so nothing here outlives its reason: a bar the store no longer holds in its wrong form
is not touched, and a ticker whose listed bars are all gone is packed again. A ticker left out is one the device does not
hold, so the server answers it (missing is better than wrong).

(2026-12-20) MOST `out` ENTRIES RESOLVED. 444 tickers at 60m, 408 at 30m and 108 at 5m were left out, so every visit to
one waited on the network (9 of the 39 60m "packed at other timeframes, missing at this one" switches of the 12-17 and
12-18 sweeps). Each listed bar was asked of `/api/bars` in BOTH sessions the packs serve (rth: the main / ext packs;
eth: the extended packs, which apply this list too: ffseed_eth.symbol_rows), and a ticker moved out of `out` only when
EVERY listed bar of it resolved: both answers hold the bar with one set of prices and volume (`served`), or neither holds a
bar there though both reach back past it (`drop`: the stored bar is another vendor's print the server never had). A
`drop` of the window's FIRST row leaves the ticker out as before: where the series starts is the server's to state
(`series_from`), and a copy that starts later would contradict it.

Off: `FFSEED_KNOWN_WRONG=0`. An unreadable list is an empty one, and a ticker whose entry cannot be read has none (both
logged): the packs are then what they were before it.
"""
from __future__ import annotations

import json
import logging
import os
from functools import lru_cache
from typing import List, Optional

log = logging.getLogger(__name__)
PATH = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data", "ffseed_known_wrong.json")
_FIELDS = ("o", "h", "l", "c", "v")


@lru_cache(maxsize=4)
def _load(path: str) -> dict:
    try:
        with open(path, encoding="ascii") as fh:
            got = json.load(fh)
        return {"fix": dict(got["fix"]), "out": dict(got["out"]), "drop": dict(got.get("drop") or {}),
                "served": dict(got.get("served") or {})}
    except Exception:  # noqa: BLE001 - never sinks a build
        log.exception("[ffseed] the known-wrong list could not be read: nothing is corrected or left out")
        return {"fix": {}, "out": {}, "drop": {}, "served": {}}


def _same(bar: dict, ohlc) -> bool:
    return all(round(float(bar[k]), 4) == round(float(x), 4) for k, x in zip(_FIELDS, ohlc))


def checked(sym: str, tf: str, bars: List[dict]) -> Optional[List[dict]]:
    """`bars` as the pack may hold them: the same list when nothing of it is listed, a copy with the listed bars
    corrected or dropped, or None when the ticker is left out of `tf`. Never raises."""
    try:
        return _checked(sym, tf, bars)
    except Exception as e:  # noqa: BLE001 - one bad entry never fails the night's build
        log.warning("[ffseed] the known-wrong entry of %s tf=%s could not be used: %s", sym, tf, type(e).__name__)
        return bars


def _checked(sym: str, tf: str, bars: List[dict]) -> Optional[List[dict]]:
    if os.environ.get("FFSEED_KNOWN_WRONG", "1") == "0":
        return bars
    data = _load(PATH)
    out = {int(t): old for t, old in (data["out"].get(tf) or {}).get(sym, ())}
    fix = {int(t): (old, new) for kind in ("served", "fix")
           for t, old, new in (data[kind].get(tf) or {}).get(sym, ())}
    drop = {int(t): old for t, old in (data["drop"].get(tf) or {}).get(sym, ())}
    if not out and not fix and not drop:
        return bars
    got = []
    for i, b in enumerate(bars):
        t = int(b["t"])
        if t in out and _same(b, out[t]):
            return None
        if t in drop and _same(b, drop[t]):
            if i == 0:
                return None                  # the first row: where the series starts is the server's to say
            continue
        got.append({**b, **dict(zip(_FIELDS, fix[t][1]))} if t in fix and _same(b, fix[t][0]) else b)
    return got
