// ⭐⭐ E106 (2026-11-29) — THE LAG FORM: "revenue growth versus the same quarter a year ago", point in time.
// `EV-F<code>-<Q|T>B<k>` reads the figure for the period k quarters before the latest one known on each bar, as UCT held it
// at that point's publication (`pineFinancial.js::lagFinancialField`), matched by PERIOD END so an amended filing never
// shifts the count. Rails by hand.
import { describe, it, expect } from 'vitest'
import { lagFinancialField, financialReadOf, FINANCIAL_KEY } from './pineFinancial'
import { FORMULA_DATA_READS } from './ast/parse.js'
import { computeFor, columnErrors } from './nativeRegistry'
import { applyPatch } from '../builder/authoring/applyPatch'

// quarterly revenue, six quarters, each public some weeks after its period; Q3-2025 AMENDED later (a second point, same period)
const P = (publicAt, knownFrom, periodEnd, v) => ({ publicAt, knownFrom, periodEnd, v, method: 'direct', staleFrom: '2027-01-01' })
const FIELD = { state: 'ok', knownFrom: '2024-11-01', points: [
  P(1, '2024-11-01', '2024-09-30', 100),
  P(2, '2025-02-01', '2024-12-31', 110),
  P(3, '2025-05-01', '2025-03-31', 120),
  P(4, '2025-08-01', '2025-06-30', 130),
  P(5, '2025-11-01', '2025-09-30', 150),
  P(6, '2025-11-20', '2025-09-30', 151),     // the 10-Q/A for the same quarter
  P(7, '2026-02-01', '2025-12-31', 170),
] }

describe('lagFinancialField', () => {
  it('⭐ four back is the same quarter a year earlier, by period end; the amendment does not shift it', () => {
    const lag = lagFinancialField(FIELD, 4).points
    expect(lag.map((p) => [p.periodEnd, p.v])).toEqual([
      ['2024-09-30', null], ['2024-12-31', null], ['2025-03-31', null], ['2025-06-30', null],
      ['2025-09-30', 100], ['2025-09-30', 100],           // Q3-2025 against Q3-2024, both the original and the amendment
      ['2025-12-31', 110],                                 // Q4-2025 against Q4-2024: never 120 (counting points would give it)
    ])
  })
  it('one back is the previous quarter, as UCT held it then: the amendment is read only once it is public', () => {
    // ⛔ and a RESTATEMENT of Q2 published long after: Q3's bars were drawn before it existed and never read it
    const PLUS = { ...FIELD, points: [...FIELD.points, P(8, '2026-05-01', '2026-03-31', 175), P(9, '2026-06-01', '2025-06-30', 999)] }
    const lag = lagFinancialField(PLUS, 1).points
    expect(lag.find((p) => p.publicAt === 7).v).toBe(151)   // Q4's previous quarter is Q3 as amended (public by then)
    expect(lag.find((p) => p.publicAt === 5).v).toBe(130)   // Q3's previous quarter is Q2
  })
  it('a period UCT did not hold is a gap, never a neighbour', () => {
    const holed = { ...FIELD, points: FIELD.points.filter((p) => p.periodEnd !== '2024-09-30') }
    expect(lagFinancialField(holed, 4).points.find((p) => p.publicAt === 5).v).toBe(null)
  })
  it('the lag form parses only as B1..B8 of a quarterly or trailing period, or YB1..YB3 of a fiscal year, and is in the vocabulary in its words', () => {
    expect(financialReadOf('EV-FRV-QB4')).toMatchObject({ field: 'TOTAL_REVENUE', period: 'FQ', lag: 4, gaps: false })
    expect(financialReadOf('EV-FRV-Q0').lag).toBe(null)
    expect(financialReadOf('EV-FRV-YB4')).toBe(null)
    // ⭐ fundamentals depth (2026-11-30): B1..B8 for a quarter, YB1..YB3 for a fiscal year (fundamentalsDepth.test.js)
    expect(financialReadOf('EV-FRV-QB2')).toMatchObject({ field: 'TOTAL_REVENUE', period: 'FQ', lag: 2, lagMonths: 3 })
    expect(financialReadOf('EV-FRV-QB9')).toBe(null)
    expect(financialReadOf('EV-FRV-YB3')).toMatchObject({ field: 'TOTAL_REVENUE', period: 'FY', lag: 3, lagMonths: 12 })
    expect(FORMULA_DATA_READS['EV-FRV-QB4'].words).toContain('a year earlier')
  })
})

describe('year-over-year revenue growth through the member path', () => {
  const DAYS = ['2025-11-03', '2025-11-04', '2025-11-21', '2025-11-24', '2026-02-02', '2026-02-03']
  const CHART = DAYS.map((t, i) => ({ t, o: 10, h: 11, l: 9, c: 10, v: 1000 + i }))
  const cur = { type: 'sym', value: 'EV-FRV-Q0', args: [{ type: 'series', name: 'close' }] }
  const ago = { type: 'sym', value: 'EV-FRV-QB4', args: [{ type: 'series', name: 'close' }] }
  // (current / a year earlier - 1) * 100
  const tree = { type: 'op', name: '*', args: [{ type: 'op', name: '-', args: [{ type: 'op', name: '/', args: [cur, ago] },
    { type: 'num', value: 1 }] }, { type: 'num', value: 100 }] }
  const DOC = { schema: 'uct.pine-financial/v1', symbol: 'AAPL', family: 'financial', familyState: 'ok', state: 'ready',
    refreshedAt: 1, fields: { 'TOTAL_REVENUE:FQ': FIELD } }
  const CTX = { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, historyFromListing: false,
    secondary: new Map([[FINANCIAL_KEY, { status: 'available', financial: DOC, symbol: 'AAPL', rev: '1' }]]), exchangeOf: () => null }
  it('⭐ each bar reads its own growth: 50% from Q3 (150 vs 100), 51% once the amendment lands, 54.5% from Q4 (170 vs 110)', () => {
    const env = { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [],
      ops: [{ op: 'create', name: 'Revenue growth', placement: 'pane', outputs: [{ key: 'g', label: 'YoY', tree }] }] }
    const r = applyPatch(null, env, { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    expect(r.definition.meta.formulaDataReads).toEqual(['EV-FRV-Q0', 'EV-FRV-QB4'])
    const cols = computeFor(r.definition, CHART, undefined, CTX)
    expect(Object.values(columnErrors(cols))).toEqual([])
    const got = Array.from(cols[Object.keys(cols)[0]]).map((v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null))
    expect(got).toEqual([50, 50, 51, 51, 54.5, 54.5])
  })
})
