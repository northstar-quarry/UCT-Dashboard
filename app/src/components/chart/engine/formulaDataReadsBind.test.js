// app/src/components/chart/engine/formulaDataReadsBind.test.js
//
// ─── ⭐⭐ E106 (2026-11-28) — A FORMULA'S VOUCHED DATA READ IS SUPPLIED EXACTLY AS THE PINE LANE'S ─────────────────────
//
// A formula document whose builder minted a read of the formula data vocabulary carries it in `meta.formulaDataReads`
// (`otherSymbols.js::formulaDataReadsOf`), and that read is decided by the Pine lane's OWN decision (`resolveOtherSymbols`
// over the vouched records): the same placement, the same point-in-time masks, the same refusals. These rails hold:
//   * the same tree, as a Pine translation and as a vouched formula, computes the same values bar for bar on the
//     financial supply (the F1b fixture: figures public before the chart, a Saturday-dated one, a gap, staleness);
//   * the supply triggers fire for the vouched formula (`financialNeeded`), and its store tickers are untouched;
//   * ⛔ CONTROL: the same formula WITHOUT the record is refused by name and never fetched (an internal name typed into a
//     formula, or saved from the Pine tab, still reads nothing), and a record naming a ticker outside the vocabulary or
//     outside the document's trees vouches for nothing.
import { describe, it, expect } from 'vitest'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import { FINANCIAL_KEY } from './pineFinancial'
import { financialNeeded, fetchableOtherSymbols, formulaDataReadsOf, OTHER_SYMBOL_REFUSAL as R } from './otherSymbols'
import { computeFor, columnErrors } from './nativeRegistry'

const DAYS = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09',
  '2026-01-12', '2026-01-13', '2026-01-14', '2026-01-15', '2026-01-16']
const CHART = DAYS.map((t, i) => ({ t, o: 10, h: 11, l: 9, c: 10 + i, v: 1000 }))
const pt = (knownFrom, v, staleFrom = '2026-12-31') => ({ publicAt: 0, knownFrom, v, periodEnd: '2025-09-27',
  method: v === null ? 'gap' : 'direct', staleFrom: v === null ? null : staleFrom })
const DOC = {
  schema: 'uct.pine-financial/v1', symbol: 'AAPL', family: 'financial', familyState: 'ok', state: 'ready', refreshedAt: 1,
  fields: {
    'TOTAL_REVENUE:FQ': { state: 'ok', knownFrom: '2025-11-03', points: [
      pt('2025-11-03', 100), pt('2026-01-07', 120), pt('2026-01-10', 130), pt('2026-01-14', 140)] },
    'EARNINGS_PER_SHARE_DILUTED:FQ': { state: 'ok', knownFrom: '2025-11-03', points: [
      pt('2025-11-03', 1.0), pt('2026-01-08', null), pt('2026-01-13', 1.2)] },
  },
}
const CTX = { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, historyFromListing: false,
  secondary: new Map([[FINANCIAL_KEY, { status: 'available', financial: DOC, symbol: 'AAPL', rev: '1' }]]), exchangeOf: () => null }
const W = null
const asWant = (col) => Array.from(col).map((v) => (Number.isNaN(v) ? W : v))

/** The member door's document for `body`, and the SAME definition as a FORMULA document (its Pine origin and its
 *  translation's records removed), vouched by `reads` or carrying no record at all. */
function docs(body) {
  const d = memberPaneDefinition({ source: ['//@version=5', 'indicator("x")', body].join('\n'), id: 'u_pinefin', name: 'x' })
  expect(d.ok, d.reason).toBe(true)
  const pine = d.definition
  const formula = (reads) => {
    const meta = { ...pine.meta }
    delete meta.recurrenceOrigin
    delete meta.otherSymbols
    if (reads !== undefined) meta.formulaDataReads = reads
    return { ...pine, id: 'u_formfin', meta }
  }
  return { pine, formula, vouched: formula((pine.meta.otherSymbols || []).map((o) => o.ticker)) }
}
const col = (def) => {
  const cols = computeFor(def, CHART, undefined, CTX)
  return { errors: Object.values(columnErrors(cols)), values: asWant(cols[Object.keys(cols)[0]] || []) }
}

describe('a vouched formula data read', () => {
  it('⭐ revenue (FQ): the formula computes exactly the Pine translation, bar for bar', () => {
    const { pine, vouched } = docs('plot(request.financial(syminfo.tickerid, "TOTAL_REVENUE", "FQ"))')
    const a = col(pine)
    const b = col(vouched)
    expect(a.errors).toEqual([])
    expect(b.errors).toEqual([])
    expect(b.values).toEqual(a.values)
    expect(b.values).toEqual([100, 100, 120, 120, 120, 130, 130, 140, 140, 140])   // hand-written: the F1b placement
  })
  it('⭐ price over the latest diluted EPS: the gap is withheld, never carried, in both', () => {
    const { pine, vouched } = docs('plot(close / request.financial(syminfo.tickerid, "EARNINGS_PER_SHARE_DILUTED", "FQ"))')
    expect(col(vouched).values).toEqual(col(pine).values)
    expect(col(vouched).values.some((v) => v === W)).toBe(true)
  })
  it('the supply triggers fire for it, and nothing is fetched as a store ticker', () => {
    const { vouched } = docs('plot(request.financial(syminfo.tickerid, "TOTAL_REVENUE", "FQ"))')
    expect(formulaDataReadsOf(vouched)).toEqual(['EV-FRV-Q0'])
    expect(financialNeeded(vouched)).toBe(true)
    expect(fetchableOtherSymbols(vouched)).toEqual([])
  })
  it('⛔ CONTROL: the same formula with no record is refused by name and never fetched', () => {
    const { formula } = docs('plot(request.financial(syminfo.tickerid, "TOTAL_REVENUE", "FQ"))')
    const bare = formula(undefined)
    expect(formulaDataReadsOf(bare)).toEqual([])
    expect(financialNeeded(bare)).toBe(false)
    const cols = computeFor(bare, CHART, undefined, CTX)
    expect(JSON.stringify(Object.values(columnErrors(cols)))).toContain(R.EVENT_SPELLING)
  })
  it('⛔ a record naming a ticker outside the vocabulary, or outside the trees, vouches for nothing', () => {
    const { formula } = docs('plot(request.financial(syminfo.tickerid, "TOTAL_REVENUE", "FQ"))')
    expect(formulaDataReadsOf(formula(['EV-FZZ-Q0', 'EV-FRV-T0']))).toEqual([])
  })
})
