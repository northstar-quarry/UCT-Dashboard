"""Time a timeframe switch with a one-pane against a two-pane JavaScript indicator (plan V1, 2026-12-12).

The owner's firmest rule: a timeframe switch is never slower. This starts the app's vite dev server, opens
`multipane-switch-harness.html` in headless Chromium (the REAL StockChart, real lightweight-charts, the real script
worker, synthetic bars, no backend, nothing written) and switches D <-> W, alternating the one-pane page and the
two-pane page (ABAB...) so drift lands on both. Two numbers per switch, both from the page's own clock:

    paint   the chart's own paint record for the new timeframe (what the members' switch-speed meter reads)
    drawn   the indicator's columns for the new timeframe landed, two frames later

Usage (timing work: run it SOLO under the heavy lock):
    python C:/Users/Patrick/uct-clips/tools/heavy_lock.py --label "TIMED multi-pane switch" --solo run -- \
        python tools/multi_pane_switch_timing.py --pages 4 --switches 20
Exit 0 always when it measured; the verdict is printed (medians and p90, ms). Plain ASCII.
"""
from __future__ import annotations

import argparse
import json
import os
import socket
import statistics
import subprocess
import sys
import time
import urllib.request

from playwright.sync_api import sync_playwright

APP = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "app")


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _wait_up(url: str, seconds: float = 240) -> None:
    end = time.time() + seconds
    while time.time() < end:
        try:
            with urllib.request.urlopen(url, timeout=2):
                return
        except Exception:
            time.sleep(0.5)
    raise SystemExit(f"vite did not answer at {url}")


def _pct(vals, p):
    s = sorted(vals)
    return s[min(len(s) - 1, int(round(p * (len(s) - 1))))] if s else float("nan")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pages", type=int, default=4, help="pages per variant (alternated)")
    ap.add_argument("--switches", type=int, default=20, help="switches per page")
    ap.add_argument("--out", default="", help="write the raw numbers here as JSON")
    a = ap.parse_args()
    port = _free_port()
    vite = subprocess.Popen(["npx.cmd" if os.name == "nt" else "npx", "vite", "--config", "vite.config.multipane-timing.mjs", "--host", "127.0.0.1", "--port", str(port), "--strictPort"],
                            cwd=APP, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    raw = {1: {"paint": [], "drawn": []}, 2: {"paint": [], "drawn": []}}
    try:
        base = f"http://127.0.0.1:{port}"
        _wait_up(base + "/multipane-switch-harness.html")
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            # warm vite's transform cache so the first page measured is not the one that compiles the app
            warm = browser.new_page(viewport={"width": 1280, "height": 800})
            logs = []
            warm.on("console", lambda m: logs.append(f"{m.type}: {m.text}"[:300]))
            warm.on("pageerror", lambda e: logs.append(f"pageerror: {e}"[:600]))
            warm.goto(f"{base}/multipane-switch-harness.html?panes=1&n=2")
            try:
                warm.wait_for_function("window.__multiPaneSwitch && window.__multiPaneSwitch.done", timeout=240000)
            except Exception:
                state = warm.evaluate("JSON.stringify({r: window.__multiPaneSwitch, paints: (window.__uctPaints || []).slice(-8), "
                                      "root: (document.getElementById('root') || {}).innerText})")
                print("warm-up page did not finish:", state[:3000])
                print("\n".join(logs[-40:]))
                raise SystemExit(1)
            warm.close()
            for i in range(a.pages * 2):
                panes = 1 if i % 2 == 0 else 2
                page = browser.new_page(viewport={"width": 1280, "height": 800})
                page.goto(f"{base}/multipane-switch-harness.html?panes={panes}&n={a.switches}")
                page.wait_for_function("window.__multiPaneSwitch && window.__multiPaneSwitch.done", timeout=600000)
                r = page.evaluate("window.__multiPaneSwitch")
                page.close()
                if r.get("error"):
                    raise SystemExit(f"page {panes}-pane failed: {r['error']}")
                raw[panes]["paint"] += r["paint"]
                raw[panes]["drawn"] += r["drawn"]
                print(f"page {i + 1}: {panes}-pane  paint median {statistics.median(r['paint']):.1f} ms  "
                      f"drawn median {statistics.median(r['drawn']):.1f} ms  ({len(r['paint'])} switches)", flush=True)
            browser.close()
    finally:
        # the dev server this run started, and only it (its whole process tree: npx.cmd -> node)
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(vite.pid), "/T", "/F"], capture_output=True)
        vite.terminate()
        try:
            vite.wait(timeout=10)
        except Exception:
            vite.kill()
    print()
    print("variant   metric  n    median    p90")
    for panes in (1, 2):
        for m in ("paint", "drawn"):
            v = raw[panes][m]
            print(f"{panes}-pane    {m:6s}  {len(v):3d}  {statistics.median(v):7.1f}  {_pct(v, 0.9):7.1f}")
    for m in ("paint", "drawn"):
        d = statistics.median(raw[2][m]) - statistics.median(raw[1][m])
        print(f"2-pane minus 1-pane, {m} median: {d:+.1f} ms")
    if a.out:
        with open(a.out, "w", encoding="utf-8") as fh:
            json.dump(raw, fh)
    return 0


if __name__ == "__main__":
    sys.exit(main())
