"""Whole-file integrity scans web starts after a boot run ONLY in the quiet window (Lane Y, 2026-12-22).

INCIDENT, 2026-12-22. web booted a8c8a42c88 at 14:32Z (09:32 ET, two minutes after the open). At boot+600 s two
whole-file scans started together in the leader:
  - bars.db `PRAGMA quick_check`: 25.7 GB, the store every chart request reads. Its 24 h marker had run out at 12:57Z,
    so every boot since had started it at +10 min; this boot lived long enough to finish it: 14:42:34 -> 14:46:32Z,
    238.5 s.
  - flow.db `quick_check` + `integrity_check(1)`: 1.65 GB, on EVERY boot (web serves no flow reads; they go to
    flow-worker). Done 14:43:39Z.
Within a minute the leader stopped answering its followers: bars write-lock waits up to 48 s, `database is locked` on
bars reads, the AnyIO pool at 64/64, threads 170 -> 258. The followers left after 180 s (14:46:23-50Z), Railway
restarted the container at 14:48:19Z, and the cold boots that followed met the open's load (anyio 64/64 with up to
601 waiting) until ~14:57Z. Members on every tab and every app saw 60 s timeouts and 5xx for about fifteen minutes.

WHY THE HOUR WAS LUCK. The bars marker is rewritten when a check passes, so its 24 h expiry drifts with the boots:
the check passed 12-18 09:52Z, 12-19 11:12Z, 12-20 11:34Z, 12-21 12:57Z (430 s), 12-22 14:46Z: into the session.

NOW. `allowed()` is True only inside `data_sync.in_quiet_window` (20:15 -> 03:45 ET on weekdays, all weekend: the
window the store adoption and the group-stats build already keep), asked at RUN time, after the boot delay. Outside
it the scan is DEFERRED: nothing is read and no marker is written, so the first boot whose delay ends in the quiet
window runs it (deploys run through the evening, so that comes daily). `BOOT_SCANS_ANY_HOUR=1` is the operator's
escape back to any hour; nothing sets it. Rails: tests/test_boot_heavy_scans.py.
"""
from __future__ import annotations

import datetime as _dt
import os
import time
from typing import Callable, Mapping, Optional

BARS_MARKER = ".bars_integrity_full_ok_ts"


def allowed(now: Optional[_dt.datetime] = None, env: Optional[Mapping[str, str]] = None) -> bool:
    """True when a whole-file scan may run now: inside the quiet window (the ONE authority,
    `data_sync.in_quiet_window`), or with the operator's BOOT_SCANS_ANY_HOUR=1."""
    env = os.environ if env is None else env
    if env.get("BOOT_SCANS_ANY_HOUR") == "1":
        return True
    from api.services import data_sync
    return data_sync.in_quiet_window(now)


def bars_full_check(*, integrity_ok: Callable[[], bool], on_fail: Callable[[str], None],
                    sleep: Callable[[float], None] = time.sleep, now: Callable[[], Optional[_dt.datetime]] = lambda: None,
                    env: Optional[Mapping[str, str]] = None, log: Callable[[str], None] = print) -> str:
    """The deferred full `quick_check` of bars.db (step 2 of main's `_integrity_check_bg`). Returns what it did:
    'disabled' | 'skipped' (passed < BARS_INTEGRITY_FULL_SKIP_HOURS ago) | 'deferred' (outside the quiet window when
    the delay ended) | 'passed' | 'failed' (`on_fail` asked to resync) | 'error'. Never raises."""
    env = os.environ if env is None else env
    if env.get("BARS_INTEGRITY_FULL_ENABLED", "1") != "1":
        return "disabled"
    marker = os.path.join(env.get("DATA_DIR", "/data"), BARS_MARKER)
    try:
        skip_h = float(env.get("BARS_INTEGRITY_FULL_SKIP_HOURS", "24"))
        if skip_h > 0 and os.path.exists(marker):
            age = time.time() - os.path.getmtime(marker)
            if age < skip_h * 3600:
                log(f"[startup] bars.db full integrity check SKIPPED (passed {age/3600:.1f}h ago; gate {skip_h}h)")
                return "skipped"
    except Exception:  # noqa: BLE001 - an unreadable marker means "not passed recently": the check is due
        pass
    # Past the post-deploy load spike first, so the scan never lands on the reconnect burst.
    try:
        sleep(float(env.get("BARS_INTEGRITY_FULL_DELAY_SECS", "600")))
    except Exception:  # noqa: BLE001
        pass
    if not allowed(now(), env):
        log("[startup] bars.db full integrity check DEFERRED: outside the quiet window (20:15-03:45 ET, weekends); "
            "a boot in that window runs it")
        return "deferred"
    try:
        t0 = time.time()
        if not integrity_ok():
            on_fail(f"failed full quick_check after {time.time()-t0:.1f}s")
            return "failed"
        log(f"[startup] bars.db full integrity check passed ({time.time()-t0:.1f}s)")
        try:
            with open(marker, "w") as f:
                f.write(str(int(time.time())))
        except Exception:  # noqa: BLE001
            pass
        return "passed"
    except Exception as e:  # noqa: BLE001
        log(f"[startup] bars.db full integrity_check error (non-fatal): {e}")
        return "error"


def flow_probe(*, check: Callable[[], dict], now: Callable[[], Optional[_dt.datetime]] = lambda: None,
               env: Optional[Mapping[str, str]] = None, log: Callable[[str], None] = print) -> str:
    """The flow.db boot integrity probe, after main's quiet delay: 'deferred' outside the quiet window (flow.db is
    not read), else 'ok' / 'failed' from `check()` (flow_backup.startup_integrity_check) / 'error'. Never raises."""
    if not allowed(now(), env):
        log("[startup] flow.db integrity probe DEFERRED: outside the quiet window (20:15-03:45 ET, weekends)")
        return "deferred"
    try:
        r = check()
        if not r.get("ok"):
            log(f"[startup] FLOW DB INTEGRITY FAILED: {r.get('detail')}")
            return "failed"
        return "ok"
    except Exception as e:  # noqa: BLE001
        log(f"[startup] flow.db integrity check failed (non-fatal): {e}")
        return "error"
