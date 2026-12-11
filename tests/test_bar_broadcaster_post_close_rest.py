"""After the regular close, an ENDED post-market bucket built from the seed's REST minutes is sent MARKED `rest_post_close`
(2026-12-11), and the ingest feed carries the mark.

The vendor's minute bars carry, for a while after the close, late prints at the closing price that it later withdraws
(META 60m 16:00: 286,780 on the seed's read, 119,202 in the store and in the vendor's own bars by 22:15 ET). The server
cannot tell the chart that painted that bucket from the store (repaint) from the chart that missed it (a reconnect's gap
fill), so it marks the frame and the client decides (app/src/data/barStore/reducer.js `_wins`). Off unless armed
(BARS_REST_POST_CLOSE_MARK_ENABLED): an older feed reader refuses an unknown field."""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bar_broadcaster as bbm
from api.services import feed_protocol as fp

ET = ZoneInfo("America/New_York")
MIN = 60_000


def ms(h, m, d=10):
    return int(datetime(2026, 12, d, h, m, tzinfo=ET).timestamp() * 1000)


def _bb(now, mark=True):
    got = []
    b = bbm.BarBroadcaster(clock_ms=lambda: now[0], scheduler=lambda d, fn: None, seed_fetcher=lambda s: [],
                           publisher=lambda q, loop, m: got.append((q, m)), mark_rest_post_close=mark)
    return b, got


def _rest(frm, to, v=1000, px=647.0):
    return [{"t": t, "o": px, "h": px + 0.05, "l": px - 0.05, "c": px, "v": v} for t in range(frm, to, MIN)]


def _seeded(at_h, at_m, frm, to, mark=True):
    now = [ms(at_h, at_m)]
    b, got = _bb(now, mark)
    sink = object()
    for tf, sess in (("60", "eth"), ("15", "rth"), ("1", "rth")):
        b.subscribe_sink("META", tf, sink, sess)
    assert b.apply_seed("META", _rest(frm, to))
    return b, got, sink, now


def _marked(bars):
    return {x["t"] for x in bars if x.get("rest_post_close")}


def test_an_ended_post_market_bucket_from_rest_minutes_is_sent_marked():
    b, _got, _sink, _now = _seeded(17, 10, ms(16, 0), ms(17, 10))
    hour = {x["t"]: x for x in b.snapshot_bars("META", "60", "eth")}
    assert hour[ms(16, 0)]["rest_post_close"] is True and hour[ms(16, 0)]["final"] is True, "sent: a gap fill needs it"
    assert "rest_post_close" not in hour[ms(17, 0)], "the developing hour is unmarked"
    q = b.snapshot_bars("META", "15")
    assert ms(16, 45) in _marked(q) and ms(17, 0) not in _marked(q)
    ones = b.snapshot_bars("META", "1")
    assert _marked(ones) == {x["t"] for x in ones} - {ms(17, 9)}, "1m: every ended minute marked, the developing one not"


def test_off_it_is_exactly_as_before():
    b, _got, _sink, _now = _seeded(17, 10, ms(16, 0), ms(17, 10), mark=False)
    for tf, sess in (("60", "eth"), ("15", "rth"), ("1", "rth")):
        assert _marked(b.snapshot_bars("META", tf, sess)) == set()


def test_the_mark_is_read_from_the_environment(monkeypatch):
    monkeypatch.delenv("BARS_REST_POST_CLOSE_MARK_ENABLED", raising=False)
    assert bbm.rest_post_close_mark_from_env() is False
    for v, want in (("1", True), (" 1 ", True), ("0", False), ("true", False), ("", False)):
        monkeypatch.setenv("BARS_REST_POST_CLOSE_MARK_ENABLED", v)
        assert bbm.rest_post_close_mark_from_env() is want


def test_regular_hours_are_never_marked():
    b, _got, _sink, _now = _seeded(15, 10, ms(14, 0), ms(15, 10))
    hour = {x["t"]: x for x in b.snapshot_bars("META", "60", "eth")}
    assert hour[ms(14, 0)]["final"] is True and "rest_post_close" not in hour[ms(14, 0)]


def test_a_post_market_bucket_the_stream_built_itself_is_unmarked():
    now = [ms(17, 10)]
    b, _got = _bb(now)
    b.subscribe_sink("META", "60", object(), "eth")
    for t in range(ms(16, 0), ms(17, 10), MIN):
        b.push_aggregate("META", {"t": t, "o": 647.0, "h": 647.05, "l": 646.95, "c": 647.0, "v": 1000}, "AM")
    hour = {x["t"]: x for x in b.snapshot_bars("META", "60", "eth")}
    assert hour[ms(16, 0)]["v"] == 60_000 and "rest_post_close" not in hour[ms(16, 0)]


def test_an_am_for_every_seeded_minute_makes_the_bucket_the_streams_again():
    b, _got, _sink, _now = _seeded(17, 10, ms(16, 0), ms(17, 10))
    for t in range(ms(16, 0), ms(17, 0), MIN):
        b.push_aggregate("META", {"t": t, "o": 647.0, "h": 647.05, "l": 646.95, "c": 647.0, "v": 900}, "AM")
    hour = {x["t"]: x for x in b.snapshot_bars("META", "60", "eth")}
    assert hour[ms(16, 0)]["v"] == 54_000 and "rest_post_close" not in hour[ms(16, 0)]


def test_the_seeds_own_flush_sends_the_bucket_marked():
    b, got, sink, _now = _seeded(17, 10, ms(16, 0), ms(17, 10))
    got.clear()
    with b._lock:
        work = b._mark_dirty("META", [ms(16, 0)], None, force=True)
    b._run_flushes("META", work)
    frames = [m["bar"] for q_, m in got if q_ is sink and m["bar"]["t"] == ms(16, 0)]
    assert frames and all(f.get("rest_post_close") is True for f in frames)


# ---- the ingest feed carries it -----------------------------------------------------------------------------------

def _drained(bar):
    buf = fp.CoalescingBuffer(epoch=1)
    assert buf.offer_bar("META", "60e", bar, True) is fp.Offer.ACCEPTED
    return fp.decode(fp.encode(buf.drain()))


def test_the_feed_protocol_carries_the_mark_and_only_as_true():
    bar = {"t": ms(16, 0), "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 5, "final": True, "rest_post_close": True}
    msg = _drained(bar)
    assert msg.bars[0].bar["rest_post_close"] is True
    assert fp.frame_for("META", "60e", msg.bars[0].bar, True, 1)["bar"]["rest_post_close"] is True
    plain = _drained({k: v for k, v in bar.items() if k != "rest_post_close"})
    assert "rest_post_close" not in plain.bars[0].bar
    for bad in (False, 1, "true"):
        with pytest.raises(fp.ProtocolError):
            fp.CoalescingBuffer(epoch=1).offer_bar("META", "60e", {**bar, "rest_post_close": bad}, True)
