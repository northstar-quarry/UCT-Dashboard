// app/src/components/chart/builder/studio/fireCount.js
//
// ─── ⭐ "FIRED N TIMES IN THE LAST YEAR", ON THE MEMBER'S OWN CHART (ruling A, 2026-12-01) ───
//
// A signal's count is the number of bars it marks: one arrow is one bar whose value is a yes. It is
// computed HERE, in the browser, from the indicator's own computed columns over the bars of the chart
// the member is looking at (`engine/headlessCompute.computeHeadless`, the engine the marks use), so it
// is never a number the assistant said. A line with no yes/no has no count: nothing is said.
//
// ⛔ A COUNT THAT CANNOT BE COMPUTED IS NOT ZERO. Every failure returns null and the card says nothing.

const DAY_MS = 86400000

/** A bar's time in ms: `time` as 'YYYY-MM-DD' or unix seconds, or `t` as unix seconds. null when unreadable. */
export function barTimeMs(b) {
  if (!b || typeof b !== 'object') return null
  const v = b.time ?? b.t
  if (typeof v === 'number' && Number.isFinite(v)) return v > 1e11 ? v : v * 1000
  if (typeof v === 'string') { const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : v); return Number.isFinite(ms) ? ms : null }
  if (v && typeof v === 'object' && Number.isInteger(v.year)) return Date.UTC(v.year, (v.month || 1) - 1, v.day || 1)
  return null
}

/** The index of the first bar inside the last `days` days of `bars` (0 when the chart is shorter). */
export function windowStart(bars, days = 365) {
  const rows = Array.isArray(bars) ? bars : []
  if (!rows.length) return 0
  const last = barTimeMs(rows[rows.length - 1])
  if (last === null) return Math.max(0, rows.length - 252)
  const from = last - days * DAY_MS
  let i = rows.length - 1
  while (i > 0) {
    const t = barTimeMs(rows[i - 1])
    if (t === null || t < from) break
    i -= 1
  }
  return i
}

/** A yes on one bar: a finite, non-zero value (a condition is 1/0, an events column 1/0/NaN). */
const yes = (v) => typeof v === 'number' && Number.isFinite(v) && v !== 0

/** The yes/no outputs of a definition, by key: plots drawn as markers, and outputs typed condition/events. */
export function signalKeys(definition, readbackOutputs = []) {
  const keys = new Set()
  for (const p of (definition && definition.plots) || []) {
    if (p && !p.hidden && p.style === 'markers' && typeof p.key === 'string') keys.add(p.key)
  }
  for (const o of readbackOutputs || []) {
    if (o && (o.type === 'condition' || o.type === 'events') && typeof o.key === 'string') {
      const plot = ((definition && definition.plots) || []).find((p) => p && p.key === o.key)
      if (!plot || !plot.hidden) keys.add(o.key)
    }
  }
  return [...keys]
}

/**
 * How many bars a definition's signal marks in the last year of `bars`.
 * @param {Function} compute  `computeHeadless(definition, bars, opts)` -> {outputs: [{key, values}]}
 * @returns {{count: number, key: string, days: number, last: number|null}|null}  null: nothing to count, or not computable
 */
export function countFires(compute, definition, bars, { keys = null, tf = null, symbol = null, days = 365 } = {}) {
  const rows = Array.isArray(bars) ? bars : []
  if (typeof compute !== 'function' || !definition || !rows.length) return null
  const wanted = Array.isArray(keys) && keys.length ? keys : signalKeys(definition)
  if (!wanted.length) return null
  let out
  try {
    out = compute(definition, rows, { ...(tf ? { tf } : {}), ...(symbol ? { symbol: { ticker: symbol } } : {}) })
  } catch { return null }
  if (!out || !Array.isArray(out.outputs)) return null
  const start = windowStart(rows, days)
  for (const key of wanted) {
    const o = out.outputs.find((x) => x && x.key === key)
    if (!o || !o.values) continue
    const vals = Array.from(o.values)
    let n = 0
    let last = null
    // values are aligned to the bars from the end (a column may be shorter than the bars it was computed on)
    const offset = rows.length - vals.length
    for (let i = Math.max(0, offset); i < rows.length; i += 1) {
      if (yes(vals[i - offset])) { if (i >= start) n += 1; last = i }
    }
    // `last` is the newest one on the whole chart, in the last year or before it; `lastBar` the chart's own time of that bar
    return { count: n, key, days, last: last === null ? null : barTimeMs(rows[last]), values: vals,
      lastBar: last === null ? null : (rows[last].t ?? rows[last].time), lastOld: last !== null && last < start }
  }
  return null
}

/**
 * ⭐ (2027-01-01) The newest mark of ANY of a program's signals on this chart. null when it has none, or the chart has not run
 * it yet.
 * @param {Function} computeFor  the engine's own (`nativeRegistry.computeFor`): the columns the chart draws, `{key: column}`
 */
export function newestMark(computeFor, definition, bars, ctx = null) {
  const keys = signalKeys(definition)
  if (typeof computeFor !== 'function' || !keys.length || !Array.isArray(bars) || !bars.length) return null
  let cols
  try { cols = computeFor(definition, bars, {}, ctx || {}) } catch { return null }
  let best = null
  for (const key of keys) {
    const f = countFires(() => ({ outputs: [{ key, values: (cols && cols[key]) || [] }] }), definition, bars, { keys: [key] })
    if (f && f.lastBar != null && (!best || f.last > best.last)) best = f
  }
  return best
}

/** "Happened 16 times in the last year" / "Happened once ..." / "Did not happen ... on this chart". */
export function firedWords(fire) {
  if (!fire || !Number.isInteger(fire.count)) return ''
  const span = fire.days >= 360 ? 'in the last year' : `in the last ${fire.days} days`
  // (2026-12-21) "fired" is the builder's word; a trader says it happened
  if (fire.count === 0) return `Did not happen ${span} on this chart`
  return `Happened ${fire.count === 1 ? 'once' : `${fire.count.toLocaleString('en-US')} times`} ${span}`
}

/** "Last on Oct 19", with its year when it is more than a year back. '' when unknown. */
export function lastWords(fire) {
  if (!fire || !Number.isFinite(fire.last)) return ''
  try {
    return `Last on ${new Date(fire.last).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(fire.lastOld ? { year: 'numeric' } : {}), timeZone: 'UTC' })}`
  } catch { return '' }
}
