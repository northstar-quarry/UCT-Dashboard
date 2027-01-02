"""A repair after a lost socket or a restart leaves no candle short of a minute (2027-01-01).

A repair asks the vendor from the first seconds of a new socket on. The last minute that ended before it is one this process was
never sent, and the vendor's REST may not have it yet, or only in part: nothing told that from a minute without a trade, and the
candle (5m and 1m) lacked it until the night's settle. 760 made-up hours with up to six random restarts and lost sockets each and a
vendor that is 2 to 110 s late showed it: 1,621 candles and 421 single minutes were short at their end, now none is. R14 keeps some
of those hours.

The same world as in tests/test_bars_live_half_candle.py: the real forwarder's pushes, applied by the real tier into a real bars.db
(a temp dir), a clock the test moves and a made-up vendor whose REST has a minute LAG_S after its end. Made-up names and prices.

  R1  the minute that ended while no socket was there is asked for again 45 s after its end: 5m and 1m have it
  R2  the same when it was the last one of the candle before: that candle is mended, its 15m / 30m / 60m too
  R3  that is the vendor's last word, so it is asked for also where the repair's answer had the minute, and not where the stream
      has sent it since or where it belongs to a candle the stream has whole; a minute without a trade costs that one call. A
      vendor that has not published the minute for the market yet is waited for, five minutes at most
  R4  a new tier process does not know what the old one was sent: the minute before its FIRST PUSH counts, not before the socket;
      and what the old one still had to ask for stands in the saved state
  R5  a minute the old socket sent stays: the candle both sockets share has it at once
  R6  a repair never makes a candle poorer, not for a moment: one the vendor may not have whole yet is made of its minutes, the
      vendor's and the stream's, and written only where that adds something to the stored one. A minute that closes where the one
      before it did does not show in a candle without it; a thin name whose only trade the vendor does not have yet gets its candle
  R7  the vendor fails in the middle of a repair: the ticker is not covered, the next pass does it all again
  R8  the vendor fails at the second asking: again 30 s later, and given up when the minutes held here end
  R9  another socket meanwhile: the candle is mended all the same, and that socket's repair keeps it
  R10 a 1m repair that is running at that moment has the minute too
  R11 a repair somebody waits for goes first, also in the middle of it; a turn lasts 45 s at most, the members' own list first
  R12 the loop: wakes when the first one is due, a turn a minute otherwise, asks after its pass
  R13 switched off (BARS_LIVE_READ_AGAIN_S=0), and for a minute of no session (a night, a weekend, a holiday): nothing is noted
  R14 random hours, lively and quiet ones: whatever is restarted or lost, and when: every 5m candle and every 1m bar is what its
      minutes make
  R15 a minute the answer has in part: the rest of it comes with the second asking, to the share; the part never takes the place of
      the whole minute, in the store or among the old socket's
  R16 a minute stays noted until its candle is written with it: the store is locked, the vendor has it no more, a state is saved
      meanwhile. A vendor that is minutes late, or one of its machines: no answer with a part of a candle takes the stored one's place
  R17 a price the vendor has taken back since the old socket sent it does not come back; what this socket sends counts before the
      vendor's answer
  R18 no early answer shortens a candle, and that is seen by its close where not by its volume. Two minutes of one candle still to
      come, also at the same time; one sent, one to come; one from before the gap. The running candle is the stream's
  R19 the repair pass keeps its own pace, however often a minute is asked for
  R20 a minute the new socket sends late, after its ticker's repair
  R21 switched off, all of it is as it was; what is held here reaches back as far as it is asked for
  R22 the vendor's last word counts also where it has less than was sent
  R23 a chart's answer has replaced a candle from before the gap: the repair puts it together again
  R24 two minutes of one candle, two workers, at once: where each leaves the candle to the other, the one that ends last asks again
  R25 the vendor's own 5m candle has more than its minutes, which came from a machine that is behind: all of it is asked for again, also
      where the stream sent its last minute. The shares lost where each bar is cut to whole ones do not count
  R26 a ticker's first 1m chart after a new socket: what the old one had sent is not written over the vendor's word; its repair looks
      a minute further back than that chart's answer, also where it comes minutes later
  R27 a ticker whose 1m minute was still to come when the process ended is repaired at once, not at the loop's next turn
  R28 a vendor that is silent while both servers are replaced, and its REST is back before its socket: a minute asked for again has made
      a candle by itself. The next socket's repair does not take that one for the end of what is there
  R29 the same silence, and the tier alone is replaced, on the same socket, while a minute is still noted: that ticker's repair does not
      begin at the noted minute, for no live minute stands behind what lies before it
"""
from __future__ import annotations

import random
import sqlite3
import threading
import time
from datetime import datetime

import pytest

import tests.test_bars_live_half_candle as half
from api.services import bars_fetch as bf
from api.services import bars_live_ingest as ing
from api.services import bars_live_store as bls
from api.services import bars_sqlite as sq
from api.services import reseal_backfill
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
    # (the end of the newest minute this vendor has published)
    monkeypatch.setattr(bf, "market_published_through", lambda now: (now - half.LAG_S) // 60 * 60)
    monkeypatch.setitem(bf._market_pub, "through", None)          # (another test's)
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
    bls._again_mins.clear()
    bls._again.update(noted=0)


def _repair_all(w):
    for s in w.bars:
        w.repair(s)
    assert bls._repair1_one("AAA", bls._state["epoch_ms"])


LONGER = (("15", B0 - 300), ("30", B0 - 1200), ("60", B0 - 3000))  # the 15m / 30m / 60m candles that hold 12:15 and 12:20


def _longer_candles_were_read(poor):
    """Somebody read them while they were poor, and the next one of each is stored too: a read leaves the older one alone."""
    for tf, start in LONGER:
        for s in NAMES:
            sq.put_bars(s, tf, [{"t": start, **dict(zip("ohlcv", poor))},
                                {"t": start + 60 * int(tf), **dict(zip("ohlcv", MINUTES[5]))}])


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


#: a last minute that closes where the one before it did, inside that one's range: the candle without it lacks volume alone
QUIET = (99.4, 99.5, 99.3, 99.4, 20)


@pytest.mark.parametrize("last", [MINUTES[-1], QUIET])
def test_R2_the_last_minute_of_the_candle_before(w, last):
    before = B0 - 300
    for s in NAMES:
        w.bars[s][B0 - 60] = last
    _feed_until(w, -2)
    w.connect(B0 + 5)                                             # 12:19 ended at 12:20:00, five seconds ago
    w.pushes()
    w.now += 1
    _repair_all(w)
    poor = _whole(w, "AAA", range(-5, -1))
    assert _stored("AAA", before) == _stored("BBB", before) == poor, "NON-VACUITY"
    assert (bls._poorer((before, *poor), before, {B0 - 60: last}) == "") == (last == QUIET), "NON-VACUITY: it does not show"
    _longer_candles_were_read(poor)
    assert _ask_again(w, B0 + 45) == {"read": 2, "found": 2, "failed": 0}
    whole = _whole(w, "AAA", range(-5, 0))
    for s in NAMES:
        assert _stored(s, before) == whole                         # (the longer ones by the settle's rule: 20 shares are no difference)
        assert [_stored(s, start, tf) for tf, start in LONGER] == [whole if last != QUIET else poor] * 3
    assert _stored("AAA", B0 - 60, "1") == last


def _revs():
    return {(s, tf): (sq.series_meta(s, tf) or {}).get("rev") for s in NAMES for tf in ("1", "5", "15", "30", "60")}


@pytest.mark.parametrize("candle", ["the boundary one", "the one before"])
def test_R3_what_the_answer_has_is_asked_for_once_more(w, monkeypatch, candle):
    """The vendor is quick, its answer has the minute: the candle is whole at once. It may have had it in part, so it is asked for
    again all the same; it is the same, and nothing is written: no chart reads again for nothing."""
    monkeypatch.setattr(half, "LAG_S", 2)
    if candle == "the boundary one":
        _minute_1_is_lost(w)
        ts, minutes, m = B0, (0, 1), M1
    else:
        _feed_until(w, -2)
        w.connect(B0 + 5)
        w.pushes()
        _repair_all(w)
        ts, minutes, m = B0 - 300, range(-5, 0), B0 - 60
    assert {s: _stored(s, ts) for s in NAMES} == {s: _whole(w, s, minutes) for s in NAMES}
    assert set(bls._again_at) == {(s, m) for s in NAMES} and _stored("AAA", m, "1") == w.bars["AAA"][m]
    revs = _revs()
    assert _ask_again(w, m + 60 + 45) == {"read": 2, "found": 0, "failed": 0} and w.calls == [("AAA", 1), ("BBB", 1)]
    assert _revs() == revs and bls._again_at == {} == bls._again_mins
    assert _ask_again(w, m + 60 + 300)["read"] == 0


@pytest.mark.parametrize("last", [MINUTES[-1], QUIET])
def test_R3_published_between_the_two_answers_of_one_repair(w, monkeypatch, last):
    """The 5m answer lacks the minute, the 1m answer a moment later has it: the candle is made of the minutes, whole at once."""
    w.bars["BBB"][B0 - 60] = last
    _feed_until(w, -2)
    w.connect(B0 + 5)
    w.pushes()
    answers = {}

    def slow(sym, mult, frm, to):
        monkeypatch.setattr(half, "LAG_S", 20 if mult == 5 else 2)
        answers[mult] = w.fetch(sym, mult, frm, to)
        return answers[mult]
    monkeypatch.setattr(bls, "_fetch", slow)
    w.repair("BBB")
    assert [b["v"] for b in answers[5]] == [28], "NON-VACUITY: the 5m answer lacked it"
    assert _stored("BBB", B0 - 300) == _whole(w, "BBB", range(-5, 0)) and list(bls._again_at) == [("BBB", B0 - 60)]


def test_R3_the_old_socket_was_there_for_it(w, monkeypatch):
    """A vendor almost three minutes late: the minutes before the gap too are not published yet, and a ticker had no trade there."""
    monkeypatch.setattr(half, "LAG_S", 170)
    w.bars["CCC"] = {B0 - 240: MINUTES[-4], B0 + 120: MINUTES[2]}
    _feed_until(w, 0)                                             # 12:20 came: whoever traded in 12:19 is known
    w.connect(B0 + 125, new_process=False)
    w.pushes()
    assert bls._unread(w.now) == [M1, B0, B0 - 60], "NON-VACUITY"
    for s in w.bars:
        w.repair(s)
    assert set(bls._again_at) == {("AAA", M1), ("BBB", M1), ("CCC", M1), ("CCC", B0)}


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
    own, _answered = _writes(monkeypatch)
    bls._backfill_pass()
    assert bls._state["resyncs_requested"] == 0 and max(bls._b0_provider["AAA"]) == FFB - 120 and not bls._b0_stream, (
        "NON-VACUITY: too late for the forwarder's minutes, and the vendor's answer lacks the last one")
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES} and own == [], "it stays whole, all the time"
    assert set(bls._again_at) == {(s, FFB - 60) for s in NAMES}
    assert _ask_again(w, FFB + 45) == {"read": 2, "found": 0, "failed": 0}
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES} and own == []


@pytest.mark.parametrize("case", ["inside the boundary candle", "after it", "another socket first"])
def test_R4_a_restart_before_the_second_asking(w, monkeypatch, case):
    """The saved state says what still waits for a minute, and the new process repairs that from there on: whether it takes
    the rest over (the same socket, its boundary candle over) or begins anew."""
    same_socket = case == "after it"
    w.bars["CCC"] = {B0 - 240: MINUTES[-4], B0 - 60: MINUTES[-1], B0: MINUTES[0]}
    _feed_until(w, -2)
    w.connect(B0 + 5)                                             # 12:19, the last minute of the candle before, is lost
    w.pushes()
    w.now += 1
    _repair_all(w)
    bls._again_at.pop(("CCC", B0 - 60))                           # (CCC waits for nothing)
    assert set(bls._again_at) == {(s, B0 - 60) for s in NAMES} and bls._covered1 == {"AAA"}
    for k in range(6 if same_socket else 1):                      # the watermark moves on into a later candle
        w.minute(k)
        w.pushes()
    if case == "another socket first":                            # (it uncovers everybody: whole up to 12:20, as far as it knows)
        w.connect(B0 + 65, new_process=False)
        w.pushes()
        assert bls._covered5 == set() and bls._gap_from == {s: B0 for s in w.bars}, "NON-VACUITY"
    w.save()
    body = bls._checkpoint_body_locked()
    gaps = {g: set(s) for g, s in body["gaps"].items()}
    if case == "another socket first":
        assert gaps == {str(B0 - 300): set(NAMES), str(B0): {"CCC"}} and body["gaps1"] == {str(B0 - 300): ["AAA"]}
    else:
        assert body["covered"] == ["AAA", "BBB", "CCC"] and gaps == {str(B0 - 300): set(NAMES)}
        assert body["covered1"] == ["AAA"] and body["gaps1"] == {str(B0 - 300): ["AAA"]}
    assert _stored("AAA", B0 - 300) == _whole(w, "AAA", range(-5, -1)), "NON-VACUITY"
    w.restart()
    w.now += 10
    w.pushes()
    assert bls._covered5 == ({"CCC"} if same_socket else set()) and bls._covered1 == set()
    assert list(bls._recover1) == (["AAA"] if case != "another socket first" else [])    # (uncovered already: its next read)
    bls._backfill_pass()
    assert bls._covered5 == set(w.bars)
    assert {s: _stored(s, B0 - 300) for s in NAMES} == {s: _whole(w, s, range(-5, 0)) for s in NAMES}
    assert bls._repair1_one("AAA", bls._state["epoch_ms"]) and _stored("AAA", B0 - 60, "1") == MINUTES[-1]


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
    for s in NAMES:
        w.bars[s][M1] = (100.2, 103.0, 99.9, 100.1, 10)           # (the candle's high)
    _a_socket_in_the_last_seconds(w)
    assert _stored("AAA") == _whole(w, "AAA", (0, 2, 3, 4)), "NON-VACUITY"
    _longer_candles_were_read(_whole(w, "AAA", (-5, -4, -3, -2, -1, 0, 2, 3, 4)))
    assert _ask_again(w, FFB + 1) == {"read": 2, "found": 2, "failed": 0}
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES} and _stored("AAA", M1, "1") == w.bars["AAA"][M1]
    assert [_stored(s, start, tf) for tf, start in LONGER for s in NAMES] == [_whole(w, "AAA", range(-5, 5))] * 6


def test_R5_the_old_sockets_minutes_stay(w):
    _feed_until(w, 1)                                             # 12:21 came at 12:22:01, and the socket is lost after it
    w.connect(B0 + 126, new_process=False)
    w.pushes()
    w.calls.clear()
    _repair_all(w)
    assert sorted(w.calls) == [("AAA", 1), ("AAA", 1), ("BBB", 1)], "its 5m and, for AAA, its 1m: no call more than before"
    assert M1 + 60 + half.LAG_S > w.now, "NON-VACUITY: the vendor does not have 12:21 yet"
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s, (0, 1)) for s in NAMES}
    assert _stored("AAA", M1, "1") == MINUTES[1] and bls._again_at == {}


def _a_vendor_too_late_to_tell(monkeypatch):
    """More than 45 s late, and how far it is is not known (`market_published_through`): its answers count as whole."""
    monkeypatch.setattr(half, "LAG_S", 72)
    monkeypatch.setattr(bf, "market_published_through", lambda now: None)


def _writes(monkeypatch):
    """Everything a repair writes: [(ticker, candle)] put together here, [(ticker, [times])] taken from the vendor's 5m answer."""
    own, answered, real = [], [], (bls._write_rows, bls._put_budgeted)
    monkeypatch.setattr(bls, "_write_rows", lambda tf, rows: (
        own.extend((r[0], r[1:]) for r in rows if tf == "5"), real[0](tf, rows))[1])
    monkeypatch.setattr(bls, "_put_budgeted", lambda _s, sym, tf, rows, t0: (
        answered.append((sym, [b["t"] for b in rows])) if tf == "5" else None, real[1](_s, sym, tf, rows, t0))[1])
    return own, answered


@pytest.mark.parametrize("too_late", [False, True])
def test_R6_a_repair_never_makes_a_candle_poorer(w, monkeypatch, too_late):
    w.bars["ONCE"] = {B0 - 60: MINUTES[-1]}                       # its only trade of the day is in 12:19
    _feed_until(w, -1)
    assert _stored("ONCE", B0 - 300) == MINUTES[-1]
    sq._conn().execute("DELETE FROM ohlcv WHERE ticker='ONCE'")   # (as for a ticker the tier did not keep before)
    sq._conn().commit()
    monkeypatch.setattr(reseal_backfill, "_log_changes", None)    # a repair keeps no undo log: a full one would stop it
    if too_late:
        _a_vendor_too_late_to_tell(monkeypatch)
    w.connect(B0 + (47 if too_late else 6), new_process=False)    # 12:19 came at 12:20:01; the vendor has it from 12:20:20 (:72) on
    w.pushes()
    assert bls._unread(w.now) == ([] if too_late else [B0 - 60])
    own, answered = _writes(monkeypatch)
    w.calls.clear()
    for s in w.bars:
        w.repair(s)
    assert w.calls == [(s, mult) for s in w.bars for mult in ((5, 1, 1) if too_late else (5, 1))], "the minutes are asked for once"
    whole = _whole(w, "AAA", range(-5, 0))
    assert {s: _stored(s, B0 - 300) for s in w.bars} == {"AAA": whole, "BBB": whole, "ONCE": MINUTES[-1]}
    assert answered == [] and own == [("ONCE", (B0 - 300, *MINUTES[-1]))], "the whole ones stand, not written again"


def test_R6_a_process_that_knows_some_of_its_minutes(w, monkeypatch):
    """As after a restart of this tier inside the candle: the minutes it was sent do not add up to more than the vendor's answer,
    and the last of them, which the answer lacks, closes where the one before it did. So nothing in the answer shows that."""
    for s in NAMES:
        w.bars[s][B0 - 60] = QUIET
    _feed_until(w, -1)
    for m in range(B0 - 300, B0 - 120, 60):
        del bls._recent1[m]
    poor, whole = _whole(w, "AAA", range(-5, -1)), _whole(w, "AAA", range(-5, 0))
    sq.put_bars("AAA", "5", [{"t": B0 - 300, **dict(zip("ohlcv", poor))}])    # (its push found it not covered yet; BBB's did not)
    assert bls._poorer((B0 - 300, *poor), B0 - 300, bls._own_minutes("AAA")[B0 - 300], exact=True) == "", "NON-VACUITY"
    w.connect(B0 + 6, new_process=False)
    w.pushes()
    own, answered = _writes(monkeypatch)
    for s in NAMES:
        w.repair(s)
    assert {s: _stored(s, B0 - 300) for s in NAMES} == {"AAA": whole, "BBB": whole}
    assert answered == [] and own == [("AAA", (B0 - 300, *whole))] and bls._again_at == {}


@pytest.mark.parametrize("last,late_prints", [(MINUTES[-1], 0), (QUIET, 0), (MINUTES[-1], 3)])
def test_R6_a_process_that_knows_none_of_it(w, monkeypatch, last, late_prints):
    """Both servers are replaced just after the candle's end: whole in the store, and only there. It is left, not for a moment
    without its last minute, also where the vendor's minutes have a few shares more than the stream's had."""
    for s in NAMES:
        w.bars[s][B0 - 60] = last
    _feed_until(w, -1)
    whole = _whole(w, "AAA", range(-5, 0))
    for s in NAMES:
        for m in range(B0 - 300, B0 - 60, 60):
            w.bars[s][m] = (*w.bars[s][m][:4], w.bars[s][m][4] + late_prints)
    assert late_prints == 0 or _whole(w, "AAA", range(-5, -1))[4] > whole[4], "NON-VACUITY"
    w.save()
    w.connect(B0 + 3)
    w.restart()
    w.now = B0 + 6
    w.pushes()
    assert not any(bls._recent1.values()) and bls._covered5 == set(), "NON-VACUITY"
    own, answered = _writes(monkeypatch)
    for s in NAMES:
        w.repair(s)
    assert {s: _stored(s, B0 - 300) for s in NAMES} == {s: whole for s in NAMES} and own == answered == []
    assert set(bls._again_at) == {(s, B0 - 60) for s in NAMES}
    assert _ask_again(w, B0 + 45) == {"read": 2, "found": 2 if late_prints else 0, "failed": 0}
    assert {s: _stored(s, B0 - 300) for s in NAMES} == {s: _whole(w, s, range(-5, 0)) for s in NAMES}
    assert answered == [] and len(own) == (2 if late_prints else 0)


def test_R6_a_ticker_repaired_from_scratch(w, monkeypatch):
    """No saved state and nothing in the store: the candle the vendor may not have whole yet is made of its minutes alone (here it
    has them all), the older ones come from its 5m answer."""
    for s in NAMES:
        w.bars[s].update({B0 - 660: MINUTES[3], B0 - 960: MINUTES[4]})
    monkeypatch.setattr(half, "LAG_S", 2)
    w.connect(B0 + 3)
    w.now = B0 + 6
    w.pushes()
    own, answered = _writes(monkeypatch)
    w.repair("AAA")
    assert answered == [("AAA", [B0 - 1200, B0 - 900])] and own == [("AAA", (B0 - 300, *_whole(w, "AAA", range(-5, 0))))]
    assert list(bls._again_at) == [("AAA", B0 - 60)] and "AAA" in bls._covered5


def test_R6_the_boundary_candle_has_its_own_rule_and_its_own_minutes(w, monkeypatch):
    """The vendor has every minute and its sign is behind: the candle before is made of its own five minutes, not of 12:20's, and
    the boundary candle is written by its own rule (`b0_row`) alone, once."""
    monkeypatch.setattr(half, "LAG_S", 2)
    monkeypatch.setattr(bf, "market_published_through", lambda now: B0 - 60)
    w.connect(B0 + 63)
    w.now = B0 + 66
    w.pushes()
    assert bls._unread(w.now) == [B0, B0 - 60] and not any(bls._recent1.values()), "NON-VACUITY"
    own, _answered = _writes(monkeypatch)
    w.repair("AAA")
    assert own == [("AAA", (B0 - 300, *_whole(w, "AAA", range(-5, 0)))), ("AAA", (B0, *MINUTES[0]))]
    assert set(bls._again_at) == {("AAA", B0), ("AAA", B0 - 60)}


@pytest.mark.parametrize("stored", ["short", "whole"])
def test_R6_the_minutes_of_a_candle_its_answer_is_short_of(w, monkeypatch, stored):
    """The vendor is later than it lets on, this process was sent the candle's last minute alone, and the stored candle lacks it
    as well, or has it."""
    _feed_until(w, -1)
    for m in range(B0 - 300, B0 - 60, 60):
        del bls._recent1[m]
    whole = _whole(w, "AAA", range(-5, 0))
    sq.put_bars("AAA", "5", [{"t": B0 - 300, **dict(zip("ohlcv", whole if stored == "whole" else _whole(w, "AAA", range(-5, -1))))}])
    _a_vendor_too_late_to_tell(monkeypatch)
    w.connect(B0 + 47, new_process=False)
    w.pushes()
    own, answered = _writes(monkeypatch)
    w.repair("AAA")
    assert answered == [] and own == ([] if stored == "whole" else [("AAA", (B0 - 300, *whole))]) and _stored("AAA", B0 - 300) == whole


def test_R6_a_price_the_vendor_has_taken_back_stays_away(w, monkeypatch):
    """12:17 was sent with a high of 103; the vendor has taken it back since, and the stored candle was put right."""
    false = {**w.bars["AAA"], B0 - 180: (99.2, 103.0, 99.1, 99.3, 7)}
    right, w.bars["AAA"] = w.bars["AAA"], false
    _feed_until(w, -1)
    w.bars["AAA"] = right
    sq.put_bars("AAA", "5", [{"t": B0 - 300, **dict(zip("ohlcv", _whole(w, "AAA", range(-5, 0))))}])
    monkeypatch.setattr(half, "LAG_S", 2)
    w.connect(B0 + 6, new_process=False)
    w.pushes()
    assert bls._own_minutes("AAA")[B0 - 300][B0 - 180][1] == 103.0 and bls._unread(w.now) == [B0 - 60], "NON-VACUITY"
    own, answered = _writes(monkeypatch)
    w.repair("AAA")
    assert own == answered == [] and _stored("AAA", B0 - 300)[1] == 99.6


def test_R6_the_other_candles_of_the_answer_are_written(w, monkeypatch):
    _feed_until(w, -1)
    older = {B0 - 300 * k - 60: (90.0 + k, 91.0 + k, 89.0 + k, 90.5 + k, 40 + k) for k in (1, 2, 3)}
    for s in NAMES:
        w.bars[s].update(older)                                   # the vendor has them, this store does not
        bls._gap_from[s] = B0 - 1200
    bls._covered5.clear()
    w.connect(B0 + 6, new_process=False)
    w.pushes()
    real, written = bls._put_budgeted, []
    monkeypatch.setattr(bls, "_put_budgeted", lambda _s, sym, tf, rows, t0: (
        written.append([b["t"] for b in rows]), real(_s, sym, tf, rows, t0))[1])
    w.repair("AAA")
    assert written == [[B0 - 1200, B0 - 900, B0 - 600]], "the one that is short of 12:19 is not among them, not for a moment"
    assert [_stored("AAA", m // 300 * 300) for m in sorted(older)] == [older[m] for m in sorted(older)]
    assert _stored("AAA", B0 - 300) == _whole(w, "AAA", range(-5, 0))


def test_R6_a_candle_the_answer_has_whole_costs_no_call_of_its_own(w, monkeypatch):
    """The gap begins inside a candle whose first two minutes the old socket sent, and is longer than that candle."""
    monkeypatch.setattr(half, "LAG_S", 2)
    _feed_until(w, 1)
    w.connect(B0 + 365, new_process=False)
    w.pushes()
    w.now += 1
    own, answered = _writes(monkeypatch)
    w.calls.clear()
    w.repair("AAA")
    assert w.calls == [("AAA", 5), ("AAA", 1)] and answered == [("AAA", [B0])] and [t for _, (t, *_r) in own] == [FFB]
    assert _stored("AAA") == _whole(w, "AAA")


@pytest.mark.parametrize("call", [2, 3])
def test_R7_the_vendor_fails_in_the_middle(w, monkeypatch, call):
    """Its 5m came, its 1m did not; or both came, and then not the minutes of the candle its 5m answer is short of."""
    _feed_until(w, -1)
    if call == 3:
        _a_vendor_too_late_to_tell(monkeypatch)
    w.connect(B0 + (47 if call == 3 else 6), new_process=False)
    w.pushes()
    n = []

    def fetch(*a):
        n.append(a)
        if len(n) == call:
            raise RuntimeError("503")
        return w.fetch(*a)
    monkeypatch.setattr(bls, "_fetch", fetch)
    with pytest.raises(RuntimeError):
        w.repair("AAA")
    assert "AAA" not in bls._covered5 and _stored("AAA", B0 - 300) == _whole(w, "AAA", range(-5, 0))
    bls._backfill_pass()
    assert bls._covered5 == set(NAMES) and _stored("AAA", B0 - 300) == _whole(w, "AAA", range(-5, 0))


def test_R3_a_vendor_later_than_ever_measured_is_waited_for(w, monkeypatch):
    monkeypatch.setattr(half, "LAG_S", 72)
    _minute_1_is_lost(w)
    asked = []
    real = bf.market_published_through
    monkeypatch.setattr(bf, "market_published_through", lambda now: (asked.append(now), real(now))[1])
    assert _ask_again(w, B0 + 164)["read"] == 0 and asked == [], "nobody is asked before the time has come"
    for at in (165, 175, 185):
        assert _ask_again(w, B0 + at)["read"] == 0 and w.calls == [] and bls._again_in() == 10.0
    assert _ask_again(w, B0 + 195) == {"read": 2, "found": 2, "failed": 0} and asked == [B0 + 165, B0 + 175, B0 + 185, B0 + 195]
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s, (0, 1)) for s in NAMES}


def test_R3_such_a_vendor_lacks_two_minutes_at_once(w, monkeypatch):
    """The socket is away for two minutes: each is asked for when the vendor has published it, 5m, 1m and the longer ones."""
    monkeypatch.setattr(half, "LAG_S", 72)
    _feed_until(w, 0)
    w.connect(B0 + 185)
    w.pushes()
    w.now += 1
    _repair_all(w)
    assert set(bls._again_at) == {(s, m) for s in NAMES for m in (M1, M1 + 60)}, "NON-VACUITY: the answer ends with 12:20"
    assert _ask_again(w, B0 + 186)["read"] == 0 and _ask_again(w, B0 + 196) == {"read": 2, "found": 2, "failed": 0}
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s, (0, 1)) for s in NAMES}
    assert _ask_again(w, B0 + 225)["read"] == 0 and _ask_again(w, B0 + 255) == {"read": 2, "found": 2, "failed": 0}
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s, (0, 1, 2)) for s in NAMES} and bls._again_at == {}
    assert [_stored("AAA", m, "1") for m in (M1, M1 + 60)] == [MINUTES[1], MINUTES[2]]


def test_R3_such_a_vendor_asked_late(w, monkeypatch):
    """A ticker that is repaired later than 45 s after the minute's end: the vendor still does not have it."""
    monkeypatch.setattr(half, "LAG_S", 72)
    _feed_until(w, 0)
    w.connect(B0 + 125)
    w.pushes()
    w.now = B0 + 185
    w.repair("AAA")
    assert bls._repair1_one("AAA", bls._state["epoch_ms"]) and list(bls._again_at) == [("AAA", M1)]
    w.now = B0 + 193
    w.repair("BBB")
    assert list(bls._again_at) == [("AAA", M1)], "published a second ago: it is in the answer"
    assert _ask_again(w, B0 + 194)["found"] == 1
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s, (0, 1)) for s in NAMES} and _stored("AAA", M1, "1") == MINUTES[1]


def test_R3_it_is_not_waited_for_longer_than_five_minutes(w, monkeypatch):
    """SPY, QQQ and IWM had no trade in that minute, or the vendor does not answer for them."""
    _minute_1_is_lost(w)
    monkeypatch.setattr(bf, "market_published_through", lambda now: M1)
    assert _ask_again(w, B0 + 165)["read"] == 0 and _ask_again(w, M1 + 60 + 299)["read"] == 0
    bls._again_at.update({k: 0 for k in bls._again_at})
    assert _ask_again(w, M1 + 60 + 300) == {"read": 2, "found": 2, "failed": 0}


@pytest.mark.parametrize("known", ["never", "raises"])
def test_R3_how_far_the_vendor_is_may_not_be_known(w, monkeypatch, known):
    def through(now):
        if known == "raises":
            raise RuntimeError("503")
    _minute_1_is_lost(w)
    monkeypatch.setattr(bf, "market_published_through", through)
    assert _ask_again(w, B0 + 165) == {"read": 2, "found": 2, "failed": 0}


def test_R8_the_vendor_does_not_answer_the_repair_at_all(w, monkeypatch):
    """Nothing is written and nothing noted: every candle stays as it is, and the ticker stays open, so a chart asks by itself
    as before. The next pass, a minute later, repairs it."""
    _feed_until(w, 4)
    w.connect(FFB + 3, new_process=False)
    w.pushes()

    def fetch(*a):
        raise RuntimeError("503")
    with monkeypatch.context() as m:
        m.setattr(bls, "_fetch", fetch)
        bls._backfill_pass()
        with pytest.raises(RuntimeError):
            bls._repair1_one("AAA", bls._state["epoch_ms"])
    assert bls._state["backfill_failed"] == len(w.bars) and not bls._covered5 and not bls._covered1 and bls._again_at == {}
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES} and _stored("AAA", M1, "1") == MINUTES[1]
    w.now = FFB + 66
    bls._backfill_pass()
    assert bls._covered5 == set(w.bars) and {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES}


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
    w.bars["ONCE"] = {B0: MINUTES[0]}                             # (no trade in 12:21)
    _minute_1_is_lost(w)
    w.connect(B0 + 170, new_process=False)                        # inside the same candle
    w.pushes()
    assert not bls._covered5 and not bls._b0_provider, "NON-VACUITY: its repair is still to come"
    assert _ask_again(w, B0 + 171) == {"read": 3, "found": 2, "failed": 0}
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


def test_R11_a_slow_vendor_does_not_hold_up_the_loop(w, monkeypatch):
    for k in range(8):
        w.bars[f"N{k}"] = dict(w.bars["AAA"])
    _minute_1_is_lost(w)
    clock = [1000.0]

    def fetch(*a):
        clock[0] += 20.0                                          # twenty seconds an answer
        return w.fetch(*a)
    monkeypatch.setattr(bls, "READ_AGAIN_WORKERS", 1)
    monkeypatch.setattr(bls, "_now_mono", lambda: clock[0])
    monkeypatch.setattr(bls, "_fetch", fetch)
    assert _ask_again(w, B0 + 165) == {"read": 3, "found": 3, "failed": 0}, "none is begun after 45 s"
    assert len(bls._again_at) == 7 and bls._again_in() == 1.0, "the rest at the next turn, after the loop's own pass"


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
    monkeypatch.setattr(bls, "_now_mono", lambda: w.now)
    monkeypatch.setattr(bls, "_backfill_pass", lambda: done.append("pass"))
    real = bls._read_again
    monkeypatch.setattr(bls, "_read_again", lambda: done.append(real()["found"]))
    with pytest.raises(SystemExit):
        bls._backfill_loop()
    assert waits == [35.0, 25.0, 60.0] and done == ["clear", 2, "clear", "pass", 0], "its own pass once a minute, as ever"


def test_R13_switched_off(w, monkeypatch):
    monkeypatch.setattr(bls, "READ_AGAIN_S", 0.0)
    _minute_1_is_lost(w)
    assert bls._again_at == {} and bls._again_in() == 60.0


def test_R13_switched_off_for_a_minute_that_is_not_over_too(w, monkeypatch):
    monkeypatch.setattr(bls, "READ_AGAIN_S", 0.0)
    _a_socket_in_the_last_seconds(w)
    assert bls._again_at == {} and _ask_again(w, FFB + 1)["read"] == 0


@pytest.mark.parametrize("last,over", [                           # (over: so many minutes after the session's last one)
    ("2026-11-11 12:21", 0), ("2026-11-11 04:00", 0), ("2026-11-11 19:59", 0), ("2026-11-27 16:59", 0),  # (11-27: an early close)
    ("2026-11-11 20:00", 1), ("2026-11-27 17:00", 1), ("2026-11-11 20:03", 4), ("2026-11-11 20:04", 5), ("2026-11-11 23:00", 5),
    ("2026-11-11 03:59", 5), ("2026-11-14 12:21", 5), ("2026-11-26 12:21", 5), ("2027-01-01 12:21", 5)])  # a Saturday, two holidays
def test_R13_only_a_minute_of_a_session(w, monkeypatch, last, over):
    m = int(datetime.strptime(last, "%Y-%m-%d %H:%M").replace(tzinfo=bls._ET).timestamp())
    back = lambda n: [m - 60 * k for k in range(over, n)]         # noqa: E731
    bls._state.update(epoch_ms=(m + 62) * 1000, began_at=m + 65.0)
    assert bls._last_before() == m
    monkeypatch.setattr(bf, "market_published_through", lambda now: m + 60)
    assert bls._unread(m + 66.0) == back(1)
    monkeypatch.setattr(bf, "market_published_through", lambda now: m - 120)
    assert bls._unread(m + 66.0) == back(3), "and what the vendor has not published before it"
    asked = []
    monkeypatch.setattr(bf, "market_published_through", lambda now: asked.append(now) or m - 3600)
    assert bls._unread(m + 66.0) == back(5), "five minutes of it at most"
    assert len(asked) == (over < 5), "in a night, on a weekend or a holiday nobody is asked how far the vendor is"
    monkeypatch.setattr(bf, "market_published_through", lambda now: None)
    assert bls._unread(m + 66.0) == back(1) and bls._unread(m + 106.0) == [], "not known: the time alone"
    monkeypatch.setattr(bf, "newest_closed_bucket", lambda *a: None)
    assert bls._unread(m + 66.0) == [m], "the session not known: asked for"


def test_R13_the_last_candle_of_a_session(w, monkeypatch):
    """The session ends at 12:22 here. The socket is gone in its last minute and back a minute after it: that minute is still one
    nobody was sent, and a slow vendor does not have it yet."""
    monkeypatch.setattr(half, "LAG_S", 110)
    monkeypatch.setattr(bf, "newest_closed_bucket", lambda tf, session, t: min(int(t) // 60 * 60 - 60, M1))
    for s in NAMES:
        w.bars[s] = {m: r for m, r in w.bars[s].items() if m <= M1}
    _feed_until(w, 0)
    w.connect(B0 + 185, new_process=False)
    w.pushes()
    w.now += 1
    assert bls._last_before() == M1 + 60, "NON-VACUITY: the newest one is none of the session's"
    _repair_all(w)
    assert set(bls._again_at) == {(s, M1) for s in NAMES}
    _ask_again(w, B0 + 186)
    assert _ask_again(w, B0 + 236)["found"] == 2
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s, (0, 1)) for s in NAMES} and _stored("AAA", M1, "1") == MINUTES[1]


def test_R13_the_minutes_before_the_sessions_first_are_not_noted(w):
    for day_minute, noted in (("03:59", 0), ("04:00", 1)):
        m = int(datetime.strptime("2026-11-11 " + day_minute, "%Y-%m-%d %H:%M").replace(tzinfo=bls._ET).timestamp())
        bls._note_unread("AAA", m)
        assert len(bls._again_at) == noted


# ── R15 to R22: what an independent reader of this change found ──────────────
def _only_a_part_of_it(w, monkeypatch, final_s=30, but_for_a_share=False):
    """The vendor's REST has a minute two seconds after its end, with half of it until `final_s` after it (`bar_contract`: an
    answer seconds after a boundary "routinely holds the just-closed bucket partial")."""
    monkeypatch.setattr(half, "LAG_S", 2)

    def part(r):
        o, h, l, c, v = r
        if but_for_a_share:
            return o, h, l, c, v - 1
        return o, round((o + h) / 2, 2), round((o + l) / 2, 2), round((o + c) / 2, 2), v // 2

    def fetch(sym, mult, frm, to):
        true = w.bars[sym]
        w.bars[sym] = {m: part(r) if w.now < m + 60 + final_s else r for m, r in true.items()}
        try:
            return w.fetch(sym, mult, frm, to)
        finally:
            w.bars[sym] = true
    monkeypatch.setattr(bls, "_fetch", fetch)


def _sum_of(bars, *whole, half_of, last):
    """A candle with one of its minutes in part (`_only_a_part_of_it`)."""
    o, h, l, c, v = bars[B0 + 60 * half_of]
    rows = [bars[B0 + 60 * k] for k in whole] + [(o, round((o + h) / 2, 2), round((o + l) / 2, 2), c, v // 2), bars[B0 + 60 * last]]
    return rows[0][0], max(r[1] for r in rows), min(r[2] for r in rows), rows[-1][3], sum(r[4] for r in rows)


def _a_minute_is_lost(w, candle, row=None, **kw):
    """(candle_s, its minutes up to there, the lost minute): of the boundary candle, or the last one of the candle before."""
    m = M1 if candle == "the boundary one" else B0 - 60
    for s in NAMES:
        w.bars[s][m] = row or w.bars[s][m]
    _feed_until(w, (m - B0) // 60 - 1)
    w.connect(m + 65, **kw)
    w.pushes()
    w.now += 1
    _repair_all(w)
    assert set(bls._again_at) == {(s, m) for s in NAMES}
    return (B0, (0, 1), m) if m == M1 else (B0 - 300, range(-5, 0), m)


CANDLES = ["the boundary one", "the one before"]


@pytest.mark.parametrize("candle", CANDLES)
def test_R15_a_minute_the_answer_has_in_part(w, monkeypatch, candle):
    _only_a_part_of_it(w, monkeypatch)
    ts, minutes, m = _a_minute_is_lost(w, candle, (100.0, 104.0, 97.0, 101.0, 50))
    poor = _stored("AAA", ts)
    assert poor[4] == _whole(w, "AAA", minutes)[4] - 25 and _stored("AAA", m, "1") == (100.0, 102.0, 98.5, 100.5, 25), "NON-VACUITY"
    assert _ask_again(w, m + 105) == {"read": 2, "found": 2, "failed": 0} and len(w.calls) == 2
    assert {s: _stored(s, ts) for s in NAMES} == {s: _whole(w, s, minutes) for s in NAMES}
    assert _stored("AAA", m, "1") == w.bars["AAA"][m] and bls._again_at == {} == bls._again_mins


@pytest.mark.parametrize("candle", CANDLES)
def test_R15_to_the_share(w, monkeypatch, candle):
    _only_a_part_of_it(w, monkeypatch, but_for_a_share=True)
    ts, minutes, m = _a_minute_is_lost(w, candle, (100.0, 104.0, 97.0, 101.0, 5000))
    assert _stored("AAA", ts)[4] == _whole(w, "AAA", minutes)[4] - 1 and _stored("AAA", m, "1")[4] == 4999, "NON-VACUITY"
    assert _ask_again(w, m + 105)["found"] == 2
    assert _stored("AAA", ts) == _whole(w, "AAA", minutes) and _stored("AAA", m, "1") == w.bars["AAA"][m]


def test_R15_it_does_not_take_a_stored_minutes_place(w, monkeypatch):
    """Both servers are replaced: the process before had 12:19 whole, 5m and 1m, and this one's answers have half of it."""
    _feed_until(w, -1)
    whole = _whole(w, "AAA", range(-5, 0))
    w.save()
    w.connect(B0 + 3)
    w.restart()
    w.now = B0 + 6
    w.pushes()
    _only_a_part_of_it(w, monkeypatch)
    seen = []
    real = bls._write_rows, bls._put_budgeted
    look = lambda: seen.append((_stored("AAA", B0 - 300), _stored("AAA", B0 - 60, "1")))                       # noqa: E731
    monkeypatch.setattr(bls, "_write_rows", lambda *a, **k: (real[0](*a, **k), look())[0])
    monkeypatch.setattr(bls, "_put_budgeted", lambda *a: (real[1](*a), look())[0])
    _repair_all(w)
    look()
    assert {x for x in seen} == {(whole, MINUTES[-1])}, "not for a moment"
    assert _ask_again(w, B0 + 45) == {"read": 2, "found": 0, "failed": 0} and _stored("AAA", B0 - 300) == whole


def test_R15_nor_that_of_one_the_old_socket_sent(w, monkeypatch):
    """This process was sent 12:19 whole by the socket before; the vendor's half of it is no news, and nothing waits for more."""
    _feed_until(w, -1)
    _only_a_part_of_it(w, monkeypatch)
    w.connect(B0 + 3, new_process=False)
    w.pushes()
    w.now = B0 + 6
    own, answered = _writes(monkeypatch)
    _repair_all(w)
    assert own == answered == [] and bls._again_at == {} and bls._recent1[B0 - 60]["AAA"] == MINUTES[-1]
    assert _stored("AAA", B0 - 300) == _whole(w, "AAA", range(-5, 0)) and _stored("AAA", B0 - 60, "1") == MINUTES[-1]


def test_R15_nor_that_of_one_from_before_the_gap(w, monkeypatch):
    """The old socket was there for 12:19 and for 12:20: neither is asked for again. A vendor a minute and a half late has 12:19 in
    part at that moment, and for the market not yet: no last word on it, so the minute the old socket sent keeps its place."""
    w.bars["AAA"][B0 - 60] = (100.0, 104.0, 97.0, 101.0, 50)
    _feed_until(w, 0)
    _only_a_part_of_it(w, monkeypatch, final_s=100)
    monkeypatch.setattr(bf, "market_published_through", lambda now: B0 - 60)
    w.connect(B0 + 63, new_process=False)
    w.pushes()
    w.now = B0 + 66
    assert bls._unread(w.now) == [B0, B0 - 60] and {r["t"]: r["v"] for r in bls._fetch("AAA", 1, (B0 - 60) * 1000, B0 * 1000 - 1)} == {
        B0 - 60: 25}, "NON-VACUITY"
    _repair_all(w)
    assert bls._recent1[B0 - 60]["AAA"] == _stored("AAA", B0 - 60, "1") == (100.0, 104.0, 97.0, 101.0, 50)
    assert _stored("AAA", B0 - 300) == _whole(w, "AAA", range(-5, 0)) and bls._again_at == {}


@pytest.mark.parametrize("locked", ["5", "1"])
@pytest.mark.parametrize("candle", CANDLES)
def test_R16_the_store_is_locked_when_it_is_to_be_written(w, monkeypatch, candle, locked):
    """The vendor has given the minute, and then its candle (or its 1m bar) cannot be written, once for each ticker: it stays
    noted, and the next turn writes it."""
    ts, minutes, m = _a_minute_is_lost(w, candle)
    real, left = bls._write_rows, {"AAA", "BBB"}

    def write(tf, rows, *a):
        if tf == locked and rows[0][0] in left:
            left.discard(rows[0][0])
            raise sqlite3.OperationalError("database is locked")
        return real(tf, rows, *a)
    monkeypatch.setattr(bls, "_write_rows", write)
    first = _ask_again(w, m + 105)
    assert (first["read"], first["failed"]) == (2, 2 if locked == "5" else 1) and "AAA" not in left, "NON-VACUITY"
    assert (_stored("AAA", ts) if locked == "5" else _stored("AAA", m, "1")) != (
        _whole(w, "AAA", minutes) if locked == "5" else MINUTES[(m - B0) // 60]), "NON-VACUITY"
    assert _ask_again(w, m + 134) == {"read": 0, "found": 0, "failed": 0}
    second = _ask_again(w, m + 135)
    assert second == {"read": 0, "found": first["failed"], "failed": 0} and w.calls == [], "the minute is known by now"
    assert [bls._again[k] for k in ("read", "found", "failed")] == [first[k] + second[k] for k in ("read", "found", "failed")]
    assert {s: _stored(s, ts) for s in NAMES} == {s: _whole(w, s, minutes) for s in NAMES}
    assert _stored("AAA", m, "1") == MINUTES[(m - B0) // 60] and bls._again_at == {} == bls._again_mins


def test_R16_a_state_saved_while_it_is_asked_for_names_it(w, monkeypatch):
    _, _, m = _a_minute_is_lost(w, "the one before")
    bodies = []

    def fetch(sym, mult, frm, to):
        bodies.append(bls._checkpoint_body_locked()["gaps"])
        return w.fetch(sym, mult, frm, to)
    monkeypatch.setattr(bls, "READ_AGAIN_WORKERS", 1)
    monkeypatch.setattr(bls, "_fetch", fetch)
    assert _ask_again(w, m + 105)["found"] == 2
    assert [sorted(b.get(str(B0 - 300), [])) for b in bodies] == [["AAA", "BBB"], ["BBB"]], "until it is written"


def test_R16_the_vendor_had_it_and_has_it_no_more(w, monkeypatch):
    """One of its machines is behind: no minute without a trade, but one to be asked for again."""
    monkeypatch.setattr(half, "LAG_S", 2)
    for candle in CANDLES[::-1]:
        bls._reset_for_tests()
        ing._reset_for_tests()
        ts, minutes, m = _a_minute_is_lost(w, candle)
        whole = {s: _whole(w, s, minutes) for s in NAMES}
        with monkeypatch.context() as mp:
            mp.setattr(half, "LAG_S", 200)
            mp.setattr(bf, "market_published_through", lambda now: now)
            assert _ask_again(w, m + 105) == {"read": 2, "found": 0, "failed": 2}
        assert {s: _stored(s, ts) for s in NAMES} == whole and len(bls._again_at) == 2
        assert _ask_again(w, m + 135) == {"read": 2, "found": 0, "failed": 0} and {s: _stored(s, ts) for s in NAMES} == whole


@pytest.mark.parametrize("taken_back", [0, 2])
def test_R16_an_early_answer_lacked_an_older_minute(w, monkeypatch, taken_back):
    """That machine was behind at the repair: its answer had neither 12:18, long over, nor 12:19. The stored candle, from the
    process before, is not exchanged for one pieced together from that answer, but for a new answer with all of it, and then
    also where the vendor has taken shares away since."""
    _feed_until(w, -1)
    whole = _whole(w, "AAA", range(-5, 0))
    for s in NAMES:
        w.bars[s][B0 - 240] = (*MINUTES[-4][:4], MINUTES[-4][4] - taken_back)
    w.save()
    w.connect(B0 + 3)
    w.restart()
    w.now = B0 + 6
    w.pushes()
    with monkeypatch.context() as mp:
        mp.setattr(half, "LAG_S", 100)
        mp.setattr(bf, "market_published_through", lambda now: B0 - 60)
        for s in NAMES:
            w.repair(s)
    assert {len(x) for x in bls._again_mins.values()} == {3} and set(bls._again_at) == {(s, B0 - 60) for s in NAMES}, "NON-VACUITY"
    own, answered = _writes(monkeypatch)
    assert _ask_again(w, B0 + 45) == {"read": 2, "found": 0, "failed": 2} and {len(b) for b in bls._again_mins.values()} == set()
    assert {s: _stored(s, B0 - 300) for s in NAMES} == {s: whole for s in NAMES} and own == []
    assert _ask_again(w, B0 + 75) == {"read": 2, "found": 2 if taken_back else 0, "failed": 0}
    assert {s: _stored(s, B0 - 300) for s in NAMES} == {s: _whole(w, s, range(-5, 0)) for s in NAMES}
    assert len(own) == taken_back and answered == []


def test_R16_the_vendor_is_minutes_late(w, monkeypatch):
    """400 s, for the whole market, while this process is replaced and connected anew. Whole from the process before, the candle is
    asked for in vain again and again, and no answer with a part of its minutes takes its place."""
    monkeypatch.setattr(half, "LAG_S", 400)
    _feed_until(w, -1)
    whole = _whole(w, "AAA", range(-5, 0))
    w.save()
    w.connect(B0 + 65)
    w.restart()
    w.now = B0 + 166                                              # (12:15 alone is in the answer)
    w.pushes()
    for s in NAMES:
        w.repair(s)
    assert set(bls._again_mins[("AAA", B0 - 300)]) == {B0 - 300}, "NON-VACUITY"
    failed = 0
    for at in range(B0 + 170, B0 + 840, 10):
        failed += _ask_again(w, at)["failed"]
        assert {s: _stored(s, B0 - 300) for s in NAMES} == {s: whole for s in NAMES}, (at - B0) / 60
    assert failed and ("AAA", B0 - 60) not in bls._again_at, "NON-VACUITY: and it was whole in the end, by the vendor's word"


def test_R16_one_of_its_machines_is_behind(w, monkeypatch):
    """The market's minutes are out, this ticker's are not, long after the candle's end. That shows in a minute the stream has
    sent: the vendor's answer about the whole candle lacks it, so it is not its last word either."""
    _feed_until(w, -2)
    w.save()
    w.connect(B0 - 40)                                            # (the feed is replaced too: 12:15 to 12:17 are not sent again)
    w.restart()
    w.now = B0 - 38
    w.pushes()
    _repair_all(w)
    _ask_again(w, B0 - 15)
    w.minute(-1)
    w.pushes()
    whole = _whole(w, "AAA", range(-5, 0))
    assert _stored("AAA", B0 - 300) == whole and {m for m in bls._recent1 if "AAA" in bls._recent1[m]} == {B0 - 120, B0 - 60}, "NON-VACUITY"
    w.connect(B0 + 65, new_process=False)
    w.pushes()
    w.now = B0 + 66
    with monkeypatch.context() as mp:
        mp.setattr(half, "LAG_S", 250)                            # (12:15 alone)
        mp.setattr(bf, "market_published_through", lambda now: B0 + 60)
        for s in NAMES:
            w.repair(s)
        assert {s: _stored(s, B0 - 300) for s in NAMES} == {s: whole for s in NAMES}
        assert _ask_again(w, B0 + 67)["failed"] == 2
    _ask_again(w, B0 + 105)
    assert {s: _stored(s, B0 - 300) for s in NAMES} == {s: whole for s in NAMES} and bls._again_at == {}


@pytest.mark.parametrize("where", ["the candle before", "the same, its last minute not at the vendor yet", "the same, long over",
                                   "the boundary candle"])
def test_R17_a_price_the_vendor_has_taken_back(w, monkeypatch, where):
    """An old socket sent a minute with a high of 103 that the vendor has corrected since. It was in the stored candle and in the
    1m bar, and the minutes that socket sent stay here now: its last word counts before them, as when they were dropped."""
    k = 0 if where == "the boundary candle" else -3
    right = w.bars["AAA"][B0 + 60 * k]
    w.bars["AAA"][B0 + 60 * k] = (right[0], 103.0, *right[2:])
    _feed_until(w, max(k, -1))
    ts = (B0 + 60 * k) // 300 * 300
    w.bars["AAA"][B0 + 60 * k] = right
    assert _stored("AAA", ts)[1] == 103.0 == _stored("AAA", B0 + 60 * k, "1")[1], "NON-VACUITY"
    w.connect(B0 + {"the candle before": 30, "the same, its last minute not at the vendor yet": 6}.get(where, 125), new_process=False)
    w.pushes()
    _repair_all(w)
    _ask_again(w, w.now + 60)
    assert _stored("AAA", ts) == _whole(w, "AAA", range(-5, 0) if k else (0, 1)) and _stored("AAA", B0 + 60 * k, "1") == right
    assert bls._own_minutes("AAA")[ts][B0 + 60 * k] == right, "and it does not come back with the next write from here"


def test_R17_what_this_socket_sends_counts_before_the_vendors(w, monkeypatch):
    """A ticker repaired minutes after the socket came up: the vendor's answer about those minutes does not replace them."""
    _feed_until(w, 0)
    w.connect(B0 + 65, new_process=False)
    w.pushes()
    for k in (1, 2):
        w.minute(k)
        w.pushes()
    for s in NAMES:
        w.bars[s] = {m: (*b[:4], b[4] + 7) for m, b in w.bars[s].items()}        # (the vendor's volumes differ by a few shares)
    w.now = B0 + 235                                              # (12:23 is not over)
    _repair_all(w)
    assert [_stored("AAA", m, "1")[4] - MINUTES[k][4] for k, m in enumerate((B0, M1, M1 + 60))] == [7, 0, 0]
    assert _stored("AAA")[4] == 1 + 7 + 10 + 100


def test_R18_it_closes_where_none_of_the_new_ones_minutes_does(w, monkeypatch):
    """The process before had the candle whole; the vendor's answer has a few more shares in the minutes before, more than the last
    one held, and lacks that one. By the volume it would be the fuller candle, and it would close a minute earlier."""
    for s in NAMES:
        w.bars[s][B0 - 60] = (99.4, 99.5, 99.3, 99.45, 5)
    _feed_until(w, -1)
    whole = _whole(w, "AAA", range(-5, 0))
    for s in NAMES:
        for m in range(B0 - 300, B0 - 60, 60):
            w.bars[s][m] = (*w.bars[s][m][:4], w.bars[s][m][4] + 3)
    w.save()
    w.connect(B0 + 3)
    w.restart()
    w.now = B0 + 6
    w.pushes()
    for s in NAMES:
        w.repair(s)
    assert bls._b0_provider["AAA"] == {} and sum(r[4] for r in bls._again_mins[("AAA", B0 - 300)].values()) > whole[4], "NON-VACUITY"
    assert {s: _stored(s, B0 - 300) for s in NAMES} == {s: whole for s in NAMES}
    assert _ask_again(w, B0 + 45)["found"] == 2
    assert {s: _stored(s, B0 - 300) for s in NAMES} == {s: _whole(w, s, range(-5, 0)) for s in NAMES}


def test_R18_the_boundary_candle_while_it_runs(w):
    """Both are replaced inside it: it held two minutes, the new process's answer has one of them."""
    _feed_until(w, 1)
    w.save()
    w.connect(B0 + 123)
    w.restart()
    w.now = B0 + 125
    w.pushes()
    bls._backfill_pass()
    assert M1 not in bls._b0_provider["AAA"], "NON-VACUITY"
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s, (0, 1)) for s in NAMES}
    assert _ask_again(w, B0 + 165) == {"read": 2, "found": 0, "failed": 0}
    w.minute(2)
    w.pushes()
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s, (0, 1, 2)) for s in NAMES}


def test_R18_a_push_writes_the_running_candle_all_the_same(w):
    """The same, and the minute that waits held the candle's high and most of its volume. The next push comes before it: a running
    candle is never held back, its price moves on, and the second asking brings the minute back."""
    for s in NAMES:
        w.bars[s][M1] = (100.2, 105.0, 99.0, 100.1, 500)
    _feed_until(w, 1)
    w.save()
    w.connect(B0 + 123)
    w.restart()
    w.now = B0 + 125
    w.pushes()
    bls._backfill_pass()
    assert _stored("AAA") == _whole(w, "AAA", (0, 1)), "NON-VACUITY: it stays while nothing newer is known"
    w.minute(2)
    w.pushes()
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s, (0, 2)) for s in NAMES}
    assert _ask_again(w, B0 + 182) == {"read": 2, "found": 2, "failed": 0}
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s, (0, 1, 2)) for s in NAMES}


@pytest.mark.parametrize("gone", ["o", "h", "l", "c"])
@pytest.mark.parametrize("candle", CANDLES)
def test_R18_a_stored_candle_without_a_price_is_none(w, candle, gone):
    """Of an old version's hand: there is nothing in it to be kept."""
    k = 1 if candle == "the boundary one" else -1
    _feed_until(w, k)
    ts, minutes = (B0, (0, 1)) if k == 1 else (B0 - 300, range(-5, 0))
    w.save()
    sq._conn().execute(f"UPDATE ohlcv SET {gone} = NULL WHERE tf = '5' AND ts = {ts}")
    sq._conn().commit()
    w.connect(B0 + 60 * k + 63)
    w.restart()
    w.now += 3
    w.pushes()
    bls._backfill_pass()
    assert _stored("AAA", ts) == _whole(w, "AAA", list(minutes)[:-1]), "what is known by now"
    assert _ask_again(w, B0 + 60 * k + 105)["found"] == 2
    assert {s: _stored(s, ts) for s in NAMES} == {s: _whole(w, s, minutes) for s in NAMES}


def test_R18_two_minutes_of_one_candle_are_still_to_come(w, monkeypatch):
    """A vendor 72 s behind, and the candle whole from the process before, with other volumes: the first of its two minutes alone
    would take the last one away; that is no failure, the last one writes the candle. (Only its close shows it here.)"""
    monkeypatch.setattr(half, "LAG_S", 72)
    for s in NAMES:
        w.bars[s][B0 - 60] = (99.4, 99.5, 99.3, 99.45, 5)
    _feed_until(w, -1)
    whole = _whole(w, "AAA", range(-5, 0))
    for s in NAMES:
        for m in range(B0 - 300, B0, 60):
            w.bars[s][m] = (*w.bars[s][m][:4], w.bars[s][m][4] + 3)
    w.save()
    w.connect(B0 + 3)
    w.restart()
    w.now = B0 + 6
    w.pushes()
    for s in NAMES:
        w.repair(s)
    assert set(bls._again_at) == {(s, m) for s in NAMES for m in (B0 - 60, B0 - 120)}, "NON-VACUITY"
    assert _ask_again(w, B0 + 16) == {"read": 2, "found": 0, "failed": 0} and {s: _stored(s, B0 - 300) for s in NAMES} == {
        s: whole for s in NAMES}
    assert set(bls._again_at) == {(s, B0 - 60) for s in NAMES}
    assert _ask_again(w, B0 + 75) == {"read": 2, "found": 2, "failed": 0} and bls._again_at == {} == bls._again_mins
    assert w.calls == [("AAA", 1), ("BBB", 1)], "one call each: the other minutes are at hand"
    assert {s: _stored(s, B0 - 300) for s in NAMES} == {s: _whole(w, s, range(-5, 0)) for s in NAMES}


def test_R18_two_of_them_at_the_same_time(w, monkeypatch):
    """Two workers, one candle: the one that writes last does not write what it knew before the other found its minute."""
    _only_a_part_of_it(w, monkeypatch, final_s=72)
    monkeypatch.setattr(bf, "market_published_through", lambda now: B0 - 120)
    _feed_until(w, -3)
    w.connect(B0 + 3)
    w.pushes()
    w.now = B0 + 6
    w.repair("AAA")
    assert set(bls._again_at) == {("AAA", B0 - 60), ("AAA", B0 - 120)}, "NON-VACUITY: both in part"
    w.now = B0 + 75
    real, inside = bls._write_rows, []

    def write(tf, rows):
        if not inside:                                            # the first has put the candle together, the second overtakes it
            inside.append(1)
            inside.append(bls._read_again_one("AAA", B0 - 60)[:2])
        return real(tf, rows)
    monkeypatch.setattr(bls, "_write_rows", write)
    assert bls._read_again_one("AAA", B0 - 120)[:2] == (True, True) == inside[1]
    assert _stored("AAA", B0 - 300) == _whole(w, "AAA", range(-5, 0))


def test_R18_one_was_sent_and_one_is_still_to_come(w, monkeypatch):
    """12:18 was lost, 12:19 was sent by the socket after that, and then that one is gone too. The vendor has both in part: what was
    sent goes into the candle, and stays in it when the other one comes."""
    _only_a_part_of_it(w, monkeypatch, final_s=72)
    monkeypatch.setattr(bf, "market_published_through", lambda now: B0 - 120 if now < B0 + 15 else B0)
    _feed_until(w, -3)
    w.connect(B0 - 62)
    w.pushes()
    w.minute(-1)
    w.pushes()
    w.connect(B0 + 3, new_process=False)
    w.pushes()
    w.now = B0 + 6
    w.repair("AAA")
    assert list(bls._again_at) == [("AAA", B0 - 120)], "NON-VACUITY"
    assert _stored("AAA", B0 - 300) == _sum_of(w.bars["AAA"], -5, -4, -3, half_of=-2, last=-1)
    assert _ask_again(w, B0 + 16) == {"read": 1, "found": 1, "failed": 0} and w.calls == [("AAA", 1)]
    assert _stored("AAA", B0 - 300) == _whole(w, "AAA", range(-5, 0))


def test_R18_one_from_before_the_gap_is_not_asked_for(w, monkeypatch):
    """The old socket was there for 12:19 and for 12:20. A vendor 72 s late may have neither, and a ticker without a trade in 12:19
    gives no sign of itself: that costs nothing all the same, 5m and 1m."""
    monkeypatch.setattr(half, "LAG_S", 72)
    for s in NAMES:
        del w.bars[s][B0 - 60]
    _feed_until(w, 0)
    w.connect(B0 + 63, new_process=False)
    w.pushes()
    w.now = B0 + 66
    assert bls._unread(w.now) == [B0, B0 - 60], "NON-VACUITY"
    _repair_all(w)
    assert bls._again_at == {}


def _the_real_loop(w, monkeypatch, until):
    """`_backfill_loop` with a wake-up whose waiting moves the clock, until then."""
    class Wake:
        on = True

        def wait(self, timeout):
            woken = self.on
            if not woken:
                w.now += timeout
            if w.now >= until:
                raise SystemExit
            return woken

        def set(self):
            self.on = True

        def clear(self):
            self.on = False

        def is_set(self):
            return self.on
    monkeypatch.setattr(bls, "_backfill_wakeup", Wake())
    monkeypatch.setattr(bls, "_now_mono", lambda: w.now)
    with pytest.raises(SystemExit):
        bls._backfill_loop()


def test_R19_the_pass_keeps_its_own_pace(w, monkeypatch):
    """A minute asked for every 30 s (the vendor fails) and a ticker whose repair fails: that one is tried once a minute, as
    ever; and at once when somebody opens it."""
    w.bars["DOWN"] = dict(w.bars["AAA"])
    _minute_1_is_lost(w)
    bls._covered5.discard("DOWN")
    bls._again_at.pop(("DOWN", M1))
    tried, asked = [], []

    def fetch(sym, mult, frm, to):
        (tried if sym == "DOWN" else asked).append(round(w.now - B0))
        if len(asked) == 9 and sym != "DOWN":
            bls._backfill_wakeup.set()                            # (a chart of it is opened)
        raise RuntimeError("503")
    monkeypatch.setattr(bls, "_fetch", fetch)
    _the_real_loop(w, monkeypatch, B0 + 126 + 400)
    assert tried == [126, 186, 246, 285, 345, 405, 465, 525], "once a minute, and once at 285 s"
    assert asked[:10] == [165, 165, 195, 195, 225, 225, 255, 255, 285, 285]


def test_R20_it_comes_late_over_the_new_socket(w):
    """12:19 is sent a moment after its ticker was repaired. The forwarder passes on nothing from before its boundary candle, so it
    never gets here: the second asking brings it, for the 5m candle and for the 1m bar."""
    _feed_until(w, -2)
    w.connect(B0 + 1)
    w.pushes()
    w.now = B0 + 2
    _repair_all(w)
    w.minute(-1, at=B0 + 3)
    w.pushes()
    assert B0 - 60 not in bls._recent1 and _stored("AAA", B0 - 60, "1") is None, "NON-VACUITY"
    assert _ask_again(w, B0 + 45) == {"read": 2, "found": 2, "failed": 0} and w.calls == [("AAA", 1), ("BBB", 1)]
    assert {s: _stored(s, B0 - 300) for s in NAMES} == {s: _whole(w, s, range(-5, 0)) for s in NAMES}
    assert _stored("AAA", B0 - 60, "1") == MINUTES[-1]


def test_R21_switched_off_is_as_it_was(w, monkeypatch):
    """The old socket's minutes are dropped, the vendor's answer is written as it is, and nothing is asked for twice."""
    monkeypatch.setattr(bls, "READ_AGAIN_S", 0.0)
    _feed_until(w, -1)
    w.connect(B0 + 6, new_process=False)
    w.pushes()
    assert not any(bls._recent1.values()) and bls._b0_stream == {}
    own, answered = _writes(monkeypatch)
    w.calls.clear()
    w.repair("AAA")
    assert w.calls == [("AAA", 5), ("AAA", 1)] and answered == [("AAA", [B0 - 300])] and own == [] and bls._again_at == {}
    assert _stored("AAA", B0 - 300) == _whole(w, "AAA", range(-5, -1)), "short until the night, as it was"


def test_R21_the_minutes_held_here_reach_back_far_enough():
    """One that fails is asked for again for as long as they do: 15 minutes, in the busiest hour as well."""
    assert bls.RECENT1_MAX >= bls.RECENT1_S // 60 * 10_000


def test_R22_the_vendors_word_comes_back_for_a_candle_it_would_shorten(w, monkeypatch):
    """Everything of the candle was sent, and the vendor's answer has fewer shares in one of its minutes: seconds after the end the
    stored one stands; its last word is asked for, and counts."""
    _feed_until(w, -1)
    w.bars["AAA"][B0 - 240] = (*MINUTES[-4][:4], MINUTES[-4][4] - 2)
    w.connect(B0 + 6, new_process=False)
    w.pushes()
    w.repair("AAA")
    assert _stored("AAA", B0 - 300)[4] == _whole(w, "AAA", range(-5, 0))[4] + 2 and list(bls._again_at) == [("AAA", B0 - 60)]
    assert _ask_again(w, B0 + 45) == {"read": 1, "found": 1, "failed": 0} and w.calls == [("AAA", 1)]
    assert _stored("AAA", B0 - 300) == _whole(w, "AAA", range(-5, 0)) and bls._again_at == {} == bls._again_mins


@pytest.mark.parametrize("far", [1, 2])
def test_R23_a_chart_has_replaced_a_candle_from_before_the_gap(w, monkeypatch, far):
    """The old socket had it whole. Between the new one and the ticker's repair a chart is opened, and the vendor's answer to it lacks
    the last minute, five shares. It has more than five late ones in the minutes before: not the thinner one, so it was written."""
    monkeypatch.setattr(half, "LAG_S", 110)
    for s in NAMES:
        w.bars[s][B0 - 60] = (99.4, 99.5, 99.3, 99.45, 5)
    _feed_until(w, 5 * far - 5)
    whole, theirs = _whole(w, "AAA", range(-5, 0)), dict(w.bars["AAA"])
    for m in range(B0 - 300, B0 - 60, 60):
        w.bars["AAA"][m] = (*theirs[m][:4], theirs[m][4] + 3)
    w.now = B0 + 81
    with bf._provider_write(w.now):
        answer = w.fetch("AAA", 5, (B0 - 300) * 1000, B0 * 1000 - 1)
    w.connect(B0 + 300 * far - 222, new_process=False)
    w.pushes()
    w.now += 3
    with bf._provider_write(B0 + 81):
        sq.put_bars("AAA", "5", answer)
    assert _stored("AAA", B0 - 300)[3:] == (99.4, 40) and whole[3:] == (99.45, 33), "NON-VACUITY"
    w.calls.clear()
    for s in NAMES:
        w.repair(s)
    assert w.calls.count(("AAA", 1)) == 2 and w.calls.count(("BBB", 1)) == 1, "one call more, and only for the one that lacks something"
    assert _stored("BBB", B0 - 300) == whole and _stored("AAA", B0 - 300)[:4] == whole[:4] and _stored("AAA", B0 - 300)[4] == 45


@pytest.mark.parametrize("candle", CANDLES)
def test_R24_each_leaves_it_to_the_other(w, monkeypatch, candle):
    """The stored candle has a high the vendor has taken back. One minute's own answer never takes that from it while another minute of it is to
    come: that one asks for all of it. Both at once: each sees the other still noted."""
    ts = B0 if candle == "the boundary one" else B0 - 300
    first, at = (0, B0 + 126) if ts == B0 else (-2, B0 + 6)
    _only_a_part_of_it(w, monkeypatch, final_s=72)
    monkeypatch.setattr(bf, "market_published_through", lambda now: ts + 60 * (first % 5) if now < at + 15 else now // 60 * 60 - 60)
    _feed_until(w, first - 1)
    w.connect(at - 3)
    w.pushes()
    w.now = at
    w.repair("AAA")
    both = {("AAA", B0 + 60 * first), ("AAA", B0 + 60 * (first + 1))}
    assert set(bls._again_at) == both, "NON-VACUITY: both in part"
    with sq._WRITE_LOCK:
        sq._conn().execute("UPDATE ohlcv SET h=h+5 WHERE ticker='AAA' AND tf='5' AND ts=?", (ts,))
        sq._conn().commit()
    side_by_side, name = threading.Barrier(2, timeout=20), "_write_b0" if ts == B0 else "_heal5"
    real, here = getattr(bls, name), []

    def judge(*a, **k):
        both_here = len(here) < 2
        if both_here:
            here.append(1)
            side_by_side.wait()
        out = real(*a, **k)
        if both_here:
            side_by_side.wait()                                   # (neither has ended when the other judges: the one after it would write it)
        return out
    monkeypatch.setattr(bls, name, judge)
    assert _ask_again(w, at + 69)["failed"] == 0 and len(here) == 2, "NON-VACUITY: two workers"
    assert len(both & set(bls._again_at)) == 1, "one of them stays noted"
    for more in (99, 129):
        _ask_again(w, at + more)
    assert _stored("AAA", ts) == _whole(w, "AAA", range(-5, 0) if ts < B0 else (0, 1)) and bls._again_at == {} == bls._again_mins


def test_R24_it_does_not_stay_noted_for_ever(w, monkeypatch):
    """...but as long as the minutes held here go back, like one that failed."""
    _minute_1_is_lost(w)
    asked = []
    monkeypatch.setattr(bls, "_read_again_one", lambda s, m: asked.append(w.now) or (False, False, True))
    for at in range(B0 + 165, B0 + 1500, 30):
        _ask_again(w, at)
    assert bls._again_at == {} and len(asked) > 40 and max(asked) < M1 + bls.RECENT1_S


def _minutes_from_a_slow_machine(w, monkeypatch, behind=70, fetch=None):
    """AAA's repair: its 5m candle comes from a machine of the vendor's that is 2 s late, its minutes from one that is `behind`."""
    def two(sym, mult, frm, to):
        half.LAG_S = behind if mult == 1 else 2
        try:
            return (fetch or w.fetch)(sym, mult, frm, to)
        finally:
            half.LAG_S = 2
    with monkeypatch.context() as mp:
        mp.setattr(bls, "_fetch", two)
        w.repair("AAA")


@pytest.mark.parametrize("behind,restarted", [(70, False), (400, True)])
def test_R25_the_minutes_come_from_a_machine_that_is_behind(w, monkeypatch, behind, restarted):
    """12:18 and 12:19 were never sent. Six seconds after the candle's end the vendor's 5m answer has all of it, and its 1m answer, from a
    machine 70 s behind, neither of them: of 12:18, over for a minute, that was taken for its last word. Or the processes are new and that
    machine is minutes behind: nothing of the candle is known, and 12:19 alone was made into one."""
    monkeypatch.setattr(half, "LAG_S", 2)
    _feed_until(w, -3)
    w.connect(B0 + 5, new_process=restarted)
    if restarted:
        w.restart()
    w.pushes()
    w.now = B0 + 6
    _minutes_from_a_slow_machine(w, monkeypatch, behind)
    assert list(bls._again_at) == [("AAA", B0 - 60)] and bls._again_mins == {}, "NON-VACUITY: nobody asks for 12:18 by its name"
    w.repair("BBB")
    assert set(bls._again_mins) == {("BBB", B0 - 300)}, "CONTROL: as a rule the other minutes are at hand, and one is asked for"
    assert _ask_again(w, B0 + 45) == {"read": 2, "found": 1, "failed": 0} and sorted(w.calls) == [("AAA", 1), ("AAA", 1), ("BBB", 1)]
    assert {s: _stored(s, B0 - 300) for s in NAMES} == {s: _whole(w, s, range(-5, 0)) for s in NAMES} and bls._again_at == {}


def test_R25_a_second_socket_while_it_waits(w, monkeypatch):
    """Both answers to the first repair lack 12:18, so that is what is known of the candle. The next socket's repair finds the vendor's own candle
    fuller than that: what was known is no last word any more."""
    monkeypatch.setattr(half, "LAG_S", 70)
    monkeypatch.setattr(bf, "market_published_through", lambda now: (now - 2) // 60 * 60)
    _feed_until(w, -3)
    w.connect(B0 + 5, new_process=False)
    w.pushes()
    w.now = B0 + 6
    w.repair("AAA")
    assert B0 - 120 not in bls._again_mins[("AAA", B0 - 300)] and ("AAA", B0 - 120) not in bls._again_at, "NON-VACUITY: 12:18, by a wrong last word"
    w.connect(B0 + 8, new_process=False)
    w.pushes()
    w.now = B0 + 9
    real = w.fetch

    def two(sym, mult, frm, to):
        half.LAG_S = 70 if mult == 1 else 2
        return real(sym, mult, frm, to)
    monkeypatch.setattr(bls, "_fetch", two)
    w.repair("AAA")
    half.LAG_S = 2
    monkeypatch.setattr(bls, "_fetch", real)
    _ask_again(w, B0 + 60)
    assert _stored("AAA", B0 - 300) == _whole(w, "AAA", range(-5, 0)) and bls._again_at == {} == bls._again_mins


def test_R25_the_stream_sent_its_last_minute(w, monkeypatch):
    """12:18 was sent to nobody, 12:19 by a socket that was gone again before AAA's turn came. So 12:19 is known, and nothing was asked for
    again: the candle stayed without 12:18."""
    monkeypatch.setattr(half, "LAG_S", 2)
    _feed_until(w, -3)
    w.connect(B0 - 55, new_process=False)
    w.pushes()
    w.minute(-1)
    w.pushes()
    w.connect(B0 + 5, new_process=False)
    w.pushes()
    w.now = B0 + 6
    _minutes_from_a_slow_machine(w, monkeypatch)
    assert "AAA" in bls._recent1[B0 - 60] and _stored("AAA", B0 - 300) == _whole(w, "AAA", (-5, -4, -3, -1)), "NON-VACUITY"
    assert list(bls._again_at) == [("AAA", B0 - 60)]
    _ask_again(w, B0 + 45)
    assert _stored("AAA", B0 - 300) == _whole(w, "AAA", range(-5, 0)) and bls._again_at == {}


def _with_fractions(w, monkeypatch):
    """Nine tenths of a share more in every minute, and a vendor whose every bar is cut to whole shares (`_fetch_intraday_range`)."""
    for s in NAMES:
        w.bars[s] = {m: (*r[:4], r[4] + 0.9) for m, r in w.bars[s].items()}

    def cut(sym, mult, frm, to):
        return [{**b, "v": int(b["v"])} for b in w.fetch(sym, mult, frm, to)]
    monkeypatch.setattr(bls, "_fetch", cut)
    return cut


def test_R25_shares_lost_in_the_cut_are_no_machine_that_is_behind(w, monkeypatch):
    """Nearly every one of the vendor's candles has a few shares more than its minutes add up to; four are the most. All of each such candle
    was asked for again: two calls a ticker in place of one, after a break at the open some 4,000 more."""
    monkeypatch.setattr(half, "LAG_S", 2)
    cut = _with_fractions(w, monkeypatch)
    _feed_until(w, -2)
    w.connect(B0 + 5, new_process=False)                          # 12:19 was sent to nobody; the vendor has it
    w.pushes()
    w.now = B0 + 6
    five, ones = (cut("AAA", mult, (B0 - 300) * 1000, B0 * 1000 - 1) for mult in (5, 1))
    assert [b["v"] for b in five] == [39] and [b["v"] for b in ones] == [7] * 5, "NON-VACUITY: four more, and no minute is missing"
    for s in NAMES:
        w.repair(s)
    assert set(bls._again_at) == {(s, B0 - 60) for s in NAMES} and set(bls._again_mins) == {(s, B0 - 300) for s in NAMES}
    assert _ask_again(w, B0 + 45)["failed"] == 0 and sorted(w.calls) == [("AAA", 1), ("BBB", 1)], "one small call a ticker"
    assert [_stored(s, B0 - 300)[4] for s in NAMES] == [35, 35] and bls._again_at == {} == bls._again_mins


def test_R25_one_share_more_than_that_is_a_missing_minute(w, monkeypatch):
    """12:18 had one share, at a price the candle had seen, 12:19 no trade. With three minutes known two shares are the most that are lost,
    the vendor's own candle has three more: nothing else tells."""
    monkeypatch.setattr(half, "LAG_S", 2)
    cut, c = _with_fractions(w, monkeypatch), MINUTES[-3][3]
    for s in NAMES:
        w.bars[s][B0 - 120] = (c, c, c, c, 1)
        del w.bars[s][B0 - 60]
    _feed_until(w, -3)
    w.connect(B0 + 5, new_process=False)                          # 12:18 was sent to nobody
    w.pushes()
    w.now = B0 + 6
    assert cut("AAA", 5, (B0 - 300) * 1000, B0 * 1000 - 1)[0]["v"] == 24, "NON-VACUITY: 21 and three"
    _minutes_from_a_slow_machine(w, monkeypatch, fetch=cut)
    assert list(bls._again_at) == [("AAA", B0 - 60)] and bls._again_mins == {} and _stored("AAA", B0 - 300)[4] == 21
    _ask_again(w, B0 + 45)
    assert _stored("AAA", B0 - 300)[4] == 22 and bls._again_at == {}


def test_R26_a_1m_chart_whose_answer_had_the_running_minute(w):
    """Both servers are new at 12:20:02, 12:19 was sent to nobody. A 1m chart opened at 12:20:03 stores a part of it, and the first trades of
    12:20 behind it: the newest stored minute is the running one, and the repair looked no further back."""
    _feed_until(w, -2)
    w.connect(B0 + 2)
    w.restart()
    w.pushes()
    w.now = B0 + 3
    o, h, l, c, v = MINUTES[-1]
    sq.put_bars("BBB", "1", [{"t": B0 - 60, "o": o, "h": o, "l": o, "c": o, "v": 1}, {"t": B0, "o": c, "h": c, "l": c, "c": c, "v": 1}])
    w.now = B0 + 5
    assert bls._repair1_one("BBB", bls._state["epoch_ms"])
    assert _stored("BBB", B0 - 60, "1") == (o, o, o, o, 1) and ("BBB", B0 - 60) in bls._again_at, "a part of it, and noted"
    _ask_again(w, B0 + 45)
    assert _stored("BBB", B0 - 60, "1") == MINUTES[-1] and bls._again_at == {}


@pytest.mark.parametrize("later", [False, True])
def test_R26_the_first_1m_chart_after_a_new_socket(w, monkeypatch, later):
    """BBB's 12:11 was sent with a high of 103 that the vendor has taken back since; the repair after the new socket does not look that far
    back. Nobody had its 1m chart open; now somebody does, and the answer is right. Its own repair goes back to the newest stored minute only.
    `later`: nor does a minute that is found afterwards bring it back."""
    old, right = B0 - 540, (99.0, 99.2, 98.9, 99.1, 7)
    w.bars["BBB"][old] = (right[0], 103.0, *right[2:])
    w.connect(B0 - 3000)
    w.pushes()
    bls._backfill_pass()
    for k in range(-9, -1):
        w.minute(k)
        w.pushes()
    w.bars["BBB"][old] = right
    w.connect(B0 - 55, new_process=False)
    w.pushes()
    w.repair("BBB")
    w.now = B0 - 10
    sq.put_bars("BBB", "1", [b for b in w.fetch("BBB", 1, old * 1000, B0 * 1000)])
    assert _stored("BBB", old, "1") == right and bls._recent1[old]["BBB"][1] == 103.0, "NON-VACUITY"
    w.now = B0 + 6 if later else B0 - 9
    if later:
        w.minute(-1, at=B0 + 1)
        w.pushes()
        w.now = B0 + 6
    assert bls._repair1_one("BBB", bls._state["epoch_ms"])
    if later:
        bls._rewrite1("BBB", bls._state["epoch_ms"])
        assert _stored("BBB", B0 - 60, "1") == MINUTES[-1], "NON-VACUITY: what this socket sends is written"
    assert _stored("BBB", old, "1") == right


@pytest.mark.parametrize("who", ["the old socket", "this socket", "asked for again", "nobody"])
def test_R26_its_repair_comes_minutes_after_the_charts_answer(w, who):
    """A 1m chart of BBB opened at 12:22:03 stored 12:21 in part and the running 12:22. Its repair comes at 12:23:20 (its turn in the night's
    list), looked back to 12:22 only, and 12:21 stayed as it was. `who` gave this process BBB's 12:21 ("this socket": the old one had sent
    AAA's already; "asked for again": the same, but BBB's was lost and came with the second asking; "nobody": and the 5m repair came so late
    that it asked for nothing again)."""
    o, h, l, c, v = MINUTES[1]
    bar = {"t": M1 * 1000, "o": o, "h": h, "l": l, "c": c, "v": v}
    _feed_until(w, 0)
    w.now = B0 + 121
    for s in {"the old socket": NAMES, "nobody": ()}.get(who, ("AAA",)):
        ing.on_am(s, bar)
    w.pushes()
    w.connect(B0 + 122, new_process=False)
    w.pushes()
    w.now = B0 + 123
    if who == "this socket":
        ing.on_am("BBB", bar)
        w.pushes()
    sq.put_bars("BBB", "1", [{"t": M1, "o": o, "h": o, "l": o, "c": o, "v": 1}, {"t": M1 + 60, "o": c, "h": c, "l": c, "c": c, "v": 1}])
    w.now = B0 + (170 if who == "nobody" else 123)
    for s in NAMES:
        w.repair(s)
    _ask_again(w, max(w.now, B0 + 165))
    assert ("BBB" in (bls._recent1.get(M1) or ())) is (who != "nobody") and bls._again_at == {}, "NON-VACUITY: at hand, or not"
    w.minute(2)
    w.pushes()
    w.now = B0 + 200
    assert sq.get_last_ts("BBB", "1") == M1 + 60 and "BBB" not in bls._gap1_from, "NON-VACUITY: it begins behind what is stored"
    assert bls._repair1_one("BBB", bls._state["epoch_ms"])
    assert _stored("BBB", M1, "1") == MINUTES[1]


def test_R26_what_its_repair_asked_for_is_written(w):
    """CONTROL. AAA's 1m chart was open all the time: its minutes since the gap come from the answer and from the ring, old and new socket."""
    _feed_until(w, 1)
    with sq._WRITE_LOCK:
        sq._conn().execute("DELETE FROM ohlcv WHERE ticker='AAA' AND tf='1' AND ts>=?", (B0,))
        sq._conn().commit()
    w.connect(B0 + 125, new_process=False)
    w.pushes()
    w.now = B0 + 126
    assert bls._repair1_one("AAA", bls._state["epoch_ms"])
    w.minute(2)
    w.pushes()
    assert [_stored("AAA", B0 + 60 * k, "1") for k in range(3)] == [MINUTES[k] for k in range(3)], "12:21 from the ring: the vendor has it later"


@pytest.mark.parametrize("waits", [True, False])
def test_R27_a_1m_minute_that_was_still_to_come(w, waits):
    _feed_until(w, 0)
    w.connect(B0 + 125, new_process=False)
    w.pushes()
    w.now += 1
    for s in NAMES:
        w.repair(s)
    assert bls._repair1_one("AAA", bls._state["epoch_ms"])
    if not waits:
        bls._again_at.clear()
    for k in range(2, 7):
        w.minute(k)
        w.pushes()
    w.save()
    bls._m1_wakeup.clear()
    w.restart()
    bls._m1_wakeup.clear()
    w.now += 3
    w.pushes()
    assert bls._state["resyncs_requested"] == 0 and (bls._recover1, bls._m1_wakeup.is_set()) == ((["AAA"], True) if waits else ([], False))
    assert ("AAA" in bls._covered1) is not waits


# ── R14: random hours ────────────────────────────────────────────────────────
BUSY = {"BUSY": 1.0, "LIQ": 1.0, "MID": 0.75, "THIN": 0.3, "RARE": 0.1}       # how often a minute has a trade
WITH_1M = ("LIQ", "MID", "RARE")
LENGTH = 40                                                                   # minutes


def _made_up_minutes(rng, quiet):
    """`quiet`: prices that hardly move, and single small trades among the minutes: many a minute does not show in its candle."""
    bars = {}
    for s, p in BUSY.items():
        px, mins = 100.0, {}
        for k in range(-20, LENGTH):
            if k < -18 or rng.random() < p:
                o = px
                h, l = o + rng.randint(0, 90) / 100, o - rng.randint(0, 90) / 100
                px, v = round(l + (h - l) * rng.random(), 2), rng.randint(1, 50) * (1000 if p == 1 else 100)
                if quiet:
                    h, l = o + rng.choice([0, 0, 0, 1, 2]) / 100, o - rng.choice([0, 0, 0, 1, 2]) / 100
                    px, v = round(rng.choice([o, o, o, h, l]), 2), rng.choice([rng.randint(1, 99), rng.randint(100, 5000), v])
                mins[B0 + 60 * k] = (round(o, 2), round(h, 2), round(l, 2), px, v)
        bars[s] = mins
    return bars


def _what_goes_wrong(rng):
    """One to six faults: the feed's server replaced, this tier replaced, both within a minute, the socket lost."""
    out = []
    for _ in range(rng.randint(1, 6)):
        kind = rng.choice(["feed", "tier", "both", "both", "socket"])
        t = B0 + rng.uniform(60, 60 * (LENGTH - 12))
        if kind in ("feed", "both"):
            out.append((t, "feed", rng.uniform(1, 45)))
        if kind in ("tier", "both"):
            out.append((t + (rng.uniform(-60, 60) if kind == "both" else 0), "tier", rng.uniform(1, 40)))
        if kind == "socket":
            out.append((t, "socket", rng.uniform(0.5, 20)))
    return out


def _an_hour(w, rng, quiet):
    """The hour, event by event."""
    w.bars = _made_up_minutes(rng, quiet)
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


@pytest.mark.parametrize("quiet,seed", [(False, k) for k in (0, 5, 6, 9, 10, 19, 22, 24, 25, 26, 44, 45, 47, 60, 80)] + [
    (True, k) for k in (24, 29, 48, 84, 118, 158, 175, 244, 312, 391)])                          # each was wrong before
def test_R14_random_hours(w, monkeypatch, quiet, seed):
    rng = random.Random(seed)
    monkeypatch.setattr(half, "LAG_S", rng.choice([2, 8, 20, 40, 60, 110]))
    _an_hour(w, rng, quiet)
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


def _both_replaced_in_a_silence(w, monkeypatch, back):
    """A feed since 11:30. From 12:05 on no minute comes, and REST has none of them either until `back`. At 12:17 both servers are
    replaced: the repair of then covers every ticker up to 12:15, and only the last five minutes are noted, to be asked for again."""
    for s in NAMES:
        w.bars[s].update({B0 + 60 * k: (*(round(p + k / 100, 2) for p in (98, 98.5, 97.5, 98.1)), 2000 + k) for k in range(-50, -5)})
    w.connect(B0 - 3000)
    w.pushes()
    bls._backfill_pass()
    for k in range(-50, -15):
        w.minute(k)
        w.pushes()
    half._the_vendor_is_silent(w, monkeypatch, B0 - 900, back)
    monkeypatch.setattr(bf, "market_published_through", lambda now: B0 - 900 if now < back else (now - half.LAG_S) // 60 * 60)
    w.save()
    w.connect(B0 - 180)
    w.restart()
    w.pushes()
    bls._backfill_pass()
    assert bls._covered5 == set(NAMES) and bls._state["watermark_ms"] is None, "NON-VACUITY: covered, and no minute known"
    assert _stored("AAA", B0 - 1200) == _whole(w, "AAA", range(-20, -15)) and _stored("AAA", B0 - 900) is None, "NON-VACUITY: 12:05 is missing"


def _the_silence_is_filled(w):
    return {(s, k): _stored(s, B0 + 60 * k) for s in NAMES for k in (-15, -10)} == {
        (s, k): _whole(w, s, range(k, k + 5)) for s in NAMES for k in (-15, -10)}


def test_R28_rest_is_back_before_the_socket(w, monkeypatch):
    monkeypatch.setattr(bls, "READ_AGAIN_WORKERS", 1)             # (the silent vendor of this test is asked by one thread at a time)
    _both_replaced_in_a_silence(w, monkeypatch, B0 - 30)
    for at in (B0 - 115, B0 - 55, B0 - 20):                       # the loop's turns; at the last one REST answers again
        _ask_again(w, at)
    assert _stored("AAA", B0 - 600) is not None and _stored("AAA", B0 - 900) is None, "NON-VACUITY: a 12:10 candle stands before the gap's start"
    w.connect(B0 - 10, new_process=False)                         # 12:19:50, and no minute has come yet
    w.pushes()
    w.calls.clear()
    bls._backfill_pass()
    assert _the_silence_is_filled(w) and w.calls.count(("BBB", 5)) == 1 and bls._state["backfill_full"] == 0


def test_R29_the_tier_alone_is_replaced_after_such_a_repair(w, monkeypatch):
    _both_replaced_in_a_silence(w, monkeypatch, B0 + 70)
    for s in (61, 64):                                            # (12:15 is over, and two pushes prove it)
        w.now = B0 + s
        w.pushes()
    assert ("AAA", B0 - 240) in bls._again_at, "NON-VACUITY: 12:16 is still to be asked for again"
    w.save()
    w.now = B0 + 75
    w.restart()
    w.pushes()
    assert bls._state["past_b0"] > 2 and bls._covered5 == set(), "NON-VACUITY: taken over on the same socket, each with its noted minute"
    bls._backfill_pass()
    assert _the_silence_is_filled(w) and bls._state["backfill_full"] == 0 and bls._gap_unseen == set()
