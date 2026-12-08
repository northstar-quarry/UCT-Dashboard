"""Breadth intraday history: the runner-side launcher of `tools/breadth_exch/path_grind.py` (owner 2026-12-07).

Runs on `breadth-v2-runner` only, off unless BREADTH_PATH_GRIND=1. One daemon thread keeps ONE grind child alive
(under the exchange engine, `run_overlay.py`, nice 15) until its progress file says it finished, restarting it with
`--resume` after a crash or a deploy (the grind's checkpoints skip every completed session, its flock refuses a
second copy). It never touches the producer's tick. Status: `status()` (served at the runner's `/path-grind`).

Inputs (all on the runner's volume; the grind verifies the frozen ones by hash before a session is computed):
  BREADTH_PATH_GRIND_LEDGER      the Exchange V1 venue ledger (default: the one the exchange history was built with)
  BREADTH_PATH_GRIND_UCT_LEDGER  UCT's point-in-time lists before 2026-03-23 (default: the /data/_audit/uct_pit
                                 ledger file covering the most of them)
  BREADTH_PATH_GRIND_TAG         run tag (default v1)
Counts only, never a market value.
"""
from __future__ import annotations

import glob
import json
import os
import subprocess
import sys
import threading
import time
from typing import Optional

BASE = os.environ.get("BREADTH_PATH_BASE", "/data/_audit/path_v1")
DEFAULT_LEDGER = "/data/_audit/exch_v1/venue_ledger_72eef1c2.json"
UCT_PIT_ROOT = "/data/_audit/uct_pit"
UCT_CANONICAL_START = "2026-03-23"
NYSE_START, NASDAQ_START = "2009-06-11", "2008-01-02"
RESTART_BACKOFF_S = (60, 300, 900, 3600)

_STATE: dict = {"enabled": False, "started": None, "child_pid": None, "launches": 0, "last_exit": None,
                "uct_ledger": None, "refused": None}
_lock = threading.Lock()


def enabled() -> bool:
    return os.environ.get("BREADTH_PATH_GRIND") == "1"


def tag() -> str:
    return (os.environ.get("BREADTH_PATH_GRIND_TAG") or "v1").strip()


def progress_path() -> str:
    return os.path.join(BASE, "PROGRESS_%s.json" % tag())


def read_progress() -> Optional[dict]:
    try:
        with open(progress_path()) as fh:
            return json.load(fh)
    except Exception:                                   # noqa: BLE001 - no progress yet is an answer
        return None


def finished(p: Optional[dict]) -> bool:
    return bool(p) and str(p.get("state", "")).startswith("finished")


def _pre_canonical_sessions(path: str) -> int:
    try:
        with open(path) as fh:
            raw = json.load(fh)
    except Exception:                                   # noqa: BLE001
        return 0
    dates = raw.get("dates", raw) if isinstance(raw, dict) else {}
    return sum(1 for d in dates if isinstance(d, str) and d < UCT_CANONICAL_START)


def choose_uct_ledger() -> Optional[str]:
    """The UCT list file the grind reads before 2026-03-23: the configured one, else the uct_pit ledger file that
    covers the most pre-canonical sessions (the rebuilt 2008→ lists, not the 2026 real-list ledger)."""
    env = os.environ.get("BREADTH_PATH_GRIND_UCT_LEDGER")
    if env:
        return env if os.path.exists(env) else None
    best, best_n = None, 0
    for p in sorted(glob.glob(os.path.join(UCT_PIT_ROOT, "*ledger*.json"))):
        n = _pre_canonical_sessions(p)
        if n > best_n:
            best, best_n = p, n
    _STATE["uct_ledger_pre_canonical_sessions"] = best_n
    return best


def command(uct_ledger: str, resume: bool) -> list:
    tools = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "tools", "breadth_exch")
    tools = os.path.normpath(tools)
    cmd = [sys.executable, os.path.join(tools, "run_overlay.py"), os.path.join(tools, "path_grind.py"), tag(),
           os.environ.get("BREADTH_PATH_GRIND_LEDGER") or DEFAULT_LEDGER, NYSE_START, NASDAQ_START,
           "--uct-ledger", uct_ledger]
    if resume:
        cmd.append("--resume")
    return cmd


def _artifacts_exist() -> bool:
    return any(os.path.exists(os.path.join(BASE, f % tag()))
               for f in ("breadth_path_daily_%s.db", "breadth_paths_%s.db"))


def loop() -> None:
    fails = 0
    while True:
        if finished(read_progress()):
            _STATE["child_pid"] = None
            time.sleep(3600)
            continue
        uct = choose_uct_ledger()
        _STATE["uct_ledger"] = uct
        led = os.environ.get("BREADTH_PATH_GRIND_LEDGER") or DEFAULT_LEDGER
        if not uct or not os.path.exists(led):
            _STATE["refused"] = "missing input: %s" % ("UCT point-in-time ledger" if not uct else led)
            time.sleep(RESTART_BACKOFF_S[-1])
            continue
        _STATE["refused"] = None
        os.makedirs(BASE, exist_ok=True)
        log = open(os.path.join(BASE, "path_grind_%s.log" % tag()), "a")
        cmd = command(uct, resume=_artifacts_exist())
        log.write("\n=== launch %s %s\n" % (time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), " ".join(cmd[2:])))
        log.flush()
        proc = subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT,
                                cwd=os.path.normpath(os.path.join(os.path.dirname(cmd[1]), "..", "..")))
        _STATE["child_pid"] = proc.pid
        _STATE["launches"] += 1
        rc = proc.wait()
        log.close()
        _STATE["child_pid"] = None
        _STATE["last_exit"] = {"rc": rc, "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
        if finished(read_progress()):
            continue
        if rc == 3:                                       # another grind holds the lock: wait for it
            time.sleep(RESTART_BACKOFF_S[1])
            continue
        time.sleep(RESTART_BACKOFF_S[min(fails, len(RESTART_BACKOFF_S) - 1)])
        fails += 1


def start_thread() -> Optional[threading.Thread]:
    if not enabled():
        return None
    with _lock:
        if _STATE.get("thread"):
            return None
        _STATE["enabled"] = True
        _STATE["started"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        t = threading.Thread(target=loop, daemon=True, name="breadth-path-grind")
        _STATE["thread"] = True
        t.start()
        return t


def status() -> dict:
    return {**{k: v for k, v in _STATE.items() if k != "thread"}, "enabled": enabled(), "tag": tag(),
            "progress": read_progress()}
