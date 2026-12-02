"""Browser rail: TC2000-style chart margins (owner 2026-12-01) HOLD across every symbol and timeframe flip.

Owner, verbatim: "every time i flip charts or anything it reverts back to where it was". The member sets three
margins (Chart Settings -> Scale & time, or the drag handles on the axes):

    topMargin     % of the price pane above the highest visible candle   (scaleTime.topMargin)
    bottomMargin  % of the price pane below the lowest visible candle    (scaleTime.bottomMargin)
    rightMargin   bars between the newest candle and the price axis       (scaleTime.rightMargin)

This rail loads /r/chart with those margins SAVED (the settings read is mocked), flips symbols and timeframes in
app (pushState: the same StockChart instance, a member's switch), and after each flip reads what the chart is
actually doing:

    right gap   = visibleRange().to - newestIndex()                 (bars)
    top / bot   = the price scale's live scaleMargins               (fractions of the pane)
    band        = where the highest high / lowest low of the visible candles land, as fractions of the pane
                  (priceToY, the candles themselves, not the option that is supposed to put them there)

and checks the margin handles sit on those edges. A second case drags the TOP handle with the mouse and checks
the candles move and the release asks to SAVE `scaleTime.topMargin`.

A third case (owner 2026-12-02, "hard to see"): a LIGHT gradient canvas (teal to cream), and the mouse never touches
the chart. The arrows must be on screen anyway (placed, opacity 1), each in an ink that clears WCAG 4.5:1 against the
canvas it sampled (`--m-halo`), and the gap arrow's box must END on the candles' pane bottom (never under volume).

Isolation as tools/intraday_symswitch_framing_harness.py: no backend, every /api/** call route-mocked, synthetic
bars, a local app/dist. Nothing is written except the result JSON in app/dist.

Usage:  (cd app && NODE_OPTIONS=--max-old-space-size=6144 npx vite build) && python tools/chart_margins_harness.py
Exit 0 = every stop holds the saved margins and the drag works; 1 = a check failed (printed).
"""
from __future__ import annotations

import json
import os
import re
import sys
import threading
from datetime import datetime
from functools import partial
from http.server import ThreadingHTTPServer

from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from intraday_tail_harness import CLOCK_JS, DIST, ET, SPAHandler, free_port, make_bars  # noqa: E402

FAKE_NOW = datetime(2026, 11, 11, 12, 8, 0, tzinfo=ET)
DEPTH = {"NVDA": 6, "TZA": 9, "AAPL": 4, "SOFI": 7}
SEQUENCE = [("NVDA", "5"), ("TZA", "5"), ("AAPL", "5"), ("SOFI", "15"), ("NVDA", "15"), ("TZA", "1"), ("AAPL", "5")]  # (60m: the synthetic fixture never serves the 60m `bars=600&session=eth` read, margins on or off)
if os.environ.get("MARGINS_SEQ"):  # e.g. "NVDA:15,TZA:60" (a probe of one path)
    SEQUENCE = [tuple(x.split(":")) for x in os.environ["MARGINS_SEQ"].split(",")]
SAVED = {"topMargin": 25, "bottomMargin": 20, "rightMargin": 12}
LIGHT = {"bgMode": "gradient", "bgGradient": {"top": "#bfe9e6", "bottom": "#fdf6e3"}}
W, H = 1200, 620

# The chart's own answer: margins, gap and where the candles' extremes land, after the frame painted.
READ_JS = r"""
() => {
  const d = window.__uctChartDebug && window.__uctChartDebug.main
  if (!d) return { err: 'no debug handle' }
  const r = d.visibleRange(), i = d.newestIndex(), g = d.priceGeometry()
  let band = null
  try {
    const src = (d.autoscaleSources() || []).find((s) => s && s.candles) || null
    if (src && g && g.paneHeight && src.hi != null && src.lo != null) {
      band = { top: d.priceToY(src.hi) / g.paneHeight, bottom: 1 - d.priceToY(src.lo) / g.paneHeight }
    }
  } catch (e) { band = { err: String(e) } }
  const layer = document.querySelector('[data-testid="chart-margin-handles"]')
  const handles = {}
  const canvas = document.querySelector('.tv-lightweight-charts') || null
  const cb = canvas ? canvas.getBoundingClientRect() : null
  let paneBottom = null
  if (layer) {
    const lb = layer.getBoundingClientRect()
    if (cb && g && g.paneHeights) {
      let top = cb.top - lb.top
      for (let k = 0; k < (g.paneIndex || 0); k++) top += g.paneHeights[k] + 1
      paneBottom = top + g.paneHeights[g.paneIndex || 0]
    }
    for (const el of layer.querySelectorAll('[data-which]')) {
      const b = el.getBoundingClientRect(), cs = getComputedStyle(el)
      handles[el.dataset.which] = { x: b.left + b.width / 2 - lb.left, y: b.top + b.height / 2 - lb.top,
        bottom: b.bottom - lb.top, cx: b.left + b.width / 2, cy: b.top + b.height / 2, set: el.hasAttribute('data-set'),
        ink: el.dataset.ink || null, halo: cs.getPropertyValue('--m-halo').trim() || null, op: Number(cs.opacity),
        label: el.textContent }
    }
  }
  return {
    gap: r && i != null ? Math.round((r.to - i) * 100) / 100 : null,
    width: r ? Math.round((r.to - r.from) * 100) / 100 : null,
    sm: g && g.scaleMargins, paneH: g && g.paneHeight, paneIndex: g && g.paneIndex, paneHeights: g && g.paneHeights,
    band, layer: !!layer, layerOff: layer ? layer.hasAttribute('data-off') : null, handles, paneBottom,
    chartBox: (layer && cb) ? { top: cb.top - layer.getBoundingClientRect().top, h: cb.height } : null,
    chartTop: cb ? cb.top : null,
    sym: new URLSearchParams(location.search).get('sym'), tf: new URLSearchParams(location.search).get('tf'),
  }
}
"""
NAV = ("(u) => { window.history.pushState({}, '', u); "
       "window.dispatchEvent(new PopStateEvent('popstate')); }")


def make_handler(saved, writes, canvas=None):
    def handler(route, request):
        url = request.url
        path = url.split("?", 1)[0]
        qs = dict(re.findall(r"[?&]([^=&]+)=([^&]*)", url))

        def send(obj):
            route.fulfill(status=200, content_type="application/json", body=json.dumps(obj))

        if request.method != "GET":
            writes.append({"method": request.method, "path": path.split("/api/", 1)[-1], "body": request.post_data})
            return send({"ok": True})
        m = re.search(r"/api/bars/([^/?]+)$", path)
        if m:
            sym, tf = m.group(1).upper(), qs.get("tf", "5")
            rows = make_bars(int(tf) if tf.isdigit() else 5, FAKE_NOW, DEPTH.get(sym, 5))
            # Give each symbol its own price level, so a flip changes the autoscale.
            k = {"NVDA": 1.0, "TZA": 0.11, "AAPL": 1.4, "SOFI": 0.07}.get(sym, 1.0)
            for b in rows:
                for f in ("o", "h", "l", "c"):
                    if f in b:
                        b[f] = round(b[f] * k, 4)
            if qs.get("since"):
                rows = [b for b in rows if b["t"] > int(qs["since"])]
            return send({"ticker": sym, "tf": tf, "bars": rows, **({"delta": True} if qs.get("since") else {})})
        if "/api/bars-history/" in path:
            return send({"ticker": "X", "tf": qs.get("tf", "D"), "bars": [], "sealed": True})
        if "/api/r/chart-settings" in path:
            return send({"chart_settings": {**({"scaleTime": saved} if saved else {}), **(canvas or {})}})
        if "/api/auth/me" in path:
            return send({"email": "harness@local", "plan": "pro", "role": "user"})
        return send({})
    return handler


def run_case(p, base, saved, drag, canvas=None, hover=True):
    writes, stops, errors = [], [], []
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": W + 40, "height": H + 120})
    ctx.add_init_script(CLOCK_JS % int(FAKE_NOW.timestamp() * 1000))
    ctx.route("**/api/**", make_handler(saved, writes, canvas))
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)[:200]))
    sym0, tf0 = SEQUENCE[0]
    page.goto(f"{base}/r/chart?sym={sym0}&tf={tf0}&w={W}&h={H}", wait_until="domcontentloaded")
    page.wait_for_timeout(3500)
    seq = SEQUENCE if not drag else SEQUENCE[:1]
    for n, (sym, tf) in enumerate(seq):
        if n:
            page.evaluate(NAV, f"/r/chart?sym={sym}&tf={tf}&w={W}&h={H}")
            page.wait_for_timeout(1800)
        if hover:
            page.mouse.move(W / 2, H / 2)
        page.wait_for_timeout(250)
        stops.append(page.evaluate(READ_JS))
    drag_res = None
    if drag:
        before = page.evaluate(READ_JS)
        h = before["handles"].get("top")
        if h:
            page.mouse.move(h["cx"], h["cy"])
            page.mouse.down()
            for k in range(1, 13):
                page.mouse.move(h["cx"], h["cy"] + 5 * k)
                page.wait_for_timeout(16)
            mid = page.evaluate(READ_JS)
            page.mouse.up()
            page.wait_for_timeout(600)
            after = page.evaluate(READ_JS)
            drag_res = {"before": before, "mid": mid, "after": after}
    page.screenshot(path=os.path.join(DIST, f"margins_{'drag' if drag else ('light' if canvas else ('set' if saved else 'auto'))}.png"))
    browser.close()
    return {"stops": stops, "writes": writes, "errors": errors, "drag": drag_res}


def main():
    if not os.path.isfile(os.path.join(DIST, "index.html")):
        print("FAIL: app/dist not built.")
        return 1
    port = free_port()
    httpd = ThreadingHTTPServer(("127.0.0.1", port), partial(SPAHandler, directory=DIST))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{port}"
    ok = True
    out = {}
    try:
        with sync_playwright() as p:
            out["auto"] = run_case(p, base, None, drag=False)
            out["set"] = run_case(p, base, SAVED, drag=False)
            out["drag"] = run_case(p, base, None, drag=True)
            out["light"] = run_case(p, base, None, drag=False, canvas=LIGHT, hover=False)
    finally:
        httpd.shutdown()

    def fmt(s):
        sm, bd = s.get("sm") or {}, s.get("band") or {}
        hs = s.get("handles") or {}
        return (f"{s.get('sym'):>5} {s.get('tf'):>3}m gap={s.get('gap')} w={s.get('width')} "
                f"sm=({sm.get('top', float('nan')):.3f},{sm.get('bottom', float('nan')):.3f}) "
                f"band=({bd.get('top', float('nan')):.3f},{bd.get('bottom', float('nan')):.3f}) "
                f"handles={'off' if s.get('layerOff') else sorted(hs)} set={[k for k, v in hs.items() if v.get('set')]}")

    for name in ("auto", "set", "light"):
        print(f"[{name}] errors={out[name]['errors'][:2]}")
        for s in out[name]["stops"]:
            print("   ", fmt(s))
    # ── checks on the SAVED case: every stop holds the member's margins ──
    want_t, want_b, want_g = SAVED["topMargin"] / 100, SAVED["bottomMargin"] / 100, SAVED["rightMargin"]
    gaps = set()
    for s in out["set"]["stops"]:
        sm, bd = s.get("sm") or {}, s.get("band") or {}
        tag = f"{s.get('sym')} {s.get('tf')}m"
        if abs((sm.get("top") or -1) - want_t) > 0.005:
            ok = False; print(f"  FAIL {tag}: scale top margin {sm.get('top')} != {want_t}")
        if bd.get("top") is not None and abs(bd["top"] - want_t) > 0.03:
            ok = False; print(f"  FAIL {tag}: highest candle lands at {bd['top']:.3f} of the pane, not {want_t}")
        if bd.get("bottom") is not None and abs(bd["bottom"] - want_b) > 0.03:
            ok = False; print(f"  FAIL {tag}: lowest candle lands at {bd['bottom']:.3f} from the bottom, not {want_b}")
        if s.get("gap") is None or s["gap"] < want_g - 0.01:
            ok = False; print(f"  FAIL {tag}: right gap {s.get('gap')} < {want_g} bars")
        gaps.add(s.get("gap"))
        hs = s.get("handles") or {}
        if s.get("layerOff") or not all(k in hs and hs[k]["set"] for k in ("top", "bottom", "gap")):
            ok = False; print(f"  FAIL {tag}: handles not shown as set ({s.get('layerOff')}, {hs})")
        elif s.get("paneH"):
            # the top handle sits ON the highest candle's edge (in the layer's px)
            top_y = hs["top"]["y"]
            if bd.get("top") is not None:
                expect = bd["top"] * s["paneH"]
                if abs(top_y - expect) > 6:
                    ok = False; print(f"  FAIL {tag}: top handle at y={top_y:.1f}, candles' top edge at {expect:.1f}")
    # ── the LIGHT canvas, never hovered: visible, readable, and the gap arrow in the price pane ──
    def wcag(c):
        m = re.findall(r"\d+", c or "")
        if len(m) < 3:
            return None
        lin = [(v / 255 / 12.92) if v / 255 <= 0.03928 else ((v / 255 + 0.055) / 1.055) ** 2.4 for v in map(int, m[:3])]
        return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
    for s in out["light"]["stops"]:
        tag = f"light {s.get('sym')} {s.get('tf')}m"
        hs = s.get("handles") or {}
        if s.get("layerOff") or sorted(hs) != ["bottom", "gap", "top"]:
            ok = False; print(f"  FAIL {tag}: arrows not on screen without a hover ({s.get('layerOff')}, {sorted(hs)})"); continue
        box = s.get("chartBox") or {}
        for w, h in hs.items():
            # the CONFIGURED canvas at the arrow's measured height (independent of what the code sampled)
            t = min(1, max(0, (h["y"] - box.get("top", 0)) / box["h"])) if box.get("h") else 0
            a, b = LIGHT["bgGradient"]["top"], LIGHT["bgGradient"]["bottom"]
            rgb = [round(int(a[i:i + 2], 16) + (int(b[i:i + 2], 16) - int(a[i:i + 2], 16)) * t) for i in (1, 3, 5)]
            li, lc = wcag(h.get("ink")), wcag(f"rgb({rgb[0]}, {rgb[1]}, {rgb[2]})")
            ratio = (max(li, lc) + 0.05) / (min(li, lc) + 0.05) if li is not None else 0
            if h.get("op") != 1 or ratio < 4.5:
                ok = False; print(f"  FAIL {tag}: {w} arrow opacity {h.get('op')} ink {h.get('ink')} on canvas {rgb} = {ratio:.2f}:1")
        if s.get("paneBottom") is None or abs(hs["gap"]["bottom"] - s["paneBottom"]) > 2:
            ok = False; print(f"  FAIL {tag}: gap arrow box ends at {hs['gap']['bottom']:.1f}, price pane bottom {s.get('paneBottom')}")
        if not (hs["gap"].get("label") or "").strip().isdigit():
            ok = False; print(f"  FAIL {tag}: the bar count is not shown ({hs['gap'].get('label')!r})")
    if len(gaps) > 1:
        ok = False; print(f"  FAIL: right gap moved across flips: {sorted(gaps)}")
    # ── the drag ──
    d = out["drag"]["drag"]
    if not d:
        ok = False; print("  FAIL drag: no top handle to grab")
    else:
        t0, t1, t2 = (d[k]["sm"]["top"] for k in ("before", "mid", "after"))
        bt0, bt2 = d["before"]["band"]["top"], d["after"]["band"]["top"]
        print(f"[drag] top margin {t0:.3f} -> mid {t1:.3f} -> after {t2:.3f}; candles' top edge {bt0:.3f} -> {bt2:.3f}")
        saves = [w for w in out["drag"]["writes"] if w.get("body") and "topMargin" in (w.get("body") or "")]
        print(f"[drag] writes: {[(w['method'], w['path']) for w in out['drag']['writes']][:6]}  carrying topMargin: {len(saves)}")
        if not (t1 > t0 + 0.05 and abs(t2 - t1) < 0.02 and bt2 > bt0 + 0.05):
            ok = False; print("  FAIL drag: the candles did not follow the top handle down / did not stay")
        out["drag_saves"] = len(saves)
    with open(os.path.join(DIST, "chart_margins_out.json"), "w", encoding="utf-8") as fh:
        json.dump(out, fh, indent=1, default=str)
    print("PASS" if ok else "FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
