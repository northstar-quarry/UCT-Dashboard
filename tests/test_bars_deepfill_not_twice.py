"""A view's deep gap-fill is never a second provider fetch of the depth its own read is fetching (2026-12-22).

`bars_fetch._get_bars_inner` kicked `_maybe_kick_deepfill` FIRST on every intraday read. On a cold or short (partial)
series the read itself starts a provider fetch of the same depth (`_fetch_intraday(ticker, tf, bars)` in the cold job,
the stale-while-revalidate full fetch of a partial key, the deep pan job), so the deep fill fetched the same rows at the
same moment and wrote them a second time on the store write lock the member's own tail repair waits on. bars-api
production 2026-12-22 05:57-06:16Z (the OFFHRS1222 cold-ticker run): 154 fills wrote 71,019 rows in 19 minutes, 90% of
them into a series another writer re-wrote in the same 20 s, while 58 first answers expired the 2.0 s request budget.

Now the kick comes after the answer is built and is skipped only when that answer started the same depth's fetch here.
Every other read kicks it exactly as before (a fresh store read, a mem-cache hit, a read whose depth fetch found no
slot). The fetch that stands for the deep fill also busts the key's cached sizes, as the deep fill did.
"""
from __future__ import annotations

import threading
import time

import pytest

from api.services import bars_fetch
from tests.bars_window_waits import _bars_window_waits_as_the_rails_were_written  # noqa: F401 - autouse
from tests.bars_pinned_clock import IN_SESSION, pin_bars_clock

STEP = 900


@pytest.fixture(autouse=True)
def _no_source_left_over():
    """Which vendor answered is a thread-local `_fetch_intraday` sets; these rails stub it, so nothing an earlier
    file's fetch left on this thread may decide whether an answer verifies the deep fill."""
    bars_fetch._set_intraday_source(None)
TAIL = (IN_SESSION // STEP) * STEP - STEP


class _Store:
    def __init__(self, rows):
        self.rows = list(rows)

    def get_last_ts(self, s, tf):
        return self.rows[-1][0] if self.rows else None

    def get_first_ts(self, s, tf):
        return self.rows[0][0] if self.rows else None

    def get_bars(self, s, tf, n):
        return self.rows[-n:]

    def get_bars_since(self, s, tf, since):
        return [r for r in self.rows if r[0] > since]

    def put_bars(self, s, tf, new, date_tf=False, **_k):
        have = {r[0] for r in self.rows}
        for b in new:
            if b["t"] not in have:
                self.rows.append((b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]))
        self.rows.sort()
        return len(new)


def _rows(n):
    """The newest `n` 15m rows ending at TAIL, inside the extended session only (the serve read drops the rest)."""
    out, t = [], TAIL
    while len(out) < n:
        if bars_fetch.in_extended_session(t):
            out.append((t, 1.0, 1.0, 1.0, 1.0, 1))
        t -= STEP
    return out[::-1]


def _fmt(rows, tf, ticker=None):
    return [{"t": r[0], "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]} for r in rows]


@pytest.fixture
def served(monkeypatch):
    """A 15m series answered by `_get_bars_inner` in session, with every deep-fill kick, provider fetch and cache bust
    recorded. `set_rows(n)` sets the store (n=0: cold)."""
    pin_bars_clock(monkeypatch, IN_SESSION)
    rec = {"kicks": [], "fetches": [], "busts": [], "order": [], "ttls": {}}
    store = _Store([])
    for name in ("get_last_ts", "get_first_ts", "get_bars", "get_bars_since", "put_bars"):
        monkeypatch.setattr(bars_fetch._sqlite, name, getattr(store, name))
    mem = {}
    monkeypatch.setattr(bars_fetch.cache, "get", lambda k: mem.get(k))
    monkeypatch.setattr(bars_fetch.cache, "set",
                        lambda k, v, ttl=None: (mem.__setitem__(k, v), rec["ttls"].__setitem__(k, ttl)))
    monkeypatch.setattr(bars_fetch.cache, "invalidate", lambda k: mem.pop(k, None))
    monkeypatch.setattr(bars_fetch.cache, "delete_prefix",
                        lambda p: rec["busts"].append(p) or [mem.pop(k) for k in list(mem) if k.startswith(p)])

    def fmt(rows, tf, ticker=None):
        rec["order"].append("answer")
        return _fmt(rows, tf, ticker)
    monkeypatch.setattr(bars_fetch, "_fmt_sqlite_bars", fmt)
    monkeypatch.setattr(bars_fetch, "_maybe_kick_deepfill",
                        lambda t, tf, b: rec["kicks"].append((t, tf, b)) or rec["order"].append("kick"))

    def fetch(t, tf, n, *a, **k):
        rec["fetches"].append((t, tf, n))
        return [{"t": r[0], "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1} for r in _rows(min(n, 200))]
    monkeypatch.setattr(bars_fetch, "_fetch_intraday", fetch)
    monkeypatch.setattr(bars_fetch, "_record_intraday_request", lambda *a, **k: None)
    monkeypatch.setattr(bars_fetch, "_history_complete", lambda s, tf, *_a: False)
    monkeypatch.setattr(bars_fetch, "_is_cold_stale_intraday", lambda tf, ts, now=None: False)
    monkeypatch.setattr(bars_fetch, "_is_intraday_stale", lambda raw: False)
    monkeypatch.setattr(bars_fetch, "_stale_fetch", lambda raw: False)
    monkeypatch.setattr(bars_fetch, "_kick_tail_gapfill", lambda *a, **k: False, raising=False)
    monkeypatch.setattr(bars_fetch, "_heal_intraday_tail", lambda *a, **k: [])
    monkeypatch.setattr(bars_fetch, "_record_full_cover", lambda *a, **k: None)
    monkeypatch.setattr(bars_fetch, "_mark_history_complete", lambda *a, **k: None)
    monkeypatch.setattr(bars_fetch, "_inflight", {})
    monkeypatch.delenv("BARS_INTRADAY_ASYNC_HEAL", raising=False)

    def set_rows(n):
        store.rows[:] = _rows(n)
    rec["set_rows"] = set_rows
    rec["mem"] = mem
    yield rec
    # ⛔ every background fetch a rail started has ended BEFORE monkeypatch puts the real store back: a daemon thread
    # still writing then would write fixture rows into a real store (the MSTR class, `_maybe_kick_deepfill`)
    assert _until(lambda: not bars_fetch._inflight), "a background fetch outlived its rail"


def _saturate(sem):
    n = 0
    while sem.acquire(blocking=False):
        n += 1
    return n


def _release(sem, n):
    for _ in range(n):
        sem.release()


def _until(cond, s=5.0):
    end = time.monotonic() + s
    while time.monotonic() < end:
        if cond():
            return True
        time.sleep(0.01)
    return cond()


# ── a read that starts the depth's fetch itself: no second fetch ─────────────────────────────────────────────────────

def test_a_partial_read_whose_full_fetch_starts_kicks_no_deep_fill(served, monkeypatch):
    served["set_rows"](40)                                     # 40 stored < 0.9 x 600: partial
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda ts, tf, ticker=None: False)
    bars_fetch._get_bars_inner("THIN", "15", 600)
    assert _until(lambda: ("THIN", "15", 600) in served["fetches"]), "the read's own full fetch of the depth runs"
    assert _until(lambda: not bars_fetch._inflight), "the read's background fetch ends inside the rail"
    assert served["kicks"] == [], "a second provider fetch of the same depth (the deep fill) was kicked"


def test_the_full_fetch_that_stands_for_the_deep_fill_busts_the_cached_sizes(served, monkeypatch):
    served["set_rows"](40)
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda ts, tf, ticker=None: False)
    bars_fetch._get_bars_inner("THIN", "15", 600)
    assert _until(lambda: "bars_THIN_15_" in served["busts"]), \
        "the full fetch landed the depth but left other cached sizes of the series as the deep fill never would"


def test_a_partial_read_whose_full_fetch_finds_no_slot_still_kicks_the_deep_fill(served, monkeypatch):
    served["set_rows"](40)
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda ts, tf, ticker=None: False)
    n = _saturate(bars_fetch._bg_delta_sem)
    try:
        bars_fetch._get_bars_inner("THIN", "15", 600)
    finally:
        _release(bars_fetch._bg_delta_sem, n)
    assert served["kicks"] == [("THIN", "15", 600)], "nothing fetches the depth for this view: the deep fill must"


def test_a_deep_partial_read_whose_depth_job_starts_kicks_no_deep_fill(served, monkeypatch):
    served["set_rows"](40)
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda ts, tf, ticker=None: False)
    monkeypatch.setattr(bars_fetch, "_deep_jobs", {})
    started = threading.Event()
    monkeypatch.setattr(bars_fetch, "_start_bounded_fetch_intraday", lambda t, tf, b: started)
    bars_fetch._get_bars_inner("PAN", "15", 2000)               # deep (>= 1200) and partial
    assert served["kicks"] == []


def test_a_deep_partial_read_whose_depth_job_is_shed_still_kicks_the_deep_fill(served, monkeypatch):
    served["set_rows"](40)
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda ts, tf, ticker=None: False)
    monkeypatch.setattr(bars_fetch, "_deep_jobs", {})
    monkeypatch.setattr(bars_fetch, "_start_bounded_fetch_intraday", lambda t, tf, b: None)
    bars_fetch._get_bars_inner("PAN", "15", 2000)
    assert served["kicks"] == [("PAN", "15", 2000)]


def test_a_cold_read_whose_cold_job_fetches_the_depth_kicks_no_deep_fill(served, monkeypatch):
    served["set_rows"](0)
    monkeypatch.setattr(bars_fetch.disk_cache, "get", lambda s, tf, n: None)
    gate = threading.Event()
    monkeypatch.setattr(bars_fetch, "_do_cold_fetch", lambda *a, **k: gate.wait(5))
    monkeypatch.setattr(bars_fetch, "_cold_first_wait_s", lambda: 0.0)
    monkeypatch.setattr(bars_fetch, "cold_negative", lambda t, tf: False)
    try:
        bars_fetch._get_bars_inner("COLDX", "15", 1152)
        assert bars_fetch.cold_fetch_depth("COLDX", "15") == 1152
    finally:
        gate.set()
    assert _until(lambda: bars_fetch.cold_fetch_depth("COLDX", "15") == 0), "the job's depth record is released"
    assert served["kicks"] == []


def test_a_cold_read_joining_a_shallower_cold_job_still_kicks_the_deep_fill(served, monkeypatch):
    served["set_rows"](0)
    monkeypatch.setattr(bars_fetch.disk_cache, "get", lambda s, tf, n: None)
    gate = threading.Event()
    monkeypatch.setattr(bars_fetch, "_do_cold_fetch", lambda *a, **k: gate.wait(5))
    monkeypatch.setattr(bars_fetch, "_cold_first_wait_s", lambda: 0.0)
    monkeypatch.setattr(bars_fetch, "cold_negative", lambda t, tf: False)
    try:
        assert bars_fetch._kick_cold_fetch("COLDY", "15", 300, False) is not None   # someone's shallow cold job
        bars_fetch._get_bars_inner("COLDY", "15", 1152)
    finally:
        gate.set()
    assert served["kicks"] == [("COLDY", "15", 1152)], "the in-flight job fetches 300 rows, not the 1152 asked"


# ── every other read kicks it as before, after its answer ───────────────────────────────────────────────────────────

def test_a_full_fresh_store_read_kicks_the_deep_fill_after_its_answer(served, monkeypatch):
    served["set_rows"](700)                                    # >= 0.9 x 600 and fresh: answered from the store
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda ts, tf, ticker=None: False)
    bars_fetch._get_bars_inner("FULL", "15", 600)
    assert bars_fetch.get_serve_layer() == "sqlite"
    assert served["kicks"] == [("FULL", "15", 600)]
    assert served["order"] == ["answer", "kick"], "the deep fill must start after the read's answer, never race it"


def test_a_mem_cache_hit_still_kicks_the_deep_fill(served, monkeypatch):
    served["set_rows"](700)
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda ts, tf, ticker=None: False)
    bars_fetch._get_bars_inner("FULL", "15", 600)
    served["kicks"].clear()
    bars_fetch._get_bars_inner("FULL", "15", 600)
    assert bars_fetch.get_serve_layer() == "mem"
    assert served["kicks"] == [("FULL", "15", 600)]


def test_a_kick_that_raises_never_fails_the_read(served, monkeypatch):
    served["set_rows"](700)
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda ts, tf, ticker=None: False)

    def boom(*a, **k):
        raise RuntimeError("can't start new thread")
    monkeypatch.setattr(bars_fetch, "_maybe_kick_deepfill", boom)
    r = bars_fetch._get_bars_inner("FULL", "15", 600)
    assert r.status_code == 200


def test_a_nested_read_leaves_the_outer_reads_decision_alone(served, monkeypatch):
    """A read made inside another (`_get_bars_to_response` and friends call `_get_bars_inner`) decides for itself and
    hands the outer read its own state back."""
    served["set_rows"](700)
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda ts, tf, ticker=None: False)
    bars_fetch._req_ctx.deepfill_ask, bars_fetch._req_ctx.own_depth_fetch = ("OUTER", "5", 1), True
    try:
        bars_fetch._get_bars_inner("FULL", "15", 600)
        assert (bars_fetch._req_ctx.deepfill_ask, bars_fetch._req_ctx.own_depth_fetch) == (("OUTER", "5", 1), True)
    finally:
        bars_fetch._req_ctx.deepfill_ask, bars_fetch._req_ctx.own_depth_fetch = None, False
    assert served["kicks"] == [("FULL", "15", 600)]


def test_a_deep_read_joining_a_shallower_job_of_its_tier_still_kicks_the_deep_fill(served, monkeypatch):
    served["set_rows"](40)
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda ts, tf, ticker=None: False)
    running = threading.Event()                                 # never set: the 1300-row job is still running
    monkeypatch.setattr(bars_fetch, "_deep_jobs",
                        {("PAN", "15", bars_fetch._depth_tier(4000)): (running, time.monotonic(), 1300)})
    monkeypatch.setattr(bars_fetch, "_start_bounded_fetch_intraday", lambda t, tf, b: pytest.fail("joined, not started"))
    bars_fetch._get_bars_inner("PAN", "15", 4000)
    assert served["kicks"] == [("PAN", "15", 4000)], "the job of the tier fetches 1300 rows, not the 4000 asked"



# ── review of #6019: the own fetch VERIFIES the deep fill, so the next read does not fetch the depth a third time ──────

def _marker(t, bars):
    return bars_fetch._deepfill_marker(t, "15", bars)


def test_a_partial_reads_full_fetch_that_lands_verifies_the_deep_fill_for_its_ttl(served, monkeypatch):
    served["set_rows"](40)
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda ts, tf, ticker=None: False)
    bars_fetch._get_bars_inner("THIN", "15", 600)
    assert _until(lambda: not bars_fetch._inflight)
    assert served["ttls"].get(_marker("THIN", 600)) == bars_fetch._DEEPFILL_TTL, \
        "the full fetch did the deep fill; the next read would ask the provider for the same depth again"


def test_while_the_own_fetch_runs_the_deep_fill_is_held_briefly_never_for_its_ttl(served, monkeypatch):
    served["set_rows"](40)
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda ts, tf, ticker=None: False)
    gate = threading.Event()
    real = bars_fetch._fetch_intraday
    monkeypatch.setattr(bars_fetch, "_fetch_intraday", lambda *a, **k: gate.wait(5) and real(*a, **k))
    try:
        bars_fetch._get_bars_inner("THIN", "15", 600)
        # a re-poll inside this window is a mem hit on the short stale payload: the hold keeps its kick away
        assert served["ttls"].get(_marker("THIN", 600)) == bars_fetch._OWN_FETCH_DEEPFILL_HOLD_S
    finally:
        gate.set()


def test_a_fallback_vendors_answer_never_verifies_the_deep_fill(served, monkeypatch):
    served["set_rows"](40)
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda ts, tf, ticker=None: False)
    monkeypatch.setattr(bars_fetch, "_last_intraday_fetch_was_fallback", lambda: True)
    bars_fetch._get_bars_inner("THIN", "15", 600)
    assert _until(lambda: not bars_fetch._inflight)
    assert served["ttls"].get(_marker("THIN", 600)) == bars_fetch._OWN_FETCH_DEEPFILL_HOLD_S, \
        "the deep fill fills only from Massive: another vendor's rows must leave it owed"


def test_the_cold_job_that_lands_busts_the_cached_sizes_and_verifies_the_deep_fill(served):
    bars_fetch._do_cold_fetch("CJOB", "15", 600, False)
    assert "bars_CJOB_15_" in served["busts"]
    assert served["ttls"].get(_marker("CJOB", 600)) == bars_fetch._DEEPFILL_TTL


def test_the_deep_job_that_lands_busts_the_cached_sizes_and_verifies_the_deep_fill(served):
    ev = bars_fetch._start_bounded_fetch_intraday("DJOB", "15", 2000)
    assert ev is not None and ev.wait(5)
    assert "bars_DJOB_15_" in served["busts"]
    assert served["ttls"].get(_marker("DJOB", 2000)) == bars_fetch._DEEPFILL_TTL


def test_a_deep_read_while_another_request_repairs_the_key_kicks_no_deep_fill(served, monkeypatch):
    served["set_rows"](40)
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda ts, tf, ticker=None: False)
    running = threading.Event()
    monkeypatch.setattr(bars_fetch, "_deep_jobs",
                        {("PAN", "15", bars_fetch._depth_tier(2000)): (running, time.monotonic(), 2000)})
    other = threading.Event()
    bars_fetch._inflight["bars_PAN_15_2000"] = other            # another request of the key is in the deep branch
    try:
        r = bars_fetch._get_bars_inner("PAN", "15", 2000)
    finally:
        bars_fetch._inflight.pop("bars_PAN_15_2000", None)
        other.set()
    assert bars_fetch.get_serve_layer() == "deep-filling" and r.headers.get("Retry-After") == "3"
    assert served["kicks"] == []


def test_a_deep_fill_thread_that_cannot_start_gives_its_slot_and_marker_back(monkeypatch):
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)   # the guard under test elsewhere; the slot logic here
    monkeypatch.setattr(bars_fetch, "_DEEPFILL_ENABLED", True)
    mem = {}
    monkeypatch.setattr(bars_fetch.cache, "get", lambda k: mem.get(k))
    monkeypatch.setattr(bars_fetch.cache, "set", lambda k, v, ttl=None: mem.__setitem__(k, v))
    monkeypatch.setattr(bars_fetch.cache, "invalidate", lambda k: mem.pop(k, None))

    class _NoStart:
        def __init__(self, *a, **k):
            pass

        def start(self):
            raise RuntimeError("can't start new thread")
    monkeypatch.setattr(bars_fetch._threading, "Thread", _NoStart)
    free = _saturate(bars_fetch._deepfill_sem)
    _release(bars_fetch._deepfill_sem, free)
    for _ in range(free + 1):                                    # more failures than there are slots
        with pytest.raises(RuntimeError):
            bars_fetch._maybe_kick_deepfill("NOTHR", "15", 600)
    after = _saturate(bars_fetch._deepfill_sem)
    _release(bars_fetch._deepfill_sem, after)
    assert after == free, "a thread that never started kept its deep-fill slot: the deep fill dies for the process"
    assert _marker("NOTHR", 600) not in mem, "a kick that never ran must not throttle the next view for 6 h"


def test_a_failing_kick_is_logged_once_per_process(served, monkeypatch, caplog):
    served["set_rows"](700)
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda ts, tf, ticker=None: False)
    monkeypatch.setattr(bars_fetch, "_deepfill_kick_fault_logged", False)

    def boom(*a, **k):
        raise RuntimeError("can't start new thread")
    monkeypatch.setattr(bars_fetch, "_maybe_kick_deepfill", boom)
    with caplog.at_level("WARNING", logger=bars_fetch.__name__):
        bars_fetch._get_bars_inner("FULL", "15", 600)
        bars_fetch._get_bars_inner("FULL", "15", 600)
    said = [r for r in caplog.records if "[deepfill] kick failed" in r.getMessage()]
    assert len(said) == 1, f"the swallowed kick failure must be said once, not {len(said)} times"

