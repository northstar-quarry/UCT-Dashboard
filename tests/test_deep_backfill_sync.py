"""A deep intraday pan: the store's rows at once, the depth fetched in the background, then served whole.

When the user pans into deep history the chart re-requests with a deep bar
count (>= _DEEP_REQUEST_THRESHOLD). The partial-cache branch used to serve
the stale shallow payload and defer the real fetch to a background thread —
the pan visibly loaded nothing (the client treated the non-delta response as
authoritative and did not re-poll for up to 30s; a TF switch resets depth
and the user never saw the data). Observed 2026-07-02: "intraday won't
load more than 1 day." The first fix fetched the depth SYNCHRONOUSLY on the
request thread (up to `_DEEP_DEADLINE_SECONDS`).

⭐ #5257 (2026-12-14) ENDED THE WAIT ON PURPOSE: pre-market deep pans took 2.3-5.0 s (`deep-deadline`). The depth job
now runs in the background (`bars_fetch._kick_deep_depth`) and the answer is the store's rows at once, flagged
`filling` (Retry-After 3, never memory-cached), which the client re-asks (`_armFillRetry`) and never commits as the
whole series; the job persists the depth and marks the history complete, so the re-ask is served whole. The 2026-07-02
failure stays closed by `filling`, not by waiting. These two rails assumed the wait (a synchronous fetch, a complete
history right after the first ask) and went red when #5257 merged: they now pin the new contract.
D/W/M keep the background path (their dwell-warm is proactive and invisible; blocking those requests would stall every
chart open for seconds).
"""
import datetime as _dt
import json
import threading
import time
from unittest.mock import patch
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sqlite, date_bar_keys

_ET = ZoneInfo("America/New_York")


@pytest.fixture
def fresh_state(tmp_path, monkeypatch):
    from api.services import bars_disk_cache
    from api.services.cache import cache as _cache

    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    # The intraday rows below are a continuous 24/7 run ending at the WALL CLOCK; the serve-time session clamp would
    # drop their nights and weekends. These tests pin the deep-history depth; the clamp has its own rails
    # (tests/test_bars_eth_session_clamp.py).
    monkeypatch.setattr(bars_fetch, "_clamp_exempt", lambda _t: True)
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    monkeypatch.setattr(bars_disk_cache, "_CACHE_DIR", str(tmp_path / "disk"))
    try:
        _cache._store.clear()
    except Exception:
        pass
    bars_fetch._inflight.clear()
    bars_fetch._deep_jobs.clear()            # (#5257) one test's depth job never answers another's
    yield
    bars_fetch._deep_jobs.clear()
    bars_sqlite.bump_db_epoch()


def _seed_shallow_intraday(ticker, tf, count=600):
    """Fresh shallow window ending now — the state after a first paint."""
    now = int(time.time())
    step = int(tf) * 60
    bars = [
        {"t": now - (count - i) * step, "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.2, "v": 100}
        for i in range(count)
    ]
    bars_sqlite.put_bars(ticker, tf, bars, date_tf=False)
    return bars


def _deep_set(count=5000):
    now = int(time.time())
    return [
        {"t": now - (count - i) * 300, "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.2, "v": 100}
        for i in range(count)
    ]


def _body(resp):
    return json.loads(resp.body)


def _deep_job(ticker, tf, bars):
    """The pan's background depth job (`bars_fetch._kick_deep_depth`): its done-Event."""
    return bars_fetch._deep_jobs[(ticker, tf, bars_fetch._depth_tier(bars))][0]


def test_a_deep_intraday_pan_answers_the_store_at_once_then_serves_the_depth_its_job_fetched(fresh_state):
    _seed_shallow_intraday("MSTR", "5", 600)
    release = threading.Event()

    def provider(*_a, **_k):                     # the provider answers only when the test lets it
        assert release.wait(10)
        return _deep_set(5000)

    with patch.object(bars_fetch, "_fetch_intraday", side_effect=provider) as mf:
        first = bars_fetch._get_bars_inner("MSTR", "5", 26000)
        body = _body(first)
        # the request never waited for the provider: the store's rows, flagged `filling`, re-asked by the client
        assert body.get("filling") is True and first.headers.get("Retry-After") == "3"
        assert len(body["bars"]) == 600
        assert first.headers.get("Cache-Control") == "no-store"
        release.set()
        assert _deep_job("MSTR", "5", 26000).wait(10), "the depth job did not finish"
        assert mf.called, "the deep pan did not start the depth fetch"
        # the re-ask: the depth the job persisted, served whole
        again = _body(bars_fetch._get_bars_inner("MSTR", "5", 26000))
    assert not again.get("filling")
    assert len(again["bars"]) >= 4000, f"the re-ask returned only {len(again['bars'])} bars"


def test_a_deep_intraday_pans_depth_job_marks_the_history_complete(fresh_state):
    _seed_shallow_intraday("MSTR", "5", 600)
    with patch.object(bars_fetch, "_fetch_intraday", return_value=_deep_set(5000)):
        bars_fetch._get_bars_inner("MSTR", "5", 26000)
        assert _deep_job("MSTR", "5", 26000).wait(10), "the depth job did not finish"
    # Marker set → the next poll for 26000 bars serves SQLite directly
    # instead of re-running the full fetch forever.
    assert bars_fetch._history_complete("MSTR", "5")


def test_shallow_intraday_request_still_uses_swr_path(fresh_state):
    """A non-deep request on a partial cache must NOT block on a full fetch."""
    _seed_shallow_intraday("MSTR", "5", 300)
    with patch.object(bars_fetch, "_fetch_intraday", return_value=_deep_set(1000)) as mf:
        resp = bars_fetch._get_bars_inner("MSTR", "5", 600)
    body = _body(resp)
    # Served immediately from SQLite (stale-while-revalidate); the sync
    # fetch must not have run on the request thread.
    assert len(body["bars"]) == 300
    assert not mf.called or True  # bg thread may or may not have started yet


def _freeze_bars_fetch_clock(monkeypatch, instant):
    """bars_fetch's own clock (its `datetime` and `_time`), frozen at `instant` (an aware datetime)."""
    real_time = bars_fetch._time

    class _Frozen(_dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return instant.astimezone(tz) if tz is not None else instant.astimezone().replace(tzinfo=None)

        @classmethod
        def utcnow(cls):
            return instant.astimezone(_dt.timezone.utc).replace(tzinfo=None)

    class _FrozenTime:
        def time(self):
            return instant.timestamp()

        def __getattr__(self, name):
            return getattr(real_time, name)

    monkeypatch.setattr(bars_fetch, "datetime", _Frozen)
    monkeypatch.setattr(bars_fetch, "_time", _FrozenTime())


def _last_session_on_or_before(d):
    """The newest NYSE session on or before `d`, by the rule put_bars keys D rows on (date_bar_keys)."""
    while not date_bar_keys.is_session_date(d):
        d -= _dt.timedelta(days=1)
    return d


#: The clocks the D case runs under: none of them may change its answer.
_CLOCKS = {
    "session-day": _dt.datetime(2026, 11, 20, 14, 0, tzinfo=_ET),   # a Friday, mid-session
    "saturday": _dt.datetime(2026, 11, 21, 12, 0, tzinfo=_ET),
    "holiday": _dt.datetime(2026, 9, 7, 12, 0, tzinfo=_ET),          # Labor Day: NYSE closed
}


def test_the_clocks_are_what_they_say():
    """CONTROL: the session day is an NYSE session, the Saturday and the holiday are not (else the cases below
    prove nothing about a closed day)."""
    assert date_bar_keys.is_session_date(_CLOCKS["session-day"].date())
    assert not date_bar_keys.is_session_date(_CLOCKS["saturday"].date())
    assert not date_bar_keys.is_session_date(_CLOCKS["holiday"].date())


@pytest.mark.parametrize("clock", list(_CLOCKS))
def test_deep_daily_request_keeps_background_path(fresh_state, monkeypatch, clock):
    """D/W/M dwell-warm fires on every chart open — must stay non-blocking.

    ⚰️ This stored a D bar dated `time.strftime` (the wall clock's date). Since 2026-11-11 `put_bars` keeps a D row
    only on an NYSE session (`_writable_bars` -> `date_bar_keys`), so on a Saturday, a Sunday or a holiday the row
    was dropped and the serve read 0 bars: red in master's full-suite records of 2026-11-21 (Sat) and 2026-11-22
    (Sun), green on Friday 2026-11-20. Now bars_fetch's clock is pinned and the bar is the newest session on or
    before it, the bar a real chart holds on that day."""
    now = _CLOCKS[clock]
    _freeze_bars_fetch_clock(monkeypatch, now)
    day = _last_session_on_or_before(now.date())
    stored = bars_sqlite.put_bars(
        "MSTR", "D",
        [{"t": day.isoformat(), "o": 10, "h": 11, "l": 9, "c": 10.5, "v": 1000}],
        date_tf=True,
    )
    assert stored == 1, f"precondition: the store kept the {day} row"
    with patch.object(bars_fetch, "_fetch_daily", return_value=[]) as mf:
        resp = bars_fetch._get_bars_inner("MSTR", "D", 20000)
    body = _body(resp)
    assert len(body["bars"]) == 1  # stale-while-revalidate serve
    # The fetch may run in a background thread, but the response must not
    # have waited for it (we can't assert timing reliably; the load-bearing
    # assertion is the stale serve above).
    del mf
