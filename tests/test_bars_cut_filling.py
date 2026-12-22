"""A cut first answer whose proof is being fetched is `filling` (2026-12-19).

Measured on production (bars-api, 2026-12-19 after #5438): the first reads of a thin series answered the newest island
only (`read_newest` cut at an unproven > 7 d gap: FJDIR 60m 1 row, DAAQU 60m 1, XCBE 60m 1) as a plain 200 with the same
rows for every session param; the full fetch that read kicked proved the gap seconds later and every later read held
the whole series (68 / 110 / 295 rows). A chart reads once per mount, so the member kept the cut copy. Now the cut answer
is `filling` (Retry-After 3, no-store, never memory-cached), so the client asks again and gets what the fetch proved.
The cut rule itself is unchanged: a gap nobody proved is still cut (C5).
"""
from __future__ import annotations

import datetime as _dt
import threading
import time as _t
from zoneinfo import ZoneInfo

import orjson
import pytest

from api.services import bars_fetch, bars_sqlite
from api.services.cache import cache

ET = ZoneInfo("America/New_York")
GAP = 7 * 86400
SYM = "THNC"
KEY = f"bars_{SYM}_60_1152"


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    monkeypatch.setattr(bars_fetch, "_inflight", {})
    bars_fetch._proven_cache.clear()
    monkeypatch.setattr(bars_fetch, "proven_spans",
                        lambda t, tf: list(bars_fetch._proven_cache.get(bars_fetch._proven_key(str(t).upper(), tf)) or ()))
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda *a, **k: False)
    monkeypatch.setattr(bars_fetch, "_live_derive_on_read", lambda *a, **k: None)
    monkeypatch.setattr(bars_fetch, "_is_cold_stale_intraday", lambda *a, **k: False)
    monkeypatch.setattr(bars_fetch, "_history_complete", lambda *a, **k: False)
    monkeypatch.setattr(bars_fetch._roles, "defer_to_leader", lambda *a, **k: False)
    cache.delete_prefix(f"bars_{SYM}_")
    yield
    cache.delete_prefix(f"bars_{SYM}_")
    bars_fetch._proven_cache.clear()
    bars_sqlite.bump_db_epoch()


def _days(start, end):
    out, d = [], start
    while d <= end:
        if bars_fetch._is_trading_day_ymd(d):
            out.append(d)
        d += _dt.timedelta(days=1)
    return out


def _h60(d, px=10.0):
    return [{"t": int(_dt.datetime(d.year, d.month, d.day, 9, 30, tzinfo=ET).timestamp()) + k * 3600,
             "o": px, "h": px, "l": px, "c": px, "v": 100} for k in range(7)]


def _thin():
    """5 newer sessions, a 30-day hole, 20 older sessions: 175 rows, far short of the 1152 asked (partial)."""
    end = _dt.date.today() - _dt.timedelta(days=1)
    newer = _days(end - _dt.timedelta(days=20), end)[-5:]
    older = _days(newer[0] - _dt.timedelta(days=90), newer[0] - _dt.timedelta(days=31))[-20:]
    rows = [b for d in older + newer for b in _h60(d)]
    bars_sqlite.put_bars(SYM, "60", rows)
    return rows, [b for d in newer for b in _h60(d)]


def _proving_fetch(rows, prove=True, calls=None):
    def f(t, tf, n):
        if calls is not None:
            calls.append(n)
        if prove:
            bars_fetch.note_provider_span(t, tf, rows[0]["t"], rows[-1]["t"] + 3600)
        return []                          # a clean answer: nothing new, the span proven
    return f


def _settle():
    for _ in range(300):
        if not bars_fetch._inflight:
            return
        _t.sleep(0.01)


def _read():
    r = bars_fetch._get_bars_inner(SYM, "60", 1152)
    return r, orjson.loads(r.body)


def _max_gap(bars):
    ts = [b["t"] for b in bars]
    return max((b - a for a, b in zip(ts, ts[1:])), default=0)


def test_c1_a_cut_first_answer_is_filling_and_the_re_ask_is_whole(store, monkeypatch):
    rows, newer = _thin()
    calls = []
    monkeypatch.setattr(bars_fetch, "_fetch_intraday", _proving_fetch(rows, calls=calls))
    r, body = _read()
    assert len(body["bars"]) == len(newer), "the first read is the newest island (cut)"
    assert body.get("filling") is True and r.headers.get("retry-after") == "3"
    assert "no-store" in r.headers.get("cache-control", "")
    _settle()
    assert calls, "the read kicked the full fetch"
    r2, body2 = _read()
    assert body2.get("filling") is not True
    assert len(body2["bars"]) == len(rows), "the re-ask holds what the fetch proved"


def test_c2_the_cut_answer_is_never_memory_cached(store, monkeypatch):
    rows, newer = _thin()
    started = threading.Event()
    hold = threading.Event()

    def slow(t, tf, n):
        started.set()
        hold.wait(5)
        return []
    monkeypatch.setattr(bars_fetch, "_fetch_intraday", slow)
    _read()
    started.wait(5)
    try:
        assert cache.get(KEY) is None, "a cut copy in memory would answer the re-ask without `filling`"
        r, body = _read()                  # the fetch still running: in flight, still filling
        assert body.get("filling") is True
    finally:
        hold.set()
        _settle()


def test_c3_a_whole_partial_read_is_unchanged(store, monkeypatch):
    end = _dt.date.today() - _dt.timedelta(days=1)
    rows = [b for d in _days(end - _dt.timedelta(days=40), end)[-20:] for b in _h60(d)]
    bars_sqlite.put_bars(SYM, "60", rows)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday", lambda *a: [])
    r, body = _read()
    _settle()
    assert body.get("filling") is not True and r.headers.get("retry-after") is None
    assert len(body["bars"]) == len(rows)
    assert cache.get(KEY) is not None, "the stale-while-revalidate copy is cached as before"


def test_c4_no_fetch_possible_means_no_filling(store, monkeypatch):
    rows, newer = _thin()
    monkeypatch.setattr(bars_fetch, "_fetch_intraday", _proving_fetch(rows))
    sem = threading.Semaphore(0)           # every bars-bg slot taken, nothing of this key in flight
    monkeypatch.setattr(bars_fetch, "_bg_delta_sem", sem)
    r, body = _read()
    assert body.get("filling") is not True, "nothing will prove the gap: a re-ask could only repeat the cut"
    assert len(body["bars"]) == len(newer)


def test_c5_a_follower_cut_is_filling(store, monkeypatch):
    rows, newer = _thin()
    monkeypatch.setattr(bars_fetch._roles, "defer_to_leader", lambda *a, **k: True)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday", lambda *a: pytest.fail("a follower never fetches"))
    r, body = _read()
    assert body.get("filling") is True and len(body["bars"]) == len(newer)


def test_c6_an_unproven_gap_stays_cut(store, monkeypatch):
    """The owner rule: never splice an older island across a hole nobody proved."""
    rows, newer = _thin()
    monkeypatch.setattr(bars_fetch, "_fetch_intraday", _proving_fetch(rows, prove=False))
    _read()
    _settle()
    cache.delete_prefix(f"bars_{SYM}_")
    _, body = _read()
    _settle()
    assert len(body["bars"]) == len(newer) and _max_gap(body["bars"]) <= GAP


def test_c7_a_cut_fetch_that_proves_with_no_new_row_is_not_recached_cut(store, monkeypatch):
    rows, newer = _thin()
    monkeypatch.setattr(bars_fetch, "_fetch_intraday", _proving_fetch(rows))
    _read()
    _settle()
    hit = cache.get(KEY)
    assert hit is not None and len(hit["bars"]) == len(rows), "the fetch's own copy is the proven series"
