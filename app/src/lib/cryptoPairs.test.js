// Currency pairs on the client (lib/cryptoPairs.js). Rails:
//   * only a symbol shaped like a pair (letters and digits, then USD) is ever asked about, one
//     pair per ask: a stock, `BTC` (the fund), an empty or non-string symbol send NOTHING;
//   * a 404 (the switch off, or a member it does not admit), a failed read, a read in flight and
//     an answer of the wrong shape all mean "not a pair", and a 404 is not asked again;
//   * the quote is read only for a candidate, only when asked, and again on a timer;
//   * no price is null (never "0.00"); the change keeps its sign; the time is FMP's, in New
//     York time, and absent when FMP sent none;
//   * nothing this module says contains the word "live".
// Every price here is invented.
import { createElement } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, waitFor, cleanup } from '@testing-library/react'
import { SWRConfig } from 'swr'

vi.mock('../utils/jsonFetcher', () => ({ default: vi.fn() }))
import jsonFetcher from '../utils/jsonFetcher'
import {
  PAIR_CANDIDATES, PAIR_QUOTE_POLL_MS, PAIR_TFS, PAIRS_URL, admittedPair, isPairShaped, agedPriceText, lastTradedText, pairAsOfText, pairCandidate, pairDayGain, pairDirection,
  pairNote, pairNoteText, pairPct, pairPrice, pairPriceDigits, pairQuoteKey, pairQuoteUrl, pairQuoteView, pairSourceLine, pairSourceTitle, pairsKey, useCryptoPair, useCryptoQuote,
} from './cryptoPairs'

const PAIRS = { source: 'FMP', pairs: [{ symbol: 'BTCUSD', name: 'Bitcoin', base: 'BTC', quote: 'USD' }] }
const QUOTE = {
  symbol: 'BTCUSD', name: 'Bitcoin', source: 'FMP', state: 'fresh', price: 41234.5, change: 494.81, change_pct: 1.2,
  open: 40800, day_high: 41500.25, day_low: 40511, prev_close: 40739.69, year_high: 50000, year_low: 20000,
  as_of: 1794657600,   // 2026-11-14 12:00:00 UTC = 7:00 AM in New York
}
const fail = (status) => Object.assign(new Error(`http ${status}`), { status })
const wrapper = ({ children }) => createElement(SWRConfig, { value: { provider: () => new Map(), dedupingInterval: 0 } }, children)

beforeEach(() => { jsonFetcher.mockReset() })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe("a pair's day change for a chart header", () => {
  it('is measured from the close the percent is, in the price\'s own decimals', () => {
    const up = pairDayGain(QUOTE)
    expect(up.abs).toBeCloseTo(494.81, 6)
    expect(up).toMatchObject({ pct: 1.2, up: true, digits: 2 })
    const pepe = pairDayGain({ price: 0.000003612, change_pct: -2, prev_close: 0.000003686 })
    expect(pepe.abs.toFixed(pepe.digits)).toBe('-0.000000074')
    expect(pepe.up).toBe(false)
  })
  it('with no close it follows from the percent', () => {
    expect(pairDayGain({ price: 101, change_pct: 1 }).abs).toBeCloseTo(1, 9)
  })
  it('no price or no change: null, never a zero', () => {
    for (const q of [null, {}, { price: 0, change_pct: 1 }, { price: 5, change_pct: null }, { price: 5, change_pct: -100 }]) expect(pairDayGain(q)).toBe(null)
  })
})

describe('which symbols are asked about', () => {
  it('a candidate is BTCUSD or any symbol shaped like a USD pair, and BTC alone is not one', () => {
    expect([...PAIR_CANDIDATES]).toEqual(['BTCUSD'])
    expect(pairCandidate('btcusd ')).toBe('BTCUSD')
    for (const yes of ['ETHUSD', 'solusd', '1INCHUSD', 'DOGEUSD']) expect(pairCandidate(yes), yes).toBe(yes.toUpperCase())
    for (const not of ['BTC', 'NVDA', 'USD', 'BTC-USD', 'BTCUSDT', 'X:BTCUSD', 'BTC.USD', '', null, undefined, 7, {}]) expect(pairCandidate(not), String(not)).toBe(null)
    // every native timeframe: intraday is charted for a pair since 2026-12-04
    expect([...PAIR_TFS]).toEqual(['1', '5', '15', '30', '60', 'D', 'W', 'M'])
  })

  // Mutation proof (local): the length back at > 5 -> red (OPUSD); at > 3 -> red (WUSD).
  it('by its shape alone, a coin of two letters or more; one letter is a ticker\'s shape', () => {
    expect(['BTCUSD', 'OPUSD', '0GUSD', '1000SATSUSD'].map(isPairShaped)).toEqual([true, true, true, true])
    expect(['WUSD', 'USD', 'BTC', 'OPUSDT', 'OPUS'].map(isPairShaped)).toEqual([false, false, false, false, false])
  })

  it('a stock, the fund BTC and an empty symbol have no key at all, for the list or the quote', () => {
    for (const sym of ['NVDA', 'BTC', 'SPY', '', null, undefined]) {
      expect(pairsKey(sym), String(sym)).toBe(null)
      expect(pairQuoteKey(sym), String(sym)).toBe(null)
    }
    expect(pairsKey('BTCUSD')).toEqual([`${PAIRS_URL}?symbol=BTCUSD`, 'crypto-pairs'])
    expect(pairsKey('solusd')).toEqual([`${PAIRS_URL}?symbol=SOLUSD`, 'crypto-pairs'])
    expect(pairQuoteKey('btcusd')).toEqual(['/api/crypto/quote/BTCUSD', 'crypto-quote'])
    expect(pairQuoteUrl('BTCUSD')).toBe('/api/crypto/quote/BTCUSD')
  })

  it.each(['NVDA', 'BTC', '', null])('useCryptoPair(%s) sends nothing and answers null', async (sym) => {
    const { result } = renderHook(() => useCryptoPair(sym), { wrapper })
    await new Promise((r) => setTimeout(r, 20))
    expect(result.current).toBe(null)
    expect(jsonFetcher).not.toHaveBeenCalled()
  })
})

describe('what the server admits', () => {
  it('an admitted pair comes back with its name and source', async () => {
    jsonFetcher.mockResolvedValue(PAIRS)
    const { result } = renderHook(() => useCryptoPair('btcusd'), { wrapper })
    expect(result.current).toBe(null)                       // in flight: not a pair yet
    await waitFor(() => expect(result.current).not.toBe(null))
    expect(result.current).toEqual({ symbol: 'BTCUSD', name: 'Bitcoin', base: 'BTC', quote: 'USD', source: 'FMP' })
    expect(jsonFetcher.mock.calls.map(([u]) => u)).toEqual([`${PAIRS_URL}?symbol=BTCUSD`])
  })

  it('a 404 (the switch off) is "not a pair", and is not asked again', async () => {
    jsonFetcher.mockRejectedValue(fail(404))
    const { result, rerender } = renderHook(() => useCryptoPair('BTCUSD'), { wrapper })
    await waitFor(() => expect(jsonFetcher).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 60))
    rerender()
    expect(result.current).toBe(null)
    expect(jsonFetcher).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a failed read', null],
    ['an empty list', { source: 'FMP', pairs: [] }],
    ['a list without this pair', { source: 'FMP', pairs: [{ symbol: 'ETHUSD', name: 'Ether' }] }],
    ['pairs that is not a list', { pairs: { BTCUSD: {} } }],
    ['a string', 'BTCUSD'],
    ['rows that are not objects', { pairs: [null, 'BTCUSD', 5] }],
  ])('%s admits nothing', (_name, body) => {
    expect(admittedPair(body, 'BTCUSD')).toBe(null)
  })

  it('an admitted list never admits a symbol that is not a candidate', () => {
    const body = { source: 'FMP', pairs: [{ symbol: 'NVDA', name: 'Not a pair' }, ...PAIRS.pairs] }
    expect(admittedPair(body, 'NVDA')).toBe(null)
    expect(admittedPair(body, 'BTC')).toBe(null)
    expect(admittedPair(body, 'BTCUSD').name).toBe('Bitcoin')
  })

  it('a row with no name falls back to the symbol', () => {
    expect(admittedPair({ pairs: [{ symbol: 'btcusd', name: '  ' }] }, 'BTCUSD')).toEqual({ symbol: 'BTCUSD', name: 'BTCUSD', base: '', quote: '', source: '' })
  })
})

describe('a switch between two coins', () => {
  it("never hands the new coin the last coin's price, and keeps a coin's own price between its reads", async () => {
    let answerEth
    jsonFetcher.mockImplementation((u) => (String(u).endsWith('BTCUSD') ? Promise.resolve(QUOTE) : new Promise((r) => { answerEth = r })))
    const { result, rerender } = renderHook(({ s }) => useCryptoQuote(s), { wrapper, initialProps: { s: 'BTCUSD' } })
    await waitFor(() => expect(result.current.quote?.price).toBe(41234.5))
    rerender({ s: 'ETHUSD' })
    expect(result.current.quote).toBe(null)
    expect(result.current.loading).toBe(true)
    answerEth({ ...QUOTE, symbol: 'ETHUSD', price: 2100 })
    await waitFor(() => expect(result.current.quote?.price).toBe(2100))
  })
})

describe('the quote read', () => {
  it('reads the one quote route for a candidate', async () => {
    jsonFetcher.mockResolvedValue(QUOTE)
    const { result } = renderHook(() => useCryptoQuote('BTCUSD'), { wrapper })
    expect(result.current.loading).toBe(true)
    await waitFor(() => expect(result.current.quote).toEqual(QUOTE))
    expect(result.current.loading).toBe(false)
    expect(jsonFetcher.mock.calls.map(([u]) => u)).toEqual(['/api/crypto/quote/BTCUSD'])
  })

  it('sends nothing when switched off by its caller, or for a symbol that is not a candidate', async () => {
    renderHook(() => useCryptoQuote('BTCUSD', false), { wrapper })
    renderHook(() => useCryptoQuote('NVDA'), { wrapper })
    renderHook(() => useCryptoQuote('BTC'), { wrapper })
    await new Promise((r) => setTimeout(r, 20))
    expect(jsonFetcher).not.toHaveBeenCalled()
  })

  it('a failed read is an error, not a quote', async () => {
    jsonFetcher.mockRejectedValue(fail(500))
    const { result } = renderHook(() => useCryptoQuote('BTCUSD'), { wrapper: ({ children }) => createElement(SWRConfig, { value: { provider: () => new Map(), shouldRetryOnError: false } }, children) })
    await waitFor(() => expect(result.current.error).toBeTruthy())
    expect(result.current.quote).toBe(null)
    expect(result.current.loading).toBe(false)
    expect(result.current.error.status).toBe(500)
  })

  it('while the price is live it follows the server\'s pace: every second, on the shared beat', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    jsonFetcher.mockResolvedValue({ ...QUOTE, live_poll_ms: 1000 })
    renderHook(() => useCryptoQuote('BTCUSD'), { wrapper })
    await vi.waitFor(() => expect(jsonFetcher).toHaveBeenCalledTimes(1))
    await vi.advanceTimersByTimeAsync(4000)
    const n = jsonFetcher.mock.calls.length
    expect(n).toBeGreaterThanOrEqual(4)
    expect(n).toBeLessThanOrEqual(6)
  })

  it('a price that is not live is asked for every 2 s', async () => {
    expect(PAIR_QUOTE_POLL_MS).toBe(2000)
    vi.useFakeTimers({ shouldAdvanceTime: true })
    jsonFetcher.mockResolvedValue(QUOTE)
    renderHook(() => useCryptoQuote('BTCUSD'), { wrapper })
    await vi.waitFor(() => expect(jsonFetcher).toHaveBeenCalledTimes(1))
    await vi.advanceTimersByTimeAsync(PAIR_QUOTE_POLL_MS / 2 - 500)      // the shared beat is at least half a period away
    expect(jsonFetcher).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(PAIR_QUOTE_POLL_MS)                // one beat later: one more ask, not two
    await vi.waitFor(() => expect(jsonFetcher).toHaveBeenCalledTimes(2))
  })
})

describe('what a price is drawn as', () => {
  it('a price has two decimals and thousands separators; no price is null, never 0.00', () => {
    expect(pairPrice(41234.5)).toBe('41,234.50')
    expect(pairPrice(10)).toBe('10.00')
  })

  // (2026-12-07) Measured on the pair chart: PEPEUSD (0.0000036) read "0.000004" in the header and "0.00" on the chart.
  it('a coin under ten dollars keeps enough decimals to be read: four under ten, four significant digits under one', () => {
    expect(pairPrice(2.14356)).toBe('2.1436')
    expect(pairPrice(0.123456789)).toBe('0.1235')
    expect(pairPrice(0.0481234)).toBe('0.04812')
    expect(pairPrice(0.0000036123)).toBe('0.000003612')
    expect(pairPrice(1e-15)).toBe('0.000000000000')          // the cap: never an endless tail
  })

  // A watchlist row wrote every price with two decimals: PEPEUSD read "0.00".
  it('a list row writes a pair by the same rule and everything else in cents', () => {
    expect(pairPriceDigits('PEPEUSD', 0.0000036123)).toBe(9)
    expect(pairPriceDigits('DOGEUSD', 0.0481)).toBe(5)
    expect(pairPriceDigits('XRPUSD', 2.14)).toBe(4)
    expect(pairPriceDigits('BTCUSD', 47180.78)).toBe(2)
    for (const [sym, price] of [['AAPL', 0.0481], ['SNDL', 2.14], ['BTC', 0.5], ['USD', 0.5], ['', 0.5], [null, 0.5], ['BTC-USD', 0.5]]) {
      expect(pairPriceDigits(sym, price), String(sym)).toBe(2)
    }
  })

  it('no price is null, never 0.00', () => {
    for (const none of [0, -1, null, undefined, NaN, Infinity, '41234.5', {}]) expect(pairPrice(none), String(none)).toBe(null)
  })

  it('the change keeps its sign and its direction', () => {
    expect(pairPct(1.2)).toBe('+1.20%')
    expect(pairPct(-0.456)).toBe('−0.46%')
    expect(pairPct(0)).toBe('0.00%')
    expect(pairPct(null)).toBe(null)
    expect(pairPct('1.2')).toBe(null)
    expect([pairDirection(1.2), pairDirection(-3), pairDirection(0), pairDirection(null)]).toEqual(['up', 'down', 'flat', 'flat'])
  })

  it('the time is the one FMP sent, in New York time, from seconds or milliseconds', () => {
    expect(pairAsOfText(1794657600)).toBe('Nov 14, 7:00 AM ET')
    expect(pairAsOfText(1794657600000)).toBe('Nov 14, 7:00 AM ET')
    for (const none of [null, undefined, 0, -5, NaN, '1794657600']) expect(pairAsOfText(none), String(none)).toBe(null)
  })
})

describe('what a surface says about a quote', () => {
  it('a priced quote: price, change, source and FMP\'s time', () => {
    const view = pairQuoteView(QUOTE)
    expect(view).toEqual({ kind: 'price', price: '41,234.50', pct: '+1.20%', dir: 'up', source: 'FMP', asOf: 'Nov 14, 7:00 AM ET', stale: false, failed: false })
    expect(pairSourceLine(view)).toBe('Source: FMP, price as of Nov 14, 7:00 AM ET')
  })

  // (2026-12-07) The hover text named CoinGecko for every pair. The price is FMP's own quote first now, and the
  // credit CoinGecko's plan requires shows when, and only when, CoinGecko priced the pair.
  it('the hover text credits whoever priced the pair, and says the newest candle follows that price', () => {
    const fmp = pairSourceTitle(pairQuoteView(QUOTE))
    expect(fmp).toBe('Source: FMP, price as of Nov 14, 7:00 AM ET. Trades around the clock: every hour of every day is charted, weekends included. The price is read again every second or two, and the newest candle follows it.')
    expect(fmp).not.toMatch(/CoinGecko/)
    const cg = pairSourceTitle(pairQuoteView({ ...QUOTE, source: 'CoinGecko' }))
    expect(cg.startsWith('Data provided by CoinGecko, price as of Nov 14, 7:00 AM ET.')).toBe(true)
    for (const text of [fmp, cg]) expect(text).not.toMatch(/\blive\b|real.?time|streaming/i)
  })

  // (2026-12-27) A coin FMP does not carry: price and candles are both CoinGecko's.
  it('a coin only CoinGecko prices says how often it is read and what its candles lack', () => {
    const own = pairQuoteView({ ...QUOTE, source: 'CoinGecko' })
    expect(pairSourceTitle(own)).toMatch(/about every ten seconds.*under 30 minutes.*no volume per candle/)
    const backup = pairQuoteView({ ...QUOTE, source: 'CoinGecko', bars_source: 'FMP' })
    expect(pairSourceTitle(backup)).toMatch(/every second or two/)
  })

  it('the credit links to CoinGecko, and no other source gets a link', () => {
    const cg = pairQuoteView({ ...QUOTE, source: 'CoinGecko' })
    expect(pairNote(cg, pairNoteText(cg, true))).toMatchObject({ text: 'Data provided by CoinGecko', href: 'https://www.coingecko.com' })
    expect(pairNote(pairQuoteView(QUOTE), 'FMP bars').href).toBe(null)
    expect(pairNote(cg, null)).toBe(null)
  })

  it('a quote with no time says so instead of inventing one', () => {
    const view = pairQuoteView({ ...QUOTE, as_of: null })
    expect(view.asOf).toBe(null)
    expect(pairSourceLine(view)).toBe('Source: FMP, which sent no time for this price')
  })

  it('a held price after a failed read is stale and says the read failed', () => {
    const view = pairQuoteView({ ...QUOTE, state: 'failed' })
    expect([view.kind, view.stale, view.failed]).toEqual(['price', true, true])
    expect(pairSourceLine(view)).toBe('Source: FMP, price as of Nov 14, 7:00 AM ET (the last read failed)')
    expect(pairQuoteView({ ...QUOTE, state: 'stale' }).stale).toBe(true)
    expect(pairQuoteView({ ...QUOTE, state: 'stale' }).failed).toBe(false)
  })

  it.each([
    ['warming', { state: 'warming', price: null }, 'waiting'],
    ['failed with nothing held', { state: 'failed', price: null }, 'none'],
    ['a price of zero', { state: 'fresh', price: 0 }, 'none'],
    ['no quote at all', null, 'none'],
    ['a price that is text', { state: 'fresh', price: '41234.5' }, 'none'],
  ])('%s is not a price', (_name, quote, kind) => {
    const view = pairQuoteView(quote)
    expect(view.kind).toBe(kind)
    expect(view.price).toBe(null)
    expect(pairSourceLine(view)).toBe('Source: FMP')
  })

  // (2026-12-27) CLOUDUSD had not traded for 38 days and its header read as any other's, a -6% day beside it.
  describe('a coin that has not traded for an hour or more', () => {
    const NOW = 1794657600000
    it('says how long ago, in one unit', () => {
      const ago = (h) => lastTradedText(NOW / 1000 - h * 3600, NOW)
      expect([1, 5, 24, 38 * 24, 59 * 24, 61 * 24, 400 * 24, 800 * 24].map(ago)).toEqual([
        'Last traded 1 hour ago', 'Last traded 5 hours ago', 'Last traded 1 day ago', 'Last traded 38 days ago', 'Last traded 59 days ago',
        'Last traded 2 months ago', 'Last traded 13 months ago', 'Last traded 2 years ago'])
      expect(lastTradedText(NOW - 5 * 3600000, NOW)).toBe('Last traded 5 hours ago')      // milliseconds read the same
      expect([null, undefined, 0, NaN, 'x'].map((v) => lastTradedText(v, NOW))).toEqual([null, null, null, null, null])
    })
    it('the note and the hover text say it, wide or narrow, and no change is worked out', () => {
      vi.useFakeTimers({ now: NOW })
      const old = { ...QUOTE, as_of: NOW / 1000 - 38 * 86400, state: 'stale', old: true, change: null, change_pct: null, prev_close: null }
      const view = pairQuoteView(old)
      expect([view.old, view.lastTraded, view.pct, view.price, pairDayGain(old)]).toEqual([true, 'Last traded 38 days ago', null, '41,234.50', null])
      expect(pairNoteText(view)).toBe('41,234.50 · Last traded 38 days ago')
      expect(pairNoteText(view, true)).toBe('38-day-old price')      // the number first: a narrow header cuts the end
      expect(pairNoteText(pairQuoteView({ ...old, source: 'CoinGecko' }), true)).toBe('38-day-old price · Data provided by CoinGecko')
      expect([5 * 3600000, 65 * 86400000, 0].map((ago) => ago ? agedPriceText(NOW - ago, NOW) : agedPriceText(null))).toEqual(['5-hour-old price', '2-month-old price', null])
      expect(pairSourceTitle(view)).toBe('Source: FMP. Last traded 38 days ago (Oct 7, 8:00 AM ET). This is the coin\'s last price, not today\'s: it has not traded since.')
    })
    it('CONTROL: a coin that trades has no note, wide or narrow (owner 12-30), but CoinGecko\'s credit', () => {
      expect(pairNoteText(pairQuoteView(QUOTE))).toBe(null)
      expect(pairNoteText(pairQuoteView({ ...QUOTE, source: 'CoinGecko' }))).toBe('Data provided by CoinGecko')
      expect(pairNoteText(pairQuoteView(QUOTE), true)).toBe(null)
      expect(pairNoteText(pairQuoteView({ ...QUOTE, source: 'CoinGecko' }), true)).toBe('Data provided by CoinGecko')
      expect(pairNoteText(pairQuoteView(null))).toBe(null)
    })
  })

  it('never says "live"', () => {
    const said = [
      pairSourceLine(pairQuoteView(QUOTE)), pairSourceLine(pairQuoteView({ ...QUOTE, as_of: null })),
      pairSourceLine(pairQuoteView({ ...QUOTE, state: 'failed' })), pairSourceLine(pairQuoteView(null)),
    ].join(' ')
    expect(said).not.toMatch(/\blive\b|real.?time|streaming/i)
  })
})
