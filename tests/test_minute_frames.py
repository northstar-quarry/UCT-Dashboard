"""Universe minute frames: the codec, the publisher, the flag-off rail and the fixtures the browser
and the edge are pinned to. See api/services/minute_frames.py (format) and
api/services/minute_frame_publisher.py (publisher)."""
from __future__ import annotations

import asyncio
import gzip
import json
import math
import os
import random
import struct
from pathlib import Path

import pytest

from api.services import bars_live_ingest
from api.services import minute_frame_publisher as mfp
from api.services import minute_frames as mf
from tests import minute_frames_fixture as fx

ROOT = Path(__file__).resolve().parent.parent


# ── codec: exact round trip ──────────────────────────────────────────────────────

def _roundtrip(rows, with_av=False, **kw):
    m = kw.pop("minute", 29_000_000)
    raw = mf.encode_frame(day=20261118, seq=10, prev_seq=9, epoch=1, minute=m,
                          blocks=[(m, mf.KIND_ONTIME, rows)], with_av=with_av, **kw)
    return mf.decode_frame(mf.gzip_bytes(raw))["blocks"][0]["rows"]


def _same_bits(a, b):
    return struct.pack("<d", a) == struct.pack("<d", b)


def test_round_trip_is_bit_exact_for_decimal_prices_and_volumes():
    rnd = random.Random(5)
    rows = {}
    for i in range(3000):
        dec = rnd.choice((0, 1, 2, 2, 2, 3, 4, 6))
        base = rnd.choice((0.0001, 0.5, 3, 47, 312, 4100, 712000))
        def p():
            return float(f"{base * (1 + rnd.uniform(-0.02, 0.02)):.{dec}f}") or 0.01
        vol = float(f"{rnd.uniform(0, 5e6):.{rnd.choice((0, 0, 0, 6))}f}")
        rows[f"S{i:05d}"] = (p(), p(), p(), p(), vol)
    back = _roundtrip(rows)
    assert back.keys() == rows.keys()
    for s, r in rows.items():
        assert all(_same_bits(a, b) for a, b in zip(r, back[s])), (s, r, back[s])


def test_values_no_scale_can_hold_travel_as_float64_and_still_round_trip():
    awkward = [0.1 + 0.2, 1.0 / 3.0, math.pi, 1e-12, 123456789.123456789, 2.0 ** 60, -0.5]
    rows = {f"X{i}": (x, x, x, x, abs(x)) for i, x in enumerate(awkward)}
    back = _roundtrip(rows)
    for s, r in rows.items():
        assert all(_same_bits(a, b) for a, b in zip(r, back[s])), (s, r, back[s])
    assert mf.price_scale([0.1 + 0.2]) == mf.RAW_SCALE
    assert mf.price_scale([150.2345]) == 4
    assert mf.price_scale([2.0 ** 60]) == mf.RAW_SCALE          # beyond +-2**50 scaled


def test_av_is_carried_exactly_and_absent_stays_absent():
    rows = {"A": (1.0, 2.0, 0.5, 1.5, 10.0, 12345.0), "B": (3.0, 3.0, 3.0, 3.0, 0.5, None),
            "C": (1.0, 1.0, 1.0, 1.0, 1.0 / 3.0, 2.0 / 3.0)}
    assert _roundtrip(rows, with_av=True) == rows


def test_header_late_replace_and_incomplete_survive():
    m = 29_000_000
    raw = mf.encode_frame(day=20261118, seq=400, prev_seq=398, epoch=99, minute=m, complete=False,
                          blocks=[(m, mf.KIND_ONTIME, {}), (m - 3, mf.KIND_LATE, {"T": (1.0, 1.0, 1.0, 1.0, 1.0)}),
                                  (m - 1, mf.KIND_REPLACE, {"T": (2.0, 2.0, 2.0, 2.0, 2.0)})])
    d = mf.decode_frame(raw)
    assert (d["day"], d["seq"], d["prev_seq"], d["epoch"], d["minute"]) == (20261118, 400, 398, 99, m)
    assert d["flags"] & mf.FLAG_INCOMPLETE
    assert [(b["minute"], b["kind"]) for b in d["blocks"]] == [(m, 0), (m - 3, 1), (m - 1, 2)]


@pytest.mark.parametrize("damage", ["crc", "truncate", "magic", "version"])
def test_a_damaged_frame_is_refused_never_half_read(damage):
    raw = bytearray(mf.encode_frame(day=1, seq=1, prev_seq=0, epoch=1, minute=5,
                                    blocks=[(5, 0, {"AAPL": (1.0, 2.0, 0.5, 1.5, 3.0)})]))
    if damage == "crc":
        raw[40] ^= 0x01
    elif damage == "truncate":
        raw = raw[:-7]
    elif damage == "magic":
        raw[0] = ord("X")
    else:
        raw[4] = 9
    with pytest.raises(mf.FrameError):
        mf.decode_frame(bytes(raw))


def test_symbols_must_be_ascii_and_the_table_front_codes():
    with pytest.raises(ValueError):
        mf.encode_frame(day=1, seq=1, prev_seq=0, epoch=1, minute=5, blocks=[(5, 0, {"É": (1.0,) * 5})])
    rows = {s: (1.0, 1.0, 1.0, 1.0, 1.0) for s in ("A", "AA", "AAL", "AAPL", "BRK-B", "BRK-A")}
    assert set(_roundtrip(rows)) == set(rows)


def test_today_writer_is_byte_identical_to_one_shot_encode_and_decodes():
    frames = [mf.encode_frame(day=20261118, seq=s, prev_seq=s - 1 if s else mf.NO_SEQ, epoch=3, minute=100 + s,
                              blocks=[(100 + s, 0, {"A": (float(s + 1),) * 4 + (1.0,)})]) for s in range(7)]
    w = mf.TodayWriter(day=20261118, epoch=3)
    for s, f in enumerate(frames):
        w.add(f, s)
        snap = w.snapshot()
        assert gzip.decompress(snap) == mf.encode_today(day=20261118, seq=s, epoch=3, frames=frames[:s + 1])
    t = mf.decode_today(w.snapshot())
    assert t["seq"] == 6 and [f["seq"] for f in t["frames"]] == list(range(7))


def test_seq_clock_is_wall_clock_minutes_from_0400_et_across_dst():
    for day in (20260306, 20260309, 20261030, 20261102, 20261118):     # both sides of both 2026 switches
        for seq in (0, 330, 959):
            m = mf.minute_of_seq(day, seq)
            assert mf.seq_of_minute(m) == (day, seq)
    assert mf.hhmm_of_seq(0) == "0400" and mf.hhmm_of_seq(330) == "0930" and mf.hhmm_of_seq(959) == "1959"
    assert mf.seq_of_minute(mf.minute_of_seq(20261118, 0) - 1)[1] == -1       # 03:59 is outside


# ── the publisher ────────────────────────────────────────────────────────────────

class R2:
    def __init__(self, fail=0):
        self.objects, self.order, self.log, self.fail = {}, [], [], fail

    def put(self, key, body, ctype):
        if self.fail:
            self.fail -= 1
            return False
        self.objects[key] = bytes(body)
        self.order.append(key)
        self.log.append((key, bytes(body)))
        return True

    def get(self, key):
        return self.objects.get(key)


DAY = "2026-11-18"


def _pub(r2, clock, live=lambda: True, **kw):
    kw.setdefault("with_av", False)          # these rails pin the layout without av (its own rails pass with_av=True)
    kw.setdefault("early_s", 0)              # ...and the minute files alone (the early file's own rails pass early_s)
    kw.setdefault("early_min_s", 0)          # ...at their FIXED times (the burst's own rails pass early_min_s, grace_max_s)
    kw.setdefault("grace_max_s", 0)
    return mfp.Publisher(put=r2.put, get=r2.get, live=live, grace_s=5, roll_every=5, epoch=42,
                         now_ms=lambda: clock["ms"], prefix="live1m/", **kw)


def _am(m, c=10.0, v=100.0):
    return {"t": m * 60000, "o": c, "h": c + 0.05, "l": c - 0.05, "c": c, "v": v}


def _run_to(pub, clock, s, ms=False):
    clock["ms"] = s if ms else s * 1000
    d = pub.day_needed()
    if d is not None:
        pub.start_day(pub.load_day(d))
    built = pub.tick()
    if built or pub._enc or pub._early:          # as _run
        pub.encode_pending()
    pub.flush_uploads()
    return built


def test_one_frame_per_minute_empty_ones_included_frame_before_head():
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 9, 30) // 60
    pub = _pub(r2, clock)
    clock["ms"] = (m0 + 1) * 60000 + 1000
    pub.on_am("AAPL", _am(m0))
    pub.on_am("BRK.B", _am(m0, 400.0))                 # vendor dot form -> app hyphen form
    pub.on_am("BCpC", _am(m0))                         # lowercase-marked: no app symbol
    assert _run_to(pub, clock, (m0 + 1) * 60 + 4) == []          # inside the grace: nothing yet
    built = _run_to(pub, clock, (m0 + 1) * 60 + 5)
    assert [f["seq"] for f in built] == [330]
    _run_to(pub, clock, (m0 + 4) * 60 + 5)                       # three quiet minutes
    frames = {k: mf.decode_frame(v) for k, v in r2.objects.items() if k.endswith(".bin") and "today" not in k}
    assert sorted(k[-8:] for k in frames) == ["0930.bin", "0931.bin", "0932.bin", "0933.bin"]
    first = frames[f"live1m/{DAY}/0930.bin"]
    assert set(first["blocks"][0]["rows"]) == {"AAPL", "BRK-B"} and first["prev_seq"] == mf.NO_SEQ
    assert frames[f"live1m/{DAY}/0931.bin"]["blocks"][0]["rows"] == {}
    assert frames[f"live1m/{DAY}/0933.bin"]["prev_seq"] == 332
    for i, (key, body) in enumerate(r2.log):              # every head written names a frame already there
        if key.endswith("head.json"):
            want = f"live1m/{DAY}/{json.loads(body)['hhmm']}.bin"
            assert want in [k for k, _ in r2.log[:i]], (i, want)
    head = json.loads(r2.objects[f"live1m/{DAY}/head.json"])
    assert head["seq"] == 333 and head["hhmm"] == "0933"
    assert pub.stats["unmapped"] == 1


def test_head_never_lands_before_its_frame_even_when_uploads_fail():
    r2, clock = R2(fail=1), {"ms": 0}
    m0 = fx._unix(DAY, 9, 30) // 60
    pub = _pub(r2, clock)
    clock["ms"] = (m0 + 1) * 60000
    pub.on_am("AAPL", _am(m0))
    _run_to(pub, clock, (m0 + 1) * 60 + 6)
    assert r2.order == []                                         # the frame failed: nothing after it went
    _run_to(pub, clock, (m0 + 1) * 60 + 7)
    assert r2.order[0].endswith("0930.bin") and r2.order[1].endswith("head.json")


def test_late_new_bars_and_corrections_ride_the_next_frame_repeats_are_dropped():
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _pub(r2, clock)
    clock["ms"] = (m0 + 1) * 60000
    pub.on_am("AAPL", _am(m0, 10.0))
    _run_to(pub, clock, (m0 + 1) * 60 + 5)
    pub.on_am("AAPL", _am(m0, 10.0))                   # identical repeat
    pub.on_am("AAPL", _am(m0, 10.01))                  # a correction
    pub.on_am("MSFT", _am(m0, 400.0))                  # late, never published
    pub.on_am("OLD", _am(m0 - 120, 1.0))               # older than anything remembered
    clock["ms"] = (m0 + 2) * 60000
    pub.on_am("AAPL", _am(m0 + 1, 10.02))
    _run_to(pub, clock, (m0 + 2) * 60 + 5)
    f = mf.decode_frame(r2.objects[f"live1m/{DAY}/1001.bin"])
    kinds = {(b["minute"], b["kind"]): b["rows"] for b in f["blocks"]}
    assert set(kinds[(m0 + 1, mf.KIND_ONTIME)]) == {"AAPL"}
    assert set(kinds[(m0, mf.KIND_LATE)]) == {"MSFT"}
    assert kinds[(m0, mf.KIND_REPLACE)]["AAPL"][3] == 10.01
    assert pub.stats["repeats"] == 1 and pub.stats["too_late"] == 1


def test_a_minute_the_socket_was_down_for_is_flagged_incomplete():
    """Minute M's AM bars are emitted after M ends: a socket down at any point between M's end
    and M's frame build may have lost them. Down 11:01:30-11:02:30 (ticks every second, as in
    production) spans 11:01's delivery window only."""
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 11, 0) // 60
    pub = _pub(r2, clock, live=lambda: not (m0 * 60 + 90 <= clock["ms"] // 1000 < m0 * 60 + 150))
    clock["ms"] = (m0 + 1) * 60000
    pub.on_am("AAPL", _am(m0))
    for s in range((m0 + 1) * 60, (m0 + 3) * 60 + 6):
        _run_to(pub, clock, s)
    flags = {k[-8:-4]: mf.decode_frame(v)["flags"] & mf.FLAG_INCOMPLETE
             for k, v in r2.objects.items() if k.endswith(".bin") and "today" not in k}
    assert flags == {"1100": 0, "1101": mf.FLAG_INCOMPLETE, "1102": 0}
    pub.note_connected((m0 + 3) * 60000 + 20000)        # a gap connect after 11:03 ended? no: inside 11:03
    _run_to(pub, clock, (m0 + 4) * 60 + 5)
    assert mf.decode_frame(r2.objects[f"live1m/{DAY}/1103.bin"])["flags"] & mf.FLAG_INCOMPLETE == 0
    pub.note_connected((m0 + 5) * 60000 + 2000)         # 2 s after 11:04 ended: its bars may be lost
    _run_to(pub, clock, (m0 + 5) * 60 + 5)
    assert mf.decode_frame(r2.objects[f"live1m/{DAY}/1104.bin"])["flags"] & mf.FLAG_INCOMPLETE


def test_a_restart_resumes_today_links_prev_seq_and_never_republishes_a_seq():
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 12, 0) // 60
    a = _pub(r2, clock)
    for k in range(6):
        clock["ms"] = (m0 + k + 1) * 60000
        a.on_am("AAPL", _am(m0 + k))
        _run_to(a, clock, (m0 + k + 1) * 60 + 5)
    assert json.loads(r2.objects[f"live1m/{DAY}/head.json"])["today_seq"] == 484   # 12:04 rolled
    published_1205 = r2.objects[f"live1m/{DAY}/1205.bin"]
    # a deploy: a new process, a new epoch, 12:06-12:08 never seen; it also hears 12:05 again
    b = mfp.Publisher(put=r2.put, get=r2.get, live=lambda: True, grace_s=5, roll_every=5, epoch=43, grace_max_s=0,
                      now_ms=lambda: clock["ms"], prefix="live1m/", with_av=False)
    clock["ms"] = (m0 + 9) * 60000 + 1000
    b.on_am("AAPL", _am(m0 + 8))
    _run_to(b, clock, (m0 + 9) * 60 + 5)
    f = mf.decode_frame(r2.objects[f"live1m/{DAY}/1208.bin"])
    assert f["prev_seq"] == 485 and f["epoch"] == 43            # 12:05 was out (head named it): linked
    assert r2.objects[f"live1m/{DAY}/1205.bin"] == published_1205
    _run_to(b, clock, (m0 + 10) * 60 + 5)                       # 12:09 rolls today.bin again
    t = mf.decode_today(r2.objects[f"live1m/{DAY}/today.bin"])
    assert [fr["seq"] for fr in t["frames"]] == [480, 481, 482, 483, 484, 485, 488, 489]
    assert b.stats["resumed_frames"] == 6


def test_bars_outside_the_0400_2000_session_are_counted_not_published():
    r2, clock = R2(), {"ms": 0}
    m = fx._unix(DAY, 20, 15) // 60
    pub = _pub(r2, clock)
    clock["ms"] = (m + 1) * 60000
    pub.on_am("AAPL", _am(m))
    _run_to(pub, clock, (m + 1) * 60 + 5)
    assert r2.order == [] and pub.stats["outside_session"] == 1


def test_the_loop_wakes_when_the_next_frame_is_due_not_on_a_one_second_beat():
    """(2026-12-08, perf/minute-frame-lag) A frame is built AT its minute's end + the grace: the loop sleeps until
    then (never more than a second, never less than 20 ms), instead of up to a whole extra beat after it."""
    import inspect
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _pub(r2, clock)
    end = (m0 + 1) * 60000                                   # 10:00's end; due at end + 5 s
    assert pub.next_wait_s(end + 4300) == pytest.approx(0.705)
    assert pub.next_wait_s(end + 4990) == pytest.approx(0.02)
    assert pub.next_wait_s(end + 5000) == 1.0                # just built: the next one is a minute away
    assert pub.next_wait_s(end + 1000) == 1.0                # far from due: the 1 s beat still runs
    clock["ms"] = end
    pub.on_am("AAPL", _am(m0))
    t = end + 4300
    built = _run_to(pub, clock, t, ms=True)
    assert built == []
    t += round(pub.next_wait_s(t) * 1000)                    # one sleep later: built, not up to a second later
    built = _run_to(pub, clock, t, ms=True)
    assert [f["minute"] for f in built] == [m0] and t - end - 5000 <= 10
    assert "asyncio.sleep(p.next_wait_s())" in inspect.getsource(mfp._run)


def test_head_names_the_grace_the_browser_times_its_read_from():
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = mfp.Publisher(put=r2.put, get=r2.get, live=lambda: True, grace_s=1.5, roll_every=5, epoch=42, grace_max_s=0,
                        now_ms=lambda: clock["ms"], prefix="live1m/", with_av=False)
    clock["ms"] = (m0 + 1) * 60000
    pub.on_am("AAPL", _am(m0))
    assert _run_to(pub, clock, (m0 + 1) * 60000 + 1400, ms=True) == []
    assert len(_run_to(pub, clock, (m0 + 1) * 60000 + 1500, ms=True)) == 1
    assert json.loads(r2.objects[f"live1m/{DAY}/head.json"])["grace_ms"] == 1500


# ── THE EARLY FILE (minute_frame_publisher.py header, 2026-12-15) ──────────────────────────────────────────────

def _warm(pub, clock, m0):
    """The minute before m0 published: the day is open on the publisher (the day's FIRST minute has no early file: the
    day is loaded with its first frame)."""
    clock["ms"] = m0 * 60000
    pub.on_am("SPY", _am(m0 - 1, 600.0))
    _run_to(pub, clock, m0 * 60 + 5)
    assert pub.day is not None and pub.last_minute == m0 - 1


def _early_of(r2, hhmm):
    raw = r2.objects.get(f"live1m/{DAY}/{hhmm}.early.bin")
    return None if raw is None else mf.decode_frame(raw)


def test_early_file_carries_what_arrived_by_early_ms_and_the_frame_carries_the_same_rows():
    """(red first) The bars of a minute that arrived by `early_ms` go up as `<HHMM>.early.bin` then, before its frame:
    flagged incomplete (it never says a symbol did not trade), unlinked, never in today.bin, never named by the head's
    seq. The frame at the grace carries the same rows, field by field, and what came after."""
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _pub(r2, clock, early_s=2.5)
    _warm(pub, clock, m0)
    end = (m0 + 1) * 60000
    clock["ms"] = end + 900
    pub.on_am("AAPL", _am(m0, 10.0))
    pub.on_am("BRK.B", _am(m0, 400.123456))
    _run_to(pub, clock, end + 2400, ms=True)
    assert _early_of(r2, "1000") is None                          # not before early_ms
    _run_to(pub, clock, end + 2500, ms=True)
    e = _early_of(r2, "1000")
    assert e is not None and e["seq"] == 360 and e["prev_seq"] == mf.NO_SEQ
    assert e["flags"] & mf.FLAG_INCOMPLETE
    assert [(b["minute"], b["kind"]) for b in e["blocks"]] == [(m0, mf.KIND_ONTIME)]
    assert set(e["blocks"][0]["rows"]) == {"AAPL", "BRK-B"}
    assert f"live1m/{DAY}/1000.bin" not in r2.objects
    assert json.loads(r2.objects[f"live1m/{DAY}/head.json"])["hhmm"] == "0959"   # the head never names it
    clock["ms"] = end + 3000
    pub.on_am("MSFT", _am(m0, 300.0))                             # after the early file: the frame's alone
    _run_to(pub, clock, end + 5000, ms=True)
    f = mf.decode_frame(r2.objects[f"live1m/{DAY}/1000.bin"])
    rows = f["blocks"][0]["rows"]
    assert set(rows) == {"AAPL", "BRK-B", "MSFT"} and f["flags"] & mf.FLAG_INCOMPLETE == 0
    for sym, row in e["blocks"][0]["rows"].items():
        assert tuple(row) == tuple(rows[sym]), sym              # the same values, field by field
    assert r2.order.index(f"live1m/{DAY}/1000.early.bin") < r2.order.index(f"live1m/{DAY}/1000.bin")
    head = json.loads(r2.objects[f"live1m/{DAY}/head.json"])
    assert head["early_ms"] == 2500 and head["hhmm"] == "1000"
    assert pub.stats["early_files"] == 1 and pub.stats["early_rows"] == 2
    assert len([k for k in r2.order if k.endswith(".early.bin")]) == 1   # once a minute


def test_early_file_carries_the_late_and_replace_records_the_frame_will_carry():
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _pub(r2, clock, early_s=2.5)
    _warm(pub, clock, m0)
    clock["ms"] = (m0 + 1) * 60000
    pub.on_am("AAPL", _am(m0, 10.0))
    _run_to(pub, clock, (m0 + 1) * 60 + 5)
    pub.on_am("AAPL", _am(m0, 10.01))                  # a correction
    pub.on_am("MSFT", _am(m0, 400.0))                  # late, never published
    clock["ms"] = (m0 + 2) * 60000 + 1000
    pub.on_am("AAPL", _am(m0 + 1, 10.02))
    _run_to(pub, clock, (m0 + 2) * 60000 + 2500, ms=True)
    _run_to(pub, clock, (m0 + 2) * 60000 + 5000, ms=True)
    e, f = _early_of(r2, "1001"), mf.decode_frame(r2.objects[f"live1m/{DAY}/1001.bin"])
    blocks = lambda fr: {(b["minute"], b["kind"]): {k: tuple(v) for k, v in b["rows"].items()} for b in fr["blocks"]}
    assert blocks(e) == blocks(f)
    assert set(blocks(e)) == {(m0 + 1, mf.KIND_ONTIME), (m0, mf.KIND_LATE), (m0, mf.KIND_REPLACE)}


def test_early_file_off_at_zero_and_at_the_grace_and_none_when_nothing_arrived():
    for early_s in (0, 5, 7):
        r2, clock = R2(), {"ms": 0}
        m0 = fx._unix(DAY, 10, 0) // 60
        pub = _pub(r2, clock, early_s=early_s)
        _warm(pub, clock, m0)
        clock["ms"] = (m0 + 1) * 60000
        pub.on_am("AAPL", _am(m0))
        for ms in range(0, 6000, 250):
            _run_to(pub, clock, (m0 + 1) * 60000 + ms, ms=True)
        assert not [k for k in r2.order if k.endswith(".early.bin")], early_s
        assert json.loads(r2.objects[f"live1m/{DAY}/head.json"])["early_ms"] == 0
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _pub(r2, clock, early_s=2.5)
    _warm(pub, clock, m0)
    clock["ms"] = (m0 + 1) * 60000
    pub.on_am("AAPL", _am(m0))
    _run_to(pub, clock, (m0 + 1) * 60 + 5)
    _run_to(pub, clock, (m0 + 2) * 60000 + 2500, ms=True)          # 10:01: no bar arrived
    assert _early_of(r2, "1001") is None and _early_of(r2, "1000") is None   # (10:00's frame came first)


def test_the_loop_wakes_for_the_early_file_too():
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _pub(r2, clock, early_s=2.5)
    end = (m0 + 1) * 60000
    assert pub.next_wait_s(end + 2300) == pytest.approx(0.205)
    assert pub.next_wait_s(end + 4300) == pytest.approx(0.705)
    assert _pub(r2, clock).next_wait_s(end + 2300) == 1.0


def test_a_failed_early_upload_is_dropped_and_never_holds_the_frame_back():
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _pub(r2, clock, early_s=2.5)
    _warm(pub, clock, m0)
    r2.order.clear()
    r2.fail = 1
    clock["ms"] = (m0 + 1) * 60000 + 500
    pub.on_am("AAPL", _am(m0))
    _run_to(pub, clock, (m0 + 1) * 60000 + 2500, ms=True)
    assert r2.order == [] and pub.uploads == [] and pub.stats["early_dropped"] == 1
    _run_to(pub, clock, (m0 + 1) * 60000 + 5000, ms=True)
    assert r2.order == [f"live1m/{DAY}/1000.bin", f"live1m/{DAY}/head.json"]


# ── THE BURST DECIDES, NOT THE CLOCK ALONE (minute_frame_publisher.py header, 2026-12-21) ──────────────────────

TEN = [f"S{i:02d}" for i in range(10)]


def _bpub(r2, clock, **kw):
    for k, v in (("early_s", 2.5), ("early_min_s", 1.5), ("quiet_s", 0.3), ("early_share", 0.9), ("grace_max_s", 15),
                 ("busy_rows", 4)):
        kw.setdefault(k, v)
    return _pub(r2, clock, **kw)


def _frame(r2, hhmm):
    raw = r2.objects.get(f"live1m/{DAY}/{hhmm}.bin")
    return None if raw is None else mf.decode_frame(raw)


def _unp(pub):
    """The unproven seqs AFTER the day's unpublished morning (these rails open the day mid-session: 0..k are its)."""
    s, k = set(pub.unproven), 0
    while k in s:
        s.discard(k)
        k += 1
    return s


def _busy(pub, clock, m0, syms=TEN):
    """The minute before m0 published with `syms`: the day is open, and that minute was busy (`busy_rows` 4)."""
    clock["ms"] = m0 * 60000 + 1000
    for sym in syms:
        pub.on_am(sym, _am(m0 - 1))
    _run_to(pub, clock, m0 * 60 + 5)
    assert pub.last_minute == m0 - 1 and len(pub.published[m0 - 1]) == len(syms)


def _arrive(pub, clock, at_ms, m, syms):
    clock["ms"] = at_ms
    for sym in syms:
        pub.on_am(sym, _am(m))


def _earlies(r2):
    return [k for k in r2.order if k.endswith(".early.bin")]


def test_the_early_file_leaves_when_the_burst_is_in_not_at_its_fixed_time():
    """(red first) Measured 12-21: in 788 of 792 minutes every bar of the frame had arrived by 2.5 s, 80% of them by
    1.5 s. The early file goes up from `early_min_ms` on as soon as no NEW bar came for the quiet time and it holds the
    share of the minute before; a bar that comes after it rides the frame, as before. Still one file a minute."""
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _bpub(r2, clock)
    _busy(pub, clock, m0)
    end = (m0 + 1) * 60000
    _arrive(pub, clock, end + 900, m0, TEN[:5])
    _arrive(pub, clock, end + 1000, m0, TEN[5:9])
    _run_to(pub, clock, end + 1400, ms=True)
    assert not _earlies(r2)                                       # quiet for 400 ms, the share in: but before the floor
    _run_to(pub, clock, end + 1500, ms=True)
    assert _earlies(r2) == [f"live1m/{DAY}/1000.early.bin"]       # at the floor: out, 1 s before the fixed time
    e = _early_of(r2, "1000")
    assert set(e["blocks"][0]["rows"]) == set(TEN[:9]) and e["flags"] & mf.FLAG_INCOMPLETE
    _arrive(pub, clock, end + 2000, m0, TEN[9:])                  # after the early file: the frame's alone
    _run_to(pub, clock, end + 2500, ms=True)
    assert len(_earlies(r2)) == 1                                 # once a minute: the deadline builds no second one
    _run_to(pub, clock, end + 5000, ms=True)
    f = mf.decode_frame(r2.objects[f"live1m/{DAY}/1000.bin"])
    assert set(f["blocks"][0]["rows"]) == set(TEN) and f["flags"] & mf.FLAG_INCOMPLETE == 0
    for sym, row in e["blocks"][0]["rows"].items():
        assert tuple(row) == tuple(f["blocks"][0]["rows"][sym]), sym
    st = pub.status()
    assert st["early_quiet"] == 1 and st["early_at_ms"]["<=1500"] == 1 and sum(st["early_at_ms"].values()) == 1
    assert st["early_missed_rows"] == 1 and st["early_missed_minutes"] == 1
    assert json.loads(r2.objects[f"live1m/{DAY}/head.json"])["early_min_ms"] == 1500


def test_the_early_file_waits_while_the_burst_is_still_arriving():
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _bpub(r2, clock)
    _busy(pub, clock, m0)
    end = (m0 + 1) * 60000
    _arrive(pub, clock, end + 1100, m0, TEN[:9])
    _arrive(pub, clock, end + 1450, m0, TEN[9:])                  # the share was in at 1.1 s; a new bar at 1.45 s
    _run_to(pub, clock, end + 1500, ms=True)
    _run_to(pub, clock, end + 1700, ms=True)
    assert not _earlies(r2)                                       # 250 ms after the newest bar
    _run_to(pub, clock, end + 1750, ms=True)
    assert set(_early_of(r2, "1000")["blocks"][0]["rows"]) == set(TEN)
    assert pub.stats["early_missed_rows"] == 0


def test_a_thin_or_unknown_burst_leaves_at_the_deadline_as_before():
    """Fewer rows than the share of the minute before (a late burst: 13-78% of it by 2.5 s on 12-21), or no word of the
    minute before: only the deadline builds the file, with what arrived."""
    for case in ("thin", "unknown"):
        r2, clock = R2(), {"ms": 0}
        m0 = fx._unix(DAY, 10, 0) // 60
        pub = _bpub(r2, clock)
        _busy(pub, clock, m0)
        end = (m0 + 1) * 60000
        _arrive(pub, clock, end + 1100, m0, TEN[:8] if case == "thin" else TEN)
        if case == "unknown":
            del pub.published[m0 - 1]
        for ms in range(1500, 2500, 100):
            _run_to(pub, clock, end + ms, ms=True)
        assert not _earlies(r2), case
        _run_to(pub, clock, end + 2500, ms=True)
        assert len(_early_of(r2, "1000")["blocks"][0]["rows"]) == (8 if case == "thin" else 10), case
        assert pub.stats["early_quiet"] == 0 and pub.status()["early_at_ms"]["<=2500"] == 1, case
    # exactly the share is enough (9 of 10 at 0.9)
    r2, clock = R2(), {"ms": 0}
    pub = _bpub(r2, clock)
    _busy(pub, clock, m0)
    _arrive(pub, clock, end + 1100, m0, TEN[:9])
    _run_to(pub, clock, end + 1500, ms=True)
    assert len(_earlies(r2)) == 1


def test_the_early_floor_is_off_at_zero_and_at_its_deadline():
    for emin in (0, 2.5, 4):
        r2, clock = R2(), {"ms": 0}
        m0 = fx._unix(DAY, 10, 0) // 60
        pub = _bpub(r2, clock, early_min_s=emin)
        assert pub.early_min_ms == 0
        _busy(pub, clock, m0)
        end = (m0 + 1) * 60000
        _arrive(pub, clock, end + 1100, m0, TEN)
        _run_to(pub, clock, end + 2400, ms=True)
        assert not _earlies(r2), emin
        assert pub.next_wait_s(end + 2000) == pytest.approx(0.505), emin      # the clock's wake alone
        _run_to(pub, clock, end + 2500, ms=True)
        assert len(_earlies(r2)) == 1, emin
        _run_to(pub, clock, end + 5000, ms=True)
        assert json.loads(r2.objects[f"live1m/{DAY}/head.json"])["early_min_ms"] == 0
    assert _pub(R2(), {"ms": 0}, early_s=0, early_min_s=1.5).early_min_ms == 0    # no early file: no floor


def test_the_loop_looks_often_while_a_minute_waits_on_its_burst():
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _bpub(r2, clock)
    _busy(pub, clock, m0)
    end = (m0 + 1) * 60000
    assert pub.next_wait_s(end + 1200) == pytest.approx(0.305)    # asleep until the floor
    assert pub.next_wait_s(end + 1500) == mfp.BURST_LOOK_S        # in the window, the file not built: soon again
    assert pub.next_wait_s(end + 2400) == mfp.BURST_LOOK_S
    _arrive(pub, clock, end + 1100, m0, TEN)
    _run_to(pub, clock, end + 1500, ms=True)
    assert len(_earlies(r2)) == 1
    assert pub.next_wait_s(end + 1600) == pytest.approx(0.905)    # built: the clock's wakes again (its deadline's)
    assert pub.next_wait_s(end + 4300) == pytest.approx(0.705)
    # a minute outside the session is never watched (20:00 ET)
    m20 = fx._unix(DAY, 20, 0) // 60
    pub2 = _bpub(R2(), clock)
    _busy(pub2, clock, m20)
    assert pub2.next_wait_s((m20 + 1) * 60000 + 1500) == 1.0


def test_a_frame_waits_for_a_burst_that_has_not_come_and_carries_it_on_time():
    """(red first; the closing minute, 4 of 5 sessions 12-15..12-21) At the grace NOT ONE bar of the minute had come,
    after a busy minute: the frame went out complete and EMPTY, its ~8,300 bars rode the next frame as LATE a minute
    later, and for that minute every device held "no trade" for every symbol. The frame now waits (bounded), and the
    bars are ON TIME in it."""
    for hold in (True, False):
        r2, clock = R2(), {"ms": 0}
        m0 = fx._unix(DAY, 15, 59) // 60
        pub = _bpub(r2, clock, early_s=0, **({} if hold else {"grace_max_s": 0}))
        _busy(pub, clock, m0)
        end = (m0 + 1) * 60000
        built = _run_to(pub, clock, end + 5000, ms=True)
        if not hold:                                              # the control: as before, the false "no trade"
            assert [f["minute"] for f in built] == [m0] and pub.held_minute is None
            _arrive(pub, clock, end + 7000, m0, TEN)
            _run_to(pub, clock, end + 65000, ms=True)
            f = mf.decode_frame(r2.objects[f"live1m/{DAY}/1559.bin"])
            assert f["blocks"][0]["rows"] == {} and f["flags"] & mf.FLAG_INCOMPLETE == 0
            late = [b for b in mf.decode_frame(r2.objects[f"live1m/{DAY}/1600.bin"])["blocks"] if b["kind"] == mf.KIND_LATE]
            assert len(late) == 1 and set(late[0]["rows"]) == set(TEN)
            continue
        assert built == [] and f"live1m/{DAY}/1559.bin" not in r2.objects
        assert pub.held_minute == m0 and pub.status()["held_minute"] == m0
        assert pub.next_wait_s(end + 5000) == mfp.BURST_LOOK_S    # the loop looks again soon
        _arrive(pub, clock, end + 7000, m0, TEN)
        assert _run_to(pub, clock, end + 7100, ms=True) == []     # its bars are arriving: not yet
        built = _run_to(pub, clock, end + 7300, ms=True)
        assert [f["minute"] for f in built] == [m0] and pub.held_minute is None
        f = mf.decode_frame(r2.objects[f"live1m/{DAY}/1559.bin"])
        assert [(b["minute"], b["kind"], set(b["rows"])) for b in f["blocks"]] == [(m0, mf.KIND_ONTIME, set(TEN))]
        assert f["flags"] & mf.FLAG_INCOMPLETE == 0
        _arrive(pub, clock, end + 61100, m0 + 1, TEN[:2])
        _run_to(pub, clock, end + 65000, ms=True)
        assert all(b["kind"] == mf.KIND_ONTIME for b in mf.decode_frame(r2.objects[f"live1m/{DAY}/1600.bin"])["blocks"])
        assert pub.stats["late"] == 0 and pub.stats["frames_held"] == 1 and pub.stats["held_ms_max"] == 2300


def test_a_held_frame_is_built_at_the_bound_whatever_came():
    """(the never-came rule off, `MINUTE_FRAMES_BURST_MISSING=0`: its own rails are below)"""
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _bpub(r2, clock, early_s=0, burst_missing=False)
    _busy(pub, clock, m0)
    end = (m0 + 1) * 60000
    for ms in range(5000, 15000, 500):
        assert _run_to(pub, clock, end + ms, ms=True) == [], ms
    built = _run_to(pub, clock, end + 15000, ms=True)             # MINUTE_FRAMES_GRACE_MAX_S: as before, empty
    assert [f["minute"] for f in built] == [m0] and built[0]["blocks"][0][2] == {} and built[0]["complete"] is True
    assert pub.stats["frames_held"] == 1 and pub.stats["held_ms_max"] == 10000 and pub.stats["burst_missing"] == 0
    assert _unp(pub) == set()


# ── THE EARLY FILE: "LIKE" THE MINUTE BEFORE, NOT "AT LEAST" (review of #5780, S1) ──────────────────────────────────

def test_the_opens_early_file_is_never_cut_at_a_pause_inside_a_far_bigger_burst():
    """(red first; 12-21: 09:29 published 1,462 rows and 09:30 10,488. The first 0.3 s pause past 0.9 x 1,462 rows
    would have cut 09:30's early file at an eighth of its burst; it was whole at 2.5 s before.) The regular session's
    first minute, and the first after its close, never leave at the burst's end: the deadline, with what arrived."""
    for hh, mm in ((9, 30), (16, 0)):
        r2, clock = R2(), {"ms": 0}
        m0 = fx._unix(DAY, hh, mm) // 60
        pub = _bpub(r2, clock)
        _busy(pub, clock, m0, TEN[:4])                            # the minute before: 4 rows
        end = (m0 + 1) * 60000
        _arrive(pub, clock, end + 1000, m0, TEN[:4])              # as many as the minute before, then a pause...
        for ms in range(1500, 2500, 100):
            _run_to(pub, clock, end + ms, ms=True)
            if ms == 1900:
                _arrive(pub, clock, end + 1950, m0, TEN[4:])      # ...and the rest of the burst
        assert not _earlies(r2), (hh, mm)
        _run_to(pub, clock, end + 2500, ms=True)
        assert len(_early_of(r2, f"{hh:02d}{mm:02d}")["blocks"][0]["rows"]) == 10, (hh, mm)
        assert pub.stats["early_quiet"] == 0, (hh, mm)
    # CONTROL: any other minute with as many rows as the one before leaves at the burst's end
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _bpub(r2, clock)
    _busy(pub, clock, m0, TEN[:4])
    _arrive(pub, clock, (m0 + 1) * 60000 + 1000, m0, TEN[:4])
    _run_to(pub, clock, (m0 + 1) * 60000 + 1500, ms=True)
    assert len(_earlies(r2)) == 1 and pub.stats["early_quiet"] == 1


def test_a_minute_far_bigger_than_the_one_before_or_after_an_empty_one_leaves_at_the_deadline():
    m0 = fx._unix(DAY, 10, 0) // 60
    end = (m0 + 1) * 60000
    # 6 rows after a minute of 4: past 1.25 x (5 passes: 1.25 exactly)
    for n, quiet in ((6, False), (5, True)):
        r2, clock = R2(), {"ms": 0}
        pub = _bpub(r2, clock)
        _busy(pub, clock, m0, TEN[:4])
        _arrive(pub, clock, end + 1000, m0, TEN[:n])
        _run_to(pub, clock, end + 1500, ms=True)
        assert bool(_earlies(r2)) is quiet, n
        _run_to(pub, clock, end + 2500, ms=True)
        assert len(_earlies(r2)) == 1 and pub.stats["early_quiet"] == int(quiet), n
    # the minute before published NOTHING (a quiet pre-market minute): one row is not "the burst is in"
    r2, clock = R2(), {"ms": 0}
    m8 = fx._unix(DAY, 8, 0) // 60
    pub = _bpub(r2, clock)
    _busy(pub, clock, m8 - 1, TEN[:2])                            # 07:58 published; 07:59 will be empty
    _run_to(pub, clock, m8 * 60000 + 5000, ms=True)
    assert pub.published[m8 - 1] == {} and pub.last_minute == m8 - 1
    _arrive(pub, clock, (m8 + 1) * 60000 + 1000, m8, TEN[:1])
    _run_to(pub, clock, (m8 + 1) * 60000 + 1500, ms=True)
    assert not _earlies(r2)
    _run_to(pub, clock, (m8 + 1) * 60000 + 2500, ms=True)
    assert len(_earlies(r2)) == 1 and pub.stats["early_quiet"] == 0


# ── A BURST THAT NEVER CAME IS NEVER PUBLISHED AS "NO TRADES" (header, 2026-12-21) ─────────────────────────────────

def test_a_burst_that_never_came_is_a_hole_never_a_complete_empty_frame():
    """(red first; 12-18: no frame of the 15 minutes after the close carried the closing minute's bars, and its frame
    said COMPLETE with zero rows: every device held "no trade at 15:59" for every symbol all evening.) At its bound a
    regular-session minute that still holds (nearly) nothing is NOT published: the next frame links past it, it is
    unproven, and what comes for it later is the repair's, never a LATE flood. The minute after it has its early file
    and its frame at their own times."""
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _bpub(r2, clock)
    assert pub.burst_missing_on is True
    _busy(pub, clock, m0)
    end = (m0 + 1) * 60000
    seq0 = mf.seq_of_minute(m0)[1]
    assert _run_to(pub, clock, end + 14900, ms=True) == [] and pub.held_minute == m0
    assert _unp(pub) == set()
    assert _run_to(pub, clock, end + 15000, ms=True) == []        # the bound: no frame
    assert _frame(r2, "1000") is None and pub.held_minute is None and pub.last_minute == m0
    assert _unp(pub) == {seq0} and pub.stats["burst_missing"] == 1 and pub.stats["frames"] == 1
    assert pub.status()["unproven"][-1] == [seq0, seq0] and pub.status()["stalled"] is True
    assert pub.next_wait_s(end + 15001) != mfp.BURST_LOOK_S       # nothing is held any more
    _arrive(pub, clock, end + 20000, m0, TEN)                     # its bars, at last: the repair's minute, not late news
    assert pub.stats["too_late"] == 10 and pub.stats["late"] == 0
    _arrive(pub, clock, end + 61000, m0 + 1, TEN)
    _run_to(pub, clock, end + 61400, ms=True)
    assert not _earlies(r2)                                       # (no word of the minute before: the deadline)
    _run_to(pub, clock, end + 62500, ms=True)
    assert _earlies(r2) == [f"live1m/{DAY}/1001.early.bin"]       # the next minute's early file, at its own time
    assert _run_to(pub, clock, end + 64900, ms=True) == []
    built = _run_to(pub, clock, end + 65000, ms=True)             # ...and its frame, at its grace
    assert [f["minute"] for f in built] == [m0 + 1] and pub.status()["stalled"] is False
    f = _frame(r2, "1001")
    assert f["prev_seq"] == seq0 - 1 and f["flags"] & mf.FLAG_INCOMPLETE == 0      # links PAST the hole: `not-published`
    assert [(b["minute"], b["kind"]) for b in f["blocks"]] == [(m0 + 1, mf.KIND_ONTIME)]
    head = json.loads(r2.objects[f"live1m/{DAY}/head.json"])
    assert head["unproven"][-1] == [seq0, seq0] and head["hhmm"] == "1001"
    assert _frame(r2, "1000") is None                             # never written


def test_the_few_bars_of_a_burst_that_never_came_are_dropped_and_their_early_file_stays_what_it_is():
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _bpub(r2, clock)
    _busy(pub, clock, m0, [f"T{i:02d}" for i in range(40)])
    end = (m0 + 1) * 60000
    _arrive(pub, clock, end + 1100, m0, ["T00"])                  # 1 of ~40: less than a twentieth
    _run_to(pub, clock, end + 2500, ms=True)
    e = _early_of(r2, "1000")                                     # what arrived by the deadline went up as the early file
    assert set(e["blocks"][0]["rows"]) == {"T00"} and e["flags"] & mf.FLAG_INCOMPLETE
    assert _run_to(pub, clock, end + 15000, ms=True) == []
    assert _frame(r2, "1000") is None and pub.stats["burst_missing"] == 1 and pub.stats["burst_missing_rows_dropped"] == 1
    assert pub.pending.get(m0) is None and pub.burst == {} and pub._early_rows == {}
    assert pub.stats["incomplete_frames"] == 0                    # never an INCOMPLETE frame for it (it would never be patched)


def test_the_day_snapshot_goes_on_past_a_burst_that_never_came():
    """(#5764's day snapshot follows the frames it is handed: a seq never published is a link past it in its chain, as
    after a restart, not a frame it cannot follow.)"""
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _bpub(r2, clock, early_s=0, snapshot=True)
    _busy(pub, clock, m0)
    end = (m0 + 1) * 60000
    seq0 = mf.seq_of_minute(m0)[1]
    _run_to(pub, clock, end + 15000, ms=True)
    assert _unp(pub) == {seq0} and pub.stats["burst_missing"] == 1
    for k in (1, 2, 3):
        _arrive(pub, clock, end + k * 60000 + 1000, m0 + k, TEN)
        _run_to(pub, clock, end + k * 60000 + 5000, ms=True)
    head = json.loads(r2.objects[f"live1m/{DAY}/head.json"])
    assert head["snap"] is not None and head["snap"]["seq"] >= seq0 + 2      # written and named past the hole
    assert not pub.stats.get("snap_off") and f"live1m/{DAY}/{head['snap']['name']}" in r2.objects


def test_a_regular_minute_is_judged_by_an_absolute_floor_not_by_the_minute_before():
    """(review S2) After a THIN minute (a thin morning's 09:29; a busy count never seen today) and after a minute that
    published NOTHING, a regular-session minute whose burst has not come is still held, and never published empty."""
    # 10:00 after a thin 09:59 (3 rows < busy_rows 4): the floor is busy_rows itself
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _bpub(r2, clock, early_s=0)
    _busy(pub, clock, m0, TEN[:3])
    assert pub.busy_ref is None
    end = (m0 + 1) * 60000
    assert _run_to(pub, clock, end + 5000, ms=True) == [] and pub.held_minute == m0
    assert _run_to(pub, clock, end + 15000, ms=True) == [] and pub.stats["burst_missing"] == 1
    # ...and its late burst is one complete frame
    r2, clock = R2(), {"ms": 0}
    pub = _bpub(r2, clock, early_s=0)
    _busy(pub, clock, m0, TEN[:3])
    assert _run_to(pub, clock, end + 5000, ms=True) == []
    _arrive(pub, clock, end + 8000, m0, TEN)
    built = _run_to(pub, clock, end + 8300, ms=True)
    assert [f["minute"] for f in built] == [m0] and built[0]["complete"] is True and len(built[0]["blocks"][0][2]) == 10
    assert pub.busy_ref == 10 and pub.stats["burst_missing"] == 0
    # 09:30 after a 09:29 that published NOTHING (and a thin 09:28)
    r2, clock = R2(), {"ms": 0}
    m930 = fx._unix(DAY, 9, 30) // 60
    pub = _bpub(r2, clock, early_s=0)
    _busy(pub, clock, m930 - 1, TEN[:2])                          # 09:28 thin; 09:29 empty
    built = _run_to(pub, clock, m930 * 60000 + 5000, ms=True)
    assert [f["minute"] for f in built] == [m930 - 1] and pub.published[m930 - 1] == {}   # pre-market: not held, complete
    end = (m930 + 1) * 60000
    assert _run_to(pub, clock, end + 5000, ms=True) == [] and pub.held_minute == m930
    assert _run_to(pub, clock, end + 15000, ms=True) == [] and pub.stats["burst_missing"] == 1
    # the carried count, not the floor, once a busy frame was seen: 1 of ~40 is short although 1 >= 5% of busy_rows (4)
    r2, clock = R2(), {"ms": 0}
    pub = _bpub(r2, clock, early_s=0)
    _busy(pub, clock, m0 - 1, [f"T{i:02d}" for i in range(40)])   # 09:58 busy (40)
    _arrive(pub, clock, m0 * 60000 + 1000, m0 - 1, ["T00", "T01"])  # 09:59: 2 rows, a twentieth of 40: built, thin
    assert len(_run_to(pub, clock, m0 * 60000 + 5000, ms=True)) == 1 and pub.busy_ref == 40
    _arrive(pub, clock, (m0 + 1) * 60000 + 1000, m0, ["T00"])     # 10:00: 1 row: short of the CARRIED 40
    assert _run_to(pub, clock, (m0 + 1) * 60000 + 5000, ms=True) == [] and pub.held_minute == m0


def test_a_stall_of_several_minutes_is_one_stall_decided_at_the_grace_after_the_first():
    """Minutes 2..n of a stall are short of the same carried busy count (never published complete because "the minute
    before published nothing"), and are NOT held to the bound again: each is decided at its grace."""
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _bpub(r2, clock, early_s=0)
    _busy(pub, clock, m0)
    seq0 = mf.seq_of_minute(m0)[1]
    end = (m0 + 1) * 60000
    assert _run_to(pub, clock, end + 5000, ms=True) == [] and pub.held_minute == m0   # the first: held...
    _run_to(pub, clock, end + 15000, ms=True)                                          # ...to its bound
    assert _unp(pub) == {seq0} and pub.stalled is True
    for k in (1, 2):
        end = (m0 + k + 1) * 60000
        assert _run_to(pub, clock, end + 4900, ms=True) == [] and _unp(pub) == {seq0 + j for j in range(k)}
        assert _run_to(pub, clock, end + 5000, ms=True) == []     # decided at the grace: a hole, not held
        assert pub.held_minute is None and _unp(pub) == {seq0 + j for j in range(k + 1)}, k
    assert pub.stats["burst_missing"] == 3 and pub.stats["frames_held"] == 1 and pub.stats["frames"] == 1
    # bars still arriving at the grace are waited for even inside a stall (rule a), and are one complete frame
    end = (m0 + 4) * 60000
    _arrive(pub, clock, end + 4900, m0 + 3, TEN)
    assert _run_to(pub, clock, end + 5000, ms=True) == [] and pub.held_minute == m0 + 3
    built = _run_to(pub, clock, end + 5200, ms=True)
    assert [f["minute"] for f in built] == [m0 + 3] and built[0]["complete"] is True and pub.stalled is False
    assert _frame(r2, "1003")["prev_seq"] == seq0 - 1
    # ...and after a frame, a minute whose burst has not come is HELD again (a new stall starts with a hold)
    end = (m0 + 5) * 60000
    assert _run_to(pub, clock, end + 5000, ms=True) == [] and pub.held_minute == m0 + 4
    _run_to(pub, clock, end + 15000, ms=True)
    assert pub.stats["burst_missing"] == 4 and pub.stats["frames_held"] == 3


def test_the_closing_minutes_late_burst_is_one_complete_frame_and_its_bound_is_its_own():
    """(the late close: 12-21 the 15:59 bars came 5-10 s after 16:00; 12-15 / 12-16 before 16:01:05.) The regular
    session's last minute is held to MINUTE_FRAMES_GRACE_MAX_CLOSE_S, not the 15 s of any other minute: its bars at
    +22 s are ONE complete frame, nothing LATE in the next one, and it is no hole."""
    m0 = fx._unix(DAY, 15, 59) // 60
    end = (m0 + 1) * 60000
    for late_ms in (8000, 22000):
        r2, clock = R2(), {"ms": 0}
        pub = _bpub(r2, clock, early_s=0, grace_max_close_s=30)
        _busy(pub, clock, m0)
        for ms in range(5000, late_ms, 1000):
            assert _run_to(pub, clock, end + ms, ms=True) == [], (late_ms, ms)
        _arrive(pub, clock, end + late_ms, m0, TEN[:6])
        _arrive(pub, clock, end + late_ms + 250, m0, TEN[6:])
        assert _run_to(pub, clock, end + late_ms + 400, ms=True) == []               # still arriving
        built = _run_to(pub, clock, end + late_ms + 550, ms=True)
        assert [f["minute"] for f in built] == [m0] and built[0]["complete"] is True, late_ms
        f = _frame(r2, "1559")
        assert [(b["minute"], b["kind"], len(b["rows"])) for b in f["blocks"]] == [(m0, mf.KIND_ONTIME, 10)]
        _arrive(pub, clock, end + 61000, m0 + 1, TEN[:4])
        _run_to(pub, clock, end + 65000, ms=True)
        assert all(b["kind"] == mf.KIND_ONTIME for b in _frame(r2, "1600")["blocks"])
        assert pub.stats["late"] == 0 and pub.stats["burst_missing"] == 0 and _unp(pub) == set(), late_ms
    # nothing by its own bound: the closing minute is a hole too (12-18)
    r2, clock = R2(), {"ms": 0}
    pub = _bpub(r2, clock, early_s=0, grace_max_close_s=30)
    _busy(pub, clock, m0)
    assert _run_to(pub, clock, end + 29900, ms=True) == [] and _unp(pub) == set()
    assert _run_to(pub, clock, end + 30000, ms=True) == []
    assert _unp(pub) == {mf.seq_of_minute(m0)[1]} and _frame(r2, "1559") is None
    # ...and 16:00, the first post-market minute, is never one: empty after the busy close, it is built complete
    r2, clock = R2(), {"ms": 0}
    m16 = fx._unix(DAY, 16, 0) // 60
    pub = _bpub(r2, clock, early_s=0)
    _busy(pub, clock, m16)
    built = _run_to(pub, clock, (m16 + 1) * 60000 + 15000, ms=True)
    assert [f["minute"] for f in built] == [m16] and built[0]["complete"] is True and pub.stats["burst_missing"] == 0


def test_a_half_days_closing_minute_is_1259_and_its_afternoon_is_post_market():
    half = "2026-11-27"                                           # the day after Thanksgiving: the close is 13:00 ET
    def at(hh, mm):
        return fx._unix(half, hh, mm) // 60
    def held_until(m, **kw):
        r2, clock = R2(), {"ms": 0}
        pub = _bpub(r2, clock, early_s=0, grace_max_close_s=30, **kw)
        clock["ms"] = m * 60000 + 1000
        for sym in TEN:
            pub.on_am(sym, _am(m - 1))
        _run_to(pub, clock, m * 60 + 5)
        end = (m + 1) * 60000
        for ms in (5000, 15000, 29900, 30000):
            if _run_to(pub, clock, end + ms, ms=True) or pub.held_minute is None:
                return ms, pub
        return None, pub
    ms, pub = held_until(at(12, 59))
    assert ms == 30000 and pub.stats["burst_missing"] == 1        # the closing minute: its own bound, then a hole
    ms, pub = held_until(at(12, 58))
    assert ms == 15000 and pub.stats["burst_missing"] == 1        # any other regular minute: 15 s
    ms, pub = held_until(at(13, 0))
    assert ms == 15000 and pub.stats["burst_missing"] == 0 and pub.stats["frames"] == 2   # post-market: built, complete
    ms, pub = held_until(at(15, 59))
    assert ms == 15000 and pub.stats["burst_missing"] == 0        # 15:59 on a half day is an ordinary post-market minute


def test_a_quiet_extended_hours_minute_is_complete_as_before():
    for hh, mm, syms, at_ms in ((8, 0, TEN, 15000), (19, 30, TEN, 15000), (9, 29, TEN, 15000), (8, 0, TEN[:3], 5000)):
        r2, clock = R2(), {"ms": 0}
        m0 = fx._unix(DAY, hh, mm) // 60
        pub = _bpub(r2, clock, early_s=0)
        _busy(pub, clock, m0, syms)
        end = (m0 + 1) * 60000
        assert _run_to(pub, clock, end + at_ms - 100, ms=True) == [], (hh, mm)       # (after a busy minute: held; a thin: not)
        built = _run_to(pub, clock, end + at_ms, ms=True)
        assert [f["minute"] for f in built] == [m0] and built[0]["complete"] is True, (hh, mm)
        assert built[0]["blocks"][0][2] == {} and _unp(pub) == set() and pub.stats["burst_missing"] == 0, (hh, mm)
    # ...and 09:30, the first regular minute, IS judged
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 9, 30) // 60
    pub = _bpub(r2, clock, early_s=0)
    _busy(pub, clock, m0)
    assert _run_to(pub, clock, (m0 + 1) * 60000 + 15000, ms=True) == [] and pub.stats["burst_missing"] == 1


def test_the_never_came_rule_is_off_by_name_with_the_bound_off_and_on_a_day_that_is_no_session(monkeypatch):
    m0 = fx._unix(DAY, 10, 0) // 60
    end = (m0 + 1) * 60000
    for kw, at_ms in (({"burst_missing": False}, 15000), ({"grace_max_s": 0}, 5000)):
        r2, clock = R2(), {"ms": 0}
        pub = _bpub(r2, clock, early_s=0, **kw)
        _busy(pub, clock, m0)
        assert _run_to(pub, clock, end + at_ms - 100, ms=True) == []
        built = _run_to(pub, clock, end + at_ms, ms=True)
        assert [f["minute"] for f in built] == [m0] and built[0]["complete"] is True, kw
        assert pub.stats["burst_missing"] == 0 and _unp(pub) == set(), kw
    r2, clock = R2(), {"ms": 0}                                   # a holiday (the calendar says no session): as before
    monkeypatch.setattr(mfp, "_is_trading_day", lambda day: False)
    pub = _bpub(r2, clock, early_s=0)
    _busy(pub, clock, m0)
    built = _run_to(pub, clock, end + 15000, ms=True)
    assert [f["minute"] for f in built] == [m0] and built[0]["complete"] is True and pub.stats["burst_missing"] == 0


def test_a_minute_an_earlier_epoch_published_is_never_held_nor_unproved():
    """A restart inside the minute after a published one: the new epoch gets a late bar of the busy minute before, and
    nothing for the one the old epoch already published. That seq is proven: not held, not skipped, not unproven."""
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    def make(epoch):
        return mfp.Publisher(put=r2.put, get=r2.get, live=lambda: True, grace_s=5, roll_every=1, epoch=epoch,
                             now_ms=lambda: clock["ms"], prefix="live1m/", with_av=False, early_s=0, grace_max_s=15,
                             busy_rows=1)
    a = make(42)
    _busy(a, clock, m0)
    _arrive(a, clock, (m0 + 1) * 60000 + 1000, m0, TEN)
    _run_to(a, clock, (m0 + 1) * 60000 + 5000, ms=True)
    seq0 = mf.seq_of_minute(m0)[1]
    assert mf.decode_today(r2.objects[f"live1m/{DAY}/today.bin"])["seq"] == seq0
    clock["ms"] = (m0 + 1) * 60000 + 20000
    b = make(43)
    b.on_am("S00", _am(m0 - 1, 11.0))                             # late news of 09:59, to the new epoch
    _run_to(b, clock, (m0 + 1) * 60000 + 21000, ms=True)
    assert b.floor_seq == seq0 and b.last_minute == m0            # 09:59 and 10:00 passed: nothing held
    assert b.held_minute is None and _unp(b) == set() and b.stats["burst_missing"] == 0 and b.stats["frames_held"] == 0


def test_a_restart_while_a_frame_is_held_leaves_the_minute_never_published_and_unproven():
    """The publisher dies holding 10:00 for its burst. The new epoch publishes nothing for it (its bars went to the old
    process, or never came): its first frame links past it and the seq is unproven, exactly a restart's hole."""
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    def make(epoch):
        return mfp.Publisher(put=r2.put, get=r2.get, live=lambda: True, grace_s=5, roll_every=1, epoch=epoch,
                             now_ms=lambda: clock["ms"], prefix="live1m/", with_av=False, early_s=0, grace_max_s=15,
                             busy_rows=4)
    a = make(42)
    _busy(a, clock, m0)
    end = (m0 + 1) * 60000
    seq0 = mf.seq_of_minute(m0)[1]
    assert _run_to(a, clock, end + 7000, ms=True) == [] and a.held_minute == m0       # held ... and the process is gone
    clock["ms"] = end + 40000
    b = make(43)
    b.note_connected(clock["ms"])
    _arrive(b, clock, end + 61000, m0 + 1, TEN)
    _run_to(b, clock, end + 65000, ms=True)                       # (its first frame is incomplete: the socket connected in it)
    _arrive(b, clock, end + 121000, m0 + 2, TEN)
    built = _run_to(b, clock, end + 125000, ms=True)
    assert [f["minute"] for f in built] == [m0 + 2] and built[0]["complete"] is True
    assert _frame(r2, "1000") is None and _frame(r2, "1001")["prev_seq"] == seq0 - 1
    assert seq0 in b.unproven and b.stats["burst_missing"] == 0   # a restart's hole: the general repair's
    assert json.loads(r2.objects[f"live1m/{DAY}/head.json"])["unproven"][-1][0] == seq0


def test_a_socket_that_was_not_live_while_a_frame_was_held_makes_it_incomplete():
    r2, clock = R2(), {"ms": 0}
    live = {"on": True}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _bpub(r2, clock, early_s=0, live=lambda: live["on"])
    _busy(pub, clock, m0)
    end = (m0 + 1) * 60000
    seq0 = mf.seq_of_minute(m0)[1]
    assert _run_to(pub, clock, end + 5000, ms=True) == [] and pub.held_minute == m0
    live["on"] = False
    assert _run_to(pub, clock, end + 6000, ms=True) == []         # the socket drops while it is held
    live["on"] = True
    pub.note_connected(end + 7000)
    _arrive(pub, clock, end + 8000, m0, TEN)                      # the burst, after the reconnect
    built = _run_to(pub, clock, end + 8300, ms=True)
    assert [f["minute"] for f in built] == [m0] and built[0]["complete"] is False
    assert _frame(r2, "1000")["flags"] & mf.FLAG_INCOMPLETE and _unp(pub) == {seq0}
    assert pub.stats["burst_missing"] == 0 and pub.stats["incomplete_frames"] == 1


def test_a_frame_held_almost_to_its_bound_leaves_the_next_minute_its_own_times_and_the_chain_intact():
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _bpub(r2, clock)
    _busy(pub, clock, m0)
    end = (m0 + 1) * 60000
    seq0 = mf.seq_of_minute(m0)[1]
    for ms in (5000, 10000, 13000):
        assert _run_to(pub, clock, end + ms, ms=True) == []
    _arrive(pub, clock, end + 13500, m0, TEN)
    built = _run_to(pub, clock, end + 13800, ms=True)
    assert [f["minute"] for f in built] == [m0] and built[0]["complete"] is True
    assert _earlies(r2) == []                                     # (10:00's early file: nothing had arrived by its deadline)
    _arrive(pub, clock, end + 61000, m0 + 1, TEN)
    _run_to(pub, clock, end + 61400, ms=True)
    assert _earlies(r2) == []
    _run_to(pub, clock, end + 61500, ms=True)                     # the floor: the burst is in, like the minute before
    assert _earlies(r2) == [f"live1m/{DAY}/1001.early.bin"]
    assert _run_to(pub, clock, end + 64900, ms=True) == []
    built = _run_to(pub, clock, end + 65000, ms=True)
    assert [f["minute"] for f in built] == [m0 + 1]
    assert _frame(r2, "1001")["prev_seq"] == seq0 and _frame(r2, "1000")["prev_seq"] == seq0 - 1
    assert _unp(pub) == set() and pub.stats["late"] == 0 and pub.stats["held_ms_max"] == 8800


def test_the_log_says_the_burst_numbers_without_a_probe(caplog):
    """One `[minute-frames] stats` line every STATS_LOG_FRAMES frames, a line for a frame held past the grace, and a
    warning for a burst that never came."""
    import logging
    caplog.set_level(logging.INFO, logger=mfp._log.name)
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 8) // 60                               # seq 368; the stats line goes with seq 369 (10:09)
    pub = _bpub(r2, clock, early_s=2.5)
    _busy(pub, clock, m0)
    end = (m0 + 1) * 60000
    assert _run_to(pub, clock, end + 5000, ms=True) == []         # 10:08: nothing at the grace: held
    _arrive(pub, clock, end + 7000, m0, TEN)                      # ...2.3 s, for its burst
    _run_to(pub, clock, end + 7300, ms=True)
    assert not [r for r in caplog.records if "stats through" in r.getMessage()]
    _arrive(pub, clock, end + 61100, m0 + 1, TEN)
    _run_to(pub, clock, end + 61500, ms=True)                     # its early file, by the burst's end
    _run_to(pub, clock, end + 65000, ms=True)                     # 10:09: the tenth frame of its ten
    _run_to(pub, clock, end + 125000, ms=True)
    _run_to(pub, clock, end + 135000, ms=True)                    # 10:10: never came
    msgs = [r.getMessage() for r in caplog.records]
    held = [m for m in msgs if "held" in m and "past the grace" in m]
    assert held == ["[minute-frames] 1008 held 2.3 s past the grace for its burst (10 rows)"]
    stats = [m for m in msgs if "stats through" in m]
    assert len(stats) == 1 and stats[0].startswith("[minute-frames] stats through 1009: ")
    for part in ("frames=3 ", "held=1 ", "held_ms_max=2300 ", "burst_missing=0 ", "early_quiet=1 ", "early_missed_rows=0 ",
                 "| burst_end_lag_ms <=1000:1 <=1500:1 <=10000:1 ", "| burst_gap_max_ms <=50:3 ", "| early_at_ms <=1500:1"):
        assert part in stats[0] + " ", (part, stats[0])
    warn = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert [w.getMessage() for w in warn] == [
        "[minute-frames] no burst for 1010 (0 of ~10 rows): NOT published, unproven (the repair proves it)"]
    assert "burst_missing=1 " in pub.stats_line(370) and f"unproven={len(pub.unproven)} " in pub.stats_line(370)
    assert pub.status()["burst_missing"] == 1 and pub.status()["burst_missing_on"] is True


def test_a_frame_waits_while_its_bars_are_still_arriving_at_the_grace():
    """(12-17: 170 of the closing minute's 8,578 bars came just after the grace and rode the next frame as LATE.)"""
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _bpub(r2, clock, early_s=0)
    _busy(pub, clock, m0)
    end = (m0 + 1) * 60000
    _arrive(pub, clock, end + 4000, m0, TEN[:8])
    _arrive(pub, clock, end + 4900, m0, TEN[8:9])
    assert _run_to(pub, clock, end + 5000, ms=True) == [] and pub.held_minute == m0
    _arrive(pub, clock, end + 5100, m0, TEN[9:])
    assert _run_to(pub, clock, end + 5300, ms=True) == []
    built = _run_to(pub, clock, end + 5400, ms=True)
    assert [f["minute"] for f in built] == [m0] and set(built[0]["blocks"][0][2]) == set(TEN)
    assert pub.stats["late"] == 0


def test_a_frame_is_not_held_after_a_thin_minute_nor_when_its_burst_came_nor_outside_the_session():
    m0 = fx._unix(DAY, 10, 0) // 60
    end = (m0 + 1) * 60000
    # the minute before was thin (3 rows < busy_rows 4) in the PRE-MARKET: built at the grace, empty
    r2, clock = R2(), {"ms": 0}
    m8 = fx._unix(DAY, 8, 0) // 60
    pub = _bpub(r2, clock, early_s=0)
    _busy(pub, clock, m8, TEN[:3])
    assert [f["minute"] for f in _run_to(pub, clock, (m8 + 1) * 60000 + 5000, ms=True)] == [m8] and pub.stats["frames_held"] == 0
    # a twentieth of the busy minute before came (HOLD_SHARE; here 1 of 10), and went quiet: the burst came
    r2, clock = R2(), {"ms": 0}
    pub = _bpub(r2, clock, early_s=0)
    _busy(pub, clock, m0)
    _arrive(pub, clock, end + 1100, m0, TEN[:1])
    assert [f["minute"] for f in _run_to(pub, clock, end + 5000, ms=True)] == [m0] and pub.stats["frames_held"] == 0
    # ...but less than a twentieth has not (40 before, 1 now)
    r2, clock = R2(), {"ms": 0}
    pub = _bpub(r2, clock, early_s=0)
    _busy(pub, clock, m0, [f"T{i:02d}" for i in range(40)])
    _arrive(pub, clock, end + 1100, m0, ["T00"])
    assert _run_to(pub, clock, end + 5000, ms=True) == [] and pub.stats["frames_held"] == 1
    # 20:00 ET after a busy 19:59: outside the session nothing is published, so nothing is held
    m20 = fx._unix(DAY, 20, 0) // 60
    r2, clock = R2(), {"ms": 0}
    pub = _bpub(r2, clock, early_s=0)
    _busy(pub, clock, m20)
    assert _run_to(pub, clock, (m20 + 1) * 60000 + 5000, ms=True) == []
    assert pub.last_minute == m20 and pub.held_minute is None and pub.stats["frames_held"] == 0


def test_status_measures_each_minutes_burst():
    """`burst_end_lag_ms` (when a minute's LAST new bar came) and `burst_gap_max_ms` (its longest pause): the numbers
    that must gate any change of the quiet time or the grace."""
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _bpub(r2, clock)
    _busy(pub, clock, m0)                                         # (its own burst: all at 1.0 s, no pause)
    end = (m0 + 1) * 60000
    _arrive(pub, clock, end + 1100, m0, TEN[:5])
    _arrive(pub, clock, end + 1250, m0, TEN[5:8])
    _arrive(pub, clock, end + 1900, m0, TEN[8:])
    clock["ms"] = end + 3000
    pub.on_am(TEN[0], _am(m0, 11.0))                              # a repeat is not a NEW bar: the burst is not moved
    _run_to(pub, clock, end + 5000, ms=True)
    st = pub.status()
    assert st["burst_end_lag_ms"]["<=1000"] == 1 and st["burst_end_lag_ms"]["<=2000"] == 1
    assert sum(st["burst_end_lag_ms"].values()) == 2
    assert st["burst_gap_max_ms"]["<=50"] == 1 and st["burst_gap_max_ms"]["<=1000"] == 1
    assert st["early_min_s"] == 1.5 and st["grace_max_s"] == 15.0 and st["burst_quiet_s"] == 0.3
    assert pub.burst == {} and pub._early_rows == {}              # nothing of a built minute is kept


def test_the_burst_rules_are_on_by_default_and_named_by_env(monkeypatch):
    for k in ("MINUTE_FRAMES_EARLY_MIN_S", "MINUTE_FRAMES_BURST_QUIET_S", "MINUTE_FRAMES_EARLY_SHARE",
              "MINUTE_FRAMES_GRACE_MAX_S", "MINUTE_FRAMES_BUSY_ROWS", "MINUTE_FRAMES_EARLY_S", "MINUTE_FRAMES_GRACE_S",
              "MINUTE_FRAMES_GRACE_MAX_CLOSE_S", "MINUTE_FRAMES_BURST_MISSING", "MINUTE_FRAMES_REPAIR_MAX_BURST_PER_DAY"):
        monkeypatch.delenv(k, raising=False)
    p = mfp.Publisher(put=lambda *a: True, now_ms=lambda: 0)
    assert (p.early_ms, p.early_min_ms, p.quiet_ms, p.early_share, p.grace_ms, p.grace_max_ms, p.busy_rows) == \
        (2500, 1500, 300, 0.9, 5000, 15000, 1000)
    assert (p.grace_max_close_ms, p.burst_missing_on, p.repair_max_burst) == (30000, True, 24)
    monkeypatch.setenv("MINUTE_FRAMES_EARLY_MIN_S", "0")
    monkeypatch.setenv("MINUTE_FRAMES_GRACE_MAX_S", "0")
    p = mfp.Publisher(put=lambda *a: True, now_ms=lambda: 0)
    assert p.early_min_ms == 0 and p.grace_max_ms == 0            # each off by name: the fixed times, as before
    assert p.grace_max_close_ms == 0                              # ...and the closing minute's bound goes with it
    monkeypatch.setenv("MINUTE_FRAMES_EARLY_MIN_S", "2")
    monkeypatch.setenv("MINUTE_FRAMES_GRACE_MAX_S", "5")          # not above the grace: off
    monkeypatch.setenv("MINUTE_FRAMES_BURST_QUIET_S", "0.5")
    p = mfp.Publisher(put=lambda *a: True, now_ms=lambda: 0)
    assert (p.early_min_ms, p.grace_max_ms, p.quiet_ms) == (2000, 0, 500)
    monkeypatch.setenv("MINUTE_FRAMES_GRACE_MAX_S", "40")         # the closing minute's bound is never below the other
    monkeypatch.setenv("MINUTE_FRAMES_EARLY_SHARE", "0.8")
    monkeypatch.setenv("MINUTE_FRAMES_BUSY_ROWS", "500")
    p = mfp.Publisher(put=lambda *a: True, now_ms=lambda: 0)
    assert (p.grace_max_ms, p.grace_max_close_ms, p.early_share, p.busy_rows) == (40000, 40000, 0.8, 500)
    monkeypatch.setenv("MINUTE_FRAMES_GRACE_MAX_CLOSE_S", "60")
    assert mfp.Publisher(put=lambda *a: True, now_ms=lambda: 0).grace_max_close_ms == 60000
    for raw, want in (("0", False), (" OFF ", False), ("false", False), ("no", False), ("", True), ("1", True),
                      ("on", True), ("nonsense", True)):
        monkeypatch.setenv("MINUTE_FRAMES_BURST_MISSING", raw)
        assert mfp.Publisher(put=lambda *a: True, now_ms=lambda: 0).burst_missing_on is want, raw
    monkeypatch.setenv("MINUTE_FRAMES_REPAIR_MAX_BURST_PER_DAY", "3")
    assert mfp.Publisher(put=lambda *a: True, now_ms=lambda: 0).repair_max_burst == 3
    monkeypatch.setenv("MINUTE_FRAMES_BUSY_ROWS", "many")         # unparseable: the default
    assert mfp.Publisher(put=lambda *a: True, now_ms=lambda: 0).busy_rows == 1000


def test_status_counts_each_first_am_bar_by_how_late_it_arrived():
    """The measurement a lower grace needs (see the module header): FIRST bars only, on time or late; a repeat or a
    rebroadcast correction is not a first bar."""
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    pub = _pub(r2, clock)
    end = (m0 + 1) * 60000
    clock["ms"] = end + 800
    pub.on_am("AAPL", _am(m0, 10.0))                         # 0.8 s after the minute's end
    pub.on_am("AAPL", _am(m0, 10.0))                         # the same bar again: not a first bar
    clock["ms"] = end + 3500
    pub.on_am("NVDA", _am(m0, 100.0))                        # 3.5 s
    _run_to(pub, clock, (m0 + 1) * 60 + 5)
    clock["ms"] = end + 7000
    pub.on_am("MSFT", _am(m0, 400.0))                        # 7 s: after the frame, rides as LATE
    pub.on_am("AAPL", _am(m0, 10.01))                        # a correction (REPLACE): not a first bar
    lag = pub.status()["am_first_lag_ms"]
    assert {k: v for k, v in lag.items() if v} == {"<=1000": 1, "<=4000": 1, "<=10000": 1}
    assert pub.stats["late"] == 1 and pub.stats["replaced"] == 1


def test_the_reader_loop_never_runs_the_r2_read_or_the_encode():
    """day_needed + start_day are what the loop does; load_day (the R2 read, the re-compress)
    and encode_pending are handed to asyncio.to_thread in _run."""
    import inspect
    src = inspect.getsource(mfp._run)
    assert "to_thread(p.load_day" in src and "to_thread(p.encode_pending" in src and "to_thread(p.flush_uploads" in src


# ── OFF means off: the universe feed is unchanged ────────────────────────────────

def test_flag_off_hands_bar_stream_the_very_same_on_am(monkeypatch):
    monkeypatch.delenv("MINUTE_FRAMES_ENABLED", raising=False)
    assert bars_live_ingest.universe_am_handler() is bars_live_ingest.on_am
    mfp._reset_for_tests()

    async def go():
        return bars_live_ingest.start_minute_frames(asyncio.get_running_loop())
    assert asyncio.run(go()) is False and mfp._task is None
    bars_live_ingest.note_gap_connect()
    assert mfp._publisher is None


def test_flag_on_feeds_both_and_the_publisher_cannot_break_the_forwarder(monkeypatch):
    monkeypatch.setenv("MINUTE_FRAMES_ENABLED", "1")
    seen = []
    monkeypatch.setattr(bars_live_ingest, "on_am", lambda s, b: seen.append(("ingest", s)))

    def boom(s, b):
        raise RuntimeError("publisher broke")
    monkeypatch.setattr(mfp, "on_am", boom)
    h = bars_live_ingest.universe_am_handler()
    assert h is not bars_live_ingest.on_am
    h("AAPL", {"t": 0})
    assert seen == [("ingest", "AAPL")]


def test_bar_stream_wires_the_handler_and_the_hooks():
    src = (ROOT / "api" / "services" / "bar_stream.py").read_text(encoding="utf-8")
    assert "on_universe_am=(bars_live_ingest.universe_am_handler() if universe else None)" in src
    assert "bars_live_ingest.start_minute_frames(asyncio.get_running_loop())" in src
    assert "bars_live_ingest.note_gap_connect()" in src


# ── the edge path sits inside the member cookie's scope ──────────────────────────

def test_live1m_edge_prefix_is_inside_the_hist_cookie_path():
    from api import chart_edge_token as cet
    js = (ROOT / "edge" / "bars-edge-router" / "live1m.js").read_text(encoding="utf-8")
    prefix = js.split('export const LIVE1M_PREFIX = "', 1)[1].split('"', 1)[0]
    assert prefix.startswith(cet.HIST_COOKIE_PATH + "/"), prefix
    consumer = (ROOT / "app" / "src" / "lib" / "minuteFrames" / "consumer.js").read_text(encoding="utf-8")
    assert f"export const DEFAULT_BASE = '{prefix}v1'" in consumer


# ── fixtures: the browser and the edge are pinned to THESE bytes ─────────────────

def test_fixtures_are_what_the_encoder_and_the_publisher_write_today():
    built = fx.build_all()
    if os.environ.get("UPDATE_MINUTE_FRAME_FIXTURES") == "1":
        fx.write_all()
    def on_disk(n):
        b = (fx.FIXTURE_DIR / n).read_bytes()
        return b.replace(b"\r\n", b"\n") if n.endswith(".json") else b      # .bin is binary (.gitattributes)

    stale = [n for n, data in built.items() if not (fx.FIXTURE_DIR / n).exists() or on_disk(n) != data]
    assert not stale, f"fixtures out of date (UPDATE_MINUTE_FRAME_FIXTURES=1 regenerates): {stale}"


def test_day_fixture_frames_carry_the_late_bar_and_the_exact_correction():
    raw = (fx.FIXTURE_DIR / "day_regular.today.bin").read_bytes()
    t = mf.decode_today(raw)
    kinds = [b["kind"] for f in t["frames"] for b in f["blocks"] if b["kind"]]
    assert sorted(kinds) == [mf.KIND_LATE, mf.KIND_REPLACE]
    assert [f["seq"] for f in t["frames"]] == list(range(960))
    assert all(f["prev_seq"] == (f["seq"] - 1 if f["seq"] else mf.NO_SEQ) for f in t["frames"])


def test_daily_day_fixture_each_epochs_first_post_close_frame_carries_every_row():
    """What the device's trust rule (app/src/lib/minuteFrames/consumer.js, DAILY) stands on, read from frames the
    real Publisher wrote (its feed models the post-close rows only): no section before the feed has rows; an epoch's
    FIRST section holds every row the feed has; every
    later one only rows that changed; the restart is a new epoch whose first frame links to the last published one
    (a hole the publisher has, which loses no row) and carries every row again."""
    t = mf.decode_today((fx.FIXTURE_DIR / "day_daily.today.bin").read_bytes())
    close = mfp.regular_close_seq(20261119)
    frames = t["frames"]
    assert all("daily" not in f for f in frames if f["seq"] < close)
    with_daily = [f for f in frames if "daily" in f]
    assert with_daily[0]["seq"] == close
    epochs = sorted({f["epoch"] for f in with_daily})
    assert len(epochs) == 2
    for ep in epochs:
        mine = [f for f in with_daily if f["epoch"] == ep]
        first = mine[0]
        held = dict(first["daily"])
        assert set(first["daily"]) >= {"DENSE", "THIN", "RTHONLY", "BRK-B", "SUBPENNY"}
        for f in mine[1:]:
            assert all(held.get(s) != r for s, r in f["daily"].items()), f["seq"]   # only changes ride
            held.update(f["daily"])
    second = next(f for f in frames if f["epoch"] == epochs[1])
    before = [f for f in frames if f["seq"] < second["seq"]][-1]
    assert second["prev_seq"] == before["seq"] and second["seq"] > before["seq"] + 1
    assert set(next(f for f in with_daily if f["epoch"] == epochs[1])["daily"]) == set(fx.daily_feed(20261119, fx.DAILY_RESTART[1]))


def test_status_carries_the_publisher_only_when_on(monkeypatch):
    monkeypatch.delenv("MINUTE_FRAMES_ENABLED", raising=False)
    assert "minute_frames" not in bars_live_ingest.status()
    monkeypatch.setenv("MINUTE_FRAMES_ENABLED", "1")
    mfp._reset_for_tests()
    assert bars_live_ingest.status()["minute_frames"] == {"enabled": True, "running": False}


def test_a_stray_old_bar_at_startup_never_waits_in_memory_forever():
    r2, clock = R2(), {"ms": 0}
    m0 = fx._unix(DAY, 10, 0) // 60
    clock["ms"] = (m0 + 1) * 60000                  # the process comes up at 10:01
    pub = _pub(r2, clock)
    pub.on_am("OLD", _am(m0 - 10))                  # ten minutes old: never published, never held
    pub.on_am("AAPL", _am(m0))
    _run_to(pub, clock, (m0 + 1) * 60 + 5)
    assert pub.pending == {} and pub.stats["too_late"] == 1
    assert sorted(k[-8:] for k in r2.objects if k.endswith(".bin") and "today" not in k) == ["1000.bin"]


# ── the DAILY section after the close (MINUTE_FRAMES_WITH_DAILY) ────────────────────

def test_the_daily_section_round_trips_exactly_and_is_absent_unless_given():
    m = 29_000_000
    daily = {"AAPL": (342.865, 344.34, 340.24, 342.845, 77589154.0),
             "ONLYDAILY": (1.0 / 3.0, 0.5, 0.25, 0.4, 12.0),              # no exact scale: float64
             "BRK-B": (570.0, 571.25, 568.5, 570.0, 6608999.0)}
    raw = mf.encode_frame(day=20261120, seq=720, prev_seq=719, epoch=1, minute=m,
                          blocks=[(m, mf.KIND_ONTIME, {"AAPL": (342.9, 343.0, 342.8, 342.95, 1000.0)})],
                          daily=daily)
    fr = mf.decode_frame(mf.gzip_bytes(raw))
    assert fr["flags"] & mf.FLAG_DAILY
    assert set(fr["daily"]) == set(daily)
    for sym, row in daily.items():
        assert all(_same_bits(a, b) for a, b in zip(fr["daily"][sym], row)), sym
    assert fr["blocks"][0]["rows"]["AAPL"][3] == 342.95                     # the minute block is untouched
    for none in (None, {}):
        plain = mf.decode_frame(mf.encode_frame(day=20261120, seq=720, prev_seq=719, epoch=1, minute=m,
                                                blocks=[(m, mf.KIND_ONTIME, {})], daily=none))
        assert "daily" not in plain and not plain["flags"] & mf.FLAG_DAILY


def test_daily_rows_with_the_prev_close_round_trip_and_set_their_flag():
    """Review of PR 3.4 (MEDIUM): the DAILY rows carry the snapshot's prevDay close, so a device can refuse a row whose
    basis moved overnight (a split its seed does not know). 5-value rows set no flag and decode as before."""
    m = 29_000_000
    daily = {"AAPL": (150.01, 151.25, 149.5, 150.37, 51_234_567.0, 149.12), "X": (1.0, 2.0, 0.5, 1.5, 9.0, None)}
    fr = mf.decode_frame(mf.encode_frame(day=20261120, seq=720, prev_seq=719, epoch=1, minute=m,
                                         blocks=[(m, mf.KIND_ONTIME, {})], daily=daily))
    assert fr["flags"] & mf.FLAG_DAILY_PREV
    assert fr["daily"]["AAPL"] == daily["AAPL"]
    assert fr["daily"]["X"][:5] == daily["X"][:5] and fr["daily"]["X"][5] is None
    plain = mf.decode_frame(mf.encode_frame(day=20261120, seq=720, prev_seq=719, epoch=1, minute=m,
                                            blocks=[(m, mf.KIND_ONTIME, {})], daily={"A": (1.0, 2.0, 0.5, 1.5, 9.0)}))
    assert not plain["flags"] & mf.FLAG_DAILY_PREV and plain["daily"]["A"] == (1.0, 2.0, 0.5, 1.5, 9.0)


def test_the_snapshot_rows_carry_the_prev_day_close():
    snap = {"tickers": [
        {"ticker": "AAPL", "day": {"o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 100}, "prevDay": {"c": 1.4}},
        {"ticker": "NOPD", "day": {"o": 3, "h": 4, "l": 2.5, "c": 3.5, "v": 7}},
    ]}
    assert mfp.snapshot_daily_rows(snap, 20261130) == {"AAPL": (1.0, 2.0, 0.5, 1.5, 100, 1.4),
                                                       "NOPD": (3.0, 4.0, 2.5, 3.5, 7, None)}


def test_a_reader_that_ignores_the_daily_flag_refuses_the_frame_never_misreads_it():
    m = 29_000_000
    raw = bytearray(mf.encode_frame(day=20261120, seq=720, prev_seq=719, epoch=1, minute=m,
                                    blocks=[(m, mf.KIND_ONTIME, {"A": (1.0, 1.0, 1.0, 1.0, 1.0)})],
                                    daily={"A": (1.0, 2.0, 0.5, 1.5, 9.0)}))
    raw[5] &= ~mf.FLAG_DAILY & 0xFF                                     # a reader blind to the flag
    raw[-4:] = struct.pack("<I", __import__("zlib").crc32(bytes(raw[:-4])) & 0xFFFFFFFF)
    with pytest.raises(mf.FrameError, match="trailing"):
        mf.decode_frame(bytes(raw))


class _Daily:
    def __init__(self, rows=None, day=None):
        self.rows, self.day, self.asked = rows or {}, day, []

    def __call__(self, day):
        self.asked.append(day)
        return dict(self.rows) if self.day in (None, day) else None


def test_frames_carry_the_server_daily_rows_from_the_open_all_first_then_changes():
    """Zero-network PR 3.4: the server's D bar is the snapshot's `day` row ALL SESSION (bars_live_store writes it from
    the open), so the frames carry it from 09:30, not 16:00: the device's developing D bar is that row, exactly."""
    r2, clock = R2(), {"ms": 0}
    feed = _Daily({"AAPL": (1.0, 2.0, 0.5, 1.5, 100.0), "MSFT": (3.0, 4.0, 2.5, 3.5, 200.0)})
    pub = _pub(r2, clock, daily=feed)
    m0 = fx._unix(DAY, 9, 28) // 60
    clock["ms"] = (m0 + 1) * 60000
    pub.on_am("AAPL", _am(m0))
    _run_to(pub, clock, (m0 + 2) * 60 + 5)                         # 09:28 and 09:29: before the open
    _run_to(pub, clock, (m0 + 3) * 60 + 5)                         # 09:30: every symbol
    _run_to(pub, clock, (m0 + 4) * 60 + 5)                         # 09:31: nothing changed
    feed.rows["MSFT"] = (3.0, 4.5, 2.5, 4.25, 260.0)
    _run_to(pub, clock, (m0 + 5) * 60 + 5)                         # 09:32: only MSFT
    got = {k[-8:-4]: mf.decode_frame(v).get("daily") for k, v in r2.objects.items()
           if k.endswith(".bin") and "today" not in k}
    assert got["0928"] is None and got["0929"] is None
    assert got["0930"] == {"AAPL": (1.0, 2.0, 0.5, 1.5, 100.0), "MSFT": (3.0, 4.0, 2.5, 3.5, 200.0)}
    assert got["0931"] is None
    assert got["0932"] == {"MSFT": (3.0, 4.5, 2.5, 4.25, 260.0)}
    # replaying today.bin in order gives the newest row per symbol
    today = mf.decode_today(pub.today.snapshot())                   # every frame of the day so far
    newest = {}
    for f in today["frames"]:
        newest.update(f.get("daily") or {})
    assert newest["MSFT"][3] == 4.25 and newest["AAPL"][3] == 1.5


def test_a_half_day_closes_at_1300_and_a_restart_sends_every_row_again():
    assert mfp.regular_close_seq(20261127) == 13 * 60 - 240 and mfp.regular_close_seq(20261120) == 16 * 60 - 240
    r2, clock = R2(), {"ms": 0}
    feed = _Daily({"AAPL": (1.0, 2.0, 0.5, 1.5, 100.0)})
    pub = _pub(r2, clock, daily=feed)
    m0 = fx._unix("2026-11-27", 12, 59) // 60
    clock["ms"] = (m0 + 1) * 60000
    pub.on_am("AAPL", _am(m0))
    built = _run_to(pub, clock, (m0 + 2) * 60 + 5)
    assert [f["daily"] for f in built] == [{"AAPL": (1.0, 2.0, 0.5, 1.5, 100.0)}, None]   # 12:59 (from the open), 13:00
    assert pub.status()["daily_feed"] is None and pub.status()["with_daily"] is True
    pub.start_day(pub.load_day(20261127))                           # a new epoch's start forgets what was sent
    assert pub._daily_rows(20261127, mfp.regular_close_seq(20261127) + 5) == {"AAPL": (1.0, 2.0, 0.5, 1.5, 100.0)}


def test_without_the_feed_or_its_rows_a_frame_has_no_daily_section():
    assert _pub(R2(), {"ms": 0})._daily_rows(20261120, 800) is None
    pub = _pub(R2(), {"ms": 0}, daily=_Daily({"A": (1.0, 1.0, 1.0, 1.0, 1.0)}, day=20261119))
    assert pub._daily_rows(20261120, 800) is None                    # rows for another day are never used
    boom = _pub(R2(), {"ms": 0}, daily=lambda day: (_ for _ in ()).throw(RuntimeError("down")))
    assert boom._daily_rows(20261120, 800) is None


def test_the_daily_rows_are_bars_apis_own_parse_of_the_snapshot():
    snap = {"tickers": [{"ticker": "BRK.B", "day": {"o": 570, "h": 571.25, "l": 568.5, "c": 570, "v": 6608999.7}},
                        {"ticker": "PRE", "day": {"o": 0, "h": 0, "l": 0, "c": 0, "v": 0}},
                        {"ticker": "BCpC", "day": {"o": 20.5, "h": 21, "l": 20, "c": 20.55, "v": 10}}]}
    assert mfp.snapshot_daily_rows(snap, 20261120) == {"BRK-B": (570.0, 571.25, 568.5, 570.0, 6608999, None)}
    import inspect
    assert "daily_rows_from_snapshot" in inspect.getsource(mfp.snapshot_daily_rows)


def test_the_child_hands_over_every_row_once_then_only_changes_and_starts_over_each_day():
    state, a, b = {}, (1.0, 2.0, 0.5, 1.5, 100), (3.0, 4.0, 2.5, 3.5, 200)
    assert mfp.daily_changes(state, None) is None
    assert mfp.daily_changes(state, (20261120, {"A": a, "B": b})) == (20261120, {"A": a, "B": b})
    assert mfp.daily_changes(state, (20261120, {"A": a, "B": b})) is None
    assert mfp.daily_changes(state, (20261120, {"A": a, "B": b[:4] + (260,)})) == (20261120, {"B": b[:4] + (260,)})
    assert mfp.daily_changes(state, (20261123, {"A": a})) == (20261123, {"A": a})


def test_the_daily_feed_merges_the_changes_into_its_day_and_never_mutates_a_handed_out_dict():
    feed = mfp.DailyFeed(start_child=False)
    assert feed(20261120) is None
    feed.report((20261120, {"A": (1.0, 1.0, 1.0, 1.0, 1.0), "B": (2.0, 2.0, 2.0, 2.0, 2.0)}))
    held = feed(20261120)
    feed.report((20261120, {"B": (2.0, 2.5, 2.0, 2.5, 9.0)}))
    feed.report(("err", "provider down"))
    assert feed(20261120) == {"A": (1.0, 1.0, 1.0, 1.0, 1.0), "B": (2.0, 2.5, 2.0, 2.5, 9.0)}
    assert held["B"] == (2.0, 2.0, 2.0, 2.0, 2.0)                    # the dict an encode was iterating is untouched
    assert feed(20261121) is None and feed.counts == {"reports": 2, "errors": 1, "restarts": 0}
    feed.report((20261123, {"C": (5.0, 5.0, 5.0, 5.0, 5.0)}))      # a new day starts empty
    assert feed(20261123) == {"C": (5.0, 5.0, 5.0, 5.0, 5.0)} and feed(20261120) is None


def test_the_daily_feed_starts_only_with_its_flag(monkeypatch):
    started = []

    class _Fake:
        def __init__(self, *a, **k):
            started.append(1)

        def __call__(self, day):
            return None
    monkeypatch.setattr(mfp, "DailyFeed", _Fake)
    monkeypatch.setenv("MINUTE_FRAMES_WITH_DAILY", "0")
    mfp._reset_for_tests()
    assert mfp.publisher().daily is None and started == []
    # ON by default since 2026-11-28 (zero-network PR 3.4): unset is armed
    monkeypatch.delenv("MINUTE_FRAMES_WITH_DAILY", raising=False)
    mfp._reset_for_tests()
    assert isinstance(mfp.publisher().daily, _Fake) and started == [1]
    mfp._reset_for_tests()


def test_the_poll_reads_today_only_from_the_open_and_only_once_the_session_opened(monkeypatch):
    from api.services import massive, massive_adapter
    calls, opened = [], {"v": True}
    snap = {"tickers": [{"ticker": "AAPL", "day": {"o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 100}}]}

    class _R:
        value = snap
    monkeypatch.setattr(massive_adapter, "get", lambda path, **k: calls.append(path) or _R())
    monkeypatch.setattr(massive, "_regular_session_has_opened_today", lambda: opened["v"])
    at = lambda h, m: fx._unix("2026-11-20", h, m)                          # noqa: E731
    assert mfp.poll_daily_once(at(9, 29)) is None and calls == []           # before the open: no read
    assert mfp.poll_daily_once(at(9, 30)) == (20261120, {"AAPL": (1.0, 2.0, 0.5, 1.5, 100, None)})
    assert mfp.poll_daily_once(at(16, 0)) == (20261120, {"AAPL": (1.0, 2.0, 0.5, 1.5, 100, None)})
    calls.pop()
    assert mfp.poll_daily_once(at(20, 0)) is None and len(calls) == 1       # 20:00 is outside the session
    opened["v"] = False                                                     # a holiday: the snapshot is the prior session
    assert mfp.poll_daily_once(at(17, 0)) is None and len(calls) == 1
    assert mfp.poll_daily_once(fx._unix("2026-11-27", 13, 0)) is None       # half day, but not opened (stub)
    opened["v"] = True
    assert mfp.poll_daily_once(fx._unix("2026-11-27", 13, 0))[0] == 20261127
    assert mfp.poll_daily_once(fx._unix("2026-11-27", 12, 59))[0] == 20261127      # mid-session: the developing row
    assert mfp.poll_daily_once(fx._unix("2026-11-27", 9, 29)) is None


def test_the_browser_decoder_knows_every_flag_the_encoder_can_set():
    """ONE FACT IN TWO FILES: a flag bit the publisher can set and codec.js does not know is a frame every device
    refuses (consumer.js applies it as a gap). So a new FLAG_* here goes red until the browser decoder reads it,
    BEFORE anything arms it on stream-ingest. Parsed from codec.js, never restated."""
    import re
    js = (ROOT / "app" / "src" / "lib" / "minuteFrames" / "codec.js").read_text(encoding="utf-8")
    js_flags = {m[1]: int(m[2], 16) for m in re.finditer(r"export const (FLAG_[A-Z_]+) = 0x([0-9A-Fa-f]+)", js)}
    py_flags = {k: v for k, v in vars(mf).items() if k.startswith("FLAG_") and isinstance(v, int)}
    assert py_flags and js_flags == py_flags, (js_flags, py_flags)
    known = re.search(r"export const KNOWN_FLAGS = ([A-Z_ |]+)\n", js)[1]
    assert {s.strip() for s in known.split("|")} == set(py_flags), known


def test_the_monday_check_reads_the_newest_daily_row_per_symbol_from_the_frames():
    from tools import forming_daily_check as chk
    assert chk.FLAG_DAILY == mf.FLAG_DAILY
    m = fx._unix("2026-11-20", 16, 0) // 60

    def frame(minute, daily):
        return mf.decode_frame(mf.encode_frame(day=20261120, seq=720, prev_seq=719, epoch=1, minute=minute,
                                               blocks=[(minute, mf.KIND_ONTIME, {})], daily=daily))
    frames = [frame(m - 1, None), frame(m, {"AAPL": (1.0, 2.0, 0.5, 1.5, 100.0), "MSFT": (3.0, 3.0, 3.0, 3.0, 1.0)}),
              frame(m + 1, None), frame(m + 2, {"AAPL": (1.0, 2.0, 0.5, 1.75, 140.0)})]
    got = chk.daily_rows(frames, {"AAPL"})
    assert got == {"AAPL": ((1.0, 2.0, 0.5, 1.75, 140.0), 16 * 60 + 2)}


# ── C1 (review of PR 3.4): a quiet daily feed is never painted as a live D bar ─────────────────

class _Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


def test_a_daily_feed_that_stops_reporting_answers_stale_and_a_new_report_makes_it_current():
    clk = _Clock()
    feed = mfp.DailyFeed(start_child=False, poll_s=30, clock=clk)
    assert feed(20261130) is None                                   # nothing reported yet: no section, not stale
    feed.report((20261130, {"AAPL": (1.0, 2.0, 0.5, 1.5, 100.0)}))
    assert feed(20261130) == {"AAPL": (1.0, 2.0, 0.5, 1.5, 100.0)}
    clk.t += 2 * 30 + mfp.DAILY_STALE_SLACK_S                       # two polls and the slack: still current
    assert feed(20261130) == {"AAPL": (1.0, 2.0, 0.5, 1.5, 100.0)}
    clk.t += 1
    assert feed(20261130) is mfp.DAILY_STALE
    feed.report(("err", "vendor 503"))                              # a failed read is no proof of anything
    assert feed(20261130) is mfp.DAILY_STALE
    feed.report((20261130, {}))                                     # the child's heartbeat: an unchanged read
    assert feed(20261130) == {"AAPL": (1.0, 2.0, 0.5, 1.5, 100.0)}
    assert feed(20261127) is None                                   # another day: never this day's rows


def test_a_stale_feed_flags_the_frame_and_the_recovery_resends_every_row():
    r2, clock = R2(), {"ms": 0}
    state = {"stale": False}
    rows = {"AAPL": (1.0, 2.0, 0.5, 1.5, 100.0), "MSFT": (3.0, 4.0, 2.5, 3.5, 200.0)}
    pub = _pub(r2, clock, daily=lambda day: mfp.DAILY_STALE if state["stale"] else dict(rows))
    m0 = fx._unix(DAY, 11, 0) // 60
    clock["ms"] = (m0 + 1) * 60000
    pub.on_am("AAPL", _am(m0))
    _run_to(pub, clock, (m0 + 1) * 60 + 5)                          # 11:00: every row
    state["stale"] = True
    _run_to(pub, clock, (m0 + 2) * 60 + 5)                          # 11:01: the feed went quiet
    state["stale"] = False
    _run_to(pub, clock, (m0 + 3) * 60 + 5)                          # 11:02: back, NOTHING changed, yet every row
    got = {k[-8:-4]: mf.decode_frame(v) for k, v in r2.objects.items() if k.endswith(".bin") and "today" not in k}
    assert set(got["1100"]["daily"]) == {"AAPL", "MSFT"} and not got["1100"].get("daily_stale")
    assert got["1101"].get("daily_stale") is True and "daily" not in got["1101"]
    assert got["1101"]["flags"] & mf.FLAG_DAILY_STALE
    assert got["1102"]["daily"] == rows and not got["1102"].get("daily_stale")
    assert pub.stats["daily_stale_frames"] == 1


def test_a_dead_or_silent_daily_child_is_replaced_at_most_once_a_minute():
    clk = _Clock()
    feed = mfp.DailyFeed(start_child=False, poll_s=30, clock=clk, report_expected=lambda: True)

    class _Proc:
        def __init__(self, alive):
            self.alive, self.terminated = alive, False

        def is_alive(self):
            return self.alive

        def terminate(self):
            self.terminated = True

    started = []
    feed._start_child = lambda: started.append(1) or setattr(feed, "_proc", _Proc(True))
    feed._proc = _Proc(False)                                       # the child died
    feed(20261130)
    assert started == [1] and feed.counts["restarts"] == 1
    feed(20261130)
    assert started == [1]                                           # alive again, and within the minute
    feed.report((20261130, {"A": (1.0, 1.0, 1.0, 1.0, 1.0)}))
    clk.t += mfp.DAILY_RESTART_POLLS * 30 + 1                       # silent for four polls (alive but stuck)
    silent = feed._proc
    feed(20261130)
    assert started == [1, 1] and silent.terminated


class _AliveProc:
    def __init__(self):
        self.terminated = False

    def is_alive(self):
        return True

    def terminate(self):
        self.terminated = True


def test_on_a_weekend_or_holiday_the_silent_child_is_never_restarted():
    """F1 (review of PR 3.4): the publisher asks the feed every minute 04:00-20:00 on every calendar day; with no
    session opened today the child correctly reports nothing, and that silence must cost no restart."""
    clk = _Clock()
    feed = mfp.DailyFeed(start_child=False, poll_s=30, clock=clk, report_expected=lambda: False)
    started = []
    feed._start_child = lambda: started.append(1)
    feed._proc = _AliveProc()
    for _ in range(16 * 60):                                        # a whole publishing day, one frame a minute
        clk.t += 60
        assert feed(20261128) is None
    assert started == [] and feed.counts["restarts"] == 0 and not feed._proc.terminated


def test_a_fresh_child_gets_its_polls_before_it_can_be_judged_silent():
    clk = _Clock()
    feed = mfp.DailyFeed(start_child=False, poll_s=30, clock=clk, report_expected=lambda: True)
    procs = []

    def _start():
        procs.append(_AliveProc())
        feed._proc = procs[-1]
    feed._start_child = _start
    feed._proc = _AliveProc()
    clk.t += mfp.DAILY_RESTART_POLLS * 30 + 1                       # the first child was silent for four polls
    feed(20261130)
    assert len(procs) == 1                                          # replaced
    for _ in range(4):                                              # 30-120 s after ITS start: not judged yet
        clk.t += 30
        feed(20261130)
    assert len(procs) == 1 and not procs[0].terminated
    clk.t += 30                                                     # past four polls since ITS start: now it is
    feed(20261130)
    assert len(procs) == 2 and procs[0].terminated


def test_a_dead_child_is_replaced_even_when_no_report_is_expected():
    clk = _Clock()
    feed = mfp.DailyFeed(start_child=False, poll_s=30, clock=clk, report_expected=lambda: False)

    class _Dead:
        def is_alive(self):
            return False
    started = []
    feed._start_child = lambda: started.append(1)
    feed._proc = _Dead()
    feed(20261128)
    assert started == [1]


def test_the_child_reports_every_successful_read_even_an_unchanged_one(monkeypatch):
    got = iter([(20261130, {"A": (1.0, 2.0, 0.5, 1.5, 9.0)}), (20261130, {"A": (1.0, 2.0, 0.5, 1.5, 9.0)}), None])
    monkeypatch.setattr(mfp, "poll_daily_once", lambda: next(got))
    sent = []

    class _Q:
        def put(self, m):
            sent.append(m)

    calls = {"n": 0}

    def _sleep(_s):
        calls["n"] += 1
        if calls["n"] >= 3:
            raise KeyboardInterrupt

    monkeypatch.setattr(mfp.time, "sleep", _sleep)
    with pytest.raises(KeyboardInterrupt):
        mfp._daily_child(_Q(), 30)
    assert sent == [(20261130, {"A": (1.0, 2.0, 0.5, 1.5, 9.0)}), (20261130, {})]   # the 3rd poll was out of window


def test_the_daily_rows_are_read_on_the_encode_thread_never_in_tick():
    r2, clock = R2(), {"ms": 0}
    feed = _Daily({"AAPL": (1.0, 2.0, 0.5, 1.5, 100.0)})
    pub = _pub(r2, clock, daily=feed)
    m0 = fx._unix(DAY, 16, 0) // 60
    clock["ms"] = (m0 + 1) * 60000
    pub.on_am("AAPL", _am(m0))
    clock["ms"] = (m0 + 1) * 60000 + 5000
    pub.start_day(pub.load_day(pub.day_needed()))
    assert len(pub.tick()) == 1 and feed.asked == []                 # the loop thread built the frame alone
    pub.encode_pending()
    assert feed.asked == [20261118]


def test_av_and_the_daily_section_are_on_by_default_and_off_only_by_name(monkeypatch):
    """Zero-network PR 3.4 (2026-11-28): frames carry `av` and, from the open, the server's day row (the device's
    developing D bar), unless stream-ingest sets the variable to "0"."""
    for name, fn in (("MINUTE_FRAMES_WITH_AV", mfp._with_av), ("MINUTE_FRAMES_WITH_DAILY", mfp._with_daily)):
        monkeypatch.delenv(name, raising=False)
        assert fn() is True, name
        for off in ("0", "false", "off", "no"):
            monkeypatch.setenv(name, off)
            assert fn() is False, (name, off)
        monkeypatch.setenv(name, "1")
        assert fn() is True
    monkeypatch.delenv("MINUTE_FRAMES_WITH_AV", raising=False)
    assert mfp.Publisher(put=lambda *a: True).with_av is True
