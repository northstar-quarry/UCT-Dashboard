"""Closed-loop CONCURRENCY RAMP against bars-api (capacity-bench ONLY): C workers, each with ONE keep-alive connection,
send the next request the moment the last one answers, for `--step` seconds per level (default 1,2,4,8,16,32).

Per level it prints client latency (p50/p95/p99/max, ok req/s) AND the server's own view from each response's
Server-Timing header (every `name;dur=` entry: the serve layer's time, the gate's wait `bars-wait`, ...). Where the
time goes is then read off one line: server durations that stay small while client latency grows = the time is
queueing before the handler or on the network; server durations that grow = the server itself. The same tool runs
from bench-loadgen (over Railway's private network) and from inside bench-bars against 127.0.0.1 (bench_server's
/bench/local/*), so the two sides compare like for like. `--fresh` opens a new connection per request (DNS + TCP each
time) for one extra level, to price connection setup. stdlib only.

  python bench_ramp.py --target http://127.0.0.1:8081 --levels 1,2,4,8,16,32 --step 20
"""
import argparse
import http.client
import json
import os
import random
import socket
import sys
import threading
import time
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))


def _guard():
    if os.environ.get("RAILWAY_ENVIRONMENT_NAME", "") != "capacity-bench" and os.environ.get("BENCH_RAMP_LOCAL") != "1":
        sys.exit("bench_ramp refuses to run outside the capacity-bench environment")


def asks(universe_path):
    """The first-paint mix (D 600 most, then intraday 1199, W/M), over the universe's tickers, liquid names weighted."""
    u = json.load(open(universe_path))
    d = [s for s, _ in u["D"]]
    intra = u.get("intraday") or {}
    out = []
    for i, s in enumerate(d[:800]):
        w = 4 if i < 50 else 1
        out += [("/api/bars/%s?tf=D&bars=600" % s)] * w
    for tf in ("5", "15", "1", "60"):
        for s in (intra.get(tf) or [])[:300]:
            out.append("/api/bars/%s?tf=%s&bars=1199" % (s, tf))
    for tf, n in (("W", 600), ("M", 200)):
        for s in (intra.get(tf) or [])[:200]:
            out.append("/api/bars/%s?tf=%s&bars=%d" % (s, tf, n))
    return out


def parse_timing(h):
    """'bars;desc="sqlite";dur=12.3, bars-wait;dur=0.4' -> ({'bars': 12.3, 'bars-wait': 0.4}, 'sqlite')."""
    durs, desc = {}, ""
    for part in (h or "").split(","):
        bits = [b.strip() for b in part.split(";")]
        if not bits or not bits[0]:
            continue
        for b in bits[1:]:
            if b.startswith("dur="):
                try:
                    durs[bits[0]] = durs.get(bits[0], 0.0) + float(b[4:])
                except ValueError:
                    pass
            elif b.startswith("desc=") and not desc:
                desc = b[5:].strip('"')
    return durs, desc


def pct(xs, q):
    if not xs:
        return None
    xs = sorted(xs)
    return round(xs[min(len(xs) - 1, int(q * len(xs)))], 1)


def level(target, paths, conc, secs, fresh=False, timeout=10.0):
    u = urllib.parse.urlsplit(target)
    host, port = u.hostname, u.port or 80
    stop = time.time() + secs
    lock = threading.Lock()
    res = {"lat": [], "srv": {}, "layers": {}, "codes": {}, "errors": {}, "connects": 0}

    def work(seed):
        rnd = random.Random(seed)
        conn = None
        while time.time() < stop:
            p = rnd.choice(paths)
            t = time.perf_counter()
            try:
                if conn is None or fresh:
                    if conn is not None:
                        conn.close()
                    conn = http.client.HTTPConnection(host, port, timeout=timeout)
                    with lock:
                        res["connects"] += 1
                conn.request("GET", p, headers={"Accept-Encoding": "identity"})
                r = conn.getresponse()
                r.read()
                ms = (time.perf_counter() - t) * 1000
                durs, desc = parse_timing(r.getheader("server-timing", ""))
                with lock:
                    res["codes"][r.status] = res["codes"].get(r.status, 0) + 1
                    if r.status == 200:
                        res["lat"].append(ms)
                    for k, v in durs.items():
                        res["srv"].setdefault(k, []).append(v)
                    if desc:
                        res["layers"][desc] = res["layers"].get(desc, 0) + 1
                if (r.getheader("connection") or "").lower() == "close":
                    conn.close()
                    conn = None
            except Exception as e:  # noqa: BLE001
                with lock:
                    res["errors"][type(e).__name__] = res["errors"].get(type(e).__name__, 0) + 1
                try:
                    if conn is not None:
                        conn.close()
                except Exception:  # noqa: BLE001
                    pass
                conn = None
    th = [threading.Thread(target=work, args=(i,), daemon=True) for i in range(conc)]
    t0 = time.time()
    for t in th:
        t.start()
    for t in th:
        t.join(secs + timeout + 5)
    el = max(0.001, time.time() - t0)
    lat = res["lat"]
    return {"conc": conc, "fresh": fresh, "secs": round(el, 1), "ok": len(lat), "ok_rps": round(len(lat) / el, 1),
            "p50": pct(lat, .5), "p95": pct(lat, .95), "p99": pct(lat, .99), "max": pct(lat, 1.0),
            "server": {k: {"p50": pct(v, .5), "p95": pct(v, .95), "max": pct(v, 1.0), "n": len(v)}
                       for k, v in res["srv"].items()},
            "layers": res["layers"], "codes": res["codes"], "errors": res["errors"], "connects": res["connects"]}


def dns_probe(target, n=20):
    host = urllib.parse.urlsplit(target).hostname
    ms = []
    for _ in range(n):
        t = time.perf_counter()
        try:
            socket.getaddrinfo(host, None)
        except OSError:
            return {"host": host, "error": "resolve failed"}
        ms.append((time.perf_counter() - t) * 1000)
    return {"host": host, "p50": pct(ms, .5), "max": pct(ms, 1.0)}


def ramp(target, universe, levels, step, fresh_at=8, side=""):
    paths = asks(universe)
    out = {"side": side, "target": target, "dns": dns_probe(target), "levels": []}
    for c in levels:
        lv = level(target, paths, c, step)
        out["levels"].append(lv)
        print("RAMP %s %s" % (side, json.dumps(lv, separators=(",", ":"))), flush=True)
    if fresh_at:
        lv = level(target, paths, fresh_at, step, fresh=True)
        out["levels"].append(lv)
        print("RAMP %s %s" % (side, json.dumps(lv, separators=(",", ":"))), flush=True)
    return out


def main():
    _guard()
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", required=True)
    ap.add_argument("--universe", default=os.path.join(HERE, "universe.json"))
    ap.add_argument("--levels", default="1,2,4,8,16,32")
    ap.add_argument("--step", type=int, default=20)
    ap.add_argument("--fresh-at", type=int, default=8)
    ap.add_argument("--side", default="")
    ap.add_argument("--out", default="")
    a = ap.parse_args()
    res = ramp(a.target, a.universe, [int(x) for x in a.levels.split(",") if x], a.step, a.fresh_at, a.side)
    if a.out:
        with open(a.out, "w") as f:
            json.dump(res, f)
    print("RAMPDONE " + json.dumps(res, separators=(",", ":")), flush=True)


if __name__ == "__main__":
    main()
