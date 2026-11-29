"""bench-bars (the Railway `capacity-bench` environment ONLY): a synthetic store, then bars-api under the replay sandbox,
restarted with a new BARS_API_WORKERS whenever /tmp/bench/workers changes (so a sweep needs no redeploy).

The sandbox (`sandbox/sitecustomize.py`) holds here as on the dev box: the store is opened read-only + immutable, every
outbound socket that is not loopback is refused (no vendor, no R2), so nothing this service runs can reach a provider or
production. Inbound (the bench-loadgen service over Railway's private network) is untouched.

PORTS: Railway's healthcheck goes to $PORT (8080), where THIS process answers `/bench/health` at once (before the
store is even built), dual-stack; bars-api itself listens on BENCH_BARS_PORT (8081), the port bench-loadgen drives. A
health server of our own decouples "is the container up" from bars-api's boot, and a self-check thread logs, every
30 s, whether bars-api answers on loopback v4 and v6 (run 4: Railway's probe never got an answer from :8080).

Never run this in production: it refuses when RAILWAY_ENVIRONMENT_NAME is not `capacity-bench`.
"""
import json
import os
import signal
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
BENCH = "/tmp/bench"
STORE_DIR = os.path.join(BENCH, "store")
DATA = os.path.join(BENCH, "data")
CTL = os.path.join(BENCH, "workers")
VARIANT = os.path.join(BENCH, "variant")        # diagnosis only: "cpus=0-1;switch=5" (affinity, GIL switch ms)
HEALTH_PORT = int(os.environ.get("PORT", "8080") or 8080)
BARS_PORT = int(os.environ.get("BENCH_BARS_PORT", "8081") or 8081)
SELF = {"bars_v4": None, "bars_v6": None, "at": None, "stage": "starting", "install": {}, "bars_started_at": None}
#: bars-api log lines that END its boot install (api/bars_api_main._ensure_local_db_installed)
INSTALL_END = ("boot install skipped", "boot install COMPLETE", "boot install FAILED", "no R2 snapshot available",
               "post-install init_db failed")


def _health_server():
    """`/bench/health` on $PORT, dual-stack (IPv6 socket with V6ONLY off), 200 from the first second."""
    import json
    import socket
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            from urllib.parse import parse_qs, urlsplit
            u = urlsplit(self.path)
            q = {k: v[-1] for k, v in parse_qs(u.query).items()}
            try:
                code, obj = CONTROL.get(u.path, _not_found)(q)
            except Exception as e:  # noqa: BLE001
                code, obj = 500, {"error": "%s: %s" % (type(e).__name__, e)}
            body = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        do_POST = do_GET

    class S6(ThreadingHTTPServer):
        address_family = socket.AF_INET6

        def server_bind(self):
            self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
            super().server_bind()

    srv = S6(("::", HEALTH_PORT), H)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True, name="bench-health").start()
    print("[bench] health server on [::]:%d (/bench/health)" % HEALTH_PORT, flush=True)


# ── PLAN B control (no ssh): bench-loadgen drives the sweep through these, over the private network ───────────────────
# Bench-only, on the health server's port; the whole process refuses to start outside capacity-bench (main()).
_JOBS = {"night": None, "night_out": None, "streams": {}}


def _not_found(q):
    return 404, {"error": "not found"}


def _health(q):
    return 200, {"bench": "up", **SELF}


def _workers(q):
    n = int(q.get("n", "0"))
    if not 1 <= n <= 14:
        return 400, {"error": "n must be 1..14"}
    with open(CTL, "w") as f:
        f.write(str(n))
    return 200, {"ok": True, "workers": n}


def _variant(q):
    """Diagnosis (run 4): restart bars-api pinned to `cpus` (Linux affinity, every thread inherits it) and/or with
    PY_SWITCH_INTERVAL_MS=`switch`. Empty = the default (all CPUs, the code's 0.5 ms)."""
    cpus, sw, mode, alog = q.get("cpus", ""), q.get("switch", ""), q.get("mode", ""), q.get("alog", "")
    mutable = q.get("mutable", "") == "1"
    if mode not in ("", "auto", "thread", "process"):
        return 400, {"error": "mode auto|thread|process"}
    if cpus and not all(p.isdigit() for p in cpus.replace("-", ",").split(",")):
        return 400, {"error": "cpus like 0-1 or 0,2"}
    if sw and not sw.replace(".", "", 1).isdigit():
        return 400, {"error": "switch in ms"}
    with open(VARIANT, "w") as f:
        f.write("cpus=%s;switch=%s;mode=%s;alog=%s;mutable=%s" % (cpus, sw, mode, "1" if alog == "1" else "",
                                                                 "1" if mutable else ""))
    return 200, {"ok": True, "cpus": cpus, "switch": sw, "mode": mode, "alog": alog == "1", "mutable": mutable}


def _read_variant():
    try:
        kv = dict(x.split("=", 1) for x in open(VARIANT).read().strip().split(";") if "=" in x)
    except OSError:
        kv = {}
    return kv.get("cpus", ""), kv.get("switch", ""), kv.get("mode", ""), kv.get("alog", ""), kv.get("mutable", "")


def _cpuset(spec):
    out = set()
    for part in spec.split(","):
        if "-" in part:
            a, b = part.split("-", 1)
            out.update(range(int(a), int(b) + 1))
        elif part:
            out.add(int(part))
    return out


def _thread_masks(pid):
    """{cpu mask: thread count} over a process's threads (/proc/<pid>/task/*/status Cpus_allowed_list): with the pin
    armed, the serving threads' one CPU vs the background set; a whole process on one CPU shows a single mask."""
    masks = {}
    try:
        for tid in os.listdir("/proc/%d/task" % pid):
            try:
                with open("/proc/%d/task/%s/status" % (pid, tid)) as f:
                    for ln in f:
                        if ln.startswith("Cpus_allowed_list:"):
                            m = ln.split(":", 1)[1].strip()
                            masks[m] = masks.get(m, 0) + 1
                            break
            except OSError:
                pass
    except OSError:
        pass
    return masks


def _proc_stats(pid):
    """utime+stime (s), threads, voluntary/nonvoluntary context switches, read bytes of one process."""
    st = {"masks": _thread_masks(pid)}
    try:
        with open("/proc/%d/stat" % pid) as f:
            parts = f.read().rsplit(")", 1)[1].split()
        st["cpu_s"] = (int(parts[11]) + int(parts[12])) / float(os.sysconf("SC_CLK_TCK"))
        with open("/proc/%d/status" % pid) as f:
            for ln in f:
                k, _, v = ln.partition(":")
                if k in ("Threads", "voluntary_ctxt_switches", "nonvoluntary_ctxt_switches", "VmRSS"):
                    st[k] = int(v.split()[0])
        with open("/proc/%d/io" % pid) as f:
            for ln in f:
                k, _, v = ln.partition(":")
                if k in ("read_bytes", "write_bytes", "rchar", "syscr"):
                    st[k] = int(v)
    except (OSError, ValueError, IndexError) as e:
        st["error"] = "%s: %s" % (type(e).__name__, e)
    return st


def _diag(q):
    """Point-in-time counters; the drive diffs two of them around a ramp level. Per bars-api process: CPU seconds,
    context switches, disk read bytes; the box: /proc/stat cpu jiffies (user, system, idle, iowait, steal), cgroup
    memory limit and page cache; the store's size; the settings that decide a read."""
    out = {"t": time.time(), "procs": {str(p): _proc_stats(p) for p in _bars_pids()}}
    try:
        with open("/proc/stat") as f:
            cpu = f.readline().split()[1:]
        out["cpu_jiffies"] = {"user": int(cpu[0]), "nice": int(cpu[1]), "system": int(cpu[2]), "idle": int(cpu[3]),
                              "iowait": int(cpu[4]), "steal": int(cpu[7]) if len(cpu) > 7 else 0}
    except (OSError, ValueError, IndexError):
        pass
    out["ncpu"] = os.cpu_count()
    try:
        out["affinity_n"] = len(os.sched_getaffinity(_JOBS.get("bars_pid") or 0))   # the MAIN thread only: see masks
    except (OSError, AttributeError):
        pass
    for name in ("memory.max", "memory.current", "cpu.max"):
        try:
            out[name] = open("/sys/fs/cgroup/" + name).read().strip()
        except OSError:
            pass
    try:
        ms = dict(ln.split() for ln in open("/sys/fs/cgroup/memory.stat") if len(ln.split()) == 2)
        out["page_cache"] = {k: int(ms[k]) for k in ("file", "active_file", "inactive_file", "anon") if k in ms}
    except (OSError, ValueError):
        pass
    try:
        out["store_bytes"] = os.path.getsize(os.path.join(STORE_DIR, "bars.db"))
        mnt = [ln.split() for ln in open("/proc/mounts")]
        best = max((m for m in mnt if STORE_DIR.startswith(m[1].rstrip("/") + "/") or m[1] == "/"),
                   key=lambda m: len(m[1]))
        out["store_mount"] = {"mount": best[1], "fstype": best[2]}
    except (OSError, ValueError, IndexError):
        pass
    out["variant"] = dict(zip(("cpus", "switch", "mode", "alog", "mutable"), _read_variant()))
    out["sqlite_settings"] = {"connection": "one per thread (bars_sqlite._conn, threading.local)",
                              "cache_size_kib": 8192, "mmap_size": 268435456, "busy_timeout_ms": 30000,
                              "sandbox_open": "file:...?mode=ro&immutable=1"}
    return 200, out


def _peaks(q):
    """Container memory / anon / file / pids peaks from the 2 s samples, optionally since unix time `since`."""
    since = float(q.get("since", "0") or 0)
    peak = {"mem": 0, "anon": 0, "file": 0, "pids": 0, "n": 0}
    try:
        with open(os.path.join(BENCH, "samples.txt")) as f:
            for ln in f:
                parts = ln.split()
                if not parts or float(parts[0]) < since:
                    continue
                kv = dict(x.split("=", 1) for x in parts[1:] if "=" in x)
                for k in ("mem", "anon", "file", "pids"):
                    try:
                        peak[k] = max(peak[k], int(kv.get(k) or 0))
                    except ValueError:
                        pass
                peak["n"] += 1
    except OSError:
        pass
    try:
        peak["file_lines"] = sum(1 for _ in open(os.path.join(BENCH, "samples.txt")))
    except OSError:
        peak["file_lines"] = 0
    peak["now"] = int(time.time())
    return 200, peak


def _night_start(q):
    if _JOBS["night"] is not None and _JOBS["night"].poll() is None:
        return 409, {"error": "already running"}
    out = open(os.path.join(BENCH, "night.log"), "w")
    # In production the nightly merge runs in the LEADER's background threads, i.e. on the pin's background set;
    # here it is a separate process, so give it that same set (not the serving CPUs) unless ?pin=0.
    cpus = _night_cpus() if q.get("pin", "1") != "0" else None
    args = []
    if q.get("into") == "served":
        args = ["--into", "served", "--stage", q.get("stage", "all")]
    _JOBS["night"] = subprocess.Popen([sys.executable, os.path.join(HERE, "bench_night.py")] + args, cwd=REPO,
                                      stdout=out, stderr=subprocess.STDOUT,
                                      preexec_fn=(lambda: os.sched_setaffinity(0, cpus)) if cpus else None)
    _JOBS["night_out"] = out
    return 200, {"ok": True, "started": int(time.time()), "cpus": sorted(cpus) if cpus else "all"}


def _night_cpus():
    """The background set bars-api computes for the current worker count (api/services/bars_cpu_pin.background_set)."""
    try:
        sys.path.insert(0, REPO)
        os.environ["BARS_API_WORKERS"] = open(CTL).read().strip() or "1"
        from api.services import bars_cpu_pin
        return bars_cpu_pin.background_set(os.sched_getaffinity(0))
    except Exception as e:  # noqa: BLE001
        print("[bench] night cpus not computed: %s" % e, flush=True)
        return None


def _night_status(q):
    pr = _JOBS["night"]
    tail = ""
    try:
        with open(os.path.join(BENCH, "night.log")) as f:
            tail = f.read()[-2000:]
    except OSError:
        pass
    return 200, {"running": pr is not None and pr.poll() is None, "rc": None if pr is None else pr.poll(), "tail": tail}


def _stream_start(q):
    port, cap = int(q["port"]), int(q["cap"])
    if port not in (8090, 8091) or not 1 <= cap <= 5000:
        return 400, {"error": "port must be 8090/8091, cap 1..5000"}
    env = dict(os.environ, STREAM_MAX_SUBSCRIBERS=str(cap))
    try:
        import resource
        resource.setrlimit(resource.RLIMIT_NOFILE, (65535, 65535))
    except Exception:  # noqa: BLE001
        pass
    log = open(os.path.join(BENCH, "sse_%d.log" % port), "w")
    _JOBS["streams"][port] = subprocess.Popen(
        [sys.executable, os.path.join(HERE, "bench_stream_server.py"), "--port", str(port), "--symbols", "300",
         "--trades-per-s", "2"], cwd=REPO, env=env, stdout=log, stderr=subprocess.STDOUT)
    return 200, {"ok": True, "port": port, "cap": cap}


def _stream_stop(q):
    pr = _JOBS["streams"].pop(int(q.get("port", "0")), None)
    if pr is not None and pr.poll() is None:
        pr.terminate()
    return 200, {"ok": True}


def _local_start(q):
    """The same closed-loop ramp as bench-loadgen's, from INSIDE this container against 127.0.0.1 (no private network,
    no DNS): compare with the remote ramp to split network from server."""
    pr = _JOBS.get("local")
    if pr is not None and pr.poll() is None:
        return 409, {"error": "already running"}
    levels = q.get("levels", "1,2,4,8,16,32")
    step = int(q.get("step", "20"))
    if not all(x.isdigit() and 1 <= int(x) <= 64 for x in levels.split(",")) or not 5 <= step <= 60:
        return 400, {"error": "levels 1..64, step 5..60"}
    uni = os.path.join(BENCH, "universe-local.json")
    if not os.path.exists(uni):
        subprocess.run([sys.executable, os.path.join(HERE, "build_universe.py"), os.path.join(STORE_DIR, "bars.db")],
                       check=True, cwd=BENCH)
        os.replace(os.path.join(HERE, "universe.json"), uni)
    import urllib.request
    tgt, probes = None, {}
    for u in ("http://127.0.0.1:%d" % BARS_PORT, "http://[::1]:%d" % BARS_PORT):
        try:                                    # run 3: the local ramp got 0 ok at every level; take what answers
            with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(u + "/api/health", timeout=5) as r:
                probes[u] = r.status
                tgt = tgt or u
        except Exception as e:  # noqa: BLE001
            probes[u] = "%s: %s" % (type(e).__name__, e)
    if tgt is None:
        return 503, {"error": "bars-api answers on no loopback address", "probes": probes}
    _JOBS["local_probes"] = probes
    log = open(os.path.join(BENCH, "local_ramp.log"), "w")
    env = {k: v for k, v in os.environ.items() if k.lower() not in ("http_proxy", "https_proxy", "all_proxy")}
    _JOBS["local"] = subprocess.Popen(
        [sys.executable, os.path.join(HERE, "bench_ramp.py"), "--target", tgt,
         "--universe", uni, "--levels", levels, "--step", str(step), "--side", "local"],
        cwd=HERE, stdout=log, stderr=subprocess.STDOUT, env=env)
    return 200, {"ok": True, "target": tgt, "probes": probes}


def _local_status(q):
    pr = _JOBS.get("local")
    txt = ""
    try:
        with open(os.path.join(BENCH, "local_ramp.log")) as f:
            txt = f.read()
    except OSError:
        pass
    done = [ln[9:] for ln in txt.splitlines() if ln.startswith("RAMPDONE ")]
    return 200, {"running": pr is not None and pr.poll() is None, "rc": None if pr is None else pr.poll(),
                 "result": json.loads(done[-1]) if done else None, "tail": txt[-1500:],
                 "probes": _JOBS.get("local_probes")}


def _bars_pids():
    """bars-api's own pid and every descendant (the leader/follower processes), from /proc."""
    root = _JOBS.get("bars_pid")
    if not root:
        return []
    kids = {}
    for d in os.listdir("/proc"):
        if d.isdigit():
            try:
                with open("/proc/%s/stat" % d) as f:
                    ppid = int(f.read().rsplit(")", 1)[1].split()[1])
                kids.setdefault(ppid, []).append(int(d))
            except (OSError, ValueError, IndexError):
                pass
    out, todo = [], [root]
    while todo:
        p = todo.pop()
        out.append(p)
        todo += kids.get(p, [])
    return out


def _stacks(q):
    """SIGUSR1 to every bars-api process (sandbox faulthandler), then per process: how many threads sit in which
    innermost frame. Many threads in one frame = the place requests wait."""
    from collections import Counter
    sd = os.path.join(BENCH, "stacks")
    pids = _bars_pids()
    sizes = {}
    for p in pids:
        f = os.path.join(sd, "stacks.%d" % p)
        sizes[p] = os.path.getsize(f) if os.path.exists(f) else 0
        try:
            os.kill(p, signal.SIGUSR1)
        except OSError:
            pass
    time.sleep(1.5)
    out = {}
    for p in pids:
        f = os.path.join(sd, "stacks.%d" % p)
        try:
            with open(f) as fh:
                fh.seek(sizes.get(p, 0))
                txt = fh.read()
        except OSError:
            continue
        tops, frames, cur = Counter(), Counter(), []
        for ln in txt.splitlines() + ["Thread end"]:
            s = ln.strip()
            if s.startswith(("Thread ", "Current thread ")):
                if cur:
                    tops[cur[0]] += 1
                    for fr in cur[:6]:
                        frames[fr] += 1
                cur = []
            elif s.startswith("File "):
                cur.append(s.replace(REPO + "/", "").replace("File ", "", 1))
        if tops:
            out[str(p)] = {"threads": sum(tops.values()), "innermost": tops.most_common(12),
                           "in_stack": frames.most_common(15)}
    return 200, {"pids": pids, "stacks": out}


TEE = {"stdout_all": False}
TEE_STDOUT_MAX_PER_S = 50
LOGSTAT = {"lines": 0, "access": 0, "stdout_lines": 0, "stdout_s": 0.0}
_budget = {"t": 0.0, "n": 0}


def _stdout_budget(now) -> bool:
    if int(now) != int(_budget["t"]):
        _budget["t"], _budget["n"] = now, 0
    _budget["n"] += 1
    return _budget["n"] <= TEE_STDOUT_MAX_PER_S


def _tee_ctl(q):
    TEE["stdout_all"] = q.get("stdout", "0") == "1"
    return 200, {"ok": True, **TEE}


def _logstat(q):
    return 200, {**LOGSTAT, **TEE, "t": time.time()}


CONTROL = {"/bench/health": _health, "/bench/local/start": _local_start, "/bench/local/status": _local_status,
           "/bench/stacks": _stacks, "/bench/diag": _diag, "/bench/variant": _variant,
           "/bench/tee": _tee_ctl, "/bench/logstat": _logstat, "/bench/workers": _workers, "/bench/peaks": _peaks,
           "/bench/night/start": _night_start, "/bench/night/status": _night_status,
           "/bench/stream/start": _stream_start, "/bench/stream/stop": _stream_stop}


def _write_hotset():
    """The boot warm-up reads DATA_DIR/.bars-hotset.json (the leader persists it in production every 5 min); the bench's
    store holds synthetic tickers, so the default list (SPY, QQQ, ...) warms nothing here (run 7's smoke: first D top
    250 ms). Write the store's own top tickers, ranked like the member model ranks them (universe D order)."""
    import json as _json
    uni = os.path.join(BENCH, "universe-local.json")
    try:
        if not os.path.exists(uni):
            subprocess.run([sys.executable, os.path.join(HERE, "build_universe.py"), os.path.join(STORE_DIR, "bars.db")],
                           check=True, cwd=BENCH, timeout=900)
            os.replace(os.path.join(HERE, "universe.json"), uni)
        tickers = [s for s, _ in _json.load(open(uni))["D"]][:300]
        tmp = os.path.join(DATA, ".bars-hotset.json.tmp")
        with open(tmp, "w") as f:
            _json.dump({"saved_at": int(time.time()), "tickers": tickers}, f)
        os.replace(tmp, os.path.join(DATA, ".bars-hotset.json"))
        print("[bench] hot set written: %d tickers (top %s)" % (len(tickers), tickers[:3]), flush=True)
    except Exception as e:  # noqa: BLE001
        print("[bench] hot set not written: %s" % e, flush=True)


def _tee(proc):
    """Pass bars-api's output through to this service's log, and stamp when its boot install ends (the drive's smoke
    starts after it; the window before it is measured apart)."""
    import threading

    def _loop():
        t0 = SELF["bars_started_at"]
        logf = open(os.path.join(BENCH, "bars-api.log"), "a", buffering=1)
        for ln in proc.stdout:
            # ⭐ run 7's night collapse (seconds OUTSIDE the handler in every process, none of them busy): every
            # uvicorn access line went through this thread to the service's stdout, which Railway rate-limits; a stdout
            # that blocks fills the shared pipe, and every worker then blocks in its event loop writing a log line. So
            # the lines go to a FILE; stdout gets only the non-access lines, at most TEE_STDOUT_MAX_PER_S a second,
            # unless /bench/tee?stdout=1 (the A/B) passes everything as before.
            logf.write(ln)
            LOGSTAT["lines"] += 1
            access = 'HTTP/1.1"' in ln or "HTTP/1.0\"" in ln
            if access:
                LOGSTAT["access"] += 1
            now = time.time()
            if TEE["stdout_all"] or (not access and _stdout_budget(now)):
                t1 = time.perf_counter()
                sys.stdout.write(ln)
                LOGSTAT["stdout_lines"] += 1
                LOGSTAT["stdout_s"] += time.perf_counter() - t1
            if "STEP install" in ln and "started_at" not in SELF["install"]:
                SELF["install"]["started_at"] = time.time()
            if "ended_at" not in SELF["install"] and any(m in ln for m in INSTALL_END):
                SELF["install"].update({"ended_at": time.time(), "after_s": round(time.time() - t0, 2),
                                        "line": ln.strip()[-200:]})
                print("[bench] bars-api boot install ended %.2f s after start" % (time.time() - t0), flush=True)
        sys.stdout.flush()
    threading.Thread(target=_loop, daemon=True, name="bench-bars-tee").start()


def _self_check():
    import threading
    import urllib.request

    def _probe(url):
        try:
            with urllib.request.urlopen(url, timeout=3) as r:
                return r.status
        except urllib.error.HTTPError as e:
            return e.code
        except Exception as e:  # noqa: BLE001
            return type(e).__name__

    def _loop():
        while True:
            SELF["bars_v4"] = _probe("http://127.0.0.1:%d/api/health" % BARS_PORT)
            SELF["bars_v6"] = _probe("http://[::1]:%d/api/health" % BARS_PORT)
            SELF["at"] = int(time.time())
            print("[bench] self-check bars-api :%d v4=%s v6=%s" % (BARS_PORT, SELF["bars_v4"], SELF["bars_v6"]),
                  flush=True)
            time.sleep(30)
    threading.Thread(target=_loop, daemon=True, name="bench-self-check").start()


def _sampler():
    """Every 2 s: container memory (cgroup v2 memory.current, anon / file split) and tasks (pids.current, the limit
    Railway enforces) to /tmp/bench/samples.txt, for the per-level and night-job peaks."""
    import threading

    def _read(p):
        try:
            with open(p) as f:
                return f.read().strip()
        except OSError:
            return ""

    def _proc_mem():
        """Used memory from /proc/meminfo (MemTotal - MemAvailable), bytes: for a VM without cgroup files."""
        kv = {}
        for ln in _read("/proc/meminfo").splitlines():
            parts = ln.split()
            if len(parts) >= 2:
                kv[parts[0].rstrip(":")] = int(parts[1]) * 1024
        return kv.get("MemTotal", 0) - kv.get("MemAvailable", 0), kv.get("Cached", 0)

    def _proc_tasks():
        n = 0
        for d in os.listdir("/proc"):
            if d.isdigit():
                try:
                    n += len(os.listdir("/proc/%s/task" % d))
                except OSError:
                    pass
        return n

    def _loop():
        warned = False
        while True:
            try:
                st = {}
                for ln in _read("/sys/fs/cgroup/memory.stat").splitlines():
                    parts = ln.split()
                    if len(parts) == 2:
                        st[parts[0]] = parts[1]
                mem = _read("/sys/fs/cgroup/memory.current")
                pids = _read("/sys/fs/cgroup/pids.current")
                src = "cgroup"
                if not mem:
                    used, cached = _proc_mem()
                    mem, st["file"], src = str(used), str(cached), "proc"
                if not pids:
                    pids = str(_proc_tasks())
                line = "%d mem=%s anon=%s file=%s pids=%s workers=%s src=%s" % (
                    time.time(), mem, st.get("anon", ""), st.get("file", ""), pids, _read(CTL), src)
                with open(os.path.join(BENCH, "samples.txt"), "a") as f:
                    f.write(line + chr(10))
            except Exception as e:  # noqa: BLE001
                if not warned:
                    print("[bench] sampler error (keeps trying): %s: %s" % (type(e).__name__, e), flush=True)
                    warned = True
            time.sleep(2)
    threading.Thread(target=_loop, daemon=True, name="bench-sampler").start()


def main():
    env_name = os.environ.get("RAILWAY_ENVIRONMENT_NAME", "")
    if env_name != "capacity-bench":
        sys.exit("bench_server refuses to run outside the capacity-bench environment (got %r)" % env_name)
    os.makedirs(DATA, exist_ok=True)
    _health_server()
    _sampler()
    if not os.path.exists(os.path.join(STORE_DIR, "bars.db")):
        # >= 2,000 tickers: bars_api_main's boot treats a store with fewer as "sparse" and removes it
        subprocess.run([sys.executable, os.path.join(HERE, "synth_store.py"), STORE_DIR, "--daily", "2200",
                        "--intraday", "500"], check=True, cwd=REPO)
    SELF["stage"] = "store built"
    open(os.path.join(DATA, "bars.db"), "ab").close()           # the placeholder the sandbox maps to the store
    _self_check()
    if not os.path.exists(CTL):
        with open(CTL, "w") as f:
            f.write("1")
    strip = ("MASSIVE", "POLYGON", "R2_", "AWS_", "S3_", "FMP", "FINNHUB", "OPENAI", "ANTHROPIC", "PUSH_SECRET",
             "DATABASE_URL", "DATA_SYNC", "DISCORD", "STRIPE", "SUPABASE", "JWT", "SESSION", "SCHWAB", "SECRET",
             "TOKEN", "API_KEY", "PASSWORD", "RESEND", "TWITTER", "PERPLEXITY", "LOGODEV", "CLOUDFLARE")
    proc, cur = None, None
    while True:
        workers = (open(CTL).read().strip() or "1")
        vcpus, vswitch, vmode, valog, vmut = _read_variant()
        want = "%s|%s|%s|%s|%s|%s" % (workers, vcpus, vswitch, vmode, valog, vmut)
        if want != cur or proc is None or proc.poll() is not None:
            if proc is not None and proc.poll() is None:
                proc.send_signal(signal.SIGTERM)
                try:
                    proc.wait(15)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
            for f in os.listdir(DATA):                         # a fresh DATA_DIR per level (locks, views, tokens)
                if f != "bars.db":
                    p = os.path.join(DATA, f)
                    if os.path.isfile(p):
                        os.remove(p)
            env = {k: v for k, v in os.environ.items() if not any(t in k.upper() for t in strip)}
            env.update({"REPLAY_SANDBOX": "1", "REPLAY_STORE": os.path.join(STORE_DIR, "bars.db"),
                        "PYTHONPATH": os.path.join(HERE, "sandbox") + os.pathsep + REPO, "DATA_DIR": DATA,
                        "BARS_API_ENABLED": "1", "BARS_API_WORKERS": workers, "BARS_OFFGRID_SWEEP": "0",
                        "BARS_API_LISTEN_HOST": os.environ.get("BARS_API_LISTEN_HOST", "::"),
                        "PORT": str(BARS_PORT),                  # bars-api on its own port; $PORT is the health server's
                        "TMPDIR": os.path.join(BENCH, "tmp"),
                        "BENCH_STACKS_DIR": os.path.join(BENCH, "stacks"),
                        # the thread-level pin (#3120 + #3126): serving threads on one CPU each, background on the rest
                        "BARS_API_PIN_CPUS_ENABLED": os.environ.get("BARS_API_PIN_CPUS_ENABLED", "1"),
                        # run_topology's dead proxies, here too: a client the socket guard cannot see (yfinance's
                        # curl_cffi) must fail at once, never reach the internet (Railway has egress; the GitHub
                        # runs had these and were clean)
                        "HTTP_PROXY": "http://127.0.0.1:9", "HTTPS_PROXY": "http://127.0.0.1:9",
                        "http_proxy": "http://127.0.0.1:9", "https_proxy": "http://127.0.0.1:9",
                        "ALL_PROXY": "http://127.0.0.1:9", "NO_PROXY": "127.0.0.1,localhost,::1",
                        "no_proxy": "127.0.0.1,localhost,::1"})
            os.makedirs(env["TMPDIR"], exist_ok=True)
            os.makedirs(env["BENCH_STACKS_DIR"], exist_ok=True)
            _write_hotset()
            if vswitch:
                env["PY_SWITCH_INTERVAL_MS"] = vswitch
            if vmode:
                env["BARS_API_PIN_MODE"] = vmode
            if valog:
                env["BARS_API_ACCESS_LOG_ENABLED"] = "1"     # the log A/B: run 7's access lines back on
            if vmut:
                env["REPLAY_STORE_MUTABLE"] = "1"             # the night: readers follow a writer's WAL
            pin = _cpuset(vcpus) if vcpus else None
            SELF["stage"] = "bars-api workers=%s" % workers
            print("[bench] starting bars-api with BARS_API_WORKERS=%s on :%d (cpus=%s switch=%s)"
                  % (workers, BARS_PORT, vcpus or "all", vswitch or "default"), flush=True)
            proc = subprocess.Popen([sys.executable, "-m", "api.bars_api_main"], cwd=REPO, env=env,
                                    preexec_fn=(lambda: os.sched_setaffinity(0, pin)) if pin else None,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, bufsize=1, text=True)
            SELF["install"] = {}
            SELF["bars_started_at"] = time.time()
            _tee(proc)
            _JOBS["bars_pid"] = proc.pid
            cur = want
        time.sleep(1)


if __name__ == "__main__":
    main()
