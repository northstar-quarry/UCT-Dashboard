"""The stored W / M series built from the store's OWN daily, so a week IS the sum of its days (2026-12-10). 🌑 DARK.

WHY. The stored weekly / monthly rows are the app's resample of the vendor's dailies AS THEY STOOD on the day each was
fetched (`bars_fetch._fetch_weekly` / `_fetch_monthly`). The daily kept being corrected afterwards (splits, basis, bad
prints, a partial bar finished the next morning) and the weekly kept its first value: on production 2026-11-27 W equalled
the resampled daily on every bar for 18 of 200 symbols, M for 2. A weekly chart that disagrees with its own daily is an
accuracy bug, and it keeps W / M off the device, which holds every daily already.

⛔ IT CHANGES NUMBERS MEMBERS SEE. `BARS_WM_FROM_D=1` is the ONE switch (default off); nothing is written, scheduled or
published without it. The dry run (`count`) writes nothing and needs no switch.
`BARS_WM_FROM_D=dry` runs that count in the nightly slot and LOGS it, every line starting `[wm-dry]` (`railway logs`): the
counts, then the 20 biggest price changes. It writes nothing to the bars store and publishes nothing.

WHAT IS REWRITTEN. A HELD, COMPLETED week / month behind the one in progress whose days the daily holds (from the first
daily on), to the app's own resample of the SERVED daily (`_fmt_sqlite_bars` -> `_resample_weekly_iso` / `_monthly_iso`:
the same week, month and holiday rules as a read). The period in progress and the ones since are the read overlay's
already (`bars_fetch._wm_overlay`). Rows older than the daily stay. A period the daily lacks a session of stays unless it
already agrees.

A SUSPECT DAILY IS NEVER SPREAD (`suspect`): the whole ticker is skipped and named, with nothing written:
  splits-unknown  no corporate-action metadata and the vendor's split list could not be read
  split-missing   a declared split the stored daily does not carry (SMU's 1-for-6)
  step            a split-sized one-session step nothing declares
  basis           a completed period whose four prices sit at ONE other ratio to the stored row's (two price bases)
  disagree        a completed period more than DISAGREE_PCT away and not merely a partial stored bar
The last three are lifted by naming the ticker in `<DATA_DIR>/wm_from_daily_proven.txt` (its daily was proven by hand);
the first two never are.

THE WRITE is the overlay's own (`bars_fetch._wm_write`): compare-and-set against the row the plan read, the old and new
row logged to `wm_rewrite_undo` in the SAME transaction, history_rev moved. `undo(SYM)` restores (`bars_fetch.wm_undo`), and
an undone period is never rewritten. Nightly, leader only, resumable (`<DATA_DIR>/wm_from_daily.json`), at most
`BARS_WM_FROM_D_CAP` tickers WRITTEN a night (400).

THE DEVICE. A ticker whose served W and M equal its daily's, checked after the write, is recorded (`wm_from_daily` table:
the history revs it was checked at); the nightly seed build names those still at these revs in the manifest
(`wm_from_d`), and only for them does a device build W / M from the daily it holds (deviceStore/resample.deriveServed).

    python -m api.services.wm_from_daily count [--out FILE] [SYM ...]     # writes nothing
    python -m api.services.wm_from_daily undo SYM
"""
from __future__ import annotations

import json
import logging
import os
import time
from datetime import date, datetime, timedelta
from typing import Callable, Dict, Iterable, List, Optional
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
TFS = ("W", "M")
ROWS = 60000                      # every stored row
DISAGREE_PCT = 5.0                # a completed period further than this from its stored row, not a partial bar: suspect
BASIS_PCT = 1.0                   # four prices at one ratio this far from 1: another price basis
_ONE_RATIO = 0.005                # ...the four ratios within this of each other
STEP_RATIOS = tuple(range(2, 21)) + (25, 30, 40, 50, 100)
_STEP_TOL = 0.03
SPLIT_SPAN_DAYS = 730             # the vendor's split list read once a run, for tickers with cold metadata
OK = "ok"
BUCKETS = ("volume only", "under 0.1%", "0.1% to 1%", "over 1%")


def enabled() -> bool:
    return os.environ.get("BARS_WM_FROM_D", "0") == "1"


def dry() -> bool:
    return os.environ.get("BARS_WM_FROM_D", "0").strip().lower() == "dry"


def nightly_cap() -> int:
    try:
        return max(0, int(os.environ.get("BARS_WM_FROM_D_CAP", "400") or 400))
    except ValueError:
        return 400


def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def universe() -> List[str]:
    from api.services import bars_sqlite
    return sorted({r[0] for r in bars_sqlite._conn().execute(
        "SELECT DISTINCT ticker FROM series_meta WHERE tf IN ('W', 'M')").fetchall()})


def proven() -> frozenset:
    """Tickers whose daily was proven by hand (one a line): the `step` / `basis` / `disagree` doubts are lifted for them."""
    try:
        with open(_path("wm_from_daily_proven.txt"), encoding="utf-8") as f:
            return frozenset(x.strip().upper() for x in f if x.strip() and not x.startswith("#"))
    except OSError:
        return frozenset()


def vendor_splits(today: Optional[date] = None) -> Optional[Dict[str, list]]:
    """{vendor ticker: [(date, ratio)]} of the last SPLIT_SPAN_DAYS, or None when the vendor did not answer whole."""
    from api.services import ffseed
    from api.services.reference_corp_actions import split_ratio
    today = today or datetime.now(_ET).date()
    try:
        rows = ffseed._massive_split_range((today - timedelta(days=SPLIT_SPAN_DAYS)).isoformat(), today.isoformat())
    except Exception as e:  # noqa: BLE001 - no list: tickers with cold metadata are then skipped
        _log.warning("[wm-from-daily] the split list could not be read: %s", type(e).__name__)
        return None
    out: Dict[str, list] = {}
    for r in rows:
        ratio = split_ratio(r.get("split_from"), r.get("split_to"))
        if r.get("ticker") and r.get("execution_date") and ratio:
            out.setdefault(str(r["ticker"]).upper(), []).append((str(r["execution_date"])[:10], ratio))
    return out


def _declared(sym: str, splits: Optional[Dict[str, list]]) -> Optional[list]:
    """The splits declared for `sym`: its corporate-action metadata when it holds a real answer, plus the vendor's list;
    None when neither is known."""
    from api.services import bars_sanitize, ffseed
    from api.services.massive import to_polygon_symbol
    meta = bars_sanitize._meta_cached(sym)
    cold = ffseed.meta_is_cold(meta)
    if cold and splits is None:
        return None
    own = [] if cold else list(meta.get("splits") or [])
    have = {str(d)[:10] for d, _r in own}
    return own + [s for s in (splits or {}).get(to_polygon_symbol(sym).upper(), []) if s[0] not in have]


def _pct(old, new) -> float:
    """The largest price change of a row, in percent."""
    return max((abs(n / o - 1.0) if o else 1.0) for o, n in zip(old[:4], new[:4])) * 100.0


def bucket_of(old, new) -> str:
    if tuple(old[:4]) == tuple(new[:4]):
        return BUCKETS[0]
    p = _pct(old, new)
    return BUCKETS[1] if p < 0.1 else BUCKETS[2] if p < 1.0 else BUCKETS[3]


def _step(bars: list) -> bool:
    """A one-session split-sized step (a clean ratio, at the open AND the close): nothing but a split, or a daily
    missing one, usually makes it. A false alarm only skips the ticker."""
    for a, b in zip(bars, bars[1:]):
        x, y = a["c"] / b["o"], a["c"] / b["c"]
        if 0.6 < y < 1.6:                       # (nearly every bar: no ratio of STEP_RATIOS is inside this)
            continue
        for k in STEP_RATIOS:
            for r in (float(k), 1.0 / k):
                if abs(x / r - 1.0) <= _STEP_TOL and abs(y / r - 1.0) <= _STEP_TOL:
                    return True
    return False


def _doubt(old, new) -> Optional[str]:
    """'basis' | 'disagree' | None for one completed period: its stored row against the daily's."""
    ratios = [o / n for o, n in zip(old[:4], new[:4]) if n]
    if max(ratios) - min(ratios) <= _ONE_RATIO and abs(ratios[0] - 1.0) * 100.0 > BASIS_PCT:
        return "basis"
    partial = old[1] <= new[1] and old[2] >= new[2] and (old[4] or 0) < (new[4] or 0)
    return "disagree" if _pct(old, new) > DISAGREE_PCT and not partial else None


def _iso(key: int) -> str:
    s = str(int(key))
    return f"{s[:4]}-{s[4:6]}-{s[6:]}"


def plan_symbol(sym: str, splits: Optional[Dict[str, list]] = None, trusted: frozenset = frozenset()) -> dict:
    """READ ONLY. {"sym", "suspect": reason | None, "tfs": {tf: [[key, old(o,h,l,c,v), new(o,h,l,c,v)]]},
    "open": {tf: n} periods left as stored that still differ, "older": a W / M row before the daily's first}."""
    from api.services import bars_fetch as bf, bars_sanitize
    S = sym.upper()
    out = {"sym": S, "suspect": None, "tfs": {}, "open": {}, "older": False}
    with bars_sanitize.suppress_meta_warm():
        raw = bf.read_newest(S, "D", ROWS)
        if not raw:
            return out
        declared = _declared(S, splits)
        if declared is None:
            return {**out, "suspect": "splits-unknown"}
        stored_d = bf._fmt_sqlite_bars(raw, "D", None)          # the rows as stored: no heal hides a missing split
        if declared and bars_sanitize.unadjusted_splits(stored_d, declared):
            return {**out, "suspect": "split-missing"}
        served_d = bf._fmt_sqlite_bars(raw, "D", S)
        if not served_d:
            return out
        if S not in trusted and _step(served_d):
            return {**out, "suspect": "step"}
        first, last = int(served_d[0]["t"].replace("-", "")), int(served_d[-1]["t"].replace("-", ""))
        for tf in TFS:
            rows = {int(r[0]): tuple(r[1:6]) for r in bf.read_newest(S, tf, ROWS) or [] if None not in r[1:5]}
            if not rows:
                continue
            rs = bf._resample_weekly_iso(served_d, S) if tf == "W" else bf._resample_monthly_iso(served_d, S)
            new = {int(p["t"].replace("-", "")): (float(p["o"]), float(p["h"]), float(p["l"]), float(p["c"]),
                                                  int(p["v"] or 0)) for p in rs}
            k0, k1 = bf._wm_key_of(tf, first), bf._wm_key_of(tf, last)
            older = min(rows) < k0
            out["older"] = out["older"] or older
            reverted = bf._wm_reverted_keys(S, tf)
            todo, left = [], 0
            for k in sorted(set(rows) | set(new)):
                # (the first daily's period may hold sessions from before it: the daily's only when the series starts there)
                if k < k0 or k >= k1 or (k == k0 and older):
                    continue
                old, want = rows.get(k), new.get(k)
                if old is not None and want is not None:
                    old = (float(old[0]), float(old[1]), float(old[2]), float(old[3]), int(old[4] or 0))
                    if old == want:
                        continue
                days = [r for r in raw if bf._wm_key_of(tf, int(r[0])) == k] if want is not None else []
                if old is None or want is None or k in reverted or not bf._wm_period_rows_complete(
                        tf, k, days, last, first if k == k0 else None):
                    left += 1
                    continue
                doubt = None if S in trusted else _doubt(old, want)
                if doubt:
                    return {**out, "suspect": doubt, "tfs": {}, "open": {}}
                todo.append([k, list(old), list(want)])
            if todo:
                out["tfs"][tf] = todo
            if left:
                out["open"][tf] = left
    return out


def agrees(sym: str) -> bool:
    """Do the stored W and M of `sym` equal its daily's, row for row, over the whole daily?"""
    p = plan_symbol(sym, splits={}, trusted=frozenset([sym.upper()]))
    return not p["suspect"] and not p["tfs"] and not p["open"] and not p["older"]


# ── the dry run ──────────────────────────────────────────────────────────────────────────────────────────────────

def count(symbols: Optional[Iterable[str]] = None, *, plan_one: Callable[..., dict] = plan_symbol,
          splits=vendor_splits, top: int = 20, stop: Callable[[], bool] = lambda: False, pause: float = 0.0) -> dict:
    """WRITES NOTHING. What a full run would change: tickers, bars by size, tickers skipped by reason, and the `top`
    biggest price changes (one a ticker) with old and new values. `stop` ends it early (`last`: the last ticker read)."""
    sp, trusted = splits(), proven()
    res = {"tickers": 0, "changed": 0, "same": 0, "skipped": {}, "failed": 0,
           "bars": {tf: {b: 0 for b in BUCKETS} for tf in TFS}, "left": {tf: 0 for tf in TFS}, "top": [],
           "done": True, "last": None}
    worst = []
    for sym in (list(symbols) if symbols is not None else universe()):
        if stop():
            res["done"] = False
            break
        res["tickers"] += 1
        res["last"] = sym
        time.sleep(pause)
        try:
            p = plan_one(sym, sp, trusted)
        except Exception as e:  # noqa: BLE001 - one bad series never ends the count
            _log.warning("[wm-from-daily] count %s: %s", sym, type(e).__name__)
            res["failed"] += 1
            continue
        if p["suspect"]:
            res["skipped"][p["suspect"]] = res["skipped"].get(p["suspect"], 0) + 1
            continue
        for tf, n in p["open"].items():
            res["left"][tf] += n
        res["changed" if p["tfs"] else "same"] += 1
        best = None
        for tf, rows in p["tfs"].items():
            for k, old, new in rows:
                res["bars"][tf][bucket_of(old, new)] += 1
                pct = _pct(old, new)
                if pct > 0 and (best is None or pct > best["pct"]):
                    best = {"sym": p["sym"], "tf": tf, "t": _iso(k), "pct": round(pct, 3), "old": old, "new": new}
        if best:
            worst.append(best)
    res["top"] = sorted(worst, key=lambda x: -x["pct"])[:top]
    return res


#: the dry run's own place in the universe (its file, never the bars store): a night that ran out of time goes on
_DRY_STATE = "wm_from_daily_dry.json"
DRY_PREFIX = "[wm-dry]"


def dry_run(*, stop: Callable[[], bool] = lambda: False, splits=vendor_splits, pause: float = 0.02) -> dict:
    """One night's count, LOGGED (`DRY_PREFIX`); from where the last unfinished one stopped."""
    cursor = _load_state(_DRY_STATE).get("cursor") or ""
    todo = [s for s in universe() if s > cursor]
    res = count(todo, splits=splits, stop=stop, pause=pause)
    _save_state({"cursor": "" if res["done"] else res["last"] or cursor, "at": time.time()}, _DRY_STATE)
    head = {k: v for k, v in res.items() if k != "top"}
    _log.warning("%s summary after=%s of=%d %s", DRY_PREFIX, cursor or "-", len(todo), json.dumps(head, sort_keys=True))
    for i, x in enumerate(res["top"], 1):
        _log.warning("%s top %d %s %s %s %.2f%% old %s new %s", DRY_PREFIX, i, x["sym"], x["tf"], x["t"], x["pct"],
                     ",".join(f"{v:g}" for v in x["old"]), ",".join(f"{v:g}" for v in x["new"]))
    return res


# ── the nightly run ──────────────────────────────────────────────────────────────────────────────────────────────

_DDL = ("CREATE TABLE IF NOT EXISTS wm_from_daily (ticker TEXT PRIMARY KEY, status TEXT NOT NULL, d_rev INTEGER,"
        " w_rev INTEGER, m_rev INTEGER, at REAL NOT NULL) WITHOUT ROWID")


def _revs(c, sym: str) -> tuple:
    got = {tf: r for tf, r in c.execute("SELECT tf, history_rev FROM series_meta WHERE ticker=? AND tf IN ('D','W','M')",
                                        (sym,)).fetchall()}
    return tuple(int(got.get(tf) or 0) for tf in ("D", "W", "M"))


def _record(sym: str, status: str) -> None:
    from api.services import bars_sqlite
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        c.execute(_DDL)
        c.execute("INSERT OR REPLACE INTO wm_from_daily VALUES (?, ?, ?, ?, ?, ?)",
                  (sym, status, *_revs(c, sym), time.time()))
        c.commit()
        bars_sqlite._committed(c)


def _checked(sym: str) -> bool:
    """Was `sym` found in agreement, and has no history of its D, W or M moved since?"""
    from api.services import bars_sqlite
    c = bars_sqlite._conn()
    try:
        r = c.execute("SELECT status, d_rev, w_rev, m_rev FROM wm_from_daily WHERE ticker=?", (sym,)).fetchone()
    except Exception:  # noqa: BLE001 - no table yet
        return False
    return bool(r) and r[0] == OK and tuple(int(x or 0) for x in r[1:]) == _revs(c, sym)


def device_symbols() -> List[str]:
    """The tickers whose stored W and M are their daily's, as checked: what a device may build from its own daily."""
    from api.services import bars_sqlite
    c = bars_sqlite._conn()
    try:
        names = [r[0] for r in c.execute("SELECT ticker FROM wm_from_daily WHERE status=? ORDER BY ticker", (OK,)).fetchall()]
    except Exception:  # noqa: BLE001 - no table: nobody
        return []
    return [s for s in names if _checked(s)]


def _load_state(name: str = "wm_from_daily.json") -> dict:
    try:
        with open(_path(name), encoding="utf-8") as f:
            s = json.load(f)
        return s if isinstance(s, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_state(s: dict, name: str = "wm_from_daily.json") -> None:
    p = _path(name)
    tmp = f"{p}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(s, f, sort_keys=True)
    os.replace(tmp, p)


def run(cap: Optional[int] = None, *, symbols: Optional[List[str]] = None, splits=vendor_splits,
        stop: Callable[[], bool] = lambda: False, pause: float = 0.01) -> dict:
    """One night: from the saved ticker on, at most `cap` tickers written. Refuses unless the switch is on."""
    from api.services import bars_api_roles, bars_fetch as bf
    if not enabled():
        return {"refused": "BARS_WM_FROM_D is off"}
    if not bf._wm_back_write_enabled():
        return {"refused": "BARS_WM_BACK_WRITE=0"}
    bars_api_roles.leader_only("wm from daily")
    cap = nightly_cap() if cap is None else cap
    state = _load_state()
    cursor = state.get("cursor") or ""
    sp, trusted = splits(), proven()
    res = {"written": 0, "rows": 0, "agree": 0, "skipped": {}, "failed": 0, "done": True}
    for sym in (sorted(symbols) if symbols is not None else universe()):
        if sym <= cursor:
            continue
        if res["written"] >= cap or stop():
            res["done"] = False
            break
        cursor = sym
        try:
            if _checked(sym):
                res["agree"] += 1
                continue
            p = plan_symbol(sym, sp, trusted)
            if p["suspect"]:
                res["skipped"][p["suspect"]] = res["skipped"].get(p["suspect"], 0) + 1
                _record(sym, f"suspect:{p['suspect']}")
                continue
            for tf, rows in p["tfs"].items():
                todo = [{"t": _iso(k), "o": n[0], "h": n[1], "l": n[2], "c": n[3], "v": n[4]} for k, _o, n in rows]
                res["rows"] += bf._wm_write(sym, tf, todo, [(k, *o) for k, o, _n in rows])
            if p["tfs"]:
                res["written"] += 1
                bf.cache.delete_prefix(f"bars_{sym}_")
            good = agrees(sym)
            res["agree"] += good
            _record(sym, OK if good else "older" if p["older"] else "open")
        except Exception as e:  # noqa: BLE001 - one bad series never ends the night
            _log.warning("[wm-from-daily] %s: %s: %s", sym, type(e).__name__, e)
            res["failed"] += 1
        finally:
            _save_state({"cursor": cursor, "at": time.time()})
        time.sleep(pause)
    if res["done"]:
        _save_state({"cursor": "", "at": time.time(), "passes": int(state.get("passes") or 0) + 1})
    _log.warning("[wm-from-daily] %s", res)
    return res


def undo(sym: str) -> dict:
    """Restore `sym`'s newest W and M rewrite (compare-and-set; an undone period is never rewritten)."""
    from api.services import bars_fetch as bf
    return {tf: bf.wm_undo(sym, tf) for tf in TFS}


NIGHT_MAX_S = 2 * 3600            # one night's work, at most...
NIGHT_START_MIN, NIGHT_LAST_START_MIN, NIGHT_END_MIN = 190, 300, 360     # ...started 03:10-05:00 ET, over by 06:00


def _pack_building() -> bool:
    """Is this process building the seed packs (the worker, some nights past 03:10 ET)?"""
    try:
        from api.services import ffseed
        return bool(ffseed.building())
    except Exception:  # noqa: BLE001
        return False


def night_due(now: datetime, last: Optional[date]) -> bool:
    """May tonight's work start? Once a day, off-hours, and never beside a pack build: it waits for one to end, and gives
    the night up when none of the window is left."""
    m = now.hour * 60 + now.minute
    return last != now.date() and NIGHT_START_MIN <= m < NIGHT_LAST_START_MIN and not _pack_building()


def night_over(now: datetime, started: float) -> bool:
    """Must the work under way stop? Its time is up, the morning is here, or a pack build has begun."""
    return (time.monotonic() - started > NIGHT_MAX_S or now.hour * 60 + now.minute >= NIGHT_END_MIN
            or _pack_building())


def night() -> dict:
    """Tonight's work, by the switch: the count, logged (`dry`), or the run (`1`)."""
    started = time.monotonic()

    def stop() -> bool:
        return night_over(datetime.now(_ET), started)
    return dry_run(stop=stop) if dry() else run(stop=stop)


def start_nightly_loop() -> bool:
    """03:10 ET every day, leader only, low priority (the background lane, off the serving CPU). Not started at all unless
    BARS_WM_FROM_D is 1 or dry."""
    from api.services import bars_api_roles, bars_cpu_pin
    if not (enabled() or dry()) or bars_api_roles.role() == "follower":
        return False

    def _loop():
        last = None
        while True:
            time.sleep(60)
            now = datetime.now(_ET)
            if night_due(now, last):
                last = now.date()
                try:
                    from api.services import bg_lane
                    with bg_lane.turn("wm-from-daily"):
                        night()
                except Exception as e:  # noqa: BLE001
                    _log.warning("[wm-from-daily] the night failed: %s", type(e).__name__)
    bars_cpu_pin.background_thread(_loop, "wm-from-daily-nightly").start()
    return True


def _main(argv: List[str]) -> int:
    if argv[:1] == ["undo"] and len(argv) == 2:
        print(json.dumps(undo(argv[1])))
        return 0
    if argv[:1] == ["count"]:
        rest, out = argv[1:], None
        if rest[:1] == ["--out"]:
            out, rest = rest[1], rest[2:]
        text = json.dumps(count([s.upper() for s in rest] or None), indent=1)
        if out:
            with open(out, "w", encoding="utf-8") as f:
                f.write(text)
        print(text)
        return 0
    print(__doc__.split("\n\n")[-1])
    return 2


if __name__ == "__main__":
    import sys
    sys.exit(_main(sys.argv[1:]))
