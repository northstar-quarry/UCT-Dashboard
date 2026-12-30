"""From pack trees (build.py --packs) to what the edge serves.

    # check the packs and write the per-symbol indexes beside them (no network)
    python tools/history_lake/publish.py --from D:/uct-history/packs-a --from D:/uct-history/packs-b \
        --out D:/uct-history/publish --splits D:/uct-history/ref/splits.json --as-of 2026-11-13

    # the same, then upload packs/ and v1/index/ to an S3-compatible bucket (R2)
    ... --upload --bucket uct-history --prefix ""            (credentials: DATA_SYNC_* environment)

    # a per-piece tree (v1/<series>/<symbol>/<period>.ubh), for tests and spot checks
    ... --explode D:/uct-history/exploded

What the edge reads (edge/bars-edge-router/history.js):

    packs/<series>/<period>.pack        every symbol's piece of that period (pack.py); a piece is one
                                        ranged read: offset `off`, length `bytes`, from the index
    v1/index/<encoded symbol>.json      {"v":1,"symbol":..,"series":{s:{period:{bars,bytes,crc,first,
                                         last,off}}},"splits":[[date,ratio],..],"splits_as_of":date}

Index entries are the piece-file format's (FORMAT.md section 6) plus `off`. Several --from trees must
not hold the same pack unless the two files are identical (build ranges split on a year boundary).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import struct
import sys
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional, Tuple

try:
    from . import bucketing, factors, identity, lake_state, pack, piece
    from .build import BuildError, _json_bytes, _write_atomic
except ImportError:  # script mode
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import bucketing  # type: ignore[no-redef]
    import factors  # type: ignore[no-redef]
    import identity  # type: ignore[no-redef]
    import lake_state  # type: ignore[no-redef]
    import pack  # type: ignore[no-redef]
    import piece  # type: ignore[no-redef]
    from build import BuildError, _json_bytes, _write_atomic  # type: ignore[no-redef]

VDIR = f"v{piece.FORMAT_VERSION}"
#: Fewer packs to check than this are checked in the publishing process itself (no process pool).
POOL_MIN_CHECKED = 24


def collect_packs(roots: Iterable[Path]) -> Dict[tuple, Path]:
    """(series, period) -> pack path across the trees; a pack in two trees must be the same file."""
    found: Dict[tuple, Path] = {}
    for root in roots:
        root = Path(root)
        if (root / "build.lock").exists():
            raise BuildError(f"{root} is held by a build (build.lock)")
        for series, period, path in pack.iter_packs(root):
            key = (series, period)
            if key in found:
                a, b = found[key], path
                if a.stat().st_size != b.stat().st_size or a.read_bytes() != b.read_bytes():
                    raise BuildError(f"pack {series}/{period} is in two trees with different contents ({a}, {b})")
                continue
            found[key] = path
    if not found:
        raise BuildError("no packs found")
    return dict(sorted(found.items()))


def _read_pack(job) -> tuple:
    """One pack's index entries, oldest-first as its trailer lists them: (series, period, [(sym, entry)]).
    With `check`, every piece's header is read and must agree with the trailer, and every bar must lie inside
    the session bars-api serves (bucketing.SESSION_RULE: a piece holding one is refused, never published).
    Runs in a pool worker too, so it raises only BuildError."""
    (series, period), path, check = job
    entries = []
    with pack.PackReader(path) as r:
        tr = r.trailer
        if tr.get("series") != series or tr.get("period") != period:
            raise BuildError(f"{path} holds {tr.get('series')}/{tr.get('period')}, not {series}/{period}")
        for sym, (off, length, bars, first, last, crc) in tr["pieces"].items():
            if check:
                blob = r.get(sym)
                try:
                    h = piece.read_header(blob)
                except piece.PieceError as exc:
                    raise BuildError(f"{path}: {sym}: {exc}") from exc
                if (h["symbol"], h["series"], h["period"], h["bars"], h["first"], h["last"], h["crc"]) !=                         (sym, series, period, bars, first, last, crc):
                    raise BuildError(f"{path}: {sym}: the trailer and the piece header disagree")
                # ⛔ (2026-12-17) A BAR OUTSIDE THE SESSION IS NEVER PUBLISHED: a date window read from the lake must
                # hold exactly the bars the origin serves, or the chart's ingest drops them and the window repaints.
                try:
                    t = piece.decode_piece(blob)["t"]
                except piece.PieceError as exc:
                    raise BuildError(f"{path}: {sym}: {exc}") from exc
                out = ~bucketing.inside_session(t)
                if out.any():
                    raise BuildError(f"{path}: {sym}: {int(out.sum())} bars outside the extended session (first at "
                                     f"{int(t[out][0])}); fold their days in again (build.py) before publishing")
            entries.append((sym, {"bars": bars, "bytes": length, "crc": crc, "first": first, "last": last, "off": off}))
    return series, period, entries


# ── a pack in the bucket, read by its trailer only (cloud_daily.py, and daily.py through --bucket-trailers) ──

_TAIL = struct.Struct("<Q")


def parse_trailer(tail: bytes, size: int) -> Tuple[int, int]:
    """(trailer offset, trailer length) from the last 16 bytes of a pack of `size` bytes."""
    if len(tail) != _TAIL.size + len(pack.MAGIC) or tail[_TAIL.size:] != pack.MAGIC:
        raise BuildError("not a pack (no end marker)")
    (n,) = _TAIL.unpack(tail[:_TAIL.size])
    start = size - len(pack.MAGIC) - _TAIL.size - n
    if n <= 0 or start < 0:
        raise BuildError(f"trailer length {n} does not fit a {size}-byte pack")
    return start, n


def trailer_entries(doc: dict, series: str, period: str) -> list:
    """A pack trailer's index entries, exactly as _read_pack makes them (unchecked)."""
    if not isinstance(doc, dict) or doc.get("v") != pack.PACK_VERSION or not isinstance(doc.get("pieces"), dict):
        raise BuildError(f"{series}/{period}: not a version {pack.PACK_VERSION} pack trailer")
    if doc.get("series") != series or doc.get("period") != period:
        raise BuildError(f"pack {series}/{period} holds {doc.get('series')}/{doc.get('period')}")
    out = []
    for sym, e in doc["pieces"].items():
        if not (isinstance(e, list) and len(e) == 6 and all(isinstance(x, int) and x >= 0 for x in e)):
            raise BuildError(f"{series}/{period}: bad entry for {sym!r}")
        off, length, bars, first, last, crc = e
        out.append((sym, {"bars": bars, "bytes": length, "crc": crc, "first": first, "last": last, "off": off}))
    return out


def remote_trailer(client, bucket: str, key: str, size: int, series: str, period: str) -> list:
    """A bucket pack's index entries from two ranged reads (its tail, then its trailer), never its pieces."""
    tail = client.get_object(Bucket=bucket, Key=key, Range=f"bytes={size - 16}-{size - 1}")["Body"].read()
    start, n = parse_trailer(tail, size)
    raw = client.get_object(Bucket=bucket, Key=key, Range=f"bytes={start}-{start + n - 1}")["Body"].read()
    if len(raw) != n:
        raise BuildError(f"{key}: trailer read short ({len(raw)} of {n})")
    return trailer_entries(json.loads(raw.decode("ascii")), series, period)


def pack_key_of(key: str, prefix: str) -> Optional[Tuple[str, str]]:
    """(series, period) of a bucket key `<prefix>packs/<series>/<period>.pack`, or None."""
    if not key.startswith(prefix + "packs/") or not key.endswith(".pack"):
        return None
    rest = key[len(prefix) + len("packs/"):-len(".pack")].split("/")
    if len(rest) != 2 or rest[0] not in piece.SERIES_IDS:
        return None
    return rest[0], rest[1]


def bucket_packs(client, bucket: str, prefix: str) -> Dict[tuple, Tuple[str, int]]:
    """(series, period) -> (key, size) of every pack the bucket holds."""
    out, token = {}, None
    while True:
        kw = {"Bucket": bucket, "Prefix": f"{prefix}packs/"}
        if token:
            kw["ContinuationToken"] = token
        r = client.list_objects_v2(**kw)
        for o in r.get("Contents", []):
            sp = pack_key_of(o["Key"], prefix)
            if sp:
                out[sp] = (o["Key"], int(o["Size"]))
        token = r.get("NextContinuationToken")
        if not token:
            return out


def bucket_only_trailers(client, bucket: str, prefix: str, packs: Dict[tuple, Path], *, log=print) -> List[tuple]:
    """⛔ A PACK THIS MACHINE DOES NOT HOLD STAYS IN EVERY INDEX (2026-12-17). A publish replaces every symbol's
    index (refuse_lost_history), so a machine holding only some of the years could not publish at all: the PC that
    took the job over on 2026-12-06 holds the 40 packs of 2025 on, the bucket 470 (1m from 2003). The cloud runner
    never held any pack: it reads each one it did not rebuild by its TRAILER (two ranged reads), and its indexes are
    byte-identical to a full publish's (`cloud_daily.py --compare`). This is that, for every pack the bucket holds
    that no --from tree holds: (series, period, entries) for build_indexes(extra=...). They are never uploaded
    (upload() sends only the --from packs), so their bytes in the bucket stay the ones the edge already reads."""
    held = bucket_packs(client, bucket, prefix)
    absent = sorted(sp for sp in held if sp not in packs)
    out = []
    for n, (series, period) in enumerate(absent, 1):
        key, size = held[(series, period)]
        out.append((series, period, remote_trailer(client, bucket, key, size, series, period)))
        if n % 50 == 0:
            log(f"  {n}/{len(absent)} bucket trailers read")
    log(f"{len(out)} packs only in the bucket: indexed from their trailers, never uploaded")
    return out


def build_indexes(packs: Dict[tuple, Path], *, check: bool = True, log=print, jobs: int = 1,
                  check_since: Optional[float] = None, extra: Iterable[tuple] = ()) -> Dict[str, dict]:
    """symbol -> index document. With `check`, every piece's header is read and must agree with the
    pack's trailer (symbol, series, period, bars, first, last, crc, length). `jobs` > 1 reads the
    packs in a process pool; results are merged in the same order as one process, so the documents
    are identical. `extra`: (series, period, entries) of packs read elsewhere (bucket_only_trailers),
    merged with these in (series, period) order; one that is also in `packs` is refused.

    `check_since` (epoch seconds, 2026-11-17): only packs written at or after it are checked. A pack is
    immutable once written and was checked by the publish that followed its build; re-reading all 469
    packs' piece headers took ~35 minutes of random reads on the lake's disk at every daily run."""
    out: Dict[str, dict] = {}
    work = [(key, path, check and (check_since is None or path.stat().st_mtime >= check_since))
            for key, path in packs.items()]
    # ⛔ A pool only when there is real checking to share out (2026-11-17). An identity publish crashed
    # (segfault, exit 139) right where the upload began after a 469-pack pool check; the same upload
    # alone, and the same check alone, both ran clean. A daily run checks only the few packs it rebuilt:
    # it reads them in this process and never puts the pool and the uploader in one process.
    checked = sum(1 for _key, _path, c in work if c)
    pool = ProcessPoolExecutor(max_workers=jobs) if jobs > 1 and checked > POOL_MIN_CHECKED else None
    extra = list(extra)
    both = sorted({(s, p) for s, p, _e in extra} & set(packs))
    if both:
        raise BuildError(f"{len(both)} packs are both here and read elsewhere ({both[:3]})")
    read: List[tuple] = []
    try:
        results = pool.map(_read_pack, work, chunksize=1) if pool else map(_read_pack, work)
        for n, res in enumerate(results, 1):
            read.append(res)
            if n % 50 == 0:
                log(f"  {n}/{len(packs)} packs read")
    finally:
        if pool:
            pool.shutdown(wait=True, cancel_futures=True)
    for series, period, entries in sorted(read + extra, key=lambda x: (x[0], x[1])):
        for sym, entry in entries:
            doc = out.setdefault(sym, {"v": piece.FORMAT_VERSION, "symbol": sym, "series": {}})
            doc["series"].setdefault(series, {})[period] = entry
    return dict(sorted(out.items()))


def stamp_indexes(indexes: Dict[str, dict], rows, as_of: str) -> int:
    """Put each symbol's split table (factors.py) in its index. Returns how many have splits."""
    try:
        tables = factors.build_factor_tables(rows, as_of)
    except ValueError as exc:
        raise BuildError(str(exc)) from exc
    tables = factors.with_class_share_spellings(tables, indexes.keys())
    n = 0
    for sym, doc in indexes.items():
        doc["splits"] = tables.get(sym, [])
        doc["splits_as_of"] = as_of
        n += bool(doc["splits"])
    return n


def write_indexes(indexes: Dict[str, dict], out: Path) -> int:
    d = Path(out) / VDIR / "index"
    d.mkdir(parents=True, exist_ok=True)
    for sym, doc in indexes.items():
        _write_atomic(Path(out) / piece.index_relpath(sym), _json_bytes(doc))
    return len(indexes)


def explode(packs: Dict[tuple, Path], indexes: Dict[str, dict], out: Path) -> int:
    """The per-piece tree the piece-file builder writes (pieces + indexes WITHOUT `off`): for tests
    and spot checks. Returns the number of pieces."""
    out = Path(out)
    n = 0
    for (series, period), path in packs.items():
        with pack.PackReader(path) as r:
            for sym in r.symbols():
                p = out / piece.piece_relpath(series, sym, period)
                p.parent.mkdir(parents=True, exist_ok=True)
                _write_atomic(p, r.get(sym))
                n += 1
    plain = {}
    for sym, doc in indexes.items():
        d = {"v": doc["v"], "symbol": sym, "series": {
            s: {per: {k: v for k, v in e.items() if k != "off"} for per, e in ps.items()} for s, ps in doc["series"].items()}}
        for k in ("splits", "splits_as_of", "identity"):
            if k in doc:
                d[k] = doc[k]
        plain[sym] = d
    write_indexes(plain, out)
    return n


#: Tries per index put (the first included) and the backoff base between them (0.5, 1, 2, 4 s).
INDEX_RETRIES = 5
INDEX_RETRY_BASE_S = 0.5
#: Index puts at once, and the connections their client keeps (index_client_from_env). 16 at once sent 36,902 indexes
#: in 12 min 15 s (cloud run 52772369953, 2026-12-30). R2 limits the writes to one KEY (one a second), not to a bucket.
INDEX_JOBS = 64
#: The log says when this many of the most traded tickers had their new index.
INDEX_FIRST = 1000


def send_order(indexes: Dict[str, dict]) -> List[str]:
    """The symbols in the order their indexes are sent: WITNESSES, then the most traded first. Read from the index
    itself (no other input, so both writers send in one order): the newest month with a 1m piece, then the bars of that
    month (a liquid name trades in nearly every minute of the extended day), ties by name. A ticker whose newest month
    is an old one names no pack a daily run replaces: it comes last."""
    def rank(sym: str) -> tuple:
        one = (indexes[sym].get("series") or {}).get("1") or {}
        newest = max(one, default="")[:7]                           # "2026-12"; a stitched piece is "2026-12~FB"
        bars = sum(int(e.get("bars") or 0) for p, e in one.items() if p[:7] == newest)
        return sym not in WITNESSES, -int(newest.replace("-", "") or 0), -bars, sym
    return sorted(indexes, key=rank)


def same_bytes(etag: Optional[str], data: bytes) -> bool:
    """Does the bucket's ETag say it holds exactly these bytes? A plain put's ETag is the MD5 of its body. Any other
    form (a multipart upload's `...-2`, none at all) never equals one, so that object is sent."""
    return etag is not None and etag.strip('"') == hashlib.md5(data, usedforsecurity=False).hexdigest()


def upload(packs: Dict[tuple, Path], indexes: Dict[str, dict], put_file: Callable, put_bytes: Callable, *,
           prefix: str = "", jobs: int = 16, log=print, exists: Optional[Callable] = None,
           every: int = 10, sleep: Callable[[float], None] = time.sleep,
           force: Optional[set] = None, before_packs: Optional[Callable[[], None]] = None,
           before_indexes: Optional[Callable[[], None]] = None, index_etags: Optional[Callable[[], Dict[str, str]]] = None,
           index_jobs: int = INDEX_JOBS, clock: Callable[[], float] = time.monotonic) -> dict:
    """Packs first, indexes last (an index never names a pack the bucket does not have yet).
    `put_file(key, path, content_type)` / `put_bytes(key, data, content_type)` do the network.

    ⛔ THE GAP (2026-12-30). From the moment a pack is replaced until a ticker's new index is up, its live index names
    places in the old pack and the edge answers 409 for those pieces. It lasted 12 minutes, up to eight times a day. So
    everything slow comes BEFORE the first pack: the index bytes are made and compared with the bucket's
    (`index_etags()` = {key: ETag}; one that is there already is not sent, a listing that fails sends them all). Then
    `before_packs()` (it may raise: nothing was sent yet), the packs, and the indexes by `index_jobs` at once, the most
    traded tickers first (`send_order`). The gap is measured and logged: counts and seconds only, the cloud's log is
    public.

    RESUMABLE (2026-11-17): `exists(key, size)` answers whether the bucket already holds that key
    at that byte size; such a pack is not sent again, so a re-run after an interrupted upload (the
    whole lake is ~65 GB) carries on where it stopped. A pack is immutable for its key (its content
    names its period), so a same-size object IS the pack. Progress is logged every `every` packs."""
    stats = {"packs": 0, "pack_bytes": 0, "skipped": 0, "indexes": 0, "same": 0}
    items = list(packs.items())
    total = len(items)

    bodies = [(sym, f"{prefix}{piece.index_relpath(sym)}", _json_bytes(indexes[sym])) for sym in send_order(indexes)]
    there: Dict[str, str] = {}
    if index_etags is not None:
        try:
            there = index_etags()
        except Exception as exc:              # noqa: BLE001 — never skip on doubt
            log(f"the bucket's indexes were not listed ({type(exc).__name__}): every index is sent")
    todo = [b for b in bodies if not same_bytes(there.get(b[1]), b[2])]
    stats["same"] = len(bodies) - len(todo)
    if before_packs is not None:
        before_packs()

    # DAILY REFRESH (2026-11-17): a CURRENT period's pack (this month of 1m, this quarter of 5m, this
    # year of the rest) is rebuilt in place every day, so "same key, same size, same pack" no longer
    # holds for it. Keys in `force` (the packs rebuilt by this run) are always sent.
    forced = set(force or ())

    def _one(key: str, path: Path):
        size = path.stat().st_size
        if key not in forced and exists is not None and exists(key, size):
            return size, None
        put_file(key, path, "application/octet-stream")
        return size, clock()

    replaced: Dict[tuple, float] = {}         # (series, period) -> when its new pack was up
    with ThreadPoolExecutor(max_workers=max(1, min(jobs, 8))) as ex:
        futs = [ex.submit(_one, f"{prefix}{pack.pack_relpath(s, p)}", path) for (s, p), path in items]
        for n, f in enumerate(futs, 1):
            size, up_at = f.result()
            if up_at is None:
                stats["skipped"] += 1
            else:
                replaced[items[n - 1][0]] = up_at
                stats["packs"] += 1
                stats["pack_bytes"] += size
            if n % max(1, every) == 0 or n == total:
                log(f"packs {n}/{total}: {stats['packs']} sent ({stats['pack_bytes'] / 1e9:.1f} GB), "
                    f"{stats['skipped']} already there")
    log(f"uploaded {stats['packs']} packs, {stats['pack_bytes']:,} bytes ({stats['skipped']} already there)")

    # A coordinated writer re-proves it still holds the lake here (lake_state.renew); raising stops the indexes.
    if before_indexes is not None:
        before_indexes()

    # ⚰️ 2026-11-17: ONE of 36,676 index puts failed with R2's "Reduce your concurrent request rate for
    # the same object" (503, after botocore's own retries) and the whole run died on it, logging nothing
    # after the packs line. Each index is now retried on its own with a backoff, the rest carry on, and a
    # key that still fails is NAMED in the error (re-running sends the ones that are not there: they are small).
    def _put_index(key: str, data: bytes) -> Tuple[Optional[str], float]:
        last: Optional[BaseException] = None
        for attempt in range(INDEX_RETRIES):
            try:
                put_bytes(key, data, "application/json")
                return None, clock()
            except Exception as exc:          # noqa: BLE001 — retried, then reported by name
                last = exc
                if attempt + 1 < INDEX_RETRIES:
                    sleep(INDEX_RETRY_BASE_S * (2 ** attempt))
        return f"{key}: {type(last).__name__}: {last}", clock()

    failed: List[str] = []
    done: List[float] = []                    # when each of `todo` was up (or given up), in the order sent
    with ThreadPoolExecutor(max_workers=max(1, index_jobs)) as ex:
        futs = [ex.submit(_put_index, key, data) for _sym, key, data in todo]
        for f in futs:
            err, at = f.result()
            done.append(at)
            if err:
                failed.append(err)
            else:
                stats["indexes"] += 1
    log(f"uploaded {stats['indexes']} indexes ({stats['same']} not sent: the bucket has the same bytes)"
        + _gap_line(stats, replaced, todo, done, indexes))
    if failed:
        raise BuildError(f"{len(failed)} of {len(indexes)} indexes failed after {INDEX_RETRIES} tries "
                         f"(re-run to send them again): {failed[:5]}")
    return stats


def _gap_line(stats: dict, replaced: Dict[tuple, float], todo: List[tuple], done: List[float],
              indexes: Dict[str, dict]) -> str:
    """The gap `upload` left, for its log and into `stats` (seconds): from the first replaced pack to the
    INDEX_FIRST-th index, to the last index that names a replaced pack (the end of the refusals) and to the last one."""
    if not replaced or not done:
        return ""
    since = min(replaced.values())
    named = [at for (sym, _key, _data), at in zip(todo, done)
             if any(p in ((indexes[sym].get("series") or {}).get(s) or {}) for s, p in replaced)]
    stats.update(first_s=max(done[:INDEX_FIRST]) - since, named=len(named), named_s=max(named, default=since) - since,
                 gap_s=max(done) - since)
    return (f"; after the first replaced pack: the first {min(INDEX_FIRST, len(done))} up at {stats['first_s']:.1f} s, "
            f"the {len(named)} that name a replaced pack at {stats['named_s']:.1f} s, the last at {stats['gap_s']:.1f} s")


#: ⛔ THE PACK A PUBLISH REPLACES STAYS READABLE at `<key>.prev` (2026-12-30): a ticker whose new index is not up yet has
#: one that names places in it, and the edge looks there before it answers 409 (edge/bars-edge-router/history.js
#: PREV). One per period, overwritten by the next publish. No listing takes it for a pack: `pack_key_of`,
#: `refuse_lost_history` and lake_state.pack_keys all ask for a key that ENDS in `.pack`.
PREV = ".prev"


def keep_replaced(client, bucket: str, keys: Iterable[str], *, log=print, clock: Callable[[], float] = time.monotonic) -> int:
    """Copy the bucket's pack at each of `keys` to `<key>.prev`, on the server, and say how many. One that fails is
    logged and nothing else: the edge then answers 409 for it until the indexes are up, as before. A pack the bucket
    does not have yet (a new month's first day) has nothing to keep.
    One CopyObject per pack (under 1 GB each; the limit is 5): boto3's managed `copy` sends
    `x-amz-copy-source-if-match` with every part, which R2 does not support."""
    def one(key: str) -> Optional[str]:
        try:
            client.copy_object(Bucket=bucket, Key=key + PREV, CopySource={"Bucket": bucket, "Key": key})
            return "kept"
        except Exception as exc:              # noqa: BLE001 — never stops the publish
            code = str((getattr(exc, "response", None) or {}).get("Error", {}).get("Code", ""))
            return "new" if code in ("NoSuchKey", "404", "NotFound") else type(exc).__name__
    keys, began = sorted(keys), clock()
    if not keys:
        return 0
    with ThreadPoolExecutor(max_workers=min(8, len(keys))) as ex:
        got = list(ex.map(one, keys))
    kept, failed = got.count("kept"), sorted(g for g in got if g not in ("kept", "new"))
    log(f"{kept} of {len(keys)} packs kept as {PREV} before they are replaced ({got.count('new')} not in the bucket yet), "
        f"{clock() - began:.1f} s" + (f"; {len(failed)} FAILED ({', '.join(sorted(set(failed)))}): refused at the edge "
                                      f"until the indexes are up" if failed else ""))
    return kept


def bucket_index_etags(client, bucket: str, prefix: str) -> Dict[str, str]:
    """key -> ETag of every index the bucket holds. Raises when any page cannot be read."""
    out, token = {}, None
    while True:
        kw = {"Bucket": bucket, "Prefix": f"{prefix}{VDIR}/index/"}
        if token:
            kw["ContinuationToken"] = token
        r = client.list_objects_v2(**kw)
        out.update((o["Key"], o["ETag"]) for o in r.get("Contents", []) if o.get("ETag"))
        token = r.get("NextContinuationToken")
        if not token:
            return out


def send(client, index_client, bucket: str, prefix: str, packs: Dict[tuple, Path], indexes: Dict[str, dict], *,
         force: Optional[set] = None, exists: Optional[Callable] = None, jobs: int = 16, log=print,
         state=None, renew: Optional[Callable[[], None]] = None, hold: Optional[Callable[[], bool]] = None) -> dict:
    """`upload` to a bucket, the ONE way both lake writers send (main() on the PC, cloud_daily.py on the runner).
    Right before the first pack: `hold()` true raises lake_state.Postponed (a repeat in market hours), then the lease is
    renewed (`renew`; again before the indexes) and `state` (lake_state.LakeState) notes that a publish is open. It is
    closed after the last index: one that died in between is finished by the next run at any hour (publish_open).
    The packs it replaces are copied to `<key>.prev` before the first of them goes (`keep_replaced`), but not by a run
    that finishes another's: the indexes that one never sent name the pack that is in `.prev` already."""
    keep = state is None or not state.publish_open()

    def put_file(key, path, ctype):
        if keep and key not in (force or ()):      # the bucket's is absent or another size: not known before now
            keep_replaced(index_client, bucket, [key], log=log)
        client.upload_file(str(path), bucket, key, ExtraArgs={"ContentType": ctype})

    def put_bytes(key, data, ctype):
        index_client.put_object(Bucket=bucket, Key=key, Body=data, ContentType=ctype)

    def before_packs():
        if hold is not None and hold():
            raise lake_state.Postponed("built, not sent")
        if keep:
            keep_replaced(index_client, bucket, force or (), log=log)
        else:
            log(f"a publish began and never finished: its {PREV} packs stay as they are")
        if renew is not None:
            renew()
        if state is not None:
            state.mark_publish(True)

    stats = upload(packs, indexes, put_file, put_bytes, prefix=prefix, jobs=jobs, log=log, exists=exists, force=force,
                   before_packs=before_packs, before_indexes=renew,
                   index_etags=lambda: bucket_index_etags(client, bucket, prefix))
    if state is not None:
        state.mark_publish(False)
    return stats


def s3_client_from_env():
    return _s3_client(32, {"max_attempts": 8, "mode": "adaptive"})


def index_client_from_env():
    """The index puts' own client: a connection for each of the INDEX_JOBS threads, and botocore's `standard` retries.
    `adaptive` is `standard` plus ONE rate limiter for the whole client (botocore/retries/adaptive.py,
    ClientRateLimiter): the first throttling answer turns it on for the client's life, cuts the rate of every thread to
    0.7 of what was measured and makes each request wait for a token. One slow key would hold back all the others. The
    index puts need none of it: each has its own retry with a backoff (INDEX_RETRIES), which also covers R2's 429 for
    too many writes to one key (`TooManyRequests` is in neither mode's list)."""
    return _s3_client(INDEX_JOBS, {"total_max_attempts": 3, "mode": "standard"})


def _s3_client(connections: int, retries: dict):
    import boto3
    from botocore.config import Config
    env = os.environ
    return boto3.client(
        "s3",
        endpoint_url=env["DATA_SYNC_ENDPOINT_URL"],
        aws_access_key_id=env["DATA_SYNC_ACCESS_KEY"],
        aws_secret_access_key=env["DATA_SYNC_SECRET_KEY"],
        region_name=env.get("DATA_SYNC_REGION") or "auto",
        config=Config(request_checksum_calculation="when_required", response_checksum_validation="when_required",
                      max_pool_connections=connections, retries=retries),
    )


#: Symbols whose live index is compared with the one about to replace it: long histories, and META, whose years before
#: 2022 are stitched from FB's pieces (identity.py), so a publish without the ticker events is seen too.
WITNESSES = ("SPY", "QQQ", "AAPL", "MSFT", "META")


def refuse_lost_history(client, bucket: str, prefix: str, packs_read: Iterable[tuple], indexes: Dict[str, dict]) -> None:
    """⛔ A PUBLISH NEVER FORGETS HISTORY (2026-12-10). It replaces EVERY symbol's index with one made from the packs it
    read, so a pack in the bucket that it did not read is gone from every chart, though its bytes are still there. A
    PC holding only the packs of 2025 on would have dropped all the years before, and its check, SPY's newest bar,
    would have passed. Raises before anything is sent when the bucket holds a pack outside `packs_read`
    ((series, period) pairs), or a witness's live index names a period the new one does not. FAILS CLOSED: a listing
    or an index that cannot be read raises too."""
    read = {f"{prefix}{pack.pack_relpath(s, p)}" for s, p in packs_read}
    held, token = [], None
    while True:
        kw = {"Bucket": bucket, "Prefix": f"{prefix}packs/"}
        if token:
            kw["ContinuationToken"] = token
        r = client.list_objects_v2(**kw)
        held += [o["Key"] for o in r.get("Contents", [])]
        token = r.get("NextContinuationToken")
        if not token:
            break
    lost = sorted(k for k in held if k.endswith(".pack") and k not in read)
    if lost:
        raise BuildError(f"the bucket holds {len(lost)} packs this publish did not read ({', '.join(lost[:3])}...): every "
                         f"index would forget them. Publish from a machine that holds the whole lake")
    for sym in WITNESSES:
        key = f"{prefix}{piece.index_relpath(sym)}"
        try:
            live = json.loads(client.get_object(Bucket=bucket, Key=key)["Body"].read())
        except Exception as exc:          # noqa: BLE001 - absent is fine (a new lake), unreadable is not
            code = str(getattr(exc, "response", {}).get("Error", {}).get("Code", ""))
            if code in ("NoSuchKey", "404", "NotFound") or type(exc).__name__ == "NoSuchKey":
                continue
            raise BuildError(f"{key} could not be read ({type(exc).__name__})") from None
        new = (indexes.get(sym) or {}).get("series") or {}
        gone = sorted(f"{s}/{p}" for s, periods in (live.get("series") or {}).items() for p in periods
                      if p not in (new.get(s) or {}))
        if gone:
            raise BuildError(f"{sym}'s live index names {len(gone)} pieces the new one does not ({', '.join(gone[:3])}...)")


def forced_keys(packs: Dict[tuple, Path], since: float, *, prefix: str = "") -> set:
    """The bucket keys of the packs written at or after `since` (epoch seconds): the ones a daily
    refresh rebuilt, which must be sent whatever size the bucket's copy has."""
    return {f"{prefix}{pack.pack_relpath(s, p)}" for (s, p), path in packs.items()
            if path.stat().st_mtime >= since}


#: An earlier holder the events cannot name (identity.py, DARK / HOLDER): "dry" (the default: the symbols are
#: printed, nothing changes) | "1" (their indexes start at the current listing) | "0" (not looked at).
PROVEN_ENV = "LAKE_IDENTITY_PROVEN"


#: THE LIQUID-NAME RULE lives in identity.py (LIQUID_TOP, liquid_symbols, unreviewed_liquid_cuts) because BOTH writers
#: and the table apply it. Under LAKE_IDENTITY_PROVEN=1 an unreviewed HOLDER / DARK cut of a liquid symbol is SKIPPED
#: (review of #6233, F7: refusing the whole publish stopped every new day for one unreviewed name) and named on one line.
LIQUID_TOP = identity.LIQUID_TOP
LIQUID_DAYS = identity.LIQUID_DAYS

#: (review of #6233, F5) THE PC'S IDENTITY INPUTS, the reference cloud_daily.py applies: {"mode": ..., "liquid":
#: {symbol: rank} | null}. daily.py writes it to ref/ and lake_state (`state/identity.json`), and passes it here as
#: --liquid-ref, so the two writers cut the same symbols. The holder and keep files come from the repo in both.
IDENTITY_REF = "identity.json"


def proven_mode(mode) -> str:
    return str(mode or "dry").strip().lower()


def identity_ref(mode, liquid: Optional[Dict[str, int]], inputs: Optional[Dict[str, Optional[str]]] = None) -> bytes:
    """The identity reference's bytes (sorted: the same inputs give the same bytes, so its sha never churns). `inputs`
    (default identity.inputs_sha256()): the holder and keep files the PC's plan read, so the cloud writer applies the
    proven plan only from the same ones."""
    return json.dumps({"mode": proven_mode(mode), "liquid": liquid,
                       "inputs": identity.inputs_sha256() if inputs is None else inputs}, sort_keys=True).encode()


def liquid_symbols(raw_dir: Path, top: int = LIQUID_TOP, days: int = LIQUID_DAYS) -> Dict[str, int]:
    """identity.liquid_symbols, failing as a BuildError."""
    try:
        return identity.liquid_symbols(raw_dir, top, days)
    except identity.LiquidError as e:
        raise BuildError(str(e)) from None


def skip_unreviewed_liquid_cuts(plans: Dict[str, dict], base: Dict[str, dict], liquid: Dict[str, int],
                                keep: Dict[str, dict], runs: Dict[str, dict], say=print) -> Dict[str, dict]:
    """`plans` less the HOLDER / DARK cuts of liquid symbols with no reviewed verdict OF THEIR GAP: those symbols keep
    the events' plan (`base`, usually nothing: their whole history), named on ONE line. The rest publishes."""
    skip = identity.unreviewed_liquid_cuts(plans, liquid, keep, runs)
    if not skip:
        return plans
    say(f"identity: {len(skip)} unreviewed cut(s) of liquid symbols (top {LIQUID_TOP} by dollar volume) SKIPPED, "
        "history kept until a verdict of their gap is in tools/history_lake/same_company_keep.json: "
        + " ".join(f"{t}(#{liquid[t]})" for t in skip))
    out = {t: p for t, p in plans.items() if t not in skip}
    out.update({t: base[t] for t in skip if t in base})
    return out


def proven_plans(indexes: Dict[str, dict], records: List[dict], mode: Optional[str], say=print,
                 liquid: Optional[Dict[str, int]] = None) -> Dict[str, dict]:
    """The identity plans a lake writer applies (publish.py AND cloud_daily.py: one function, so they agree). The
    events' own cuts and stitches always; the cuts only DARK or HOLDER prove (identity.py) under `mode` "1", less the
    unreviewed liquid ones (`skip_unreviewed_liquid_cuts`; `liquid` is required then: none raises). Under "dry" (and
    anything unknown) they are listed on ONE line, `identity (dry): ...`, each with the day its series would start,
    and left out."""
    mode = proven_mode(mode)
    if mode == "1" and liquid is None:
        raise BuildError(f"{PROVEN_ENV}=1 needs the liquid ranking (--liquid-raw or --liquid-ref)")
    runs = None
    if identity.EVENTS_RUN_BOUND and mode != "0":
        # (2026-12-27, DD) the events' own cuts start at the bars' run when the other company's claim ended by then
        try:
            runs = identity.current_runs(indexes, records)
        except Exception as e:  # noqa: BLE001 - never fails the publish: the events' cuts at their event days
            say(f"identity: the bars' runs could not be computed ({type(e).__name__}: {e}); "
                "the events' cuts start at their event days")
    base = identity.plan(records, have=indexes.keys(), runs=runs)
    if mode == "0":
        return base
    try:
        runs = identity.current_runs(indexes, records) if runs is None else runs
        keep = identity.load_keep()
        full = identity.plan(records, have=indexes.keys(), holders=identity.load_holders(), runs=runs,
                             keep=keep, dark=identity.dark_symbols(indexes, records, runs=runs))
    except Exception as e:  # noqa: BLE001 - the daily publish never fails on the new proofs: the events' plan stands
        say(f"identity: the earlier-holder proofs could not be computed ({type(e).__name__}: {e}); "
            "only the cuts the events prove are applied")
        return base
    more = {t: p for t, p in full.items() if p.get("proof")}
    n_dark = sum(1 for p in more.values() if p["proof"] == "dark")
    label = "identity" if mode == "1" else "identity (dry)"
    names = " ".join(t + "@" + p["since"] for t, p in more.items())
    say(f"{label}: {len(more)} symbols held by an earlier company the events cannot name "
        f"({len(more) - n_dark} a prior-holder record names another company, {n_dark} no record can say and dark "
        f"{identity.DARK_DAYS} days before the run)" + (": " + names if names else ""))
    if mode != "1":
        return base
    return skip_unreviewed_liquid_cuts(full, base, liquid, keep, runs, say=say)


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--from", dest="roots", action="append", default=[], type=Path, required=True)
    ap.add_argument("--out", type=Path, help="write v1/index/ here")
    ap.add_argument("--explode", type=Path, help="also write a per-piece tree here")
    ap.add_argument("--splits", type=Path, help='the split reference, {"rows": [...]}')
    ap.add_argument("--as-of", help="YYYY-MM-DD: the last date whose splits are executed (with --splits)")
    ap.add_argument("--ticker-events", type=Path,
                    help="ref/ticker_events.jsonl: cut reused tickers, stitch renamed companies (identity.py)")
    ap.add_argument("--no-check", action="store_true", help="skip reading every piece header")
    ap.add_argument("--liquid-raw", type=Path, default=None,
                    help="the vendor minute files (raw/): ranks symbols for the liquid-name rule; needed when "
                         f"{PROVEN_ENV}=1 (or --liquid-ref)")
    ap.add_argument("--liquid-ref", type=Path, default=None,
                    help=f"the identity reference daily.py wrote ({IDENTITY_REF}): its liquid ranking, the one the "
                         "cloud writer applies too")
    ap.add_argument("--check-since", type=float, default=None,
                    help="epoch seconds: check only the packs written at or after this (the rest were checked when written)")
    ap.add_argument("--upload", action="store_true")
    ap.add_argument("--bucket")
    ap.add_argument("--prefix", default="")
    ap.add_argument("--jobs", type=int, default=16, help="packs sent at once (at most 8); the indexes: INDEX_JOBS")
    ap.add_argument("--not-in-market-hours", action="store_true",
                    help="a repeat (daily.py: no new day, no hole): when it is a weekday's 09:15-16:05 in New York right "
                         f"before the packs go, send nothing and exit {lake_state.EXIT_POSTPONED}")
    ap.add_argument("--check-jobs", type=int, default=min(8, os.cpu_count() or 1),
                    help="processes reading and checking the packs (default: up to 8)")
    ap.add_argument("--lease-holder", default=None,
                    help="the coordinated writer's lease holder (lake_state.py): renewed before packs and indexes")
    ap.add_argument("--lease-ttl", type=float, default=8 * 3600)
    ap.add_argument("--force-since", type=float, default=None,
                    help="epoch seconds: packs written at or after this are always uploaded (daily refresh)")
    ap.add_argument("--bucket-trailers", action="store_true",
                    help="index the packs the bucket holds and no --from tree holds from their trailers in the bucket "
                         "(ranged reads; never uploaded): a machine without every year still publishes a whole lake")
    args = ap.parse_args(argv)
    try:
        packs = collect_packs(args.roots)
        print(f"{len(packs)} packs")
        client, remote = None, []
        if args.bucket_trailers:
            if not args.bucket:
                raise BuildError("--bucket-trailers needs --bucket")
            if args.explode:
                raise BuildError("--bucket-trailers cannot --explode: the bucket-only pieces are not here")
            client = s3_client_from_env()
            remote = bucket_only_trailers(client, args.bucket, args.prefix, packs)
        indexes = build_indexes(packs, check=not args.no_check, jobs=args.check_jobs, check_since=args.check_since,
                                extra=remote)
        print(f"{len(indexes):,} symbols")
        if args.splits:
            if not args.as_of:
                raise BuildError("--splits needs --as-of")
            rows = json.loads(args.splits.read_text(encoding="utf-8")).get("rows") or []
            if not rows:
                raise BuildError(f"{args.splits} has no rows")
            print(f"{stamp_indexes(indexes, rows, args.as_of):,} symbols with splits")
        if args.ticker_events:
            # after the splits: the split tables follow the same windows as the pieces
            mode = os.environ.get(PROVEN_ENV)
            liquid = None
            if proven_mode(mode) == "1":
                if args.liquid_ref is not None:
                    liquid = json.loads(args.liquid_ref.read_text(encoding="utf-8")).get("liquid")
                elif args.liquid_raw is not None:
                    liquid = liquid_symbols(args.liquid_raw)
            plans = proven_plans(indexes, identity.load_records(args.ticker_events), mode, liquid=liquid)
            st = identity.apply(indexes, plans)
            print(f"identity: {st['cut']} symbols cut, {st['stitched']} stitched "
                  f"({st['entries_added']:,} entries added, {st['entries_dropped']:,} dropped)")
        if args.upload:
            if not args.bucket:
                raise BuildError("--upload needs --bucket")
            client = client or s3_client_from_env()
            # BEFORE anything is written (2026-12-23: the refused QQQ run had already written its cut indexes to
            # --out). The packs read from the bucket's trailers count as read: every index names them
            refuse_lost_history(client, args.bucket, args.prefix, list(packs) + [(s, p) for s, p, _e in remote], indexes)
        if args.out:
            print(f"{write_indexes(indexes, args.out):,} indexes written")
        if args.explode:
            print(f"{explode(packs, indexes, args.explode):,} pieces exploded")
        if args.upload:
            def exists(key, size):
                try:
                    return int(client.head_object(Bucket=args.bucket, Key=key).get("ContentLength", -1)) == int(size)
                except Exception:                 # noqa: BLE001 — absent / unreadable: send it
                    return False

            force = forced_keys(packs, args.force_since, prefix=args.prefix) if args.force_since is not None else None
            state = renew = None
            if args.lease_holder:
                # FAIL CLOSED: this writer must still hold the lake (lake_state.py) before the packs and again
                # before the indexes; a lease that expired or changed hands stops the publish.
                state = lake_state.LakeState(client, args.bucket, args.prefix)
                state.holder = args.lease_holder

                def renew():
                    try:
                        state.renew(args.lease_ttl)
                    except lake_state.LeaseBusy as e:
                        raise BuildError(f"lease lost: {e}") from None
            if force:
                print(f"{len(force)} packs rebuilt since {args.force_since:.0f}: always sent")
            hold = (lambda: bucketing.in_market_hours(time.time())) if args.not_in_market_hours else None
            send(client, index_client_from_env(), args.bucket, args.prefix, packs, indexes, force=force, exists=exists,
                 jobs=args.jobs, state=state, renew=renew, hold=hold)
    except lake_state.Postponed as exc:
        print(f"PUBLISH POSTPONED ({exc}): no new day, and it is market hours")
        return lake_state.EXIT_POSTPONED
    except BuildError as exc:
        print(f"PUBLISH FAILED: {exc}")
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
