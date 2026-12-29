"""The screener HISTORY SUPERVISOR (owner 11-29: "get it all the way back to 2006 … nothing can interrupt it …
going into the future it's all in as well"). WORKER-only, started at worker boot.

What it keeps true, forever, without anyone running a command:
  • EVERY trading session from EARLIEST_YMD (2006-01-03) to two sessions behind the newest is archived.
    It runs `python -m api.services.screener.asof_backfill --since 2006-01-03 --lag-sessions 2` as a child
    process. The backfill is resumable (a session in either index is skipped), so a worker deploy, a crash or
    an OOM kill costs at most the block in flight: the supervisor relaunches it at the next boot or tick.
  • The newest sessions belong to the NIGHTLY archive (web, after the 03:00 build). A night that missed
    (a short build, a failed upload, a crash) is filled here two sessions later, rebuilt from history.
  • The indexes match what R2 holds: `asof_archive.repair_index()` each tick, while no backfill runs.
  • Memory: the child is stopped (resumable) when the pod nears its limit, and relaunched with fewer
    processes, so the history never takes the worker's own jobs down with it.
  • Falling behind is LOUD: `chart_health_alerts` warns when the newest archived session is more than
    ALERT_BEHIND sessions old.

Status: <DATA_DIR>/screener_history_supervisor.json. Log of the child: <DATA_DIR>/screener_history_backfill.log.
Kill switch: SCREENER_HISTORY_BACKFILL_ENABLED=0 on the worker (default on).
Slower, or paused for some hours, without a deploy: <DATA_DIR>/screener_history_pace.txt (`pace`).
Knobs: SCREENER_HISTORY_BACKFILL_WORKERS (`_workers`), SCREENER_HISTORY_BACKFILL_SINCE (2006-01-03),
SCREENER_HISTORY_MEM_STOP (0.88 of the pod limit), SCREENER_HISTORY_TICK_S (21600 = 6 h idle re-check).
"""
from __future__ import annotations

import calendar
import json
import logging
import os
import signal
import subprocess
import sys
import threading
import time

log = logging.getLogger(__name__)

MODULE = "api.services.screener.asof_backfill"
#: The site's RS flags (web: RS_RANK_IBD_ENABLED, RS_V2_ENABLED, RS_V3_ENABLED, RS_SCREENS_ENABLED = 1 since
#: 11-2026). The worker sets none of them for its own jobs, so the child gets these unless the worker sets one.
CHILD_FLAG_DEFAULTS = {"RS_RANK_IBD_ENABLED": "1", "RS_V2_ENABLED": "1", "RS_V3_ENABLED": "1", "RS_SCREENS_ENABLED": "1",
                       # one thread per process: each of them is one of many
                       "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1"}
LAG_SESSIONS = 2
MIN_WORKERS = 3
ALERT_BEHIND = 4
LOG_MAX_BYTES = 50 * 1024 * 1024


def enabled() -> bool:
    return os.environ.get("SCREENER_HISTORY_BACKFILL_ENABLED", "1").strip().lower() not in ("0", "false", "no", "off")


def _data_dir() -> str:
    return os.environ.get("DATA_DIR", "/data")


def _status_path() -> str:
    return os.path.join(_data_dir(), "screener_history_supervisor.json")


def _log_path() -> str:
    return os.path.join(_data_dir(), "screener_history_backfill.log")


def pace_path() -> str:
    return os.path.join(_data_dir(), "screener_history_pace.txt")


def pace(most: int, now: float | None = None) -> int:
    """How many processes may work now, at most `most`: what the file at `pace_path()` says. No file: `most`.

    A line is a number, or a UTC time and the number from then on (`2026-12-30T10:00Z 26`); the last line whose time has come
    counts. 0 is a pause: the processes end and give their memory back (`asof_backfill._Paced`), and nothing is started. The
    file outlives a deploy, so the hours another job needs for itself are written down once and hold.
    ⛔ A line that cannot be read is a pause: whoever wrote it wanted less, not everything."""
    now, out = time.time() if now is None else now, most
    try:
        with open(pace_path(), encoding="utf-8") as f:
            for *since, n in filter(None, map(str.split, f)):
                n, at = int(n), calendar.timegm(time.strptime(" ".join(since), "%Y-%m-%dT%H:%MZ")) if since else 0
                if at <= now:
                    out = max(0, min(most, n))
    except FileNotFoundError:
        return most
    except (OSError, ValueError):
        return 0
    return out


def read_status() -> dict:
    try:
        with open(_status_path(), encoding="utf-8") as f:
            s = json.load(f)
        return s if isinstance(s, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_status(**kw) -> dict:
    s = {**read_status(), **kw, "updated": time.time()}
    p = _status_path()
    tmp = f"{p}.tmp.{os.getpid()}"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(s, f, sort_keys=True, default=str)
        os.replace(tmp, p)
    except OSError:
        log.warning("[history-supervisor] status not saved", exc_info=True)
    return s


def _workers() -> int:
    """As many processes as the pod has cores to spare (26 of the worker's 32; 9 until 12-29, when a day held a third of the
    names). They run at low priority, and memory still stops them (`_mem_stop`)."""
    spare = max(9, min(26, (os.cpu_count() or 1) - 6))
    try:
        base = int(os.environ.get("SCREENER_HISTORY_BACKFILL_WORKERS", "") or spare)
    except ValueError:
        base = spare
    stepped = read_status().get("workers_after_mem_stop")
    return max(MIN_WORKERS, min(base, int(stepped))) if stepped else max(MIN_WORKERS, base)


def _since() -> str:
    from . import asof_scan
    return os.environ.get("SCREENER_HISTORY_BACKFILL_SINCE") or asof_scan.ymd_text(asof_scan.EARLIEST_YMD)


def command(workers: int) -> list:
    return [sys.executable, "-m", MODULE, "--since", _since(), "--lag-sessions", str(LAG_SESSIONS),
            "--workers", str(int(workers)), "--no-keep-local"]


def _child_preexec() -> None:
    """In the child, before exec (posix): low CPU priority, and FIRST in line for the kernel's OOM killer
    (its spawn workers inherit both), so memory pressure takes the resumable backfill, never the worker."""
    try:
        os.nice(10)
    except OSError:
        pass
    try:
        with open("/proc/self/oom_score_adj", "w") as f:
            f.write("1000")
    except OSError:
        pass


def _float_env(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, str(default)))
    except ValueError:
        return float(default)


def child_env() -> dict:
    env = dict(os.environ)
    for k, v in CHILD_FLAG_DEFAULTS.items():
        env.setdefault(k, v)
    return env


def other_backfill_running(own_pid: int | None = None) -> bool:
    """A backfill this supervisor did not start (one run by hand) is running: wait for it, never run two."""
    try:
        pids = [p for p in os.listdir("/proc") if p.isdigit()]
    except FileNotFoundError:
        return False
    me = os.getpid()
    for p in pids:
        if int(p) in (me, own_pid or -1):
            continue
        try:
            with open(f"/proc/{p}/cmdline", "rb") as f:
                argv = f.read().split(b"\0")
        except OSError:
            continue
        # the parent of a run: "-m api.services.screener.asof_backfill" (its spawn children carry other argv)
        for i, a in enumerate(argv[:-1]):
            if a == b"-m" and argv[i + 1] == MODULE.encode():
                return True
    return False


def memory_fraction() -> float | None:
    """The pod's ANONYMOUS memory (process heaps: what an OOM kill counts) over its limit, cgroup v2 then v1,
    or None when unknown. Not memory.current: that includes page cache, which on a pod reading a 20 GB bars
    store sits near the limit and is reclaimed on demand."""
    for stat, key, mx in (("/sys/fs/cgroup/memory.stat", "anon", "/sys/fs/cgroup/memory.max"),
                          ("/sys/fs/cgroup/memory/memory.stat", "total_rss", "/sys/fs/cgroup/memory/memory.limit_in_bytes")):
        try:
            used = None
            with open(stat) as f:
                for line in f:
                    k, _, v = line.partition(" ")
                    if k == key:
                        used = int(v.strip())
                        break
            with open(mx) as f:
                raw = f.read().strip()
            if used is None or raw == "max":
                continue
            m = int(raw)
            if m <= 0 or m > 1 << 50:
                continue
            return used / m
        except (OSError, ValueError):
            continue
    return None


def _mem_stop() -> float:
    return _float_env("SCREENER_HISTORY_MEM_STOP", 0.88)


#: Launch only below this share of the pod limit (the worker's own peaks pass first).
def _mem_launch() -> float:
    return _float_env("SCREENER_HISTORY_MEM_LAUNCH", 0.70)


#: A child whose log has not moved for this long is hung (an R2 stall, a pool deadlock): stopped, relaunched.
def _hang_s() -> float:
    return _float_env("SCREENER_HISTORY_HANG_S", 2 * 3600)


OOM_RCS = (-9, 137)


def _rotate_log() -> None:
    p = _log_path()
    try:
        if os.path.getsize(p) > LOG_MAX_BYTES:
            os.replace(p, p + ".1")
    except OSError:
        pass


def _last_receipt() -> dict:
    """The child's last stdout JSON line (its receipt), or {}."""
    try:
        with open(_log_path(), "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 65536))
            tail = f.read().decode("utf-8", "replace").splitlines()
    except OSError:
        return {}
    for line in reversed(tail):
        line = line.strip()
        if line.startswith("{") and '"todo"' in line:
            try:
                return json.loads(line)
            except ValueError:
                continue
    return {}


def _stop(proc: subprocess.Popen) -> None:
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except Exception:                                                  # noqa: BLE001
        proc.terminate()
    try:
        proc.wait(timeout=60)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except Exception:                                              # noqa: BLE001
            proc.kill()
        proc.wait(timeout=30)


def run_child(workers: int, *, poll_s: float = 30.0) -> dict:
    """Run one backfill child to its end (or a memory stop). {rc, mem_stopped, receipt, minutes}."""
    _rotate_log()
    t0 = time.time()
    with open(_log_path(), "ab") as out:
        out.write(f"\n=== supervisor launch {time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())} workers={workers}\n".encode())
        out.flush()
        posix = os.name == "posix"
        proc = subprocess.Popen(command(workers), stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                env=child_env(), cwd=os.getcwd(), start_new_session=posix,
                                preexec_fn=_child_preexec if posix else None)
    _save_status(state="running", pid=proc.pid, workers=workers, started=t0)
    mem_stopped = hung = False
    while proc.poll() is None:
        time.sleep(poll_s)
        frac = memory_fraction()
        if frac is not None and frac >= _mem_stop():
            log.warning("[history-supervisor] pod memory at %.0f%% of its limit: stopping the backfill (resumable)",
                        frac * 100)
            _stop(proc)
            mem_stopped = True
            break
        try:
            quiet = time.time() - os.path.getmtime(_log_path())
        except OSError:
            quiet = 0.0
        if quiet > _hang_s():
            log.warning("[history-supervisor] backfill log silent for %.0f min: stopping it as hung (resumable)",
                        quiet / 60)
            _stop(proc)
            hung = True
            break
    rc = proc.returncode
    if rc in OOM_RCS and not hung:
        mem_stopped = True                         # killed by the kernel (or us) for memory: same as a guard stop
    rec = {} if (mem_stopped or hung) else _last_receipt()
    return {"rc": rc, "mem_stopped": mem_stopped, "hung": hung, "receipt": rec,
            "minutes": round((time.time() - t0) / 60, 1)}


EARNINGS_MODULE = "api.services.screener.earnings_history"
#: the longest the earnings-dates refresh may take (a 1.6 GB download at SEC's pace, then the parse)
EARNINGS_TIMEOUT_S = 3 * 3600
#: failed refreshes, while no table exists yet, before the backfill goes ahead without earnings dates
EARNINGS_BLOCK_FAILURES = 3


def refresh_earnings() -> dict:
    """Rebuild the past earnings dates (earnings_history, SEC 8-K Item 2.02) when the table is a week old or
    missing, in a child process at the backfill's priority. {state: fresh | refreshed | failed, ...}"""
    from . import earnings_history
    if not earnings_history.stale():
        return {"state": "fresh"}
    _rotate_log()
    t0 = time.time()
    with open(_log_path(), "ab") as out:
        out.write(f"\n=== earnings history refresh {time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}\n".encode())
        out.flush()
        posix = os.name == "posix"
        try:
            rc = subprocess.run([sys.executable, "-m", EARNINGS_MODULE], stdout=out, stderr=subprocess.STDOUT,
                                stdin=subprocess.DEVNULL, env=child_env(), cwd=os.getcwd(),
                                preexec_fn=_child_preexec if posix else None, timeout=EARNINGS_TIMEOUT_S).returncode
        except subprocess.TimeoutExpired:
            rc = "timeout"
    ok = rc == 0 and not earnings_history.stale()
    return {"state": "refreshed" if ok else "failed", "rc": rc, "minutes": round((time.time() - t0) / 60, 1),
            "exists": earnings_history.built_at() is not None}


def _repair_and_coverage() -> dict:
    from api.services import bars_sqlite
    from . import asof_archive, asof_scan
    out = {}
    try:
        out["repair"] = asof_archive.repair_index()
    except Exception as e:                                             # noqa: BLE001
        out["repair_error"] = f"{type(e).__name__}: {e}"[:200]
        _alert("broken", 1, 1, f"The scanner history index could not be checked: {out['repair_error']}. "
               "New past-date history is not being written until this clears.", {})
    try:
        cal = [int(r[0]) for r in bars_sqlite._conn().execute(
            "SELECT ts FROM ohlcv WHERE ticker='SPY' AND tf='D' AND ts>=? ORDER BY ts",
            (asof_scan.EARLIEST_YMD,)).fetchall()]
        cov = asof_archive.coverage(cal)
        out["coverage"] = cov
        latest = cov.get("latest")
        behind = len([s for s in cal if latest and s > latest]) if latest else len(cal)
        out["sessions_behind"] = behind
        _alert_behind(behind, cov)
    except Exception as e:                                             # noqa: BLE001
        out["coverage_error"] = f"{type(e).__name__}: {e}"[:200]
        if "repair_error" not in out:
            _alert("broken", 1, 1, f"The scanner history coverage could not be read: {out['coverage_error']}.", {})
    return out


def _alert(kind: str, count: int, threshold: int, text: str, extra: dict) -> None:
    """THE GUARD: a chart_health_alerts warning once `count` reaches `threshold` (sessions behind, failures
    or memory stops in a row, an unreadable index); below it, nothing. One key per kind per day."""
    if count < threshold:
        return
    try:
        from api.services import chart_health_alerts
        chart_health_alerts.emit(f"screener_history_{kind}:{time.strftime('%Y-%m-%d')}", "warning", text, extra)
    except Exception:                                                  # noqa: BLE001
        log.warning("[history-supervisor] could not raise the %s alert", kind, exc_info=True)


def _alert_behind(behind: int, cov: dict) -> None:
    _alert("behind", behind, ALERT_BEHIND + 1,
           f"The scanner's past-date history is {behind} sessions behind (newest archived {cov.get('latest')}). "
           "Past-date scans on the newest days answer 'not prepared yet' until it catches up.",
           {k: cov.get(k) for k in ("sessions", "calendar", "earliest", "latest", "missing")})


def tick() -> float:
    """One supervisor step; returns the seconds to sleep before the next."""
    idle = _float_env("SCREENER_HISTORY_TICK_S", 6 * 3600)
    if other_backfill_running():
        _save_status(state="waiting: another backfill is running")
        return 300.0
    if not pace(1):
        _save_status(state=f"paused by {pace_path()}")
        return 60.0
    frac = memory_fraction()
    if frac is None and not read_status().get("mem_unknown_logged"):
        log.warning("[history-supervisor] pod memory limit unreadable: the memory guard is OFF on this pod")
        _save_status(mem_unknown_logged=True, mem_guard="off (limit unreadable)")
    if frac is not None and frac >= _mem_launch():
        _save_status(state=f"waiting: pod memory at {frac:.0%}")
        return 600.0                                   # the worker's own peak passes first
    health = _repair_and_coverage()
    _save_status(**health)
    earn = refresh_earnings()
    if earn["state"] == "failed":
        n = int(read_status().get("earnings_failures") or 0) + 1
        _save_status(earnings=earn, earnings_failures=n)
        _alert("earnings", n, 2, f"The past earnings dates could not be refreshed from SEC {n} times in a row. "
               "See /data/screener_history_backfill.log on the worker.", {})
        if not earn["exists"] and n < EARNINGS_BLOCK_FAILURES:
            return 1800.0                              # no dates at all yet: try again before building sessions
    else:
        _save_status(earnings=earn, earnings_failures=0)
    workers = _workers()
    res = run_child(workers)
    rec = res["receipt"] or {}
    st = {"last_run": res, "state": "idle"}
    if res["mem_stopped"]:
        n = int(read_status().get("mem_stops") or 0) + 1
        st.update(workers_after_mem_stop=max(MIN_WORKERS, workers - 2), mem_stops=n)
        _save_status(**st)
        _alert("memory", n, 3, f"The scanner history backfill was stopped for memory {n} times in a row "
               f"(now {st['workers_after_mem_stop']} processes).", {})
        return min(3600.0, 120.0 * (2 ** (n - 1)))     # back off: 2, 4, 8 … 60 min
    _save_status(**st)
    if res.get("hung") or res["rc"] != 0:
        n = int(read_status().get("failures") or 0) + 1
        _save_status(failures=n)
        log.warning("[history-supervisor] backfill %s (failure %d); retrying later",
                    "hung" if res.get("hung") else f"exited rc={res['rc']}", n)
        _alert("failing", n, 3, f"The scanner history backfill has failed {n} times in a row (last: "
               f"{'hung' if res.get('hung') else 'rc=' + str(res['rc'])}). See /data/screener_history_backfill.log "
               "on the worker.", {})
        return min(3600.0, 300.0 * n)
    # a clean run: the failure and memory counters reset, and the full process count comes back
    _save_status(failures=0, mem_stops=0, workers_after_mem_stop=None)
    if rec.get("todo") and (rec.get("written") or 0) > 0:
        return 30.0                                    # wrote something: look again soon (more may be due)
    return idle                                        # nothing due: the next session arrives tomorrow


def _loop(boot_delay: float) -> None:
    time.sleep(boot_delay)
    while True:
        try:
            pause = tick()
        except Exception:                                              # noqa: BLE001 - never let the thread die
            log.exception("[history-supervisor] tick failed")
            pause = 900.0
        time.sleep(pause)


def start_background() -> bool:
    """The worker's boot hook: one daemon thread. Only on the worker, and not when killed."""
    if os.environ.get("WORKER_ENABLED") != "1" or not enabled():
        log.info("[history-supervisor] not started (WORKER_ENABLED=%s, enabled=%s)",
                 os.environ.get("WORKER_ENABLED"), enabled())
        return False
    delay = float(os.environ.get("SCREENER_HISTORY_BOOT_DELAY_S", "600"))
    threading.Thread(target=_loop, args=(delay,), daemon=True, name="screener-history-supervisor").start()
    log.info("[history-supervisor] started (first tick in %.0fs)", delay)
    return True
