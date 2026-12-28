"""The live-chart SSE route under a synthetic TRADE feed, instrumented, LOOPBACK ONLY (the GitHub capacity replay, P3 A/B).

  python tools/capacity_replay/sse_replay_server.py --port 18600 --symbols 200

* the app is stream-edge's own (`api.stream_edge_main.build_app(start_feed=False)`): the same `/api/stream/bars` route,
  admission (STREAM_MAX_SUBSCRIBERS), rows-ahead budget (`ahead=`, P3) and broadcaster; the edge-cookie check is an
  allow-all (no members) and the session gate is lifted (any day);
* the feed: per symbol, Poisson trades at a Zipf rate (S001 ~50/s ... S200 < 0.1/s) through `push_aggregate(..., "T")`,
  i.e. through the real bar aggregator (minute map, bucket derive, throttle, fan-out);
* instruments (`/bench/proc`, `/bench/reset`): event-loop wakeups (`BaseEventLoop._run_once` calls), loop lag (a 50 ms
  ticker's overshoot), CPU, RSS, derive calls by tf, `stream.ahead_stats()`, live bars streams, publisher errors.
Binds 127.0.0.1 only. No vendor: the seed fetch of a new symbol fails fast (no keys) and is not needed (no T request).
"""
import argparse
import asyncio
import os
import random
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, REPO)

C = {"wakeups": 0, "lag": [], "derive": {}, "push_errors": 0, "trades": 0}


def _instrument_loop():
    import asyncio.base_events as be
    orig = be.BaseEventLoop._run_once

    def _run_once(self):
        C["wakeups"] += 1
        return orig(self)
    be.BaseEventLoop._run_once = _run_once


def _instrument_derive():
    from api.services import bar_broadcaster as bb
    orig = bb.BarBroadcaster._derive

    def _derive(self, sym, k, start):
        tf = bb._KEY_SPEC[k][0]
        C["derive"][tf] = C["derive"].get(tf, 0) + 1
        return orig(self, sym, k, start)
    bb.BarBroadcaster._derive = _derive


def rate_of(i):
    """Trades a second for the i-th most popular symbol (0-based): 50/s at the top, < 0.1/s in the tail."""
    return 50.0 * (i + 1) ** -1.3


def publisher(symbols):
    from api.services.bar_broadcaster import get_broadcaster
    bb = get_broadcaster()
    rng = random.Random(11)
    px = {s: rng.uniform(10, 400) for s in symbols}
    rates = [rate_of(i) for i in range(len(symbols))]
    nxt = [time.time() + rng.expovariate(r) for r in rates]
    while True:
        now = time.time()
        soonest = None
        for i, s in enumerate(symbols):
            while nxt[i] <= now:
                px[s] = max(0.5, px[s] * (1 + rng.gauss(0, 0.0004)))
                try:
                    bb.push_aggregate(s, {"t": int(nxt[i] * 1000), "p": round(px[s], 2), "s": rng.choice((100, 200, 500))},
                                      "T")
                    C["trades"] += 1
                except Exception:  # noqa: BLE001
                    C["push_errors"] += 1
                nxt[i] += rng.expovariate(rates[i])
            soonest = nxt[i] if soonest is None else min(soonest, nxt[i])
        time.sleep(max(0.0, min(0.005, soonest - time.time())))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=18600)
    ap.add_argument("--symbols", type=int, default=200)
    a = ap.parse_args()
    os.environ.setdefault("STREAM_BARS_ENABLED", "1")
    _instrument_loop()
    import uvicorn
    from api import stream_edge_main
    from api.bars_auth import require_bars_access
    from api.routers import stream as sr
    from api.services import bar_broadcaster
    bar_broadcaster._session_minute_ok = lambda sym, m: True      # the bench runs any day (this process only)
    bar_broadcaster.init_broadcaster()
    _instrument_derive()
    app = stream_edge_main.build_app(start_feed=False)
    app.dependency_overrides[require_bars_access] = lambda: {"via": "replay"}
    base = {"cpu": 0.0, "wall": time.time(), "wakeups": 0}

    def _rss():
        try:
            with open("/proc/self/status") as f:
                for ln in f:
                    if ln.startswith("VmRSS:"):
                        return int(ln.split()[1]) // 1024
        except OSError:
            pass
        return None

    ticker = {"task": None}

    async def _tick():
        while True:
            t = time.perf_counter()
            await asyncio.sleep(0.05)
            C["lag"].append((time.perf_counter() - t - 0.05) * 1000.0)
            if len(C["lag"]) > 200000:
                del C["lag"][:100000]

    @app.get("/bench/reset")
    async def reset():
        # The loop-lag ticker starts here, on the serving loop (an app with a lifespan runs no startup events).
        if ticker["task"] is None:
            ticker["task"] = asyncio.get_running_loop().create_task(_tick())
        base.update(cpu=time.process_time(), wall=time.time(), wakeups=C["wakeups"])
        C["lag"].clear()
        C["derive"].clear()
        C["trades"] = 0
        return {"ok": True}

    @app.get("/bench/proc")
    def proc():
        wall = max(1e-6, time.time() - base["wall"])
        lag = sorted(C["lag"])
        pct = (lambda q: round(lag[min(len(lag) - 1, int(len(lag) * q))], 2) if lag else None)
        return {"window_s": round(wall, 1), "cpu_cores": round((time.process_time() - base["cpu"]) / wall, 3),
                "rss_mb": _rss(), "threads": threading.active_count(),
                "wakeups_per_s": round((C["wakeups"] - base["wakeups"]) / wall, 1),
                "loop_lag_p50_ms": pct(.5), "loop_lag_p99_ms": pct(.99), "loop_lag_max_ms": pct(1.0),
                "derive_per_s": {tf: round(n / wall, 1) for tf, n in sorted(C["derive"].items())},
                "trades_per_s": round(C["trades"] / wall, 1), "push_errors": C["push_errors"],
                "bars_streams": sr.subscriber_count("bars"), "max_subscribers": sr.MAX_SUBSCRIBERS,
                "ahead": sr.ahead_stats()}

    syms = ["S%03d" % (i + 1) for i in range(a.symbols)]
    threading.Thread(target=publisher, args=(syms,), daemon=True, name="replay-publisher").start()
    uvicorn.run(app, host="127.0.0.1", port=a.port, log_level="warning", access_log=False, loop="asyncio")


if __name__ == "__main__":
    main()
