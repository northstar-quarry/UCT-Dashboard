import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import NotificationKindsCard, { KINDS_URL } from './NotificationKindsCard'
import * as appToast from '../../lib/appToast'

// Lane E2: the phone app's per-kind switches, on the website and the desktop app. A fake server holding ONE set of
// rows (the server's `app_push_prefs`); nothing here reaches the network.

const KINDS = [
  { id: 'price_alerts', label: 'Price alerts', on: true },
  { id: 'morning_wire', label: 'Morning Wire published', on: true },
  { id: 'uct20', label: 'UCT 20 changes', on: true },
  { id: 'community', label: 'Community replies and mentions', on: false },
]

let server
let calls

function makeServer({ getStatus = 200, putStatus = 200, kinds = KINDS } = {}) {
  const rows = kinds.map((k) => ({ ...k }))
  return {
    rows,
    getStatus,
    putStatus,
    async fetch(url, opts = {}) {
      calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : undefined })
      if (url !== KINDS_URL) return { ok: false, status: 404, json: async () => ({}) }
      if ((opts.method || 'GET') === 'GET') {
        return { ok: this.getStatus === 200, status: this.getStatus, json: async () => ({ kinds: rows.map((r) => ({ ...r })) }) }
      }
      if (this.putStatus !== 200) return { ok: false, status: this.putStatus, json: async () => ({}) }
      const patch = JSON.parse(opts.body).categories
      for (const r of rows) if (r.id in patch) r.on = patch[r.id]
      return { ok: true, status: 200, json: async () => ({ kinds: rows.map((r) => ({ ...r })) }) }
    },
  }
}

beforeEach(() => {
  calls = []
  server = makeServer()
  vi.stubGlobal('fetch', vi.fn((u, o) => server.fetch(u, o)))
  delete window.uctNative
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete window.uctNative
})

describe('Settings > Notifications > Which notifications (web and desktop)', () => {
  it('draws one switch per kind the server offers, in its order, with its state', async () => {
    render(<NotificationKindsCard />)
    await screen.findByTestId('notify-kinds')
    for (const k of KINDS) {
      expect(screen.getByRole('checkbox', { name: k.label }).getAttribute('aria-checked')).toBe(String(k.on))
    }
    expect(screen.getAllByRole('checkbox').map((b) => b.textContent)).toEqual(KINDS.map((k) => k.label))
  })

  it('a kind the server does not offer (its sender switched off) has no switch', async () => {
    server = makeServer({ kinds: KINDS.filter((k) => k.id !== 'community') })
    render(<NotificationKindsCard />)
    await screen.findByTestId('notify-kinds')
    expect(screen.queryByRole('checkbox', { name: /Community/ })).toBeNull()
  })

  it('a switch writes the one server row and shows what the server answered', async () => {
    render(<NotificationKindsCard />)
    await screen.findByTestId('notify-kinds')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Community replies and mentions' }))
    await waitFor(() => expect(server.rows.find((r) => r.id === 'community').on).toBe(true))
    const put = calls.find((c) => c.method === 'PUT')
    expect(put.body).toEqual({ categories: { community: true } })
  })

  it('a failed save puts the switch back and says so in the app toast', async () => {
    const toast = vi.spyOn(appToast, 'showAppToast')
    server = makeServer({ putStatus: 500 })
    render(<NotificationKindsCard />)
    await screen.findByTestId('notify-kinds')
    const box = () => screen.getByRole('checkbox', { name: 'UCT 20 changes' })
    const before = box().getAttribute('aria-checked')
    fireEvent.click(box())
    await waitFor(() => expect(toast).toHaveBeenCalled())
    expect(toast.mock.calls[0][0]).toMatch(/could not be saved/)
    await waitFor(() => expect(box().getAttribute('aria-checked')).toBe(before))
    expect(server.rows.find((r) => r.id === 'uct20').on).toBe(true)
  })

  it('a failed read shows the error block with Retry, and Retry loads the switches', async () => {
    server = makeServer({ getStatus: 503 })
    render(<NotificationKindsCard />)
    const err = await screen.findByTestId('notify-kinds-error')
    expect(err.getAttribute('role')).toBe('alert')
    server.getStatus = 200
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByTestId('notify-kinds')
  })

  it('a member without a paid plan sees nothing (402)', async () => {
    server = makeServer({ getStatus: 402 })
    const { container } = render(<NotificationKindsCard />)
    await waitFor(() => expect(calls.length).toBe(1))
    await Promise.resolve()
    expect(container.innerHTML).toBe('')
  })

  it('inside the phone app it draws nothing and asks nothing (the app carries these switches)', async () => {
    window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: ['native-push'], billingMode: 'none' }
    const { container } = render(<NotificationKindsCard />)
    await Promise.resolve()
    expect(container.innerHTML).toBe('')
    expect(calls).toEqual([])
  })
})
