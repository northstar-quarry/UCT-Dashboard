// app/src/components/chart/engine/fundamentalsDepth.test.js
//
// ─── ⭐ FUNDAMENTALS DEPTH (2026-11-30) — QB1..QB8 AND FY0..FY3 ON REAL FILINGS ──────────────────────────────────────
//
// The points the financial door serves for three real issuers (EDGAR company facts, `tests/fixtures/fundamentals_depth/
// served_fields.json`, written and held equal to the server's own derivation by `tests/test_fundamentals_depth.py`),
// read the way a formula reads them: `lagFinancialField` (k quarters back, or k fiscal years back over the FY field) and
// `placeFinancial` (each value on the first session whose close follows its filing's public instant). Every expected
// value is the figure the company filed (named beside it), never a number this engine produced.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { lagFinancialField, placeFinancial, financialReadOf, FINANCIAL_KEY } from './pineFinancial'
import { FORMULA_DATA_READS } from './ast/parse.js'
import { computeFor, columnErrors } from './nativeRegistry'
import { applyPatch } from '../builder/authoring/applyPatch'

const REPO = path.resolve(process.cwd(), '..')
const SERVED = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/fundamentals_depth/served_fields.json'), 'utf8')).fields
const field = (sym, key) => SERVED[sym][key]
const last = (f) => f.points[f.points.length - 1]
const at = (f, periodEnd) => f.points.filter((p) => p.periodEnd === periodEnd).pop()
const lagAt = (f, k, months, periodEnd) => at(lagFinancialField(f, k, months), periodEnd)

describe('QB1..QB8: NVIDIA diluted EPS, eight quarters back, as known when its Q2 FY2027 10-Q became public', () => {
  // NVIDIA 10-Qs / 10-Ks, diluted EPS on today's share basis (the 10:1 split of 2024-06-10 applied to earlier filings)
  const WANT = [2.39, 1.76, 1.30, 1.08, 0.76, 0.90, 0.78, 0.67]   // Q1 FY27 back to Q2 FY25
  const eps = field('NVDA', 'EARNINGS_PER_SHARE_DILUTED:FQ')
  it('Q0 is 2.46 (quarter ended 2026-07-26), and each B<k> is the quarter k back, by period end', () => {
    expect(last(eps)).toMatchObject({ periodEnd: '2026-07-26', knownFrom: '2026-08-27' })
    expect(last(eps).v).toBeCloseTo(2.46, 9)
    WANT.forEach((v, i) => {
      const p = lagAt(eps, i + 1, 3, '2026-07-26')
      expect(p.v, `QB${i + 1}`).toBeCloseTo(v, 9)
    })
  })
  it('a quarter the store did not hold that far back is a gap, never a neighbour', () => {
    const first = eps.points[0]
    expect(lagFinancialField(eps, 8, 3).points[0].v).toBe(null)
    expect(first.periodEnd < '2022-01-01').toBe(true)
  })
  it('the lag forms parse to 1..8 quarters, and the vocabulary carries each in its words', () => {
    for (let k = 1; k <= 8; k += 1) {
      expect(financialReadOf(`EV-FED-QB${k}`)).toMatchObject({ field: 'EARNINGS_PER_SHARE_DILUTED', period: 'FQ', lag: k, lagMonths: 3 })
      expect(FORMULA_DATA_READS[`EV-FED-QB${k}`], `EV-FED-QB${k}`).toBeTruthy()
      expect(FORMULA_DATA_READS[`EV-FED-TB${k}`], `EV-FED-TB${k}`).toBeTruthy()
    }
    expect(FORMULA_DATA_READS['EV-FED-QB8'].words).toContain('two years earlier (eight quarters before the latest one)')
    expect(financialReadOf('EV-FED-QB9')).toBe(null)
  })
})

describe('FY0..FY3: the fiscal years as their 10-Ks reported them, never a quarter', () => {
  it('Apple: FY2026 8.98, FY2025 7.46, FY2024 6.08, FY2023 6.13 (10-Ks for the years ended 2026-09-26 back)', () => {
    const fy = field('AAPL', 'EARNINGS_PER_SHARE_DILUTED:FY')
    expect(last(fy).v).toBeCloseTo(8.98, 9)
    expect([1, 2, 3].map((k) => lagAt(fy, k, 12, '2026-09-26').v)).toEqual([7.46, 6.08, 6.13])
  })
  it('NVIDIA: FY2026 4.90, FY2025 2.94, FY2024 1.193, FY2023 0.174 (11.93 and 1.74 as filed, before the 10:1 split)', () => {
    const fy = field('NVDA', 'EARNINGS_PER_SHARE_DILUTED:FY')
    expect(last(fy).v).toBeCloseTo(4.90, 9)
    const got = [1, 2, 3].map((k) => lagAt(fy, k, 12, '2026-01-25').v)
    ;[2.94, 1.193, 0.174].forEach((v, i) => expect(got[i]).toBeCloseTo(v, 9))
  })
  it('FY steps only at fiscal year ends: every FY point is a year apart; the quarterly read at that end is Q4, not the year', () => {
    for (const sym of ['AAPL', 'MSFT', 'NVDA']) {
      const fy = field(sym, 'EARNINGS_PER_SHARE_DILUTED:FY')
      const q = field(sym, 'EARNINGS_PER_SHARE_DILUTED:FQ')
      for (const p of fy.points) {
        expect(p.method).toBe('fiscal_year')
        const q4 = at(q, p.periodEnd)
        if (q4) expect(q4.v).toBeLessThan(p.v)
      }
    }
    expect(financialReadOf('EV-FED-YB3')).toMatchObject({ period: 'FY', lag: 3, lagMonths: 12 })
    expect(financialReadOf('EV-FED-YB4')).toBe(null)
    // a fiscal-year lag of a figure UCT serves no fiscal year of is refused by name
    expect(financialReadOf('EV-FEQ-YB1').refused).toMatch(/served for `FQ` only/)
  })
  it('placed on the 10-K\'s session: NVIDIA\'s FY2026 10-K (accepted 2026-02-25 16:42 ET, after the close) lands 2026-02-26', () => {
    const fy = field('NVDA', 'EARNINGS_PER_SHARE_DILUTED:FY')
    const bars = ['2026-02-24', '2026-02-25', '2026-02-26', '2026-02-27'].map((t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 }))
    const fy0 = placeFinancial(false, fy, bars, 'D')
    expect(fy0.series.map((r) => r.c)).toEqual([2.94, 2.94, 4.9, 4.9])
    const fy1 = placeFinancial(false, lagFinancialField(fy, 1, 12), bars, 'D')
    expect(fy1.series.map((r) => r.c)).toEqual([1.193, 1.193, 2.94, 2.94])
  })
})

describe('a restatement never rewrites what a bar already read', () => {
  it('an amended FY2025 10-K published later is read only from its own filing on', () => {
    const fy = field('NVDA', 'EARNINGS_PER_SHARE_DILUTED:FY')
    const amended = { ...fy, points: [...fy.points, { publicAt: last(fy).publicAt + 86400 * 100, knownFrom: '2026-06-08',
      v: 3.33, periodEnd: '2025-01-26', method: 'fiscal_year', staleFrom: '2026-08-15' }] }
    // the FY2026 point (2026-02-26) read FY2025 as 2.94; the restatement published in June never reaches it
    expect(lagAt(amended, 1, 12, '2026-01-25').v).toBe(2.94)
    const bars = ['2026-02-26', '2026-06-05'].map((t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 }))
    expect(placeFinancial(false, lagFinancialField(amended, 1, 12), bars, 'D').series.map((r) => r.c)).toEqual([2.94, 2.94])
  })
  it('the same for eight quarters back: a later restatement of an old quarter never moves QB8 on an earlier bar', () => {
    const eps = field('NVDA', 'EARNINGS_PER_SHARE_DILUTED:FQ')
    const amended = { ...eps, points: [...eps.points, { publicAt: last(eps).publicAt + 86400 * 30, knownFrom: '2026-09-28',
      v: 9.99, periodEnd: '2024-07-28', method: 'direct', staleFrom: '2027-01-01' }] }
    expect(lagAt(amended, 8, 3, '2026-07-26').v).toBe(0.67)
  })
})

// ── through the member path: "EPS growth accelerating three quarters in a row" ───────────────────────────────────────
const sym = (t) => ({ type: 'sym', value: t, args: [{ type: 'series', name: 'close' }] })
const op = (name, ...args) => ({ type: 'op', name, args })
const num = (value) => ({ type: 'num', value })
const q = (k) => (k === 0 ? 'EV-FED-Q0' : `EV-FED-QB${k}`)
const growth = (k) => op('-', op('/', sym(q(k)), sym(q(k + 4))), num(1))
const all = (...xs) => xs.reduce((a, b) => op('&&', a, b))
const ACCEL = op('?:', all(op('>', growth(0), growth(1)), op('>', growth(1), growth(2)), op('>', growth(2), growth(3)),
  ...[4, 5, 6, 7].map((k) => op('>', sym(q(k)), num(0)))), num(1), num(0))

describe('the "3 quarters of EPS acceleration" example on NVIDIA\'s filings', () => {
  // Each bar reads the four year-over-year growth rates as known then (diluted EPS, today's share basis):
  //   2025-11-20 (Q3 FY26 10-Q): 1.30/0.78 +67%, 1.08/0.67 +61%, 0.76/0.598 +27%, 0.90/0.492 +83%: the oldest is higher, no
  //   2026-02-25 (the FY26 10-K is accepted 16:42 ET, after the close): the same four, no
  //   2026-02-26 (FY26 10-K in force): 1.76/0.90 +96%, 1.30/0.78 +67%, 1.08/0.67 +61%, 0.76/0.598 +27%: accelerating
  //   2026-05-21 (Q1 FY27 10-Q): 2.39/0.76 +214%, +96%, +67%, +61%: accelerating
  //   2026-08-26 (the Q2 10-Q is accepted 16:36 ET, after the close): as on 2026-05-21
  //   2026-08-27 (Q2 FY27 10-Q): 2.46/1.08 +128% is below +214%: no
  const DAYS = ['2025-11-20', '2026-02-25', '2026-02-26', '2026-05-21', '2026-08-26', '2026-08-27']
  const CHART = DAYS.map((t, i) => ({ t, o: 10, h: 11, l: 9, c: 10, v: 1000 + i }))
  const DOC = { schema: 'uct.pine-financial/v1', symbol: 'NVDA', family: 'financial', familyState: 'ok', state: 'ready',
    refreshedAt: 1, fields: { 'EARNINGS_PER_SHARE_DILUTED:FQ': field('NVDA', 'EARNINGS_PER_SHARE_DILUTED:FQ') } }
  const CTX = { tf: 'D', symbol: { ticker: 'NVDA', exchange: 'NASDAQ' }, newestBarIsForming: false, historyFromListing: false,
    secondary: new Map([[FINANCIAL_KEY, { status: 'available', financial: DOC, symbol: 'NVDA', rev: '1' }]]), exchangeOf: () => null }
  it('⭐ marks the bars from the filing that made the third acceleration known, and only while it holds', () => {
    const env = { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [],
      ops: [{ op: 'create', name: 'EPS acceleration', placement: 'pane', outputs: [{ key: 'acc', label: 'Accelerating', tree: ACCEL }] }] }
    const r = applyPatch(null, env, { gateCtx: { tf: 'D', symbol: 'NVDA' } })
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    expect([...r.definition.meta.formulaDataReads].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map(q).sort())
    const cols = computeFor(r.definition, CHART, undefined, CTX)
    expect(Object.values(columnErrors(cols))).toEqual([])
    expect(Array.from(cols[Object.keys(cols)[0]])).toEqual([0, 0, 1, 1, 1, 0])
  })
})

describe('a fiscal year back, through the member path (EV-FED-YB1 steps a YEAR, never a quarter)', () => {
  it('NVIDIA: FY2024 1.193 until the FY2026 10-K lands, then FY2025 2.94', () => {
    const DAYS = ['2026-02-25', '2026-02-26']
    const CHART = DAYS.map((t, i) => ({ t, o: 10, h: 11, l: 9, c: 10, v: 1000 + i }))
    const DOC = { schema: 'uct.pine-financial/v1', symbol: 'NVDA', family: 'financial', familyState: 'ok', state: 'ready',
      refreshedAt: 1, fields: { 'EARNINGS_PER_SHARE_DILUTED:FY': field('NVDA', 'EARNINGS_PER_SHARE_DILUTED:FY') } }
    const CTX = { tf: 'D', symbol: { ticker: 'NVDA', exchange: 'NASDAQ' }, newestBarIsForming: false, historyFromListing: false,
      secondary: new Map([[FINANCIAL_KEY, { status: 'available', financial: DOC, symbol: 'NVDA', rev: '1' }]]), exchangeOf: () => null }
    const env = { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [],
      ops: [{ op: 'create', name: 'EPS a year back', placement: 'pane', outputs: [{ key: 'y1', label: 'FY-1', tree: sym('EV-FED-YB1') }] }] }
    const r = applyPatch(null, env, { gateCtx: { tf: 'D', symbol: 'NVDA' } })
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    const cols = computeFor(r.definition, CHART, undefined, CTX)
    expect(Object.values(columnErrors(cols))).toEqual([])
    expect(Array.from(cols[Object.keys(cols)[0]])).toEqual([1.193, 2.94])
  })
})
