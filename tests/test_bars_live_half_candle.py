"""A candle keeps all its minutes when the feed AND this tier are replaced inside it (2026-12-31, 12:20 ET).

A release replaced stream-ingest and bars-api in the same minute. The old bars-api process had begun the feed's new epoch,
repaired its first 11 tickers (the members' list: the names looked at most) and saved them as covered while the 12:20 candle
was two minutes old; the new process took them over. A boundary row is rebuilt only where the provider's half of it is held,
which no checkpoint carries: the 12:20 candle of exactly those names kept two of its five minutes for the rest of the session
(a hole in every 5m chart opened after it), while every other ticker, repaired by the new process, was whole.

End to end: the real forwarder's pushes, applied by the real tier into a real bars.db (a temp dir), a clock the test moves and
a made-up vendor whose REST answers hold a minute only LAG_S after it ended. Made-up prices.
Against the rule before this one H1 to H4 and H7 to H10 are red; H5, H6, H11 and H12 are controls and green with both.

  H1  both replaced inside one candle: every ticker's candle is whole, the taken-over one's too
  H2  a minute only the OLD tier process was given (a thin name's only trade): the forwarder is asked for it again (resync)
  H3  the new process's first push comes after the candle's end: no resync (it would begin at the NEXT candle and
      lose this one's last minutes); the push carries them
  H4  the same with the end a few seconds away: the answer may get there after it, so no resync either
  H5  a candle that was over is taken over at once: covered, not one call to the vendor
  H6  a night or a holiday: no minute ever comes, two pushes a minute after the candle's end prove it over: taken over
  H7  one push does not: the forwarder sends an unacknowledged push again as it was built, so it may be older than the last
      minutes
  H8  pushes in the seconds after the end prove nothing: the last minute's bars may still be on their way
  H9  nothing was acknowledged (the answer got lost): the same push comes again, nothing is missing, no resync
  H10 no minute yet in this database's life: each ticker costs its candle's minutes and one call for what lies before it, never a
      repair of all its days
  H11 taken over once in a quiet night and replaced again three seconds later: taken over again
  H12 1m: the minutes of a 1m-covered name are all there after such a restart, and it is repaired, not forgotten
  H13 the vendor was silent, on its socket and over REST, while both were replaced: the repair of then got nothing and vouches for
      nothing. The next socket's repair begins at the newest candle the store has, whoever was replaced in between
"""
from __future__ import annotations

import time
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_live_ingest as ing
from api.services import bars_live_store as bls
from api.services import bars_sqlite as sq

_ET = ZoneInfo("America/New_York")
B0 = int(datetime(2026, 11, 11, 12, 20, tzinfo=_ET).timestamp())   # Wed 12:20 ET: the candle both are replaced in
FFB = B0 + 300
CONNECT = B0 + 145                                                 # the feed's new socket: 12:22:25
#: The made-up vendor's REST answers hold a minute this long after it ended; its socket sends it one second after.
LAG_S = 20
NAMES = ("AAA", "BBB")

#: minute of the candle -> its bar. The high and most of the volume are in the minutes after the socket connected, and
#: each volume is its own power of ten: a missing minute shows in the sum.
MINUTES = {-5: (99.0, 99.2, 98.9, 99.1, 7), -4: (99.1, 99.3, 99.0, 99.2, 7), -3: (99.2, 99.4, 99.1, 99.3, 7),
           -2: (99.3, 99.5, 99.2, 99.4, 7), -1: (99.4, 99.6, 99.3, 99.5, 7),
           0: (100.0, 100.5, 99.8, 100.2, 1), 1: (100.2, 100.4, 99.9, 100.1, 10), 2: (100.1, 101.0, 100.0, 100.9, 100),
           3: (100.9, 102.5, 100.8, 102.4, 1000), 4: (102.4, 102.6, 101.9, 102.0, 10000),
           5: (102.0, 102.2, 101.8, 102.1, 5), 6: (102.1, 102.3, 101.9, 102.2, 6)}


class World:
    def __init__(self):
        self.now = float(B0 - 3000)
        self.bars = {s: {B0 + 60 * k: row for k, row in MINUTES.items()} for s in NAMES}
        self.calls = []

    # the vendor over REST
    def fetch(self, sym, mult, frm, to):
        self.calls.append((sym, mult))
        have = {m: r for m, r in self.bars.get(sym, {}).items() if m + 60 + LAG_S <= self.now}
        lo = frm / 1000 if isinstance(frm, int) else 0              # (a day's name: from its start)
        hi = to / 1000 if isinstance(to, int) else float("inf")
        by = {}
        for m in sorted(have):
            by.setdefault(m // (60 * mult) * (60 * mult), []).append(have[m])
        return [{"t": t, **dict(zip("ohlcv", _sum(rows)))} for t, rows in by.items() if lo <= t <= hi]

    # the feed
    def connect(self, at, new_process=True):
        self.now = at
        if new_process:
            ing._reset_for_tests()
        ing.mark_connected()

    def minute(self, k, at=None):
        """Minute `k` of the candle ended: its bars come over the socket."""
        self.now = B0 + 60 * (k + 1) + 1 if at is None else at
        m = B0 + 60 * k
        for sym, mins in self.bars.items():
            if m in mins:
                ing.on_am(sym, {"t": m * 1000, **dict(zip("ohlcv", mins[m]))})

    def push(self, answer_at=None):
        """One push and its answer, as the flush loop does it. `answer_at`: the answer takes until then."""
        p = ing.next_payload()
        reply = bls.ingest(p)
        if answer_at is not None:
            self.now = answer_at
        ing.push_answered(p, reply)
        return reply

    def pushes(self, answer_at=None):
        """Pushes until nothing waits (a resync's fresh start is one more push)."""
        for _ in range(6):
            reply = self.push(answer_at)
            if not reply.get("resync") and not ing._has_unsent():
                return
        raise AssertionError("the forwarder never ran empty")

    # the tier
    def repair(self, sym):
        assert bls._backfill_one(sym, bls._state["epoch_ms"], bls._state["first_full_bucket_ms"] // 1000)

    def save(self):
        assert bls.save_checkpoint(force=True) is True

    def restart(self):
        """What a new bars-api process sees: empty memory, the same bars.db."""
        bls._reset_for_tests()
        self.calls.clear()
        return bls.load_checkpoint()


def _sum(rows):
    return rows[0][0], max(r[1] for r in rows), min(r[2] for r in rows), rows[-1][3], sum(r[4] for r in rows)


def _whole(w, sym, minutes=range(5)):
    return _sum([w.bars[sym][B0 + 60 * k] for k in minutes if B0 + 60 * k in w.bars[sym]])


def _stored(sym, ts=B0, tf="5"):
    return {r[0]: tuple(r[1:]) for r in sq.get_bars(sym, tf, 500)}.get(ts)


@pytest.fixture
def w(tmp_path, monkeypatch):
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    sq.bump_db_epoch()
    sq.init_db()
    monkeypatch.setenv("BARS_UNIVERSE_STREAM_ENABLED", "1")
    monkeypatch.setenv("BARS_LIVE_COVERAGE_ENABLED", "1")
    monkeypatch.delenv("BARS_LIVE_1M_ENABLED", raising=False)
    monkeypatch.setattr(bls, "LATE_REPAIR_THREAD", False)          # no repair worker outlives a test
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


def _an_hour_of_feed(w):
    """Before the release: a feed connected long ago, every ticker covered, the candle's first two minutes stored."""
    w.connect(B0 - 3000)
    w.pushes()
    bls._backfill_pass()
    for k in range(-5, 2):
        w.minute(k)
        w.pushes()
        w.now += 3
        w.pushes()                                                # (the heartbeat, every three seconds)
    assert bls._covered5 == set(w.bars) and _stored("AAA") == _whole(w, "AAA", (0, 1)), "NON-VACUITY: a running candle"


def _the_old_tier_takes_the_new_feed(w, first="AAA"):
    """The feed is replaced, the old tier process begins its epoch, repairs its first ticker and saves; then it ends."""
    w.connect(CONNECT)
    w.pushes()
    w.repair(first)
    assert bls._covered5 == {first}, "NON-VACUITY: the others still wait for their repair"
    w.save()


def test_H1_both_servers_replaced_inside_one_candle(w):
    _an_hour_of_feed(w)
    _the_old_tier_takes_the_new_feed(w)
    assert w.restart() >= 1
    for k in range(2, 7):
        w.minute(k)
        w.pushes()
        if k == 2:
            bls._backfill_pass()
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES}
    assert bls._covered5 == set(NAMES)


def test_H2_a_minute_only_the_old_process_was_given_is_asked_for_again(w):
    w.bars["THIN"] = {B0: MINUTES[0], B0 + 120: MINUTES[2]}
    _an_hour_of_feed(w)
    _the_old_tier_takes_the_new_feed(w)
    w.minute(2)                                                   # 12:23:01: the old process acknowledges it ...
    w.pushes()
    w.save()
    w.restart()                                                   # ... and is gone before THIN was repaired
    w.now += 3
    w.pushes()
    bls._backfill_pass()
    assert (B0 + 120) + 60 + LAG_S > w.now, "NON-VACUITY: the vendor's REST does not hold that minute yet"
    assert bls._state["resyncs_requested"] == 1
    assert _stored("THIN") == _whole(w, "THIN")


def test_H3_a_first_push_after_the_candles_end_is_taken_as_it_is(w):
    _an_hour_of_feed(w)
    _the_old_tier_takes_the_new_feed(w)
    for k in (2, 3):
        w.minute(k)
        w.pushes()
    w.save()
    w.restart()
    w.minute(4)                                                   # 12:25:01
    epoch = ing._epoch_ms
    w.pushes()
    bls._backfill_pass()                                          # at once: the vendor's REST lacks the last minute
    assert bls._state["resyncs_requested"] == 0 and ing._epoch_ms == epoch
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES}


def test_H4_no_resync_whose_answer_may_arrive_after_the_candles_end(w):
    _an_hour_of_feed(w)
    _the_old_tier_takes_the_new_feed(w)
    for k in (2, 3):
        w.minute(k)
        w.pushes()
    w.save()
    w.restart()
    w.now = FFB - 15
    w.pushes(answer_at=FFB + 0.5)
    w.minute(4, at=FFB + 1.5)
    w.pushes()
    bls._backfill_pass()
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES}


def test_H5_control_a_candle_that_was_over_is_taken_over_at_once(w):
    _an_hour_of_feed(w)
    _the_old_tier_takes_the_new_feed(w)
    bls._backfill_pass()
    for k in range(2, 6):
        w.minute(k)
        w.pushes()
    w.save()
    assert w.restart() == 2
    w.minute(6)
    w.pushes()
    assert bls._covered5 == set(NAMES) and w.calls == [] and bls._state["resyncs_requested"] == 0
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES}
    assert _stored("AAA", FFB) == _whole(w, "AAA", (5, 6))


def _a_quiet_night(w):
    """Nothing trades once the feed's new socket is there, and every ticker is covered."""
    for s in NAMES:
        w.bars[s] = {B0 + 60 * k: MINUTES[k] for k in range(-5, 2)}
    _an_hour_of_feed(w)
    _the_old_tier_takes_the_new_feed(w)
    bls._backfill_pass()


def test_H6_a_night_without_a_trade_is_taken_over_too(w):
    _a_quiet_night(w)
    for s in (61, 64):
        w.now = FFB + s
        w.pushes()
    w.save()
    assert w.restart() == 2
    w.now += 3
    w.pushes()
    assert bls._covered5 == set(NAMES) and w.calls == []


def test_H7_one_push_does_not_prove_it_over(w):
    for s in NAMES:
        w.bars[s] = {B0 + 60 * k: MINUTES[k] for k in range(-5, 5)}   # the evening's last candle: nothing after it
    _an_hour_of_feed(w)
    _the_old_tier_takes_the_new_feed(w)
    bls._backfill_pass()
    w.minute(2)
    old = ing.next_payload()                                      # built at 12:23:01 ...
    ing.push_failed(old)                                          # ... and not answered for minutes
    w.minute(3)
    w.minute(4)
    w.now = FFB + 61
    w.push()                                                      # it arrives now, as it was built
    w.save()
    w.restart()
    w.now += 1
    w.pushes()
    bls._backfill_pass()
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES}


def test_H8_pushes_in_the_seconds_after_the_end_prove_nothing(w):
    for s in NAMES:
        w.bars[s] = {B0 + 60 * k: MINUTES[k] for k in range(-5, 5)}
    _an_hour_of_feed(w)
    _the_old_tier_takes_the_new_feed(w)
    bls._backfill_pass()
    for k in (2, 3):
        w.minute(k)
        w.pushes()
    for s in (1, 4):
        w.now = FFB + s
        w.pushes()
    w.save()
    w.restart()
    w.minute(4, at=FFB + 6)                                       # a slow moment: the last minute's bars come only now
    w.pushes()
    bls._backfill_pass()
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES}


def test_H9_nothing_acknowledged_nothing_missed(w):
    _an_hour_of_feed(w)
    w.connect(CONNECT)
    p = ing.next_payload()
    bls.ingest(p)                                                 # applied; its answer never arrives
    ing.push_failed(p)
    w.repair("AAA")
    w.save()
    w.restart()
    for k in range(2, 6):
        w.minute(k)
        w.pushes()
        if k == 2:
            bls._backfill_pass()
    assert bls._state["resyncs_requested"] == 0
    assert {s: _stored(s) for s in NAMES} == {s: _whole(w, s) for s in NAMES}


def test_H10_without_any_minute_so_far_never_all_the_days_are_read_again(w, monkeypatch):
    for s in NAMES:
        w.bars[s] = {B0 + 60 * k: MINUTES[k] for k in range(-5, 2)}
    w.connect(CONNECT)                                            # a new database: no epoch before this one
    w.pushes()
    bls._backfill_pass()
    assert ("AAA", 5) in w.calls, "NON-VACUITY: the first repair reads every day of it"
    assert bls._state["watermark_ms"] is None
    w.save()
    w.restart()
    w.now += 3
    w.pushes()
    spans = []
    monkeypatch.setattr(bls, "_fetch", lambda sym, mult, frm, to: spans.append((sym, mult, frm, to)) or w.fetch(sym, mult, frm, to))
    bls._backfill_pass()
    # the candle's minutes, and one call from the newest candle stored before it on (12:15)
    assert sorted(w.calls) == [("AAA", 1), ("AAA", 5), ("BBB", 1), ("BBB", 5)]
    assert {s[2:] for s in spans if s[1] == 5} == {((B0 - 300) * 1000, B0 * 1000 - 1)}
    assert bls._state["backfill_full"] == 0 and bls._covered5 == set(NAMES)


def test_H11_taken_over_and_replaced_again_at_once(w):
    _a_quiet_night(w)
    for s in (61, 64):
        w.now = FFB + s
        w.pushes()
    w.save()
    for _ in range(2):
        assert w.restart() == 2
        w.now += 3
        w.pushes()                                                # one push in this process, then it is saved and replaced
        w.save()
        assert bls._covered5 == set(NAMES) and w.calls == []


def test_H12_control_the_minutes_of_a_1m_chart(w, monkeypatch):
    monkeypatch.setenv("BARS_LIVE_1M_ENABLED", "1")
    _an_hour_of_feed(w)
    w.connect(CONNECT)
    w.pushes()
    w.repair("AAA")
    assert bls._repair1_one("AAA", bls._state["epoch_ms"])
    assert bls._covered1 == {"AAA"}
    w.save()
    w.restart()
    w.minute(2)
    w.pushes()
    assert "AAA" in bls._recover1 or "AAA" in bls._covered1
    assert bls._repair1_one("AAA", bls._state["epoch_ms"])
    for k in range(3, 7):
        w.minute(k)
        w.pushes()
    assert bls._covered1 == {"AAA"}
    assert {k: _stored("AAA", B0 + 60 * k, "1") for k in range(7)} == {k: MINUTES[k] for k in range(7)}


def _the_vendor_is_silent(w, monkeypatch, frm, to):
    """From `frm` to `to` its REST knows no minute that ended after `frm`; it answers all the same."""
    def fetch(sym, mult, a, b):
        known = w.bars
        if w.now < to:
            w.bars = {s: {m: r for m, r in mins.items() if m + 60 <= frm} for s, mins in known.items()}
        try:
            return w.fetch(sym, mult, a, b)
        finally:
            w.bars = known
    monkeypatch.setattr(bls, "_fetch", fetch)


@pytest.mark.parametrize("replaced", ["nobody", "before the next socket", "in the middle of its repair"])
def test_H13_a_vendor_that_was_silent_while_both_were_replaced(w, monkeypatch, replaced):
    """No minute comes from 12:22 on, and REST has none of them either. Both servers are replaced at 12:33 (a release, or somebody
    who sees the charts stand still), so neither knows a newest minute. The repair gets an answer without them and the tickers count
    as covered. At 12:40 the vendor is back with all of it, and a new socket comes up before its first minute: 12:20 and 12:25 lie
    before the candle 12:33 is in, where that repair seemed to have left nothing open."""
    for s in NAMES:
        w.bars[s].update({B0 + 60 * k: (*(round(p + k / 100, 2) for p in (103, 103.5, 102.5, 103.1)), 1000 + k) for k in range(7, 20)})
    _an_hour_of_feed(w)                                           # (... to 12:21)
    _the_vendor_is_silent(w, monkeypatch, B0 + 120, B0 + 1200)
    w.save()
    w.connect(B0 + 780)
    w.restart()
    w.pushes()
    bls._backfill_pass()
    assert bls._covered5 == set(NAMES) and bls._state["watermark_ms"] is None, "NON-VACUITY: covered, and no minute known"
    assert _stored("AAA") == _whole(w, "AAA", (0, 1)) and _stored("AAA", B0 + 300) is None, "NON-VACUITY: the hole"
    if replaced == "before the next socket":
        w.save()
        w.restart()
    w.connect(B0 + 1230, new_process=False)                       # 12:40:30
    w.pushes()
    if replaced == "in the middle of its repair":
        w.repair("AAA")
        w.save()
        w.restart()
        w.now += 3
        w.pushes()
    w.calls.clear()
    bls._backfill_pass()
    assert {(s, k): _stored(s, B0 + 60 * k) for s in NAMES for k in (0, 5, 10, 15)} == {
        (s, k): _whole(w, s, range(k, k + 5)) for s in NAMES for k in (0, 5, 10, 15)}
    assert bls._state["backfill_full"] == 0 and w.calls.count(("BBB", 5)) == 1, "one call a ticker, never all its days"
    assert bls._gap_from == {} and bls._gap_unseen == set()
