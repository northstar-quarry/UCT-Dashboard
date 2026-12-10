// app/src/lib/lightPacks.js: WHICH BROWSERS DO NOT DOWNLOAD THE WHOLE-UNIVERSE BAR PACKS (2026-12-10).
//
// Every signed-in browser downloaded them after its first chart (lib/barsPackClient.js): 300 rows of D / W / M and 180-240
// of 5m / 60m for ~13,000 tickers, about 125 MB, then about 24 MB each night. A phone paid it too, on cellular (an iPhone's
// browser does not say what its connection is), and for rows a switch never paints (a view needs 600).
//
// A browser that is not a desktop on a good line (the device packs' own rule, data/deviceStore/switch `deviceStoreDefaultOn`;
// lightPacks.test.js holds the two together), or that does not say what its connection is, is LIGHT. What it still gets, and what replaces the rest:
//   the ~100 most opened tickers (the hot file), and the breadth pack (~1 MB): as before;
//   the nightly D / W / M file (~2 MB): it keeps the copies of the tickers this member opened, and adds no others;
//   the phone list's sparklines: one file of their own (lib/sparkPack.js, ~0.4 MB);
//   nothing waits for a pack that is not coming (utils/prefetchBars `_packStillIngesting`).
// Nothing already stored is deleted.
//
// ⛔ OFF (LIGHT_PACKS_DEFAULT_ON) unless this browser says so: localStorage['uct.lightPacks'] = '1' ('0' forces it off).
// The key only lets the rule apply: a desktop on a good line downloads the packs either way.
//
// ⛔ THIS FILE IS IN THE PAGE'S FIRST CHUNK (docs/notebook/perf-budgets.json): importing the device switch for its rule would
// bring all of it (and what it imports) with it, about 3 KB.
import { isDesktopApp } from './desktopBridge'
import { MQ } from '../styles/breakpoints'

export const LIGHT_PACKS_KEY = 'uct.lightPacks'
export const LIGHT_PACKS_DEFAULT_ON = false

let _light = null

function _read() {
  try {
    const v = localStorage.getItem(LIGHT_PACKS_KEY)
    if (v !== '1' && (v === '0' || !LIGHT_PACKS_DEFAULT_ON)) return false
    const app = isDesktopApp()
    const c = navigator.connection
    if (c ? (c.saveData || c.type === 'cellular' || /^(slow-)?[23]g$/.test(c.effectiveType)) : !app) return true
    return !app && !window.matchMedia?.(`${MQ.desktop} and (hover: hover) and (pointer: fine)`).matches
  } catch { return false }
}

/** Does this page load go without the whole-universe packs? One answer per page load. */
export function packsSkipped() {
  if (_light === null) _light = _read()
  return _light
}

/** Tests: a new page load. */
export function __resetLightPacksForTests() { _light = null }
