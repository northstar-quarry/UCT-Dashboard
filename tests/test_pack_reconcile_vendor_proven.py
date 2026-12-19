"""bars-api's own vendor-proven writes are recorded reads (api/services/pack_reconcile.py, BARS-API'S OWN VENDOR-PROVEN
WRITES ARE RECORDED READS).

The defect this pins: bars-api's vendor check (`bars_vendor_check`, on from 2026-12-19) writes the vendor's bar over
a stored bar the vendor reads otherwise, and logs it. Those rows reached the worker's store, and so the device packs,
ONLY through the pack reconcile's arbitration, which reads the vendor again. Run 1|20261219T0241Z arbitrated 1,036
symbols before its deadline, its vendor rows filled the object's 250,000 keys, and 688,465 flags went unarbitrated
and were never looked at. A bar bars-api had just corrected from the vendor waited behind all of them.

What is pinned:
  * a flagged bar whose stored key the vendor check wrote, still exactly as written, goes with the check's night
    (20:00 ET, the earliest its read can have been) as its read instant, with no arbitration and no vendor read, and
    the worker takes it when its own read is older;
  * its keys are reserved in the object before the arbitration's rows can fill it;
  * the worker keeps its own row when its read is newer than the check's night (the vendor's later word);
  * a key written over since the check, or one the check's undo put back, is no recorded read: not sent unarbitrated.
Synthetic data: a real bars.db for each side, real packs, a fake vendor (tests/test_pack_reconcile.py's harness).
"""
from __future__ import annotations

from datetime import datetime

import pytest

from api.services import bars_vendor_check as vc
from api.services import pack_reconcile as pr
from api.services import settle_share
from tests.test_pack_reconcile import (DIA_T, ET, MON, WORKER_SEAL, _key, _load, _published, _row, _seal,  # noqa: F401
                                       _worker_db, r2, sq)

NIGHT = 20261211                                         # the vendor check's night: Friday 12-11
NIGHT_AT = float(datetime(2026, 12, 11, 20, 0, tzinfo=ET).timestamp())
OLDER = float(datetime(2026, 12, 11, 16, 30, tzinfo=ET).timestamp())   # the worker's read before the check's night
TFS = ("5", "15", "30", "60")


def _checked(sym="DIA", t=DIA_T, shift=0, undone=None):
    """bars-api's vendor check wrote `sym`'s bars holding `t` (every timeframe) on NIGHT: the log's post-image is the
    stored row (`shift` shares off it: something wrote over it since); `undone`: the undo's instant."""
    def before(sq):
        c = sq._conn()
        for ddl in vc._DDL:
            c.execute(ddl)
        for tf in TFS:
            k = _key(tf, t)
            r = _row(sq, sym, tf, k)
            c.execute("INSERT INTO vendor_check_log VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                      (NIGHT, sym, tf, k, r[1], r[2], r[3], r[4], int(r[5]) - 777, r[1], r[2], r[3], r[4],
                       int(r[5]) + shift, undone))
        c.commit()
    return before


def _worker(sq, monkeypatch, tmp_path, old, seal):
    _worker_db(sq, tmp_path, monkeypatch)
    _load(sq, old)
    for tf in TFS:
        _seal(sq, "DIA", tf, seal)


def test_a_bar_the_vendor_check_corrected_reaches_the_worker_with_no_vendor_read(sq, r2, monkeypatch, tmp_path):
    """No arbitration at all (N = 0): before, DIA 12-07 09:30 was 'unrecorded' and never sent."""
    monkeypatch.setenv("PACK_RECONCILE_ARBITRATE_N", "0")
    st, obj, old, new = _published(sq, r2, monkeypatch, before=_checked())
    assert st["arbitration"]["calls"] == 0 and st["proven"] == 4, "main 5 / 15 / 30 / 60: no vendor read spent"
    dia = obj["tickers"]["DIA"]["rows"]
    for tf in TFS:
        row = next(r for r in dia[tf] if r[0] == _key(tf, DIA_T))
        assert row[6] == NIGHT_AT, f"{tf}: the check's night is the row's read instant"
    _worker(sq, monkeypatch, tmp_path, old, OLDER)
    got = settle_share.apply_day(obj, write=True)
    want = next(b["v"] for b in new["DIA"][MON] if b["t"] == DIA_T)
    assert _row(sq, "DIA", "5", DIA_T)[5] == want, "the corrected bar is the worker's now (the next pack's)"
    assert {(c["tf"], c["t"]) for c in got["changes"] if c["sym"] == "DIA"} == {(tf, _key(tf, DIA_T)) for tf in TFS}


def test_the_worker_keeps_its_own_row_when_its_read_is_newer_than_the_checks_night(sq, r2, monkeypatch, tmp_path):
    monkeypatch.setenv("PACK_RECONCILE_ARBITRATE_N", "0")
    _st, obj, old, _new = _published(sq, r2, monkeypatch, before=_checked())
    _worker(sq, monkeypatch, tmp_path, old, NIGHT_AT + 60)      # the worker read the vendor after the check could have
    held = _row(sq, "DIA", "5", DIA_T)
    got = settle_share.apply_day(obj, write=True)
    assert [c for c in got["changes"] if c["sym"] == "DIA"] == [] and got["newer_read"] >= 4
    assert _row(sq, "DIA", "5", DIA_T) == held


@pytest.mark.parametrize("kw, why", [({"shift": 1}, "written over since the check"),
                                      ({"undone": NIGHT_AT + 9}, "the check's undo put it back")])
def test_a_key_written_over_since_or_undone_is_no_recorded_read(sq, r2, monkeypatch, kw, why):
    monkeypatch.setenv("PACK_RECONCILE_ARBITRATE_N", "0")
    st, obj, _old, _new = _published(sq, r2, monkeypatch, before=_checked(**kw))
    assert st["proven"] == 0 and "DIA" not in obj["tickers"], f"{why}: unrecorded, not sent"


def test_the_proven_keys_are_reserved_before_the_arbitration_fills_the_object(sq, r2, monkeypatch):
    """A cap the arbitration's rows alone would fill: the proven bar still travels, and is never arbitrated."""
    monkeypatch.setenv("PACK_RECONCILE_MAX_ROWS", "8")
    seen = []
    real = pr.arbitrate
    monkeypatch.setattr(pr, "arbitrate", lambda flags, **kw: seen.append(
        ({pr._fid(f) for f in flags}, kw["cap"])) or real(flags, **kw))
    st, obj, _old, _new = _published(sq, r2, monkeypatch, before=_checked())
    ids, cap = seen[0]
    assert not any(i[0] == "DIA" and i[3] == _key(i[2], DIA_T) and i[1] == "main" for i in ids), "never arbitrated"
    assert st["proven_reserved"] == 4 and cap == 8 - 4, "its four keys are held back from the arbitration's cap"
    dia = obj["tickers"]["DIA"]["rows"]
    assert all(_key(tf, DIA_T) in [r[0] for r in dia[tf]] for tf in TFS), "the proven bar is in the object"
    assert st["keys"] <= 8


def test_the_reserve_is_at_most_half_the_object():
    flags = [{"sym": "X", "pack": "main", "tf": "5", "t": 1000 + 300 * i} for i in range(10)]
    ids = {pr._fid(f) for f in flags}
    real = pr.span_keys
    try:
        pr.span_keys = lambda c, f: {"5": {int(f["t"])}}
        assert pr._reserve(flags, ids, 100, conn=object()) == 10
        assert pr._reserve(flags, ids, 8, conn=object()) == 4
    finally:
        pr.span_keys = real


def test_the_checks_night_is_its_earliest_read():
    assert pr._night_start(NIGHT) == NIGHT_AT
    assert pr.VENDOR_CHECK_FROM_MIN == 20 * 60, "bars_vendor_check._must_stop: never 04:00-20:00 ET"


def test_the_object_takes_the_proven_bars_before_any_other_unarbitrated_one(sq, r2, monkeypatch):
    """DIA 12-04 10:30 (+1,760,001, the larger) carries a settle record, DIA 12-07 09:30 (+4,500) the vendor check's:
    with room for one bar, the vendor check's goes (it was read from the vendor; a larger flag is no better proven)."""
    from tests.test_pack_reconcile import DIA_T2, WORKER_SEAL as SEAL, _file, _record
    settle = _record(SEAL + 3600, ("DIA", DIA_T2))

    def both(sq):
        settle(sq)
        _checked()(sq)
    monkeypatch.setenv("PACK_RECONCILE_ARBITRATE_N", "0")
    _published(sq, r2, monkeypatch, before=both)
    flags = [f for f in _file()["flags"] if f["pack"] == "main" and f["tf"] == "5" and f["sym"] == "DIA"]
    assert sorted(f["t"] for f in flags) == sorted([DIA_T, DIA_T2])
    first = pr.proven_flags(flags)
    assert first == {("DIA", "main", "5", DIA_T)}
    obj, _cs = pr.build_object(flags, write_at=1.0, cap=4, first=first)
    assert [r[0] for r in obj["tickers"]["DIA"]["rows"]["5"]] == [DIA_T]
    obj, _cs = pr.build_object(flags, write_at=1.0, cap=4)
    assert [r[0] for r in obj["tickers"]["DIA"]["rows"]["5"]] == [DIA_T2], "control: without it, the largest first"
