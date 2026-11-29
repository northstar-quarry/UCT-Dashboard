"""bench-loadgen ONLY: hold C live-chart SSE connections against bench_stream_server and measure what one event loop
carries: connections held vs refused (503 at_capacity), frames per connection, frame latency (now - the frame's
`sent_ms`, `lat=1`), the longest gap a held connection saw, and the server's CPU / RSS / threads over the run.

  python tools/capacity_replay/bench_stream_load.py --target http://bench-bars.railway.internal:8090 \
      --conns 300,650,1000 --pairs 6 --hold 60 --out /tmp/bench/stream.json

Each connection asks `pairs` SYM:TF pairs (a member's front, hidden and kept panes), drawn from the publisher's symbols
(S0001..), tf 1 or 5. Refuses outside capacity-bench (a *.railway.internal or loopback target only).
"""
import argparse
import asyncio
import json
import os
import random
import sys
import time
import urllib.request


def _guard(target):
    host = target.split("://", 1)[-1].split("/", 1)[0].rsplit(":", 1)[0]
    if os.environ.get("RAILWAY_ENVIRONMENT_NAME", "") != "capacity-bench" and not target.startswith("http://127.0.0.1:"):
        sys.exit("bench_stream_load refuses outside capacity-bench (loopback only elsewhere)")
    if not (target.startswith("http://127.0.0.1:") or host.endswith(".railway.internal")):
        sys.exit("bench_stream_load: the target must be loopback or *.railway.internal")


def proc(target):
    try:
        return json.loads(urllib.request.urlopen(target + "/bench/proc", timeout=5).read())
    except Exception as e:  # noqa: BLE001
        return {"error": type(e).__name__}


async def one(sess, target, pairs, hold, st):
    import aiohttp
    url = "%s/api/stream/bars?bars=%s&v=2&lat=1" % (target, ",".join(pairs))
    t_end = time.time() + hold
    last = None
    try:
        async with sess.get(url, timeout=aiohttp.ClientTimeout(total=hold + 30, sock_read=hold + 30)) as r:
            if r.status != 200:
                st["refused" if r.status == 503 else "other"] += 1
                return
            st["held"] += 1
            async for raw in r.content:
                now = time.time()
                line = raw.decode("utf-8", "replace")
                if line.startswith("data:"):
                    st["frames"] += 1
                    if last is not None:
                        st["max_gap_s"] = max(st["max_gap_s"], now - last)
                    last = now
                    try:
                        d = json.loads(line[5:])
                        sent = (d.get("lat") or {}).get("sent_ms") or d.get("sent_ms")
                        if sent:
                            st["lat_ms"].append(now * 1000 + OFFSET_MS[0] - float(sent))
                    except Exception:  # noqa: BLE001
                        pass
                if now >= t_end:
                    break
    except asyncio.TimeoutError:
        st["timeouts"] += 1
    except Exception as e:  # noqa: BLE001
        st["errors"][type(e).__name__] = st["errors"].get(type(e).__name__, 0) + 1


#: server clock minus this machine's (ms), estimated before every level (`clock_offset`): frame latency is
#: now + offset - sent_ms, both on the server's clock.
OFFSET_MS = [0.0]


def clock_offset(target, samples=15):
    """NTP-style: ask the server's clock N times, keep the sample with the shortest round trip, offset = server -
    midpoint. Accurate to about half that round trip (~0.5 ms over private networking)."""
    import json as _json
    import urllib.request as _u
    best = None
    for _ in range(samples):
        t0 = time.time() * 1000
        try:
            with _u.urlopen(target + "/bench/clock", timeout=5) as r:
                srv = float(_json.loads(r.read())["now_ms"])
        except Exception:  # noqa: BLE001
            continue
        t1 = time.time() * 1000
        rtt = t1 - t0
        if best is None or rtt < best[0]:
            best = (rtt, srv - (t0 + t1) / 2)
    return (best[1], best[0]) if best else (0.0, None)


async def level(target, conns, npairs, nsym, hold):
    import aiohttp
    st = {"conns": conns, "held": 0, "refused": 0, "other": 0, "timeouts": 0, "errors": {}, "frames": 0,
          "max_gap_s": 0.0, "lat_ms": []}
    rng = random.Random(conns)
    OFFSET_MS[0], rtt = clock_offset(target)
    st["clock_offset_ms"], st["clock_rtt_ms"] = round(OFFSET_MS[0], 2), (round(rtt, 2) if rtt is not None else None)
    p0 = proc(target)
    t0 = time.time()
    conn = aiohttp.TCPConnector(limit=0, limit_per_host=0)
    async with aiohttp.ClientSession(connector=conn) as sess:
        tasks = []
        for i in range(conns):
            pairs = ["S%04d:%s" % (rng.randint(1, nsym), rng.choice(("1", "5"))) for _ in range(npairs)]
            tasks.append(asyncio.create_task(one(sess, target, pairs, hold, st)))
            if i % 50 == 49:
                await asyncio.sleep(0.2)               # a ramp, not a thundering herd
        mid_at = time.time() + hold / 2
        while time.time() < mid_at:
            await asyncio.sleep(1)
        pm = proc(target)
        await asyncio.gather(*tasks)
    p1 = proc(target)
    lat = sorted(st.pop("lat_ms"))
    pct = (lambda q: round(lat[min(len(lat) - 1, int(len(lat) * q))], 1) if lat else None)
    wall = time.time() - t0
    cpu = (p1.get("cpu_s", 0) - p0.get("cpu_s", 0)) if "cpu_s" in p1 and "cpu_s" in p0 else None
    st.update({"frames_per_conn_s": round(st["frames"] / max(1, st["held"]) / max(1.0, hold), 2),
               "lat_p50_ms": pct(.5), "lat_p99_ms": pct(.99), "max_gap_s": round(st["max_gap_s"], 2),
               "server_cpu_cores": round(cpu / wall, 2) if cpu is not None else None,
               "server_mid": pm, "server_after": p1, "wall_s": round(wall, 1)})
    return st


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", required=True)
    ap.add_argument("--conns", default="300,650,1000")
    ap.add_argument("--pairs", type=int, default=6)
    ap.add_argument("--symbols", type=int, default=300)
    ap.add_argument("--hold", type=int, default=60)
    ap.add_argument("--out", default="")
    a = ap.parse_args()
    _guard(a.target)
    out = {"target_cap": proc(a.target).get("max_subscribers"), "levels": []}
    try:
        import resource
        out["ulimit_n"] = resource.getrlimit(resource.RLIMIT_NOFILE)        # S3: the effective fd limit, in the log
    except Exception:  # noqa: BLE001
        out["ulimit_n"] = None
    print("ulimit -n (soft, hard): %s" % (out["ulimit_n"],), flush=True)
    first = True
    for c in [int(x) for x in a.conns.split(",") if x]:
        r = asyncio.run(level(a.target, c, a.pairs, a.symbols, a.hold))
        out["levels"].append(r)
        print(json.dumps({k: r.get(k) for k in ("conns", "held", "refused", "timeouts", "frames_per_conn_s",
                                                "lat_p50_ms", "lat_p99_ms", "max_gap_s", "server_cpu_cores")}), flush=True)
        if not r["held"]:
            print("BENCH FAILED: no connection was held at %d" % c, flush=True)
            sys.exit(2)
        if first and (not r["frames"] or r["frames_per_conn_s"] < 1):
            print("BENCH FAILED: the lightest level delivered %s frames (%s a connection a second): no feed"
                  % (r["frames"], r["frames_per_conn_s"]), flush=True)
            sys.exit(2)
        errs = (r.get("server_after") or {}).get("push_errors")
        if errs is None or errs > 0:
            print("BENCH FAILED: the publisher's pushes failed (%s) or the server did not report them" % errs, flush=True)
            sys.exit(2)
        first = False
    if a.out:
        with open(a.out, "w") as f:
            json.dump(out, f, indent=1)
    print("RESULT " + json.dumps(out), flush=True)


if __name__ == "__main__":
    main()
