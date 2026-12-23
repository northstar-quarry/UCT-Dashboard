// Top-tier audit round 2, Lane E2: a Today card whose read FAILED says so with Retry (the app's one section-error
// block, components/ErrorState.jsx), and Retry asks again in place. They were text with no way to ask again, and a
// watchlists read that never answered held the placeholder for ever.
import { screen, waitFor, fireEvent, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { renderWithProviders } from '../../test-utils'
import Today from './Today'

vi.mock('../../components/tiles/MarketBreadth', () => ({ default: () => <div /> }))
vi.mock('../../components/MoversSidebar', () => ({ default: () => <div /> }))
vi.mock('../../components/tiles/CatalystTable', () => ({ default: () => <div /> }))

let down = new Set()
const calls = (part) => global.fetch.mock.calls.filter(([u]) => String(u).includes(part)).length
beforeEach(() => {
  down = new Set(['/api/rundown', '/api/alerts?', '/api/watchlist-alerts', '/api/leadership', '/api/watchlists'])
  global.fetch = vi.fn(async (url) => {
    const u = String(url)
    if (u.includes('/api/auth/me')) return new Response(JSON.stringify({ user: { id: 7, email: 'm@t.test', role: 'user' } }), { status: 200 })
    if (u.includes('/api/auth/preferences')) return new Response('{}', { status: 200 })
    for (const d of down) {
      if (!u.includes(d)) continue
      // the watchlists read never reaches the server (its fetcher turns a refused answer into []); the rest answer 503
      if (d === '/api/watchlists') throw new TypeError('Failed to fetch')
      return new Response('{"detail":"down"}', { status: 503 })
    }
    if (u.includes('/api/rundown')) return new Response(JSON.stringify({ date: 'Tuesday', html: '<p>The tape held its ground into the close while leaders kept their bids.</p>' }), { status: 200 })
    if (u.includes('/api/leadership')) return new Response(JSON.stringify({ stocks: [{ ticker: 'NVDA' }] }), { status: 200 })
    if (u.includes('/api/watchlists')) return new Response(JSON.stringify([{ id: 1, name: 'Large Caps', items: [{ sym: 'AAPL' }] }]), { status: 200 })
    return new Response('[]', { status: 200 })
  })
})

const ui = () => renderWithProviders(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}><Today /></SWRConfig>,
)

describe('Today: a failed read is an error with Retry, never text alone or a placeholder for ever', () => {
  test('each card names what did not load and offers Retry', async () => {
    ui()
    for (const [id, words] of [
      ['today-wire-error', /The Wire could not be read right now/],
      ['today-alerts-error', /Your alerts could not be read right now/],
      ['today-uct20-error', /The UCT 20 could not be read right now/],
      ['today-watchlist-error', /Your watchlists could not be read right now/],
    ]) {
      const block = await screen.findByTestId(id)
      expect(block).toHaveAttribute('role', 'alert')
      expect(block.textContent).toMatch(words)
      expect(block.textContent, 'no server detail reaches a member').not.toMatch(/503|detail|down|Failed to fetch/)
      expect(within(block).getByRole('button', { name: 'Retry' })).toBeTruthy()
    }
  })

  test('Retry asks again in place and the card fills', async () => {
    ui()
    await screen.findByTestId('today-wire-error')
    await screen.findByTestId('today-watchlist-error')
    await screen.findByTestId('today-alerts-error')
    down = new Set()
    const before = { wire: calls('/api/rundown'), lists: calls('/api/watchlists'), alerts: calls('/api/alerts?') }
    fireEvent.click(within(screen.getByTestId('today-wire-error')).getByRole('button', { name: 'Retry' }))
    fireEvent.click(within(screen.getByTestId('today-watchlist-error')).getByRole('button', { name: 'Retry' }))
    fireEvent.click(within(screen.getByTestId('today-alerts-error')).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.queryByTestId('today-wire-error')).toBeNull())
    await waitFor(() => expect(screen.queryByTestId('today-watchlist-error')).toBeNull())
    await waitFor(() => expect(screen.queryByTestId('today-alerts-error')).toBeNull())
    expect(calls('/api/rundown')).toBeGreaterThan(before.wire)
    expect(calls('/api/watchlists')).toBeGreaterThan(before.lists)
    expect(calls('/api/alerts?')).toBeGreaterThan(before.alerts)
    await waitFor(() => expect(document.body.textContent).toMatch(/The tape held/))
    await waitFor(() => expect(document.querySelector('[data-today-watchlist]')).toBeTruthy())
  })

  test('control: reads that answer show no error block', async () => {
    down = new Set()
    ui()
    await waitFor(() => expect(document.body.textContent).toMatch(/The tape held/))
    await waitFor(() => expect(document.querySelector('[data-today-watchlist]')).toBeTruthy())
    expect(screen.queryAllByRole('alert')).toHaveLength(0)
  })
})
