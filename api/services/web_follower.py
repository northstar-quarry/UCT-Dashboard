"""The FOLLOWER's lifespan (web in several processes, `api/services/web_roles.py`).

⛔ MINIMAL ON PURPOSE. A follower answers only the allowlisted GET routes (`web_follower_proxy.FOLLOWER_ROUTES`); everything
else is the leader's. ⚠️ GET is not read-only: a few of those handlers write SQLite (the preferences heal's CAS, a
last-login touch, an idempotent ALTER), which is safe across processes under WAL and busy_timeout. It starts NOTHING the leader runs: no scheduler, no vendor socket, no loop, no warmer, no
seed, and it writes nothing at shutdown (the cache snapshot is the leader's to save). It starts two observers of its
OWN process only: the `[mem]` line and the event-loop watchdog (dark unless armed), and the orphan watch
(`orphan_watch`: no leader for ORPHAN_S AND the leader lock free = this process exits so the supervisor's
replacement re-elects; a live leader holding the lock is waited for, never left). What it does:

  1. the per-process interpreter settings the leader's lifespan applies first (`api/main.py` runs the SAME three
     before it branches: access-log redaction, the thread limiter, the GIL switch interval), so they are not here;
  2. restores the cache snapshot (a READ of the leader's last save), so its catalogue caches start warm;
  3. its own `[mem]` line (role-aware, `web_roles.mem_line`);
  4. WAITS for the leader's loopback port to answer `/api/health` before it takes traffic. Until it yields, uvicorn
     does not accept on this process, so the leader (or another follower) answers. That orders the leader's schema
     init and migrations BEFORE any follower read, and proves the hand-off path is up. Past `WAIT_S` it yields anyway:
     the allowlisted GET routes work, hand-offs answer 503 + Retry-After until the leader is up.
"""
from __future__ import annotations

import asyncio
import os
import time

WAIT_S = float(os.environ.get("WEB_FOLLOWER_WAIT_S", "300") or 300)
POLL_S = 0.5
#: ⛔ A follower never re-elects itself (review of #3344): if its leader stays unreachable this long (a crash-looping
#: leader, a lock held by a process that is not serving), it EXITS, so uvicorn's supervisor starts a replacement that
#: takes part in the election again. Otherwise a container with no leader would answer 503 to every hand-off forever.
ORPHAN_S = float(os.environ.get("WEB_FOLLOWER_ORPHAN_S", "180") or 180)
ORPHAN_CHECK_S = 10.0
ORPHAN_EXIT_CODE = 3
_exit = os._exit


async def leader_answers(port: int, timeout: float = 2.0) -> bool:
    """One `GET /api/health` on the leader's loopback port; True on a 200."""
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection("127.0.0.1", port), timeout)
    except (OSError, asyncio.TimeoutError):
        return False
    try:
        from api.services import web_roles
        writer.write(b"GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n"
                     + web_roles.TOKEN_HEADER + b": " + web_roles.leader_token().encode() + b"\r\n\r\n")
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


def leader_lock_holder(lock_path: str | None = None, locks_path: str = "/proc/locks") -> int | None:
    """The pid holding the leader's flock, read from the kernel's lock table WITHOUT taking the lock: a pid when a live
    process holds it, 0 when nobody does, None when it cannot be told (no lock file, no /proc/locks: not Linux).

    ⛔ Never `flock(LOCK_NB)` to find out: a follower holding the lock for even an instant can make a replacement
    leader lose its election, and followers never retry it (`web_roles`: NO PROMOTION)."""
    try:
        from api.services import web_roles
        st = os.stat(lock_path or web_roles._lock_path())
        key = f"{os.major(st.st_dev):02x}:{os.minor(st.st_dev):02x}:{st.st_ino}"
        with open(locks_path, encoding="ascii", errors="replace") as f:
            lines = f.read().splitlines()
    except (OSError, AttributeError, ValueError):
        return None
    for line in lines:
        # "3371: FLOCK  ADVISORY  WRITE 8 e6:53c0:201 0 EOF" (measured on web, 2026-12-22)
        parts = line.split()
        if len(parts) >= 6 and parts[1] == "FLOCK" and parts[5] == key:
            try:
                return int(parts[4])
            except ValueError:
                continue
    return 0


async def orphan_watch(port: int, orphan_s: float = ORPHAN_S, check_s: float = ORPHAN_CHECK_S) -> None:
    """Exit this follower when its leader has not answered for `orphan_s` (see ORPHAN_S) AND no live process holds the
    leader lock.

    ⛔ A LIVE LEADER THAT IS SLOW IS NOT AN ORPHANING (incident 2026-12-22). While a process holds the lock, no
    replacement can be elected (`web_roles`: the lock is taken once, NO PROMOTION), so exiting cannot bring a leader
    back. It only takes this follower's allowlisted GETs away while the leader is overloaded, and the replacement
    waits up to WAIT_S before it serves. Measured: 14:43-14:46Z, 14:50-14:53Z and 16:13-16:16Z the leader was alive
    with its AnyIO pool at 64/64 and /api/health over 2 s; all three followers exited at 180 s each time, and Railway
    restarted the container 89-126 s later each time, into another cold boot in the session. So: lock held = stay
    (logged once per silence); lock free, or not knowable = exit as before."""
    last_ok = time.monotonic()
    noted = False
    while True:
        await asyncio.sleep(check_s)
        if await leader_answers(port):
            last_ok = time.monotonic()
            noted = False
            continue
        if time.monotonic() - last_ok >= orphan_s:
            holder = leader_lock_holder()
            if holder and holder != os.getpid():
                if not noted:
                    print(f"[web-follower] pid={os.getpid()} the leader on 127.0.0.1:{port} has not answered for "
                          f"{time.monotonic() - last_ok:.0f}s but pid={holder} still holds the leader lock: staying "
                          f"(no replacement could be elected while it lives)", flush=True)
                    noted = True
                continue
            print(f"[web-follower] pid={os.getpid()} the leader on 127.0.0.1:{port} has not answered for "
                  f"{orphan_s:.0f}s: exiting so the supervisor's replacement re-elects", flush=True)
            _exit(ORPHAN_EXIT_CODE)
            return


#: ⭐ (review of #3466, F1) the follower's answer to /api/health must not hide a dead or GIL-stuck leader. A BACKGROUND
#: task (never the request path) GETs the leader's /api/health on its loopback port every LEADER_PING_S and keeps what
#: it saw here; the follower's health reports it as `leader {ok, last_ok_age_s, rtt_ms}` (ok turns false once the last
#: good answer is older than LEADER_STALE_S) and carries the leader's own `boot` / `bg_lane` with their age (F2).
LEADER_PING_S = float(os.environ.get("WEB_FOLLOWER_LEADER_PING_S", "3") or 3)
LEADER_PING_TIMEOUT_S = 2.0
LEADER_STALE_S = float(os.environ.get("WEB_FOLLOWER_LEADER_STALE_S", "10") or 10)
LEADER_STATE: dict = {"last_ok_mono": None, "rtt_ms": None, "body": None, "body_mono": None, "pings": 0, "fails": 0}


def _dechunk(body: bytes) -> bytes:
    out, rest = b"", body
    while rest:
        size_line, _, rest = rest.partition(b"\r\n")
        n = int(size_line.split(b";")[0] or b"0", 16)
        if n == 0:
            break
        out, rest = out + rest[:n], rest[n + 2:]
    return out


async def leader_health(port: int, timeout: float = LEADER_PING_TIMEOUT_S):
    """(status, parsed JSON body or None, rtt ms) of one loopback GET of the leader's /api/health; (None, None, None)
    when it could not be had within `timeout`."""
    import json as _json
    t0 = time.perf_counter()
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection("127.0.0.1", port), timeout)
    except (OSError, asyncio.TimeoutError):
        return None, None, None
    try:
        from api.services import web_roles
        writer.write(b"GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n"
                     + web_roles.TOKEN_HEADER + b": " + web_roles.leader_token().encode() + b"\r\n\r\n")
        await writer.drain()
        raw = await asyncio.wait_for(reader.read(), timeout)
        rtt = (time.perf_counter() - t0) * 1000.0
        head, _, body = raw.partition(b"\r\n\r\n")
        status = int(head.split(b" ")[1]) if head.startswith(b"HTTP/") else None
        if b"transfer-encoding: chunked" in head.lower():
            body = _dechunk(body)
        try:
            parsed = _json.loads(body.decode("utf-8")) if body else None
        except ValueError:
            parsed = None
        return status, parsed, rtt
    except (OSError, asyncio.TimeoutError, IndexError, ValueError):
        return None, None, None
    finally:
        try:
            writer.close()
        except Exception:                                   # noqa: BLE001
            pass


async def leader_ping_once(port: int) -> None:
    status, body, rtt = await leader_health(port)
    LEADER_STATE["pings"] += 1
    if status == 200:
        now = time.monotonic()
        LEADER_STATE.update(last_ok_mono=now, rtt_ms=round(rtt, 1))
        if isinstance(body, dict):
            LEADER_STATE.update(body=body, body_mono=now)
    else:
        LEADER_STATE["fails"] += 1


async def leader_ping(port: int, every_s: float = LEADER_PING_S) -> None:
    """The background half of F1: keep LEADER_STATE current."""
    while True:
        await leader_ping_once(port)
        await asyncio.sleep(every_s)


def leader_view(now: float | None = None) -> dict:
    """What this follower last saw of its leader: {ok, last_ok_age_s, rtt_ms}. ok = a 200 within LEADER_STALE_S."""
    now = time.monotonic() if now is None else now
    last = LEADER_STATE["last_ok_mono"]
    age = None if last is None else round(now - last, 1)
    return {"ok": age is not None and age <= LEADER_STALE_S, "last_ok_age_s": age, "rtt_ms": LEADER_STATE["rtt_ms"]}


def leader_values(keys=("boot", "bg_lane")) -> dict:
    """The leader's own last-known values for its leader-only health fields, and how old they are (F2)."""
    body, at = LEADER_STATE["body"], LEADER_STATE["body_mono"]
    if not isinstance(body, dict) or at is None:
        return {}
    out = {k: body[k] for k in keys if k in body}
    if out:
        out["leader_values_age_s"] = round(time.monotonic() - at, 1)
    return out


_tasks: list = []


async def startup() -> None:
    from api.services import web_roles
    try:
        from api.services import cache_snapshot
        from api.services.cache import cache as _shared_cache
        if cache_snapshot.enabled():
            cs = cache_snapshot.restore(_shared_cache, priority=False)   # bodies a follower never serves (#3476 F2)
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
              f"allowlisted GET routes here, everything else to 127.0.0.1:{web_roles.LEADER_PORT}", flush=True)
    # ⭐ (2026-12-23) the coins' live prices, read from what the leader writes to RAM: this process then answers a coin's
    # chart itself (one daemon thread, no vendor, no job; api/services/crypto_mirror.py)
    try:
        from api.services import crypto_mirror
        crypto_mirror.start()
    except Exception as e:                                  # noqa: BLE001 - coins stay the leader's
        print(f"[web-follower] crypto mirror failed to start (non-fatal): {type(e).__name__}", flush=True)
    _tasks.append(asyncio.get_running_loop().create_task(orphan_watch(web_roles.LEADER_PORT),
                                                         name="web-follower-orphan-watch"))
    _tasks.append(asyncio.get_running_loop().create_task(leader_ping(web_roles.LEADER_PORT),
                                                         name="web-follower-leader-ping"))


async def shutdown() -> None:
    """A follower writes nothing at shutdown: it stops its own orphan watch and closes its hand-off client."""
    while _tasks:
        _tasks.pop().cancel()
    from api.services import web_follower_proxy
    await web_follower_proxy.aclose()
