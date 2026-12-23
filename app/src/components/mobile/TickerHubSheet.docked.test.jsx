// Lane R2 (the iPad two-pane): in a landscape tablet window (MQ.dockPane) the stock page docks beside the page that
// opened it; rotate or resize out of it and the SAME open page becomes the bottom sheet again, nothing reloaded.
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { MQ } from '../../styles/breakpoints'
import { __resetSheetHistory } from './useSheetHistory'

vi.mock('../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: vi.fn() }) }))
vi.mock('../../hooks/useLivePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../hooks/useWatchlistAlerts', () => ({ default: () => ({ createAlert: vi.fn(), hasAlert: () => false }) }))
vi.mock('../../hooks/useTickerTweets', () => ({ default: () => ({ data: [] }) }))
vi.mock('../../hooks/useFilingWatch', () => ({ default: () => ({ enabled: false, watchState: () => 'NOT_WATCHING' }) }))
vi.mock('./StockPage', () => ({ StockChartBlock: () => <div data-testid="chart-block" />, StockSections: () => null }))
vi.mock('../voice/CompassAssistButton', () => ({ default: () => null }))
vi.mock('../SendToPhone', () => ({ default: () => null }))

import { TickerHubProvider, useTickerHub } from './TickerHubContext'
import TickerHubSheet from './TickerHubSheet'
import { preloadTickerHub } from './tickerHubDoor'
await preloadTickerHub()   // the sheet's contents are their own chunk; loaded, they render at once

// A window whose dock query can be flipped, the way a rotation or a Split View resize flips it.
let dock = true
const lists = new Set()
beforeEach(() => {
  __resetSheetHistory()
  dock = true
  window.matchMedia = (q) => ({
    get matches() { return q === MQ.dockPane ? dock : false },
    media: q,
    addEventListener: (_t, fn) => { if (q === MQ.dockPane) lists.add(fn) },
    removeEventListener: (_t, fn) => lists.delete(fn),
    addListener() {}, removeListener() {},
  })
})
afterEach(() => { cleanup(); lists.clear() })
const flip = (v) => act(() => { dock = v; for (const fn of [...lists]) fn({ matches: v }) })

function Doors() {
  const { openTicker } = useTickerHub()
  const navigate = useNavigate()
  return <>
    <button onClick={() => openTicker('NVDA')}>row NVDA</button>
    <button onClick={() => openTicker('AMD')}>row AMD</button>
    <button onClick={() => navigate('/journal')}>tab Journal</button>
  </>
}
const ui = () => render(
  <MemoryRouter initialEntries={['/alerts']}><TickerHubProvider><Doors /><TickerHubSheet /></TickerHubProvider></MemoryRouter>,
)
const panel = () => document.querySelector('[data-sheet-panel]')

test('landscape tablet: the stock page docks (modeless), and a second row swaps the stock in the same panel', () => {
  ui()
  fireEvent.click(screen.getByText('row NVDA'))
  expect(panel().getAttribute('aria-modal')).toBe('false')
  expect(screen.getByRole('dialog', { name: 'NVDA' })).toBeTruthy()
  const first = panel()
  // The page beside it is live: the next row is pressable, and the panel shows the new stock.
  fireEvent.click(screen.getByText('Alert'))
  expect(screen.getByLabelText('Alert price')).toBeTruthy()
  fireEvent.click(screen.getByText('row AMD'))
  expect(screen.getByRole('dialog', { name: 'AMD' })).toBeTruthy()
  expect(panel()).toBe(first)
  // What was open for NVDA (its alert form) does not carry over to AMD.
  expect(screen.queryByLabelText('Alert price')).toBeNull()
})

test('rotate to portrait (or narrow the Split View) and the open page becomes the bottom sheet; back again docks it', () => {
  ui()
  fireEvent.click(screen.getByText('row NVDA'))
  expect(panel().getAttribute('aria-modal')).toBe('false')
  flip(false)
  expect(panel().getAttribute('aria-modal')).toBe('true')
  expect(document.documentElement.hasAttribute('data-sheet-docked')).toBe(false)
  flip(true)
  expect(panel().getAttribute('aria-modal')).toBe('false')
  expect(document.documentElement.hasAttribute('data-sheet-docked')).toBe(true)
  expect(screen.getByRole('dialog', { name: 'NVDA' })).toBeTruthy()
})

test('docked, leaving the page (a tab) closes the panel', () => {
  ui()
  fireEvent.click(screen.getByText('row NVDA'))
  fireEvent.click(screen.getByText('tab Journal'))
  expect(panel()).toBeNull()
})

test('control: off the dock query the hub is the modal bottom sheet it always was', () => {
  dock = false
  ui()
  fireEvent.click(screen.getByText('row NVDA'))
  expect(panel().getAttribute('aria-modal')).toBe('true')
})
