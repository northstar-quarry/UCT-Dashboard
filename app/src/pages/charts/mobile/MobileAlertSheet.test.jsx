// @vitest-environment jsdom
/* Top-tier audit #10: phone alerts. A % move kind, once / every time, an expiry, and editing an alert inside the
 * sheet. The requests are read off the wire (fetch), never off the hook's arguments. */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import { SWRConfig } from 'swr'

vi.mock('../../../components/mobile/haptics', () => ({ default: { tap() {}, success() {}, warn() {} } }))
vi.mock('../../../components/mobile/Sheet', () => ({ default: ({ open, children }) => (open ? <div>{children}</div> : null) }))
vi.mock('../../../hooks/useBreakpoint', () => ({ useIsTablet: () => false }))
vi.mock('../../../hooks/useRealtimePrices', () => ({
  default: () => ({ prices: { NVDA: { price: 181.2, prev_close: 180 } } }),
}))
vi.mock('../../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }))

import MobileAlertSheet from './MobileAlertSheet'
import { expiryFor } from './alertSheetModel'

let calls
let listRows
beforeEach(() => {
  cleanup()
  calls = []
  listRows = []
  globalThis.fetch = vi.fn((url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
    if ((init.method || 'GET') === 'GET') return Promise.resolve({ ok: true, json: () => Promise.resolve(listRows) })
    const body = init.body ? JSON.parse(init.body) : {}
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => 'application/json' },
      json: () => Promise.resolve({ id: 'new1', ...body }), text: () => Promise.resolve(JSON.stringify({ id: 'new1', ...body })),
      clone() { return this } })
  })
})

const open = () => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MobileAlertSheet open onClose={() => {}} sym="NVDA" />
  </SWRConfig>,
)
const writes = () => calls.filter((c) => c.method !== 'GET')

describe('a new alert', () => {
  it('a price alert posts the level and side, once and never expiring by default', async () => {
    open()
    fireEvent.click(screen.getByText('Alert above'))
    await waitFor(() => expect(writes()).toHaveLength(1))
    // Exactly the desktop right-click's body: the plain alert rides the hook's createAlert unchanged.
    expect(writes()[0]).toMatchObject({ url: '/api/watchlist-alerts', method: 'POST' })
    expect(writes()[0].body).toEqual({ sym: 'NVDA', target_price: 181.2, direction: 'above' })
    expect(writes()[0].body).not.toHaveProperty('expires_at')
    expect(writes()[0].body).not.toHaveProperty('alert_type')
  })

  it('a % move alert posts the percent as pct_move and shows the level it means', async () => {
    open()
    fireEvent.click(screen.getByRole('radio', { name: '% move today' }))
    fireEvent.change(screen.getByLabelText('Move in percent'), { target: { value: '4' } })
    const down = screen.getByRole('button', { name: /Down 4%/ })
    expect(down.textContent).toContain('at 172.80')            // 180 prior close, down 4%
    fireEvent.click(down)
    await waitFor(() => expect(writes()).toHaveLength(1))
    expect(writes()[0].body).toMatchObject({ sym: 'NVDA', target_price: 4, direction: 'below', alert_type: 'pct_move' })
  })

  it('every time and an expiry ride on the create', async () => {
    open()
    fireEvent.change(screen.getByLabelText('Goes off'), { target: { value: 'every' } })
    fireEvent.change(screen.getByLabelText('Expires'), { target: { value: 'week' } })
    fireEvent.click(screen.getByText('Alert below'))
    await waitFor(() => expect(writes()).toHaveLength(1))
    const b = writes()[0].body
    expect(b.repeat).toBe(true)
    const days = (Date.parse(b.expires_at) - Date.now()) / 86400000
    expect(days).toBeGreaterThan(6.9)
    expect(days).toBeLessThan(7.1)
  })

  it('the sheet reads every alert kind (include_moves), so a % move alert is listed', async () => {
    listRows = [{ id: 'm1', sym: 'NVDA', alert_type: 'pct_move', target_price: 5, direction: 'above', is_active: 1, repeat: 1 }]
    open()
    await waitFor(() => expect(screen.getByText('+5%')).toBeTruthy())
    expect(screen.getByText(/on the day/).textContent).toContain('every time')
    expect(calls.some((c) => c.url === '/api/watchlist-alerts?include_moves=true')).toBe(true)
  })
})

describe('editing in the sheet', () => {
  it('opens the alert in its own editor and saves level, side, every time and expiry in one PATCH', async () => {
    listRows = [{ id: 'a1', sym: 'NVDA', alert_type: 'price', target_price: 190, direction: 'above', is_active: 1 }]
    open()
    await waitFor(() => expect(screen.getByTestId('alert-edit')).toBeTruthy())
    fireEvent.click(screen.getByTestId('alert-edit'))
    const ed = within(screen.getByTestId('alert-editor'))
    fireEvent.change(ed.getByLabelText('Alert price'), { target: { value: '175.5' } })
    fireEvent.click(ed.getByRole('radio', { name: 'Below' }))
    fireEvent.change(ed.getByLabelText('Goes off'), { target: { value: 'every' } })
    fireEvent.change(ed.getByLabelText('Expires'), { target: { value: 'today' } })
    fireEvent.click(ed.getByText('Save'))
    await waitFor(() => expect(writes()).toHaveLength(1))
    expect(writes()[0]).toMatchObject({ url: '/api/watchlist-alerts/a1', method: 'PATCH',
      body: { target_price: 175.5, direction: 'below', repeat: true } })
    expect(typeof writes()[0].body.expires_at).toBe('string')
    await waitFor(() => expect(screen.queryByTestId('alert-editor')).toBeNull())
  })

  it('an alert that already has an expiry keeps it unless changed (the key is left out)', async () => {
    const until = new Date(Date.now() + 3 * 86400000).toISOString()
    listRows = [{ id: 'a2', sym: 'NVDA', alert_type: 'price', target_price: 190, direction: 'above', is_active: 1, expires_at: until }]
    open()
    await waitFor(() => expect(screen.getByTestId('alert-edit')).toBeTruthy())
    fireEvent.click(screen.getByTestId('alert-edit'))
    fireEvent.click(within(screen.getByTestId('alert-editor')).getByText('Save'))
    await waitFor(() => expect(writes()).toHaveLength(1))
    expect(writes()[0].body).not.toHaveProperty('expires_at')
  })

  it('the server\'s refusal is shown in the editor, which stays open', async () => {
    listRows = [{ id: 'a3', sym: 'NVDA', alert_type: 'price', target_price: 190, direction: 'above', is_active: 1 }]
    open()
    await waitFor(() => expect(screen.getByTestId('alert-edit')).toBeTruthy())
    globalThis.fetch.mockImplementationOnce((url, init) => {
      calls.push({ url: String(url), method: init.method, body: JSON.parse(init.body) })
      return Promise.resolve({ ok: false, status: 409, headers: { get: () => 'application/json' },
        json: () => Promise.resolve({ detail: 'This alert already went off. Set it again at a new level instead.' }),
        text: () => Promise.resolve('{"detail":"This alert already went off. Set it again at a new level instead."}'),
        clone() { return this } })
    })
    fireEvent.click(screen.getByTestId('alert-edit'))
    fireEvent.click(within(screen.getByTestId('alert-editor')).getByText('Save'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/already went off/))
    expect(screen.getByTestId('alert-editor')).toBeTruthy()
  })

  it('an alert that follows a chart line offers no editor (its level belongs to the line)', async () => {
    listRows = [{ id: 'b1', sym: 'NVDA', alert_type: 'line', drawing_id: 'd1', target_price: 190, direction: 'above', is_active: 1 }]
    open()
    await waitFor(() => expect(screen.getByLabelText(/Delete above alert/)).toBeTruthy())
    expect(screen.queryByTestId('alert-edit')).toBeNull()
  })
})

describe('expiryFor', () => {
  it('maps each choice to an instant; never is null', () => {
    const now = new Date('2026-12-22T15:00:00')
    expect(expiryFor('never', now)).toBeNull()
    expect(new Date(expiryFor('today', now)).getHours()).toBe(23)
    expect(new Date(expiryFor('week', now)).getDate()).toBe(29)
    expect(new Date(expiryFor('month', now)).getMonth()).toBe(0)
  })
})
