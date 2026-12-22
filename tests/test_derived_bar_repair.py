"""tools/derived_bar_repair.py: closed 30m / 60m rows that are not the resample of their own stored 15m (2026-12-22).

A real bars.db in a temp dir. The frozen hour is production's: UBER 60m 12-21 09:30 stored at 1,734,257 shares (the 09:30
15m and part of 09:45, the hour at ~09:47 ET) under four 15m summing to 3,466,871. Pinned:
  * the comparison: the frozen bar is a `fix` (new = the resample); the CONTROL, a bar equal to its resample, is `same`;
    a difference under pack_reconcile's noise floor is `same`; a stored bar holding MORE shares is `base_short` and never
    planned; another basis is `basis`; a bucket of the cutoff session is `open`;
  * the dry run is read-only (no write connection, the file's bytes unchanged) and plans exactly the `fix` rows;
  * apply writes only a reviewed plan (sha256), compare-and-set (a second apply races), logs in the same transaction,
    moves history_rev from the bucket, refuses outside quiet hours and on a pending split; undo puts the row back.
"""
import hashlib
import io
import json
import os
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from tools import derived_bar_repair as dr

ET = ZoneInfo("America/New_York")


def at(d, h, m):
    return int(datetime(2026, 12, d, h, m, tzinfo=ET).timestamp())


def fifteen(o, h, l, c, v, t):
    return {"t": t, "o": o, "h": h, "l": l, "c": c, "v": v}


# UBER 15m 12-21 09:30..10:15 (lows and volumes from production; o/h/c of the bucket's ends as the 60m shows them)
UBER15 = [fifteen(60.28, 60.87, 60.215, 60.40, 1350207, at(21, 9, 30)),
          fifteen(60.40, 60.55, 60.18, 60.30, 768701, at(21, 9, 45)),
          fifteen(60.30, 60.45, 59.83, 60.10, 812169, at(21, 10, 0)),
          fifteen(60.10, 60.35, 60.095, 60.25, 535794, at(21, 10, 15))]
FULL = (60.28, 60.87, 59.83, 60.25, 3466871)
FROZEN = (60.28, 60.87, 60.215, 60.30, 1734257)
CUTOFF = 20261222
NOW = at(22, 20, 30)


def row(t, five):
    return (t, *five)


def test_the_frozen_hour_is_a_fix_and_its_control_is_same():
    t = at(21, 9, 30)
    counts, found = dr.compare("60", [row(t, FROZEN)], [tuple(b.values()) for b in UBER15], CUTOFF)
    assert counts["fix"] == 1 and found[0]["kind"] == "fix"
    assert found[0]["old"] == list(FROZEN) and found[0]["new"] == list(FULL)
    counts, found = dr.compare("60", [row(t, FULL)], [tuple(b.values()) for b in UBER15], CUTOFF)
    assert (counts["same"], counts["fix"], found) == (1, 0, [])


def test_under_the_noise_floor_is_same_more_shares_is_base_short_another_basis_is_basis():
    t = at(21, 9, 30)
    base = [tuple(b.values()) for b in UBER15]
    near = FULL[:4] + (FULL[4] - 99,)                     # < max(100, 0.1%): rounding, not a difference
    assert dr.compare("60", [row(t, near)], base, CUTOFF)[0]["same"] == 1
    more = FULL[:4] + (FULL[4] + 50_000,)                 # the 15m may lack rows: never lowered
    counts, found = dr.compare("60", [row(t, more)], base, CUTOFF)
    assert counts["base_short"] == 1 and found[0]["kind"] == "base_short"
    doubled = tuple(p * 2 for p in FULL[:4]) + (FULL[4],)
    assert dr.compare("60", [row(t, doubled)], base, CUTOFF)[0]["basis"] == 1


def test_the_cutoff_session_and_a_bucket_without_15m_are_left_out():
    t = at(21, 9, 30)
    base = [tuple(b.values()) for b in UBER15]
    assert dr.compare("60", [row(t, FROZEN)], base, 20261221)[0]["open"] == 1
    assert dr.compare("60", [row(at(21, 11, 30), FROZEN)], base, CUTOFF)[0]["no_base"] == 1


def test_thirty_minute_rows_too():
    t = at(21, 9, 30)
    frozen30 = (60.28, 60.87, 60.215, 60.30, 1734257)
    counts, found = dr.compare("30", [row(t, frozen30)], [tuple(b.values()) for b in UBER15], CUTOFF)
    assert counts["fix"] == 1 and found[0]["new"][4] == 1350207 + 768701


# ── on a real store ──────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.fixture
def store(tmp_path, monkeypatch):
    from api.services import bars_sqlite as sq, bars_vendor_check as vc
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(vc, "PAUSE_S", 0.0)
    sq.bump_db_epoch()
    sq.init_db()
    sq.put_bars("UBER", "15", [dict(b) for b in UBER15])
    sq.put_bars("UBER", "60", [{"t": at(21, 9, 30), **dict(zip("ohlcv", FROZEN))}])
    sq.put_bars("UBER", "30", [{"t": at(21, 9, 30), "o": 60.28, "h": 60.87, "l": 60.18, "c": 60.30, "v": 2118908},
                               {"t": at(21, 10, 0), "o": 60.30, "h": 60.45, "l": 59.83, "c": 60.25, "v": 1347963}])
    # the CONTROL ticker: its 60m is its 15m's resample
    sq.put_bars("MRK", "15", [dict(b, v=b["v"] // 10) for b in UBER15])
    from api.services import bars_fetch
    sq.put_bars("MRK", "60", bars_fetch._resample_derived("60", [dict(b, v=b["v"] // 10) for b in UBER15]))
    c = sq._conn()
    c.commit()
    yield sq


def _files(tmp_path):
    return {p: hashlib.sha256(open(os.path.join(tmp_path, p), "rb").read()).hexdigest()
            for p in sorted(os.listdir(tmp_path)) if p in ("bars.db", "bars.db-wal")}   # -shm: a reader's own marks


def _scan(sq):
    plan = io.StringIO()
    out = dr.scan(sq._DB_PATH, days=10, cutoff_ymd=CUTOFF, now=NOW, pause_s=0, plan_out=plan)
    return out, [json.loads(x) for x in plan.getvalue().splitlines()]


def test_dry_run_is_read_only_and_plans_only_the_fix(store, tmp_path, monkeypatch):
    sq = store
    sq._conn().execute("PRAGMA wal_checkpoint(TRUNCATE)")
    before = _files(tmp_path)

    def no_write_connection(*a, **k):
        raise AssertionError("the dry run opened the store's write connection")
    monkeypatch.setattr(sq, "_conn", no_write_connection)
    out, plan = _scan(sq)
    assert _files(tmp_path) == before
    assert out["tickers"] == 2 and out["tickers_to_fix"] == 1
    assert out["tfs"]["60"]["fix"] == 1 and out["tfs"]["60"]["same"] == 1      # UBER's frozen hour; MRK's control
    assert out["tfs"]["30"]["same"] == 2 and out["tfs"]["30"]["fix"] == 0
    assert plan == [{"sym": "UBER", "tf": "60", "t": at(21, 9, 30), "old": list(FROZEN), "new": list(FULL)}]
    assert out["by_session"] == {"20261221": {"fix": 1, "base_short": 0}}


def _plan_file(tmp_path, plan):
    p = tmp_path / "plan.jsonl"
    p.write_text("".join(json.dumps(r) + "\n" for r in plan), encoding="utf-8")
    return str(p), hashlib.sha256(p.read_bytes()).hexdigest()


QUIET = datetime(2026, 12, 22, 22, 0, tzinfo=ET)


def test_apply_writes_the_reviewed_plan_compare_and_set_logged_and_undoable(store, tmp_path):
    sq = store
    _out, plan = _scan(sq)
    path, sha = _plan_file(tmp_path, plan)
    rev0 = sq.series_meta("UBER", "60").get("history_rev")
    res = dr.apply(dr.load_plan(path, sha), "t1", now=QUIET, pending=set(), must_stop=lambda now: False)
    assert (res["written"], res["raced"]) == (1, 0)
    t = at(21, 9, 30)
    assert tuple(sq._conn().execute("SELECT o,h,l,c,v FROM ohlcv WHERE ticker='UBER' AND tf='60' AND ts=?",
                                    (t,)).fetchone()) == FULL
    meta = sq.series_meta("UBER", "60")
    assert meta["history_rev"] != rev0 and meta["history_changed_from"] == t   # devices holding the bar replace it
    logged = sq._conn().execute(f"SELECT run, ticker, tf, ts, v, v2, undone FROM {dr.LOG_TABLE}").fetchall()
    assert logged == [("t1", "UBER", "60", t, FROZEN[4], FULL[4], None)]
    # the same plan again: the row is no longer the plan's `old` (compare-and-set), nothing written
    again = dr.apply(dr.load_plan(path, sha), "t2", now=QUIET, pending=set(), must_stop=lambda now: False)
    assert (again["written"], again["raced"]) == (0, 1)
    assert dr.undo("t1")["undone"] == 1
    assert tuple(sq._conn().execute("SELECT o,h,l,c,v FROM ohlcv WHERE ticker='UBER' AND tf='60' AND ts=?",
                                    (t,)).fetchone()) == FROZEN
    assert dr.undo("t1")["undone"] == 0                                     # once


def test_apply_refuses_outside_quiet_hours_a_pending_split_and_an_unreviewed_plan(store, tmp_path):
    sq = store
    _out, plan = _scan(sq)
    path, sha = _plan_file(tmp_path, plan)
    from api.services import bars_vendor_check as vc
    assert vc._must_stop(datetime(2026, 12, 22, 10, 0, tzinfo=ET)) is True
    res = dr.apply(dr.load_plan(path, sha), "t1", now=datetime(2026, 12, 22, 10, 0, tzinfo=ET), pending=set())
    assert "refused" in res
    res = dr.apply(dr.load_plan(path, sha), "t1", now=QUIET, pending={"UBER"}, must_stop=lambda now: False)
    assert (res["written"], res["split_pending"]) == (0, 1)
    with pytest.raises(SystemExit):
        dr.load_plan(path, "0" * 64)
    t = at(21, 9, 30)
    assert tuple(sq._conn().execute("SELECT o,h,l,c,v FROM ohlcv WHERE ticker='UBER' AND tf='60' AND ts=?",
                                    (t,)).fetchone()) == FROZEN


def test_an_overnight_bucket_is_counted_and_planned_only_when_asked(store):
    """The worker's measured residue (2026-12-22): overnight 21:00 ET buckets whose 15m gained a late print. Counted under
    `parts.overnight`; the default plan (rth, ext) leaves them out; asked for, they are planned."""
    sq = store
    night = [fifteen(257.7, 257.8, 256.3, 257.6, 39773, at(15, 21, 0)),
             fifteen(257.6, 257.7, 257.1, 257.3, 5409, at(15, 21, 15))]
    sq.put_bars("GOOG", "15", [dict(b) for b in night])
    sq.put_bars("GOOG", "30", [{"t": at(15, 21, 0), "o": 257.4, "h": 257.7, "l": 257.1, "c": 257.3, "v": 12159}])
    sq._conn().commit()
    assert dr.part_of(at(15, 21, 0)) == "overnight" and dr.part_of(at(21, 9, 30)) == "rth"
    assert dr.part_of(at(21, 8, 0)) == "ext" and dr.part_of(at(21, 16, 0)) == "ext"
    plan = io.StringIO()
    out = dr.scan(sq._DB_PATH, days=10, cutoff_ymd=CUTOFF, now=NOW, pause_s=0, plan_out=plan)
    assert out["parts"]["overnight"]["30"]["fix"] == 1
    assert out["parts"]["rth"]["60"]["fix"] == 1                          # UBER's frozen hour
    assert [json.loads(x)["sym"] for x in plan.getvalue().splitlines()] == ["UBER"]
    plan = io.StringIO()
    dr.scan(sq._DB_PATH, days=10, cutoff_ymd=CUTOFF, now=NOW, pause_s=0, plan_out=plan,
            parts=("rth", "ext", "overnight"))
    assert sorted(json.loads(x)["sym"] for x in plan.getvalue().splitlines()) == ["GOOG", "UBER"]
