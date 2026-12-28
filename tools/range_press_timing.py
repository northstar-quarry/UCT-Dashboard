"""Time a chart RANGE press (3M ... 5Y, Origin) from the input to the chart's draw, on a PRODUCTION build (2026-12-26).

Serves `app/dist-rangepress` (build it first: `cd app && npx vite build --config vite.config.rangepress.mjs`), opens
`rangepress-harness.html` in headless Chromium (the REAL StockChart and lightweight-charts on synthetic RTH bars, no
backend, nothing written), slows the CPU through CDP, and presses the range buttons with a real mouse: onto the button,
a rest (the chart's preparation), down, up. Per press, from the page's own clock (the click event's `timeStamp`):

    paint   ms to the end of the first animation frame in which the chart drew (its canvas fillRect calls)
    frame   which frame after the press that was (1 = the first animation frame after the click)
    later   frames after that one that drew again within 1.5 s (a staged paint draws more than once)
    handler ms the click's handler ran, React's render of it included (`handlerMs`)
    rig     the speed rig's reading of the same press (switch-rig/page-probe.js): the first frame whose early callback reads
            the chart's visible range moved, its clock + 16.7 ms (one refresh, as the rig adds)

Usage (timing work: run it SOLO under the heavy lock):
    python C:/Users/pgosz/uct-clips/tools/heavy_lock.py --label "TIMED range press" --solo run -- \
        .venv/Scripts/python tools/range_press_timing.py --tf 5 --cpu 3 --rounds 6
Exit 0 when it measured. Plain ASCII.
"""
from __future__ import annotations

import argparse
import functools
import http.server
import json
import os
import statistics
import threading

from playwright.sync_api import sync_playwright

APP = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "app")
ORDER = ["1Y", "3M", "5Y", "6M", "YTD", "1Y", "6M", "5Y", "3M"]


class _Quiet(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm"}

    def log_message(self, *a):
        pass


def _pct(vals, p):
    s = sorted(vals)
    return s[min(len(s) - 1, int(round(p * (len(s) - 1))))] if s else float("nan")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--tf", default="5")
    ap.add_argument("--days", type=int, default=520)
    ap.add_argument("--cpu", type=float, default=3.0)
    ap.add_argument("--rounds", type=int, default=4, help="passes over the press order")
    ap.add_argument("--rest", type=int, default=250, help="ms the mouse rests on a button before the press")
    ap.add_argument("--origin", action="store_true", help="press Origin too")
    ap.add_argument("--order", default="", help="the presses, comma separated (default: a fixed mix)")
    ap.add_argument("--out", default="")
    ap.add_argument("--dist", default=os.path.join(APP, "dist-rangepress"), help="the built probe page's folder")
    ap.add_argument("--loaf", action="store_true", help="print each press's long animation frames")
    ap.add_argument("--profile", default="", help="write a CPU profile of every press (the JS profiler, while pressing) here")
    ap.add_argument("--stay", action="store_true", help="leave the mouse on the range button after a press (the speed rig's way)")
    ap.add_argument("--switch", type=int, default=0, help="after the range presses, this many TICKER switches (the harness's "
                    "`?switch=1` buttons), timed the same way: the click cost a range preparation may leave behind")
    ap.add_argument("--switch-rest", type=int, default=60, help="ms the mouse rests on a ticker button before it presses")
    a = ap.parse_args()
    if not os.path.exists(os.path.join(a.dist, "rangepress-harness.html")):
        raise SystemExit(f"build first: {a.dist} has no rangepress-harness.html")
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(_Quiet, directory=a.dist))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    order = a.order.split(",") if a.order else ORDER + (["Origin", "1Y", "Origin", "3M"] if a.origin else [])
    out = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            page = browser.new_page(viewport={"width": 1280, "height": 800})
            errs = []
            page.on("pageerror", lambda e: errs.append(str(e)[:400]))
            page.goto(f"{base}/rangepress-harness.html?tf={a.tf}&days={a.days}" + ("&switch=1" if a.switch else ""))
            page.wait_for_function("window.__rangePress && window.__rangePress.ready", timeout=120000)
            page.wait_for_selector('[data-chrome="chart-range"] button', timeout=60000)
            cdp = page.context.new_cdp_session(page)
            cdp.send("Emulation.setCPUThrottlingRate", {"rate": a.cpu})
            page.wait_for_timeout(1500)
            def _profile_start():
                cdp.send("Profiler.enable")
                cdp.send("Profiler.setSamplingInterval", {"interval": 200})
                cdp.send("Profiler.start")
            if a.profile and not a.switch:
                _profile_start()
            for _ in range(a.rounds):
                for label in order:
                    btn = page.locator('[data-chrome="chart-range"] button', has_text=label).first
                    box = btn.bounding_box()
                    page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2, steps=2)
                    page.wait_for_timeout(a.rest)
                    page.mouse.down()
                    page.wait_for_timeout(80)
                    page.mouse.up()
                    page.wait_for_timeout(1700)
                    if not a.stay:
                        page.mouse.move(5, 5)   # off the bar: the next press starts from no rest
                        page.wait_for_timeout(200)
            if a.profile and a.switch:
                _profile_start()   # (with --switch: the ticker switches only, the presses before them are the setup)
            for k in range(a.switch):
                btn = page.locator(f'[data-switch="{"HAR2" if k % 2 == 0 else "HARN"}"]').first
                box = btn.bounding_box()
                page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
                page.wait_for_timeout(a.switch_rest)
                page.mouse.down()
                page.wait_for_timeout(70)
                page.mouse.up()
                page.wait_for_timeout(1700)
            if a.profile:
                prof = cdp.send("Profiler.stop")["profile"]
                with open(a.profile, "w", encoding="utf-8") as f:
                    json.dump(prof, f)
            presses = page.evaluate("window.__rangePress.presses")
            bars = page.evaluate("window.__rangePress.bars")
            browser.close()
    finally:
        srv.shutdown()
    if errs:
        print("PAGE ERRORS:", *errs, sep="\n  ")
    rows = []
    for pr in presses:
        fr = pr.get("frames") or []
        if not fr:
            rows.append({"val": pr["val"], "paint": None, "frame": None, "later": 0, "frames": fr})
            continue
        first = fr[0]
        rows.append({"val": pr["val"], "paint": first["at"], "frame": first["k"], "calls": first["calls"],
                     "later": len(fr) - 1, "frames": fr, "handlerMs": pr.get("handlerMs"), "loaf": pr.get("loaf"),
                     "rig": (round(pr["seen"]["at"] + 16.7, 1) if pr.get("seen") else None), "rigFrame": (pr["seen"]["k"] if pr.get("seen") else None)})
    print(f"tf {a.tf}, {bars} bars, CPU x{a.cpu}, rest {a.rest} ms, {len(rows)} presses")
    for r in rows:
        tail = " ".join(f"k{f['k']}:{f['at']}ms/{f['calls']}" for f in r["frames"][1:5])
        print(f"  {r['val']:>6}  paint {r['paint']!s:>7} ms  frame {r['frame']!s:>2}  calls {r.get('calls', 0):>6}  later {r['later']}  handler {r.get('handlerMs')!s:>5} ms  rig {r.get('rig')!s:>6} ms (frame {r.get('rigFrame')})  {tail}")
        if a.loaf:
            for lf in (r.get("loaf") or []):
                print(f"        loaf start {lf['start']} dur {lf['dur']} render@{lf['render']}: " + "; ".join(f"{x['inv']} {x['src']} {x['dur']}ms@{x['start']}" for x in lf["scripts"]))
    paints = [r["paint"] for r in rows if r["paint"] is not None]
    if paints:
        le60 = sum(1 for x in paints if x <= 60) / len(paints) * 100
        print(f"paint p50 {statistics.median(paints):.1f}  p90 {_pct(paints, 0.9):.1f}  max {max(paints):.1f}  <=60 ms {le60:.0f}%  "
              f"drawn in frame 1 {sum(1 for r in rows if r['frame'] == 1)}/{len(rows)}  redrew later {sum(1 for r in rows if r['later'])}")
    rig = [r["rig"] for r in rows if r.get("rig") is not None]
    if rig:
        print(f"rig   p50 {statistics.median(rig):.1f}  p90 {_pct(rig, 0.9):.1f}  max {max(rig):.1f}  <=60 ms {sum(1 for x in rig if x <= 60) / len(rig) * 100:.0f}%  "
              f"seen in frame 1 {sum(1 for r in rows if r.get('rigFrame') == 1)}/{len(rows)}")
    for name, sel in (("range", False), ("ticker click", True)):
        h = [r["handlerMs"] for r in rows if r.get("handlerMs") is not None and str(r["val"]).startswith("sw:") == sel]
        if h:
            print(f"handler, {name}: p50 {statistics.median(h):.1f}  p90 {_pct(h, 0.9):.1f}  max {max(h):.1f}  over 16 ms {sum(1 for x in h if x > 16)}/{len(h)}")
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            json.dump({"tf": a.tf, "cpu": a.cpu, "bars": bars, "rows": rows}, f, indent=1)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
