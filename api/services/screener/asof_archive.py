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
#: `base_pivots` is a different text on nearly every row; a past day shows the leading structure's pivot.
SKIP_COLUMNS = frozenset({"ticker", "snapshot_date", "built_at", "base_pivots"})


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


def encode_session(session: int, rows: dict, source: str, version: int = 0) -> bytes:
    """{TICKER: {column: value}} → the session file's bytes. `version`: the rebuild's (`asof_columns.ROW_VERSION`)."""
    tickers = sorted(str(t).upper() for t in rows)
    by_t = {str(t).upper(): r for t, r in rows.items()}
    cols = sorted({k for r in rows.values() for k, v in r.items() if v is not None and k not in SKIP_COLUMNS})
    body = bytearray()
    index = {}
    for col in cols:
        kind, blob = _encode_col(col, [by_t[t].get(col) for t in tickers])
        index[col] = [kind, len(body), len(blob)]
        body += blob
    header = json.dumps({"session": int(session), "source": source, "built_at": time.time(), "v": int(version),
                         "tickers": tickers, "cols": index}).encode()
    return FORMAT + struct.pack(">I", len(header)) + header + bytes(body)


class Session:
    """One archived session, decoded lazily (a column is decompressed the first time it is asked for)."""

    copy_of = 0.0       # which published copy this is (`published_at` when it was read), 0.0 when a newer one could not be had
    asked_for = 0.0     # the published copy that read was after
    read_at = 0.0       # time.monotonic() of the read
    stocks = None       # what `asof_scan.stocks` found: its tickers, each company once

    def __init__(self, data: bytes):
        if not data or data[:5] != FORMAT:
            raise ValueError("not a screener history file")
        (hlen,) = struct.unpack(">I", data[5:9])
        head = json.loads(data[9:9 + hlen].decode())
        self._body = memoryview(data)[9 + hlen:]
        self.session = int(head["session"])
        self.source = head.get("source")
        self.built_at = head.get("built_at")
        self.version = int(head.get("v") or 0)          # 0: a night, or a rebuild from before 12-29
        self.tickers = head["tickers"]
        self.columns = set(head["cols"])
        self._index = head["cols"]
        self._cache = {}
        self._pos = None
        self.size = len(data)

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

class StoreUnavailable(RuntimeError):
    """R2 could not be read just now (an error, not a missing object). A WRITER must not act on what it
    would have read: an index rewritten from a failed read would lose every session it lists."""


#: R2 PUT attempts before a session counts as not uploaded (it is then left out of the index, so the next
#: backfill pass builds it again; owner 11-29: "store all this data safely").
PUT_ATTEMPTS = 4


def _r2_put(key: str, data: bytes, content_type: str) -> bool:
    try:
        from api.services import data_sync
        return bool(data_sync.put_bytes(key, data, content_type))
    except Exception:                                                  # noqa: BLE001
        log.warning("[history] R2 put failed for %s", key, exc_info=True)
        return False


def _r2_put_retrying(key: str, data: bytes, content_type: str) -> bool:
    for attempt in range(PUT_ATTEMPTS):
        if _r2_put(key, data, content_type):
            return True
        if attempt + 1 < PUT_ATTEMPTS:
            time.sleep(min(30.0, 2.0 * (2 ** attempt)))
    log.warning("[history] R2 put gave up after %d attempts for %s", PUT_ATTEMPTS, key)
    return False


def _r2_get(key: str):
    try:
        from api.services import data_sync
        return data_sync.get_bytes(key)
    except Exception:                                                  # noqa: BLE001
        log.warning("[history] R2 get failed for %s", key, exc_info=True)
        return None


def _r2_configured() -> bool:
    try:
        from api.services import data_sync
        return data_sync._client() is not None
    except Exception:                                                  # noqa: BLE001
        return False


def _r2_get_checked(key: str):
    """(bytes or None, ok). ok=False means R2 ERRED (not 'the object is missing'): a writer stops there.
    R2 not configured (local dev) is ok=True with nothing in it."""
    try:
        from api.services import data_sync
        cl = data_sync._client()
    except Exception:                                                  # noqa: BLE001
        return None, False
    if cl is None:
        return None, True
    for attempt in range(3):
        try:
            resp = cl.get_object(Bucket=data_sync._bucket(), Key=key)
            return resp["Body"].read(), True
        except Exception as e:                                         # noqa: BLE001
            code = str(getattr(e, "response", {}).get("Error", {}).get("Code", "")) if hasattr(e, "response") else ""
            if code in ("NoSuchKey", "404", "NotFound"):
                return None, True
            if attempt < 2:
                time.sleep(2.0 * (attempt + 1))
    log.warning("[history] R2 read of %s failed (not a miss)", key)
    return None, False


def _r2_list(prefix: str) -> list:
    """[(key, size)] under a prefix. Raises StoreUnavailable on an R2 error; [] when R2 is not configured."""
    try:
        from api.services import data_sync
        cl = data_sync._client()
        if cl is None:
            return []
        out, token = [], None
        while True:
            kw = {"Bucket": data_sync._bucket(), "Prefix": prefix}
            if token:
                kw["ContinuationToken"] = token
            resp = cl.list_objects_v2(**kw)
            out += [(o["Key"], int(o.get("Size") or 0)) for o in resp.get("Contents") or []]
            if not resp.get("IsTruncated"):
                return out
            token = resp.get("NextContinuationToken")
    except StoreUnavailable:
        raise
    except Exception as e:                                             # noqa: BLE001
        raise StoreUnavailable(f"R2 list of {prefix} failed: {type(e).__name__}") from e


def _r2_get_head(key: str):
    """A session file's JSON header (session, source, tickers, cols…) read with ranged GETs, or None."""
    try:
        from api.services import data_sync
        cl = data_sync._client()
        if cl is None:
            return None
        b = data_sync._bucket()
        first = cl.get_object(Bucket=b, Key=key, Range="bytes=0-131071")["Body"].read()
        if first[:5] != FORMAT:
            return None
        (hlen,) = struct.unpack(">I", first[5:9])
        if 9 + hlen > len(first):
            first = cl.get_object(Bucket=b, Key=key, Range=f"bytes=0-{9 + hlen - 1}")["Body"].read()
        return json.loads(first[9:9 + hlen].decode())
    except Exception as e:                                             # noqa: BLE001
        code = str((getattr(e, "response", None) or {}).get("Error", {}).get("Code", ""))
        if code not in ("NoSuchKey", "404", "NotFound"):               # a missing file is the usual answer
            log.warning("[history] header read failed for %s", key, exc_info=True)
        return None


# ── the local disk cache: bounded ─────────────────────────────────────────────
#: A reader (web) keeps the sessions members open on its disk; without a cap 20 years of history would
#: settle there. Oldest-used files go first. SCREENER_HISTORY_LOCAL_MAX_MB, default 2048.
_SAVES_SINCE_PRUNE = [0]
PRUNE_EVERY = 25


def local_cap_bytes() -> int:
    try:
        return max(64, int(os.environ.get("SCREENER_HISTORY_LOCAL_MAX_MB", "2048"))) * 1024 * 1024
    except ValueError:
        return 2048 * 1024 * 1024


def prune_cache(max_bytes: int | None = None) -> dict:
    """Delete the least recently used local session copies until the cache fits. R2 keeps every session."""
    if max_bytes is None and not _r2_configured():
        # no R2 (a local / PC run): the local file is the ONLY copy, so it is never pruned
        return {"skipped": "no R2"}
    cap = local_cap_bytes() if max_bytes is None else int(max_bytes)
    d = cache_dir()
    files = []
    for name in os.listdir(d):
        if name.endswith(".bin") and name[:-4].isdigit():
            p = os.path.join(d, name)
            try:
                st = os.stat(p)
            except FileNotFoundError:
                continue
            files.append((max(st.st_atime, st.st_mtime), st.st_size, p))
    total = sum(f[1] for f in files)
    removed = 0
    for _, size, p in sorted(files):
        if total <= cap:
            break
        try:
            os.remove(p)
            total -= size
            removed += 1
        except FileNotFoundError:
            pass
    return {"files": len(files) - removed, "bytes": total, "removed": removed}


def _note_local_save() -> None:
    _SAVES_SINCE_PRUNE[0] += 1
    if _SAVES_SINCE_PRUNE[0] >= PRUNE_EVERY:
        _SAVES_SINCE_PRUNE[0] = 0
        try:
            prune_cache()
        except Exception:                                              # noqa: BLE001
            log.warning("[history] cache prune failed", exc_info=True)


_LOADED: dict = {}          # session → Session (a small LRU: the sessions a scan and its forward returns read)
_LOADED_MAX = 48
#: ... and no more than this much of them: a day holds up to 5 MB since every past day has every name (12-29), 1.4 MB before.
_LOADED_MAX_BYTES = 96 * 1024 * 1024
_LOAD_LOCK = threading.Lock()
#: A newer copy that could not be read is asked for again this much later.
_NEWER_RETRY_S = 60.0


def load(session: int):
    """The archived session (local copy first, then R2, saved locally), or None when it is not archived.

    ⛔ A COPY HELD IN MEMORY GIVES WAY TO A NEWER ONE (2026-12-23). The nightly publishes a session at ~03:00 ET and again
    after the ratings pass; one opened in between stayed in memory with the day before's ratings."""
    s = int(session)
    published = published_at(s)
    with _LOAD_LOCK:
        hit = _LOADED.get(s)
        if hit is not None and (hit.copy_of >= published or
                                (hit.asked_for >= published and time.monotonic() - hit.read_at < _NEWER_RETRY_S)):
            _LOADED.pop(s)
            _LOADED[s] = hit
            return hit
    path = os.path.join(cache_dir(), f"{s}.bin")
    data, newest = None, True
    try:
        # a copy published after the local one was saved (a --force backfill) is fetched again
        if published and os.path.getmtime(path) < published:
            raise FileNotFoundError(path)
        with open(path, "rb") as f:
            data = f.read()
    except FileNotFoundError:
        data = _r2_get(session_key(s))
        if not data and os.path.exists(path):
            # R2 had nothing newer (or could not be read): the local copy still stands
            newest = not published
            with open(path, "rb") as f:
                data = f.read()
        elif data:
            tmp = _tmp(path)
            with open(tmp, "wb") as f:
                f.write(data)
            os.replace(tmp, path)
            _note_local_save()
    if not data:
        return None
    try:
        sess = Session(data)
    except Exception:                                                  # noqa: BLE001
        log.warning("[history] unreadable session file %s", s, exc_info=True)
        return None
    sess.copy_of, sess.asked_for, sess.read_at = published if newest else 0.0, published, time.monotonic()
    with _LOAD_LOCK:
        _LOADED[s] = sess
        while len(_LOADED) > 1 and (len(_LOADED) > _LOADED_MAX or sum(x.size for x in _LOADED.values()) > _LOADED_MAX_BYTES):
            _LOADED.pop(next(iter(_LOADED)))
    return sess


def published_at(session: int) -> float:
    """When the archive's current copy of a session was published (unix seconds; 0.0 when no index says). As fresh as
    the last `available_sessions()`."""
    return float(_AVAIL.get("at_map", {}).get(int(session)) or 0.0)


def view() -> dict:
    """What this process knows of the archive, for another to go by (`follow`)."""
    return {"sessions": available_sessions(), "at_map": _AVAIL.get("at_map", {}), "at": _AVAIL["at"], "kept": sorted(kept_sessions())}


def follow(seen: dict) -> None:
    """Go by another process's `view` of the archive instead of reading the indexes here."""
    _AVAIL.update(sessions=[int(s) for s in seen["sessions"]], at_map={int(k): float(v) for k, v in seen["at_map"].items()},
                  at=float("inf"), kept={int(s) for s in seen.get("kept") or ()})


def kept_sessions() -> set:
    """The sessions whose current copy is a night's own rows; every other one was rebuilt from history. As fresh as
    `available_sessions()`."""
    available_sessions()
    return _AVAIL.get("kept") or set()


def night_for(session: int, kept=None) -> "int | None":
    """The night that answers for a LOST one, for what no price gives: the next night kept, or the last. None for a night kept,
    and for a day before the first of them.

    A night is lost when its build was not whole, or a rebuild wrote over it: December 7, 9 and 21, 2026. Such a day stands
    among nights of another source. Kimberly-Clark was worth $67 billion on the 4th, $36 billion on the 7th (the count of its
    last filing, before it took over Kenvue), and $67 billion on the 8th; its EPS rating read 92, 24, 92."""
    kept = kept_sessions() if kept is None else kept
    if not kept or session in kept or session < min(kept):
        return None
    return min((s for s in kept if s > session), default=max(kept))


def forget(session: int) -> None:
    """Drop a session from memory and the local disk copy (a newer copy was published)."""
    with _LOAD_LOCK:
        _LOADED.pop(int(session), None)
    try:
        os.remove(os.path.join(cache_dir(), f"{int(session)}.bin"))
    except FileNotFoundError:
        pass


def publish(session: int, rows: dict, source: str, *, upload: bool = True, keep_local: bool = True, version: int = 0) -> dict:
    """Write one session (locally, and to R2 unless `upload=False`). Returns {cols, n, bytes, uploaded}.

    `uploaded` is the truth a caller indexes on: with `upload=True` a session whose upload failed (after
    PUT_ATTEMPTS) must NOT be indexed (the next pass rebuilds it). `keep_local=False` (the worker's backfill)
    drops the local copy once R2 holds it, so 20 years of history never settle on the worker's disk."""
    data = encode_session(session, rows, source, version)
    path = os.path.join(cache_dir(), f"{int(session)}.bin")
    with _LOAD_LOCK:
        _LOADED.pop(int(session), None)
    ok = _r2_put_retrying(session_key(session), data, "application/octet-stream") if upload else False
    if keep_local or not ok:
        tmp = _tmp(path)
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
        _note_local_save()
    else:
        try:
            os.remove(path)
        except FileNotFoundError:
            pass
    return {"cols": len(Session(data).columns), "n": len(rows), "bytes": len(data), "uploaded": ok}


# ── the indexes (which sessions are archived) ────────────────────────────────

def _parse_index(raw) -> dict | None:
    if raw is None:
        return None
    try:
        return json.loads(raw.decode()).get("sessions") or {}
    except Exception:                                                  # noqa: BLE001
        return None


def _local_index(source: str) -> dict:
    try:
        with open(os.path.join(cache_dir(), f"index-{source}.json"), "rb") as f:
            return _parse_index(f.read()) or {}
    except FileNotFoundError:
        return {}


def read_index(source: str, *, local_only: bool = False, strict: bool = False) -> dict:
    """{YYYYMMDD(str): {cols, n, at}} for one writer.

    READERS (the web's available_sessions) take the R2 copy, else the local one. WRITERS pass `strict=True`:
    an R2 error raises StoreUnavailable instead of quietly answering the local (maybe stale or empty) copy,
    and the answer is the R2 copy MERGED with the local one, so neither can shrink the other."""
    if local_only:
        return _local_index(source)
    if strict:
        raw, ok = _r2_get_checked(INDEX_KEYS[source])
        if not ok:
            raise StoreUnavailable(f"R2 index {source} unreadable")
        remote = _parse_index(raw)
        if raw is not None and remote is None:
            raise StoreUnavailable(f"R2 index {source} is not valid JSON")
        return {**_local_index(source), **(remote or {})}
    remote = _parse_index(_r2_get(INDEX_KEYS[source]))
    return remote if remote is not None else _local_index(source)


def stored_sessions() -> set:
    """Every session FILE R2 holds (its listing: the truth of what is stored). Raises StoreUnavailable."""
    out = set()
    for key, size in _r2_list(f"{PREFIX}/sessions/"):
        name = key.rsplit("/", 1)[-1]
        if name.endswith(".bin") and name[:-4].isdigit() and size > 9:
            out.add(int(name[:-4]))
    return out


def write_index(source: str, sessions: dict, *, upload: bool = True, remove=()) -> dict:
    """Write one writer's index, MERGED over what R2 already holds (never fewer sessions than R2 lists).
    Raises StoreUnavailable when R2 cannot be read first: the local copy is still written, so nothing is
    lost, and the caller's next write uploads the union."""
    unreadable = None
    try:
        current = read_index(source, strict=True) if upload else _local_index(source)
    except StoreUnavailable as e:                          # never overwrite what we could not read
        current, unreadable = _local_index(source), e
    merged = {**current, **sessions}
    for k in remove:                                       # repair only: entries whose file R2 does not hold
        merged.pop(str(k), None)
    data = json.dumps({"source": source, "updated": time.time(), "sessions": merged}, sort_keys=True).encode()
    path = os.path.join(cache_dir(), f"index-{source}.json")
    tmp = _tmp(path)
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)
    if unreadable is not None:
        raise unreadable
    if upload and not _r2_put_retrying(INDEX_KEYS[source], data, "application/json"):
        raise StoreUnavailable(f"R2 index {source} upload failed")
    return merged


_AVAIL = {"at": 0.0, "sessions": []}
AVAIL_TTL_S = 300


def available_sessions(force: bool = False) -> list:
    """Every archived session (both writers), ascending. Re-read at most every AVAIL_TTL_S."""
    now = time.time()
    if not force and _AVAIL["sessions"] and now - _AVAIL["at"] < AVAIL_TTL_S:
        return _AVAIL["sessions"]
    keys = set()
    at_map = {}
    writer = {}
    for src in INDEX_KEYS:
        for k, meta in read_index(src).items():
            keys.add(int(k))
            try:
                at = float((meta or {}).get("at") or 0.0)
            except (TypeError, ValueError):
                continue
            if at >= at_map.get(int(k), 0.0):
                # the rebuild also lists a night's file it found and left alone, and says so: our first one, of 2026-12-04
                at_map[int(k)], writer[int(k)] = at, (meta or {}).get("src") or src
    _AVAIL["at_map"] = at_map
    _AVAIL["kept"] = {k for k, src in writer.items() if src == "nightly"}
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

def archive_tonight(*, upload: bool = True, again: bool = False) -> dict:
    """NIGHTLY: copy the freshly built `screener_rows` into the archive as the session they describe (the
    session most rows were measured on; a row measured on an older day is left out). Runs in its own
    process (`python -m api.services.screener.asof_archive --tonight`), never on a web thread.

    ``again`` (the RS post-pass, `--again`): the nightly archives at ~03:00 ET on the PREVIOUS session's
    ratings (the rating job stores the new session ~04:15 ET, then the post-pass moves every row's rating
    columns onto it), so the archived file said rs_rating_session = the day before. Archiving again
    replaces that file with the post-pass rows. ⛔ IT NEVER CREATES A SESSION THE NIGHTLY DID NOT ARCHIVE
    (the nightly archives only a complete build on current prices; that gate is not repeated here): a
    session missing from the nightly index, or an index that cannot be read, archives nothing."""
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
    if again:
        try:
            archived = str(session) in read_index("nightly", strict=True)
        except StoreUnavailable as e:
            return {"archived": 0, "session": session, "reason": f"nightly index unreadable ({e})"}
        if not archived:
            return {"archived": 0, "session": session, "reason": "not archived by the nightly; nothing to redo"}
    keep = {t: r for t, r in rows.items() if str(r.get("bars_asof") or "").replace("-", "")[:8] == str(session)}
    out = publish(session, keep, "nightly", upload=upload)
    if upload and not out["uploaded"]:
        # not indexed: the worker's history supervisor builds this session from history instead (it fills
        # every session missing from both indexes, a couple of sessions behind the newest)
        log.warning("[history] session %s NOT uploaded; left for the worker's gap fill", session)
        return {"archived": 0, "session": session, **out}
    try:
        write_index("nightly", {str(session): {"cols": out["cols"], "n": out["n"], "at": time.time()}}, upload=upload)
    except StoreUnavailable as e:
        # the file is in R2; the worker's daily repair (repair_index) lists R2 and indexes it
        log.warning("[history] session %s uploaded but its index write failed (%s); repair will index it", session, e)
        return {"archived": out["n"], "session": session, "indexed": False, **out}
    log.info("[history] archived session %s from tonight's build: %d tickers, %d columns, %d bytes",
             session, out["n"], out["cols"], out["bytes"])
    return {"archived": out["n"], "session": session, **out}


# ── repair + coverage (the worker's history supervisor runs these daily) ─────

def repair_index() -> dict:
    """Index every session FILE in R2 that neither index lists (a lost or failed index write). R2's listing
    is the truth of what is stored; the entry goes to the BACKFILL index (the worker is its only writer),
    whatever the file's source. Raises StoreUnavailable when R2 cannot be listed or read."""
    listed = {s: session_key(s) for s in stored_sessions()}
    # R2's OWN index copies (never merged with this pod's local copy: a deferred index write lives only
    # locally, and the web reads only R2, so such a session must count as unindexed here)
    remote = {}
    for src in INDEX_KEYS:
        raw, ok = _r2_get_checked(INDEX_KEYS[src])
        if not ok:
            raise StoreUnavailable(f"R2 index {src} unreadable")
        parsed = _parse_index(raw)
        if raw is not None and parsed is None:
            raise StoreUnavailable(f"R2 index {src} is not valid JSON")
        remote[src] = {int(k) for k in (parsed or {})}
    known = remote["backfill"] | remote["nightly"]
    missing = sorted(set(listed) - known)
    add = {}
    for s in missing:
        head = _r2_get_head(listed[s])
        if not head or int(head.get("session") or 0) != s:
            log.warning("[history] repair: %s is not a readable session file; left alone", listed[s])
            continue
        add[str(s)] = {"cols": len(head.get("cols") or {}), "n": len(head.get("tickers") or []),
                       "at": float(head.get("built_at") or time.time()), "repaired": True}
    # backfill-index entries with no file in R2 (indexed by older code after a failed upload, or merged
    # from a --no-upload run): dropped, so the backfill builds them again. A NIGHTLY entry with no file is
    # not ours to edit (the web writes that index); the backfill treats it as not stored (asof_backfill).
    orphans = sorted(remote["backfill"] - set(listed))
    if add or orphans:
        write_index("backfill", add, upload=True, remove=orphans)
        log.info("[history] repair: indexed %d unlisted session files, dropped %d entries with no file",
                 len(add), len(orphans))
    return {"files": len(listed), "indexed_before": len(known), "repaired": len(add),
            "unreadable": len(missing) - len(add), "dropped": len(orphans),
            "nightly_without_file": len(remote["nightly"] - set(listed))}


def coverage(calendar: list) -> dict:
    """What is archived against the trading calendar (ascending YYYYMMDD ints): count, range and gaps."""
    have = set()
    for src in INDEX_KEYS:
        have.update(int(k) for k in read_index(src, strict=True))
    cal = [int(s) for s in calendar]
    gaps = [s for s in cal if s not in have]
    return {"sessions": len(have & set(cal)), "calendar": len(cal), "earliest": min(have) if have else None,
            "latest": max(have) if have else None, "missing": len(gaps), "missing_newest": gaps[-10:]}


def main(argv=None) -> int:
    import argparse
    ap = argparse.ArgumentParser(description="Archive tonight's screener rows as their session.")
    ap.add_argument("--tonight", action="store_true", help="archive the current screener_rows")
    ap.add_argument("--no-upload", action="store_true")
    ap.add_argument("--again", action="store_true",
                    help="replace a session the nightly already archived (the RS post-pass); never a new one")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO)
    if a.tonight:
        print(json.dumps(archive_tonight(upload=not a.no_upload, again=a.again)))
        return 0
    ap.print_help()
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
