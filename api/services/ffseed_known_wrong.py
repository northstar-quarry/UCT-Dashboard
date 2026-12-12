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

THE SECOND LIST, every night: the bars bars-api's own check of its store found wrong (`bars_vendor_check.publish`), as "fix"
entries. `fetch` reads it before the packs are built, each pack's manifest entry then names it (`feed_at`, `site_fixes`),
and only then does bars-api write those bars: the device and the server change together.

Off: `FFSEED_KNOWN_WRONG=0`. An unreadable list is an empty one, and a ticker whose entry cannot be read has none (both
logged): the packs are then what they were before it.
"""
from __future__ import annotations

import gzip
import json
import logging
import os
from functools import lru_cache
from typing import Dict, List, Optional, Tuple

log = logging.getLogger(__name__)
PATH = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data", "ffseed_known_wrong.json")
FEED_KEY = "vendor-check/fixed.txt.gz"                 # R2: {"at": unix s}, then one "tf TAB ticker TAB fix rows" a line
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


def enabled() -> bool:
    return os.environ.get("FFSEED_KNOWN_WRONG", "1") != "0"


def _feed_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), "ffseed_site_fixes.txt.gz")


def _parse(data: bytes) -> Tuple[float, Dict[Tuple[str, str], str]]:
    head, *lines = gzip.decompress(data).decode("ascii").split("\n")
    rows = {}
    for line in lines:
        tf, sym, entries = line.split("\t")
        rows[tf, sym] = entries                            # parsed when the ticker is packed: the whole list is long
    return float(json.loads(head)["at"]), rows


@lru_cache(maxsize=1)
def _read_feed(path: str, _stamp) -> Tuple[float, Dict[Tuple[str, str], str]]:
    try:
        with open(path, "rb") as fh:
            return _parse(fh.read())
    except Exception:  # noqa: BLE001 - never sinks a build
        log.exception("[ffseed] bars-api's list of wrong bars could not be read: not used")
        return 0.0, {}


def _feed() -> Tuple[float, Dict[Tuple[str, str], str]]:
    path = _feed_path()
    try:
        st = os.stat(path)
    except OSError:
        return 0.0, {}                                     # bars-api has published none
    return _read_feed(path, (st.st_mtime_ns, st.st_size))


def fetch() -> None:
    """Before the packs: bars-api's newest list. The last one read stands when it cannot be read now. Never raises."""
    from api.services import data_sync
    if not enabled():
        return
    try:
        data = data_sync.get_bytes(FEED_KEY)
        if not data:
            return
        _parse(data)
        tmp = _feed_path() + ".tmp"
        with open(tmp, "wb") as fh:
            fh.write(data)
        os.replace(tmp, _feed_path())
    except Exception as e:  # noqa: BLE001
        log.warning("[ffseed] bars-api's list of wrong bars was not taken: %s", type(e).__name__)


def feed_at() -> Optional[float]:
    """The time of the list the packs built now are corrected with, or None."""
    return (_feed()[0] or None) if enabled() else None


def _key(t, ohlc) -> tuple:
    return (int(t), *(round(float(x), 4) for x in ohlc))


def checked(sym: str, tf: str, bars: List[dict]) -> Optional[List[dict]]:
    """`bars` as the pack may hold them: the same list when nothing of it is listed, a copy with the listed bars
    corrected, or None when the ticker is left out of `tf`. Never raises."""
    try:
        return _checked(sym, tf, bars)
    except Exception as e:  # noqa: BLE001 - one bad entry never fails the night's build
        log.warning("[ffseed] the known-wrong entry of %s tf=%s could not be used: %s", sym, tf, type(e).__name__)
        return bars


def _checked(sym: str, tf: str, bars: List[dict]) -> Optional[List[dict]]:
    if not enabled():
        return bars
    data = _load(PATH)
    out = {_key(t, old) for t, old in (data["out"].get(tf) or {}).get(sym, ())}
    rows = [*(data["fix"].get(tf) or {}).get(sym, ()), *json.loads(_feed()[1].get((tf, sym), "[]"))]
    fix = {_key(t, old): [float(x) for x in new] for t, old, new in rows}
    if not out and not fix:
        return bars
    keys = [_key(b["t"], (b[k] for k in _FIELDS[:4])) for b in bars]
    if out.intersection(keys):
        return None
    return [{**b, **dict(zip(_FIELDS, fix[k]))} if k in fix else b for b, k in zip(bars, keys)]
