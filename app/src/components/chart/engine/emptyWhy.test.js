// (2026-12-28) Why a series holds no rows, in the server's own words: the one reader, and that the bars route's
// `history` reaches it through the real fetch (`secondaryBars`).
import { describe, it, expect, afterEach, vi } from 'vitest'
import { emptyWhyOf, emptyReadSentence, emptyWhyInSentence } from './emptyWhy.js'
import { computeFor, columnErrors } from './nativeRegistry'
import { storeTickerOf, resolveFormulaSymbols, OTHER_SYMBOL_REFUSAL } from './otherSymbols'
import { ensureSecondaryBars, cachedBars, clearSecondaryBars, SOURCE_STATUS } from './secondaryBars.js'
import { notDrawnNote } from '../builder/studio/scriptCodeWords.js'

const WHY = "SCR:SHORT_FLOAT_PCT on SPY holds no values yet: UCT's screener history archive holds no session with this column for SPY (the archive begins 2006-01-03), so no bar is drawn."

describe('emptyWhyOf', () => {
  it('is the server\'s sentence without its closing stop', () => {
    expect(emptyWhyOf({ bars: [], status: 'no_data', why: WHY })).toBe(WHY.slice(0, -1))
    expect(emptyWhyOf({ bars: [], why: '  held nowhere...  ' })).toBe('held nowhere')
  })
  it('⛔ CONTROL: an entry that holds rows has no why, whatever it carries', () => {
    expect(emptyWhyOf({ bars: [{ t: '2026-01-02', c: 1 }], why: WHY })).toBe('')
  })
  it('is empty for no entry, no reason, or a reason that is not text', () => {
    expect(emptyWhyOf(null)).toBe('')
    expect(emptyWhyOf({ bars: [], status: 'no_data' })).toBe('')
    expect(emptyWhyOf({ bars: [], why: 7 })).toBe('')
  })
})

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)) }

describe('the bars route\'s reason reaches the entry', () => {
  afterEach(() => { clearSecondaryBars() })
  const ask = async (symbol, payload) => {
    ensureSecondaryBars(symbol, 'D', 20000, vi.fn(() => Promise.resolve(payload)))
    await settle()
    return cachedBars(symbol, 'D', 20000)
  }

  it('⭐ an empty answer with `history` is NO_DATA and keeps the sentence', async () => {
    const entry = await ask('SCR:SHORT_FLOAT_PCT@SPY', { ticker: 'SCR:SHORT_FLOAT_PCT@SPY', tf: 'D', bars: [], pit: true, history: WHY })
    expect(entry.status).toBe(SOURCE_STATUS.NO_DATA)
    expect(emptyWhyOf(entry)).toBe(WHY.slice(0, -1))
  })
  it('⛔ CONTROL: an empty answer with no `history` carries no why', async () => {
    const entry = await ask('QQQ', { ticker: 'QQQ', tf: 'D', bars: [] })
    expect(entry.status).toBe(SOURCE_STATUS.NO_DATA)
    expect('why' in entry).toBe(false)
  })
  it('a refusal (`note`) stays a refusal: its words are the note, never a why', async () => {
    const entry = await ask('SCR:NOPE@SPY', { ticker: 'SCR:NOPE@SPY', tf: 'D', bars: [], note: 'SCR:NOPE is not one of the screener columns a formula reads.', history: WHY })
    expect(entry.status).toBe(SOURCE_STATUS.UNSUPPORTED)
    expect(emptyWhyOf(entry)).toBe('')
  })
  it('an answer WITH rows keeps no why, whatever its `history` says of where it begins', async () => {
    const entry = await ask('SCR:RS_RATING_3M@SPY', { ticker: 'SCR:RS_RATING_3M@SPY', tf: 'D', bars: [{ t: '2006-01-04', o: 54, h: 54, l: 54, c: 54, v: 0 }], history: 'SCR:RS_RATING_3M on SPY begins 2006-01-04.' })
    expect(entry.status).toBe(SOURCE_STATUS.AVAILABLE)
    expect('why' in entry).toBe(false)
  })
})

describe('the formula lane says the reason', () => {
  const TICKER = 'AAII:BULLS'
  const CHART = ['2026-11-16', '2026-11-17', '2026-11-18'].map((t, i) => ({ time: t, open: 10 + i, high: 11 + i, low: 9 + i, close: 10 + i, volume: 100 }))
  const def = { id: 'u_aaii', name: 'aaii', version: 1, compute: { kind: 'ast', ast: { type: 'sym', value: TICKER, args: [{ type: 'series', name: 'close' }] } },
    plots: [{ key: 'a', style: 'line' }], meta: {} }
  const REASON = 'AAII:BULLS holds no values yet: UCT is still gathering this survey'
  const ctxOf = (entry) => ({ tf: 'D', symbol: { ticker: 'SPY', exchange: 'AMEX' }, newestBarIsForming: false, historyFromListing: false,
    exchangeOf: () => null, secondary: new Map(entry ? [[storeTickerOf(TICKER), entry]] : []) })
  const refusalOf = (entry) => resolveFormulaSymbols(def, ctxOf(entry)).refused.find((r) => r.ticker === TICKER)

  it('⭐ a settled empty series with a reason is refused in the server\'s words', () => {
    const r = refusalOf({ status: 'no_data', bars: [], why: `${REASON}.` })
    expect(r.code).toBe(OTHER_SYMBOL_REFUSAL.NO_BARS)
    expect(r.pending).toBe(false)
    expect(r.reason).toBe(emptyReadSentence(TICKER, REASON))
    expect(emptyWhyInSentence(r.reason)).toBe(REASON)
    // and it is the sentence the chart's own computation carries
    const err = columnErrors(computeFor(def, CHART, undefined, ctxOf({ status: 'no_data', bars: [], why: `${REASON}.` }))).a
    expect(err.message).toContain(REASON)
  })
  it('(2026-12-30) under a program it is one plain line, and any other stop is said as it is', () => {
    const { reason } = refusalOf({ status: 'unsupported', bars: [] })
    expect(notDrawnNote(`This indicator reads \`${TICKER}\`: ${reason}`)).toBe(`It is not drawn: it reads ${TICKER}, which has no bars on this timeframe here.`)
    expect(notDrawnNote('not drawn: it reads the 60-minute timeframe.')).toBe('It is not drawn: it reads the 60-minute timeframe.')
  })
  it('⛔ CONTROL: with no reason, and while still loading, the sentence is the one it always was', () => {
    expect(refusalOf({ status: 'no_data', bars: [] }).reason).toContain('timeframe are not in hand (no_data)')
    const loading = refusalOf({ status: 'loading', bars: [], why: `${REASON}.` })
    expect(loading.pending).toBe(true)
    expect(loading.reason).toContain('timeframe are not in hand (loading)')
    expect(refusalOf(null).pending).toBe(true)
  })
  it('the reader finds the reason only in the maker\'s sentence', () => {
    expect(emptyWhyInSentence(emptyReadSentence('X:Y', 'a: b, so c'))).toBe('a: b, so c')
    expect(emptyWhyInSentence("`SPY`'s bars for this timeframe are not in hand (no_data)")).toBe('')
    expect(emptyWhyInSentence(null)).toBe('')
  })
})
