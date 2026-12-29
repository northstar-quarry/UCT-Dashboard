// (2026-12-12) A surface says "Alert set" only after the server accepted the alert, and shows the server's reason otherwise.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { SWRConfig } from 'swr'

vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }))
vi.mock('../hooks/useLivePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../pages/charts/WorkspaceContext', () => ({ useWorkspace: () => ({}) }))
vi.mock('../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, updatePref: () => {}, setPref: () => {}, setPrefMerged: () => {} }) }))
vi.mock('../hooks/usePlacedTheme', () => ({ default: () => null }))

import { alertRefusal } from './priceAlert'
import useWatchlistAlerts, { createPriceAlert } from '../hooks/useWatchlistAlerts'
import AlertsWidget from '../pages/charts/widgets/AlertsWidget'
import CreateAlertHost from '../alerts2/CreateAlertHost'
import { openCreateAlert } from '../alerts2/popBus'
import { act } from '@testing-library/react'

const WHY = "This alert can't be checked: UCT has no live price for an index (SPX). You can set it on SPY instead."
const answer = (status, body) => ({ ok: status < 400, status, json: async () => body })
let post
beforeEach(() => {
  post = vi.fn(async () => answer(400, { detail: WHY }))
  vi.stubGlobal('fetch', vi.fn((url, init) => (init?.method === 'POST' ? post(url, init) : Promise.resolve(answer(200, [])))))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('createPriceAlert — the server answer, as a value', () => {
  it('an accepted alert', async () => {
    post.mockResolvedValue(answer(200, { id: 'a1', sym: 'SPY' }))
    expect(await createPriceAlert({ sym: 'SPY' })).toEqual({ ok: true, alert: { id: 'a1', sym: 'SPY' } })
  })
  it("a refusal is the server's own sentence", async () => {
    expect(await createPriceAlert({ sym: 'SPX' })).toEqual({ ok: false, error: WHY })
    expect(alertRefusal(await createPriceAlert({ sym: 'SPX' }))).toBe(WHY)
  })
  it('no reason, and no answer, are both a refusal in words', async () => {
    post.mockResolvedValue(answer(500, null))
    expect((await createPriceAlert({})).error).toContain('500')
    post.mockRejectedValue(new TypeError('x'))
    expect((await createPriceAlert({})).error).toContain('could not reach the server')
  })
  it('an accepted alert whose body cannot be read is still accepted', async () => {
    post.mockResolvedValue({ ok: true, status: 200, json: async () => { throw new Error('x') } })
    expect(await createPriceAlert({})).toEqual({ ok: true, alert: null })
  })
})

it('the hook hands every caller that answer', async () => {
  let hook
  function Probe() { hook = useWatchlistAlerts(); return null }
  render(<Probe />)
  expect(await hook.createAlert('SPX', 5000, 'above')).toEqual({ ok: false, error: WHY })
  expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({ sym: 'SPX', target_price: 5000, direction: 'above' })
})

describe('the Create alert window (Alerts v2: where the widget adds an alert)', () => {
  const add = (sym, price) => {
    fireEvent.change(screen.getByPlaceholderText('Ticker'), { target: { value: sym } })
    fireEvent.change(screen.getByPlaceholderText('e.g. 150.00'), { target: { value: price } })
    fireEvent.click(screen.getByTestId('create-alert-submit'))
  }
  it('shows the reason and keeps what was typed; an accepted one says set and clears the level', async () => {
    render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><CreateAlertHost /></SWRConfig>)
    act(() => openCreateAlert())
    add('SPX', '5000')
    expect((await screen.findByRole('alert')).textContent).toBe(WHY)
    expect(screen.getByPlaceholderText('Ticker').value).toBe('SPX')
    post.mockResolvedValue(answer(200, { id: 'a1', sym: 'SPY' }))
    add('SPY', '600')
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    // The refusal clears as soon as the fields change, before the save answers: wait for the save's own message.
    expect((await screen.findByRole('status')).textContent).toBe('Alert set: SPY crosses above 600.')
    expect(screen.getByPlaceholderText('e.g. 150.00').value).toBe('')
  })
})

describe('the Alerts widget', () => {
  const mount = () => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><AlertsWidget /></SWRConfig>)
  it('an alert that can never be checked says so in the list; the others say nothing', async () => {
    const row = (id, sym, check_note) => ({ id, sym, check_note, target_price: 1, direction: 'above', is_active: 1, created_at: '2026-12-01T00:00:00Z' })
    fetch.mockImplementation(async () => answer(200, [row('1', 'SPX', WHY), row('2', 'AAPL', null)]))
    mount()
    await screen.findByText('AAPL')
    expect(screen.getAllByTestId('alert-check-note').map((n) => n.textContent)).toEqual([WHY])
  })
})

// ── every surface, by its source: nobody posts beside the one writer, and "set" follows the answer ──
const SRC = resolve(__dirname, '..')
function* files(dir) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) { if (!/__tests__|[\\/]qa$/.test(p)) yield* files(p) } else if (/\.(js|jsx)$/.test(n) && !/\.test\./.test(n)) yield p
  }
}
it('no surface posts a price alert by itself, and every caller reads the answer', () => {
  const posts = []
  const callers = []
  for (const p of files(SRC)) {
    const s = readFileSync(p, 'utf8')
    if (!/watchlist-alerts|create(Price)?Alert/.test(s)) continue
    const name = p.slice(SRC.length + 1).replace(/\\/g, '/')
    if (name === 'hooks/useWatchlistAlerts.js') continue       // the writer itself
    if (/fetch\(\s*'\/api\/watchlist-alerts'\s*,|postJson\(\s*'\/api\/watchlist-alerts'/.test(s)) posts.push(name)
    if (/\bcreateAlert\s*\(|createPriceAlert\s*\(/.test(s.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''))) callers.push([name, /alertRefusal\(/.test(s)])
  }
  // AiSearchWidget shows the server's detail in its own error state, and has since before this file
  expect(posts).toEqual(['pages/charts/widgets/AiSearchWidget.jsx'])
  expect(callers.filter(([, reads]) => !reads).map(([n]) => n)).toEqual([])
  expect(callers.length).toBeGreaterThanOrEqual(11)
}, 60000)
