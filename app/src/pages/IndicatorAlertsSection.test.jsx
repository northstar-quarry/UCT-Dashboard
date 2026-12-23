// Lane AL (top-tier audit round 3, #3): /alerts lists the member's indicator alerts beside the price alerts, with the
// phone sheet's model: the manager's headline, the sweep's fault sentence, On / Off and Delete.
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { vi, afterEach, beforeEach, test, expect } from 'vitest'
import { AuthContext } from '../context/AuthContext'

const m = vi.hoisted(() => ({ alerts: [], toggle: vi.fn(async () => ({ ok: true })), del: vi.fn(async () => {}) }))
vi.mock('../hooks/useIndicatorAlerts', () => ({
  useIndicatorAlerts: () => ({ alerts: m.alerts, isLoading: false }),
  toggleIndicatorAlert: m.toggle,
  deleteIndicatorAlert: m.del,
}))

import AlertsCenter from './AlertsCenter'
import { indicatorRows } from './IndicatorAlertsSection'

const RSI = { id: 7, sym: 'nvda', indicator: 'rsi', instance_label: 'RSI 14', condition: 'crosses_above', threshold: 70, tf: '1D', active: true, created_at: 1766400000 }
const SMA = { id: 8, sym: 'AMD', indicator: 'sma', condition: 'crosses_below', threshold: null, tf: '1h', active: false, state: 'needs_attention', state_detail: 'No stored bars for AMD on 1h.', created_at: 1766300000 }

beforeEach(() => {
  m.alerts = [RSI, SMA]; m.toggle.mockClear(); m.del.mockClear()
  globalThis.fetch = vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }))
})
afterEach(() => { cleanup(); delete globalThis.fetch })

const ui = (user = { id: 1 }) => render(
  <AuthContext.Provider value={{ user }}>
    <MemoryRouter><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><AlertsCenter /></SWRConfig></MemoryRouter>
  </AuthContext.Provider>,
)

test('indicator alerts are listed on /alerts: headline, off state, the fault sentence, a link to the chart', async () => {
  ui()
  expect(await screen.findByRole('heading', { name: 'Indicator alerts (2)' })).toBeTruthy()
  const rsi = screen.getByRole('link', { name: /^NVDA: RSI 14 crosses_above @ 70 · 1D\. Open on the chart/ })
  expect(rsi.getAttribute('href')).toBe('/charts?sym=NVDA')
  expect(screen.getByRole('link', { name: /^AMD: sma crosses_below · 1h, off\./ })).toBeTruthy()
  expect(screen.getByText(/No stored bars for AMD on 1h\./)).toBeTruthy()
})

test('On / Off and Delete are the desktop doors, per alert', async () => {
  ui()
  const on = await screen.findByRole('button', { name: /NVDA RSI 14 .*: on, turn it off/ })
  expect(on.getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('button', { name: /AMD sma .*: off, turn it on/ }).getAttribute('aria-pressed')).toBe('false')
  fireEvent.click(on)
  await waitFor(() => expect(m.toggle).toHaveBeenCalledWith(7))
  fireEvent.click(screen.getByRole('button', { name: /Delete the AMD sma/ }))
  await waitFor(() => expect(m.del).toHaveBeenCalledWith(8))
})

test('none (or signed out): no section at all', async () => {
  m.alerts = []
  ui()
  await screen.findByText(/No price alerts yet/)
  expect(screen.queryByTestId('alerts-indicator')).toBeNull()
  cleanup()
  m.alerts = [RSI]
  ui(null)
  await screen.findByText(/No price alerts yet/)
  expect(screen.queryByTestId('alerts-indicator')).toBeNull()
})

test('indicatorRows keeps the server order and drops rows with no id or symbol', () => {
  expect(indicatorRows([SMA, RSI, null, { id: 9 }, { sym: 'X' }]).map((a) => a.id)).toEqual([8, 7])
  expect(indicatorRows(undefined)).toEqual([])
})
