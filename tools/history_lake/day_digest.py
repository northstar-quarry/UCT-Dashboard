"""THE LAKE'S DAY DIGEST: what the arbiter says of one settled day, per ticker and series, in ~1 MB (2026-12-22).

WHY. bars-api's parity pass (PR2 of "one intraday truth") compares every (ticker, series, day) of its store with the
arbiter (`intraday_truth.py`: the vendor's 1-minute files resampled under R1-R6) WITHOUT reading the lake's pieces row
by row: it reads one small digest per day, computes the same digest over its own stored rows, and reads a piece only
where the two differ. The lake build writes the digest from the same minutes it folds, so it costs no vendor call and
no extra R2 read.

FORMAT (`<day>.json.gz`, gzip with mtime 0, so the same day always yields the same bytes):

    {"v": 2, "day": "2026-12-18", "rules": "R1-R6", "series": ["1", "5", "15", "30", "60", "60e"],
     "early_close": false, "left_out": {"30": 0, ...},             # R2: buckets left out per series
     "symbols_scope": null,                                        # or the --symbols list the build ran with
     "symbols": {"SPY": [[n, vsum, "hash"], ...one per series...], # 0 where the series holds no bar
                 ...}}                                             # 30 / 60 / 60e: [n, vsum, "hash", vsum_vendor]

  n     the series' bucket count that day (after R2)
  vsum  the sum of the bars' whole shares under R6: 1 / 5 / 15 each bar's exact minute sum truncated once; 30 / 60 /
        60e bars-api's served rule, the sum of the bar's 15m parts' whole shares (`server_volume.apply`, the lake's
        own rule 1), which is what the hash holds too
  vsum_vendor  (30 / 60 / 60e only, informational) the same bars' volumes as the vendor's own 30m / 60m: each bar's
        exact sum truncated once. Never in the hash.
  hash  blake2b-64 (hex) of the bars at the grain, int64 little-endian [t, o4, h4, l4, c4, vw] row after row
        (intraday_truth.grain: prices in 1e-4 units, decimal half-up, R5; t epoch seconds). Integers only, so any
        reader (bars-api's rows: round(price * 1e4), int(v)) reproduces it without floats.

Digests are RAW (the day files' basis). A ticker with a split after the day is compared with `intraday_truth.grain(
bars, factor)` on the pieces, not through the hash. R3 (settled) is the comparer's: `intraday_truth.is_settled`.

The public-log rule holds: this module prints counts, sizes and seconds, never a price or a hash.

    python tools/history_lake/day_digest.py --raw C:/D-drive/uct-history/raw --out DIR --days 2026-12-15..2026-12-21
        [--symbols SPY,NVDA] [--force]

Backfill: run it over the held days (heavy: one day file read per day, ~40 s each; run under the heavy lock, outside
market hours). A day whose digest exists is skipped unless --force.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import os
import sys
import time
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence

import numpy as np

if __package__ in (None, ""):  # script mode: python tools/history_lake/day_digest.py
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import intraday_truth  # type: ignore[no-redef]
    import server_volume  # type: ignore[no-redef]
else:
    from . import intraday_truth, server_volume

VERSION = 2
RULES = "R1-R6"
SERIES = intraday_truth.SERIES
DIGEST_DIR = "digests"


def digest_hash(grained: np.ndarray) -> str:
    """blake2b-64 hex of grain rows (int64 [t, o4, h4, l4, c4, vw], little-endian, row-major)."""
    a = np.ascontiguousarray(np.asarray(grained, dtype="<i8").reshape(-1, 6))
    return hashlib.blake2b(a.tobytes(), digest_size=8).hexdigest()


def entry(grained: np.ndarray, vendor_vsum: Optional[int] = None):
    """One (ticker, series) cell: 0 for no bar, else [n, vsum, hash] (+ vsum_vendor for 30 / 60 / 60e)."""
    g = np.asarray(grained, dtype=np.int64).reshape(-1, 6)
    if g.shape[0] == 0:
        return 0
    cell = [int(g.shape[0]), int(g[:, 5].sum()), digest_hash(g)]
    if vendor_vsum is not None:
        cell.append(int(vendor_vsum))
    return cell


def series_cells(series: str, rec: np.ndarray, offs: np.ndarray, day: str, base: Optional[tuple] = None) -> tuple:
    """One series of a whole day (`build.aggregate`'s records, grouped by ticker: `offs`) -> ([cell per ticker],
    buckets left out by R2). The records are the EXACT resample (no spike repair laid over); a 30 / 60 / 60e series
    takes bars-api's volume (R6) from `base`, the day's 15m (records, offs), through `server_volume.apply` on a copy."""
    t = np.asarray(rec["t"], dtype=np.int64)
    keep = intraday_truth.arbitrable(t, series, day)
    left_out = int(keep.size - np.count_nonzero(keep))
    exact = np.asarray(rec["v"], dtype=np.int64)
    vol = exact
    if series in intraday_truth.ROLLED:
        if base is None:
            raise ValueError(f"series {series}: its volume needs the day's 15m bars")
        rolled = rec.copy()
        server_volume.apply(series, rolled, offs, base[0], base[1],
                            lambda ts, _s=series: intraday_truth.bucketing.series_bucket_starts(ts, _s, day))
        vol = np.asarray(rolled["v"], dtype=np.int64)
    rows = np.stack([t, rec["o"], rec["h"], rec["l"], rec["c"], vol], axis=1).astype(np.int64)
    g = intraday_truth.grain(rows)
    vendor = exact // intraday_truth.SCALE
    cells = []
    for i in range(offs.size - 1):
        a, b = int(offs[i]), int(offs[i + 1])
        k = keep[a:b]
        cells.append(entry(g[a:b][k], int(vendor[a:b][k].sum()) if series in intraday_truth.ROLLED else None))
    return cells, left_out


def new_doc(day: str, symbols_scope: Optional[Sequence[str]] = None) -> dict:
    return {"v": VERSION, "day": day, "rules": RULES, "series": list(SERIES),
            "early_close": intraday_truth.is_early_close(day), "left_out": {s: 0 for s in SERIES},
            "symbols_scope": sorted(symbols_scope) if symbols_scope else None, "symbols": {}}


def add_series(doc: dict, series: str, names: Sequence[str], rec: np.ndarray, offs: np.ndarray,
               base: Optional[tuple] = None) -> None:
    """Fold one series of the day into `doc` (any order of series; 30 / 60 / 60e need `base`, the day's 15m)."""
    k = SERIES.index(series)
    cells, left_out = series_cells(series, rec, offs, doc["day"], base)
    doc["left_out"][series] = left_out
    syms = doc["symbols"]
    for nm, cell in zip(names, cells):
        row = syms.get(nm)
        if row is None:
            row = syms[nm] = [0] * len(SERIES)
        row[k] = cell


def digest_day(dd, aggregate, symbols_scope: Optional[Sequence[str]] = None) -> dict:
    """The digest of one `build.DayData` (`aggregate`: build.aggregate, passed in so this module needs no builder)."""
    doc = new_doc(dd.day, symbols_scope)
    if dd.stats.get("rows"):
        base = None
        for series in SERIES:                        # 15 comes before 30 / 60 / 60e
            rec, offs = aggregate(dd, series)
            add_series(doc, series, dd.names, rec, offs, base)
            if series == intraday_truth.PARTS:
                base = (rec, offs)
    return doc


def digest_rows(day: str, per_symbol: Dict[str, np.ndarray]) -> dict:
    """The digest from per-ticker minute rows ({ticker: int64 [t, o, h, l, c, v, n] at 1e-6}) through
    `intraday_truth.truth_bars`: the reference the builder's vectorized path is pinned to by test, and how a comparer
    digests the store side once its rows are at 1e-6."""
    doc = new_doc(day)
    for nm in sorted(per_symbol):
        row = []
        for series in SERIES:
            g = intraday_truth.truth_bars(per_symbol[nm], series, day)
            vendor = None
            if series in intraday_truth.ROLLED and g.shape[0]:
                m = intraday_truth.session_minutes(per_symbol[nm], day)
                bars = intraday_truth.resample(m, series, day)
                bars = bars[intraday_truth.arbitrable(bars[:, 0], series, day)]
                vendor = int(intraday_truth.grain(bars)[:, 5].sum())
            row.append(entry(g, vendor))
        if any(row):
            doc["symbols"][nm] = row
    for series in SERIES:
        n = 0
        for nm in per_symbol:
            bars = intraday_truth.resample(intraday_truth.session_minutes(per_symbol[nm], day), series, day)
            n += int(bars.shape[0] - np.count_nonzero(intraday_truth.arbitrable(bars[:, 0], series, day)))
        doc["left_out"][series] = n
    return doc


def encode(doc: dict) -> bytes:
    """Deterministic bytes: sorted keys, no spaces, gzip level 9 with mtime 0 and no file name."""
    raw = json.dumps(doc, sort_keys=True, separators=(",", ":")).encode("utf-8")
    buf = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", compresslevel=9, fileobj=buf, mtime=0) as gz:
        gz.write(raw)
    return buf.getvalue()


def decode(blob: bytes) -> dict:
    doc = json.loads(gzip.decompress(blob).decode("utf-8"))
    if doc.get("v") != VERSION or doc.get("rules") != RULES:
        raise ValueError(f"digest version {doc.get('v')!r} / rules {doc.get('rules')!r}: not {VERSION} / {RULES}")
    return doc


def path_for(folder: Path, day: str) -> Path:
    return Path(folder) / f"{day}.json.gz"


def write(folder: Path, doc: dict) -> Path:
    """Write atomically (temp file + os.replace); returns the path."""
    p = path_for(folder, doc["day"])
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    try:
        with open(tmp, "wb") as f:
            f.write(encode(doc))
        os.replace(tmp, p)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise
    return p


def counts(doc: dict) -> dict:
    """What a public log may print of a digest: symbols, buckets per series, R2 left-outs."""
    k = len(doc["series"])
    buckets = [0] * k
    for row in doc["symbols"].values():
        for i, cell in enumerate(row):
            if cell:
                buckets[i] += cell[0]
    return {"day": doc["day"], "symbols": len(doc["symbols"]), "buckets": dict(zip(doc["series"], buckets)),
            "left_out": doc["left_out"], "early_close": doc["early_close"]}


# ── backfill CLI ───────────────────────────────────────────────────────────────────────────────────────────────────

def _build():
    """The builder (its day-file finder, parser and aggregate), imported only by the backfill."""
    if __package__ in (None, ""):
        import build  # type: ignore[no-redef]
    else:
        from . import build
    return build


def backfill(raw: Path, out: Path, spec: str, *, symbols: Optional[Iterable[str]] = None, force: bool = False,
             log=print) -> List[dict]:
    build = _build()
    scope = frozenset(symbols) if symbols else None
    done = []
    for day, path in build.find_day_files(raw, build.parse_days(spec)):
        target = path_for(out, day)
        if target.exists() and not force:
            log(f"{day}: digest held, skipped")
            continue
        t0 = time.perf_counter()
        dd = build.read_day(path, day, scope, foreign_rows="drop")
        t1 = time.perf_counter()
        doc = digest_day(dd, build.aggregate, sorted(scope) if scope else None)
        p = write(out, doc)
        c = counts(doc)
        c.update(bytes=p.stat().st_size, parse_s=round(t1 - t0, 1), digest_s=round(time.perf_counter() - t1, 1))
        log(json.dumps(c, separators=(",", ":")))
        done.append(c)
        del dd, doc
    return done


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--raw", required=True, type=Path, help="the vendor's day files: <raw>/YYYY/YYYY-MM-DD.csv.gz")
    ap.add_argument("--out", required=True, type=Path, help="folder for <day>.json.gz")
    ap.add_argument("--days", required=True, help="YYYY-MM-DD[..YYYY-MM-DD][,...]")
    ap.add_argument("--symbols", default="", help="comma list (default: every ticker of the file)")
    ap.add_argument("--force", action="store_true", help="rewrite digests already held")
    a = ap.parse_args(argv)
    syms = [s for s in a.symbols.split(",") if s] or None
    done = backfill(a.raw, a.out, a.days, symbols=syms, force=a.force)
    if done:
        sizes = [d["bytes"] for d in done]
        print(f"{len(done)} digests, {sum(sizes) / len(sizes) / 1e6:.2f} MB a day on average, max {max(sizes) / 1e6:.2f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
