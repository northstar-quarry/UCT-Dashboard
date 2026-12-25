// The charts on a member's Journal boards, kept beside the boards and not in them: a board stores flat, small options
// (boardModel.js) and a chart's are neither. `{ [board widget id]: { opts, sym } }`, one preference for all of them.
export const MAX_CHARTS = 40
const isObj = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const parse = (raw) => {
  try { const v = typeof raw === 'string' ? JSON.parse(raw) : raw; return isObj(v) ? v : {} } catch { return {} }
}
export function readChart(raw, id) {
  const all = parse(raw)
  const e = Object.hasOwn(all, id) && isObj(all[id]) ? all[id] : {}
  return { opts: isObj(e.opts) ? e.opts : {}, sym: typeof e.sym === 'string' && e.sym ? e.sym : null }
}
/** The whole preference with this chart's entry in it, newest last; past MAX_CHARTS the oldest go. */
export function keepChart(raw, id, entry) {
  const { [id]: _was, ...rest } = parse(raw)
  const all = Object.entries({ ...rest, [id]: { opts: entry.opts || {}, ...(entry.sym ? { sym: entry.sym } : {}) } })
  return JSON.stringify(Object.fromEntries(all.slice(-MAX_CHARTS)))
}
/** The largest open holding by what it cost. */
export function largestHolding(positions) {
  let best = null
  let most = 0
  for (const p of Array.isArray(positions) ? positions : []) {
    const cost = Math.abs(Number(p?.shares) * Number(p?.entryPrice))
    if (p?.symbol && !p.isOption && cost > most) { most = cost; best = p.symbol }
  }
  return best
}
