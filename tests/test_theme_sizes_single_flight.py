"""`groups._theme_sizes`: one build of the size map at a time (Lane Y2, 2026-12-22).

Cold after every deploy, every `/api/ticker-meta[/batch]` that arrived in a boot's first seconds built the map at
once (the full taxonomy read): 676 of 4,389 busy AnyIO samples in the leader during the 2026-12-22 market-hours
boots that sat at 64/64 threads.

Mutation proof: remove the `_SIZES_LOCK` acquire in `_theme_sizes` -> test_concurrent_cold_callers_build_once RED
(builds == 8); make the stale path block -> test_a_stale_map_answers_while_a_refresh_runs RED (timeout).
"""
from __future__ import annotations

import threading
import time

import pytest

from api.services import groups

THEMES = {"themes": [{"id": "t1", "holdings": [{"source": "owner"}, {"source": "engine"}, {}]},
                     {"id": "t2", "holdings": [{"source": "owner"}]}]}


@pytest.fixture(autouse=True)
def _cold(monkeypatch):
    monkeypatch.setattr(groups, "_SIZES_CACHE", {"map": None, "at": 0.0})
    monkeypatch.setattr(groups, "_SIZES_LOCK", threading.Lock())


def test_concurrent_cold_callers_build_once(monkeypatch):
    builds = []

    def slow():
        builds.append(1)
        time.sleep(0.3)
        return THEMES

    monkeypatch.setattr(groups, "_get_all_themes", slow)
    n = 8
    gate = threading.Barrier(n)
    out = [None] * n

    def call(i):
        gate.wait()
        out[i] = groups._theme_sizes()

    ts = [threading.Thread(target=call, args=(i,)) for i in range(n)]
    for t in ts:
        t.start()
    for t in ts:
        t.join(10)
    assert len(builds) == 1, f"{len(builds)} concurrent cold builds of the size map"
    assert all(o == {"t1": 2, "t2": 1} for o in out)


def test_a_stale_map_answers_while_a_refresh_runs(monkeypatch):
    stale = {"t1": 9}
    monkeypatch.setattr(groups, "_SIZES_CACHE", {"map": stale, "at": time.monotonic() - groups._SIZES_TTL - 1})
    groups._SIZES_LOCK.acquire()          # a refresh is running elsewhere
    try:
        monkeypatch.setattr(groups, "_get_all_themes", lambda: pytest.fail("a second refresh started"))
        assert groups._theme_sizes() is stale
    finally:
        groups._SIZES_LOCK.release()


def test_a_failed_build_is_not_cached(monkeypatch):
    monkeypatch.setattr(groups, "_get_all_themes", lambda: {})
    assert groups._theme_sizes() == {} and groups._SIZES_CACHE["map"] is None
    monkeypatch.setattr(groups, "_get_all_themes", lambda: THEMES)
    assert groups._theme_sizes() == {"t1": 2, "t2": 1}
