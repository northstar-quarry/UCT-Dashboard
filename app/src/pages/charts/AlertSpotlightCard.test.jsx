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
  expect(setGroupSym).toHaveBeenCalledWith('A', 'NVDA')
})

test('describeAlert: a sloped line never hands a flat level to the chart', () => {
  expect(describeAlert({ ...ARMED, alert_type: 'trendline' })).toMatchObject({ sloped: true, bound: true })
  expect(describeAlert(null)).toBeNull()
})
