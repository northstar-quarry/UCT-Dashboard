"""After the regular close, an ENDED post-market bucket built from the seed's REST minutes is never re-sent (2026-12-11).

The vendor's minute bars carry, for a while after the close, late prints at the closing price that it later withdraws
(META 60m 16:00: 286,780 on the seed's read, 119,202 in the store and in the vendor's own bars by 22:15 ET). The chart's
first paint is the store; a snapshot or a seed flush built from those REST minutes repainted it 0.2 s later."""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

from api.services import bar_broadcaster as bbm

ET = ZoneInfo("America/New_York")
MIN = 60_000


def ms(h, m, d=10):
    return int(datetime(2026, 12, d, h, m, tzinfo=ET).timestamp() * 1000)


def _bb(now):
    got = []
    b = bbm.BarBroadcaster(clock_ms=lambda: now[0], scheduler=lambda d, fn: None,
                           seed_fetcher=lambda s: [], publisher=lambda q, loop, m: got.append((q, m)))
    return b, got


def _rest(frm, to, v=1000, px=647.0):
    return [{"t": t, "o": px, "h": px + 0.05, "l": px - 0.05, "c": px, "v": v} for t in range(frm, to, MIN)]


def _seeded(at_h, at_m, frm, to):
    now = [ms(at_h, at_m)]
    b, got = _bb(now)
    sink = object()
    b.subscribe_sink("META", "60", sink, "eth")
    b.subscribe_sink("META", "15", sink, "rth")
    b.subscribe_sink("META", "1", sink, "rth")
    assert b.apply_seed("META", _rest(frm, to))
    return b, got, sink, now


def test_an_ended_post_market_bucket_from_rest_minutes_is_left_to_the_store():
    b, got, sink, _now = _seeded(17, 10, ms(16, 0), ms(17, 10))
    hour = {x["t"]: x for x in b.snapshot_bars("META", "60", "eth")}
    assert ms(16, 0) not in hour, "the ended 16:00 hour is the store's"
    assert ms(17, 0) in hour and hour[ms(17, 0)]["final"] is False, "the developing hour is sent as ever"
    q = {x["t"] for x in b.snapshot_bars("META", "15")}
    assert ms(16, 45) not in q and ms(17, 0) in q, "15m: the ended 16:45 quarter is the store's, 17:00 develops"
    ones = [x["t"] for x in b.snapshot_bars("META", "1")]
    assert ones == [ms(17, 9)], "1m: only the developing minute"


def test_regular_hours_are_untouched():
    b, _got, _sink, _now = _seeded(15, 10, ms(14, 0), ms(15, 10))
    hour = {x["t"]: x for x in b.snapshot_bars("META", "60", "eth")}
    assert ms(14, 0) in hour and hour[ms(14, 0)]["final"] is True


def test_a_post_market_bucket_the_stream_built_itself_is_sent():
    """A reconnect's lost late-AM correction: the stream's own minutes, not the seed's."""
    now = [ms(17, 10)]
    b, _got = _bb(now)
    b.subscribe_sink("META", "60", object(), "eth")
    for t in range(ms(16, 0), ms(17, 10), MIN):
        b.push_aggregate("META", {"t": t, "o": 647.0, "h": 647.05, "l": 646.95, "c": 647.0, "v": 1000}, "AM")
    hour = {x["t"]: x for x in b.snapshot_bars("META", "60", "eth")}
    assert ms(16, 0) in hour and hour[ms(16, 0)]["v"] == 60_000


def test_an_am_for_a_seeded_minute_makes_it_the_streams_again():
    b, _got, _sink, _now = _seeded(17, 10, ms(16, 0), ms(17, 10))
    for t in range(ms(16, 0), ms(17, 0), MIN):
        b.push_aggregate("META", {"t": t, "o": 647.0, "h": 647.05, "l": 646.95, "c": 647.0, "v": 900}, "AM")
    hour = {x["t"]: x for x in b.snapshot_bars("META", "60", "eth")}
    assert hour[ms(16, 0)]["v"] == 54_000


def test_the_seeds_own_flush_sends_no_ended_post_market_bucket_but_a_bucket_it_was_sending_still_closes():
    b, got, sink, now = _seeded(17, 10, ms(16, 0), ms(17, 10))
    got.clear()
    with b._lock:
        work = b._mark_dirty("META", [ms(16, 0), ms(17, 9)], None, force=True)
    b._run_flushes("META", work)
    sent = {(m.get("tf"), m["bar"]["t"]) for q_, m in got if q_ is sink}
    assert not any(t == ms(16, 0) for _tf, t in sent), sent
    # the developing 17:00 hour was sent live (the seed's own frame); when it closes, its final goes out as ever
    got.clear()
    now[0] = ms(18, 0) + 1000
    b.push_aggregate("META", {"t": ms(18, 0) + 500, "p": 647.2, "s": 10, "c": []}, "T")
    assert any(m["bar"]["t"] == ms(17, 0) and m["bar"]["final"] for q_, m in got if q_ is sink)
