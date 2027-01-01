// The Alerts widget (Alerts v2, 2026-12-28; v1 removed): reads every kind, says each alert in the phone sheet's words,
// opens Create and Edit in the centered window, pauses, renews, deletes only when asked twice, and a frozen capture
// reads its own rows.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import { SWRConfig, mutate as globalMutate } from 'swr'

vi.mock('../../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }))
vi.mock('../../../hooks/useLivePrices', () => ({ default: () => ({ prices: { NVDA: { price: 180 }, AMD: { price: 149 } } }) }))
vi.mock('../WorkspaceContext', () => ({ useWorkspace: () => ({ setGroupSym: groupSym }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, updatePref: () => {}, setPref: () => {}, setPrefMerged: () => {} }) }))
vi.mock('../../../hooks/usePlacedTheme', () => ({ default: () => null }))

const groupSym = vi.fn()
import AlertsWidget from './AlertsWidget'
import { createPriceAlert, ALERTS_WIDGET_KEY, ALL_ALERTS_KEY } from '../../../hooks/useWatchlistAlerts'
import { ALERTS_URL } from './captures/alertsCapture'
import { CREATE_EVENT } from '../../../alerts2/popBus'

const answer = (status, body) => ({ ok: status < 400, status, json: async () => body })
const MOVE = { id: 'm1', sym: 'NVDA', target_price: 5, direction: 'above', is_active: 1, alert_type: 'pct_move', repeat: 1, expires_at: '2099-12-29T12:00:00Z', created_at: '2026-12-20T10:00:00Z' }
const PRICE = { id: 'p1', sym: 'AMD', target_price: 150, direction: 'below', is_active: 1, alert_type: 'price', created_at: '2026-12-20T10:00:00Z', note: 'from the base' }
const LINE = { id: 'l1', sym: 'AMD', target_price: 151, direction: 'above', is_active: 1, alert_type: 'line', drawing_id: 'd1', created_at: '2026-12-20T10:00:00Z' }
const IND = { id: 9, sym: 'TSLA', indicator: 'rsi', condition: 'crosses_above', threshold: 70, tf: '1D', active: true, state: 'armed', created_at: 1 }
let rows, posts, gets, deletes, opened
const onCreate = (e) => opened.push(e.detail)
beforeEach(() => {
  rows = [MOVE, PRICE, LINE]
  posts = []; gets = []; deletes = []; opened = []
  window.addEventListener(CREATE_EVENT, onCreate)
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const u = String(url)
    if (u.startsWith('/api/indicator-alerts/catalog')) return answer(200, { catalog: [] })
    if (u.startsWith('/api/indicator-alerts')) return answer(200, { alerts: [IND] })
    if (init?.method === 'POST') { const b = init.body ? JSON.parse(init.body) : {}; posts.push({ url: u, ...b }); return answer(200, { id: 'n1', is_active: 1, ...b }) }
    if (init?.method === 'DELETE') { deletes.push(u); rows = rows.filter((r) => !u.endsWith(r.id)); return answer(200, { ok: true }) }
    gets.push(u)
    return answer(200, rows)
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); groupSym.mockReset(); window.removeEventListener(CREATE_EVENT, onCreate) })

const mount = () => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><AlertsWidget color="A" /></SWRConfig>)

describe('the Alerts widget', () => {
  it('reads the full list and says each alert in the phone sheet\'s words, with its note', async () => {
    mount()
    await screen.findByText('+5% on the day')
    expect(gets[0]).toBe('/api/watchlist-alerts?active_only=false&include_moves=true')
    // one key: the widget, its Send to Journal, the Notebook's /alerts insert, /alerts and the alert window
    expect(ALERTS_URL).toBe(ALL_ALERTS_KEY)
    expect(screen.getByText('Crosses below 150.00')).toBeTruthy()
    expect(screen.getByText(/“from the base”/)).toBeTruthy()
  })

  it('Create alert opens the centered window; a row\'s Edit opens it on that row and puts the linked chart on it; a line alert has no Edit', async () => {
    mount()
    await screen.findByText('+5% on the day')
    fireEvent.click(screen.getByTestId('widget-create-alert'))
    expect(opened).toEqual([{}])
    expect(screen.getAllByTestId('alert-row-edit')).toHaveLength(2)   // the move and the price alert, not the line
    fireEvent.click(screen.getByRole('button', { name: 'Edit the NVDA alert' }))
    expect(opened[1].edit).toMatchObject({ id: 'm1', sym: 'NVDA' })
    expect(groupSym).toHaveBeenCalledWith('A', 'NVDA')
  })

  it('Pause sends the pause; Delete asks first, then deletes', async () => {
    mount()
    await screen.findByText('+5% on the day')
    fireEvent.click(screen.getAllByRole('button', { name: 'Pause the AMD alert' })[0])   // the price alert (the line one is second)
    await waitFor(() => expect(posts.some((p) => p.url === '/api/watchlist-alerts/p1/pause' && p.paused === true)).toBe(true))
    const del = screen.getAllByTestId('alert-row-delete')[0]
    fireEvent.click(del)
    expect(deletes).toEqual([])
    fireEvent.click(screen.getByTestId('alert-row-delete-confirm'))
    await waitFor(() => expect(deletes).toHaveLength(1))
  })

  it('lists the member\'s indicator alerts in Active', async () => {
    mount()
    const row = await screen.findByTestId('alert-row-indicator')
    expect(row.textContent).toContain('TSLA')
    expect(row.textContent).toContain('70 · 1D')
    expect(screen.getByRole('tab', { name: /Active/ }).textContent).toBe('Active4')   // 3 price-kind rows + 1 indicator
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
  it('lists an expired alert under Expired (not Triggered) with Renew, which sets it again and clears it', async () => {
    rows = [EXP, PRICE]
    mount()
    await screen.findByText('Crosses below 150.00')
    fireEvent.click(screen.getByRole('tab', { name: /Expired/ }))
    await screen.findByText(/^Expired Dec 1(, 2026)?$/)          // (the year is named once it is not this one)
    fireEvent.click(screen.getByRole('button', { name: 'Renew the NVDA alert' }))
    await waitFor(() => expect(deletes).toEqual(['/api/watchlist-alerts/e1']))
    const { expires_at, url, ...rest } = posts[0]
    expect(url).toBe('/api/watchlist-alerts')
    expect(rest).toEqual({ sym: 'NVDA', target_price: 5, direction: 'below', alert_type: 'pct_move' })
    expect(Date.parse(expires_at)).toBeGreaterThan(Date.now())
  })

  it('a frozen capture reads its own rows, never today\'s clock: an armed row stays armed, and nothing is fetched', async () => {
    const armedThen = { ...PRICE, expires_at: '2020-01-01T00:00:00Z', levelAtCapture: 150, priceAtCapture: 149 }
    render(<SWRConfig value={{ provider: () => new Map() }}><AlertsWidget frozenAlerts={[armedThen]} readOnly /></SWRConfig>)
    await screen.findByText('Crosses below 150.00')
    expect(screen.getByRole('img', { name: 'Waiting' })).toBeTruthy()
    await act(() => new Promise((r) => setTimeout(r, 20)))
    expect(gets).toEqual([])
    expect(screen.queryByTestId('alert-row-delete')).toBeNull()
  })
})
