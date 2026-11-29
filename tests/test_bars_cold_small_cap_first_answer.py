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
    assert breaker.try_probe("massive", t) is True                # the probe
    assert breaker.try_probe("massive", t + 1) is False           # one per interval
    assert breaker.try_probe("massive", t + 29) is False
    breaker.record_attempt("massive", success=False, now=t + 2)   # the probe failed: still degraded
    assert breaker.try_probe("massive", t + 30) is True           # the next probe, 30 s on
    breaker.record_attempt("massive", success=True, now=t + 31)   # it answered
    assert breaker.state("massive", t + 32) == "ok" and breaker.is_ok("massive", t + 32)


def test_a_status_check_never_spends_the_probe(breaker):
    # (review of #3111, H1) the no-blank guard asks `is_ok` on every cold intraday miss: a status read must leave the
    # probe for the next FETCH, or cold traffic eats it and recovery falls back to the 1 h age-out
    now = 1_800_000_000
    for i in range(25):
        breaker.record_attempt("massive", success=False, now=now + i)
    t = now + 30
    for k in range(50):
        assert breaker.is_ok("massive", t + k % 5) is False       # status: degraded, every time
    assert breaker.try_probe("massive", t + 5) is True            # the fetch still gets its probe


def test_while_degraded_a_cold_empty_miss_is_transient_never_no_data(breaker, monkeypatch):
    # (review of #3111, H1) a degraded primary + an empty cold answer = 503 transient (retry), never a 200 [] that
    # tells the member a REAL ticker has no data. The guard's status check must not read the probe as "ok".
    import json as _json
    for i in range(25):
        breaker.record_attempt("massive", success=False)
    monkeypatch.setattr(bars_fetch, "_cold_bg_pool", ThreadPoolExecutor(max_workers=1))
    monkeypatch.setattr(bars_fetch, "_cold_bg_inflight", set())
    monkeypatch.setattr(bars_fetch, "_cold_bg_done", {}, raising=False)
    monkeypatch.setattr(bars_fetch, "_cold_negative", {}, raising=False)
    monkeypatch.setattr(bars_fetch._sqlite, "get_last_ts", lambda t, tf: None)
    monkeypatch.setattr(bars_fetch._sqlite, "get_bars", lambda *a, **k: [])
    monkeypatch.setattr(bars_fetch, "read_newest", lambda *a, **k: [])
    monkeypatch.setattr(bars_fetch.disk_cache, "get", lambda *a, **k: None)
    monkeypatch.setattr(bars_fetch, "_record_intraday_request", lambda *a, **k: None)
    monkeypatch.setattr(bars_fetch, "_maybe_kick_deepfill", lambda *a, **k: None)
    monkeypatch.setattr(bars_fetch, "_kick_cold_fetch", lambda *a, **k: None)   # nothing lands: the empty branch
    monkeypatch.setenv("BARS_COLD_FIRST_WAIT_S", "0")
    bars_fetch.cache.delete_prefix("bars_")
    monkeypatch.setattr(massive, "todays_daily_bar", lambda t: None)
    monkeypatch.setattr(bars, "_CARRIED", frozenset({"REALT"}))
    for _ in range(3):
        r = bars.serve_bars("REALT", tf="5", bars=300, since="", to="")
        body = _json.loads(r.body)
        assert r.status_code == 503 and body.get("error") in ("warming", "transient"), (r.status_code, body)
        assert not body.get("no_data")
    assert breaker.try_probe("massive") is True, "a status check spent the probe"


def test_during_rth_an_empty_answer_for_a_symbol_that_has_bars_counts_against_the_source(breaker, monkeypatch):
    # (review of #3111) a provider answering empty-for-EVERYTHING must still trip: during RTH an empty answer for a
    # stored or always-liquid symbol is a failure; outside RTH, or for an unknown symbol, it is "no bars"
    _chain(monkeypatch, [])
    monkeypatch.setattr(bars_fetch._sqlite, "get_last_ts", lambda t, tf: int(time.time()) - 3600 if t == "HELD" else None)
    monkeypatch.setattr(bars_fetch, "_is_market_open", lambda: True)
    for sym in ("AAPL", "HELD"):
        breaker._reset()
        for _ in range(25):
            bars_fetch.fetch_with_validation(sym, "15", 100, validate_for=lambda p: bool(p))
        assert breaker.state("massive") == "degraded", sym
    breaker._reset()
    for _ in range(25):
        bars_fetch.fetch_with_validation("UNITW", "15", 100, validate_for=lambda p: bool(p))
    assert breaker.is_ok("massive"), "an unknown symbol's empty answer counted"
    monkeypatch.setattr(bars_fetch, "_is_market_open", lambda: False)
    breaker._reset()
    for _ in range(25):
        bars_fetch.fetch_with_validation("AAPL", "15", 100, validate_for=lambda p: bool(p))
    assert breaker.is_ok("massive"), "an after-hours empty answer counted"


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


def test_a_fetch_while_degraded_probes_the_source_and_a_good_answer_heals_it(breaker, monkeypatch):
    for i in range(25):
        breaker.record_attempt("massive", success=False)
    asked = []

    def massive_src(t, tf, n):
        asked.append(t)
        return _bars()
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_massive", massive_src)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_fmp", lambda *a: [])
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_yfinance", lambda *a: [])
    breaker.is_ok("massive")                                      # a status read first (the no-blank guard)
    out = bars_fetch.fetch_with_validation("PROBE", "15", 100, validate_for=lambda p: bool(p))
    assert asked == ["PROBE"] and out, "the fetch did not probe the degraded source"
    assert breaker.is_ok("massive"), breaker.all_states()


def test_an_empty_answer_for_a_symbol_whose_stored_bars_ENDED_is_not_a_failure(breaker, monkeypatch):
    # (review of #3111) delisted / renamed / expired symbols members open hold rows that STOPPED: a provider answering
    # them empty is right, and must not push a healthy source under 95% mid-session. Only a series whose newest bar is
    # within the last `_SUSPECT_RECENT_SESSIONS` sessions makes an empty answer suspect.
    import datetime as _dt
    _chain(monkeypatch, [])
    monkeypatch.setattr(bars_fetch, "_is_market_open", lambda: True)
    now = int(time.time())
    old_d = int((_dt.date.today() - _dt.timedelta(days=40)).strftime("%Y%m%d"))
    new_d = int(_dt.date.today().strftime("%Y%m%d"))
    last = {("ENDED", "15"): now - 30 * 86400, ("ENDEDD", "D"): old_d,
            ("LIVE", "15"): now - 2 * 3600, ("LIVED", "D"): new_d}
    monkeypatch.setattr(bars_fetch._sqlite, "get_last_ts", lambda t, tf: last.get((t, tf)))
    for sym, tf, suspect in (("ENDED", "15", False), ("ENDEDD", "D", False), ("LIVE", "15", True), ("LIVED", "D", True)):
        assert bars_fetch._empty_is_suspect(sym, tf) is suspect, (sym, tf)
    breaker._reset()
    for _ in range(25):
        bars_fetch.fetch_with_validation("ENDED", "15", 100, validate_for=lambda p: bool(p))
    assert breaker.is_ok("massive"), "an ended series' empty answers degraded a healthy source"


def test_the_recent_cutoff_is_five_sessions_back():
    import datetime as _dt
    from zoneinfo import ZoneInfo
    cut = bars_fetch._recent_session_cutoff(5)
    d, n = _dt.datetime.now(ZoneInfo("America/New_York")).date(), 0          # the cutoff's own (ET) clock
    while d >= cut:
        n += bars_fetch._is_trading_day_ymd(d)
        d -= _dt.timedelta(days=1)
    assert n == 5 and bars_fetch._is_trading_day_ymd(cut)


def test_a_series_whose_last_bar_is_three_sessions_back_is_still_live(monkeypatch):
    # a thin name that last traded three sessions ago is still trading: inside the 5-session window
    import datetime as _dt
    from zoneinfo import ZoneInfo
    d, n = _dt.datetime.now(ZoneInfo("America/New_York")).date(), 0
    while True:
        n += bars_fetch._is_trading_day_ymd(d)
        if n >= 3 and bars_fetch._is_trading_day_ymd(d):
            break
        d -= _dt.timedelta(days=1)
    monkeypatch.setattr(bars_fetch, "_is_market_open", lambda: True)
    monkeypatch.setattr(bars_fetch._sqlite, "get_last_ts", lambda t, tf: int(d.strftime("%Y%m%d")))
    assert bars_fetch._empty_is_suspect("THIN", "D") is True
    assert bars_fetch._recent_session_cutoff() == bars_fetch._recent_session_cutoff(5)
