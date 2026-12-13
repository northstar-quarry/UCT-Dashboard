"""ONE WRITER FOR CLOSED BARS, SLICE 1 (2026-12-12; docs/charts/one-writer.md). Two flags, both OFF by default:
ONE_WRITER_PUBLISH = 0 | 1 (the worker) and ONE_WRITER_INSTALL = 0 | dry (bars-api).

WHY. The device packs are built from the worker's bars.db; `/api/bars` answers from bars-api's. Each store has its own
writers, so a closed bar can differ between them, and a device then paints the pack's bar and repaints the server's
(ROADMAP-100 class 1). Pack reconcile (pack_reconcile.py) finds and arbitrates those differences after the fact. The
structural fix: for a closed bar a device can paint from a pack, the WORKER's row is the only row. bars-api installs
the rows the packs were built from instead of keeping its own.

THIS SLICE: the transport and the measurement. Nothing is written to either store.
  * THE WORKER PUBLISHES (`publish_due`, from the seed loop right after the build, before the share steps write
    anything): for each published intraday pack (`tfs()`, default 5 / 15 / 30 / 60; main and ext), the worker's RAW
    stored rows of every symbol the pack holds, over the regular-session windows of the newest `sessions()` sessions
    through the build's as-of session (default 1). These are the rows the pack was built from: the pack is these rows
    through `bars_fetch._fmt_sqlite_bars`, and bars-api serves its rows through the same call. One gzipped NDJSON
    object per timeframe (`KEY`: one line `[SYM, [[ts, o, h, l, c, v], ...]]` per symbol, streamed through a file:
    memory stays one symbol), then `INDEX_KEY` LAST (a reader never sees an index naming a missing object). Once a
    build (`one_writer_published.json`). Zero provider calls; read only.
  * BARS-API MEASURES (`install_step`, from the settle loop after the pack reconcile; the leader only, outside
    09:25-16:05 ET on a trading day, in its own thread): the index once a build, each object checked against its sha256,
    every row compared with bars-api's stored row at the same key, and every bars-api row inside the object's windows
    that the object lacks. Counted: `same` (prices to 4 decimals, volume to the share), `differs`, `flagged` (of
    `differs`, past pack_reconcile's own noise floor, `_differs`: the number the reconcile reports), `missing` (no row at
    bars-api), `extra` (a bars-api row the worker does not hold). THE PROOF of one writer: differs + missing + extra = 0.
    `dry` writes `one_writer_install_dry.json` (the counts per timeframe, the 500 largest volume differences: a heap,
    so memory stays bounded whatever the backlog) and one log line. Read only: slice 2 makes `1` write the rows.
    ONE_WRITER_INSTALL=1 is read as `dry` until then (logged).
"""
from __future__ import annotations

import gzip
import hashlib
import heapq
import io
import json
import logging
import os
import threading
import time
from datetime import date, datetime, timedelta
from typing import Callable, Dict, Iterable, Iterator, List, Optional, Tuple
from zoneinfo import ZoneInfo

log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

KIND = "one-writer-closed-rows"
VERSION = 1
KEY = "one-writer/{build}/{tf}.ndjson.gz"
INDEX_KEY = "one-writer/index.json"
#: the manifest devices read (`ffseed.PREFIX`/latest.json; bars-api never imports ffseed)
MAIN_MANIFEST = "ffseed/latest.json"
INTRADAY_TFS = ("1", "5", "15", "30", "60")
TFS_DEFAULT = ("5", "15", "30", "60")
SESSIONS_MAX = 60
LOG_BARS = 20
TOP_FILE = 500
_PUBLISHED_FILE = "one_writer_published.json"
_INSTALL_DONE_FILE = "one_writer_install_done.json"
_INSTALL_DRY_FILE = "one_writer_install_dry.json"
#: on a trading day bars-api measures only outside 09:25-16:05 ET (never inside the session's writes)
BUSY_FROM_MIN = 9 * 60 + 25
BUSY_UNTIL_MIN = 16 * 60 + 5


# ── flags ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def publish_mode() -> str:
    """"0" (off, the default) or "1". Read per call (the worker)."""
    return "1" if os.environ.get("ONE_WRITER_PUBLISH", "0").strip() == "1" else "0"


def install_mode() -> str:
    """"0" (off, the default) or "dry". "1" is read as "dry" in this slice. Read per call (bars-api)."""
    m = os.environ.get("ONE_WRITER_INSTALL", "0").strip().lower()
    return "dry" if m in ("dry", "1") else "0"


def tfs() -> Tuple[str, ...]:
    """ONE_WRITER_TFS (comma list of intraday timeframes), default 5,15,30,60."""
    raw = os.environ.get("ONE_WRITER_TFS", "")
    got = tuple(t.strip() for t in raw.split(",") if t.strip() in INTRADAY_TFS)
    return got or TFS_DEFAULT


def sessions() -> int:
    """ONE_WRITER_SESSIONS: the newest sessions through the as-of session the object carries (1..SESSIONS_MAX)."""
    try:
        return max(1, min(SESSIONS_MAX, int(os.environ.get("ONE_WRITER_SESSIONS", "1"))))
    except ValueError:
        return 1


# ── small helpers ──────────────────────────────────────────────────────────────────────────────────────────────────

def _data(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _read_json(name: str) -> dict:
    try:
        with open(_data(name), encoding="ascii") as f:
            got = json.load(f)
        return got if isinstance(got, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def _write_json(name: str, data) -> None:
    try:
        p = _data(name)
        with open(p + ".tmp", "w", encoding="ascii") as f:
            json.dump(data, f, sort_keys=True)
        os.replace(p + ".tmp", p)
    except Exception:  # noqa: BLE001
        log.warning("[one-writer] could not write %s", name)


def _et(t: int) -> str:
    return datetime.fromtimestamp(int(t), _ET).strftime("%m-%d %H:%M")


def session_windows(asof: date, n: int) -> List[List[int]]:
    """[[open_ts, close_ts), ...] of the regular session of the newest `n` trading days through `asof`, oldest first
    (`bars_fetch._session_window`: half days close early)."""
    from api.services import bars_fetch
    from api.services.rth_calendar import is_trading_day
    out: List[List[int]] = []
    d = asof
    for _ in range(n * 3 + 15):
        if len(out) >= n:
            break
        if is_trading_day(d):
            lo, hi = bars_fetch._session_window(d, "rth")
            out.append([int(lo), int(hi)])
        d -= timedelta(days=1)
    return sorted(out)


def _rows(c, sym: str, tf: str, windows: List[List[int]]) -> List[list]:
    """This store's rows of (sym, tf) inside `windows`, AS STORED, oldest first: [ts, o, h, l, c, v]. READ ONLY."""
    out: List[list] = []
    for lo, hi in windows:
        for r in c.execute("SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? ORDER BY ts",
                           (sym, tf, int(lo), int(hi))).fetchall():
            if None in r[1:5]:
                continue
            out.append([int(r[0]), float(r[1]), float(r[2]), float(r[3]), float(r[4]), int(r[5] or 0)])
    return out


def _manifest(get) -> Optional[dict]:
    try:
        raw = get(MAIN_MANIFEST)
        m = json.loads(raw) if raw else None
    except Exception:  # noqa: BLE001
        return None
    ok = isinstance(m, dict) and m.get("build") and m.get("asof") and isinstance(m.get("tfs"), dict)
    return m if ok else None


def _r2_pack(get) -> Callable[[dict, str, str], Optional[bytes]]:
    def read(entry: dict, build: str, tf: str) -> Optional[bytes]:
        data = get(entry.get("key") or "")
        if not data or hashlib.sha256(data).hexdigest() != entry.get("sha256"):
            return None
        return data
    return read


def packed_symbols(m: dict, tf: str, pack_bytes: Callable[[dict, str, str], Optional[bytes]]) -> Optional[List[str]]:
    """The symbols the build's main and ext packs of `tf` hold (each pack's trailer), sorted; None when the manifest
    names no pack of `tf` or a named pack cannot be read whole (sha256)."""
    from api.services import ffseed_format as fmt
    entries = [(e, tf) for e in ((m.get("tfs") or {}).get(tf), (m.get("ext") or {}).get(tf)) if isinstance(e, dict)]
    if not entries:
        return None
    syms: set = set()
    for i, (entry, name) in enumerate(entries):
        data = pack_bytes(entry, str(m["build"]), name if i == 0 else f"ext-{name}")
        if data is None:
            return None
        syms.update(str(s).upper() for s in fmt.iter_symbols(fmt.read_trailer(data)))
    return sorted(syms)


# ── the worker: publish ────────────────────────────────────────────────────────────────────────────────────────────

def build_tf_object(c, symbols: Iterable[str], tf: str, windows: List[List[int]], path: str) -> dict:
    """Write the gzipped NDJSON of (`symbols`, `tf`) over `windows` to `path`, one symbol in memory at a time.
    Returns {symbols, rows, empty} (`empty`: packed symbols with no stored row in the windows: no line)."""
    from api.services import bars_sqlite
    st = {"symbols": 0, "rows": 0, "empty": 0}
    with open(path, "wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", compresslevel=6, mtime=0) as gz:
        for sym in symbols:
            rows = _rows(c or bars_sqlite._conn(), sym, tf, windows)
            if not rows:
                st["empty"] += 1
                continue
            gz.write(json.dumps([sym, rows], separators=(",", ":")).encode("ascii") + b"\n")
            st["symbols"] += 1
            st["rows"] += len(rows)
    return st


def publish(m: dict, *, put: Callable[[str, bytes, str], bool],
            pack_bytes: Callable[[dict, str, str], Optional[bytes]], conn=None,
            now: Optional[float] = None) -> Optional[dict]:
    """Publish the closed-rows objects of build `m` (see the module doc), the index LAST. Returns the index, or None
    when nothing could be published (no pack readable, an upload refused)."""
    build, asof = str(m["build"]), date.fromisoformat(str(m["asof"]))
    windows = session_windows(asof, sessions())
    idx = {"kind": KIND, "version": VERSION, "build": build, "asof": asof.isoformat(),
           "at": float(now if now is not None else time.time()), "windows": windows, "tfs": {}, "skipped": {}}
    t0 = time.monotonic()
    for tf in tfs():
        syms = packed_symbols(m, tf, pack_bytes)
        if syms is None:
            idx["skipped"][tf] = "no readable pack"
            continue
        path = _data(f"one_writer_{tf}.ndjson.gz.tmp")
        try:
            st = build_tf_object(conn, syms, tf, windows, path)
            with open(path, "rb") as f:
                blob = f.read()
        finally:
            try:
                os.remove(path)
            except OSError:
                pass
        key = KEY.format(build=build, tf=tf)
        if not put(key, blob, "application/gzip"):
            log.warning("[one-writer] upload of %s refused: nothing published for build %s", key, build)
            return None
        idx["tfs"][tf] = dict(st, key=key, sha256=hashlib.sha256(blob).hexdigest(), bytes=len(blob),
                              packed=len(syms))
        del blob
    if not idx["tfs"]:
        log.warning("[one-writer] build %s: no pack to publish rows for (%s)", build, idx["skipped"])
        return None
    idx["ms"] = int((time.monotonic() - t0) * 1000)
    if not put(INDEX_KEY, json.dumps(idx, sort_keys=True).encode("ascii"), "application/json"):
        return None
    return idx


def publish_due(*, get=None, put=None, pack_bytes=None, conn=None, now: Optional[float] = None) -> Optional[dict]:
    """The worker, from the seed loop right after the build (`ffseed._loop_once`): once per published build, the
    closed-rows objects of the build devices hold now. Off (the default): nothing is read. Never raises."""
    try:
        if publish_mode() == "0":
            return None
        if get is None or put is None:
            from api.services import data_sync
            if not data_sync.credentials_ok():
                return None
            get = get or data_sync.get_bytes
            put = put or data_sync.put_bytes
        m = _manifest(get)
        if m is None:
            return None
        if _read_json(_PUBLISHED_FILE).get("build") == m["build"]:
            return {"published": True, "build": m["build"]}
        if pack_bytes is None:
            from api.services import ffseed            # the worker's local copy of each pack first, else R2
            pack_bytes = ffseed._base_pack
        idx = publish(m, put=put, pack_bytes=pack_bytes, conn=conn, now=now)
        if idx is None:
            return None
        _write_json(_PUBLISHED_FILE, {"build": m["build"], "at": idx["at"]})
        log.warning("[one-writer] published build %s asof %s: %s", m["build"], m["asof"], json.dumps(
            {tf: {k: e[k] for k in ("packed", "symbols", "rows", "bytes")} for tf, e in idx["tfs"].items()},
            sort_keys=True))
        return idx
    except Exception:  # noqa: BLE001 - the next tick tries again
        log.exception("[one-writer] publish failed")
        return None


# ── bars-api: measure (slice 1), install (slice 2) ─────────────────────────────────────────────────────────────────

def _lines(blob: bytes) -> Iterator[Tuple[str, List[list]]]:
    with gzip.GzipFile(fileobj=io.BytesIO(blob), mode="rb") as gz:
        for line in gz:
            if line.strip():
                sym, rows = json.loads(line)
                yield str(sym).upper(), rows


def _same(a: list, r) -> bool:
    """The object's row `a` IS bars-api's stored row `r`: prices at 4 decimals, volume to the share
    (`pack_reconcile._same4`'s rule)."""
    return (all(round(float(x), 4) == round(float(y), 4) for x, y in zip(a[1:5], r[1:5]))
            and int(a[5]) == int(r[5] or 0))


class Top:
    """The `n` largest differences by |volume change| (a heap: memory stays `n` whatever the backlog; ~390k flagged bars
    on 2026-12-12)."""

    def __init__(self, n: int = TOP_FILE):
        self.n, self.heap, self.seq = n, [], 0

    def append(self, x: dict) -> None:
        self.seq += 1
        item = (abs(int(x["dv"])), -self.seq, x)
        if len(self.heap) < self.n:
            heapq.heappush(self.heap, item)
        elif item[:2] > self.heap[0][:2]:
            heapq.heapreplace(self.heap, item)

    def largest(self) -> List[dict]:
        return [x for _a, _s, x in sorted(self.heap, key=lambda i: i[:2], reverse=True)]


def compare_tf(blob: bytes, tf: str, windows: List[List[int]], *, conn=None,
               diffs: Optional[Top] = None) -> Tuple[dict, Top]:
    """bars-api's store against one closed-rows object: (counts, the largest differing rows as {sym, tf, t, worker, ours,
    dv, flagged}). READ ONLY."""
    from api.services import bars_sqlite
    from api.services import pack_reconcile as pr
    st = {"symbols": 0, "rows": 0, "same": 0, "differs": 0, "flagged": 0, "missing": 0, "extra": 0}
    diffs = diffs if diffs is not None else Top()
    for sym, rows in _lines(blob):
        st["symbols"] += 1
        # `conn` None: this thread's CURRENT connection at every symbol (a snapshot swap mid-run replaces it: #5034's
        # fix in pack_reconcile.arbitrate)
        held = {r[0]: r for r in _rows(conn or bars_sqlite._conn(), sym, tf, windows)}
        seen = set()
        for a in rows:
            st["rows"] += 1
            t = int(a[0])
            seen.add(t)
            r = held.get(t)
            if r is None:
                st["missing"] += 1
                diffs.append({"sym": sym, "tf": tf, "t": t, "worker": a, "ours": None, "dv": int(a[5]), "flagged": True})
                continue
            if _same(a, r):
                st["same"] += 1
                continue
            st["differs"] += 1
            flagged = pr._differs(r[4], r[5], a[4], a[5])
            st["flagged"] += 1 if flagged else 0
            diffs.append({"sym": sym, "tf": tf, "t": t, "worker": a, "ours": list(r), "dv": int(r[5] or 0) - int(a[5]),
                          "flagged": flagged})
        extra = [t for t in held if t not in seen]
        st["extra"] += len(extra)
        for t in extra:
            diffs.append({"sym": sym, "tf": tf, "t": t, "worker": None, "ours": list(held[t]), "dv": int(held[t][5] or 0),
                          "flagged": True})
    return st, diffs


def _busy(now: datetime) -> bool:
    from api.services.rth_calendar import is_trading_day
    mins = now.hour * 60 + now.minute
    return is_trading_day(now.date()) and BUSY_FROM_MIN <= mins < BUSY_UNTIL_MIN


_running = threading.Event()


def install_step(now: Optional[datetime] = None, *, get=None, conn=None, background: bool = True) -> Optional[str]:
    """bars-api, from the settle loop (`bars_live_store._settle_loop`, after the pack reconcile), every minute: when on,
    the leader, outside the session's writes, and the published index not yet measured in this mode, `run_install` in
    its own thread off the serving CPU. The build it started, or None. Off (the default): nothing is read. Never
    raises."""
    try:
        m = install_mode()
        if m == "0" or _running.is_set():
            return None
        from api.services import bars_api_roles
        if bars_api_roles.is_follower():
            return None
        if _busy(now or datetime.now(_ET)):
            return None
        if get is None:
            from api.services import data_sync
            if not data_sync.credentials_ok():
                return None
            get = data_sync.get_bytes
        idx = load_index(get)
        if idx is None or _read_json(_INSTALL_DONE_FILE).get(m) == idx["build"]:
            return None
        _running.set()

        def go():
            try:
                run_install(idx, get=get, conn=conn)
            finally:
                _running.clear()
        if background:
            from api.services import bars_cpu_pin as _cpu_pin
            threading.Thread(target=_cpu_pin.bg(go), daemon=True, name="one-writer").start()
        else:
            go()
        return str(idx["build"])
    except Exception as e:  # noqa: BLE001
        _running.clear()
        log.warning("[one-writer] install step failed: %s", type(e).__name__)
        return None


def load_index(get) -> Optional[dict]:
    """The published index (`INDEX_KEY`) when it reads as one, else None. Never raises."""
    try:
        raw = get(INDEX_KEY)
        idx = json.loads(raw) if raw else None
    except Exception:  # noqa: BLE001
        return None
    ok = (isinstance(idx, dict) and idx.get("kind") == KIND and idx.get("version") == VERSION and idx.get("build")
          and isinstance(idx.get("tfs"), dict) and isinstance(idx.get("windows"), list))
    return idx if ok else None


def run_install(idx: dict, *, get, conn=None) -> Optional[dict]:
    """One index measured (`dry`): every object sha-checked and compared (`compare_tf`); the counts and the largest
    differences to `_INSTALL_DRY_FILE`, the build marked done for the mode. An unreadable object marks nothing (the next
    pass tries again). Never raises."""
    m = install_mode()
    try:
        if os.environ.get("ONE_WRITER_INSTALL", "").strip() == "1":
            log.warning("[one-writer] ONE_WRITER_INSTALL=1 is not built yet (slice 2): measuring only (dry)")
        windows = [[int(lo), int(hi)] for lo, hi in idx["windows"]]
        out = {"mode": m, "build": idx["build"], "asof": idx.get("asof"), "tfs": {}, "unreadable": []}
        diffs = Top()
        t0 = time.monotonic()
        for tf, entry in sorted(idx["tfs"].items()):
            blob = get(entry.get("key") or "")
            if not blob or hashlib.sha256(blob).hexdigest() != entry.get("sha256"):
                out["unreadable"].append(tf)
                continue
            out["tfs"][tf], _ = compare_tf(blob, tf, windows, conn=conn, diffs=diffs)
            del blob
        if out["unreadable"]:
            log.warning("[one-writer] install %s build %s: objects unreadable %s (tried again next pass)", m,
                        idx["build"], out["unreadable"])
            return out
        out["ms"] = int((time.monotonic() - t0) * 1000)
        out["total"] = {k: sum(st[k] for st in out["tfs"].values())
                        for k in ("rows", "same", "differs", "flagged", "missing", "extra")}
        top = diffs.largest()
        _write_json(_INSTALL_DRY_FILE, {"stats": out, "diffs": top, "diffs_total": diffs.seq})
        done = _read_json(_INSTALL_DONE_FILE)
        done[m] = idx["build"]
        _write_json(_INSTALL_DONE_FILE, done)
        log.warning("[one-writer] install %s %s", m, json.dumps(out, sort_keys=True))
        for x in top[:LOG_BARS]:
            log.warning("[one-writer] install %s %s tf=%s t=%s worker %s ours %s (volume %+d)", m, x["sym"], x["tf"],
                        _et(x["t"]), x["worker"], x["ours"], x["dv"])
        return out
    except Exception:  # noqa: BLE001 - the next pass tries again
        log.exception("[one-writer] install run failed")
        return None
