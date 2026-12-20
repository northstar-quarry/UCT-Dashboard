// App defect D12 (2026-12-19): "My alerts" lists the price alerts being WATCHED, not only what fired, so a member with
// active alerts and nothing fired is never told "No alerts yet".
import { screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '../../test-utils'
import Today, { alertLevelText } from './Today'

vi.mock('../../components/tiles/MarketBreadth', () => ({ default: () => <div /> }))
vi.mock('../../components/MoversSidebar', () => ({ default: () => <div /> }))
vi.mock('../../components/tiles/CatalystTable', () => ({ default: () => <div /> }))

let watching = []
beforeEach(() => {
  watching = []
  global.fetch = vi.fn(async (url) => {
    const u = String(url)
    if (u.includes('/api/auth/me')) return new Response(JSON.stringify({ user: { id: 7, email: 'm@t.test', role: 'user' } }), { status: 200 })
    if (u.includes('/api/auth/preferences')) return new Response('{}', { status: 200 })
    if (u.includes('/api/watchlist-alerts')) return new Response(JSON.stringify(watching), { status: 200 })
    if (u.includes('/api/alerts')) return new Response('[]', { status: 200 })
    return new Response('[]', { status: 200 })
  })
})

const card = () => document.querySelector('[data-today-widget="alerts"]')

describe('Today "My alerts"', () => {
  test('active price alerts are listed when nothing has fired', async () => {
    watching = [
      { id: 1, sym: 'NVDA', target_price: 150, direction: 'above', is_active: 1 },
      { id: 2, sym: 'AAPL', target_price: 180.5, direction: 'below', is_active: 1 },
      { id: 3, sym: 'TSLA', target_price: 300, direction: 'above', is_active: 0 },
    ]
    renderWithProviders(<Today />)
    await waitFor(() => expect(card()?.querySelector('[data-today-alerts-active]')).toBeTruthy())
    expect(card().textContent).toMatch(/Watching 2/)
    expect(card().textContent).toMatch(/NVDA/)
    expect(card().textContent).toMatch(/Crosses above \$150\.00/)
    expect(card().textContent, 'an inactive alert is not "watching"').not.toMatch(/TSLA/)
    expect(card().textContent).not.toMatch(/No alerts yet/)
  })

  test('control: with nothing watched and nothing fired it still says "No alerts yet"', async () => {
    renderWithProviders(<Today />)
    await waitFor(() => expect(card()?.textContent).toMatch(/No alerts yet/))
  })

  test('alertLevelText', () => {
    expect(alertLevelText({ target_price: 5, direction: 'below' })).toBe('Crosses below $5.00')
  })
})
