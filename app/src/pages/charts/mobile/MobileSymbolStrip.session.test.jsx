/* (Lane C, top-tier audit #8) The phone chart's quote header names the market's session and, in pre-market / after
 * hours, carries that session's price and change as a quieter line under the regular quote. The session comes from
 * the REAL market clock (hooks/useMarketOpen over the NYSE calendar), pinned here to chosen instants: a holiday at
 * noon reads closed only because the calendar says so. Prices are synthetic.
 * The rows go through the REAL merge (lib/liveQuoteMerge.js), which lays the stream's last trade over the server's
 * `price`: outside the regular session that trade is not the close. Until 2027-01-01 the rows here had price = close,
 * and a header that showed the after-hours price beside the close's change passed. */
import { render, screen, cleanup } from '@testing-library/react'
import { vi, describe, test, expect, beforeEach, afterAll } from 'vitest'
import { pinWallClock } from '../../../testing/pinnedWallClock'

let mockPrices = {}
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: mockPrices }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => ({ name: 'NVIDIA Corp' }) }))
vi.mock('../../../hooks/useBreadthSymbols', () => ({ default: () => new Map() }))
vi.mock('../../../components/CompanyLogo', () => ({ default: () => null }))

const clock = pinWallClock('2026-12-22T22:30:00Z')
afterAll(() => clock.restore())
const { default: MobileSymbolStrip } = await import('./MobileSymbolStrip')
const { _resetMarketStateCacheForTests } = await import('../../../hooks/useMarketOpen')
const { mergeLiveQuote } = await import('../../../lib/liveQuoteMerge')
const { composeQuote } = await import('../../../lib/ratioQuote')
const { parseRatio } = await import('../../../lib/ratioSymbol')

const at = (iso) => { cleanup(); clock.retarget(iso); _resetMarketStateCacheForTests() }
const strip = (sym = 'NVDA') => render(<MobileSymbolStrip sym={sym} onOpenSearch={() => {}} />)
const line = () => screen.queryByTestId('quote-session')
/** The big line: the quote without the session's own line under it. */
const big = () => {
  const box = line().parentElement.cloneNode(true)
  box.querySelector('[data-testid="quote-session"]').remove()
  return box.textContent
}
const CLOSE = '180.00+2.00 (+1.12%)'   // Tuesday's: it closed at 180, and at 178 the day before

// the server's row after the bell, and what the header is given once the stream has traded at `px`
const AH_ROW = { price: 180, change: 2, change_pct: 1.1236, prev_close: 178, rth_close: 180, day_close: 180,
  ext_price: 181.8, ext_session: 'post_market', ext_fresh: true, market_session: 'post_market' }
const traded = (row, px) => mergeLiveQuote(row, { price: px, updated_at: Date.now() / 1000 })

beforeEach(() => { mockPrices = { NVDA: traded(AH_ROW, 181.8) } })

describe('the session line on the phone quote header', () => {
  test('after hours (Tue 17:30 ET): the regular quote stays, the after-hours print sits under it', () => {
    at('2026-12-22T22:30:00Z')
    expect(mockPrices.NVDA.price).toBe(181.8)                          // (the row's own price is the last trade's)
    strip()
    expect(big()).toBe(CLOSE)                                          // the regular close leads, with its own change
    expect(line().getAttribute('data-session')).toBe('post')
    expect(line().textContent).toBe('After hours181.80+1.80 (+1.00%)')
  })

  test('the regular session (Tue 12:00 ET): no session line, and the last trade with the change up to it', () => {
    at('2026-12-22T17:00:00Z')
    mockPrices = { NVDA: traded({ price: 181, change: 3, change_pct: 1.6854, prev_close: 178, rth_close: null, day_close: 180.7,
      ext_price: null, ext_session: null, market_session: 'regular', prev_change: 1, prev_change_pct: 0.565 }, 181.25) }
    const { container } = strip()
    expect(line()).toBeNull()
    expect(container.textContent).toContain('181.25+3.25 (+1.83%)')
  })

  test('pre-market (Wed 07:15 ET): yesterday\'s close and change, and the pre-market print moving from that close', () => {
    at('2026-12-23T12:15:00Z')
    // the server's day has begun with the pre-market's own trades: its `change` and `day_close` are those
    const row = { price: 182.7, change: 2.7, change_pct: 1.5, prev_close: 180, rth_close: 180, day_close: 182.7, prev_change: 2,
      prev_change_pct: 1.1236, ext_price: 182.7, ext_session: 'pre_market', ext_fresh: true, market_session: 'pre_market' }
    mockPrices = { NVDA: traded(row, 182.7) }
    strip()
    expect(big()).toBe(CLOSE)
    expect(line().getAttribute('data-session')).toBe('pre')
    expect(line().textContent).toBe('Pre-market182.70+2.70 (+1.50%)')
    cleanup()
    mockPrices = { NVDA: traded({ ...row, prev_change: null, prev_change_pct: null }, 182.7) }
    strip()
    expect(big()).toBe('180.00')   // yesterday's change is not known yet: the pre-market's own is not written beside it
  })

  test('Christmas Day at noon is closed by the calendar, not by the weekday', () => {
    at('2026-12-25T17:00:00Z')   // a Friday, 12:00 ET: weekday hours would say open
    strip()
    expect(line().getAttribute('data-session')).toBe('closed')
    expect(line().textContent).toBe('Market closed')
  })

  test('a Saturday: Market closed, with no price of its own', () => {
    at('2026-12-26T17:00:00Z')
    strip()
    expect(line().textContent).toBe('Market closed')
  })

  test('after hours before the first print of the session: the label alone', () => {
    at('2026-12-22T21:05:00Z')
    mockPrices = { NVDA: { ...AH_ROW, ext_fresh: false } }
    strip()
    expect(line().textContent).toBe('After hours')
  })

  test('overnight (Tue 22:30 ET): the close stays, the overnight print sits under it', () => {
    at('2026-12-23T03:30:00Z')
    mockPrices = { NVDA: traded({ ...AH_ROW, overnight: true }, 182.4) }
    strip()
    expect(big()).toBe(CLOSE)
    expect(line().textContent).toBe('Overnight182.40+2.40 (+1.33%)')
  })

  test('a weekend: Friday\'s close and change, from the row that still has the day and from the one rebuilt without it', () => {
    at('2026-12-26T17:00:00Z')
    strip()
    expect(big()).toBe(CLOSE)
    cleanup()
    // (api/routers/live_prices.py `_last_session_row`: no session and no `rth_close`; the merge then counts the change
    // anew from the last trade)
    mockPrices = { NVDA: traded({ price: 180, change: 2, change_pct: 1.1236, prev_close: 178, day_close: 180, ext_price: null,
      ext_session: null, prev_change: null, prev_change_pct: null, market_closed: true }, 181.8) }
    expect(mockPrices.NVDA.change).toBeCloseTo(3.8, 9)
    strip()
    expect(big()).toBe(CLOSE)
    expect(line().textContent).toBe('Market closed')
  })

  test('a holiday, which the server takes for a weekday: the last session\'s close and change, whether or not the vendor has begun a new day', () => {
    at('2026-12-25T17:00:00Z')   // noon: the server says "regular"; the new day is empty, the last one is the previous one
    mockPrices = { NVDA: traded({ price: 181.8, change: 1.8, change_pct: 1, prev_close: 180, rth_close: null, day_close: null,
      ext_price: null, ext_session: null, market_session: 'regular', prev_change: 2, prev_change_pct: 1.1236 }, 181.8) }
    strip()
    expect(big()).toBe(CLOSE)
    at('2026-12-25T12:15:00Z')   // 07:15 ET: the server says "pre_market"; the last day still stands as the day
    mockPrices = { NVDA: traded({ price: 180, change: 2, change_pct: 1.1236, prev_close: 178, rth_close: 178, day_close: 180,
      ext_price: 181.8, ext_session: 'pre_market', market_session: 'pre_market', prev_change: 0, prev_change_pct: 0 }, 181.8) }
    strip()
    expect(big()).toBe(CLOSE)
    expect(line().textContent).toBe('Market closed')
  })

  test('an early close (Thu Dec 24, 14:00 ET), which the server takes for the regular session: the 1:00 PM close and its change', () => {
    at('2026-12-24T19:00:00Z')
    mockPrices = { NVDA: traded({ price: 181, change: 3, change_pct: 1.6854, prev_close: 178, rth_close: null, day_close: 180,
      ext_price: null, ext_session: null, market_session: 'regular', prev_change: 1, prev_change_pct: 0.565 }, 181.8) }
    strip()
    expect(big()).toBe(CLOSE)
    expect(line().getAttribute('data-session')).toBe('post')
  })

  test('a ratio after hours: its legs\' closes, and the change between them', () => {
    at('2026-12-22T22:30:00Z')
    const leg = (close, prev, px) => traded({ ...AH_ROW, price: close, change: close - prev, change_pct: ((close - prev) / prev) * 100,
      prev_close: prev, rth_close: close, day_close: close, ext_price: px }, px)
    mockPrices = { 'QQQ/SPY': composeQuote(parseRatio('QQQ/SPY'), [leg(600, 590, 606), leg(400, 400, 400)]) }
    expect(mockPrices['QQQ/SPY'].price).toBeCloseTo(1.515, 9)
    strip('QQQ/SPY')
    expect(big()).toMatch(/^1\.50/)
    expect(big()).toContain('(+1.69%)')
  })

  test('a close or a previous close that is not known: no change beside a price it does not belong to', () => {
    at('2026-12-22T22:30:00Z')
    mockPrices = { NVDA: traded({ ...AH_ROW, rth_close: null, day_close: null, prev_close: 0 }, 181.8) }
    strip()
    expect(big()).toBe('181.80')
    cleanup()
    mockPrices = { NVDA: traded({ ...AH_ROW, change: 0, change_pct: 0, prev_close: 0 }, 181.8) }
    strip()
    expect(big()).toBe('180.00')
  })

  test('no live quote: no header quote and no session line', () => {
    at('2026-12-22T22:30:00Z')
    mockPrices = {}
    strip()
    expect(line()).toBeNull()
  })
})
