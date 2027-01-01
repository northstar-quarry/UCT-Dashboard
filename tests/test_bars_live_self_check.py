"""No finished 5m candle stays poorer than its own minutes (BARS_LIVE_SELF_CHECK).

On 2026-12-31 eleven tickers kept a 12:20 candle with two of its five minutes for the rest of the session, because the feed and
this tier were replaced inside it (tests/test_bars_live_half_candle.py closes that way in). Here the RESULT is looked at, whatever
the way in was: 45 s after a candle ended every covered ticker's stored row is held against the minutes the stream sent.

The same world as in that file: the real forwarder's pushes, applied by the real tier into a real bars.db (a temp dir), a clock
the test moves and a made-up vendor. Made-up names and prices.

  C1  the real way in of 2026-12-31, opened again: the candle is whole 46 s after its end, its 15m / 30m / 60m too, and the undo
      log holds the row it was
  C2  'dry', the default: the line names the candle and what it lacks, nothing is written
  C3  a whole candle costs no vendor call: a busy one, a thin name's whose last trade came early, one with a hole in the STREAM
      that the vendor has filled
  C4  each thing a candle can lack is found alone: no candle, open, high, low, close, volume; a few shares are not one, nor is a
      price finer than the store keeps
  C5  a price the vendor has taken back since: the stored candle is the vendor's own and stays
  C6  the vendor does not have all its minutes yet: where the stored candle has one the new one would lack it is left, and mended
      at the next look; where the vendor has only what the poor candle has, that is no proof that the poor one is right
  C7  a push that is just writing: looked at again after a moment, no alarm
  C8  a minute that comes while the candle is written is in it; a new socket meanwhile ends it
  C9  a ticker covered only after the first look is looked at with the next candle
  C10 not looked at: switched off, no minutes flowing, a ticker this tier does not keep
  C11 many at once: the members' list first, no more than the limit, none begun after the time
  C12 one vendor failure, one candle the store refuses: counted, named once (no key in the line), the others are mended
  C13 it wakes 46 s after a candle's end, whenever it starts, and after a look that failed too
  C14 the line at a full hour says that it ran
  C15 its thread runs unless it is switched off
"""
from __future__ import annotations

import logging
import threading
import time

import pytest

from api.services import bars_live_ingest as ing
from api.services import bars_live_store as bls
from api.services import bars_sqlite as sq
from tests.test_bars_live_half_candle import (B0, FFB, MINUTES, NAMES, World, _an_hour_of_feed, _stored, _sum,
                                              _the_old_tier_takes_the_new_feed, _whole)

POOR = _sum([MINUTES[0], MINUTES[1]])                # what the store kept: the candle's first two minutes


@pytest.fixture
def w(tmp_path, monkeypatch):
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    sq.bump_db_epoch()
    sq.init_db()
    for name in ("BARS_UNIVERSE_STREAM_ENABLED", "BARS_LIVE_COVERAGE_ENABLED", "BARS_LIVE_1M_ENABLED", "BARS_LIVE_SELF_CHECK"):
        monkeypatch.setenv(name, "1")
    monkeypatch.setattr(bls, "LATE_REPAIR_THREAD", False)
    monkeypatch.setattr(bls, "_json_load", lambda name, default: default)
    monkeypatch.setattr(bls, "_settle_take", lambda: None)
    world = World()
    world.slept = []
    monkeypatch.setattr(time, "time", lambda: world.now)
    monkeypatch.setattr(time, "sleep", lambda s: world.slept.append(s))
    monkeypatch.setattr(bls, "_fetch", world.fetch)
    monkeypatch.setattr(bls, "_universe", lambda: sorted(world.bars))
    ing._reset_for_tests()
    bls._reset_for_tests()
    yield world
    ing._reset_for_tests()
    bls._reset_for_tests()


def _the_whole_candle(w, until=7):
    """The feed without a fault: the candle at B0 is over, whole, and stored for every ticker."""
    _an_hour_of_feed(w)
    for k in range(2, until):
        w.minute(k)
        w.pushes()
    w.now = FFB + 46
    w.calls.clear()


def _make_poor(sym, row=POOR, ts=B0):
    sq.put_bars(sym, "5", [{"t": ts, **dict(zip("ohlcv", row))}])
    assert _stored(sym, ts) == tuple(row)


def _undo_log(sym):
    return sq._conn().execute("SELECT tf, ts, h, c, v, reason FROM reseal_changes WHERE sym=? ORDER BY at", (sym,)).fetchall()


def test_C1_the_fault_of_december_31_is_mended_after_the_candle(w, monkeypatch, caplog):
    monkeypatch.setattr(bls, "_boundary_over", lambda r: True)    # the rule before the cure: a running candle is taken over
    monkeypatch.setattr(bls, "READ_AGAIN_S", 0.0)                 # (and no minute is asked for again, which would mend it too)
    _an_hour_of_feed(w)
    _the_old_tier_takes_the_new_feed(w)
    w.restart()
    for k in range(2, 7):
        w.minute(k)
        w.pushes()
        if k == 2:
            bls._backfill_pass()
    assert _stored("AAA") == POOR and _stored("BBB") == _whole(w, "BBB"), "NON-VACUITY: the fault of 12-31, one ticker only"
    for tf, start in (("15", B0 - 300), ("30", B0 - 1200), ("60", B0 - 3000)):
        for s in NAMES:                                           # the longer candles a chart had read while it was poor
            sq.put_bars(s, tf, [{"t": start, **dict(zip("ohlcv", _stored(s)))},
                                {"t": start + 60 * int(tf), **dict(zip("ohlcv", MINUTES[5]))}])
    w.now = FFB + 46
    w.calls.clear()
    with caplog.at_level(logging.INFO, logger=bls._log.name):
        out = bls.self_check_step()
    assert _stored("AAA") == _whole(w, "AAA") and _stored("BBB") == _whole(w, "BBB")
    assert w.calls == [("AAA", 1)] and w.slept == [4.0]
    assert out == {"candles": 2, "poorer": 1, "healed": 1, "left": 0, "failed": 0}
    assert _undo_log("AAA")[0] == ("5", B0, POOR[1], POOR[3], POOR[4], "self-check") and _undo_log("BBB") == []
    assert {tf: _stored("AAA", t, tf)[1] for tf, t in (("15", B0 - 300), ("30", B0 - 1200), ("60", B0 - 3000))} == \
        {"15": 102.6, "30": 102.6, "60": 102.6}, "the longer candles have its high"
    assert "12:20 ET 1 lacked something" in caplog.text and "AAA hcv" in caplog.text and "1 put together again" in caplog.text
    assert bls.status()["self_check"]["healed"] == 1


def test_C2_dry_is_the_default_and_writes_nothing(w, monkeypatch, caplog):
    monkeypatch.delenv("BARS_LIVE_SELF_CHECK")
    _the_whole_candle(w)
    _make_poor("AAA")
    rev = sq._conn().execute("SELECT COUNT(*), SUM(v) FROM ohlcv").fetchall()
    with caplog.at_level(logging.INFO, logger=bls._log.name):
        out = bls.self_check_step()
    assert (out["poorer"], out["healed"]) == (1, 1) and bls.status()["self_check"]["mode"] == "dry"
    assert sq._conn().execute("SELECT COUNT(*), SUM(v) FROM ohlcv").fetchall() == rev and _stored("AAA") == POOR
    assert "1 to put together again (dry: nothing written)" in caplog.text and "AAA hcv" in caplog.text
    assert sq._conn().execute("SELECT name FROM sqlite_master WHERE name='reseal_changes'").fetchall() == [] or not _undo_log("AAA")


@pytest.mark.parametrize("case", ["busy", "thin", "a hole in the stream"])
def test_C3_a_whole_candle_costs_nothing(w, case):
    if case == "thin":
        w.bars["AAA"] = {B0 + 60 * k: MINUTES[k] for k in (-5, 0, 1)}
    _the_whole_candle(w)
    if case == "a hole in the stream":
        for k in (0, 3, 4):                                       # the stream never sent them; a repair stored the vendor's
            del bls._recent1[B0 + 60 * k]["AAA"]
        assert bls._minutes_of(B0)["AAA"].keys() == {B0 + 60, B0 + 120}
    out = bls.self_check_step()
    assert out["candles"] == 4 and (out["poorer"], w.calls, w.slept) == (0, [], [])


@pytest.mark.parametrize("lacks, row", [
    ("-", None), ("o", (100.9, 102.6, 99.8, 102.0, 11111)), ("h", (100.0, 102.5, 99.8, 102.0, 11111)),
    ("l", (100.0, 102.6, 99.9, 102.0, 11111)), ("c", (100.0, 102.6, 99.8, 102.4, 11111)),
    ("v", (100.0, 102.6, 99.8, 102.0, 1111)), ("", (100.0, 102.6, 99.8, 102.0, 11111 - 200)),
    ("", (100.00004, 102.60004, 99.79996, 102.00004, 11111)), ("", (100.0, 102.9, 99.1, 102.0, 30000))])
def test_C4_each_thing_a_candle_can_lack(w, lacks, row):
    _the_whole_candle(w)
    assert _whole(w, "AAA") == (100.0, 102.6, 99.8, 102.0, 11111), "NON-VACUITY: what it must be"
    c = sq._conn()
    c.execute("DELETE FROM ohlcv WHERE ticker='AAA' AND tf='5' AND ts=?", (B0,))
    if row:
        c.execute("INSERT INTO ohlcv(ticker, tf, ts, o, h, l, c, v) VALUES ('AAA','5',?,?,?,?,?,?)", (B0, *row))
    c.commit()
    assert bls._poorer_at(B0) == (2, {"AAA": lacks} if lacks else {})
    out = bls.self_check_step()
    assert out["healed"] == bool(lacks)
    if lacks:
        assert _stored("AAA") == _whole(w, "AAA") and _undo_log("AAA")[0][5] == ("insert" if row is None else "self-check")
    else:
        assert w.calls == []


def test_C4_the_feeds_prices_are_finer_than_the_store_keeps(w):
    fine = {0: (100.00004, 100.5, 99.79996, 100.2, 1), 4: (102.4, 102.60004, 101.9, 102.00004, 10000)}
    w.bars["FINE"] = {B0 + 60 * k: fine.get(k, row) for k, row in MINUTES.items()}
    _the_whole_candle(w)
    assert _stored("FINE") == (100.0, 102.6, 99.8, 102.0, 11111), "NON-VACUITY: kept at four decimals"
    assert bls.self_check_step()["poorer"] == 0 and w.calls == []


def test_C5_a_price_the_vendor_took_back_stays_away(w):
    _the_whole_candle(w)
    w.now = B0 + 241
    ing.on_am("AAA", {"t": (B0 + 120) * 1000, **dict(zip("ohlcv", (100.1, 109.0, 100.0, 100.9, 100)))})   # a false print
    w.pushes()
    w.now = FFB + 46
    _make_poor("AAA", _whole(w, "AAA"))                           # the vendor's own candle, without it
    w.calls.clear()
    out = bls.self_check_step()
    assert w.calls == [("AAA", 1)] and (out["poorer"], out["healed"], out["left"]) == (1, 0, 1)
    assert _stored("AAA") == _whole(w, "AAA") and _stored("AAA")[1] == 102.6


def test_C6_a_vendor_without_the_last_minute_never_takes_one_away(w, monkeypatch):
    _the_whole_candle(w)
    for k in (3, 4):
        del bls._recent1[B0 + 60 * k]["AAA"]                      # this process does not know the last two minutes either
    _make_poor("AAA", (100.0, 102.6, 99.9, 102.0, 11111))         # the stored one has them, and lacks the low
    w.now = FFB + 46
    real = w.fetch
    monkeypatch.setattr(bls, "_fetch", lambda sym, mult, frm, to: [b for b in real(sym, mult, frm, to) if b["t"] < B0 + 180])
    out = bls.self_check_step()
    assert (out["poorer"], out["healed"], out["left"]) == (1, 0, 1) and _stored("AAA") == (100.0, 102.6, 99.9, 102.0, 11111)
    monkeypatch.setattr(bls, "_fetch", real)
    w.now = FFB + 346
    assert bls.self_check_step()["healed"] == 1 and _stored("AAA") == _whole(w, "AAA")


@pytest.mark.parametrize("vendor, stream", [((0, 1), (2, 3, 4)), ((3, 4), (0, 1, 2))])
def test_C6_the_vendor_has_one_half_and_the_stream_the_other(w, monkeypatch, vendor, stream):
    """(0, 1): no more than the poor candle has, which proves nothing. (3, 4): the later half, the candle still opens first."""
    _the_whole_candle(w)
    for k in set(range(5)) - set(stream):
        del bls._recent1[B0 + 60 * k]["AAA"]
    _make_poor("AAA")
    real = w.fetch
    monkeypatch.setattr(bls, "_fetch", lambda sym, mult, frm, to: [b for b in real(sym, mult, frm, to)
                                                                   if (b["t"] - B0) // 60 in vendor])
    assert bls.self_check_step()["healed"] == 1 and _stored("AAA") == _whole(w, "AAA")


def test_C6_a_vendor_that_lacks_minutes_six_minutes_after_the_candle(w, monkeypatch):
    """The second look, and one of its machines still has no more than the poor candle: what the stream sent counts here. (Not in a ticker's own
    repair, which takes such a minute for taken back: test_bars_live_old_minutes.py, O8 and O9.)"""
    _the_whole_candle(w)
    _make_poor("AAA")
    w.now, real = FFB + 346, w.fetch
    monkeypatch.setattr(bls, "_fetch", lambda sym, mult, frm, to: [b for b in real(sym, mult, frm, to) if (b["t"] - B0) // 60 in (0, 1)])
    assert bls.self_check_step()["healed"] == 1 and _stored("AAA") == _whole(w, "AAA")


def test_C6_a_few_shares_more_do_not_keep_a_poor_candle(w):
    """It lacks the candle's high, and holds sixty shares neither the stream nor the vendor knows of: the settle's tolerance."""
    _the_whole_candle(w)
    o, h, l, c, v = _whole(w, "AAA")
    _make_poor("AAA", (o, h - 0.5, l, c, v + 60))
    assert bls.self_check_step()["healed"] == 1 and _stored("AAA") == (o, h, l, c, v)


def test_C7_a_push_that_is_just_writing_is_no_alarm(w, monkeypatch, caplog):
    _the_whole_candle(w)
    _make_poor("AAA")
    monkeypatch.setattr(time, "sleep", lambda s: _make_poor("AAA", _whole(w, "AAA")))    # ... and a moment later it is written
    out = bls.self_check_step()
    assert (out["poorer"], out["healed"], w.calls) == (0, 0, []) and "self-check" not in caplog.text


def test_C8_a_minute_that_comes_while_it_is_written_is_in_it(w, monkeypatch):
    _the_whole_candle(w)
    _make_poor("AAA")
    real, late = bls._write_rows, (102.4, 103.3, 101.9, 102.0, 20000)
    writes = []

    def _slow(tf, rows, refused_out=None):
        if not writes:                                            # the push of a corrected last minute: first the ring ...
            with bls._lock:
                bls._remember1_locked("AAA", B0 + 240, late)
        writes.append(rows[0][:2])
        return real(tf, rows, refused_out)                        # ... and its own row was written before this one
    monkeypatch.setattr(bls, "_write_rows", _slow)
    assert bls.self_check_step()["healed"] == 1
    assert writes == [("AAA", B0), ("AAA", B0)]
    assert _stored("AAA") == _sum([MINUTES[k] for k in range(4)] + [late])


@pytest.mark.parametrize("when", ["while the vendor answers", "after it was written"])
def test_C8_a_new_socket_meanwhile(w, monkeypatch, when):
    _the_whole_candle(w)
    _make_poor("AAA")
    real_f, real_w, written = w.fetch, bls._write_rows, []

    def _f(sym, mult, frm, to):
        if when == "while the vendor answers":
            bls._covered5.clear()                                 # (what a new epoch does first)
        return real_f(sym, mult, frm, to)

    def _w(tf, rows, refused_out=None):
        n = real_w(tf, rows, refused_out)
        bls._covered5.clear()
        written.append(tf)
        return n
    monkeypatch.setattr(bls, "_fetch", _f)
    monkeypatch.setattr(bls, "_write_rows", _w)
    out = bls.self_check_step()
    early = when == "while the vendor answers"
    assert (out["healed"], out["left"], out["failed"]) == ((0, 1, 0) if early else (1, 0, 0))
    assert _stored("AAA") == (POOR if early else _whole(w, "AAA"))
    assert written == ([] if early else ["5"]), "and not once more without the stream's minutes"


def test_C9_a_ticker_covered_late_is_looked_at_with_the_next_candle(w):
    _the_whole_candle(w)
    _make_poor("AAA")
    bls._covered5.discard("AAA")                                  # its repair still waits
    assert bls.self_check_step()["poorer"] == 0
    bls._covered5.add("AAA")
    w.now = FFB + 346
    assert bls.self_check_step()["healed"] == 1 and _stored("AAA") == _whole(w, "AAA")
    w.now = FFB + 646
    _make_poor("AAA")
    assert bls.self_check_step()["poorer"] == 0, "two candles back and no further"


def test_C10_when_it_does_not_look(w, monkeypatch):
    _the_whole_candle(w)
    _make_poor("AAA")
    monkeypatch.setenv("BARS_LIVE_SELF_CHECK", "0")
    assert bls.self_check_step() is None
    monkeypatch.setenv("BARS_LIVE_SELF_CHECK", "1")
    monkeypatch.setenv("BARS_LIVE_1M_ENABLED", "0")
    assert bls.self_check_step() is None
    monkeypatch.setenv("BARS_LIVE_1M_ENABLED", "1")
    monkeypatch.setattr(bls, "stream_alive", lambda: False)
    assert bls.self_check_step() is None
    monkeypatch.setattr(bls, "stream_alive", lambda: True)
    bls._covered5.discard("AAA")
    assert bls.self_check_step()["candles"] == 2 and w.calls == [] and _stored("AAA") == POOR    # (BBB's two candles)
    w.now = FFB + 44                                              # the candle is not over for long enough
    bls._covered5.add("AAA")
    assert bls.self_check_step()["poorer"] == 0


def test_C10_a_night_or_a_holiday(w, caplog):
    """The pushes go on, but nobody sends a minute: no candle is looked at, whatever the store holds, and nothing is said."""
    _the_whole_candle(w)
    _make_poor("AAA")
    for k in range(8):                                            # the hours after: a push with nothing in it, and a look
        w.now = FFB + 4 * 3600 + 300 * k + 46
        w.pushes()
        with caplog.at_level(logging.INFO, logger=bls._log.name):
            caplog.clear()
            assert bls.stream_alive() and bls.self_check_step() == {"candles": 0, "poorer": 0, "healed": 0, "left": 0, "failed": 0}
            assert "lacked something of their own" not in caplog.text
    assert w.calls == [] and _stored("AAA") == POOR


def test_C11_many_at_once(w, monkeypatch, caplog):
    many = ["M%02d" % i for i in range(6)]
    for s in many:
        w.bars[s] = {B0 + 60 * k: row for k, row in MINUTES.items()}
    _the_whole_candle(w)
    for s in many:
        _make_poor(s)
    monkeypatch.setattr(bls, "SELF_CHECK_MAX", 3)
    monkeypatch.setattr(bls, "_json_load", lambda name, default: {"symbols": ["M04"]} if "member" in name else default)
    out = bls.self_check_step()
    assert w.calls == [("M04", 1), ("M00", 1), ("M01", 1)]
    assert (out["poorer"], out["healed"]) == (6, 3) and "ET 6 lacked something" in caplog.text
    w.calls.clear()
    clock = iter([0.0] + [0.0, 999.0] * 9)                        # the first vendor call took its time
    monkeypatch.setattr(bls, "_now_mono", lambda: next(clock))
    monkeypatch.setattr(bls, "stream_alive", lambda: True)
    assert bls.self_check_step()["healed"] == 1 and w.calls == [("M02", 1)]


def test_C12_one_failure_does_not_stop_the_others(w, monkeypatch, caplog):
    w.bars["CCC"] = dict(w.bars["AAA"])
    _the_whole_candle(w)
    for s in ("AAA", "BBB", "CCC"):
        _make_poor(s)
    real_f, real_w = w.fetch, bls._write_rows

    def _f(sym, mult, frm, to):
        if sym == "AAA":
            raise RuntimeError("no answer: https://vendor.test/v2/aggs?limit=5&apiKey=made-up-key")
        return real_f(sym, mult, frm, to)
    monkeypatch.setattr(bls, "_fetch", _f)
    monkeypatch.setattr(bls, "_write_rows", lambda tf, rows, refused_out=None: 0 if rows[0][0] == "BBB" else real_w(tf, rows))
    out = bls.self_check_step()
    assert (out["healed"], out["failed"]) == (1, 2) and _stored("CCC") == _whole(w, "CCC")
    assert "2 failed (no answer: https" in caplog.text and "): AAA hcv, BBB hcv, CCC hcv" in caplog.text
    assert "made-up-key" not in caplog.text


def test_C13_it_wakes_46_seconds_after_a_candles_end():
    assert B0 % 300 == 0
    for s in range(0, 600, 7):
        now = B0 + s + 0.25
        wake = now + bls._self_check_wait(now)
        assert abs(wake % 300 - 46.0) < 1e-6 and 1.0 < wake - now <= 301.0


def test_C13_a_look_that_failed_is_not_the_last_one(monkeypatch, caplog):
    class Enough(BaseException):
        pass
    now, looks = [float(B0)], []

    def _look():
        looks.append(now[0])
        if len(looks) == 3:
            raise Enough
        raise RuntimeError("a busy store")
    monkeypatch.setattr(bls, "_now_wall", lambda: now[0])
    monkeypatch.setattr(time, "sleep", lambda s: now.__setitem__(0, now[0] + s))
    monkeypatch.setattr(bls, "self_check_step", _look)
    with pytest.raises(Enough):
        bls._self_check_loop()
    assert looks == [B0 + 46, B0 + 346, B0 + 646] and caplog.text.count("self-check failed: a busy store") == 2


def test_C14_the_hours_line_says_that_it_ran(w, caplog):
    _the_whole_candle(w)
    with caplog.at_level(logging.INFO, logger=bls._log.name):
        bls.self_check_step()
        assert "self-check" not in caplog.text
        w.now = B0 + 2400 + 46                                    # 13:00:46 ET
        bls.self_check_step()
    assert "self-check (1), since the start: 4 candles in 2 looks, 0 lacked something" in caplog.text


@pytest.mark.parametrize("mode, one_minute, runs", [(None, "1", True), ("1", "1", True), ("0", "1", False), ("1", "0", False)])
def test_C15_its_thread_runs_unless_it_is_switched_off(w, monkeypatch, mode, one_minute, runs):
    names = []

    class Thread:
        def __init__(self, target=None, name=None, **_kw):
            self.name = name

        def start(self):
            names.append(self.name)

        def is_alive(self):
            return True
    monkeypatch.setattr(threading, "Thread", Thread)
    monkeypatch.setattr(bls, "_threads_started", False)
    monkeypatch.setattr(bls, "_start_daily", lambda: "a test")
    monkeypatch.setenv("BARS_LIVE_1M_ENABLED", one_minute)
    if mode is None:
        monkeypatch.delenv("BARS_LIVE_SELF_CHECK")
    else:
        monkeypatch.setenv("BARS_LIVE_SELF_CHECK", mode)
    bls.start()
    assert ("bars-live-self-check" in names) is runs and "bars-live-backfill" in names
