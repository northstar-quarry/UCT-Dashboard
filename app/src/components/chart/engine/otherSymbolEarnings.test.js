// ─── ⭐⭐ (2026-11-30) — ANOTHER SYMBOL'S EARNINGS, READ BY A FORMULA: `sym('EV-FRA-D0@NVDA', close)` ───────────────────
//
// PR #3494 left `request.earnings` / earnings reads of ANOTHER symbol refused (`other-symbol:event-symbol`): the events
// supply was keyed to the chart's own symbol. A formula now reads another symbol's earnings reports (actual EPS, its
// estimate, the days since each report, one report at a time) spelled `<read>@<SYMBOL>`, from THAT symbol's entry of the
// same door (`financialKeyOf`), placed on this chart's bars by the same point-in-time rule. Every other read of another
// symbol is refused by name (`other-symbol:financial-symbol`); Pine's `request.earnings("NASDAQ:NVDA")` keeps its refusal.
// Every expected number is worked out by hand from the fixtures below.
import { describe, it, expect } from 'vitest'
import CATALOG from './pineDataCatalog.json'
import { financialReadOf, financialOtherSymbolServed, financialKeyOf, financialKeySymbol, isFinancialKey, FINANCIAL_KEY,
  FINANCIAL_TICKER } from './pineFinancial'
import { EVENT_VENUE, eventOtherSymbolTicker, EVENT_TICKER } from './pineEvents'
import { financialDecision, resolveFormulaSymbols, staticallyUnservable, financialSymbolsNeeded, financialNeeded,
  fetchableOtherSymbols, OTHER_SYMBOL_REFUSAL as R } from './otherSymbols'
import { chartBarsWindows, ensureChartSources } from './useSecondarySources'
import { clearFinancial } from './financialSupply'
import { FORMULA_DATA_READS, formulaDataReadOf, parseFormula } from './ast/parse.js'
import { applyPatch } from '../builder/authoring/applyPatch'

const S = (name) => ({ type: 'series', name })
const SYM = (value) => ({ type: 'sym', value, args: [S('close')] })
const O = (name, ...args) => ({ type: 'op', name, args })

// DAILY BARS of the CHART (AAPL): every weekday Monday 5 to Wednesday 14 January 2026
const DAYS = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-12', '2026-01-13', '2026-01-14']
const DAILY = DAYS.map((t, j) => ({ t, o: 100 + j, h: 102 + j, l: 99 + j, c: 100 + j + 0.5, v: 5000 }))
const P = (knownFrom, periodEnd, v, publicAt) => ({ publicAt, knownFrom, periodEnd, v, method: 'direct', staleFrom: null })
const doc = (symbol, fields) => ({ status: 'available', symbol, rev: '1', financial: {
  schema: 'uct.pine-financial/v1', symbol, family: 'financial', familyState: 'ok', state: 'ready', refreshedAt: 1, fields } })
// NVDA's FOUR REPORTS (actual 1, 2, 3, 4; estimate 0.5 less), each known from the session after its date
const NVDA = { state: 'ok', knownFrom: '2026-01-06', points: [
  P('2026-01-06', '2026-01-05', 1, 1), P('2026-01-08', '2026-01-07', 2, 2), P('2026-01-12', '2026-01-09', 3, 3),
  P('2026-01-14', '2026-01-13', 4, 4)] }
const NVDA_EST = { ...NVDA, points: NVDA.points.map((p) => ({ ...p, v: p.v - 0.5 })) }
// AAPL's own (the chart's), with other numbers, so a read that fell back to the chart's own would show
const AAPL = { ...NVDA, points: NVDA.points.map((p) => ({ ...p, v: p.v * 10 })) }
const FIELDS_NVDA = { 'UCT_EARNINGS_EPS_ACTUAL:D': NVDA, 'UCT_EARNINGS_EPS_ESTIMATE:D': NVDA_EST,
  'UCT_EARNINGS_DAYS_SINCE:D': { ...NVDA, points: NVDA.points.map((p) => ({ ...p, v: Date.parse(`${p.periodEnd}T00:00:00Z`) / 86400000 })) } }
const CTX = (entries, tf = 'D') => ({ tf, symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, chartBars: DAILY,
  secondary: new Map(entries) })
const BOTH = CTX([[FINANCIAL_KEY, doc('AAPL', { 'UCT_EARNINGS_EPS_ACTUAL:D': AAPL })], [financialKeyOf('NVDA'), doc('NVDA', FIELDS_NVDA)]])
const closes = (d) => d.series.map((r) => [r.t, Number.isFinite(r.c) ? Math.round(r.c * 1000) / 1000 : null])

describe('the spelling, the vocabulary and the supply key', () => {
  it('⭐ `<read>@<SYMBOL>` reads that symbol, said of it, for exactly the reads the catalog serves that way', () => {
    const r = formulaDataReadOf('EV-FRA-D0@NVDA')
    expect(r).toMatchObject({ ticker: 'EV-FRA-D0@NVDA', symbol: 'NVDA', field: 'UCT_EARNINGS_EPS_ACTUAL', venue: '@event' })
    expect(r.words.startsWith("NVDA's reported earnings per share (actual)")).toBe(true)
    expect(formulaDataReadOf('EV-FRA-D0@NVDA')).toBe(r)                       // one object per spelling
    expect(formulaDataReadOf('EV-FRA-D0')).toBe(FORMULA_DATA_READS['EV-FRA-D0'])
    // DERIVED: the vocabulary marks a read `otherSymbol` exactly when the catalog's field is served that way
    const byCode = Object.fromEntries(Object.entries(CATALOG.families.financial.fields)
      .filter(([k, s]) => !k.startsWith('_') && s && typeof s === 'object').map(([, s]) => [s.code, s]))
    const marked = Object.values(FORMULA_DATA_READS).filter((e) => e.otherSymbol === true).map((e) => e.ticker)
    expect(marked.length).toBe(24)
    for (const e of Object.values(FORMULA_DATA_READS)) {
      const m = /^EV-F([A-Z]{2})-/.exec(e.ticker)
      expect(e.otherSymbol === true, e.ticker).toBe(!!m && e.family === 'financial' && financialOtherSymbolServed(byCode[m[1]]))
    }
    expect(marked.filter((t) => t.startsWith('EV-FRG') || t.startsWith('EV-FNE') || t.startsWith('EV-FED'))).toEqual([])
  })
  it('⛔ a read not served that way, or a symbol not shaped like a listing, is no vocabulary read', () => {
    for (const t of ['EV-FRG-D0@NVDA', 'EV-FNE-D0@NVDA', 'EV-FED-Q0@NVDA', 'EV-FRA-D0@nvda', 'EV-FRA-D0@TOOLONG',
      'EV-FRA-D0@', 'EV-FRA-D0@NV@DA', 'COT:ES:COMM@NVDA']) expect(formulaDataReadOf(t), t).toBe(null)
  })
  it('the formula box parses the served spelling and refuses the others', () => {
    expect(parseFormula("sym('EV-FRA-D0@NVDA', close)").ok).toBe(true)
    expect(parseFormula("sym('EV-FRA-DB2@NVDA', close)").ast).toEqual(SYM('EV-FRA-DB2@NVDA'))
    expect(parseFormula("sym('EV-FRG-D0@NVDA', close)").guard).toBe('canonicalise:symbol')
  })
  it('the supply key is the financial door\'s, never a bars key', () => {
    expect(financialKeyOf('NVDA')).toBe('@financial:NVDA')
    expect(financialKeyOf('')).toBe(FINANCIAL_KEY)
    expect(financialKeySymbol('@financial:NVDA')).toBe('NVDA')
    expect(financialKeySymbol(FINANCIAL_KEY)).toBe('')
    expect(isFinancialKey('NVDA')).toBe(false)
    expect(isFinancialKey('@financial:NVDA') && isFinancialKey(FINANCIAL_KEY)).toBe(true)
    expect(chartBarsWindows(['@financial:NVDA', 'SPY'], 'D', 300, 'AAPL').map((w) => w.key)).toEqual(['SPY'])
  })
  it('⭐ the chart asks the financial door for THAT symbol, once, and files it under its key', async () => {
    clearFinancial()
    const asked = []
    const fetcher = (url) => { asked.push(url); return new Promise(() => {}) }
    const map = ensureChartSources(['@financial:NVDA'], 'D', 300, fetcher, 'AAPL')
    expect(map.get('@financial:NVDA')).toMatchObject({ status: 'loading', symbol: 'NVDA' })
    ensureChartSources(['@financial:NVDA'], 'D', 300, fetcher, 'AAPL')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(asked).toEqual(['/api/pine/financial/NVDA'])
    clearFinancial()
  })
})

describe('placed point in time on this chart\'s bars, from that symbol\'s entry', () => {
  it('⭐ the latest report: NVDA\'s 1, 2, 3, 4, each from the session after its report date', () => {
    expect(closes(financialDecision('EV-FRA-D0@NVDA', BOTH))).toEqual([['2026-01-06', 1], ['2026-01-07', 1],
      ['2026-01-08', 2], ['2026-01-09', 2], ['2026-01-12', 3], ['2026-01-13', 3], ['2026-01-14', 4]])
  })
  it('⭐ one report back (DB1) and the estimate, counted by report', () => {
    expect(closes(financialDecision('EV-FRA-DB1@NVDA', BOTH))).toEqual([['2026-01-08', 1], ['2026-01-09', 1],
      ['2026-01-12', 2], ['2026-01-13', 2], ['2026-01-14', 3]])
    expect(closes(financialDecision('EV-FRS-D0@NVDA', BOTH)).map((r) => r[1])).toEqual([0.5, 0.5, 1.5, 1.5, 2.5, 2.5, 3.5])
  })
  it('⭐ the days since NVDA\'s report, on each of this chart\'s days', () => {
    // reports dated 01-05, 01-07, 01-09, 01-13: 01-06 is 1 day after the first, 01-12 is 3 days after 01-09
    expect(closes(financialDecision('EV-FRD-D0@NVDA', BOTH)).map((r) => r[1])).toEqual([1, 2, 1, 2, 3, 4, 1])
  })
  it('⭐ IDENTICAL placement: the same as the chart\'s own read on a chart whose own symbol had those reports', () => {
    const own = CTX([[FINANCIAL_KEY, doc('NVDA', FIELDS_NVDA)]])
    own.symbol = { ticker: 'NVDA', exchange: 'NASDAQ' }
    for (const t of ['EV-FRA-D0', 'EV-FRA-DB1', 'EV-FRA-DB3', 'EV-FRS-D0', 'EV-FRD-D0', 'EV-FRD-DB2']) {
      expect(closes(financialDecision(`${t}@NVDA`, BOTH)), t).toEqual(closes(financialDecision(t, own)))
    }
  })
  it('⛔ never the chart\'s own figures: with only the chart\'s own entry it waits for NVDA\'s, naming NVDA', () => {
    const d = financialDecision('EV-FRA-D0@NVDA', CTX([[FINANCIAL_KEY, doc('AAPL', { 'UCT_EARNINGS_EPS_ACTUAL:D': AAPL })]]))
    expect(d).toMatchObject({ code: R.FINANCIAL_UNAVAILABLE, pending: true })
    expect(d.reason).toContain("NVDA's")
    // and an answer filed under NVDA that is ANOTHER symbol's document is no answer for NVDA
    const wrong = financialDecision('EV-FRA-D0@NVDA', CTX([[financialKeyOf('NVDA'), doc('AAPL', FIELDS_NVDA)]]))
    expect(wrong.pending).toBe(true)
  })
  it('refusals by name, as the chart\'s own read has them, naming the other symbol', () => {
    const none = CTX([[financialKeyOf('NVDA'), { status: 'available', symbol: 'NVDA', financial: { symbol: 'NVDA', familyState: 'none' } }]])
    expect(financialDecision('EV-FRA-D0@NVDA', none)).toMatchObject({ code: R.FINANCIAL_NONE })
    expect(financialDecision('EV-FRA-D0@NVDA', none).reason).toContain('NVDA')
    const dark = CTX([[financialKeyOf('NVDA'), { status: 'dark', symbol: 'NVDA', httpStatus: 404 }]])
    expect(financialDecision('EV-FRA-D0@NVDA', dark).code).toBe(R.FINANCIAL_NOT_AVAILABLE)
    expect(financialDecision('EV-FRA-D0@NVDA', { ...BOTH, tf: '5' }).code).toBe(R.FINANCIAL_TIMEFRAME)
    expect(financialDecision('EV-FRD-D0@NVDA', { ...BOTH, tf: '2W' }).code).toBe(R.FINANCIAL_TIMEFRAME)
  })
})

describe('what stays refused, by name', () => {
  it('⛔ a read of another symbol the catalog does not serve that way: `other-symbol:financial-symbol`, with why', () => {
    const gap = staticallyUnservable('EV-FRG-D0@NVDA', EVENT_VENUE)
    expect(gap.code).toBe(R.FINANCIAL_SYMBOL)
    expect(gap.reason).toContain('daily bars')
    const cur = staticallyUnservable('EV-FNE-D0@NVDA', EVENT_VENUE)
    expect(cur.code).toBe(R.FINANCIAL_SYMBOL)
    expect(cur.reason).toContain('current level')
    const filing = staticallyUnservable('EV-FED-Q0@NVDA', EVENT_VENUE)
    expect(filing.code).toBe(R.FINANCIAL_SYMBOL)
    expect(filing.reason).toContain('earnings reports')
    expect(staticallyUnservable('EV-FRA-D0@NVDA', EVENT_VENUE)).toBe(null)
    expect(financialReadOf('EV-FRA-D0@NVDA')).toMatchObject({ symbol: 'NVDA', symbolRefused: false })
    expect(financialReadOf('EV-FRA-D0')).toMatchObject({ symbol: null, symbolRefused: false })
  })
  it('⛔ the spelling written by a script as a symbol is the engine\'s internal name, refused by name', () => {
    expect(EVENT_TICKER.test('EV-FRA-D0@NVDA')).toBe(true)
    expect(FINANCIAL_TICKER.test('EV-FRA-D0@NVDA')).toBe(true)
    expect(staticallyUnservable('EV-FRA-D0@NVDA', '').code).toBe(R.EVENT_SPELLING)
  })
  it('⛔ Pine\'s `request.earnings` of another symbol keeps its refusal (`other-symbol:event-symbol`)', () => {
    const t = eventOtherSymbolTicker('EV-EA-01')
    expect(t).toBe('EV-EA-XS')
    expect(staticallyUnservable(t, EVENT_VENUE).code).toBe(R.EVENT_SYMBOL)
    expect(staticallyUnservable(eventOtherSymbolTicker('EV-FRA-D0'), EVENT_VENUE).code).toBe(R.FINANCIAL_SYMBOL)
  })
})

describe('a formula that reads it, end to end', () => {
  const DEF = { id: 'u_nvda_eps', compute: { kind: 'ast', ast: O('-', SYM('EV-FRA-D0@NVDA'), SYM('EV-FRS-D0@NVDA')) },
    plots: [{ key: 'value', style: 'line' }], meta: { formulaDataReads: ['EV-FRA-D0@NVDA', 'EV-FRS-D0@NVDA'] } }
  it('⭐ the chart asks NVDA\'s financial door (not the chart\'s, not the bars route) and the bind serves both reads', () => {
    expect(financialSymbolsNeeded(DEF)).toEqual(['NVDA'])
    expect(financialNeeded(DEF)).toBe(false)
    expect(fetchableOtherSymbols(DEF)).toEqual([])
    const r = resolveFormulaSymbols(DEF, BOTH)
    expect(r.refused).toEqual([])
    expect(Object.keys(r.symbols).sort()).toEqual(['EV-FRA-D0@NVDA', 'EV-FRS-D0@NVDA'])
  })
  it('⭐ the patch gate stamps it, counts NVDA as a symbol read, and refuses it on a chart it is not served on', () => {
    const env = (tree) => ({ contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [],
      ops: [{ op: 'create', name: 'NVDA surprise', placement: 'pane', outputs: [{ key: 's', label: 'Surprise', tree }] }] })
    const ok = applyPatch(null, env(DEF.compute.ast), { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    expect(ok.status, JSON.stringify(ok.errors)).toBe('applied')
    expect(ok.definition.meta.formulaDataReads).toEqual(['EV-FRA-D0@NVDA', 'EV-FRS-D0@NVDA'])
    const intraday = applyPatch(null, env(DEF.compute.ast), { gateCtx: { tf: '15', symbol: 'AAPL' } })
    expect(intraday.status).not.toBe('applied')
    expect(JSON.stringify(intraday.errors)).toContain('tree:data-read')
    // ⛔ a read not served for another symbol is refused BY NAME at the gate, with why
    const gap = applyPatch(null, env(SYM('EV-FRG-D0@NVDA')), { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    expect(gap.status).not.toBe('applied')
    expect(JSON.stringify(gap.errors)).toContain('tree:data-read')
    expect(JSON.stringify(gap.errors)).toContain('daily bars of the symbol it is about')
  })
})
