// app/src/components/chart/engine/__tests__/generatedParity/jsHunt.js
//
// The chart's own engine over one generated JavaScript indicator, and the two questions that need no second engine.
import { runScript } from '../../jsLane/jsSandbox.js'
import { barSetsFor, makeBars } from './barSets.js'
import { jsRemembers, printJs } from './jsGen.js'

const LIMITS = { deadlineMs: 60000, ticks: 1e7, memoryBytes: 256 * 1024 * 1024 }
/** {columns} or {refused: the named reason} */
export function runJs(Q, source, bars) {
  try {
    const r = runScript(Q, source, { bars }, LIMITS)
    return { columns: Object.fromEntries(Object.entries(r.columns).map(([k, c]) => [k, Array.from(c, (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null))])) }
  } catch (err) { return { refused: String((err && err.guard) || (err && err.message) || err).slice(0, 200) } }
}
const near = (a, b, scale) => (a === null || b === null ? a === b : a === b || Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b), scale))
function firstDifference(early, full, { shift = 0, from = 0, rel }) {
  for (const [k, col] of Object.entries(early.columns)) {
    const other = full.columns[k].slice(shift)
    const scale = rel ? col.reduce((m, v) => Math.max(m, Math.abs(v || 0)), 0) : 0
    for (let i = from; i < col.length; i += 1) if (rel ? !near(col[i], other[i], scale) : col[i] !== other[i]) return { output: k, bar: i, a: col[i], b: other[i] }
  }
  return null
}

/** Every bar set of one program on the chart: its answer, and what it broke of the two properties. */
export function askJs(Q, program, sets = barSetsFor(program.seed)) {
  const source = printJs(program)
  const runs = []
  const findings = []
  for (const set of sets) {
    const bars = makeBars(set.kind, set.n, set.seed)
    const full = runJs(Q, source, bars)
    runs.push({ set, bars, ...full })
    if (full.refused) continue
    if (bars.length > 2) {
      const n = bars.length
      for (const cut of new Set([Math.max(1, n - 1 - (set.seed % Math.min(20, n - 1))), Math.max(1, Math.floor(n / 2)), Math.max(1, Math.floor(n / 5))])) {
        const early = runJs(Q, source, bars.slice(0, cut))
        // nothing about an earlier bar may move: exactly equal, not nearly
        const d = early.refused ? { refused: early.refused } : firstDifference(early, full, {})
        if (d) { findings.push({ ask: 'later-bar', set, ...d }); break }
      }
    }
    if (bars.length >= 160 && !jsRemembers(program)) {
      const late = runJs(Q, source, bars.slice(37))
      const d = late.refused ? null : firstDifference(late, full, { shift: 37, from: 100, rel: true })
      if (d) findings.push({ ask: 'longer-history', set, ...d })
    }
  }
  return { source, runs, findings }
}
