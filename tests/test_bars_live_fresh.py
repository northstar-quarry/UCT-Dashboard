"""A read outside the session has its ticker's newest bars re-read from the vendor in the background
(`api/services/bars_live_fresh.py`): one ask per ticker every five minutes whichever process was read, capped, and the
live feed's newest bar is never overwritten."""
from __future__ import annotations

import queue
import threading
import time

import pytest

from api.services import bars_api_roles as roles
from api.services import bars_live_fresh as fresh
from api.services import bars_live_store as bls
from tests.test_bars_live_reheal import _HOLIDAY, _at, _bar, _cover, _stored, _ts, env  # noqa: F401

_HALF = (2026, 11, 27)                   # closes 13:00, the extended session 17:00


@pytest.fixture
def live(env, monkeypatch):  # noqa: F811
    sq, vendor = env
    monkeypatch.setattr(fresh, "THREADS", False)
    monkeypatch.setattr(fresh, "ENABLED", True)
    monkeypatch.setattr(roles, "_role", "leader")
    fresh._reset_for_tests()
    vendor["clock"]["t"] = float(_ts(17, 7) + 30)
    yield sq, vendor
    fresh._reset_for_tests()


# ── when ────────────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("when, part", [
    (_at(3, 59), None), (_at(4, 0), ((4, 0), (9, 30))), (_at(9, 24), ((4, 0), (9, 30))), (_at(9, 25), None),
    (_at(12, 0), None), (_at(16, 0), None), (_at(16, 9), None), (_at(16, 10), ((16, 0), (20, 0))),
    (_at(20, 9), ((16, 0), (20, 0))), (_at(20, 10), None),
    (_at(13, 9, day=_HALF), None), (_at(13, 10, day=_HALF), ((13, 0), (17, 0))), (_at(17, 10, day=_HALF), None),
    (_at(17, 0, day=_HOLIDAY), None), (_at(17, 0, day=(2026, 11, 14)), None),
])
def test_the_extended_session_only(when, part):
    day = (when.year, when.month, when.day)
    want = part and tuple(_ts(*x, day=day) for x in part)
    assert fresh.session_part(when.timestamp()) == want


# ── one ask per ticker ──────────────────────────────────────────────────────────────────────────────────────────

def test_a_ticker_is_read_once_in_five_minutes_however_often_it_is_opened(live):
    _sq, vendor = live
    _cover("META")
    for tf in ("5", "60", "1", "15", "30"):
        fresh.note_read("meta", tf)
        fresh.drain()
    assert [c[0] for c in vendor["calls"]] == ["META"]
    fresh._asked["META"] -= fresh.EVERY_S - 1
    fresh.note_read("META", "5")
    assert fresh._q.qsize() == 0
    fresh._asked["META"] -= 2
    fresh.note_read("META", "5")
    fresh.drain()
    assert len(vendor["calls"]) == 2


def test_a_ticker_waiting_or_being_read_is_not_asked_again(live):
    _sq, vendor = live
    _cover("META")
    fresh.note_read("META", "5")
    fresh._asked["META"] -= 1000
    fresh.note_read("META", "5")
    assert fresh._q.qsize() == 1

    def _meanwhile(sym, mult):
        fresh._asked["META"] -= 1000
        fresh.note_read("META", "5")
    vendor["hook"] = _meanwhile
    fresh.drain()
    assert len(vendor["calls"]) == 1 and fresh._q.qsize() == 0


@pytest.mark.parametrize("what", ["daily", "uncovered", "session", "off", "live feed off"])
def test_what_asks_for_nothing(live, monkeypatch, what):
    _sq, vendor = live
    if what != "uncovered":
        _cover("META")
    if what == "session":
        vendor["clock"]["t"] = float(_ts(12, 0))
    if what == "off":
        monkeypatch.setattr(fresh, "ENABLED", False)
    if what == "live feed off":
        monkeypatch.setattr(bls, "enabled", lambda: False)
    fresh.note_read("META", "D" if what == "daily" else "5")
    assert fresh._q.qsize() == 0


class _View:
    def __init__(self, **v):
        self.v = v

    def view(self):
        return self.v


def test_a_follower_hands_the_ask_to_the_leader_and_reads_nothing(live, monkeypatch):
    sent = []
    monkeypatch.setattr(roles, "_role", "follower")
    monkeypatch.setattr(roles, "send_kick", lambda *a: sent.append(a))
    monkeypatch.setattr(bls, "_view", _View(covered5={"META"}))
    for _ in range(3):
        fresh.note_read("META", "5")
    fresh.note_read("NOPE", "5")                        # not a name the live feed keeps
    assert sent == [("fresh", "META")] and fresh._q.qsize() == 0


def test_a_follower_that_is_off_asks_the_leader_nothing(live, monkeypatch):
    monkeypatch.setattr(roles, "_role", "follower")
    monkeypatch.setattr(roles, "send_kick", lambda *a: pytest.fail("asked"))
    monkeypatch.setattr(bls, "_view", _View(covered5={"META"}))
    monkeypatch.setattr(fresh, "ENABLED", False)
    fresh.note_read("META", "5")
    assert fresh._asked == {}


def test_the_leader_decides_for_every_process(live):
    _cover("META")
    for _ in range(3):                                  # three followers ask, and the leader's own reader
        roles._KICKS["fresh"]("META")
    fresh.note_read("META", "5")
    assert fresh._q.qsize() == 1


def test_a_reads_error_is_never_the_charts(live, monkeypatch):
    _cover("META")
    monkeypatch.setattr(bls, "live_tfs", lambda s_: 1 / 0)
    fresh.note_read("META", "5")


# ── a rush ──────────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_rush_is_capped_and_a_dropped_ticker_may_ask_again(live, monkeypatch):
    _sq, vendor = live
    monkeypatch.setattr(fresh, "_q", queue.Queue(maxsize=3))
    for i in range(5):
        _cover(f"S{i}")
        fresh.note_read(f"S{i}", "5")
    assert fresh._q.qsize() == 3 and fresh.status()["dropped"] == 2
    fresh.drain()
    fresh.note_read("S4", "5")
    fresh.drain()
    assert [c[0] for c in vendor["calls"]] == ["S0", "S1", "S2", "S4"]
    assert len(vendor["takes"]) == 4                    # every read on the settle's share of the budget


def test_the_real_queue_is_bounded():
    assert fresh._q.maxsize == fresh.QUEUE_MAX == 300


class _Refused(Exception):
    def __init__(self, status):
        self.response = type("R", (), {"status_code": status})()


@pytest.mark.parametrize("status, read", [(429, 1), (500, 3)])
def test_refused_for_the_rate_limit_it_asks_for_nothing_a_while(live, status, read):
    _sq, vendor = live

    def _hook(sym, mult):
        raise _Refused(status)
    vendor["hook"] = _hook
    for s_ in ("A", "B", "C"):
        _cover(s_)
        fresh.note_read(s_, "5")
    fresh.drain()
    assert len(vendor["calls"]) == read
    _cover("D")
    fresh.note_read("D", "5")
    assert fresh._q.qsize() == (0 if status == 429 else 1)
    assert fresh._busy == (set() if status == 429 else {"D"})
    if status == 429:
        assert 290 < fresh._state["paused_until"] - time.monotonic() <= 300


def test_it_waits_for_the_settle(live, monkeypatch):
    _sq, vendor = live
    _cover("META")
    fresh.note_read("META", "5")
    bls._settle["running"] = True
    fresh.drain()
    assert vendor["calls"] == [] and fresh.status()["skipped"] == 1


# ── what it writes ──────────────────────────────────────────────────────────────────────────────────────────────

def test_the_newest_closed_bars_are_made_right_at_every_timeframe_held(live):
    sq, vendor = live
    ones = [_ts(17, m) for m in range(0, 5)]
    sq.put_bars("META", "1", [_bar(t, 10.0, 100) for t in ones])
    sq.put_bars("META", "5", [_bar(_ts(17, 0), 10.0, 500)])
    _cover("META")
    _cover("META", "5")
    vendor["rows"][("META", "1")] = [_bar(t, 10.0, 75000 if t == _ts(17, 3) else 100) for t in ones]
    fresh.note_read("META", "60")
    fresh.drain()
    assert _stored(sq, "META", "1", _ts(17, 3))[5] == 75000
    assert _stored(sq, "META", "5", _ts(17, 0))[5] == 75400
    assert [(c[1], c[2]) for c in vendor["calls"]] == [(1, _ts(16, 0) * 1000)]         # one read, from the close


def test_a_name_with_no_live_minutes_reads_its_five_minute_bars(live):
    sq, vendor = live
    sq.put_bars("META", "5", [_bar(_ts(17, 0), 10.0, 500)])
    _cover("META", "5")
    vendor["rows"][("META", "5")] = [_bar(_ts(17, 0), 10.0, 9000)]
    fresh.note_read("META", "5")
    fresh.drain()
    assert [c[1] for c in vendor["calls"]] == [5] and _stored(sq, "META", "5", _ts(17, 0))[5] == 9000


def test_the_live_feeds_newest_bars_are_never_touched(live):
    sq, vendor = live
    vendor["any_range"] = True                          # an answer that ignores the range asked for
    vendor["clock"]["t"] = float(_ts(17, 6) + 59)      # 17:00-17:05 ended 119 s ago: not yet
    ts = [_ts(16, 55), _ts(17, 0), _ts(17, 5)]
    sq.put_bars("META", "5", [_bar(t, 10.0, 500) for t in ts])
    _cover("META", "5")
    vendor["rows"][("META", "5")] = [_bar(t, 11.0, 9000) for t in ts]
    fresh.note_read("META", "5")
    fresh.drain()
    assert [_stored(sq, "META", "5", t)[1] for t in ts] == [11.0, 10.0, 10.0]


def test_a_bar_is_never_made_thinner(live):
    sq, vendor = live
    sq.put_bars("META", "5", [_bar(_ts(16, 50), 10.0, 5000), _bar(_ts(16, 55), 10.0, 500)])
    _cover("META", "5")
    vendor["rows"][("META", "5")] = [_bar(_ts(16, 50), 11.0, 400), _bar(_ts(16, 55), 11.0, 500)]
    fresh.note_read("META", "5")
    fresh.drain()
    assert _stored(sq, "META", "5", _ts(16, 50))[5] == 5000
    assert _stored(sq, "META", "5", _ts(16, 55))[1] == 11.0


@pytest.mark.parametrize("hour", [17, 7])
def test_a_bar_with_only_a_longer_wick_waits_for_the_settle(live, hour):
    """A bad print Massive still holds."""
    sq, vendor = live
    vendor["clock"]["t"] = float(_ts(hour, 7) + 30)
    t = _ts(hour, 0)
    sq.put_bars("META", "5", [_bar(t, 10.0, 500)])
    _cover("META", "5")
    vendor["rows"][("META", "5")] = [{**_bar(t, 10.0, 9000), "h": 14.0}]
    fresh.note_read("META", "5")
    fresh.drain()
    assert len(vendor["calls"]) == 1 and _stored(sq, "META", "5", t)[5] == 500


def test_the_streams_ring_does_not_undo_it(live):
    sq, vendor = live
    t = _ts(17, 3)
    sq.put_bars("META", "1", [_bar(t, 10.0, 100)])
    _cover("META")
    with bls._lock:
        bls._remember1_locked("META", t, (10.0, 10.05, 9.95, 10.01, 100))
        bls._remember1_locked("OTHER", t, (1.0, 1.0, 1.0, 1.0, 1))
    vendor["rows"][("META", "1")] = [_bar(t, 10.0, 75000)]
    fresh.note_read("META", "1")
    fresh.drain()
    bls._rewrite1("META", bls._state["epoch_ms"])       # what a repair does after it
    assert _stored(sq, "META", "1", t)[5] == 75000
    assert bls._recent1[t]["OTHER"][4] == 1


def test_a_push_waits_for_the_write_and_the_write_for_a_push(live):
    sq, vendor = live
    t = _ts(16, 55)
    sq.put_bars("META", "5", [_bar(t, 10.0, 500)])
    _cover("META", "5")
    vendor["rows"][("META", "5")] = [_bar(t, 11.0, 9000)]
    fresh.note_read("META", "5")
    with bls._m5_write_lock:                            # a push is writing
        th = threading.Thread(target=fresh.drain)
        th.start()
        th.join(0.5)
        assert th.is_alive() and _stored(sq, "META", "5", t)[1] == 10.0
        sq.put_bars("META", "5", [_bar(t, 12.0, 700)])
    th.join(10)
    assert _stored(sq, "META", "5", t)[1] == 12.0       # the push's row stands: it landed after the judgement


def test_a_push_writes_its_rows_under_the_same_lock(live, monkeypatch):
    held = []
    monkeypatch.setattr(bls, "_write_rows", lambda tf, rows: held.append(bls._m5_write_lock.locked()) or len(rows))
    bls.ingest({"epoch_ms": 1, "seq": 1, "first_full_bucket_ms": _ts(16, 0) * 1000, "watermark_ms": 0,
                "rows": [["META", _ts(17, 0), 1.0, 1.0, 1.0, 1.0, 5]], "minutes": []})
    assert held == [True] and not bls._m5_write_lock.locked()


# ── the read asks ───────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("kw", [{}, {"since": "1796000000"}, {"warm": 1}])
def test_a_chart_read_asks(monkeypatch, kw):
    from api.routers import bars as router
    seen = []
    monkeypatch.setattr(fresh, "note_read", lambda *a: seen.append(a))

    def _stop(*a, **k):
        raise RuntimeError("far enough")
    monkeypatch.setattr(router, "_get_bars_inner", _stop)
    monkeypatch.setattr(router, "_get_bars_since_response", _stop)
    router._serve_bars_impl("AAPL", "5", 200, **kw)
    assert seen == [("AAPL", "5")]


def test_its_counts_are_reported(live):
    assert bls.status()["heal_on_read"]["enabled"] is True
