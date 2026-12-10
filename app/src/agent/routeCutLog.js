// ROUTE-CUT USAGE CODE (capability-selection investigation 2026-12-07). Routing v2 cuts, for the per-request budget, groups
// it packed as evidence or fill without counting them as NEEDED. routing.js warnBudgetCut logs only needed groups, so
// those cuts were silent: 27 of v2's 68 first-call misses over the labelled corpora left no trace. Every such cut is now
// recorded as ONE usage line:
//   [uct-agent] route-cut unrequested: <group ids, sorted, comma-separated>
// Group ids only: no action names, no member text, nothing from the message. It is an info line, not a warning, because
// a fill cut is expected on an unrecognised message. Rate-limited like warnBudgetCut: once per distinct set of groups per
// page session (bounded). Pinned by qa/capabilityRegression/routeReachability.test.js.
// (Its own file, not routing.js: routing.js is a phrase-freeze bucket, and this reads no words.)
const SEEN = new Set()
const SEEN_MAX = 256
export const _resetUnrequestedCutLog = () => SEEN.clear()
export function noteUnrequestedCut(manifest, groupOf, ids) {
  if (!ids || !ids.length) return
  const cut = [...new Set(ids.filter(id => manifest.some(c => groupOf(c.name) === id)))].sort()
  if (!cut.length) return
  const key = cut.join(',')
  if (SEEN.has(key) || SEEN.size >= SEEN_MAX) return
  SEEN.add(key)
  try { console.info(`[uct-agent] route-cut unrequested: ${key}`) } catch { /* no console */ }
}
