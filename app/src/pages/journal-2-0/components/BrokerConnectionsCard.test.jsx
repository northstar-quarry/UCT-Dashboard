import { render, screen, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import BrokerConnectionsCard from './BrokerConnectionsCard'

let mockIsPaid = true
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({ isPaid: mockIsPaid, startCheckout: vi.fn() }),
}))
vi.mock('../hooks/useBrokerWarming', () => ({
  default: () => ({ warming: false, broker: null }),
}))

const STATUS = {
  connected: true,
  snaptradeConfigured: true,
  accounts: [],
  dupFlagsPending: 0,
}

function mockFetch(routes) {
  global.fetch = vi.fn(async (url) => {
    for (const [match, resp] of routes) {
      if (String(url).includes(match)) {
        return {
          ok: resp.ok !== false,
          status: resp.status || (resp.ok === false ? 500 : 200),
          json: async () => resp.body ?? {},
        }
      }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  })
}

describe('BrokerConnectionsCard — Webull incident regressions (2026-07-15)', () => {
  afterEach(() => {
    window.history.replaceState({}, '', '/settings')
    vi.restoreAllMocks()
  })

  it('sends the portal back to the CONNECTIONS section (the return handler only mounts there)', async () => {
    const { fireEvent } = await import('@testing-library/react')
    mockFetch([
      ['/api/j2/broker/status', { body: { ...STATUS, connected: false } }],
      ['/api/j2/broker/connect', { body: { redirectUri: 'https://app.snaptrade.com/x' } }],
    ])
    render(<BrokerConnectionsCard />)
    fireEvent.click(await screen.findByText('Connect a brokerage'))
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByText('Continue to broker login'))
    await vi.waitFor(() => {
      const call = global.fetch.mock.calls.find(c => String(c[0]).includes('/connect'))
      expect(call).toBeTruthy()
      const body = JSON.parse(call[1].body)
      expect(body.customRedirect).toContain('section=connections')
      expect(body.customRedirect).toContain('broker=connected')
    })
  })

  it('self-heals connected-but-zero-accounts by importing accounts on sight', async () => {
    // James's exact stranded state: SnapTrade connection exists, our side has
    // no mapped accounts, and no ?broker=connected param remains.
    mockFetch([
      ['/api/j2/broker/accounts/refresh', { body: { accounts: [] } }],
      ['/api/j2/broker/status', { body: STATUS }],
    ])
    render(<BrokerConnectionsCard />)
    await vi.waitFor(() => {
      const called = global.fetch.mock.calls.some(c =>
        String(c[0]).includes('/accounts/refresh'))
      expect(called).toBe(true)
    })
  })
})

describe('BrokerConnectionsCard — portal return path', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/settings?broker=connected')
  })
  afterEach(() => {
    window.history.replaceState({}, '', '/settings')
    vi.restoreAllMocks()
  })

  it('surfaces an accounts/refresh failure instead of swallowing it', async () => {
    mockFetch([
      ['/api/j2/broker/accounts/refresh', { ok: false, status: 409, body: { detail: 'Connection expired — please reconnect.' } }],
      ['/api/j2/broker/status', { body: STATUS }],
    ])
    render(<BrokerConnectionsCard />)
    expect(await screen.findByText(/connection expired/i)).toBeInTheDocument()
  })

  it('surfaces a first-sync failure instead of swallowing it', async () => {
    mockFetch([
      ['/api/j2/broker/accounts/refresh', { body: { accounts: [] } }],
      ['/api/j2/broker/sync', { ok: false, status: 502, body: { detail: 'Brokerage service rejected the request.' } }],
      ['/api/j2/broker/status', { body: STATUS }],
    ])
    render(<BrokerConnectionsCard />)
    expect(await screen.findByText(/rejected the request/i)).toBeInTheDocument()
  })
})

describe('BrokerConnectionsCard — account nicknames (2026-07-17)', () => {
  afterEach(() => {
    window.history.replaceState({}, '', '/settings')
    vi.restoreAllMocks()
  })

  const ACCT = {
    id: 'ba1', j2AccountId: 'j2-1', brokerageName: 'Schwab',
    accountNumberMasked: '••728', accountName: 'Schwab ••728',
    status: 'active', syncEnabled: true, lastSyncAt: null, warming: false,
  }

  it('renders the nickname and saves a rename via PUT /api/j2/accounts/{id}', async () => {
    const { fireEvent } = await import('@testing-library/react')
    mockFetch([
      ['/api/j2/broker/status', { body: { ...STATUS, accounts: [ACCT] } }],
      ['/api/j2/accounts/j2-1', { body: {} }],
    ])
    render(<BrokerConnectionsCard />)
    expect(await screen.findByText('Schwab ••728')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /rename schwab/i }))
    const input = screen.getByLabelText('Account nickname')
    fireEvent.change(input, { target: { value: 'Day Trading' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await vi.waitFor(() => {
      const call = global.fetch.mock.calls.find(c =>
        String(c[0]).includes('/api/j2/accounts/j2-1'))
      expect(call).toBeTruthy()
      expect(call[1].method).toBe('PUT')
      expect(JSON.parse(call[1].body)).toEqual({ name: 'Day Trading' })
    })
  })

  it('shows a custom nickname with the broker identity in the meta line', async () => {
    mockFetch([
      ['/api/j2/broker/status', {
        body: { ...STATUS, accounts: [{ ...ACCT, accountName: 'Longs Book' }] },
      }],
    ])
    render(<BrokerConnectionsCard />)
    expect(await screen.findByText('Longs Book')).toBeInTheDocument()
    expect(screen.getByText(/Schwab ••728/)).toBeInTheDocument()
  })
})

describe('BrokerConnectionsCard — connection removed at the broker (2026-07-28)', () => {
  afterEach(() => {
    window.history.replaceState({}, '', '/settings')
    vi.restoreAllMocks()
  })

  const REMOVED = {
    id: 'ba9', j2AccountId: 'j2-9', brokerageName: 'Robinhood',
    accountNumberMasked: '••2364', status: 'disabled', syncEnabled: false,
    lastSyncAt: '2026-07-25T07:40:23Z', warming: false,
    lastError: 'Connection removed at SnapTrade (CONNECTION_DELETED)',
  }

  it('says the connection was removed instead of "Synced 3d ago"', async () => {
    mockFetch([['/api/j2/broker/status', { body: { ...STATUS, accounts: [REMOVED] } }]])
    render(<BrokerConnectionsCard />)

    expect(await screen.findByText(/connection removed/i)).toBeInTheDocument()
    // The misleading part: a dead connection must never read as freshly synced.
    expect(screen.queryByText(/Synced\s/i)).not.toBeInTheDocument()
  })

  it('offers Reconnect rather than a sync toggle for a removed connection', async () => {
    mockFetch([['/api/j2/broker/status', { body: { ...STATUS, accounts: [REMOVED] } }]])
    render(<BrokerConnectionsCard />)

    expect(await screen.findByRole('button', { name: /reconnect/i })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })
})

// Owner decision 2026-12-22 (App Store 3.1.1 / 3.1.3(b)): in the phone apps a locked feature is not drawn at all; the
// website keeps its "premium feature" card.
describe('BrokerConnectionsCard without access', () => {
  afterEach(() => { mockIsPaid = true; delete window.uctNative })

  it('the phone apps: no card, no "premium feature", no upgrade', async () => {
    mockIsPaid = false
    mockFetch([['/api/j2/broker/status', { body: { ...STATUS, connected: false } }]])
    window.uctNative = { platform: 'android', bridgeVersion: 3, capabilities: [], billingMode: 'none' }
    const { container } = render(<BrokerConnectionsCard />)
    await waitFor(() => expect(container.textContent).not.toMatch(/Loading/))
    expect(container.textContent).toBe('')
  })

  it('the website: the premium card', async () => {
    mockIsPaid = false
    mockFetch([['/api/j2/broker/status', { body: { ...STATUS, connected: false } }]])
    render(<BrokerConnectionsCard />)
    expect(await screen.findByText(/premium feature/i)).toBeInTheDocument()
  })
})

describe('BrokerConnectionsCard — Disconnect asks in the page, never window.confirm (2026-12-23)', () => {
  const ACCT = { ...STATUS, accounts: [{ id: 'a1', name: 'Main', brokerage: 'Schwab', lastSyncAt: null }] }
  afterEach(() => { vi.restoreAllMocks() })

  async function openDialog() {
    const { fireEvent } = await import('@testing-library/react')
    mockFetch([['/api/j2/broker/status', { body: ACCT }]])
    const nativeConfirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<BrokerConnectionsCard />)
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
    const dialog = await screen.findByRole('dialog', { name: 'Disconnect all brokerages?' })
    return { fireEvent, dialog, nativeConfirm }
  }
  const deletes = () => global.fetch.mock.calls.filter((c) => c[1]?.method === 'DELETE')

  it('opens ConfirmModal; Cancel sends nothing', async () => {
    const { fireEvent, dialog, nativeConfirm } = await openDialog()
    expect(nativeConfirm).not.toHaveBeenCalled()
    expect(deletes()).toHaveLength(0)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(deletes()).toHaveLength(0)
  })

  it('Disconnect keeps imported trades by default; the unticked box opts into the purge', async () => {
    const { fireEvent, dialog } = await openDialog()
    const box = within(dialog).getByRole('checkbox')
    expect(box.checked).toBe(false)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }))
    await waitFor(() => expect(deletes()).toHaveLength(1))
    expect(JSON.parse(deletes()[0][1].body)).toEqual({ purgeTrades: false })
  })

  it('ticking "also delete" sends purgeTrades: true', async () => {
    const { fireEvent, dialog } = await openDialog()
    fireEvent.click(within(dialog).getByRole('checkbox'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect and delete' }))
    await waitFor(() => expect(deletes()).toHaveLength(1))
    expect(JSON.parse(deletes()[0][1].body)).toEqual({ purgeTrades: true })
  })
})
