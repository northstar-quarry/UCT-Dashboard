"""The P3 A/B on the live-chart SSE route (GitHub capacity replay): one subscriber level, CONTROL (no `ahead=` pairs) vs
P3 (2 same-symbol ahead pairs a connection), each a fresh server, a ramp, a warm-up, then a steady window measured.

  python tools/capacity_replay/sse_replay.py --members 500 --steady 600 --out remote-out/capacity/sse_500.json

The server (`sse_replay_server.py`) and the members (`sse_replay_client.py`, several processes) are pinned to separate
halves of the runner's CPUs (Linux), so the server never loses a core to its load. STREAM_MAX_SUBSCRIBERS defaults to
700 here (the production default, 300, would refuse most of 500 members; ahead pairs need the registry under 80% of it).

PASS (lane C, at 500): loop-lag p99 within +5 ms of control, CPU within +10%, the ordinary frames' delay after the trade
p50 < 250 ms and not worse than control, and ahead pairs admitted > 0.
"""
import argparse
import json
import os
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
LINUX = os.name != "nt"


def _pin(cpus):
    if not (LINUX and cpus):
        return None
    return lambda: os.sched_setaffinity(0, cpus)


def get(url, timeout=5):
    return json.loads(urllib.request.urlopen(url, timeout=timeout).read())


def pct(v, q):
    v = sorted(v)
    return round(v[min(len(v) - 1, int(len(v) * q))], 1) if v else None


def run_arm(arm, members, steady, cap, port, shards, server_cpus, client_cpus, tmp):
    env = dict(os.environ, STREAM_MAX_SUBSCRIBERS=str(cap), STREAM_BARS_ENABLED="1", PYTHONDONTWRITEBYTECODE="1")
    for k in list(env):
        if any(t in k.upper() for t in ("MASSIVE", "POLYGON", "FMP", "FINNHUB", "R2_", "AWS_", "PUSH_SECRET")):
            env.pop(k)
    log = open(os.path.join(tmp, "srv_%s_%d.log" % (arm, members)), "w")
    srv = subprocess.Popen([sys.executable, os.path.join(HERE, "sse_replay_server.py"), "--port", str(port)], cwd=REPO,
                           env=env, stdout=log, stderr=subprocess.STDOUT, preexec_fn=_pin(server_cpus))
    base = "http://127.0.0.1:%d" % port
    try:
        for _ in range(120):
            try:
                get(base + "/bench/proc")
                break
            except Exception:  # noqa: BLE001
                if srv.poll() is not None:
                    raise RuntimeError("server exited")
                time.sleep(0.5)
        ramp, warm = 30, 60
        dur = ramp + warm + steady + 5
        per = [members // shards + (1 if i < members % shards else 0) for i in range(shards)]
        outs = [os.path.join(tmp, "cl_%s_%d_%d.json" % (arm, members, i)) for i in range(shards)]
        cl = [subprocess.Popen([sys.executable, os.path.join(HERE, "sse_replay_client.py"), "--target", base, "--members",
                                str(n), "--arm", arm, "--duration", str(dur), "--ramp", str(ramp), "--shard", str(i),
                                "--out", outs[i]], cwd=HERE, preexec_fn=_pin(client_cpus))
              for i, n in enumerate(per) if n]
        time.sleep(ramp + warm)
        get(base + "/bench/reset")
        mid = None
        t_end = time.time() + steady
        while time.time() < t_end:
            time.sleep(min(30, max(0.0, t_end - time.time())))
            if mid is None:
                mid = get(base + "/bench/proc")
        server = get(base + "/bench/proc")
        for c in cl:
            c.wait(timeout=dur + 120)
        agg = {"presses": 0, "opened": 0, "refused": 0, "failed": 0, "ordinary_frames": 0, "ordinary_bytes": 0,
               "ahead_frames": 0, "ahead_bytes": 0}
        delays = []
        for o in outs:
            try:
                d = json.load(open(o))
            except Exception:  # noqa: BLE001
                continue
            for k in agg:
                agg[k] += d.get(k, 0)
            delays += d.get("delay_sample", [])
        span = dur - ramp
        streams = max(1, server.get("bars_streams") or 1)
        res = {"arm": arm, "members": members, "cap": cap, "steady_s": steady, "server": server,
               "server_mid": mid,
               "wakeups_per_s": server.get("wakeups_per_s"),
               "wakeups_per_s_per_conn": round((server.get("wakeups_per_s") or 0) / streams, 2),
               "derive_ahead_per_s": round(sum(v for k, v in (server.get("derive_per_s") or {}).items()
                                               if k in ("15", "60")), 1),
               "derive_ordinary_per_s": round(sum(v for k, v in (server.get("derive_per_s") or {}).items()
                                                  if k in ("1", "5")), 1),
               "ahead_frames_per_s": round(agg["ahead_frames"] / span, 1),
               "ahead_bytes_per_s": round(agg["ahead_bytes"] / span),
               "ordinary_frames_per_s": round(agg["ordinary_frames"] / span, 1),
               "ordinary_bytes_per_s": round(agg["ordinary_bytes"] / span),
               "loop_lag_p50_ms": server.get("loop_lag_p50_ms"), "loop_lag_p99_ms": server.get("loop_lag_p99_ms"),
               "cpu_cores": server.get("cpu_cores"), "rss_mb": server.get("rss_mb"),
               "ordinary_delay_p50_ms": pct(delays, .5), "ordinary_delay_p99_ms": pct(delays, .99),
               "ahead": server.get("ahead"), "reconnects_per_press": round(agg["opened"] / max(1, agg["presses"]), 3),
               "refused": agg["refused"], "failed": agg["failed"], "presses": agg["presses"],
               "push_errors": server.get("push_errors"), "trades_per_s": server.get("trades_per_s")}
        return res
    finally:
        srv.kill()
        log.close()
        time.sleep(2)


def verdict(control, p3):
    """Lane C's PASS for one level (meant for 500)."""
    out = {}
    lc, lp = control.get("loop_lag_p99_ms"), p3.get("loop_lag_p99_ms")
    out["loop_lag_p99_within_5ms"] = (lc is not None and lp is not None and lp <= lc + 5.0)
    cc, cp = control.get("cpu_cores") or 0, p3.get("cpu_cores") or 0
    out["cpu_within_10pct"] = bool(cc) and cp <= cc * 1.10
    dc, dp = control.get("ordinary_delay_p50_ms"), p3.get("ordinary_delay_p50_ms")
    out["ordinary_delay_p50_under_250ms"] = dp is not None and dp < 250
    out["ordinary_delay_no_regression"] = dp is not None and dc is not None and dp <= max(dc * 1.10, dc + 10)
    out["ahead_admitted"] = ((p3.get("ahead") or {}).get("admitted") or 0) > 0
    out["PASS"] = all(out.values())
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--members", type=int, required=True)
    ap.add_argument("--steady", type=int, default=600)
    ap.add_argument("--cap", type=int, default=int(os.environ.get("SSE_REPLAY_CAP", "700")))
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    cpus = os.cpu_count() or 2
    half = max(1, cpus // 2)
    server_cpus, client_cpus = set(range(half)), set(range(half, cpus)) or None
    tmp = os.path.join(os.path.dirname(os.path.abspath(a.out)), "sse_tmp")
    os.makedirs(tmp, exist_ok=True)
    shards = max(2, cpus - half)
    res = {"runner_cpus": cpus, "members": a.members, "cap": a.cap}
    res["control"] = run_arm("control", a.members, a.steady, a.cap, 18600, shards, server_cpus, client_cpus, tmp)
    res["p3"] = run_arm("p3", a.members, a.steady, a.cap, 18601, shards, server_cpus, client_cpus, tmp)
    res["verdict"] = verdict(res["control"], res["p3"])
    json.dump(res, open(a.out, "w"), indent=1)
    for arm in ("control", "p3"):
        r = res[arm]
        print("%-7s %d members: wakeups/s %s (%s/conn) lag p50/p99 %s/%s ms cpu %s delay p50/p99 %s/%s ms "
              "ahead frames/s %s derive ahead/s %s admitted %s refused %s reconnect/press %s 503 %s"
              % (arm, a.members, r["wakeups_per_s"], r["wakeups_per_s_per_conn"], r["loop_lag_p50_ms"],
                 r["loop_lag_p99_ms"], r["cpu_cores"], r["ordinary_delay_p50_ms"], r["ordinary_delay_p99_ms"],
                 r["ahead_frames_per_s"], r["derive_ahead_per_s"], (r["ahead"] or {}).get("admitted"),
                 (r["ahead"] or {}).get("refused"), r["reconnects_per_press"], r["refused"]), flush=True)
    print("verdict", res["verdict"], flush=True)
    return res


if __name__ == "__main__":
    main()
