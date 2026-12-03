"""bars-api's own 1m retention (2026-12-01): bars-api kept every 1m row it wrote, and the 1m pre-cover seed (#3578,
#3580) adds up to ~1,500 covered tickers a day (~1.4M rows). The worker's `ffseed_onemin.retention` never reaches this
store (deltas merge INSERT-only). Once a night after the settle, the 1m older than the 10th newest session of every
ticker OUTSIDE the keep set (covered, hot, member list, recently covered) is trimmed, never inside a 1m first paint.

A real bars.db in a temp dir. No real market data.
"""
from __future__ import annotations

import json
import logging
import os
import subprocess
import sys
import time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch
from api.services import bars_live_store as bls
from api.services import reseal_backfill as rb
from api.services import reseal_cleanup as rc

_ET = ZoneInfo("America/New_York")
_TODAY = 20261201                        # a Tuesday; its 10th newest session (with 11-27, a half day) is 11-17


def _sessions(n: int, end=_TODAY) -> list[datetime]:
    """The `n` newest trading days ending with `end`, newest first."""
    d, out = datetime.strptime(str(end), "%Y%m%d"), []
    while len(out) < n:
        if bars_fetch._is_trading_day_ymd(d):
            out.append(d)
        d -= timedelta(days=1)
    return out


def _t(d: datetime, h=10, mi=0) -> int:
    return int(datetime(d.year, d.month, d.day, h, mi, tzinfo=_ET).timestamp())


def _ymd(d: datetime) -> int:
    return int(d.strftime("%Y%m%d"))


def _put_days(sq, sym, days, per_day=1):
    rows = [{"t": _t(d, 10, i), "o": 10.0, "h": 10.1, "l": 9.9, "c": 10.0, "v": 100} for d in days for i in range(per_day)]
    sq.put_bars(sym, "1", rows)


def _n(sq, sym, tf="1") -> int:
    return sq._conn().execute("SELECT COUNT(*) FROM ohlcv WHERE ticker=? AND tf=?", (sym, tf)).fetchone()[0]


def _oldest(sq, sym) -> int:
    return sq._conn().execute("SELECT MIN(ts) FROM ohlcv WHERE ticker=? AND tf='1'", (sym,)).fetchone()[0]


def _members(tmp, syms, at=None):
    with open(os.path.join(tmp, "live_1m_seed_members.json"), "w") as f:
        json.dump({"symbols": syms, "source": "web", "at": time.time() if at is None else at}, f)


@pytest.fixture
def env(tmp_path, monkeypatch):
    from api.services import bars_boot_warm
    from api.services import bars_sqlite as sq
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    sq.bump_db_epoch()
    sq.init_db()
    bls._reset_for_tests()
    monkeypatch.setattr(bls, "enabled", lambda: True)
    monkeypatch.setattr(bls, "RETAIN1_ENABLED", True)
    monkeypatch.setattr(bls, "RETAIN1_DRY_RUN", False)
    monkeypatch.setattr(bls, "RETAIN1_PAUSE_S", 0.0)
    monkeypatch.setattr(rb, "running", lambda: False)
    monkeypatch.setattr(rc, "running", lambda: False)
    hot = {"list": ["SPY"], "source": "hotset"}
    monkeypatch.setattr(bars_boot_warm, "hot_tickers", lambda n: (list(hot["list"]), hot["source"]))
    _members(tmp_path, ["MEMX"])
    with open(os.path.join(tmp_path, "live_1m_cov_hist.json"), "w") as f:
        json.dump({}, f)
    yield sq, tmp_path, hot
    bls._reset_for_tests()
    sq.bump_db_epoch()


ELEVEN = _sessions(11)
OLD = ELEVEN[-1]                          # the 11th newest session: trimmed outside the keep set


# ── the cutoff ──────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_cutoff_keeps_ten_sessions_half_days_counted():
    assert bls.retain1_cutoff(_TODAY) == _t(ELEVEN[9], 4, 0)
    assert ELEVEN[9].strftime("%Y%m%d") == "20261117"
    assert bls.RETAIN1_SESSIONS >= max(10, bls.DEPTH1_DAYS)


def test_rows_of_the_tenth_session_stay_and_the_eleventh_go(env):
    sq, _p, _h = env
    _put_days(sq, "ZZZ", ELEVEN)
    out = bls.retain1_pass(_TODAY)
    assert _n(sq, "ZZZ") == 10 and _oldest(sq, "ZZZ") == _t(ELEVEN[9])
    assert (out["trimmed_tickers"], out["rows_deleted"], out["ended"]) == (1, 1, "done")
    assert bls.status()["retain1"]["rows_deleted"] == 1


# ── the keep set ────────────────────────────────────────────────────────────────────────────────────────────────

def test_covered_hot_member_and_recent_tickers_are_never_trimmed(env):
    sq, tmp, hot = env
    names = ["COV", "QUE", "REP", "SEED", "SPY", "MEM", "RECENT", "STALE", "ZZZ"]
    for s_ in names:
        _put_days(sq, s_, ELEVEN)
    with bls._lock:
        bls._covered1.add("COV")
        bls._queued1.add("QUE")
        bls._repairing1.add("REP")
        bls._seed1.append("SEED")
    _members(tmp, ["MEM"])
    with open(os.path.join(tmp, "live_1m_cov_hist.json"), "w") as f:     # covered 4 / 6 sessions back
        json.dump({"RECENT": _ymd(_sessions(5)[4]), "STALE": _ymd(_sessions(7)[6])}, f)
    out = bls.retain1_pass(_TODAY)
    kept = {s_ for s_ in names if _n(sq, s_) == 11}
    assert kept == {"COV", "QUE", "REP", "SEED", "SPY", "MEM", "RECENT"}
    assert _n(sq, "STALE") == 10 and _n(sq, "ZZZ") == 10
    assert (out["candidates"], out["kept"]) == (9, 7)


def test_other_timeframes_are_never_touched(env):
    sq, _p, _h = env
    sq.put_bars("ZZZ", "5", [{"t": _t(OLD), "o": 1, "h": 1.1, "l": 0.9, "c": 1, "v": 1}])
    _put_days(sq, "ZZZ", ELEVEN)
    bls.retain1_pass(_TODAY)
    assert _n(sq, "ZZZ", "5") == 1


# ── never inside a member-visible window ────────────────────────────────────────────────────────────────────────

def test_a_thin_ticker_keeps_its_first_paint_rows_past_the_cutoff(env, monkeypatch):
    sq, _p, _h = env
    monkeypatch.setattr(bls, "RETAIN1_FIRST_PAINT_ROWS", 25)
    days = _sessions(20)
    _put_days(sq, "THIN", days, per_day=2)                  # 40 rows; 10 sessions hold only 20 of them
    out = bls.retain1_pass(_TODAY)
    assert _n(sq, "THIN") == 25
    assert out["thin_kept_deeper"] == 1


def test_the_first_paint_depth_is_the_charts_cap():
    assert bls.RETAIN1_FIRST_PAINT_ROWS == bars_fetch._DEEP_REQUEST_THRESHOLD - 1   # barsBackfill.FIRST_PAINT_MAX


# ── history_rev ─────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_trimmed_series_history_rev_moves_and_a_kept_one_does_not(env):
    sq, _p, hot = env
    for s_ in ("ZZZ", "SPY"):
        _put_days(sq, s_, ELEVEN)
    before = {s_: sq.series_meta(s_, "1")["history_rev"] for s_ in ("ZZZ", "SPY")}
    bls.retain1_pass(_TODAY)
    assert sq.series_meta("ZZZ", "1")["history_rev"] > before["ZZZ"]
    assert sq.series_meta("SPY", "1")["history_rev"] == before["SPY"]


# ── once a night, after the settle; yields ──────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("done, running, when, due", [
    (None, False, datetime(2026, 12, 1, 21, 0, tzinfo=_ET), None),          # no settle yet
    (_TODAY, True, datetime(2026, 12, 1, 21, 0, tzinfo=_ET), None),         # the settle is running
    (_TODAY, False, datetime(2026, 12, 1, 21, 0, tzinfo=_ET), _TODAY),
    (_TODAY, False, datetime(2026, 12, 2, 1, 0, tzinfo=_ET), _TODAY),       # past midnight, still night
    (_TODAY, False, datetime(2026, 12, 2, 4, 0, tzinfo=_ET), None),         # the next session's load
    (_TODAY, False, datetime(2026, 12, 1, 19, 59, tzinfo=_ET), None),       # inside the extended session
])
def test_due_only_at_night_after_the_settle(env, done, running, when, due):
    bls._settle.update(done_ymd=done, running=running)
    assert bls.retain1_due(when) == due


def test_runs_once_per_settled_day_and_survives_a_restart(env):
    sq, _p, _h = env
    bls._settle.update(done_ymd=_TODAY)
    night = datetime(2026, 12, 1, 21, 0, tzinfo=_ET)
    assert bls.retain1_due(night) == _TODAY
    bls.retain1_pass(_TODAY)
    assert bls.retain1_due(night) is None
    bls._reset_for_tests()
    bls._settle.update(done_ymd=_TODAY)
    assert bls.retain1_due(night) is None                    # the done day is read from disk
    bls._settle.update(done_ymd=20261202)
    assert bls.retain1_due(datetime(2026, 12, 2, 21, 0, tzinfo=_ET)) == 20261202


def test_the_kill_switch(env, monkeypatch):
    bls._settle.update(done_ymd=_TODAY)
    monkeypatch.setattr(bls, "RETAIN1_ENABLED", False)
    assert bls.retain1_due(datetime(2026, 12, 1, 21, 0, tzinfo=_ET)) is None


@pytest.mark.parametrize("who", ["settle_running", "settle_gate", "reseal", "cleanup"])
def test_nothing_is_trimmed_while_the_settle_or_a_reseal_runs(env, monkeypatch, who):
    sq, _p, _h = env
    _put_days(sq, "ZZZ", ELEVEN)
    if who == "settle_running":
        bls._settle["running"] = True
    elif who == "settle_gate":
        bls._settle_gate.acquire()
    elif who == "reseal":
        monkeypatch.setattr(rb, "running", lambda: True)
    else:
        monkeypatch.setattr(rc, "running", lambda: True)
    try:
        out = bls.retain1_pass(_TODAY)
    finally:
        if who == "settle_gate":
            bls._settle_gate.release()
        bls._settle["running"] = False
    assert "refused" in out and _n(sq, "ZZZ") == 11
    bls._settle.update(done_ymd=_TODAY)
    assert bls.retain1_due(datetime(2026, 12, 1, 21, 0, tzinfo=_ET)) == _TODAY      # retried


def test_a_reseal_starting_mid_pass_stops_between_tickers_and_the_night_stays_open(env, monkeypatch):
    sq, _p, _h = env
    for s_ in ("AAA", "BBB", "CCC"):
        _put_days(sq, s_, ELEVEN)
    flag = {"on": False}
    monkeypatch.setattr(rb, "running", lambda: flag["on"])
    real = bls._retain1_floor

    def _floor(sym):
        flag["on"] = True                                    # the reseal starts while the first chunk is trimmed
        return real(sym)
    monkeypatch.setattr(bls, "_retain1_floor", _floor)
    out = bls.retain1_pass(_TODAY)
    assert out["ended"] == "yielded to reseal" and out["trimmed_tickers"] == 1
    assert sorted(_n(sq, s_) for s_ in ("AAA", "BBB", "CCC")) == [10, 11, 11]
    flag["on"] = False
    bls._settle.update(done_ymd=_TODAY)
    assert bls.retain1_due(datetime(2026, 12, 1, 21, 0, tzinfo=_ET)) == _TODAY


def test_one_pass_at_a_time(env):
    sq, _p, _h = env
    _put_days(sq, "ZZZ", ELEVEN)
    bls._retain1_gate.acquire()
    try:
        assert "refused" in bls.retain1_pass(_TODAY)
    finally:
        bls._retain1_gate.release()
    assert _n(sq, "ZZZ") == 11


def test_the_loop_thread_leaves_the_serving_cpu():
    import inspect
    assert "_cpu_pin.bg(_retain1_loop)" in inspect.getsource(bls.start)


# ── review of #3595: fails closed ───────────────────────────────────────────────────────────────────────────────

def _break_members(tmp, how):
    p = os.path.join(tmp, "live_1m_seed_members.json")
    if how == "missing":
        os.remove(p)
    elif how == "unparseable":
        with open(p, "w") as f:
            f.write("{not json")
    elif how == "empty":
        _members(tmp, [])
    elif how == "old":
        _members(tmp, ["MEMX"], at=time.time() - 37 * 3600)
    elif how == "undated":
        with open(p, "w") as f:
            json.dump({"symbols": ["MEMX"]}, f)
    elif how == "hist":
        os.remove(os.path.join(tmp, "live_1m_cov_hist.json"))


@pytest.mark.parametrize("how", ["missing", "unparseable", "empty", "old", "undated", "hist", "default_hot"])
def test_the_pass_fails_closed_when_its_keep_set_cannot_be_trusted(env, how):
    sq, tmp, hot = env
    _put_days(sq, "ZZZ", ELEVEN)
    if how == "default_hot":
        hot["source"] = "default"
    else:
        _break_members(tmp, how)
    out = bls.retain1_pass(_TODAY)
    assert out["refused"] == "unsafe" and _n(sq, "ZZZ") == 11
    st = bls.status()["retain1"]
    assert st["skipped_unsafe"] == 1 and st["unsafe_why"]
    bls._settle.update(done_ymd=_TODAY)
    assert bls.retain1_due(datetime(2026, 12, 1, 21, 0, tzinfo=_ET)) == _TODAY      # not marked done


def test_a_member_list_just_inside_36_hours_is_trusted(env):
    sq, tmp, _h = env
    _members(tmp, ["MEMX"], at=time.time() - 35 * 3600)
    _put_days(sq, "ZZZ", ELEVEN)
    assert bls.retain1_pass(_TODAY)["ended"] == "done" and _n(sq, "ZZZ") == 10


def test_an_empty_member_push_never_replaces_a_held_list(env, caplog):
    sq, tmp, _h = env
    _members(tmp, ["MEMX", "MEMY"])
    with caplog.at_level(logging.WARNING):
        out = bls.set_member_seed([], source="web")
    assert out.get("refused") == "empty"
    with open(os.path.join(tmp, "live_1m_seed_members.json")) as f:
        assert json.load(f)["symbols"] == ["MEMX", "MEMY"]
    assert "EMPTY member list" in caplog.text
    assert bls.status()["retain1"]["member_empty_refused"] == 1
    bls.set_member_seed(["NEW"], source="web")                  # a real list still replaces it
    with open(os.path.join(tmp, "live_1m_seed_members.json")) as f:
        assert json.load(f)["symbols"] == ["NEW"]


# ── seals ───────────────────────────────────────────────────────────────────────────────────────────────────────

def _seal(sq, sym, sealed, verified):
    with sq._WRITE_LOCK:
        c = sq._conn()
        c.execute("UPDATE series_meta SET sealed_through=?, verified_through=? WHERE ticker=? AND tf='1'",
                  (sealed, verified, sym))
        c.commit()
        sq._committed(c)


def _meta_row(sq, sym):
    return sq._conn().execute("SELECT sealed_through, verified_through, proof_floor, history_rev FROM series_meta "
                              "WHERE ticker=? AND tf='1'", (sym,)).fetchone()


def test_a_trim_entirely_below_the_seal_keeps_the_seal_and_moves_history_rev(env):
    sq, _p, _h = env
    _put_days(sq, "ZZZ", ELEVEN)
    top = _t(ELEVEN[0])
    _seal(sq, "ZZZ", top, top)
    before = _meta_row(sq, "ZZZ")
    assert before[0] == top
    out = bls.retain1_pass(_TODAY)
    after = _meta_row(sq, "ZZZ")
    assert tuple(after[:3]) == tuple(before[:3]) and after[3] > before[3]
    assert (out["seals_kept"], out["seals_reset"]) == (1, 0)


def test_a_trim_that_reaches_the_proven_rows_resets_them_as_a_delete(env):
    sq, _p, _h = env
    _put_days(sq, "ZZZ", ELEVEN)
    _seal(sq, "ZZZ", _t(OLD), _t(OLD))                          # proven only through the 11th session
    out = bls.retain1_pass(_TODAY)
    after = _meta_row(sq, "ZZZ")
    assert after[0] is None and after[1] is None and out["seals_reset"] == 1


# ── markers, chunks, deadline ───────────────────────────────────────────────────────────────────────────────────

def test_the_full_history_markers_of_a_trimmed_series_are_cleared_and_a_kept_ones_stay(env):
    from api.services import histfull_marker as hfm
    from api.services.cache import cache
    sq, _p, _h = env
    for s_ in ("ZZZ", "SPY"):
        _put_days(sq, s_, ELEVEN)
        cache.set(f"histfull_{s_}_1", 20000, ttl=600)
    with sq._WRITE_LOCK:
        c = sq._conn()
        c.execute(hfm.DDL)
        c.executemany(f"INSERT INTO {hfm.TABLE} VALUES (?, '1', 20000, ?, ?)",
                      [(s_, time.time(), _t(OLD)) for s_ in ("ZZZ", "SPY")])
        c.commit()
        sq._committed(c)
    out = bls.retain1_pass(_TODAY)
    left = {r[0] for r in sq._conn().execute(f"SELECT ticker FROM {hfm.TABLE}")}
    assert left == {"SPY"} and cache.get("histfull_ZZZ_1") is None and cache.get("histfull_SPY_1") == 20000
    assert out["markers_cleared"] == 1
    cache.invalidate("histfull_SPY_1")


def test_retain_before_caps_rows_per_transaction_and_logs_a_long_hold(env, caplog):
    sq, _p, _h = env
    days = _sessions(12)
    _put_days(sq, "ZZZ", days, per_day=1)
    with caplog.at_level(logging.WARNING):
        r = sq.retain_before("ZZZ", "1", _t(days[1]), max_rows=3, lock_warn_ms=-1)
    assert (r["rows"], r["chunks"]) == (10, 4) and _n(sq, "ZZZ") == 2
    assert "held the write lock" in caplog.text


def test_the_pass_passes_its_row_cap_to_the_trim(env, monkeypatch):
    sq, _p, _h = env
    _put_days(sq, "ZZZ", ELEVEN)
    seen = []
    real = sq.retain_before

    def _spy(*a, **k):
        seen.append(k["max_rows"])
        return real(*a, **k)
    monkeypatch.setattr(bls, "RETAIN1_MAX_ROWS", 7)
    monkeypatch.setattr(sq, "retain_before", _spy)
    bls.retain1_pass(_TODAY)
    assert seen == [7]


@pytest.mark.parametrize("now, nxt", [
    (datetime(2026, 12, 1, 21, 0, tzinfo=_ET), datetime(2026, 12, 2, 4, 0, tzinfo=_ET)),
    (datetime(2026, 12, 2, 1, 0, tzinfo=_ET), datetime(2026, 12, 2, 4, 0, tzinfo=_ET)),
])
def test_the_deadline_is_the_next_0400_et(now, nxt):
    assert bls._next_0400(now) == nxt.timestamp()


def test_a_pass_past_its_0400_deadline_trims_nothing(env):
    sq, _p, _h = env
    _put_days(sq, "ZZZ", ELEVEN)
    out = bls.retain1_pass(_TODAY, now=datetime(2026, 11, 12, 3, 0, tzinfo=_ET))    # its 04:00 is long gone
    assert out["ended"] == "timed out" and _n(sq, "ZZZ") == 11


# ── default off; the dry run ────────────────────────────────────────────────────────────────────────────────────

def test_the_retention_is_off_and_dry_by_default():
    env_ = {k: v for k, v in os.environ.items() if not k.startswith("BARS_LIVE_RETAIN1")}
    r = subprocess.run([sys.executable, "-c", "from api.services import bars_live_store as b; "
                        "print(b.RETAIN1_ENABLED, b.RETAIN1_DRY_RUN)"], capture_output=True, text=True, env=env_,
                       cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    assert r.stdout.split()[-2:] == ["False", "True"], r.stderr[-500:]


def test_a_dry_run_counts_and_deletes_nothing_then_an_armed_pass_runs_the_same_night(env, monkeypatch):
    sq, tmp, _h = env
    monkeypatch.setattr(bls, "RETAIN1_DRY_RUN", True)
    for s_ in ("ZZZ", "YYY", "SPY"):
        _put_days(sq, s_, ELEVEN, per_day=2)
    out = bls.retain1_pass(_TODAY)
    assert {s_: _n(sq, s_) for s_ in ("ZZZ", "YYY", "SPY")} == {"ZZZ": 22, "YYY": 22, "SPY": 22}
    dry = bls.status()["retain1"]["dry"]
    assert dry["top"] == {"ZZZ": 2, "YYY": 2} and dry["rows_below_cutoff"] == 4 and dry["candidates"] == 3
    with open(os.path.join(tmp, "live_1m_retain_dry.json")) as f:
        assert json.load(f)["per_ticker"] == {"ZZZ": 2, "YYY": 2}
    assert out["dry_run"] is True and out["rows_deleted"] == 0
    night = datetime(2026, 12, 1, 21, 0, tzinfo=_ET)
    bls._settle.update(done_ymd=_TODAY)
    assert bls.retain1_due(night) is None                       # the dry night is done for a dry pass ...
    monkeypatch.setattr(bls, "RETAIN1_DRY_RUN", False)
    assert bls.retain1_due(night) == _TODAY                     # ... and not for an armed one
    bls.retain1_pass(_TODAY)
    assert _n(sq, "ZZZ") == 20 and _n(sq, "SPY") == 22
