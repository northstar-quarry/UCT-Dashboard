"""A request's answer never takes a minute away from a fresh candle (`bars_sqlite._without_thinner`, BARS_KEEP_FULLER).

A chart opened right after a new connection or a restart, before the repair got to its ticker, asks the vendor itself. The vendor
may not have the last minute yet, and its answer lands a moment later, over a candle that is whole by then. Nobody asks for a
covered ticker again, so the candle stayed short until the night.

  F1  the whole way, through a request's real tail heal: while its answer was on the way the repair finished the ticker, or the
      checkpoint of the process before handed it over
  F2  the rule alone: a candle the store holds with more volume stays until the answer is the vendor's last word on it (asked 45 s
      after its end or later, and published by then), to the share and to the second; as much, more and an empty bucket are
      written; nothing moves for the charts when nothing is written
  F3  only a request's answer: not a repair's, not a named check's, not a derivation inside a request, not a plain write
  F4  only where the live tier runs, and not when it is switched off
  F5  every intraday timeframe, never a day
  F6  the vendor takes volume away again: its correction is written as soon as its answer is the last word, the whole way too

The world of tests/test_bars_live_half_candle.py: the real forwarder and the real tier on a real bars.db in a temp folder, a clock
the test moves, a made-up vendor. Made-up names and prices.
"""
from __future__ import annotations

from contextlib import nullcontext
from types import SimpleNamespace

import pytest

from api.services import bars_fetch as bf
from api.services import bars_live_store as bls
from api.services import bars_sqlite as sq
from tests.test_bars_live_half_candle import B0, FFB, _an_hour_of_feed, _stored, _whole, w  # noqa: F401 - the fixture

T = B0 + 600                                                # 12:30 ET: on the grid of every intraday timeframe
HELD = (10.0, 11.2, 9.4, 10.8, 1000)
LESS = (10.0, 11.0, 9.5, 10.5, 999)


def _bars(rows):
    return [{"t": t, **dict(zip("ohlcv", r))} for t, r in rows]


def _answer(rows, asked, tf="5", through=None):
    bf._market_pub["through"] = through                     # (`_nothing_known_of_the_vendor` puts it back)
    with bf._provider_write(asked):
        return sq.put_bars("ZZZ", tf, _bars(rows))


@pytest.fixture(autouse=True)
def _nothing_known_of_the_vendor(monkeypatch):
    monkeypatch.setattr(bf, "_market_pub", {"through": None, "probed_at": None})    # (another test's)


# ── F1 ───────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("switch", ["1", "0"])
@pytest.mark.parametrize("who", ["the repair", "the checkpoint"])
def test_F1_a_request_asked_before_its_ticker_was_finished(w, monkeypatch, who, switch):  # noqa: F811
    monkeypatch.setenv("BARS_KEEP_FULLER", switch)
    monkeypatch.setenv("BARS_LIVE_1M_ENABLED", "1")         # (the repair knows the stream's minutes, as on the live server)
    monkeypatch.setattr(bf, "market_published_through", lambda *_a: None)
    _an_hour_of_feed(w)
    bls._again_at.clear()                                   # (the minute before that first socket, long ago)
    for k in range(2, 5):
        w.minute(k)
        w.pushes()
    w.save()
    if who == "the repair":
        w.connect(FFB + 3, new_process=False)
        w.pushes()
    else:
        w.now = FFB + 3
        w.restart()
    assert "AAA" not in bls._covered5 and _stored("AAA") == _whole(w, "AAA"), "NON-VACUITY: whole, and not taken over yet"
    w.now = FFB + 5                                         # a chart is opened: the vendor lacks 12:24 until 12:25:20

    def _vendor(_client, _url):
        rows = w.fetch("AAA", 5, 0, None)
        w.now = FFB + 6                                     # the answer is on its way
        if who == "the repair":
            w.repair("AAA")
        else:
            w.pushes()
        w.now = FFB + 7
        return [{**r, "t": r["t"] * 1000} for r in rows]
    monkeypatch.setattr(bf, "_get_client", lambda: SimpleNamespace(_api_key="none"))
    monkeypatch.setattr(bf, "_paginate_massive_aggs", _vendor)
    new = bf._heal_intraday_tail("AAA", "5", B0, tail_only=True)
    short = _whole(w, "AAA", range(4))
    assert {b["t"]: (b["o"], b["h"], b["l"], b["c"], b["v"]) for b in new}[B0] == short, "NON-VACUITY: the answer is short"
    assert "AAA" in bls._covered5, "NON-VACUITY: nobody asks for it again"
    assert _stored("AAA") == (_whole(w, "AAA") if switch == "1" else short)


# ── F2 ───────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("what,asked,published,row,written", [
    ("one share less, just over", 305, 300, LESS, False),
    ("one share less, still running", 100, 60, LESS, False),
    ("less, over for 44 seconds", 344, 300, LESS, False),
    ("less, the last word", 345, 300, LESS, True),
    ("less, and published a minute short of its end", 345, 240, LESS, False),
    ("the same, 299 seconds after its end", 599, 240, LESS, False),
    ("the same, five minutes after its end", 600, 240, LESS, True),
    ("less, not known how far it has published", 599, None, LESS, False),
    ("the same after five minutes", 600, None, LESS, True),
    ("as much, another close", 305, 300, (10.0, 11.2, 9.4, 10.7, 1000), True),
    ("more", 305, 240, (10.0, 11.3, 9.4, 11.1, 1001), True),
])
def test_F2_the_rule(w, what, asked, published, row, written):  # noqa: F811
    sq.put_bars("ZZZ", "5", _bars([(T, HELD)]))
    rev = sq.series_meta("ZZZ", "5")["rev"]
    assert _answer([(T, row)], T + asked, through=published and T + published) == 1, "accepted, as every row that is there already"
    assert _stored("ZZZ", T) == (row if written else HELD)
    assert (sq.series_meta("ZZZ", "5")["rev"] != rev) is written, "no chart reads again for nothing"


def test_F2_the_other_candles_of_the_same_answer_are_written(w):  # noqa: F811
    sq.put_bars("ZZZ", "5", _bars([(T - 900, HELD), (T, HELD)]))
    more = (10.0, 12.0, 9.0, 10.9, 2000)
    assert _answer([(T - 900, LESS), (T, LESS), (T + 300, more)], T + 305) == 3
    assert [_stored("ZZZ", t) for t in (T - 900, T, T + 300)] == [LESS, HELD, more]


def test_F2_how_far_the_vendor_was_when_it_was_asked(w):  # noqa: F811
    """What the server learns of it while the answer is on its way does not count."""
    for before, stored in ((T + 240, HELD), (T + 300, LESS)):
        sq.put_bars("ZZZ", "5", _bars([(T, HELD)]))
        bf._market_pub["through"] = before
        with bf._provider_write(T + 345):
            bf._market_pub["through"] = T + 300
            sq.put_bars("ZZZ", "5", _bars([(T, LESS)]))
        assert _stored("ZZZ", T) == stored


def _learn(world, monkeypatch, at, through, began=None):
    """At `at` the real probe of the market answers: published through `through`. (It was sent at `began`.)"""
    def _probe():
        world.now = at
        return through
    world.now = at if began is None else began
    monkeypatch.setattr(bf, "_fetch_market_reference_end", _probe)
    bf._market_pub["probed_at"] = None
    assert bf.market_published_through() == through


@pytest.mark.parametrize("learned, stored", [
    ([344], LESS),                                          # known when it was asked: its last word
    ([345], LESS),
    ([346], HELD),                                          # learned while the answer was on its way
    ([346, 361], HELD),                                     # and the next minute too
    ([345, 361], LESS),                                     # known then, and more by now
    ([346 + 60 * k for k in range(bf._MARKET_MARKS)], HELD),    # so long ago that nothing is known of that time any more
])
def test_F2_a_write_opened_after_the_answer_came(w, monkeypatch, learned, stored):  # noqa: F811
    """A cold or a deep read, asked 45 s after the candle's end. The vendor was late with its last minute until then."""
    sq.put_bars("ZZZ", "5", _bars([(T, HELD)]))
    _learn(w, monkeypatch, T + 290, T + 240)
    for at in learned:
        _learn(w, monkeypatch, T + at, T + at // 60 * 60)
    assert len(bf._market_pub["marks"]) <= bf._MARKET_MARKS
    w.now += 1
    with bf._provider_write(T + 345):
        sq.put_bars("ZZZ", "5", _bars([(T, LESS)]))
    assert _stored("ZZZ", T) == stored


def test_F2_a_probe_still_on_its_way_says_nothing_yet(w, monkeypatch):  # noqa: F811
    sq.put_bars("ZZZ", "5", _bars([(T, HELD)]))
    _learn(w, monkeypatch, T + 346, T + 300, began=T + 344)
    with bf._provider_write(T + 345):
        sq.put_bars("ZZZ", "5", _bars([(T, LESS)]))
    assert _stored("ZZZ", T) == HELD


def test_F2_a_vendor_that_stands_still_takes_nothing_back(w, monkeypatch):  # noqa: F811
    """It had published the candle when it was asked. Then it stops, and is asked for the next minute every five seconds."""
    sq.put_bars("ZZZ", "5", _bars([(T, HELD)]))
    _learn(w, monkeypatch, T + 344, T + 300)
    for k in range(bf._MARKET_MARKS + 1):
        _learn(w, monkeypatch, T + 361 + 5 * k, T + 300)
    with bf._provider_write(T + 345):
        sq.put_bars("ZZZ", "5", _bars([(T, LESS)]))
    assert _stored("ZZZ", T) == LESS


@pytest.mark.parametrize("learned, stored", [(346, HELD), (344, LESS)])
def test_F2_a_deep_read_the_whole_way(w, monkeypatch, learned, stored):  # noqa: F811
    sq.put_bars("ZZZ", "5", _bars([(T, HELD)]))
    _learn(w, monkeypatch, T + 290, T + 240)
    if learned < 345:
        _learn(w, monkeypatch, T + learned, T + 300)

    def _vendor(*_a, **_k):
        if learned > 345:
            _learn(w, monkeypatch, T + learned, T + 300)
        return _bars([(T - 300, LESS), (T, LESS)])
    monkeypatch.setattr(bf, "_fetch_intraday", _vendor)
    w.now = T + 345
    assert bf._start_bounded_fetch_intraday("ZZZ", "5", 100).wait(20)
    assert _stored("ZZZ", T - 300) == LESS, "NON-VACUITY: it was written"
    assert _stored("ZZZ", T) == stored


def test_F2_a_candle_the_answer_does_not_have_stays(w):  # noqa: F811
    sq.put_bars("ZZZ", "1", _bars([(T, HELD), (T + 60, HELD), (T + 120, HELD)]))
    assert _answer([(T, LESS), (T + 120, LESS), (T + 180, LESS)], T + 185, "1") == 3
    assert [_stored("ZZZ", T + 60 * k, "1") for k in range(4)] == [HELD, HELD, HELD, LESS]


@pytest.mark.parametrize("held", ["0", "NULL"])
def test_F2_a_candle_without_volume_is_the_answers(w, held):  # noqa: F811
    sq.put_bars("ZZZ", "5", _bars([(T, HELD)]))
    sq._conn().execute(f"UPDATE ohlcv SET v = {held} WHERE ticker = 'ZZZ'")
    sq._conn().commit()
    assert _answer([(T, (10.0, 11.0, 9.5, 10.6, 0))], T + 305) == 1 and _stored("ZZZ", T)[3] == 10.6


# ── F3 ───────────────────────────────────────────────────────────────────────────
def test_F3_only_a_requests_answer(w):  # noqa: F811
    asked = T + 305

    def _put(ctx, **kw):
        sq.put_bars("ZZZ", "5", _bars([(T, HELD)]))
        with ctx:
            sq.put_bars("ZZZ", "5", _bars([(T, LESS)]), **kw)
        return _stored("ZZZ", T)
    assert _put(nullcontext()) == LESS, "a plain write"
    assert _put(sq.provider_check(asked)) == LESS, "a repair's"
    assert _put(nullcontext(), checked_at=asked) == LESS, "a named check's"
    with bf._provider_write(asked):
        assert _put(nullcontext(), checked_at=asked) == LESS, "a named check's inside a request"
        assert _put(bf._no_provider_check()) == LESS, "a derivation inside a request"
        assert _put(sq.provider_check(asked)) == LESS, "a repair's inside a request"
        assert _put(nullcontext()) == HELD, "and then the request's own again"
    assert _put(nullcontext()) == LESS, "the mark went with the request"
    with sq.provider_check(asked, True, asked - 400), sq.provider_check(asked + 40, True, asked):
        pass
    with sq.provider_check(asked + 40, True, asked):
        with sq.provider_check(asked + 40, True, asked - 65):
            assert _put(nullcontext()) == HELD, "the inner request's own word"
        assert _put(nullcontext()) == LESS, "and the outer one's after it"


# ── F4 ───────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("where", ["no live tier", "switched off", "the tier cannot say"])
def test_F4_written_as_before(w, monkeypatch, where):  # noqa: F811
    if where == "no live tier":
        monkeypatch.delenv("BARS_LIVE_COVERAGE_ENABLED")
    elif where == "switched off":
        monkeypatch.setenv("BARS_KEEP_FULLER", "0")
    else:
        def _boom():
            raise RuntimeError("no answer")
        monkeypatch.setattr(bls, "enabled", _boom)
    sq.put_bars("ZZZ", "5", _bars([(T, HELD)]))
    _answer([(T, LESS)], T + 305)
    assert _stored("ZZZ", T) == LESS


# ── F5 ───────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("tf", ["1", "5", "15", "30", "60"])
def test_F5_every_intraday_timeframe(w, tf):  # noqa: F811
    end = T + 60 * int(tf)
    for asked, through, want in ((end + 299, None, HELD), (end + 300, None, LESS), (end + 44, end, HELD), (end + 45, end, LESS)):
        sq.put_bars("ZZZ", tf, _bars([(T, HELD)]))
        _answer([(T, LESS)], asked, tf, through)
        assert _stored("ZZZ", T, tf) == want, asked - end


def test_F5_never_a_day(w):  # noqa: F811
    day = {"t": "2026-11-11", **dict(zip("ohlcv", HELD))}
    sq.put_bars("ZZZ", "D", [day], date_tf=True)
    with bf._provider_write(T):
        sq.put_bars("ZZZ", "D", [{**day, **dict(zip("ohlcv", LESS))}], date_tf=True)
    assert [tuple(r[1:]) for r in sq.get_bars("ZZZ", "D", 5)] == [LESS]


# ── F6 ───────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("published", [FFB, FFB - 60])
def test_F6_a_correction_to_less_the_whole_way(w, monkeypatch, published):  # noqa: F811
    """A chart is opened 45 s after the candle's end, before its ticker's repair, and the vendor has taken shares out of 12:21: the
    answer is its last word if it has published that far. If not, the candle stays as it was sent."""
    monkeypatch.setattr(bf, "market_published_through", lambda *_a: bf._market_pub.update(through=published) or published)
    _an_hour_of_feed(w)
    for k in range(2, 5):
        w.minute(k)
        w.pushes()
    sent = _whole(w, "AAA")
    w.bars["AAA"][B0 + 60] = (*w.bars["AAA"][B0 + 60][:4], 3)
    w.connect(FFB + 40, new_process=False)
    w.pushes()
    assert "AAA" not in bls._covered5 and _stored("AAA") == sent != _whole(w, "AAA"), "NON-VACUITY"
    w.now = FFB + 45
    monkeypatch.setattr(bf, "_get_client", lambda: SimpleNamespace(_api_key="none"))
    monkeypatch.setattr(bf, "_paginate_massive_aggs", lambda _client, _url: [
        {**r, "t": r["t"] * 1000} for r in w.fetch("AAA", 5, 0, None)])
    bf._heal_intraday_tail("AAA", "5", B0, tail_only=True)
    assert _stored("AAA") == (_whole(w, "AAA") if published == FFB else sent)
