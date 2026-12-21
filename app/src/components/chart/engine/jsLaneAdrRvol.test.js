// ⭐⭐ (2026-12-20, set N N126 x3) bar.ta.adr and bar.ta.rvol, defined once: ADR% the growth trader's way, and relative
// volume over the bars BEFORE this one (daily) or the same time of day's session volume (intraday).
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const col = (bars, expr) => {
  const r = runScript(Q, `indicator({ outputs: { a: { type: 'value' } }, compute(bar) { return { a: ${expr} } } })`, { bars, inputs: {} })
  if (r.error) throw new Error(JSON.stringify(r.error))
  return Array.from(r.columns.a, (v) => (Number.isFinite(v) ? v : null))
}
const daily = (rows) => rows.map(([h, l, v], i) => ({ t: 1767225600 + i * 86400, o: (h + l) / 2, h, l, c: (h + l) / 2, v }))

describe('bar.ta.adr', () => {
  it('is 100 * (mean of high / low - 1) over len bars, this one included', () => {
    const a = col(daily([[102, 100, 1], [105, 100, 1], [110, 100, 1]]), 'bar.ta.adr(2)')
    expect(a[0]).toBe(null)
    expect(a[1]).toBeCloseTo(100 * ((1.02 + 1.05) / 2 - 1))
    expect(a[2]).toBeCloseTo(100 * ((1.05 + 1.10) / 2 - 1))
  })
})

describe('bar.ta.rvol', () => {
  it('THE CASE (daily): this bar over the mean of the bars BEFORE it, never an average that holds this bar', () => {
    const r = col(daily([[1, 1, 100], [1, 1, 200], [1, 1, 600]]), 'bar.ta.rvol(2)')
    expect(r[2]).toBeCloseTo(600 / 150)                 // an average holding this bar would read 600 / 400 = 1.5
    expect(r[1]).toBe(null)
  })
  it('intraday: the session so far against the same time of day on the sessions before', () => {
    const bars = []
    const day0 = Date.UTC(2026, 0, 5, 14, 30) / 1000      // Mon 5 Jan 2026 09:30 New York (EST)
    const OFF = [0, 1, 2, 3, 4, 7, 8]                      // seven weekdays
    for (let d = 0; d < 7; d++) for (let k = 0; k < 3; k++) {
      const v = d === 6 ? 300 : 100                         // the 7th session trades three times the volume
      bars.push({ t: day0 + OFF[d] * 86400 + k * 300, o: 10, h: 10, l: 10, c: 10, v })
    }
    const r = col(bars, 'bar.ta.rvol(20)')
    expect(r.slice(0, 15).every((x) => x === null)).toBe(true)   // five sessions before it are known only from the 6th
    expect(r.slice(15, 18)).toEqual([1, 1, 1])
    expect(r.slice(18, 21)).toEqual([3, 3, 3])
  })
})
