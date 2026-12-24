"""ONE AUTHORITY FOR A WEEKLY / MONTHLY BAR: THE RESAMPLE OF THE STORE'S OWN DAILY (2026-12-23). 🌑 DARK: BARS_WM_SOURCE.

WHY. A W / M chart whose own key is still empty draws the resample of the daily it holds (useBarSnapshotBars `_aggBars`,
customTfRows.deriveWmFromDaily); the answer that replaces it is the STORED W / M row, which is the resample of the
vendor's dailies AS THEY STOOD when the row was first fetched (`bars_fetch._fetch_weekly`), corrected since only for the
last 8 weeks / 3 months (`bars_fetch._wm_back_periods`). Every later correction of the daily (a vendor revision, a spike
repair, a basis change) left the older stored periods behind, so the chart drew one candle and the answer drew another:
CLEAN1222 SCKT W 2016-06-24 open 4.05 vs 3.82, 2026-11-20 volume 2,764,084 vs 2,772,243.
Measured 2026-12-23 (500 symbols, the public /api/bars, completed periods since 2021-12-20,
`tools/wm_source_measure.py`): see the PR. The classes below are the measured ones.

THE RULE (one spec; one implementation per language, held to each other by a fixture the server's own code writes,
`tools/wm_rule_make_js_fixture.py` -> app/src/utils/__fixtures__/wm_rule.json):
  * the daily rows are the SERVED daily (`bars_fetch._fmt_sqlite_bars`: the corrections ledger and rebuilt history
    applied), sessions only (`date_bar_keys.session_daily`);
  * a WEEK is the ISO week (Monday..Sunday) of each session, keyed by its Friday (`YYYY-MM-DD`) whatever sessions it
    holds: a holiday week (4 sessions), a half day, a week whose Friday is a holiday, an ISO week 53 / week 1 across a
    year end, all keep the Friday label; a MONTH is the calendar month keyed by its 1st;
  * open = the first session's open, high = the highest high, low = the lowest low, close = the last session's close,
    volume = the sum (a missing volume counts 0);
  * written and served at the store's grain (`bars_fetch._wm_image` = `bars_sqlite.stored_image`).
  Python: `bars_fetch._resample_weekly_iso` / `_resample_monthly_iso` (THE implementation; this module never restates it).
  JS: `utils/resampleBars.resample(daily, 'D', tf)` (and its incremental and column twins, already held to it).

WHAT THIS MODULE DECIDES: for every COMPLETED period the store holds (before the daily tail's period, the read overlay's
own), whether the store's row is the resample of the daily, and when not, which of these it is (`classify`):
  same          equal at the grain: nothing to do
  derive        the daily is complete for the period and on the row's basis: THE DAILY'S RESAMPLE IS SERVED (mode d)
  incomplete    the daily lacks a session of the period (a hole, or the daily starts inside it: SCKT 2016-06-24, where
                the stored week holds the two OTC sessions the daily does not): the stored row is kept (it is MORE complete)
  basis         the row's four prices sit at one ratio to the daily's (the daily misses an adjustment the W / M carries,
                AXIA before its 2025-11 step): kept, the daily's defect (bars_d_basis_repair), never spread
  d-coarser     the daily rows are 2-decimal and the row differs only inside that rounding (the 2-decimal daily before
                the store went 4-decimal; `daily_precision_heal`): kept, the row is the finer copy
  ahead-volume  the same four prices and MORE volume in the row: the row was bought later than the day (after-hours
                prints, the worker re-buys W / M until 20:00 ET): kept, the row is the later count
  ahead-range   the row holds trading the daily lacks: a higher high, a lower low, or more volume (bars_fetch
                `_wm_ahead_of_daily`, the guard of the reviews of #3001 F1 / #3023). A daily session stuck at its partial
                bar still counts every session, so "complete" alone never proves the daily: kept (review of #6304, H1)
  undone        a key a W / M undo restored (`bars_fetch._wm_reverted_keys`): never served over
Only `derive` changes anything; every other class is counted and named in the dry log, because each is a DAILY defect
for its own job to fix, after which the period becomes `derive` (or `same`) on its own.

THE SWITCH, read per call (bars-api and worker): BARS_WM_SOURCE =
  stored  (DEFAULT) nothing changes: the store's rows, as before this module.
  dry     the answers are unchanged; off the serving path (a bounded background job, at most once per symbol and timeframe
          per DRY_EVERY_S, one at a time) each W / M read's periods are classified, and every LOG_EVERY_S one line
          `[wm-source] (dry) {...}` (`railway logs`) gives the counts per class and the biggest `derive` changes.
  d       a W / M read serves the `derive` periods' resample, and hands them to the overlay's own logged write
          (`bars_fetch._wm_write`: compare-and-set against the row as read, `wm_rewrite_undo` in the same transaction,
          history_rev moved from the oldest period written so held copies re-read; `bars_fetch.wm_undo` takes it back).
          The seed builder is NOT on this switch: FFSEED_WM_SOURCE (default stored, `pack_mode`) until the worker's
          daily is proven equal to bars-api's (review of #6304, M4).
  The periods this module classes are those BEFORE the read overlay's span (`owned_from`: the last 8 weeks / 3
  months and the tail stay `bars_fetch._wm_back_periods`'), so one period has one derivation (review of #6304, M2).
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from typing import Callable, Dict, List, Optional, Sequence, Tuple

_log = logging.getLogger(__name__)

MODES = ("stored", "dry", "d")
CLASSES = ("same", "derive", "incomplete", "basis", "d-coarser", "ahead-volume", "ahead-range", "undone")
#: (review of #6304, M3) A UNIFORM RATIO FROM 0.05% UP IS ANOTHER BASIS. A cash-dividend adjustment multiplies all four
#: prices by ONE factor (1 - dividend / close: 0.1-1% for most payers), rounded only to the store's grain; a real
#: correction of a period moves one or two prices, not all four by one factor. So a ratio counts when every price sits
#: within GRAIN_ABS (the 4-decimal rounding) or a quarter of |k - 1| (capped at ONE_RATIO) of k x the daily's: two prices
#: equal and two moved 0.3% gives k = 1.0015 and misses that band by 4x (a `derive`, not a basis).
BASIS_MIN = 0.0005
ONE_RATIO = 0.005
GRAIN_ABS = 0.0001
COARSE_TICK = 0.01               # the 2-decimal daily's grain
_EPS = 1e-9
DRY_EVERY_S = 6 * 3600
LOG_EVERY_S = 900
TOP = 12


def mode() -> str:
    """"stored" (the default, and anything unknown) | "dry" | "d"."""
    v = os.environ.get("BARS_WM_SOURCE", "stored").strip().lower()
    return v if v in MODES else "stored"


# --------------------------------------------------------------------------------------------------------------------
# the pure part: a stored row against its period's daily
# --------------------------------------------------------------------------------------------------------------------

def _on_grid(x: float, tick: float) -> bool:
    q = x / tick
    return abs(q - round(q)) <= 1e-6


def _one_ratio(held: Sequence[float], derived: Sequence[float]) -> Optional[float]:
    """The ratio k when the four prices of `held` sit at ONE ratio to `derived` (every price within GRAIN_ABS or
    min(ONE_RATIO, |k - 1| / 4) of k x its daily price) and |k - 1| > BASIS_MIN; None otherwise."""
    try:
        hs, ds = [float(a) for a in held], [float(b) for b in derived]
        rs = [a / b for a, b in zip(hs, ds)]
    except (TypeError, ValueError, ZeroDivisionError):
        return None
    if len(rs) != 4 or any(r <= 0 for r in rs):
        return None
    k = sorted(rs)[1:3]
    k = (k[0] + k[1]) / 2
    if abs(k - 1.0) <= BASIS_MIN:
        return None
    band = min(ONE_RATIO, abs(k - 1.0) / 4)
    if any(abs(a - k * b) > max(GRAIN_ABS + _EPS, band * b) for a, b in zip(hs, ds)):
        return None
    return k


def classify(held: Sequence[float], image: Sequence[float], daily_prices: Sequence[Sequence[float]], *,
             complete: bool, undone: bool = False) -> str:
    """The class (`CLASSES`) of one completed period. `held`: the stored row's (o, h, l, c, v) at the grain; `image`: the
    daily's resample at the grain; `daily_prices`: the (o, h, l, c) of each daily row of the period; `complete`: the
    daily holds every session of the period (`bars_fetch._wm_period_rows_complete`)."""
    if tuple(held) == tuple(image):
        return "same"
    if undone:
        return "undone"
    if not complete:
        return "incomplete"
    if _one_ratio(held[:4], image[:4]) is not None:
        return "basis"
    prices_same = all(abs(float(a) - float(b)) <= _EPS for a, b in zip(held[:4], image[:4]))
    if prices_same:
        return "ahead-volume" if int(held[4] or 0) > int(image[4] or 0) else "derive"
    coarse = bool(daily_prices) and all(_on_grid(float(x), COARSE_TICK) for row in daily_prices for x in row)
    if coarse and not all(_on_grid(float(x), COARSE_TICK) for x in held[:4]) and all(
            abs(float(a) - float(b)) <= COARSE_TICK / 2 + 1e-7 for a, b in zip(held[:4], image[:4])):
        return "d-coarser"
    # (review of #6304, H1) the row holds trading the daily lacks (`bars_fetch._wm_ahead_of_daily`, at the grain)
    if float(held[1]) > float(image[1]) + _EPS or float(held[2]) < float(image[2]) - _EPS or (
            int(held[4] or 0) > int(image[4] or 0)):
        return "ahead-range"
    return "derive"


def change_bucket(held: Sequence[float], image: Sequence[float]) -> str:
    """How big a `derive` change is: the largest relative price move ("volume only" when none)."""
    m = 0.0
    for a, b in zip(held[:4], image[:4]):
        try:
            m = max(m, abs(float(a) - float(b)) / max(abs(float(b)), _EPS))
        except (TypeError, ValueError):
            pass
    if m <= _EPS:
        return "volume only"
    return "under 0.1%" if m < 0.001 else "0.1% to 1%" if m < 0.01 else "over 1%"


# --------------------------------------------------------------------------------------------------------------------
# the store's periods
# --------------------------------------------------------------------------------------------------------------------

def plan(ticker_up: str, tf: str, stored_rows: Sequence[Sequence], d_last: int,
         daily_rows: Optional[Sequence[Sequence]] = None) -> Dict[int, Tuple[str, tuple, Optional[dict]]]:
    """{period key: (class, held row (ts, o, h, l, c, v), derived period dict or None)} for every held COMPLETED period
    of `stored_rows` before the read overlay's own span (`owned_from`). `daily_rows`: the stored daily rows (ts, o, h, l,
    c, v) if already read. READ-ONLY. Raises on a store error (the callers keep the store's rows).
    ⛔ (review of #6304, M2) ONE OWNER PER PERIOD: the last 8 weeks / 3 months (and the tail) are `_wm_back_periods`'
    (`_wm_completed_only` and the overlay, which clean the daily one period at a time); this module takes only the
    periods before them, so two derivations of one week never take turns writing it.
    ⛔ (M1) completeness is read on the rows the bars are BUILT from (the formatted daily: `_fmt_sqlite_bars` drops
    null / non-positive prices, pre-listing rows, heals split gaps), never on the raw rows."""
    from api.services import bars_fetch as bf
    if tf not in ("W", "M") or not stored_rows or not d_last:
        return {}
    before = owned_from(tf, int(d_last))
    held = {int(r[0]): tuple(r[:6]) for r in stored_rows if int(r[0]) < before}
    if not held:
        return {}
    lo = bf._wm_period_start(tf, min(held))
    if daily_rows is None:
        daily_rows = bf._sqlite.get_bars_since(ticker_up, "D", lo - 1) or []
    by_period: Dict[int, list] = {}
    for r in daily_rows:
        ts = int(r[0])
        if ts >= lo:
            by_period.setdefault(bf._wm_key_of(tf, ts), []).append(r)
    reverted = bf._wm_reverted_keys(ticker_up, tf)
    daily = bf._fmt_sqlite_bars([r for k in sorted(by_period) if k in held for r in by_period[k]], "D", ticker_up)
    derived = bf._resample_weekly_iso(daily, ticker_up) if tf == "W" else bf._resample_monthly_iso(daily, ticker_up)
    dby = {int(p["t"].replace("-", "")): p for p in derived}
    built: Dict[int, list] = {}                # the formatted rows of each period (what the bars are made of)
    for b in daily:
        try:
            ymd = int(str(b["t"]).replace("-", ""))
        except (KeyError, TypeError, ValueError):
            continue
        built.setdefault(bf._wm_key_of(tf, ymd), []).append((ymd, b["o"], b["h"], b["l"], b["c"]))
    out: Dict[int, Tuple[str, tuple, Optional[dict]]] = {}
    for k, h in held.items():
        p = dby.get(k)
        if p is None:
            out[k] = ("incomplete", h, None)
            continue
        brows = built.get(k, [])
        hi = bf._wm_held_image(h)
        img = bf._wm_image(p)
        cls = classify(hi, img, [tuple(float(x) for x in r[1:5]) for r in brows],
                       complete=bf._wm_period_rows_complete(tf, k, brows, int(d_last)), undone=k in reverted)
        if cls == "derive" and not bf._wm_same_basis(img[0], hi[0], ticker_up, bf._wm_period_start(tf, k)):
            cls = "basis"                  # a split-sized step, or a declared split in the span: never spread
        out[k] = (cls, h, p)
    return out


def owned_from(tf: str, d_last: int) -> int:
    """The first period key the read overlay's own span holds (`bars_fetch._wm_back_start`: the last 8 weeks / 3 months
    before the daily tail's period, and the tail): this module classes only periods BEFORE it."""
    from api.services import bars_fetch as bf
    return min(bf._wm_back_start(tf, int(d_last)), bf._wm_key_of(tf, int(d_last)))


def apply(ticker_up: str, tf: str, stored_rows: list, d_last, *, write: bool = True,
          planned: Optional[dict] = None) -> Optional[list]:
    """MODE d, the read path: `stored_rows` with every `derive` period replaced by the daily's resample at the grain, and
    (`write`) those periods handed to the overlay's logged background write; None when nothing changes or nothing can be
    read (the caller serves its rows)."""
    from api.services import bars_fetch as bf
    try:
        got = planned if planned is not None else plan(ticker_up, tf, stored_rows, int(d_last or 0))
    except Exception:                      # noqa: BLE001 - the read serves the store as it is
        return None
    todo = [(k, h, p) for k, (cls, h, p) in got.items() if cls == "derive"]
    if not todo:
        return None
    by = {int(r[0]): tuple(r) for r in stored_rows}
    for k, _h, p in todo:
        by[k] = (k, *bf._wm_image(p))
    if write and not bf._roles.defer_to_leader("wm-write", f"{ticker_up}_{tf}"):
        pre = [by_h for _k, by_h, _p in todo]
        periods = [p for _k, _h, p in todo]
        bf._bounded_job(f"wmsource_{ticker_up}_{tf}", lambda: bf._wm_write(ticker_up, tf, periods, pre), 0.0,
                        sem=bf._WM_WRITE_SEM)
    return [by[k] for k in sorted(by)]


# --------------------------------------------------------------------------------------------------------------------
# the dry count (bars-api): counts per class, logged
# --------------------------------------------------------------------------------------------------------------------

_lock = threading.Lock()
_seen: Dict[Tuple[str, str], float] = {}
_tally: dict = {"symbols": 0, "periods": 0, "classes": {}, "derive": {}, "symbols_derive": 0, "failed": 0, "top": []}
_last_log = [time.monotonic()]
_busy = threading.Semaphore(1)


def _fresh_tally() -> dict:
    return {"symbols": 0, "periods": 0, "classes": {}, "derive": {}, "symbols_derive": 0, "failed": 0, "top": []}


def tally_plan(t: dict, ticker_up: str, tf: str, got: dict) -> None:
    """Add one symbol's plan to the tally `t` (in place)."""
    t["symbols"] += 1
    any_derive = False
    for k, (cls, h, p) in got.items():
        t["periods"] += 1
        t["classes"][f"{tf}:{cls}"] = t["classes"].get(f"{tf}:{cls}", 0) + 1
        if cls == "derive" and p is not None:
            from api.services import bars_fetch as bf
            hi, img = bf._wm_held_image(h), bf._wm_image(p)
            b = change_bucket(hi, img)
            t["derive"][f"{tf}:{b}"] = t["derive"].get(f"{tf}:{b}", 0) + 1
            any_derive = True
            move = max((abs(float(a) - float(c)) / max(abs(float(c)), _EPS) for a, c in zip(hi[:4], img[:4])),
                       default=0.0)
            t["top"].append((round(move, 6), ticker_up, tf, k, list(hi), list(img)))
    if any_derive:
        t["symbols_derive"] += 1
    if len(t["top"]) > 4 * TOP:
        t["top"] = sorted(t["top"], reverse=True)[:TOP]


def _flush(now: float) -> Optional[str]:
    global _tally
    with _lock:
        if now - _last_log[0] < LOG_EVERY_S or not _tally["symbols"]:
            return None
        t, _tally = _tally, _fresh_tally()
        _last_log[0] = now
    t["top"] = sorted(t["top"], reverse=True)[:TOP]
    line = "[wm-source] (dry) " + json.dumps(t, sort_keys=True, default=str)
    _log.warning(line)
    return line


def observe(ticker_up: str, tf: str, stored_rows: list, d_last, *, now: Optional[float] = None,
            run: Optional[Callable[[Callable[[], None]], None]] = None) -> bool:
    """MODE dry, the read path: classify this read's periods OFF the serving path (once per symbol and timeframe per
    DRY_EVERY_S, one at a time; `run` starts the job, a daemon thread by default). The answer is never touched. True when
    a job was started."""
    now = time.monotonic() if now is None else now
    key = (ticker_up, tf)
    with _lock:
        if now - _seen.get(key, -1e18) < DRY_EVERY_S:
            return False
        if len(_seen) > 50_000:
            _seen.clear()
        _seen[key] = now
    if not _busy.acquire(blocking=False):
        with _lock:
            _seen.pop(key, None)           # busy: asked again on a later read, no thread started (review of #6304, L1)
        return False
    rows = list(stored_rows)

    def job():
        try:
            got = plan(ticker_up, tf, rows, int(d_last or 0))
            with _lock:
                tally_plan(_tally, ticker_up, tf, got)
        except Exception:                  # noqa: BLE001 - a count never fails a read
            with _lock:
                _tally["failed"] += 1
        finally:
            _busy.release()
        _flush(time.monotonic())
    if run is not None:
        run(job)
    else:
        from api.services import bars_cpu_pin as _cpu_pin
        try:
            threading.Thread(target=_cpu_pin.bg(job), name="wm-source-dry", daemon=True).start()
        except Exception:   # (review of #6304 R2-2) a thread that never started must not hold the count shut until restart
            _busy.release()
            return False
    return True


def on_read(ticker_up: str, tf: str, stored_rows: list, d_last) -> list:
    """The one call of the bars-api read path (bars_fetch._get_bars_body, after the overlay): the rows to serve."""
    m = mode()
    if m == "stored" or tf not in ("W", "M") or not stored_rows or not d_last:
        return stored_rows
    if m == "dry":
        try:
            observe(ticker_up, tf, stored_rows, d_last)
        except Exception:                  # noqa: BLE001
            pass
        return stored_rows
    return apply(ticker_up, tf, stored_rows, d_last) or stored_rows


# --------------------------------------------------------------------------------------------------------------------
# the seed builder (worker): the packed W / M window, from the worker's own daily
# --------------------------------------------------------------------------------------------------------------------

def pack_mode() -> str:
    """(review of #6304, M4) THE SEED BUILDER'S OWN SWITCH, FFSEED_WM_SOURCE (default "stored"): the worker's daily is
    not proven equal to bars-api's (PR5 parity), so BARS_WM_SOURCE never reaches the packs. Arm it only once that
    parity is proven for the packed periods."""
    v = os.environ.get("FFSEED_WM_SOURCE", "stored").strip().lower()
    return v if v in MODES else "stored"


def pack_window(sym: str, tf: str, bars: List[dict], d_last, why: Optional[dict] = None) -> List[dict]:
    """The packed W / M window `bars` (served dicts) with its `derive` periods as the worker's daily resamples them
    (FFSEED_WM_SOURCE=d) or as they are (stored / dry). `d_last`: the as-of session; the worker's own daily tail is read
    and the earlier of the two used. `why` (the build's counter) is told each period's class as `wm-source-<class>` in
    dry and d. Never raises: on any error the window is packed as read."""
    m = pack_mode()
    if m == "stored" or tf not in ("W", "M") or not bars or not d_last:
        return bars
    try:
        from api.services import bars_fetch as bf
        S = str(sym).upper()
        own = bf._sqlite.get_last_ts(S, "D")
        if not own:
            return bars
        rows = [(int(str(b["t"]).replace("-", "")), b["o"], b["h"], b["l"], b["c"], b.get("v") or 0) for b in bars]
        got = plan(S, tf, rows, min(int(d_last), int(own)))
        if why is not None:
            for cls, _h, _p in got.values():
                if cls != "same":
                    why[f"wm-source-{cls}"] = why.get(f"wm-source-{cls}", 0) + 1
        if m != "d":
            return bars
        repl = {k: p for k, (cls, _h, p) in got.items() if cls == "derive" and p is not None}
        if not repl:
            return bars
        out = []
        for b in bars:
            k = int(str(b["t"]).replace("-", ""))
            p = repl.get(k)
            if p is None:
                out.append(b)
            else:
                o, h, l, c, v = bf._wm_image(p)
                out.append({**b, "o": o, "h": h, "l": l, "c": c, "v": v})
        return out
    except Exception:                      # noqa: BLE001 - the window as read
        return bars
