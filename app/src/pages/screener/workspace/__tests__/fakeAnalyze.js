// A stand-in for the server's side of a list seen as a whole (api/services/screener/analysis.py): it works its answers
// out from rows a test names, so a press on a picture really leaves the stocks that were counted there.

/** Does a stock pass these filters. */
export const passes = (filters, row) => (filters || []).every(f => {
  const v = f.key === 'tickers' ? row.ticker : row[f.key]
  return { gte: () => v >= f.min, lte: () => v <= f.max, lt: () => v < f.max, gt: () => v > f.min, between: () => v >= f.min && v <= f.max, eq: () => v === f.value, in: () => f.values.includes(v) }[f.op]()
})
const middle = v => { const s = [...v].sort((a, b) => a - b); return (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2 }
const work = { avg: v => v.reduce((n, x) => n + x, 0) / v.length, median: middle, sum: v => v.reduce((n, x) => n + x, 0), min: v => Math.min(...v), max: v => Math.max(...v), share: v => 100 * v.filter(Boolean).length / v.length }

/** The answer to one question. `rowsFor(spec)`: every stock a screen finds, before what is only on show. */
export function analyze(ask, rowsFor) {
  const held = spec => rowsFor(spec).filter(r => passes(spec.only, r))
  const rows = held(ask.spec), of = key => rows.map(r => r[key])
  const say = body => ({ kind: ask.kind, n: rows.length, ...body, snapshot_date: '2026-12-22', snapshot: { snapshot_date: '2026-12-22' } })
  if (ask.kind === 'number') return say({ value: ask.field ? work[ask.stat](of(ask.field)) : rows.length, blank: 0 })
  if (ask.kind === 'groups') {
    const groups = [...new Set(of(ask.by))].map(key => { const own = rows.filter(r => r[ask.by] === key); return { key, n: own.length, ...(ask.field ? { value: work[ask.stat](own.map(r => r[ask.field])) } : {}), ...(ask.tint ? { tint: work.avg(own.map(r => r[ask.tint])) } : {}) } })
    return say({ groups: groups.sort((a, b) => b.n - a.n), blank: 0, many: false, rest: null })
  }
  if (ask.kind === 'spread') {
    const v = of(ask.field), lo = Math.floor(Math.min(...v) / 10) * 10, hi = Math.floor(Math.max(...v) / 10) * 10 + 10
    const bins = []
    for (let at = lo; at < hi; at += 10) bins.push([at, at + 10, v.filter(x => x >= at && x < at + 10).length])
    return say({ blank: 0, bins, whole: true, open: [false, false], times: false, min: Math.min(...v), max: Math.max(...v), median: middle(v), avg: work.avg(v), q1: lo, q3: hi })
  }
  if (ask.kind === 'points') return say({ points: rows.map(r => [r.ticker, ...ask.fields.map(k => r[k])]).slice(0, ask.limit), with_values: rows.length, blank: 0 })
  const mine = rows.map(r => r.ticker), theirs = held(ask.other).map(r => r.ticker), side = tickers => ({ n: tickers.length, tickers })
  return say({ other_n: theirs.length, both: side(mine.filter(t => theirs.includes(t))), only: side(mine.filter(t => !theirs.includes(t))), only_other: side(theirs.filter(t => !mine.includes(t))) })
}
