"""The re-heal after the close (2026-12-10): 45 min, 1 h 45 and 2 h 45 after the session's own close, the covered names'
bars FROM the close on are re-read from the vendor and a materially different one is replaced. Trades at the official
closing price reported after their minute ended are in the vendor's bars and not in the stream's (META's 16:00 hour on
12-10: ours 119,202 shares, the vendor's 286,780)."""
from __future__ import annotations

import sys
import time
import types

import pytest

from api.services import bars_fetch
from api.services import bars_live_store as bls
from api.services import reseal_backfill as rb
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


# ---- a bad print is the settle's ------------------------------------------------------------------------------------

@pytest.mark.parametrize("tf", ["1", "5"])
@pytest.mark.parametrize("change, written", [
    ({"h": 14.0}, False), ({"l": 6.0}, False), ({"h": 14.0, "v": 90000}, False),      # only a longer wick: not yet
    ({"v": 90000}, True),                                                             # META's shares at the close
    ({"c": 10.04}, True), ({"o": 10.02}, True), ({"h": 14.0, "c": 13.0}, True),
    ({"h": 10.02}, True),                                                             # a shorter wick is no bad print
])
def test_only_a_longer_wick_is_left_for_the_settle(env, tf, change, written):  # noqa: F811
    sq, vendor = env
    t = _ts(16, 15)
    sq.put_bars("META", tf, [_bar(t)])
    _cover("META", tf)
    vendor["rows"][("META", tf)] = [{**_bar(t), **change}]
    vendor["clock"]["t"] = float(_ts(16, 46))
    was = _stored(sq, "META", tf, t)
    out = bls.reheal_pass(1005, _at(16, 46))
    assert (_stored(sq, "META", tf, t) != was) is written
    assert (out["rows_replaced"], out["wicks_left"], out["undo_logged"]) == ((1, 0, 1) if written else (0, 1, 0))


def test_a_bar_we_lack_is_added_whatever_its_wick(env):  # noqa: F811
    sq, vendor = env
    _cover("META", "5")
    vendor["rows"][("META", "5")] = [{**_bar(_ts(16, 15)), "h": 14.0}]
    vendor["clock"]["t"] = float(_ts(16, 46))
    bls.reheal_pass(1005, _at(16, 46))
    assert _stored(sq, "META", "5", _ts(16, 15))[2] == 14.0


def test_the_morning_passes_write_a_longer_wick_as_before(env):  # noqa: F811
    sq, vendor = env
    t = _ts(4, 15)
    sq.put_bars("KORU", "1", [_bar(t)])
    _cover("KORU")
    vendor["rows"][("KORU", "1")] = [{**_bar(t), "h": 14.0}]
    bls.reheal_pass(270, _at(4, 50))
    assert _stored(sq, "KORU", "1", t)[2] == 14.0


# ---- which goes first; a restart -------------------------------------------------------------------------------------

@pytest.mark.parametrize("running, due, first", [(False, False, False), (True, False, True), (False, True, True)])
def test_the_daily_hole_repair_goes_first_in_the_evening(env, monkeypatch, running, due, first):  # noqa: F811
    asked = []
    dh = types.SimpleNamespace(_status={"running": running}, due=lambda now: asked.append(now) or due)
    monkeypatch.setitem(sys.modules, "api.services.bars_daily_holes", dh)
    assert bls.reheal_due(_at(17, 45)) == (None if first else 1065)
    assert bls.reheal_due(_at(16, 45)) == (None if first else 1005)
    assert asked == ([] if running else [_at(17, 45), _at(16, 45)])
    assert bls.reheal_due(_at(6, 0)) == 360, "the mornings' passes wait for nobody"


def test_none_starts_in_the_first_minutes_of_the_process(env, monkeypatch):  # noqa: F811
    monkeypatch.setattr(bls, "_started_at", time.monotonic() - 9 * 60)
    assert bls.reheal_due(_at(16, 45)) is None and bls.reheal_due(_at(6, 0)) == 360
    monkeypatch.setattr(bls, "_started_at", time.monotonic() - 10 * 60)
    assert bls.reheal_due(_at(16, 45)) == 1005


def test_the_process_notes_when_it_started(monkeypatch):
    monkeypatch.setattr(bls, "_threads_started", False)
    monkeypatch.setattr(bls, "_started_at", float("-inf"))
    monkeypatch.setattr(bls.threading, "Thread", lambda **k: types.SimpleNamespace(start=lambda: None))
    for f in ("load_checkpoint", "_load_settle_marker", "_start_daily"):
        monkeypatch.setattr(bls, f, lambda: None)
    bls.start()
    assert time.monotonic() - bls._started_at < 60


@pytest.mark.parametrize("more, done", [(0, True), (1, True), (2, False), (9, False)])
def test_names_covered_while_it_ran_keep_the_slot_open(env, more, done):  # noqa: F811
    """A restart covers the names one by one: a pass over the first few must not close the slot for the rest."""
    _sq, vendor = env
    for i in range(10):
        _cover(f"T{i}")
        _cover(f"T{i}", "5")                                   # (the same name on both tiers is one read)
    vendor["clock"]["t"] = float(_ts(16, 46))

    def cover_more(sym, _mult):
        if sym == "T3":
            for i in range(more):
                _cover(f"N{i}", "5" if i % 2 else "1")
    vendor["hook"] = cover_more
    out = bls.reheal_pass(1005, _at(16, 46))
    assert (out["ended"] == "done") is done and (bls.reheal_due(_at(16, 50)) is None) is done
    if not done:
        vendor["calls"].clear()
        again = bls.reheal_pass(1005, _at(16, 50))
        assert again["ended"] == "done" and sorted(c[0] for c in vendor["calls"]) == sorted(f"N{i}" for i in range(more))


# ---- the undo log ------------------------------------------------------------------------------------------------------

def test_each_pass_drops_its_own_undo_rows_of_more_than_a_week_and_says_what_is_held(env):  # noqa: F811
    sq, vendor = env
    t = _ts(16, 15)
    now = time.time()
    rb._log_changes("OLD", "5", {}, [1, 2], "reseal")
    rb._log_changes("OLD", "5", {}, [3, 4, 5], "pm-reheal")
    sq._conn().execute("UPDATE reseal_changes SET at=?", (now - 7.1 * 86400,))
    rb._log_changes("NEW", "5", {}, [6], "pm-reheal")
    sq._conn().execute("UPDATE reseal_changes SET at=? WHERE sym='NEW'", (now - 6.9 * 86400,))
    sq._conn().commit()
    rb._log_changes("LAST", "5", {}, [7], "reseal")                   # (the newest row is never trimmed)
    sq.put_bars("META", "5", [_bar(t)])
    _cover("META", "5")
    vendor["rows"][("META", "5")] = [_bar(t, v=90000)]
    vendor["clock"]["t"] = float(_ts(16, 46))
    out = bls.reheal_pass(1005, _at(16, 46))
    assert [(r[0], r[1]) for r in sq._conn().execute("SELECT sym, ts FROM reseal_changes ORDER BY id")] == [
        ("OLD", 1), ("OLD", 2), ("NEW", 6), ("LAST", 7), ("META", t)]
    assert out["undo_held"] == 5 == bls.status()["reheal"]["last"]["undo_held"]
