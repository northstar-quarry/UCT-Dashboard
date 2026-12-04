"""A bucket the stream's minute map cannot hold whole is never sent (bar_broadcaster._derive).

2026-12-04, production wire: /api/stream/bars sent IWM's closed 11:30 ET hour as `final` at 15:07 ET with
open 277.48 and volume 475,381; /api/bars held open 276.88 and volume 1,666,081. The map keeps 3 hours of
minutes behind the high-water mark (_RETAIN_MS), so the oldest bucket it can still see has lost its first
minutes. Here: a session's 1-min seed applied with the mark at 15:10 ET.

  C1 the hour cut by the 3-hour floor (11:30) is in no snapshot and no emitted frame
  C2 the first hour wholly inside the floor (12:30) is there, whole (60 minutes of volume)
  C3 the same for 5m: the bucket holding the floor minute is absent, the next one whole

All prices here are synthetic.
"""
from __future__ import annotations

import pytest

from api.services import bar_broadcaster as bbm
from tests.test_bar_broadcaster_tv_replay import Harness, drain, et_ms, DAY, MIN


def _seed():
    start = et_ms(*DAY, 9, 30)
    end = et_ms(*DAY, 15, 9)
    out = []
    i = 0
    for m in range(start, end, MIN):
        p = 50.0 + i * 0.01
        out.append({"t": m, "o": p, "h": p + 0.05, "l": p - 0.05, "c": p + 0.01, "v": 100})
        i += 1
    return out


def _run():
    h = Harness(seed_fetcher=lambda sym: _seed())
    q60 = h.sub("X", "60")
    q5 = h.sub("X", "5")
    hwm = et_ms(*DAY, 15, 10, 0)
    h.now = hwm + 500
    h.bb.push_aggregate("X", {"t": hwm, "p": 53.5, "s": 10, "c": [0]}, "T")
    assert h.bb.ensure_seeded("X") is True
    return h, q60, q5, hwm


@pytest.mark.asyncio
async def test_C1_C2_the_hour_cut_by_the_retention_floor_is_never_sent_the_next_is_whole():
    h, q60, _q5, hwm = _run()
    assert bbm._RETAIN_MS == 3 * 60 * MIN
    cut = et_ms(*DAY, 11, 30)       # 11:30-12:30: the floor (12:10) falls inside it
    whole = et_ms(*DAY, 12, 30)
    snap = {b["t"]: b for b in h.bb.snapshot_bars("X", "60", lookback_ms=6 * 60 * MIN)}
    assert cut not in snap, f"a cut hour was built: {snap.get(cut)}"
    assert whole in snap and snap[whole]["v"] == 60 * 100 and snap[whole]["final"] is True
    h.settle()
    sent = [m["bar"]["t"] for m in await drain(q60)]
    assert cut not in sent


@pytest.mark.asyncio
async def test_C3_the_five_minute_bucket_holding_the_floor_minute_is_never_sent():
    h, _q60, _q5, hwm = _run()
    floor = hwm - bbm._RETAIN_MS            # 12:10:00: a bucket start, so move the mark 2 minutes on
    h.bb.push_aggregate("X", {"t": hwm + 2 * MIN, "p": 53.6, "s": 10, "c": [0]}, "T")
    cut = floor                              # 12:10-12:15 now holds minutes 12:12.. only
    snap = {b["t"]: b for b in h.bb.snapshot_bars("X", "5", lookback_ms=6 * 60 * MIN)}
    assert cut not in snap, f"a cut 5m bucket was built: {snap.get(cut)}"
    nxt = cut + 5 * MIN
    assert nxt in snap and snap[nxt]["v"] == 5 * 100
