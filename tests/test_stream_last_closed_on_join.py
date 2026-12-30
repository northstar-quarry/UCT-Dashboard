"""A chart that joins right after a candle closed gets that candle from the live server, before the running one (2026-12-30).

/api/bars has a candle's last minute 1.4-4.2 s after its close; the mirror (RemoteBroadcaster) holds the closed candle
~0.2 s after it. A chart whose stream opened in between got the running candle alone. Synthetic ZZ* symbols and prices only."""
from __future__ import annotations

import asyncio

import pytest

from api.services import remote_broadcaster as mod
from tests.test_stream_feed_remote import MIN, T0, bar, batch, drain, make_rb


def joined(rb, tf="1", v2=True, session="rth"):
    return [(m["bar"]["t"], m["bar"]["final"], m["bar"]["c"]) for m in drain(rb.subscribe("ZZA", tf, session, v2=v2))]


def held(rows, tf="1", at=0, key=None):
    """A mirror a first chart keeps, holding `rows`, its clock `at` ms after T0 + one minute."""
    rb, c, _ = make_rb()
    rb.subscribe("ZZA", tf, v2=True)
    rb.apply_batch(batch(1, [("ZZA", key or tf, b) for b in rows]))
    c.ms = T0 + MIN + at
    return rb, c


CLOSED, RUNNING = bar(T0, 10.0, final=True), bar(T0 + MIN, 11.0)


def test_red_first_the_closed_candle_comes_first_and_the_running_one_behind_it():
    async def go():
        rb, c = held([bar(T0 - MIN, 9.0, final=True), CLOSED, RUNNING], at=2_000)
        assert joined(rb) == [(T0, True, 10.0), (T0 + MIN, False, 11.0)]
        q = rb.subscribe("ZZA", "1", v2=True)
        assert all("rev" not in m for m in drain(q)), "a snapshot: an answer proven past the candle's end outranks it"
        rb.apply_batch(batch(2, [("ZZA", "1", bar(T0, 10.1, final=True, v=12))]))       # the vendor's own minute bar, later
        assert joined(rb)[0] == (T0, True, 10.1)
    asyncio.run(go())


@pytest.mark.parametrize("at, n", [(0, 2), (10_000, 2), (10_001, 1), (300_000, 1)])
def test_only_for_ten_seconds(at, n):
    async def go():
        rb, _ = held([CLOSED, RUNNING], at=at)
        assert len(joined(rb)) == n
    asyncio.run(go())


def test_control_nothing_else_changes(monkeypatch):
    async def go():
        assert joined(held([CLOSED, RUNNING], at=2_000)[0], v2=False) == [(T0 + MIN, False, 11.0)], "an old client: the running one alone"
        assert joined(held([bar(T0, 10.0), RUNNING], at=2_000)[0]) == [(T0 + MIN, False, 11.0)], "its final is still to come"
        assert joined(held([CLOSED], at=2_000)[0]) == [(T0, True, 10.0)], "nothing traded since: the closed one, once"
        assert joined(held([RUNNING], at=2_000)[0]) == [(T0 + MIN, False, 11.0)]
        assert joined(make_rb()[0]) == []
        gap = [bar(T0 - 5 * MIN, 9.0, final=True), RUNNING]
        assert joined(held(gap, at=2_000)[0]) == [(T0 + MIN, False, 11.0)], "a quiet name: its last candle ended long ago"
        monkeypatch.setattr(mod, "JUST_CLOSED_S", 0.0)
        for at in (-20, 0, 2_000):               # (this pod's clock may run behind the exchange's)
            assert joined(held([CLOSED, RUNNING], at=at)[0]) == [(T0 + MIN, False, 11.0)], "switched off"
    asyncio.run(go())


def test_the_end_is_the_candles_own_on_every_timeframe():
    from api.services.bar_broadcaster import _key_for, tv_bucket_bounds

    async def go():
        for tf in ("5", "15", "30", "60"):
            for session in ("rth", "eth"):
                key = _key_for(tf, session)
                start, end = tv_bucket_bounds(T0, tf, session)
                rb, c, _ = make_rb()
                rb.subscribe("ZZA", tf, session, v2=True)
                rb.apply_batch(batch(1, [("ZZA", key, bar(start, 10.0, final=True)), ("ZZA", key, bar(end, 11.0))]))
                c.ms = end + 3_000
                assert [t for t, _, _ in joined(rb, tf, session=session)] == [start, end], (tf, session)
                c.ms = end + 11_000
                assert [t for t, _, _ in joined(rb, tf, session=session)] == [end], (tf, session)
    asyncio.run(go())
