"""THE SETTLE'S ROWS REACH THE WORKER (2026-12-11). FLAG: SETTLE_SHARE = 0 (the default: nothing) | dry | 1.

WHY. The day's market-hours sweep found 70 charts whose closed bars changed volume after the first paint; 24 of them
were bars days old (KO 60m 2026-12-01 13:30 +1,000,000, ORCL +450,000, SPY +453,200, ...), 21 of those first painted
from the device pack. The worker reads a session once, in that session's quiet gap; bars-api re-reads it from the
vendor's historical aggregates in its settle (`bars_live_store._settle_one`: a row that differs MATERIALLY is replaced,
`_material`) and re-derives the day's 15m / 30m / 60m. Nothing brought the settle's rows to the worker, whose store the
nightly device packs (and web's local copy) are built from.

THE SHARE. Two parts, the same shape as the spike repair's (`spike_share`):
  * BARS-API RECORDS AND PUBLISHES. Every row the settle replaces is recorded (`record`: the key, the settle's check
    instant, and the row as it was BEFORE, for the dry log) in `settle_replaced`; when the settle marks its day done,
    the leader publishes that day's rows to R2 (`KEY`): for each ticker, its replaced 1m / 5m rows and the 15m / 30m /
    60m buckets holding them, as bars-api stores them NOW (the settle re-derived those, the spike repair may have
    cleaned them since). READ ONLY there; one object a day. In `dry` too (the worker's dry pass reads it).
  * THE WORKER APPLIES (`run_due`, from the seed loop beside `spike_share.run_due`, in the same window, `spike_share.due`:
    after both of the session's packs are out, before the next session's 1m pass). A row is written only where this
    store holds that bar AND bars-api's open and close equal ours within `spike_share.BASIS_TOL` (0.5%): another split
    basis or a row from another source is skipped and counted (`basis`). The bar is bars-api's, volume included, written
    with `put_bars(checked_at=<the settle's check instant>)`, so a newer read of our own still wins over it. The write
    moves the series' `history_rev`; the next pack's delta carries the changed bars to a device holding the old ones.
    In `dry` the worker writes NOTHING and logs, per bar, what it would change (held -> new).
THE DRY LOG (the read-only verification). bars-api: per published bar, symbol, timeframe, time, the row before the settle
and the row published (the largest volume changes logged, every one in `settle_share_publish_<ymd>.json` in DATA_DIR);
plus PROBES (`SETTLE_SHARE_PROBE`, default KO 60m 2026-12-01 13:30 ET): the stored bar beside the sum of the stored 5m
(and 15m) of its span, so bars-api's self-consistency is on record. The worker: per bar it would change, its held row
and the new one (`settle_share_dry_<ymd>.json`).
"""
from __future__ import annotations

import gzip
import hashlib
import json
import logging
import os
from datetime import date, datetime
from typing import Callable, Dict, List, Optional
from zoneinfo import ZoneInfo

log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
KEY = "settle-replaced/{ymd}.json.gz"
VERSION = 1
BASE_TFS = ("1", "5")
DERIVED_TFS = ("15", "30", "60")
#: the largest volume changes a dry pass logs line by line (every one is in its JSON file)
LOG_BARS = 50
#: days of the record bars-api keeps
KEEP_DAYS = 40
IN_CHUNK = 500
DEFAULT_PROBE = "KO@60@2026-12-01T13:30"
_DDL = ("CREATE TABLE IF NOT EXISTS settle_replaced (ymd INTEGER NOT NULL, ticker TEXT NOT NULL, tf TEXT NOT NULL, "
        "ts INTEGER NOT NULL, at REAL NOT NULL, o0 REAL, h0 REAL, l0 REAL, c0 REAL, v0 INTEGER, "
        "PRIMARY KEY (ymd, ticker, tf, ts)) WITHOUT ROWID")
_APPLIED_FILE = "settle_share_applied.json"


def mode() -> str:
    """"0" (off, the default), "dry" or "1". Read per call."""
    m = os.environ.get("SETTLE_SHARE", "0").strip().lower()
    return m if m in ("dry", "1") else "0"


def _et_ymd(t: int) -> int:
    return int(datetime.fromtimestamp(int(t), _ET).strftime("%Y%m%d"))


def _data(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _write_json(name: str, data) -> None:
    try:
        p = _data(name)
        with open(p + ".tmp", "w", encoding="ascii") as f:
            json.dump(data, f, sort_keys=True)
        os.replace(p + ".tmp", p)
    except Exception:  # noqa: BLE001
        log.warning("[settle-share] could not write %s", name)


# ── bars-api: the record ──────────────────────────────────────────────────────────────────────────────────────────────

def record(sym: str, tf: str, rows: List[dict], before: dict, at: float) -> None:
    """The settle is about to write `rows` (its material replacements of (sym, tf)); `before`: {ts: the stored row}.
    The first pre-image of a key is kept, its instant moves to the newest replacement. Never raises; off: nothing."""
    if mode() == "0" or str(tf) not in BASE_TFS or not rows:
        return
    try:
        from api.services import bars_sqlite
        vals = []
        for b in rows:
            t = int(b["t"])
            r = before.get(t)
            o = tuple(r[1:6]) if r is not None else (None,) * 5
            vals.append((_et_ymd(t), sym.upper(), str(tf), t, float(at), *o))
        with bars_sqlite._WRITE_LOCK:
            c = bars_sqlite._conn()
            c.execute(_DDL)
            c.executemany("INSERT INTO settle_replaced (ymd, ticker, tf, ts, at, o0, h0, l0, c0, v0) VALUES "
                          "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (ymd, ticker, tf, ts) DO UPDATE SET at=excluded.at",
                          vals)
            c.commit()
    except Exception as e:  # noqa: BLE001 - the settle's own write never waits on its record
        log.warning("[settle-share] record of %s tf=%s failed: %s", sym, tf, type(e).__name__)


def _bucket(tf: str, t: int) -> int:
    from api.services import bars_fetch
    return bars_fetch._derived_bucket_start(tf, int(t))


def _rows_at(c, sym: str, tf: str, keys) -> list:
    keys, out = sorted({int(k) for k in keys}), []
    for i in range(0, len(keys), IN_CHUNK):
        part = keys[i:i + IN_CHUNK]
        out += c.execute(f"SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts IN "
                         f"({','.join('?' * len(part))}) ORDER BY ts", (sym, tf, *part)).fetchall()
    return out


def day_object(ymd: int) -> dict:
    """{"v", "ymd", "digest", "tickers": {ticker: {"at", "rows": {tf: [[t, o, h, l, c, v]]},
    "before": {tf: [[t, o, h, l, c, v]]}}}} of the settle's record of ET day `ymd`. READ ONLY."""
    from api.services import bars_sqlite
    c = bars_sqlite._conn()
    try:
        got = c.execute("SELECT ticker, tf, ts, at, o0, h0, l0, c0, v0 FROM settle_replaced WHERE ymd=? "
                        "ORDER BY ticker, tf, ts", (int(ymd),)).fetchall()
    except Exception:  # noqa: BLE001 - no table: the settle replaced nothing while this was on
        got = []
    by: Dict[str, dict] = {}
    for sym, tf, ts, at, *pre in got:
        e = by.setdefault(str(sym), {"at": 0.0, "keys": {}, "before": {}})
        e["keys"].setdefault(str(tf), []).append(int(ts))
        e["at"] = max(e["at"], float(at))
        if None not in pre[:4]:
            e["before"].setdefault(str(tf), []).append([int(ts), *(float(x) for x in pre[:4]), int(pre[4] or 0)])
    out = {}
    for sym, e in by.items():
        want: Dict[str, set] = {tf: set(ks) for tf, ks in e["keys"].items()}
        base = [int(t) for tf in BASE_TFS for t in e["keys"].get(tf, ())]
        for tf in DERIVED_TFS:
            want.setdefault(tf, set()).update(_bucket(tf, t) for t in base)
        rows: Dict[str, list] = {}
        for tf, ks in want.items():
            rs = [[int(r[0]), *(float(x) for x in r[1:5]), int(r[5] or 0)] for r in _rows_at(c, sym, tf, ks)
                  if None not in r[1:5]]
            if rs:
                rows[tf] = rs
        out[sym] = {"at": e["at"], "rows": rows, "before": e["before"]}
    digest = hashlib.sha256(json.dumps(out, sort_keys=True, separators=(",", ":")).encode("ascii")).hexdigest()
    return {"v": VERSION, "ymd": int(ymd), "digest": digest, "tickers": out}


def probes(spec: Optional[str] = None) -> List[dict]:
    """bars-api's self-consistency, for the dry log: each `SYM@TF@YYYY-MM-DDTHH:MM` (ET) of SETTLE_SHARE_PROBE (default
    `DEFAULT_PROBE`): the stored bar, and the sum of the stored 5m (and 15m) bars of its span. READ ONLY."""
    from api.services import bars_sqlite
    spec = os.environ.get("SETTLE_SHARE_PROBE", DEFAULT_PROBE) if spec is None else spec
    out = []
    c = bars_sqlite._conn()
    for item in [s.strip() for s in spec.split(",") if s.strip()]:
        try:
            sym, tf, at = item.split("@")
            t = int(datetime.fromisoformat(at).replace(tzinfo=_ET).timestamp())
            span = int(tf) * 60
            row = c.execute("SELECT o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts=?",
                            (sym.upper(), str(tf), t)).fetchone()
            p = {"probe": item, "t": t, "stored": list(row) if row else None}
            for sub in ("5", "15"):
                if int(sub) < int(tf):
                    s = c.execute("SELECT COUNT(*), SUM(v), MAX(h), MIN(l) FROM ohlcv WHERE ticker=? AND tf=? "
                                  "AND ts>=? AND ts<?", (sym.upper(), sub, t, t + span)).fetchone()
                    p[f"sum_{sub}m"] = {"bars": int(s[0] or 0), "v": int(s[1] or 0), "h": s[2], "l": s[3]}
            if row and "sum_5m" in p:
                p["v_minus_5m"] = int(row[4] or 0) - p["sum_5m"]["v"]
            out.append(p)
        except Exception as e:  # noqa: BLE001 - a bad probe never stops the publish
            out.append({"probe": item, "error": type(e).__name__})
    return out


def _changes(before: Dict[str, list], rows: Dict[str, list]) -> List[dict]:
    """[{tf, t, old, new, dv}] of the published base rows against their pre-images (old None: none recorded)."""
    out = []
    for tf, rs in rows.items():
        old = {int(r[0]): r for r in before.get(tf, ())}
        for r in rs:
            o = old.get(int(r[0]))
            if tf in BASE_TFS:
                out.append({"tf": tf, "t": int(r[0]), "old": o[1:] if o else None, "new": r[1:],
                            "dv": int(r[5]) - int(o[5]) if o else None})
    return out


def publish_day(d: date, *, put: Optional[Callable[[str, bytes, str], bool]] = None) -> Optional[dict]:
    """bars-api's leader, when the settle marks day `d` done (`bars_live_store._settle_pass`), in `dry` or `1`: day
    `d`'s object to R2, the dry log, the probes. Stats, or None when off, not the leader, or R2 not configured. Never
    raises."""
    try:
        if mode() == "0":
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
        changes = [{"sym": s, **ch} for s, e in obj["tickers"].items() for ch in _changes(e["before"], e["rows"])]
        changes.sort(key=lambda x: -abs(x["dv"] or 0))
        pr = probes()
        st = {"ymd": ymd, "mode": mode(), "tickers": len(obj["tickers"]), "bars": len(changes), "bytes": len(body),
              "uploaded": ok, "probes": pr}
        _write_json(f"settle_share_publish_{ymd}.json", {"stats": st, "changes": changes})
        log.warning("[settle-share] published %s", json.dumps(st, sort_keys=True))
        for ch in changes[:LOG_BARS]:
            log.warning("[settle-share] bars-api %s %s tf=%s t=%s %s -> %s (volume %+d)", ymd, ch["sym"], ch["tf"],
                        datetime.fromtimestamp(ch["t"], _ET).strftime("%m-%d %H:%M"), ch["old"], ch["new"],
                        ch["dv"] or 0)
        _prune(ymd)
        return st
    except Exception as e:  # noqa: BLE001 - the settle stands; only its share is late
        log.warning("[settle-share] publish of %s failed: %s", d, type(e).__name__)
        return None


def _prune(ymd: int) -> None:
    from api.services import bars_sqlite
    d = date(ymd // 10000, ymd // 100 % 100, ymd % 100)
    cut = int(date.fromordinal(d.toordinal() - KEEP_DAYS).strftime("%Y%m%d"))
    try:
        with bars_sqlite._WRITE_LOCK:
            c = bars_sqlite._conn()
            c.execute("DELETE FROM settle_replaced WHERE ymd < ?", (cut,))
            c.commit()
    except Exception:  # noqa: BLE001
        pass


# ── the worker ───────────────────────────────────────────────────────────────────────────────────────────────────────

def load_day(ymd: int, *, get: Optional[Callable[[str], Optional[bytes]]] = None) -> Optional[dict]:
    """Day `ymd`'s object, or None. Never raises."""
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
        log.warning("[settle-share] object %s unreadable: %s", ymd, type(e).__name__)
    return None


def apply_day(obj: dict, *, write: bool) -> dict:
    """One day's object over THIS store: each published bar this store holds, whose open and close equal ours within
    `spike_share.BASIS_TOL`, and that differs, is written (`write`) or only listed (dry). {"rows", "unchanged",
    "skipped" (not held), "basis", "changes": [{sym, tf, t, held, new, dv}]}."""
    from api.services import bars_sqlite, spike_share
    ymd = int(obj.get("ymd") or 0)
    st = {"ymd": ymd, "write": bool(write), "rows": 0, "unchanged": 0, "skipped": 0, "basis": 0, "changes": []}
    for sym, e in (obj.get("tickers") or {}).items():
        sym = str(sym).upper()
        at = float(e.get("at") or 0.0)
        for tf, rows in (e.get("rows") or {}).items():
            ts = [int(r[0]) for r in rows]
            if not ts:
                continue
            held = {int(r[0]): r for r in bars_sqlite.get_bars_since(sym, tf, min(ts) - 1) if int(r[0]) <= max(ts)}
            mine = []
            for r in rows:
                h0 = held.get(int(r[0]))
                if h0 is None or None in h0[1:5]:
                    st["skipped"] += 1                      # never a bar this store does not hold
                    continue
                if not (spike_share._near(r[1], h0[1]) and spike_share._near(r[4], h0[4])):
                    st["basis"] += 1                        # another split basis, or a row from another source
                    continue
                new = [float(x) for x in r[1:5]] + [int(r[5])]
                old = [float(x) for x in h0[1:5]] + [int(h0[5] or 0)]
                if [round(x, 4) for x in new[:4]] + new[4:] == [round(x, 4) for x in old[:4]] + old[4:]:
                    st["unchanged"] += 1
                    continue
                st["changes"].append({"sym": sym, "tf": str(tf), "t": int(r[0]), "held": old, "new": new,
                                      "dv": new[4] - old[4]})
                mine.append({"t": int(r[0]), "o": new[0], "h": new[1], "l": new[2], "c": new[3], "v": new[4]})
            if write and mine:
                st["rows"] += int(bars_sqlite.put_bars(sym, tf, mine, checked_at=at) or 0)
    return st


def _applied() -> Dict[str, str]:
    try:
        with open(_data(_APPLIED_FILE), encoding="ascii") as f:
            got = json.load(f)
        return {str(k): str(v) for k, v in got.items()} if isinstance(got, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def run_due(now: Optional[datetime] = None, *, get=None) -> Optional[dict]:
    """The worker, from the seed loop: in `spike_share.due`'s window, every day of the last DAYS_BACK sessions whose
    object is new or changed (its digest, per mode) is applied (`1`) or dry-listed (`dry`). Off: nothing is read.
    Never raises."""
    try:
        m = mode()
        if m == "0":
            return None
        from api.services import ffseed_onemin, spike_share
        asof = spike_share.due(now)
        if asof is None:
            return None
        days, d = [], asof
        for _ in range(spike_share.DAYS_BACK):
            days.append(int(d.strftime("%Y%m%d")))
            d = ffseed_onemin.prev_session(d)
        applied = _applied()
        out = {"asof": asof.isoformat(), "mode": m, "days": []}
        for ymd in sorted(days):
            obj = load_day(ymd, get=get)
            if obj is None or applied.get(f"{m}:{ymd}") == obj.get("digest"):
                continue
            st = apply_day(obj, write=(m == "1"))
            applied[f"{m}:{ymd}"] = str(obj.get("digest"))
            _write_json(_APPLIED_FILE, dict(sorted(applied.items())[-8 * spike_share.DAYS_BACK:]))
            changes = sorted(st.pop("changes"), key=lambda x: -abs(x["dv"]))
            st["bars"] = len(changes)
            if m == "dry":
                _write_json(f"settle_share_dry_{ymd}.json", {"stats": st, "changes": changes})
                for ch in changes[:LOG_BARS]:
                    log.warning("[settle-share] worker dry %s %s tf=%s t=%s %s -> %s (volume %+d)", ymd, ch["sym"],
                                ch["tf"], datetime.fromtimestamp(ch["t"], _ET).strftime("%m-%d %H:%M"), ch["held"],
                                ch["new"], ch["dv"])
            log.warning("[settle-share] worker %s %s", m, json.dumps(st, sort_keys=True))
            out["days"].append(st)
        return out
    except Exception:  # noqa: BLE001 - the next tick tries again
        log.exception("[settle-share] apply failed")
        return None

