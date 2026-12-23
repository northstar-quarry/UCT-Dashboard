"""A FOLLOWER runs the REAL `api.main` lifespan and starts nothing the leader runs (web in several processes).

The lifespan is driven for real with the role forced to "follower". Every thread start, the scheduler lock and the
shutdown snapshot save are trapped: anything not on the follower's own short list raises `_Forbidden`, a
BaseException, so the lifespan's many `except Exception: non-fatal` blocks cannot swallow it.

Mutation proof (run before calling these done; restore from a saved copy, never `git checkout`):
    1. the follower branch in `lifespan` removed               -> test_a_follower_starts_nothing_the_leader_runs RED
    2. the branch moved below the thread-burst watch start     -> test_a_follower_starts_nothing_the_leader_runs RED
    3. `web_follower.startup` never waits for the leader       -> test_a_follower_waits_for_the_leader_before_it_serves RED
"""
from __future__ import annotations

import asyncio
import threading

import pytest

# crypto-mirror (2026-12-23): the follower's own reader of what the leader wrote to RAM (api/services/crypto_mirror.py): no
# vendor, no job, no write but its own list of what its viewers want.
ALLOWED_THREADS = {"web-follower-memwatch", "crypto-mirror"}


class _Forbidden(BaseException):
    pass


@pytest.fixture
def follower(monkeypatch, tmp_path):
    import api.main as main
    from api.services import cache_snapshot, scheduler_lock, web_follower, web_roles

    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    for var in ("WATCHDOG_ENABLED", "WATCHDOG_OBSERVE"):
        monkeypatch.delenv(var, raising=False)

    def _elect():
        web_roles._role = "follower"
        return "follower"

    monkeypatch.setattr(web_roles, "elect", _elect)
    started, waited = [], []

    real_start = threading.Thread.start

    def _start(self):
        started.append(self.name)
        if self.name not in ALLOWED_THREADS:
            raise _Forbidden(f"a follower started thread {self.name!r}")
        return real_start(self)

    monkeypatch.setattr(threading.Thread, "start", _start)

    def _no_lock(*a, **k):
        raise _Forbidden("a follower reached the scheduler lock")

    monkeypatch.setattr(scheduler_lock, "acquire_scheduler_lock", _no_lock)

    def _no_save(*a, **k):
        raise _Forbidden("a follower saved the cache snapshot")

    monkeypatch.setattr(cache_snapshot, "save", _no_save)

    async def _wait(port, *a, **k):
        waited.append(port)
        return 0.0

    monkeypatch.setattr(web_follower, "wait_for_leader", _wait)
    yield main, started, waited
    web_roles._release_for_tests()


def test_a_follower_starts_nothing_the_leader_runs(follower):
    main, started, _ = follower

    async def run():
        async with main.lifespan(main.app):
            pass

    asyncio.run(run())
    assert set(started) <= ALLOWED_THREADS, started


def test_a_follower_waits_for_the_leader_before_it_serves(follower):
    main, _, waited = follower
    from api.services import web_roles
    entered = []

    async def run():
        async with main.lifespan(main.app):
            entered.append(list(waited))

    asyncio.run(run())
    assert entered == [[web_roles.LEADER_PORT]]
