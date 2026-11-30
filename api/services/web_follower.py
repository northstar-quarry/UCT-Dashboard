"""The FOLLOWER's lifespan (web in several processes, `api/services/web_roles.py`).

⛔ MINIMAL ON PURPOSE. A follower answers only the allowlisted reads (`web_follower_proxy.FOLLOWER_ROUTES`); everything
else is the leader's. So it starts NOTHING the leader runs: no scheduler, no vendor socket, no loop, no warmer, no
seed, and it writes nothing at shutdown (the cache snapshot is the leader's to save). It starts two observers of its
OWN process only: the `[mem]` line and the event-loop watchdog (dark unless armed). What it does:

  1. the per-process interpreter settings the leader's lifespan applies first (`api/main.py` runs the SAME three
     before it branches: access-log redaction, the thread limiter, the GIL switch interval), so they are not here;
  2. restores the cache snapshot (a READ of the leader's last save), so its catalogue caches start warm;
  3. its own `[mem]` line (role-aware, `web_roles.mem_line`);
  4. WAITS for the leader's loopback port to answer `/api/health` before it takes traffic. Until it yields, uvicorn
     does not accept on this process, so the leader (or another follower) answers. That orders the leader's schema
     init and migrations BEFORE any follower read, and proves the hand-off path is up. Past `WAIT_S` it yields anyway:
     the allowlisted reads work, hand-offs answer 503 + Retry-After until the leader is up.
"""
from __future__ import annotations

import asyncio
import os
import time

WAIT_S = float(os.environ.get("WEB_FOLLOWER_WAIT_S", "300") or 300)
POLL_S = 0.5


async def leader_answers(port: int, timeout: float = 2.0) -> bool:
    """One `GET /api/health` on the leader's loopback port; True on a 200."""
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection("127.0.0.1", port), timeout)
    except (OSError, asyncio.TimeoutError):
        return False
    try:
        writer.write(b"GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
        await writer.drain()
        line = await asyncio.wait_for(reader.readline(), timeout)
        return line.split(b" ")[1:2] == [b"200"]
    except (OSError, asyncio.TimeoutError, IndexError):
        return False
    finally:
        try:
            writer.close()
        except Exception:                                   # noqa: BLE001
            pass


async def wait_for_leader(port: int, wait_s: float = WAIT_S, poll_s: float = POLL_S) -> float | None:
    """Seconds until the leader answered, or None when `wait_s` passed first."""
    t0 = time.monotonic()
    while True:
        if await leader_answers(port):
            return time.monotonic() - t0
        if time.monotonic() - t0 >= wait_s:
            return None
        await asyncio.sleep(poll_s)


async def startup() -> None:
    from api.services import web_roles
    try:
        from api.services import cache_snapshot
        from api.services.cache import cache as _shared_cache
        if cache_snapshot.enabled():
            cs = cache_snapshot.restore(_shared_cache)
            print(f"[web-follower] cache snapshot restored: {cs['restored']}/{cs['found']} entries "
                  f"(age {cs['age_seconds']}s)", flush=True)
    except Exception as e:                                  # noqa: BLE001 - a cold follower is still correct
        print(f"[web-follower] cache snapshot restore failed (non-fatal, cold): {e}", flush=True)
    web_roles.start_follower_memwatch()
    # The event-loop wedge watchdog (dark unless WATCHDOG_OBSERVE / WATCHDOG_ENABLED): a wedged FOLLOWER's exit ends
    # this process only, and uvicorn's supervisor replaces it (event_loop_watchdog._restart_sentence says so).
    try:
        from api import event_loop_watchdog
        event_loop_watchdog.start_watchdog()
    except Exception as e:                                  # noqa: BLE001
        print(f"[web-follower] event-loop watchdog failed to start (non-fatal): {e}", flush=True)
    waited = await wait_for_leader(web_roles.LEADER_PORT)
    if waited is None:
        print(f"[web-follower] pid={os.getpid()} leader did not answer on 127.0.0.1:{web_roles.LEADER_PORT} "
              f"within {WAIT_S:.0f}s: serving the allowlist; hand-offs answer 503 until it does", flush=True)
    else:
        print(f"[web-follower] pid={os.getpid()} UP after the leader answered ({waited:.1f}s): "
              f"allowlisted reads here, everything else to 127.0.0.1:{web_roles.LEADER_PORT}", flush=True)


async def shutdown() -> None:
    from api.services import web_follower_proxy
    await web_follower_proxy.aclose()
