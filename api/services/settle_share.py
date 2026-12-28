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
REVIEW OF #4806. (1) In one pass the settle share runs BEFORE the spike share (`ffseed.share_steps`), and on a bar the
spike repair changed here the worker keeps its own high / low (a settled row is the vendor's wick, written with its own
check instant, past the late-wick rule). (2) An index (`INDEX_KEY`, a digest a day): the worker reads it once a pass and
a day only when its digest moved; the pre-images stay in bars-api's dry JSON, never in the object. (3) The publish logs
rows, raw and gzipped bytes and build ms; KEEP_DAYS 14, for the record and both sides' dry JSON. (4) A (ticker,
timeframe) the worker read again after the settle's read keeps its own rows (`last_read`).
"""
from __future__ import annotations

import gzip
import hashlib
import json
import logging
import os
import time
from datetime import date, datetime
from typing import Callable, Dict, List, Optional
from zoneinfo import ZoneInfo

log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
KEY = "settle-replaced/{ymd}.json.gz"
#: {ymd: digest} of every published day: the worker reads it once a pass, and a day only when its digest moved
INDEX_KEY = "settle-replaced/index.json"
VERSION = 1
BASE_TFS = ("1", "5")
DERIVED_TFS = ("15", "30", "60")
#: the largest volume changes a dry pass logs line by line (every one is in its JSON file)
LOG_BARS = 50
#: days of the record bars-api keeps
KEEP_DAYS = 14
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


def load_index(*, get: Optional[Callable[[str], Optional[bytes]]] = None) -> Optional[Dict[str, str]]:
    """{ymd: digest} of the published days, or None (not there yet, unreadable). Never raises."""
    try:
        if get is None:
            from api.services import data_sync
            get = data_sync.get_bytes
        raw = get(INDEX_KEY)
        got = json.loads(raw) if raw else None
        return {str(k): str(v) for k, v in got.items()} if isinstance(got, dict) else None
    except Exception:  # noqa: BLE001
        return None


def publish_day(d: date, *, put: Optional[Callable[[str, bytes, str], bool]] = None,
                get: Optional[Callable[[str], Optional[bytes]]] = None) -> Optional[dict]:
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
        get = get or data_sync.get_bytes
        ymd = int(d.strftime("%Y%m%d"))
        t0 = time.monotonic()
        obj = day_object(ymd)
        changes = [{"sym": s, **ch} for s, e in obj["tickers"].items() for ch in _changes(e["before"], e["rows"])]
        changes.sort(key=lambda x: -abs(x["dv"] or 0))
        # (review of #4806) the pre-images are the dry log's, kept HERE; the object carries what the worker needs
        shipped = dict(obj, tickers={s: {k: v for k, v in e.items() if k != "before"} for s, e in obj["tickers"].items()})
        raw = json.dumps(shipped, sort_keys=True, separators=(",", ":")).encode("ascii")
        body = gzip.compress(raw, 6, mtime=0)
        build_ms = round((time.monotonic() - t0) * 1000.0, 1)
        ok = bool(put(KEY.format(ymd=ymd), body, "application/gzip"))
        if ok:
            idx = load_index(get=get) or {}
            idx[str(ymd)] = obj["digest"]
            ok = bool(put(INDEX_KEY, json.dumps(dict(sorted(idx.items())[-KEEP_DAYS:]), sort_keys=True).encode("ascii"),
                          "application/json"))
        pr = probes()
        rows = sum(len(rs) for e in obj["tickers"].values() for rs in e["rows"].values())
        st = {"ymd": ymd, "mode": mode(), "tickers": len(obj["tickers"]), "bars": len(changes), "rows": rows,
              "bytes_raw": len(raw), "bytes_gz": len(body), "build_ms": build_ms, "uploaded": ok, "probes": pr}
        _write_json(f"settle_share_publish_{ymd}.json", {"stats": st, "changes": changes})
        log.warning("[settle-share] published %s", json.dumps(st, sort_keys=True))
        for ch in changes[:LOG_BARS]:
            log.warning("[settle-share] bars-api %s %s tf=%s t=%s %s -> %s (volume %+d)", ymd, ch["sym"], ch["tf"],
                        datetime.fromtimestamp(ch["t"], _ET).strftime("%m-%d %H:%M"), ch["old"], ch["new"],
                        ch["dv"] or 0)
        _prune(ymd)
        _prune_files(ymd)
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


def _prune_files(ymd: int) -> None:
    """The dry JSON files (both sides) of days more than KEEP_DAYS before `ymd`."""
    d = date(ymd // 10000, ymd // 100 % 100, ymd % 100)
    cut = int(date.fromordinal(d.toordinal() - KEEP_DAYS).strftime("%Y%m%d"))
    try:
        base = os.environ.get("DATA_DIR", "/data")
        for name in os.listdir(base):
            for pre in ("settle_share_publish_", "settle_share_dry_"):
                if name.startswith(pre) and name.endswith(".json"):
                    try:
                        if int(name[len(pre):-5]) < cut:
                            os.remove(os.path.join(base, name))
                    except ValueError:
                        pass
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


def read_ledger() -> dict:
    """The night's intraday pass's ledger as written (`last_read`), {} when it cannot be read. READ ONLY."""
    try:
        from api.services import ffseed_intraday
        with open(ffseed_intraday._ledger_path(), encoding="ascii") as f:
            got = json.load(f)
        return got if isinstance(got, dict) else {}
    except Exception:  # noqa: BLE001 - unknown
        return {}


def last_read(sym: str, tf: str, ymd: int, led: Optional[dict] = None) -> Optional[float]:
    """The check instant of THIS store's own newest read of `sym`'s `tf` that covered session `ymd`, as the night's
    intraday pass recorded it (`ffseed_intraday`'s ledger: [revision, first day asked, check instant], for its as-of
    session), or None when unknown (the 1m, or a session that pass's read did not cover). `led`: `read_ledger()`'s
    answer, for a caller asking of many series (the file names every symbol). READ ONLY."""
    try:
        led = read_ledger() if led is None else led
        e = ((led.get("tfs") or {}).get(str(tf)) or {}).get(sym.upper())
        asof = int(str(led.get("asof") or "").replace("-", "") or 0)
        if isinstance(e, list) and len(e) > 2 and int(str(e[1]).replace("-", "")) <= int(ymd) <= asof:
            return float(e[2])
    except Exception:  # noqa: BLE001 - unknown: the write's own check instant still loses to a newer seal
        pass
    return None


def _spike_repaired(sym: str, tf: str, t: int) -> bool:
    """THIS store holds the spike repair of the bar at `t`, or of a shorter bar inside it (`spike_repair.repaired_keys`,
    the late-wick rule's own test)."""
    from api.services import spike_repair
    step = int(tf) * 60
    return any(spike_repair.repaired_keys(sym, src, t, t + step) for src in ("1", "5", "15") if int(src) <= int(tf))


#: (pack_reconcile, BARS THE PACK LACKS) an inserted bar's open within this of the nearest held bar's close: the same
#: basis (a split's re-basing moves it by 20% at the least; a session's own gap rarely by a tenth)
MISSING_NEAR = 0.10


def _neighbour_close(sym: str, tf: str, t: int) -> Optional[float]:
    """The close of the held bar nearest before `t` (else after it) in (sym, tf), AS STORED, or None. READ ONLY."""
    from api.services import bars_sqlite
    c = bars_sqlite._conn()
    for q in ("SELECT c FROM ohlcv WHERE ticker=? AND tf=? AND ts<? AND c > 0 ORDER BY ts DESC LIMIT 1",
              "SELECT c FROM ohlcv WHERE ticker=? AND tf=? AND ts>? AND c > 0 ORDER BY ts LIMIT 1"):
        got = c.execute(q, (sym, str(tf), int(t))).fetchone()
        if got and got[0]:
            return float(got[0])
    return None


def apply_day(obj: dict, *, write: bool) -> dict:
    """One day's object over THIS store: each published bar this store holds, whose open and close equal ours within
    `spike_share.BASIS_TOL`, and that differs, is written (`write`) or only listed (dry). Two more guards (review of
    #4806): on a bar the spike repair changed here the high and low stay OURS (a settled row is the vendor's wick); and
    a (ticker, timeframe) this store read again AFTER the settle's read (`last_read`) is left as it is (`newer_read`).
    (2026-12-11, pack_reconcile) An object with no `ymd` (the pack reconcile's: one object, many sessions) names each
    row's session from its own time. ⛔ THE SEAL (`sealed`): `put_bars(checked_at=at)` DROPS a row inside a seal a NEWER
    provider check of this store took (`bars_sqlite._drop_stale_sealed`); such a row is counted and never listed as a
    change, so a dry pass shows what a write would really do. `obj["watch"]` ([[sym, tf, t]]): the verdict on each
    (`watched`).
    ⭐ THE PACK RECONCILE'S OBJECT (`kind` "pack-reconcile", review HIGH of #4874): each row carries the instant it
    was READ from the vendor (7th field: the vendor arbitration's read, or bars-api's settle record; None unrecorded).
    Neither store is the authority: a row is written ONLY when both instants are known and the row's is the newer.
    Ours = max(our ledger read of the session, our seal's check instant when the seal covers the bar). Ours the newer
    (or equal), or a row with no instant while ours is known: `newer_read`; no instant on our side: `unproven`. Never
    a volume as proof (#4709: a stream bar holding a print the vendor withdrew has MORE volume). Written at the row's
    own instant. Each change lists the row's instant, our read and our seal; `refused_keys` (basis, not_held, sealed)
    go back to bars-api (review L3).
    (2026-12-13, pack_reconcile's BARS THE PACK LACKS) A reconcile row carrying an 8th field `MISSING_MARK` is a bar the
    pack lacked, read from the vendor by bars-api's arbitration: where this store does not hold it, it is INSERTED
    (`inserted`) when its open is within MISSING_NEAR of the nearest held bar's close (else `basis`: no series is ever
    started from it) and no read of ours is as new as the vendor's (`newer_read`; none known: nothing of ours claims the
    bar is absent). The seal still drops it when a newer check of ours covers it (`sealed`).
    {"rows", "unchanged", "skipped" (not held), "basis", "newer_read", "unproven", "kept_hl", "sealed", "up", "down",
    "price", "inserted", "watched", "changes": [{sym, tf, t, held, new, dv, ...}]}."""
    from api.services import bars_corrections, bars_sqlite, spike_share
    from api.services.pack_reconcile import MISSING_MARK
    ymd = int(obj.get("ymd") or 0)
    reconcile = obj.get("kind") == "pack-reconcile"
    st = {"ymd": ymd, "write": bool(write), "rows": 0, "unchanged": 0, "skipped": 0, "basis": 0, "newer_read": 0,
          "unproven": 0, "kept_hl": 0, "sealed": 0, "up": 0, "down": 0, "price": 0, "inserted": 0, "changes": []}
    refused: List[list] = []
    watch = {(str(w[0]).upper(), str(w[1]), int(w[2])) for w in (obj.get("watch") or ()) if len(w) == 3}
    verdict: Dict[tuple, dict] = {}

    def seen(sym, tf, t, why, held=None, new=None):
        if why in ("basis", "not_held", "sealed") and reconcile:
            refused.append([sym, str(tf), int(t), why])
        if (sym, str(tf), int(t)) in watch:
            verdict[(sym, str(tf), int(t))] = {"sym": sym, "tf": str(tf), "t": int(t), "verdict": why, "held": held,
                                               "new": new}

    from api.services import bars_fetch
    rule = bars_fetch.derive_mode() if write else "off"
    for sym, e in (obj.get("tickers") or {}).items():
        sym = str(sym).upper()
        at = 0.0 if reconcile else float(e.get("at") or 0.0)
        reads: Dict[int, Optional[float]] = {}
        wrote_keys: List[int] = []
        for tf, rows in (e.get("rows") or {}).items():
            reads.clear()

            def read_of(t: int) -> Optional[float]:
                day = ymd or _et_ymd(int(t))
                if day not in reads:
                    reads[day] = last_read(sym, tf, day)
                return reads[day]
            live = []
            for r in rows:
                mine_read = None if reconcile else read_of(r[0])
                if mine_read is not None and mine_read > at:
                    st["newer_read"] += 1                   # our own read of that session is the newer one
                    seen(sym, tf, r[0], "newer_read")
                    continue
                live.append(r)
            if not live:
                continue
            ts = [int(r[0]) for r in live]
            # (read-modify-write: on a spike-repaired bar our high / low are written back) the rows AS STORED
            with bars_corrections.raw_reads():
                held = {int(r[0]): r for r in bars_sqlite.get_bars_since(sym, tf, min(ts) - 1) if int(r[0]) <= max(ts)}
            seal = bars_sqlite.series_meta(sym, tf).get("sealed_checked_at") if reconcile else None
            # the keys our seal covers: a write checked before the seal's instant would drop them
            covered = set(bars_sqlite.sealed_drops(sym, tf, ts, -1.0)) if seal is not None else set()
            mine, changes = [], []
            for r in live:
                h0 = held.get(int(r[0]))
                if h0 is None and reconcile and len(r) > 7 and r[7] == MISSING_MARK:
                    # (pack_reconcile, BARS THE PACK LACKS) a bar the pack lacked, read from the vendor: inserted beside
                    # a held neighbour on the same basis, unless our own read of it is the newer
                    new = [float(x) for x in r[1:5]] + [int(r[5])]
                    near = _neighbour_close(sym, tf, int(r[0]))
                    if near is None or abs(new[0] / near - 1.0) > MISSING_NEAR:
                        st["basis"] += 1
                        seen(sym, tf, r[0], "basis", None, new)
                        continue
                    row_at = float(r[6]) if r[6] is not None else None
                    led = read_of(r[0])
                    reads_ = [x for x in (led, seal if int(r[0]) in covered else None) if x is not None]
                    ours = max(reads_) if reads_ else None
                    if row_at is None or (ours is not None and ours >= row_at):
                        st["newer_read"] += 1
                        seen(sym, tf, r[0], "newer_read", None, new)
                        continue
                    changes.append({"sym": sym, "tf": str(tf), "t": int(r[0]), "held": None, "new": new, "dv": new[4],
                                    "row_at": row_at, "worker_read": led, "worker_seal": seal, "ours": ours,
                                    "inserted": True})
                    mine.append({"t": int(r[0]), "o": new[0], "h": new[1], "l": new[2], "c": new[3], "v": new[4]})
                    continue
                if h0 is None or None in h0[1:5]:
                    st["skipped"] += 1                      # never a bar this store does not hold
                    seen(sym, tf, r[0], "not_held")
                    continue
                old = [float(x) for x in h0[1:5]] + [int(h0[5] or 0)]
                if not (spike_share._near(r[1], h0[1]) and spike_share._near(r[4], h0[4])):
                    st["basis"] += 1                        # another split basis, or a row from another source
                    seen(sym, tf, r[0], "basis", old, list(r[1:6]))
                    continue
                new = [float(x) for x in r[1:5]] + [int(r[5])]
                if _spike_repaired(sym, tf, int(r[0])):
                    new[1] = max(old[1], new[0], new[3])    # the repaired high / low stay ours
                    new[2] = min(old[2], new[0], new[3])
                    st["kept_hl"] += 1
                if [round(x, 4) for x in new[:4]] + new[4:] == [round(x, 4) for x in old[:4]] + old[4:]:
                    st["unchanged"] += 1
                    seen(sym, tf, r[0], "unchanged", old, new)
                    continue
                dv = new[4] - old[4]
                ch = {"sym": sym, "tf": str(tf), "t": int(r[0]), "held": old, "new": new, "dv": dv}
                if reconcile:
                    row_at = float(r[6]) if len(r) > 6 and r[6] is not None else None
                    led = read_of(r[0])
                    reads_ = [x for x in (led, seal if int(r[0]) in covered else None) if x is not None]
                    ours = max(reads_) if reads_ else None
                    ch.update({"row_at": row_at, "worker_read": led, "worker_seal": seal, "ours": ours})
                    if ours is None:
                        st["unproven"] += 1                 # nothing says when we read it: neither store decides
                        seen(sym, tf, r[0], "unproven", old, new)
                        continue
                    if row_at is None or ours >= row_at:
                        st["newer_read"] += 1               # our read is the newer one (or the row has no instant)
                        seen(sym, tf, r[0], "newer_read", old, new)
                        continue
                changes.append(ch)
                mine.append({"t": int(r[0]), "o": new[0], "h": new[1], "l": new[2], "c": new[3], "v": new[4]})
            if reconcile and changes:
                at = max(ch["row_at"] for ch in changes)   # each written row was read after ours
            drop = set(bars_sqlite.sealed_drops(sym, tf, [b["t"] for b in mine], at)) if mine else set()
            for ch in changes:
                if ch["t"] in drop:
                    st["sealed"] += 1                       # a newer check of ours sealed it: the write would drop it
                    seen(sym, tf, ch["t"], "sealed", ch["held"], ch["new"])
                else:
                    st["changes"].append(ch)
                    st["up" if ch["dv"] > 0 else "down" if ch["dv"] < 0 else "price"] += 1
                    st["inserted"] += 1 if ch.get("inserted") else 0
                    seen(sym, tf, ch["t"], "write" if write else "would_write", ch["held"], ch["new"])
            mine = [b for b in mine if b["t"] not in drop]
            if write and mine:
                if rule == "off":
                    st["rows"] += int(bars_sqlite.put_bars(sym, tf, mine, checked_at=at) or 0)
                else:
                    with bars_fetch.derive_deferred():   # the rule runs once, after the symbol's last write (below)
                        st["rows"] += int(bars_sqlite.put_bars(sym, tf, mine, checked_at=at) or 0)
                    wrote_keys.extend(int(b["t"]) for b in mine)
        if rule != "off" and wrote_keys:
            # (BARS_DERIVE_FROM_BASE) ONE RULE FOR A DERIVED BAR: whatever this object wrote at 5m / 15m / 30m / 60m, the
            # 15m over its span is its stored 5m's resample and the 30m / 60m its stored 15m's (`bars_fetch.rederive_span`)
            got = bars_fetch.rederive_span(sym, min(wrote_keys), max(wrote_keys) + 3600, how=rule)
            st["derived"] = st.get("derived", 0) + int((got or {}).get("n") or 0)
    if watch:
        st["watched"] = [verdict.get(k) or {"sym": k[0], "tf": k[1], "t": k[2], "verdict": "absent"} for k in sorted(watch)]
    if reconcile:
        st["refused_keys"] = refused
    return st


def _applied() -> Dict[str, str]:
    try:
        with open(_data(_APPLIED_FILE), encoding="ascii") as f:
            got = json.load(f)
        return {str(k): str(v) for k, v in got.items()} if isinstance(got, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def run_due(now: Optional[datetime] = None, *, get=None) -> Optional[dict]:
    """The worker, from the seed loop (`ffseed.share_steps`, BEFORE the spike share): in `spike_share.due`'s window, the
    index once (`INDEX_KEY`), then every day of the last DAYS_BACK sessions whose digest there is new or changed (per
    mode) is read and applied (`1`) or dry-listed (`dry`). Off: nothing is read. Never raises."""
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
        idx = load_index(get=get) or {}
        out = {"asof": asof.isoformat(), "mode": m, "days": []}
        for ymd in sorted(days):
            want = idx.get(str(ymd))
            if want is None or applied.get(f"{m}:{ymd}") == want:
                continue                                   # not published, or applied as it is: not read
            obj = load_day(ymd, get=get)
            if obj is None:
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
                _prune_files(ymd)
            log.warning("[settle-share] worker %s %s", m, json.dumps(st, sort_keys=True))
            out["days"].append(st)
        return out
    except Exception:  # noqa: BLE001 - the next tick tries again
        log.exception("[settle-share] apply failed")
        return None
