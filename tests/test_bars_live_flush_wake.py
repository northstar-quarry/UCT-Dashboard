"""(2026-12-11) The forwarder's push leaves when a new minute's bars arrive, not on a fixed 3 s clock
(api/services/bars_live_ingest.py FLUSH_SETTLE_S / `_wait_turn`).

Measured on production 2026-12-11 (AM): the vendor's minute bars reached the socket 0.5-1.6 s after the minute closed,
but the flush slept a FIXED 3 s after every POST, adding 0-3 s before the server could prove the minute.
  W1 a new minute's first bar wakes the flush: it posts FLUSH_SETTLE_S later, not FLUSH_S
  W2 CONTROL no bar: the heartbeat, FLUSH_S after the previous answer, and not before
  W3 never flooded: inside the minute's window a push waits FLUSH_GAP_S after the previous answer
  W4 after a failure / `in_progress` the next try waits the full FLUSH_S, even with a new minute's bars waiting
  W5 a straggler outside the minute's window does not wake it (it rides the heartbeat, as before)
  W6 a bar handed over from ANOTHER thread wakes it too (call_soon_threadsafe)
  W7 the loop: a failed push, an `in_progress` answer and a capped push back off; an acknowledged one does not
  W8 (review of #4948) the wake is sent only once the bar is recorded (a woken flush finds it unsent)
  W9 (review of #4948) a bar recorded just after the flush looked still wakes it (cleared before the look, not after)
Timing bounds are one-sided where a mutation makes the wait SHORTER (a sleep never ends early on a loaded runner) and,
where it makes it longer, the bound sits far below what the mutation would take (the heartbeat is set to 3-4 s).
"""
import asyncio
import threading
import time

import pytest

from api.services import bars_live_ingest as ing

T0 = 1_791_990_000  # a 5m boundary (unix seconds)


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.setenv("BARS_UNIVERSE_STREAM_ENABLED", "1")
    monkeypatch.setattr(ing, "FLUSH_S", 0.8)
    monkeypatch.setattr(ing, "FLUSH_SETTLE_S", 0.05)
    monkeypatch.setattr(ing, "FLUSH_GAP_S", 0.3)
    monkeypatch.setattr(ing, "FLUSH_FOLLOW_S", 0.6)
    ing._reset_for_tests()
    ing.mark_connected(now_ms=(T0 - 10) * 1000)
    yield
    ing._reset_for_tests()


def _am(sym, minute_s):
    ing.on_am(sym, {"t": minute_s * 1000, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1})


async def _timed_turn(last_end, backoff, during=None, at=0.02):
    """Seconds `_wait_turn` took; `during()` runs `at` s after it starts (a bar arriving meanwhile)."""
    ing._wake["event"] = asyncio.Event()
    ing._wake["loop"] = asyncio.get_running_loop()
    t0 = time.monotonic()
    task = asyncio.create_task(ing._wait_turn(last_end, backoff))
    if during is not None:
        await asyncio.sleep(at)
        during()
    await asyncio.wait_for(task, 5)
    return time.monotonic() - t0


def test_W1_a_new_minutes_first_bar_wakes_the_flush_settle_after_it(monkeypatch):
    monkeypatch.setattr(ing, "FLUSH_S", 3.0)
    async def go():
        _am("AAA", T0)                                      # the minute before: the window has passed
        ing.take_payload()
        ing._wake["minute_mono"] = time.monotonic() - 10
        return await _timed_turn(time.monotonic(), False, during=lambda: _am("AAA", T0 + 60))
    took = asyncio.run(go())
    # posted ~FLUSH_SETTLE_S after the bar (0.02 + 0.05 s), not at the 3 s heartbeat
    assert took < 1.5, took


def test_W2_control_no_bar_waits_for_the_heartbeat():
    async def go():
        return await _timed_turn(time.monotonic(), False)
    took = asyncio.run(go())
    assert ing.FLUSH_S - 0.05 <= took < ing.FLUSH_S + 0.5, took


def test_W3_inside_the_minutes_window_a_push_waits_the_gap_after_the_previous_answer(monkeypatch):
    monkeypatch.setattr(ing, "FLUSH_S", 4.0)
    monkeypatch.setattr(ing, "FLUSH_FOLLOW_S", 4.0)
    monkeypatch.setattr(ing, "FLUSH_GAP_S", 1.0)
    async def go():
        _am("AAA", T0)                                      # a new minute: its bars are waiting
        return await _timed_turn(time.monotonic(), False)  # the previous answer landed just now
    took = asyncio.run(go())
    assert took >= ing.FLUSH_GAP_S - 0.02, took             # (one-sided: without the gap it returns at SETTLE, 0.05 s)
    assert took < 3.0, took


def test_W4_after_a_failure_the_next_try_waits_the_full_flush_interval():
    async def go():
        _am("AAA", T0)
        return await _timed_turn(time.monotonic() - 10, True)
    took = asyncio.run(go())
    assert took >= ing.FLUSH_S - 0.05, took


def test_W5_a_straggler_outside_the_minutes_window_rides_the_heartbeat():
    async def go():
        _am("AAA", T0)
        ing.take_payload()
        ing._wake["minute_mono"] = time.monotonic() - 10   # the minute's window is over
        return await _timed_turn(time.monotonic(), False, during=lambda: _am("BBB", T0))   # an older minute's bar
    took = asyncio.run(go())
    assert took >= ing.FLUSH_S - 0.05, took


def test_W6_a_bar_from_another_thread_wakes_the_flush(monkeypatch):
    monkeypatch.setattr(ing, "FLUSH_S", 3.0)
    async def go():
        _am("AAA", T0)
        ing.take_payload()
        ing._wake["minute_mono"] = time.monotonic() - 10

        def other():
            th = threading.Thread(target=_am, args=("AAA", T0 + 60))
            th.start()
            th.join()
        return await _timed_turn(time.monotonic(), False, during=other)
    took = asyncio.run(go())
    assert took < 1.5, took                                 # (without the wake: the 3 s heartbeat)


class _Resp:
    def __init__(self, body, fail):
        self._body, self._fail = body, fail

    def raise_for_status(self):
        if self._fail:
            import httpx
            raise httpx.ConnectError("down")

    def json(self):
        return self._body


def _loop_backoffs(monkeypatch, answers, cap=None):
    """Drive `_flush_loop` through len(answers) pushes; return the `backoff` each wait after the first was given."""
    import httpx
    seen = []
    replies = list(answers)

    async def fake_turn(_last_end, backoff):
        seen.append(backoff)
        if len(seen) > len(answers):
            raise asyncio.CancelledError()

    class Client:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def post(self, url, **kw):
            _am("AAA", T0 + 60 * len(seen))               # a bar for the next push
            body, fail = replies.pop(0)
            return _Resp(body, fail)

    monkeypatch.setenv("BARS_ORIGIN_URL", "http://bars-api.test:8080")
    monkeypatch.delenv("BARS_LIVE_1M_ENABLED", raising=False)
    monkeypatch.setattr(ing, "_wait_turn", fake_turn)
    monkeypatch.setattr(httpx, "AsyncClient", Client)
    if cap is not None:
        monkeypatch.setattr(ing, "PUSH_MAX_ROWS", cap)
    _am("AAA", T0)
    _am("BBB", T0)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(ing._flush_loop())
    return seen[1:]


def test_W7_the_loop_backs_off_after_a_failure_an_in_progress_answer_and_a_capped_push(monkeypatch):
    assert _loop_backoffs(monkeypatch, [({"accepted": 1}, False)]) == [False]
    ing._reset_for_tests()
    ing.mark_connected(now_ms=(T0 - 10) * 1000)
    assert _loop_backoffs(monkeypatch, [(None, True)]) == [True]
    ing._reset_for_tests()
    ing.mark_connected(now_ms=(T0 - 10) * 1000)
    assert _loop_backoffs(monkeypatch, [({"in_progress": True}, False)]) == [True]
    ing._reset_for_tests()
    ing.mark_connected(now_ms=(T0 - 10) * 1000)
    assert _loop_backoffs(monkeypatch, [({"accepted": 1}, False)], cap=1) == [True]


def test_W8_the_wake_is_sent_only_once_the_bar_is_recorded(monkeypatch):
    seen = []
    monkeypatch.setattr(ing, "_signal_flush", lambda: seen.append(ing._has_unsent()))
    ing.mark_connected(now_ms=(T0 + 30) * 1000)            # boundary bucket T0, first full T0+300
    _am("AAA", T0 + 60)                                     # a boundary-bucket minute (a new minute)
    ing.take_payload()
    _am("AAA", T0 + 300)                                    # a full bucket's minute (a new minute)
    assert seen == [True, True]


def test_W9_a_bar_recorded_just_after_the_look_still_wakes_the_flush(monkeypatch):
    monkeypatch.setattr(ing, "FLUSH_S", 4.0)
    monkeypatch.setattr(ing, "FLUSH_FOLLOW_S", 4.0)
    real = ing._has_unsent
    calls = {"n": 0}

    def look():
        calls["n"] += 1
        if calls["n"] == 1:
            _am("BBB", T0)          # lands right after the flush looked (same minute: wakes only an armed flush)
            return False
        return real()
    monkeypatch.setattr(ing, "_has_unsent", look)

    async def go():
        _am("AAA", T0)
        ing.take_payload()
        ing._wake["minute_mono"] = time.monotonic()         # inside the minute's window
        return await _timed_turn(time.monotonic() - 1.0, False)
    took = asyncio.run(go())
    assert calls["n"] >= 2 and took < 1.5, (calls, took)    # (a lost wake: ~3 s, the heartbeat)
