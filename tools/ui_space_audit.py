"""UI space audit for the /charts board: catches the "squashed / off-screen / cramped" class of bug.

Born 2026-12-07: the Theme Tracker settings menu opened ~160px tall beside a short widget low on
the screen. Nothing measured it; the owner did. This walks a board of SMALL widgets (several low on
the screen), at several screen sizes, and for every widget:

  1. opens its settings (the gear) and every popup control in its header / body
     (`aria-haspopup`), and FAILS a popup that is
       - off screen (any edge past the viewport by > 2px), or
       - squashed: it scrolls (content taller than the box) while the box is < MIN_POPUP_H tall
         and the screen had room for more, or
       - too narrow to read (< MIN_POPUP_W);
  2. reports how much of the widget is chrome (headers / footers) vs content — a WARNING, since a
     small widget is the member's choice, but the table shows where space goes;
  3. FAILS a widget whose body overflows sideways (content cut off on the right).

Also opens the board's own top-bar menus (Add widget, Tools, Layouts, Density).

READ-ONLY BY CONSTRUCTION: the board is pinned IN THE BROWSER (the two reads the page lays itself
out from are answered with a synthetic layout), and every non-GET to /api is aborted (it signs in outside the browser).
Signs in as the synthetic member (BENCH_EMAIL / BENCH_PASSWORD, user environment).

  python tools/ui_space_audit.py                       # against the local dev server (:5199)
  python tools/ui_space_audit.py --base http://localhost:5173 --viewports 1280x720
  python tools/ui_space_audit.py --self-check          # proves the popup check can FAIL

Exit: 0 pass · 1 a measured failure · 2 inconclusive (not signed in, board did not load).
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
from pathlib import Path
from urllib.parse import urlparse

MIN_POPUP_H = 300
MIN_POPUP_W = 200
EDGE_SLACK = 2

# Boards of small widgets: 6x5 cells on the 24x20 grid (16 slots). Every widget is measured HIGH on one
# board and LOW on the other (the 12-07 squash only happens low on the screen).
SMALL_TYPES = ["themes", "watchlist", "scanner", "news", "breadth", "fundamentals", "indexes",
               "marketcontext", "alerts", "nhnl", "optionsflow", "calendar", "notebook", "profile"]
SLOTS = [(x, y) for y in (0, 5, 10, 15) for x in (0, 6, 12, 18)]


def synthetic_layout(types, low_first=False):
    slots = list(reversed(SLOTS)) if low_first else SLOTS
    widgets = [{"id": f"ua-{t}", "type": t, "x": x, "y": y, "w": 6, "h": 5, "color": "A", "opts": {}}
               for t, (x, y) in zip(types, slots)]
    return {"widgets": widgets, "cols": 24, "version": 1}


# Runs in the page: what is newly on screen after a click, and is it usable?
PROBE_JS = r"""
({ minH, minW, slack, mark }) => {
  const vw = innerWidth, vh = innerHeight
  const visible = (el) => {
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return false
    const r = el.getBoundingClientRect()
    return r.width > 40 && r.height > 24
  }
  if (mark) {
    for (const el of document.querySelectorAll('body > *, [role="dialog"], [role="menu"], [role="listbox"], [data-color-panel]')) el.setAttribute('data-ua-seen', '')
    return []
  }
  const cands = [...document.querySelectorAll('body > *, [role="dialog"], [role="menu"], [role="listbox"]')]
    .filter(el => !el.hasAttribute('data-ua-seen') && visible(el) && el.id !== 'root')
  const out = []
  for (const el of cands) {
    // the popup box is the element itself, or its single biggest visible child (a portal wrapper)
    let box = el
    const r0 = el.getBoundingClientRect()
    if (r0.width >= vw - 4 && r0.height >= vh - 4) {   // a full-screen backdrop: look inside it
      const kids = [...el.querySelectorAll('*')].filter(k => {
        const cs = getComputedStyle(k); return (cs.position === 'fixed' || cs.position === 'absolute') && visible(k)
      }).map(k => [k, k.getBoundingClientRect()]).filter(([, r]) => r.width < vw - 4 || r.height < vh - 4)
      if (!kids.length) continue
      kids.sort((a, b) => b[1].width * b[1].height - a[1].width * a[1].height)
      box = kids[0][0]
    }
    const r = box.getBoundingClientRect()
    // the scrolling part: the box itself or its tallest scrolling descendant
    let sc = null
    for (const k of [box, ...box.querySelectorAll('*')]) {
      const cs = getComputedStyle(k)
      if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && k.scrollHeight > k.clientHeight + 4) { sc = k; break }
    }
    const problems = []
    if (r.left < -slack || r.top < -slack || r.right > vw + slack || r.bottom > vh + slack) {
      problems.push(`off screen (box ${Math.round(r.left)},${Math.round(r.top)} → ${Math.round(r.right)},${Math.round(r.bottom)} in ${vw}x${vh})`)
    }
    if (sc && r.height < minH && vh - 16 > r.height + 40) {
      problems.push(`squashed: ${Math.round(r.height)}px tall while its content needs ${Math.round(sc.scrollHeight + (r.height - sc.clientHeight))}px (screen is ${vh}px)`)
    }
    // narrow is only a problem when something is actually cut off sideways (a short list menu is fine)
    const cut = [box, ...box.querySelectorAll('*')].some(k => k.scrollWidth > k.clientWidth + 4 && getComputedStyle(k).overflowX !== 'visible' && k.clientWidth > 0 && k.clientWidth < minW + 60)
    if (r.width < minW && cut) problems.push(`too narrow: ${Math.round(r.width)}px and its content is cut off sideways`)
    out.push({
      label: (box.getAttribute('aria-label') || box.getAttribute('data-testid') || box.className || box.tagName).toString().slice(0, 60),
      rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
      problems,
    })
  }
  return out
}
"""

FRAMES_JS = r"""
() => [...document.querySelectorAll('.uct-frame')].map((f, i) => {
  f.setAttribute('data-ua-frame', String(i))
  const r = f.getBoundingClientRect()
  const body = f.querySelector('[data-chrome="body"]')
  let sc = null
  for (const k of f.querySelectorAll('*')) {
    const cs = getComputedStyle(k)
    if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && k.clientHeight > 30 && (!sc || k.clientHeight > sc.clientHeight)) sc = k
  }
  const content = sc ? sc.getBoundingClientRect().height : (body ? body.getBoundingClientRect().height : r.height)
  // content cut off on the right: a VISIBLE element whose box ends past the widget's right edge, with
  // no scrolling ancestor inside the widget that would let the member reach it
  const scrollsX = (k) => { for (let p = k.parentElement; p && p !== f; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll') return true } return false }
  const cutEl = body ? [...body.querySelectorAll('*')].find(k => {
    const kr = k.getBoundingClientRect()
    if (kr.width < 4 || kr.height < 4 || kr.right <= r.right + 2) return false
    const cs = getComputedStyle(k)
    if (cs.visibility === 'hidden' || cs.display === 'none' || cs.position === 'fixed') return false
    return !scrollsX(k) && (k.textContent || '').trim().length > 0 && k.children.length === 0
  }) : null
  const sideways = cutEl ? `${(cutEl.className || cutEl.tagName).toString().slice(0, 40)} "${cutEl.textContent.trim().slice(0, 30)}"` : null
  return {
    i, type: body?.getAttribute('data-widget-type') || '?',
    rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
    chromePct: Math.round(Math.max(0, r.height - content) / r.height * 100),
    sideways,
    popups: [...f.querySelectorAll('[aria-haspopup]:not([disabled]), [aria-label*="settings" i]:not([disabled]), [data-guide="widget.settings"]:not([disabled]), button[title*="settings" i]:not([disabled])')]
      .filter(b => b.getBoundingClientRect().width > 0)
      .map((b, j) => { b.setAttribute('data-ua-btn', `${i}-${j}`); return { id: `${i}-${j}`, label: (b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent || '').trim().slice(0, 40) } }),
  }
})
"""

TOPBAR_JS = r"""
() => [...document.querySelectorAll('header [aria-haspopup], header [data-testid="density-button"]')]
  .filter(b => b.getBoundingClientRect().width > 0 && !b.closest('.uct-frame'))
  .map((b, j) => { b.setAttribute('data-ua-top', String(j)); return { id: String(j), label: (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 40) } })
"""

# --self-check: a panel built to fail (160px tall, scrolling, beside a low widget) and one built to pass.
SELF_CHECK_JS = r"""
(kind) => {
  const p = document.createElement('div')
  p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', 'ua-selfcheck-' + kind)
  Object.assign(p.style, { position: 'fixed', left: '40px', width: '300px', overflowY: 'auto', background: '#222', zIndex: 99999 })
  if (kind === 'bad') Object.assign(p.style, { top: (innerHeight - 168) + 'px', height: '160px' })
  else Object.assign(p.style, { top: '40px', height: '420px' })
  const inner = document.createElement('div'); inner.style.height = '600px'; p.appendChild(inner)
  document.body.appendChild(p)
}
"""


async def guard(route):
    req = route.request
    u = urlparse(req.url)
    if u.path.startswith("/api/") and req.method not in ("GET", "HEAD", "OPTIONS"):  # sign-in is outside the browser
        return await route.abort()
    return await route.continue_()


async def run(args):
    from playwright.async_api import async_playwright

    # ONE sign-in for the whole run, through tools/synthetic_session.py, which signs it OUT when the run ends however
    # it ends (2026-12-21: every browser context signed in by itself and none signed out). Its cookie is
    # handed to each context below.
    try:
        from tools import synthetic_session as S  # noqa: PLC0415 -- package import
    except ImportError:
        import synthetic_session as S  # noqa: PLC0415 -- script import (tools/ on sys.path)
    if not S.has_credentials("bench"):
        print("INCONCLUSIVE: BENCH_EMAIL / BENCH_PASSWORD not set")
        return 2
    import http.cookiejar  # noqa: PLC0415
    import urllib.request  # noqa: PLC0415
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    try:
        signed = S.sign_in_urllib(opener, args.base, "bench")
    except Exception as e:  # noqa: BLE001 -- a refusal or no server: inconclusive, never a pass
        print(f"INCONCLUSIVE: sign-in failed ({type(e).__name__})")
        return 2
    if not signed.ok:
        print(f"INCONCLUSIVE: sign-in answered {signed.status}")
        return 2
    session_cookies = [{"name": c.name, "value": c.value, "url": args.base} for c in jar if c.value]
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    # Two boards: the same widgets top-first and bottom-first, so every widget is measured both high
    # and LOW on the screen (the 12-07 squash only happens low).
    layouts = [("high", json.dumps(synthetic_layout(SMALL_TYPES))),
               ("low", json.dumps(synthetic_layout(SMALL_TYPES, low_first=True)))]
    failures, warnings, rows = [], [], []

    async with async_playwright() as p:
        browser = await p.chromium.launch()
        for board, layout in (layouts[:1] if args.self_check else layouts):
          for vp0 in args.viewports:
            vp = f"{vp0} {board}"
            w, h = (int(x) for x in vp0.split("x"))
            ctx = await browser.new_context(viewport={"width": w, "height": h}, service_workers="block")
            pg = await ctx.new_page()
            page_errors = []
            pg.on("pageerror", lambda e: page_errors.append(str(e)[:300]))

            async def pin(route):
                req = route.request
                u = urlparse(req.url)
                if req.method == "GET" and u.path in ("/api/workspace/doc", "/api/auth/preferences"):
                    try:
                        r = await route.fetch()
                        body = await r.json()
                        if u.path == "/api/workspace/doc" and isinstance(body.get("doc"), dict):
                            body["doc"]["prefs"] = dict(body["doc"].get("prefs") or {}, charts_workspace_layout=layout,
                                                        charts_active_template="null", charts_merged="false")
                        elif isinstance(body, dict):
                            tgt = body["preferences"] if isinstance(body.get("preferences"), dict) else body
                            tgt["charts_workspace_layout"] = layout
                            tgt["charts_active_template"] = "null"
                            tgt["charts_merged"] = "false"
                        return await route.fulfill(response=r, json=body)
                    except Exception:
                        return await route.continue_()
                return await guard(route)

            await pg.route("**/*", pin)
            await ctx.add_cookies(session_cookies)
            await pg.goto(args.base + "/charts", wait_until="domcontentloaded")
            try:
                await pg.wait_for_selector(".uct-frame", timeout=40000)
            except Exception:
                print(f"INCONCLUSIVE [{vp}]: the board did not render a widget")
                return 2
            await pg.wait_for_timeout(args.settle_ms)

            if args.self_check:
                for kind, expect_fail in (("bad", True), ("good", False)):
                    await pg.evaluate(PROBE_JS, {"minH": MIN_POPUP_H, "minW": MIN_POPUP_W, "slack": EDGE_SLACK, "mark": True})
                    await pg.evaluate(SELF_CHECK_JS, kind)
                    found = await pg.evaluate(PROBE_JS, {"minH": MIN_POPUP_H, "minW": MIN_POPUP_W, "slack": EDGE_SLACK, "mark": False})
                    mine = [f for f in found if "ua-selfcheck-" + kind in f["label"]]
                    failed = bool(mine and mine[0]["problems"])
                    ok = bool(mine) and failed == expect_fail
                    print(f"self-check {kind}: {'flagged' if failed else 'passed'} -> {'OK' if ok else 'BROKEN'}")
                    if not ok:
                        return 1
                    await pg.evaluate("(k) => document.querySelector(`[aria-label=\"ua-selfcheck-${k}\"]`)?.remove()", kind)
                await ctx.close()
                continue

            async def check_popup(btn_sel, where, label):
                await pg.keyboard.press("Escape")
                await pg.mouse.click(w - 3, h - 3)
                await pg.wait_for_timeout(150)
                await pg.evaluate(PROBE_JS, {"minH": MIN_POPUP_H, "minW": MIN_POPUP_W, "slack": EDGE_SLACK, "mark": True})
                try:
                    await pg.hover(btn_sel, timeout=2000)   # hover-revealed controls (footers, headers)
                    await pg.click(btn_sel, timeout=3000)
                except Exception:
                    try:   # still covered or hover-only: press it the way a keyboard user would
                        await pg.focus(btn_sel)
                        await pg.eval_on_selector(btn_sel, "b => b.click()")
                    except Exception as e:
                        warnings.append(f"[{vp}] {where} · '{label}': could not press ({str(e).splitlines()[0][:80]})")
                        return
                await pg.wait_for_timeout(450)
                found = await pg.evaluate(PROBE_JS, {"minH": MIN_POPUP_H, "minW": MIN_POPUP_W, "slack": EDGE_SLACK, "mark": False})
                for f in found:
                    if f["problems"]:
                        shot = out / f"fail-{vp}-{len(failures)}.png"
                        await pg.screenshot(path=str(shot))
                        failures.append(f"[{vp}] {where} · '{label}' opened {f['label']!r} at {f['rect']}: " + "; ".join(f["problems"]) + f"  ({shot.name})")
                await pg.keyboard.press("Escape")
                await pg.wait_for_timeout(120)

            frames = await pg.evaluate(FRAMES_JS)
            for f in frames:
                rows.append((vp, f["type"], f["rect"], f["chromePct"], len(f["popups"])))
                if f["sideways"]:
                    failures.append(f"[{vp}] {f['type']} widget at {f['rect']}: content cut off at its right edge ({f['sideways']})")
                if f["chromePct"] >= 45 and f["type"] != "chart":
                    warnings.append(f"[{vp}] {f['type']} widget at {f['rect']}: {f['chromePct']}% of its height is chrome")
                for b in f["popups"]:
                    await check_popup(f'[data-ua-btn="{b["id"]}"]', f"{f['type']} widget", b["label"])
            for b in await pg.evaluate(TOPBAR_JS):
                await check_popup(f'[data-ua-top="{b["id"]}"]', "top bar", b["label"])
            for e in page_errors:
                failures.append(f"[{vp}] page error: {e}")
            await ctx.close()
        await browser.close()

    if args.self_check:
        print("self-check PASS: the popup check flags a squashed panel and passes a good one")
        return 0
    lines = ["# UI space audit", f"_{time.strftime('%Y-%m-%d %H:%M')} · {args.base} · viewports {', '.join(args.viewports)}_", "",
             f"**{len(failures)} failure(s), {len(warnings)} warning(s)**", ""]
    lines += ["## Failures", *[f"- {x}" for x in failures or ["none"]], "", "## Warnings", *[f"- {x}" for x in warnings or ["none"]], ""]
    lines += ["## Widgets", "| viewport | widget | box (x,y,w,h) | chrome % | popups opened |", "|---|---|---|---|---|"]
    lines += [f"| {v} | {t} | {r} | {c}% | {n} |" for v, t, r, c, n in rows]
    (out / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines[:4 + len(failures) + len(warnings) + 6]))
    print(f"report: {out / 'report.md'}")
    if not rows:
        print("INCONCLUSIVE: no widgets measured")
        return 2
    return 1 if failures else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base", default="http://localhost:5199")
    ap.add_argument("--viewports", nargs="+", default=["1280x720", "1600x900", "1920x1080"])
    ap.add_argument("--out", default=str(Path(__file__).resolve().parent / "ui_space_audit_out"))
    ap.add_argument("--settle-ms", type=int, default=9000)
    ap.add_argument("--self-check", action="store_true")
    args = ap.parse_args()
    sys.exit(asyncio.run(run(args)))


if __name__ == "__main__":
    main()
