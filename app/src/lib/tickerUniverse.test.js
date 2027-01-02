// The ticker universe the symbol search reads at the keystroke (lib/tickerUniverse.js).
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { INDEX_NAMES } from '../data/barStore/indexFeed'
import { ensureTickerUniverse, ensureCommonShares, isIndexName, isKnownTicker, uniqueCompletion, hasLongerCompletion, noteTickerUniverseVersion, rankedCompletions, universeSample, cachedUniverseSample, __resetTickerUniverseForTests } from './tickerUniverse'

const LIST = ['GOOGL', 'GOOG', 'CRBG', 'CRBN', 'NVDA', 'nvo']
const fetchOk = (symbols = LIST, v = 'abc') => vi.fn(async () => ({ ok: true, json: async () => ({ v, symbols }) }))

beforeEach(() => { __resetTickerUniverseForTests() })

describe('tickerUniverse', () => {
  it('answers null before a list is held: callers keep their old behaviour', () => {
    expect(isKnownTicker('NVDA')).toBe(null)
    expect(uniqueCompletion('NV')).toBe(null)
  })

  it("a coin's pair is known with or without a list, and is listed only as the exact text", async () => {
    expect(isKnownTicker('btcusd')).toBe(true)
    expect(isKnownTicker('LUSD'), "four letters: a stock ticker's shape").toBe(null)
    await ensureTickerUniverse({ fetchImpl: fetchOk() })
    expect(isKnownTicker('BTCUSD')).toBe(true)
    expect(isKnownTicker('OPUSD'), 'a coin of two letters').toBe(true)
    expect(['BTCUS', 'LUSD', 'BTCUSDT', 'USD'].map(isKnownTicker)).toEqual([false, false, false, false])
    expect(rankedCompletions('SOLUSD', 3, { exactOther: true })).toEqual(['SOLUSD'])
    expect(rankedCompletions('SOLUSD', 3), 'the visible list keeps its rows').toEqual([])
  })

  // (2027-01-02) Mutation proof: `INDEXES.has(t)` taken out of isKnownTicker -> red at the first line; a name missing -> red at the second
  it('an index is known with or without a list, and is listed only as the exact text', async () => {
    expect(['spx', ' RUT ', 'VIX'].map(isKnownTicker)).toEqual([true, true, true])
    expect([...INDEX_NAMES].filter((s) => !isIndexName(s) || isKnownTicker(s) !== true), 'every index the server serves').toEqual([])
    expect(['SPXL', 'SP', 'SPXW', 'COMP', ''].map(isIndexName)).toEqual([false, false, false, false, false])
    expect(isKnownTicker('SPXL'), 'no list held: nobody can say').toBe(null)
    await ensureTickerUniverse({ fetchImpl: fetchOk([...LIST, 'SPXL', 'SPXS']) })
    expect(isKnownTicker('SPX')).toBe(true)
    expect(isKnownTicker('COMP')).toBe(false)
    expect(hasLongerCompletion('SPX')).toBe(true)
    expect(uniqueCompletion('RU'), 'a prefix never becomes an index').toBe(null)
    expect(rankedCompletions('SPX', 3, { exactOther: true })).toEqual(['SPX', 'SPXL', 'SPXS'])
    expect(rankedCompletions('SPX', 3), 'the visible list keeps its rows').toEqual(['SPXL', 'SPXS'])
  })

  it('once loaded: an exact ticker is known (any case), a non-ticker is not', async () => {
    expect(await ensureTickerUniverse({ fetchImpl: fetchOk() })).toBe(true)
    expect(isKnownTicker('nvda')).toBe(true)
    expect(isKnownTicker('NVO')).toBe(true)
    expect(isKnownTicker('NV')).toBe(false)
  })

  it('a unique completion only when exactly one ticker starts with the prefix', async () => {
    await ensureTickerUniverse({ fetchImpl: fetchOk() })
    expect(uniqueCompletion('NVD')).toBe('NVDA')
    expect(uniqueCompletion('NV')).toBe(null)          // NVDA and NVO
    expect(uniqueCompletion('GOO')).toBe(null)         // GOOG and GOOGL
    expect(uniqueCompletion('GOOG')).toBe(null)        // GOOG itself and GOOGL
    expect(uniqueCompletion('GOOGL')).toBe('GOOGL')
    expect(uniqueCompletion('ZZ')).toBe(null)
    expect(uniqueCompletion('')).toBe(null)
  })

  it('hasLongerCompletion: true only when a longer ticker starts with the text', async () => {
    expect(hasLongerCompletion('GOOG')).toBe(null)    // no list held
    await ensureTickerUniverse({ fetchImpl: fetchOk() })
    expect(hasLongerCompletion('GOOG')).toBe(true)
    expect(hasLongerCompletion('GOOGL')).toBe(false)
    expect(hasLongerCompletion('NVDA')).toBe(false)
    expect(hasLongerCompletion('NV')).toBe(true)
  })

  it('kept in this browser: a reload reads the copy without a request, while it is fresh', async () => {
    await ensureTickerUniverse({ fetchImpl: fetchOk() })
    __resetTickerUniverseForTests({ cache: false })
    const f = fetchOk()
    expect(await ensureTickerUniverse({ fetchImpl: f })).toBe(true)
    expect(f).not.toHaveBeenCalled()
    expect(isKnownTicker('CRBG')).toBe(true)
  })

  it('a search naming another version replaces the held list at once; the same version asks nothing', async () => {
    await ensureTickerUniverse({ fetchImpl: fetchOk(LIST, 'v1') })
    const same = fetchOk(LIST, 'v1')
    noteTickerUniverseVersion('v1', { fetchImpl: same })
    expect(same).not.toHaveBeenCalled()
    const next = fetchOk([...LIST, 'NEWCO'], 'v2')
    noteTickerUniverseVersion('v2', { fetchImpl: next })
    await new Promise((r) => setTimeout(r, 0))
    expect(next).toHaveBeenCalledTimes(1)
    expect(isKnownTicker('NEWCO')).toBe(true)
  })

  it('a failed request keeps what is held and never throws', async () => {
    const bad = vi.fn(async () => { throw new Error('offline') })
    expect(await ensureTickerUniverse({ fetchImpl: bad })).toBe(false)
    expect(isKnownTicker('NVDA')).toBe(null)
  })
})

// ⭐⭐ (2026-11-28, zero-network plan 1.4) THE TICKERS THE TYPED TEXT CAN STILL BECOME, best first.
describe('rankedCompletions', () => {
  const SYMS = ['CRBG', 'CRBN', 'CRM', 'CRWD', 'CR', 'XCRM']
  const POP = [40, 300, 2, 3, 0, 1]     // CR has no number (0)
  const load = (pop = POP) => ensureTickerUniverse({ fetchImpl: vi.fn(async () => ({ ok: true, json: async () => ({ v: 'p', symbols: SYMS, pop }) })) })

  it('nothing while no list is held, for empty text, or when nothing starts with the text', async () => {
    const { rankedCompletions } = await import('./tickerUniverse')
    expect(rankedCompletions('CR')).toEqual([])
    await load()
    expect(rankedCompletions('')).toEqual([])
    expect(rankedCompletions('ZZ')).toEqual([])
  })

  it('prefix only (never a contains match), the exact text first, then popularity; at most k', async () => {
    const { rankedCompletions } = await import('./tickerUniverse')
    await load()
    expect(rankedCompletions('CR', 3)).toEqual(['CR', 'CRM', 'CRWD'])
    expect(rankedCompletions('CRB', 3)).toEqual(['CRBG', 'CRBN'])
    expect(rankedCompletions('CR', 10)).not.toContain('XCRM')
    expect(rankedCompletions('C', 2)).toEqual(['CRM', 'CRWD'])
  })

  it('the member\'s score leads popularity; the excluded symbol is never returned', async () => {
    const { rankedCompletions } = await import('./tickerUniverse')
    await load()
    const score = (s) => (s === 'CRBN' ? 2 : 0)
    expect(rankedCompletions('CRB', 3, { score })).toEqual(['CRBN', 'CRBG'])
    expect(rankedCompletions('C', 3, { score, exclude: 'crm' })).toEqual(['CRBN', 'CRWD', 'CRBG'])
  })

  it('without `pop` (an older answer or copy): shorter first, then A-Z', async () => {
    const { rankedCompletions } = await import('./tickerUniverse')
    await load(null)
    expect(rankedCompletions('CR', 4)).toEqual(['CR', 'CRM', 'CRBG', 'CRBN'])
  })

  it('the ranks are kept in this browser\'s copy', async () => {
    const { rankedCompletions } = await import('./tickerUniverse')
    await load()
    __resetTickerUniverseForTests({ cache: false })
    await ensureTickerUniverse({ fetchImpl: vi.fn() })
    expect(rankedCompletions('C', 2)).toEqual(['CRM', 'CRWD'])
  })
})

// ⭐ (2026-11-28, the typed A/B: a small cap typed cold had nothing asked before Enter) THE COMMON SHARES BEYOND THE CAP LIST
describe('tickerUniverse: the common shares beyond the cap universe', () => {
  const common = (rows, ready = true) => vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('common-stocks')
    ? { ready, rows, other: [] } : { v: 'c', symbols: ['CRBG', 'CRM'], pop: [2, 1] }) }))
  it('a small cap is known and completes once they are held; the cap names rank first', async () => {
    const f = common([['CRBQ', 'NASDAQ'], ['ZZSM', 'NYSE'], ['CRM', 'NYSE']])
    await ensureTickerUniverse({ fetchImpl: f })
    expect(isKnownTicker('ZZSM')).toBe(false)
    expect(await ensureCommonShares({ fetchImpl: f })).toBe(true)
    expect(isKnownTicker('ZZSM')).toBe(true)
    expect(uniqueCompletion('ZZ')).toBe('ZZSM')
    expect(rankedCompletions('CR', 3)).toEqual(['CRM', 'CRBG', 'CRBQ'])   // the cap list by popularity, then the rest
    expect(hasLongerCompletion('CRB')).toBe(true)
  })
  // (2026-12-06) units, warrants, rights, preferreds: the answer's `other`
  it('a symbol typed as anything else is KNOWN (its typed warm leaves on the last key) and is never a completion', async () => {
    const f = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('common-stocks')
      ? { ready: true, rows: [['ZZSM', 'NYSE']], other: ['zzsmw', 'KIXTR'] } : { v: 'c', symbols: ['CRM'], pop: [1] }) }))
    await ensureTickerUniverse({ fetchImpl: f })
    expect(isKnownTicker('KIXTR')).toBe(false)
    expect(await ensureCommonShares({ fetchImpl: f })).toBe(true)
    expect(isKnownTicker('KIXTR')).toBe(true)
    expect(isKnownTicker('ZZSMW')).toBe(true)
    expect(isKnownTicker('KIXT')).toBe(false)                 // a prefix of one is not one
    expect(uniqueCompletion('KIX')).toBe(null)                // never completed to
    expect(uniqueCompletion('ZZ')).toBe('ZZSM')               // the share still is, alone
    expect(rankedCompletions('ZZ', 3)).toEqual(['ZZSM'])
    // ...and the browser's kept copy carries them: known on the next page load with no request
    __resetTickerUniverseForTests({ cache: false })
    const none = vi.fn(async () => ({ ok: false, json: async () => null }))
    await ensureCommonShares({ fetchImpl: none })
    expect(isKnownTicker('KIXTR')).toBe(true)
  })
  // ⭐ (2026-12-23, typed gap T2) the EXACT text of an `other` symbol is listed, so the device lane reads it at the keystroke
  // Mutation proof (remote runs): the `_other` clause of rankedCompletions removed -> U-T2a red; `_set.has(p)` replaced
  // by a Set built from `_other` on each call -> U-T2b red; the `_list[lo] !== p` guard dropped -> U-T2a red (listed twice);
  // the `exactOther === true` gate dropped -> U-T2a red (DEFAULT) and localSuggestions LS-T2 red.
  const X = { exactOther: true }
  it('U-T2a an `other` symbol typed EXACTLY is listed first; a prefix of one never; a symbol in neither stays unlisted', async () => {
    const f = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('common-stocks')
      ? { ready: true, rows: [['ZZSM', 'NYSE'], ['OZK', 'NASDAQ']], other: ['zzsmw', 'KIXTR', 'OZ', 'ZZSM', 'CRM'] } : { v: 'c', symbols: ['CRM'], pop: [1] }) }))
    await ensureTickerUniverse({ fetchImpl: f })
    expect(rankedCompletions('KIXTR', 3, X), 'CONTROL: before the other symbols are held').toEqual([])
    expect(await ensureCommonShares({ fetchImpl: f })).toBe(true)
    expect(rankedCompletions('KIXTR', 3, X)).toEqual(['KIXTR'])
    expect(rankedCompletions('kixtr ', 3, X)).toEqual(['KIXTR'])
    expect(rankedCompletions('ZZSMW', 3, X)).toEqual(['ZZSMW'])
    expect(rankedCompletions('OZ', 3, X), 'the exact text first, then the shares it starts').toEqual(['OZ', 'OZK'])
    expect(rankedCompletions('OZ', 1, X)).toEqual(['OZ'])
    expect(rankedCompletions('KIX', 3, X), 'a prefix of one is never completed to it').toEqual([])
    expect(rankedCompletions('ZZSM', 3, X), 'nor is the share it extends').toEqual(['ZZSM'])
    expect(rankedCompletions('KIXTR', 3, { exclude: 'kixtr', exactOther: true }), 'the chart\'s own symbol never').toEqual([])
    expect(rankedCompletions('QQZZX', 3, X), 'a symbol in neither list').toEqual([])
    expect(rankedCompletions('CRM', 3, X), 'a share as before').toEqual(['CRM'])
    // (review of #6108) a symbol held by BOTH a list and `other` (every ETF, 228 cap names on production): once, order unchanged
    expect(rankedCompletions('ZZSM', 3, X), 'in both: listed once').toEqual(['ZZSM'])
    expect(rankedCompletions('CRM', 3, X), 'in both: listed once').toEqual(['CRM'])
    expect(rankedCompletions('ZZ', 3, X), 'in both: the completions as without the option').toEqual(rankedCompletions('ZZ', 3))
    // (review of #6108) only for a caller that asks: the visible suggestion list's call is unchanged
    expect(rankedCompletions('KIXTR', 3), 'DEFAULT: no exact other symbol').toEqual([])
    expect(rankedCompletions('OZ', 3), 'DEFAULT: the shares alone, as before').toEqual(['OZK'])
  })
  it('U-T2b the exact lookup costs one Set read: 20,000 calls over ~20,000 symbols stay far under a keystroke frame', async () => {
    const pad = (i) => String(i).padStart(5, '0')
    const other = Array.from({ length: 8000 }, (_, i) => `OT${pad(i)}W`)
    const rows = Array.from({ length: 12000 }, (_, i) => [`CS${pad(i)}`, 'NYSE'])
    const f = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes('common-stocks')
      ? { ready: true, rows, other } : { v: 'c', symbols: ['CRM'], pop: [1] }) }))
    await ensureTickerUniverse({ fetchImpl: f })
    await ensureCommonShares({ fetchImpl: f })
    expect(rankedCompletions('OT04321W', 3, X), 'NON-VACUITY: the exact text is found').toEqual(['OT04321W'])
    const t0 = performance.now()
    for (let i = 0; i < 20000; i++) rankedCompletions(`OT${pad(i % 8000)}W`, 3, X)
    const ms = performance.now() - t0
    // measured ~1-3 us a call; a list or Set built per call (8,000 symbols) is ~0.3 ms+ a call, 6 s+ here
    expect(ms).toBeLessThan(1000)
  })
  it('a not-ready answer is never adopted nor kept; it is asked again only after COMMON_RETRY_MS, never on every open', async () => {
    const { COMMON_RETRY_MS } = await import('./tickerUniverse')
    expect(COMMON_RETRY_MS).toBe(60000)
    vi.useFakeTimers()
    try {
      const f = common([['ZZSM', 'NYSE']], false)
      expect(await ensureCommonShares({ fetchImpl: f })).toBe(false)
      expect(isKnownTicker('ZZSM')).toBe(null)
      expect(localStorage.getItem('uct.tickerUniverse.common')).toBe(null)
      const g = common([['ZZSM', 'NYSE']])
      expect(await ensureCommonShares({ fetchImpl: g })).toBe(false)     // the next open, inside the backoff: no request
      vi.advanceTimersByTime(COMMON_RETRY_MS - 1000)
      expect(await ensureCommonShares({ fetchImpl: g })).toBe(false)
      expect(g).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1001)
      expect(await ensureCommonShares({ fetchImpl: g })).toBe(true)      // past it: asked, and adopted
      expect(g).toHaveBeenCalledTimes(1)
      const h = vi.fn(async () => { throw new Error('down') })
      __resetTickerUniverseForTests()
      expect(await ensureCommonShares({ fetchImpl: h })).toBe(false)     // a failure backs off too
      expect(await ensureCommonShares({ fetchImpl: h })).toBe(false)
      expect(h).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })
  it('kept in this browser for a day: a reload reads the copy without a request; a failure never throws', async () => {
    await ensureCommonShares({ fetchImpl: common([['ZZSM', 'NYSE']]) })
    __resetTickerUniverseForTests({ cache: false })
    const f = common([])
    expect(await ensureCommonShares({ fetchImpl: f })).toBe(true)
    expect(f).not.toHaveBeenCalled()
    expect(isKnownTicker('ZZSM')).toBe(true)
    __resetTickerUniverseForTests()
    expect(await ensureCommonShares({ fetchImpl: vi.fn(async () => { throw new Error('down') }) })).toBe(false)
  })
})

// (2026-12-12, review of #4854) THE PACK PRESENCE PROBE'S SAMPLE: the busiest tickers, from what the browser holds, never a fetch
describe('universeSample / cachedUniverseSample', () => {
  const fetchPop = (symbols, pop) => vi.fn(async () => ({ ok: true, json: async () => ({ v: 'p', symbols, pop }) }))
  it('US1 busiest first (pop 1 = busiest); a tie by A-Z; a ticker with no popularity last, A-Z among them; n honoured', async () => {
    await ensureTickerUniverse({ fetchImpl: fetchPop(['ZZZ', 'AAA', 'MMM', 'BBB', 'CCC', 'NOP1', 'NOP0'], [2, 2, 1, 5, 3, 0, null]) })
    expect(universeSample(10)).toEqual(['MMM', 'AAA', 'ZZZ', 'CCC', 'BBB', 'NOP0', 'NOP1'])
    expect(universeSample(2)).toEqual(['MMM', 'AAA'])
  })
  it("US2 no list held: []; the cached sample reads this browser's saved copy and never fetches", async () => {
    __resetTickerUniverseForTests({ cache: true })
    expect(universeSample(5)).toEqual([])
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    try {
      expect(cachedUniverseSample(5), 'nothing held, nothing saved').toEqual([])
      localStorage.setItem('uct.tickerUniverse', JSON.stringify({ v: 's', at: Date.now(), symbols: ['QQQ', 'SPY', 'IWM'], pop: [2, 1, 3] }))
      expect(cachedUniverseSample(5)).toEqual(['SPY', 'QQQ', 'IWM'])
      await new Promise((r) => setTimeout(r, 0))   // (a fetch would leave in a later turn)
      expect(f, 'never a fetch').not.toHaveBeenCalled()
    } finally { vi.unstubAllGlobals(); localStorage.removeItem('uct.tickerUniverse') }
  })
})
