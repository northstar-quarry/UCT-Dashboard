"""THE DAILIES THE D PACK WOULD CALL STALE, BROUGHT CURRENT BEFORE IT IS BUILT (2026-12-19, L9 pack coverage).
One switch: FFSEED_DAILY_CATCHUP (default on; 0 = off).

WHY. The D pack is read from THIS worker's store (`ffseed.build_tf`): a symbol whose stored daily ends before the
as-of session is left out (`stale`) unless the night's pass proved it quiet, because its server answer would differ
from the copy. But the worker keeps the long tail's DAILY current only at boot (bars_prewarm `_dwm_extra`, boot-only;
the after-close full-universe sweep is a separate switch), and a member's chart asks bars-api, never the worker, so
nothing else asks for those dailies again. Measured on build 20261219T1041Z (as-of 2026-12-18) against
`/api/bars` and `/api/bars-history` (the worker's own store), read only:
  * 106 searchable symbols traded on 2026-12-18 (bars-api's daily ends that day, the worker's own 15m, proven
    complete, ends that day too) and had NO D pack copy: option-income ETFs (MSTY, TSLY, NVDY, CONY, AMZY ... the
    worker's daily ended 12-17), buffer ETFs (IJAN, IFEB, IJUL ... ended 12-02), units and warrants; 24 more quiet
    names whose stored daily ended before the 15m's last day, so the quiet proof (daily last day == 15m last day)
    could not hold. With no whole D copy they have no W / M copy either (ffseed_wm_exceptions reads the D pack).
So every switch to them waited on the network (sweep `devWhy missing`).

WHAT. After the night's passes and before the packs are built (`ffseed._nightly`): every symbol of the packs'
universe (`ffseed.fill_universe`: main and ext) whose stored daily's newest session is BEFORE the as-of session and
no older than the intraday pass's own reach (`ffseed_intraday.reach_days`: older is a series nobody serves as
current, and asking for it nightly would cost a read for nothing) is asked once through the very door the prewarm's
daily jobs use (`bars_prewarm._warm_job` with the serve path `_get_bars_inner`: a cold-stale daily is fetched
synchronously, a far tail is joined whole, never a 10-day island). Nothing is concluded from the ask: the pack's own
gates decide afterwards exactly as before (a daily that reached the as-of session is packed; one that did not stays
`stale` unless proven quiet). So this adds READS and the rows the serve path would have written for a member anyway;
it never adds a symbol to a pack by itself.

BOUNDS. At most FFSEED_DAILY_CATCHUP_MAX asks (default 1500; measured candidates ~600 a night), newest-stored first
(the likeliest to have traded), and never past FFSEED_DAILY_CATCHUP_S seconds (default 1200). Each ask is counted:
`advanced` (the newest stored session moved), `reached` (it is now the as-of session), `unchanged`, `failed`; the
symbols left by a bound are `not_reached`. NEVER RAISES: the packs are built whatever happened here.
"""
from __future__ import annotations

import logging
import os
import time
from datetime import date, timedelta
from typing import Callable, Dict, Iterable, List, Optional, Tuple

log = logging.getLogger(__name__)

ENV = "FFSEED_DAILY_CATCHUP"
MAX_ENV = "FFSEED_DAILY_CATCHUP_MAX"
DEADLINE_ENV = "FFSEED_DAILY_CATCHUP_S"
DEFAULT_MAX = 1500
DEFAULT_DEADLINE_S = 1200.0
#: rows the serve-path ask reads (the prewarm's daily job size)
ASK_BARS = 5000


def enabled() -> bool:
    return os.environ.get(ENV, "1").strip() != "0"


def _int_env(name: str, default: int) -> int:
    try:
        return max(0, int(os.environ.get(name, "") or default))
    except ValueError:
        return default


def _float_env(name: str, default: float) -> float:
    try:
        return max(0.0, float(os.environ.get(name, "") or default))
    except ValueError:
        return default


def _ymd(d: date) -> int:
    return int(d.strftime("%Y%m%d"))


#: the stored intraday timeframe that says a symbol with NO stored daily still trades (the intraday pass's base)
TRADES_TF = "15"


def behind(symbols: Iterable[str], asof: date, *, last_ts: Callable[[str, str], Optional[int]],
           reach_days: int) -> Tuple[List[str], Dict[str, int]]:
    """(the symbols whose stored daily ends before `asof` and no earlier than `reach_days` before it, NEWEST stored first
    then by name; the counts of the rest: `current`, `none` (no stored daily and no recent `TRADES_TF` row), `old` (beyond
    the reach), `unreadable`). A symbol with NO stored daily is a candidate when its stored `TRADES_TF` series has a row
    within the reach (measured 12-19: 37 of the 112 lagging names had no daily on the worker at all), dated by that row."""
    from api.services.ffseed import _row_day
    asof_ymd = _ymd(asof)
    oldest = _ymd(asof - timedelta(days=max(0, int(reach_days))))
    found: List[Tuple[int, str]] = []
    counts = {"current": 0, "none": 0, "old": 0, "unreadable": 0}
    for s in sorted({str(x).upper() for x in symbols if x}):
        try:
            last = last_ts(s, "D")
            if last is None:
                d = _row_day(TRADES_TF, last_ts(s, TRADES_TF))
                if d is not None and oldest <= _ymd(d):
                    found.append((min(_ymd(d), asof_ymd - 1), s))
                    continue
        except Exception:  # noqa: BLE001 - any doubt: not asked
            counts["unreadable"] += 1
            continue
        if last is None:
            counts["none"] += 1
        elif int(last) >= asof_ymd:
            counts["current"] += 1
        elif int(last) < oldest:
            counts["old"] += 1
        else:
            found.append((int(last), s))
    found.sort(key=lambda x: (-x[0], x[1]))
    return [s for _l, s in found], counts


def run(asof: date, symbols: Iterable[str], *, last_ts: Callable[[str, str], Optional[int]],
        warm: Callable[[str], object], reach_days: int, max_asks: Optional[int] = None,
        deadline_s: Optional[float] = None, clock: Callable[[], float] = time.monotonic) -> dict:
    """Ask every `behind` symbol's daily once (`warm(symbol)`), within the bounds. Returns the counts (module doc)."""
    max_asks = _int_env(MAX_ENV, DEFAULT_MAX) if max_asks is None else max(0, int(max_asks))
    deadline_s = _float_env(DEADLINE_ENV, DEFAULT_DEADLINE_S) if deadline_s is None else float(deadline_s)
    asof_ymd = _ymd(asof)
    todo, skipped = behind(symbols, asof, last_ts=last_ts, reach_days=reach_days)
    st = {"candidates": len(todo), "asked": 0, "advanced": 0, "reached": 0, "unchanged": 0, "failed": 0,
          "not_reached": 0, "skipped": skipped, "reached_names": []}
    t0 = clock()
    for i, s in enumerate(todo):
        if st["asked"] >= max_asks or clock() - t0 >= deadline_s:
            st["not_reached"] = len(todo) - i
            break
        st["asked"] += 1
        try:
            before = last_ts(s, "D")
            warm(s)
            after = last_ts(s, "D")
        except Exception:  # noqa: BLE001 - one symbol never stops the rest
            st["failed"] += 1
            continue
        if after is not None and (before is None or int(after) > int(before)):
            st["advanced"] += 1
            if int(after) >= asof_ymd:
                st["reached"] += 1
                if len(st["reached_names"]) < 20:
                    st["reached_names"].append(s)
        else:
            st["unchanged"] += 1
    st["secs"] = round(clock() - t0, 1)
    return st


def _default_warm() -> Callable[[str], object]:
    """The prewarm's own daily job (bars_prewarm `_warm_job`), bound as the prewarm binds it."""
    from api.routers.bars import _get_bars_inner, _needs_fresh
    from api.services import bars_prewarm, bars_sqlite
    from api.services.bars_fetch import set_background_caller

    def warm(sym: str) -> object:
        return bars_prewarm._warm_job((sym, "D", ASK_BARS), get_last_ts=bars_sqlite.get_last_ts,
                                      needs_fresh=_needs_fresh, fetch=_get_bars_inner,
                                      _set_background_caller=set_background_caller)
    return warm


def before_build(asof: date, *, symbols: Optional[Iterable[str]] = None,
                 last_ts: Optional[Callable[[str, str], Optional[int]]] = None,
                 warm: Optional[Callable[[str], object]] = None) -> Optional[dict]:
    """The worker's share before the night's packs are built (`ffseed._nightly`). Off: None. Never raises."""
    if not enabled():
        return None
    try:
        from api.services import ffseed, ffseed_intraday
        if symbols is None:
            symbols = ffseed.fill_universe()
        if last_ts is None:
            from api.services import bars_sqlite
            last_ts = bars_sqlite.get_last_ts
        st = run(asof, symbols, last_ts=last_ts, warm=warm or _default_warm(),
                 reach_days=ffseed_intraday.reach_days())
        log.warning("[ffseed-daily] as-of %s: %d dailies behind, %d asked, %d advanced (%d to the as-of session), "
                    "%d unchanged, %d failed, %d not reached, in %.0f s; left alone %s; e.g. %s", asof,
                    st["candidates"], st["asked"], st["advanced"], st["reached"], st["unchanged"], st["failed"],
                    st["not_reached"], st["secs"], st["skipped"], ", ".join(st["reached_names"][:12]))
        return st
    except Exception as e:  # noqa: BLE001 - the packs are built whatever happened here
        log.warning("[ffseed-daily] the catch-up failed (the packs are built as the store is): %s", type(e).__name__)
        return None
