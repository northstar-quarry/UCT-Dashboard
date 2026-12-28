// Lane R1 (2026-12-22): the Alerts widget offers what the phone sheet offers — Price or % move today, once or every
// time, an expiry — reads every kind, says each alert's options, and opens an armed alert in the chart's alert card.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { SWRConfig, mutate as globalMutate } from 'swr'

vi.mock('../../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }))
vi.mock('../../../hooks/useLivePrices', () => ({ default: () => ({ prices: { NVDA: { price: 180 }, AMD: { price: 149 } } }) }))
vi.mock('../WorkspaceContext', () => ({ useWorkspace: () => ({ setGroupSym: groupSym }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, updatePref: () => {} }) }))
vi.mock('../../../hooks/usePlacedTheme', () => ({ default: () => null }))

const groupSym = vi.fn()
import AlertsWidget from './AlertsWidget'
import { createPriceAlert, ALERTS_WIDGET_KEY, ALL_ALERTS_KEY } from '../../../hooks/useWatchlistAlerts'
import { getAlertSpotlight, setAlertSpotlight } from '../../../lib/alertSpotlight'
import { expiryFor } from '../../../lib/alertKinds'
import { ALERTS_URL } from './captures/alertsCapture'

const answer = (status, body) => ({ ok: status < 400, status, json: async () => body })
const MOVE = { id: 'm1', sym: 'NVDA', target_price: 5, direction: 'above', is_active: 1, alert_type: 'pct_move', repeat: 1, expires_at: '2026-12-29T12:00:00Z', created_at: '2026-12-20T10:00:00Z' }
const PRICE = { id: 'p1', sym: 'AMD', target_price: 150, direction: 'below', is_active: 1, alert_type: 'price', created_at: '2026-12-20T10:00:00Z' }
const LINE = { id: 'l1', sym: 'AMD', target_price: 151, direction: 'above', is_active: 1, alert_type: 'line', drawing_id: 'd1', created_at: '2026-12-20T10:00:00Z' }
let rows, posts, gets
beforeEach(() => {
  rows = [MOVE, PRICE, LINE]
  posts = []
  gets = []
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (init?.method === 'POST') { const b = JSON.parse(init.body); posts.push(b); return answer(200, { id: 'n1', is_active: 1, ...b }) }
    gets.push(String(url))
    return answer(200, rows)
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); setAlertSpotlight(null); groupSym.mockReset() })

const mount = () => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><AlertsWidget color="A" /></SWRConfig>)

describe('the Alerts widget, every kind', () => {
  it('reads the full list and says a move alert in the phone sheet\'s words, with no price-vs-level status', async () => {
    mount()
    await screen.findByText('+5% on the day')
    expect(gets[0]).toBe('/api/watchlist-alerts?active_only=false&include_moves=true')
    // one key: the widget, its Send to Journal, the Notebook's /alerts insert, /alerts and the chart's card
    expect(ALERTS_URL).toBe(ALL_ALERTS_KEY)
    expect(screen.getAllByTestId('alert-row-tags').map((n) => n.textContent)).toEqual([' · every time · until Dec 29'])
    // the price row keeps its status; the move row has none (its level is a percent)
    expect(screen.getAllByText(/^Price (above|below)$/)).toHaveLength(2)
  })

  it('a plain quick-add is the old body; % move + every time + 1 week rides on one POST', async () => {
    mount()
    await screen.findByText('+5% on the day')
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'nvda' } })
    fireEvent.change(screen.getByLabelText('Price'), { target: { value: '190' } })
    fireEvent.click(screen.getByRole('button', { name: /^set$/i }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toEqual({ sym: 'NVDA', target_price: 190, direction: 'above' })

    fireEvent.change(screen.getByLabelText('Alert kind'), { target: { value: 'pct_move' } })
    expect(screen.getByRole('button', { name: 'Up' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Down' }))
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'NVDA' } })
    fireEvent.change(screen.getByLabelText('Move in percent'), { target: { value: '3' } })
    fireEvent.change(screen.getByLabelText('Goes off'), { target: { value: 'every' } })
    fireEvent.change(screen.getByLabelText('Expires'), { target: { value: 'week' } })
    fireEvent.click(screen.getByRole('button', { name: /^set$/i }))
    await waitFor(() => expect(posts).toHaveLength(2))
    const { expires_at, ...rest } = posts[1]
    expect(rest).toEqual({ sym: 'NVDA', target_price: 3, direction: 'below', alert_type: 'pct_move', repeat: true })
    expect(Math.abs(Date.parse(expires_at) - Date.parse(expiryFor('week')))).toBeLessThan(60_000)
  })

  it('a drop of 100% or more cannot be set', async () => {
    mount()
    await screen.findByText('+5% on the day')
    fireEvent.change(screen.getByLabelText('Alert kind'), { target: { value: 'pct_move' } })
    fireEvent.click(screen.getByRole('button', { name: 'Down' }))
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'NVDA' } })
    fireEvent.change(screen.getByLabelText('Move in percent'), { target: { value: '100' } })
    expect(screen.getByRole('button', { name: /^set$/i }).disabled).toBe(true)
  })

  it('an armed alert\'s pencil opens it in the chart\'s alert card and puts the linked chart on it; a line alert has none', async () => {
    mount()
    await screen.findByText('+5% on the day')
    expect(screen.getAllByTestId('alert-row-edit')).toHaveLength(2)   // the move and the price alert, not the line
    fireEvent.click(screen.getByRole('button', { name: 'Edit the NVDA alert' }))
    expect(getAlertSpotlight()).toMatchObject({ id: 'm1', sym: 'NVDA' })
    expect(groupSym).toHaveBeenCalledWith('A', 'NVDA', { byPress: 'click' })   // (the pencil's click says it is a press)
  })
})

describe('createPriceAlert: a new row lands at once where it can be read', () => {
  it('a move row goes to the full list only (older readers take every plain-list row as a price); a price row to both', async () => {
    await globalMutate(ALERTS_WIDGET_KEY, [], { revalidate: false })
    await globalMutate(ALL_ALERTS_KEY, [], { revalidate: false })
    const read = async (k) => ((await globalMutate(k, (c) => c, { revalidate: false })) || []).map((r) => r.id)
    rows = []
    fetch.mockImplementation(async (url, init) => answer(200, { id: JSON.parse(init.body).alert_type ? 'move' : 'px', ...JSON.parse(init.body) }))
    await createPriceAlert({ sym: 'NVDA', target_price: 5, direction: 'above', alert_type: 'pct_move' })
    expect(await read(ALERTS_WIDGET_KEY)).toEqual([])
    expect(await read(ALL_ALERTS_KEY)).toEqual(['move'])
    await createPriceAlert({ sym: 'NVDA', target_price: 190, direction: 'above' })
    expect(await read(ALERTS_WIDGET_KEY)).toEqual(['px'])
    expect(await read(ALL_ALERTS_KEY)).toEqual(['px', 'move'])
  })
})

describe('the Alerts widget, expired alerts (Lane R1 #2)', () => {
  const EXP = { id: 'e1', sym: 'NVDA', target_price: 5, direction: 'below', is_active: 0, triggered_at: null, alert_type: 'pct_move', created_at: '2026-12-01T10:00:00Z', expires_at: '2026-12-01T23:59:59Z' }
  it('lists an expired alert as expired (not "triggered") with Renew, which sets it again and clears it', async () => {
    rows = [EXP, PRICE]
    const deletes = []
    fetch.mockImplementation(async (url, init) => {
      if (init?.method === 'POST') { const b = JSON.parse(init.body); posts.push(b); return answer(200, { id: 'n1', is_active: 1, ...b }) }
      if (init?.method === 'DELETE') { deletes.push(String(url)); rows = rows.filter((r) => !String(url).endsWith(r.id)); return answer(200, { ok: true }) }
      return answer(200, rows)
    })
    mount()
    await screen.findByText('Expired · 1')
    expect(screen.queryByText('Recently triggered')).toBeNull()
    expect(screen.getByText('Expired Dec 1 before it went off')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Renew the NVDA alert' }))
    await waitFor(() => expect(deletes).toEqual(['/api/watchlist-alerts/e1']))
    const { expires_at, ...rest } = posts[0]
    expect(rest).toEqual({ sym: 'NVDA', target_price: 5, direction: 'below', alert_type: 'pct_move' })
    expect(Date.parse(expires_at)).toBeGreaterThan(Date.now())
  })

  it('a frozen capture reads its own rows, never today\'s clock: an armed row stays armed', async () => {
    const armedThen = { ...PRICE, expires_at: '2020-01-01T00:00:00Z', levelAtCapture: 150, priceAtCapture: 149 }
    render(<SWRConfig value={{ provider: () => new Map() }}><AlertsWidget frozenAlerts={[armedThen]} readOnly /></SWRConfig>)
    await screen.findByText('Live Alerts · 1')
    expect(screen.queryByText(/Expired/)).toBeNull()
  })
})
