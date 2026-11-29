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
                                  "workers": h.get("workers"), "swap_refused": h.get("swap_refused"),
                                  "cpu": (h.get("cpu") or {}).get("cpu"), "cpu_shared": (h.get("cpu") or {}).get("shared")}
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
    import resource
    ru0 = resource.getrusage(resource.RUSAGE_CHILDREN)
    mid, stacks = None, None
    t0 = time.time()
    d0 = _ctl_safe("/bench/diag") if ramp + duration >= 30 else {}
    l0 = _ctl_safe("/bench/logstat")
    while any(c.poll() is None for c in cl):
        time.sleep(2)
        if mid is None and time.time() - t0 > ramp + duration / 2:
            mid = health_samples(40)                   # roles / threads / rss UNDER load
            stacks = _ctl_safe("/bench/stacks", timeout=30)
    d1 = _ctl_safe("/bench/diag") if d0 else {}
    l1 = _ctl_safe("/bench/logstat")
    ru1 = resource.getrusage(resource.RUSAGE_CHILDREN)
    wall = max(1e-3, time.time() - t0)
    rows = []
    for o in outs:
        try:
            rows += json.load(open(o))["rows"]
        except Exception:  # noqa: BLE001
            pass
    res = summarize(rows, ramp) if rows else {}
    m = [r for r in rows if r[0] >= ramp]
    srv = sorted(r[6] for r in m if len(r) > 6 and r[2] == 200 and r[6] is not None)
    res["server_p50"] = round(srv[len(srv) // 2], 1) if srv else None
    res["server_p95"] = round(srv[min(len(srv) - 1, int(len(srv) * .95))], 1) if srv else None
    res["server_p99"] = round(srv[min(len(srv) - 1, int(len(srv) * .99))], 1) if srv else None
    res["tail"] = _tail(m, d0, d1, ru0, ru1, wall, stacks)
    try:
        secs = max(1e-3, (l1.get("t") or 0) - (l0.get("t") or 0))
        res["tail"]["log"] = {"lines_per_s": round((l1["lines"] - l0["lines"]) / secs),
                              "access_per_s": round((l1["access"] - l0["access"]) / secs),
                              "stdout_per_s": round((l1["stdout_lines"] - l0["stdout_lines"]) / secs),
                              "stdout_blocked_s": round(l1["stdout_s"] - l0["stdout_s"], 2),
                              "tee_stdout_all": l1.get("stdout_all")}
    except Exception:  # noqa: BLE001
        pass
    res["handed_to_leader_pct"] = round(100.0 * sum(1 for r in m if str(r[5] or "").startswith("leader:"))
                                        / max(1, len(m)), 3)
    res.update({"members": members, "mode": mode, "shards": shards, "health_under_load": mid})
    return res


def _pct(v, q):
    v = sorted(v)
    return round(v[min(len(v) - 1, int(q * len(v)))], 1) if v else None


def _tail(m, d0, d1, ru0, ru1, wall, stacks):
    """Where the client p99 goes (run 6: server p95 ~13 ms, client p99 85-250 ms): per request OUTSIDE = client -
    server (queueing before the handler, the network, the loadgen's own loop); per class client and server p99; the
    slowest 1% split by layer; bars-api's cores PER PROCESS (one saturated process queues its connections) and context
    switches; the loadgen's own CPU (its 16 shards); and the stacks' busiest frames mid-run."""
    ok = [r for r in m if r[2] == 200 and len(r) > 6 and r[6] is not None]
    out = {"outside_p50": _pct([r[3] - r[6] for r in ok], .5), "outside_p95": _pct([r[3] - r[6] for r in ok], .95),
           "outside_p99": _pct([r[3] - r[6] for r in ok], .99)}
    bins = {}
    for r in m:                                   # 10 s bins over the case: WHEN the tail happens (a night merge)
        bins.setdefault(int(r[0] // 10) * 10, []).append(r)
    out["bins"] = [[t, len(v), _pct([x[3] for x in v if x[2] == 200], .99),
                    _pct([x[3] - x[6] for x in v if x[2] == 200 and len(x) > 6 and x[6] is not None], .99),
                    sum(1 for x in v if x[2] != 200)] for t, v in sorted(bins.items())]
    by = {}
    for r in ok:
        by.setdefault(str(r[1]).replace("-tail", ""), []).append(r)
    out["classes"] = {c: {"n": len(v), "client_p99": _pct([x[3] for x in v], .99),
                          "server_p99": _pct([x[6] for x in v], .99),
                          "outside_p99": _pct([x[3] - x[6] for x in v], .99)} for c, v in sorted(by.items())}
    if ok:
        cut = _pct([r[3] for r in ok], .99)
        slow = [r for r in ok if r[3] >= cut]
        lay = {}
        for r in slow:
            k = str(r[5] or "?")
            lay[k] = lay.get(k, 0) + 1
        out["slowest_1pct"] = {"n": len(slow), "layers": lay, "server_p50": _pct([r[6] for r in slow], .5),
                               "outside_p50": _pct([r[3] - r[6] for r in slow], .5)}
    try:
        pa, pb = (d0 or {}).get("procs") or {}, (d1 or {}).get("procs") or {}
        secs = max(1e-3, (d1.get("t") or 0) - (d0.get("t") or 0))
        out["bars_cores_per_proc"] = sorted(round(((pb[k].get("cpu_s") or 0) - (pa[k].get("cpu_s") or 0)) / secs, 2)
                                            for k in pb if k in pa)
        out["ctx_invol_per_s"] = round(sum((pb[k].get("nonvoluntary_ctxt_switches") or 0)
                                           - (pa[k].get("nonvoluntary_ctxt_switches") or 0) for k in pb if k in pa)
                                       / secs)
    except Exception as e:  # noqa: BLE001
        out["diag_error"] = str(e)
    out["loadgen_cores"] = round(((ru1.ru_utime - ru0.ru_utime) + (ru1.ru_stime - ru0.ru_stime)) / wall, 2)
    out["loadgen_ncpu"] = os.cpu_count()
    try:
        out["thread_masks"] = {k: v.get("masks") for k, v in ((d1 or {}).get("procs") or {}).items()}
    except Exception:  # noqa: BLE001
        pass
    try:
        out["busiest_frames"] = {pid: (v.get("innermost") or [])[:4] for pid, v in
                                 ((stacks or {}).get("stacks") or {}).items() if (v.get("threads") or 0) > 3}
    except Exception:  # noqa: BLE001
        pass
    return out


# ── PLAN B: the whole sweep from this service's start command (no ssh) ────────────────────────────────────────────────
CONTROL = os.environ.get("BENCH_CONTROL", "http://bench-bars.railway.internal:8080")
#: Worker counts for the pinned multi-process tier (bars_cpu_pin: one CPU per process). 14 is the code's own cap
#: (bars_api_roles.MAX_WORKERS); 16 would clamp to it.
LEVELS = (1, 4, 8, 12, 14)
#: Open-loop members PER WORKER, ascending until a case fails the bar (one pinned process held ~100 req/s; a member
#: in this model offers ~3 req/s).
MEMBERS_PER_WORKER = (10, 20, 30, 40, 55, 75)
BAR_P99_MS = 100.0
BAR_SERVER_P50_MS = 20.0
_KEEP = ("members", "offered_rps", "ok_rps", "p50", "p95", "p99", "timeouts", "sheds_503", "errors", "n",
         "handed_to_leader_pct", "server_p50", "server_p95", "server_p99", "tail")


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


SMOKE_SLOW_MS = 1500
OUTSIDE_STACKS_MS = 200


def _asks():
    u = json.load(open(os.path.join(HERE, "universe.json")))
    d = [s for s, _ in u["D"]]
    intra = u["intraday"].get("5") or d
    return [("/api/bars/%s?tf=D&bars=600" % d[0], "D top", 600),
            ("/api/bars/%s?tf=D&bars=600" % d[len(d) // 2], "D mid", 600),
            ("/api/bars/%s?tf=5&bars=1199" % intra[0], "5m top", 1199), ("/api/bars/%s?tf=W&bars=600" % d[1], "W", 600),
            ("/api/bars/%s?tf=M&bars=200" % d[2], "M", 200),
            ("/api/bars/%s?tf=D&bars=600" % d[0], "D top again (memory)", 600),
            ("/api/bars/%s?tf=5&bars=1199" % intra[0], "5m top again", 1199),
            ("/api/bars/%s?tf=15&bars=1199" % (u["intraday"].get("15") or intra)[0], "15m", 1199),
            ("/api/bars-history/%s?tf=D&bars=5000" % d[3], "history D", 5000), ("/api/health", "health", 0)]


def _server_ms(stv):
    """The handler's own total (`bars;...;dur=`), or None."""
    for part in (stv or "").split(","):
        bits = [b.strip() for b in part.split(";")]
        if bits and bits[0] == "bars":
            for b in bits[1:]:
                if b.startswith("dur="):
                    try:
                        return float(b[4:])
                    except ValueError:
                        return None
    return None


def timed_ask(path, label, want, stacks_after_ms=OUTSIDE_STACKS_MS):
    """One request: status, client ms, server ms (Server-Timing `bars` dur), OUTSIDE = client - server (the time spent
    before/after the handler: accept, the event loop, a starved thread), bars count. If it is still in flight after
    `stacks_after_ms`, bars-api's thread stacks are taken WHILE it waits (run 4: 1,553 ms client for a 2.3 ms memory
    hit; a stack taken after the answer would show nothing)."""
    import threading
    import urllib.error
    done = threading.Event()
    live = {}

    def _watch():
        if not done.wait(stacks_after_ms / 1000.0):
            live["stacks"] = _ctl_safe("/bench/stacks", timeout=30)
    w = threading.Thread(target=_watch, daemon=True)
    w.start()
    t = time.time()
    try:
        with urllib.request.urlopen(target() + path, timeout=15) as r:
            body, code, stv = r.read(), r.status, r.headers.get("server-timing", "")
    except urllib.error.HTTPError as e:
        body, code, stv = e.read(), e.code, e.headers.get("server-timing", "")
    except Exception as e:  # noqa: BLE001
        body, code, stv = b"", type(e).__name__, ""
    ms = round((time.time() - t) * 1000, 1)
    done.set()
    w.join(40)
    srv = _server_ms(stv)
    layer = stv.split('desc="', 1)[1].split('"', 1)[0] if 'desc="' in stv else ""
    n = None
    try:
        n = len(json.loads(body).get("bars") or [])
    except Exception:  # noqa: BLE001
        pass
    row = {"ask": label, "status": code, "ms": ms, "server_ms": srv,
           "outside_ms": round(ms - srv, 1) if srv is not None else None, "bytes": len(body), "bars": n,
           "layer": layer, "timing": stv[:300]}
    wrong = code != 200 or (path.startswith("/api/bars") and (not n or (want and n > want)))
    return row, wrong, live.get("stacks")


def _install_state():
    h = _ctl_safe("/bench/health")
    return h.get("install") or {}, h


def preinstall_window():
    """Requests while bars-api's boot install is still running (it is in a background thread after the port binds):
    one ask per second until the install logs its end. Reported apart from the smoke (a member right after a deploy
    meets this window)."""
    asks = _asks()
    rows, t0 = [], time.time()
    while time.time() - t0 < 900:
        st, h = _install_state()
        if st.get("ended_at"):
            break
        path, label, want = asks[len(rows) % 3]
        if health_workers() is not None:
            row, wrong, stacks = timed_ask(path, label, want)
            row["t_s"] = round(time.time() - t0, 1)
            rows.append(row)
            print("PREINSTALL %s" % json.dumps(row), flush=True)
            if stacks:
                _emit_stacks("preinstall:" + label, 1, stacks)
        time.sleep(1)
    st, h = _install_state()
    emit({"phase": "preinstall", "install": st, "bars_api_started_at": h.get("bars_started_at"), "rows": rows})
    return st


def smoke():
    """10 sequential requests before any load: status, client ms, server ms, OUTSIDE-the-handler ms, bars, layer.
    Fatal ONLY on a wrong answer (non-200, empty, more bars than asked); a slow-but-correct answer is a FINDING
    (phase=smoke_finding, with the stacks taken while it waited) and the sweep goes on (run 4 aborted here on a 2.3 ms
    memory hit that took 1,553 ms at the client, and the ramp + variants never ran)."""
    rows, bad, findings = [], [], []
    for path, label, want in _asks():
        row, wrong, stacks = timed_ask(path, label, want)
        rows.append(row)
        print("SMOKE %s" % json.dumps(row), flush=True)
        if wrong:
            bad.append(row)
        elif row["ms"] > SMOKE_SLOW_MS or (row["outside_ms"] or 0) > OUTSIDE_STACKS_MS:
            findings.append(row)
            emit({"phase": "smoke_finding", "row": row})
        if stacks:
            _emit_stacks("smoke:" + label, 1, stacks)
    emit({"phase": "smoke", "rows": rows, "slow_findings": len(findings)})
    if bad:
        raise RuntimeError("smoke: %d of %d answers wrong, first: %s" % (len(bad), len(rows), bad[0]))


RAMP = (1, 2, 4, 8, 16, 32)
#: Diagnosis of run 3's collapse (throughput FALLS as concurrency rises, the sqlite read itself 5 -> 297 ms): the same
#: ramp with bars-api pinned to fewer CPUs and/or the GIL switch interval back at CPython's 5 ms. A GIL convoy spread
#: over 32 cores answers to both; a page-cache / volume problem answers to neither.
VARIANTS = (("0-1", ""), ("0", ""), ("", "5"), ("0-1", "5"))
VARIANT_LEVELS = (1, 4, 16, 32)


def _ctl_safe(path, timeout=30):
    try:
        return ctl(path, timeout=timeout)
    except Exception as e:  # noqa: BLE001 - a diagnostic never stops the sweep
        return {"error": "%s: %s" % (type(e).__name__, e)}


def _delta(a, b, secs):
    """Counters between two /bench/diag snapshots: cores used by bars-api, context switches/s, disk MB read, and the
    box's iowait / steal / busy shares."""
    out = {}
    try:
        pa, pb = a.get("procs") or {}, b.get("procs") or {}
        keys = [k for k in pb if k in pa]
        cpu = sum((pb[k].get("cpu_s") or 0) - (pa[k].get("cpu_s") or 0) for k in keys)
        vol = sum((pb[k].get("voluntary_ctxt_switches") or 0) - (pa[k].get("voluntary_ctxt_switches") or 0) for k in keys)
        inv = sum((pb[k].get("nonvoluntary_ctxt_switches") or 0) - (pa[k].get("nonvoluntary_ctxt_switches") or 0)
                  for k in keys)
        rd = sum((pb[k].get("read_bytes") or 0) - (pa[k].get("read_bytes") or 0) for k in keys)
        out.update({"bars_cores": round(cpu / secs, 2), "ctx_vol_s": round(vol / secs), "ctx_invol_s": round(inv / secs),
                    "disk_read_mb": round(rd / 1e6, 2), "threads": [pb[k].get("Threads") for k in keys]})
        ja, jb = a.get("cpu_jiffies") or {}, b.get("cpu_jiffies") or {}
        d = {k: jb.get(k, 0) - ja.get(k, 0) for k in jb}
        tot = max(1, sum(d.values()))
        out.update({"box_busy_pct": round(100.0 * (d.get("user", 0) + d.get("system", 0) + d.get("nice", 0)) / tot, 1),
                    "iowait_pct": round(100.0 * d.get("iowait", 0) / tot, 2),
                    "steal_pct": round(100.0 * d.get("steal", 0) / tot, 2)})
    except Exception as e:  # noqa: BLE001
        out["error"] = "%s: %s" % (type(e).__name__, e)
    return out


def _compact(lv):
    srv = lv.get("server") or {}
    return {"conc": lv.get("conc"), "fresh": lv.get("fresh"), "ok_rps": lv.get("ok_rps"), "p50": lv.get("p50"),
            "p99": lv.get("p99"), "server_p50": {k: v.get("p50") for k, v in srv.items()},
            "codes": lv.get("codes"), "errors": lv.get("errors"), "diag": lv.get("diag")}


def _emit_stacks(label, conc, snap):
    """Thread stacks as their OWN short RESULT lines (run 3: folded into the ramp line they never reported)."""
    st = (snap or {}).get("stacks")
    if not st:
        emit({"phase": "stacks", "label": label, "conc": conc, "error": (snap or {}).get("error") or "no stacks",
              "pids": (snap or {}).get("pids")})
        return
    for pid, v in st.items():
        emit({"phase": "stacks", "label": label, "conc": conc, "pid": pid, "threads": v.get("threads"),
              "innermost": [[f[:140], n] for f, n in (v.get("innermost") or [])[:8]],
              "in_stack": [[f[:140], n] for f, n in (v.get("in_stack") or [])[:10]]})


def _ramp_levels(paths, levels, step, label, stacks_at=(8, 16, 32), fresh8=False):
    import threading
    import bench_ramp
    rows = []
    for c in tuple(levels) + (("fresh8",) if fresh8 else ()):
        fresh = c == "fresh8"
        conc = 8 if fresh else c
        snap = {}
        th = None
        if conc in stacks_at and not fresh:
            def _snap():
                time.sleep(step / 2)
                snap["s"] = _ctl_safe("/bench/stacks", timeout=30)
            th = threading.Thread(target=_snap, daemon=True)
            th.start()
        d0 = _ctl_safe("/bench/diag")
        lv = bench_ramp.level(target(), paths, conc, step, fresh=fresh)
        d1 = _ctl_safe("/bench/diag")
        lv["diag"] = _delta(d0, d1, lv.get("secs") or step)
        if th is not None:
            th.join(40)
            _emit_stacks(label, conc, snap.get("s"))
        rows.append(lv)
        print("RAMP %s %s" % (label, json.dumps(_compact(lv), separators=(",", ":"))), flush=True)
    return rows


def _wait_restarted(n=1):
    time.sleep(5)
    for _ in range(120):
        if health_workers() == n:
            time.sleep(10)
            return True
        time.sleep(2)
    return False


def ramp_phase(step=20):
    """FIRST sweep step: the concurrency ramp from here (private network) and from inside bench-bars (loopback), per
    level the client latency, every Server-Timing entry and bars-api's own counters (cores, context switches, disk
    reads, iowait); thread stacks at 8+ concurrent; then the same ramp under the diagnosis variants."""
    import bench_ramp
    paths = bench_ramp.asks(os.path.join(HERE, "universe.json"))
    box = _ctl_safe("/bench/diag")
    emit({"phase": "box", **{k: box.get(k) for k in ("ncpu", "affinity_n", "memory.max", "memory.current", "cpu.max",
                                                      "page_cache", "store_bytes", "store_mount", "sqlite_settings")}})
    emit({"phase": "dns", **bench_ramp.dns_probe(target())})
    remote = _ramp_levels(paths, RAMP, step, "remote", fresh8=True)
    emit({"phase": "ramp_compare", "side": "remote", "rows": [_compact(x) for x in remote]})
    st = _ctl_safe("/bench/local/start?levels=%s&step=%d" % (",".join(map(str, RAMP)), step), timeout=600)
    local = None
    if st.get("ok"):
        for _ in range(120):
            ls = _ctl_safe("/bench/local/status")
            if not ls.get("running"):
                local = ls.get("result") or {"error": "no result", "rc": ls.get("rc"), "tail": (ls.get("tail") or "")[-600:]}
                local["probes"] = ls.get("probes")
                break
            time.sleep(5)
    else:
        local = {"error": st}
    emit({"phase": "ramp_compare", "side": "local", "probes": (local or {}).get("probes"),
          "error": (local or {}).get("error"), "tail": (local or {}).get("tail"),
          "rows": [_compact(x) for x in (local or {}).get("levels") or []]})
    for cpus, sw in VARIANTS:
        label = "cpus=%s,switch=%s" % (cpus or "all", sw or "0.5")
        r = _ctl_safe("/bench/variant?cpus=%s&switch=%s" % (cpus, sw))
        if not r.get("ok") or not _wait_restarted(1):
            emit({"phase": "variant", "label": label, "error": r.get("error") or "bars-api did not come back"})
            continue
        rows = _ramp_levels(paths, VARIANT_LEVELS, 15, label, stacks_at=(32,))
        emit({"phase": "variant", "label": label, "rows": [_compact(x) for x in rows]})
    _ctl_safe("/bench/variant?cpus=&switch=")
    _wait_restarted(1)


def _meets_bar(r):
    off, ok = r.get("offered_rps") or 0, r.get("ok_rps") or 0
    return (off > 0 and ok >= 0.98 * off and (r.get("p99") or 1e9) < BAR_P99_MS
            and (r.get("server_p50") if r.get("server_p50") is not None else 1e9) < BAR_SERVER_P50_MS
            and not r.get("timeouts") and not r.get("errors"))


def worker_levels():
    """Per worker count (pinned): members ascending until a case misses the bar (p99 < 100 ms, server p50 < 20 ms,
    >= 98% answered, no timeouts/errors); one RESULT per level with the max members that met it, the per-process
    pins / roles / rss under load and the container's peaks; then one summary RESULT."""
    best = {}
    for n in LEVELS:
        try:
            set_workers(n)
        except Exception as e:  # noqa: BLE001 - one level that never comes up does not cancel the others
            emit({"phase": "level", "workers": n, "error": "%s: %s" % (type(e).__name__, e)})
            continue
        t0 = time.time()
        cases, top = [], None
        for k in MEMBERS_PER_WORKER:
            m = k * n
            r = run_case(m, 16, 45, 15, "edge")
            hl = r.get("health_under_load") or {}
            procs = [v for kk, v in hl.items() if isinstance(v, dict)]
            row = {**{kk: r.get(kk) for kk in _KEEP}, "meets_bar": _meets_bar(r),
                   "threads": sorted(v.get("threads") or 0 for v in procs),
                   "rss_mb": sorted(v.get("rss_mb") or 0 for v in procs),
                   "roles": sorted(v.get("role") or "" for v in procs),
                   "cpus": sorted((v.get("cpu") if v.get("cpu") is not None else -1) for v in procs),
                   "cpu_shared": any(v.get("cpu_shared") for v in procs)}
            cases.append(row)
            print("LEVEL workers=%d members=%d %s" % (n, m, json.dumps(row, separators=(",", ":"))), flush=True)
            if not row["meets_bar"]:
                break
            top = m
        best[n] = top
        emit({"phase": "level", "workers": n, "max_members_at_bar": top, "cases": cases,
              "container_peak": _ctl_safe("/bench/peaks?since=%d" % t0)})
    emit({"phase": "levels_summary", "bar": {"p99_ms": BAR_P99_MS, "server_p50_ms": BAR_SERVER_P50_MS},
          "max_members_at_bar": best})
    return best


#: Run 7: the thread-level split was 2-6x worse than process-level with 8-14 workers. A/B the pin MODES on the same
#: cases (BARS_API_PIN_MODE): auto (followers process-level, leader thread-level), thread (every role), process (every
#: role: run 6's semantics).
PIN_MODE_CASES = ((8, 80), (14, 140), (14, 280))


def log_ab():
    """Run 7's night collapse hypothesis: every access line through the tee to Railway's rate-limited stdout. The same
    case (14 workers, 280 members, 120 s) with the tee passing everything to stdout, then file-only."""
    try:
        set_workers(14)
    except Exception as e:  # noqa: BLE001
        emit({"phase": "log_ab", "error": str(e)})
        return
    _ctl_safe("/bench/variant?cpus=&switch=&mode=&alog=1")       # run 7's access lines on (production: off)
    _wait_restarted(14)
    for allp in ("1", "0"):
        _ctl_safe("/bench/tee?stdout=%s" % allp)
        c = run_case(280, 16, 120, 15, "edge")
        emit({"phase": "log_ab", "access_log": True, "stdout_all": allp == "1", **{k: c.get(k) for k in _KEEP}})
    _ctl_safe("/bench/tee?stdout=0")
    _ctl_safe("/bench/variant?cpus=&switch=&mode=&alog=")          # production's default: access log off
    _wait_restarted(14)
    c = run_case(280, 16, 120, 15, "edge")
    emit({"phase": "log_ab", "access_log": False, "stdout_all": False, **{k: c.get(k) for k in _KEEP}})


def pin_mode_ab():
    rows = []
    for mode in ("auto", "thread", "process"):
        r = _ctl_safe("/bench/variant?cpus=&switch=&mode=%s" % mode)
        if not r.get("ok"):
            emit({"phase": "pin_mode", "mode": mode, "error": r})
            continue
        for n, m in PIN_MODE_CASES:
            try:
                set_workers(n)
                time.sleep(5)
                _wait_restarted(n)
            except Exception as e:  # noqa: BLE001
                emit({"phase": "pin_mode", "mode": mode, "workers": n, "error": str(e)})
                continue
            c = run_case(m, 16, 45, 15, "edge")
            row = {"mode": mode, "workers": n, **{k: c.get(k) for k in _KEEP}}
            rows.append(row)
            emit({"phase": "pin_mode", **row})
    _ctl_safe("/bench/variant?cpus=&switch=&mode=")
    emit({"phase": "pin_mode_summary", "cols": ["mode", "workers", "members", "p50", "p99", "server_p99"],
          "rows": [[r["mode"], r["workers"], r["members"], r.get("p50"), r.get("p99"), r.get("server_p99")]
                   for r in rows]})


def _night_wait(timeout_s=3600):
    ns = {}
    for _ in range(int(timeout_s / 10)):
        ns = _ctl_safe("/bench/night/status")
        if not ns.get("running"):
            break
        time.sleep(10)
    return ns


def night_phase(best12):
    """The nightly merge INTO the served store, as production's leader merges into the live bars.db while every
    process reads it (review of #3144: run 7 merged a copy, so it measured the job's side effects, not the member
    risk). 12 pinned workers on a NOT-immutable read-only store (readers follow the writer's WAL); prepare (a tarball
    of the store, then its newest 2 days removed) before the load; then the same members twice: without a merge
    (the baseline) and with the merge running (extract, integrity_check, merge, checkpoint)."""
    _ctl_safe("/bench/variant?cpus=&switch=&mode=&alog=&mutable=1")
    try:
        set_workers(12)
        _wait_restarted(12)
    except Exception as e:  # noqa: BLE001
        emit({"phase": "night", "error": "12 workers never came up: %s" % e})
        return
    members = int(0.8 * best12) if best12 else 300
    st = _ctl_safe("/bench/night/start?into=served&stage=prepare")
    if not st.get("ok"):
        emit({"phase": "night", "error": "prepare did not start: %s" % st})
        return
    prep = _night_wait()
    if prep.get("rc") != 0:
        emit({"phase": "night", "error": "prepare failed", "tail": (prep.get("tail") or "")[-600:]})
        return
    base = run_case(members, 16, 60, 15, "edge")
    emit({"phase": "night_baseline", "members": members, "load": {k: base.get(k) for k in _KEEP}})
    t0 = time.time()
    st = _ctl_safe("/bench/night/start?into=served&stage=merge")
    if not st.get("ok"):
        emit({"phase": "night", "error": "the merge did not start: %s" % st})
        return
    load = run_case(members, 16, 240, 15, "edge")
    ns = _night_wait()
    emit({"phase": "night", "into": "served", "members": members, "load": {k: load.get(k) for k in _KEEP},
          "job_ok": ns.get("rc") == 0 and "[night] done" in (ns.get("tail") or ""), "job_rc": ns.get("rc"),
          "job_cpus": st.get("cpus"), "job_tail": (ns.get("tail") or "")[-900:],
          "container_peak": _ctl_safe("/bench/peaks?since=%d" % t0)})
    _ctl_safe("/bench/variant?cpus=&switch=&mode=&alog=&mutable=")


def sweep():
    for _ in range(180):                                # bench-bars builds its store first
        if (ctl("/bench/health").get("stage") or "").startswith("bars-api"):
            break
        time.sleep(10)
    for _ in range(60):                                 # bars-api itself answering
        if health_workers() is not None:
            break
        time.sleep(5)
    st = preinstall_window()                            # the window before the boot install ends, apart
    print("[bench] boot install ended: %s" % json.dumps(st), flush=True)
    smoke()
    ramp_phase()
    best = worker_levels()
    log_ab()
    pin_mode_ab()
    night_phase(best.get(12))
    # the live-chart SSE phase
    set_workers(1)
    # (label, port, cap, connections, pairs per connection). STREAM_MAX_SUBSCRIBERS counts CONNECTIONS, and a tab
    # pools every (sym, tf) it holds on ONE bars connection (barsStreamManager, up to 50 pairs): kept / pre-mounted
    # boards (#3131, keptBoardLimit 1/2/4) raise the PAIRS per connection, not the connections. So the server's cost
    # is measured per pair as well: 6 (one board) and 20 / 40 (front + kept boards).
    for label, port, cap, conns, pairs in (("loop", 8090, 1200, "300,650,1000", 6), ("cap300", 8091, 300, "350", 6),
                                           ("pairs20", 8090, 1200, "100,200,300", 20),
                                           ("pairs40", 8091, 1200, "100,200,300", 40)):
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
                              conns, "--pairs", str(pairs), "--symbols", "300", "--hold", "60"],
                             capture_output=True, text=True, timeout=1800)
        ctl("/bench/stream/stop?port=%d" % port)
        m = [ln for ln in out.stdout.splitlines() if ln.startswith("RESULT ")]
        if out.returncode != 0 or not m:
            raise RuntimeError("the SSE load (%s) failed rc %s: %s" % (label, out.returncode, out.stdout[-600:]))
        res = json.loads(m[-1][7:])
        for lv in res.get("levels", []):
            lv.pop("server_mid", None)
        emit({"phase": "stream", "label": label, "pairs_per_conn": pairs, "ulimit_n": res.get("ulimit_n"),
              "levels": res.get("levels")})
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
