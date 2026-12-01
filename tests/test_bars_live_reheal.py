"""The premarket re-heal (2026-12-01): at 04:30 / 06:00 / 09:00 / 09:35 ET, the covered names' minutes since 04:00 are
re-read from the vendor and a MATERIALLY different stored row is replaced, undo-logged first.

Why: the 12-01 reseal reconcile replaced 1,876 1m rows in 294 symbols at 04:00-04:05 ET (KORU 11-18 04:01: stored
v 40,409 l 7.00, vendor v 1,900,088 l 6.73). A real bars.db in a temp dir, a stubbed vendor (`bars_live_store._fetch`)
that records every call. No real market data.
"""
from __future__ import annotations

import threading
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_live_store as bls
from api.services import reseal_backfill as rb
from api.services import reseal_cleanup as rc

_ET = ZoneInfo("America/New_York")
_DAY = (2026, 11, 11)                    # a Wednesday, a full NYSE session
_HOLIDAY = (2026, 11, 26)                # Thanksgiving


def _ts(h, mi, day=_DAY) -> int:
    return int(datetime(*day, h, mi, tzinfo=_ET).timestamp())


def _at(h, mi, s=0, day=_DAY) -> datetime:
    return datetime(*day, h, mi, s, tzinfo=_ET)


def _bar(t, p=10.0, v=1000):
    return {"t": t, "o": p, "h": p + 0.05, "l": p - 0.05, "c": p + 0.01, "v": v}


@pytest.fixture
def env(tmp_path, monkeypatch):
    from api.services import bars_sqlite as sq
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))     # the done-slot file stays in the test's dir
    sq.bump_db_epoch()
    sq.init_db()
    bls._reset_for_tests()
    monkeypatch.setattr(bls, "enabled", lambda: True)
    monkeypatch.setattr(bls, "REHEAL_ENABLED", True)
    monkeypatch.setattr(rb, "running", lambda: False)
    monkeypatch.setattr(rc, "running", lambda: False)
    takes = []
    monkeypatch.setattr(bls, "_settle_take", lambda: takes.append(1))
    monkeypatch.setattr(bls, "_now_wall", lambda: float(_ts(23, 0)))     # long after every bucket (overridden below)
    vendor = {"rows": {}, "calls": [], "hook": None}

    def _fetch(sym, mult, frm, to):
        vendor["calls"].append((sym, mult, frm, to))
        if vendor["hook"]:
            vendor["hook"](sym, mult)
        return [dict(b) for b in vendor["rows"].get((sym, str(mult)), [])]
    monkeypatch.setattr(bls, "_fetch", _fetch)
    vendor["takes"] = takes
    yield sq, vendor
    bls._reset_for_tests()
    sq.bump_db_epoch()


def _stored(sq, sym, tf, t):
    r = sq._conn().execute("SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts=?",
                           (sym, tf, t)).fetchone()
    return None if r is None else tuple(r)


def _cover(sym, tf="1"):
    with bls._lock:
        (bls._covered1 if tf == "1" else bls._covered5).add(sym)


# ── slot timing ──────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("when, slot", [
    (_at(4, 29), None), (_at(4, 30), 270), (_at(5, 55), 270), (_at(5, 56), None),
    (_at(6, 0), 360), (_at(9, 0), 540), (_at(9, 31), None), (_at(9, 35), 575), (_at(9, 50), 575), (_at(9, 51), None),
    (_at(4, 30, day=_HOLIDAY), None), (_at(6, 0, day=(2026, 11, 14)), None),    # a holiday, a Saturday
])
def test_a_slot_is_due_only_inside_its_window_on_a_trading_day(env, when, slot):
    assert bls.reheal_due(when) == slot


def test_each_slot_runs_once_per_day_and_the_done_set_survives_a_restart(env):
    sq, vendor = env
    assert bls.reheal_due(_at(4, 31)) == 270
    bls.reheal_pass(270, _at(4, 31))
    assert bls.reheal_due(_at(4, 40)) is None
    bls._reset_for_tests()                                    # a restart: the done set is read from disk
    assert bls.reheal_due(_at(4, 40)) is None
    assert bls.reheal_due(_at(6, 1)) == 360
    assert bls.reheal_due(_at(4, 31, day=(2026, 11, 12))) == 270          # a new day starts empty


def test_the_kill_switch_and_the_live_tier_gate_the_slot(env, monkeypatch):
    monkeypatch.setattr(bls, "REHEAL_ENABLED", False)
    assert bls.reheal_due(_at(4, 31)) is None
    monkeypatch.setattr(bls, "REHEAL_ENABLED", True)
    monkeypatch.setattr(bls, "enabled", lambda: False)
    assert bls.reheal_due(_at(4, 31)) is None


# ── material vs immaterial; never deletes ───────────────────────────────────────────────────────────────────────

def test_a_thin_stored_minute_is_replaced_and_a_few_late_shares_are_not(env):
    sq, vendor = env
    thin, late, kept = _ts(4, 1), _ts(4, 2), _ts(4, 3)
    sq.put_bars("KORU", "1", [_bar(thin, 7.0, 40409), _bar(late, 7.0, 30000), _bar(kept, 7.0, 500)])
    _cover("KORU")
    vendor["rows"][("KORU", "1")] = [
        {"t": thin, "o": 7.0, "h": 7.05, "l": 6.73, "c": 7.01, "v": 1900088},     # material: low and volume
        {"t": late, "o": 7.0, "h": 7.05, "l": 6.95, "c": 7.01, "v": 30040},       # 40 late shares: immaterial
    ]                                                                              # `kept`: the vendor lacks it
    out = bls.reheal_pass(270, _at(4, 31))
    assert _stored(sq, "KORU", "1", thin)[3:] == (6.73, 7.01, 1900088)
    assert _stored(sq, "KORU", "1", late)[5] == 30000
    assert _stored(sq, "KORU", "1", kept) is not None                              # never deleted
    assert (out["rows_replaced"], out["rows_immaterial"], out["ended"]) == (1, 1, "done")
    assert bls.status()["reheal"]["rows_replaced"] == 1


def test_the_5m_tier_is_reheald_for_the_5m_covered_names(env):
    sq, vendor = env
    t = _ts(4, 0)
    sq.put_bars("SPY", "5", [_bar(t, 500.0, 100)])
    _cover("SPY", "5")
    vendor["rows"][("SPY", "5")] = [_bar(t, 500.0, 90000)]
    bls.reheal_pass(270, _at(4, 31))
    assert _stored(sq, "SPY", "5", t)[5] == 90000
    assert [(c[0], c[1]) for c in vendor["calls"]] == [("SPY", 5)]


def test_the_read_runs_from_the_extended_open_to_the_slot(env):
    sq, vendor = env
    _cover("KORU")
    bls.reheal_pass(360, _at(6, 1))
    _sym, _m, frm, to = vendor["calls"][0]
    assert (frm, to) == (_ts(4, 0) * 1000, _ts(6, 0) * 1000 - 1)


# ── the forming minute ──────────────────────────────────────────────────────────────────────────────────────────

def test_the_forming_minute_and_a_just_closed_one_are_never_written(env, monkeypatch):
    sq, vendor = env
    monkeypatch.setattr(bls, "_now_wall", lambda: float(_ts(9, 35) + 30))        # 09:35:30, lag 120 s
    rows = {t: _bar(t, 20.0, 100) for t in (_ts(9, 32), _ts(9, 33), _ts(9, 34))}
    sq.put_bars("ABC", "1", list(rows.values()))
    _cover("ABC")
    vendor["rows"][("ABC", "1")] = [_bar(t, 21.0, 5000) for t in rows]
    out = bls.reheal_pass(575, _at(9, 35))
    assert _stored(sq, "ABC", "1", _ts(9, 32))[1] == 21.0        # closed 09:33:00 <= 09:33:30: written
    assert _stored(sq, "ABC", "1", _ts(9, 33))[1] == 20.0        # closed 09:34:00: still filling
    assert _stored(sq, "ABC", "1", _ts(9, 34))[1] == 20.0        # the forming minute
    assert out["rows_forming_skipped"] == 2


def test_a_bucket_past_the_slot_is_never_written(env):
    sq, vendor = env
    t = _ts(4, 30)                                               # the slot's own minute: forming at the slot
    sq.put_bars("ABC", "1", [_bar(t, 20.0, 100)])
    _cover("ABC")
    vendor["rows"][("ABC", "1")] = [_bar(t, 21.0, 5000)]
    bls.reheal_pass(270, _at(4, 30))
    assert _stored(sq, "ABC", "1", t)[1] == 20.0


# ── yields to the settle and the reseal ─────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("who", ["settle_running", "settle_gate", "reseal", "cleanup"])
def test_no_pass_starts_while_the_settle_or_a_reseal_runs(env, monkeypatch, who):
    sq, vendor = env
    _cover("ABC")
    if who == "settle_running":
        bls._settle["running"] = True
    elif who == "settle_gate":
        bls._settle_gate.acquire()
    elif who == "reseal":
        monkeypatch.setattr(rb, "running", lambda: True)
    else:
        monkeypatch.setattr(rc, "running", lambda: True)
    try:
        out = bls.reheal_pass(270, _at(4, 31))
    finally:
        if who == "settle_gate":
            bls._settle_gate.release()
        bls._settle["running"] = False
    assert "refused" in out and vendor["calls"] == []
    assert bls.reheal_due(_at(4, 31)) == 270                      # not marked done: retried in the window


def test_a_reseal_starting_mid_pass_stops_the_workers_and_the_slot_stays_open(env, monkeypatch):
    sq, vendor = env
    monkeypatch.setattr(bls, "REHEAL_WORKERS", 1)
    for s_ in ("AAA", "BBB", "CCC"):
        _cover(s_)
    flag = {"on": False}
    monkeypatch.setattr(rb, "running", lambda: flag["on"])
    vendor["hook"] = lambda sym, mult: flag.update(on=True)
    out = bls.reheal_pass(270, _at(4, 31))
    assert len(vendor["calls"]) == 1 and out["ended"] == "yielded to reseal"
    flag["on"] = False
    assert bls.reheal_due(_at(4, 32)) == 270


# ── the undo pre-image ──────────────────────────────────────────────────────────────────────────────────────────

def test_each_replaced_row_is_undo_logged_with_its_stored_values_first(env):
    sq, vendor = env
    t, gap = _ts(4, 1), _ts(4, 2)
    sq.put_bars("KORU", "1", [_bar(t, 7.0, 40409)])
    _cover("KORU")
    vendor["rows"][("KORU", "1")] = [_bar(t, 7.0, 1900088), _bar(gap, 7.1, 5000)]
    out = bls.reheal_pass(270, _at(4, 31))
    logged = sq._conn().execute("SELECT tf, ts, o, v, reason FROM reseal_changes WHERE sym='KORU' ORDER BY ts").fetchall()
    assert [tuple(r) for r in logged] == [("1", t, 7.0, 40409, "pm-reheal"), ("1", gap, None, None, "insert")]
    assert out["undo_logged"] == 2
    rb.restore_changes("KORU")
    assert _stored(sq, "KORU", "1", t)[5] == 40409 and _stored(sq, "KORU", "1", gap) is None


def test_a_full_undo_log_writes_nothing_and_ends_the_pass(env, monkeypatch):
    sq, vendor = env
    monkeypatch.setattr(rb, "CHANGES_MAX", 0)
    t = _ts(4, 1)
    sq.put_bars("KORU", "1", [_bar(t, 7.0, 40409)])
    _cover("KORU")
    vendor["rows"][("KORU", "1")] = [_bar(t, 7.0, 1900088)]
    out = bls.reheal_pass(270, _at(4, 31))
    assert _stored(sq, "KORU", "1", t)[5] == 40409 and out["ended"] == "undo log full"


# ── pacing ──────────────────────────────────────────────────────────────────────────────────────────────────────

def test_every_vendor_read_takes_a_token_from_the_settles_bucket_first(env, monkeypatch):
    sq, vendor = env
    order = []
    monkeypatch.setattr(bls, "_settle_take", lambda: order.append("take"))
    vendor["hook"] = lambda sym, mult: order.append("fetch")
    monkeypatch.setattr(bls, "REHEAL_WORKERS", 1)
    for s_ in ("AAA", "BBB"):
        _cover(s_)
    _cover("AAA", "5")
    bls.reheal_pass(270, _at(4, 31))
    assert order == ["take", "fetch"] * 3


def test_one_pass_at_a_time(env):
    sq, vendor = env
    _cover("ABC")
    bls._reheal_gate.acquire()
    try:
        assert "refused" in bls.reheal_pass(270, _at(4, 31))
    finally:
        bls._reheal_gate.release()
    assert vendor["calls"] == []


def test_the_loop_thread_leaves_the_serving_cpu():
    import inspect
    src = inspect.getsource(bls.start)
    assert "_cpu_pin.bg(_reheal_loop)" in src
    assert "_cpu_pin.bg(_worker)" in inspect.getsource(bls._reheal_pass_gated)
