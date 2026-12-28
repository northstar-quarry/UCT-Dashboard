// The alert a notification opened the chart on (X1 / D3, 2026-12-20; Alerts v2 2026-12-28). The card now hands a found
// alert to the centered alert window and is gone; it only speaks while the alert loads, or when it no longer exists.
import { render, screen, act, cleanup, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { vi, afterEach, beforeEach, test, expect } from 'vitest'
import AlertSpotlightCard, { describeAlert } from './AlertSpotlightCard'
import { setAlertSpotlight, getAlertSpotlight } from '../../lib/alertSpotlight'
import { CREATE_EVENT } from '../../alerts2/popBus'

const ARMED = { id: 'a1', sym: 'NVDA', target_price: 140, direction: 'above', is_active: 1, alert_type: 'price', drawing_id: null }
const MOVE = { id: 'm1', sym: 'NVDA', target_price: 5, direction: 'above', is_active: 1, alert_type: 'pct_move', drawing_id: null }
let rows
let opened

const onCreate = (e) => opened.push(e.detail)
beforeEach(() => {
  rows = [ARMED, MOVE]
  opened = []
  window.addEventListener(CREATE_EVENT, onCreate)
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } }))
})
afterEach(() => { cleanup(); setAlertSpotlight(null); window.removeEventListener(CREATE_EVENT, onCreate); delete globalThis.fetch })

const ui = (props = {}) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><AlertSpotlightCard {...props} /></SWRConfig>)

test('nothing in the spotlight: no card, no request', () => {
  ui()
  expect(screen.queryByTestId('alert-spotlight-card')).toBeNull()
  expect(globalThis.fetch).not.toHaveBeenCalled()
})

test('a found alert opens in the alert window and the spotlight is done', async () => {
  act(() => setAlertSpotlight({ id: 'a1', sym: 'NVDA' }))
  ui()
  await waitFor(() => expect(opened).toHaveLength(1))
  expect(opened[0].edit).toMatchObject({ id: 'a1', sym: 'NVDA' })
  expect(getAlertSpotlight()).toBeNull()
  expect(screen.queryByTestId('alert-spotlight-card')).toBeNull()
  // it read the full list: a % move alert set on a phone opens the same way
  expect(String(globalThis.fetch.mock.calls[0][0])).toBe('/api/watchlist-alerts?active_only=false&include_moves=true')
})

test('a link with no symbol: the alert names it, and the chart follows', async () => {
  const setGroupSym = vi.fn()
  act(() => setAlertSpotlight({ id: 'm1' }))
  ui({ setGroupSym })
  await waitFor(() => expect(opened).toHaveLength(1))
  // (the review of #6671, finding 6: the write is made from an effect and says so)
  expect(setGroupSym).toHaveBeenCalledWith('A', 'NVDA', { fromEffect: true })
})

test('an alert that is gone says so, and Escape closes the card', async () => {
  act(() => setAlertSpotlight({ id: 'nope', sym: 'NVDA' }))
  ui()
  await screen.findByText('This alert was deleted, or it is on another account.')
  expect(opened).toHaveLength(0)
  act(() => { screen.getByTestId('alert-spotlight-card').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  await waitFor(() => expect(screen.queryByTestId('alert-spotlight-card')).toBeNull())
})

test('describeAlert: a sloped line never hands a flat level to the chart', () => {
  expect(describeAlert({ ...ARMED, alert_type: 'trendline' })).toMatchObject({ sloped: true, bound: true })
  expect(describeAlert(null)).toBeNull()
})
