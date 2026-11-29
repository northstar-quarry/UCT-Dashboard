"""The tunnel-hop bench's probe (bench.py on this machine, and server.py's /bench/probe in a remote-region container)."""
import http.client
import ssl
import statistics
import time


def _get(conn, host, path):
    t0 = time.perf_counter()
    conn.request("GET", path, headers={"Host": host, "User-Agent": "Mozilla/5.0 tunnel-bench", "Accept": "application/json"})
    r = conn.getresponse()
    t1 = time.perf_counter()
    body = r.read()
    return {"status": r.status, "ttfb_ms": (t1 - t0) * 1000.0, "bytes": len(body),
            "ray": r.getheader("cf-ray") or "", "st": r.getheader("server-timing") or ""}


def probe(url, n, gap_s=0.25, fresh=False):
    host = url.split("://", 1)[1].split("/", 1)[0]
    ctx = ssl.create_default_context()
    out = []
    conn = None
    for i in range(n):
        try:
            if fresh or conn is None:
                if conn is not None:
                    conn.close()
                t0 = time.perf_counter()
                conn = http.client.HTTPSConnection(host, 443, timeout=10, context=ctx)
                conn.connect()
                connect_ms = (time.perf_counter() - t0) * 1000.0
            else:
                connect_ms = 0.0
            r = _get(conn, host, "/ok?i=%d" % i)
            r["connect_ms"] = connect_ms
            out.append(r)
        except Exception as e:  # noqa: BLE001
            out.append({"status": 0, "error": type(e).__name__})
            conn = None
        time.sleep(gap_s)
    if conn is not None:
        conn.close()
    return out


def summarize(rows):
    ok = [r["ttfb_ms"] for r in rows if r.get("status") == 200]
    ok.sort()

    def pct(p):
        return round(ok[min(len(ok) - 1, int(round(p / 100 * (len(ok) - 1))))], 1) if ok else None
    colos = {}
    for r in rows:
        c = r.get("ray", "").rsplit("-", 1)[-1] if r.get("ray") else "-"
        colos[c] = colos.get(c, 0) + 1
    return {"n": len(rows), "ok": len(ok), "errors": len(rows) - len(ok), "p50": pct(50), "p90": pct(90),
            "p99": pct(99), "p100": pct(100), "mean": round(statistics.mean(ok), 1) if ok else None, "colos": colos}


