"""Compare the series-start rule's answer across ONE service's processes, from inside its pod (review of #6020, R2).

Run it in each of bars-api, worker and web (docs/runbooks/series-start-arming.md), from Git Bash:

    MSYS_NO_PATHCONV=1 railway ssh --service bars-api -- sh -c 'cd /app; timeout 120 /opt/venv/bin/python tools/series_start_health.py'

It asks the pod's own `/api/health` (http://127.0.0.1:$PORT, a new connection each time, so the processes sharing the
socket answer in turn) until every expected process has answered or the tries run out, and prints one line per
process. The expected count comes from the pod's own environment: bars-api BARS_API_WORKERS, web WEB_WORKERS, worker 1.
Exit 0: every expected process answered and all agree. 1: they disagree (a SPLIT). 2: not every process answered, or
an answer carried no `series_start`.

⛔ It never imports the app: reading the switch in a pod shell writes that service's high-water for good (the module
doc of api/services/bars_series_start.py). Only urllib against the running server. No secret is read or printed.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request

FIELDS = ("mode", "term", "high_water", "hw_file", "hw_state", "version", "floor", "hw_on_volume")


def _count(v) -> int:
    try:
        return max(1, int(v or 1))
    except ValueError:
        return 1


def expected_processes(env) -> tuple:
    """(service, how many processes answer its health) from the pod's environment (the railway.json dispatcher)."""
    if env.get("BARS_API_ENABLED") == "1":
        return "bars-api", _count(env.get("BARS_API_WORKERS"))
    if env.get("WORKER_ENABLED") == "1":
        return "worker", 1
    return "web", _count(env.get("WEB_WORKERS"))


def summarize(answers, expected: int):
    """(exit code, lines) for the health answers seen: one line per process (by `series_start.pid`), then a verdict."""
    by_pid, bad = {}, 0
    for a in answers:
        ss = a.get("series_start") if isinstance(a, dict) else None
        if not isinstance(ss, dict) or "pid" not in ss:
            bad += 1
            continue
        by_pid[ss["pid"]] = tuple(ss.get(f) for f in FIELDS)
    lines = [f"pid {pid}: " + " ".join(f"{k}={v}" for k, v in zip(FIELDS, view)) for pid, view in sorted(by_pid.items())]
    if len(set(by_pid.values())) > 1:
        return 1, lines + [f"SPLIT: {len(by_pid)} processes disagree: set 0 on all three services, redeploy, stop"]
    if bad or len(by_pid) < expected:
        return 2, lines + [f"INCOMPLETE: {len(by_pid)} of {expected} processes answered, {bad} answer(s) without "
                           "series_start: run it again; a process that never answers is itself a finding"]
    return 0, lines + [f"AGREE: {len(by_pid)} of {expected} processes"]


def _fetch(port: int):
    req = urllib.request.Request(f"http://127.0.0.1:{port}/api/health", headers={"Connection": "close"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read().decode("utf-8"))
    except (OSError, ValueError) as e:
        return {"error": type(e).__name__}


def main(argv=None, env=None, fetch=_fetch) -> int:
    env = os.environ if env is None else env
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--tries", type=int, default=0, help="health calls at most (default: 25 per expected process)")
    ap.add_argument("--port", type=int, default=_count(env.get("PORT") or 8080))
    args = ap.parse_args(argv)
    service, expected = expected_processes(env)
    answers, pids = [], set()
    for _ in range(args.tries or 25 * expected):
        a = fetch(args.port)
        answers.append(a)
        ss = a.get("series_start") if isinstance(a, dict) else None
        if isinstance(ss, dict) and "pid" in ss:
            pids.add(ss["pid"])
        if len(pids) >= expected:
            break
    code, lines = summarize(answers, expected)
    print(f"{service}: {len(answers)} health call(s), {expected} process(es) expected")
    print("\n".join(lines))
    return code


if __name__ == "__main__":
    sys.exit(main())
