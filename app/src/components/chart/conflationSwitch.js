// ⭐ (2026-11-30, close wave run 46506762396: on a ZOOMED-OUT SPY 1m chart every live tick cost receive->paint p50 85-94 /
// p100 277-311 ms, against 16 ms at the default zoom) THE LIBRARY'S DATA CONFLATION, BEHIND A SWITCH.
// The model side of a tick does not grow with the bars on screen (chartLibraryPatch.liveIndices.test.js measured it); the
// DRAW does: each tick repaints every visible candle and line point. lightweight-charts 5.2 can conflate bars that are
// narrower than a pixel at draw time (`timeScale.enableConflation`): a candle column's high and low are the max / min of
// the bars it merges, a line keeps the larger of its high / low move (no spike hidden). It acts ONLY while bars are
// narrower than the threshold (zoomed out); at a normal zoom nothing changes.
//
// The threshold is one CSS pixel (`conflationThresholdFactor` = devicePixelRatio): on whenever more than one bar shares a
// CSS pixel column.
//
// ⚡ (2026-12-01) Under conflation lightweight-charts 5.2 REFUSES a historical update (update(p, true)), so every minute roll
// (the feed's final restating the minute that closed, the new minute already held) fell back to a full setData of every
// series. The build's library edit (scripts/chartLibraryPatch.mjs) applies it: the next draw re-conflates the updated rows,
// as after any update (conflationSwitch.test.js C4). Ticks on the newest bar stay plain update() calls.
//
// THE SWITCH. ⚡ (2026-12-04, owner: "you decide it all") ON BY DEFAULT: measured on the owner's board during market
// hours, a flipped press with the 1h chart zoomed out took 104-248 ms with ~7,500 candles drawn per repaint (22,500
// rectangles); with conflation one candle per pixel column is drawn (3,322 rectangles at 2,222 candles) and the same flips
// took 72-168 ms; #3624's live A/B: zoomed-out tick receive->paint p50 21 ms on vs 85 off. It acts only below one CSS
// pixel per bar, so a normal zoom draws exactly as before (C3). Build time: VITE_CHART_CONFLATION=0 turns it off. Per
// browser: localStorage 'uct.conflation' = '1' / '0' wins over the build. Read once, at module load.
export const CONFLATION_STORAGE_KEY = 'uct.conflation'

/** Pure: the switch from a build constant and a storage reader. */
export function resolveConflationSwitch({ buildConst, read } = {}) {
  let v = null
  try { v = read ? read(CONFLATION_STORAGE_KEY) : null } catch { v = null }
  if (v === '1') return true
  if (v === '0') return false
  // (2026-12-04) on unless the build says off
  return !(buildConst === '0' || buildConst === 0 || buildConst === false)
}

let _build
try { _build = import.meta.env.VITE_CHART_CONFLATION } catch { _build = undefined }

// (Reads this module's own key by NAME, not a parameter: the settings census resolves a storage key from the call that
// names it, and a key handed in through `read` is one it cannot follow. lib/persistence/persistenceManifest.test.js;
// the same shape as barStoreSwitch.js.)
function _readStorage() {
  try { return globalThis.localStorage?.getItem(CONFLATION_STORAGE_KEY) ?? null } catch { return null }
}

/** The switch, read once. */
export const CHART_CONFLATION = resolveConflationSwitch({ buildConst: _build, read: _readStorage })

/** The library's time-scale options for the switch: nothing at all when off (the library's defaults stand). */
export function conflationTimeScaleOptions(on = CHART_CONFLATION, dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1) {
  if (!on) return {}
  return { enableConflation: true, conflationThresholdFactor: dpr > 0 ? dpr : 1 }
}
