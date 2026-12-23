"""Phone performance budgets: bytes before a phone can paint, and a WebKit route-switch smoke (lane E, 2026-12).

Budgets live in `docs/test-data/phone-perf-budgets.json`, EDITED BY HAND (a budget that follows
the measurement is not a budget). Raising a line is the owner's call, as for the Notebook
budget (CLAUDE.md, "First-open bytes are a budget").

1. BYTES (`--dist app/dist`). Gzip bytes of JavaScript, the size a phone on cellular actually
   downloads, from Vite's build manifest (`build.manifest: true`):
     * `entry`: the static import closure of index.html (every page pays it);
     * each route: the static import closure of the route's lazy root(s) MINUS the entry
       closure (what tapping into that route adds);
     * `always_mounted`: the static closure of the lazy chunks the app SHELL mounts on every
       page (the voice layer, the command palette, the bar-pack client...) MINUS the entry
       closure. They are neither the entry nor a route, so until 2026-12-22 no line counted
       them: the voice layer came to carry the chart engine through one hook, 759 KB compressed
       on every page, and nothing moved (QA pass 4, #5818). Only what such a chunk imports
       STATICALLY counts; what it lazy-loads later is on demand, which is the fix, not the cost.
   The chunk list is derived from the import graph on every run, never typed
   (`tools/notebook_perf_budgets.py` owns that walk; this file reuses it). A root the manifest
   does not know is exit 3: a budget that measured nothing did not pass.

2. ROUTE SWITCH (`--base URL --auth`). WebKit at iPhone size, signed in: from the first route,
   each listed route is opened IN-APP (history.pushState + popstate, what a tab or link tap does)
   and timed from the switch to the end of DOM activity (no mutation for QUIET_MS, which is then
   subtracted), three rounds, median reported. On a shared CI runner this is a SMOKE with a wide
   line, not a speed proof: it catches a route that started loading something huge or stalls,
   never a 10 ms change. Real phone numbers come from the perf beacon (`client: ios`).

3. FIRST TAB TAP (`--base URL --auth`, ADVISORY, no budget line): the way a member meets the tab bar. A fresh page
   on /today (the phone home), 3 s to read it, then each tab button is pressed like a finger does it (pointerdown +
   touchstart, ~90 ms, click) and timed from the click to the end of DOM activity, like 2. It also records whether
   the page's empty loading box (`#main-content [aria-busy="true"]`, the route Suspense fallback) appeared: the
   "empty box" of ROUND-3's device check 5. One fresh page per tab, so each tap is that tab's FIRST.

Exit: 0 within budget, 1 over budget (named, with both numbers), 3 unevaluable.
"""
from __future__ import annotations

import argparse
import gzip
import importlib.util
import json
import statistics
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
BUDGETS = REPO / "docs" / "test-data" / "phone-perf-budgets.json"
QUIET_MS = 400
MAX_WAIT_MS = 15000


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(f"{name}.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


nb = _load("notebook_perf_budgets")


def gz_bytes(path: Path) -> int:
    return len(gzip.compress(path.read_bytes(), compresslevel=9))


def js_gz(manifest: dict, dist: Path, keys) -> tuple[int, int]:
    raw = gz = 0
    for k in keys:
        f = manifest[k]["file"]
        if not f.endswith(".js"):
            continue
        p = dist / f
        if not p.is_file():
            raise nb.Unevaluable(f"manifest names {f} but it is not in {dist}: a stale or partial build")
        raw += p.stat().st_size
        gz += gz_bytes(p)
    return raw, gz


def resolve_roots(manifest: dict, roots: list[str]) -> list[str]:
    """A root is a manifest key (`src/pages/X.jsx`). A module that is ALSO imported statically
    somewhere is folded into a shared chunk whose key is `_X-<hash>.js` with `name: "X"`; then
    the one chunk of that name is used. None or two of that name is unevaluable, never a guess."""
    out = []
    for r in roots:
        if r in manifest:
            out.append(r)
            continue
        stem = Path(r).stem
        named = [k for k, v in manifest.items() if v.get("name") == stem and v.get("file", "").endswith(".js")]
        if len(named) != 1:
            raise nb.Unevaluable(f"route root {r} is not in the manifest and {len(named)} chunk(s) are named "
                                 f"{stem!r}: renamed or moved? Fix the roots in the budget file")
        out.append(named[0])
    return out


def measure_bytes(budgets: dict, dist: Path) -> dict:
    manifest = nb.load_manifest(dist)
    entry_keys = set(nb.static_closure(manifest, [nb.ENTRY]))
    raw, gz = js_gz(manifest, dist, entry_keys)
    out = {"entry": {"raw": raw, "gz": gz}, "routes": {}}
    am = budgets.get("always_mounted")
    if am is not None:
        roots = resolve_roots(manifest, am.get("roots") or [])
        if not roots:
            raise nb.Unevaluable("always_mounted has no roots: a budget that measured nothing did not pass")
        keys = set(nb.static_closure(manifest, roots)) - entry_keys
        a_raw, a_gz = js_gz(manifest, dist, keys)
        per_root = sorted(((js_gz(manifest, dist, set(nb.static_closure(manifest, [r])) - entry_keys)[1], r) for r in roots),
                          reverse=True)
        out["always_mounted"] = {"raw": a_raw, "gz": a_gz, "chunks": len(keys), "roots": len(roots),
                                 "largest": [[g, r] for g, r in per_root[:3]]}
    for route, spec in budgets.get("routes", {}).items():
        keys = set(nb.static_closure(manifest, resolve_roots(manifest, spec["roots"]))) - entry_keys
        r_raw, r_gz = js_gz(manifest, dist, keys)
        out["routes"][route] = {"raw": r_raw, "gz": r_gz, "chunks": len(keys)}
    return out


def check_bytes(budgets: dict, measured: dict) -> list[str]:
    breaches = []
    e = budgets.get("entry") or {}
    if "max_gz" not in e:
        raise nb.Unevaluable("budget file has no entry.max_gz")
    if measured["entry"]["gz"] > e["max_gz"]:
        breaches.append(f"entry: {measured['entry']['gz']:,} B gz > max {e['max_gz']:,} B")
    am = budgets.get("always_mounted")
    if am is None or "max_gz" not in am:
        raise nb.Unevaluable("budget file has no always_mounted.max_gz (the lazy chunks the shell mounts on every page)")
    have_am = measured.get("always_mounted")
    if have_am is None:
        breaches.append("always mounted: not measured")
    elif have_am["gz"] > am["max_gz"]:
        top = ", ".join(f"{r} {g:,} B" for g, r in have_am["largest"])
        breaches.append(f"always mounted: {have_am['gz']:,} B gz > max {am['max_gz']:,} B (largest: {top})")
    for route, spec in budgets.get("routes", {}).items():
        have = measured["routes"].get(route)
        if have is None:
            breaches.append(f"{route}: not measured")
        elif "max_gz" in spec and have["gz"] > spec["max_gz"]:
            breaches.append(f"{route}: {have['gz']:,} B gz > max {spec['max_gz']:,} B")
    return breaches


SWITCH_JS = r"""
async ([path, quiet, maxWait]) => {
  const t0 = performance.now();
  let last = t0;
  const mo = new MutationObserver(() => { last = performance.now(); });
  mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  await new Promise((resolve) => {
    const tick = () => {
      const now = performance.now();
      if ((now - last >= quiet && location.pathname === path) || now - t0 > maxWait) return resolve();
      setTimeout(tick, 50);
    };
    setTimeout(tick, 50);
  });
  mo.disconnect();
  return { ms: Math.round(last - t0), path: location.pathname, timedOut: performance.now() - t0 > maxWait };
}
"""


def measure_switches(budgets: dict, base: str, auth: bool, storage_state: str | None, rounds: int) -> dict:
    from playwright.sync_api import sync_playwright

    ma = _load("mobile_audit")
    sw = budgets["switch"]
    routes = sw["routes"]
    samples: dict[str, list[int]] = {r: [] for r in routes[1:]}
    problems: list[str] = []
    with sync_playwright() as p:
        browser = p.webkit.launch()
        vp = ma.VIEWPORTS["phone390"]
        ctx = browser.new_context(viewport={"width": vp["width"], "height": vp["height"]},
                                  device_scale_factor=3, is_mobile=True, has_touch=True,
                                  user_agent=ma.IPHONE_UA, reduced_motion="reduce",
                                  storage_state=storage_state or None)
        page = ctx.new_page()
        if auth and not storage_state:
            ma.do_login(page, base)
        page.goto(base + routes[0], wait_until="domcontentloaded", timeout=30000)
        ma._dismiss_intro(page)
        page.wait_for_timeout(3000)
        for _ in range(rounds):
            for r in routes[1:] + routes[:1]:
                res = page.evaluate(SWITCH_JS, [r, QUIET_MS, MAX_WAIT_MS])
                if res["path"] != r:
                    problems.append(f"{r}: the switch landed on {res['path']}")
                elif res["timedOut"]:
                    problems.append(f"{r}: still changing after {MAX_WAIT_MS} ms")
                if r in samples:
                    samples[r].append(res["ms"])
        browser.close()
    return {"samples": samples, "median": {r: int(statistics.median(v)) for r, v in samples.items() if v},
            "problems": problems}


TAP_JS = r"""
async ([sel, prefix, quiet, maxWait, holdMs]) => {
  const btn = document.querySelector(sel);
  if (!btn) return { absent: true };
  let blank = false;
  const isBlank = () => !!document.querySelector('#main-content [aria-busy="true"]');
  let last = performance.now();
  const mo = new MutationObserver(() => { last = performance.now(); if (!blank && isBlank()) blank = true; });
  mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  const opts = { bubbles: true, cancelable: true, composed: true };
  try { btn.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerType: 'touch', isPrimary: true })); } catch (e) {}
  try { btn.dispatchEvent(new TouchEvent('touchstart', opts)); } catch (e) { btn.dispatchEvent(new Event('touchstart', opts)); }
  await new Promise((r) => setTimeout(r, holdMs));
  const t0 = performance.now();
  last = t0;
  btn.click();
  const here = () => location.pathname === prefix || location.pathname.startsWith(prefix + '/');
  await new Promise((resolve) => {
    const tick = () => {
      const now = performance.now();
      if ((now - last >= quiet && here()) || now - t0 > maxWait) return resolve();
      setTimeout(tick, 50);
    };
    setTimeout(tick, 50);
  });
  mo.disconnect();
  return { ms: Math.round(last - t0), blank, path: location.pathname, timedOut: performance.now() - t0 > maxWait };
}
"""

TAP_TABS = [("charts", "/charts"), ("journal", "/journal"), ("community", "/community"), ("flow", "/options-flow")]
TAP_HOME = "/today"
TAP_HOLD_MS = 90
TAP_READ_MS = 3000


def measure_tab_taps(base: str, auth: bool, storage_state: str | None) -> dict:
    """Section 3 of the module doc: each tab's FIRST tap from a fresh /today page. Advisory: printed and written to
    the JSON, never a breach (a shared runner's milliseconds are a reading, not a gate)."""
    from playwright.sync_api import sync_playwright

    ma = _load("mobile_audit")
    taps: dict[str, dict] = {}
    with sync_playwright() as p:
        browser = p.webkit.launch()
        vp = ma.VIEWPORTS["phone390"]
        ctx = browser.new_context(viewport={"width": vp["width"], "height": vp["height"]},
                                  device_scale_factor=3, is_mobile=True, has_touch=True,
                                  user_agent=ma.IPHONE_UA, reduced_motion="reduce",
                                  storage_state=storage_state or None)
        first = True
        for key, prefix in TAP_TABS:
            page = ctx.new_page()
            if first and auth and not storage_state:
                ma.do_login(page, base)
            page.goto(base + TAP_HOME, wait_until="domcontentloaded", timeout=30000)
            if first:
                ma._dismiss_intro(page)
                first = False
            page.wait_for_timeout(TAP_READ_MS)
            sel = f'[data-app-tabbar] [data-tab="{key}"]'
            taps[key] = page.evaluate(TAP_JS, [sel, prefix, QUIET_MS, MAX_WAIT_MS, TAP_HOLD_MS])
            page.close()
        browser.close()
    return taps


def check_switches(budgets: dict, measured: dict) -> list[str]:
    sw = budgets["switch"]
    line = sw["max_ms"]
    breaches = list(measured["problems"])
    for r, ms in measured["median"].items():
        lim = (sw.get("override") or {}).get(r, line)
        if ms > lim:
            breaches.append(f"switch to {r}: median {ms} ms > {lim} ms (samples {measured['samples'][r]})")
    return breaches


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--budgets", default=str(BUDGETS))
    ap.add_argument("--dist", help="the Vite build folder: check the byte budgets")
    ap.add_argument("--base", help="a running site: run the WebKit route-switch smoke")
    ap.add_argument("--auth", action="store_true")
    ap.add_argument("--storage-state")
    ap.add_argument("--rounds", type=int, default=3)
    ap.add_argument("--json", help="write the measurements here")
    ap.add_argument("--no-taps", action="store_true", help="skip the advisory first-tab-tap reading (section 3)")
    args = ap.parse_args(argv)
    if not args.dist and not args.base:
        ap.error("give --dist, --base or both")
    try:
        budgets = json.loads(Path(args.budgets).read_text(encoding="utf-8"))
        out, breaches = {}, []
        if args.dist:
            out["bytes"] = measure_bytes(budgets, Path(args.dist))
            breaches += check_bytes(budgets, out["bytes"])
            e = out["bytes"]["entry"]
            print(f"entry: {e['gz']:,} B gz ({e['raw']:,} raw) / max {budgets['entry']['max_gz']:,}")
            a = out["bytes"]["always_mounted"]
            print(f"always mounted: +{a['gz']:,} B gz ({a['roots']} roots, {a['chunks']} chunks) / max "
                  f"{budgets['always_mounted']['max_gz']:,}")
            for r, m in out["bytes"]["routes"].items():
                mx = budgets["routes"][r].get("max_gz")
                print(f"  {r:16} +{m['gz']:,} B gz ({m['chunks']} chunks) / max {mx:,}" if mx else
                      f"  {r:16} +{m['gz']:,} B gz ({m['chunks']} chunks)")
        if args.base:
            out["switch"] = measure_switches(budgets, args.base.rstrip("/"), args.auth, args.storage_state,
                                             args.rounds)
            breaches += check_switches(budgets, out["switch"])
            for r, ms in out["switch"]["median"].items():
                print(f"  switch -> {r:16} median {ms} ms  {out['switch']['samples'][r]}")
            if not args.no_taps:
                try:
                    out["tab_taps"] = measure_tab_taps(args.base.rstrip("/"), args.auth, args.storage_state)
                except Exception as e:  # noqa: BLE001 — advisory: a failed reading is reported, never a breach
                    out["tab_taps"] = {"error": str(e)}
                    print(f"  first tab tap: not measured ({e})")
                for k, t in out["tab_taps"].items():
                    if isinstance(t, dict) and not t.get("absent"):
                        print(f"  first tap -> {k:10} {t.get('ms')} ms  empty box: {'YES' if t.get('blank') else 'no'}"
                              f"{'  (timed out)' if t.get('timedOut') else ''}")
    except nb.Unevaluable as e:
        print(f"UNEVALUABLE: {e}", file=sys.stderr)
        return 3
    if args.json:
        Path(args.json).write_text(json.dumps({"measured": out, "breaches": breaches}, indent=1), encoding="utf-8")
    for b in breaches:
        print(f"  BREACH: {b}")
    print(f"VERDICT: {'FAIL' if breaches else 'PASS'} ({len(breaches)} breach(es))")
    return 1 if breaches else 0


if __name__ == "__main__":
    sys.exit(main())
