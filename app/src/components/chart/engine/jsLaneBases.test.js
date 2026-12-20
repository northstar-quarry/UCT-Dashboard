// ⭐⭐ (2026-12-20, set N N145 x3) `bar.ta.bases()`: flat base, cup with handle, double bottom, each from its own peak after
// a prior advance, in weeks, with the breakout on the first close above its pivot. Three hand-built daily paths.
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const ramp = (a, b, n) => Array.from({ length: n }, (_, k) => a + (b - a) * (k + 1) / n)
const UP = [50, ...ramp(50, 100, 40)]                                  // bar 40 closes 100: the peak (high 100.5)
const mk = (closes, step = 86400) => closes.map((c, i) => ({ t: 1767225600 + i * step, o: c, h: c + 0.5, l: c - 0.5, c, v: 100 }))
const KIND = { flat: 1, 'cup-handle': 2, 'double-bottom': 3 }
const run = (bars, opts = '') => {
  const src = `indicator({ name: 'b', pane: 'own', outputs: { k: { type: 'value' }, p: { type: 'value' }, s: { type: 'value' }, br: { type: 'value' }, w: { type: 'value' }, lb: { type: 'value' } },
    compute(bar) { const b = bar.ta.bases(${opts}); return { k: ${JSON.stringify(KIND)}[b.kind] || 0, p: b.pivot, s: b.start, br: b.breakout ? 1 : 0, w: b.weeks, lb: b.last ? b.last.bar : null } } })`
  const r = runScript(Q, src, { bars, inputs: {} })
  if (r.error) throw new Error(JSON.stringify(r.error))
  const c = (k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? v : null))
  return { k: c('k'), p: c('p'), s: c('s'), br: c('br'), w: c('w'), lb: c('lb') }
}

describe('bar.ta.bases on hand-built paths', () => {
  it('a flat base: from its peak, at most 15% deep, at least 5 weeks; the first close above the peak breaks out', () => {
    const base = Array.from({ length: 30 }, (_, k) => 95 + 3 * Math.sin(k / 3))   // bars 41..70, highs under 100.5
    const b = run(mk([...UP, ...base, 102]))
    expect([b.k[71], b.s[71], b.p[71], b.br[71]]).toEqual([KIND.flat, 40, 100.5, 1])
    expect(b.w[71]).toBeCloseTo(31 / 5)
    expect(b.br.slice(0, 71).every((x) => x === 0)).toBe(true)
    expect(b.lb[71]).toBe(71)
    expect(b.k[60]).toBe(0)                                            // 20 bars from the peak: 4 weeks, not a base yet
    expect(b.k[66]).toBe(KIND.flat)                                    // 26 bars: past 5 weeks
  })
  it('a cup with handle: 25% deep, right side back near the top, a shallow handle in the upper half; pivot = handle high', () => {
    const cup = [...ramp(100, 75, 15), ...ramp(75, 98, 15), ...ramp(98, 93, 7)]   // 41-55 down, 56-70 up, 71-77 handle
    const b = run(mk([...UP, ...cup, 100]))
    expect([b.k[78], b.s[78], b.p[78], b.br[78]]).toEqual([KIND['cup-handle'], 40, 98.5, 1])
  })
  it('a double bottom: the second low undercuts the first; pivot = the middle peak', () => {
    const w = [...ramp(100, 80, 10), ...ramp(80, 92, 8), ...ramp(92, 78, 8), ...ramp(78, 90, 9)]   // 41-50, 51-58, 59-66, 67-75
    const b = run(mk([...UP, ...w, 93]))
    expect([b.k[76], b.p[76], b.br[76]]).toEqual([KIND['double-bottom'], 92.5, 1])
  })
  it('CONTROL: a steady advance is never a base, and a quiet stretch with no advance before it is not one either', () => {
    expect(run(mk(ramp(50, 150, 120))).k.every((x) => x === 0)).toBe(true)
    const flatOnly = Array.from({ length: 80 }, (_, k) => 95 + 3 * Math.sin(k / 3))
    expect(run(mk(flatOnly)).k.every((x) => x === 0)).toBe(true)
  })
  it('a base under an older, higher peak is measured from its own peak (P5599: a rebuild after a deep correction)', () => {
    // peak 100 (bar 40), a crash to 50 (bars 41-60), a rally to 80 (61-80), then six weeks quiet under 80.5 and a close above
    const rebuild = [...ramp(100, 50, 20), ...ramp(50, 80, 20), ...Array.from({ length: 30 }, (_, k) => 76 + 2 * Math.sin(k / 3))]
    const b = run(mk([...UP, ...rebuild, 82]))
    expect([b.k[111], b.s[111], b.p[111], b.br[111]]).toEqual([KIND.flat, 80, 80.5, 1])
    expect(b.br.slice(0, 111).every((x) => x === 0)).toBe(true)
  })
  it('weeks are weeks on a weekly chart', () => {
    const base = Array.from({ length: 6 }, (_, k) => 95 + 3 * Math.sin(k))
    const b = run(mk([...ramp(50, 100, 15), ...base, 102], 7 * 86400))
    expect([b.k[21], b.w[21], b.br[21]]).toEqual([KIND.flat, 7, 1])
  })
  it('refuses a bad option by name', () => {
    expect(() => runScript(Q, "indicator({ outputs: { a: { type: 'value' } }, compute(bar) { bar.ta.bases({ cupDepth: [30, 10] }); return { a: 1 } } })", { bars: mk(UP) })).toThrow(/cupDepth/)
  })
})
