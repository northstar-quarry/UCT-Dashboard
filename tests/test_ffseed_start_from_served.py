"""THE START PROVED FROM THE SERVED WINDOW, AND EVERY HISTORY ASK IS A WARM THAT STARTED (2026-12-24, api/services/ffseed.py).

Build 20261224T0754Z: 36 reused tickers (SNDK 3,658 rows stored from the vendor's 2003 floor against 468 served from the
2025-02-13 listing) were packed PARTIAL for good, because the store proof asks about the STORE's first row. And the
build's "the deep warm asked for 70" counted warms the 2-slot pool had dropped.

  S1 a reused ticker whose served copy starts at its listing: WHOLE with FFSEED_START_FROM_SERVED=1, PARTIAL without
  S2 a served copy that starts AFTER its proven start stays PARTIAL; so does one before it, past the slack
  S3 an unknown start stays PARTIAL; so does a start the sources disagree on (a SPAC's units date, an earlier entity)
  S4 the proof reads the lake's table and the cached listing (never a metadata warm), `t` as a day or as seconds;
     one that raises is no proof; it only ever runs beside the store proof (FFSEED_D_WHOLE_PROOF=0: untouched)
  A1 the kick says what happened: only a warm whose slot was held is "started" (and only then True); "busy" sets no marker
  A2 the build's ask counts the started warms and queues the busy ones for the drain (none with the drain off)
  A3 the drain asks one name at a time, holds at most one slot, retries a busy name, and stops at its deadline
All data synthetic.
"""
import threading
import time

import pytest

from api.routers import bars as router
from api.services import bars_fetch, bars_sanitize, bars_series_start, bars_sqlite as bs, ffseed, ffseed_format as fmt
from tests.test_ffseed_wm import WED, _sessions_through, store  # noqa: F401 -- fixture

BUILD = "20261119T0130Z"
N = 300


def _seed(sym, n=N):
    days = _sessions_through(WED, n)
    bs.put_bars(sym, "D", [{"t": d.isoformat(), "o": 100 + i / 8, "h": 101 + i / 8, "l": 99 + i / 8, "c": 100.5 + i / 8,
                            "v": 1000 + i} for i, d in enumerate(days)], date_tf=True)
    return days[0]


def _pack(syms, **k):
    data, st = ffseed.build_tf("D", list(syms), WED, BUILD, comp="raw", **k)
    return fmt.read_trailer(data), st


@pytest.fixture
def world(store, monkeypatch):  # noqa: F811
    """The store proof refuses everything (each store's first row is on the vendor's floor); the sources are dicts."""
    monkeypatch.setenv("FFSEED_D_WHOLE_PROOF", "1")
    monkeypatch.delenv("FFSEED_START_FROM_SERVED", raising=False)
    monkeypatch.setattr(router, "_history_known_complete", lambda s, tf: False)
    meta, lake = {}, {}
    monkeypatch.setattr(bars_sanitize, "_meta_cached", lambda s: meta.get(s))
    monkeypatch.setattr(bars_series_start, "start_of", lambda s: lake.get(str(s).upper()))
    return meta, lake


def _armed(monkeypatch):
    monkeypatch.setenv("FFSEED_START_FROM_SERVED", "1")


def test_S1_a_reused_ticker_served_from_its_listing_is_whole_only_with_the_switch(world, monkeypatch):
    meta, lake = world
    first = _seed("SNDK")
    meta["SNDK"] = {"ipo": first.isoformat(), "splits": [], "spinoffs": []}
    first_q = _seed("Q")
    lake["Q"] = (first_q.isoformat(), 0)                              # the lake knows; no cached listing
    tr, st = _pack(["Q", "SNDK"])
    assert tr["partial"] == ["Q", "SNDK"] and st["unproven"] == 2, "CONTROL: off by default, PARTIAL as before"
    assert "served_start" not in st or st["served_start"] == 0
    _armed(monkeypatch)
    tr, st = _pack(["Q", "SNDK"])
    assert fmt.whole_symbols(tr) == {"Q", "SNDK"} and not tr.get("partial")
    assert st["served_start"] == 2 and st["served_start_names"] == ["Q", "SNDK"] and st["unproven"] == 0
    monkeypatch.setenv("FFSEED_START_FROM_SERVED", "0")
    assert _pack(["SNDK"])[0]["partial"] == ["SNDK"], "0 is off"


def test_S2_a_served_copy_off_its_proven_start_stays_partial(world, monkeypatch):
    meta, lake = world
    _armed(monkeypatch)
    from datetime import timedelta
    first = _seed("LATE")
    meta["LATE"] = {"ipo": (first - timedelta(days=30)).isoformat()}     # listed a month before the served first bar
    meta["SLACK"] = {"ipo": (_seed("SLACK") - timedelta(days=7)).isoformat()}    # within the slack: the listing
    meta["EDGE"] = {"ipo": (_seed("EDGE") - timedelta(days=8)).isoformat()}      # one day past it
    meta["EARLY"] = {"ipo": (_seed("EARLY") + timedelta(days=8)).isoformat()}    # served from BEFORE the start
    tr, st = _pack(["EARLY", "EDGE", "LATE", "SLACK"])
    assert tr["partial"] == ["EARLY", "EDGE", "LATE"] and fmt.whole_symbols(tr) == {"SLACK"}
    assert st["unproven_names"] == ["EARLY", "EDGE", "LATE"]


def test_S3_an_unknown_or_disputed_start_stays_partial(world, monkeypatch):
    meta, lake = world
    _armed(monkeypatch)
    from datetime import timedelta
    _seed("NOWORD")                                                     # no source knows (NWAX-U)
    meta["COLD"] = {"ipo": None, "splits": []}                          # the cold sentinel: no listing date
    _seed("COLD")
    first = _seed("SPAC")                                               # the lake says the served bar, the units' ipo not
    lake["SPAC"] = (first.isoformat(), 0)
    meta["SPAC"] = {"ipo": (first - timedelta(days=60)).isoformat()}
    first = _seed("NBIS")                                               # an earlier entity's listing beside the lake
    meta["NBIS"] = {"ipo": "2011-05-24"}
    lake["NBIS"] = (first.isoformat(), 0)
    tr, st = _pack(["COLD", "NBIS", "NOWORD", "SPAC"])
    assert tr["partial"] == ["COLD", "NBIS", "NOWORD", "SPAC"] and st["served_start"] == 0


def test_S4_the_proof_reads_its_sources_and_never_more(world, monkeypatch):
    meta, lake = world
    meta["A"] = {"ipo": "2025-02-13"}
    assert ffseed.served_start_proven("a", "2025-02-13") is True
    assert ffseed.served_start_proven("A", fmt._day_seconds("2025-02-14")) is True, "t as day seconds"
    assert ffseed.served_start_proven("A", None) is False and ffseed.served_start_proven("A", True) is False
    assert ffseed.known_series_starts("ZZZ") == []
    monkeypatch.setattr(bars_sanitize, "_meta_cached", lambda s: 1 / 0)
    assert ffseed.served_start_proven("A", "2025-02-13") is False, "a source that raises is no proof"
    # the real sources: the lake's table and a cached listing, read with the metadata warm suppressed
    monkeypatch.undo()
    seen = []
    monkeypatch.setattr(bars_sanitize, "_meta_cached",
                        lambda s: seen.append(bars_sanitize._suppress_warm.get()) or None)
    day = next(iter(bars_series_start._doc()["start"]))
    sym = bars_series_start._doc()["start"][day].split()[0]
    assert ffseed.known_series_starts(sym) == [("lake", __import__("datetime").date.fromisoformat(day))]
    assert seen == [True], "a cold listing schedules no metadata fetch"


def test_S4b_it_runs_only_beside_the_store_proof(world, monkeypatch):
    meta, _lake = world
    _armed(monkeypatch)
    meta["SNDK"] = {"ipo": _seed("SNDK").isoformat()}
    asked = []
    tr, st = _pack(["SNDK"], start_proof=lambda s, t: asked.append((s, t)) or False)
    assert tr["partial"] == ["SNDK"] and asked and asked[0][0] == "SNDK", "a caller's own start proof"
    assert _pack(["SNDK"], start_proof=lambda s, t: 1 / 0)[0]["partial"] == ["SNDK"], "one that raises is no proof"
    monkeypatch.setenv("FFSEED_D_WHOLE_PROOF", "0")
    tr, st = _pack(["SNDK"])
    assert "SNDK" in fmt.whole_symbols(tr) and "served_start" not in st, "no store proof: nothing to second"
    monkeypatch.setenv("FFSEED_D_WHOLE_PROOF", "1")
    assert "served_start" not in ffseed.build_tf("D", ["SNDK"], WED, BUILD, comp="raw", depth=350)[1], "shallow daily"


# ---------------------------------------------------------------------------------------------------------------------
# A: the ask accounting
# ---------------------------------------------------------------------------------------------------------------------

@pytest.fixture
def pool(monkeypatch):
    sem = threading.Semaphore(1)
    monkeypatch.setattr(bars_fetch, "_deepfill_sem", sem)
    bars_fetch.cache.delete_prefix("histwarm_")
    yield sem
    bars_fetch.cache.delete_prefix("histwarm_")


def test_A1_only_a_warm_that_held_a_slot_is_an_ask(pool, monkeypatch):
    gate, warmed = threading.Event(), []
    monkeypatch.setattr(bars_fetch, "warm_ticker_deep", lambda t, k: warmed.append(t) or gate.wait(5) and 0)
    assert pool.acquire(blocking=False)                                  # the pool is full
    try:
        assert bars_fetch.history_warm_kick("BUSY", "D") == "busy"
        assert bars_fetch.kick_history_deep_warm("BUSY", "D") is False, "a dropped warm is not an ask"
        assert bars_fetch.cache.get("histwarm_BUSY_D") is None and not bars_fetch.history_warm_running("BUSY", "D")
    finally:
        pool.release()
    assert bars_fetch.kick_history_deep_warm("BUSY", "D") is True
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline and not warmed:
        time.sleep(0.02)
    assert warmed == ["BUSY"] and bars_fetch.history_warm_running("busy", "d")
    assert bars_fetch.history_warm_kick("BUSY", "D") == "marked", "its marker is set once the slot is held"
    bars_fetch.cache.delete_prefix("histwarm_")
    assert bars_fetch.history_warm_kick("BUSY", "D") == "inflight", "still running: no second warm"
    gate.set()
    while time.monotonic() < deadline and bars_fetch.history_warm_running("BUSY", "D"):
        time.sleep(0.02)
    assert not bars_fetch.history_warm_running("BUSY", "D")
    assert bars_fetch.history_warm_kick("BUSY", "5") == "bad" and bars_fetch.history_warm_kick("", "D") == "bad"


def test_A2_the_build_counts_started_warms_and_queues_the_busy_ones(monkeypatch):
    monkeypatch.setenv("WORKER_ENABLED", "1")
    said = {"OK": "started", "FULL": "busy", "FULL2": "busy", "DONE": "marked"}
    monkeypatch.setattr(bars_fetch, "history_warm_kick", lambda s, tf: said[s])
    queued = []
    monkeypatch.setattr(ffseed, "_queue_asks", lambda names: queued.extend(names) or len(names))
    st = {"unproven_names": ["OK", "FULL", "DONE", "FULL2"]}
    assert ffseed.ask_history("D", st) == 1, "70 asks with 2 slots are not 70 warms"
    assert queued == ["FULL", "FULL2"]
    monkeypatch.undo()
    monkeypatch.setenv("FFSEED_ASK_HISTORY_DRAIN_S", "0")
    assert ffseed._queue_asks(["X"]) == 0 and "X" not in ffseed._ask_q, "the drain off: nothing queued"


def test_A3_the_drain_asks_one_at_a_time_and_stops_at_its_deadline(monkeypatch):
    monkeypatch.setenv("FFSEED_ASK_HISTORY_DRAIN_S", "100")
    clock = {"t": 0.0}
    kicks, running = [], set()
    script = {"B": ["busy", "busy", "started"]}

    def kick(s, tf):
        why = (script.get(s) or ["started"]).pop(0) if script.get(s) else "started"
        kicks.append((s, why, clock["t"]))
        if why == "started":
            running.add(s)
        return why

    def sleep(dt):
        clock["t"] += dt
        if clock["t"] >= 6:
            running.clear()                                              # the warms finish
    monkeypatch.setattr(bars_fetch, "history_warm_kick", kick)
    with ffseed._ask_lock:
        ffseed._ask_q.clear()
        ffseed._ask_q.update(dict.fromkeys(["A", "B", "C"]))
    got = ffseed._drain_asks(sleep=sleep, clock=lambda: clock["t"], running=lambda s: s in running)
    assert got == 3 and [k[:2] for k in kicks] == [("A", "started"), ("B", "busy"), ("B", "busy"), ("B", "started"),
                                                   ("C", "started")]
    assert kicks[1][2] >= 6, "never a second slot while its own warm runs"
    assert not ffseed._ask_q
    # the deadline: a pool that never frees ends the drain, and its names wait for the next build
    clock["t"] = 0.0
    monkeypatch.setattr(bars_fetch, "history_warm_kick", lambda s, tf: "busy")
    with ffseed._ask_lock:
        ffseed._ask_q.update(dict.fromkeys(["D", "E"]))
    assert ffseed._drain_asks(sleep=sleep, clock=lambda: clock["t"], running=lambda s: False) == 0
    assert 100 <= clock["t"] < 100 + 2 * ffseed.ASK_DRAIN_POLL_S and not ffseed._ask_q
