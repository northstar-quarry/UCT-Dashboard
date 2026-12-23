"""ONE INTRADAY TRUTH: the vendor's 1-minute bars resampled under the measured rules R1-R6 (2026-12-22).

WHY. The design (`intraday-truth-plan-1222`, section 3) makes the vendor's own 1-minute day files (the history lake's
input) the ARBITER of every intraday timeframe of a SETTLED day: bars-api's tier store, the worker store and the device
packs converge to it. PR0 (`tools/intraday_truth_parity.py`, #6035) measured that arbiter against the vendor's own
aggregate REST bars on 295 ticker-days: once the six rules below are applied the resample equals the vendor's bars on
100% of buckets and every field, for 1m / 5m / 15m / 30m / 60m. This module is THE ONE COPY of those rules. The lake
build (`day_digest.py`, `build.py`) and bars-api's parity pass (PR2) import it; nothing restates them.

THE RULES (every function below names the one it implements):

  R1 session      keep only bars starting in [04:00, close + 4 h) on their own ET date (`bucketing.SESSION_RULE`): the
                  vendor's overnight session (filed with the day from 2026-12-07) is never arbitrated.
  R2 early close  on a 13:00-close day no bucket overlapping [13:00, 16:00) is arbitrable: bars-api REBUILDS those
                  buckets from trades, not from the vendor's aggregates (`bars_vendor_check`: "no bar of a half day's
                  13:01 to 16:00 ET"), so the minutes cannot arbitrate them. (Not because the files lack them: the
                  2024-11-29 / 2025-12-24 files hold no minute 13:01-15:59, but 2026-11-27's holds 50,954.) Such
                  buckets are LEFT OUT: never a junk delete, never a hole fill; only coverage is lost.
  R3 settled      a day is arbitrable only once at least one full session has followed it: the vendor re-rounds the
                  newest day's REST prices to 4 decimals about a session later. Proven by the vendor's file of a LATER
                  day existing (it is posted after that later session ended), so no holiday list is needed.
  R4 D / W / M    never from minutes (the vendor's day bar is another product: official close, odd lots). Refused here.
  R5 price grain  a 4-decimal price is DECIMAL HALF-UP on the 1e-6 integer, `(x + 50) // 100` (units of 1e-4). NOT
                  Python's `round(x / 1e6, 4)`, which rounds the binary float and gives the lower value on many sub-$1
                  half-ticks (0.70005 -> 0.7000; the vendor's settled bar says 0.7001): the i2 mechanism.
  R6 volume       1 / 5 / 15: the EXACT sum of the minutes' (fractional) volumes truncated ONCE to whole shares (the
                  vendor's 5m / 15m bars, and bars-api, agree). 30 / 60 / 60e: BARS-API'S SERVED RULE, the sum of the
                  bucket's 15m bars' WHOLE shares (`server_volume.py` rule 1, #5357: the lake and the devices already
                  follow it, and bars-api cannot follow any other from its stored whole-share 15m). That is the single
                  authority (decided 2026-12-22). The vendor's own 30m / 60m truncate the exact sum once (PR0: 99.94% /
                  99.90%); the digest carries that sum beside the authority's, for information only.

UNITS. Rows are int64 [t, o, h, l, c, v, n]: t epoch seconds (bar start), prices and volume exact integers at 1e-6
(piece.WORK_SCALE, `build.read_day`'s columns), n the trade count. A bar AT THE GRAIN is int64 [t, o4, h4, l4, c4, vw]:
prices in units of 1e-4 (R5), volume in whole shares (R6). Integers on both sides, so a digest is exact and the same in
any language (app/src/data/deviceStore/truthPrice.cases.json holds the R5 cases both test suites read).

SPLITS. The day files and the lake pieces are RAW. A bar on a split-adjusted basis (bars-api's `adjusted=true`) is
`grain(bar, factor)`: prices divided by the cumulative factor f and volume multiplied by it EXACTLY (fractions, no float),
then R5 / R6 once; a 30 / 60 / 60e volume is the sum of trunc(f x v15) of its 15m parts. The digest is written raw
(factor 1); a comparer applies the factor of the day it reads.
"""
from __future__ import annotations

from fractions import Fraction
from typing import Iterable, Sequence, Union

import numpy as np

try:
    from . import bucketing
except ImportError:  # script mode (build.py / cloud_daily.py put tools/history_lake on sys.path)
    import bucketing  # type: ignore[no-redef]

SCALE = 10 ** 6                       # piece.WORK_SCALE: the minutes' price and volume integers
PRICE_STEP = 100                      # 1e-6 -> 1e-4
#: the series the arbiter answers for (R4: no D / W / M). 60 = bars-api's rth grid (09:30-anchored), 60e = clock hours.
SERIES = ("1", "5", "15", "30", "60", "60e")
#: R6: the series whose volume is the sum of their 15m parts' whole shares (bars-api's served rule, server_volume.ROLLED)
ROLLED = ("30", "60", "60e")
PARTS = "15"
REFUSED = ("D", "W", "M", "1d", "1w", "1M")

Factor = Union[int, Fraction]


class TruthError(ValueError):
    pass


def _check_series(series: str) -> None:
    if series in REFUSED:
        raise TruthError(f"R4: series {series!r} is never derived from minutes (the vendor's day bar is the truth)")
    if series not in SERIES:
        raise TruthError(f"unknown series {series!r}")


# ── R5 / R6: the grain ─────────────────────────────────────────────────────────────────────────────────────────────

def price4(x):
    """R5. A 1e-6 integer price (or an int64 array of them) as a 4-decimal price in units of 1e-4, decimal half-up."""
    if isinstance(x, np.ndarray):
        return (x.astype(np.int64) + PRICE_STEP // 2) // PRICE_STEP
    return (int(x) + PRICE_STEP // 2) // PRICE_STEP


def price4_float(x) -> float:
    """R5, as the 4-decimal float a server row carries (`price4(x) / 1e4`; exact for display, never for hashing)."""
    return price4(x) / 10 ** 4


def volume_whole(v):
    """R6. An exact 1e-6 volume sum (or an array) truncated ONCE to whole shares."""
    if isinstance(v, np.ndarray):
        return v.astype(np.int64) // SCALE
    return int(v) // SCALE


def _adjusted_price4(x: int, f: Fraction) -> int:
    """R5 on a split-adjusted price: raw / f, half-up at 1e-4, exactly."""
    q = Fraction(int(x), SCALE * f) * 10 ** 4
    return int((q + Fraction(1, 2)).__floor__())


def grain(bars: np.ndarray, factor: Factor = 1) -> np.ndarray:
    """Bars [t, o, h, l, c, v, (n)] at 1e-6 -> int64 [t, o4, h4, l4, c4, vw] at the grain (R5, R6). `factor`: the
    cumulative split factor of the bars' day (raw / f = adjusted price, raw * f = adjusted volume), applied exactly
    BEFORE the one rounding of each field. Factor 1 (raw, the digest) is vectorized."""
    b = np.asarray(bars, dtype=np.int64)
    b = b.reshape(1, -1) if b.ndim == 1 else b
    out = np.empty((b.shape[0], 6), dtype=np.int64)
    out[:, 0] = b[:, 0]
    f = Fraction(factor)
    if f == 1:
        out[:, 1:5] = price4(b[:, 1:5])
        out[:, 5] = volume_whole(b[:, 5])
        return out
    if f <= 0:
        raise TruthError(f"split factor must be positive, not {factor!r}")
    for i in range(b.shape[0]):
        for j in range(1, 5):
            out[i, j] = _adjusted_price4(int(b[i, j]), f)
        out[i, 5] = int((Fraction(int(b[i, 5]), SCALE) * f).__floor__())
    return out


# ── R1: the session; the resample ──────────────────────────────────────────────────────────────────────────────────

def session_minutes(rows: np.ndarray, day: str) -> np.ndarray:
    """R1. One ticker's minutes kept by the arbiter: those starting on ET date `day` inside its extended session
    (04:00 to close + 4 h), time-ordered; a duplicate minute keeps its LAST row (as `build.read_day`)."""
    r = np.asarray(rows, dtype=np.int64).reshape(-1, 7)
    if r.shape[0] == 0:
        return r.copy()
    ctx = bucketing.day_context(bucketing.to_ymd(day))
    keep = (r[:, 0] >= ctx.mid0) & (r[:, 0] < ctx.mid1) & bucketing.inside_session(r[:, 0]) & (r[:, 0] % 60 == 0)
    r = r[keep]
    order = np.argsort(r[:, 0], kind="stable")
    r = r[order]
    if r.shape[0] > 1:
        last = np.ones(r.shape[0], dtype=bool)
        last[:-1] = r[1:, 0] != r[:-1, 0]
        r = r[last]
    return r


def resample(rows: np.ndarray, series: str, day: str) -> np.ndarray:
    """One ticker's session minutes of ET date `day` (int64 [t, o, h, l, c, v, n] at 1e-6, time-ordered, R1 applied:
    `session_minutes`) as bars of `series`: O first, H max, L min, C last, V and N summed exactly. Equal to
    `build.aggregate` bar for bar (pinned by tests/test_history_lake_intraday_truth.py)."""
    _check_series(series)
    rows = np.asarray(rows, dtype=np.int64).reshape(-1, 7)
    if series == "1" or rows.shape[0] == 0:
        return rows.copy()
    b = np.asarray(bucketing.series_bucket_starts(rows[:, 0], series, day), dtype=np.int64)
    first = np.flatnonzero(np.concatenate(([True], b[1:] != b[:-1])))
    last = np.append(first[1:], rows.shape[0]) - 1
    out = np.empty((first.size, 7), dtype=np.int64)
    out[:, 0] = b[first]
    out[:, 1] = rows[first, 1]
    out[:, 2] = np.maximum.reduceat(rows[:, 2], first)
    out[:, 3] = np.minimum.reduceat(rows[:, 3], first)
    out[:, 4] = rows[last, 4]
    out[:, 5] = np.add.reduceat(rows[:, 5], first)
    out[:, 6] = np.add.reduceat(rows[:, 6], first)
    return out


# ── R2: early close ────────────────────────────────────────────────────────────────────────────────────────────────

def is_early_close(day: str) -> bool:
    return bucketing.rth_close_minute(day) == bucketing.EARLY_CLOSE_MIN


def arbitrable(starts, series: str, day: str) -> np.ndarray:
    """R2. One bool per bucket start of `series` on ET date `day`: False for a bucket of a 13:00-close day whose span
    [start, end) overlaps [13:00, 16:00) (the bucket's own end: the rth 60m grid ends its 12:30 bucket at the 13:00
    close, so that bucket is arbitrable). True on every other day."""
    _check_series(series)
    ts = np.asarray(starts, dtype=np.int64)
    if ts.size == 0 or not is_early_close(day):
        return np.ones(ts.shape, dtype=bool)
    tf, grid = bucketing.SERIES[series]
    s, e = bucketing.bucket_bounds(ts, tf, grid, day)
    ctx = bucketing.day_context(bucketing.to_ymd(day))
    lo = int(bucketing._wall_to_ts(np.array([bucketing.EARLY_CLOSE_MIN]), ctx)[0])
    hi = int(bucketing._wall_to_ts(np.array([bucketing.RTH_CLOSE_MIN]), ctx)[0])
    return ~((np.asarray(s) < hi) & (np.asarray(e) > lo))


# ── R3: settled ────────────────────────────────────────────────────────────────────────────────────────────────────

def is_settled(day: str, file_days: Iterable[str]) -> bool:
    """R3. Day `day` is settled once the vendor has posted the day file of a LATER trading day (`file_days`: the days
    the vendor's listing or the build ledger holds): that file exists only after a full later session ended."""
    return any(d > day for d in file_days)


# ── the arbiter's bars of one ticker-day ───────────────────────────────────────────────────────────────────────────

def truth_bars(rows: np.ndarray, series: str, day: str, factor: Factor = 1) -> np.ndarray:
    """R1 + R2 + R5 + R6: one ticker's minutes of `day` -> the arbiter's bars of `series` at the grain, int64
    [t, o4, h4, l4, c4, vw], the R2-left-out buckets dropped. R3 is the caller's (`is_settled`): a day's bars are the
    same whenever they are computed; whether they may be COMPARED yet is a question about the day."""
    minutes = session_minutes(rows, day)
    bars = resample(minutes, series, day)
    if bars.shape[0] == 0:
        return np.zeros((0, 6), dtype=np.int64)
    bars = bars[arbitrable(bars[:, 0], series, day)]
    out = grain(bars, factor)
    if series in ROLLED:
        whole = rolled_volume(minutes, series, day, factor)
        out[:, 5] = [whole[int(t)] for t in out[:, 0]]
    return out


def rolled_volume(minutes: np.ndarray, series: str, day: str, factor: Factor = 1) -> dict:
    """R6 for 30 / 60 / 60e: {bucket start: the sum over the bucket's 15m parts of each part's whole shares} (times the
    split factor exactly, then truncated per part). bars-api's served rule; equal to `server_volume.apply` (pinned by
    tests/test_history_lake_intraday_truth.py)."""
    if series not in ROLLED:
        raise TruthError(f"series {series!r} is not rolled up from 15m")
    parts = resample(minutes, PARTS, day)
    out: dict = {}
    if parts.shape[0] == 0:
        return out
    starts = bucketing.series_bucket_starts(parts[:, 0], series, day)
    f = Fraction(factor)
    for b, v in zip(np.asarray(starts).tolist(), parts[:, 5].tolist()):
        w = int(v) // SCALE if f == 1 else int((Fraction(int(v), SCALE) * f).__floor__())
        out[int(b)] = out.get(int(b), 0) + w
    return out


def grain_case(x: int) -> dict:
    """One R5 case as the shared cases file holds it: {raw (1e-6 int), halfup (1e-4 int), python_round (1e-4 int)}."""
    return {"raw": int(x), "halfup": price4(int(x)), "python_round": int(round(round(int(x) / SCALE, 4) * 10 ** 4))}


def as_rows(bars: Sequence[Sequence[int]]) -> np.ndarray:
    return np.asarray(bars, dtype=np.int64).reshape(-1, 7)


__all__ = ["SCALE", "SERIES", "ROLLED", "TruthError", "rolled_volume", "price4", "price4_float", "volume_whole", "grain", "session_minutes",
           "resample", "is_early_close", "arbitrable", "is_settled", "truth_bars", "grain_case", "as_rows"]
