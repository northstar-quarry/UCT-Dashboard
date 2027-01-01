"""A repair after a lost socket or a restart leaves no candle short of a minute (2027-01-01).

A repair asks the vendor from the first seconds of a new socket on. The last minute that ended before it is one this process was
never sent, and the vendor's REST may not have it yet: nothing told that from a minute without a trade, and the candle (5m and 1m)
lacked it until the night's settle. 760 made-up hours with random restarts, lost sockets and a vendor that answers up to 40 s late
showed it: 225 candles and 89 single minutes were short at their end, now none is. R14 keeps sixteen hours that were wrong before.

The same world as in tests/test_bars_live_half_candle.py: the real forwarder's pushes, applied by the real tier into a real bars.db
(a temp dir), a clock the test moves and a made-up vendor whose REST has a minute LAG_S after its end. Made-up names and prices.

  R1  the minute that ended while no socket was there is asked for again 45 s after its end, once: 5m and 1m have it
  R2  the same when it was the last one of the candle before: that candle is mended, its 15m / 30m / 60m too
  R3  nothing is asked again when the answer had it, when the stream has sent it since, or when it belongs to a candle the stream
      has whole; a minute without a trade costs one call and is never asked for again
  R4  a new tier process does not know what the old one was sent: the minute before its FIRST PUSH counts, not before the socket
  R5  a minute the old socket sent stays: the candle both sockets share has it at once
  R6  a repair never makes a candle poorer than the minutes this process was sent, not for a moment; a thin name whose only trade
      the vendor does not have yet gets its candle
  R7  the vendor fails in the middle of that: the ticker is not covered, the next pass does it all again
  R8  the vendor fails at the second asking: again 30 s later, and given up when the minutes held here end
  R9  another socket meanwhile: the candle is mended all the same, and that socket's repair keeps it
  R10 a 1m repair that is running at that moment has the minute too
  R11 a repair somebody waits for goes first, also in the middle of it
  R12 the loop: wakes when the first one is due, a turn a minute otherwise, asks after its pass
  R13 switched off (BARS_LIVE_READ_AGAIN_S=0), and outside the session's hours: nothing is noted
  R14 random hours: whatever is restarted or lost, and when: every 5m candle and every 1m bar is what its minutes make
"""
from __future__ import annotations

import random
import time

import pytest

import tests.test_bars_live_half_candle as half
from api.services import bars_live_ingest as ing
from api.services import bars_live_store as bls
from api.services import bars_sqlite as sq
from tests.test_bars_live_half_candle import B0, FFB, MINUTES, NAMES, World, _stored, _sum, _whole

M1 = B0 + 60                                                      # the minute that gets lost: 12:21, over at 12:22:00


@pytest.fixture
def w(tmp_path, monkeypatch):
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    sq.bump_db_epoch()
    sq.init_db()
    for name in ("BARS_UNIVERSE_STREAM_ENABLED", "BARS_LIVE_COVERAGE_ENABLED", "BARS_LIVE_1M_ENABLED"):
        monkeypatch.setenv(name, "1")
    monkeypatch.setattr(bls, "LATE_REPAIR_THREAD", False)
    monkeypatch.setattr(bls, "_json_load", lambda name, default: default)
    world = World()
    monkeypatch.setattr(time, "time", lambda: world.now)
    monkeypatch.setattr(bls, "_fetch", world.fetch)
    monkeypatch.setattr(bls, "_universe", lambda: sorted(world.bars))
    ing._reset_for_tests()
    bls._reset_for_tests()
    yield world
    ing._reset_for_tests()
    bls._reset_for_tests()


def _feed_until(w, last):
    """A feed connected long ago, every ticker covered, AAA with a 1m chart open; its minutes up to `last` came."""
    w.connect(B0 - 3000)
    w.pushes()
    bls._backfill_pass()
    for k in range(-5, last + 1):
        w.minute(k)
        w.pushes()
        if k == -5:
            assert bls._repair1_one("AAA", bls._state["epoch_ms"])
    assert bls._covered5 == set(w.bars) and bls._covered1 == {"AAA"}
    bls._again_at.clear()                                         # (the minute before that first socket, long ago)
    bls._again.update(noted=0)


def _repair_all(w):
    for s in w.bars:
        w.repair(s)
    assert bls._repair1_one("AAA", bls._state["epoch_ms"])


def _ask_again(w, at):
    """The repair loop's turn at `at`, after its pass."""
    w.now = at
    w.calls.clear()
    bls._backfill_wakeup.clear()
    return bls._read_again()


def _minute_1_is_lost(w, **kw):
    """The socket is gone at 12:21:50 and back at 12:22:05: nobody sends 12:21, and the vendor has it from 12:22:20 on."""
    _feed_until(w, 0)
    w.connect(B0 + 125, **kw)
    w.pushes()
    w.now += 1
    _repair_all(w)


@pytest.mark.parametrize("new_process", [True, False])
def test_R1_the_minute_nobody_sent_is_asked_for_again(w, new_process):
    _minute_1_is_lost(w, new_process=new_process)
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s, (0,)) for s in NAMES} and _stored("AAA", M1, "1") is None, (
        "NON-VACUITY: neither the stream nor the vendor's answer had it")
    assert _ask_again(w, B0 + 164) == {"read": 0, "found": 0, "failed": 0} and w.calls == []
    assert _ask_again(w, B0 + 165) == {"read": 2, "found": 2, "failed": 0}
    assert sorted(w.calls) == [("AAA", 1), ("BBB", 1)], "one small call a ticker, for its 5m and its 1m"
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s, (0, 1)) for s in NAMES}
    assert _stored("AAA", M1, "1") == MINUTES[1] and _stored("BBB", M1, "1") is None, "(BBB's 1m is not kept here)"
    for k in range(2, 7):
        w.minute(k)
        w.pushes()
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES}
    assert _ask_again(w, FFB + 300)["read"] == 0 and bls.status()["read_again"] == {
        "noted": 2, "read": 2, "found": 2, "failed": 0, "pending": 0}


def test_R2_the_last_minute_of_the_candle_before(w):
    before = B0 - 300
    _feed_until(w, -2)
    w.connect(B0 + 5)                                             # 12:19 ended at 12:20:00, five seconds ago
    w.pushes()
    w.now += 1
    _repair_all(w)
    poor = _whole(w, "AAA", range(-5, -1))
    assert _stored("AAA", before) == _stored("BBB", before) == poor, "NON-VACUITY"
    for tf, start in (("15", B0 - 300), ("30", B0 - 1200), ("60", B0 - 3000)):
        for s in NAMES:                                           # the longer candles a chart had read while it was poor
            sq.put_bars(s, tf, [{"t": start, **dict(zip("ohlcv", poor))},
                                {"t": start + 60 * int(tf), **dict(zip("ohlcv", MINUTES[5]))}])
    assert _ask_again(w, B0 + 45) == {"read": 2, "found": 2, "failed": 0}
    whole = _whole(w, "AAA", range(-5, 0))
    for s in NAMES:
        assert _stored(s, before) == whole
        assert [_stored(s, start, tf) for tf, start in (("15", B0 - 300), ("30", B0 - 1200), ("60", B0 - 3000))] == [whole] * 3
    assert _stored("AAA", B0 - 60, "1") == MINUTES[-1]


def test_R3_what_is_known_is_not_asked_for_again(w, monkeypatch):
    with monkeypatch.context() as m:                              # the vendor is quick: its answer has the minute
        m.setattr(half, "LAG_S", 2)
        _minute_1_is_lost(w)
    assert _stored("AAA") == _whole(w, "AAA", (0, 1)) and bls._again_at == {}


def test_R3_the_answers_own_candle_before_has_its_last_minute(w, monkeypatch):
    monkeypatch.setattr(half, "LAG_S", 2)
    _feed_until(w, -2)
    w.connect(B0 + 5)
    w.pushes()
    _repair_all(w)
    assert _stored("AAA", B0 - 300) == _whole(w, "AAA", range(-5, 0)) and bls._again_at == {}


def test_R3_published_between_the_two_answers_of_one_repair(w, monkeypatch):
    """The 5m answer lacks the minute, the 1m answer a moment later has it: that says nothing about the 5m candle."""
    _feed_until(w, -2)
    w.connect(B0 + 5)
    w.pushes()

    def slow(sym, mult, frm, to):
        monkeypatch.setattr(half, "LAG_S", 20 if mult == 5 else 2)
        return w.fetch(sym, mult, frm, to)
    monkeypatch.setattr(bls, "_fetch", slow)
    w.repair("BBB")
    assert _stored("BBB", B0 - 300) == _whole(w, "BBB", range(-5, -1)), "NON-VACUITY: the 5m answer lacked it"
    assert list(bls._again_at) == [("BBB", B0 - 60)]
    assert _ask_again(w, B0 + 45)["found"] == 1 and _stored("BBB", B0 - 300) == _whole(w, "BBB", range(-5, 0))


def test_R3_the_stream_has_sent_it_since(w):
    _minute_1_is_lost(w)
    w.minute(1, at=B0 + 150)                                      # its bars come half a minute late, over the new socket
    w.pushes()
    assert len(bls._again_at) == 2, "NON-VACUITY: it was noted"
    assert _ask_again(w, B0 + 165) == {"read": 0, "found": 0, "failed": 0} and w.calls == [] and bls._again_at == {}
    assert _stored("AAA") == _whole(w, "AAA", (0, 1))


def test_R3_sent_while_it_is_asked_for(w, monkeypatch):
    _minute_1_is_lost(w)

    def fetch(sym, mult, frm, to):
        if sym == "AAA":
            w.minute(1, at=w.now)
            w.pushes()
        return [dict(b, v=b["v"] + 5) for b in w.fetch(sym, mult, frm, to)]
    monkeypatch.setattr(bls, "READ_AGAIN_WORKERS", 1)
    monkeypatch.setattr(bls, "_fetch", fetch)
    assert _ask_again(w, B0 + 165) == {"read": 1, "found": 0, "failed": 0}
    assert _stored("AAA") == _whole(w, "AAA", (0, 1)) and _stored("AAA", M1, "1") == MINUTES[1], "the stream's own counts"


def test_R3_a_minute_without_a_trade_costs_one_call(w):
    w.bars["THIN"] = {B0 - 240: MINUTES[-4], B0: MINUTES[0], B0 + 180: MINUTES[3]}
    _minute_1_is_lost(w)
    row = _stored("THIN")
    assert _ask_again(w, B0 + 165) == {"read": 3, "found": 2, "failed": 0} and w.calls.count(("THIN", 1)) == 1
    assert _stored("THIN") == row == MINUTES[0]
    assert _ask_again(w, B0 + 400)["read"] == 0 and w.calls == []


def test_R3_asked_when_the_vendors_answer_is_final(w):
    """A repair that comes 45 s after the minute's end: what its answer lacks had no trade."""
    w.bars["THIN"] = {B0 - 240: MINUTES[-4], B0: MINUTES[0]}
    _feed_until(w, 0)
    w.connect(B0 + 125)
    w.pushes()
    w.now = B0 + 164
    w.repair("THIN")
    assert list(bls._again_at) == [("THIN", M1)], "NON-VACUITY: a second earlier it is noted"
    bls._again_at.clear()
    bls._covered5.discard("THIN")
    w.now = B0 + 165
    w.repair("THIN")
    assert bls._again_at == {}


def test_R3_a_minute_of_a_candle_the_stream_has_whole(w):
    """The tier alone is replaced long after the socket came up: what the old process had not repaired is repaired now."""
    _feed_until(w, 0)
    w.connect(B0 + 65)
    w.pushes()
    w.repair("AAA")                                               # (BBB still waits)
    for k in range(1, 6):
        w.minute(k)
        w.pushes()
    w.now = FFB + 61
    w.pushes()
    w.push()
    w.save()
    w.restart()
    w.now = FFB + 63
    w.push()
    assert bls._covered5 == {"AAA"}, "NON-VACUITY: taken over, its boundary candle was over"
    assert bls._last_before() == FFB, "NON-VACUITY: a minute the new process was not sent, just over"
    w.repair("BBB")
    assert bls._again_at == {} and _stored("BBB") == _whole(w, "BBB")


def test_R4_a_new_tier_process_counts_from_its_first_push(w, monkeypatch):
    monkeypatch.setattr(half, "LAG_S", 40)
    _feed_until(w, 0)
    w.connect(B0 + 65)
    w.pushes()
    _repair_all(w)
    for k in range(1, 5):                                         # the last one at 12:25:01: the old process is sent it ...
        w.minute(k)
        w.pushes()
    w.save()
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES} and bls._again_at == {}
    w.restart()                                                   # ... and ends. The new one's first push is at 12:25:10
    w.now = FFB + 10
    w.pushes()
    bls._backfill_pass()
    assert bls._state["resyncs_requested"] == 0 and _stored("AAA") == _whole(w, "AAA", range(4)), (
        "NON-VACUITY: too late for the forwarder's minutes, and the vendor's answer took the whole candle's place")
    assert _ask_again(w, FFB + 45) == {"read": 2, "found": 2, "failed": 0}
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES}


def _a_socket_in_the_last_seconds(w):
    """It is up at 12:21:58 and has subscribed only when 12:21 was over: it is not sent it. Its first push and every repair
    come before the minute's end, so no answer of the vendor can have it either."""
    _feed_until(w, 0)
    w.connect(B0 + 118)
    w.pushes()
    w.now = B0 + 119
    _repair_all(w)
    for k in range(2, 5):
        w.minute(k)
        w.pushes()


def test_R4_a_socket_that_comes_up_in_a_minutes_last_seconds(w):
    _a_socket_in_the_last_seconds(w)
    assert _stored("AAA") == _whole(w, "AAA", (0, 2, 3, 4)), "NON-VACUITY"
    assert _ask_again(w, FFB + 1) == {"read": 2, "found": 2, "failed": 0}
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES} and _stored("AAA", M1, "1") == MINUTES[1]


def test_R5_the_old_sockets_minutes_stay(w):
    _feed_until(w, 1)                                             # 12:21 came at 12:22:01, and the socket is lost after it
    w.connect(B0 + 126, new_process=False)
    w.pushes()
    _repair_all(w)
    assert M1 + 60 + half.LAG_S > w.now, "NON-VACUITY: the vendor does not have 12:21 yet"
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s, (0, 1)) for s in NAMES}
    assert _stored("AAA", M1, "1") == MINUTES[1] and bls._again_at == {}


def test_R6_a_repair_never_makes_a_candle_poorer(w, monkeypatch):
    w.bars["ONCE"] = {B0 - 60: MINUTES[-1]}                       # its only trade of the day is in 12:19
    _feed_until(w, -1)
    assert _stored("ONCE", B0 - 300) == MINUTES[-1]
    sq._conn().execute("DELETE FROM ohlcv WHERE ticker='ONCE'")   # (as for a ticker the tier did not keep before)
    sq._conn().commit()
    seen = []
    real = bls._write_rows
    monkeypatch.setattr(bls, "_write_rows", lambda tf, rows: (real(tf, rows), seen.append((tf, rows)))[0])
    budgeted = []
    monkeypatch.setattr(bls, "_put_budgeted", lambda _s, sym, tf, rows, t0: budgeted.append((sym, tf, [b["t"] for b in rows])))
    w.connect(B0 + 6, new_process=False)                          # 12:19 came at 12:20:01; the vendor has it from 12:20:20 on
    w.pushes()
    for s in w.bars:
        w.repair(s)
    whole = _whole(w, "AAA", range(-5, 0))
    assert {s: _stored(s, B0 - 300) for s in w.bars} == {"AAA": whole, "BBB": whole, "ONCE": MINUTES[-1]}
    assert budgeted == [], "the vendor's poorer candle was never written"
    assert {r[0]: r[2:] for tf, rows in seen for r in rows if tf == "5"} == {"AAA": whole, "BBB": whole, "ONCE": MINUTES[-1]}


def test_R6_the_other_candles_of_the_answer_are_written(w):
    _feed_until(w, -1)
    older = {B0 - 300 * k - 60: (90.0 + k, 91.0 + k, 89.0 + k, 90.5 + k, 40 + k) for k in (1, 2, 3)}
    for s in NAMES:
        w.bars[s].update(older)                                   # the vendor has them, this store does not
        bls._gap_from[s] = B0 - 1200
    bls._covered5.clear()
    w.connect(B0 + 6, new_process=False)
    w.pushes()
    w.repair("AAA")
    assert [_stored("AAA", m // 300 * 300) for m in sorted(older)] == [older[m] for m in sorted(older)]
    assert _stored("AAA", B0 - 300) == _whole(w, "AAA", range(-5, 0))


def test_R7_the_vendor_fails_in_the_middle(w, monkeypatch):
    _feed_until(w, -1)
    w.connect(B0 + 6, new_process=False)
    w.pushes()
    n = []

    def fetch(*a):
        n.append(a)
        if len(n) == 3:                                           # its 5m, its 1m, and then the candle's minutes
            raise RuntimeError("503")
        return w.fetch(*a)
    monkeypatch.setattr(bls, "_fetch", fetch)
    with pytest.raises(RuntimeError):
        w.repair("AAA")
    assert "AAA" not in bls._covered5 and _stored("AAA", B0 - 300) == _whole(w, "AAA", range(-5, 0))
    bls._backfill_pass()
    assert bls._covered5 == set(NAMES) and _stored("AAA", B0 - 300) == _whole(w, "AAA", range(-5, 0))


def test_R8_the_vendor_fails_at_the_second_asking(w, monkeypatch):
    _minute_1_is_lost(w)
    down = [True]

    def fetch(*a):
        if down[0]:
            raise RuntimeError("503")
        return w.fetch(*a)
    monkeypatch.setattr(bls, "_fetch", fetch)
    assert _ask_again(w, B0 + 165) == {"read": 2, "found": 0, "failed": 2}
    assert _ask_again(w, B0 + 194)["read"] == 0, "not before half a minute"
    down[0] = False
    assert _ask_again(w, B0 + 195) == {"read": 2, "found": 2, "failed": 0}
    assert _stored("AAA") == _whole(w, "AAA", (0, 1)) and _stored("AAA", M1, "1") == MINUTES[1]


def test_R8_given_up_when_the_minutes_held_here_end(w, monkeypatch):
    _minute_1_is_lost(w)

    def fetch(*a):
        raise RuntimeError("503")
    monkeypatch.setattr(bls, "_fetch", fetch)
    at, asked = B0 + 165, 0
    while bls._again_at:
        asked += _ask_again(w, at)["failed"]
        at += 30
        assert at < M1 + 1200, "it never ends"
    assert at - 30 == M1 + 885 < M1 + bls.RECENT1_S and asked == 2 * 27


def test_R9_another_socket_meanwhile(w, monkeypatch):
    monkeypatch.setattr(half, "LAG_S", 40)
    for s in NAMES:
        w.bars[s][M1] = (100.2, 103.0, 99.9, 100.1, 10)           # (the candle's high: ten shares alone are within the tolerance)
    _minute_1_is_lost(w)
    for k in range(2, 5):
        w.minute(k)
        w.pushes()
    bls._again_at.update({k: FFB + 8 for k in bls._again_at})     # (its turn comes late)
    w.connect(FFB + 6, new_process=False)
    w.pushes()
    assert _stored("AAA") == _whole(w, "AAA", (0, 2, 3, 4)), "NON-VACUITY: still without it, and no longer the boundary candle"
    assert _ask_again(w, FFB + 8)["found"] == 2
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES}
    w.now = FFB + 9
    bls._backfill_pass()                                          # the vendor's answer still lacks 12:24
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES}


def test_R9_found_before_the_new_sockets_repair_of_the_same_candle(w):
    _minute_1_is_lost(w)
    w.connect(B0 + 170, new_process=False)                        # inside the same candle
    w.pushes()
    assert not bls._covered5 and not bls._b0_provider, "NON-VACUITY: its repair is still to come"
    assert _ask_again(w, B0 + 171)["found"] == 2
    assert _stored("AAA") == _whole(w, "AAA", (0,)), "a candle is never written from a part of its minutes"
    bls._backfill_pass()
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s, (0, 1)) for s in NAMES}


def test_R10_a_1m_repair_that_is_running(w, monkeypatch):
    _feed_until(w, 0)
    w.connect(B0 + 125)
    w.pushes()
    w.now += 1
    real, done = bls._write_rows, []

    def write(tf, rows):
        if tf == "1" and not done:                                # between its look at the minutes held and "covered"
            done.append(_ask_again(w, B0 + 165))
        return real(tf, rows)
    monkeypatch.setattr(bls, "_write_rows", write)
    assert bls._repair1_one("AAA", bls._state["epoch_ms"])
    assert done == [{"read": 1, "found": 1, "failed": 0}], "NON-VACUITY"
    assert _stored("AAA", M1, "1") == MINUTES[1]


def test_R11_a_repair_somebody_waits_for_goes_first(w, monkeypatch):
    for k in range(8):
        w.bars[f"N{k}"] = dict(w.bars["AAA"])
    _minute_1_is_lost(w)
    assert len(bls._again_at) == 10
    w.now = B0 + 165
    bls._backfill_wakeup.set()
    assert bls._read_again()["read"] == 0 and len(bls._again_at) == 10
    w.calls.clear()

    def fetch(sym, *a):
        bls._backfill_wakeup.set()                                # somebody opens a chart while the first ones are asked for
        return w.fetch(sym, *a)
    monkeypatch.setattr(bls, "READ_AGAIN_WORKERS", 1)
    monkeypatch.setattr(bls, "_fetch", fetch)
    assert _ask_again(w, B0 + 165) == {"read": 1, "found": 1, "failed": 0}
    assert len(bls._again_at) == 9 and bls._again_in() == 1.0
    monkeypatch.setattr(bls, "_fetch", w.fetch)
    assert _ask_again(w, B0 + 166) == {"read": 9, "found": 9, "failed": 0}
    assert {_stored(s) for s in w.bars} == {_whole(w, "AAA", (0, 1))}


def test_R11_in_the_order_of_the_repairs(w, monkeypatch):
    """The members' own list is repaired first, and so it is asked for first."""
    _feed_until(w, 0)
    w.connect(B0 + 125)
    w.pushes()
    for s in ("BBB", "AAA"):
        w.repair(s)
    monkeypatch.setattr(bls, "READ_AGAIN_WORKERS", 1)
    _ask_again(w, B0 + 165)
    assert w.calls == [("BBB", 1), ("AAA", 1)]


def test_R12_the_loop(w, monkeypatch):
    _minute_1_is_lost(w)
    w.now = B0 + 130
    assert bls._again_in() == 35.0
    done, waits = [], []

    class Wake:
        def wait(self, timeout):
            waits.append(timeout)
            if len(waits) == 3:
                raise SystemExit
            w.now += timeout

        def clear(self):
            done.append("clear")

        def is_set(self):
            return False
    monkeypatch.setattr(bls, "_backfill_wakeup", Wake())
    monkeypatch.setattr(bls, "_backfill_pass", lambda: done.append("pass"))
    real = bls._read_again
    monkeypatch.setattr(bls, "_read_again", lambda: done.append(real()["found"]))
    with pytest.raises(SystemExit):
        bls._backfill_loop()
    assert waits == [35.0, 60.0, 60.0] and done == ["clear", "pass", 2, "clear", "pass", 0]


def test_R13_switched_off(w, monkeypatch):
    monkeypatch.setattr(bls, "READ_AGAIN_S", 0.0)
    _minute_1_is_lost(w)
    assert bls._again_at == {} and bls._again_in() == 60.0


def test_R13_switched_off_for_a_minute_that_is_not_over_too(w, monkeypatch):
    monkeypatch.setattr(bls, "READ_AGAIN_S", 0.0)
    _a_socket_in_the_last_seconds(w)
    assert bls._again_at == {} and _ask_again(w, FFB + 1)["read"] == 0


def test_R13_outside_the_sessions_hours(w, monkeypatch):
    _feed_until(w, 0)
    for inside, noted in ((False, {}), (True, {("AAA", M1): B0 + 165})):
        monkeypatch.setattr(bls, "_in_eth", lambda m: inside)
        bls._note_unread("AAA", M1, B0 + 126, False)
        assert bls._again_at == noted


# ── R14: random hours ────────────────────────────────────────────────────────
BUSY = {"BUSY": 1.0, "LIQ": 1.0, "MID": 0.75, "THIN": 0.3, "RARE": 0.1}       # how often a minute has a trade
WITH_1M = ("LIQ", "MID", "RARE")
LENGTH = 40                                                                   # minutes


def _made_up_minutes(rng):
    bars = {}
    for s, p in BUSY.items():
        px, mins = 100.0, {}
        for k in range(-20, LENGTH):
            if k < -18 or rng.random() < p:
                o = px
                h, l = o + rng.randint(0, 90) / 100, o - rng.randint(0, 90) / 100
                px = round(l + (h - l) * rng.random(), 2)
                mins[B0 + 60 * k] = (round(o, 2), round(h, 2), round(l, 2), px, rng.randint(1, 50) * (1000 if p == 1 else 100))
        bars[s] = mins
    return bars


def _what_goes_wrong(rng):
    """One to three faults: the feed's server replaced, this tier replaced, both within a minute, the socket lost."""
    out = []
    for _ in range(rng.randint(1, 3)):
        kind = rng.choice(["feed", "tier", "both", "both", "socket"])
        t = B0 + rng.uniform(60, 60 * (LENGTH - 12))
        if kind in ("feed", "both"):
            out.append((t, "feed", rng.uniform(1, 45)))
        if kind in ("tier", "both"):
            out.append((t + (rng.uniform(-60, 60) if kind == "both" else 0), "tier", rng.uniform(1, 40)))
        if kind == "socket":
            out.append((t, "socket", rng.uniform(0.5, 20)))
    return out


def _an_hour(w, rng):
    """The hour, event by event."""
    w.bars = _made_up_minutes(rng)
    end, plan = B0 + 60 * LENGTH + 700, []
    for s, mins in w.bars.items():
        plan += [(m + 60 + rng.uniform(0.3, 2.5), 1, "minute", (s, m)) for m in mins]
    plan += [(B0 - 1190 + 3.0 * k, 2, "push", None) for k in range(int((end - B0 + 1190) / 3))]
    first = B0 - 1180 + rng.uniform(0, 15)
    plan += [(first + 15.0 * k, 3, "save", None) for k in range(int((end - first) / 15))]
    for t, what, away in _what_goes_wrong(rng):
        plan += [(t, 0, what + " gone", None), (t + away, 0, what + " back", None)]
    feed = socket = tier = True
    todo, due, due1 = [], None, None
    w.connect(B0 - 1195)
    for t, _order, what, arg in sorted(plan, key=lambda e: e[:2]):
        w.now = t
        if what == "minute" and socket:
            ing.on_am(arg[0], {"t": arg[1] * 1000, **dict(zip("ohlcv", w.bars[arg[0]][arg[1]]))})
        elif what == "push" and feed:
            p = ing.next_payload()
            if p is not None and not tier:
                ing.push_failed(p)
            elif p is not None:
                epoch = bls._state["epoch_ms"]
                ing.push_answered(p, bls.ingest(p))
                if bls._state["epoch_ms"] != epoch or not todo and set(w.bars) - bls._covered5:
                    todo = [s for s in w.bars if s not in bls._covered5]
                    rng.shuffle(todo)
                    due = t + rng.uniform(0.5, 6)
            while tier and todo and due is not None and t >= due:              # the repairs, one now and one then
                s = todo.pop()
                if s not in bls._covered5 and bls._state["epoch_ms"] is not None:
                    w.repair(s)
                due = t + rng.choice([0, 0, 3, 9, 30])
            left = [s for s in WITH_1M if s not in bls._covered1]
            if tier and left and bls._state["epoch_ms"] is not None and bls._state["watermark_ms"]:
                if due1 is not None and t >= due1:
                    bls._repair1_one(rng.choice(left), bls._state["epoch_ms"])
                    due1 = None
                elif due1 is None:
                    due1 = t + rng.uniform(0.2, 9)
            if tier:
                bls._backfill_wakeup.clear()
                bls._read_again()
        elif what == "save" and tier:
            bls.save_checkpoint(force=True)                                    # (nothing to save right after a restart)
        elif what in ("feed gone", "socket gone"):
            socket, feed = False, feed and what != "feed gone"
        elif what in ("feed back", "socket back"):
            socket = feed = True
            w.connect(t, new_process=what == "feed back")
        elif what == "tier gone":
            tier = False
        elif what == "tier back":
            tier, todo, due, due1 = True, [], None, None
            w.restart()


@pytest.mark.parametrize("seed", [5, 9, 12, 27, 30, 36, 38, 44, 47, 52, 60, 65, 68, 75, 77, 80])    # each was wrong before
def test_R14_random_hours(w, monkeypatch, seed):
    rng = random.Random(seed)
    monkeypatch.setattr(half, "LAG_S", rng.choice([2, 8, 20, 40]))
    _an_hour(w, rng)
    wrong = []
    for s, mins in w.bars.items():
        for b in range(B0, B0 + 60 * LENGTH, 300):
            own = [mins[m] for m in range(b, b + 300, 60) if m in mins]
            if _stored(s, b) != (_sum(own) if own else None):
                wrong.append((s, "5", (b - B0) // 60, _stored(s, b), own))
        if s in WITH_1M:
            wrong += [(s, "1", (m - B0) // 60, _stored(s, m, "1"), mins.get(m)) for m in range(B0, B0 + 60 * LENGTH, 60)
                      if _stored(s, m, "1") != mins.get(m)]
    assert wrong == []
