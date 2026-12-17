"""The bars and answers `bar.ta.candles()` (the JavaScript lane) is held to: UCT's own candle catalogue, bar for bar.

    python tools/js_candle_parity_fixture.py --write     # search for series that reach the most patterns, write the fixture
    python tools/js_candle_parity_fixture.py --check     # the fixture's answers are the catalogue's answers today (exit 1 if not)

The fixture (`app/src/components/chart/engine/jsLane/candleParity.fixture.json`) holds a few short series of made-up bars
and, per bar, what `uct_candles.single_candle` says of the history up to it: [type, matches, trend]. The JavaScript test
(`jsLaneCandles.test.js`) runs the same bars through the sandbox; `tests/test_js_candles.py` runs `--check`. So a change to
either side that moves one bar's answer fails a test, and neither side is the other's copy.

The bars are generated, never market data: a seeded walk with the motifs the patterns are made of (gaps, dojis, full-body
bars, inside bars, equal highs, lows and closes, three-bar runs), searched for the series that between them reach the most
patterns.
"""
from __future__ import annotations

import argparse
import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import conftest  # noqa: E402,F401 -- the census and the tripwire, before any api.* import (every *_DB_PATH -> a sandbox)
from api.services.chart_iq.engine.uct_candles import candle_catalog as cat  # noqa: E402
from api.services.chart_iq.engine.uct_candles import candles  # noqa: E402

FIXTURE = ROOT / "app/src/components/chart/engine/jsLane/candleParity.fixture.json"
SERIES_LEN = 140
CANDIDATES = 6000
KEEP_AT_MOST = 22
TIMES = 4


def _r2(x: float) -> float:
    return round(x + 1e-9, 2)


def series(seed: int, n: int = SERIES_LEN) -> list:
    """One made-up series: [[o, h, l, c], ...], prices in cents."""
    rnd = random.Random(seed)
    price = rnd.choice([4.0, 18.0, 55.0, 140.0, 0.6])
    vol = price * rnd.choice([0.008, 0.015, 0.03])
    drift = 0.0
    out: list = []
    run = 0            # bars left in a forced three-bar run, signed
    for i in range(n):
        if i % rnd.choice([9, 14, 23]) == 0:
            drift = rnd.choice([-1.2, -0.7, 0.0, 0.7, 1.2]) * vol * 0.5
        prev = out[-1] if out else None
        o = price
        kind = rnd.random()
        if prev is not None and kind < 0.16:                     # a gap away from the bar before, wicks included
            up = rnd.random() < 0.5
            o = prev[1] + rnd.uniform(0.2, 1.5) * vol if up else prev[2] - rnd.uniform(0.2, 1.5) * vol
        elif prev is not None and kind < 0.24:                   # opens where the bar before opened or closed
            o = prev[0] if rnd.random() < 0.5 else prev[3]
        elif prev is not None and kind < 0.34:                   # opens inside the body before
            lo_b, hi_b = sorted((prev[0], prev[3]))
            o = rnd.uniform(lo_b, hi_b)
        body = rnd.gauss(drift, vol)
        shape = rnd.random()
        if run:
            body = abs(rnd.gauss(vol * 1.6, vol * 0.3)) * (1 if run > 0 else -1)
            lo_b, hi_b = sorted((prev[0], prev[3]))
            o = rnd.uniform(lo_b, hi_b) if rnd.random() < 0.7 else prev[3]
            run += -1 if run > 0 else 1
        elif shape < 0.05:
            run = rnd.choice([2, -2])
            body = abs(rnd.gauss(vol * 1.6, vol * 0.3)) * (1 if run > 0 else -1)
        elif shape < 0.17:
            body = rnd.choice([0.0, 0.0, 0.01, -0.01]) if price >= 1 else 0.0           # a doji
        elif shape < 0.27:
            body *= 2.4                                                                    # a long body
        elif shape < 0.37:
            body *= 0.25                                                                   # a small body
        c = max(0.05, o + body)
        top, bot = max(o, c), min(o, c)
        wick = rnd.random()
        if wick < 0.16:
            hi, lo = top, bot                                                              # no wicks at all
        elif wick < 0.26:
            hi, lo = top, bot - abs(rnd.gauss(vol * 1.6, vol * 0.4))                       # a long lower wick only
        elif wick < 0.36:
            hi, lo = top + abs(rnd.gauss(vol * 1.6, vol * 0.4)), bot                       # a long upper wick only
        else:
            hi, lo = top + abs(rnd.gauss(0, vol * 0.5)), bot - abs(rnd.gauss(0, vol * 0.5))
        if prev is not None:
            same = rnd.random()
            if same < 0.07 and prev[1] >= top:
                hi = prev[1]                                                               # the same high
            elif same < 0.14 and prev[2] <= bot:
                lo = prev[2]                                                               # the same low
            elif same < 0.19 and prev[2] < prev[3] < prev[1]:
                c = prev[3]                                                                # the same close
                top, bot = max(o, c), min(o, c)
                hi, lo = max(hi, top), min(lo, bot)
            elif same < 0.30:                                                              # inside the bar before
                hi, lo = min(hi, prev[1] - 0.01), max(lo, prev[2] + 0.01)
                o, c = min(max(o, lo), hi), min(max(c, lo), hi)
        o, hi, lo, c = _r2(o), _r2(hi), _r2(lo), _r2(c)
        hi, lo = max(hi, o, c), max(0.01, min(lo, o, c))
        out.append([o, hi, lo, c])
        price = c
    return out


def answers(bars: list) -> list:
    """Per bar: [type, [every match], trend], or None where the catalogue names nothing."""
    rows, hist = [], []
    for o, h, l, c in bars:
        hist.append({"o": o, "h": h, "l": l, "c": c, "v": 1000})
        got = candles.single_candle(hist)
        if got["candle_type"] in (None, "none"):
            rows.append(None)
        else:
            rows.append([got["candle_type"], cat.decode_matches(got["candle_matches"]), got["candle_trend"]])
    return rows


def reached(rows: list) -> dict:
    """How many bars carry each pattern."""
    seen: dict = {}
    for row in rows:
        for k in (row[1] if row else ()):
            seen[k] = seen.get(k, 0) + 1
    return seen


def build() -> dict:
    """The series that between them show every reachable pattern on at least TIMES bars: one sighting says a pattern can be
    reached, several say its edges are tried (a rule's threshold moved a little changes some bar's answer)."""
    pool = []
    for seed in range(1, CANDIDATES + 1):
        bars = series(seed)
        rows = answers(bars)
        pool.append((seed, bars, rows, reached(rows)))
    have: dict = {}
    kept = []
    gain = lambda item: sum(min(TIMES, have.get(k, 0) + n) - min(TIMES, have.get(k, 0)) for k, n in item[3].items())  # noqa: E731
    while len(kept) < KEEP_AT_MOST:
        best = max((item for item in pool if item not in kept), key=lambda item: (gain(item), -item[0]))
        if not gain(best):
            break
        kept.append(best)
        for k, n in best[3].items():
            have[k] = have.get(k, 0) + n
    kept.sort(key=lambda item: item[0])
    every = set(cat.BY_KEY)
    return {
        "about": "generated by tools/js_candle_parity_fixture.py --write; never edited by hand",
        "reached": sorted(set(have) & every),
        "never_reached": sorted(every - set(have)),
        "series": [{"seed": seed, "bars": bars, "answers": rows} for seed, bars, rows, _ in kept],
    }


def check() -> list:
    doc = json.loads(FIXTURE.read_text(encoding="utf-8"))
    wrong = []
    for item in doc["series"]:
        now = answers(item["bars"])
        for i, (was, is_) in enumerate(zip(item["answers"], now)):
            if was != is_:
                wrong.append(f"seed {item['seed']} bar {i}: fixture {was} catalogue {is_}")
        if len(now) != len(item["answers"]):
            wrong.append(f"seed {item['seed']}: {len(item['answers'])} answers for {len(now)} bars")
    have = set().union(*(set(reached(item["answers"])) for item in doc["series"])) & set(cat.BY_KEY)
    if sorted(have) != doc["reached"]:
        wrong.append("the fixture's `reached` list is not what its answers reach")
    return wrong


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args()
    if a.write:
        doc = build()
        tmp = FIXTURE.with_suffix(".tmp")
        tmp.write_text(json.dumps(doc, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")
        tmp.replace(FIXTURE)
        print(f"{len(doc['series'])} series, {sum(len(s['bars']) for s in doc['series'])} bars, "
              f"{len(doc['reached'])} of {len(cat.BY_KEY)} patterns reached; never: {doc['never_reached']}")
        return 0
    wrong = check()
    for w in wrong[:20]:
        print(w)
    print("fixture matches the catalogue" if not wrong else f"{len(wrong)} difference(s)")
    return 1 if wrong else 0


if __name__ == "__main__":
    raise SystemExit(main())
