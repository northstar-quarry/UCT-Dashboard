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
    written with `put_bars(checked_at=<repair instant>)`, only where the worker holds that bar, and only its HIGH and
    LOW (the repair never changes anything else; the settle's re-derived buckets keep their 5m open and close) over the
    worker's own open, close and volume, and only when bars-api's open and close equal the worker's within
    `BASIS_TOL` (another split basis, a row bars-api took from another source: skipped and counted, `basis`). A day is
    applied again whenever its object changes (`digest`: bars-api re-publishes a day whenever its keys of that day
    change, `republish_step`), and the worker's keys of that day are made the object's (an undo there removes the key
    here). ⚠️ These writes void that session's completeness proofs for the repaired symbols (a later gated retry or the
    next night's pass re-asks them). The write moves the series' `history_rev`, and the next pack and its delta carry the changed bars to a device holding the bad copy
    (`ffseed_delta.build_delta` compares every bar of a symbol's window: a changed one is merged, column for column,
    and proven). The applied days are kept (`_APPLIED_FILE`).
  * THE EXTENDED-HOURS PACKS APPLY THE DAY IN MEMORY (`overlay`): they are built after the main packs, often after
    bars-api's repair of the as-of day, so `ffseed_eth` lays that day's high / low over what it reads, by the same rule
    (no store write).
THE KEPT WICKS RIDE ALONG (2026-12-18). `bars_sqlite`'s keep-wicks rule refuses a later read that only lengthens a finished
bar's wick (the vendor adds late prints after our evening read) and records the bar's key (`wick_kept_keys`). Those keys
are this object's too (`_day_keys`), so the worker and the history lake (tools/history_lake/spike_repairs.py) take
bars-api's row there exactly as they take a repaired one; a day whose kept keys change is published again
(`fingerprints`, `republish_step`), whether or not the spike repair marked it. UNDO: `unkeep` (below).
ACCEPTED LIMIT: the main packs are built at 20:15 ET, before bars-api's settle of that day, so a print of the as-of day
stays in them for that one night.

Off: SPIKE_SHARE=0 (both sides).
"""
from __future__ import annotations

import gzip
import hashlib
import json
import logging
import os
import time
from datetime import date, datetime, timedelta
from typing import Callable, Dict, List, Optional, Tuple

log = logging.getLogger(__name__)
KEY = "spike-repaired/{ymd}.json.gz"
#: {ymd: digest} of every published day: the worker reads this one object, and a day only when its digest moved
INDEX_KEY = "spike-repaired/index.json"
VERSION = 3
#: the tiers bars-api's repair writes, and the derived tiers the settle re-derives from them
BASE_TFS = ("1", "5", "15")
DERIVED_TFS = ("15", "30", "60")
#: sessions back from the newest published one whose object the worker still applies
DAYS_BACK = 10
#: bars-api's open and close must equal the worker's within this share, or the bar is on another basis / source
BASIS_TOL = 0.005
#: keys a statement names at most (SQLite builds with a 999-variable limit)
IN_CHUNK = 500
#: how often bars-api's leader looks for a repaired day whose keys changed since it was published, and how far back
REPUBLISH_S = 600
#: ...and, while days are still waiting, how soon the next ONE goes (a first deploy finds ~30: never all at once)
BACKLOG_S = 60
REPUBLISH_DAYS = 45
_APPLIED_FILE = "spike_share_applied.json"
_PUBLISHED_FILE = "spike_share_published.json"


def enabled() -> bool:
    return os.environ.get("SPIKE_SHARE", "1").strip() != "0"


def _near(a, b, tol: float = BASIS_TOL) -> bool:
    try:
        a, b = float(a), float(b)
    except (TypeError, ValueError):
        return False
    return abs(a - b) <= tol * abs(b)


def _hl_over(own_o, own_c, h, l) -> Tuple[float, float]:
    """A repaired high / low over a bar's own open and close: never inside its body."""
    return max(float(h), float(own_o), float(own_c)), min(float(l), float(own_o), float(own_c))


# ── bars-api: the object of one repaired day ─────────────────────────────────────────────────────────────────────────

def _bucket(tf: str, t: int) -> int:
    from api.services import bars_fetch
    return bars_fetch._derived_bucket_start(tf, int(t))


def _rows_at(c, sym: str, tf: str, keys) -> list:
    """The stored rows of (sym, tf) at `keys`, in statements of at most IN_CHUNK keys."""
    keys, out = sorted({int(k) for k in keys}), []
    for i in range(0, len(keys), IN_CHUNK):
        part = keys[i:i + IN_CHUNK]
        out += c.execute(f"SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts IN "
                         f"({','.join('?' * len(part))}) ORDER BY ts", (sym, tf, *part)).fetchall()
    return out


def _rows_of(c, sym: str, keys: Dict[str, list]) -> Dict[str, list]:
    """{tf: [[t, o, h, l, c, v]]}: the stored rows at `keys` ({tf: [ts]}) and the 15m / 30m / 60m buckets holding them."""
    want: Dict[str, set] = {tf: set(int(k) for k in ks) for tf, ks in keys.items()}
    base = [int(t) for tf in ("1", "5") for t in keys.get(tf, ())] or [int(t) for t in keys.get("15", ())]
    for tf in DERIVED_TFS:
        if tf == "15" and keys.get("15") and not any(keys.get(b) for b in ("1", "5")):
            continue                                       # a 15m-only day: its keys are the rows
        want.setdefault(tf, set()).update(_bucket(tf, t) for t in base)
    rows: Dict[str, list] = {}
    for tf, ks in want.items():
        got_rows = [[int(r[0]), *(float(x) for x in r[1:5]), int(r[5] or 0)]
                    for r in _rows_at(c, sym, tf, ks) if None not in r[1:5]]
        if got_rows:
            rows[tf] = got_rows
    return rows


def day_object(ymd: int, prev: Optional[dict] = None, *, now: Optional[float] = None) -> dict:
    """{"v", "ymd", "digest", "tickers": {ticker: {"at", "keys": {tf: [ts]}, "rows": {tf: [[t, o, h, l, c, v]]}}},
    "released": {ticker: {"at", "keys", "rows"}}} of the repair's record for ET day `ymd`, the rows as this store holds
    them now. Every ticker with a key is named (its rows may be empty), so a receiver can drop the keys the object no
    longer holds. RELEASED (for an undo; latent: bars-api has none today): the keys the previous object `prev` held, or
    released, that this one does not, with their CURRENT rows and the instant they were released, so the receiver writes
    them back (`apply_day`) instead of keeping the repair. A key repaired again leaves the released set. READ ONLY."""
    from api.services import bars_sqlite
    c = bars_sqlite._conn()
    by: Dict[str, dict] = {}
    for sym, tf, ts, at in _day_keys(c, int(ymd)):
        e = by.setdefault(str(sym), {"at": 0.0, "keys": {}})
        if int(ts) not in e["keys"].setdefault(str(tf), []):
            e["keys"][str(tf)].append(int(ts))
        e["at"] = max(e["at"], float(at))
    out = {}
    for sym, e in by.items():
        out[sym] = {"at": e["at"], "keys": {tf: sorted(ks) for tf, ks in e["keys"].items()},
                    "rows": _rows_of(c, sym, e["keys"])}
    now = time.time() if now is None else float(now)
    released: Dict[str, dict] = {}
    for src, carried in (((prev or {}).get("released") or {}), True), (((prev or {}).get("tickers") or {}), False):
        for sym, e in src.items():
            cur = {tf: set(ks) for tf, ks in (out.get(sym, {}).get("keys") or {}).items()}
            for tf, ks in (e.get("keys") or {}).items():
                gone = [int(k) for k in ks if int(k) not in cur.get(tf, set())]
                if gone:
                    r = released.setdefault(sym, {"at": float(e.get("at") or now) if carried else now, "keys": {}})
                    r["keys"][tf] = sorted(set(r["keys"].get(tf, [])) | set(gone))
    for sym, r in released.items():
        r["rows"] = _rows_of(c, sym, r["keys"])
    body = {"tickers": out, "released": released}
    digest = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":")).encode("ascii")).hexdigest()
    return {"v": VERSION, "ymd": int(ymd), "digest": digest, **body}


#: the tables whose keys a day's object carries: the spike repair's, and the keep-wicks rule's (bars_sqlite)
KEY_TABLES = ("spike_repaired_keys", "wick_kept_keys")


def _day_keys(c, ymd: int) -> list:
    """[(ticker, tf, ts, at)] of ET day `ymd` in every KEY_TABLES table (a key in both: both rows), sorted. READ ONLY."""
    got = []
    for table in KEY_TABLES:
        try:
            got += c.execute(f"SELECT ticker, tf, ts, at FROM {table} WHERE ymd=?", (int(ymd),)).fetchall()
        except Exception:  # noqa: BLE001 - no table: nothing recorded there
            pass
    return sorted(got)


def fingerprints(since_ymd: int) -> Dict[int, list]:
    """{ymd: [keys, newest instant, sum of their times]} of the record (KEY_TABLES) from `since_ymd` on: a day whose keys
    change (a re-repair, a wick kept, an undo) changes its fingerprint. READ ONLY."""
    from api.services import bars_sqlite
    out: Dict[int, list] = {}
    for table in KEY_TABLES:
        try:
            rows = bars_sqlite._conn().execute(
                f"SELECT ymd, COUNT(*), MAX(at), SUM(ts) FROM {table} WHERE ymd >= ? GROUP BY ymd",
                (int(since_ymd),)).fetchall()
        except Exception:  # noqa: BLE001 - no table: nothing recorded there
            continue
        for ymd, n, at, total in rows:
            fp = out.setdefault(int(ymd), [0, 0.0, 0])
            fp[0], fp[1], fp[2] = fp[0] + int(n), max(fp[1], round(float(at), 3)), fp[2] + int(total)
    return out


def _json_file(name: str) -> dict:
    try:
        with open(os.path.join(os.environ.get("DATA_DIR", "/data"), name), encoding="ascii") as f:
            got = json.load(f)
        return got if isinstance(got, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def _write_json_file(name: str, data: dict) -> None:
    try:
        p = os.path.join(os.environ.get("DATA_DIR", "/data"), name)
        with open(p + ".tmp", "w", encoding="ascii") as f:
            json.dump(data, f, sort_keys=True)
        os.replace(p + ".tmp", p)
    except Exception:  # noqa: BLE001
        log.warning("[spike-share] could not write %s", name)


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
    """Write day `d`'s object to R2 (bars-api's leader: after `spike_repair.mark_done`, and again by `republish_step`
    whenever the day's keys change), then its digest into the index. Stats, or None when off, not the leader, or R2 not
    configured. Never raises."""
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
        get = get or data_sync.get_bytes
        ymd = int(d.strftime("%Y%m%d"))
        fp = fingerprints(ymd).get(ymd)                    # read BEFORE the object: a change meanwhile publishes again
        obj = day_object(ymd, load_day(ymd, get=get))
        body = gzip.compress(json.dumps(obj, sort_keys=True, separators=(",", ":")).encode("ascii"), 6, mtime=0)
        ok = bool(put(KEY.format(ymd=ymd), body, "application/gzip"))
        if ok:
            idx = load_index(get=get) or {}
            idx[str(ymd)] = obj["digest"]
            idx = dict(sorted(idx.items())[-2 * REPUBLISH_DAYS:])
            ok = bool(put(INDEX_KEY, json.dumps(idx, sort_keys=True).encode("ascii"), "application/json"))
        if ok:
            pub = _json_file(_PUBLISHED_FILE)
            pub[str(ymd)] = fp
            _write_json_file(_PUBLISHED_FILE, {k: v for k, v in sorted(pub.items())[-2 * REPUBLISH_DAYS:]})
        st = {"ymd": ymd, "tickers": len(obj["tickers"]), "bytes": len(body), "uploaded": ok}
        log.info("[spike-share] published %s", st)
        return st
    except Exception as e:  # noqa: BLE001 - the repair itself stands; only the share is late
        log.warning("[spike-share] publish of %s failed: %s", d, type(e).__name__)
        return None


_republished = {"at": None, "backlog": False}


def republish_step(now: Optional[datetime] = None, *, put=None, get=None, force: bool = False) -> List[int]:
    """bars-api's settle loop: every REPUBLISH_S (BACKLOG_S while more wait), publish again ONE day marked repaired whose
    keys changed since it was published (or that was never published), the newest first. The day published, if any.
    ⛔ The fingerprint sees only the repair's KEYS: it relies on the settle and the reseal reconcile exempting repaired keys
    (`reseal_backfill._assess`, `_MERGE_OURS_SQL`), so a repaired row does not change under an unchanged key. Never
    raises."""
    try:
        if not enabled():
            return []
        from api.services import bars_api_roles
        if bars_api_roles.is_follower():
            return []
        wait = BACKLOG_S if _republished["backlog"] else REPUBLISH_S
        if not force and _republished["at"] is not None and time.monotonic() - _republished["at"] < wait:
            return []
        _republished["at"] = time.monotonic()
        from api.services import spike_repair
        now = now or datetime.now()
        since = int((now.date() - timedelta(days=REPUBLISH_DAYS)).strftime("%Y%m%d"))
        fps = fingerprints(since)
        pub = _json_file(_PUBLISHED_FILE)
        # the days the repair marked, and (2026-12-18) any day with a recorded key (a wick kept on an unmarked day)
        done = {y for y in spike_repair.done_days() if y >= since} | set(fps)
        waiting = [ymd for ymd in sorted(done, reverse=True)      # the newest first: the one the packs hold now
                   if str(ymd) not in pub or pub[str(ymd)] != fps.get(ymd)]
        _republished["backlog"] = len(waiting) > 1
        if not waiting:
            return []
        ymd = waiting[0]                                   # ONE day a call: never ~30 at once in the settle loop
        got = publish_day(date(ymd // 10000, ymd // 100 % 100, ymd % 100), put=put, get=get)
        return [ymd] if got is not None else []
    except Exception as e:  # noqa: BLE001
        log.warning("[spike-share] republish failed: %s", type(e).__name__)
        return []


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
_overlaid = {"bars": 0, "basis": 0}


def _overlay_map(ymd: int) -> Dict[str, Dict[str, Dict[int, list]]]:
    """{ticker: {tf: {t: row}}} of day `ymd`'s object; kept in this process once read (a miss is asked again: the object
    may be published later the same night)."""
    if int(ymd) in _maps:
        return _maps[int(ymd)]
    obj = load_day(ymd) if enabled() else None
    got: Dict[str, dict] = {}
    for part in ("released", "tickers"):                  # a ticker's current repair wins over an older release
        for sym, e in ((obj or {}).get(part) or {}).items():
            for tf, rows in (e.get("rows") or {}).items():
                got.setdefault(sym, {}).setdefault(tf, {}).update({int(r[0]): r for r in rows})
    if obj is not None:
        _maps.clear()                                       # one night's object at a time
        _maps[int(ymd)] = got
    return got


def overlay(sym: str, tf: str, bars: List[dict], ymd: int) -> List[dict]:
    """`bars` (served rows, unix `t`) with day `ymd`'s repaired HIGH / LOW of (sym, tf) laid over the bars they belong to,
    each only where bars-api's open and close equal the bar's (`BASIS_TOL`; else counted `basis`). The same list when
    there are none. Never raises."""
    try:
        rep = _overlay_map(int(ymd)).get(str(sym).upper(), {}).get(str(tf))
        if not rep:
            return bars
        out = []
        for b in bars:
            r = rep.get(int(b["t"])) if isinstance(b.get("t"), (int, float)) else None
            if r is not None and not (_near(r[1], b.get("o")) and _near(r[4], b.get("c"))):
                _overlaid["basis"] += 1
                r = None
            if r is None:
                out.append(b)
                continue
            h, l = _hl_over(b["o"], b["c"], r[2], r[3])
            out.append({**b, "h": h, "l": l})
            _overlaid["bars"] += 1
        return out
    except Exception as e:  # noqa: BLE001 - the pack keeps what the store read
        log.warning("[spike-share] overlay of %s tf=%s failed: %s", sym, tf, type(e).__name__)
        return bars


# ── the worker: applying the published days to its own store ────────────────────────────────────────────────────────

def _set_day_keys(ymd: int, keys: Dict[tuple, float]) -> int:
    """Make THIS store's repair record of ET day `ymd` exactly `keys` ({(ticker, tf, ts): at}). Keys removed."""
    from api.services import bars_sqlite, spike_repair
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        spike_repair._ensure_keys(c)
        held = {(str(r[0]), str(r[1]), int(r[2])) for r in c.execute(
            "SELECT ticker, tf, ts FROM spike_repaired_keys WHERE ymd=?", (int(ymd),)).fetchall()}
        gone = sorted(held - set(keys))
        c.executemany("DELETE FROM spike_repaired_keys WHERE ticker=? AND tf=? AND ts=?", gone)
        c.executemany("INSERT OR REPLACE INTO spike_repaired_keys(ticker, tf, ts, ymd, at) VALUES (?, ?, ?, ?, ?)",
                      [(k[0], k[1], k[2], int(ymd), float(at)) for k, at in sorted(keys.items())])
        c.commit()
    return len(gone)


def _plan(sym: str, rows_by_tf: dict, st: dict) -> Tuple[Dict[str, set], Dict[str, list]]:
    """({tf: keys taken}, {tf: rows to write}) of one ticker's published rows over THIS store's bars: the high / low only,
    over our open, close and volume, where the two agree on open and close (else counted `basis`); never a bar this
    store does not hold (`skipped`)."""
    from api.services import bars_corrections, bars_sqlite
    taken: Dict[str, set] = {}
    writes: Dict[str, list] = {}
    for tf, rows in (rows_by_tf or {}).items():
        ts = [int(r[0]) for r in rows]
        if not ts:
            continue
        # (read-modify-write: our open, close and volume are written back) the rows AS STORED, never a correction
        # the store's read door would lay over them (tests/test_bars_store_door.py RAW_REQUIRED)
        with bars_corrections.raw_reads():
            held = {int(r[0]): r for r in bars_sqlite.get_bars_since(sym, tf, min(ts) - 1) if int(r[0]) <= max(ts)}
        for r in rows:
            h0 = held.get(int(r[0]))
            if h0 is None or None in h0[1:5]:
                st["skipped"] += 1                          # never a bar this store does not hold
                continue
            o, hh, ll, c_, v = float(h0[1]), float(h0[2]), float(h0[3]), float(h0[4]), h0[5]
            if not (_near(r[1], o) and _near(r[4], c_)):
                st["basis"] += 1                            # another split basis, or a row from another source
                continue
            nh, nl = _hl_over(o, c_, r[2], r[3])
            taken.setdefault(tf, set()).add(int(r[0]))
            if round(nh, 4) == round(hh, 4) and round(nl, 4) == round(ll, 4):
                st["unchanged"] += 1
                continue
            writes.setdefault(tf, []).append({"t": int(r[0]), "o": o, "h": nh, "l": nl, "c": c_, "v": v})
    return taken, writes


def _write(sym: str, writes: Dict[str, list], at: float, st: dict, count: str) -> bool:
    from api.services import bars_sqlite
    n_all = 0
    for tf, rows in writes.items():
        n = int(bars_sqlite.put_bars(sym, tf, rows, checked_at=at) or 0)
        st[count] += n
        n_all += n
    return n_all > 0


def apply_day(obj: dict) -> dict:
    """Write one day's object into THIS store (see THE SHARE): the repaired high / low over the worker's own bar, where
    the two agree on open and close; then this store's keys of the day made the object's (a key only where its bar was
    taken or already held the repair); then the RELEASED rows (an undo on bars-api) written back by the same rule, with
    the instant they were released. {"tickers", "rows", "unchanged", "skipped" (not held), "basis", "keys_removed",
    "released"}."""
    from api.services import spike_repair
    ymd = int(obj.get("ymd") or 0)
    st = {"ymd": ymd, "tickers": 0, "rows": 0, "unchanged": 0, "skipped": 0, "basis": 0, "keys_removed": 0,
          "released": 0}
    keys: Dict[tuple, float] = {}
    for sym, e in (obj.get("tickers") or {}).items():
        sym = str(sym).upper()
        at = float(e.get("at") or 0.0)
        taken, writes = _plan(sym, e.get("rows"), st)
        mine: Dict[str, list] = {}
        for tf, ks in (e.get("keys") or {}).items():
            if tf in BASE_TFS:
                for k in ks:
                    if int(k) in taken.get(tf, ()):
                        keys[(sym, str(tf), int(k))] = at
                        mine.setdefault(str(tf), []).append(int(k))
        if writes:
            for tf, ks in mine.items():
                spike_repair.record_keys(sym, tf, ks, at)  # the keys BEFORE the write (as the repair itself does)
            st["tickers"] += _write(sym, writes, at, st, "rows")
    st["keys_removed"] = _set_day_keys(ymd, keys)
    for sym, e in (obj.get("released") or {}).items():
        sym = str(sym).upper()
        if sym in (obj.get("tickers") or {}):
            # a ticker repaired again elsewhere that day: only its released keys' own rows (not a shared bucket)
            rel = {tf: [r for r in rows if not any(k == (sym, tf, int(r[0])) for k in keys)]
                   for tf, rows in (e.get("rows") or {}).items() if tf in (e.get("keys") or {})}
        else:
            rel = e.get("rows")
        _taken, writes = _plan(sym, rel, st)
        if writes:
            _write(sym, writes, float(e.get("at") or 0.0), st, "released")
    return st


def load_applied() -> Dict[int, str]:
    """{ymd: the digest of the object applied}. Unreadable: empty (applying again only rewrites the same values)."""
    got = _json_file(_APPLIED_FILE).get("days") or {}
    return {int(k): str(v) for k, v in got.items()} if isinstance(got, dict) else {}


def save_applied(days: Dict[int, str]) -> None:
    _write_json_file(_APPLIED_FILE, {"days": {str(k): v for k, v in sorted(days.items())[-4 * DAYS_BACK:]}})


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
    """Apply every published day of the last DAYS_BACK sessions whose object is new or CHANGED (its `digest`), when
    `due`. Never raises."""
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
        idx = load_index(get=get)                          # one read; a day only when its digest moved (or no index)
        out = {"asof": asof.isoformat(), "applied": []}
        for ymd in sorted(days):
            if idx is not None and idx.get(str(ymd)) in (None, applied.get(ymd)):
                continue
            obj = load_day(ymd, get=get)
            if obj is None or obj.get("digest") == applied.get(ymd):
                continue                                   # not published yet, or applied as it is
            st = apply_day(obj)
            applied[ymd] = str(obj.get("digest"))
            save_applied(applied)
            out["applied"].append(st)
        if out["applied"]:
            log.info("[spike-share] applied %s", out)
        return out
    except Exception:  # noqa: BLE001 - the next tick tries again
        log.exception("[spike-share] apply failed")
        return None


# ── undo of the kept wicks' record (bars-api's leader, by hand) ────────────────────────────────────────────────────────

def unkeep(ticker: Optional[str] = None, ymd: Optional[int] = None) -> int:
    """Take the keep-wicks rule's recorded keys of `ticker` (all: None) of ET day `ymd` (all: None) out of the record.
    The next object of each day lists them as released, with the rows as bars-api stores them (the bar itself stays as
    it is). Logged. The keys removed."""
    from api.services import bars_sqlite
    where, args = [], []
    if ticker:
        where.append("ticker=?")
        args.append(str(ticker).upper())
    if ymd:
        where.append("ymd=?")
        args.append(int(ymd))
    sql = " WHERE " + " AND ".join(where) if where else ""
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        c.execute(bars_sqlite.KEPT_DDL)
        n = c.execute(f"DELETE FROM wick_kept_keys{sql}", args).rowcount
        c.commit()
    log.warning("[spike-share] unkeep %s %s: %d kept-wick key(s) taken out of the record", ticker or "ALL", ymd or "ALL", n)
    return int(n or 0)


if __name__ == "__main__":                              # python -m api.services.spike_share unkeep TICKER|ALL [YYYYMMDD]
    import sys
    if len(sys.argv) >= 3 and sys.argv[1] == "unkeep":
        logging.basicConfig(level=logging.INFO)
        print(unkeep(None if sys.argv[2].upper() == "ALL" else sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else None))
    else:
        print("usage: python -m api.services.spike_share unkeep TICKER|ALL [YYYYMMDD]")
