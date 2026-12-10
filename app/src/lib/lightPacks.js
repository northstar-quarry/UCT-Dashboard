// app/src/lib/lightPacks.js: WHICH BROWSERS DO NOT DOWNLOAD THE WHOLE-UNIVERSE BAR PACKS (2026-12-10).
//
// Every signed-in browser downloaded them after its first chart (lib/barsPackClient.js): 300 rows of D / W / M and 180-240
// of 5m / 60m for ~13,000 tickers, about 125 MB, then about 24 MB each night. A phone paid it too, on cellular (an iPhone's
// browser does not say what its connection is), and for rows a switch never paints (a view needs 600).
//
// A browser that is not a desktop on a good line (data/deviceStore/switch `desktopOnGoodLine`, the device packs' own rule),
// or that does not say what its connection is, is LIGHT. What it still gets, and what replaces the rest:
//   the ~100 most opened tickers (the hot file), and the breadth pack (~1 MB): as before;
//   the nightly D / W / M file (~2 MB): it keeps the copies of the tickers this member opened, and adds no others;
//   the phone list's sparklines: one file of their own (lib/sparkPack.js, ~0.4 MB);
//   nothing waits for a pack that is not coming (utils/prefetchBars `_packStillIngesting`).
// Nothing already stored is deleted.
//
// ⛔ OFF (LIGHT_PACKS_DEFAULT_ON) unless this browser says so: localStorage['uct.lightPacks'] = '1' ('0' forces it off).
// The key only lets the rule apply: a desktop on a good line downloads the packs either way.
import { desktopOnGoodLine } from '../data/deviceStore/switch'
import { isDesktopApp } from './desktopBridge'

export const LIGHT_PACKS_KEY = 'uct.lightPacks'
export const LIGHT_PACKS_DEFAULT_ON = false

let _light = null

function _read() {
  try {
    const v = localStorage.getItem(LIGHT_PACKS_KEY)
    if (v !== '1' && (v === '0' || !LIGHT_PACKS_DEFAULT_ON)) return false
    return !desktopOnGoodLine() || (!navigator.connection && !isDesktopApp())
  } catch { return false }
}

/** Does this page load go without the whole-universe packs? One answer per page load. */
export function packsSkipped() {
  if (_light === null) _light = _read()
  return _light
}

/** Tests: a new page load. */
export function __resetLightPacksForTests() { _light = null }
