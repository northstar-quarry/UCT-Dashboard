"""THE LAKE'S 30m / 60m / 60e VOLUME IS BARS-API'S (2026-12-18).

WHY. bars-api stores every volume truncated to whole shares (`bars_sqlite._row_values`, `int(v)`), and builds its
30m and 60m bars, and serves its 60m extended bars, by rolling up its stored 15m bars with
`bars_fetch._aggregate_buckets` (`_derive_from_stored_base`; `_session_resample_hourly` for 60e): the sum of the
15m bars' WHOLE shares. Since 2026-02-23 the vendor's minute volumes are fractional, and the lake summed them
exactly, so a lake 30m / 60m / 60e bar carried up to a share per 15m bar more than bars-api's (2026-12-14: 1,107 of
1,309 compared 60m rows differed; SPY 60m 17 of 17). The chart compares a bar's volume exactly, so a lake-first
chart repainted whole when bars-api's answer landed, prices identical. Measured on 2026-06-02, 10-21, 12-09 and
12-14 (SPY, TSLA, NVDA, AAPL, GEV, MU): bars-api's 30 / 60 / 60e volume is that sum on every bar not otherwise
different; its 1 / 5 / 15 volume is the vendor bar's truncated once, which the device takes from the lake's exact
sum at its boundary (`deviceStore/price.js serverVolume`).

THE RULE: a 30 / 60 / 60e bar's volume = the sum, over the lake's 15m bars of its bucket, of each one's whole shares.
`tests/test_history_lake_server_volume.py` pins it to bars-api's own `_aggregate_buckets` /
`_session_resample_hourly` (this module runs on the build PC without `api/`, so the equality is by test, as
bucketing.py's grid is). On days of whole-share volumes (all of them before 2026-02-23) it changes nothing.
"""
from __future__ import annotations

from typing import Callable

import numpy as np

#: the series whose volume is the 15m bars' whole shares, and that base
ROLLED = ("30", "60", "60e")
#: ⭐ THE RULE'S VERSION, recorded in the build ledger for every day a build folds (`"volume"`). A held day from CHECK_FROM
#: on whose entry names another version (or none: folded by a build before the rule was recorded) is folded again by the
#: next daily run (`daily.days_to_fold` reason `volume`; build.py folds it without --rebuild), so a day a build of older
#: code folded never keeps the old volumes. Rule 1 (2026-12-18): every day from 2026-02-23 (the vendor's first
#: fractional volumes) through 2026-12-16 was folded under it by the one-off refold of 2026-12-18 (PR #5357's code), so
#: the check starts at the first day that refold did not cover. CHANGING THE RULE: raise RULE and set CHECK_FROM to the
#: first day the change alters (here that would be 2026-02-23: no earlier day holds a fractional volume).
RULE = 1
CHECK_FROM = "2026-12-17"
BASE = "15"
#: the first ET day of the vendor's fractional minute volumes: before it every lake volume is whole shares. The device
#: reads 15m pieces for a split-adjusted 30 / 60 / 60e volume only where that matters (app/src/data/historyLake/adjust.js
#: FRACTIONAL_VOLUME_FROM, pinned equal by tests/test_history_lake_rollup_fixture.py)
FRACTIONAL_FROM = "2026-02-23"
SCALE = 10 ** 6                     # piece.WORK_SCALE: the builder's volume integers


class VolumeError(ValueError):
    pass


def folded_under_another_rule(day: str, entry) -> bool:
    """A held day (`entry`: its build-ledger entry) whose 30 / 60 / 60e volumes may not be RULE's: from CHECK_FROM on,
    folded under another version or before versions were recorded."""
    return bool(entry) and day >= CHECK_FROM and entry.get("volume") != RULE


def apply(series: str, rec: np.ndarray, offs: np.ndarray, base: np.ndarray, base_offs: np.ndarray,
          starts: Callable[[np.ndarray], np.ndarray]) -> None:
    """Set `rec["v"]` (one day's `series` bars, grouped by ticker: `offs`) IN PLACE to the sum of the whole shares of
    the day's 15m bars (`base`, grouped the same way: `base_offs`) in each bar's bucket (`starts`: the series' bucket
    starts of 15m bar starts). Raises VolumeError when the two do not hold the same buckets."""
    if base.size == 0:
        if rec.size:
            raise VolumeError(f"series {series}: {rec.size} bars and no 15m bars")
        return
    sym = np.repeat(np.arange(base_offs.size - 1, dtype=np.int64), np.diff(base_offs))
    b = np.asarray(starts(base["t"]), dtype=np.int64)
    first = np.flatnonzero(np.concatenate(([True], (sym[1:] != sym[:-1]) | (b[1:] != b[:-1]))))
    want_sym = np.repeat(np.arange(offs.size - 1, dtype=np.int64), np.diff(offs))
    if first.size != rec.size or not np.array_equal(b[first], rec["t"]) or not np.array_equal(sym[first], want_sym):
        raise VolumeError(f"series {series}: its bars are not the buckets of the day's 15m bars")
    whole = base["v"] // SCALE * SCALE
    rec["v"] = np.add.reduceat(whole, first)
