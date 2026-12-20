// app/src/lib/lightPacks.js: WHICH BROWSERS DO NOT DOWNLOAD THE WHOLE-UNIVERSE BAR PACKS (2026-12-10).
//
// Every signed-in browser downloaded them after its first chart (lib/barsPackClient.js): 300 rows of D / W / M and 180-240
// of 5m / 60m for ~13,000 tickers, about 125 MB, then about 24 MB each night. A phone paid it too, on cellular (an iPhone's
// browser does not say what its connection is), and for rows a switch never paints (a view needs 600).
//
// A phone, a tablet (a touch-first screen), or any browser that says its line is metered or slow is LIGHT. Desktops wait for
// a ruling of their own (Safari and Firefox, which say nothing of their line, included). What it still gets, and what replaces the rest:
//   the ~100 most opened tickers (the hot file), and the breadth pack (~1 MB): as before;
//   the nightly D / W / M file (~2 MB): it keeps the copies of the tickers this member opened, and adds no others;
//   the phone list's sparklines: one file of their own (lib/sparkPack.js, ~0.4 MB);
//   nothing waits for a pack that is not coming (utils/prefetchBars `_packStillIngesting`).
// Nothing already stored is deleted.
//
// ⛔ OFF (LIGHT_PACKS_DEFAULT_ON) unless this browser says so: localStorage['uct.lightPacks'] = '1' ('0' forces it off).
// The key only lets the rule apply: any other browser downloads the packs either way.
// ⭐ EXCEPT INSIDE THE iOS / ANDROID APP (app defect N6, 2026-12-20): there it is ON unless the key says '0'. Measured in
// the app's emulation (WebKit + the app's bridge and user agent, live site): after the chart painted, the page kept
// downloading the packs (20 barspack + 14 intradaypack shards, 115 requests on one /charts load) for another ~10 s, and
// a load that ended before the ingest finished started it again on the next (13.1 s / 13.5 s to settle against ~2 s
// without them). The app is always a phone or tablet, often on cellular, and a first launch is App Review's first look.
//
// ⛔ THIS FILE IS IN THE PAGE'S FIRST CHUNK (docs/notebook/perf-budgets.json): keep it this small.
import { isDesktopApp } from './desktopBridge'
import { isMobileApp } from './nativeBridge'

export const LIGHT_PACKS_KEY = 'uct.lightPacks'
export const LIGHT_PACKS_DEFAULT_ON = false

let _light = null

function _read() {
  try {
    const v = localStorage.getItem(LIGHT_PACKS_KEY)
    if (v === '0') return false
    if (isMobileApp()) return true
    if (v !== '1' && !LIGHT_PACKS_DEFAULT_ON) return false
    const c = navigator.connection
    if (c && (c.saveData || c.type === 'cellular' || /^(slow-)?[23]g$/.test(c.effectiveType))) return true
    return !isDesktopApp() && window.matchMedia('(pointer: coarse)').matches
  } catch { return false }
}

/** Does this page load go without the whole-universe packs? One answer per page load. */
export function packsSkipped() {
  if (_light === null) _light = _read()
  return _light
}

/** Tests: a new page load. */
export function __resetLightPacksForTests() { _light = null }
