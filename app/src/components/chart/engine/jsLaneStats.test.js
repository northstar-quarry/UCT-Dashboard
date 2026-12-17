// ⭐⭐ (2026-12-15, JS capability: statistics) bar.ta.eventStats ("what happens after X", never looking ahead) and bar.ta.zscore
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import './jsLane/install.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const CLOSES = [100, 101, 102, 99, 104, 106, 103, 108]
const BARS = CLOSES.map((c, i) => ({ t: 1700000000 + i * 86400, o: c, h: c + 1, l: c - 1, c, v: 1000 }))
const col = (r, k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null))
const r6 = (x) => Math.round(x * 1e6) / 1e6

describe('what happens after an event', () => {
  const SRC = `indicator({ outputs: { n: { type: 'value' }, avg: { type: 'value' }, med: { type: 'value' }, wr: { type: 'value' }, best: { type: 'value' }, worst: { type: 'value' } },
    compute(bar) { bar.set('ev', bar.index === 0 || bar.index === 2 || bar.index === 6)
      const s = bar.ta.eventStats('ev', 2)
      return { n: s.count, avg: s.avgPct, med: s.medianPct, wr: s.winRate, best: s.bestPct, worst: s.worstPct } } })`
  it('⭐ each event counts only once its horizon has passed, with the return to the close that many bars later', () => {
    const r = runScript(Q, SRC, { bars: BARS })
    const a = 100 * (102 - 100) / 100, b = 100 * (104 - 102) / 102            // events on bars 0 and 2; bar 6's horizon (8) is off the chart
    expect(col(r, 'n')).toEqual([0, 0, 1, 1, 2, 2, 2, 2])
    expect(col(r, 'avg').at(-1)).toBe(r6((a + b) / 2))
    expect(col(r, 'med').at(-1)).toBe(r6((a + b) / 2))
    expect(col(r, 'wr').at(-1)).toBe(100)
    expect(col(r, 'best').at(-1)).toBe(r6(a)); expect(col(r, 'worst').at(-1)).toBe(r6(b))
    expect(col(r, 'avg')[1]).toBe(null)                                       // nothing completed yet: null, never 0
  })
})

describe('z-score', () => {
  it('the deviations from the window average, population', () => {
    const r = runScript(Q, `indicator({ outputs: { z: { type: 'value' } }, compute(bar) { return { z: bar.ta.zscore('close', 4) } } })`, { bars: BARS })
    const w = CLOSES.slice(4, 8), m = w.reduce((s, x) => s + x, 0) / 4, sd = Math.sqrt(w.reduce((s, x) => s + (x - m) ** 2, 0) / 4)
    expect(col(r, 'z').at(-1)).toBe(r6((CLOSES[7] - m) / sd))
    expect(col(r, 'z').slice(0, 3)).toEqual([null, null, null])
  })
})
