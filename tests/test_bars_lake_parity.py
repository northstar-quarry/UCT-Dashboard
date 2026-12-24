"""One intraday truth, PR2 (api/services/bars_lake_parity.py): bars-api's stored intraday rows against the lake's day
digests, DRY. Numbers only; every fixture is a synthetic store (bars.db's own `ohlcv` table) and a synthetic lake tree
laid out like the bucket (`state/digests/`, `state/splits.json`, exploded `v1/<series>/<sym>/<period>.ubh`), built
through the lake's own code (`day_digest.digest_rows`, `piece.encode_piece`), plus one control through the real builder.

Each difference class is detected on the bucket it was planted in and nowhere else; a store equal to the arbiter
reports nothing (the control); R2 / R3 / R5 / R6 each have a case where the rule must NOT fire beside the one where it
must.
"""
import gzip
import hashlib
import json
import random
import sqlite3
from datetime import date, datetime
from fractions import Fraction
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pytest

from api.services import bars_lake_parity as LP
from tools.history_lake import day_digest as DG
from tools.history_lake import intraday_truth as T
from tools.history_lake import piece as P

ET = ZoneInfo("America/New_York")
D1, D2, D3 = "2026-12-14", "2026-12-15", "2026-12-16"     # D3 is the newest digest: never settled (R3)
EARLY, EARLY_NEXT = "2026-11-27", "2026-11-30"            # a 13:00 close (bucketing.EARLY_CLOSE_YYYYMMDD)
MIN = 10 ** 6


def ts(day, h, m):
    d = date.fromisoformat(day)
    return int(datetime(d.year, d.month, d.day, h, m, tzinfo=ET).timestamp())


def minutes(day, sym, seed=3):
    """One ticker's minutes at 1e-6: AAA liquid (~100.00, fractional volumes), BBB thin sub-$1 with half-ticks."""
    rng = random.Random(f"{sym}{day}{seed}")
    rows = []
    if sym == "AAA":
        span, base, step, keep = range(4 * 60, 20 * 60), 100 * MIN, 10_000, 0.9
    else:
        span, base, step, keep = range(9 * 60 + 30, 16 * 60), 700_000, 10, 0.25
    for m in span:
        if rng.random() > keep:
            continue
        o = base + rng.randint(-50, 50) * step
        c = base + rng.randint(-50, 50) * step
        if sym == "BBB" and rng.random() < 0.5:
            o = base + 50 + rng.randint(-5, 5) * 100                    # x.xxxx5: a half tick (R5)
        hi, lo = max(o, c) + 5 * step, min(o, c) - 5 * step
        v = rng.randint(1, 9000) * MIN + (rng.randint(1, 999_999) if rng.random() < 0.6 else 0)
        rows.append([ts(day, m // 60, m % 60), o, hi, lo, c, v, rng.randint(1, 9)])
    return np.asarray(rows, dtype=np.int64)


def write_lake(root: Path, per_day: dict, splits=()):
    """The lake tree: a digest a day (the reference path, pinned to the builder by PR1's tests), the 1 / 5 / 15 pieces
    of every symbol (30 / 60 are read from the 15m), and the split reference."""
    for day, per in per_day.items():
        p = root / "state" / "digests" / f"{day}.json.gz"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(DG.encode(DG.digest_rows(day, per)))
    syms = sorted({s for per in per_day.values() for s in per})
    for sym in syms:
        for series in ("1", "5", "15"):
            by_period = {}
            for day, per in per_day.items():
                if sym not in per:
                    continue
                b = T.resample(T.session_minutes(per[sym], day), series, day)
                by_period.setdefault(P.period_of(series, day), []).append(b)
            for period, parts in by_period.items():
                b = np.concatenate(parts)
                if not b.shape[0]:
                    continue
                cols = {k: b[:, i] for i, k in enumerate(("t", "o", "h", "l", "c", "v", "n"))}
                q = root / P.piece_relpath(series, sym, period)
                q.parent.mkdir(parents=True, exist_ok=True)
                q.write_bytes(P.encode_piece(sym, series, period, cols))
    s = root / "state" / "splits.json"
    s.write_text(json.dumps({"rows": list(splits)}), "utf-8")
    return root


def truth_rows(sym, mins, tf, day, factor=1):
    """What bars-api would hold if it were the arbiter: (ticker, tf, ts, o, h, l, c, v) floats at 4 decimals."""
    g = T.truth_bars(mins, tf, day, factor)
    return [(sym, tf, int(r[0]), r[1] / 1e4, r[2] / 1e4, r[3] / 1e4, r[4] / 1e4, int(r[5])) for r in g]


def make_store(path: Path, rows):
    c = sqlite3.connect(path)
    c.execute("CREATE TABLE ohlcv (ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, o REAL, h REAL, "
              "l REAL, c REAL, v INTEGER, PRIMARY KEY (ticker, tf, ts)) WITHOUT ROWID")
    c.executemany("INSERT OR REPLACE INTO ohlcv VALUES (?,?,?,?,?,?,?,?)", rows)
    c.commit()
    c.close()
    return path


@pytest.fixture
def world(tmp_path):
    per_day = {d: {"AAA": minutes(d, "AAA"), "BBB": minutes(d, "BBB")} for d in (D1, D2, D3)}
    lake = write_lake(tmp_path / "lake", per_day)
    return tmp_path, per_day, lake


def full_store(per_day, days=(D1, D2), syms=("AAA", "BBB"), factor=1):
    rows = []
    for d in days:
        for s in syms:
            for tf in LP.TFS:
                rows += truth_rows(s, per_day[d][s], tf, d, factor)
    return rows


def run_on(tmp_path, lake, rows, days=(D1, D2, D3), **kw):
    db = make_store(tmp_path / f"bars{random.random()}.db", rows)
    conn = LP.open_store(db)
    try:
        return LP.run(conn, LP.dir_lake(lake), list(days), as_of="2026-12-23", log=lambda *_: None, **kw)
    finally:
        conn.close()


def cells_of(rep, verdict=None):
    return [c for c in rep["cells"] if verdict is None or c["verdict"] == verdict]


def only(rep, ticker, tf, day):
    got = [c for c in rep["cells"] if (c["ticker"], c["tf"], c["day"]) == (ticker, tf, day)]
    assert len(got) == 1, got
    return got[0]


# ── the control ────────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_store_equal_to_the_arbiter_reports_nothing(world):
    tmp, per_day, lake = world
    rep = run_on(tmp, lake, full_store(per_day))
    assert rep["cells"] == []
    assert rep["totals"]["verdicts"] == {"match": 2 * 2 * len(LP.TFS)}
    assert all(n == 0 for tf in rep["totals"]["classes"].values() for n in tf.values())
    assert rep["skipped_days"] == {D3: "unsettled"}
    assert rep["stopped"] is None and rep["next"] is None


def test_the_control_through_the_real_builder(tmp_path):
    """The lake as the builder writes it (digests + exploded pieces) against a store at the arbiter's bars: nothing.
    The builder reads day files through pyarrow, a CI-only package (tests/ci-only-packages.txt): the bars gate's lane
    installs requirements.txt alone, so it skips this one rail; the remote lane and the full suite run it."""
    pytest.importorskip("pyarrow")
    from tools.history_lake import build as BLD
    raw = tmp_path / "raw"
    header = "ticker,volume,open,close,high,low,window_start,transactions\n"
    per_day = {}
    for d in (D1, D2):
        per_day[d] = {"AAA": minutes(d, "AAA"), "BBB": minutes(d, "BBB")}
        p = raw / d[:4] / f"{d}.csv.gz"
        p.parent.mkdir(parents=True, exist_ok=True)
        with gzip.open(p, "wt", encoding="ascii", newline="") as f:
            f.write(header)
            for sym, m in per_day[d].items():
                for r in m.tolist():
                    f.write(f"{sym},{r[5] / MIN:.6f},{r[1] / MIN:.6f},{r[4] / MIN:.6f},{r[2] / MIN:.6f},"
                            f"{r[3] / MIN:.6f},{r[0] * 10 ** 9},{r[6]}\n")
    out = tmp_path / "out"
    for d in (D1, D2):
        BLD.Builder(raw, out, quality=5, digests=True, log=lambda *_: None).run(d)
    (out / "state").mkdir(exist_ok=True)
    (out / "state" / "splits.json").write_text('{"rows": []}', "utf-8")
    rep = run_on(tmp_path, out, full_store(per_day, days=(D1,)), days=(D1, D2))
    assert rep["cells"] == [], rep["cells"][:3]
    assert rep["totals"]["verdicts"] == {"match": 2 * len(LP.TFS)}
    assert rep["skipped_days"] == {D2: "unsettled"}
    # one bar short in every cell: every piece is read, and the lake's bars made from the builder's pieces (30 / 60 from
    # its 15m, R6) hash to the builder's own digest (a `hole`, never `lake_unproven`)
    rows = full_store(per_day, days=(D1,))
    for sym in ("AAA", "BBB"):
        for tf in LP.TFS:
            rows.remove(next(r for r in rows if r[:2] == (sym, tf)))
    rep = run_on(tmp_path, out, rows, days=(D1, D2))
    assert rep["totals"]["verdicts"] == {"differs": 2 * len(LP.TFS)}
    assert all(c["classes"] == {"hole": 1} for c in rep["cells"])


# ── each class, on the bucket it was planted in ────────────────────────────────────────────────────────────────────

def test_junk_a_flat_print_the_lake_has_no_minute_for(world):
    tmp, per_day, lake = world
    rows = full_store(per_day)
    key = ts(D1, 4, 0)                                                  # BBB never trades pre-market
    rows.append(("BBB", "15", key, 0.7, 0.7, 0.7, 0.7, 0))
    rep = run_on(tmp, lake, rows)
    c = only(rep, "BBB", "15", D1)
    assert c["verdict"] == "differs" and c["classes"] == {"junk": 1} and c["keys"]["junk"] == [key]
    assert c.get("lake_absent") is False or "lake_absent" not in c
    assert len(rep["cells"]) == 1


def test_a_symbol_the_lake_holds_nothing_of_is_all_junk_and_says_so(world):
    tmp, per_day, lake = world
    rows = full_store(per_day) + [("ZZZ", "60", ts(D1, 10, 30), 5.0, 5.0, 5.0, 5.0, 1),
                                  ("ZZZ", "60", ts(D1, 11, 30), 5.0, 5.0, 5.0, 5.0, 1)]
    rep = run_on(tmp, lake, rows, symbols=["AAA", "BBB", "ZZZ"])
    c = only(rep, "ZZZ", "60", D1)
    assert c["classes"] == {"junk": 2} and c["lake_absent"] is True


def test_hole_a_bucket_the_lake_fills_and_the_store_lacks(world):
    tmp, per_day, lake = world
    rows = full_store(per_day)
    gone = next(r for r in rows if r[:2] == ("AAA", "60") and r[2] == ts(D2, 11, 30))
    rows.remove(gone)
    rep = run_on(tmp, lake, rows)
    c = only(rep, "AAA", "60", D2)
    assert c["classes"] == {"hole": 1} and c["keys"]["hole"] == [gone[2]]
    assert len(rep["cells"]) == 1


def test_drift_a_value_beyond_rounding_on_a_bucket_both_hold_is_never_junk(world):
    tmp, per_day, lake = world
    rows = full_store(per_day)
    i = next(i for i, r in enumerate(rows) if r[:2] == ("AAA", "5") and r[2] == ts(D1, 10, 0))
    r = rows[i]
    rows[i] = r[:6] + (round(r[6] + 0.05, 4), r[7])
    rep = run_on(tmp, lake, rows)
    c = only(rep, "AAA", "5", D1)
    assert c["classes"] == {"drift": 1} and c["keys"]["drift"] == [r[2]]


def test_rounding_r5_a_python_round_half_tick_is_rounding_not_drift(world):
    """The store took the sub-$1 raw price through Python's `round` (bars_fetch / serverPrice), the arbiter is
    half-up on the integer: one 1e-4 step on the half-tick buckets, classed `rounding`, never `drift`."""
    tmp, per_day, lake = world
    rows = [r for r in full_store(per_day) if not (r[0] == "BBB" and r[1] == "1" and r[2] < ts(D2, 0, 0))]
    b = T.resample(T.session_minutes(per_day[D1]["BBB"], D1), "1", D1)
    rnd = [("BBB", "1", int(x[0])) + tuple(round(int(x[j]) / MIN, 4) for j in range(1, 5)) + (int(x[5]) // MIN,)
           for x in b]
    rows += rnd
    halfup = T.grain(b)
    pyround = np.asarray([[int(round(v * 1e4)) for v in r[3:7]] for r in rnd])
    expect = int((np.abs(pyround - halfup[:, 1:5]).max(axis=1) > 0).sum())
    assert expect > 0                                                     # the fixture has half ticks
    rep = run_on(tmp, lake, rows)
    c = only(rep, "BBB", "1", D1)
    assert c["classes"] == {"rounding": expect}


def test_rounding_needs_the_volume_equal_too(world):
    tmp, per_day, lake = world
    rows = full_store(per_day)
    i = next(i for i, r in enumerate(rows) if r[:2] == ("AAA", "15") and r[2] == ts(D1, 9, 30))
    r = rows[i]
    rows[i] = r[:3] + (round(r[3] + 0.0001, 4),) + r[4:7] + (r[7] + 50,)
    rep = run_on(tmp, lake, rows)
    assert only(rep, "AAA", "15", D1)["classes"] == {"drift": 1}


def test_r6_bars_api_s_30_60_rule_is_the_authority(world):
    """30 / 60 volume = the sum of the 15m parts' whole shares (bars-api's served rule). A store at that rule matches;
    a store at the vendor's own rule (the exact sum truncated once) differs only by the parts: `volume_grain`."""
    tmp, per_day, lake = world
    rows = full_store(per_day)
    assert cells_of(run_on(tmp, lake, rows)) == []
    mins = T.session_minutes(per_day[D1]["AAA"], D1)
    vendor = {int(b[0]): int(b[5]) // MIN for b in T.resample(mins, "60", D1)}
    moved = 0
    for i, r in enumerate(rows):
        if r[:2] == ("AAA", "60") and r[2] in vendor and r[2] < ts(D2, 0, 0) and vendor[r[2]] != r[7]:
            rows[i] = r[:7] + (vendor[r[2]],)
            moved += 1
    assert moved > 0
    c = only(run_on(tmp, lake, rows), "AAA", "60", D1)
    assert c["classes"] == {"volume_grain": moved}


def test_r6_a_volume_off_by_more_than_the_parts_is_drift(world):
    tmp, per_day, lake = world
    rows = full_store(per_day)
    i = next(i for i, r in enumerate(rows) if r[:2] == ("AAA", "30") and r[2] == ts(D1, 10, 0))
    rows[i] = rows[i][:7] + (rows[i][7] + 3,)
    assert only(run_on(tmp, lake, rows), "AAA", "30", D1)["classes"] == {"drift": 1}


def test_basis_a_day_at_one_ratio_is_refused_whole_never_drift(world):
    tmp, per_day, lake = world
    rows = [r if (r[0], r[1]) != ("AAA", "15") or r[2] >= ts(D2, 0, 0)
            else r[:3] + tuple(round(x / 2, 4) for x in r[3:7]) + (r[7] * 2,) for r in full_store(per_day)]
    c = only(run_on(tmp, lake, rows), "AAA", "15", D1)
    assert set(c["classes"]) == {"basis"} and c["basis"] is True


def test_a_split_after_the_day_compares_at_its_factor(world, tmp_path):
    """The store is split-adjusted, the digest raw: with the lake's split reference a 2-for-1 after D2 makes the
    adjusted store match bar for bar, and a store that MISSED the split (raw prices) is `basis`, never `match`."""
    _, per_day, _ = world
    lake = write_lake(tmp_path / "lake2", per_day,
                      splits=[{"ticker": "AAA", "execution_date": "2026-12-18", "split_from": 1, "split_to": 2}])
    adj = full_store(per_day, syms=("AAA",), factor=2) + full_store(per_day, syms=("BBB",))
    rep = run_on(tmp_path, lake, adj)
    assert rep["cells"] == [] and rep["totals"]["verdicts"] == {"match": 20}
    raw = run_on(tmp_path, lake, full_store(per_day))
    c = only(raw, "AAA", "60", D1)
    assert c["factor"] == "2" and set(c["classes"]) == {"basis"}
    assert all(set(x["classes"]) == {"basis"} for x in raw["cells"])


def test_a_split_executed_on_or_before_the_day_does_not_apply(world, tmp_path):
    _, per_day, _ = world
    lake = write_lake(tmp_path / "lake3", per_day,
                      splits=[{"ticker": "AAA", "execution_date": D1, "split_from": 1, "split_to": 4}])
    rep = run_on(tmp_path, lake, full_store(per_day, days=(D1,)), days=(D1,))
    assert rep["cells"] == [] and rep["totals"]["verdicts"] == {"match": 10}


# ── R2 / R3 ────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_r2_an_early_close_day_s_13_to_16_is_left_out_never_junk_or_hole(tmp_path):
    per_day = {d: {"AAA": minutes(d, "AAA")} for d in (EARLY, EARLY_NEXT)}
    lake = write_lake(tmp_path / "lake", per_day)
    rows = full_store(per_day, days=(EARLY,), syms=("AAA",))
    extra = [("AAA", "15", ts(EARLY, 14, 0), 100.0, 100.0, 100.0, 100.0, 5),
             ("AAA", "60", ts(EARLY, 15, 0), 100.0, 100.0, 100.0, 100.0, 5)]
    rep = run_on(tmp_path, lake, rows + extra, days=(EARLY, EARLY_NEXT))
    assert rep["cells"] == []
    assert rep["totals"]["left_out_r2"] == 2
    # the same rows on a full day ARE junk (the rule fires only on the early close)
    m1 = minutes(D1, "AAA")
    k = ts(D1, 14, 0)
    m1 = m1[(m1[:, 0] < k) | (m1[:, 0] >= k + 900)]                    # the lake has no minute 14:00-14:14
    full = {D1: {"AAA": m1}, D2: {"AAA": minutes(D2, "AAA")}}
    rows_full = full_store(full, days=(D1,), syms=("AAA",))
    lake2 = write_lake(tmp_path / "lake_full", full)
    rep2 = run_on(tmp_path, lake2, rows_full + [("AAA", "15", k, 100.0, 100.0, 100.0, 100.0, 5)], days=(D1, D2))
    assert only(rep2, "AAA", "15", D1)["classes"] == {"junk": 1}


def test_r3_the_newest_digest_day_and_a_day_without_one_are_skipped_never_clean(world):
    tmp, per_day, lake = world
    rows = full_store(per_day, days=(D1, D2, D3))
    rows = [r for r in rows if not (r[2] >= ts(D3, 0, 0) and r[1] == "60")]          # D3 differs: unseen anyway
    rep = run_on(tmp, lake, rows, days=(D1, D2, D3, "2026-12-11"))
    assert rep["skipped_days"] == {D3: "unsettled", "2026-12-11": "no_digest"}
    assert all(c["day"] in (D1, D2) for c in rep["cells"]) and rep["cells"] == []
    assert rep["totals"]["cells"] == 2 * 2 * len(LP.TFS)


def test_an_unreadable_digest_skips_its_day(world):
    tmp, per_day, lake = world
    (lake / "state" / "digests" / f"{D1}.json.gz").write_bytes(b"not a digest")
    rep = run_on(tmp, lake, full_store(per_day))
    assert rep["skipped_days"][D1] == "digest_unreadable"
    assert {c["day"] for c in rep["cells"]} <= {D2}


def test_without_the_split_reference_nothing_is_judged(world):
    tmp, per_day, lake = world
    (lake / "state" / "splits.json").unlink()
    rep = run_on(tmp, lake, full_store(per_day))
    assert rep["stopped"] == "lake_unreadable" and rep["totals"]["cells"] == 0
    assert rep["totals"]["verdicts"] == {}


def test_a_lake_piece_that_is_not_its_digest_is_unproven(world):
    tmp, per_day, lake = world
    q = lake / P.piece_relpath("5", "AAA", P.period_of("5", D1))
    dec = P.decode_piece(q.read_bytes())
    cols = {k: np.asarray(dec[k], dtype=np.int64).copy() for k in ("t", "o", "h", "l", "c", "v", "n")}
    ps = int(dec["header"]["pscale"])
    j = int(np.flatnonzero(cols["t"] == ts(D1, 10, 0))[0])
    cols["h"][j] += 100 * ps // 100           # a spike repair laid over the piece: +1.00
    q.write_bytes(P.encode_piece("AAA", "5", P.period_of("5", D1), cols, price_scale=ps, vol_scale=int(dec["header"]["vscale"])))
    rows = full_store(per_day)
    rows.remove(next(r for r in rows if r[:2] == ("AAA", "5") and ts(D1, 11, 0) <= r[2] < ts(D2, 0, 0)))
    c = only(run_on(tmp, lake, rows), "AAA", "5", D1)
    assert c["verdict"] == "lake_unproven"


def test_a_digest_cell_with_no_piece_is_a_failed_read_never_clean(world):
    tmp, per_day, lake = world
    (lake / P.piece_relpath("15", "BBB", P.period_of("15", D1))).unlink()
    rows = full_store(per_day)
    rows.remove(next(r for r in rows if r[:2] == ("BBB", "15") and r[2] < ts(D2, 0, 0)))
    c = only(run_on(tmp, lake, rows), "BBB", "15", D1)
    assert c["verdict"] == "lake_read_failed"


# ── read-only, bounded, resumable, off-hours ───────────────────────────────────────────────────────────────────────

def test_the_store_is_opened_read_only_and_left_byte_equal(world):
    tmp, per_day, lake = world
    db = make_store(tmp / "ro.db", full_store(per_day))
    before = hashlib.sha256(db.read_bytes()).hexdigest()
    conn = LP.open_store(db)
    with pytest.raises(sqlite3.OperationalError):
        conn.execute("INSERT INTO ohlcv VALUES ('X','1',1,1,1,1,1,1)")
    LP.run(conn, LP.dir_lake(lake), [D1, D2, D3], as_of="2026-12-23", log=lambda *_: None)
    conn.close()
    assert hashlib.sha256(db.read_bytes()).hexdigest() == before


def test_a_writer_commits_while_the_pass_holds_its_connection(world):
    """bars.db is WAL: the pass's open read connection never holds the write lock (a writer with no busy wait commits)."""
    tmp, per_day, lake = world
    db = make_store(tmp / "wal.db", full_store(per_day))
    w = sqlite3.connect(db, timeout=0, isolation_level=None)
    assert w.execute("PRAGMA journal_mode=WAL").fetchone()[0].lower() == "wal"
    conn = LP.open_store(db)
    LP.run(conn, LP.dir_lake(lake), [D1, D2, D3], as_of="2026-12-23", log=lambda *_: None)
    w.execute("INSERT INTO ohlcv VALUES ('X','1',1,1,1,1,1,1)")
    conn.close()
    w.close()


def test_the_cells_budget_stops_at_a_whole_symbol_and_resumes_there(world):
    tmp, per_day, lake = world
    rows = full_store(per_day)
    rows.remove(next(r for r in rows if r[:2] == ("AAA", "60")))
    rows.remove(next(r for r in rows if r[:2] == ("BBB", "60")))
    first = run_on(tmp, lake, rows, max_cells=2)
    assert first["stopped"] == "cells" and first["next"] == 1 and first["symbols_done"] == 1
    rest = run_on(tmp, lake, rows, start_at=first["next"])
    assert rest["stopped"] is None and rest["symbols_done"] == 1
    got = {c["ticker"] for c in first["cells"]} | {c["ticker"] for c in rest["cells"]}
    assert got == {"AAA", "BBB"} and not ({c["ticker"] for c in first["cells"]} & {c["ticker"] for c in rest["cells"]})


def test_the_time_budget_is_checked_before_every_symbol_and_read(world):
    """The clock passes the deadline during the first symbol's first piece read: the pass stops on `time`, that symbol
    is not reported half-done, and the resume point is that symbol."""
    tmp, per_day, lake = world
    rows = full_store(per_day)
    for sym in ("AAA", "BBB"):
        rows.remove(next(r for r in rows if r[:2] == (sym, "60")))         # every symbol needs a piece read
    t = [0.0]
    lk = LP.dir_lake(lake)
    real_piece = lk.piece

    def slow_piece(*a, **kw):
        t[0] = 100.0                                                     # this read took past the deadline
        return real_piece(*a, **kw)
    lk.piece = slow_piece
    db = make_store(tmp / "tb.db", rows)
    conn = LP.open_store(db)
    rep = LP.run(conn, lk, [D1, D2, D3], as_of="2026-12-23", budget_s=10.0, clock=lambda: t[0], log=lambda *_: None)
    conn.close()
    assert rep["stopped"] == "time" and rep["next"] == 0 and rep["symbols_done"] == 0
    assert rep["cells"] == [] and rep["totals"]["cells"] == 0


def test_the_reads_budget_stops_the_pass(world):
    tmp, per_day, lake = world
    rows = full_store(per_day)
    for sym in ("AAA", "BBB"):
        for d in (D1, D2):                      # one bar short a day: every symbol needs its 15m piece
            rows.remove(next(r for r in rows if r[:2] == (sym, "15") and ts(d, 0, 0) <= r[2] < ts(d, 23, 59)))
    db = make_store(tmp / "rb.db", rows)
    conn = LP.open_store(db)
    rep = LP.run(conn, LP.dir_lake(lake, max_reads=6), [D1, D2, D3], as_of="2026-12-23", log=lambda *_: None)
    conn.close()
    assert rep["stopped"] == "reads" and rep["reads"] <= 6


def test_thin_symbols_go_first_and_order_is_all_it_decides(world):
    _, per_day, _ = world
    doc = DG.digest_rows(D1, per_day[D1])
    assert LP.thin_first(doc, ["AAA", "BBB", "ZZZ"]) == ["ZZZ", "BBB", "AAA"]


@pytest.mark.parametrize("when, ok", [
    (datetime(2026, 12, 23, 15, 0, tzinfo=ET), False),      # a weekday's session
    (datetime(2026, 12, 23, 4, 0, tzinfo=ET), False),
    (datetime(2026, 12, 23, 19, 59, tzinfo=ET), False),
    (datetime(2026, 12, 23, 20, 0, tzinfo=ET), True),
    (datetime(2026, 12, 24, 3, 59, tzinfo=ET), True),
    (datetime(2026, 12, 26, 12, 0, tzinfo=ET), True),       # Saturday
])
def test_off_hours_only(when, ok):
    assert LP.off_hours(when) is ok


def test_the_cli_refuses_in_hours_and_writes_its_report_for_one_symbol(world, monkeypatch, capsys):
    tmp, per_day, lake = world
    rows = full_store(per_day)
    rows.remove(next(r for r in rows if r[:2] == ("BBB", "60")))
    db = make_store(tmp / "cli.db", rows)
    monkeypatch.setattr(LP, "off_hours", lambda now=None: False)
    assert LP.main(["one", "BBB", "--db", str(db), "--lake", str(lake), "--days", f"{D1}..{D3}"]) == 3
    out = tmp / "rep.json"
    assert LP.main(["one", "bbb", "--db", str(db), "--lake", str(lake), "--days", f"{D1}..{D3}",
                    "--out", str(out), "--any-hour"]) == 0
    rep = json.loads(out.read_text("utf-8"))
    assert {c["ticker"] for c in rep["cells"]} == {"BBB"} and rep["top"][0]["ticker"] == "BBB"
    line = [x for x in capsys.readouterr().out.splitlines() if x.startswith("[lake-parity] (dry)")]
    assert len(line) == 1 and " hole=1 " in line[0]


def test_the_summary_line_and_the_report_carry_no_price(world):
    """Public-log rule: counts, classes, tickers, bucket start times; never a price."""
    tmp, per_day, lake = world
    rows = full_store(per_day)
    i = next(i for i, r in enumerate(rows) if r[:2] == ("AAA", "5"))
    rows[i] = rows[i][:6] + (round(rows[i][6] + 0.37, 4), rows[i][7])
    rep = run_on(tmp, lake, rows)
    text = json.dumps(rep) + LP.summary_line(rep)
    prices = {f"{r[j]}" for r in rows for j in (3, 4, 5, 6)}
    assert not any(p in text for p in prices if len(p) > 4)


def test_d_w_m_are_never_compared():
    assert not set(LP.TFS) & {"D", "W", "M"}


# ── review of #6216: brotli, store_absent, store-only symbols, the per-GET deadline, the preflight ─────────────────

def test_the_module_imports_without_brotli():
    """An interpreter without brotli (requirements.txt carries it since 2026-12-23; an older image did not) still
    imports the pass, and runs it digest-only."""
    import subprocess
    import sys
    code = ("import sys; sys.modules['brotli'] = None; import api.services.bars_lake_parity as m; "
            "assert m.pieces_available() is False; print('ok')")
    r = subprocess.run([sys.executable, "-c", code], cwd=Path(__file__).resolve().parents[1], capture_output=True,
                       text=True, timeout=120)
    assert r.returncode == 0 and r.stdout.strip() == "ok", r.stderr[-1500:]


def test_without_brotli_a_differing_cell_is_unclassified_never_a_class(world, monkeypatch):
    tmp, per_day, lake = world
    monkeypatch.setattr(LP, "pieces_available", lambda: False)
    rows = full_store(per_day)
    rows.remove(next(r for r in rows if r[:2] == ("AAA", "60") and r[2] < ts(D2, 0, 0)))
    rep = run_on(tmp, lake, rows)
    c = only(rep, "AAA", "60", D1)
    assert c["verdict"] == "unclassified" and "classes" not in c and rep["pieces"] is False
    assert all(n == 0 for tf in rep["totals"]["classes"].values() for n in tf.values())


def test_a_series_the_store_holds_nothing_of_is_store_absent_never_holes(world):
    tmp, per_day, lake = world
    rows = [r for r in full_store(per_day) if not (r[:2] == ("BBB", "15") and r[2] < ts(D2, 0, 0))]
    rep = run_on(tmp, lake, rows)
    c = only(rep, "BBB", "15", D1)
    assert c["verdict"] == "store_absent" and "classes" not in c and c["lake_n"] > 0
    assert rep["totals"]["classes"]["15"]["hole"] == 0
    # one bar short is still a hole (store_absent fires only on an empty series)
    rows2 = full_store(per_day)
    rows2.remove(next(r for r in rows2 if r[:2] == ("BBB", "15") and r[2] < ts(D2, 0, 0)))
    assert only(run_on(tmp, lake, rows2), "BBB", "15", D1)["classes"] == {"hole": 1}


def test_a_full_run_also_walks_the_store_s_own_tickers(world):
    tmp, per_day, lake = world
    rows = full_store(per_day) + [("ZZZ", "60", ts(D1, 10, 30), 5.0, 5.0, 5.0, 5.0, 1),
                                  ("OLD", "60", ts("2026-06-01", 10, 30), 5.0, 5.0, 5.0, 5.0, 1)]
    rep = run_on(tmp, lake, rows)                                   # no --symbols: a full run
    c = only(rep, "ZZZ", "60", D1)
    assert c["classes"] == {"junk": 1} and c["lake_absent"] is True
    assert rep["universe"] == {"digest": 2, "store_only": 1, "store_scan": True}
    assert "OLD" not in {x["ticker"] for x in rep["cells"]}        # no row in the window: not walked in
    assert " store_only=1 " in LP.summary_line(rep)


def test_the_store_walk_is_bounded_by_the_deadline(world):
    tmp, per_day, lake = world
    db = make_store(tmp / "walk.db", full_store(per_day))
    conn = LP.open_store(db)
    got, complete = LP.store_tickers(conn, [D1, D2], LP.TFS, deadline=0.0, clock=lambda: 1.0)
    assert (got, complete) == ([], False)
    got, complete = LP.store_tickers(conn, [D1, D2], LP.TFS, deadline=10.0, clock=lambda: 1.0)
    conn.close()
    assert (got, complete) == (["AAA", "BBB"], True)


def test_no_lake_get_starts_past_the_deadline(world):
    tmp, per_day, lake = world
    lk = LP.dir_lake(lake)
    lk.deadline, lk.clock = 5.0, lambda: 6.0
    with pytest.raises(LP.BudgetExceeded, match="time"):
        lk.get("state/splits.json")
    assert lk.reads == 0
    t = [0.0]

    def clock():                       # the deadline passes while the digests load
        t[0] += 0.4
        return t[0]
    rep = run_on(tmp, lake, full_store(per_day), budget_s=1.0, clock=clock)
    assert rep["stopped"] == "time" and rep["totals"]["cells"] == 0


def test_the_preflight_refuses_before_any_store_read(world, tmp_path, capsys):
    tmp, per_day, lake = world
    empty = tmp_path / "emptylake"
    empty.mkdir()
    missing_db = tmp_path / "no-such.db"                         # opening it read-only would raise: it is never opened
    assert LP.main(["one", "AAA", "--db", str(missing_db), "--lake", str(empty), "--days", D1, "--any-hour"]) == 4
    err = capsys.readouterr().err.strip().splitlines()
    assert err == ["[lake-parity] refused: no day digest under state/digests/"]
    (lake / "state" / "splits.json").unlink()
    assert LP.main(["one", "AAA", "--db", str(missing_db), "--lake", str(lake), "--days", D1, "--any-hour"]) == 4
    assert "split reference" in capsys.readouterr().err
    assert not missing_db.exists()
