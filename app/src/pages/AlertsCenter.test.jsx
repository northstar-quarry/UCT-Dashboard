// X7 (2026-12-20): /alerts lists every price alert; a row opens its chart on that alert; Delete removes it.
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { vi, afterEach, beforeEach, test, expect } from 'vitest'
import AlertsCenter, { splitAlerts, describeRow } from './AlertsCenter'
import { optionTags } from '../lib/alertKinds'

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
  await screen.findByText('No price alerts yet. Press New alert above, or set one from any chart.')
})

test('pure helpers', () => {
  const { armed, fired } = splitAlerts([FIRED, ARMED, null, { id: 'x' }])
  expect(armed.map((r) => r.id)).toEqual(['a1'])
  expect(fired.map((r) => r.id)).toEqual(['f1'])
  expect(describeRow({ ...ARMED, drawing_id: 'd1' })).toBe('When it goes above $140.00 (a line on your chart)')
})

// Lane R1 (2026-12-22): the full list, so a % move alert set on a phone is listed here, with its options.
test('a % move alert reads as a move (never a dollar level) and every row says its options', async () => {
  // (2026-12-29) `expires_at` was the fixed '2026-12-29T12:00:00Z'. From that minute the alert had EXPIRED, its row
  // read as an expired one, and this test failed for everyone. The day is now three days after the test's own clock;
  // the words of "until <day>" stay pinned by lib/alertKinds.test.js, whose `optionTags` writes them here.
  const move = { id: 'm1', sym: 'NVDA', target_price: 5, direction: 'above', is_active: 1, alert_type: 'pct_move', repeat: 1, expires_at: new Date(Date.now() + 3 * 86400000).toISOString(), created_at: '2026-12-20T10:00:00Z' }
  rows = [move]
  ui()
  expect(optionTags(move)).toMatch(/^ · every time · until [A-Z][a-z]{2} \d{1,2}/)
  await screen.findByRole('link', { name: (n) => n.startsWith(`NVDA: When it is up 5% on the day${optionTags(move)}`) })
  expect(globalThis.fetch.mock.calls[0][0]).toBe('/api/watchlist-alerts?active_only=false&include_moves=true')
  expect(screen.getByRole('button', { name: 'Delete the NVDA alert at 5%' })).toBeTruthy()
  expect(describeRow({ ...ARMED, repeat: 1 })).toBe('When it goes above $140.00 · every time')
  expect(describeRow({ id: 'm2', sym: 'X', target_price: 3, direction: 'below', is_active: 0, alert_type: 'pct_move', triggered_at: '2026-12-18T19:31:00Z' }))
    .toMatch(/^Was down 3% on the day on Dec 18(, 2026)? at 2:31 PM ET$/)   // (the year is named from 2027 on)
})

// Lane R1 #2 (2026-12-22): an alert that expired before it went off is listed as EXPIRED, with a one-tap Renew.
test('an expired alert is shown as expired (never "went off"), and Renew sets it again then clears the old row', async () => {
  const EXP = { id: 'e1', sym: 'NVDA', target_price: 189, direction: 'above', is_active: 0, triggered_at: null, repeat: 1, created_at: '2026-12-01T10:00:00Z', expires_at: '2026-12-08T10:00:00Z' }
  rows = [EXP, ARMED]
  const posted = []
  const base = globalThis.fetch
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    if (init.method === 'POST') { const b = JSON.parse(init.body); posted.push(b); rows = [{ ...b, id: 'n1', is_active: 1, created_at: new Date().toISOString() }, ...rows]; return new Response(JSON.stringify(rows[0]), { status: 200, headers: { 'content-type': 'application/json' } }) }
    return base(url, init)
  })
  ui()
  await screen.findByRole('heading', { name: 'Expired (1)' })
  expect(screen.queryByRole('heading', { name: /Went off/ })).toBeNull()
  expect(screen.getByRole('link', { name: /NVDA: Expired Dec 8(, 2026)? before it went off: above \$189\.00/ })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Renew the NVDA alert' }))
  await screen.findByText('Renewed: NVDA.')
  const { expires_at, ...rest } = posted[0]
  expect(rest).toEqual({ sym: 'NVDA', target_price: 189, direction: 'above', repeat: true })
  expect(Date.parse(expires_at)).toBeGreaterThan(Date.now() + 6 * 86400e3)   // it ran a week, it gets a week
  expect(globalThis.fetch.mock.calls.some(([u, i]) => i?.method === 'DELETE' && String(u).endsWith('/e1'))).toBe(true)
  await waitFor(() => expect(screen.queryByRole('heading', { name: /Expired/ })).toBeNull())
})

test('splitAlerts: an armed row already past its expiry is expired, not armed', () => {
  const now = new Date('2026-12-22T12:00:00Z')
  const late = { id: 'x', sym: 'X', is_active: 1, expires_at: '2026-12-22T11:00:00Z' }
  expect(splitAlerts([late, ARMED], now)).toMatchObject({ armed: [ARMED], expired: [late], fired: [] })
})
