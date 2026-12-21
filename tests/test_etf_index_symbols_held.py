"""/api/ticker-types/etf-index-symbols answers from the process's held payload (lane K, 2026-12-19).

On a fresh, IO-stalled web pod the 5-minute cache's hard expiry put a SQLite read on the member's request: 35.5 s
for Options Flow in the App Review capture (web-front HTTP log 05:05:03Z), and TOP 10 waits for this answer. A
held payload is now served at once and an expired one is re-read behind the caller, one re-read at a time.
"""
import asyncio
import json
import threading
import time

import pytest

import api.main as main
from api import ticker_types

WAIT = 5.0


def _snap(gen):
    return {"symbols": ["QQQ", "SPY"], "count": 2, "last_synced": "2026-12-18", "generation": gen}


@pytest.fixture
def etf(monkeypatch):
    calls = {"n": 0, "gen": "g1", "gate": None}

    def fake_snapshot(*_a, **_kw):
        calls["n"] += 1
        if calls["gate"] is not None:
            calls["gate"].wait(WAIT)
        return _snap(calls["gen"])

    monkeypatch.setattr(ticker_types, "etf_index_snapshot", fake_snapshot)
    monkeypatch.setitem(main._ETF_INDEX_SYMBOLS_CACHE, "payload", None)
    monkeypatch.setitem(main._ETF_INDEX_SYMBOLS_CACHE, "cached_at", None)
    monkeypatch.setitem(main._ETF_INDEX_SYMBOLS_REFRESH, "running", False)
    yield calls
    if calls["gate"] is not None:
        calls["gate"].set()
    deadline = time.monotonic() + WAIT
    while main._ETF_INDEX_SYMBOLS_REFRESH["running"] and time.monotonic() < deadline:
        time.sleep(0.01)


def _get():
    resp = asyncio.run(main._ticker_types_etf_index_symbols())
    return json.loads(resp.body)


def test_a_cold_process_reads_once_then_serves_the_held_payload(etf):
    assert _get()["generation"] == "g1" and etf["n"] == 1
    assert _get()["generation"] == "g1" and etf["n"] == 1, "a fresh held payload must not re-read"


def test_an_expired_payload_is_served_at_once_and_reread_behind_the_caller(etf):
    _get()
    main._ETF_INDEX_SYMBOLS_CACHE["cached_at"] -= main._ETF_INDEX_SYMBOLS_TTL + 1
    etf["gen"], etf["gate"] = "g2", threading.Event()        # the re-read blocks, as on a stalled pod
    t0 = time.monotonic()
    body = _get()
    assert time.monotonic() - t0 < 1.0, "the member waited for the re-read"
    assert body["generation"] == "g1"
    _get()                                                   # a second reader while the re-read runs
    assert etf["n"] == 2, "exactly one background re-read"
    etf["gate"].set()
    deadline = time.monotonic() + WAIT
    while main._ETF_INDEX_SYMBOLS_REFRESH["running"] and time.monotonic() < deadline:
        time.sleep(0.01)
    assert _get()["generation"] == "g2", "the re-read lands for the next reader"


def test_a_failed_reread_keeps_the_held_payload(etf, monkeypatch):
    _get()
    main._ETF_INDEX_SYMBOLS_CACHE["cached_at"] -= main._ETF_INDEX_SYMBOLS_TTL + 1

    def boom(*_a, **_kw):
        raise RuntimeError("db locked")
    monkeypatch.setattr(ticker_types, "etf_index_snapshot", boom)
    assert _get()["generation"] == "g1"
    deadline = time.monotonic() + WAIT
    while main._ETF_INDEX_SYMBOLS_REFRESH["running"] and time.monotonic() < deadline:
        time.sleep(0.01)
    assert _get()["generation"] == "g1" and main._ETF_INDEX_SYMBOLS_CACHE["payload"]["generation"] == "g1"
