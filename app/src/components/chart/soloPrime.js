// app/src/components/chart/soloPrime.js: tell the page's ungrouped charts (chart/useSoloSwitch) which symbol a member is
// about to pick (a row under the pointer, a security named on the Terminal's command line), so each reads its own copy of
// it from the device before the pick. No network: each chart's `fn` is the device read. A leaf, no imports, so a list row
// can call it without pulling a chart in. Nothing registered: nothing happens.
const _charts = new Set()

/** Register one chart's `fn(sym)`; returns the unregister. */
export function registerSoloPrime(fn) {
  _charts.add(fn)
  return () => { _charts.delete(fn) }
}

/** The member is about to pick `sym`. Never throws. */
export function primeSoloCharts(sym) {
  const s = String(sym || '').trim().toUpperCase()
  if (!s) return
  for (const fn of _charts) { try { fn(s) } catch { /* a warm never costs the pick */ } }
}

// ⭐ (2026-12-13) THE SECURITY THE MEMBER IS TYPING ON THE TERMINAL'S COMMAND LINE: its charts' typed lane
// (chart/soloTyped.js: the typed prepare and the double buffer's hidden layer, as /charts runs them for its search). The
// lane registers itself here, so the command line imports no chart. `null`: the text names no security now.
const _typedLanes = new Set()

/** Register a typed lane `fn(sym | null)`; returns the unregister. */
export function registerSoloTypedLane(fn) {
  _typedLanes.add(fn)
  return () => { _typedLanes.delete(fn) }
}

/** The command line's text now names `sym` (or none: null). Never throws. */
export function typedSoloCharts(sym) {
  const s = String(sym || '').trim().toUpperCase() || null
  for (const fn of _typedLanes) { try { fn(s) } catch { /* a warm never costs the line */ } }
}
