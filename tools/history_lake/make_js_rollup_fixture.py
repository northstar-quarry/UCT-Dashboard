"""Write the fixture that pins the device's split-adjusted 30m / 60m / 60e volume to bars-api's rule (2026-12-22).

    python tools/history_lake/make_js_rollup_fixture.py

Output: app/src/data/historyLake/__fixtures__/rollup.json -- one SYNTHETIC symbol (seeded; no vendor data: the repo is
public) folded by the lake's own builder (build.py, so its 30 / 60 / 60e volumes are server_volume.py's: the sum of the
15m bars' RAW whole shares) over five days, its index with a split table, and the volume bars-api serves for every bar:

    15m              int(v15 * f)                      (Massive `adjusted=true`, stored by `_safe_volume`)
    30m / 60m / 60e  sum of int(v15 * f) over the bucket  (`_aggregate_buckets` / `_session_resample_hourly` of those)

`old` is what the device drew before (int(f * raw lake volume): adjust.js then historyFeed lakeBar), kept so the JS rails
can show the fixture tells the two rules apart. tests/test_history_lake_rollup_fixture.py proves `expected` IS bars-api's
functions' answer on the fixture's 15m and that this script writes the same file twice; source.rollup.test.js serves the
pieces as the edge does and must draw `expected`. The days: 2022-06-14 (whole shares) and 2026-03-10 before both splits
(f = 0.1 * 3, a compound that is not a whole number), 2026-07-15 between them (f = 3), and 2026-11-10 / 2026-11-27 (a
13:00 close) after both (f = 1: the control, never touched).
"""
from __future__ import annotations

import base64
import gzip
import json
import random
import sys
import tempfile
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import bucketing  # noqa: E402
import build  # noqa: E402
import factors  # noqa: E402
import piece  # noqa: E402

OUT = HERE.parents[1] / "app" / "src" / "data" / "historyLake" / "__fixtures__" / "rollup.json"
ET = ZoneInfo("America/New_York")
SYMBOL = "RLUP"
SPLITS = [["2026-06-01", 0.1], ["2026-09-01", 3.0]]
DAYS = (date(2022, 6, 14), date(2026, 3, 10), date(2026, 7, 15), date(2026, 11, 10), date(2026, 11, 27))
SERIES = ("15", "30", "60", "60e")
HEADER = "ticker,volume,open,close,high,low,window_start,transactions\n"


def _ts(day: date, h: int, m: int) -> int:
    return int(datetime(day.year, day.month, day.day, h, m, tzinfo=ET).timestamp())


def _raw(root: Path, rng: random.Random) -> None:
    for day in DAYS:
        fractional = day >= date(2026, 2, 23)          # the vendor's first fractional volumes
        p = root / f"{day.year}" / f"{day.isoformat()}.csv.gz"
        p.parent.mkdir(parents=True, exist_ok=True)
        with gzip.open(p, "wt", encoding="ascii", newline="") as f:
            f.write(HEADER)
            for m in range(4 * 60, 20 * 60):
                if rng.random() > 0.7:
                    continue
                o, c = 4.0 + rng.randint(-50, 50) / 100, 4.0 + rng.randint(-50, 50) / 100
                v = rng.randint(1, 9000) + (rng.randint(1, 999999) / 1e6 if fractional and rng.random() < 0.6 else 0)
                f.write(f"{SYMBOL},{v:.6f},{o:.2f},{c:.2f},{max(o, c) + 0.05:.2f},{min(o, c) - 0.05:.2f},"
                        f"{_ts(day, m // 60, m % 60) * 10**9},{rng.randint(1, 50)}\n")


def server_volumes(fifteen: dict, series: str) -> dict:
    """bars-api's volume of every `series` bar from the lake's RAW 15m volumes {t: v} (the rule in this module's
    docstring, written out plainly; the Python rail proves it equal to bars-api's own functions)."""
    stored = {t: int(v * factors.factor_for_date(SPLITS, _iso(t))) for t, v in fifteen.items()}
    if series == "15":
        return stored
    out: dict = {}
    for day in sorted({_iso(t) for t in stored}):
        ts = np.array(sorted(t for t in stored if _iso(t) == day), dtype=np.int64)
        for t, b in zip(ts.tolist(), bucketing.series_bucket_starts(ts, series, day).tolist()):
            out[int(b)] = out.get(int(b), 0) + stored[t]
    return out


def _iso(t: int) -> str:
    return datetime.fromtimestamp(int(t), ET).date().isoformat()


def build_fixture() -> dict:
    rng = random.Random(20261222)
    with tempfile.TemporaryDirectory() as tmp:
        raw, out = Path(tmp) / "raw", Path(tmp) / "out"
        _raw(raw, rng)
        build.Builder(raw, out, quality=5, log=lambda *_: None).run(",".join(d.isoformat() for d in DAYS))
        index = {"v": piece.FORMAT_VERSION, "symbol": SYMBOL, "series": {}, "splits": SPLITS}
        pieces, lake = [], {}
        for series in SERIES:
            lake[series] = {}
            for period in sorted({piece.period_of(series, d) for d in DAYS}):
                data = (out / piece.piece_relpath(series, SYMBOL, period)).read_bytes()
                dec = piece.decode_piece(data)
                hd = dec["header"]
                index["series"].setdefault(series, {})[period] = {
                    "bars": hd["bars"], "bytes": len(data), "crc": hd["crc"], "first": hd["first"], "last": hd["last"],
                    "off": 0}
                pieces.append({"relpath": piece.piece_relpath(series, SYMBOL, period), "series": series,
                               "period": period, "b64": base64.b64encode(data).decode("ascii")})
                fl = piece.bars_to_floats(dec)
                lake[series].update({int(t): float(v) for t, v in zip(dec["t"], fl["v"])})
    expected, old, factor = {}, {}, {}
    for series in SERIES:
        expected[series] = {str(t): v for t, v in sorted(server_volumes(lake["15"], series).items())}
        assert sorted(expected[series]) == sorted(str(t) for t in lake[series]), series   # the same buckets
        old[series] = {str(t): int(v * factors.factor_for_date(SPLITS, _iso(t))) for t, v in sorted(lake[series].items())}
        factor[series] = {str(t): factors.factor_for_date(SPLITS, _iso(t)) for t in sorted(lake[series])}
    return {"note": "Synthetic bars. Generated by tools/history_lake/make_js_rollup_fixture.py; do not edit.",
            "symbol": SYMBOL, "index_relpath": piece.index_relpath(SYMBOL), "index": index, "pieces": pieces,
            "raw_v": {s: {str(t): v for t, v in sorted(lake[s].items())} for s in SERIES},
            "expected": expected, "old": old, "factor": factor}


def render() -> str:
    return json.dumps(build_fixture(), sort_keys=True, separators=(",", ":"), ensure_ascii=True) + "\n"


if __name__ == "__main__":
    OUT.parent.mkdir(parents=True, exist_ok=True)
    text = render()
    tmp = OUT.with_suffix(".json.tmp")
    tmp.write_text(text, encoding="ascii", newline="\n")
    tmp.replace(OUT)
    print(f"wrote {OUT} ({len(text):,} bytes)")
