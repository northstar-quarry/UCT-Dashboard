"""The screener's HISTORY ARCHIVE: every market session's rows, kept, so "this scan on Nov 27, 2024" is a
read, not a rebuild (owner 11-28: "it should be seconds or preferably instantly").

ONE FILE PER SESSION, in R2 (`screener_history/v1/sessions/<YYYYMMDD>.bin`), cached on the reader's disk
(DATA_DIR/screener_history/). Two writers, one shape, each with its own index so they never race:
  • NIGHTLY (web, after the 03:00 build) — the rows members saw that night: every criterion, point-in-time
    by construction. Index `index-nightly.json`.
  • BACKFILL (worker, `python -m api.services.screener.asof_backfill`) — past sessions rebuilt from history:
    the nightly row builder on bars cut at the session, point-in-time fundamentals from the SEC store, RS
    ratings ranked on that day. Index `index-backfill.json`.
A session lists the columns it holds; a criterion it lacks is refused for that day, by name.

THE FILE. `UCTH1` · 4-byte header length · JSON header {session, source, built_at, tickers, cols:
{name: [kind, offset, length]}} · the column blobs. Each column is zlib-compressed: numbers as float32
(float64 for large magnitudes), text as a JSON list. ~3,300 tickers × ~140 columns ≈ 1 MB. A scan reads
the header and only the columns it needs.

⛔ No sqlite on the read path: on the web pod every sqlite step waits on the GIL (asof_scan's note).
"""
from __future__ import annotations

import json
import logging
import math
import os
import struct
import threading
import time
import zlib

import numpy as np

log = logging.getLogger(__name__)

FORMAT = b"UCTH1"
PREFIX = "screener_history/v1"
INDEX_KEYS = {"nightly": f"{PREFIX}/index-nightly.json", "backfill": f"{PREFIX}/index-backfill.json"}
#: Columns whose magnitude needs float64 (float32 keeps ~7 significant digits).
F64_COLUMNS = frozenset({
    "market_cap", "dollar_vol_30d", "dollar_vol_1d", "avg_volume_30d", "avg_volume_10d", "avg_volume_50d",
    "shares_outstanding", "float_shares", "volume", "enterprise_value", "revenue_ttm", "net_income_ttm",
    "darkpool_notional_1d", "darkpool_notional_5d",
})
#: Never archived: identity and clock stamps.
SKIP_COLUMNS = frozenset({"ticker", "snapshot_date", "built_at"})


def session_key(session: int) -> str:
    return f"{PREFIX}/sessions/{int(session)}.bin"


def _tmp(path: str) -> str:
    """A temp name no other writer shares (threads on the web, the nightly subprocess, the backfill)."""
    return f"{path}.{os.getpid()}.{threading.get_ident()}.part"


def cache_dir() -> str:
    from . import snapshot_db
    d = os.environ.get("SCREENER_HISTORY_DIR") or os.path.join(
        os.path.dirname(os.path.abspath(snapshot_db.get_db_path())), "screener_history")
    os.makedirs(d, exist_ok=True)
    return d


# ── encode / decode ───────────────────────────────────────────────────────────

def _is_num(v) -> bool:
    return isinstance(v, (int, float, bool)) and not isinstance(v, str)


def _finite(v):
    """A non-finite number (±inf, NaN) is a missing value."""
    if isinstance(v, float) and not math.isfinite(v):
        return None
    return v


def _encode_col(col: str, values: list):
    values = [_finite(v) for v in values]
    present = [v for v in values if v is not None]
    if present and all(_is_num(v) for v in present):
        dtype = np.float64 if col in F64_COLUMNS else np.float32
        arr = np.array([np.nan if v is None else float(v) for v in values], dtype=dtype)
        return ("f8" if dtype is np.float64 else "f4"), zlib.compress(arr.tobytes(), 6)
    return "txt", zlib.compress(json.dumps([None if v is None else (v if isinstance(v, str) else str(v))
                                            for v in values]).encode(), 6)


def encode_session(session: int, rows: dict, source: str) -> bytes:
    """{TICKER: {column: value}} → the session file's bytes."""
    tickers = sorted(str(t).upper() for t in rows)
    by_t = {str(t).upper(): r for t, r in rows.items()}
    cols = sorted({k for r in rows.values() for k, v in r.items() if v is not None and k not in SKIP_COLUMNS})
    body = bytearray()
    index = {}
    for col in cols:
        kind, blob = _encode_col(col, [by_t[t].get(col) for t in tickers])
        index[col] = [kind, len(body), len(blob)]
        body += blob
    header = json.dumps({"session": int(session), "source": source, "built_at": time.time(),
                         "tickers": tickers, "cols": index}).encode()
    return FORMAT + struct.pack(">I", len(header)) + header + bytes(body)


class Session:
    """One archived session, decoded lazily (a column is decompressed the first time it is asked for)."""

    def __init__(self, data: bytes):
        if not data or data[:5] != FORMAT:
            raise ValueError("not a screener history file")
        (hlen,) = struct.unpack(">I", data[5:9])
        head = json.loads(data[9:9 + hlen].decode())
        self._body = memoryview(data)[9 + hlen:]
        self.session = int(head["session"])
        self.source = head.get("source")
        self.built_at = head.get("built_at")
        self.tickers = head["tickers"]
        self.columns = set(head["cols"])
        self._index = head["cols"]
        self._cache = {}
        self._pos = None

    def col(self, name: str):
        """np.ndarray (numbers, NaN = missing) or list (text, None = missing); None when the session lacks it."""
        if name in self._cache:
            return self._cache[name]
        meta = self._index.get(name)
        if not meta:
            return None
        kind, off, ln = meta
        raw = zlib.decompress(bytes(self._body[off:off + ln]))
        val = (np.frombuffer(raw, dtype=np.float32 if kind == "f4" else np.float64, count=len(self.tickers))
               if kind in ("f4", "f8") else json.loads(raw.decode()))
        self._cache[name] = val
        return val

    def position(self, ticker: str):
        if self._pos is None:
            self._pos = {t: i for i, t in enumerate(self.tickers)}
        return self._pos.get(ticker)

    def value(self, name: str, ticker: str):
        i = self.position(ticker)
        arr = self.col(name)
        if i is None or arr is None:
            return None
        v = arr[i]
        if isinstance(v, (np.floating, float)):
            f = float(v)
            return None if math.isnan(f) else f
        return v


# ── storage: local disk + R2 ──────────────────────────────────────────────────

def _r2_put(key: str, data: bytes, content_type: str) -> bool:
    try:
        from api.services import data_sync
        return bool(data_sync.put_bytes(key, data, content_type))
    except Exception:                                                  # noqa: BLE001
        log.warning("[history] R2 put failed for %s", key, exc_info=True)
        return False


def _r2_get(key: str):
    try:
        from api.services import data_sync
        return data_sync.get_bytes(key)
    except Exception:                                                  # noqa: BLE001
        log.warning("[history] R2 get failed for %s", key, exc_info=True)
        return None


_LOADED: dict = {}          # session → Session (a small LRU: the sessions a scan and its forward returns read)
_LOADED_MAX = 48
_LOAD_LOCK = threading.Lock()


def load(session: int):
    """The archived session (local copy first, then R2, saved locally), or None when it is not archived."""
    s = int(session)
    with _LOAD_LOCK:
        hit = _LOADED.get(s)
        if hit is not None:
            _LOADED.pop(s)
            _LOADED[s] = hit
            return hit
    path = os.path.join(cache_dir(), f"{s}.bin")
    data = None
    published = _AVAIL.get("at_map", {}).get(s)
    try:
        # a copy published after the local one was saved (a --force backfill) is fetched again
        if published and os.path.getmtime(path) < float(published):
            raise FileNotFoundError(path)
        with open(path, "rb") as f:
            data = f.read()
    except FileNotFoundError:
        data = _r2_get(session_key(s))
        if not data and os.path.exists(path):
            # R2 had nothing newer (or could not be read): the local copy still stands
            with open(path, "rb") as f:
                data = f.read()
        elif data:
            tmp = _tmp(path)
            with open(tmp, "wb") as f:
                f.write(data)
            os.replace(tmp, path)
    if not data:
        return None
    try:
        sess = Session(data)
    except Exception:                                                  # noqa: BLE001
        log.warning("[history] unreadable session file %s", s, exc_info=True)
        return None
    with _LOAD_LOCK:
        _LOADED[s] = sess
        while len(_LOADED) > _LOADED_MAX:
            _LOADED.pop(next(iter(_LOADED)))
    return sess


def forget(session: int) -> None:
    """Drop a session from memory and the local disk copy (a newer copy was published)."""
    with _LOAD_LOCK:
        _LOADED.pop(int(session), None)
    try:
        os.remove(os.path.join(cache_dir(), f"{int(session)}.bin"))
    except FileNotFoundError:
        pass


def publish(session: int, rows: dict, source: str, *, upload: bool = True) -> dict:
    """Write one session (locally, and to R2 unless `upload=False`). Returns {cols, n, bytes, uploaded}."""
    data = encode_session(session, rows, source)
    path = os.path.join(cache_dir(), f"{int(session)}.bin")
    tmp = _tmp(path)
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)
    with _LOAD_LOCK:
        _LOADED.pop(int(session), None)
    ok = _r2_put(session_key(session), data, "application/octet-stream") if upload else False
    return {"cols": len(Session(data).columns), "n": len(rows), "bytes": len(data), "uploaded": ok}


# ── the indexes (which sessions are archived) ────────────────────────────────

def read_index(source: str, *, local_only: bool = False) -> dict:
    """{YYYYMMDD(str): {cols, n, at}} for one writer."""
    path = os.path.join(cache_dir(), f"index-{source}.json")
    raw = None
    if not local_only:
        raw = _r2_get(INDEX_KEYS[source])
    if raw is None:
        try:
            with open(path, "rb") as f:
                raw = f.read()
        except FileNotFoundError:
            return {}
    try:
        return json.loads(raw.decode()).get("sessions") or {}
    except Exception:                                                  # noqa: BLE001
        return {}


def write_index(source: str, sessions: dict, *, upload: bool = True) -> None:
    data = json.dumps({"source": source, "updated": time.time(), "sessions": sessions}, sort_keys=True).encode()
    path = os.path.join(cache_dir(), f"index-{source}.json")
    tmp = _tmp(path)
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)
    if upload:
        _r2_put(INDEX_KEYS[source], data, "application/json")


_AVAIL = {"at": 0.0, "sessions": []}
AVAIL_TTL_S = 300


def available_sessions(force: bool = False) -> list:
    """Every archived session (both writers), ascending. Re-read at most every AVAIL_TTL_S."""
    now = time.time()
    if not force and _AVAIL["sessions"] and now - _AVAIL["at"] < AVAIL_TTL_S:
        return _AVAIL["sessions"]
    keys = set()
    at_map = {}
    for src in INDEX_KEYS:
        for k, meta in read_index(src).items():
            keys.add(int(k))
            try:
                at_map[int(k)] = max(at_map.get(int(k), 0.0), float((meta or {}).get("at") or 0.0))
            except (TypeError, ValueError):
                pass
    _AVAIL["at_map"] = at_map
    try:
        for name in os.listdir(cache_dir()):
            if name.endswith(".bin") and name[:-4].isdigit():
                keys.add(int(name[:-4]))
    except FileNotFoundError:
        pass
    _AVAIL["sessions"] = sorted(keys)
    _AVAIL["at"] = now
    return _AVAIL["sessions"]


# ── nightly ───────────────────────────────────────────────────────────────────

def archive_tonight(*, upload: bool = True) -> dict:
    """NIGHTLY: copy the freshly built `screener_rows` into the archive as the session they describe (the
    session most rows were measured on; a row measured on an older day is left out). Runs in its own
    process (`python -m api.services.screener.asof_archive --tonight`), never on a web thread."""
    import sqlite3
    from . import snapshot_db
    with sqlite3.connect(f"file:{snapshot_db.get_db_path()}?mode=ro", uri=True, timeout=60) as sc:
        sc.row_factory = sqlite3.Row
        rows, counts = {}, {}
        for r in sc.execute("SELECT * FROM screener_rows"):
            d = dict(r)
            t = str(d.get("ticker") or "").upper()
            asof = str(d.get("bars_asof") or "").replace("-", "")[:8]
            if not t or not asof.isdigit():
                continue
            counts[asof] = counts.get(asof, 0) + 1
            rows[t] = d
    if not counts:
        return {"archived": 0}
    session = int(max(counts.items(), key=lambda kv: kv[1])[0])
    keep = {t: r for t, r in rows.items() if str(r.get("bars_asof") or "").replace("-", "")[:8] == str(session)}
    out = publish(session, keep, "nightly", upload=upload)
    idx = read_index("nightly")
    idx[str(session)] = {"cols": out["cols"], "n": out["n"], "at": time.time()}
    write_index("nightly", idx, upload=upload)
    log.info("[history] archived session %s from tonight's build: %d tickers, %d columns, %d bytes",
             session, out["n"], out["cols"], out["bytes"])
    return {"archived": out["n"], "session": session, **out}


def main(argv=None) -> int:
    import argparse
    ap = argparse.ArgumentParser(description="Archive tonight's screener rows as their session.")
    ap.add_argument("--tonight", action="store_true", help="archive the current screener_rows")
    ap.add_argument("--no-upload", action="store_true")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO)
    if a.tonight:
        print(json.dumps(archive_tonight(upload=not a.no_upload)))
        return 0
    ap.print_help()
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
