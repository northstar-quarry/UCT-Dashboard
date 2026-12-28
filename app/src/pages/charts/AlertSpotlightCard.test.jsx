// X1 / D3 (2026-12-20): the card for the alert a notification opened the chart on — see it, edit it, set it again,
// delete it. Every write goes through the one writer per verb (hooks/useWatchlistAlerts.js).
import { render, screen, fireEvent, act, cleanup, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { vi, afterEach, beforeEach, test, expect } from 'vitest'
import AlertSpotlightCard, { describeAlert } from './AlertSpotlightCard'
import { setAlertSpotlight, getAlertSpotlight } from '../../lib/alertSpotlight'

const ARMED = { id: 'a1', sym: 'NVDA', target_price: 140, direction: 'above', is_active: 1, alert_type: 'price', drawing_id: null }
const FIRED = { ...ARMED, id: 'f1', is_active: 0, triggered_at: '2026-12-18T19:31:00+00:00' }
const BOUND = { ...ARMED, id: 'b1', alert_type: 'line', drawing_id: 'd1' }
let rows
let calls

beforeEach(() => {
  rows = [ARMED, FIRED, BOUND]
  calls = []
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
    if (init.method === 'PATCH') return json({ ...ARMED, ...JSON.parse(init.body) })
    if (init.method === 'POST') return json({ ...ARMED, id: 'n2', ...JSON.parse(init.body), is_active: 1 })
    if (init.method === 'DELETE') return json({ ok: true })
    return json(rows)
  })
})
afterEach(() => { cleanup(); setAlertSpotlight(null); delete globalThis.fetch })

const ui = (props = {}) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><AlertSpotlightCard {...props} /></SWRConfig>)

test('nothing in the spotlight: no card, no request', () => {
  ui()
  expect(screen.queryByTestId('alert-spotlight-card')).toBeNull()
  expect(globalThis.fetch).not.toHaveBeenCalled()
})

test('an armed alert: says what it watches, hands its level to the chart, and Save edits it in place', async () => {
  act(() => setAlertSpotlight({ id: 'a1', sym: 'NVDA' }))
  ui()
  await screen.findByText('Alerts when it rises above $140.00')
  expect(screen.getByText('Armed')).toBeTruthy()
  expect(getAlertSpotlight().price, 'the chart line never got the level').toBe(140)
  const save = screen.getByRole('button', { name: 'Save' })
  expect(save.disabled, 'Save with nothing changed').toBe(true)
  fireEvent.change(screen.getByLabelText('Alert price'), { target: { value: '138.5' } })
  fireEvent.click(screen.getByRole('button', { name: 'Below' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
  const patch = calls.find((c) => c.method === 'PATCH')
  expect(patch).toEqual({ url: '/api/watchlist-alerts/a1', method: 'PATCH', body: { target_price: 138.5, direction: 'below' } })
  expect(getAlertSpotlight()).toMatchObject({ id: 'a1', price: 138.5 })
  await screen.findByText('Saved.')
})

test('a fired alert is a record: "Set again" creates a NEW alert and the spotlight moves onto it', async () => {
  act(() => setAlertSpotlight({ id: 'f1', sym: 'NVDA' }))
  ui()
  await screen.findByText('Crossed above $140.00')
  expect(screen.getByText(/^Went off/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  fireEvent.change(screen.getByLabelText('Alert price'), { target: { value: '150' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Set again' })) })
  expect(calls.some((c) => c.method === 'PATCH'), 'a fired alert was rewritten').toBe(false)
  const post = calls.find((c) => c.method === 'POST')
  expect(post.body).toMatchObject({ sym: 'NVDA', target_price: 150, direction: 'above' })
  expect(getAlertSpotlight()).toMatchObject({ id: 'n2', price: 150 })
})

test('a bound line alert is moved by its line: no edit form, only Delete', async () => {
  act(() => setAlertSpotlight({ id: 'b1', sym: 'NVDA' }))
  ui()
  await screen.findByText('This alert follows a line on your chart. Move the line to change it.')
  expect(screen.queryByLabelText('Alert price')).toBeNull()
  expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy()
})

test('Delete removes it and closes the card; Escape closes it too', async () => {
  act(() => setAlertSpotlight({ id: 'a1', sym: 'NVDA' }))
  ui()
  await screen.findByText('Armed')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete' })) })
  expect(calls.find((c) => c.method === 'DELETE')?.url).toBe('/api/watchlist-alerts/a1')
  await waitFor(() => expect(getAlertSpotlight()).toBeNull())
  expect(screen.queryByTestId('alert-spotlight-card')).toBeNull()

  act(() => setAlertSpotlight({ id: 'a1', sym: 'NVDA' }))
  await screen.findByText('Armed')
  fireEvent.keyDown(screen.getByTestId('alert-spotlight-card'), { key: 'Escape' })
  expect(getAlertSpotlight()).toBeNull()
})

test('an alert that no longer exists says so; a link with no symbol puts the chart on the alert\'s', async () => {
  const setGroupSym = vi.fn()
  act(() => setAlertSpotlight({ id: 'gone' }))
  ui({ setGroupSym })
  await screen.findByText('This alert was deleted, or it is on another account.')
  act(() => setAlertSpotlight({ id: 'a1' }))
  await screen.findByText('Armed')
  // (2026-12-28, the review of #6671, finding 6) written from the card's effect, and said so: the Charts page freshens no
  // hidden layer for a write made from an effect (pages/charts/freshenPress.js)
  expect(setGroupSym).toHaveBeenCalledWith('A', 'NVDA', { fromEffect: true })
})

test('describeAlert: a sloped line never hands a flat level to the chart', () => {
  expect(describeAlert({ ...ARMED, alert_type: 'trendline' })).toMatchObject({ sloped: true, bound: true })
  expect(describeAlert(null)).toBeNull()
})

// ── Lane R1 (2026-12-22): the desktop half of the phone sheet's options ───────────────────────────────────────────
const MOVE = { id: 'm1', sym: 'NVDA', target_price: 5, direction: 'above', is_active: 1, alert_type: 'pct_move', drawing_id: null, repeat: 0, expires_at: null }
const MOVE_FIRED = { ...MOVE, id: 'm2', is_active: 0, triggered_at: '2026-12-18T19:31:00+00:00', repeat: 1 }
const TIMED = { ...ARMED, id: 't1', repeat: 1, expires_at: '2026-12-29T12:00:00+00:00' }

test('the card reads the full list (a % move alert set on a phone opens here too)', async () => {
  rows = [MOVE]
  act(() => setAlertSpotlight({ id: 'm1', sym: 'NVDA' }))
  ui()
  await screen.findByText('Alerts when it is up 5% on the day')
  expect(calls[0].url).toBe('/api/watchlist-alerts?active_only=false&include_moves=true')
  // ⛔ a percent is never a price on the chart: no flat line for a move alert
  expect(getAlertSpotlight().price).toBeNull()
  expect(screen.getByRole('button', { name: 'Up' })).toBeTruthy()
  expect(screen.getByLabelText('Move in percent').value).toBe('5')
})

test('an armed alert edits once / every time and its expiry; an untouched option is never sent', async () => {
  rows = [TIMED]
  act(() => setAlertSpotlight({ id: 't1', sym: 'NVDA' }))
  ui()
  await screen.findByText('every time · until Dec 29')
  expect(screen.getByLabelText('Goes off').value).toBe('every')
  expect(screen.getByLabelText('Expires').value).toBe('keep')
  // level only: the body is the card's old two keys
  fireEvent.change(screen.getByLabelText('Alert price'), { target: { value: '141' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
  expect(calls.find((c) => c.method === 'PATCH').body).toEqual({ target_price: 141, direction: 'above' })
})

test('Goes off and Expires changed: Save sends exactly those', async () => {
  rows = [TIMED]
  act(() => setAlertSpotlight({ id: 't1', sym: 'NVDA' }))
  ui()
  await screen.findByText('every time · until Dec 29')
  fireEvent.change(screen.getByLabelText('Goes off'), { target: { value: 'once' } })
  fireEvent.change(screen.getByLabelText('Expires'), { target: { value: 'never' } })
  const save = screen.getByRole('button', { name: 'Save' })
  expect(save.disabled, 'an option change alone is a change').toBe(false)
  await act(async () => { fireEvent.click(save) })
  expect(calls.find((c) => c.method === 'PATCH').body).toEqual({ target_price: 140, direction: 'above', repeat: false, expires_at: null })
})

test('a new expiry on an alert that had none rides on Save', async () => {
  act(() => setAlertSpotlight({ id: 'a1', sym: 'NVDA' }))
  ui()
  await screen.findByText('Armed')
  expect(screen.getByLabelText('Expires').value).toBe('never')
  fireEvent.change(screen.getByLabelText('Expires'), { target: { value: 'week' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
  const body = calls.find((c) => c.method === 'PATCH').body
  expect(Object.keys(body).sort()).toEqual(['direction', 'expires_at', 'target_price'])
  expect(Date.parse(body.expires_at)).toBeGreaterThan(Date.now() + 6 * 86400e3)
})

test('"Set again" on a fired % move alert sets a new % move alert, every time kept', async () => {
  rows = [MOVE_FIRED]
  act(() => setAlertSpotlight({ id: 'm2', sym: 'NVDA' }))
  ui()
  await screen.findByText('Was up 5% on the day')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Set again' })) })
  expect(calls.find((c) => c.method === 'POST').body).toEqual({ sym: 'NVDA', target_price: 5, direction: 'above', alert_type: 'pct_move', repeat: true })
  expect(getAlertSpotlight()).toMatchObject({ id: 'n2', price: null })
})

// ── Lane R1 #2: an expired alert (its expiry's bell notice opens it here) ─────────────────────────────────────────
test('an expired alert says Expired, never "went off", and Renew sets it again then clears the expired row', async () => {
  const EXP = { ...ARMED, id: 'e1', is_active: 0, triggered_at: null, repeat: 1, created_at: '2026-12-01T10:00:00Z', expires_at: '2026-12-08T10:00:00Z' }
  rows = [EXP]
  act(() => setAlertSpotlight({ id: 'e1', sym: 'NVDA' }))
  ui()
  await screen.findByText('Expired before it went off: above $140.00')
  expect(screen.getByText('Expired Dec 8')).toBeTruthy()
  expect(screen.queryByText(/^Went off/)).toBeNull()
  expect(screen.getByLabelText('Expires').value, 'it ran a week: Renew offers a week').toBe('week')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Renew' })) })
  const post = calls.find((c) => c.method === 'POST')
  expect(post.body).toMatchObject({ sym: 'NVDA', target_price: 140, direction: 'above', repeat: true })
  expect(Date.parse(post.body.expires_at)).toBeGreaterThan(Date.now() + 6 * 86400e3)
  expect(calls.find((c) => c.method === 'DELETE')?.url).toBe('/api/watchlist-alerts/e1')
  expect(getAlertSpotlight()).toMatchObject({ id: 'n2' })
})

test('a fired alert keeps its record: Set again deletes nothing', async () => {
  act(() => setAlertSpotlight({ id: 'f1', sym: 'NVDA' }))
  ui()
  await screen.findByText('Crossed above $140.00')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Set again' })) })
  expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
})
