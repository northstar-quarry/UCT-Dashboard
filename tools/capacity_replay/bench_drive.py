"""bench-loadgen (the Railway `capacity-bench` environment ONLY): the 500-member load generator on its OWN machine,
driving bench-bars over Railway's private network.

  python tools/capacity_replay/bench_drive.py --idle                 # the service's start command: prepare, then wait
  python tools/capacity_replay/bench_drive.py --members 840,1200 --shards 12 --label w12 --out /tmp/bench/w12.json

Prepares once: aiohttp, the same synthetic store bench-bars builds (same seed and sizes) and universe.json from it, so
the member model draws the tickers bench-bars holds. Per case it records the replay summary (run_matrix.summarize)
plus /api/health samples from bench-bars (pid -> role, threads, rss_mb). Refuses outside capacity-bench.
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
BENCH = "/tmp/bench"
sys.path.insert(0, HERE)


def _guard():
    if os.environ.get("RAILWAY_ENVIRONMENT_NAME", "") != "capacity-bench":
        sys.exit("bench_drive refuses to run outside the capacity-bench environment")


def prepare():
    try:
        import aiohttp  # noqa: F401
    except ImportError:
        subprocess.run([sys.executable, "-m", "pip", "install", "--quiet", "aiohttp==3.13.3"], check=True)
    store = os.path.join(BENCH, "store", "bars.db")
    if not os.path.exists(store):
        subprocess.run([sys.executable, os.path.join(HERE, "synth_store.py"), os.path.dirname(store),
                        "--daily", "2200", "--intraday", "500"], check=True, cwd=REPO)
    if not os.path.exists(os.path.join(HERE, "universe.json")):
        subprocess.run([sys.executable, os.path.join(HERE, "build_universe.py"), store], check=True, cwd=HERE)


def target():
    return os.environ.get("BENCH_TARGET", "http://bench-bars.railway.internal:8081")   # bars-api's own port


def health_samples(n=60):
    seen = {}
    for _ in range(n):
        try:
            h = json.loads(urllib.request.urlopen(target() + "/api/health", timeout=3).read())
            seen[h.get("pid")] = {"role": h.get("role"), "threads": h.get("threads"), "rss_mb": h.get("rss_mb"),
                                  "workers": h.get("workers"), "swap_refused": h.get("swap_refused")}
        except Exception as e:  # noqa: BLE001
            seen.setdefault("errors", []).append(type(e).__name__)
        time.sleep(0.05)
    return seen


def run_case(members, shards, duration, ramp, mode):
    from run_matrix import summarize
    outs = [os.path.join(BENCH, "run_%d_s%d.json" % (members, s)) for s in range(shards)]
    cl = [subprocess.Popen([sys.executable, os.path.join(HERE, "replay_members.py"), "--targets", target(),
                            "--members", str(members), "--duration", str(duration), "--ramp", str(ramp),
                            "--mode", mode, "--shard", str(s), "--shards", str(shards), "--out", outs[s]], cwd=HERE)
          for s in range(shards)]
    mid = None
    t0 = time.time()
    while any(c.poll() is None for c in cl):
        time.sleep(2)
        if mid is None and time.time() - t0 > ramp + duration / 2:
            mid = health_samples(40)                   # roles / threads / rss UNDER load
    rows = []
    for o in outs:
        try:
            rows += json.load(open(o))["rows"]
        except Exception:  # noqa: BLE001
            pass
    res = summarize(rows, ramp) if rows else {}
    m = [r for r in rows if r[0] >= ramp]
    res["handed_to_leader_pct"] = round(100.0 * sum(1 for r in m if str(r[5] or "").startswith("leader:"))
                                        / max(1, len(m)), 3)
    res.update({"members": members, "mode": mode, "shards": shards, "health_under_load": mid})
    return res


# ── PLAN B: the whole sweep from this service's start command (no ssh) ────────────────────────────────────────────────
CONTROL = os.environ.get("BENCH_CONTROL", "http://bench-bars.railway.internal:8080")
LEVELS = (1, 4, 8, 12, 14)
_KEEP = ("members", "offered_rps", "ok_rps", "p50", "p95", "p99", "timeouts", "sheds_503", "errors", "n",
         "handed_to_leader_pct")


def ctl(path, timeout=10):
    import urllib.error
    try:
        return json.loads(urllib.request.urlopen(CONTROL + path, timeout=timeout).read())
    except urllib.error.HTTPError as e:
        return json.loads(e.read() or b"{}")


def emit(obj):
    """One RESULT line per measurement, compact (Railway's log lines are the transport)."""
    print("RESULT " + json.dumps(obj, separators=(",", ":")), flush=True)


def health_workers():
    import urllib.error
    try:
        body = urllib.request.urlopen(target() + "/api/health", timeout=3).read()
    except urllib.error.HTTPError as e:
        body = e.read()
    except Exception:  # noqa: BLE001
        return None
    try:
        return json.loads(body or b"{}").get("workers")
    except ValueError:
        return None


def set_workers(n):
    r = ctl("/bench/workers?n=%d" % n)
    if not r.get("ok"):
        raise RuntimeError("bench-bars refused %d workers: %s" % (n, r))
    for _ in range(120):
        if health_workers() == n:
            time.sleep(20)                              # every worker up and elected
            return
        time.sleep(5)
    raise RuntimeError("bench-bars never came up with %d workers" % n)


def lightest_ok(case):
    ok, off = case.get("ok_rps") or 0, case.get("offered_rps") or 0
    return ok > 0 and off > 0 and ok >= 0.5 * off


def smoke():
    """10 sequential requests before any load: each one's status, time, bytes and serve layer (server-timing desc).
    Fails fast, with the reason, when the tier is not serving the synthetic store from SQLite/memory in well under a
    second (run 5: 1 worker answered 1.2 of 155 req/s; nothing had checked one request first)."""
    import urllib.error
    u = json.load(open(os.path.join(HERE, "universe.json")))
    d = [s for s, _ in u["D"]]
    intra = u["intraday"].get("5") or d
    asks = [("/api/bars/%s?tf=D&bars=600" % d[0], "D top"), ("/api/bars/%s?tf=D&bars=600" % d[len(d) // 2], "D mid"),
            ("/api/bars/%s?tf=5&bars=1199" % intra[0], "5m top"), ("/api/bars/%s?tf=W&bars=600" % d[1], "W"),
            ("/api/bars/%s?tf=M&bars=200" % d[2], "M"), ("/api/bars/%s?tf=D&bars=600" % d[0], "D top again (memory)"),
            ("/api/bars/%s?tf=5&bars=1199" % intra[0], "5m top again"),
            ("/api/bars/%s?tf=15&bars=1199" % (u["intraday"].get("15") or intra)[0], "15m"),
            ("/api/bars-history/%s?tf=D&bars=5000" % d[3], "history D"), ("/api/health", "health")]
    rows, bad = [], []
    for path, label in asks:
        t = time.time()
        try:
            with urllib.request.urlopen(target() + path, timeout=15) as r:
                body, code, stv = r.read(), r.status, r.headers.get("server-timing", "")
        except urllib.error.HTTPError as e:
            body, code, stv = e.read(), e.code, e.headers.get("server-timing", "")
        except Exception as e:  # noqa: BLE001
            body, code, stv = b"", type(e).__name__, ""
        ms = round((time.time() - t) * 1000, 1)
        layer = stv.split('desc="', 1)[1].split('"', 1)[0] if 'desc="' in stv else ""
        n = None
        try:
            n = len(json.loads(body).get("bars") or [])
        except Exception:  # noqa: BLE001
            pass
        row = {"ask": label, "status": code, "ms": ms, "bytes": len(body), "bars": n, "layer": layer,
               "timing": stv[:300]}
        rows.append(row)
        print("SMOKE %s" % json.dumps(row), flush=True)
        if code != 200 or ms > 1500 or (path.startswith("/api/bars/") and not n):
            bad.append(row)
    emit({"phase": "smoke", "rows": rows})
    if bad:
        raise RuntimeError("smoke: %d of %d requests failed / slow / empty, first: %s" % (len(bad), len(rows), bad[0]))


RAMP = (1, 2, 4, 8, 16, 32)


def ramp_phase(step=20):
    """FIRST sweep step: the concurrency ramp, from here (private network) and from inside bench-bars (127.0.0.1),
    with bars-api's thread stacks sampled mid-step at 8+ concurrent. One RESULT per side; the knee is read off it."""
    import threading
    import bench_ramp
    paths = bench_ramp.asks(os.path.join(HERE, "universe.json"))
    remote = {"side": "remote", "target": target(), "dns": bench_ramp.dns_probe(target()), "levels": []}
    for c in RAMP + ("fresh8",):
        fresh = c == "fresh8"
        conc = 8 if fresh else c
        snap = {}
        if conc >= 8:
            def _snap():
                time.sleep(step / 2)
                snap["s"] = ctl("/bench/stacks", timeout=30)
            th = threading.Thread(target=_snap, daemon=True)
            th.start()
        lv = bench_ramp.level(target(), paths, conc, step, fresh=fresh)
        if conc >= 8:
            th.join(40)
            lv["stacks"] = (snap.get("s") or {}).get("stacks")
        remote["levels"].append(lv)
        print("RAMP remote %s" % json.dumps({k: v for k, v in lv.items() if k != "stacks"}, separators=(",", ":")),
              flush=True)
    emit({"phase": "ramp", **remote})
    st = ctl("/bench/local/start?levels=%s&step=%d" % (",".join(map(str, RAMP)), step), timeout=600)
    local = None
    if st.get("ok"):
        for _ in range(120):
            ls = ctl("/bench/local/status")
            if not ls.get("running"):
                local = ls.get("result") or {"error": "no result", "rc": ls.get("rc"), "tail": ls.get("tail")}
                break
            time.sleep(5)
    else:
        local = {"error": st}
    emit({"phase": "ramp", **(local or {"side": "local", "error": "timed out"})})
    # one line to read the knee from: client p50 vs the server's own serve time, per level, both sides
    def _row(lv):
        srv = lv.get("server") or {}
        return [lv.get("conc"), lv.get("fresh"), lv.get("ok_rps"), lv.get("p50"), lv.get("p99"),
                {k: v.get("p50") for k, v in srv.items()}]
    emit({"phase": "ramp_compare", "cols": ["conc", "fresh", "ok_rps", "client_p50", "client_p99", "server_p50"],
          "remote": [_row(x) for x in remote["levels"]],
          "local": [_row(x) for x in (local or {}).get("levels") or []]})


def sweep():
    for _ in range(180):                                # bench-bars builds its store first
        if (ctl("/bench/health").get("stage") or "").startswith("bars-api"):
            break
        time.sleep(10)
    for _ in range(60):                                 # bars-api itself answering
        if health_workers() is not None:
            break
        time.sleep(5)
    smoke()
    ramp_phase()
    for n in LEVELS:
        set_workers(n)
        t0 = time.time()
        cases = []
        for m in (50 * n, 80 * n, 110 * n):
            r = run_case(m, 16, 45, 15, "edge")
            hl = r.get("health_under_load") or {}
            cases.append({**{k: r.get(k) for k in _KEEP},
                          "threads": sorted(v.get("threads") or 0 for k, v in hl.items() if isinstance(v, dict)),
                          "rss_mb": sorted(v.get("rss_mb") or 0 for k, v in hl.items() if isinstance(v, dict)),
                          "roles": sorted(v.get("role") or "" for k, v in hl.items() if isinstance(v, dict))})
        emit({"phase": "level", "workers": n, "cases": cases, "container_peak": ctl("/bench/peaks?since=%d" % t0)})
        if not lightest_ok(cases[0]):
            raise RuntimeError("level %d: the lightest case is broken: %s" % (n, cases[0]))
    # the night-style job with 12 resident under load
    set_workers(12)
    t0 = time.time()
    st = ctl("/bench/night/start")
    if not st.get("ok"):
        raise RuntimeError("the night job did not start: %s" % st)
    load = run_case(960, 16, 240, 15, "edge")
    for _ in range(360):
        ns = ctl("/bench/night/status")
        if not ns.get("running"):
            break
        time.sleep(10)
    if ns.get("rc") != 0 or "[night] done" not in (ns.get("tail") or ""):
        raise RuntimeError("the night job failed: rc %s, %s" % (ns.get("rc"), (ns.get("tail") or "")[-400:]))
    emit({"phase": "night", "load": {k: load.get(k) for k in _KEEP}, "job_tail": (ns.get("tail") or "")[-600:],
          "container_peak": ctl("/bench/peaks?since=%d" % t0)})
    if not lightest_ok(load):
        raise RuntimeError("the night phase's load run is broken: %s" % {k: load.get(k) for k in _KEEP})
    # the live-chart SSE phase
    set_workers(1)
    for label, port, cap, conns in (("loop", 8090, 1200, "300,650,1000"), ("cap300", 8091, 300, "350")):
        r = ctl("/bench/stream/start?port=%d&cap=%d" % (port, cap))
        if not r.get("ok"):
            raise RuntimeError("the stream server (%s) did not start: %s" % (label, r))
        tgt = CONTROL.rsplit(":", 1)[0] + ":%d" % port
        for _ in range(30):
            try:
                urllib.request.urlopen(tgt + "/bench/proc", timeout=3).read()
                break
            except Exception:  # noqa: BLE001
                time.sleep(5)
        out = subprocess.run([sys.executable, os.path.join(HERE, "bench_stream_load.py"), "--target", tgt, "--conns",
                              conns, "--pairs", "6", "--symbols", "300", "--hold", "60"],
                             capture_output=True, text=True, timeout=1800)
        ctl("/bench/stream/stop?port=%d" % port)
        m = [ln for ln in out.stdout.splitlines() if ln.startswith("RESULT ")]
        if out.returncode != 0 or not m:
            raise RuntimeError("the SSE load (%s) failed rc %s: %s" % (label, out.returncode, out.stdout[-600:]))
        res = json.loads(m[-1][7:])
        for lv in res.get("levels", []):
            lv.pop("server_mid", None)
        emit({"phase": "stream", "label": label, "ulimit_n": res.get("ulimit_n"), "levels": res.get("levels")})
        if label == "cap300":
            lv = res["levels"][0]
            if not (lv["held"] <= 300 and lv["refused"] > 0):
                raise RuntimeError("the cap-300 case held %s and refused %s" % (lv["held"], lv["refused"]))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--idle", action="store_true")
    ap.add_argument("--sweep", action="store_true", help="PLAN B: run the whole sweep, RESULT lines, then BENCH DONE")
    ap.add_argument("--health", action="store_true", help="print bars-api's `workers` (its JSON even on a non-200)")
    ap.add_argument("--members", default="")
    ap.add_argument("--shards", type=int, default=12)
    ap.add_argument("--duration", type=int, default=45)
    ap.add_argument("--ramp", type=int, default=15)
    ap.add_argument("--mode", default="edge")
    ap.add_argument("--label", default="")
    ap.add_argument("--out", default="")
    a = ap.parse_args()
    _guard()
    if a.health:
        import urllib.error
        try:
            body = urllib.request.urlopen(target() + "/api/health", timeout=3).read()
        except urllib.error.HTTPError as e:                # a 503 still carries the JSON the wait needs
            body = e.read()
        except Exception as e:  # noqa: BLE001
            print("health unreachable: %s" % type(e).__name__)
            sys.exit(1)
        try:
            print(json.loads(body or b"{}").get("workers"))
        except ValueError:
            print("health not JSON")
            sys.exit(1)
        return
    os.makedirs(BENCH, exist_ok=True)
    prepare()
    if a.sweep:
        print("[bench-loadgen] ready (plan B: running the sweep)", flush=True)
        status = "ok"
        try:
            sweep()
        except Exception as e:  # noqa: BLE001 - fail closed, loudly, and still say DONE so the script stops waiting
            status = "failed"
            print("BENCH FAILED: %s: %s" % (type(e).__name__, e), flush=True)
        print("BENCH DONE %s" % status, flush=True)
        while True:                                     # stay up: the logs are the results' transport
            time.sleep(3600)
    if a.idle:
        print("[bench-loadgen] ready", flush=True)
        while True:
            time.sleep(3600)
    results = {"label": a.label, "health_idle": health_samples(60), "cases": []}
    for m in [int(x) for x in a.members.split(",") if x]:
        r = run_case(m, a.shards, a.duration, a.ramp, a.mode)
        results["cases"].append(r)
        if not r.get("n"):
            # ⛔ a case with no request rows is a broken run (every shard died), never a quiet success
            print("BENCH FAILED: case members=%d recorded no requests (see the shards' stderr above)" % m, flush=True)
            if a.out:
                with open(a.out, "w") as f:
                    json.dump(results, f, indent=1)
            sys.exit(2)
        print(json.dumps({k: r.get(k) for k in ("members", "offered_rps", "ok_rps", "p50", "p95", "p99", "timeouts",
                                                "sheds_503", "errors", "handed_to_leader_pct")}), flush=True)
    if a.out:
        with open(a.out, "w") as f:
            json.dump(results, f, indent=1)
    print("RESULT " + json.dumps(results), flush=True)


if __name__ == "__main__":
    main()
