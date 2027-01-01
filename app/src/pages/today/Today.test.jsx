import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import { renderWithProviders } from '../../test-utils'
import { wireLead } from './Today'

vi.mock('../../components/tiles/MarketBreadth', () => ({ default: () => <div data-testid="tile-breadth" /> }))
vi.mock('../../components/MoversSidebar', () => ({ default: () => <div data-testid="tile-movers" /> }))
vi.mock('../../components/tiles/CatalystTable', () => ({ default: () => <div data-testid="tile-catalysts" /> }))

const prefWrites = []
beforeEach(() => {
  prefWrites.length = 0
  global.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (u.includes('/api/auth/preferences') && init?.method === 'POST') { prefWrites.push(JSON.parse(init.body)); return new Response('{"ok":true}', { status: 200 }) }
    if (u.includes('/api/auth/preferences')) return new Response('{}', { status: 200 })
    if (u.includes('/api/rundown')) return new Response(JSON.stringify({ date: '2026-12-19', html: '<h2>x</h2><p>Breadth improved into the close and leaders held their 21-day lines across the board.</p>' }), { status: 200 })
    if (u.includes('/api/leadership')) return new Response(JSON.stringify({ stocks: [{ ticker: 'NVDA' }], last_updated: '2026-12-19' }), { status: 200 })
    if (u.includes('/api/uct20/portfolio')) return new Response(JSON.stringify({ open_positions: [{ symbol: 'NVDA', entry_date: '2026-12-19' }], trades: [] }), { status: 200 })
    return new Response('[]', { status: 200 })
  })
})

describe('Today', () => {
  test('wireLead takes the first real paragraph, as text', () => {
    expect(wireLead('<p>Loading...</p><p>Leaders held their lines into the close while breadth improved again.</p>'))
      .toBe('Leaders held their lines into the close while breadth improved again.')
    expect(wireLead('')).toBe('')
  })

  test('renders every default widget, each with a door to its page where it has one', async () => {
    const { container } = renderWithProviders(<Today />)
    await waitFor(() => expect(container.querySelectorAll('[data-today-widget]').length).toBe(8))
    expect(screen.getByRole('link', { name: /Read the Wire/ })).toHaveAttribute('href', '/morning-wire')
    expect(screen.getByRole('link', { name: /Full list/ })).toHaveAttribute('href', '/uct-20')
    await screen.findByText(/Breadth improved into the close/)
    await waitFor(() => expect(container.querySelector('[data-today-uct20-changes]').textContent).toMatch(/\+NVDA/))
  })

  test.each([
    ['2026-12-30T17:00:00Z', 'Market open', 'a Wednesday at noon'],
    ['2026-12-30T13:00:00Z', 'Pre-market', 'the same day at 8:00'],
    ['2027-01-01T17:00:00Z', 'Market closed', 'New Year’s Day at noon'],
    ['2026-11-27T19:00:00Z', 'Market closed', 'a half day at 2 PM'],
    ['2026-12-19T17:00:00Z', 'Weekend', 'a Saturday'],
  ])('%s: the header says %s (%s)', async (now, words) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(now))
    try {
      const { container } = renderWithProviders(<Today />)
      await waitFor(() => expect(container.querySelector('[data-session]').textContent).toBe(words))
    } finally { vi.useRealTimers() }
  })

  test('Customize hides a widget and saves the layout as the today_layout preference', async () => {
    const { container } = renderWithProviders(<Today />)
    fireEvent.click(screen.getByRole('button', { name: /Customize/ }))
    const dialog = await screen.findByRole('dialog')
    const row = dialog.querySelector('[data-today-edit="movers"]')
    fireEvent.click(within(row).getByRole('checkbox'))
    expect(container.querySelector('[data-today-widget="movers"]')).toBeNull()
    await waitFor(() => expect(prefWrites.some((w) => w.key === 'today_layout')).toBe(true))
    const saved = JSON.parse(prefWrites.find((w) => w.key === 'today_layout').value)
    expect(saved.hidden).toEqual(['movers'])
  })
})

import Today from './Today'
