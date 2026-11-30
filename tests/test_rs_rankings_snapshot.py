"""RS rankings survive a restart on disk.

Measured 2026-10-09 on prod: /api/rs-rankings answered 503 "warming" for ~3 minutes after every
web deploy while the ~67 s universe recompute ran. The last ranking is now written beside the
data, and a cold process answers from it (if younger than 6 h) while it rebuilds.
"""
import json
import time

import pytest

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import rs_ranking as rs_router
from api.services import rs_ranking

ROWS = [{"ticker": "NVDA", "rs_score": 9.1, "rs_rank": 99, "returns": {"3m": 30.0}},
        {"ticker": "XYZ", "rs_score": -2.0, "rs_rank": 1, "returns": {"3m": -20.0}}]


def _point(monkeypatch, tmp_path):
    monkeypatch.setattr(rs_ranking, "_SNAPSHOT_PATH", str(tmp_path / "rs.json"))
    rs_ranking._rs_cache.invalidate(rs_ranking._CACHE_KEY)


def test_write_then_read_round_trips(monkeypatch, tmp_path):
    _point(monkeypatch, tmp_path)
    rs_ranking._write_snapshot(ROWS)
    assert rs_ranking.snapshot_rankings() == ROWS


def test_an_old_or_corrupt_snapshot_is_not_served(monkeypatch, tmp_path):
    _point(monkeypatch, tmp_path)
    rs_ranking._write_snapshot(ROWS)
    assert rs_ranking.snapshot_rankings(now=time.time() + rs_ranking._SNAPSHOT_MAX_AGE_S + 60) is None
    (tmp_path / "rs.json").write_text("{not json", encoding="utf-8")
    assert rs_ranking.snapshot_rankings() is None
    (tmp_path / "rs.json").write_text(json.dumps({"computed_at": time.time(), "rankings": []}), encoding="utf-8")
    assert rs_ranking.snapshot_rankings() is None


def _client(monkeypatch):
    app = FastAPI()
    app.include_router(rs_router.router)
    app.dependency_overrides[rs_router.require_paid] = lambda: {"id": "u1"}
    kicks = {"n": 0}
    monkeypatch.setattr(rs_router, "kick_background_warm", lambda: kicks.__setitem__("n", kicks["n"] + 1) or True)
    return TestClient(app), kicks


def test_a_cold_process_answers_from_the_snapshot_and_still_rebuilds(monkeypatch, tmp_path):
    _point(monkeypatch, tmp_path)
    rs_ranking._write_snapshot(ROWS)
    client, kicks = _client(monkeypatch)
    r = client.get("/api/rs-rankings")
    assert r.status_code == 200
    assert r.json() == ROWS
    assert kicks["n"] == 1


def test_no_snapshot_still_answers_warming(monkeypatch, tmp_path):
    _point(monkeypatch, tmp_path)
    client, kicks = _client(monkeypatch)
    r = client.get("/api/rs-rankings")
    assert r.status_code == 503
    assert r.json()["status"] == "warming"
    assert kicks["n"] == 1


def test_a_warm_memory_cache_wins_over_the_snapshot(monkeypatch, tmp_path):
    _point(monkeypatch, tmp_path)
    rs_ranking._write_snapshot([{"ticker": "OLD", "rs_rank": 50}])
    rs_ranking._rs_cache.set(rs_ranking._CACHE_KEY, ROWS, ttl=60)
    try:
        client, kicks = _client(monkeypatch)
        assert client.get("/api/rs-rankings").json() == ROWS
        assert kicks["n"] == 0
    finally:
        rs_ranking._rs_cache.invalidate(rs_ranking._CACHE_KEY)


# --- boot seed (2026-11-12): a deploy no longer re-fetches 3,685 tickers for an hour-old answer --

def _fresh(rs, monkeypatch, tmp_path, age_s):
    path = tmp_path / "rs.json"
    row = {"ticker": "NVDA", "rs_score": 1.0, "rs_rank": 99, "returns": {}}
    path.write_text(json.dumps({"computed_at": time.time() - age_s, "rankings": [row]}),
                    encoding="utf-8")
    monkeypatch.setattr(rs, "_SNAPSHOT_PATH", str(path))
    rs._rs_cache.invalidate(rs._CACHE_KEY)
    monkeypatch.setattr(rs, "_get_universe", lambda: (_ for _ in ()).throw(AssertionError("computed")))
    monkeypatch.setattr(rs, "_session_open_ts", lambda now: None)     # outside the session unless a test says so
    return path


def test_boot_seeds_a_fresh_snapshot_instead_of_computing(monkeypatch, tmp_path):
    from api.services import rs_ranking as rs
    _fresh(rs, monkeypatch, tmp_path, age_s=600)
    rows = rs.compute_rs_scores()
    assert rows and rows[0]["ticker"] == "NVDA"
    assert rs._rs_cache.get(rs._CACHE_KEY) == rows
    assert 2900 < rs.last_seed_remaining_s <= 3000, "seeded with its REMAINING life, never a fresh hour"


def test_a_snapshot_older_than_the_cache_ttl_is_not_seeded(monkeypatch, tmp_path):
    from api.services import rs_ranking as rs
    _fresh(rs, monkeypatch, tmp_path, age_s=rs._CACHE_TTL + 5)
    # ...and taken before the last daily close, so the stale boot seed (2026-11-30) refuses it too
    monkeypatch.setattr(rs, "_last_close_ts", lambda now: now)
    with pytest.raises(AssertionError, match="computed"):
        rs.compute_rs_scores()


def test_force_never_reads_the_snapshot(monkeypatch, tmp_path):
    from api.services import rs_ranking as rs
    _fresh(rs, monkeypatch, tmp_path, age_s=60)
    with pytest.raises(AssertionError, match="computed"):
        rs.compute_rs_scores(force=True)


# ── 2026-11-30 20:25Z (deploy 62268eef): one compute, never in the boot window ─────────────────────────────────────
def test_a_cold_boot_with_a_5h_snapshot_after_the_last_close_computes_nothing(monkeypatch, tmp_path):
    from api.services import rs_ranking as rs
    now = time.time()
    _fresh(rs, monkeypatch, tmp_path, age_s=5 * 3600)
    monkeypatch.setattr(rs, "_last_close_ts", lambda t: now - 6 * 3600)     # the snapshot is after the last close
    rows = rs.compute_rs_scores()                                           # _get_universe would raise "computed"
    assert rows and rows[0]["ticker"] == "NVDA"
    assert rs.last_seed_remaining_s == rs.STALE_SEED_TTL_S                 # the re-warm runs after the window
    assert abs(rs.as_of() - (now - 5 * 3600)) < 5                          # "as of" is the snapshot's own time


def test_a_snapshot_from_before_the_last_close_is_never_seeded(monkeypatch, tmp_path):
    """The compute's newest close is today's developing bar in the session: a snapshot older than the last daily
    close misses a completed session and is refused, however young."""
    from api.services import rs_ranking as rs
    now = time.time()
    _fresh(rs, monkeypatch, tmp_path, age_s=2 * 3600)
    monkeypatch.setattr(rs, "_last_close_ts", lambda t: now - 3600)         # a close happened after it
    with pytest.raises(AssertionError, match="computed"):
        rs.compute_rs_scores()


def test_no_calendar_no_stale_seed(monkeypatch, tmp_path):
    from api.services import rs_ranking as rs
    _fresh(rs, monkeypatch, tmp_path, age_s=2 * 3600)
    monkeypatch.setattr(rs, "_last_close_ts", lambda t: None)
    with pytest.raises(AssertionError, match="computed"):
        rs.compute_rs_scores()


def test_concurrent_boot_warm_and_kick_run_exactly_one_compute(monkeypatch, tmp_path):
    import threading
    from api.services import rs_ranking as rs
    monkeypatch.setattr(rs, "_SNAPSHOT_PATH", str(tmp_path / "none.json"))
    rs._rs_cache.invalidate(rs._CACHE_KEY)
    started, release = threading.Event(), threading.Event()
    computes = []

    def _universe():
        computes.append(1)
        started.set()
        release.wait(10)
        return ["NVDA"]
    monkeypatch.setattr(rs, "_get_universe", _universe)
    monkeypatch.setattr(rs, "_compute_returns",
                        lambda t: {"ticker": t, "raw_score": 1.0, "returns": {"3m": 1.0}})
    boot = threading.Thread(target=rs.compute_rs_scores)                   # the boot warmer (force=False)
    boot.start()
    assert started.wait(10)
    assert rs.kick_background_warm() is True                               # a request's kick (force=True)
    rs.compute_rs_scores(force=True)                                       # and the hourly re-warm
    release.set()
    boot.join(10)
    time.sleep(0.2)
    assert computes == [1]
    assert rs.cached_rankings()[0]["ticker"] == "NVDA"


def test_the_compute_uses_six_threads():
    from api.services import rs_ranking as rs
    assert rs.COMPUTE_WORKERS == 6


def test_the_route_says_when_the_ranking_was_computed(monkeypatch, tmp_path):
    from api.services import rs_ranking as rs
    monkeypatch.setattr(rs, "_computed_at", 1_764_500_000.0)
    rs._rs_cache.set(rs._CACHE_KEY, ROWS, ttl=60)
    app = FastAPI()
    app.include_router(rs_router.router)
    app.dependency_overrides[rs_router.require_paid] = lambda: {"id": 1}
    r = TestClient(app).get("/api/rs-rankings")
    assert r.status_code == 200 and r.headers["X-RS-As-Of"] == "1764500000"
    rs._rs_cache.invalidate(rs._CACHE_KEY)


def test_a_snapshot_after_the_last_close_but_past_the_6h_cap_is_not_seeded(monkeypatch, tmp_path):
    from api.services import rs_ranking as rs
    now = time.time()
    _fresh(rs, monkeypatch, tmp_path, age_s=rs._SNAPSHOT_MAX_AGE_S + 600)
    monkeypatch.setattr(rs, "_last_close_ts", lambda t: now - rs._SNAPSHOT_MAX_AGE_S - 3600)
    with pytest.raises(AssertionError, match="computed"):
        rs.compute_rs_scores()


# ── review of #3496: IN the session only today's session, <= 60 min; else the newest, briefly, labelled ───────────
def test_in_session_a_snapshot_from_today_s_session_under_an_hour_is_seeded(monkeypatch, tmp_path):
    from api.services import rs_ranking as rs
    now = time.time()
    _fresh(rs, monkeypatch, tmp_path, age_s=rs._CACHE_TTL - 30)          # too old for the fresh seed
    monkeypatch.setattr(rs, "_session_open_ts", lambda t: now - 3 * 3600)
    rows = rs.compute_rs_scores()
    assert rows and rs.last_seed_remaining_s == rs.STALE_SEED_TTL_S


def test_in_session_an_overnight_snapshot_is_only_a_brief_labelled_fallback(monkeypatch, tmp_path):
    from api.services import rs_ranking as rs
    now = time.time()
    _fresh(rs, monkeypatch, tmp_path, age_s=40 * 60)                     # 40 min old, but taken before the open
    monkeypatch.setattr(rs, "_session_open_ts", lambda t: now - 20 * 60)
    monkeypatch.setattr(rs, "_last_close_ts", lambda t: now - 18 * 3600)
    rows = rs.compute_rs_scores()                                         # never computes in the boot window
    assert rows and rs.last_seed_remaining_s == rs.SESSION_FALLBACK_TTL_S
    assert abs(rs.as_of() - (now - 40 * 60)) < 5                         # labelled with its own time
    assert not rs.seed_acceptable(now - 40 * 60, now)


def test_in_session_a_today_snapshot_over_an_hour_is_only_the_fallback(monkeypatch, tmp_path):
    from api.services import rs_ranking as rs
    now = time.time()
    _fresh(rs, monkeypatch, tmp_path, age_s=90 * 60)
    monkeypatch.setattr(rs, "_session_open_ts", lambda t: now - 4 * 3600)
    rs.compute_rs_scores()
    assert rs.last_seed_remaining_s == rs.SESSION_FALLBACK_TTL_S


def test_in_session_the_fresh_seed_refuses_a_pre_open_snapshot(monkeypatch, tmp_path):
    from api.services import rs_ranking as rs
    now = time.time()
    _fresh(rs, monkeypatch, tmp_path, age_s=20 * 60)                     # fresh by the TTL, but from before the open
    monkeypatch.setattr(rs, "_session_open_ts", lambda t: now - 10 * 60)
    assert rs._seed_from_snapshot() is None


def test_outside_the_session_the_fallback_never_applies(monkeypatch, tmp_path):
    from api.services import rs_ranking as rs
    now = time.time()
    _fresh(rs, monkeypatch, tmp_path, age_s=2 * 3600)
    monkeypatch.setattr(rs, "_last_close_ts", lambda t: now - 3600)       # taken before the last close
    with pytest.raises(AssertionError, match="computed"):
        rs.compute_rs_scores()


def test_in_session_a_fallback_past_the_6h_cap_is_never_served(monkeypatch, tmp_path):
    from api.services import rs_ranking as rs
    now = time.time()
    _fresh(rs, monkeypatch, tmp_path, age_s=rs._SNAPSHOT_MAX_AGE_S + 600)
    monkeypatch.setattr(rs, "_session_open_ts", lambda t: now - 600)
    with pytest.raises(AssertionError, match="computed"):
        rs.compute_rs_scores()
