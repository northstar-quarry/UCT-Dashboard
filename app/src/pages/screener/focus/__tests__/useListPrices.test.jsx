// Price and change of a listed stock are one moment's at any hour (livePrice.js oneMoment, useListPrices.js). Until
// 2027-01-01 the live stream's last after-hours trade stood beside the change of the regular close.
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const OPEN = { isOpen: true, isPremarket: false, isExtended: false }, EVENING = { isOpen: false, isPremarket: false, isExtended: true }
const MORNING = { isOpen: false, isPremarket: true, isExtended: false }, NIGHT = { isOpen: false, isPremarket: false, isExtended: false }
const now = vi.hoisted(() => ({ prices: {}, market: null, set: null }))
vi.mock('../../../../hooks/useRealtimePrices', async () => {
  const React = await import('react')
  const keep = set => { now.set = set }
  return { default: function useRealtimePrices() { const [p, setP] = React.useState(now.prices); keep(setP); return { prices: p } } }
})
vi.mock('../../../../hooks/useMarketOpen', () => ({ default: () => now.market }))
vi.mock('../ScreenerChartWidget', () => ({ default: p => <div data-testid="stockchart" data-sym={p.sym} /> }))
vi.mock('../../shell/ScannerShell', () => ({ default: () => <div data-testid="table-mode" /> }))
vi.mock('../../../../hooks/useNeighborWarm', () => ({ useNeighborWarm: () => {} }))
vi.mock('../../../../utils/prefetchBars', () => ({ prefetchBars: () => {}, prefetchBarsToIDB: () => {}, warmMemFromIDB: () => {}, prewarmVisibleList: () => {} }))
import FocusScreener from '../FocusScreener'
import { livePriceOf, oneMoment } from '../livePrice'
import useListPrices from '../useListPrices'

// As the two feeds were merged on 2027-01-01, 02:17 New York: closed at 6.11 (-23.91%), last traded at 6.48 in the evening.
const EVENING_QUOTE = { price: 6.48, change_pct: -23.9103, change: -1.92, day_close: 6.11, rth_close: 6.11, prev_close: 8.03, prev_change_pct: 0,
  ext_price: 6.48, ext_session: 'post_market', market_session: 'post_market' }
// The next morning before the open: the day so far is the pre-market's, `prev_close` is the close above.
// The server's row was read at 6.90 (+12.93%); the stream has traded 7.02 since, which is +14.89%.
const MORNING_QUOTE = { price: 7.02, change_pct: 12.93, change: 0.79, day_close: 6.9, rth_close: 6.11, prev_close: 6.11, prev_change: -1.92, prev_change_pct: -23.9103,
  ext_price: 7.02, ext_session: 'pre_market', market_session: 'pre_market' }

describe('oneMoment', () => {
  test('after hours and at night: the regular close with its own change, never the evening trade beside it', () => {
    for (const market of [EVENING, NIGHT, MORNING]) {
      const q = oneMoment({ ONCY: EVENING_QUOTE }, market).ONCY
      expect(q.price).toBe(6.11)
      expect(q.change_pct).toBeCloseTo(-23.9103, 3)
      expect(q.change).toBeCloseTo(-1.92, 6)
      expect(q.ext_price).toBe(6.48)   // the after-hours price keeps its own place
    }
  })
  test('before the open the pre-market price stands, for the morning\'s movers, with the move of that very price', () => {
    const q = oneMoment({ ONCY: MORNING_QUOTE, MU: EVENING_QUOTE }, MORNING)
    expect(q.ONCY.price).toBe(7.02)
    expect(q.ONCY.change_pct).toBeCloseTo(14.8936, 3)
    expect(q.ONCY.change).toBeCloseTo(0.91, 6)
    expect(q.MU.price).toBe(6.11)   // a row that still carries the evening
  })
  test('a holiday\'s morning, which the server takes for a weekday: the last close, not a pre-market', () => {
    const stands = { ...EVENING_QUOTE, rth_close: 8.03, market_session: 'pre_market', ext_session: 'pre_market', prev_change: 0 }
    expect(oneMoment({ ONCY: stands }, NIGHT).ONCY).toMatchObject({ price: 6.11 })
    expect(oneMoment({ ONCY: stands }, NIGHT).ONCY.change_pct).toBeCloseTo(-23.9103, 3)
    // the vendor has begun the next, empty day: the close is the previous day's, and its change is not known (a 0)
    const begun = { ...stands, day_close: null, prev_close: 6.11, prev_change_pct: 0 }
    const q = oneMoment({ ONCY: begun }, NIGHT).ONCY
    expect([q.price, q.change_pct, q.change]).toEqual([6.11, null, null])
    // the row's own stored change belongs to that same close; to another price it does not
    expect(livePriceOf({ price: 6.1099, chg_pct_1d: -23.91, vol_ratio: 2 }, q)).toEqual({ price: 6.11, chg: -23.91, live: true })
    expect(livePriceOf({ price: 8.03, chg_pct_1d: 4.2, vol_ratio: 2 }, q)).toEqual({ price: 6.11, chg: null, live: true })
  })
  test('while the market is open, without a clock, and for a quote that names no close, nothing is touched', () => {
    const live = { ONCY: EVENING_QUOTE }
    expect(oneMoment(live, OPEN)).toBe(live)
    expect(oneMoment(live, null)).toBe(live)
    const bare = { MU: { price: 104, change_pct: 1.2 } }
    expect(oneMoment(bare, NIGHT)).toBe(bare)
  })
})

test('useListPrices hands on the same object until a quote or the session changes', () => {
  now.prices = { ONCY: EVENING_QUOTE }; now.market = EVENING
  const { result, rerender } = renderHook(() => useListPrices(['ONCY']))
  const first = result.current
  expect(first.ONCY.price).toBe(6.11)
  rerender()
  expect(result.current).toBe(first)
  now.market = OPEN
  rerender()
  expect(result.current.ONCY).toBe(EVENING_QUOTE)
})

describe('the page', () => {
  const rows = [{ ticker: 'ONCY', price: 6.11, chg_pct_1d: -23.91, base_render: 'Flat Base', vol_ratio: 2 }, { ticker: 'ECO', price: 99.48, chg_pct_1d: 0.9, base_render: 'Gap-up', vol_ratio: 1 }]
  beforeEach(() => {
    localStorage.clear()
    window.history.replaceState(null, '', '/')
    globalThis.fetch = vi.fn(async u => {
      const url = String(u)
      if (url.startsWith('/api/screener/meta')) return { ok: true, json: async () => ({ filters: [], categories: [], views: [{ key: 'overview', columns: ['ticker', 'price'] }] }) }
      if (url === '/api/screener/scan') return { ok: true, json: async () => ({ rows, total: rows.length, page: 1 }) }
      if (url.startsWith('/api/screener/saved-screens')) return { ok: true, json: async () => ({ saved: [], starters: [] }) }
      return { ok: true, json: async () => ([]) }
    })
  })
  const mount = async () => {
    render(<MemoryRouter><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><FocusScreener /></SWRConfig></MemoryRouter>)
    return within(await waitFor(() => screen.getByTestId('focus-row-ONCY'), { timeout: 5000 }))
  }
  test('in the evening the row and the chart\'s header say the close, not the after-hours trade', async () => {
    now.prices = { ONCY: EVENING_QUOTE }; now.market = EVENING
    const row = await mount()
    expect(row.getByText(/6\.11/)).toBeTruthy()
    expect(row.queryByText(/6\.48/)).toBeNull()
    const pane = within(screen.getByTestId('focus-chart-pane'))
    expect(pane.queryAllByText(/6\.48/)).toHaveLength(0)
    expect(pane.queryAllByText(/6\.11/).length).toBeGreaterThan(0)
  }, 10000)
  test('before the open the row and the chart\'s header keep the pre-market price and its move', async () => {
    now.prices = { ONCY: MORNING_QUOTE }; now.market = MORNING
    const row = await mount()
    expect(row.getByText(/7\.02/)).toBeTruthy()
    expect(row.getByText(/14\.9/)).toBeTruthy()
    expect(within(screen.getByTestId('focus-chart-pane')).queryAllByText(/7\.02/).length).toBeGreaterThan(0)
  }, 10000)
  test('in the session the live trade and its change stand there', async () => {
    now.prices = {}; now.market = OPEN
    const row = await mount()
    act(() => now.set({ ONCY: { price: 6.52, change_pct: 6.71, prev_close: 6.11, ext_session: null, market_session: 'regular' } }))
    expect(row.getByText(/6\.52/)).toBeTruthy()
    expect(row.getByText(/6\.7/)).toBeTruthy()
  }, 10000)
})

test('nothing else of the Screener reads the two feeds itself', () => {
  const files = import.meta.glob(['../../**/*.{js,jsx}', '!../../**/*.test.{js,jsx}'], { query: '?raw', import: 'default', eager: true })
  const code = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const reads = s => /from\s+['"][^'"]*\/useRealtimePrices['"]/.test(code(s))
  expect(reads("import x from '../hooks/" + "useRealtimePrices'")).toBe(true)
  expect(reads("// import x from '../hooks/" + "useRealtimePrices'")).toBe(false)
  expect(Object.keys(files).length).toBeGreaterThan(50)
  expect(Object.entries(files).filter(([, s]) => reads(s)).map(([f]) => f.split('/').pop())).toEqual(['useListPrices.js'])
})
