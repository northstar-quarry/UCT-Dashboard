import { act, render, screen, waitFor, within, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { SWRConfig } from 'swr'
import BrokerConnectionsCard from './BrokerConnectionsCard'

let mockIsPaid = true
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({ isPaid: mockIsPaid, startCheckout: vi.fn() }),
}))
let mockPolls = false      // true: the real hook, which asks for the state every 25 seconds
afterEach(() => { mockPolls = false; vi.useRealTimers() })
vi.mock('../hooks/useBrokerWarming', async (original) => {
  const real = (await original()).default
  return { default: () => (mockPolls ? real() : { warming: false, broker: null }) }
})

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
    mockFetch([
      ['/api/j2/broker/status', { body: { ...STATUS, connected: false } }],
      ['/api/j2/broker/connect', { body: { redirectUri: 'https://app.snaptrade.com/x' } }],
    ])
    render(<BrokerConnectionsCard />)
    fireEvent.click(await screen.findByRole('button', { name: 'Connect a broker' }))
    const dialog = await screen.findByRole('dialog', { name: 'Connect a broker' })
    // nothing leaves for the broker's login before the member agreed
    expect(within(dialog).getByRole('button', { name: 'Continue to broker login' })).toBeDisabled()
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /^I authorize UCT Intelligence .* read-only via SnapTrade\.$/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue to broker login' }))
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

describe('BrokerConnectionsCard: no account has come in yet', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const asked = () => global.fetch.mock.calls.filter(([url]) => String(url).includes('/accounts/refresh')).length
  const synced = () => global.fetch.mock.calls.filter(([url]) => String(url).includes('/broker/sync')).length

  it('with no account here it does not say that all is up to date', async () => {
    mockFetch([['/api/j2/broker/accounts/refresh', { body: { accounts: [] } }], ['/api/j2/broker/status', { body: STATUS }]])
    render(<BrokerConnectionsCard />)
    await waitFor(() => expect(synced()).toBe(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sync now' })).toBeEnabled())
    expect(screen.getByText('Your broker is connected, but no account has come in yet. Press Sync now to ask again.')).toBeInTheDocument()
    expect(screen.queryByText(/up to date|nothing new/i)).toBeNull()
  })

  it('Sync now asks for the accounts, as the card says, and then for their trades', async () => {
    mockFetch([['/api/j2/broker/status', { body: STATUS }]])
    render(<BrokerConnectionsCard />)
    await screen.findByText(/Press Sync now to ask again\./)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sync now' })).toBeEnabled())
    const [before, was] = [asked(), synced()]
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }))
    await waitFor(() => expect(synced()).toBe(was + 1))
    expect(asked()).toBe(before + 1)
  })

  it('with accounts here a sync asks for no others', async () => {
    mockFetch([['/api/j2/broker/status', { body: { ...STATUS, accounts: [{ id: 'a1', accountName: 'Schwab', brokerage: 'Schwab', syncEnabled: true }] } }]])
    render(<BrokerConnectionsCard />)
    fireEvent.click(await screen.findByRole('button', { name: 'Sync now' }))
    await waitFor(() => expect(synced()).toBe(1))
    expect(asked()).toBe(0)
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

  it('surfaces an accounts/refresh failure instead of swallowing it, in our own words', async () => {
    mockFetch([
      ['/api/j2/broker/accounts/refresh', { ok: false, status: 409, body: { detail: 'Connection expired — please reconnect.' } }],
      ['/api/j2/broker/status', { body: STATUS }],
    ])
    render(<BrokerConnectionsCard />)
    expect(await screen.findByRole('alert')).toHaveTextContent('The connection has expired. Connect your broker again.')
    expect(screen.queryByText(/please reconnect/)).toBeNull()
  })

  it('surfaces a first-sync failure instead of swallowing it', async () => {
    mockFetch([
      ['/api/j2/broker/accounts/refresh', { body: { accounts: [] } }],
      ['/api/j2/broker/sync', { ok: false, status: 502, body: { detail: 'Brokerage service rejected the request.' } }],
      ['/api/j2/broker/status', { body: STATUS }],
    ])
    render(<BrokerConnectionsCard />)
    expect(await screen.findByRole('alert')).toHaveTextContent('The broker service does not answer right now. Try again in a few minutes.')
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

  it('a rename that did not go through is said, never swallowed', async () => {
    mockFetch([
      ['/api/j2/broker/status', { body: { ...STATUS, accounts: [ACCT] } }],
      ['/api/j2/accounts/j2-1', { ok: false, status: 409, body: { detail: 'UNIQUE constraint failed' } }],
    ])
    render(<BrokerConnectionsCard />)
    fireEvent.click(await screen.findByRole('button', { name: /rename schwab/i }))
    const input = screen.getByLabelText('Account nickname')
    fireEvent.change(input, { target: { value: 'Swing' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByRole('alert')).toHaveTextContent('You already have an account named “Swing”.')
    expect(screen.queryByText(/UNIQUE/)).toBeNull()
  })

  // Until 2026-12-31 the field closed before the answer came: the typed name was gone, and the old one stood there again.
  it.each([
    ['taken by another account', { ok: false, status: 409 }, 'You already have an account named “Swing”.'],
    ['not saved', { ok: false, status: 500 }, "Couldn't rename Schwab ••728. Try again."],
  ])('a name that was %s stays in the field, to be changed and saved', async (_why, answer, words) => {
    let renamed
    const answers = [answer, {}]
    globalThis.fetch = vi.fn(async (url, opts) => {
      if (opts?.method !== 'PUT') return { ok: true, status: 200, json: async () => ({ ...STATUS, accounts: [{ ...ACCT, accountName: renamed ?? ACCT.accountName }] }) }
      const got = { ok: true, status: 200, ...answers.shift() }
      if (got.ok) renamed = JSON.parse(opts.body).name
      return { ...got, json: async () => ({}) }
    })
    render(<BrokerConnectionsCard />)
    fireEvent.click(await screen.findByRole('button', { name: /rename schwab/i }))
    const field = () => screen.queryByLabelText('Account nickname')
    fireEvent.change(field(), { target: { value: 'Swing' } })
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(await screen.findByRole('alert')).toHaveTextContent(words)
    expect(field()).toHaveValue('Swing')
    fireEvent.change(field(), { target: { value: 'Swing 2' } })
    expect(screen.queryByRole('alert')).toBeNull()                       // that was about the name before
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(await screen.findByText('Swing 2')).toBeInTheDocument()
    expect(field()).toBeNull()
  })

  it('the Enter key and leaving the field save the name once; Escape saves nothing', async () => {
    let answer
    mockFetch([['/api/j2/broker/status', { body: { ...STATUS, accounts: [ACCT] } }]])
    const read = globalThis.fetch
    globalThis.fetch = vi.fn((url, opts) => (opts?.method === 'PUT' ? new Promise((done) => { answer = done }) : read(url, opts)))
    const saves = () => globalThis.fetch.mock.calls.filter((x) => x[1]?.method === 'PUT').length
    render(<BrokerConnectionsCard />)
    const type = async (name) => {
      fireEvent.click(await screen.findByRole('button', { name: /rename schwab/i }))
      fireEvent.change(screen.getByLabelText('Account nickname'), { target: { value: name } })
      return screen.getByLabelText('Account nickname')
    }
    fireEvent.keyDown(await type('Swing'), { key: 'Escape' })
    expect([saves(), screen.queryByLabelText('Account nickname')]).toEqual([0, null])
    const field = await type('Swing')
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.blur(field)
    expect(saves()).toBe(1)
    answer({ ok: true, status: 200, json: async () => ({}) })
    await waitFor(() => expect(screen.queryByLabelText('Account nickname')).toBeNull())
    expect(saves()).toBe(1)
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

  it('says the connection was removed instead of "Last synced 3 days ago"', async () => {
    mockFetch([['/api/j2/broker/status', { body: { ...STATUS, accounts: [REMOVED] } }]])
    render(<BrokerConnectionsCard />)

    expect(await screen.findByText('The connection was removed. Connect it again to get new trades')).toBeInTheDocument()
    // The misleading part: a dead connection must never read as freshly synced.
    expect(screen.queryByText(/synced|up to date/i)).not.toBeInTheDocument()
  })

  it('offers to connect again rather than a sync toggle for a removed connection', async () => {
    mockFetch([['/api/j2/broker/status', { body: { ...STATUS, accounts: [REMOVED] } }]])
    render(<BrokerConnectionsCard />)

    fireEvent.click(await screen.findByRole('button', { name: 'Connect again' }))
    expect(await screen.findByRole('dialog', { name: 'Connect a broker' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })
})

// The member deleted the account while its broker stayed connected (2026-12-30): the card asked for it as soon as it was shown, and it was
// there again with every trade.
describe('BrokerConnectionsCard: an account that was deleted here', () => {
  afterEach(() => {
    window.history.replaceState({}, '', '/settings')
    vi.restoreAllMocks()
  })
  const HERE = { id: 'ba1', j2AccountId: 'j2-1', brokerageName: 'Schwab', accountName: 'Main', status: 'broken' }
  const asked = (what) => global.fetch.mock.calls.map((x) => String(x[0])).filter((url) => url.includes(what))

  it('stays away, and the card says how it comes back', async () => {
    mockFetch([['/api/j2/broker/status', { body: { ...STATUS, accountsDeletedHere: 1 } }]])
    render(<BrokerConnectionsCard />)
    expect(await screen.findByText('You deleted your broker’s account here. Disconnect and connect again to bring it back.')).toBeInTheDocument()
    expect(screen.queryByText(/no account has come in yet/)).toBeNull()
    await waitFor(() => expect(asked('/broker/sync')).toHaveLength(1))
    expect(asked('/accounts/refresh')).toEqual(['/api/j2/broker/accounts/refresh'])      // once, and by no connection: the server leaves the deleted one out
    expect(screen.queryByText(/up to date/i)).toBeNull()
  })

  // Another account was connected and its return never reached this card. It was not asked for either, by itself or by "Sync now".
  it('another one that has come since is asked for', async () => {
    let come = false
    global.fetch = vi.fn(async (url) => {
      come = come || String(url).includes('/accounts/refresh')
      const body = String(url).includes('/broker/status') ? { ...STATUS, accountsDeletedHere: 1, accounts: come ? [{ ...HERE, status: 'active' }] : [] } : {}
      return { ok: true, status: 200, json: async () => body }
    })
    render(<BrokerConnectionsCard />)
    expect(await screen.findByText(/Schwab/)).toBeInTheDocument()
  })

  it.each([
    ['its connection is made in the window', '', '/api/j2/broker/accounts/refresh?connection=c-1'],
    ['another account is connected again', '&again=1', '/api/j2/broker/accounts/refresh'],
  ])('SnapTrade names the connection: %s', async (_what, again, expected) => {
    window.history.replaceState({}, '', `/settings?section=connections&broker=connected${again}&status=SUCCESS&connection_id=c-1`)
    mockFetch([['/api/j2/broker/status', { body: { ...STATUS, accounts: [HERE] } }]])
    render(<BrokerConnectionsCard />)
    await waitFor(() => expect(asked('/broker/sync')).toHaveLength(1))
    expect(asked('/accounts/refresh')).toEqual([expected])
    await waitFor(() => expect(window.location.search).not.toMatch(/broker=|again=/))
  })

  it('the return address says when an account that is here is connected again', async () => {
    mockFetch([['/api/j2/broker/status', { body: { ...STATUS, accounts: [HERE] } }], ['/api/j2/broker/connect', { ok: false, status: 503 }]])
    render(<BrokerConnectionsCard />)
    for (const [button, again] of [['Connect again', true], ['Connect another', false]]) {
      fireEvent.click(await screen.findByRole('button', { name: button }))
      const dialog = await screen.findByRole('dialog', { name: 'Connect a broker' })
      fireEvent.click(within(dialog).getByRole('checkbox'))
      fireEvent.click(within(dialog).getByRole('button', { name: 'Continue to broker login' }))
      await within(dialog).findByText('The broker service does not answer right now. Try again in a few minutes.')
      const sent = global.fetch.mock.calls.filter((x) => String(x[0]).endsWith('/broker/connect')).at(-1)
      expect(JSON.parse(sent[1].body).customRedirect.includes('again=1')).toBe(again)
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    }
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

describe('BrokerConnectionsCard — what could not be read or saved', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const ACCT = { id: 'ba1', j2AccountId: 'j2-1', brokerageName: 'Schwab', accountNumberMasked: '••728', accountName: 'Main', status: 'active', syncEnabled: true, lastSyncAt: new Date(Date.now() - 5 * 60_000).toISOString() }

  it('a state that did not load says so; it never offers to connect a broker', async () => {
    mockFetch([['/api/j2/broker/status', { ok: false, status: 500 }]])
    render(<BrokerConnectionsCard />)
    expect(await screen.findByText("Couldn't load the state of your broker connections.")).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Connect a broker' })).toBeNull()
    mockFetch([['/api/j2/broker/status', { body: { ...STATUS, accounts: [ACCT] } }]])
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Up to date, 5 minutes ago')).toBeInTheDocument()
  })

  it('says when new trades were last asked for, and that does not grow old on an open page', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    mockPolls = true
    let minutes = 9
    const at = (min) => new Date(Date.now() - min * 60_000).toISOString()
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ...STATUS, accounts: [{ ...ACCT, lastSyncAt: at(600), fillsCheckedAt: at(minutes) }] }) }))
    render(<SWRConfig value={{ provider: () => new Map() }}><BrokerConnectionsCard /></SWRConfig>)
    expect(await screen.findByText('Trades checked 9 minutes ago')).toBeInTheDocument()
    minutes = 2
    await act(() => vi.advanceTimersByTimeAsync(26_000))
    expect(screen.getByText('Trades checked 2 minutes ago')).toBeInTheDocument()
  })

  it('a switch that did not go through is said', async () => {
    mockFetch([
      ['/api/j2/broker/accounts/ba1', { ok: false, status: 500 }],
      ['/api/j2/broker/status', { body: { ...STATUS, accounts: [ACCT] } }],
    ])
    render(<BrokerConnectionsCard />)
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Sync Main' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't turn syncing off for Main. Try again.")
  })

  it('trades that are there twice: said in words, kept once or twice, and a failed save changes nothing', async () => {
    const flag = { id: 'd1', confidence: 0.93, broker: { symbol: 'NVDA', side: 'Long', shares: 1200, entry_date: '2026-12-11T14:31:00Z' }, manual: { entry_date: '2026-12-10T00:00:00Z' } }
    const routes = (save) => [
      ['/api/j2/broker/dup-flags/d1', save],
      ['/api/j2/broker/dup-flags', { body: { flags: [flag] } }],
      ['/api/j2/broker/status', { body: { ...STATUS, accounts: [ACCT], dupFlagsPending: 1 } }],
    ]
    mockFetch(routes({ ok: false, status: 500 }))
    render(<BrokerConnectionsCard />)
    fireEvent.click(await screen.findByRole('button', { name: 'Look at it' }))
    const shares = await screen.findByText('1,200')
    expect(shares.parentElement).toHaveTextContent(/^Long, 1,200 shares\. You logged it on Dec 10.*your broker has Dec 11/)
    expect(shares, 'hidden in privacy mode').toHaveAttribute('data-private')
    fireEvent.click(screen.getByRole('button', { name: 'Keep one NVDA trade' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Both trades are still there.')
    mockFetch(routes({ body: {} }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep both NVDA trades' }))
    await waitFor(() => {
      const call = global.fetch.mock.calls.find((x) => String(x[0]).endsWith('/dup-flags/d1'))
      expect(JSON.parse(call[1].body)).toEqual({ action: 'dismiss' })
    })
  })
})

describe('BrokerConnectionsCard — Disconnect asks in the page, never window.confirm (2026-12-23)', () => {
  const ACCT = { ...STATUS, accounts: [{ id: 'a1', name: 'Main', brokerage: 'Schwab', lastSyncAt: null }] }
  afterEach(() => { vi.restoreAllMocks() })

  async function openDialog() {
    mockFetch([['/api/j2/broker/status', { body: ACCT }]])
    const nativeConfirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<BrokerConnectionsCard />)
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
    const dialog = await screen.findByRole('dialog', { name: 'Disconnect all brokers?' })
    return { dialog, nativeConfirm }
  }
  const deletes = () => global.fetch.mock.calls.filter((c) => c[1]?.method === 'DELETE')

  it('opens ConfirmModal; Cancel sends nothing', async () => {
    const { dialog, nativeConfirm } = await openDialog()
    expect(nativeConfirm).not.toHaveBeenCalled()
    expect(deletes()).toHaveLength(0)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(deletes()).toHaveLength(0)
  })

  it('Disconnect keeps imported trades by default; the unticked box opts into the purge', async () => {
    const { dialog } = await openDialog()
    const box = within(dialog).getByRole('checkbox')
    expect(box.checked).toBe(false)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }))
    await waitFor(() => expect(deletes()).toHaveLength(1))
    expect(JSON.parse(deletes()[0][1].body)).toEqual({ purgeTrades: false })
  })

  it('ticking "also delete" sends purgeTrades: true, and says that moved trades stay', async () => {
    const { dialog } = await openDialog()
    expect(within(dialog).getByText(/came from a broker\. Those you moved out of your broker’s account stay\. This can’t be undone\.$/)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('checkbox'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect and delete' }))
    await waitFor(() => expect(deletes()).toHaveLength(1))
    expect(JSON.parse(deletes()[0][1].body)).toEqual({ purgeTrades: true })
  })
})
