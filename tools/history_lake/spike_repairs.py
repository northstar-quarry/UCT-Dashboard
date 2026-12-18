"""THE LAKE CARRIES BARS-API'S SPIKE REPAIRS (2026-12-18).

WHY. The lake is the vendor's minute files aggregated; bars-api repairs a stored bar whose wick came from a print
the live fold never counts (`api/services/spike_repair.py`: the bar's trades re-read, the pinned condition codes
left out). The lake had no such step, so on 2026-12-14 (a market-wide bad print at 10:09 / 10:11 ET, 1,270 tickers
repaired; the 5m 10:10 low of GEV 684.656 where bars-api has 713.82, of SPY 705.0079 vs 709.2694) a chart drew the
lake's wick first and bars-api's answer replaced it about a second later: a wrong first paint, then a full redraw.

ONE AUTHORITY. The lake never re-judges a bar. It reads bars-api's OWN repair output, the object `spike_share`
publishes to R2 for every repaired ET day (`spike-repaired/<yyyymmdd>.json.gz`: for every ticker the repair
changed, the rows at its repaired keys, 1m / 5m (15m on a day without 5m), and the 15m / 30m / 60m buckets holding
them, as bars-api stores them), and lays it over the day's aggregated bars at build time by the worker's rule
(`spike_share._plan` / `overlay`):
  * only the HIGH and LOW move, over the lake's own open and close (`_hl_over`: never inside the body); open,
    close, volume and transactions stay the lake's;
  * only where bars-api's open and close equal the lake's within BASIS_TOL (another split basis, a row bars-api
    took from another source: left as it is and counted, `basis`); never a bar the lake does not hold (`missing`);
  * the object's RELEASED rows (an undo on bars-api) first, its current rows over them.
Series: 1 5 15 30 60 take bars-api's rows of the same tf (the lake's 60 is bars-api's 60, the 09:30 grid).
60e has no stored twin: bars-api serves 60m extended by rolling ITS 15m up into ET clock hours on read
(`api/routers/bars.py` `_serve_eth_hourly`), so a 60e bar whose hour holds a 15m bar this step changed takes the
high / low of the lake's (repaired) 15m bars of that hour.

WHEN. `daily.py` / `cloud_daily.py` mirror the objects into a local folder (`fetch`, ETag-cached) and hand it to
`build.py --spike-repairs`. The build ledger records each folded day's object digest (`spike`); a held day whose
digest moved (bars-api repaired it later, re-repaired it, or undid a repair) is folded again (`daily.days_to_fold`
reason `repaired`). A run that cannot read the objects folds without them and plans no `repaired` day; the next run
that can folds those days again (their ledger digest is then wrong).
"""
from __future__ import annotations

import gzip
import hashlib
import json
import os
from pathlib import Path
from typing import Callable, Dict, Optional

import numpy as np

#: bars-api's object key (`api/services/spike_share.KEY`, pinned by tests/test_history_lake_spike_repairs.py)
KEY_PREFIX = "spike-repaired/"
#: bars-api's open and close must equal the lake's within this share (`spike_share.BASIS_TOL`, pinned)
BASIS_TOL = 0.005
#: the object versions whose shape this reads (v2: no digest, no released; v3: both)
VERSIONS = (2, 3)
#: lake series that take bars-api's rows of the same tf
SERVER_SERIES = ("1", "5", "15", "30", "60")
#: the lake series rolled up from the repaired 15m (bars-api serves it so)
ROLLUP_SERIES = {"60e": "15"}
PX = 1_000_000                      # the builder's price scale (build.read_day: integers at 1e-6)
ETAGS = "etags.json"


class SpikeError(ValueError):
    pass


def digest(obj: dict) -> Optional[str]:
    """The day's repair record: bars-api's own digest (`spike_share.day_object`: sha256 of the canonical JSON of
    {"tickers", "released"}), computed the same way for a v2 object that carries none. None: nothing repaired."""
    body = {"tickers": obj.get("tickers") or {}, "released": obj.get("released") or {}}
    if not body["tickers"] and not body["released"]:
        return None
    return hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":")).encode("ascii")).hexdigest()


def parse(raw: bytes, ymd: int) -> dict:
    """One object (gzip JSON as bars-api writes it), checked. Raises SpikeError."""
    try:
        obj = json.loads(gzip.decompress(raw))
    except (OSError, ValueError, EOFError) as e:
        raise SpikeError(f"{ymd}: unreadable ({type(e).__name__})") from e
    if not isinstance(obj, dict) or obj.get("v") not in VERSIONS or int(obj.get("ymd") or 0) != int(ymd) \
            or not isinstance(obj.get("tickers"), dict):
        raise SpikeError(f"{ymd}: not a spike-repair object this reads (v={obj.get('v') if isinstance(obj, dict) else None})")
    return obj


def day_map(obj: dict) -> Dict[str, Dict[str, Dict[int, list]]]:
    """{ticker: {tf: {t: [t, o, h, l, c, v]}}}: the released rows first, the current repair over them
    (`spike_share._overlay_map`)."""
    got: Dict[str, dict] = {}
    for part in ("released", "tickers"):
        for sym, e in ((obj or {}).get(part) or {}).items():
            for tf, rows in ((e or {}).get("rows") or {}).items():
                got.setdefault(str(sym), {}).setdefault(str(tf), {}).update({int(r[0]): r for r in rows})
    return got


def _ymd(day: str) -> int:
    return int(day.replace("-", ""))


class Repairs:
    """The objects in a local folder (`fetch`'s mirror): `<yyyymmdd>.json.gz`, parsed once."""

    def __init__(self, folder: Path):
        self.folder = Path(folder)
        if not self.folder.is_dir():
            raise SpikeError(f"{self.folder}: no such folder")
        self._objs: Dict[int, dict] = {}
        for p in sorted(self.folder.glob("*.json.gz")):
            stem = p.name[:-len(".json.gz")]
            if len(stem) == 8 and stem.isdigit():
                self._objs[int(stem)] = parse(p.read_bytes(), int(stem))

    def digest(self, day: str) -> Optional[str]:
        obj = self._objs.get(_ymd(day))
        return digest(obj) if obj is not None else None

    def map(self, day: str) -> dict:
        obj = self._objs.get(_ymd(day))
        return day_map(obj) if obj is not None and digest(obj) is not None else {}

    def digests(self) -> Dict[str, str]:
        """{'YYYY-MM-DD': digest} of every day with a repair."""
        out = {}
        for ymd, obj in self._objs.items():
            d = digest(obj)
            if d is not None:
                s = f"{ymd:08d}"
                out[f"{s[:4]}-{s[4:6]}-{s[6:]}"] = d
        return out


def new_stats() -> dict:
    return {"bars": {}, "unchanged": 0, "basis": 0, "missing": 0}


def _px(x) -> int:
    return int(round(float(x) * PX))


def _near(a: float, b: float) -> bool:
    """`spike_share._near(server, own)`: |a - b| <= BASIS_TOL x |b|."""
    return abs(a - b) <= BASIS_TOL * abs(b)


def overlay(series: str, rec: np.ndarray, offs: np.ndarray, pos: Dict[str, int], rep: dict, stats: dict) -> Dict[int, list]:
    """Lay bars-api's rows of `series` (a SERVER_SERIES id) over `rec` (one day's aggregated bars of that series,
    grouped by ticker: `offs`, `pos` = {ticker: group}) IN PLACE. {group: [t changed]}."""
    changed: Dict[int, list] = {}
    for sym, by_tf in rep.items():
        rows = by_tf.get(series)
        if not rows:
            continue
        i = pos.get(sym)
        if i is None:
            stats["missing"] += len(rows)
            continue
        lo, hi = int(offs[i]), int(offs[i + 1])
        ts = rec["t"][lo:hi]
        for t in sorted(rows):
            r = rows[t]
            j = int(np.searchsorted(ts, t))
            if j >= ts.size or int(ts[j]) != t:
                stats["missing"] += 1                       # never a bar the lake does not hold
                continue
            k = lo + j
            o, c = int(rec["o"][k]), int(rec["c"][k])
            if not (_near(float(r[1]) * PX, o) and _near(float(r[4]) * PX, c)):
                stats["basis"] += 1                         # another basis or source: left as it is
                continue
            nh, nl = max(_px(r[2]), o, c), min(_px(r[3]), o, c)
            if nh == int(rec["h"][k]) and nl == int(rec["l"][k]):
                stats["unchanged"] += 1
                continue
            rec["h"][k], rec["l"][k] = nh, nl
            changed.setdefault(i, []).append(int(t))
    n = sum(len(v) for v in changed.values())
    if n:
        stats["bars"][series] = stats["bars"].get(series, 0) + n
    return changed


def rollup(series: str, rec: np.ndarray, offs: np.ndarray, base: np.ndarray, base_offs: np.ndarray,
           changed: Dict[int, list], starts: Callable, stats: dict) -> None:
    """For a ROLLUP_SERIES id: every bar of `rec` whose bucket holds a `base` bar in `changed` takes the high / low of
    the base bars of its bucket (`starts(ts)`: the series' bucket starts of base bar starts), IN PLACE."""
    n = 0
    for i, ts_changed in changed.items():
        blo, bhi = int(base_offs[i]), int(base_offs[i + 1])
        bt = base["t"][blo:bhi]
        bucket = starts(bt)
        lo, hi = int(offs[i]), int(offs[i + 1])
        ts = rec["t"][lo:hi]
        for b in sorted({int(x) for x in starts(np.asarray(ts_changed, dtype=np.int64))}):
            j = int(np.searchsorted(ts, b))
            if j >= ts.size or int(ts[j]) != b:
                stats["missing"] += 1
                continue
            sel = bucket == b
            nh, nl = int(base["h"][blo:bhi][sel].max()), int(base["l"][blo:bhi][sel].min())
            k = lo + j
            if nh != int(rec["h"][k]) or nl != int(rec["l"][k]):
                rec["h"][k], rec["l"][k] = nh, nl
                n += 1
    if n:
        stats["bars"][series] = stats["bars"].get(series, 0) + n


# ── the mirror (daily.py, cloud_daily.py) ────────────────────────────────────────────────────────────────────

def fetch(s3, bucket: str, folder: Path, log: Callable[[str], None] = print) -> Dict[str, str]:
    """Mirror bars-api's objects into `folder` (only the ones whose ETag moved are read again; one gone from the
    bucket is removed here) and return {'YYYY-MM-DD': digest} of the days with a repair. Raises on any failure (a
    listing or read that failed, an object this cannot read): the caller then folds without repairs."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    try:
        etags = json.loads((folder / ETAGS).read_text(encoding="ascii"))
        if not isinstance(etags, dict):
            etags = {}
    except (OSError, ValueError):
        etags = {}
    listed: Dict[str, str] = {}
    kw = {"Bucket": bucket, "Prefix": KEY_PREFIX}
    while True:
        resp = s3.list_objects_v2(**kw)
        for o in resp.get("Contents") or ():
            name = o["Key"][len(KEY_PREFIX):]
            if name.endswith(".json.gz") and len(name) == 16 and name[:8].isdigit():
                listed[name] = str(o.get("ETag") or "")
        if not resp.get("IsTruncated"):
            break
        kw["ContinuationToken"] = resp["NextContinuationToken"]
    read = 0
    for name, tag in sorted(listed.items()):
        path = folder / name
        if tag and etags.get(name) == tag and path.exists():
            continue
        raw = s3.get_object(Bucket=bucket, Key=KEY_PREFIX + name)["Body"].read()
        parse(raw, int(name[:8]))                           # refuse what this cannot read before keeping it
        tmp = path.with_suffix(".tmp")
        tmp.write_bytes(raw)
        os.replace(tmp, path)
        etags[name] = tag
        read += 1
    for p in folder.glob("*.json.gz"):
        if p.name not in listed:
            p.unlink()
            etags.pop(p.name, None)
    etags = {k: v for k, v in etags.items() if k in listed}
    tmp = folder / (ETAGS + ".tmp")
    tmp.write_text(json.dumps(etags, sort_keys=True), encoding="ascii")
    os.replace(tmp, folder / ETAGS)
    got = Repairs(folder).digests()
    log(f"[spike-repairs] {len(listed)} objects ({read} read), {len(got)} days with repairs")
    return got
