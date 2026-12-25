// app/src/components/chart/engine/lowerTfServing.js
//
// ─── ⭐⭐ W5-T2 — THE LOWER-TIMEFRAME GATE, AS THE TRANSLATOR SEES IT (A LEAF) ──────
//
// `lowerTf.js` asks "may a read below the chart be served?" from inside the
// translator, which is inside the runtime lane's compute closure. The answer is a
// BUILD FLAG (`lowerTfGate.js`, `import.meta.env`), and a build flag read inside the
// closure is a second authority the moment a second host reads a different value
// (docs/pine/SERVER-RUNTIME-DESIGN.md 2.2 H3). So the flag stays at the DOOR:
// `lowerTfGate.js` registers its reader here when it is imported (the chart's
// registry imports it, `nativeRegistry.js`), and this module imports nothing.
//
// ⛔ UNREGISTERED IS OFF — the gate's own fail-closed answer. A host that never
// opened the door (the runtime worker, the server bundle) refuses every read below
// the chart by name (`lower-tf:store-unmeasured`) and fetches nothing. The runtime
// lane serves no such read on either side of the gate (it holds no intraday bars:
// `lower-tf:runtime-lane`), so only that refusal's NAME can differ, never a value.
let _gate = null

/** The door's reader of the flag, or `null` to take it away. */
export function registerLowerTfGate(fn) {
  _gate = typeof fn === 'function' ? fn : null
}

/** May a read below the chart's own timeframe be served? `false` until a door registers. */
export function lowerTfServingEnabled() {
  if (!_gate) return false
  try { return _gate() === true } catch { return false }
}

let _gate5 = null

/** ⭐ "closes only" (2026-12-22) — the 5-minute bars' OWN switch, registered the same way and off the same way. */
export function registerLowerTf5Gate(fn) {
  _gate5 = typeof fn === 'function' ? fn : null
}

/** May a read at 5 minutes be served too? Never on its own: the gate above is asked first (`lowerTfRefusal`). */
export function lowerTf5ServingEnabled() {
  if (!_gate5) return false
  try { return _gate5() === true } catch { return false }
}

/** The timeframes whose closes were compared on both symbols, each over more than 340 sessions. */
export const LOWER_TF_PROVEN_CODES = Object.freeze(['15', '60', '240'])

/** Why OUR bars at `code` are not served although the gate is on (the end of a sentence), or null when they are. */
export function lowerTfCodeUnproven(code) {
  const c = String(code)
  // (any other multiple of 15 is built from the same 15-minute bars, so its closes are some of theirs: `lowerTf.js::lowerTfSourceOf`)
  if (LOWER_TF_PROVEN_CODES.includes(c) || (/^[0-9]+$/.test(c) && Number(c) > 0 && Number(c) % 15 === 0)) return null
  if (!/^[0-9]*[05]$/.test(c)) return 'they have not been compared with TradingView\'s on enough symbols'
  return lowerTf5ServingEnabled() ? null : 'part of our 5-minute history is rounded to a whole cent'
}

/** ⭐ ENGINE 155 — may our own intraday VOLUME be read? Not until the owner says so (ruling of 2026-11-26: it holds odd lots, TradingView's does not).
 *  Asked by both lanes, so that ruling is changed in one place, and a test that grades on TradingView's own bars can set it aside. */
export function lowerTfVolumeUnproven() {
  return true
}
