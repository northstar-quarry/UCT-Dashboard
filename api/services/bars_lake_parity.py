"""ONE INTRADAY TRUTH, PR2: bars-api's stored intraday rows against the lake's day digests, DRY (2026-12-23).

WHY. CLEAN1222 left 22 of 63 wrong-candle switches in one class: on thin names bars-api's tier store (what `/api/bars`
serves) and the lake (the vendor's own 1-minute day files, which the device's lake rows and packs draw) disagree on
WHICH BUCKETS EXIST. REST lacks bars the chart draws (FLYD 60, CPHY, HACQ, CBXA, APMCR, XIGV, SQLT, TINS); REST holds
flat single prints and forward fills the vendor never printed (RAAY 15, PONOR 60, WDIV 15, VHCPU, AINP 1m, EPEM 1m).
PR0 (#6035) proved the lake equals the vendor's own aggregates under R1-R6; PR1 (#6047) writes one digest a day of it
(`tools/history_lake/day_digest.py`, VERSION 2). This pass says, per (symbol, tf, settled day), WHAT differs. It never
writes: the delete / fill is PR4 (`bars_lake_repair`), which reads this report.

THE RULES are `tools/history_lake/intraday_truth.py`'s (R1-R6), imported, never restated:
  R1  only rows starting inside the ET date's extended session are compared; the others are counted `outside_session`.
  R2  on a 13:00-close day every bucket overlapping 13:00-16:00 is LEFT OUT on both sides (`left_out_r2`): never junk,
      never a hole.
  R3  a day is compared only when the lake holds a digest of a LATER day (`intraday_truth.is_settled`); else `unsettled`.
  R4  D / W / M are never compared (TFS below).
  R5  the lake side is at the grain (decimal half-up on the 1e-6 integer); the store side is its stored float at 1e-4
      (`round(x * 1e4)`, what bars_fetch stored). A shared bucket whose only difference is one 1e-4 step is `rounding`.
  R6  30 / 60: bars-api's served rule is the authority, the sum of the bucket's 15m parts' whole shares (taken from the
      lake's 15m piece, so a 30 / 60 piece folded under an older roll-up cannot move the verdict). A shared bucket whose
      prices agree and whose volume differs by at most its parts count (1 for 1 / 5 / 15) is `volume_grain`.

THE CLASSES of a compared (symbol, tf, day), per bucket:
  junk          the store holds a bucket the lake has no bar for (`lake_absent`: the digest has no row for the symbol
                at all that day; a renamed or reused symbol lands here too, so PR4 must keep its own identity rules)
  hole          the lake holds a bucket the store lacks
  rounding      R5: same buckets, prices one 1e-4 step apart, volume equal
  volume_grain  R6: same buckets, prices equal, volume within the parts count
  drift         same buckets, any other difference
  basis         the day's shared closes sit at ONE ratio off 1 (a split the store has not applied, or applied twice):
                the whole day is `basis` and none of its buckets is counted as drift (refused, as the plan says)
Day verdicts: `match` (the store's digest equals the lake's: no piece read), `differs` (with the classes above),
`store_absent` (the store holds no arbitrable row of the series that day while the lake does: never counted as holes,
PR4 must not fill it), `unclassified` (the digests differ but this interpreter cannot decode a piece: brotli is missing
(requirements.txt pins it since 2026-12-23; an older image lacks it); never a class, never clean),
`lake_unproven` (the lake's piece, at the grain, does not hash to its own digest: a spike repair laid over, or a stale
fold; classes are still listed, PR4 must not act on them), or a SKIP that is never a clean verdict: `not_in_scope`,
`lake_read_failed`, `store_read_failed`. A DAY is skipped whole (`skipped_days`) as `unsettled` (R3), `no_digest` or
`digest_unreadable`; a run whose digest listing or split reference cannot be read judges nothing
(`stopped=lake_unreadable`). SPLITS: the store is split-adjusted, the digest raw; f(day) comes from the lake's own split
reference (`state/splits.json`, read once), and a day with f != 1 is always compared bar by bar at f (never "match" on
the raw hash, which would pass a store that missed the split).

READ-ONLY. bars.db is opened `file:...?mode=ro` (SQLITE_OPEN_READONLY): a SELECT per (symbol, tf, day) range on the
clustered primary key, never BEGIN IMMEDIATE, so it never takes the store's write lock (a WAL reader does not block the
writer). The lake is read with GETs only. The one file this writes is its own report (and, with --state, its cursor).

UNIVERSE. `--symbols`, or every symbol of the days' digests PLUS the store's own tickers holding a row of the window
(found by key seeks, `store_tickers`: the `lake_absent` junk the digests cannot name); the report's `universe` says how
many and whether that walk completed.

PREFLIGHT. The CLI reads the lake's `state/` (the digest listing and the split reference) BEFORE it opens bars.db, and
exits 4 with one line naming why when it cannot.

BOUNDED. `--max-cells` symbol-days (2,000), `--max-reads` lake object reads (listing aside: the split reference,
digests, an index and a piece per symbol and period; 1,500), `--budget-s` seconds
(600), the deadline checked before every symbol and every read, and every R2 GET bounded by its own timeout (GET_TIMEOUT_S, 2
attempts), so a pass ends within budget_s + ~50 s. Off-hours only (20:00-04:00 ET on weekdays, any hour on
weekends) unless `--any-hour`. Thin symbols first (their 60m volume in the first digest, ORDER only: no verdict comes
from it). `--state PATH` resumes a cut run at the next symbol.

WHERE IT RUNS (PR2): a CLI on the host that holds the bars.db to compare, never a loop in bars-api's process (CLEAN1222's
server hangs were bars-api CPU saturation; this adds nothing to it). bars-api uploads no snapshot of its own store, so
bars-api's rows are read only on bars-api's volume; the worker's run reads the worker's store (the one the packs are
built from). See the PR body for tonight's command.

    python -m api.services.bars_lake_parity one FLYD --db /data/bars.db --lake r2 --days 2026-12-18..2026-12-22
    python -m api.services.bars_lake_parity run --db /data/bars.db --lake r2 --days 2026-12-18..2026-12-22 \
        --out /data/lake_parity/20261223.json [--symbols FLYD,RAAY] [--tfs 15,60] [--state /data/lake_parity/state.json]

The public-log rule holds: lines and the report carry counts, classes, tickers and bucket START TIMES, never a price.
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import sqlite3
import sys
import time
from datetime import date, datetime, timedelta
from fractions import Fraction
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional, Sequence, Tuple
from zoneinfo import ZoneInfo

import numpy as np

from tools.history_lake import bucketing, day_digest, intraday_truth as T, piece as P

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

VERSION = 1
#: bars-api's intraday tfs and the lake series each is compared with (bars-api's 60 is the rth grid, the lake's `60`)
TFS = ("1", "5", "15", "30", "60")
CLASSES = ("junk", "hole", "rounding", "volume_grain", "drift", "basis")
SKIPS = ("not_in_scope", "lake_read_failed", "store_read_failed", "unclassified")
#: R6: how many 15m parts a bucket of the series holds at most (the `volume_grain` tolerance in shares)
PARTS_OF = {"1": 1, "5": 1, "15": 1, "30": 2, "60": 4}
#: `basis`: at least this many shared buckets, their median close ratio outside [1 - BASIS_OFF, 1 + BASIS_OFF], and
#: BASIS_SHARE of them within BASIS_TIGHT of that median
BASIS_MIN, BASIS_OFF, BASIS_TIGHT, BASIS_SHARE = 3, 0.01, 0.005, 0.8
MAX_CELLS, MAX_READS, BUDGET_S = 2000, 1500, 600.0
#: keys listed per class and cell in the report (PR4 re-derives every key it acts on; this is evidence, not a work list)
KEYS_LISTED = 200
DEFAULT_BUCKET, DEFAULT_PREFIX = "uct-bars-snapshots", "hist/"
#: one R2 GET's own bound (2 attempts x (connect GET_TIMEOUT_S / 4 + read GET_TIMEOUT_S)): with the deadline checked
#: before every GET, a pass ends within budget_s + 50 s
GET_TIMEOUT_S = 20


# ── the store side ─────────────────────────────────────────────────────────────────────────────────────────────────

def open_store(path) -> sqlite3.Connection:
    """bars.db READ-ONLY: a URI `mode=ro` connection (SQLITE_OPEN_READONLY), so no statement of this module can write
    or take the write lock (`BEGIN IMMEDIATE` fails too). ONE guard on purpose: a second (`PRAGMA query_only`) let the
    mutation that removes this one survive (lesson_a_guard_repeated_is_a_guard_unproved)."""
    p = Path(path).resolve().as_posix()
    return sqlite3.connect(f"file:{p}?mode=ro", uri=True, timeout=2, check_same_thread=False)


def store_rows(conn: sqlite3.Connection, ticker: str, tf: str, day: str) -> List[tuple]:
    """The stored rows (ts, o, h, l, c, v) of one ticker / tf keyed on ET date `day` (any hour of it)."""
    ctx = bucketing.day_context(bucketing.to_ymd(day))
    return conn.execute("SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? ORDER BY ts",
                        (ticker, tf, int(ctx.mid0), int(ctx.mid1))).fetchall()


def store_tickers(conn: sqlite3.Connection, days: Sequence[str], tfs: Sequence[str], deadline: float,
                  clock: Callable[[], float] = time.monotonic) -> Tuple[List[str], bool]:
    """The store's tickers holding at least one row of `tfs` inside the days' window, by SEEKS on the clustered
    (ticker, tf, ts) key (the next ticker after the last one, then one LIMIT 1 per tf): never a scan of the table.
    Returns (tickers, complete); `complete` is False when the deadline cut the walk."""
    lo = int(bucketing.day_context(bucketing.to_ymd(min(days))).mid0)
    hi = int(bucketing.day_context(bucketing.to_ymd(max(days))).mid1)
    out, last = [], ""
    while True:
        if clock() >= deadline:
            return out, False
        row = conn.execute("SELECT ticker FROM ohlcv WHERE ticker > ? ORDER BY ticker LIMIT 1", (last,)).fetchone()
        if row is None:
            return out, True
        last = row[0]
        for tf in tfs:
            if conn.execute("SELECT 1 FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? LIMIT 1",
                            (last, tf, lo, hi)).fetchone():
                out.append(last)
                break


def pieces_available() -> bool:
    """Can this interpreter decode a lake piece? (brotli: requirements.txt since 2026-12-23.)"""
    try:
        import brotli  # noqa: F401
    except ImportError:
        return False
    return True


def store_grain(rows: Sequence[tuple], tf: str, day: str) -> Tuple[np.ndarray, int, int]:
    """Stored rows -> (int64 [t, o4, h4, l4, c4, vw] of the arbitrable buckets, rows outside R1, rows left out by R2).
    A row with a missing price is kept out of the comparison and counted as outside (it cannot be a bar)."""
    good = [r for r in rows if None not in r[:5]]
    bad = len(rows) - len(good)
    if not good:
        return np.zeros((0, 6), dtype=np.int64), bad, 0
    t = np.asarray([int(r[0]) for r in good], dtype=np.int64)
    inside = bucketing.inside_session(t)
    out = np.empty((len(good), 6), dtype=np.int64)
    out[:, 0] = t
    for j in range(1, 5):
        out[:, j] = [int(round(float(r[j]) * 1e4)) for r in good]
    out[:, 5] = [int(r[5] or 0) for r in good]
    out = out[inside]
    keep = T.arbitrable(out[:, 0], tf, day)
    return out[keep], bad + int((~inside).sum()), int((~keep).sum())


# ── the lake side ──────────────────────────────────────────────────────────────────────────────────────────────────

class LakeError(RuntimeError):
    pass


class Lake:
    """GETs on the lake's published tree: `get(key, start=None, length=None) -> bytes | None` (None: no such object;
    any other failure raises). Keys are the bucket's, under its prefix: `state/digests/<day>.json.gz`,
    `v1/index/<sym>.json`, `packs/<series>/<period>.pack` (ranged), or an exploded `v1/<series>/<sym>/<period>.ubh`."""

    def __init__(self, get: Callable, listdir: Callable[[str], List[str]], *, max_reads: int = MAX_READS):
        self._get, self._list, self.max_reads, self.reads = get, listdir, max_reads, 0
        #: set by `run`: no GET starts at or past it (each GET is itself bounded: `r2_lake`'s GET_TIMEOUT_S)
        self.deadline: Optional[float] = None
        self.clock: Callable[[], float] = time.monotonic
        self._splits: Optional[bytes] = None

    def get(self, key: str, start: Optional[int] = None, length: Optional[int] = None):
        if self.deadline is not None and self.clock() >= self.deadline:
            raise BudgetExceeded("time")
        if self.reads >= self.max_reads:
            raise BudgetExceeded("reads")
        self.reads += 1
        return self._get(key, start, length)

    def splits_blob(self) -> bytes:
        """`state/splits.json`, read once per pass (the preflight's read is the pass's)."""
        if self._splits is None:
            blob = self.get("state/splits.json")
            if blob is None:
                raise LakeError("no split reference (state/splits.json)")
            self._splits = blob
        return self._splits

    def preflight(self) -> Optional[str]:
        """None when the lake's state/ answers (a digest listing and the split reference); else ONE line naming why,
        before any store read. Exception TYPES only: never a key, a URL or a message that could carry one."""
        try:
            if not self.digest_days():
                return "no day digest under state/digests/"
            self.splits_blob()
        except LakeError as e:
            return str(e)
        except Exception as e:  # noqa: BLE001
            return f"lake state/ unreadable ({type(e).__name__})"
        return None

    def digest_days(self) -> List[str]:
        names = self._list("state/digests/") or self._list("digests/")
        return sorted(n[:10] for n in names if n.endswith(".json.gz") and len(n) >= 18)

    def digest(self, day: str) -> Optional[dict]:
        blob = self.get(f"state/digests/{day}.json.gz")
        if blob is None:
            blob = self.get(f"digests/{day}.json.gz")
        return None if blob is None else day_digest.decode(blob)

    def index(self, symbol: str) -> Optional[dict]:
        blob = self.get(P.index_relpath(symbol))
        return None if blob is None else json.loads(blob.decode("utf-8"))

    def piece(self, symbol: str, series: str, period: str, index: Optional[dict]) -> Optional[dict]:
        ent = ((index or {}).get("series") or {}).get(series, {}).get(period)
        if index is not None and ent is None:
            return None                                           # the index says the lake holds no such piece
        if ent is not None and "off" in ent:
            blob = self.get(f"packs/{series}/{period}.pack", int(ent["off"]), int(ent["bytes"]))
        else:
            blob = self.get(P.piece_relpath(series, symbol, period))
        return None if blob is None else P.decode_piece(blob)


class BudgetExceeded(RuntimeError):
    pass


def dir_lake(root, *, max_reads: int = MAX_READS) -> Lake:
    """The lake as a local folder laid out like the bucket (the PC's publish / exploded trees, a build's `digests/`)."""
    root = Path(root)

    def get(key, start, length):
        p = root / key
        if not p.is_file():
            return None
        with open(p, "rb") as f:
            if start is not None:
                f.seek(start)
                return f.read(length)
            return f.read()

    def listdir(prefix):
        d = root / prefix
        return sorted(x.name for x in d.iterdir()) if d.is_dir() else []

    return Lake(get, listdir, max_reads=max_reads)


def r2_lake(bucket: str = DEFAULT_BUCKET, prefix: str = DEFAULT_PREFIX, *, max_reads: int = MAX_READS) -> Lake:
    """The lake in R2 (DATA_SYNC_* credentials, never printed). GETs and one listing only."""
    import boto3
    from botocore.config import Config
    env = os.environ
    s3 = boto3.client("s3", endpoint_url=env["DATA_SYNC_ENDPOINT_URL"], aws_access_key_id=env["DATA_SYNC_ACCESS_KEY"],
                      aws_secret_access_key=env["DATA_SYNC_SECRET_KEY"], region_name=env.get("DATA_SYNC_REGION", "auto"),
                      config=Config(retries={"total_max_attempts": 2, "mode": "standard"},
                                    connect_timeout=GET_TIMEOUT_S // 4, read_timeout=GET_TIMEOUT_S))

    def get(key, start, length):
        kw = {"Bucket": bucket, "Key": prefix + key}
        if start is not None:
            kw["Range"] = f"bytes={start}-{start + length - 1}"
        try:
            return s3.get_object(**kw)["Body"].read()
        except s3.exceptions.NoSuchKey:
            return None
        except Exception as e:  # noqa: BLE001
            if str(getattr(e, "response", {}).get("Error", {}).get("Code", "")) in ("NoSuchKey", "404", "NotFound"):
                return None
            raise

    def listdir(sub):
        out, tok = [], None
        while True:
            kw = {"Bucket": bucket, "Prefix": prefix + sub}
            if tok:
                kw["ContinuationToken"] = tok
            r = s3.list_objects_v2(**kw)
            out += [o["Key"].rsplit("/", 1)[-1] for o in r.get("Contents", [])]
            tok = r.get("NextContinuationToken")
            if not tok:
                return sorted(out)

    return Lake(get, listdir, max_reads=max_reads)


def split_tables(doc: Optional[dict], as_of: str) -> Dict[str, List[Tuple[str, Fraction]]]:
    """The lake's split reference (`state/splits.json`, the vendor's `/v3/reference/splits` rows both lake writers
    publish from) as {ticker: [(execution_date, exact ratio split_to / split_from)]}, executed splits only (on or
    before `as_of`); a restated (ticker, date) keeps its LAST row, as `factors.build_factor_tables` does."""
    by: Dict[str, Dict[str, Fraction]] = {}
    for r in (doc or {}).get("rows") or []:
        tk, d = r.get("ticker"), str(r.get("execution_date") or "")
        try:
            a, b = Fraction(str(r.get("split_from"))), Fraction(str(r.get("split_to")))
        except (ValueError, ZeroDivisionError):
            continue
        if not tk or len(d) != 10 or d > as_of or a <= 0 or b <= 0 or a == b:
            continue
        by.setdefault(str(tk), {})[d] = b / a
    return {tk: sorted(m.items()) for tk, m in by.items()}


def factor_of(tables: Dict[str, List[Tuple[str, Fraction]]], ticker: str, day: str) -> Fraction:
    """f(day): the product of every split of the ticker executed strictly AFTER the day (`factors.factor_for_date`'s
    rule; the execution date already trades on the new basis), exactly."""
    f = Fraction(1)
    for d, ratio in tables.get(ticker, ()):
        if d > day:
            f *= ratio
    return f


def _piece_rows(dec: dict, day: str) -> np.ndarray:
    """A decoded piece's bars of ET date `day` as int64 [t, o, h, l, c, v, n] at 1e-6."""
    ps, vs = int(dec["header"]["pscale"]), int(dec["header"]["vscale"])
    if T.SCALE % ps or T.SCALE % vs:
        raise LakeError(f"piece scale {ps}/{vs} is finer than 1e-6")
    ctx = bucketing.day_context(bucketing.to_ymd(day))
    t = np.asarray(dec["t"], dtype=np.int64)
    k = (t >= ctx.mid0) & (t < ctx.mid1)
    cols = [t[k]] + [np.asarray(dec[c], dtype=np.int64)[k] * (T.SCALE // ps) for c in ("o", "h", "l", "c")]
    cols += [np.asarray(dec["v"], dtype=np.int64)[k] * (T.SCALE // vs), np.asarray(dec["n"], dtype=np.int64)[k]]
    return np.stack(cols, axis=1) if cols[0].size else np.zeros((0, 7), dtype=np.int64)


def lake_bars(base: np.ndarray, series: str, day: str, factor=1) -> np.ndarray:
    """The arbiter's bars of `series` at the grain from the lake piece rows `base` of the day: the series' own piece for
    1 / 5 / 15, the 15m piece for 30 / 60 (resampled: their buckets are unions of 15m buckets; volume R6 = the parts'
    whole shares, times the split factor exactly). R2 left-outs dropped."""
    if base.shape[0] == 0:
        return np.zeros((0, 6), dtype=np.int64)
    if series not in T.ROLLED:
        bars = base[T.arbitrable(base[:, 0], series, day)]
        return T.grain(bars, factor)
    starts = np.asarray(bucketing.series_bucket_starts(base[:, 0], series, day), dtype=np.int64)
    first = np.flatnonzero(np.concatenate(([True], starts[1:] != starts[:-1])))
    last = np.append(first[1:], base.shape[0]) - 1
    agg = np.empty((first.size, 7), dtype=np.int64)
    agg[:, 0] = starts[first]
    agg[:, 1] = base[first, 1]
    agg[:, 2] = np.maximum.reduceat(base[:, 2], first)
    agg[:, 3] = np.minimum.reduceat(base[:, 3], first)
    agg[:, 4] = base[last, 4]
    agg[:, 5] = 0
    agg[:, 6] = np.add.reduceat(base[:, 6], first)
    g = T.grain(agg, factor)
    parts = T.grain(base, factor)[:, 5]                   # each 15m part's whole shares (x f exactly, then truncated)
    g[:, 5] = np.add.reduceat(parts, first)
    return g[T.arbitrable(g[:, 0], series, day)]


# ── the comparison ─────────────────────────────────────────────────────────────────────────────────────────────────

def cell_of(grained: np.ndarray):
    """The digest cell of grained bars, as `day_digest.entry` writes it (n, vsum, hash), for the hash comparison."""
    e = day_digest.entry(grained)
    return 0 if e == 0 else list(e[:3])


def classify(store: np.ndarray, lake: np.ndarray, series: str) -> dict:
    """Per-bucket classes of one (symbol, tf, day): {"classes": {class: n}, "keys": {class: [t, ...]}, "basis": bool}."""
    s = {int(r[0]): r for r in store}
    k = {int(r[0]): r for r in lake}
    keys = {c: [] for c in CLASSES}
    keys["junk"] = sorted(set(s) - set(k))
    keys["hole"] = sorted(set(k) - set(s))
    shared = sorted(set(s) & set(k))
    ratios = [s[t][4] / k[t][4] for t in shared if k[t][4] > 0 and s[t][4] > 0]
    basis = False
    if len(ratios) >= BASIS_MIN:
        med = float(np.median(ratios))
        tight = sum(1 for r in ratios if abs(r / med - 1) <= BASIS_TIGHT) / len(ratios)
        basis = abs(med - 1) > BASIS_OFF and tight >= BASIS_SHARE
    for t in shared:
        a, b = s[t], k[t]
        if np.array_equal(a, b):
            continue
        if basis:
            keys["basis"].append(t)
            continue
        dp = int(np.abs(a[1:5] - b[1:5]).max())
        dv = abs(int(a[5]) - int(b[5]))
        if dp == 1 and dv == 0:
            keys["rounding"].append(t)
        elif dp == 0 and dv <= PARTS_OF[series]:
            keys["volume_grain"].append(t)
        else:
            keys["drift"].append(t)
    return {"classes": {c: len(v) for c, v in keys.items() if v}, "keys": {c: v for c, v in keys.items() if v},
            "basis": basis, "shared": len(shared)}


def compare_cell(ticker: str, tf: str, day: str, digest: dict, rows: Sequence[tuple],
                 read_lake: Callable[[], Optional[dict]], factor: Fraction = Fraction(1)) -> dict:
    """One (ticker, tf, day): the store's rows against the lake's digest, reading the lake's piece only when the
    digest cells differ or the day is on another basis than the raw digest (`factor` != 1: a split after the day, so
    the store's split-adjusted rows can never hash to it). `read_lake()` -> the decoded piece this tf is made from
    (the 15m one for 30 / 60), or None when the lake holds none."""
    rec = {"ticker": ticker, "tf": tf, "day": day, "factor": str(factor)}
    store, outside, left_store = store_grain(rows, tf, day)
    rec.update(store_n=int(store.shape[0]), outside_session=outside, left_out_r2=left_store)
    scope = digest.get("symbols_scope")
    if scope is not None and ticker not in scope:
        rec["verdict"] = "not_in_scope"
        return rec
    row = digest["symbols"].get(ticker)
    lake_cell = 0
    if row is not None:
        c = row[list(digest["series"]).index(tf)]
        lake_cell = 0 if not c else list(c[:3])
    rec["lake_n"] = 0 if not lake_cell else int(lake_cell[0])
    if factor == 1 and cell_of(store) == lake_cell:
        rec["verdict"] = "match"
        return rec
    if store.shape[0] == 0:
        # the store holds NOTHING of this series that day (never fetched, or cut by a series start): not N holes of a
        # series it covers. PR4 must not fill it as holes.
        rec["verdict"] = "store_absent"
        return rec
    if not pieces_available():
        # brotli absent (an image older than its requirements.txt pin): the digest says the cell differs, the piece cannot say how
        rec["verdict"] = "unclassified"
        return rec
    if row is None or not lake_cell:
        # the lake holds no bar of this series that day: every stored arbitrable bucket is one the lake lacks
        rec.update(verdict="differs", lake_absent=row is None)
        rec.update(classify(store, np.zeros((0, 6), dtype=np.int64), tf))
        return rec
    dec = read_lake()
    if dec is None:
        rec["verdict"] = "lake_read_failed"          # the digest has bars the lake's tree does not: never "clean"
        return rec
    base = _piece_rows(dec, day)
    raw = lake_bars(base, tf, day, 1)
    lake = raw if factor == 1 else lake_bars(base, tf, day, factor)
    rec.update(classify(store, lake, tf))
    if cell_of(raw) != lake_cell:
        rec["verdict"] = "lake_unproven"             # the piece is not the arbiter's day: listed, never acted on
    else:
        rec["verdict"] = "differs" if rec["classes"] else "match"
    return rec


# ── the pass ───────────────────────────────────────────────────────────────────────────────────────────────────────

def parse_days(spec: str) -> List[str]:
    out = []
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        a, _, b = part.partition("..")
        d0, d1 = date.fromisoformat(a), date.fromisoformat(b or a)
        while d0 <= d1:
            if d0.weekday() < 5:
                out.append(d0.isoformat())
            d0 += timedelta(days=1)
    return sorted(set(out))


def off_hours(now: Optional[datetime] = None) -> bool:
    """20:00-04:00 ET on weekdays, any hour on Saturday / Sunday: no member session, no settle write window."""
    et = (now or datetime.now(_ET)).astimezone(_ET)
    return et.weekday() >= 5 or et.hour >= 20 or et.hour < 4


def thin_first(digest: Optional[dict], symbols: Iterable[str]) -> List[str]:
    """ORDER ONLY (no verdict comes from it): the symbols whose 60m volume that day is smallest first, then by name;
    a symbol the digest lacks goes first (it is either junk-only or another issuer's name)."""
    syms = sorted(set(symbols))
    if not digest:
        return syms
    k = list(digest["series"]).index("60")

    def vol(s):
        row = digest["symbols"].get(s)
        cell = row[k] if row else 0
        return int(cell[1]) if cell else -1
    return sorted(syms, key=lambda s: (vol(s), s))


def empty_totals() -> dict:
    return {"cells": 0, "verdicts": {}, "classes": {tf: {c: 0 for c in CLASSES} for tf in TFS},
            "outside_session": 0, "left_out_r2": 0}


def _fold(tot: dict, rec: dict) -> None:
    tot["cells"] += 1
    tot["verdicts"][rec["verdict"]] = tot["verdicts"].get(rec["verdict"], 0) + 1
    tot["outside_session"] += rec.get("outside_session", 0)
    tot["left_out_r2"] += rec.get("left_out_r2", 0)
    for c, n in (rec.get("classes") or {}).items():
        tot["classes"][rec["tf"]][c] += n


def run(conn: sqlite3.Connection, lake: Lake, days: Sequence[str], *, symbols: Optional[Sequence[str]] = None,
        tfs: Sequence[str] = TFS, max_cells: int = MAX_CELLS, budget_s: float = BUDGET_S, start_at: int = 0,
        as_of: Optional[str] = None, clock: Callable[[], float] = time.monotonic, log=None) -> dict:
    """The dry pass over `days` x symbols x `tfs`. Returns the report (see `summary_line`). Never writes a store.
    A symbol's cells enter the report only once ALL of its days and tfs are compared, so a run cut by a budget
    leaves no half symbol and `next` (the resume point) is that symbol."""
    t0 = clock()
    deadline = t0 + budget_s
    tfs = [tf for tf in tfs if tf in TFS]                     # R4: D / W / M never
    report = {"v": VERSION, "rules": "intraday_truth R1-R6", "digest_v": day_digest.VERSION,
              "days": list(days), "tfs": list(tfs), "skipped_days": {}, "cells": [], "totals": empty_totals(),
              "budget": {"max_cells": max_cells, "budget_s": budget_s, "max_reads": lake.max_reads},
              "stopped": None, "next": None, "symbols_done": 0, "symbols_total": 0}
    tot = report["totals"]
    digests: Dict[str, dict] = {}
    tables: Dict[str, list] = {}
    lake.deadline, lake.clock = deadline, clock
    report["pieces"] = pieces_available()
    try:
        listing = lake.digest_days()
        tables = split_tables(json.loads(lake.splits_blob().decode("utf-8")),
                              as_of or datetime.now(_ET).date().isoformat())
        for d in days:
            if d not in listing:
                report["skipped_days"][d] = "no_digest"
            elif not T.is_settled(d, listing):           # R3: the lake holds no digest of a later day yet
                report["skipped_days"][d] = "unsettled"
            else:
                try:
                    doc = lake.digest(d)
                except BudgetExceeded:
                    raise
                except Exception:  # noqa: BLE001  unreadable, or another digest version: skipped, never "clean"
                    doc = None
                if doc is None:
                    report["skipped_days"][d] = "digest_unreadable"
                else:
                    if symbols:          # memory: keep only the asked symbols' cells (a whole day is ~12.8k symbols)
                        doc["symbols"] = {x: doc["symbols"][x] for x in symbols if x in doc["symbols"]}
                    digests[d] = doc
    except BudgetExceeded as e:
        report["stopped"] = "time" if str(e) == "time" else "reads"
    except Exception as e:  # noqa: BLE001  the listing or the split reference: nothing can be judged
        report["stopped"] = "lake_unreadable"
        report["error"] = type(e).__name__
    if report["stopped"]:
        digests = {}
    universe = set(symbols) if symbols else set()
    report["universe"] = {"asked": len(universe)} if symbols else None
    if not symbols and digests:
        for doc in digests.values():
            universe |= set(doc["symbols"])
        # the store's own tickers the digests lack (lake_absent junk): found by key seeks, never a table scan
        extra, complete = store_tickers(conn, sorted(digests), tfs, deadline, clock)
        extra = [x for x in extra if x not in universe]
        report["universe"] = {"digest": len(universe), "store_only": len(extra), "store_scan": complete}
        universe |= set(extra)
        if not complete:
            report["stopped"] = "time"
    order = thin_first(next(iter(digests.values()), None), universe) if digests else []
    report["symbols_total"] = len(order)
    cells = 0
    i = start_at
    while i < len(order) and not report["stopped"]:
        if clock() >= deadline:
            report["stopped"] = "time"
            break
        if cells + len(digests) > max_cells:
            report["stopped"] = "cells"
            break
        sym = order[i]
        cache: Dict[tuple, Optional[dict]] = {}
        idx: list = []

        def read_lake(day, tf, _sym=sym, _cache=cache, _idx=idx):
            series = T.PARTS if tf in T.ROLLED else tf
            key = (series, P.period_of(series, day))
            if key not in _cache:
                if clock() >= deadline:
                    raise BudgetExceeded("time")
                if not _idx:
                    _idx.append(lake.index(_sym))
                if clock() >= deadline:
                    raise BudgetExceeded("time")
                _cache[key] = lake.piece(_sym, series, key[1], _idx[0])
            return _cache[key]

        recs = []
        try:
            for d, doc in digests.items():
                f = factor_of(tables, sym, d)
                for tf in tfs:
                    try:
                        rows = store_rows(conn, sym, tf, d)
                    except sqlite3.Error:
                        recs.append({"ticker": sym, "tf": tf, "day": d, "verdict": "store_read_failed"})
                        continue
                    try:
                        recs.append(compare_cell(sym, tf, d, doc, rows, lambda _d=d, _tf=tf: read_lake(_d, _tf), f))
                    except BudgetExceeded:
                        raise
                    except Exception as e:  # noqa: BLE001  a bad piece / index: this cell only, never "clean"
                        recs.append({"ticker": sym, "tf": tf, "day": d, "verdict": "lake_read_failed",
                                     "error": type(e).__name__})
        except BudgetExceeded as e:
            report["stopped"] = "reads" if str(e) == "reads" else "time"
            break
        for rec in recs:
            _fold(tot, rec)
            if rec["verdict"] != "match":
                if "keys" in rec:
                    rec["keys"] = {c: v[:KEYS_LISTED] for c, v in rec["keys"].items()}
                report["cells"].append(rec)
        cells += len(digests)
        i += 1
    report["next"] = i if report["stopped"] and i < len(order) else None
    report["symbols_done"] = i - start_at
    report["reads"] = lake.reads
    report["elapsed_s"] = round(clock() - t0, 1)
    report["top"] = top_tickers(report["cells"])
    (log or _log.info)(summary_line(report))
    return report


def top_tickers(cells: Sequence[dict], n: int = 50) -> List[dict]:
    acc: Dict[str, dict] = {}
    for r in cells:
        c = r.get("classes") or {}
        if not c:
            continue
        a = acc.setdefault(r["ticker"], {"ticker": r["ticker"], "buckets": 0, "classes": {}, "tfs": set()})
        for k, v in c.items():
            a["classes"][k] = a["classes"].get(k, 0) + v
            a["buckets"] += v
        a["tfs"].add(r["tf"])
    out = sorted(acc.values(), key=lambda a: (-a["buckets"], a["ticker"]))[:n]
    for a in out:
        a["tfs"] = sorted(a["tfs"], key=TFS.index)
    return out


def summary_line(report: dict) -> str:
    tot = report["totals"]
    cls = {c: sum(tot["classes"][tf][c] for tf in tot["classes"]) for c in CLASSES}
    v = tot["verdicts"]
    u = report.get("universe") or {}
    return ("[lake-parity] (dry) days=%d skipped_days=%d symbols=%d/%d store_only=%s cells=%d match=%d differs=%d "
            "lake_unproven=%d store_absent=%d unclassified=%d pieces=%s "
            "skipped=%d %s outside_session=%d left_out_r2=%d reads=%d elapsed=%.1fs stop=%s" % (
                len(report["days"]) - len(report["skipped_days"]), len(report["skipped_days"]),
                report.get("symbols_done", 0), report.get("symbols_total", 0),
                u.get("store_only", "-") if u.get("store_scan", True) else f"{u.get('store_only')}(cut)",
                tot["cells"], v.get("match", 0), v.get("differs", 0), v.get("lake_unproven", 0),
                v.get("store_absent", 0), v.get("unclassified", 0), "on" if report.get("pieces") else "off",
                sum(n for k, n in v.items() if k in SKIPS), " ".join(f"{c}={cls[c]}" for c in CLASSES),
                tot["outside_session"], tot["left_out_r2"], report.get("reads", 0), report.get("elapsed_s", 0.0),
                report.get("stopped") or "end"))


def write_json(path, doc) -> None:
    """Atomically (temp + os.replace): this pass's own report / cursor, never a store."""
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_bytes(json.dumps(doc, sort_keys=True, separators=(",", ":")).encode("utf-8"))
    os.replace(tmp, p)


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m api.services.bars_lake_parity", description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("one", "run"):
        sp = sub.add_parser(name)
        if name == "one":
            sp.add_argument("ticker")
        else:
            sp.add_argument("--symbols", default="", help="comma list (default: every symbol of the days' digests)")
            sp.add_argument("--state", default="", help="resume cursor file (this pass's own)")
        sp.add_argument("--db", default=os.path.join(os.environ.get("DATA_DIR", "/data"), "bars.db"))
        sp.add_argument("--lake", default="r2", help="'r2' (DATA_SYNC_* env) or a local folder laid out like the bucket")
        sp.add_argument("--bucket", default=DEFAULT_BUCKET)
        sp.add_argument("--prefix", default=DEFAULT_PREFIX)
        sp.add_argument("--days", required=True, help="YYYY-MM-DD[..YYYY-MM-DD][,...] (weekdays)")
        sp.add_argument("--tfs", default=",".join(TFS))
        sp.add_argument("--max-cells", type=int, default=MAX_CELLS)
        sp.add_argument("--max-reads", type=int, default=MAX_READS)
        sp.add_argument("--budget-s", type=float, default=BUDGET_S)
        sp.add_argument("--out", default="", help="the JSON report (default: stdout)")
        sp.add_argument("--any-hour", action="store_true", help="allow a run inside 04:00-20:00 ET on a weekday")
    a = ap.parse_args(argv)
    if not a.any_hour and not off_hours():
        print("[lake-parity] refused: inside 04:00-20:00 ET on a weekday (pass --any-hour to override)", file=sys.stderr)
        return 3
    lake = (r2_lake(a.bucket, a.prefix, max_reads=a.max_reads) if a.lake == "r2"
            else dir_lake(a.lake, max_reads=a.max_reads))
    syms = [a.ticker.upper()] if a.cmd == "one" else [s.strip().upper() for s in a.symbols.split(",") if s.strip()]
    key = {"days": a.days, "tfs": a.tfs, "symbols": a.symbols if a.cmd == "run" else a.ticker}
    start = 0
    state = getattr(a, "state", "")
    if state and Path(state).is_file():
        prev = json.loads(Path(state).read_text("utf-8"))
        if prev.get("key") == key and isinstance(prev.get("next"), int):
            start = prev["next"]
    why = lake.preflight()
    if why:
        print(f"[lake-parity] refused: {why}", file=sys.stderr)
        return 4
    conn = open_store(a.db)
    try:
        rep = run(conn, lake, parse_days(a.days), symbols=syms or None, tfs=[t for t in a.tfs.split(",") if t],
                  max_cells=a.max_cells, budget_s=a.budget_s, start_at=start, log=print)
    finally:
        conn.close()
    if state:
        write_json(state, {"key": key, "next": rep["next"]})
    if a.out:
        write_json(a.out, rep)
    else:
        print(json.dumps(rep, sort_keys=True, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
