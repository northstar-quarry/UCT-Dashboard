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
HEALTH_PORT = int(os.environ.get("PORT", "8080") or 8080)
BARS_PORT = int(os.environ.get("BENCH_BARS_PORT", "8081") or 8081)
SELF = {"bars_v4": None, "bars_v6": None, "at": None, "stage": "starting"}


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
    _JOBS["night"] = subprocess.Popen([sys.executable, os.path.join(HERE, "bench_night.py")], cwd=REPO,
                                      stdout=out, stderr=subprocess.STDOUT)
    _JOBS["night_out"] = out
    return 200, {"ok": True, "started": int(time.time())}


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


CONTROL = {"/bench/health": _health, "/bench/workers": _workers, "/bench/peaks": _peaks,
           "/bench/night/start": _night_start, "/bench/night/status": _night_status,
           "/bench/stream/start": _stream_start, "/bench/stream/stop": _stream_stop}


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
        want = (open(CTL).read().strip() or "1")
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
                        "BARS_API_ENABLED": "1", "BARS_API_WORKERS": want, "BARS_OFFGRID_SWEEP": "0",
                        "BARS_API_LISTEN_HOST": os.environ.get("BARS_API_LISTEN_HOST", "::"),
                        "PORT": str(BARS_PORT),                  # bars-api on its own port; $PORT is the health server's
                        "TMPDIR": os.path.join(BENCH, "tmp"),
                        # run_topology's dead proxies, here too: a client the socket guard cannot see (yfinance's
                        # curl_cffi) must fail at once, never reach the internet (Railway has egress; the GitHub
                        # runs had these and were clean)
                        "HTTP_PROXY": "http://127.0.0.1:9", "HTTPS_PROXY": "http://127.0.0.1:9",
                        "http_proxy": "http://127.0.0.1:9", "https_proxy": "http://127.0.0.1:9",
                        "ALL_PROXY": "http://127.0.0.1:9", "NO_PROXY": "127.0.0.1,localhost,::1",
                        "no_proxy": "127.0.0.1,localhost,::1"})
            os.makedirs(env["TMPDIR"], exist_ok=True)
            SELF["stage"] = "bars-api workers=%s" % want
            print("[bench] starting bars-api with BARS_API_WORKERS=%s on :%d" % (want, BARS_PORT), flush=True)
            proc = subprocess.Popen([sys.executable, "-m", "api.bars_api_main"], cwd=REPO, env=env)
            cur = want
        time.sleep(1)


if __name__ == "__main__":
    main()
