"""THE SPIKE REPAIR'S ROWS REACH THE DEVICE PACKS (2026-12-11).

WHY. Tonight's typed-ticker probe drew SRE 5m 2026-12-10 10:10 ET from the DEVICE copy with a high of 80.70, where the
server has 79.799 (its 15m: 80.70 staged to 80.191). bars-api's spike repair (`spike_repair`, inside its settle)
re-aggregates a vendor bar's flagged wick from the bar's trades and re-derives the day's 15m / 30m / 60m; it runs on
bars-api only. The worker reads the vendor's aggregates, print included, its store is what the nightly device packs are
built from, and nothing ever brought bars-api's repaired rows back: R2 deltas flow worker -> pods (where #4734's merge
rule keeps the repair from being overwritten), never the other way.

THE SHARE. Three parts:
  * BARS-API PUBLISHES (`publish_day`): when the repair marks a day done (`spike_repair.run_day` -> `mark_done`), the
    leader writes that day's repaired rows to R2 (`KEY`): for every ticker the repair changed, the rows at its
    repaired keys (1m / 5m, or 15m on a day without 5m) and the 15m / 30m / 60m buckets holding them, as bars-api now
    stores them (the settle re-derived those), with the repair's instant. READ ONLY here; one object a day.
  * THE WORKER APPLIES (`run_due`, from the seed loop): once BOTH packs of the newest published session D are out (the
    extended-hours ones, or their window closed: `ffseed_intraday.cannot_run`) and before the next session's 1m pass
    (FFSEED_1M_AFTER_MIN, 16:20 ET), so no build or pass of either session has a completeness proof that a write voids.
    Each repaired key is recorded in the worker's own `spike_repaired_keys` first (so #4629's rule in `put_bars` keeps
    every later vendor read, the previous-session re-read included, from putting the print back), then the rows are
    written with `put_bars(checked_at=<repair instant>)`, only where the worker holds that bar. The write moves the
    series' `history_rev`, and the next pack and its delta carry the changed bars to a device holding the bad copy
    (`ffseed_delta.build_delta` compares every bar of a symbol's window: a changed one is merged, column for column,
    and proven). The applied days are kept (`_APPLIED_FILE`).
  * THE EXTENDED-HOURS PACKS APPLY THE DAY IN MEMORY (`overlay`): they are built after the main packs, often after
    bars-api's repair of the as-of day, so `ffseed_eth` lays that day's rows over what it reads (no store write).
ACCEPTED LIMIT: the main packs are built at 20:15 ET, before bars-api's settle of that day, so a print of the as-of day
stays in them for that one night.

Off: SPIKE_SHARE=0 (both sides).
"""
from __future__ import annotations

import gzip
import json
import logging
import os
from datetime import date, datetime
from typing import Callable, Dict, List, Optional

log = logging.getLogger(__name__)
KEY = "spike-repaired/{ymd}.json.gz"
VERSION = 1
#: the tiers bars-api's repair writes, and the derived tiers the settle re-derives from them
BASE_TFS = ("1", "5", "15")
DERIVED_TFS = ("15", "30", "60")
#: sessions back from the newest published one whose object the worker still applies
DAYS_BACK = 10
_APPLIED_FILE = "spike_share_applied.json"


def enabled() -> bool:
    return os.environ.get("SPIKE_SHARE", "1").strip() != "0"


# ── bars-api: the object of one repaired day ─────────────────────────────────────────────────────────────────────────

def _bucket(tf: str, t: int) -> int:
    from api.services import bars_fetch
    return bars_fetch._derived_bucket_start(tf, int(t))


def day_object(ymd: int) -> dict:
    """{"v", "ymd", "tickers": {ticker: {"at", "keys": {tf: [ts]}, "rows": {tf: [[t, o, h, l, c, v]]}}}} of the repair's
    record for ET day `ymd`, the rows as this store holds them now. READ ONLY."""
    from api.services import bars_sqlite
    c = bars_sqlite._conn()
    try:
        got = c.execute("SELECT ticker, tf, ts, at FROM spike_repaired_keys WHERE ymd=? ORDER BY ticker, tf, ts",
                        (int(ymd),)).fetchall()
    except Exception:  # noqa: BLE001 - no table: nothing was repaired here
        got = []
    by: Dict[str, dict] = {}
    for sym, tf, ts, at in got:
        e = by.setdefault(str(sym), {"at": 0.0, "keys": {}})
        e["keys"].setdefault(str(tf), []).append(int(ts))
        e["at"] = max(e["at"], float(at))
    out = {}
    for sym, e in by.items():
        want: Dict[str, set] = {tf: set(ks) for tf, ks in e["keys"].items()}
        base = [int(t) for tf in ("1", "5") for t in e["keys"].get(tf, ())] or e["keys"].get("15", [])
        for tf in DERIVED_TFS:
            if tf == "15" and "15" in e["keys"] and not any(e["keys"].get(b) for b in ("1", "5")):
                continue                                   # a 15m-only day: its keys are the rows
            want.setdefault(tf, set()).update(_bucket(tf, t) for t in base)
        rows: Dict[str, list] = {}
        for tf, ks in want.items():
            if not ks:
                continue
            held = c.execute(f"SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts IN "
                             f"({','.join('?' * len(ks))}) ORDER BY ts", (sym, tf, *sorted(ks))).fetchall()
            got_rows = [[int(r[0]), *(float(x) for x in r[1:5]), int(r[5] or 0)] for r in held if None not in r[1:5]]
            if got_rows:
                rows[tf] = got_rows
        if rows:
            out[sym] = {"at": e["at"], "keys": {tf: sorted(ks) for tf, ks in e["keys"].items()}, "rows": rows}
    return {"v": VERSION, "ymd": int(ymd), "tickers": out}


def publish_day(d: date, *, put: Optional[Callable[[str, bytes, str], bool]] = None) -> Optional[dict]:
    """Write day `d`'s object to R2 (bars-api's leader, after `spike_repair.mark_done`). Stats, or None when off, not
    the leader, or R2 not configured. Never raises."""
    try:
        if not enabled():
            return None
        from api.services import bars_api_roles, data_sync
        if bars_api_roles.is_follower():
            return None
        if put is None:
            if not data_sync.credentials_ok():
                return None
            put = data_sync.put_bytes
        ymd = int(d.strftime("%Y%m%d"))
        obj = day_object(ymd)
        body = gzip.compress(json.dumps(obj, sort_keys=True, separators=(",", ":")).encode("ascii"), 6, mtime=0)
        ok = bool(put(KEY.format(ymd=ymd), body, "application/gzip"))
        st = {"ymd": ymd, "tickers": len(obj["tickers"]), "bytes": len(body), "uploaded": ok}
        log.info("[spike-share] published %s", st)
        return st
    except Exception as e:  # noqa: BLE001 - the repair itself stands; only the share is late
        log.warning("[spike-share] publish of %s failed: %s", d, type(e).__name__)
        return None


# ── reading an object (the worker, the extended-hours packs) ────────────────────────────────────────────────────────

def load_day(ymd: int, *, get: Optional[Callable[[str], Optional[bytes]]] = None) -> Optional[dict]:
    """Day `ymd`'s object, or None (not published yet, unreadable, another version). Never raises."""
    try:
        if get is None:
            from api.services import data_sync
            get = data_sync.get_bytes
        raw = get(KEY.format(ymd=int(ymd)))
        if not raw:
            return None
        obj = json.loads(gzip.decompress(raw))
        if isinstance(obj, dict) and obj.get("v") == VERSION and int(obj.get("ymd") or 0) == int(ymd) \
                and isinstance(obj.get("tickers"), dict):
            return obj
    except Exception as e:  # noqa: BLE001
        log.warning("[spike-share] object %s unreadable: %s", ymd, type(e).__name__)
    return None


_maps: Dict[int, dict] = {}


def _overlay_map(ymd: int) -> Dict[str, Dict[str, Dict[int, list]]]:
    """{ticker: {tf: {t: row}}} of day `ymd`'s object; kept in this process once read (a miss is asked again: the object
    may be published later the same night)."""
    if int(ymd) in _maps:
        return _maps[int(ymd)]
    obj = load_day(ymd) if enabled() else None
    got = {sym: {tf: {int(r[0]): r for r in rows} for tf, rows in (e.get("rows") or {}).items()}
           for sym, e in ((obj or {}).get("tickers") or {}).items()}
    if obj is not None:
        _maps.clear()                                       # one night's object at a time
        _maps[int(ymd)] = got
    return got


def overlay(sym: str, tf: str, bars: List[dict], ymd: int) -> List[dict]:
    """`bars` (served rows, unix `t`) with day `ymd`'s repaired rows of (sym, tf) laid over the bars they replace: the same
    list when there are none. Never raises."""
    try:
        rep = _overlay_map(int(ymd)).get(str(sym).upper(), {}).get(str(tf))
        if not rep:
            return bars
        out = []
        for b in bars:
            r = rep.get(int(b["t"])) if isinstance(b.get("t"), (int, float)) else None
            out.append(b if r is None else {**b, "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]})
        return out
    except Exception as e:  # noqa: BLE001 - the pack keeps what the store read
        log.warning("[spike-share] overlay of %s tf=%s failed: %s", sym, tf, type(e).__name__)
        return bars


# ── the worker: applying the published days to its own store ────────────────────────────────────────────────────────

def apply_day(obj: dict) -> dict:
    """Write one day's object into THIS store (see THE SHARE). {"tickers", "rows", "skipped"}."""
    from api.services import bars_sqlite, spike_repair
    st = {"ymd": obj.get("ymd"), "tickers": 0, "rows": 0, "skipped": 0}
    for sym, e in (obj.get("tickers") or {}).items():
        at = float(e.get("at") or 0.0)
        wrote = False
        for tf, ks in (e.get("keys") or {}).items():
            if tf in BASE_TFS and ks:
                spike_repair.record_keys(sym, tf, ks, at)         # BEFORE the write (as the repair itself does)
        for tf, rows in (e.get("rows") or {}).items():
            ts = [int(r[0]) for r in rows]
            if not ts:
                continue
            held = {int(r[0]) for r in bars_sqlite.get_bars_since(sym, tf, min(ts) - 1) if int(r[0]) <= max(ts)}
            mine = [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]} for r in rows
                    if int(r[0]) in held]                          # never a bar this store does not hold
            st["skipped"] += len(rows) - len(mine)
            if mine:
                n = int(bars_sqlite.put_bars(sym, tf, mine, checked_at=at) or 0)
                st["rows"] += n
                wrote = wrote or n > 0
        st["tickers"] += wrote
    return st


def _applied_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _APPLIED_FILE)


def load_applied() -> set:
    try:
        with open(_applied_path(), encoding="ascii") as f:
            got = json.load(f)
        return {int(x) for x in got.get("days") or ()} if isinstance(got, dict) else set()
    except Exception:  # noqa: BLE001 - unreadable: applying again only rewrites the same rows
        return set()


def save_applied(days: set) -> None:
    try:
        tmp = _applied_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump({"days": sorted(days)[-4 * DAYS_BACK:]}, f)
        os.replace(tmp, _applied_path())
    except Exception:  # noqa: BLE001
        log.warning("[spike-share] could not write the applied days")


def _eth_done(asof: date, now: datetime) -> bool:
    """The extended-hours packs of `asof` are out, off, or can no longer be built (their quiet gap closed)."""
    from api.services import ffseed_eth, ffseed_intraday
    if not ffseed_eth.enabled():
        return True
    held = ffseed_eth._held()
    if held and str(held.get("asof") or "") >= asof.isoformat():
        return True
    return now.timestamp() >= ffseed_intraday.gap_end(asof)


def due(now: Optional[datetime] = None) -> Optional[date]:
    """The newest published session D when the worker may write now: both of D's packs are out and the next session's
    1m pass has not begun. None otherwise."""
    from api.services import ffseed, ffseed_onemin
    if not enabled():
        return None
    now = now or datetime.now(ffseed.ET)
    try:
        ymd = int(ffseed._read_marker() or 0)
    except Exception:  # noqa: BLE001
        return None
    if not ymd:
        return None
    asof = date(ymd // 10000, ymd // 100 % 100, ymd % 100)
    nxt = ffseed.next_session(asof)
    pass_at = datetime(nxt.year, nxt.month, nxt.day, tzinfo=ffseed.ET).timestamp() + ffseed_onemin.after_close_min() * 60
    if now.timestamp() >= pass_at or ffseed.building():
        return None
    return asof if _eth_done(asof, now) else None


def run_due(now: Optional[datetime] = None, *, get=None) -> Optional[dict]:
    """Apply every published day of the last DAYS_BACK sessions not applied yet, when `due`. Never raises."""
    try:
        asof = due(now)
        if asof is None:
            return None
        from api.services import ffseed_onemin
        days, d = [], asof
        for _ in range(DAYS_BACK):
            days.append(int(d.strftime("%Y%m%d")))
            d = ffseed_onemin.prev_session(d)
        applied = load_applied()
        out = {"asof": asof.isoformat(), "applied": []}
        for ymd in sorted(set(days) - applied):
            obj = load_day(ymd, get=get)
            if obj is None:
                continue                                   # not published yet: a later tick asks again
            st = apply_day(obj)
            applied.add(ymd)
            save_applied(applied)
            out["applied"].append(st)
        if out["applied"]:
            log.info("[spike-share] applied %s", out)
        return out
    except Exception:  # noqa: BLE001 - the next tick tries again
        log.exception("[spike-share] apply failed")
        return None
