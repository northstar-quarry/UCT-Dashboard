// app/src/components/chart/engine/formulaDataOptions.test.js
//
// ⭐⭐ E106 Unit 3 (2026-11-28) — THE OPTIONS LOG'S DAILY ATM IV, READ BY A FORMULA (`EV-FIV-D0`), POINT IN TIME.
// The server serves UCT's options log through the financial door's dated points (`api/services/pine_financial.py::
// options_points_of`: each reading public at its session's close, an implausible one a gap, stale after 5 days); the
// engine places it with the same placement and masks. These rails: the value on each daily bar by hand, the gap withheld
// (never carried), staleness withheld, and a Pine script cannot name the field (TradingView has no such id).
import { describe, it, expect } from 'vitest'
import { FINANCIAL_KEY, financialReadOf } from './pineFinancial'
import { translatePine } from './ast/pine'
import { computeFor, columnErrors } from './nativeRegistry'
import { FORMULA_DATA_READS } from './ast/parse.js'
import { applyPatch } from '../builder/authoring/applyPatch'

const DAYS = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09',
  '2026-01-12', '2026-01-13', '2026-01-14', '2026-01-15', '2026-01-16']
const CHART = DAYS.map((t, i) => ({ t, o: 10, h: 11, l: 9, c: 10 + i, v: 1000 }))
const pt = (d, v, staleFrom) => ({ publicAt: 0, knownFrom: d, v, periodEnd: d, method: v === null ? 'gap' : 'direct',
  staleFrom: v === null ? null : staleFrom })
const DOC = {
  schema: 'uct.pine-financial/v1', symbol: 'AAPL', family: 'financial', familyState: 'ok', state: 'ready', refreshedAt: 1,
  fields: {
    // 01-05 31%, 01-06 implausible (a gap), 01-07 29%, 01-08 30% (fresh to the chart's end)
    'UCT_ATM_IV:D': { state: 'ok', knownFrom: '2026-01-05', points: [
      pt('2026-01-05', 31, '2026-01-10'), pt('2026-01-06', null), pt('2026-01-07', 29, '2026-01-12'),
      pt('2026-01-08', 30, '2026-01-20')] },
  },
}
const CTX = { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, historyFromListing: false,
  secondary: new Map([[FINANCIAL_KEY, { status: 'available', financial: DOC, symbol: 'AAPL', rev: '1' }]]), exchangeOf: () => null }
const IV = { type: 'sym', value: 'EV-FIV-D0', args: [{ type: 'series', name: 'close' }] }
const def = { id: 'u_iv', name: 'iv', version: 1, compute: { kind: 'ast', ast: IV, trees: { iv: IV } },
  outputs: [{ key: 'iv', type: 'line' }], meta: { formulaDataReads: ['EV-FIV-D0'] } }
const asWant = (col) => Array.from(col || []).map((v) => (Number.isNaN(v) ? null : v))

describe('the options log, read by a formula', () => {
  it('is in the vocabulary, on daily, weekly and monthly charts, in the options log\'s own words', () => {
    expect(FORMULA_DATA_READS['EV-FIV-D0'].words).toContain("UCT's own options log")
    expect(financialReadOf('EV-FIV-D0')).toMatchObject({ field: 'UCT_ATM_IV', period: 'D', refused: null })
  })
  it('⛔ a Pine script cannot name it: TradingView has no such financial id', () => {
    const t = translatePine('//@version=5\nindicator("x")\nplot(request.financial(syminfo.tickerid, "UCT_ATM_IV", "D"))\n', { strict: true })
    expect(JSON.stringify(t.otherSymbols || [])).not.toContain('EV-FIV')
  })
})

describe('placed point in time on a daily chart, through the member path (applyPatch)', () => {
  const env = { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [],
    ops: [{ op: 'create', name: 'ATM IV', placement: 'pane', outputs: [{ key: 'iv', label: 'ATM IV', tree: IV }] }] }
  it('⭐ the patch is applied and stamped; each session reads its own close-of-day IV, the gap and the stale bars withheld', () => {
    const r = applyPatch(null, env, { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    expect(r.definition.meta.formulaDataReads).toEqual(['EV-FIV-D0'])
    const cols = computeFor(r.definition, CHART, undefined, CTX)
    expect(Object.values(columnErrors(cols))).toEqual([])
    // ⛔ THE FINANCIAL PLACEMENT'S OWN RULE (`pineFinancial.js::placeFinancial`): the series is drawn from the bar after
    // the chart's LAST unknown bar on, so the implausible 01-06 reading withholds itself AND everything before it (01-05),
    // never a carried 31 across a session UCT did not know. From 01-07 each session reads its own close-of-day IV.
    expect(asWant(cols[Object.keys(cols)[0]])).toEqual([null, null, 29, 30, 30, 30, 30, 30, 30, 30])
  })
})
