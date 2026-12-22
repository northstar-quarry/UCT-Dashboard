// ─── ⭐⭐ E107 (2026-11-30) — EARNINGS AS EVENTS, AND UCT DATA ON A CHART BELOW A DAY ─────────────────────────────────
//
// * the NEXT scheduled report is a CURRENT value (the GEX wall pattern): placed on a chart it lands on the bar of the
//   session it was computed in and on NO earlier bar;
// * past reports are read one REPORT at a time (`EV-F<code>-DB<k>`, `reportLagField`), counted by report, point in time;
// * the days since a report and the move across it are derived on the chart's own DAILY bars;
// * U-DAILY: a data read inside `tf(x, 'D')` on a 5 minute chart is placed on the DAILY bars by the daily chart's own
//   decision and shows THE LAST FINISHED DAY: a 10:00 bar of day D reads day D-1's value, never today's.
// Every expected number is worked out by hand from the fixtures below.
import { describe, it, expect } from 'vitest'
import { financialReadOf, reportLagField, deriveReportField, FINANCIAL_KEY } from './pineFinancial'
import { financialDecision, resolveFormulaSymbols, OTHER_SYMBOL_REFUSAL } from './otherSymbols'
import { dailyReadSupplyFor, dailyReadNeeds } from './dailyReadSupply'
import { frameKey } from './mtfProjection'
import { SOURCE_STATUS } from './secondaryBars'
import { interpret } from './ast/interpret'
import { FORMULA_DATA_READS } from './ast/parse.js'
import { applyPatch } from '../builder/authoring/applyPatch'

const S = (name) => ({ type: 'series', name })
const SYM = (value) => ({ type: 'sym', value, args: [S('close')] })
const TF = (value, child) => ({ type: 'tf', value, args: [child] })
const O = (name, ...args) => ({ type: 'op', name, args })

// DAILY BARS: every weekday Monday 5 to Wednesday 14 January 2026; row j opens at 100 + j and closes at 100 + j + 0.5
const DAYS = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-12', '2026-01-13', '2026-01-14']
const DAILY = DAYS.map((t, j) => ({ t, o: 100 + j, h: 102 + j, l: 99 + j, c: 100 + j + 0.5, v: 5000 }))
const P = (knownFrom, periodEnd, v, staleFrom = null, publicAt = Date.parse(`${knownFrom}T00:00:00Z`) / 1000) =>
  ({ publicAt, knownFrom, periodEnd, v, method: 'direct', staleFrom })
const CTX = (fields) => ({ tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, chartBars: DAILY,
  secondary: new Map([[FINANCIAL_KEY, { status: 'available', symbol: 'AAPL', rev: '1', financial: {
    schema: 'uct.pine-financial/v1', symbol: 'AAPL', family: 'financial', familyState: 'ok', state: 'ready', refreshedAt: 1, fields } }]]) })
const closes = (d) => d.series.map((r) => [r.t, Number.isFinite(r.c) ? Math.round(r.c * 1000) / 1000 : null])

describe('the next scheduled report: a CURRENT value only', () => {
  const NEXT = { state: 'ok', current: true, knownFrom: '2026-01-14',
    points: [{ publicAt: 1, knownFrom: '2026-01-14', v: 15, periodEnd: '2026-01-14', method: 'current', staleFrom: '2026-01-15' }] }
  it('⭐ lands on today\'s bar and never on an earlier one (every earlier bar is withheld, never back-filled)', () => {
    const d = financialDecision('EV-FNE-D0', CTX({ 'UCT_NEXT_EARNINGS_DAYS:D': NEXT }))
    expect(closes(d)).toEqual([['2026-01-14', 15]])
  })
  it('a schedule UCT does not hold is refused by name', () => {
    const d = financialDecision('EV-FNE-D0', CTX({ 'UCT_NEXT_EARNINGS_DAYS:D': { state: 'none', points: [], why: 'no schedule' } }))
    expect(d.code).toBe(OTHER_SYMBOL_REFUSAL.FINANCIAL_NONE)
  })
  it('is in the vocabulary as a current read (its past values refused at both gates)', () => {
    expect(FORMULA_DATA_READS['EV-FNE-D0'].current).toBe(true)
    expect(FORMULA_DATA_READS['EV-FND-D0'].current).toBe(true)
    expect(FORMULA_DATA_READS['EV-FNS-D0'].current).toBe(true)
  })
})

// FOUR REPORTS: actual 1, 2, 3, 4, each known from the session after its date
const REPORTS = { state: 'ok', knownFrom: '2026-01-06', points: [
  P('2026-01-06', '2026-01-05', 1, null, 1), P('2026-01-08', '2026-01-07', 2, null, 2),
  P('2026-01-12', '2026-01-09', 3, null, 3), P('2026-01-14', '2026-01-13', 4, null, 4)] }

describe('past reports, one report at a time', () => {
  it('⭐ DB<k> is the report k before the latest one known on each bar; too few before it is withheld', () => {
    expect(reportLagField(REPORTS, 2).points.map((p) => p.v)).toEqual([null, null, 1, 2])
    const d = financialDecision('EV-FRA-DB1', CTX({ 'UCT_EARNINGS_EPS_ACTUAL:D': REPORTS }))
    // 01-06 and 01-07 have no report before the first (withheld); 01-08 reads report 1, 01-12 report 2, 01-14 report 3
    expect(closes(d)).toEqual([['2026-01-08', 1], ['2026-01-09', 1], ['2026-01-12', 2], ['2026-01-13', 2], ['2026-01-14', 3]])
  })
  it('the latest report reads as `request.earnings` carries it (from the session after each report date)', () => {
    const d = financialDecision('EV-FRA-D0', CTX({ 'UCT_EARNINGS_EPS_ACTUAL:D': REPORTS }))
    expect(closes(d).map((r) => r[1])).toEqual([1, 1, 2, 2, 3, 3, 4])
  })
  it('the report form parses only as DB1..DB7 of a field read one report at a time', () => {
    expect(financialReadOf('EV-FRA-DB7')).toMatchObject({ field: 'UCT_EARNINGS_EPS_ACTUAL', period: 'D', lag: 7, reportLag: 7 })
    expect(financialReadOf('EV-FRA-DB8')).toBe(null)
    expect(financialReadOf('EV-FRR-DB1').refused).toContain('not read one earnings report at a time')
    // fundamentals depth (#3491) made QB1..QB8 readable; past QB8 there is still no form
    expect(financialReadOf('EV-FRV-QB9')).toBe(null)
  })
})

describe('derived on the chart\'s own daily bars', () => {
  it('⭐ the move across a report: the last close before its date to the first open after it', () => {
    // a report dated Wednesday 01-07 (row 2): close of 01-06 (row 1, 101.5) to the open of 01-08 (row 3, 103)
    const f = deriveReportField({ points: [P('2026-01-08', '2026-01-07', 0)] }, DAILY, 'gap')
    expect(Math.round(f.points[0].v * 1e6) / 1e6).toBe(Math.round((103 / 101.5 - 1) * 100 * 1e6) / 1e6)
    // a Saturday report (01-10): close of Friday 01-09 (row 4, 104.5) to the open of Monday 01-12 (row 5, 105)
    const sat = deriveReportField({ points: [P('2026-01-12', '2026-01-10', 0)] }, DAILY, 'gap')
    expect(Math.round(sat.points[0].v * 1e6) / 1e6).toBe(Math.round((105 / 104.5 - 1) * 100 * 1e6) / 1e6)
  })
  it('⛔ a session missing between the two bars is a gap, never a move across a missing day', () => {
    const holed = DAILY.filter((b) => b.t !== '2026-01-06')
    expect(deriveReportField({ points: [P('2026-01-08', '2026-01-07', 0)] }, holed, 'gap').points[0].v).toBe(null)
  })
  it('⭐ the days since the latest report, counted in calendar days on each bar', () => {
    const DAYNUM = { state: 'ok', knownFrom: '2026-01-06', points: [
      P('2026-01-06', '2026-01-05', 20458, null, 1), P('2026-01-12', '2026-01-09', 20462, null, 2)] }   // 01-05, 01-09
    const d = financialDecision('EV-FRD-D0', CTX({ 'UCT_EARNINGS_DAYS_SINCE:D': DAYNUM }))
    expect(closes(d)).toEqual([['2026-01-06', 1], ['2026-01-07', 2], ['2026-01-08', 3], ['2026-01-09', 4],
      ['2026-01-12', 3], ['2026-01-13', 4], ['2026-01-14', 5]])
  })
  it('a derived field is refused by name on a weekly chart (it is computed on daily bars)', () => {
    const d = financialDecision('EV-FRG-D0', { ...CTX({}), tf: 'W' })   // (2026-12-22) the days since are placed there now
    expect(d.code).toBe(OTHER_SYMBOL_REFUSAL.FINANCIAL_TIMEFRAME)
  })
})

// ─── U-DAILY: a 5 minute chart, 10:00 New York (EST = UTC-5) on Monday 12, Tuesday 13, Wednesday 14 ─────────────────
const CHART = ['2026-01-12', '2026-01-13', '2026-01-14'].map((d, i) =>
  ({ t: Date.parse(`${d}T15:00:00Z`) / 1000, o: 200 + i, h: 201 + i, l: 199 + i, c: 200 + i, v: 1000 }))
// trailing EPS: 1 known from Tuesday 01-06, 2 known from Tuesday 01-13 (public during that session)
const EPS = { state: 'ok', knownFrom: '2026-01-06', points: [P('2026-01-06', '2025-09-30', 1, '2027-01-01', 1),
  P('2026-01-13', '2025-12-31', 2, '2027-01-01', 2)] }
const READ = TF('D', SYM('EV-FED-T0'))
const DEF = { id: 'u_pe', compute: { kind: 'ast', ast: O('/', S('close'), READ) }, plots: [{ key: 'value', style: 'line' }],
  meta: { formulaDataReads: ['EV-FED-T0'] } }
const entry = (bars) => ({ status: SOURCE_STATUS.AVAILABLE, bars, newestBarIsForming: false })

describe('U-DAILY — UCT data on a chart below a day is the LAST FINISHED DAY', () => {
  const ctx = CTX({ 'EARNINGS_PER_SHARE_DILUTED:TTM': EPS })
  it('⭐ a 10:00 bar of day D reads day D-1\'s figure: Tuesday\'s new figure first shows on Wednesday', () => {
    const got = dailyReadSupplyFor(DEF, new Map([[frameKey('D', 'AAPL'), entry(DAILY)]]), 'AAPL', '5', {},
      { secondary: ctx.secondary, symbol: ctx.symbol })
    expect(Object.keys(got.frame.symbols)).toEqual(['EV-FED-T0'])
    const col = Array.from(interpret(READ, CHART, {}, undefined, undefined, { tf: '5', frames: { D: got.frame } }))
    expect(col).toEqual([1, 1, 2])
  })
  it('⛔ a data read is never fetched as bars for the daily frame', () => {
    expect(dailyReadNeeds(DEF, 'AAPL')).toEqual(['AAPL'])
  })
  it('⭐ the chart-level bind leaves it to the daily frame; a bare read below a day keeps its refusal by name', () => {
    expect(resolveFormulaSymbols(DEF, { ...ctx, tf: '5', chartBars: CHART }).refused).toEqual([])
    const bare = { ...DEF, compute: { kind: 'ast', ast: O('/', S('close'), SYM('EV-FED-T0')) } }
    const r = resolveFormulaSymbols(bare, { ...ctx, tf: '5', chartBars: CHART })
    expect(r.refused.map((x) => x.code)).toEqual([OTHER_SYMBOL_REFUSAL.FINANCIAL_TIMEFRAME])
  })
  it('⭐ the patch gate admits the read inside the last finished day below a day, and refuses it bare by name', () => {
    const env = (tree) => ({ contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [],
      ops: [{ op: 'create', name: 'P/E', placement: 'pane', outputs: [{ key: 'pe', label: 'P/E', tree }] }] })
    const ok = applyPatch(null, env(O('/', S('close'), READ)), { gateCtx: { tf: '15', symbol: 'AAPL' } })
    expect(ok.status, JSON.stringify(ok.errors)).toBe('applied')
    expect(ok.definition.meta.formulaDataReads).toEqual(['EV-FED-T0'])
    const bare = applyPatch(null, env(O('/', S('close'), SYM('EV-FED-T0'))), { gateCtx: { tf: '15', symbol: 'AAPL' } })
    expect(bare.status).not.toBe('applied')
    expect(JSON.stringify(bare.errors)).toContain('tree:data-read')
    // ⛔ a current level is never read through the last finished day (it has no past)
    const cur = applyPatch(null, env(TF('D', SYM('EV-FNE-D0'))), { gateCtx: { tf: '15', symbol: 'AAPL' } })
    expect(cur.status).not.toBe('applied')
  })
})
