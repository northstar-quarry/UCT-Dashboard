"""A LATE BEAT OF THE PRICE SERVER'S LOOP SAYS WHERE ITS TIME WENT (2026-12-31, bar_stream._loop_beat).

2026-12-31 20:00:05Z every live price was up to 6 s late. The log had the stack and the length, not the one thing that says what
to do about it: did the loop's thread work, did it wait for a processor (a busy machine), or for the interpreter's lock?

  L1 the numbers add up, for a loop that works and for one that sleeps
  L2 one line a minute, for the latest beat, and none for a minute without a late one
  L3 a stall says it in its own line; what the counters and the watch read is as before
  L4 a machine that does not say costs nothing but the numbers
"""
from __future__ import annotations

import asyncio
import logging
import re
import sys
import time

import pytest

from api.services import bar_stream as bs

linux = pytest.mark.skipif(sys.platform != "linux", reason="the kernel's numbers, as in production")
WENT = re.compile(r"of ([\d.]+)s it ran ([\d.]+), waited ([\d.]+) for a processor, ([\d.]+) for anything else")


@pytest.fixture(autouse=True)
def _beat_state(monkeypatch):
    monkeypatch.setattr(bs, "_loop_beat_mono", None)
    monkeypatch.setattr(bs, "_stall", {"count": 0, "max_s": 0.0, "last_s": 0.0, "last_at": None, "dumps": 0})


def _work(s: float) -> None:
    end = time.thread_time() + s
    while time.thread_time() < end:
        pass


@linux
def test_l1_work_is_work_and_sleep_is_sleep():
    a = bs._thread_times()
    t0 = time.monotonic()
    _work(0.3)
    b = bs._thread_times()
    took = time.monotonic() - t0
    got = [float(x) for x in WENT.search(bs._where_it_went(took, a, b)).groups()]
    assert abs(got[0] - took) < 0.02 and got[1] >= 0.27 and abs(sum(got[1:]) - got[0]) < 0.05
    a, t0 = bs._thread_times(), time.monotonic()
    time.sleep(0.3)
    got = [float(x) for x in WENT.search(bs._where_it_went(time.monotonic() - t0, a, bs._thread_times())).groups()]
    assert got[1] < 0.05 and got[3] > 0.2


def test_l1_a_busy_machine_is_told_apart():
    said = bs._where_it_went(6.0, (100.0, 7.0), (100.4, 12.1))
    assert [float(x) for x in WENT.search(said).groups()] == [6.0, 0.4, 5.1, 0.5]
    assert "0.00 for anything else" in bs._where_it_went(1.0, (0.0, 0.0), (0.9, 0.2)), "never a negative rest"


def _beats(monkeypatch, caplog, holds, minutes, level=logging.INFO):
    """Run the beat with the loop held up for `holds` seconds one after the other, `minutes[i]` being the wall clock's minute after."""
    wall = [600.0]
    monkeypatch.setattr(bs.time, "time", lambda: wall[0])

    async def go():
        t = asyncio.ensure_future(bs._loop_beat())
        await asyncio.sleep(0.01)
        for h, m in zip(holds, minutes):
            await asyncio.sleep(0.01)
            if h:
                time.sleep(0.5 + h)
            wall[0] = 600.0 + 60 * m + 5
            await asyncio.sleep(0.55)
        t.cancel()
    with caplog.at_level(level):
        asyncio.run(go())
    # (a stall watch another test left running writes its own line, with the stacks: "stalled 3.1s so far")
    return [m for m in (r.getMessage() for r in caplog.records) if "[bar_stream]" in m and "so far" not in m]


@pytest.mark.parametrize("holds", ((0.4, 0.8), (0.8, 0.4)), ids=("the last one", "the one before it"))
def test_l2_one_line_a_minute_for_the_latest_beat(holds, monkeypatch, caplog):
    said = _beats(monkeypatch, caplog, (*holds, 0, 0, 0), (0, 0, 0, 1, 2))
    assert len(said) == 1, said
    late = float(re.search(r"loop late ([\d.]+)s at 00:10:05 \(2 beats over 0.3s", said[0]).group(1))
    assert 0.7 < late < 1.4 and "held back" in said[0]


def test_l2_nothing_late_nothing_said(monkeypatch, caplog):
    assert _beats(monkeypatch, caplog, (0, 0.1, 0), (0, 1, 2)) == []


def test_l3_a_stall_says_it_too_and_is_counted_as_before(monkeypatch, caplog):
    monkeypatch.setattr(bs, "_STALL_S", 0.6)
    said = _beats(monkeypatch, caplog, (0.8, 0), (0, 0), logging.WARNING)
    assert len(said) == 1 and re.match(r"\[bar_stream\] WS loop stalled [\d.]+s: ", said[0])
    assert bs._stall["count"] == 1 and bs._stall["max_s"] == bs._stall["last_s"] >= 0.7 and bs._stall["last_at"] == 605.0
    if sys.platform == "linux":
        assert WENT.search(said[0])


def test_l4_a_machine_that_does_not_say(monkeypatch, caplog):
    monkeypatch.setattr(bs, "_thread_times", lambda: None)
    monkeypatch.setattr(bs, "_held_back", lambda: None)
    said = _beats(monkeypatch, caplog, (0.5, 0), (0, 1))
    assert len(said) == 1 and "no thread times on this machine" in said[0] and said[0].endswith("held back unknown")


def test_l4_no_such_files(monkeypatch):
    def none(*a, **k):
        raise FileNotFoundError(a[0])
    monkeypatch.setattr("builtins.open", none)
    assert bs._thread_times() is None and bs._held_back() is None
