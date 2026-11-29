"""Tunnel-hop bench server (zero-network item 3, 2026-11-29). BENCH ONLY: runs in a throwaway Railway project.

GET /ok                 ~1 KB of JSON, answered in about a millisecond (Server-Timing: app;dur=...)
GET /bench/health       200
GET /bench/stats        this process and cloudflared's CPU seconds and RSS (from /proc), and the tunnel URL
POST /bench/kill-tunnel kills cloudflared (run.sh restarts it): the failure test

No secret, no store, no network calls. Stdlib only.
"""
from __future__ import annotations

import json
import os
import signal
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
BODY = json.dumps({"ticker": "BENCH", "tf": "D",
                   "bars": [{"t": 1795000000 + i * 86400, "o": 100.0 + i, "h": 101.0 + i, "l": 99.0 + i,
                             "c": 100.5 + i, "v": 1000 + i} for i in range(12)]}).encode()


def _proc(pid: int) -> dict:
    try:
        with open(f"/proc/{pid}/stat") as f:
            parts = f.read().split()
        tck = os.sysconf("SC_CLK_TCK")
        cpu = (int(parts[13]) + int(parts[14])) / tck
        with open(f"/proc/{pid}/status") as f:
            rss = next((int(line.split()[1]) for line in f if line.startswith("VmRSS:")), 0)
        return {"cpu_s": round(cpu, 2), "rss_kb": rss}
    except Exception:  # noqa: BLE001
        return {}


def _cloudflared_pid():
    for d in os.listdir("/proc"):
        if d.isdigit():
            try:
                with open(f"/proc/{d}/cmdline", "rb") as f:
                    if b"cloudflared" in f.read().split(b"\0")[0]:
                        return int(d)
            except Exception:  # noqa: BLE001
                continue
    return None


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json", extra=None):
        self.send_response(code)
        self.send_header("content-type", ctype)
        self.send_header("content-length", str(len(body)))
        self.send_header("cache-control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        t0 = time.perf_counter()
        if self.path.startswith("/ok"):
            self._send(200, BODY, extra={"server-timing": "app;dur=%.2f" % ((time.perf_counter() - t0) * 1000)})
        elif self.path.startswith("/bench/probe?"):
            # the REMOTE-REGION vantage (bench only): probe a URL from inside this container, return the summary
            from urllib.parse import parse_qs, urlparse
            q = parse_qs(urlparse(self.path).query)
            url, n, fresh = q["url"][0], min(int(q.get("n", ["100"])[0]), 300), q.get("mode", ["reused"])[0] == "fresh"
            import probe as _p
            self._send(200, json.dumps(_p.summarize(_p.probe(url, n, fresh=fresh))).encode())
        elif self.path == "/bench/health":
            self._send(200, b'{"ok":true}')
        elif self.path == "/bench/stats":
            pid = _cloudflared_pid()
            url = ""
            try:
                url = open("/tmp/tunnel_url").read().strip()
            except Exception:  # noqa: BLE001
                pass
            self._send(200, json.dumps({"server": _proc(os.getpid()), "cloudflared": _proc(pid) if pid else None,
                                        "cloudflared_pid": pid, "tunnel_url": url, "now": time.time()}).encode())
        else:
            self._send(404, b'{"error":"not_found"}')

    def do_POST(self):
        if self.path == "/bench/kill-tunnel":
            pid = _cloudflared_pid()
            if pid:
                os.kill(pid, signal.SIGKILL)
            self._send(200, json.dumps({"killed": pid, "at": time.time()}).encode())
        else:
            self._send(404, b'{"error":"not_found"}')


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("PORT", "8080"))), H).serve_forever()
