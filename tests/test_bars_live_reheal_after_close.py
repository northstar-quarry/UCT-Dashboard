"""The re-heal after the close (2026-12-10): 45 min, 1 h 45 and 2 h 45 after the session's own close, the covered names'
bars FROM the close on are re-read from the vendor and a materially different one is replaced. Trades at the official
closing price reported after their minute ended are in the vendor's bars and not in the stream's (META's 16:00 hour on
12-10: ours 119,202 shares, the vendor's 286,780)."""
from __future__ import annotations

import time

import pytest

from api.services import bars_fetch
from api.services import bars_live_store as bls
from tests.test_bars_live_reheal import _DAY, _HOLIDAY, _at, _bar, _cover, _stored, _ts, env  # noqa: F401

_HALF = (2026, 11, 27)                   # the day after Thanksgiving: closes 13:00, the extended session 17:00


@pytest.mark.parametrize("when, slot", [
    (_at(16, 10), None), (_at(16, 44), None), (_at(16, 45), 1005), (_at(17, 30), 1005), (_at(17, 31), None),
    (_at(17, 45), 1065), (_at(18, 30), 1065), (_at(18, 45), 1125), (_at(19, 30), 1125), (_at(19, 31), None),
    (_at(20, 31), None),
    (_at(13, 44, day=_HALF), None), (_at(13, 45, day=_HALF), 825), (_at(14, 45, day=_HALF), 885),
    (_at(15, 45, day=_HALF), 945), (_at(16, 30, day=_HALF), 945), (_at(16, 45, day=_HALF), None),
    (_at(13, 45), None),                                                          # 13:45 of a full day is the session
    (_at(16, 45, day=_HOLIDAY), None), (_at(16, 45, day=(2026, 11, 14)), None),  # a holiday, a Saturday
])
def test_the_slots_follow_the_days_own_close(env, when, slot):  # noqa: F811
    assert bls.reheal_due(when) == slot


def test_each_after_close_slot_runs_once(env):  # noqa: F811
    env[1]["clock"]["t"] = float(_ts(16, 45))
    bls.reheal_pass(1005, _at(16, 45))
    assert bls.reheal_due(_at(16, 50)) is None and bls.reheal_due(_at(17, 45)) == 1065


@pytest.mark.parametrize("day, slot, close, now", [(_DAY, 1005, (16, 0), (16, 46)), (_HALF, 825, (13, 0), (13, 46))])
def test_it_reads_from_the_close_to_the_streams_recent_minutes(env, day, slot, close, now):  # noqa: F811
    _sq, vendor = env
    _cover("META")
    vendor["clock"]["t"] = float(_ts(*now, day=day))
    bls.reheal_pass(slot, _at(*now, day=day))
    [(_sym, _m, frm, to)] = vendor["calls"]
    assert (frm, to) == (_ts(*close, day=day) * 1000, _ts(now[0], 30, day=day) * 1000 - 1)


def test_a_pass_that_starts_or_resumes_late_reads_past_its_slot(env):  # noqa: F811
    _sq, vendor = env
    _cover("META")
    vendor["clock"]["t"] = float(_ts(17, 25))
    bls.reheal_pass(1005, _at(17, 25))
    assert vendor["calls"][0][3] == _ts(17, 10) * 1000 - 1


def test_a_thin_bar_after_the_close_is_replaced_and_its_hour_follows(env):  # noqa: F811
    sq, vendor = env
    five = [_ts(16, 5 * i) for i in range(12)]
    sq.put_bars("META", "5", [_bar(t, 10.0, 1000) for t in five])
    for tf, n in (("15", 900), ("30", 1800), ("60", 3600)):
        sq.put_bars("META", tf, [_bar(t, 10.0, n * 10 // 3) for t in range(_ts(16, 0), _ts(17, 0), n)])
    _cover("META", "5")
    vendor["rows"][("META", "5")] = [_bar(t, 10.0, 90000 if t == _ts(16, 15) else 1000) for t in five]
    vendor["clock"]["t"] = float(_ts(17, 45))
    out = bls.reheal_pass(1065, _at(17, 45))
    assert out["rows_replaced"] == 1 and out["undo_logged"] >= 1
    assert _stored(sq, "META", "5", _ts(16, 15))[5] == 90000
    assert _stored(sq, "META", "60", _ts(16, 0))[5] == 101000


def test_the_sessions_own_bars_are_never_touched(env):  # noqa: F811
    sq, vendor = env
    vendor["any_range"] = True                                 # an answer that ignores `from`
    ts = [_ts(15, 55), _ts(16, 0)]
    sq.put_bars("META", "5", [_bar(t, 10.0, 1000) for t in ts])
    _cover("META", "5")
    vendor["rows"][("META", "5")] = [_bar(t, 11.0, 9000) for t in ts]
    vendor["clock"]["t"] = float(_ts(16, 45))
    bls.reheal_pass(1005, _at(16, 45))
    assert [_stored(sq, "META", "5", t)[1] for t in ts] == [10.0, 11.0]


@pytest.mark.parametrize("day, slot, start, past", [(_DAY, 1125, (19, 29), (19, 45)), (_HALF, 945, (16, 29), (16, 45))])
def test_it_stops_well_before_the_settle(env, monkeypatch, day, slot, start, past):  # noqa: F811
    _sq, vendor = env
    monkeypatch.setattr(bls, "REHEAL_WORKERS", 1)
    for s_ in ("AAA", "BBB", "CCC"):
        _cover(s_)
    vendor["clock"]["t"] = float(_ts(*start, day=day))

    def _slow(sym, mult):
        vendor["clock"]["t"] = float(_ts(*past, day=day))
    vendor["hook"] = _slow
    out = bls.reheal_pass(slot, _at(*start, day=day))
    assert out["ended"] == "timed out" and len(vendor["calls"]) == 1
    settle = bars_fetch._ext_close_minutes(int("%04d%02d%02d" % day)) + bls.SETTLE_AFTER_CLOSE_MIN
    assert settle - (past[0] * 60 + past[1]) >= 45


class _Refused(Exception):
    def __init__(self, status):
        self.response = type("R", (), {"status_code": status})()


def _refuse(vendor, statuses):
    it = iter(statuses)

    def _hook(sym, mult):
        s = next(it, None)
        if s:
            raise _Refused(s)
    vendor["hook"] = _hook


def test_a_rate_limited_pass_stops_waits_and_resumes(env, monkeypatch):  # noqa: F811
    _sq, vendor = env
    monkeypatch.setattr(bls, "REHEAL_WORKERS", 1)
    for i in range(30):
        _cover(f"S{i:02d}")
    vendor["clock"]["t"] = float(_ts(16, 45))
    _refuse(vendor, [None, None, *[429] * 100])
    out = bls.reheal_pass(1005, _at(16, 45))
    assert out["ended"] == "rate limited" and len(vendor["calls"]) == 2 + bls.REHEAL_LIMITED_MAX
    assert bls.reheal_due(_at(16, 47)) is None                     # it waits, five minutes
    assert 290 < bls._reheal["limited_until"] - time.monotonic() <= 300
    bls._reheal["limited_until"] = time.monotonic()
    assert bls.reheal_due(_at(16, 52)) == 1005                      # then the same slot again
    vendor["hook"], n = None, len(vendor["calls"])
    out = bls.reheal_pass(1005, _at(16, 52))
    assert out["ended"] == "done" and out["resumed_skipped"] == 2
    assert len(vendor["calls"]) - n == 28                           # the refused ones are asked again


@pytest.mark.parametrize("statuses", [
    [*([429] * 9 + [None]) * 3],      # an answer between: not refused in a row
    [500] * 30,                        # another failure is not the rate limit
])
def test_only_refusals_in_a_row_stop_the_pass(env, monkeypatch, statuses):  # noqa: F811
    _sq, vendor = env
    monkeypatch.setattr(bls, "REHEAL_WORKERS", 1)
    for i in range(30):
        _cover(f"S{i:02d}")
    vendor["clock"]["t"] = float(_ts(16, 45))
    _refuse(vendor, statuses)
    out = bls.reheal_pass(1005, _at(16, 45))
    assert out["ended"] == "done" and len(vendor["calls"]) == 30


def test_the_switch_stops_it_too(env, monkeypatch):  # noqa: F811
    monkeypatch.setattr(bls, "REHEAL_ENABLED", False)
    assert bls.reheal_due(_at(16, 45)) is None
