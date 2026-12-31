// THE SEARCH'S LISTS, BEFORE THE FIRST LETTER (lib/searchListsAhead.js).
//   L1  a new browser: nothing is asked before a chart has painted, nor in the AHEAD_AFTER_MS after it; then the three lists, one after the
//       other, are held before any letter;
//   L2  a returning browser (copies younger than a day): no request, and the lists are held in memory;
//   L3  the server's kill: nothing is asked, a search that opens asks as before;
//   L4  a press holds the next step back, and an answer that arrives meanwhile is not parsed until the page is calm;
//   L5  a search that opens takes the answer that waits, at once, and asks nothing twice;
//   L6  ...also where the answer is still on its way when the search opens;
//   L7  no chart that takes typed letters any more (another page): nothing is asked; none that painted: nothing;
//   L8  once a page: a second chart, and a chart opened later, ask nothing more.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { searchListsAhead, searchListsNow, AHEAD_AFTER_MS, AHEAD_QUIET_MS, __resetSearchListsAheadForTests } from './searchListsAhead'
import { ensureTickerUniverse, ensureCommonShares, ensureEtfs, isKnownTicker, __resetTickerUniverseForTests } from './tickerUniverse'
import { markFirstChartPaint, __resetFirstChartPaint } from './firstChartPaint'
import { __resetPressClockForTests } from './pressClock'
import { CHART_SPEED_COOKIE, __resetChartSpeedForTests } from './chartSpeed'

const UNI = '/api/ticker-universe', COMMON = '/api/ticker-universe/common-stocks', ETFS = '/api/ticker-universe/etfs'
const BODY = { [UNI]: { v: 1, symbols: ['AAPL', 'NVDA'], pop: [2, 1] }, [COMMON]: { ready: true, rows: ['TINY'], other: ['TINYW'] }, [ETFS]: { ready: true, rows: ['GLD'] } }
const HELD = ['NVDA', 'TINY', 'GLD']
const known = () => HELD.map((t) => isKnownTicker(t))
let asked, delay, parsed
const cookie = (v) => { document.cookie = v === null ? `${CHART_SPEED_COOKIE}=; max-age=0; path=/` : `${CHART_SPEED_COOKIE}=${v}; path=/` }
const newPage = () => { __resetSearchListsAheadForTests(); __resetTickerUniverseForTests({ cache: false }); __resetFirstChartPaint(); __resetPressClockForTests(); __resetChartSpeedForTests() }
const wait = (ms) => vi.advanceTimersByTimeAsync(ms)
const press = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' }))
const openSearch = () => { searchListsNow(); return Promise.all([ensureTickerUniverse(), ensureCommonShares(), ensureEtfs()]) }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.UTC(2026, 11, 31, 15, 0))
  vi.stubGlobal('requestIdleCallback', (fn) => setTimeout(fn, 1))
  localStorage.clear(); cookie(null); newPage()
  asked = []; delay = 40; parsed = []
  const parse = JSON.parse
  vi.spyOn(JSON, 'parse').mockImplementation((t, ...a) => { for (const k of [UNI, COMMON, ETFS]) if (t === JSON.stringify(BODY[k])) parsed.push(k); return parse(t, ...a) })
  vi.stubGlobal('fetch', vi.fn((url) => {
    asked.push(String(url))
    const text = JSON.stringify(BODY[url])
    return new Promise((go) => { setTimeout(() => go({ ok: true, text: async () => text, json: async () => JSON.parse(text) }), delay) })
  }))
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.clear(); cookie(null); newPage() })

describe('the search lists, ahead of the first letter', () => {
  it('L1: a new browser: after the first chart, one after the other, held before any letter', async () => {
    searchListsAhead()
    await wait(8000)
    expect(asked, 'before the first chart').toEqual([])
    markFirstChartPaint()
    await wait(AHEAD_AFTER_MS - 10)
    expect(asked, 'too soon after it').toEqual([])
    await wait(20)
    expect(asked).toEqual([UNI])
    await wait(20)
    expect(asked, 'the second before the first was here').toEqual([UNI])
    await wait(1000)
    expect(asked).toEqual([UNI, COMMON, ETFS])
    expect(known()).toEqual([true, true, true])
    await openSearch()
    expect(asked.length, 'the search asked again').toBe(3)
  })

  it('L2: copies younger than a day: no request, held in memory before a letter', async () => {
    await openSearch0()
    asked.length = 0
    newPage()
    await wait(23 * 3600 * 1000)
    searchListsAhead(); markFirstChartPaint()
    expect(known()).toEqual([null, null, null])
    await wait(AHEAD_AFTER_MS + 1000)
    expect(asked).toEqual([])
    expect(known()).toEqual([true, true, true])
    // ...and a day old: asked again
    newPage()
    await wait(2 * 3600 * 1000)
    searchListsAhead(); markFirstChartPaint()
    await wait(AHEAD_AFTER_MS + 1000)
    expect(asked).toEqual([UNI, COMMON, ETFS])
  })

  it('L3: the kill: nothing is asked ahead, a search asks as before', async () => {
    cookie('0'); __resetChartSpeedForTests()
    searchListsAhead(); markFirstChartPaint()
    await wait(60_000)
    expect(asked).toEqual([])
    openSearch()
    await wait(100)
    expect(asked).toEqual([UNI, COMMON, ETFS])
    expect(known()).toEqual([true, true, true])
  })

  it('L4: a press holds back the next step and the parsing of an answer', async () => {
    delay = 300
    searchListsAhead(); markFirstChartPaint()
    await wait(AHEAD_AFTER_MS - 100)
    press()
    await wait(AHEAD_QUIET_MS - 50)
    expect(asked, 'asked while the member was at work').toEqual([])
    await wait(100)
    expect(asked).toEqual([UNI])
    press()
    await wait(AHEAD_QUIET_MS - 50)          // (the answer came 300 ms after it was asked)
    expect(parsed, 'parsed while the member was at work').toEqual([])
    expect(asked).toEqual([UNI])
    await wait(100)
    expect(parsed).toEqual([UNI])
    await wait(2000)
    expect(known()).toEqual([true, true, true])
  })

  it('L5: a search that opens takes the waiting answer at once and asks nothing twice', async () => {
    searchListsAhead(); markFirstChartPaint()
    await wait(AHEAD_AFTER_MS + 5)
    press()
    await wait(100)
    expect([asked, parsed]).toEqual([[UNI], []])
    openSearch()
    await wait(0)
    expect(isKnownTicker('NVDA')).toBe(true)
    await wait(10_000)
    expect(asked).toEqual([UNI, COMMON, ETFS])
    expect(known()).toEqual([true, true, true])
  })

  it('L6: ...and one still on its way when the search opens is taken as it comes', async () => {
    searchListsAhead(); markFirstChartPaint()
    await wait(AHEAD_AFTER_MS + 5)
    expect(asked).toEqual([UNI])
    press()
    openSearch()
    await wait(delay + 5)
    expect(known()).toEqual([true, true, true])
    expect(asked).toEqual([UNI, COMMON, ETFS])
  })

  it('L7: no such chart on the page any more, or none that painted: nothing', async () => {
    const gone = searchListsAhead()
    markFirstChartPaint()
    await wait(100)
    gone(); gone()
    await wait(60_000)
    expect(asked).toEqual([])
    searchListsAhead()                        // (the next chart starts it again)
    await wait(AHEAD_AFTER_MS + 1000)
    expect(asked.length).toBe(3)
    asked.length = 0
    localStorage.clear(); newPage()
    searchListsAhead()
    await wait(3600 * 1000)
    expect(asked, 'a page whose chart never painted').toEqual([])
  })

  it('L8: once a page', async () => {
    searchListsAhead(); searchListsAhead(); markFirstChartPaint()
    await wait(AHEAD_AFTER_MS + 1000)
    expect(asked.length).toBe(3)
    await wait(25 * 3600 * 1000)
    searchListsAhead()
    await wait(10_000)
    expect(asked.length, 'a later chart asked again').toBe(3)
  })
})

/** a search that opened on an earlier day: the three copies are kept */
async function openSearch0() { const p = openSearch(); await wait(100); await p }
