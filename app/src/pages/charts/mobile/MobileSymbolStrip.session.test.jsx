/* (Lane C, top-tier audit #8) The phone chart's quote header names the market's session and, in pre-market / after
 * hours, carries that session's price and change as a quieter line under the regular quote. The session comes from
 * the REAL market clock (hooks/useMarketOpen over the NYSE calendar), pinned here to chosen instants: a holiday at
 * noon reads closed only because the calendar says so. Prices are synthetic. */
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

const at = (iso) => { cleanup(); clock.retarget(iso); _resetMarketStateCacheForTests() }
const strip = (sym = 'NVDA') => render(<MobileSymbolStrip sym={sym} onOpenSearch={() => {}} />)
const line = () => screen.queryByTestId('quote-session')

const AH_ROW = { price: 180, change: 2, change_pct: 1.1236, prev_close: 178, rth_close: 180, day_close: 180,
  ext_price: 181.8, ext_session: 'post_market', ext_fresh: true, market_session: 'post_market' }

beforeEach(() => { mockPrices = { NVDA: AH_ROW } })

describe('the session line on the phone quote header', () => {
  test('after hours (Tue 17:30 ET): the regular quote stays, the after-hours print sits under it', () => {
    at('2026-12-22T22:30:00Z')
    const { container } = strip()
    expect(container.textContent).toContain('180.00')                 // the regular close leads
    expect(container.textContent).toContain('+2.00 (+1.12%)')          // and the day's change
    expect(line().getAttribute('data-session')).toBe('post')
    expect(line().textContent).toBe('After hours181.80+1.80 (+1.00%)')
  })

  test('the regular session (Tue 12:00 ET): no session line', () => {
    at('2026-12-22T17:00:00Z')
    mockPrices = { NVDA: { price: 181, change: 3, change_pct: 1.68, prev_close: 178 } }
    strip()
    expect(line()).toBeNull()
  })

  test('pre-market (Wed 07:15 ET): the pre-market print, moving from the previous close', () => {
    at('2026-12-23T12:15:00Z')
    mockPrices = { NVDA: { price: 180, change: 2, change_pct: 1.12, prev_close: 180, rth_close: 180,
      ext_price: 182.7, ext_session: 'pre_market', ext_fresh: true, market_session: 'pre_market' } }
    strip()
    expect(line().getAttribute('data-session')).toBe('pre')
    expect(line().textContent).toBe('Pre-market182.70+2.70 (+1.50%)')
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

  test('no live quote: no header quote and no session line', () => {
    at('2026-12-22T22:30:00Z')
    mockPrices = {}
    strip()
    expect(line()).toBeNull()
  })
})
