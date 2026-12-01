// ⭐⭐ (2026-11-29, lane D) A MOVING AVERAGE CARRIES ITS STATE FORWARD — and is EXACTLY the shipped computation.
// Oracles: the shipped functions of movingAverages.js (smaColumn / emaColumn for the two the registry computes straight
// into a column, `maSeries` for the rest), turned into the column the registry hands out (a value only where finite).
// ⛔ RED ON THE PARENT (acde90bb70): `maIncremental.js` does not exist there; the registry's Moving Average computes every
// row of every phase (the rows-per-phase rail below, through `computeFor`).
import { describe, it, expect, beforeEach } from 'vitest'
import { maColumnIncremental, maIncrementalStats, __resetMaIncrementalForTests, stepperFor } from './maIncremental'
import { smaColumn, emaColumn, maSeries } from './movingAverages'

const KINDS = ['sma', 'ema', 'wma', 'vwma', 'hma', 'smma', 'dema', 'tema', 'lsma', 'unknown-kind']

function oracle(type, src, period, n, vol) {
  if (type === 'sma') return smaColumn(src, period, n)
  if (type === 'ema') return emaColumn(src, period, n)
  const values = Array.from({ length: n }, (_, i) => (i < src.length ? src[i] : NaN))
  const nums = maSeries(type, values, period, vol)
  const col = new Float64Array(n)
  col.fill(NaN)
  for (let i = 0; i < n; i++) if (Number.isFinite(nums[i])) col[i] = nums[i]
  return col
}
function expectExact(got, want, label) {
  expect(got.length, label).toBe(want.length)
  for (let i = 0; i < want.length; i++) {
    if (!Object.is(got[i], want[i])) throw new Error(`${label}: row ${i} ${got[i]} !== ${want[i]} (a full computation)`)
  }
}
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }

beforeEach(() => __resetMaIncrementalForTests())

describe('every kind equals a full computation over random append / patch / prepend / rescale / hole / re-cut sequences', () => {
  for (const type of KINDS) {
    for (const period of [1, 2, 5, 14, 50]) {
      it(`${type} ${period}`, () => {
        const rand = rng(period * 7919 + type.length)
        let rows = []
        for (let i = 0; i < 400; i++) rows.push({ c: 100 + Math.sin(i / 7) * 5 + rand(), v: Math.floor(1e5 + rand() * 1e6) })
        for (let step = 0; step < 60; step++) {
          const op = Math.floor(rand() * 8)
          if (op <= 1) { const k = 1 + Math.floor(rand() * 3); for (let j = 0; j < k; j++) rows.push({ c: 100 + rand() * 10, v: Math.floor(rand() * 1e6) }) }
          else if (op === 2) rows[rows.length - 1] = { ...rows[rows.length - 1], c: rows[rows.length - 1].c + (rand() - 0.5) }   // the forming bar moves
          else if (op === 3) rows = [...Array.from({ length: 1 + Math.floor(rand() * 80) }, () => ({ c: 90 + rand() * 10, v: Math.floor(rand() * 1e6) })), ...rows]   // deeper history
          else if (op === 4) { const cut = Math.floor(rand() * rows.length); rows = rows.map((r, i) => (i < cut ? { ...r, c: r.c / 4 } : r)) }   // a split
          else if (op === 5) { const at = Math.floor(rand() * rows.length); rows[at] = { ...rows[at], c: NaN } }   // a hole
          else if (op === 6) rows[rows.length - 1] = { ...rows[rows.length - 1], c: NaN }   // the newest row is a hole
          else rows = rows.slice(Math.floor(rand() * 40))   // a re-cut
          const src = Float64Array.from(rows, (r) => r.c)
          const vol = rows.map((r) => r.v)
          const n = rows.length
          const got = maColumnIncremental(type, src, period, n, (i) => vol[i])
          expectExact(got, oracle(type, src, period, n, vol), `${type} ${period} step ${step} op ${op}`)
        }
        expect(maIncrementalStats().resumed).toBeGreaterThan(0)   // non-vacuous: the carried state was used
      })
    }
  }

  it('a source shorter than the bars reads NaN past its end, as the shipped path does', () => {
    const src = Float64Array.from({ length: 50 }, (_, i) => 10 + i)
    for (const type of KINDS) {
      const vol = Array.from({ length: 60 }, () => 1000)
      expectExact(maColumnIncremental(type, src, 5, 60, (i) => vol[i]), oracle(type, src, 5, 60, vol), type)
    }
  })
})

describe('rows computed per phase', () => {
  const series = (n, off = 0) => Float64Array.from({ length: n }, (_, i) => 100 + Math.sin((i + off) / 9) * 4)
  for (const type of KINDS) {
    it(`${type}: an answer computes nothing, an append its new row, a moved forming bar two, a prepend everything`, () => {
      const p = 20
      const a = series(8000)
      maColumnIncremental(type, a, p, 8000, () => 1000)
      const s0 = { ...maIncrementalStats() }
      // the network answer: the same values, a new column
      maColumnIncremental(type, Float64Array.from(a), p, 8000, () => 1000)
      expect(maIncrementalStats().rowsComputed - s0.rowsComputed).toBe(0)
      // one new row
      const b = series(8001)
      maColumnIncremental(type, b, p, 8001, () => 1000)
      expect(maIncrementalStats().rowsComputed - s0.rowsComputed).toBe(1)
      // the forming bar moved, and one more row
      const c = Float64Array.from(series(8002)); c[8000] += 0.5
      const s1 = { ...maIncrementalStats() }
      maColumnIncremental(type, c, p, 8002, () => 1000)
      expect(maIncrementalStats().rowsComputed - s1.rowsComputed).toBe(2)
      // 2,000 older rows: a full computation (an EMA's every value moves with its first row)
      const d = Float64Array.from([...series(2000, -2000), ...c])
      const s2 = { ...maIncrementalStats() }
      const got = maColumnIncremental(type, d, p, 10002, () => 1000)
      expect(maIncrementalStats().rowsComputed - s2.rowsComputed).toBe(10002)
      expectExact(got, oracle(type, d, p, 10002, Array(10002).fill(1000)), `${type} prepend`)
    })
  }

  it('a basis change (every older close re-adjusted) is a full computation, never served stale', () => {
    const a = series(3000)
    maColumnIncremental('ema', a, 20, 3000)
    const b = Float64Array.from(a, (x, i) => (i < 2500 ? x / 2 : x))
    const s = { ...maIncrementalStats() }
    const got = maColumnIncremental('ema', b, 20, 3001 - 1)
    expect(maIncrementalStats().rowsComputed - s.rowsComputed).toBe(3000)
    expectExact(got, oracle('ema', b, 20, 3000), 'ema basis')
  })

  it('vwma: the VOLUME of an older row corrected (prices unchanged) is recomputed, never served stale', () => {
    const a = series(600)
    const vol = Array.from({ length: 600 }, (_, i) => 1000 + (i % 13) * 50)
    maColumnIncremental('vwma', a, 10, 600, (i) => vol[i])
    const vol2 = vol.slice(); vol2[300] = 99999
    const got = maColumnIncremental('vwma', Float64Array.from(a), 10, 600, (i) => vol2[i])
    expectExact(got, oracle('vwma', a, 10, 600, vol2), 'vwma volume')
  })

  it('a hole in an older row that the next answer fills is recomputed (a gap is not a wildcard)', () => {
    for (const type of KINDS) {
      __resetMaIncrementalForTests()
      const a = Float64Array.from(series(400)); a[200] = NaN
      maColumnIncremental(type, a, 10, 400, () => 1000)
      const b = Float64Array.from(series(400))
      expectExact(maColumnIncremental(type, b, 10, 400, () => 1000), oracle(type, b, 10, 400, Array(400).fill(1000)), `${type} filled hole`)
    }
  })

  it('the private copies are not the column handed out: a reader writing into its column changes nothing next time', () => {
    const a = series(500)
    const col = maColumnIncremental('ema', a, 10, 500)
    col.fill(0)
    const next = Float64Array.from(series(501))
    expectExact(maColumnIncremental('ema', next, 10, 501), oracle('ema', next, 10, 501), 'after a write')
  })

  it('a stepper clone is independent of the stepper it was taken from', () => {
    for (const type of KINDS) {
      const s = stepperFor(type, 5)
      for (let i = 0; i < 20; i++) s.step(10 + i, 1)
      const c = s.clone()
      const a = [], b = []
      for (let i = 0; i < 10; i++) { a.push(s.step(50 - i, 2)) }
      for (let i = 0; i < 10; i++) { b.push(c.step(50 - i, 2)) }
      expect(b, type).toEqual(a)
    }
  })
})

describe('through the Moving Average of the chart (registry computeFor)', () => {
  it('every kind but SMA / EMA computes through the steppers: exactly the shipped column, and an append computes one row', async () => {
    const registry = await import('./engine/nativeRegistry')
    const def = registry.getDefinition('movingAverage')
    const barsOf = (n) => Array.from({ length: n }, (_, i) => ({ t: 1_700_000_000 + i * 86400, o: 10, h: 11, l: 9, c: 10 + Math.sin(i / 5), v: 1000 + (i % 17) * 10 }))
    for (const maType of ['wma', 'vwma', 'hma', 'smma', 'dema', 'tema', 'lsma']) {
      __resetMaIncrementalForTests()
      const a = barsOf(3000)
      const colA = registry.computeFor(def, a, { period: 20, maType, source: 'close' }, { source: Float64Array.from(a, (b) => b.c) }).ma
      const vol = a.map((b) => b.v)
      expectExact(colA, oracle(maType, Float64Array.from(a, (b) => b.c), 20, 3000, vol), `${maType} computeFor`)
      const before = maIncrementalStats().rowsComputed
      const b2 = barsOf(3001)
      const colB = registry.computeFor(def, b2, { period: 20, maType, source: 'close' }, { source: Float64Array.from(b2, (b) => b.c) }).ma
      expect(maIncrementalStats().rowsComputed - before, maType).toBe(1)
      expectExact(colB, oracle(maType, Float64Array.from(b2, (b) => b.c), 20, 3001, b2.map((b) => b.v)), `${maType} computeFor append`)
    }
  })
})
