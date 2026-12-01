"""bars-api's own 1m retention (2026-12-01): bars-api kept every 1m row it wrote, and the 1m pre-cover seed (#3578,
#3580) adds up to ~1,500 covered tickers a day (~1.4M rows). The worker's `ffseed_onemin.retention` never reaches this
store (deltas merge INSERT-only). Once a night after the settle, the 1m older than the 10th newest session of every
ticker OUTSIDE the keep set (covered, hot, member list, recently covered) is trimmed, never inside a 1m first paint.

A real bars.db in a temp dir. No real market data.
"""
from __future__ import annotations

import json
import os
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
    monkeypatch.setattr(bls, "RETAIN1_PAUSE_S", 0.0)
    monkeypatch.setattr(rb, "running", lambda: False)
    monkeypatch.setattr(rc, "running", lambda: False)
    hot = {"list": ["SPY"]}
    monkeypatch.setattr(bars_boot_warm, "hot_tickers", lambda n: (list(hot["list"]), "hotset"))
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
    with open(os.path.join(tmp, "live_1m_seed_members.json"), "w") as f:
        json.dump({"symbols": ["MEM"]}, f)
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


def test_a_reseal_starting_mid_pass_stops_between_chunks_and_the_night_stays_open(env, monkeypatch):
    sq, _p, _h = env
    monkeypatch.setattr(bls, "RETAIN1_CHUNK", 1)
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
