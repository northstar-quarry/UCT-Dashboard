// @vitest-environment node
// truthPrice — R5 of one intraday truth: a lake price at 4 decimals is decimal HALF-UP on its exact 1e-6 integer.
// The cases are SHARED with the Python half (tests/test_history_lake_intraday_truth.py reads the same file and holds
// tools/history_lake/intraday_truth.py price4 and Python's own round to both columns).
import { describe, it, expect } from 'vitest'
import cases from './truthPrice.cases.json'
import { serverPrice, truthPrice } from './price'
import { lakeBar } from '../barStore/historyFeed'

const units = (p) => Math.round(p * 1e4)

describe('truthPrice: the arbiter\'s grain (R5), held to the shared cases', () => {
  it(`answers every one of the ${cases.cases.length} cases with the half-up column`, () => {
    const wrong = cases.cases.filter((c) => units(truthPrice(c.raw / 1e6)) !== c.halfup)
    expect(wrong).toEqual([])
  })

  it('the server mirror answers the python_round column, so the cases really separate the two rules', () => {
    const wrong = cases.cases.filter((c) => units(serverPrice(c.raw / 1e6)) !== c.python_round)
    expect(wrong).toEqual([])
    expect(cases.cases.filter((c) => c.halfup !== c.python_round).length).toBeGreaterThan(5)
  })

  it('a price at 4 decimals is returned as the same double', () => {
    for (const x of [0.7001, 12.5, 237.33, 1e-4, 9876543.2105]) expect(Object.is(truthPrice(x), serverPrice(x))).toBe(true)
  })

  it('an off-grid (split-adjusted) price keeps the server\'s rule; non-numbers pass through', () => {
    const adj = 0.70005 / 3
    expect(truthPrice(adj)).toBe(serverPrice(adj))
    for (const x of [0, -0, NaN, Infinity, null, undefined, '1']) expect(Object.is(truthPrice(x), x)).toBe(true)
  })
})

describe('truthPrice paints what bars-api STORES for a settled half-tick', () => {
  it(`answers the tier's value on every measured bar (${cases.tier.length}), where serverPrice would not`, () => {
    expect(cases.tier.length).toBeGreaterThanOrEqual(3)
    for (const c of cases.tier) {
      expect(units(truthPrice(c.raw / 1e6))).toBe(c.tier)
      expect(units(serverPrice(c.raw / 1e6))).not.toBe(c.tier)
    }
  })
})

describe('lakeBar takes the arbiter\'s grain for prices', () => {
  it('the sub-$1 half-tick of PR0 (file 0.70005) enters the store as the vendor\'s settled 0.7001, not 0.7', () => {
    const cols = { t: [1765000000], o: [0.70005], h: [0.70185], l: [0.70005], c: [0.70305], v: [1234.987654] }
    expect(lakeBar(cols, 0)).toEqual({ t: 1765000000, o: 0.7001, h: 0.7019, l: 0.7001, c: 0.7031, v: 1234 })
  })
})
