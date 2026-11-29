"""BENCH ONLY (bench/tunnel-hop branch, never merged): the GitHub-runner vantage of the tunnel-hop bench.

Run with tools/remote_tests.py --pytest tests/test_zz_tunnel_hop_probe.py --download out. It probes the bench
project's Railway public domain (A) and its Cloudflare quick tunnel (B), N spaced GETs each, reused and fresh
connections, and writes remote-out/tunnel-probe.json. The URLs are a throwaway bench project's (deleted after).
"""
import http.client
import json
import pathlib
import socket
import ssl
import statistics
import time
import urllib.request

URLS = json.loads((pathlib.Path(__file__).resolve().parent / "tunnel_hop_urls.json").read_text())
N = 100


def _probe(url, n, fresh):
    host = url.split("://", 1)[1].split("/", 1)[0]
    ctx = ssl.create_default_context()
    conn, out = None, []
    for i in range(n):
        try:
            if fresh or conn is None:
                if conn is not None:
                    conn.close()
                conn = http.client.HTTPSConnection(host, 443, timeout=10, context=ctx)
                conn.connect()
            t0 = time.perf_counter()
            conn.request("GET", "/ok?r=%d" % i, headers={"Host": host, "User-Agent": "Mozilla/5.0 tunnel-bench"})
            r = conn.getresponse()
            t1 = time.perf_counter()
            r.read()
            out.append({"s": r.status, "ms": (t1 - t0) * 1000.0, "ray": r.getheader("cf-ray") or ""})
        except Exception as e:  # noqa: BLE001
            out.append({"s": 0, "e": type(e).__name__})
            conn = None
        time.sleep(0.25)
    ok = sorted(x["ms"] for x in out if x.get("s") == 200)

    def p(q):
        return round(ok[min(len(ok) - 1, int(round(q / 100 * (len(ok) - 1))))], 1) if ok else None
    colos = {}
    for x in out:
        c = x.get("ray", "").rsplit("-", 1)[-1] or "-"
        colos[c] = colos.get(c, 0) + 1
    return {"n": n, "ok": len(ok), "p50": p(50), "p90": p(90), "p99": p(99), "p100": p(100),
            "mean": round(statistics.mean(ok), 1) if ok else None, "colos": colos}


def test_tunnel_hop_from_a_github_runner():
    res = {"runner_ip_region_hint": socket.gethostname()}
    try:
        with urllib.request.urlopen("https://www.cloudflare.com/cdn-cgi/trace", timeout=10) as r:
            res["trace"] = dict(line.split("=", 1) for line in r.read().decode().splitlines() if "=" in line)
            res["trace"] = {k: res["trace"].get(k) for k in ("colo", "loc", "http")}
    except Exception as e:  # noqa: BLE001
        res["trace"] = str(e)
    for name, url in (("A_railway", URLS["public"]), ("B_tunnel", URLS["tunnel"])):
        for mode in ("reused", "fresh"):
            res[f"{name}_{mode}"] = _probe(url, N, mode == "fresh")
    out = pathlib.Path(__file__).resolve().parents[1] / "remote-out"
    out.mkdir(exist_ok=True)
    (out / "tunnel-probe.json").write_text(json.dumps(res, indent=1))
    print(json.dumps(res))
    assert False, json.dumps({k: (v if not isinstance(v, dict) else {kk: v.get(kk) for kk in ("ok", "p50", "p90", "p100", "colos")}) for k, v in res.items()})
