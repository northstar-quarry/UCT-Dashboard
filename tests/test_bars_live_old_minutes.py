"""What an old socket sent, and what a repair stored too early, give way to what is known since (#7164's review, 2027-01-01).

  O1  two new connections within one candle: the first repair stored the running minute in part (the vendor's REST shows it so); the
      second one has it whole and writes the candle. The stored close is none of the minutes' own, but it is an older look at them
  O2  the same where the second connection comes after the candle's end
  O3  control: the stored candle has a minute the answer lacks, and late prints made the other minutes larger: it stays
  O4  the minutes before 20:00 ET, put right by the evening's settle, stay so after a new connection in the night (the process
      still holds what the old socket sent: no newer minute has pushed it out)
  O5  the same where somebody opens the 1m chart for the first time after the evening's new connection
  O6  control: a minute only the old socket sent, which the vendor does not have yet, is written into a 1m chart opened then
  O7  the limit of O1's rule: a whole minute that is stored gives way to a part of it where late prints made the others larger. Only until
      the minute's own second asking
  O8  a minute the old socket sent and whose every trade was taken back since: not in a 1m chart opened later
  O9  the same in a 5m candle that was put right meanwhile: it stays right
  O10 a new connection in the night finds no minute of the day: nothing is asked for but the gap, nothing of the day is written
  O11 a finished minute a chart's answer stored in part is replaced at once by a repair's answer that has more of it
  O12 a minute found at its second asking is written into an open 1m chart, and nothing else the old socket sent
  O13 control: a minute of the last five that the vendor should have and has not is written as the old socket sent it
  O14 the rule of O1 to O3 and O7 by itself
  O15 a stored minute with an empty field keeps no repair from ending
  O16 a minute from before the gap, put right since, stays so when its 1m chart is repaired
  O17 a minute found at its second asking while the first repair of a 1m chart writes is in that chart
  O18 a minute the new socket sends while that repair waits for the vendor is in it too
  O19 the vendor's 5m candle closes at a price none of its minutes has: that alone does not have the whole candle asked for again
  O20 a print reported 20 s after its minute's end, then a new socket: the vendor's answer, less than 45 s after that end and so no last
      word, lacks nothing of what was sent and has that print. It is taken, in the 5m and in the 1m candle
  O21 control: the vendor's bar has more volume, but not the minute's last trades yet (another close): what was sent stays, also where
      those trades are no high and no low, so that the close alone tells
  O22 O16 with a minute that is pushed while the 1m repair writes: nothing of before the gap comes back with it
  O23 control: the vendor's bar closes the same and lacks shares that were sent: what was sent stays
Made-up trades and prices. Of the first six O1, O2, O4 and O5 are red without the cure, O3 and O6 are green with and without it."""
from __future__ import annotations

import time
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch as bf
from api.services import bars_live_ingest as ing
from api.services import bars_live_store as bls
from api.services import bars_sqlite as sq

_ET = ZoneInfo("America/New_York")
B0 = int(datetime(2026, 11, 11, 12, 20, tzinfo=_ET).timestamp())
NIGHT = int(datetime(2026, 11, 11, 20, 0, tzinfo=_ET).timestamp())
LAG_S = 4


class World:
    """Trades (second, price, shares); the vendor's REST shows what was traded until LAG_S ago, so also a minute in part."""

    def __init__(self):
        self.now, self.trades, self.gone = 0.0, [], {}      # (gone: a trade the vendor takes back -> when)
        self.hide = {}                                      # minute -> the vendor shows it only from then on

    def bar(self, lo, secs, x):
        t = [(a, p, n) for a, p, n in self.trades if lo <= a < lo + secs and a <= x and self.gone.get(a, 9e12) > x
             and self.hide.get(a // 60 * 60, 0) <= x]
        return (t[0][1], max(p for _a, p, _n in t), min(p for _a, p, _n in t), t[-1][1], sum(n for _a, _p, n in t)) if t else None

    def fetch(self, sym, mult, frm, to):
        st, x = 60 * mult, self.now - LAG_S
        lo = frm / 1000 if isinstance(frm, int) else self.trades[0][0]
        hi = to / 1000 if isinstance(to, int) else x
        return [{"t": b, **dict(zip("ohlcv", r))} for b in range(int(lo // st) * st, int(min(hi, x)) + 1, st)
                if b >= lo and (r := self.bar(b, st, x))]

    def sent(self, m):
        """The socket's bar of minute `m`, a second after its end."""
        self.now = m + 61.0
        ing.on_am("AAA", {"t": m * 1000, **dict(zip("ohlcv", self.bar(m, 60, self.now)))})
        self.pushes()

    def pushes(self):
        for _ in range(6):
            p = ing.next_payload()
            if p is None:
                return
            ing.push_answered(p, bls.ingest(p))
            if not ing._has_unsent():
                return

    def connect(self, at):
        self.now = float(at)
        ing.mark_connected()
        self.pushes()

    def repair(self, at, one=False):
        self.now = float(at)
        ep = bls._state["epoch_ms"]
        assert bls._backfill_one("AAA", ep, bls._state["first_full_bucket_ms"] // 1000)
        if one:
            assert bls._repair1_one("AAA", ep)


def _stored(ts, tf="5"):
    return {r[0]: tuple(r[1:]) for r in sq.get_bars("AAA", tf, 800)}.get(ts)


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
    monkeypatch.setattr(bls, "_universe", lambda: ["AAA"])
    monkeypatch.setattr(bf, "market_published_through", lambda now=None: (world.now - LAG_S) // 60 * 60)
    ing._reset_for_tests()
    bls._reset_for_tests()
    yield world
    sq._conn().close()
    ing._reset_for_tests()
    bls._reset_for_tests()


def _rising(w, lo, hi):
    """A trade of 100 shares every five seconds, each a cent above the last one: no two minutes close at the same price."""
    w.trades = [(t, round(100 + (t - B0) / 500, 2), 100) for t in range(lo, hi, 5)]


@pytest.mark.parametrize("minutes, first, second", [(1, 95, 125), (4, 275, 305)], ids=["O1", "O2"])
def test_a_second_repair_writes_over_the_half_minute_of_the_first(w, minutes, first, second):
    _rising(w, B0 - 900, B0 + 600)
    w.connect(B0 - 890)
    w.repair(B0 - 885)
    for k in range(-14, minutes):
        w.sent(B0 + 60 * k)
    w.connect(B0 + first)
    w.repair(B0 + first + 3)
    half = _stored(B0)
    assert half == w.bar(B0, 300, B0 + first + 3 - LAG_S)           # (the running minute in part)
    w.connect(B0 + second)
    w.repair(B0 + second + 6)
    assert _stored(B0) == w.bar(B0, 300, B0 + second + 6 - LAG_S) and _stored(B0)[4] > half[4]


def test_O3_a_candle_with_a_minute_the_answer_lacks_stays(w):
    _rising(w, B0 - 900, B0 + 600)
    # (its last minute lies inside the range of the others: only its close tells that it is there)
    w.trades = [(t, 100.3 if B0 + 240 <= t < B0 + 300 else p, n) for t, p, n in w.trades]
    w.connect(B0 - 890)
    w.repair(B0 - 885)
    for k in range(-14, 5):
        w.sent(B0 + 60 * k)
    whole = _stored(B0)
    w.trades += [(B0 + 30.5, 100.06, 5000)]                         # late prints, in a minute the vendor shows
    w.trades.sort()
    w.hide[B0 + 240] = B0 + 320                                     # its last one the vendor does not show yet
    bls.save_checkpoint(force=True)                                 # both servers are replaced: nobody here was sent that minute
    bls._reset_for_tests()
    bls.load_checkpoint()
    ing._reset_for_tests()
    w.connect(B0 + 302)
    w.repair(B0 + 306)
    assert _stored(B0) == whole


def test_O7_a_part_of_a_minute_for_its_second_asking_only(w, monkeypatch):
    _rising(w, B0 - 900, B0 + 600)
    # (12:24 lies inside the range of the others, and closes 0.10 lower in its last 15 seconds)
    w.trades = [(t, (100.3 if t < B0 + 285 else 100.2) if B0 + 240 <= t < B0 + 300 else p, n) for t, p, n in w.trades]
    w.connect(B0 - 890)
    w.repair(B0 - 885)
    for k in range(-14, 5):
        w.sent(B0 + 60 * k)
    whole = _stored(B0)
    w.trades += [(B0 + 30.5, 100.06, 5000)]
    w.trades.sort()
    bls.save_checkpoint(force=True)
    bls._reset_for_tests()
    bls.load_checkpoint()
    ing._reset_for_tests()
    monkeypatch.setitem(globals(), "LAG_S", 25)                     # at 12:25:06 the vendor shows 12:24 until 12:24:41
    w.connect(B0 + 302)
    w.repair(B0 + 306)
    part = _stored(B0)
    assert part == w.bar(B0, 300, B0 + 281) and (part[3], whole[3]) == (100.3, 100.2) and part[4] > whole[4]
    bls._backfill_wakeup.clear()                                    # (the repair it was set for is done)
    w.now = B0 + 346.0
    assert bls._read_again()["found"] == 1
    assert _stored(B0) == w.bar(B0, 300, B0 + 321) and _stored(B0)[3] == whole[3]


def _evening(w, one, second=1256):
    """19:30 to 20:00 ET over one socket; a false print in 19:57 that the vendor takes back at 20:04; the settle at 21:00."""
    bad = NIGHT - 180
    w.trades = [(t, 100.0 + (t // 5 % 3) / 100, 100) for t in range(NIGHT - 1800, NIGHT, 5)] + [(bad + 31, 97.0, 200)]
    w.trades.sort()
    w.gone[bad + 31] = NIGHT + 240
    w.connect(NIGHT - 1790)
    w.repair(NIGHT - 1785, one)
    for m in range(NIGHT - 1740, NIGHT, 60):
        w.sent(m)
    w.connect(NIGHT + second)                                       # (20:20:56 ET, as on three evenings in a row)
    w.repair(NIGHT + second + 4, one)
    w.now = NIGHT + 3600.0
    with sq.provider_check(w.now):
        sq.put_bars("AAA", "1", w.fetch("AAA", 1, (NIGHT - 1800) * 1000, NIGHT * 1000))
    right = w.bar(bad, 60, w.now)
    assert _stored(bad, "1") == right and right[2] == 100.0
    return bad, right


def test_O4_the_evenings_settled_minutes_stay_after_a_new_connection_in_the_night(w):
    bad, right = _evening(w, one=True)
    w.connect(NIGHT + 5 * 3600)
    w.repair(NIGHT + 5 * 3600 + 4, one=True)
    assert _stored(bad, "1") == right


@pytest.mark.parametrize("second", [1256, 180])
def test_O5_they_stay_where_a_1m_chart_is_opened_for_the_first_time(w, second):
    """(`second` 180: 20:03 ET, before the print was taken back, and so soon that the process still holds those minutes)"""
    bad, right = _evening(w, False, second)
    assert ("AAA" in (bls._recent1.get(bad) or ())) is (second == 180), "NON-VACUITY"
    w.now = NIGHT + 5 * 3600.0
    assert bls._repair1_one("AAA", bls._state["epoch_ms"])
    assert _stored(bad, "1") == right


def test_O6_a_minute_the_vendor_does_not_have_yet_is_written_from_the_old_socket(w):
    _rising(w, B0 - 900, B0 + 600)
    w.connect(B0 - 890)
    w.repair(B0 - 885)
    for k in range(-14, 2):
        w.sent(B0 + 60 * k)
    w.hide[B0 + 60] = B0 + 150                                      # 12:21: the socket sent it, the vendor shows it only at 12:22:30
    w.connect(B0 + 122)
    w.repair(B0 + 126, one=True)
    assert _stored(B0 + 60, "1") == w.bar(B0 + 60, 60, B0 + 600)


def _taken_back(w):
    """12:08 had one trade only, a false one of 97.00, and the socket sent it; at 12:10 the vendor takes it back. 12:09 to 12:17 as they were."""
    _rising(w, B0 - 900, B0 + 600)
    bad = B0 - 720
    w.trades = [t for t in w.trades if not bad <= t[0] < bad + 60] + [(bad + 31, 97.0, 200)]
    w.trades.sort()
    w.gone[bad + 31] = B0 - 600
    w.connect(B0 - 890)
    w.repair(B0 - 885)
    for k in range(-14, -2):
        w.sent(B0 + 60 * k)
    assert _stored(B0 - 900)[2] == 97.0 and bls._recent1[bad]["AAA"][3] == 97.0, "NON-VACUITY"
    return bad


def test_O8_a_minute_taken_back_as_a_whole_is_not_in_a_1m_chart(w):
    bad = _taken_back(w)
    w.connect(B0 - 100)
    w.repair(B0 - 96, one=True)
    assert "AAA" in bls._recent1[bad], "NON-VACUITY"
    assert _stored(bad, "1") is None and _stored(B0 - 180, "1") == w.bar(B0 - 180, 60, B0)


def test_O9_a_5m_candle_put_right_since_stays_right(w):
    _taken_back(w)
    w.now = B0 - 130.0
    right = w.bar(B0 - 900, 300, w.now)
    bls._write_rows("5", [("AAA", B0 - 900, *right)])               # (as a chart's answer or a settle does)
    assert _stored(B0 - 900) == right and right[2] > 98, "NON-VACUITY"
    w.connect(B0 - 100)
    w.repair(B0 - 96)
    assert _stored(B0 - 900) == right


def test_O10_the_night_finds_no_minute_of_the_day(w, monkeypatch):
    bad, _right = _evening(w, True, 180)
    five = bad // 300 * 300
    bls._write_rows("5", [("AAA", five, *w.bar(five, 300, w.now))])  # (the settle's 5m: without the false print)
    assert "AAA" in bls._recent1[bad] and _stored(five)[2] == 100.0, "NON-VACUITY"
    asked, day = [], [r for r in sq.get_bars("AAA", "5", 800)]
    monkeypatch.setattr(bls, "_fetch", lambda *a: asked.append(a) or w.fetch(*a))
    w.connect(NIGHT + 5 * 3600)
    assert not any(bls._recent1.values()) and bls._recent1_meta["n"] == 0
    w.repair(NIGHT + 5 * 3600 + 4)
    assert [a[1] for a in asked] == [5, 1] and [r for r in sq.get_bars("AAA", "5", 800)] == day


def test_O11_more_of_a_finished_minute_is_written_at_once(w):
    _rising(w, B0 - 900, B0 + 600)
    w.connect(B0 - 890)
    w.repair(B0 - 885)
    for k in range(-14, -1):
        w.sent(B0 + 60 * k)
    w.connect(B0 + 2)                                               # (12:19 was sent to nobody)
    w.now = B0 + 3.0
    sq.put_bars("AAA", "1", [{"t": B0 - 60, **dict(zip("ohlcv", w.bar(B0 - 60, 60, B0 - 20)))}])
    w.repair(B0 + 6, one=True)
    assert _stored(B0 - 60, "1") == w.bar(B0 - 60, 60, B0) and ("AAA", B0 - 60) in bls._again_at


def test_O12_only_the_minute_found_is_written_into_an_open_1m_chart(w):
    """12:08 had a false print of 97.00 among others, taken back since, and the stored 1m bar was put right. 12:18 reached another ticker, not this
    one, before the connection broke; the vendor has it half a minute later."""
    _rising(w, B0 - 900, B0 + 600)
    bad = B0 - 720
    w.trades = sorted([*w.trades, (bad + 31, 97.0, 200)])
    w.gone[bad + 31] = B0 - 600
    w.connect(B0 - 890)
    w.repair(B0 - 885, one=True)
    for k in range(-14, -2):
        w.sent(B0 + 60 * k)
    ing.on_am("BBB", {"t": (B0 - 120) * 1000, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1})
    w.pushes()
    right = w.bar(bad, 60, B0)
    bls._write_rows("1", [("AAA", bad, *right)])
    assert bls._recent1[bad]["AAA"][2] == 97.0 and _stored(bad, "1") == right, "NON-VACUITY"
    w.hide[B0 - 120] = B0 - 30
    w.connect(B0 - 57)
    w.repair(B0 - 53, one=True)
    assert bls._recent1_meta["before"] == B0 - 120 and _stored(B0 - 120, "1") is None, "NON-VACUITY"
    bls._backfill_wakeup.clear()
    w.now = B0 - 14.0
    assert bls._read_again()["found"] == 1
    assert _stored(B0 - 120, "1") == w.bar(B0 - 120, 60, B0) and _stored(bad, "1") == right


def test_O13_a_minute_the_vendor_is_late_with_is_written_as_it_was_sent(w):
    _rising(w, B0 - 900, B0 + 600)
    w.connect(B0 - 890)
    w.repair(B0 - 885)
    for k in range(-14, -1):
        w.sent(B0 + 60 * k)
    w.hide[B0 - 120] = B0 + 200                                     # (one of its machines: the market's 12:18 is out)
    w.connect(B0 + 2)
    w.repair(B0 + 6, one=True)
    assert ("AAA", B0 - 120) not in bls._again_at, "NON-VACUITY"
    assert _stored(B0 - 120, "1") == w.bar(B0 - 120, 60, B0 + 600)


def test_O14_has_it_more():
    a, b = (100.0, 101.0, 99.0, 100.2, 300), (100.2, 100.4, 100.1, 100.3, 200)
    mins, late = {B0: a, B0 + 60: b}, [B0 + 60]
    assert bls._has_more((B0, 100.0, 101.0, 99.0, 100.1, 400), B0, mins, late) is False, "an older look: every late one is there, and more"
    assert bls._has_more((B0, 100.0, 101.0, 99.0, 100.1, 500), B0, mins, late) is True, "as much was traded, and another close"
    assert bls._has_more((B0, 100.0, 101.0, 99.0, 100.1, 400), B0, {B0: (*a[:4], 450)}, late) is True, "the late one is not there"
    assert bls._has_more((B0, 100.0, 101.0, 99.0, 100.1, 400), B0, {B0: (*a[:4], 450)}) is False, "none is late"
    assert bls._has_more((B0, 100.0, 101.1, 99.0, 100.1, 400), B0, mins, late) is True, "its high is none of theirs"


def test_O15_a_stored_minute_with_an_empty_field(w):
    _rising(w, B0 - 900, B0 + 600)
    w.connect(B0 + 2)
    w.now = B0 + 3.0
    sq.put_bars("AAA", "1", [{"t": B0 - 60, **dict(zip("ohlcv", w.bar(B0 - 60, 60, B0 - 20)))}])
    with sq._WRITE_LOCK:
        sq._conn().execute("UPDATE ohlcv SET v=NULL WHERE ticker='AAA' AND tf='1'")
        sq._conn().commit()
    w.repair(B0 + 6, one=True)
    assert _stored(B0 - 60, "1") == w.bar(B0 - 60, 60, B0)


def test_O16_a_minute_from_before_the_gap_stays_as_it_was_put_right(w):
    """12:19 had a false print of 97.00 among others; the vendor took it back at 12:21, and the stored 1m bar was put right. The feed stops after
    12:22 and is back at 12:23:57: what the repair asks for begins at 12:20."""
    _rising(w, B0 - 900, B0 + 600)
    bad = B0 - 60
    w.trades = sorted([*w.trades, (bad + 31, 97.0, 200)])
    w.gone[bad + 31] = B0 + 60
    w.connect(B0 - 890)
    w.repair(B0 - 885, one=True)
    for k in range(-14, 3):
        w.sent(B0 + 60 * k)
    right = w.bar(bad, 60, B0 + 180)
    bls._write_rows("1", [("AAA", bad, *right)])
    w.connect(B0 + 237)
    w.repair(B0 + 243, one=True)
    assert bls._recent1[bad]["AAA"][2] == 97.0 and right[2] > 98, "NON-VACUITY"
    assert _stored(bad, "1") == right


def _a_minute_not_sent(w):
    """12:18 reached another ticker, not this one, before the connection broke, and the vendor has it half a minute late. No 1m chart is open."""
    _rising(w, B0 - 900, B0 + 600)
    w.connect(B0 - 890)
    w.repair(B0 - 885)
    for k in range(-14, -2):
        w.sent(B0 + 60 * k)
    ing.on_am("BBB", {"t": (B0 - 120) * 1000, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1})
    w.pushes()
    w.hide[B0 - 120] = B0 - 30
    w.connect(B0 - 57)
    w.repair(B0 - 53)
    assert bls._recent1_meta["before"] == B0 - 120 and ("AAA", B0 - 120) in bls._again_at, "NON-VACUITY"


def test_O17_a_minute_found_while_the_first_1m_repair_writes(w, monkeypatch):
    _a_minute_not_sent(w)
    found, write = [], bls._write_rows

    def writes(tf, rows):
        if tf == "1" and not found:
            assert B0 - 120 not in [r[1] for r in rows], "NON-VACUITY"
            w.now = B0 - 14.0
            bls._backfill_wakeup.clear()
            found.append(bls._read_again()["found"])
        return write(tf, rows)
    monkeypatch.setattr(bls, "_write_rows", writes)
    w.now = B0 - 33.0                                               # (somebody opens the 1m chart)
    assert bls._repair1_one("AAA", bls._state["epoch_ms"])
    assert found == [1] and _stored(B0 - 120, "1") == w.bar(B0 - 120, 60, B0)


def test_O18_a_minute_sent_while_the_first_1m_repair_waits_for_the_vendor(w, monkeypatch):
    _a_minute_not_sent(w)

    def slow(*a):
        bars = w.fetch(*a)
        if a[1] == 1 and not bls._recent1.get(B0 - 60):
            w.sent(B0 - 60)                                         # 12:19, over the new socket, at 12:20:01
        return bars
    monkeypatch.setattr(bls, "_fetch", slow)
    w.now = B0 - 5.0
    assert bls._repair1_one("AAA", bls._state["epoch_ms"])
    assert w.now == B0 + 1.0, "NON-VACUITY"
    assert [_stored(m, "1") for m in (B0 - 120, B0 - 60)] == [w.bar(m, 60, B0 + 60) for m in (B0 - 120, B0 - 60)]


def test_O19_a_close_of_its_own_is_no_sign_of_a_late_machine(w, monkeypatch):
    """12:19 had one trade, of one share. The vendor's 5m candle of 12:15 has it, its minutes, asked for right after it, do not."""
    _rising(w, B0 - 900, B0 + 600)
    w.trades = sorted([t for t in w.trades if not B0 - 60 <= t[0] < B0] + [(B0 - 31, 99.6, 1)])
    w.connect(B0 - 890)
    w.repair(B0 - 885)
    for k in range(-14, -1):
        w.sent(B0 + 60 * k)
    asked = []

    def without(*a):
        asked.append(a[1:])
        return [b for b in w.fetch(*a) if a[1] != 1 or b["t"] != B0 - 60 or len(asked) > 2]
    monkeypatch.setattr(bls, "_fetch", without)
    w.connect(B0 + 2)
    w.repair(B0 + 6)
    assert [a[0] for a in asked] == [5, 1] and _stored(B0 - 300)[3] != 99.6, "NON-VACUITY"
    w.now = B0 + 46.0
    bls._backfill_wakeup.clear()
    assert bls._read_again()["found"] == 1
    of_it = [x for x in asked[2:] if x[1] >= (B0 - 300) * 1000]     # (12:04, which ended before the first connection, is asked for as well)
    assert of_it == [(1, (B0 - 60) * 1000, B0 * 1000 - 1)], "the minute alone"
    assert _stored(B0 - 300) == w.bar(B0 - 300, 300, B0 + 60) and _stored(B0 - 300)[3] == 99.6


def _a_late_print(w, monkeypatch, rest=(), shares=5000, at=()):
    """5,000 shares at 12:20:31, reported at 12:21:20, after the socket's bar. `rest`: trades the vendor's REST shows only from 12:22:10
    on, `at`: their prices, if not the rising ones."""
    def bar(lo, secs, x, asked=False):
        t = [(a, p, n) for a, p, n in w.trades if lo <= a < lo + secs and a <= x and not (a == B0 + 31.5 and x < B0 + 80)
             and not (asked and a in rest and x < B0 + 130)]
        return (t[0][1], max(p for _a, p, _n in t), min(p for _a, p, _n in t), t[-1][1], sum(n for _a, _p, n in t)) if t else None
    plain = w.fetch

    def fetch(*a):
        w.bar = lambda lo, secs, x: bar(lo, secs, x, asked=True)
        try:
            return plain(*a)
        finally:
            w.bar = bar
    w.bar = bar
    monkeypatch.setattr(bls, "_fetch", fetch)
    _rising(w, B0 - 900, B0 + 600)
    w.trades = [(a, dict(zip(rest, at)).get(a, p), n) for a, p, n in w.trades]
    w.trades = sorted([*w.trades, *([(B0 + 31.5, 100.06, shares)] if shares else [])])
    w.connect(B0 - 890)
    w.repair(B0 - 885, one=True)
    for k in range(-14, 1):
        w.sent(B0 + 60 * k)
    assert _stored(B0, "1")[4] == 1200, "NON-VACUITY: it was sent without that print"
    sent = _stored(B0, "1")
    w.connect(B0 + 90)
    w.repair(B0 + 96, one=True)
    return sent


def test_O20_a_late_print_the_vendor_has_by_then_is_taken(w, monkeypatch):
    _a_late_print(w, monkeypatch)
    for k in range(1, 5):
        w.sent(B0 + 60 * k)
    assert _stored(B0, "1") == w.bar(B0, 60, B0 + 900) and _stored(B0, "1")[4] == 6200
    assert _stored(B0) == w.bar(B0, 300, B0 + 900)


@pytest.mark.parametrize("at", [(), (100.03, 100.04)], ids=["the last trade is the high", "only the close tells"])
def test_O21_a_bar_without_the_minutes_last_trades_is_not(w, monkeypatch, at):
    sent = _a_late_print(w, monkeypatch, rest=(B0 + 50, B0 + 55), at=at)
    early = w.bar(B0, 60, B0 + 92, asked=True)
    assert early[4] == 6000 and early[3] != sent[3] and (early[:3] == sent[:3]) is bool(at), "NON-VACUITY"
    assert w.bar(B0, 60, B0 + 92)[4] == 6200 and _stored(B0, "1") == sent
    for k in range(1, 5):
        w.sent(B0 + 60 * k)
    assert _stored(B0)[:4] == w.bar(B0, 300, B0 + 900)[:4]


def test_O22_a_push_while_the_1m_repair_writes_brings_nothing_old_back(w, monkeypatch):
    _rising(w, B0 - 900, B0 + 600)
    bad = B0 - 60
    w.trades = sorted([*w.trades, (bad + 31, 97.0, 200)])
    w.gone[bad + 31] = B0 + 60
    w.connect(B0 - 890)
    w.repair(B0 - 885, one=True)
    for k in range(-14, 3):
        w.sent(B0 + 60 * k)
    right = w.bar(bad, 60, B0 + 180)
    bls._write_rows("1", [("AAA", bad, *right)])
    w.connect(B0 + 237)
    w.repair(B0 + 243)
    pushed, write = [], bls._write_rows

    def writes(tf, rows):
        if tf == "1" and not pushed:
            pushed.append(1)
            with bls._lock:                                         # (12:23, as its push leaves it: here, and not yet in the store)
                bls._remember1_locked("AAA", B0 + 180, w.bar(B0 + 180, 60, B0 + 243))
                bls._m1_ver["AAA"] = bls._m1_ver.get("AAA", 0) + 1
        return write(tf, rows)
    monkeypatch.setattr(bls, "_write_rows", writes)
    assert bls._repair1_one("AAA", bls._state["epoch_ms"])
    assert pushed and _stored(B0 + 180, "1") == w.bar(B0 + 180, 60, B0 + 243), "NON-VACUITY: written once more"
    assert bls._recent1[bad]["AAA"][2] == 97.0 and _stored(bad, "1") == right


def test_O23_a_bar_that_closes_the_same_and_lacks_shares_is_not(w, monkeypatch):
    sent = _a_late_print(w, monkeypatch, rest=(B0 + 30,), shares=0)
    early = w.bar(B0, 60, B0 + 92, asked=True)
    assert early[4] == 1100 and early[3] == sent[3], "NON-VACUITY"
    assert _stored(B0, "1") == sent
    for k in range(1, 5):
        w.sent(B0 + 60 * k)
    assert _stored(B0) == w.bar(B0, 300, B0 + 900)
