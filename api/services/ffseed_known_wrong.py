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

(2026-12-30) THE 5m OF THAT BAR. 2026-11-06 10:00 ET was listed at 15m and 30m only: the 5m packs did not reach back to
it. bars-api's 5m hold the print too (`bars_own_wicks`, THE LISTED BARS OF EVERY OLDER DAY), so 645 of the 784 tickers
now have their 10:00 5m listed. The right bar is, in this order: the one our own 1m make, where the spike repair had cut
them (the same minutes, opens and closes as the vendor's); else the listed right 15m's high or low, where no other 5m of
that quarter hour reaches it. Only where it is the old bar with a wick taken off and the 15m made of it is the listed one.
The others are not listed: nothing we hold says what they must read. CENN, FULC, SITM (15m, 30m) and SNDK (30m) were
split since the list was made: their entries are at today's prices now.
THE LONGER BARS OF A LISTED ONE. Thirteen more 30m and 60m held a listed 15m's print and had no entry (SPY and META of
2026-12-07 11:00 ET among them); each now reads what bars-api's own 15m make of it, the listed one right. And an extended 60m
of a pack is made of the 15m as this list says they read (`ffseed_eth.symbol_rows`).

(2026-12-28, ONE SOURCE: ffseed_served; review H3 of #6670) THE VENDOR'S BAD PRINTS, BY MINUTE:
  "bad_print": {ticker: [[minute start, the bad high or null, the bad low or null], ...]}
the 22 single minutes of PR #4635's list (2026-12-07 and 12-09: a print out of place inside one minute, SPY 11:29 ET
high 724.02 against 721.15). A bar of ANY timeframe HOLDS one when it contains the minute and its high is the bad high,
or its low the bad low, to 4 decimals (`bad_print`). Read by `ffseed_served` alone: a record whose rows hold one is
never taken from the server (the worker's own record stays). `checked`, the packs' own correction, does not read this
key, so the packs of a build without that step are what they were.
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
                "served": dict(got.get("served") or {}), "bad_print": dict(got.get("bad_print") or {})}
    except Exception:  # noqa: BLE001 - never sinks a build
        log.exception("[ffseed] the known-wrong list could not be read: nothing is corrected or left out")
        return {"fix": {}, "out": {}, "drop": {}, "served": {}, "bad_print": {}}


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


# ---- the vendor's bad prints, by minute (the module doc) --------------------------------------------------------------

_PERIOD = {"1": 60, "5": 300, "15": 900, "30": 1800, "60": 3600}


def bad_print_symbols() -> frozenset:
    """The tickers with a listed bad print. Never raises."""
    try:
        return frozenset(_load(PATH)["bad_print"])
    except Exception:  # noqa: BLE001
        return frozenset()


def bad_print(sym: str, tf: str, bars: List[dict]) -> Optional[list]:
    """The first listed bad print `[minute, bad high, bad low]` of `sym` that a bar of `bars` (timeframe `tf`) HOLDS, or
    None. A bar holds one when it contains the minute (a daily bar: the minute's ET day) and its high is the bad high or
    its low the bad low, to 4 decimals. An entry that cannot be read is skipped, and logged. Never raises."""
    try:
        listed = _load(PATH)["bad_print"].get(sym)
        if not listed or not bars:
            return None
        return _bad_print(tf, bars, listed)
    except Exception as e:  # noqa: BLE001 - one bad entry never fails a build
        log.warning("[ffseed] the bad-print entry of %s tf=%s could not be used: %s", sym, tf, type(e).__name__)
        return None


def _bad_print(tf: str, bars: List[dict], listed) -> Optional[list]:
    def same(a, b) -> bool:
        return b is not None and round(float(a), 4) == round(float(b), 4)
    step = _PERIOD.get(tf)
    for minute, high, low in listed:
        minute = int(minute)
        if step is None:
            from datetime import datetime
            from zoneinfo import ZoneInfo
            day = datetime.fromtimestamp(minute, ZoneInfo("America/New_York")).strftime("%Y-%m-%d")
            held = [b for b in bars if str(b["t"])[:10] == day]
        else:
            held = [b for b in bars if int(b["t"]) <= minute < int(b["t"]) + step]
        for b in held:
            if same(b["h"], high) or same(b["l"], low):
                return [minute, high, low]
    return None
