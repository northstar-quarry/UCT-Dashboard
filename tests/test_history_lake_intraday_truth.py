"""One intraday truth, PR1: the arbiter's resample rules (tools/history_lake/intraday_truth.py) and the lake's day digest
(tools/history_lake/day_digest.py, build.py --digests).

Numbers only. The fixtures are the cases PR0 (#6035) measured: a 13:00 early-close day (R2), a sub-$1 half-tick (R5),
an overnight-session minute (R1), a split (the factor path of R5 / R6), fractional volumes (R6). The R5 cases are SHARED
with the device's suite (app/src/data/deviceStore/truthPrice.cases.json, truthPrice.test.js).
"""
import gzip
import json
import random
from datetime import date, datetime
from fractions import Fraction
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pytest

from tools.history_lake import build as BLD
from tools.history_lake import day_digest as DG
from tools.history_lake import intraday_truth as T

REPO = Path(__file__).resolve().parents[1]
CASES = json.loads((REPO / "app/src/data/deviceStore/truthPrice.cases.json").read_text("utf-8"))["cases"]
ET = ZoneInfo("America/New_York")
HEADER = "ticker,volume,open,close,high,low,window_start,transactions\n"
FULL, EARLY = "2026-12-10", "2026-11-27"           # a full day; a 13:00 close (bucketing.EARLY_CLOSE_YYYYMMDD)


def ts(day, h, m):
    d = date.fromisoformat(day)
    return int(datetime(d.year, d.month, d.day, h, m, tzinfo=ET).timestamp())


def minute(day, h, m, o, hi, lo, c, v, n=1):
    """A minute row at 1e-6 (prices and volume given in 1e-6 units)."""
    return [ts(day, h, m), o, hi, lo, c, v, n]


# ── R5: the shared cases ───────────────────────────────────────────────────────────────────────────────────────────

def test_r5_every_shared_case_is_half_up_on_the_integer():
    assert [T.price4(c["raw"]) for c in CASES] == [c["halfup"] for c in CASES]
    assert T.price4(np.array([c["raw"] for c in CASES], dtype=np.int64)).tolist() == [c["halfup"] for c in CASES]


def test_r5_the_python_round_column_is_the_server_s_own_rounding():
    from api.services import bars_fetch
    assert [int(round(bars_fetch._px(c["raw"] / 1e6) * 1e4)) for c in CASES] == [c["python_round"] for c in CASES]
    differ = [c["raw"] for c in CASES if c["halfup"] != c["python_round"]]
    assert 700050 in differ and 197850 in differ and 745250 in differ          # PR0's sub-$1 cases, DCGO, AVXL
    assert len(differ) >= 6


def test_r5_is_what_bars_api_stores_for_a_settled_half_tick():
    """The tier (bars-api's store, as /api/bars served it) holds the HALF-UP value of a settled sub-$1 half-tick, and
    Python's round of the float would have drawn the other one: R5 makes the lake paint what the tier paints."""
    tier = json.loads((REPO / "app/src/data/deviceStore/truthPrice.cases.json").read_text("utf-8"))["tier"]
    assert len(tier) >= 3
    for c in tier:
        assert c["raw"] % 100 == 50, c                                    # a half-tick on the 1e-6 integer
        assert T.price4(c["raw"]) == c["tier"], c
        assert int(round(round(c["raw"] / 1e6, 4) * 1e4)) != c["tier"], c  # the float's round is the wrong side


def test_r5_the_cases_file_is_what_the_module_generates():
    assert [dict(T.grain_case(c["raw"]), why=c["why"]) for c in CASES] == CASES


# ── R1: the session ────────────────────────────────────────────────────────────────────────────────────────────────

def test_r1_overnight_and_after_hours_minutes_are_never_arbitrated():
    day = "2026-12-08"                                             # an overnight-session file (from 2026-12-07)
    inside = [minute(day, 4, 0, 10_000_000, 10_100_000, 9_900_000, 10_050_000, 5_000_000),
              minute(day, 9, 30, 10_050_000, 10_200_000, 10_000_000, 10_100_000, 7_500_000),
              minute(day, 19, 59, 10_100_000, 10_100_000, 10_100_000, 10_100_000, 1_000_000)]
    outside = [[ts("2026-12-07", 20, 30), 1, 99_000_000, 1, 1, 9_000_000, 1],     # the evening before (overnight)
               minute(day, 2, 0, 1, 99_000_000, 1, 1, 9_000_000),                 # 00:00-03:59 of the day
               minute(day, 3, 59, 1, 99_000_000, 1, 1, 9_000_000),
               minute(day, 20, 0, 1, 99_000_000, 1, 1, 9_000_000)]                # close + 4 h
    rows = T.as_rows(outside[:2] + inside + outside[2:])
    assert T.session_minutes(rows, day).tolist() == inside
    for series in T.SERIES:
        assert T.truth_bars(rows, series, day).tolist() == T.truth_bars(T.as_rows(inside), series, day).tolist()
    assert T.truth_bars(rows, "60e", day)[:, 0].tolist() == [ts(day, 4, 0), ts(day, 9, 0), ts(day, 19, 0)]


def test_r1_a_duplicate_minute_keeps_its_last_row_as_the_builder_does():
    day = FULL
    a = minute(day, 10, 0, 1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000)
    b = minute(day, 10, 0, 2_000_000, 2_000_000, 2_000_000, 2_000_000, 3_000_000)
    assert T.session_minutes(T.as_rows([a, b]), day).tolist() == [b]


# ── R2: early close ────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("series,kept,left", [
    ("1", [(12, 59), (16, 0)], [(13, 0), (14, 30), (15, 59)]),
    ("5", [(12, 55), (16, 0)], [(13, 0), (15, 55)]),
    ("15", [(12, 45), (16, 0)], [(13, 0), (15, 45)]),
    ("30", [(12, 30), (16, 0)], [(13, 0), (15, 30)]),
    ("60", [(12, 30), (16, 0)], [(13, 0), (14, 0), (15, 0)]),     # the rth 12:30 bucket ENDS at the 13:00 close
    ("60e", [(12, 0), (16, 0)], [(13, 0), (15, 0)]),
])
def test_r2_an_early_close_day_leaves_out_every_bucket_overlapping_13_to_16(series, kept, left):
    starts = [ts(EARLY, h, m) for h, m in kept + left]
    got = T.arbitrable(np.array(starts, dtype=np.int64), series, EARLY).tolist()
    assert got == [True] * len(kept) + [False] * len(left)
    assert T.arbitrable(np.array([ts(FULL, h, m) for h, m in kept + left], dtype=np.int64), series, FULL).all()


def test_r2_truth_bars_of_an_early_close_day_hold_nothing_from_13_to_16():
    rows = T.as_rows([minute(EARLY, h, m, 5_000_000, 5_000_000, 5_000_000, 5_000_000, 2_000_000)
                      for h, m in ((12, 44), (12, 59), (13, 0), (13, 30), (15, 59), (16, 0), (16, 59))])
    t15 = T.truth_bars(rows, "15", EARLY)[:, 0].tolist()
    assert t15 == [ts(EARLY, 12, 30), ts(EARLY, 12, 45), ts(EARLY, 16, 0), ts(EARLY, 16, 45)]
    assert T.is_early_close(EARLY) and not T.is_early_close(FULL)


# ── R3, R4 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_r3_a_day_is_settled_only_once_a_later_day_file_exists():
    held = ["2026-12-17", "2026-12-18", "2026-12-21"]
    assert T.is_settled("2026-12-18", held)
    assert not T.is_settled("2026-12-21", held)                   # the newest day: REST still re-rounds it
    assert not T.is_settled("2026-12-21", [])


@pytest.mark.parametrize("series", ["D", "W", "M", "1d"])
def test_r4_day_week_month_are_never_derived_from_minutes(series):
    with pytest.raises(T.TruthError, match="R4"):
        T.resample(T.as_rows([]), series, FULL)
    with pytest.raises(T.TruthError, match="R4"):
        T.arbitrable([], series, FULL)


# ── R5 / R6 on bars ────────────────────────────────────────────────────────────────────────────────────────────────

def test_r5_a_sub_dollar_half_tick_takes_the_vendor_s_settled_price():
    day = "2026-12-09"
    rows = T.as_rows([minute(day, 9, 31, 700_050, 701_850, 700_050, 703_050, 10_000_000),
                      minute(day, 9, 32, 703_050, 703_050, 700_049, 701_850, 1_000_000)])
    one = T.truth_bars(rows, "1", day)
    assert one[:, 1:5].tolist() == [[7001, 7019, 7001, 7031], [7031, 7031, 7000, 7019]]
    five = T.truth_bars(rows, "5", day)
    assert five.tolist() == [[ts(day, 9, 30), 7001, 7031, 7000, 7019, 11]]
    assert round(700_050 / 1e6, 4) == 0.7                          # what Python's round would have drawn


def test_r6_5_and_15_truncate_the_exact_sum_once_30_60_60e_sum_their_15m_whole_shares():
    """R6: 1 / 5 / 15 = the exact minute sum truncated once; 30 / 60 / 60e = bars-api's served rule, the sum of the
    bucket's 15m parts' whole shares (server_volume.py rule 1), NOT the vendor's truncate-once of the exact sum."""
    day = FULL
    rows = T.as_rows([minute(day, 10, m, 1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_800_000)
                      for m in (0, 14, 15, 29)])                    # 1.8 shares a minute: 15m parts 3.6 + 3.6
    assert T.truth_bars(rows, "5", day)[:, 5].tolist() == [1, 1, 1, 1]
    assert T.truth_bars(rows, "15", day)[:, 5].tolist() == [3, 3]
    for series in T.ROLLED:
        assert T.truth_bars(rows, series, day)[:, 5].tolist() == [6], series       # 3 + 3, not trunc(7.2) = 7
    assert T.rolled_volume(T.session_minutes(rows, day), "30", day) == {ts(day, 10, 0): 6}
    with pytest.raises(T.TruthError):
        T.rolled_volume(rows, "15", day)


def test_r6_rolled_volume_is_the_lake_s_own_server_volume_rule():
    """intraday_truth.rolled_volume (the reference) and server_volume.apply (the lake's, and the digest's vectorized
    path) are one rule: equal on a fractional day for every rolled series."""
    from tools.history_lake import server_volume as SV
    day = FULL
    rng = random.Random(5)
    rows = T.as_rows([minute(day, h, m, 1_000_000, 1_000_000, 1_000_000, 1_000_000, rng.randint(1, 9_999_999))
                      for h in range(4, 20) for m in range(0, 60, 7)])
    for series in T.ROLLED:
        mine = T.rolled_volume(rows, series, day)
        rec = np.zeros(0, dtype=BLD.RECORD)
        bars = T.resample(rows, series, day)
        rec = np.zeros(bars.shape[0], dtype=BLD.RECORD)
        for j, k in enumerate(("t", "o", "h", "l", "c", "v", "n")):
            rec[k] = bars[:, j]
        fifteen = T.resample(rows, "15", day)
        base = np.zeros(fifteen.shape[0], dtype=BLD.RECORD)
        for j, k in enumerate(("t", "o", "h", "l", "c", "v", "n")):
            base[k] = fifteen[:, j]
        SV.apply(series, rec, np.array([0, rec.size]), base, np.array([0, base.size]),
                 lambda t, _s=series: BLD.bucketing.series_bucket_starts(t, _s, day))
        assert {int(t): int(v) // T.SCALE for t, v in zip(rec["t"], rec["v"])} == mine, series
        assert any(mine[int(b[0])] != int(b[5]) // T.SCALE for b in bars), series     # the fixture tells them apart


def test_a_split_applies_its_factor_exactly_before_the_rounding():
    """The ARAI shape (a 1-for-48 reverse split after the day). PR0: bars-api's sum of truncated adjusted 15m parts
    1,964 against the device's trunc(f x exact sum) 1,966. The arbiter's adjusted 30 / 60 / 60e volume is bars-api's
    rule, the sum of trunc(f x v15) (R6); prices are rounded once, after the factor, exactly (R5)."""
    day = "2026-08-26"
    parts = [23_000_500_000, 24_100_700_000, 23_900_300_000, 23_400_900_000]   # four 15m parts at 1e-6 (shares)
    rows = T.as_rows([minute(day, h, m, 1_000_100, 1_000_100, 1_000_100, 1_000_100, v)
                      for (h, m), v in zip(((9, 30), (9, 45), (10, 0), (10, 15)), parts)])
    f = Fraction(1, 48)                                             # raw / f = adjusted price, raw * f = volume
    bar = T.truth_bars(rows, "60", day, factor=f)                  # the rth 09:30 hour holds all four
    assert bar.shape == (1, 6)
    assert bar[0, 5] == sum(int(Fraction(v, 10 ** 6) * f) for v in parts) == 1965
    assert int(Fraction(sum(parts), 10 ** 6) * f) == 1966           # the vendor's / device's truncate-once: not it
    assert T.truth_bars(rows, "15", day, factor=f)[:, 5].tolist() == [int(Fraction(v, 10 ** 6) * f) for v in parts]
    assert bar[0, 1] == 480048                                      # 1.0001 x 48 = 48.0048 exactly
    # a forward split: 2-for-1 halves 1.0001 to 0.50005, a half-tick: half-up, exactly (never the float's side)
    half = T.grain(T.as_rows([[0, 1_000_100, 1_000_100, 1_000_100, 1_000_100, 2_469_000_001, 1]]), Fraction(2))
    assert half.tolist() == [[0, 5001, 5001, 5001, 5001, 4938]]
    assert T.grain(T.as_rows([[0, 1_000_100, 1_000_100, 1_000_100, 1_000_100, 2_469_000_001, 1]])).tolist() == \
        [[0, 10001, 10001, 10001, 10001, 2469]]
    with pytest.raises(T.TruthError):
        T.grain(T.as_rows([[0, 1, 1, 1, 1, 1, 1]]), 0)


# ── the resample IS the builder's ──────────────────────────────────────────────────────────────────────────────────

def _raw(root, day, seed=7, extra=()):
    """A day file: AAA (liquid, fractional volumes), BBB (thin, sub-$1 half-ticks), CCC (overnight prints only)."""
    rng = random.Random(seed)
    p = root / day[:4] / f"{day}.csv.gz"
    p.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(p, "wt", encoding="ascii", newline="") as f:
        f.write(HEADER)
        for sym, base, keep, dp in (("AAA", 100.0, 1.0, 2), ("BBB", 0.7, 0.3, 5)):
            for m in range(4 * 60, 20 * 60):
                if rng.random() > keep:
                    continue
                step = 10 ** -dp
                o = round(base + rng.randint(-50, 50) * step * (10 if dp == 2 else 1), dp)
                c = round(base + rng.randint(-50, 50) * step * (10 if dp == 2 else 1), dp)
                if dp == 5 and rng.random() < 0.3:
                    o = round(base + 0.00005 + rng.randint(-5, 5) / 1e4, 5)          # a half-tick
                v = rng.randint(1, 90000) + (rng.randint(1, 999999) / 1e6 if rng.random() < 0.6 else 0)
                hi, lo = round(max(o, c) + 5 * step, dp), round(min(o, c) - 5 * step, dp)
                f.write(f"{sym},{v:.6f},{o:.{dp}f},{c:.{dp}f},{hi:.{dp}f},{lo:.{dp}f},"
                        f"{ts(day, m // 60, m % 60) * 10**9},{rng.randint(1, 50)}\n")
        for h, m in ((1, 0), (2, 30)):                                     # 00:00-03:59: the overnight session
            f.write(f"CCC,100.000000,5.00,5.00,5.00,5.00,{ts(day, h, m) * 10**9},1\n")
        for line in extra:
            f.write(line)
    return root


def _minutes_of(dd, sym):
    j = dd.names.index(sym)
    a, b = int(dd.offs[j]), int(dd.offs[j + 1])
    return np.stack([dd.cols[k][a:b] for k in ("t", "o", "h", "l", "c", "v", "n")], axis=1)


@pytest.mark.parametrize("day", [FULL, EARLY])
def test_resample_equals_build_aggregate_bar_for_bar(tmp_path, day):
    raw = _raw(tmp_path / "raw", day)
    dd = BLD.read_day(raw / day[:4] / f"{day}.csv.gz", day)
    assert "CCC" not in dd.names                                           # R1 in the builder too
    for series in T.SERIES:
        rec, offs = BLD.aggregate(dd, series)
        for j, sym in enumerate(dd.names):
            mine = T.resample(T.session_minutes(_minutes_of(dd, sym), day), series, day)
            theirs = rec[int(offs[j]):int(offs[j + 1])]
            assert mine.tolist() == np.stack([theirs[k] for k in ("t", "o", "h", "l", "c", "v", "n")],
                                             axis=1).tolist(), (sym, series)


# ── the digest ─────────────────────────────────────────────────────────────────────────────────────────────────────

def _build(raw, out, day, **kw):
    return BLD.Builder(Path(raw), Path(out), quality=5, digests=True, log=lambda *_: None, **kw).run(day)


@pytest.mark.parametrize("day", [FULL, EARLY])
def test_the_builder_s_digest_equals_the_reference_from_the_minutes(tmp_path, day):
    raw = _raw(tmp_path / "raw", day)
    _build(raw, tmp_path / "out", day)
    got = DG.decode(DG.path_for(tmp_path / "out" / DG.DIGEST_DIR, day).read_bytes())
    dd = BLD.read_day(raw / day[:4] / f"{day}.csv.gz", day)
    ref = DG.digest_rows(day, {s: _minutes_of(dd, s) for s in dd.names})
    assert got["symbols"] == ref["symbols"]
    assert got["left_out"] == ref["left_out"]
    assert got["early_close"] is (day == EARLY)
    if day == EARLY:
        assert all(got["left_out"][s] > 0 for s in T.SERIES)
        assert got["left_out"]["1"] == sum(1 for t in _minutes_of(dd, "AAA")[:, 0]
                                           if ts(day, 13, 0) <= t < ts(day, 16, 0)) + \
            sum(1 for t in _minutes_of(dd, "BBB")[:, 0] if ts(day, 13, 0) <= t < ts(day, 16, 0))
    else:
        assert set(got["left_out"].values()) == {0}
    # every cell: [n, Σ whole shares, hash of the grain rows]
    aaa = got["symbols"]["AAA"]
    g15 = T.truth_bars(_minutes_of(dd, "AAA"), "15", day)
    assert aaa[T.SERIES.index("15")] == [g15.shape[0], int(g15[:, 5].sum()), DG.digest_hash(g15)]


def test_the_digest_is_deterministic_and_changes_exactly_when_a_bar_does(tmp_path):
    day = FULL
    raw = _raw(tmp_path / "raw", day)
    _build(raw, tmp_path / "a", day)
    _build(raw, tmp_path / "b", day)
    pa, pb = (DG.path_for(tmp_path / x / DG.DIGEST_DIR, day) for x in ("a", "b"))
    assert pa.read_bytes() == pb.read_bytes()
    base = DG.decode(pa.read_bytes())
    # one BBB minute more at 04:01 (and one at 03:59, outside the session): BBB's cells move, AAA's do not
    raw2 = tmp_path / "raw2"
    _raw(raw2, day, extra=[f"BBB,1.000000,0.70000,0.70000,0.70000,0.70000,{ts(day, 3, 59) * 10**9},1\n",
                           f"BBB,1.000000,0.70005,0.70005,0.70005,0.70005,{ts(day, 4, 1) * 10**9},1\n"])
    dd2 = BLD.read_day(raw2 / day[:4] / f"{day}.csv.gz", day, foreign_rows="drop")
    moved = DG.digest_day(dd2, BLD.aggregate)
    assert moved["symbols"]["AAA"] == base["symbols"]["AAA"]
    assert all(a != b for a, b in zip(moved["symbols"]["BBB"], base["symbols"]["BBB"]))   # 04:01 is in every series
    # and a fold again (--rebuild) of the same file writes the same bytes
    _build(raw, tmp_path / "a", day, rebuild=True)
    assert pa.read_bytes() == pb.read_bytes()


def test_the_lake_s_own_pieces_hash_to_the_digest_at_the_grain(tmp_path):
    """The lake as built (server_volume.py rule 1: 30 / 60 / 60e = the 15m parts' whole shares), taken to the grain, IS
    the digest's bars for every series; the informational vendor sum of the rolled series is the exact sum truncated
    once, and on this fractional day it differs from the authority's somewhere."""
    from tools.history_lake import piece as P
    day = FULL
    raw = _raw(tmp_path / "raw", day)
    _build(raw, tmp_path / "out", day)
    doc = DG.decode(DG.path_for(tmp_path / "out" / DG.DIGEST_DIR, day).read_bytes())
    dd = BLD.read_day(raw / day[:4] / f"{day}.csv.gz", day)
    apart = 0
    for sym in ("AAA", "BBB"):
        for k, series in enumerate(T.SERIES):
            dec = P.decode_piece((tmp_path / "out" / P.piece_relpath(series, sym, P.period_of(series, day))).read_bytes())
            ps, vs = int(dec["header"]["pscale"]), int(dec["header"]["vscale"])
            rows = np.stack([np.asarray(dec["t"], dtype=np.int64)]
                            + [np.asarray(dec[c], dtype=np.int64) * (T.SCALE // ps) for c in ("o", "h", "l", "c")]
                            + [np.asarray(dec["v"], dtype=np.int64) * (T.SCALE // vs)], axis=1)
            cell = doc["symbols"][sym][k]
            assert cell[:3] == DG.entry(T.grain(rows))[:3], (sym, series)
            if series in T.ROLLED:
                exact = T.resample(_minutes_of(dd, sym), series, day)
                assert cell[3] == int((exact[:, 5] // T.SCALE).sum())
                apart += cell[3] != cell[1]
            else:
                assert len(cell) == 3
    assert apart > 0


def _quiet_build(raw, out, day, lines):
    return BLD.Builder(Path(raw), Path(out), quality=5, digests=True, log=lines.append).run(day)


@pytest.mark.parametrize("where", ["add_series", "write", "new_doc"])
def test_a_failing_digest_never_fails_the_fold(tmp_path, monkeypatch, where):
    """A digest that raises (a bucketing edge, memory, a full disk) costs that day's digest only: the day is folded,
    its pieces written and the ledger records it; the log says so in counts, and the summary names the day."""
    import errno
    day = FULL
    raw = _raw(tmp_path / "raw", day)
    plain = tmp_path / "plain"
    BLD.Builder(raw, plain, quality=5, log=lambda *_: None).run(day)

    def boom(*a, **k):
        raise OSError(errno.ENOSPC, "No space left on device") if where == "write" else MemoryError()
    monkeypatch.setattr(BLD.day_digest, where, boom)
    lines = []
    summary = _quiet_build(raw, tmp_path / "out", day, lines)
    assert summary["digest_skipped"] == [day]
    assert f"{day}: day digest skipped" in "\n".join(lines)
    assert not DG.path_for(tmp_path / "out" / DG.DIGEST_DIR, day).exists()
    assert not list((tmp_path / "out").rglob("*.tmp"))
    assert day in json.loads((tmp_path / "out" / "ledger.json").read_text())["days"]
    for p in sorted((plain / "v1").rglob("*.ubh")):                # the pieces are the build's without digests
        assert (tmp_path / "out" / p.relative_to(plain)).read_bytes() == p.read_bytes(), p


def test_a_write_that_fails_midway_leaves_no_temp_file(tmp_path, monkeypatch):
    calls = []

    def fail_replace(src, dst):
        calls.append(src)
        raise OSError("disk gone")
    monkeypatch.setattr(DG.os, "replace", fail_replace)
    with pytest.raises(OSError):
        DG.write(tmp_path, DG.new_doc(FULL))
    assert calls and not list(tmp_path.iterdir())


def test_without_digests_the_builder_writes_none(tmp_path):
    day = FULL
    BLD.Builder(_raw(tmp_path / "raw", day), tmp_path / "out", quality=5, log=lambda *_: None).run(day)
    assert not (tmp_path / "out" / DG.DIGEST_DIR).exists()


def test_the_public_log_prints_counts_only(tmp_path):
    day = FULL
    raw = _raw(tmp_path / "raw", day)
    lines = []
    done = DG.backfill(raw, tmp_path / "dg", day, log=lines.append)
    assert len(done) == 1 and done[0]["symbols"] == 2
    text = "\n".join(lines)
    doc = DG.decode(DG.path_for(tmp_path / "dg", day).read_bytes())
    hashes = [c[2] for row in doc["symbols"].values() for c in row if c]
    assert hashes and not any(h in text for h in hashes)
    assert set(json.loads(lines[0])) == {"day", "symbols", "buckets", "left_out", "early_close", "bytes",
                                         "parse_s", "digest_s"}
    # held: skipped without --force
    lines.clear()
    assert DG.backfill(raw, tmp_path / "dg", day, log=lines.append) == []
    assert lines == [f"{day}: digest held, skipped"]


def test_the_backfill_digest_equals_the_builder_s(tmp_path):
    day = EARLY
    raw = _raw(tmp_path / "raw", day)
    _build(raw, tmp_path / "out", day)
    DG.backfill(raw, tmp_path / "dg", day, log=lambda *_: None)
    assert DG.path_for(tmp_path / "dg", day).read_bytes() == \
        DG.path_for(tmp_path / "out" / DG.DIGEST_DIR, day).read_bytes()


def test_a_digest_of_another_version_is_refused():
    blob = DG.encode({**DG.new_doc(FULL), "v": 99})
    with pytest.raises(ValueError):
        DG.decode(blob)
