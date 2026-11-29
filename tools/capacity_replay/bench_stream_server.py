"""bench-bars ONLY (the isolated capacity-bench project): the REAL live-chart SSE route (`api.routers.stream.stream_bars`,
served by stream-edge's own app) fed by a SYNTHETIC trade publisher instead of stream-ingest, to measure how many SSE
subscribers one event loop carries (connections held, fan-out CPU, memory) at production's frame rate.

  python tools/capacity_replay/bench_stream_server.py --port 8090 --symbols 300 --trades-per-s 10

* the app is `api.stream_edge_main.build_app(start_feed=False)`: the same route, the same admission
  (STREAM_MAX_SUBSCRIBERS, read from the environment), the same broadcaster; only the edge-cookie check is replaced by an
  allow-all (there are no members here) and the feed is a thread calling `bar_broadcaster.push_aggregate(sym, T)`;
* `/bench/proc` answers this process's CPU seconds, RSS and thread count, for the load generator to sample.
Refuses outside capacity-bench. No vendor, no secret: the seed fetch of a new symbol fails fast (no network keys).
"""
import argparse
import os
import random
try:
    import resource
except ImportError:          # Windows (a local smoke only)
    resource = None
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, REPO)


#: push_aggregate failures (a bench whose feed fails measures nothing: the load generator fails on any)
PUSH_ERRORS = [0]


def publisher(symbols, rate):
    from api.services.bar_broadcaster import get_broadcaster
    bb = get_broadcaster()
    # The developing minute of every symbol, re-sent as an authoritative minute bar (AM) `rate` times a second: each
    # push moves the bar and fans out to every subscriber of the symbol, the frame rate a busy name gets in production.
    bar = {}
    step = 1.0 / max(1.0, rate)
    while True:
        t0 = time.time()
        minute = int(t0 // 60 * 60 * 1000)
        for s in symbols:
            b = bar.get(s)
            if b is None or b["t"] != minute:
                c = b["c"] if b else random.uniform(10, 400)
                b = bar[s] = {"t": minute, "o": c, "h": c, "l": c, "c": c, "v": 0}
            c = max(0.5, b["c"] * (1 + random.gauss(0, 0.0005)))
            b.update(c=round(c, 2), h=round(max(b["h"], c), 2), l=round(min(b["l"], c), 2), v=b["v"] + 100)
            try:
                bb.push_aggregate(s, dict(b), "AM")
            except Exception:  # noqa: BLE001
                PUSH_ERRORS[0] += 1
        time.sleep(max(0.0, step - (time.time() - t0)))


def main():
    if os.environ.get("RAILWAY_ENVIRONMENT_NAME", "") != "capacity-bench":
        sys.exit("bench_stream_server refuses to run outside the capacity-bench environment")
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8090)
    ap.add_argument("--symbols", type=int, default=300)
    ap.add_argument("--trades-per-s", type=float, default=2.0, help="bar updates a second, per symbol")
    a = ap.parse_args()
    os.environ.setdefault("STREAM_BARS_ENABLED", "1")
    import uvicorn
    from fastapi import FastAPI
    from api import stream_edge_main
    from api.services import bar_broadcaster
    from api.services.bar_broadcaster import init_broadcaster
    # The bench runs on any day: the session gate (a weekend / overnight minute is not a bar) is lifted HERE ONLY, so
    # the synthetic minutes reach the fan-out exactly as an open's would.
    bar_broadcaster._session_minute_ok = lambda sym, m: True
    init_broadcaster()
    app = stream_edge_main.build_app(start_feed=False)
    from api.bars_auth import require_bars_access
    app.dependency_overrides[require_bars_access] = lambda: {"via": "bench"}   # no members here: allow all
    t0c = time.process_time()

    @app.get("/bench/clock")
    def clock():
        """This machine's wall clock (ms), for the load generator's clock-offset estimate (run 8: the loadgen and this
        server are different machines, so `now - sent_ms` read NEGATIVE latencies at low load)."""
        return {"now_ms": time.time() * 1000.0}

    @app.get("/bench/proc")
    def proc():
        ru = resource.getrusage(resource.RUSAGE_SELF) if resource else None
        rss = 0
        try:
            with open("/proc/self/status") as f:
                for ln in f:
                    if ln.startswith("VmRSS:"):
                        rss = int(ln.split()[1]) // 1024
        except OSError:
            pass
        from api.routers import stream as sr
        cpu = (ru.ru_utime + ru.ru_stime) if ru else time.process_time()
        return {"cpu_s": round(cpu, 3), "rss_mb": rss, "threads": threading.active_count(),
                "bars_streams": sr.subscriber_count("bars"), "max_subscribers": sr.MAX_SUBSCRIBERS,
                "since_cpu_s": round(time.process_time() - t0c, 3), "push_errors": PUSH_ERRORS[0]}
    syms = ["S%04d" % (i + 1) for i in range(a.symbols)]
    threading.Thread(target=publisher, args=(syms, a.trades_per_s), daemon=True, name="bench-publisher").start()
    uvicorn.run(app, host=os.environ.get("BARS_API_LISTEN_HOST", "::"), port=a.port, log_level="warning",
                access_log=False)


if __name__ == "__main__":
    main()
