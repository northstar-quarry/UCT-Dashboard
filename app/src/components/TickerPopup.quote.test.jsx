// The popup's price and percent belong together at any hour. Until 2027-01-01, outside the regular session, it showed the
// last after-hours trade beside the change of the close (SPY "$722.47 -0.85%": it closed at 723.41). The rule is
// lib/quoteSession.js headerQuote; the row goes through the real merge and the session is the real market clock's.
import { renderWithProviders, screen, fireEvent, cleanup } from '../test-utils'
import { vi, test, expect, beforeEach, afterAll } from 'vitest'
import { pinWallClock } from '../testing/pinnedWallClock'

const live = vi.hoisted(() => ({ prices: {} }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: live.prices }) }))
vi.mock('../utils/prefetchBars', () => ({
  prefetchAllTimeframes: vi.fn(), prefetchBars: vi.fn(), prefetchBar: vi.fn(), default: vi.fn(),
}))
vi.mock('./chart/SymbolSearch', () => ({ default: () => null }))
vi.mock('./chart/pane/ChartPane', () => ({ default: () => <div data-testid="pane-stub" /> }))

const clock = pinWallClock('2026-12-22T22:30:00Z')
afterAll(() => clock.restore())
const { default: TickerPopup } = await import('./TickerPopup')
const { _resetMarketStateCacheForTests } = await import('../hooks/useMarketOpen')
const { mergeLiveQuote } = await import('../lib/liveQuoteMerge')

// the server's row after the bell: closed at 180, at 178 the day before
const ROW = { price: 180, change: 2, change_pct: 1.1236, prev_close: 178, rth_close: 180, day_close: 180,
  ext_price: 181.8, ext_session: 'post_market', ext_fresh: true, market_session: 'post_market' }
const traded = (row, px) => ({ NVDA: mergeLiveQuote(row, { price: px, updated_at: Date.now() / 1000 }) })
async function header(iso, prices) {
  cleanup(); clock.retarget(iso); _resetMarketStateCacheForTests(); live.prices = prices
  renderWithProviders(<TickerPopup sym="NVDA" />)
  fireEvent.click(screen.getByTestId('ticker-NVDA'))
  await screen.findByTestId('pane-stub')
  const box = screen.getByRole('dialog')
  return ['modalPrice', 'modalChange'].map((c) => box.querySelector(`[class*="${c}"]`)?.textContent ?? null)
}

beforeEach(() => { live.prices = {} })

test('after hours and on a holiday: the close with its own percent, not the last trade beside it', async () => {
  const prices = traded(ROW, 181.8)
  expect(prices.NVDA.price).toBe(181.8)
  expect(await header('2026-12-22T22:30:00Z', prices)).toEqual(['$180.00', '+1.12%'])
  expect(await header('2026-12-25T17:00:00Z', prices)).toEqual(['$180.00', '+1.12%'])
})

test('a change that is not known is not written at all', async () => {
  const row = { ...ROW, rth_close: null, day_close: null, prev_close: 0 }
  expect(await header('2026-12-22T22:30:00Z', traded(row, 181.8))).toEqual(['$181.80', null])
})

test('CONTROL: while the market is open it is the last trade and the change up to it', async () => {
  const row = { ...ROW, rth_close: null, ext_price: null, ext_session: null, market_session: 'regular' }
  expect(await header('2026-12-22T17:00:00Z', traded(row, 181.25))).toEqual(['$181.25', '+1.83%'])
})
