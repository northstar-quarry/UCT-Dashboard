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
