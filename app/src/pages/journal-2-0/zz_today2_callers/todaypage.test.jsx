// Monday 5:00, no trade in the stock yet: the same row on /today (My watchlist, UCT 20) and in the Journal's list and position page.
import { render, waitFor, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { renderWithProviders } from '../../../test-utils'
vi.mock('../../../components/tiles/MarketBreadth', () => ({ default: () => <div /> }))
vi.mock('../../../components/MoversSidebar', () => ({ default: () => <div /> }))
vi.mock('../../../components/tiles/CatalystTable', () => ({ default: () => <div /> }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ flagged: [] }) }))
vi.mock('../hooks/useHoldingsSparklines', () => ({ default: () => ({ closes: {}, loading: false }) }))
vi.mock('../../../components/CompanyLogo', () => ({ default: () => <span /> }))
vi.mock('../hooks/useThesisChips', () => ({ default: () => ({ chips: {} }) }))
import Today from '../../today/Today'
import HoldingsList from '../components/HoldingsList'
import { at, stock } from './world'

const AAA = stock({
  '2026-12-16': { pre: null, open: 90, close: 90, post: null },
  '2026-12-17': { pre: null, open: 92, close: 95, post: 95 },
  '2026-12-18': { pre: { from: 240, price: 96 }, open: 100, close: 102, post: 102 },
  '2026-12-21': { pre: { from: 420, price: 102.5 }, open: 103, close: 104, post: 104 },
})
let now
beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
})
afterEach(() => { cleanup(); vi.useRealTimers() })

it.each([
  ['Saturday noon', at('2026-12-19', 12)], ['Monday 3:59', at('2026-12-21', 3, 59)], ['Monday 5:00', at('2026-12-21', 5)], ['Monday 8:00', at('2026-12-21', 8)],
])('%s', async (label, moment) => {
  now = moment
  vi.setSystemTime(new Date(now))
  const row = AAA.rowAt(now)
  global.fetch = vi.fn(async (url) => {
    const u = String(url)
    const json = (x) => new Response(JSON.stringify(x), { status: 200 })
    if (u.includes('/api/auth/me')) return json({ user: { id: 7, email: 'm@t.test', role: 'user' } })
    if (u.includes('/api/auth/preferences')) return json({})
    if (u.includes('/api/watchlists/flagged')) return json({ items: [] })
    if (u.includes('/api/watchlists?')) return json([{ id: 'w', name: 'Mine', items: [{ sym: 'AAA' }] }])
    if (u.includes('/api/live-prices')) return json({ AAA: row })
    if (u.includes('/api/leadership')) return json([{ ticker: 'AAA' }])
    return json([])
  })
  const { container } = renderWithProviders(<Today />)
  await waitFor(() => expect(container.querySelector('[data-today-widget="watchlist"] li')?.textContent).toMatch(/%/))
  const watch = container.querySelector('[data-today-widget="watchlist"] li').textContent
  const uct = container.querySelector('[data-today-widget="uct20"] li')?.textContent
  const head = container.querySelector('[data-session]')?.textContent
  cleanup()
  const held = [{ id: 1, symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 80, entryDate: '2026-12-01' }]
  const list = render(<MemoryRouter><HoldingsList positions={held} prices={{ AAA: row }} /></MemoryRouter>)
  const journal = list.container.querySelector('li')?.textContent
  console.log(`\n### ${label}: header "${head}"\n/today My watchlist: ${watch}\n/today UCT 20:       ${uct}\nJournal list:        ${journal}`)
})
