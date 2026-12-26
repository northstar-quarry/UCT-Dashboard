"""
Thread stack-dump diagnostic endpoint (2026-07-14 incident follow-up).

During the 7/14 tape freeze we could see WHICH thread was hot (railway ssh +
top -H) but not WHERE in Python it was spinning — py-spy can't be installed
into the prod venv on demand. This endpoint answers "what is every thread
doing right now" in one authenticated request, from inside the process.

GET /api/admin/threads-dump   (Authorization: Bearer <PUSH_SECRET>)
Returns plain text: one section per thread — name, daemon flag, and full
Python stack. Costs one brief GIL pause; safe to call on a live service.

⭐ (2026-11-30) Each section also names the thread's NATIVE id (the tid /proc and `top -H` show), and `?cpu=S`
(at most 5 s) measures every thread's CPU over S seconds from /proc/self/task and sorts the dump hottest first:
"which thread is hot" and "where is it" in one read (web's leader: ~200 threads, ~1.5 cores, /api/health 1.4 s p95).

GET /internal/leader-latency  (same bearer): this process's event-loop lag and, on a web FOLLOWER (it is on the
follower allowlist), one timed round trip to the leader's loopback port: how long a request the follower hands to
the leader waits right now.
"""

import asyncio
import os
import sys
import threading
import time
import traceback
import urllib.request

from fastapi import APIRouter, Header, HTTPException
from fastapi.responses import PlainTextResponse

router = APIRouter(prefix="/api/admin", tags=["diagnostics"])
internal_router = APIRouter(tags=["diagnostics"])

_BOOT_TS = time.time()
#: The longest CPU window `?cpu=` may ask for.
CPU_WINDOW_MAX_S = 5.0


def _require_push_secret(authorization: str):
    secret = (os.environ.get("PUSH_SECRET") or "").strip()
    if not secret or authorization != f"Bearer {secret}":
        raise HTTPException(status_code=403, detail="forbidden")


def _task_ticks() -> dict:
    """{native tid: utime+stime ticks} for every thread of this process (empty where /proc is not there)."""
    out = {}
    try:
        for tid in os.listdir("/proc/self/task"):
            try:
                with open(f"/proc/self/task/{tid}/stat") as f:
                    raw = f.read()
                parts = raw[raw.rindex(")") + 2:].split()
                out[int(tid)] = int(parts[11]) + int(parts[12])
            except (OSError, ValueError, IndexError):
                continue
    except OSError:
        pass
    return out


@router.get("/threads-dump", response_class=PlainTextResponse)
def threads_dump(authorization: str = Header(default=""), cpu: float = 0.0):
    _require_push_secret(authorization)
    return render_threads(cpu)


def render_threads(cpu: float = 0.0) -> str:
    """Every thread's Python stack, hottest first over a `cpu`-second window (<= CPU_WINDOW_MAX_S). Read-only.
    Also served by bars-api (/internal/threads-dump, 2026-12-01: a settle stuck for 1.5 h could not be named)."""
    window = max(0.0, min(float(cpu or 0.0), CPU_WINDOW_MAX_S))
    pct: dict = {}
    if window > 0:
        a = _task_ticks()
        time.sleep(window)
        b = _task_ticks()
        hz = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100
        pct = {tid: (b[tid] - a.get(tid, b[tid])) * 100.0 / hz / window for tid in b}

    frames = sys._current_frames()
    threads_by_ident = {t.ident: t for t in threading.enumerate()}

    lines = [
        f"process uptime: {time.time() - _BOOT_TS:.0f}s",
        f"threads: {len(frames)}",
    ]
    if window > 0:
        lines.append(f"cpu window: {window:.2f}s (sections hottest first; cpu% of one core)")
    lines.append("=" * 72)
    sections = []
    for ident, frame in frames.items():
        t = threads_by_ident.get(ident)
        name = t.name if t else f"<unknown ident={ident}>"
        daemon = t.daemon if t else "?"
        native = getattr(t, "native_id", None) if t else None
        load = pct.get(native) if native is not None else None
        head = f"--- {name} (ident={ident}, native_id={native}, daemon={daemon}"
        head += f", cpu%={load:.1f})" if load is not None else ")"
        body = "".join(traceback.format_stack(frame)).rstrip()
        sections.append((-(load or 0.0), head, body))
    if window > 0:
        sections.sort(key=lambda s: s[0])
    for _neg, head, body in sections:
        lines.append(head + " ---")
        lines.append(body)
        lines.append("")
    return "\n".join(lines)


def _leader_round_trip_ms() -> dict:
    """One GET of the leader's /api/health on its loopback port (the follower's hand-off path), timed."""
    from api.services import web_roles
    req = urllib.request.Request(f"http://127.0.0.1:{web_roles.LEADER_PORT}/api/health",
                                 headers={web_roles.TOKEN_HEADER.decode(): web_roles.leader_token()})
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            r.read()
            status = r.status
    except Exception as e:  # noqa: BLE001 - a diagnostic reports, never raises
        return {"leader_rtt_ms": None, "leader_error": type(e).__name__}
    return {"leader_rtt_ms": round((time.perf_counter() - t0) * 1000.0, 1), "leader_status": status}


@internal_router.get("/internal/leader-latency")
async def leader_latency(authorization: str = Header(default="")):
    _require_push_secret(authorization)
    from api.services import web_roles
    t0 = time.perf_counter()
    await asyncio.sleep(0)
    out = {"role": web_roles.role(), "pid": os.getpid(),
           "loop_lag_ms": round((time.perf_counter() - t0) * 1000.0, 2)}
    if out["role"] == "follower":
        out.update(await asyncio.to_thread(_leader_round_trip_ms))
        # the follower's background refresh kicks to the leader (api/services/leader_refresh_kick.py): sent, dropped,
        # and failures by kind (a 403 / 429 / timeout from the leader shows here)
        from api.services import leader_refresh_kick
        out["refresh_kicks"] = leader_refresh_kick.stats()
    return out
