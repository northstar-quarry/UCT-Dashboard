"""ticker_meta's disk freshness is spread per ticker, and a stale row is served while ONE bounded refresh rebuilds it.

2026-12-01: 3,638 of 3,639 universe rows had a median age of 23.6 h under a flat 24 h TTL, so the whole universe was
about to expire inside one hour and every member read would pay the vendor chain (FMP + Massive + yfinance +
Finnhub) on the web leader at once."""
import json
import os
import time
import zlib

import pytest

from api.services import ticker_meta as tm

ROW = {"name": "Acme", "sector": "Tech", "industry": "Software", "exchange": "NASDAQ"}


@pytest.fixture
def disk(tmp_path, monkeypatch):
    monkeypatch.setattr(tm, "_CACHE_DIR", str(tmp_path))
    tm._mem.clear()
    with tm._refresh_lock:
        tm._refresh_inflight.clear()
    submitted = []
    monkeypatch.setattr(tm, "_submit_refresh", lambda fn: submitted.append(fn))
    monkeypatch.setattr(tm, "_primary_theme", lambda t: None)
    monkeypatch.setattr(tm, "_security_type_field", lambda t: {})
    yield submitted
    tm._mem.clear()


def _write(ticker, age_s):
    tm._disk_put(ticker, dict(ROW), {"name": "fmp"})
    p = tm._disk_path(ticker)
    t = time.time() - age_s
    os.utime(p, (t, t))


def _vendor_must_not_run(monkeypatch):
    def boom(_t):
        raise AssertionError("the vendor chain ran on the request path")
    monkeypatch.setattr(tm, "_licensed_meta", boom)


def test_freshness_is_spread_by_ticker_and_stable():
    spans = {tm._fresh_s(t) for t in ("AAPL", "MSFT", "NVDA", "TSLA", "AMD", "META", "GOOGL", "AMZN")}
    assert len(spans) > 4                                   # not one shared expiry
    for t in ("AAPL", "ZZZZ", "A"):
        assert tm._TTL <= tm._fresh_s(t) < tm._TTL + tm._TTL_JITTER_S
        assert tm._fresh_s(t) == tm._TTL + zlib.crc32(t.encode()) % tm._TTL_JITTER_S   # derived, not random


def test_a_universe_warmed_in_one_pass_does_not_expire_in_one_hour(disk):
    """The 2026-12-01 shape: every row 23.6 h old. Under a flat 24 h TTL all of them expire within the hour."""
    names = [f"T{i:04d}" for i in range(400)]
    expiring = [n for n in names if tm._fresh_s(n) - 23.6 * 3600 < 3600]
    assert len(expiring) < len(names) * 0.2


def test_a_fresh_row_is_served_without_a_refresh(disk, monkeypatch):
    _write("ACME", 60)
    _vendor_must_not_run(monkeypatch)
    assert tm.get_ticker_meta("ACME")["name"] == "Acme"
    assert disk == []


def test_a_stale_row_is_served_now_and_refreshed_once(disk, monkeypatch):
    _write("ACME", tm._fresh_s("ACME") + 60)
    assert tm._disk_get("ACME") is None                     # past its freshness
    _vendor_must_not_run(monkeypatch)
    assert tm.get_ticker_meta("ACME")["name"] == "Acme"
    tm._mem.clear()
    assert tm.get_ticker_meta("ACME")["name"] == "Acme"     # a second read: still served, not refreshed twice
    assert len(disk) == 1


def test_the_refresh_rebuilds_and_frees_the_ticker(disk, monkeypatch):
    _write("ACME", tm._fresh_s("ACME") + 60)
    _vendor_must_not_run(monkeypatch)
    tm.get_ticker_meta("ACME")
    fetched = []
    monkeypatch.setattr(tm, "_fetch_meta", lambda t, keep=None: fetched.append((t, keep)) or dict(ROW))
    disk[0]()
    assert fetched == [("ACME", ROW)]                       # the served stale row rides along as `keep`
    assert "ACME" not in tm._refresh_inflight


def test_a_row_past_the_stale_window_is_rebuilt_on_the_request(disk, monkeypatch):
    _write("ACME", tm._STALE_SERVE_S + 60)
    called = []
    monkeypatch.setattr(tm, "_fetch_meta", lambda t, keep=None: called.append(t) or {"name": "New"})
    assert tm.get_ticker_meta("ACME")["name"] == "New"
    assert called == ["ACME"] and disk == []


def test_pending_refreshes_are_capped(disk, monkeypatch):
    monkeypatch.setattr(tm, "_REFRESH_MAX_PENDING", 3)
    assert [tm._kick_refresh(f"S{i}") for i in range(5)] == [True, True, True, False, False]
    assert len(disk) == 3


def test_an_old_version_row_is_never_served_stale(disk, monkeypatch):
    with open(tm._disk_path("OLDY"), "w", encoding="utf-8") as fh:
        json.dump(dict(ROW), fh)                            # no `_v`: written before licensed-first pass 2
    t = time.time() - (tm._fresh_s("OLDY") + 60)
    os.utime(tm._disk_path("OLDY"), (t, t))
    assert tm._disk_get_stale("OLDY") is None


# ── review of #3534 ──────────────────────────────────────────────────────────

def _vendor_answers(monkeypatch, **fields):
    """Every provider leg answers only `fields` (a partial answer: e.g. a fallback that knows only the name)."""
    full = {"name": None, "sector": None, "industry": None, "exchange": None}
    monkeypatch.setattr(tm, "_licensed_meta", lambda t: {**full, **fields, "_src": {k: "fmp" for k in fields},
                                                         "_fmp_asked": True, "_fmp_row": {}})
    monkeypatch.setattr(tm, "_from_yfinance", lambda t: {})
    monkeypatch.setattr(tm, "_from_finnhub", lambda t: {})


def test_N2_a_partial_refresh_never_overwrites_a_complete_row_with_a_worse_one(disk, monkeypatch):
    _write("ACME", tm._fresh_s("ACME") + 60)
    _vendor_answers(monkeypatch, name="Acme Corp")         # only the name came back
    out = tm._fetch_meta("ACME", keep=dict(ROW))
    assert out == {"name": "Acme Corp", "sector": "Tech", "industry": "Software", "exchange": "NASDAQ"}
    row = json.load(open(tm._disk_path("ACME"), encoding="utf-8"))
    assert row["sector"] == "Tech" and row["_src"]["sector"] == "kept" and row["_src"]["name"] == "fmp"


def test_N2_without_a_kept_row_a_partial_answer_is_what_it_is(disk, monkeypatch):
    _vendor_answers(monkeypatch, name="Acme Corp")
    assert tm._fetch_meta("NEWCO")["sector"] is None        # a cold build invents nothing


def test_N1_refresh_workers_are_daemon_and_a_full_queue_drops(monkeypatch):
    import queue as _q
    import threading as _th
    monkeypatch.setattr(tm, "_refresh_q", None)
    monkeypatch.setattr(tm, "_REFRESH_MAX_PENDING", 1)
    gate = _th.Event()
    before = {t.name for t in _th.enumerate()}
    def drained():
        deadline = time.time() + 5
        while time.time() < deadline and tm._refresh_q.qsize():
            time.sleep(0.01)
    try:
        tm._submit_refresh(gate.wait)                           # a worker takes it and blocks
        drained()
        tm._submit_refresh(gate.wait)                           # the second worker
        drained()
        tm._submit_refresh(lambda: None)                        # queued (1 slot)
        with pytest.raises(_q.Full):
            tm._submit_refresh(lambda: None)                    # over the bound: dropped by the caller
        workers = [t for t in _th.enumerate() if t.name.startswith("ticker-meta-refresh-") and t.name not in before]
        assert len(workers) == tm._REFRESH_WORKERS and all(t.daemon for t in workers)
    finally:
        gate.set()                                          # never leave a worker blocked
