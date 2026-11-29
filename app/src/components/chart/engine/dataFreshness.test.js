// app/src/components/chart/engine/dataFreshness.test.js
//
// ─── ⭐⭐ H10 (2026-11-29) — DATA HEALTH: A LATE UCT DATA FEED IS NAMED ON THE CHART, NEVER DRAWN STALE ─────────────────
//
// The server's `freshness` block (`api/services/data_freshness.py`) rides the bars answer (`secondaryBars.js::_read`)
// onto the entry; the bind marks the served series (`otherSymbols.js::markDataFreshness`); the evaluator withholds every
// chart bar on or after `lateFrom` and names it per bar `other-symbol:data-late` (`interpret.js::dataLateMask`,
// `symAlignmentMasks`); the strip says when each read last updated, where its history begins, and why a late bar is not
// drawn (`nativeRegistry.externalReadNotices`). Hand-checked fixtures:
//   * the AAII survey of Wednesday 2026-11-18, its next survey due (published) Thursday 2026-11-26, one day of slack:
//     `lateFrom` 2026-11-28 (a Saturday), so the first late SESSION is Monday 2026-11-30, chart bar index 9 below.
//     The feed STOPPED: the rows a stale server would hand (the 11-18 value carried to 12-04) are handed anyway, and
//     the chart still withholds from bar 9 on;
//   * the same feed ON SCHEDULE (its `lateFrom` after the chart's newest bar): every value is byte-identical to the
//     same read with no freshness at all;
//   * ⛔ CONTROL (the mutation proof, `ci/mutants/h10-data-late.json`): with the deadline check removed the stale value
//     is drawn on bar 9, and this file fails.
import { describe, it, expect } from 'vitest'
import { computeFor, columnErrors, externalReadNotices } from './nativeRegistry'
import { withheldBarsReport } from './astColumns'
import { storeTickerOf, OTHER_SYMBOL_REFUSAL as R, dataFreshnessRecordOf, resolveFormulaSymbols } from './otherSymbols'
import { publicationScheduleOf, fetchSecondaryBars, clearSecondaryBars } from './secondaryBars'
import { DATA_LATE_CODE, DATA_FRESHNESS_CODE, SERIES_FRESHNESS, dataLateMask } from './ast/interpret'

// The chart: every session 2026-11-16 .. 2026-12-04 (Thanksgiving, 11-26, is not one).
const DAYS = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-23', '2026-11-24',
  '2026-11-25', '2026-11-27', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']
//              index:  0 .. 7 are 11-16 .. 11-25, 8 = 11-27, 9 = 11-30 (the first late session), 13 = 12-04
const FIRST_LATE = 9
const CHART = DAYS.map((t, i) => ({ t, o: 10, h: 11, l: 9, c: 10 + i, v: 1000 }))
// AAII Bullish: 37.5 for the survey of Wednesday 11-11 (on the bars from 11-11), 41.25 from Wednesday 11-18, carried
// (`step_to_daily`'s flat bars) onto every later session a stale server hands: the feed stopped after 11-18.
const ROWS = DAYS.map((t) => (t < '2026-11-18' ? 37.5 : 41.25))
  .map((c, i) => ({ t: DAYS[i], o: c, h: c, l: c, c, v: 0 }))
const LATE = { rule: 'weekly-survey', lastUpdated: '2026-11-18', historyBegins: '1987-07-24', nextDue: '2026-11-26',
  lateFrom: '2026-11-28' }
const ON_SCHEDULE = { ...LATE, lastUpdated: '2026-12-02', nextDue: '2026-12-10', lateFrom: '2026-12-12' }

const TICKER = 'AAII:BULLS'
const SYM = { type: 'sym', value: TICKER, args: [{ type: 'series', name: 'close' }] }
const def = (tree = SYM) => ({ id: 'u_aaii', name: 'aaii', version: 1, compute: { kind: 'ast', ast: tree },
  plots: [{ key: 'a', style: 'line' }], meta: {} })
const ctxWith = (freshness) => ({ tf: 'D', symbol: { ticker: 'SPY', exchange: 'AMEX' }, newestBarIsForming: false,
  historyFromListing: false, exchangeOf: () => null,
  secondary: new Map([[storeTickerOf(TICKER), { status: 'available', bars: ROWS, ...(freshness ? { freshness } : {}) }]]) })
const W = null
const asWant = (col) => Array.from(col || []).map((v) => (Number.isNaN(v) ? W : v))
const run = (freshness, tree) => {
  const d = def(tree)
  const cols = computeFor(d, CHART, undefined, ctxWith(freshness))
  return { d, cols, values: asWant(cols.a), errors: Object.values(columnErrors(cols)) }
}

describe('a UCT data feed that STOPPED (AAII, last survey 2026-11-18)', () => {
  it('⭐ draws every bar before the day its next update was due plus slack, and withholds from the first late session on', () => {
    const { values, errors } = run(LATE)
    expect(errors).toEqual([])
    // hand-written: 37.5 on 11-16 / 11-17, the 11-18 survey from 11-18 through Friday 11-27 (it WAS the newest survey
    // until the next was due), and from Monday 11-30 nothing
    expect(values).toEqual([37.5, 37.5, 41.25, 41.25, 41.25, 41.25, 41.25, 41.25, 41.25, W, W, W, W, W])
    expect(values.indexOf(W)).toBe(FIRST_LATE)
  })
  it('names exactly those bars per bar, `other-symbol:data-late`', () => {
    const { cols } = run(LATE)
    const per = withheldBarsReport(cols).a[DATA_LATE_CODE]
    expect(Array.from(per)).toEqual(DAYS.map((_, i) => (i >= FIRST_LATE ? 1 : 0)))
    expect(R.DATA_LATE).toBe(DATA_LATE_CODE)
  })
  it('⭐ a tree reading back across the late day withholds every bar within its reach, never a stale input', () => {
    const SMA = { type: 'call', name: 'sma', args: [SYM, { type: 'num', value: 3 }] }
    const { values, cols } = run(LATE, SMA)
    expect(values.slice(FIRST_LATE)).toEqual([W, W, W, W, W])
    expect(values[FIRST_LATE - 1]).toBe(41.25)
    expect(Array.from(withheldBarsReport(cols).a[DATA_LATE_CODE]).slice(FIRST_LATE)).toEqual([1, 1, 1, 1, 1])
  })
  it('the strip says which data, when it last updated, when the next was due, and where its history begins', () => {
    const { d, cols } = run(LATE)
    const notes = externalReadNotices(d, cols)
    const late = notes.filter((n) => n.code === DATA_LATE_CODE)
    expect(late).toHaveLength(1)
    expect(late[0].reason).toContain('Not drawn from 2026-11-28')
    expect(late[0].reason).toContain('AAII Bullish')
    expect(late[0].reason).toContain('last updated 2026-11-18')
    expect(late[0].reason).toContain('next update was due by 2026-11-26')
    const fresh = notes.filter((n) => n.code === DATA_FRESHNESS_CODE)
    expect(fresh).toHaveLength(1)
    expect(fresh[0].reason).toContain('last updated 2026-11-18')
    expect(fresh[0].reason).toContain('history here begins 1987-07-24')
  })
})

describe('a UCT data feed ON SCHEDULE draws exactly what it drew', () => {
  it('⭐ byte-identical to the same read with no freshness at all, and no bar named late', () => {
    const a = run(ON_SCHEDULE)
    const b = run(null)
    expect(a.cols.a.length).toBe(b.cols.a.length)
    for (let i = 0; i < b.cols.a.length; i++) expect(Object.is(a.cols.a[i], b.cols.a[i])).toBe(true)
    const per = (withheldBarsReport(a.cols) || {}).a || {}
    expect(per[DATA_LATE_CODE]).toBeUndefined()
    const notes = externalReadNotices(a.d, a.cols)
    expect(notes.map((n) => n.code)).toEqual([DATA_FRESHNESS_CODE])
    expect(notes[0].reason).toContain('last updated 2026-12-02')
  })
  it('a read with no freshness block says nothing new (an older server, a symbol outside the vocabulary)', () => {
    const b = run(null)
    expect(externalReadNotices(b.d, b.cols)).toEqual([])
  })
})

describe('the record is read, never guessed', () => {
  it('the bars answer\'s block crosses to the entry, end to end, and the chart withholds from it', async () => {
    clearSecondaryBars()
    const fetcher = async () => ({ ticker: TICKER, tf: 'D', bars: ROWS, freshness: LATE })
    const entry = await fetchSecondaryBars(storeTickerOf(TICKER), 'D', 5000, fetcher)
    expect(entry.freshness).toEqual(LATE)
    const ctx = { ...ctxWith(null), secondary: new Map([[storeTickerOf(TICKER), entry]]) }
    const cols = computeFor(def(), CHART, undefined, ctx)
    expect(asWant(cols.a).indexOf(W)).toBe(FIRST_LATE)
    clearSecondaryBars()
  })
  it('the bars answer\'s block crosses to the entry as plain ISO days only', () => {
    expect(publicationScheduleOf({ freshness: { ...LATE, extra: 1 } })).toEqual(LATE)
    expect(publicationScheduleOf({ freshness: { ...LATE, lateFrom: 'soon' } }).lateFrom).toBe(null)
    expect(publicationScheduleOf({})).toBe(null)
  })
  it('⛔ a block whose late day cannot be read is no record: nothing is withheld on a guess', () => {
    expect(dataFreshnessRecordOf(TICKER, { freshness: { ...LATE, lateFrom: null } })).toBe(null)
    const { values } = run({ ...LATE, lateFrom: null })
    expect(values).toEqual(asWant(run(null).cols.a))
  })
  it('the bind marks a COPY: the held rows another read shares are never marked', () => {
    const ctx = ctxWith(LATE)
    const r = resolveFormulaSymbols(def(), ctx)
    expect(r.symbols[TICKER][SERIES_FRESHNESS]).toMatchObject({ ticker: TICKER, family: 'mi_sentiment', lateFrom: '2026-11-28' })
    expect(ROWS[SERIES_FRESHNESS]).toBeUndefined()
    expect(resolveFormulaSymbols(def(), ctx).symbols[TICKER]).toBe(r.symbols[TICKER])
  })
  it('dataLateMask asks only a top-level read (a nested one is withheld whole, unnamed, by the alignment mask)', () => {
    const r = resolveFormulaSymbols(def(), ctxWith(LATE))
    const m = dataLateMask(SYM, CHART, { symbols: r.symbols })
    expect(Array.from(m).indexOf(1)).toBe(FIRST_LATE)
    expect(dataLateMask(SYM, CHART, { symbols: {} })).toBe(null)
  })
})
