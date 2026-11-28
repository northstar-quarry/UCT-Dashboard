"""A cold small cap's FIRST chart: served by its own fetch in well under a second, or an honest no-data (2026-11-28).

⛔⛔ MEASURED (zo A/B 46185652784, 21:07-21:40Z, and pod probes on bars-api the same evening): 1,019 `/api/bars` 503s,
all `bars(cold-bg)`; 97 shown (symbol, tf) keys never got a 200. bars-api logged `all sources failed validation` for
every cold small cap, while the SAME fetch in a fresh process returned 37-1,030 valid rows in 40-110 ms. The difference
was process state, `source_circuit_breaker`:
  1. a CLEAN EMPTY answer (a symbol with no bars at that provider: units, warrants, preferreds a scan opens) was
     recorded as a source FAILURE, so a few dozen of them put Massive (and FMP) under the 95% line and turned them
     off for every cold intraday fetch (yfinance fails on the pod regardless), and a breaker-open source notes a
     fault, so nothing was negative-cached either: a warming 503 forever, each re-poll another dead fetch;
  2. a degraded source was never asked again, so it could only recover when its failures aged out of the 1 h window;
  3. even a working cold fetch (~0.1 s) answered its first ask with a 503 + 3 s re-poll: the cold request never waited.
Synthetic stores and providers; invented prices.
"""
from __future__ import annotations

import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

from api.routers import bars
from api.services import bars_fetch, massive, source_circuit_breaker as scb


# ── 1 + 2: the breaker ──────────────────────────────────────────────────────────────────────────────────────────
@pytest.fixture
def breaker(monkeypatch):
    scb._reset()
    yield scb
    scb._reset()


def _chain(monkeypatch, massive_answer, fmp_answer=None, yf_answer=None):
    """fetch_with_validation over stubbed sources; an answer is a list, or 'fault' (the source errored: [] + a noted
    provider fault, exactly how the real fetchers swallow their errors)."""
    from api.services import provider_fault_scope as pfs

    def src(answer):
        def _f(t, tf, n):
            if answer == "fault":
                pfs.note(RuntimeError("upstream 503"))
                return []
            return list(answer or [])
        return _f
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_massive", src(massive_answer))
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_fmp", src(fmp_answer))
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_yfinance", src(yf_answer))


def _bars(n=30, px=0.45):
    t0 = int(time.time()) - n * 900
    return [{"t": t0 + i * 900, "o": px, "h": px * 1.01, "l": px * 0.99, "c": px, "v": 5000} for i in range(n)]


def test_a_clean_empty_answer_is_not_a_source_failure(breaker, monkeypatch):
    _chain(monkeypatch, [])
    for _ in range(40):                                  # forty no-data symbols opened by a scan
        bars_fetch.fetch_with_validation("NODATA", "15", 100, validate_for=lambda p: bool(p))
    assert breaker.is_ok("massive"), breaker.all_states()
    assert breaker.all_states().get("massive", {}).get("attempts", 0) == 0


def test_a_faulted_or_refused_answer_still_counts_against_the_source(breaker, monkeypatch):
    _chain(monkeypatch, "fault")
    for _ in range(25):
        bars_fetch.fetch_with_validation("X", "15", 100, validate_for=lambda p: bool(p))
    assert breaker.state("massive") == "degraded"
    breaker._reset()
    _chain(monkeypatch, _bars())
    for _ in range(25):                                  # it HAD bars and they were refused
        bars_fetch.fetch_with_validation("X", "15", 100, validate_for=lambda p: False)
    assert breaker.state("massive") == "degraded"


def test_a_degraded_source_is_probed_and_one_good_answer_restores_it(breaker):
    now = 1_800_000_000
    for i in range(25):
        breaker.record_attempt("massive", success=False, now=now + i)
    t = now + 30
    assert breaker.state("massive", t) == "degraded"
    assert breaker.is_ok("massive", t) is True                    # the probe
    assert breaker.is_ok("massive", t + 1) is False               # one per interval
    assert breaker.is_ok("massive", t + 29) is False
    breaker.record_attempt("massive", success=False, now=t + 2)   # the probe failed: still degraded
    assert breaker.is_ok("massive", t + 30) is True               # the next probe, 30 s on
    breaker.record_attempt("massive", success=True, now=t + 31)   # it answered
    assert breaker.state("massive", t + 32) == "ok" and breaker.is_ok("massive", t + 32)


# ── 3: the cold request serves its own fetch's rows ─────────────────────────────────────────────────────────────
@pytest.fixture
def cold(monkeypatch):
    store: dict = {}
    pool = ThreadPoolExecutor(max_workers=2)
    monkeypatch.setattr(bars_fetch, "_cold_bg_pool", pool)
    monkeypatch.setattr(bars_fetch, "_cold_bg_inflight", set())
    monkeypatch.setattr(bars_fetch, "_cold_bg_done", {}, raising=False)   # tolerant: the red run is the old tree
    monkeypatch.setattr(bars_fetch, "_cold_negative", {}, raising=False)
    monkeypatch.setattr(bars_fetch._sqlite, "get_last_ts", lambda t, tf: None)
    monkeypatch.setattr(bars_fetch._sqlite, "get_bars", lambda *a, **k: [])
    monkeypatch.setattr(bars_fetch, "read_newest", lambda t, tf, n, *a, **k: list(store.get((t, tf), []))[-n:])
    monkeypatch.setattr(bars_fetch.disk_cache, "get", lambda *a, **k: None)
    monkeypatch.setattr(bars_fetch, "_record_intraday_request", lambda *a, **k: None)
    monkeypatch.setattr(bars_fetch, "_maybe_kick_deepfill", lambda *a, **k: None)
    monkeypatch.setattr(massive, "todays_daily_bar", lambda t: None)
    monkeypatch.setattr(bars, "_CARRIED", frozenset({"SMALL", "SLOWC", "NONE"}))
    state = {"delay": 0.05, "rows": True, "calls": 0}

    def fetch(t, tf, n, date_tf):                        # the cold job: provider answer -> store
        state["calls"] += 1
        time.sleep(state["delay"])
        if state["rows"]:
            store[(t, tf)] = [(20261116 + i, 0.4, 0.42, 0.39, 0.41, 9000) for i in range(5)]   # Mon-Fri
        else:
            bars_fetch._record_cold_negative(t, tf)      # every provider answered "nothing", cleanly
    monkeypatch.setattr(bars_fetch, "_do_cold_fetch", fetch)
    bars_fetch.cache.delete_prefix("bars_")
    yield state
    pool.shutdown(wait=True)


def _get(t, tf="D"):
    r = bars.serve_bars(t, tf=tf, bars=600, since="", to="")
    return r, json.loads(r.body)


def test_a_fast_cold_fetch_IS_the_first_answer(cold, monkeypatch):
    monkeypatch.delenv("BARS_COLD_FIRST_WAIT_S", raising=False)       # the production default
    t0 = time.monotonic()
    r, body = _get("SMALL")
    took = time.monotonic() - t0
    assert r.status_code == 200 and len(body["bars"]) == 5, (r.status_code, body)
    assert took < 1.0, took


def test_a_provider_with_nothing_answers_no_data_at_once(cold, monkeypatch):
    monkeypatch.delenv("BARS_COLD_FIRST_WAIT_S", raising=False)
    cold["rows"] = False
    r, body = _get("NONE")
    assert r.status_code == 200 and body.get("no_data") is True and body.get("reason") == "no_provider_data", body


def test_a_slow_cold_fetch_still_sheds_at_the_wait_and_lands_for_the_re_poll(cold, monkeypatch):
    monkeypatch.setenv("BARS_COLD_FIRST_WAIT_S", "0.2")
    cold["delay"] = 0.6
    t0 = time.monotonic()
    r, body = _get("SLOWC")
    assert r.status_code == 503 and body.get("error") == "warming" and time.monotonic() - t0 < 0.5
    time.sleep(0.6)
    assert cold["calls"] == 1                                     # the job kept running and landed its rows
    assert bars_fetch.read_newest("SLOWC", "D", 10), "the shed fetch was lost"


def test_the_wait_can_be_switched_off(cold, monkeypatch):
    monkeypatch.setenv("BARS_COLD_FIRST_WAIT_S", "0")
    cold["delay"] = 0.2
    r, body = _get("SMALL")
    assert r.status_code == 503 and body.get("error") == "warming"


def test_a_second_asker_of_the_same_cold_key_waits_on_the_same_job(cold, monkeypatch):
    gate = threading.Event()
    monkeypatch.setattr(bars_fetch, "_do_cold_fetch", lambda t, tf, n, d: gate.wait(2))
    a = bars_fetch._kick_cold_fetch("DUPE", "15", 100, False)
    b = bars_fetch._kick_cold_fetch("DUPE", "15", 100, False)
    assert a is not None and a is b and not a.is_set()
    gate.set()
    assert a.wait(2) and "DUPE_15" not in bars_fetch._cold_bg_done


def test_past_the_waiter_cap_a_cold_ask_sheds_at_once(cold, monkeypatch):
    monkeypatch.delenv("BARS_COLD_FIRST_WAIT_S", raising=False)
    monkeypatch.setattr(bars_fetch, "_cold_waiters", threading.BoundedSemaphore(1), raising=False)
    assert bars_fetch._cold_waiters.acquire(blocking=False)          # the one waiter slot is taken
    cold["delay"] = 0.3
    t0 = time.monotonic()
    r, body = _get("SMALL")
    assert r.status_code == 503 and time.monotonic() - t0 < 0.2, "a request parked past the waiter cap"
