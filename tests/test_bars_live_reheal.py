"""The premarket re-heal (2026-12-01): at 04:30 / 06:00 / 09:00 ET, the covered names' minutes since 04:00 are re-read
from the vendor and a MATERIALLY different stored row is replaced, undo-logged first. Never in the session; the stream
keeps its recent minutes; derived tiers follow a 5m change; a 1m-covered name's 5m is built locally (review of #3594).

Why: the 12-01 reseal reconcile replaced 1,876 1m rows in 294 symbols at 04:00-04:05 ET (KORU 11-18 04:01: stored
v 40,409 l 7.00, vendor v 1,900,088 l 6.73). A real bars.db in a temp dir, a stubbed vendor (`bars_live_store._fetch`)
that records every call, a stubbed wall clock (`bars_live_store._now_wall`). No real market data.
"""
from __future__ import annotations

import threading
import time
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch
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
    clock = {"t": float(_ts(4, 50))}                  # the 04:30 slot's read, 20 min after it
    monkeypatch.setattr(bls, "_now_wall", lambda: clock["t"])
    vendor = {"rows": {}, "calls": [], "hook": None, "clock": clock, "takes": takes}

    def _fetch(sym, mult, frm, to):
        vendor["calls"].append((sym, mult, frm, to))
        if vendor["hook"]:
            vendor["hook"](sym, mult)
        return [dict(b) for b in vendor["rows"].get((sym, str(mult)), [])
                if vendor.get("any_range") or frm // 1000 <= b["t"] <= to // 1000]
    monkeypatch.setattr(bls, "_fetch", _fetch)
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


# ── slot timing; never in the session ───────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("when, slot", [
    (_at(4, 29), None), (_at(4, 30), 270), (_at(5, 55), 270), (_at(5, 56), None),
    (_at(6, 0), 360), (_at(9, 0), 540), (_at(9, 15), 540), (_at(9, 16), None),
    (_at(9, 35), None), (_at(9, 30), None), (_at(12, 0), None),                    # no slot in the session
    (_at(4, 30, day=_HOLIDAY), None), (_at(6, 0, day=(2026, 11, 14)), None),    # a holiday, a Saturday
])
def test_a_slot_is_due_only_inside_its_window_on_a_trading_day(env, when, slot):
    assert bls.reheal_due(when) == slot


def test_no_slot_window_reaches_the_session_write_window():
    from api.services import rth_write_budget
    ws = rth_write_budget.WINDOW_START.hour * 60 + rth_write_budget.WINDOW_START.minute
    assert all(last < ws for _slot, last in bls.REHEAL_SLOTS)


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


def test_a_pass_never_starts_in_the_session(env):
    sq, vendor = env
    _cover("ABC")
    vendor["clock"]["t"] = float(_ts(9, 26))
    out = bls.reheal_pass(540, _at(9, 26))
    assert out == {"refused": "session"} and vendor["calls"] == []


def test_a_pass_stops_before_the_session_and_resumes_its_progress(env, monkeypatch):
    sq, vendor = env
    monkeypatch.setattr(bls, "REHEAL_WORKERS", 1)
    for s_ in ("AAA", "BBB", "CCC"):
        _cover(s_)
    vendor["clock"]["t"] = float(_ts(9, 10))

    def _late(sym, mult):
        vendor["clock"]["t"] = float(_ts(9, 21))               # past the deadline (09:25 - 5 min)
    vendor["hook"] = _late
    out = bls.reheal_pass(540, _at(9, 10))
    assert out["ended"] == "timed out" and len(vendor["calls"]) == 1
    vendor["hook"] = None
    vendor["clock"]["t"] = float(_ts(9, 12))
    assert bls.reheal_due(_at(9, 12)) == 540                   # not marked done short
    bls._reset_for_tests()                                    # the progress survives a restart
    for s_ in ("AAA", "BBB", "CCC"):
        _cover(s_)
    out = bls.reheal_pass(540, _at(9, 12))
    assert (out["resumed_skipped"], out["ended"], len(vendor["calls"])) == (1, "done", 3)
    assert len({c[0] for c in vendor["calls"]}) == 3
    assert bls.reheal_due(_at(9, 13)) is None


def test_workers_stop_the_moment_the_session_window_opens(env, monkeypatch):
    sq, vendor = env
    monkeypatch.setattr(bls, "REHEAL_WORKERS", 1)
    monkeypatch.setattr(bls, "REHEAL_RTH_MARGIN_S", -3600)     # the deadline alone would not stop it
    for s_ in ("AAA", "BBB"):
        _cover(s_)
    vendor["clock"]["t"] = float(_ts(9, 10))

    def _open(sym, mult):
        vendor["clock"]["t"] = float(_ts(9, 25))
    vendor["hook"] = _open
    out = bls.reheal_pass(540, _at(9, 10))
    assert len(vendor["calls"]) == 1 and out["ended"] == "timed out"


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


def test_the_5m_tier_is_reheald_from_the_vendor_for_a_5m_only_name(env):
    sq, vendor = env
    t = _ts(4, 0)
    sq.put_bars("SPY", "5", [_bar(t, 500.0, 100)])
    _cover("SPY", "5")
    vendor["rows"][("SPY", "5")] = [_bar(t, 500.0, 90000)]
    bls.reheal_pass(270, _at(4, 31))
    assert _stored(sq, "SPY", "5", t)[5] == 90000
    assert [(c[0], c[1]) for c in vendor["calls"]] == [("SPY", 5)]


def test_a_1m_covered_names_5m_is_built_from_its_healed_1m_with_no_vendor_5m_call(env):
    sq, vendor = env
    t0 = _ts(4, 0)
    sq.put_bars("KORU", "1", [_bar(t0 + 60 * i, 7.0, 100) for i in range(5)])
    sq.put_bars("KORU", "5", [{"t": t0, "o": 7.0, "h": 7.05, "l": 6.95, "c": 7.01, "v": 500}])
    _cover("KORU")
    _cover("KORU", "5")
    vendor["rows"][("KORU", "1")] = [_bar(t0 + 60 * i, 7.0, 20000) for i in range(5)]
    out = bls.reheal_pass(270, _at(4, 31))
    assert [(c[0], c[1]) for c in vendor["calls"]] == [("KORU", 1)]
    assert _stored(sq, "KORU", "5", t0)[5] == 100000
    assert out["local5_series"] == 1


def test_the_read_runs_from_the_extended_open_to_the_slot(env):
    sq, vendor = env
    _cover("KORU")
    vendor["clock"]["t"] = float(_ts(6, 20))
    bls.reheal_pass(360, _at(6, 1))
    _sym, _m, frm, to = vendor["calls"][0]
    assert (frm, to) == (_ts(4, 0) * 1000, _ts(6, 0) * 1000 - 1)


# ── the stream wins its recent minutes ──────────────────────────────────────────────────────────────────────────

def test_the_streams_recent_window_and_the_forming_minute_are_never_written(env):
    sq, vendor = env
    vendor["clock"]["t"] = float(_ts(9, 3) + 30)              # 09:03:30: floor_5m 09:00, minus RECENT1_S (15 min)
    assert bls.RECENT1_S >= bls.REHEAL_LAG_S
    ts = [_ts(8, 43), _ts(8, 44), _ts(8, 45), _ts(8, 59)]
    sq.put_bars("ABC", "1", [_bar(t, 20.0, 100) for t in ts])
    _cover("ABC")
    vendor["rows"][("ABC", "1")] = [_bar(t, 21.0, 5000) for t in ts]
    bls.reheal_pass(540, _at(9, 3))
    assert [_stored(sq, "ABC", "1", t)[1] for t in ts] == [21.0, 21.0, 20.0, 20.0]


def test_a_bucket_the_vendor_answers_past_the_asked_range_is_never_written(env):
    sq, vendor = env
    vendor["any_range"] = True                                 # an answer that ignores `to` (the forming bucket in it)
    vendor["clock"]["t"] = float(_ts(9, 3) + 30)              # closed_by 08:45
    ts = [_ts(8, 44), _ts(8, 45), _ts(9, 2)]
    sq.put_bars("ABC", "1", [_bar(t, 20.0, 100) for t in ts])
    _cover("ABC")
    vendor["rows"][("ABC", "1")] = [_bar(t, 21.0, 5000) for t in ts]
    out = bls.reheal_pass(540, _at(9, 3))
    assert [_stored(sq, "ABC", "1", t)[1] for t in ts] == [21.0, 20.0, 20.0]
    assert out["rows_forming_skipped"] == 2


def test_a_bucket_past_the_slot_is_never_written(env):
    sq, vendor = env
    t = _ts(4, 30)                                               # the slot's own minute
    vendor["clock"]["t"] = float(_ts(5, 30))
    sq.put_bars("ABC", "1", [_bar(t, 20.0, 100)])
    _cover("ABC")
    vendor["rows"][("ABC", "1")] = [_bar(t, 21.0, 5000)]
    bls.reheal_pass(270, _at(5, 30))
    assert _stored(sq, "ABC", "1", t)[1] == 20.0


def test_a_1m_write_waits_for_the_streams_1m_lock(env):
    sq, vendor = env
    t = _ts(4, 1)
    sq.put_bars("KORU", "1", [_bar(t, 7.0, 100)])
    _cover("KORU")
    vendor["rows"][("KORU", "1")] = [_bar(t, 7.0, 90000)]
    bls._m1_write_lock.acquire()
    th = threading.Thread(target=lambda: bls.reheal_pass(270, _at(4, 31)))
    try:
        th.start()
        time.sleep(0.4)
        assert _stored(sq, "KORU", "1", t)[5] == 100                # held off by the stream's write
        # the stream writes the minute while it holds the lock: the re-heal judges THAT row once it gets the lock
        sq.put_bars("KORU", "1", [_bar(t, 7.0, 89990)])
    finally:
        bls._m1_write_lock.release()
    th.join(5)
    assert _stored(sq, "KORU", "1", t)[5] == 89990                  # immaterial against the vendor's: left


def test_a_5m_row_that_moved_after_the_judgement_is_left_to_its_newer_writer(env, monkeypatch):
    sq, vendor = env
    t = _ts(4, 0)
    sq.put_bars("SPY", "5", [_bar(t, 500.0, 100)])
    _cover("SPY", "5")
    vendor["rows"][("SPY", "5")] = [_bar(t, 500.0, 90000)]
    real, calls = bls._stored_rows, []

    def _rows(sym, tf, lo, hi):
        calls.append(tf)
        if tf == "5" and calls.count("5") == 2:                  # the re-read just before the write
            sq.put_bars("SPY", "5", [_bar(t, 501.0, 95000)])     # another writer landed in between
        return real(sym, tf, lo, hi)
    monkeypatch.setattr(bls, "_stored_rows", _rows)
    out = bls.reheal_pass(270, _at(4, 31))
    assert _stored(sq, "SPY", "5", t)[1] == 501.0 and out["rows_moved_skipped"] == 1


# ── derived tiers follow ────────────────────────────────────────────────────────────────────────────────────────

def test_a_5m_replacement_re_derives_the_stored_15m_whole_buckets_only_undo_logged(env):
    sq, vendor = env
    vendor["clock"]["t"] = float(_ts(5, 0))                   # closed_by = min(04:30, 05:00 - 15 min) = 04:30
    five = [_bar(_ts(4, 0) + 300 * i, 500.0, 100) for i in range(6)]    # 04:00 .. 04:25
    sq.put_bars("SPY", "5", five)
    fifteen = bars_fetch._resample_derived("15", five)
    sq.put_bars("SPY", "15", fifteen)
    _cover("SPY", "5")
    vendor["rows"][("SPY", "5")] = [_bar(b["t"], 500.0, 9000) for b in five]
    out = bls.reheal_pass(270, _at(4, 50))
    assert _stored(sq, "SPY", "15", _ts(4, 0))[5] == 27000 and _stored(sq, "SPY", "15", _ts(4, 15))[5] == 27000
    assert out["derived_rows"] == 2
    logged = sq._conn().execute("SELECT ts, v FROM reseal_changes WHERE sym='SPY' AND tf='15' AND reason='pm-reheal' "
                                "ORDER BY ts").fetchall()
    assert [tuple(r) for r in logged] == [(_ts(4, 0), 300), (_ts(4, 15), 300)]


def test_a_derived_bucket_the_base_has_not_finished_is_left(env):
    sq, vendor = env
    vendor["clock"]["t"] = float(_ts(4, 55))                  # closed_by = 04:35: the 04:30 15m bucket is unfinished
    five = [_bar(_ts(4, 0) + 300 * i, 500.0, 100) for i in range(7)]    # 04:00 .. 04:30
    sq.put_bars("SPY", "5", five)
    sq.put_bars("SPY", "15", bars_fetch._resample_derived("15", five))
    _cover("SPY", "5")
    vendor["rows"][("SPY", "5")] = [_bar(b["t"], 500.0, 9000) for b in five]
    bls.reheal_pass(360, _at(6, 1))
    assert _stored(sq, "SPY", "15", _ts(4, 30))[5] == 100


def test_the_settles_own_rederive_is_unchanged_by_default(env):
    import inspect
    sig = inspect.signature(bls._settle_rederive)
    assert sig.parameters["log_reason"].default is None and sig.parameters["whole_only"].default is False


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


# ── pacing; rotation ────────────────────────────────────────────────────────────────────────────────────────────

def test_every_vendor_read_takes_a_token_from_the_settles_bucket_first(env, monkeypatch):
    sq, vendor = env
    order = []
    monkeypatch.setattr(bls, "_settle_take", lambda: order.append("take"))
    vendor["hook"] = lambda sym, mult: order.append("fetch")
    monkeypatch.setattr(bls, "REHEAL_WORKERS", 1)
    for s_ in ("AAA", "BBB"):
        _cover(s_)
    _cover("CCC", "5")
    bls.reheal_pass(270, _at(4, 31))
    assert order == ["take", "fetch"] * 3


def test_each_tiers_start_is_rotated_by_day_and_slot(env, monkeypatch):
    sq, vendor = env
    monkeypatch.setattr(bls, "REHEAL_WORKERS", 1)
    names = ["AAA", "BBB", "CCC", "DDD", "EEE"]
    for s_ in names:
        _cover(s_)
    bls.reheal_pass(270, _at(4, 31))
    k = (20261111 * 31 + 270) % 5
    assert k != 0
    assert [c[0] for c in vendor["calls"]] == names[k:] + names[:k]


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


def test_a_pass_gives_way_to_a_live_push_but_never_inside_the_1m_lock(env, monkeypatch):
    """A LIVE PUSH FIRST (2026-12-17; rth_write_budget): the re-heal's store writes give way to a live push being
    applied; a 1m write gives way BEFORE `_m1_write_lock` and never inside it (a push takes that lock too: waiting for
    the push while holding it would hold the push back)."""
    from api.services import rth_write_budget as rth
    sq, vendor = env
    thin = _ts(4, 1)
    sq.put_bars("KORU", "1", [_bar(thin, 7.0, 40409)])
    _cover("KORU")
    vendor["rows"][("KORU", "1")] = [{"t": thin, "o": 7.0, "h": 7.05, "l": 6.73, "c": 7.01, "v": 1900088}]
    seen = []
    monkeypatch.setattr(rth, "_push_in_flight",
                        lambda: seen.append((rth.bulk_writer(), bls._m1_write_lock.locked())) or False)
    out = bls.reheal_pass(270, _at(4, 31))
    assert out["rows_replaced"] == 1
    assert ("pm-reheal", False) in seen
    assert not [s for s in seen if s[1]], seen
