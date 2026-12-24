"""Mobile-responsiveness audit harness.

Boots Chromium at phone/tablet viewports, visits each route, and reports the
most common, objective mobile failures (horizontal overflow, sub-44px tap
targets) plus a screenshot per route per viewport for visual review.

Usage:
    # Public pages only (no login):
    python tools/mobile_audit.py --base https://uctintelligence.com

    # With login (env keeps creds out of argv/history):
    set MOBILE_AUDIT_EMAIL=you@example.com
    set MOBILE_AUDIT_PASSWORD=secret
    python tools/mobile_audit.py --base https://uctintelligence.com --auth

    # Subset of routes, single viewport:
    python tools/mobile_audit.py --routes /dashboard /breadth --viewport phone

    # The WebKit (iPhone/iPad) merge-queue lane, `.github/workflows/mobile-webkit-audit.yml`:
    python tools/mobile_audit.py --engine webkit --viewport phone390 tablet --auth \
        --gate --axe app/node_modules/axe-core/axe.min.js \
        --baseline docs/test-data/mobile-webkit/audit-baseline.json

Output: tools/mobile_audit_out/<viewport>/<route>.png  +  report.md / report.json

The mobile quality gate (2026-12, `--gate`): the automatable items of the iOS app's
24-point gate (reports/ios-app-research-2026-12/app-design-language.md section 8):
exactly one visible h1 (item 1), text under 11 px and inputs under 16 px that make
iOS zoom (item 5), hit areas under 44 and 32 px (item 10), a fixed control inside
the simulated status-bar / home-indicator bands (item 3), hover-only affordances
(a `:hover` rule that reveals something, outside `@media (hover: hover)`), uncaught
page errors, and with `--axe` the axe-core WCAG 2 A/AA run (contrast, names,
labels: items 7 and 18). `--baseline` turns the counts into a RATCHET: a route's
count may only stay or shrink, so the lane can go in red-free over today's debt.
"""
import argparse
import json
import os
import re
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

OUT_DIR = Path(__file__).parent / "mobile_audit_out"

VIEWPORTS = {
    "phone": {"width": 375, "height": 812, "isMobile": True, "deviceScaleFactor": 2,
              "userAgent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
                           "AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"},
    "phone390": {"width": 390, "height": 844, "isMobile": True, "deviceScaleFactor": 3},
    "tablet": {"width": 820, "height": 1180, "isMobile": True, "deviceScaleFactor": 2},
    # ⭐ THE TOP OF THE TOUCH TIER. `breakpoints.js` puts TOUCH at <= 1024, so
    # 1024x768 is the widest viewport that is still a touch device — the boundary
    # a floor set only at <= 640 leaves broken, and the one the indicator wave's
    # item 4 audits. ⚠️ `isMobile` stays TRUE: the tier is decided by the media
    # query, and a 1024 viewport with a desktop UA would audit a layout no member
    # on a tablet ever sees.
    "touch1024": {"width": 1024, "height": 768, "isMobile": True, "deviceScaleFactor": 2},
    "desktop": {"width": 1280, "height": 1000, "deviceScaleFactor": 1, "isMobile": False},
    # The desktop width the visual-regression lane compares (tools/visual_regression.py).
    "desktop1440": {"width": 1440, "height": 900, "deviceScaleFactor": 1, "isMobile": False,
                    "hasTouch": False},
    # ⭐ THE iPAD APP (app defect D1, 2026-12-19). A 13" iPad is 1032 pt wide in portrait and 1376 in landscape:
    # wider than the touch tier, so before lib/appViewport.js the app drew the DESKTOP UI there. "app": True
    # installs NATIVE_APP_MOCK (the shell's window.uctNative) and the app's UA suffix, so these two sizes audit
    # what the iPad app draws; a browser at the same size still gets the desktop UI, by design.
    "ipadApp": {"width": 1032, "height": 1376, "isMobile": True, "deviceScaleFactor": 2, "app": True,
                "userAgent": "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 "
                             "(KHTML, like Gecko) Mobile/15E148 UCTApp/ios/0.1.0"},
    "ipadAppLandscape": {"width": 1376, "height": 1032, "isMobile": True, "deviceScaleFactor": 2, "app": True,
                         "userAgent": "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 "
                                      "(KHTML, like Gecko) Mobile/15E148 UCTApp/ios/0.1.0"},
}

# The iOS shell's bridge as the site sees it (uct-ios contract/bridge.json, minimal): enough for
# lib/nativeBridge.isMobileApp() to answer yes, with no capability, so no native method is ever called.
NATIVE_APP_MOCK = (
    "Object.defineProperty(window, 'uctNative', {value: Object.freeze({platform: 'ios', bridgeVersion: 3, "
    "shellVersion: '0.1.0', billingMode: 'none', capabilities: Object.freeze([])}), "
    "writable: false, configurable: false});"
)

IPHONE_UA = ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 "
             "(KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1")

# The simulated safe-area bands of an iPhone with a Dynamic Island (iPhone 15/16):
# the status bar and the home indicator. A fixed control whose hit area reaches into
# one of them sits under the system UI in the app (gate item 3).
SAFE_AREA_TOP_PX = 47
SAFE_AREA_BOTTOM_PX = 34

# The counts --baseline ratchets (each may stay or shrink, never grow), and what a
# breach of each one means. ⛔ A count missing from a row is NOT zero: the row is
# reported as not measured, so a probe that silently stops counting cannot pass.
GATE_METRICS = {
    "overflowX": "horizontal overflow in px (the #1 mobile bug)",
    "tapLt44": "interactive elements with a hit area under 44x44",
    "tapLt32": "interactive elements with a hit area under 32x32 (the Phase B submission bar)",
    "textLt11": "visible text under 11 px",
    "zoomInputs": "inputs under 16 px (iOS zooms the page on focus)",
    "bandTaps": "fixed controls inside the status-bar / home-indicator bands",
    "hoverOnly": "`:hover` rules that reveal something, outside @media (hover: hover)",
    "h1Problems": "pages without exactly one visible h1 (0 or 1)",
    "pageErrors": "uncaught page errors",
    "axeViolations": "axe-core WCAG 2 A/AA violations (serious + critical)",
    # 2026-12-20 (one change, every app): the two the blocking changed-surface gate ratchets
    # (tools/mobile_changed_surface.py); on the advisory lane a metric its baseline lacks is recorded, never failed.
    "overlapTaps": "on-screen controls whose centre another element covers (a tap lands on the wrong thing)",
    "clippedControls": "controls cut off by the screen edge or an overflow-hidden box (half a button)",
    # The app scrolls <main> (overflow-y: auto, so its overflow-x computes to auto), not the document: something too
    # wide pans the PAGE sideways inside <main> while `overflowX` (the document) still reads 0.
    "pageScrollX": "px the page's own scroller (<main>) pans sideways (overflowX's blind spot in the app shell)",
}
# Counts that fail the run whatever the baseline says (a broken page, not a debt).
HARD_FAIL = ("pageErrors",)

#: Run-to-run noise allowed on a COUNT before it is a regression (the first two CI runs of one commit
#: differed by up to 2 on tap counts while a page's data was still arriving). A count is a regression
#: when it exceeds the baseline by more than max(NOISE_ABS, ceil(baseline * NOISE_REL)). Hard-fail
#: metrics get no slack.
NOISE_ABS = 2
NOISE_REL = 0.25

#: The gate measures after the page stops changing: DOM mutations quiet for QUIET_MS (at most
#: QUIET_MAX_MS), so a route whose data lands late is not counted half-rendered.
QUIET_MS = 800
QUIET_MAX_MS = 10000
QUIET_JS = r"""
async ([quiet, maxWait]) => {
  const t0 = performance.now();
  let last = t0;
  const mo = new MutationObserver(() => { last = performance.now(); });
  mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  await new Promise((resolve) => {
    const tick = () => {
      const now = performance.now();
      if (now - last >= quiet || now - t0 > maxWait) return resolve();
      setTimeout(tick, 100);
    };
    setTimeout(tick, 100);
  });
  mo.disconnect();
  return Math.round(performance.now() - t0);
}
"""


def leave_page(page) -> None:
    """Unload the page just measured before the next one's errors are counted. Leaving a page cancels what it was still
    loading, and those errors land after the next `goto` has begun: on 2026-12-24 `/calendar` failed four times for
    style files of the Journal ("Unable to preload CSS for /assets/coachLock-...") that `/breadth`, the page before it,
    was warming. In runs that measured another page between the two it never failed. The first page of a run is blank."""
    try:
        page.goto("about:blank", wait_until="load", timeout=10000)
    except Exception:  # noqa: BLE001 -- the measurement below stands on its own
        pass


def is_aborted_same_origin_load(message: str, base: str) -> bool:
    """WebKit reports a same-origin fetch the browser CANCELLED (the page navigated away while it was in
    flight) as "... <url> due to access control checks." A same-origin request cannot fail an access
    control check for real, so that exact shape is navigation noise, not a page error. Anything else,
    and the same text for another origin, still counts."""
    from urllib.parse import urlsplit
    if "due to access control checks" not in (message or ""):
        return False
    host = urlsplit(base).netloc
    return bool(host) and host in message

# Vertical budget in "screens" per (route, viewport). A pair absent from
# this map is not budgeted. Phone and tablet legitimately scroll — the
# phone dashboard is ~2,768px — so budgeting them would be permanently
# red, and a permanently-red rail is one nobody reads.
HEIGHT_BUDGETS = {("/dashboard", "desktop"): 1.05}

PUBLIC_ROUTES = ["/", "/login", "/signup", "/terms", "/privacy"]

# ⚠️ HAND-TYPED BESIDE THE THING THAT OWNS IT (the NAV array in
# app/src/components/NavBar.jsx + App.jsx's route table) — the CLAUDE.md
# defect class, and it bit this file: "/patterns" sat here for weeks with no
# such route, so the harness audited the 404 page there, while FIVE live nav
# routes (/ai-search, /flow-scoreboard, /live-massive, /desk, /community)
# were never audited at all. When the nav moves, MEASURE NavBar.jsx and remake
# this list; do not trust it.
PROTECTED_ROUTES = [
    "/dashboard", "/morning-wire", "/uct-20", "/breadth", "/charts",
    "/ai-search", "/calendar", "/calendar/mystocks", "/screener",
    "/options-flow", "/flow-scoreboard", "/live-massive", "/dark-pool",
    "/post-market", "/model-book", "/setup-library", "/desk",
    "/journal", "/community", "/watchlists", "/catalysts/history",
    "/settings", "/support",
]

# JS run in the page to detect layout problems at the current viewport.
PROBE_JS = r"""
() => {
  const de = document.documentElement;
  const vw = window.innerWidth;
  const overflowX = de.scrollWidth - de.clientWidth;

  const offenders = [];
  const seen = new Set();
  document.querySelectorAll('body *').forEach(el => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    // element extends past the right edge (and started on-screen)
    if (r.right > vw + 2 && r.left < vw) {
      const cls = (el.className && el.className.toString) ? el.className.toString().slice(0, 50) : '';
      const key = el.tagName + '.' + cls + '@' + Math.round(r.right);
      if (seen.has(key)) return;
      seen.add(key);
      offenders.push({ tag: el.tagName.toLowerCase(), cls, right: Math.round(r.right), width: Math.round(r.width) });
    }
  });
  offenders.sort((a, b) => b.right - a.right);

  const smallTargets = [];
  const tseen = new Set();
  document.querySelectorAll('button, a[href], [role=button], input:not([type=hidden]), select, textarea').forEach(el => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    if (r.height < 40 || r.width < 24) {
      const label = (el.innerText || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 24);
      if (tseen.has(label)) return;
      tseen.add(label);
      smallTargets.push({ label, w: Math.round(r.width), h: Math.round(r.height) });
    }
  });

  // The dashboard's scroll container is the flex child, not <html>.
  const sc = document.querySelector('[class*="_content_"]') || de;
  const scrollHeight = sc.scrollHeight;
  const viewportHeight = window.innerHeight;
  // viewportHeight <= 0 would make screens NaN, and `NaN > budget` is
  // false — a fail-open path in a rail whose whole job is to fail loud.
  // Report null instead so the Python side can flag it explicitly rather
  // than silently reading "ok".
  const screens = viewportHeight > 0 ? +(scrollHeight / viewportHeight).toFixed(2) : null;

  return {
    overflowX, vw, scrollWidth: de.scrollWidth,
    offenders: offenders.slice(0, 12), smallCount: smallTargets.length, smallTargets: smallTargets.slice(0, 10),
    scrollHeight, viewportHeight, screens,
    // Measurement-validity facts: Chromium can DROP pointer/touch emulation
    // mid-context (renderer swap), after which touch-gated UI branches render
    // their DESKTOP variants and every "finding" describes a page no tablet
    // user sees. The 2026-09-02 tablet sweep reported 64 phantom sub-44px
    // targets on /charts this way. The runner checks these against the
    // context's intent and retries/invalidates instead of reporting phantoms.
    pointerCoarse: matchMedia('(pointer: coarse)').matches,
    touchPoints: navigator.maxTouchPoints,
    // ⛔ REACHED-PAGE FACTS. Wave J shipped an audit that reported
    // "overflowX=0 small=0" for /journal three times while actually
    // measuring a 404 page, because the ROUTE never survived the shell (see
    // _validate_route). A clean number from the wrong page is worse than no
    // number, so the runner cross-checks these against what it ASKED for.
    href: location.href,
    pathname: location.pathname,
    // The SPA catch-all renders pages/NotFound.jsx ("404" + "Page not
    // found"). Matched on the copy rather than a test id because that file
    // has no stable hook and this must not silently stop working if one is
    // added later — a false "not 404" is the failure direction that matters.
    notFound: /Page not found/i.test(document.body.innerText || ''),
    // Did the SPA mount anything at all? A blank shell (chunk 404, auth
    // bounce mid-render) also measures as a clean zero.
    rootChildren: (document.getElementById('root') || {}).childElementCount || 0,
    bodyTextLen: (document.body.innerText || '').trim().length,
  };
}
"""


# The quality-gate probe (--gate). Separate from PROBE_JS so a run without --gate
# measures exactly what it always did. Every list is capped and every entry NAMES
# the element: a count names nothing and so fixes nothing.
GATE_JS = r"""
(bands) => {
  const vw = window.innerWidth, vh = window.innerHeight;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) return null;
    return r;
  };
  const name = (el) => {
    const t = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || el.getAttribute('name') || '').trim();
    const cls = (el.className && el.className.toString) ? el.className.toString().split(/\s+/)[0] || '' : '';
    return (el.tagName.toLowerCase() + (cls ? '.' + cls.slice(0, 40) : '') + (t ? ' "' + t.slice(0, 24) + '"' : ''));
  };

  // 1. exactly one visible h1
  const h1s = [...document.querySelectorAll('h1')].filter((el) => visible(el));

  // 10. hit areas (the element's own box: padding counts, a parent's does not)
  const tap44 = [], tap32 = [];
  const tseen = new Set();
  document.querySelectorAll('button, a[href], [role=button], [role=tab], [role=menuitem], input:not([type=hidden]), select, textarea, summary').forEach((el) => {
    const r = visible(el);
    if (!r || r.bottom < 0 || r.top > vh * 3) return;
    const key = name(el);
    if (tseen.has(key)) return;
    tseen.add(key);
    const w = Math.round(r.width), h = Math.round(r.height);
    if (w < 44 || h < 44) tap44.push({ el: key, w, h });
    if (w < 32 || h < 32) tap32.push({ el: key, w, h });
  });

  // 5. text under 11 px (text nodes' parents), inputs under 16 px
  const smallText = [];
  const sseen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n, budget = 20000;
  while ((n = walker.nextNode()) && budget-- > 0) {
    if (!n.nodeValue || !n.nodeValue.trim()) continue;
    const el = n.parentElement;
    if (!el || sseen.has(el)) continue;
    sseen.add(el);
    const fs = parseFloat(getComputedStyle(el).fontSize);
    if (fs < 11 && visible(el)) smallText.push({ el: name(el), px: fs });
  }
  const zoomInputs = [];
  document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=range]), select, textarea, [contenteditable=""], [contenteditable=true]').forEach((el) => {
    if (!visible(el)) return;
    const fs = parseFloat(getComputedStyle(el).fontSize);
    if (fs < 16) zoomInputs.push({ el: name(el), px: fs });
  });

  // 3. a FIXED control reaching into the status-bar or home-indicator band.
  // ⚠️ Playwright cannot emulate safe-area insets: env(safe-area-inset-*) is 0 here, so a
  // bar that pads itself correctly still sits at y=0 in this browser. A control counts only
  // when NOTHING between it and its fixed container (both included) is styled by a rule
  // that names safe-area-inset: that is the bar that will sit under the clock on a phone.
  const safeSelectors = [];
  const collect = (rules) => {
    for (const rule of rules) {
      if (rule.cssRules && !rule.selectorText) { collect(rule.cssRules); continue; }
      if (rule.selectorText && /safe-area-inset/.test(rule.style && rule.style.cssText || '')) safeSelectors.push(rule.selectorText);
    }
  };
  for (const sheet of document.styleSheets) { try { collect(sheet.cssRules || []); } catch { /* cross-origin */ } }
  const padsForSafeArea = (el) => {
    if (/safe-area-inset/.test(el.getAttribute('style') || '')) return true;
    return safeSelectors.some((sel) => { try { return el.matches(sel); } catch { return false; } });
  };
  const bandTaps = [];
  document.querySelectorAll('button, a[href], [role=button], input, select, textarea').forEach((el) => {
    const r = visible(el);
    if (!r || r.bottom <= 0 || r.top >= vh) return;   // off screen (a skip link) is not in a band
    let p = el, fixed = false, safe = false;
    while (p && p !== document.body) {
      if (padsForSafeArea(p)) safe = true;
      const pos = getComputedStyle(p).position;
      if (pos === 'fixed' || pos === 'sticky') { fixed = true; break; }
      p = p.parentElement;
    }
    if (!fixed || safe) return;
    if (r.top < bands.top || r.bottom > vh - bands.bottom) bandTaps.push({ el: name(el), top: Math.round(r.top), bottom: Math.round(vh - r.bottom) });
  });

  // hover-only affordances: a :hover rule that REVEALS (opacity/visibility/display)
  // and is not inside @media (hover: hover) / (any-hover: hover) / (pointer: fine)
  const hoverOnly = [];
  const reveal = /(^|;)\s*(opacity\s*:\s*(1|0?\.[5-9])|visibility\s*:\s*visible|display\s*:\s*(?!none)[a-z-]+)/i;
  const walk = (rules, guarded) => {
    for (const rule of rules) {
      if (hoverOnly.length >= 40) return;
      if (rule.cssRules && rule.media) { walk(rule.cssRules, guarded || /hover\s*:\s*hover|pointer\s*:\s*fine/.test(rule.media.mediaText)); continue; }
      if (rule.cssRules && !rule.selectorText) { walk(rule.cssRules, guarded); continue; }
      if (guarded || !rule.selectorText || !/:hover/.test(rule.selectorText)) continue;
      if (!reveal.test(rule.style && rule.style.cssText || '')) continue;
      // only rules that match something on THIS page
      const target = rule.selectorText.split(',').map((s) => s.trim()).find((s) => /:hover/.test(s));
      // what the rule styles once hovered, as it stands now (not hovered): hidden
      // there means a touch user can never reach it
      const base = target.replace(/:hover/g, '');
      // ...and the thing a finger would have to hover must itself be on screen (the
      // desktop sidebar's hover rules do not count on a phone that never shows it)
      const hoverPart = target.split(':hover')[0].trim();
      let els, hosts;
      try {
        hosts = hoverPart ? [...document.querySelectorAll(hoverPart)].slice(0, 20) : [];
        els = base ? [...document.querySelectorAll(base)].slice(0, 20) : [];
      } catch { continue; }
      if (!hosts.some((h) => visible(h))) continue;
      const hidden = els.some((el) => {
        const cs = getComputedStyle(el);
        return +cs.opacity < 0.1 || cs.visibility === 'hidden' || cs.display === 'none';
      });
      if (hidden) hoverOnly.push({ rule: rule.selectorText.slice(0, 120) });
    }
  };
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; }
    if (rules) walk(rules, false);
  }

  // 11. OVERLAP: an on-screen control whose centre point is covered by something that is not part of it. Content that
  //     scrolls under fixed/sticky chrome (a header, the tab bar, a floating button) is by design and not counted.
  // 12. CLIPPED: a control whose box is cut by the screen (horizontally) or by an overflow hidden/clip ancestor, PER
  //     AXIS: a scroller ends the walk only on the axis it scrolls (the member can scroll that way), and the clips
  //     found below it still count. ⚰️ Until 2026-12-20 the first scrolling ancestor ended the walk for both axes and
  //     skipped the control, and every in-page control sits in `.main` (overflow-y: auto), so nothing in a page was
  //     ever measured: a planted 260 px button in a 120 px overflow-hidden box passed (run 50655528631). A control
  //     entirely outside its clipping box is not counted (an off-screen carousel slide), only a partly visible one.
  const overlapTaps = [], clippedControls = [];
  const oseen = new Set();
  // An open modal covers the page on purpose: then only the controls INSIDE it are tested for overlap.
  const modal = [...document.querySelectorAll('[aria-modal="true"], dialog[open]')].find((d) => visible(d)) || null;
  const scrollsAxis = (v) => v === 'auto' || v === 'scroll';
  const pinned = (node) => {
    for (let q = node; q && q !== document.documentElement; q = q.parentElement) {
      const pos = getComputedStyle(q).position;
      if (pos === 'fixed' || pos === 'sticky') return q;
    }
    return null;
  };
  document.querySelectorAll('button, a[href], [role=button], [role=tab], [role=menuitem], input:not([type=hidden]), select, textarea, summary').forEach((el) => {
    const r = visible(el);
    if (!r || r.width < 2 || r.height < 2) return;
    const key = name(el);
    if (oseen.has(key)) return;
    oseen.add(key);
    let left = r.left, right = r.right, top = r.top, bottom = r.bottom, xOpen = true, yOpen = true, hScroll = false;
    // inView: the control is wholly inside EVERY overflow ancestor, scrollers included (what overlap needs: a
    // control scrolled below <main>'s fold sits under the in-flow AppTabBar and is reached by scrolling, not hidden)
    let inView = true;
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
      const pr = p.getBoundingClientRect();
      if (r.left < pr.left - 1 || r.right > pr.right + 1 || r.top < pr.top - 1 || r.bottom > pr.bottom + 1) inView = false;
      if (!xOpen && !yOpen) continue;
      if (xOpen) {
        // overflow-x computes to auto when only overflow-y was set: it scrolls sideways only if there is something to
        if (scrollsAxis(cs.overflowX) && p.scrollWidth > p.clientWidth + 1) { xOpen = false; hScroll = true; }
        else if (cs.overflowX !== 'visible') { left = Math.max(left, pr.left); right = Math.min(right, pr.right); }
      }
      if (yOpen) {
        if (scrollsAxis(cs.overflowY)) yOpen = false;
        else if (cs.overflowY !== 'visible') { top = Math.max(top, pr.top); bottom = Math.min(bottom, pr.bottom); }
      }
    }
    if (!hScroll) { left = Math.max(left, 0); right = Math.min(right, vw); }
    const vwid = right - left, vhgt = bottom - top;
    if (vwid > 0 && vhgt > 0 && (vwid < r.width - 2 || vhgt < r.height * 0.5)) {
      clippedControls.push({ el: key, shown: Math.round(vwid) + 'x' + Math.round(vhgt), w: Math.round(r.width), h: Math.round(r.height) });
    }
    // overlap: only for a control fully on the first screen (no scrolling needed to test it), that takes taps at
    // all (pointer-events: none = a face drawn over a real touch surface, e.g. the joystick knob over its pad), and
    // that is not behind an open modal
    if (r.top < 0 || r.left < 0 || r.bottom > vh || r.right > vw || !inView) return;
    if (getComputedStyle(el).pointerEvents === 'none') return;
    if (modal && !modal.contains(el)) return;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    if (!hit || hit === el || el.contains(hit) || hit.contains(el)) return;
    const lbl = hit.closest('label');
    if (lbl && (lbl.contains(el) || (el.id && lbl.htmlFor === el.id))) return;
    const chrome = pinned(hit);
    if (chrome && !chrome.contains(el)) return;
    overlapTaps.push({ el: key, under: name(hit) });
  });

  // 13. PAGE SCROLLER OVERFLOW: how far a visible <main> can pan sideways (hidden/clip cannot pan, so it is 0 there).
  let pageScrollX = 0;
  document.querySelectorAll('main').forEach((mn) => {
    if (!visible(mn)) return;
    const ox = getComputedStyle(mn).overflowX;
    if (ox === 'hidden' || ox === 'clip') return;
    pageScrollX = Math.max(pageScrollX, mn.scrollWidth - mn.clientWidth);
  });

  return {
    pageScrollX: pageScrollX,
    overlapTaps: overlapTaps.length, overlapTapsList: overlapTaps.slice(0, 10),
    clippedControls: clippedControls.length, clippedControlsList: clippedControls.slice(0, 10),
    h1Count: h1s.length,
    h1Problems: h1s.length === 1 ? 0 : 1,
    tapLt44: tap44.length, tapLt44List: tap44.slice(0, 15),
    tapLt32: tap32.length, tapLt32List: tap32.slice(0, 15),
    textLt11: smallText.length, textLt11List: smallText.slice(0, 10),
    zoomInputs: zoomInputs.length, zoomInputsList: zoomInputs.slice(0, 10),
    bandTaps: bandTaps.length, bandTapsList: bandTaps.slice(0, 10),
    hoverOnly: hoverOnly.length, hoverOnlyList: hoverOnly.slice(0, 10),
  };
}
"""

# axe-core, run in the page after the gate probe. WCAG 2 A/AA only (the bar in
# app-design-language.md section 7); serious and critical impacts are counted.
AXE_RUN_JS = r"""
async () => {
  const r = await window.axe.run(document, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] },
    resultTypes: ['violations'],
  });
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length,
                   targets: v.nodes.slice(0, 3).map((x) => String(x.target).slice(0, 100)) }));
}
"""


def ratchet(results, baseline):
    """Compare a run's gate counts with the stored baseline.

    Returns (regressions, unmeasured, improved): lists of strings. Pure, so the
    rail needs no browser. A row the baseline does not know is judged against 0
    only for HARD_FAIL metrics; any other metric on a NEW row is recorded, never
    failed (a new route starts at whatever it measures, and the next baseline
    update records it). A metric the baseline holds but the run did not measure is
    `unmeasured`, which fails: a probe that stopped counting must not pass.
    """
    regressions, unmeasured, improved = [], [], []
    for r in results:
        if r.get("error") or r.get("measurementInvalid"):
            continue
        key = f"{r['route']}|{r['viewport']}"
        base = (baseline or {}).get(key)
        for m in GATE_METRICS:
            have = r.get(m)
            if have is None:
                if base is not None and m in base:
                    unmeasured.append(f"{key}: {m} was not measured (baseline {base[m]})")
                continue
            if m in HARD_FAIL and have > 0:
                regressions.append(f"{key}: {m} = {have} ({GATE_METRICS[m]})")
                continue
            if base is None or m not in base:
                continue
            if have > base[m] + (0 if m in HARD_FAIL else max(NOISE_ABS, -(-base[m] * NOISE_REL // 1))):
                regressions.append(f"{key}: {m} {base[m]} -> {have} ({GATE_METRICS[m]})")
            elif have < base[m]:
                improved.append(f"{key}: {m} {base[m]} -> {have}")
    return regressions, unmeasured, improved


def baseline_from(results):
    """The baseline a run would write: every measured gate count per route|viewport."""
    out = {}
    for r in results:
        if r.get("error") or r.get("measurementInvalid"):
            continue
        row = {m: r[m] for m in GATE_METRICS if r.get(m) is not None}
        if row:
            out[f"{r['route']}|{r['viewport']}"] = row
    return dict(sorted(out.items()))


def validate_route(route):
    """Reject a route that cannot possibly be an app path, BEFORE browsing.

    ⛔ WAVE J SHIPPED THREE CLEAN AUDITS OF PAGES THAT WERE NOT THE TARGET.
    Two of them died right here, in the argument, and the third was the
    consequence:

      1. Git Bash / MSYS rewrote `--routes /journal` into
         `C:/Program Files/Git/journal` before Python ever saw it. The tool
         dutifully browsed `<base>C:/Program Files/Git/journal`.
      2. `--routes /journal,/journal/notebook` is ONE element to an
         `nargs="*"` argument, so the literal string `/journal,/journal/notebook`
         was requested as a single path.
      3. Both landed on the SPA catch-all, which has no horizontal overflow
         and no small tap targets, and were reported as `ok  overflowX=0
         small=0`.

    A vacuous PASS is worse than a failure: it is a claim of safety that was
    never measured. Returns an error string, or None when the route is
    plausible. This is a PURE function so it can be tested without a browser.
    """
    if not isinstance(route, str) or not route.strip():
        return "empty route"
    r = route.strip()
    if not r.startswith("/"):
        return (f"route must start with '/' (got {r!r}) — on Git Bash/MSYS a "
                f"leading-slash argument is rewritten to a Windows path; use "
                f"MSYS_NO_PATHCONV=1, PowerShell, or '//journal'")
    if re.match(r"^/[A-Za-z]:[\\/]", r) or "\\" in r:
        return (f"route looks like a filesystem path, not a URL path ({r!r}) — "
                f"shell path rewriting")
    if "," in r:
        return (f"route contains a comma ({r!r}) — --routes takes SPACE-separated "
                f"values; a comma-separated list is read as one literal route")
    if r.startswith("//"):
        return f"route has a protocol-relative prefix ({r!r})"
    return None


def check_reached(route, probe):
    """Cross-check what we MEASURED against what we ASKED for.

    Returns an error string, or None when the probe plausibly describes the
    requested page. Pure, for the same reason as validate_route.
    """
    if not probe:
        return "no probe data"
    expected = route.split("?", 1)[0].split("#", 1)[0].rstrip("/") or "/"
    actual = (probe.get("pathname") or "").rstrip("/") or "/"
    if probe.get("notFound"):
        return f"landed on the 404 surface (final path {actual!r})"
    if actual != expected:
        # A redirect away is not necessarily a bug in the app, but it IS a bug
        # in the audit: the numbers describe a different page than the row
        # claims. Report the final URL so the reader can tell which.
        return f"route not reached: asked {expected!r}, measured {actual!r}"
    if probe.get("rootChildren", 0) < 1:
        return "SPA shell never mounted (#root has no children)"
    if probe.get("bodyTextLen", 0) < 20:
        return f"page rendered essentially nothing (bodyTextLen={probe.get('bodyTextLen')})"
    return None


_INTRO_SEL = '[role="dialog"][aria-label="Welcome"]'


def _dismiss_intro(page):
    """Dismiss the cinematic intro so we screenshot the real page.

    ⛔ THIS SILENTLY PRODUCED A CLEAN AUDIT OF THE INTRO ITSELF. The runner sets
    `reduced_motion="reduce"`, which makes IntroAnimation render its
    reduced-motion branch — and that branch has NO Skip button (it dismisses via
    `onClick` on the overlay). The docstring here claimed a click fallback;
    the code only ever tried the Skip button and Escape, neither of which
    exists on that branch. Both quietly failed, the overlay stayed up, and
    /calendar scored `overflowX=0 small=0` on a page showing "Welcome, Local."

    So: try all three, then VERIFY the overlay is gone and raise if it isn't. A
    layout audit of a page that never rendered is worse than no audit — it
    reports safety it did not measure.
    """
    for attempt in (
        lambda: page.click('[aria-label="Skip intro"]', timeout=1000),
        lambda: page.click(_INTRO_SEL, timeout=1000),      # reduced-motion branch
        lambda: page.keyboard.press("Escape"),
    ):
        try:
            attempt()
            page.wait_for_timeout(300)
        except Exception:  # noqa: BLE001
            continue
        if page.query_selector(_INTRO_SEL) is None:
            return

    # Last resort: the reduced-motion fade is ~1.6s and self-finishes.
    try:
        page.wait_for_selector(_INTRO_SEL, state="detached", timeout=12000)
        return
    except Exception:  # noqa: BLE001
        pass

    raise RuntimeError(
        "intro overlay still present — refusing to audit it as if it were the page")


def slug(route: str) -> str:
    s = route.strip("/").replace("/", "_") or "root"
    return re.sub(r"[^a-z0-9_]+", "-", s.lower())


def do_login(page, base: str) -> bool:
    # ⛔ FALLS BACK TO THE SMOKE ACCOUNT, and that is the point rather than a
    # convenience: `smoke@uctintelligence.internal` is the ONLY account any
    # automated tool may sign in as on production, and this harness against
    # `--base https://uctintelligence.com` is exactly such a tool. Before this
    # fallback existed the documented production path needed a SECOND
    # credential nobody had provisioned, so the tool could only ever run
    # against a local backend — which is why the tablet tier went unmeasured
    # on the deployed build. MOBILE_AUDIT_* still wins when set, for a local
    # run against a throwaway account.
    # ⚠️ The password is read from the environment and POSTed to the login
    # endpoint. It never touches a form field, a log line or a file.
    email = os.environ.get("MOBILE_AUDIT_EMAIL") or os.environ.get("SMOKE_EMAIL")
    pw = os.environ.get("MOBILE_AUDIT_PASSWORD") or os.environ.get("SMOKE_PASSWORD")
    if not email or not pw:
        print(
            "  ! --auth requested but no credentials in the environment.\n"
            "    Set MOBILE_AUDIT_EMAIL / MOBILE_AUDIT_PASSWORD for a local run,\n"
            "    or SMOKE_EMAIL / SMOKE_PASSWORD to audit production as the smoke\n"
            "    account. On Windows `setx` writes to the user environment, which an\n"
            "    already-open shell does NOT inherit — open a new one.",
            file=sys.stderr,
        )
        return False
    # POST the login via the context's request API — the Set-Cookie persists
    # into the browser context's cookie jar, so subsequent navigations are
    # authenticated. Far more robust than driving the form past the intro overlay.
    # tools/synthetic_session.py signs this session OUT when the run ends, however it ends
    # (and refuses a non-synthetic address on any base but loopback).
    try:
        from tools import synthetic_session as S  # noqa: PLC0415 — package import
    except ImportError:
        import synthetic_session as S  # noqa: PLC0415 — script import (tools/ on sys.path)
    try:
        resp = S.sign_in_playwright(page, base, credentials=(email, pw)).response
        if not resp.ok:
            print(f"  ! login HTTP {resp.status}", file=sys.stderr)
            return False
        body = resp.json()
        print(f"  [ok] logged in as {body.get('user', {}).get('email')} (plan={body.get('plan')})")
        return True
    except Exception as e:  # noqa: BLE001
        print(f"  ! login failed: {e}", file=sys.stderr)
        return False


def main():
    global OUT_DIR
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default=os.environ.get("MOBILE_AUDIT_BASE", "http://localhost:8000"))
    ap.add_argument("--auth", action="store_true", help="log in before visiting protected routes")
    ap.add_argument("--routes", nargs="*", help="explicit route list (overrides defaults)")
    ap.add_argument("--viewport", nargs="+", choices=list(VIEWPORTS),
                    help="one or more viewports (default: all but desktop1440)")
    ap.add_argument("--settle", type=float, default=2.5, help="seconds to wait after load")
    ap.add_argument("--engine", choices=("chromium", "webkit"), default="chromium",
                    help="browser engine; webkit = the iPhone/iPad engine (Playwright's current WebKit, "
                         "NOT old iOS: iteratorGlobalFloor.test.js still owns the old-engine floor)")
    ap.add_argument("--storage-state", metavar="PATH",
                    help="a Playwright storageState JSON (cookies) to start every context signed in; "
                         "used instead of --auth's login")
    ap.add_argument("--gate", action="store_true", help="run the mobile quality-gate probe (see the module doc)")
    ap.add_argument("--axe", metavar="AXE_JS", help="path to axe.min.js: also run axe-core WCAG 2 A/AA")
    ap.add_argument("--baseline", metavar="JSON", help="ratchet the gate counts against this file (exit 1 on growth)")
    ap.add_argument("--write-baseline", metavar="JSON", help="write this run's gate counts as the new baseline")
    ap.add_argument("--out", metavar="DIR", help=f"output folder (default {OUT_DIR})")
    args = ap.parse_args()

    if args.out:
        OUT_DIR = Path(args.out).resolve()
    base = args.base.rstrip("/")
    if args.viewport:
        viewports = {v: VIEWPORTS[v] for v in args.viewport}
    else:
        viewports = {k: v for k, v in VIEWPORTS.items() if k != "desktop1440"}
    axe_src = Path(args.axe).read_text(encoding="utf-8") if args.axe else None
    if args.storage_state and not Path(args.storage_state).is_file():
        print(f"REFUSING TO RUN -- --storage-state {args.storage_state} does not exist", file=sys.stderr)
        return 2

    if args.routes:
        routes = args.routes
    elif args.auth or args.storage_state:
        routes = PUBLIC_ROUTES + PROTECTED_ROUTES
    else:
        routes = PUBLIC_ROUTES

    # Fail on a malformed route BEFORE launching a browser — the two Wave J
    # vacuous passes were both decided here, in the argument, long before any
    # page loaded. Exiting non-zero with the reason is the whole point: the
    # old behaviour was to browse the nonsense and report it clean.
    route_errors = [(r, validate_route(r)) for r in routes]
    route_errors = [(r, e) for r, e in route_errors if e]
    if route_errors:
        print("REFUSING TO RUN — malformed --routes:")
        for r, e in route_errors:
            print(f"  {r!r}: {e}")
        return 2

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    report = {"base": base, "results": []}

    with sync_playwright() as p:
        if args.engine == "webkit":
            browser = p.webkit.launch()
        else:
            browser = p.chromium.launch(executable_path=os.environ.get("PW_CHROME") or None)
        errors = []

        def new_ctx(vp):
            ua = vp.get("userAgent")
            if args.engine == "webkit" and vp.get("isMobile", True) and vp["width"] < 641 and not ua:
                # Playwright's WebKit says "Macintosh" by default. A phone run must look like an
                # iPhone to the page (iPadOS Safari really does send the Macintosh string, so the
                # tablet keeps it).
                ua = IPHONE_UA
            c = browser.new_context(
                viewport={"width": vp["width"], "height": vp["height"]},
                device_scale_factor=vp.get("deviceScaleFactor", 2),
                is_mobile=vp.get("isMobile", True),
                has_touch=vp.get("hasTouch", True),
                user_agent=ua,
                reduced_motion="reduce",  # shortens the cinematic intro overlay
                storage_state=args.storage_state or None,
            )
            if vp.get("app"):
                # The iPad app sizes audit what the APP draws: the shell's bridge before any page script (as
                # tools/visual_regression.py does). Until 2026-12-20 this was declared above and never installed,
                # so ipadApp rows measured the iPad BROWSER's desktop UI.
                c.add_init_script(NATIVE_APP_MOCK)
            return c

        def new_page(c):
            pg = c.new_page()
            pg.on("pageerror", lambda e: errors.append(str(e)[:200]))
            return pg

        for vp_name, vp in viewports.items():
            (OUT_DIR / vp_name).mkdir(exist_ok=True)
            ctx = new_ctx(vp)
            page = new_page(ctx)

            if args.auth and not args.storage_state:
                do_login(page, base)

            for route in routes:
                url = f"{base}{route}"
                entry = {"viewport": vp_name, "route": route}
                leave_page(page)
                errors.clear()
                try:
                    # Streaming pages (charts, options-flow) never reach
                    # networkidle — use domcontentloaded and lean on the settle.
                    try:
                        page.goto(url, wait_until="domcontentloaded", timeout=30000)
                    except Exception:  # noqa: BLE001
                        pass  # partial load is fine; we still probe + screenshot
                    _dismiss_intro(page)
                    page.wait_for_timeout(int(args.settle * 1000))
                    probe = page.evaluate(PROBE_JS)
                    # Validity guard: a touch-intent context (isMobile) must
                    # still MEASURE as coarse-pointer, or the page rendered its
                    # desktop branches and the numbers describe a UI no touch
                    # user sees. Chromium drops the touch/pointer emulation
                    # override on a renderer swap and — with this pinned
                    # browser build — a same-page re-goto does NOT restore it
                    # (measured 2026-09-02: 24 of 28 tablet routes went
                    # fine-pointer mid-sweep and stayed there). A FRESH PAGE
                    # re-applies the context's emulation; if even that fails,
                    # a fresh context (+ re-login) is the last resort. Only
                    # after both is the row marked INVALID instead of being
                    # reported as findings.
                    if vp.get("isMobile", True) and not probe.get("pointerCoarse"):
                        def _remeasure(pg):
                            try:
                                pg.goto(url, wait_until="domcontentloaded", timeout=30000)
                            except Exception:  # noqa: BLE001
                                pass
                            _dismiss_intro(pg)
                            pg.wait_for_timeout(int(args.settle * 1000))
                            return pg.evaluate(PROBE_JS)

                        try:
                            page.close()
                        except Exception:  # noqa: BLE001
                            pass
                        page = new_page(ctx)
                        probe = _remeasure(page)
                        if not probe.get("pointerCoarse"):
                            try:
                                ctx.close()
                            except Exception:  # noqa: BLE001
                                pass
                            ctx = new_ctx(vp)
                            page = new_page(ctx)
                            if args.auth and not args.storage_state:
                                do_login(page, base)
                            probe = _remeasure(page)
                        if not probe.get("pointerCoarse"):
                            entry["measurementInvalid"] = (
                                "pointer emulation lost — coarse=false in a "
                                "touch context; findings describe the desktop UI"
                            )
                    # Did we actually land on the page this row claims? This
                    # is the check whose absence let Wave J report three clean
                    # audits of a 404. It runs AFTER the pointer-emulation
                    # guard because both invalidate the same row, and the
                    # reached-page failure is the more fundamental one.
                    reach_err = check_reached(route, probe)
                    if reach_err and not entry.get("measurementInvalid"):
                        entry["measurementInvalid"] = reach_err
                    if args.gate and not entry.get("measurementInvalid"):
                        try:
                            entry["quietMs"] = page.evaluate(QUIET_JS, [QUIET_MS, QUIET_MAX_MS])
                        except Exception:  # noqa: BLE001
                            pass
                        entry.update(page.evaluate(GATE_JS, {"top": SAFE_AREA_TOP_PX,
                                                             "bottom": SAFE_AREA_BOTTOM_PX}))
                        real = [e for e in errors if not is_aborted_same_origin_load(e, base)]
                        entry["pageErrors"] = len(real)
                        entry["pageErrorsList"] = list(real[:5])
                        entry["pageErrorsIgnored"] = len(errors) - len(real)
                        if axe_src:
                            if not page.evaluate("() => !!window.axe"):
                                page.add_script_tag(content=axe_src)
                            violations = page.evaluate(AXE_RUN_JS)
                            entry["axeViolations"] = len(violations)
                            entry["axeList"] = violations[:10]
                    shot = OUT_DIR / vp_name / f"{slug(route)}.png"
                    page.screenshot(path=str(shot), full_page=True)
                    entry.update(probe)
                    entry["screenshot"] = str(shot.relative_to(OUT_DIR.parent))
                    flag = "OVERFLOW" if probe["overflowX"] > 2 else "ok"
                    if entry.get("measurementInvalid"):
                        flag = "INVALID"
                    # Vertical budget: /dashboard must fit one viewport.
                    # Baseline measured 2026-08-30: 5.5 screens at 2133x1050,
                    # 6.9 at 1277x1000. Target after Phase 3: <= 1.05.
                    # Three states MUST stay distinguishable in report.json:
                    # absent heightFlag = not budgeted; "ok" = checked and
                    # passed; "OVER_BUDGET" = checked and failed. A budgeted
                    # route therefore ALWAYS writes heightFlag, pass or fail —
                    # never only on the failure branch, or "checked, passed"
                    # and "never looked" become the same (missing) key.
                    budget = HEIGHT_BUDGETS.get((route, vp_name))
                    if budget is None:
                        hflag = "n/a"  # console-only; not budgeted, no entry key
                    else:
                        screens_val = probe.get("screens")
                        if screens_val is None:
                            # viewportHeight was <=0 in the probe — a real
                            # failure to measure, not a silent "ok".
                            hflag = "NO_HEIGHT_DATA"
                        elif screens_val > budget:
                            hflag = "OVER_BUDGET"
                        else:
                            hflag = "ok"
                        entry["heightFlag"] = hflag
                    # ONE line per route/viewport. The height columns were added
                    # as a second print(), which repeated the route and flag and
                    # made the report twice as long to read for no new fact.
                    print(f"[{vp_name:8}] {route:24} {flag:9} {hflag:12} "
                          f"screens={probe.get('screens')}  "
                          f"overflowX={probe['overflowX']:>4}  small={probe['smallCount']}"
                          + ("  " + " ".join(f"{m}={entry[m]}" for m in GATE_METRICS
                                             if m != "overflowX" and m in entry) if args.gate else ""))
                except Exception as e:  # noqa: BLE001
                    entry["error"] = str(e)
                    print(f"[{vp_name:8}] {route:24} ERROR {e}", file=sys.stderr)
                report["results"].append(entry)

            ctx.close()
        browser.close()

    (OUT_DIR / "report.json").write_text(json.dumps(report, indent=2))
    _write_md(report)
    n_over = sum(1 for r in report["results"] if r.get("overflowX", 0) > 2)
    n_invalid = sum(1 for r in report["results"] if r.get("measurementInvalid"))
    invalid_note = (
        f" !! {n_invalid} INVALID measurement(s) -- each row's reason is in report.md; "
        f"those rows measured SOMETHING ELSE and are not results."
        if n_invalid else ""
    )
    print(f"\nDone. {n_over} page/viewport combos with horizontal overflow."
          f"{invalid_note} Report + screenshots in {OUT_DIR}")

    # AN INVALID AUDIT IS NOT A PASS (directive 131). Wave J read
    # "Done. 0 page/viewport combos with horizontal overflow" off a run
    # that had measured a 404 three times. Exit non-zero so a caller --
    # a human skimming, or CI -- cannot mistake an unmeasured page for a
    # clean one.
    rc = 1 if n_invalid else 0
    if args.gate:
        if args.write_baseline:
            Path(args.write_baseline).parent.mkdir(parents=True, exist_ok=True)
            Path(args.write_baseline).write_text(
                json.dumps(baseline_from(report["results"]), indent=1, sort_keys=True) + "\n", encoding="utf-8")
            print(f"baseline written: {args.write_baseline}")
        baseline = None
        if args.baseline:
            bp = Path(args.baseline)
            if bp.is_file():
                baseline = json.loads(bp.read_text(encoding="utf-8"))
            else:
                print(f"(no baseline at {bp}: counts recorded, not ratcheted; hard failures still fail)")
        regressions, unmeasured, improved = ratchet(report["results"], baseline)
        for line in improved:
            print(f"  improved: {line}")
        for line in unmeasured + regressions:
            print(f"  REGRESSION: {line}")
        (OUT_DIR / "gate.json").write_text(json.dumps(
            {"regressions": regressions, "unmeasured": unmeasured, "improved": improved}, indent=1), encoding="utf-8")
        if regressions or unmeasured:
            rc = 1
        print(f"Gate: {len(regressions)} regression(s), {len(unmeasured)} unmeasured, {len(improved)} improved.")
    return rc


def _write_md(report):
    lines = [f"# Mobile audit — {report['base']}", ""]
    by_route = {}
    for r in report["results"]:
        by_route.setdefault(r["route"], []).append(r)
    for route, entries in by_route.items():
        lines.append(f"## `{route}`")
        for e in entries:
            if e.get("error"):
                lines.append(f"- **{e['viewport']}**: ERROR {e['error']}")
                continue
            ov = e.get("overflowX", 0)
            tag = "🔴 OVERFLOW" if ov > 2 else "🟢 ok"
            if e.get("measurementInvalid"):
                tag = "⚠️ INVALID — " + e["measurementInvalid"]
            lines.append(f"- **{e['viewport']}** {tag} (overflowX={ov}px, small-targets={e.get('smallCount', 0)}) — `{e.get('screenshot','')}`")
            for o in e.get("offenders", [])[:6]:
                lines.append(f"    - overflow: `<{o['tag']} class=\"{o['cls']}\">` right={o['right']} w={o['width']}")
            # The sub-44px list was COLLECTED and then thrown away — the report
            # showed only a count, which names nothing and so fixes nothing.
            for t in e.get("smallTargets", [])[:10]:
                lines.append(f"    - small-target: `{t['label']}` {t['w']}x{t['h']}px")
            if "h1Count" in e:  # --gate
                gate = ", ".join(f"{m}={e[m]}" for m in GATE_METRICS if m in e)
                lines.append(f"    - gate: {gate} (h1 count {e['h1Count']})")
                for key, label in (("tapLt32List", "tap<32"), ("textLt11List", "text<11"),
                                   ("zoomInputsList", "input<16"), ("bandTapsList", "in-band"),
                                   ("hoverOnlyList", "hover-only"), ("pageErrorsList", "page error"),
                                   ("axeList", "axe")):
                    for item in e.get(key, [])[:6]:
                        lines.append(f"    - {label}: `{json.dumps(item, ensure_ascii=False)[:160]}`")
        lines.append("")
    (OUT_DIR / "report.md").write_text("\n".join(lines), encoding="utf-8")


if __name__ == "__main__":
    sys.exit(main())
