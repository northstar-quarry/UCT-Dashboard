"""BARS A DEVICE PACK IS KNOWN TO HOLD WRONG (2026-12-10): corrected, or the ticker left out, until the store is repaired.

The packs are read from the worker's bars.db, and a device paints its pack first. Every intraday bar of the packs of
build 20261210T0144Z was compared with Massive's minute files. Two kinds were wrong there and right in `/api/bars`:
  * ROWS OF ANOTHER VENDOR on thinly traded tickers, stored before #4511: odd-lot prints drawn as bars and wicks;
  * THE VENDOR'S BAD PRINT of 2026-11-06 10:00 ET, a wick of up to 12%. bars-api's spike repair re-aggregated that bar
    from its trades; the repair does not run on the worker.

THE LIST (`api/data/ffseed_known_wrong.json`), by timeframe and ticker:
  "fix": {tf: {ticker: [[t, [o, h, l, c], [o, h, l, c, v]], ...]}}   the wrong bar, and what it must read (v: optional)
  "out": {tf: {ticker: [[t, [o, h, l, c]], ...]}}                    wrong bars with the ticker's pack left out
BOTH COMPARE FIRST, to 4 decimals, so nothing here outlives its reason: a bar the store no longer holds in its wrong form
is not touched, and a ticker whose listed bars are all gone is packed again. A ticker left out is one the device does not
hold, so the server answers it (missing is better than wrong).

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
        return {"fix": dict(got["fix"]), "out": dict(got["out"])}
    except Exception:  # noqa: BLE001 - never sinks a build
        log.exception("[ffseed] the known-wrong list could not be read: nothing is corrected or left out")
        return {"fix": {}, "out": {}}


def _same(bar: dict, ohlc) -> bool:
    return all(round(float(bar[k]), 4) == round(float(x), 4) for k, x in zip(_FIELDS, ohlc))


def checked(sym: str, tf: str, bars: List[dict]) -> Optional[List[dict]]:
    """`bars` as the pack may hold them: the same list when nothing of it is listed, a copy with the listed bars
    corrected, or None when the ticker is left out of `tf`. Never raises."""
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
    fix = {int(t): (old, new) for t, old, new in (data["fix"].get(tf) or {}).get(sym, ())}
    if not out and not fix:
        return bars
    got = list(bars)
    for i, b in enumerate(bars):
        t = int(b["t"])
        if t in out and _same(b, out[t]):
            return None
        if t in fix and _same(b, fix[t][0]):
            got[i] = {**b, **dict(zip(_FIELDS, fix[t][1]))}
    return got
