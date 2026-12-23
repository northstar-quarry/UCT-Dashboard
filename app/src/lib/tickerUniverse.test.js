// The ticker universe the symbol search reads at the keystroke (lib/tickerUniverse.js).
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ensureTickerUniverse, ensureCommonShares, isKnownTicker, uniqueCompletion, hasLongerCompletion, noteTickerUniverseVersion, rankedCompletions, universeSample, cachedUniverseSample, __resetTickerUniverseForTests } from './tickerUniverse'

const LIST = ['GOOGL', 'GOOG', 'CRBG', 'CRBN', 'NVDA', 'nvo']
const fetchOk = (symbols = LIST, v = 'abc') => vi.fn(async () => ({ ok: true, json: async () => ({ v, symbols }) }))

beforeEach(() => { __resetTickerUniverseForTests() })

describe('tickerUniverse', () => {
  it('answers null before a list is held: callers keep their old behaviour', () => {
    expect(isKnownTicker('NVDA')).toBe(null)
    expect(uniqueCompletion('NV')).toBe(null)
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

// ⚡ (2026-12-22, the indexed lookup) rankedCompletions reads a static order built once per list and only the member's scored
// names (typedHistory historyScore.nonZero), never a score per ticker of the run. Same answers as the scan it replaced:
//   IX1 (oracle) every prefix of a seeded synthetic universe, k 1/2/3/40, no / some / the prefix's own exclude, no scorer and
//       historyScore (ties: equal weights noted at one instant), equal to the old scan written out below; a scorer without
//       `nonZero` (negative scores too) keeps the scan, equal to the oracle as well
//   IX2 (counted) the history scorer is never asked per name of the run; CONTROL: a scorer without `nonZero` is, once a name
//   IX3 a new list (the common shares adopted beside the cap list) is ranked on its own order, never the old list's
describe('rankedCompletions: the indexed lookup', () => {
  /** the old scan, verbatim in substance: the oracle */
  function oracle(list, pop, prefix, k, { score = null, exclude = null } = {}) {
    const p = String(prefix || '').trim().toUpperCase()
    if (!p || !(k > 0)) return []
    const ex = exclude ? String(exclude).toUpperCase() : null
    const rows = []
    for (const s of list) {
      if (!s.startsWith(p) || s === ex) continue
      let sc = 0
      if (typeof score === 'function') { try { sc = Number(score(s)) || 0 } catch { sc = 0 } }
      rows.push({ s, exact: s === p, sc, pop: pop.get(s) || Infinity })
    }
    rows.sort((a, b) => (b.exact - a.exact) || (b.sc - a.sc) || (a.pop - b.pop) || (a.s.length - b.s.length) || (a.s < b.s ? -1 : a.s > b.s ? 1 : 0))
    return rows.slice(0, k).map((r) => r.s)
  }
  let seed = 11
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  function universe(n) {
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    const set = new Set()
    while (set.size < n) {
      const len = 1 + Math.floor(rnd() * 5)
      let s = ''
      for (let i = 0; i < len; i++) s += A[Math.floor(rnd() * (i === 0 ? 6 : 26))]   // six first letters: dense runs
      if (rnd() < 0.03) s += '.' + A[Math.floor(rnd() * 3)]
      set.add(s)
    }
    const symbols = [...set]
    // 60% ranked (ties included: the rank is drawn from fewer values than names), the rest none
    const pop = symbols.map(() => (rnd() < 0.6 ? 1 + Math.floor(rnd() * n * 0.4) : 0))
    return { symbols, pop }
  }
  async function loadSynthetic(n = 3000) {
    const u = universe(n)
    await ensureTickerUniverse({ fetchImpl: vi.fn(async () => ({ ok: true, json: async () => ({ v: 'syn', symbols: u.symbols, pop: u.pop }) })) })
    const list = [...u.symbols].sort()
    const pop = new Map(u.symbols.map((s, i) => [s, u.pop[i]]).filter(([, r]) => r > 0))
    return { ...u, list, pop }
  }

  it('IX1 equal to the scan on every prefix, k, exclude and scorer', async () => {
    // (one instant: the scan asks a score per name, each decayed to its own `Date.now()`, so a drifting clock would break the
    // member's equal scores by the order names are asked in, never by popularity as the order says)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.UTC(2026, 11, 22, 15))
    try {
    const th = await import('./typedHistory')
    th.__resetTypedHistoryForTests()
    const u = await loadSynthetic()
    const t0 = Date.now()
    for (let i = 0; i < 250; i++) th.noteOpened(u.symbols[Math.floor(rnd() * u.symbols.length)], { weight: rnd() < 0.5 ? 1 : 0.25, nowMs: t0 })
    const generic = (s) => (s.charCodeAt(s.length - 1) % 3) - 1   // -1, 0, 1: no nonZero, negative scores too
    let checked = 0, scoredHits = 0
    for (const sym of u.symbols.slice(0, 400)) {
      for (let n = 1; n <= sym.length; n++) {
        const p = sym.slice(0, n)
        for (const k of [1, 2, 3, 40]) {
          for (const exclude of [null, sym, p]) {
            for (const score of [null, th.historyScore, generic]) {
              const got = rankedCompletions(p, k, { score, exclude })
              const want = oracle(u.list, u.pop, p, k, { score, exclude })
              expect(got, `${p} k${k} ex ${exclude} ${score ? (score === generic ? 'generic' : 'history') : 'none'}`).toEqual(want)
              if (score === th.historyScore && got.some((s) => th.historyScore(s) > 0)) scoredHits++
              checked++
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(10000)
    expect(scoredHits, 'NON-VACUITY: the member\'s scores lifted names in many answers').toBeGreaterThan(500)
    th.__resetTypedHistoryForTests()
    } finally { vi.useRealTimers() }
  })

  it('IX2 the history scorer is not asked per name; CONTROL: a scorer without nonZero is', async () => {
    const th = await import('./typedHistory')
    th.__resetTypedHistoryForTests()
    const u = await loadSynthetic()
    th.noteOpened(u.list.find((s) => s.startsWith('A') && s.length > 2))
    let asked = 0
    const counted = Object.assign((s) => { asked++; return th.historyScore(s) }, { nonZero: th.historyScore.nonZero })
    const run = u.list.filter((s) => s.startsWith('A')).length
    expect(run, 'NON-VACUITY: a long run').toBeGreaterThan(300)
    const a = rankedCompletions('A', 40, { score: counted })
    expect(asked, 'never per name').toBe(0)
    const plain = (s) => { asked++; return th.historyScore(s) }
    const b = rankedCompletions('A', 40, { score: plain })
    expect(asked, 'the scan asks every name of the run').toBe(run)
    expect(a).toEqual(b)
    th.__resetTypedHistoryForTests()
  })

  it('IX3 a new list is ranked on its own order', async () => {
    await ensureTickerUniverse({ fetchImpl: vi.fn(async () => ({ ok: true, json: async () => ({ v: 'a', symbols: ['CRM', 'CRWD'], pop: [2, 1] }) })) })
    expect(rankedCompletions('CR', 3)).toEqual(['CRWD', 'CRM'])
    // the common shares adopted beside it: a new, longer list (unranked names after the ranked, shorter first, then A-Z)
    await ensureCommonShares({ fetchImpl: vi.fn(async () => ({ ok: true, json: async () => ({ ready: true, rows: [['CRAA'], ['CRB'], ['CRZ']] }) })) })
    expect(rankedCompletions('CR', 5)).toEqual(['CRWD', 'CRM', 'CRB', 'CRZ', 'CRAA'])
    expect(rankedCompletions('CRA', 5)).toEqual(['CRAA'])
  })
})
