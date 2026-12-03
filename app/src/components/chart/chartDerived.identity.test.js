// ⚡ (2026-11-30, the flip's in-render derivations) a new array of the same row reuses the prior's points BY ROW IDENTITY
// (the prior's own source rows, `_srcOf`): nothing is compared or recomputed for a row (and its predecessor) the store kept.
//   D1 the output equals a full derive: plain, net-change and sunrise; one row appended, one row changed (a new object)
//   D2 a new same-content array (the same row objects): nothing built, nothing compared
//   D3 a trimmed window (the first row had a predecessor in the prior): equal to a full derive
//   D4 chartTimesFor: a new array of the same row converts only the bar times the last array did not hold
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ohlcBaseOf, closeDataOf, derivedRowStats, __resetDerivedRowStatsForTests } from './chartDerived'
import { chartTimesFor } from './neighborFrames'

const T0 = 1_700_000_040
const row = (i, k = 0) => Object.freeze({ t: T0 + i * 60, o: 10 + (i % 7) + k, h: 13 + (i % 5) + k, l: 8 + (i % 3) + k, c: 10 + ((i * 3) % 7) + k, v: 100 + i })
const series = (a, b) => Array.from({ length: b - a }, (_, j) => row(a + j))
const adj = (t) => t + 3600
const CASES = [
  ['ohlc plain', (bars, priors) => ohlcBaseOf(bars, false, adj, null, priors)],
  ['ohlc sunrise', (bars, priors) => ohlcBaseOf(bars, true, adj, null, priors)],
  ['close plain', (bars, priors) => closeDataOf(bars, { plain: true }, adj, null, priors)],
  ['close netchange', (bars, priors) => closeDataOf(bars, { plain: false, mode: 'netchange', up: 'g', down: 'r' }, adj, null, priors)],
]
beforeEach(() => { __resetDerivedRowStatsForTests() })

describe('derived points are reused by row identity', () => {
  it('D1 the output equals a full derive (one appended, one changed row)', () => {
    for (const [name, f] of CASES) {
      const a = series(0, 2000)
      const prev = f(a, null)
      const b = a.slice(); b[1000] = row(1000, 5); b.push(row(2000))
      __resetDerivedRowStatsForTests()
      const got = f(b, [prev])
      const { built, compared } = derivedRowStats()
      expect(got, name).toEqual(f(b, null))
      expect(built, `${name}: built`).toBeLessThanOrEqual(3)
      expect(compared, `${name}: compared`).toBeLessThanOrEqual(3)
    }
  })
  it('D2 a new same-content array: nothing built, nothing compared', () => {
    for (const [name, f] of CASES) {
      const a = series(0, 5000)
      const prev = f(a, null)
      __resetDerivedRowStatsForTests()
      const got = f(a.slice(), [prev])
      expect(derivedRowStats().built, name).toBe(0)
      expect(derivedRowStats().compared, name).toBe(0)
      expect(got.every((p, i) => p === prev[i]), name).toBe(true)
    }
  })
  it('D3 a trimmed window equals a full derive', () => {
    for (const [name, f] of CASES) {
      const a = series(0, 1000)
      const prev = f(a, null)
      const b = a.slice(100)
      expect(f(b, [prev]), name).toEqual(f(b, null))
    }
  })
  it('D4 chartTimesFor converts only the new bar times', () => {
    const fn = vi.fn(adj)
    const a = series(0, 3000)
    expect(chartTimesFor(a, fn)).toEqual(a.map((b) => adj(b.t)))
    fn.mockClear()
    const b = [...a.slice(10), row(3000), row(3001)]
    expect(chartTimesFor(b, fn)).toEqual(b.map((x) => adj(x.t)))
    expect(fn.mock.calls.length).toBe(2)
  })
})
