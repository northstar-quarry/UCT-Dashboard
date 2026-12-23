// ⚡ (2026-12-23, R2b: the slow device's /charts click profiles, ThemeTrackerPage 1.6 + ThemeGroup 1.0 ms a switch, on a board
// whose tracker draws nothing new for it) A SYMBOL SWITCH COSTS THE TRACKER ONE RENDER, AND ONLY THE OPEN GROUP'S.
//   TS1 (red first) every group closed: the hub's new symbol is ONE commit, and no group re-renders (it was two commits, the
//       second from an effect, each re-rendering every group)
//   TS2 an OPEN group shows the new selection in that same commit, and is the only group rendered
//   TS3 (red first) a memo'd group calls the page's CURRENT handlers: after a switch, a closed group opens, and a row click
//       publishes through the hub's current setter
//   TS4 CONTROL a closed group still re-renders for what it draws (new theme data)
import React, { Profiler } from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { vi, beforeEach, test, expect } from 'vitest'

vi.mock('../components/StockChart', () => ({ default: () => null }))
vi.mock('../components/CompanyLogo', () => ({ default: () => null }))
vi.mock('../components/chart/pane/ChartPane', () => ({ default: () => null }))
vi.mock('../utils/barsWarm', () => ({
  prefetchBar: () => {}, prefetchBars: () => {}, prefetchAllTimeframes: () => {}, prefetchBarOnIntent: () => {}, prewarmVisibleList: () => {},
  // (useNeighborWarm's imports)
  createNeighborHold: () => ({ set: () => {}, clear: () => {} }), warmMemFromIDB: () => {}, prefetchBarsToIDB: () => {},
}))

const holding = (sym) => ({ sym, name: sym, returns: { '1d': 1 }, ref_prices: { '1d': 100 } })
const themes = () => [
  { ticker: 'T1', name: 'Theme One', etf_name: null, group_return: { '1d': 3 }, holdings: [holding('AAPL'), holding('MSFT')] },
  { ticker: 'T2', name: 'Theme Two', etf_name: null, group_return: { '1d': 2 }, holdings: [holding('NVDA')] },
  { ticker: 'T3', name: 'Theme Three', etf_name: null, group_return: { '1d': 1 }, holdings: [holding('TSLA')] },
]
const swr = vi.hoisted(() => ({ data: null }))
vi.mock('../hooks/useMobileSWR', () => ({
  default: (key) => {
    if (key === '/api/theme-performance') return { data: swr.data, isLoading: false }
    if (key === '/api/theme-rotation') return { data: { rankings: {} } }
    return { data: undefined, isLoading: false }
  },
}))
// page renders (the page calls useTickerTags once a render) and group renders (each group calls useFlagged; the page once too)
const counts = vi.hoisted(() => ({ tags: 0, flagged: 0 }))
vi.mock('../hooks/useFlagged', () => ({
  useFlagged: () => { counts.flagged += 1; return { flagged: [], toggle: () => {}, isFlagged: () => false } },
}))
vi.mock('../hooks/useTickerTags', () => ({ default: () => { counts.tags += 1; return { getTag: () => null } } }))
vi.mock('../hooks/usePreferences', () => ({
  default: () => ({ prefs: {}, setPref: () => {}, loading: false }),
  parsePref: (raw, fallback) => fallback,
}))
vi.mock('../hooks/useRealtimePrices', () => ({
  default: () => ({ prices: {}, isLoading: false, isStreaming: false, staleSymbols: new Set() }),
}))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
// the hub: a real context, so a test hands the tracker a new symbol exactly as ThemesWidget's provider does
vi.mock('./charts/ChartsSymContext', async () => {
  const R = await import('react')
  const ChartsSymContext = R.createContext({ sym: null, setSym: () => {}, tf: 'D' })
  return { ChartsSymContext, useChartsSym: () => R.useContext(ChartsSymContext) }
})

const { ChartsSymContext } = await import('./charts/ChartsSymContext')
const ThemeTrackerPage = (await import('./ThemeTrackerPage')).default

let commits = 0
const onRender = () => { commits += 1 }
const ui = (hub) => (
  <ChartsSymContext.Provider value={hub}>
    <Profiler id="tt" onRender={onRender}><ThemeTrackerPage embedded /></Profiler>
  </ChartsSymContext.Provider>
)
const groupRenders = () => counts.flagged - counts.tags
const zero = () => { commits = 0; counts.tags = 0; counts.flagged = 0 }
const settle = () => act(async () => { await Promise.resolve() })

beforeEach(() => { swr.data = { themes: themes() }; zero(); localStorage.clear() })

async function mount(sym = 'AAPL') {
  const hub = { sym, setSym: vi.fn(), tf: 'D' }
  const h = render(ui(hub))
  await screen.findByText('Theme One', {}, { timeout: 8000 })
  await settle()
  return h
}

test('TS1 (red first) every group closed: one commit for the new symbol, no group re-rendered', async () => {
  const h = await mount('AAPL')
  zero()
  await act(async () => { h.rerender(ui({ sym: 'NVDA', setSym: vi.fn(), tf: 'D' })) })
  await settle()
  expect(counts.tags, 'NON-VACUITY: the page rendered for the new symbol').toBeGreaterThan(0)
  expect(commits, 'the tracker committed the new symbol more than once').toBe(1)
  expect(groupRenders(), 'a closed group re-rendered for a symbol it does not draw').toBe(0)
})

test('TS2 an open group shows the new selection in the same commit, and only it renders', async () => {
  const h = await mount('AAPL')
  fireEvent.click(screen.getByText('Theme One'))
  await settle()
  // a stock row: a chrome row that is neither a theme's group row nor its index row
  const rowOf = (sym) => [...document.querySelectorAll('[data-chrome-row]')]
    .find((el) => !el.matches('[data-guide="themes.group"]') && el.getAttribute('data-chrome') !== 'index' && el.textContent.includes(sym))
  expect(rowOf('AAPL').className).toMatch(/selected/)
  zero()
  await act(async () => { h.rerender(ui({ sym: 'MSFT', setSym: vi.fn(), tf: 'D' })) })
  expect(commits).toBe(1)
  expect(rowOf('MSFT').className, 'the new row is selected in the switch\'s own commit').toMatch(/selected/)
  expect(rowOf('AAPL').className).not.toMatch(/selected/)
  await settle()
  expect(groupRenders(), 'only the open group renders').toBe(1)
})

test('TS3 (red first) a memo\'d group calls the page\'s CURRENT handlers', async () => {
  const h = await mount('AAPL')
  const setSym = vi.fn()
  await act(async () => { h.rerender(ui({ sym: 'NVDA', setSym, tf: 'D' })) })
  await settle()
  fireEvent.click(screen.getByText('Theme Three'))
  await settle()
  const row = await screen.findByText('TSLA', {}, { timeout: 8000 })
  fireEvent.click(row)
  expect(setSym, 'a group called a handler of an earlier render').toHaveBeenCalledWith('TSLA')
})

test('TS4 CONTROL a closed group still re-renders for what it draws', async () => {
  const h = await mount('AAPL')
  zero()
  swr.data = { themes: themes() }   // new theme objects (a refreshed answer)
  await act(async () => { h.rerender(ui({ sym: 'NVDA', setSym: vi.fn(), tf: 'D' })) })
  await settle()
  expect(groupRenders(), 'the memo froze a group whose theme changed').toBe(3)
})
