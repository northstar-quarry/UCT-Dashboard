// X7 (2026-12-20): /alerts lists every price alert; a row opens its chart on that alert; Delete removes it.
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { vi, afterEach, beforeEach, test, expect } from 'vitest'
import AlertsCenter, { splitAlerts, describeRow } from './AlertsCenter'

const ARMED = { id: 'a1', sym: 'NVDA', target_price: 140, direction: 'above', is_active: 1, created_at: '2026-12-18T10:00:00Z' }
const FIRED = { id: 'f1', sym: 'AMD', target_price: 99.5, direction: 'below', is_active: 0, triggered_at: '2026-12-18T19:31:00Z' }
let rows
beforeEach(() => {
  rows = [FIRED, ARMED]
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    if (init.method === 'DELETE') { rows = rows.filter((r) => !String(url).endsWith(r.id)); return new Response('{}', { status: 200 }) }
    return new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } })
  })
})
afterEach(() => { cleanup(); delete globalThis.fetch })

const ui = () => render(
  <MemoryRouter><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><AlertsCenter /></SWRConfig></MemoryRouter>,
)

test('armed and gone-off alerts, each row a link to its chart with the alert highlighted', async () => {
  ui()
  const armed = await screen.findByRole('link', { name: /NVDA: When it goes above \$140\.00/ })
  expect(armed.getAttribute('href')).toBe('/charts?sym=NVDA&alert=a1')
  const fired = screen.getByRole('link', { name: /AMD: Dropped below \$99\.50/ })
  expect(fired.getAttribute('href')).toBe('/charts?sym=AMD&alert=f1')
  expect(screen.getByRole('heading', { name: 'Armed (1)' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Went off (1)' })).toBeTruthy()
})

test('Delete removes the alert and the list updates', async () => {
  ui()
  fireEvent.click(await screen.findByRole('button', { name: /Delete the NVDA alert/ }))
  await waitFor(() => expect(screen.queryByRole('link', { name: /NVDA/ })).toBeNull())
  expect(globalThis.fetch.mock.calls.some(([u, i]) => i?.method === 'DELETE' && String(u).endsWith('/a1'))).toBe(true)
})

test('no alerts: says so in words', async () => {
  rows = []
  ui()
  await screen.findByText('No price alerts yet. Set one from any chart.')
})

test('pure helpers', () => {
  const { armed, fired } = splitAlerts([FIRED, ARMED, null, { id: 'x' }])
  expect(armed.map((r) => r.id)).toEqual(['a1'])
  expect(fired.map((r) => r.id)).toEqual(['f1'])
  expect(describeRow({ ...ARMED, drawing_id: 'd1' })).toBe('When it goes above $140.00 (a line on your chart)')
})
