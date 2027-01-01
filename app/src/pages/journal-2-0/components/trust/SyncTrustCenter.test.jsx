import { describe, it, expect, vi, beforeEach } from 'vitest'
import { standAt } from '../../../../testing/clock'
import { render as renderBare, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'

// The line reads the chosen account (an account kept by hand has no broker), the state of the brokers with their past syncs and
// lost screenshots (useSyncTrust), and, only once lost screenshots are looked at, the closed trades. All three are given here.
let selected
let trustState
let paid
const reattach = vi.fn()
const syncNow = vi.fn()

vi.mock('../../hooks/useJ2SelectedAccount', () => ({ default: () => selected }))
vi.mock('../../hooks/useSyncTrust', () => ({ default: () => trustState }))
vi.mock('../../../../context/AuthContext', () => ({ useIsPaid: () => paid }))
const CLOSED = [
  { id: 't-tsla', symbol: 'TSLA', exitDate: '2026-06-11', pnlDollarNet: 15 },
  { id: 't-aapl-old', symbol: 'AAPL', exitDate: '2026-02-02', pnlDollarNet: -40 },
  { id: 't-aapl', symbol: 'AAPL', exitDate: '2026-06-10', pnlDollarNet: 250 },
  { id: 't-nvda', symbol: 'NVDA', exitDate: '2026-06-12', pnlDollarNet: -80 },
]
let mockTrades
vi.mock('../../hooks/useJ2Trades', () => ({ default: () => mockTrades }))

import SyncTrustCenter from './SyncTrustCenter'

standAt('2026-12-28T15:00:00Z')

const RECENT = '2026-12-28T14:55:00Z'
const okAccount = (over = {}) => ({
  brokerAccountId: 'ba1', j2AccountId: 'a1', brokerageName: 'Robinhood', accountNumberMasked: '••1234', status: 'active',
  lastSyncAt: RECENT, lastSyncStatus: 'ok', lastError: null, syncEnabled: true, warming: false,
  importedActivityCount: 128, tradeCount: 42, positionCount: 7, tokenState: 'ok', ...over,
})
const syncRow = (over = {}) => ({ startedAt: RECENT, finishedAt: RECENT, tradesImported: 3, positionsUpserted: 2, optionsImported: 1, status: 'ok', error: null, ...over })
// trade_refs.py scan_orphans
const orphan = (over = {}) => ({ tradeRef: 'ext:abc', kind: 'attachment+excursion', summary: '3 screenshots, excursion data', symbol: 'AAPL', date: '2026-06-09', ...over })
const withAccounts = (...accounts) => { trustState = { ...trustState, trust: { ...trustState.trust, anyBroker: true, accounts } } }

let status
beforeEach(() => {
  reattach.mockReset().mockResolvedValue({ moved: 1 })
  syncNow.mockReset().mockResolvedValue({ trades: 2, positions: 7, options: 0 })
  paid = true
  mockTrades = { trades: CLOSED, isLoading: false, failed: false, error: null, refresh: vi.fn() }
  status = { dupFlagsPending: 0, snaptradeConfigured: true }
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => status })))
  selected = { accountId: 'a1', account: { id: 'a1', name: 'RH', balanceSource: 'broker' }, accounts: [] }
  trustState = {
    trust: { anyBroker: true, accounts: [okAccount()], syncCadence: 'auto-syncs daily' },
    syncLog: [syncRow()], orphans: [], reattach, syncNow, error: null, refresh: vi.fn(), logLoading: false, logError: null, refreshLog: vi.fn(),
  }
})
const render = (el) => renderBare(<SWRConfig value={{ provider: () => new Map() }}><MemoryRouter>{el}</MemoryRouter></SWRConfig>)
const open = () => fireEvent.click(within(screen.getByRole('region', { name: 'Broker sync' })).getAllByRole('button', { expanded: false })[0])

describe('the brokers in one line', () => {
  it('is one line until it is opened: the broker, how it is doing, and Sync now', () => {
    render(<SyncTrustCenter />)
    const line = screen.getByRole('region', { name: 'Broker sync' })
    expect(line.textContent).toBe('Robinhood ••1234Up to date, 5 minutes agoSync now')
    expect(screen.queryByText(/Past syncs/)).toBeNull()
  })

  it('says when new trades were last asked for, and that once', () => {
    withAccounts(okAccount({ lastSyncAt: '2026-12-28T01:00:00Z', fillsCheckedAt: '2026-12-28T14:56:00Z' }))
    render(<SyncTrustCenter />)
    open()
    expect(screen.getAllByText(/Trades checked/).map((x) => x.textContent)).toEqual(['Trades checked 4 minutes ago'])
  })

  it('Sync now says what came in, and tells the page', async () => {
    const onSynced = vi.fn()
    render(<SyncTrustCenter onSynced={onSynced} />)
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }))
    expect(await screen.findByText('2 new trades came in')).toBeInTheDocument()
    expect(syncNow).toHaveBeenCalledTimes(1)
    expect(onSynced).toHaveBeenCalledTimes(1)
  })

  it('a sync that did not run says so instead of looking done', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    syncNow.mockRejectedValue(new Error('502'))
    const onSynced = vi.fn()
    render(<SyncTrustCenter onSynced={onSynced} />)
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }))
    expect(await screen.findByText(/The sync did not work/)).toBeInTheDocument()
    expect(screen.queryByText('502')).toBeNull()
    expect(onSynced).not.toHaveBeenCalled()
  })

  it('is not there for an account kept by hand, nor without a broker', () => {
    selected = { accountId: 'm1', account: { id: 'm1', name: 'Manual', balanceSource: 'manual' }, accounts: [] }
    const { container, unmount } = render(<SyncTrustCenter />)
    expect(container).toBeEmptyDOMElement()
    unmount()
    selected = { accountId: null, account: null, accounts: [] }
    trustState = { ...trustState, trust: { anyBroker: false, accounts: [] } }
    expect(render(<SyncTrustCenter />).container).toBeEmptyDOMElement()
  })

  it('a state that could not be read is said, with a way to ask again; it never offers to connect a broker', () => {
    trustState = { ...trustState, trust: null, error: new Error('500') }
    render(<SyncTrustCenter />)
    expect(screen.getByText("Couldn't load the state of your broker connection.")).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(trustState.refresh).toHaveBeenCalled()
    expect(screen.queryByText(/connect a broker/i)).toBeNull()
  })

  it('a connection that is gone is an alert with the way to connect again, and nothing to sync', () => {
    withAccounts(okAccount({ tokenState: 'broken', status: 'broken' }))
    render(<SyncTrustCenter />)
    expect(screen.getByRole('alert')).toHaveTextContent('Connect it again: new trades are not coming in')
    expect(screen.getByRole('link', { name: 'Connect again' })).toHaveAttribute('href', '/settings?section=connections')
    expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull()
  })

  it('a difference with the broker is said in dollars, never hidden behind "up to date"', () => {
    withAccounts(okAccount({ mirror: { ok: false, checkedAt: RECENT, driftDollar: -512.34 } }))
    render(<SyncTrustCenter />)
    const words = screen.getByText('Off by $512 from your broker')
    expect(words).toHaveAttribute('data-private')
    expect(screen.queryByText(/up to date/i)).toBeNull()
  })

  it('an account whose first import is running has its own line over the page, so it is not said here too', () => {
    withAccounts(okAccount({ warming: true }))
    expect(render(<SyncTrustCenter />).container).toBeEmptyDOMElement()
  })
})

describe('the line opened', () => {
  it('tells each account in turn, in words a trader knows', () => {
    withAccounts(
      okAccount({ mirror: { ok: true, checkedAt: RECENT, driftDollar: 0 }, live: { verdict: 'ok', checkedAt: RECENT, fills: 2 } }),
      okAccount({ brokerAccountId: 'ba2', brokerageName: 'Schwab', accountNumberMasked: '••99', live: { verdict: 'structural', checkedAt: RECENT, fills: 0 } }),
    )
    render(<SyncTrustCenter />)
    open()
    const region = screen.getByRole('region', { name: 'Broker sync' })
    expect(within(region).getByText('2 broker accounts')).toBeInTheDocument()
    expect(region.textContent).toContain('42 trades and 7 open positions from 128 broker records')
    expect(region.textContent).toContain('Matches your broker')
    expect(region.textContent).toContain('2 trades from today are in')
    expect(region.textContent).toContain('The balance does not add up yet and is being checked')
    expect(region.textContent).toContain('Syncs by itself every day.')
    expect(region.textContent).not.toMatch(/structural|upsert|book lag|ledger|net liq|auto-syncs/i)
  })

  it('the past syncs: the newest three, then all', () => {
    trustState = { ...trustState, syncLog: [syncRow(), syncRow({ status: 'error', error: 'SnapTransient 502' }), syncRow({ tradesImported: 0, optionsImported: 0 }), syncRow({ tradesImported: 9 })] }
    render(<SyncTrustCenter />)
    open()
    expect(screen.getByText('3 new trades, 1 option, 2 open positions')).toBeInTheDocument()
    expect(screen.getByText('Did not work')).toBeInTheDocument()
    expect(screen.queryByText(/SnapTransient/)).toBeNull()
    expect(screen.queryByText(/9 new trades/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show all 4' }))
    expect(screen.getByText(/9 new trades/)).toBeInTheDocument()
  })

  // Until 2026-12-31 a list that could not be read, or was still on its way, said that no sync had ever run.
  it('past syncs that could not be read say so, with a way to ask again', () => {
    trustState = { ...trustState, syncLog: [], logError: new Error('500') }
    render(<SyncTrustCenter />)
    open()
    expect(screen.getByText("Couldn't load the past syncs.")).toBeInTheDocument()
    expect(screen.queryByText('No sync has run yet.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(trustState.refreshLog).toHaveBeenCalledTimes(1)
  })

  it('past syncs on their way claim nothing; read and empty, they say so', () => {
    trustState = { ...trustState, syncLog: [], logLoading: true }
    const { unmount } = render(<SyncTrustCenter />)
    open()
    expect(screen.getByText('Loading')).toBeInTheDocument()
    expect(screen.queryByText('No sync has run yet.')).toBeNull()
    unmount()
    trustState = { ...trustState, logLoading: false }
    render(<SyncTrustCenter />)
    open()
    expect(screen.getByText('No sync has run yet.')).toBeInTheDocument()
  })

  it('trades that may be there twice are counted in the line and looked at in the Settings', async () => {
    status = { dupFlagsPending: 2 }
    render(<SyncTrustCenter />)
    fireEvent.click(await screen.findByRole('button', { name: '2 to sort out' }))
    expect(screen.getByRole('link', { name: 'Look at them' })).toHaveAttribute('href', '/settings?section=connections')
  })
})

describe('screenshots that lost their trade', () => {
  const lost = (over, what = 'AAPL, 3 screenshots, added Jun 9') => {
    trustState = { ...trustState, orphans: [orphan(over)] }
    render(<SyncTrustCenter />)
    open()
    fireEvent.click(screen.getByRole('button', { name: `Pick the trade for ${what}` }))
  }

  it('offers the three nearest trades by symbol and day, then all of them', () => {
    lost()
    const names = () => screen.getAllByRole('radio').map((r) => r.closest('label').textContent)
    expect(names()).toHaveLength(3)
    expect(names()[0]).toMatch(/^AAPLJun 10/)
    expect(names()[1]).toMatch(/^AAPLFeb 2/)
    expect(names()[2]).toMatch(/^TSLA/)
    fireEvent.click(screen.getByRole('button', { name: 'Show all 4 trades' }))
    expect(names()).toHaveLength(4)
  })

  // Until 2026-12-31 both said "There is no closed trade to attach them to yet." to a member with hundreds of them.
  it('closed trades that are on their way, or could not be read, are not none', () => {
    Object.assign(mockTrades, { trades: [], isLoading: true })
    lost()
    const none = () => screen.queryByText('There is no closed trade to attach them to yet.')
    expect(screen.getByText('Loading')).toBeInTheDocument()
    expect(none()).toBeNull()
    Object.assign(mockTrades, { isLoading: false, failed: true, error: new Error('500') })
    fireEvent.click(screen.getByRole('button', { name: /^Pick the trade for/ }))      // shut and opened again
    fireEvent.click(screen.getByRole('button', { name: /^Pick the trade for/ }))
    expect(none()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(mockTrades.refresh).toHaveBeenCalledTimes(1)
  })

  it('CONTROL: a member without a closed trade is told so', () => {
    mockTrades.trades = []
    lost()
    expect(screen.getByText('There is no closed trade to attach them to yet.')).toBeInTheDocument()
  })

  it('without a symbol the exits closest to the day come first', () => {
    lost({ symbol: null, summary: '1 screenshot', date: '2026-02-03' }, '1 screenshot, added Feb 3')
    expect(screen.getAllByRole('radio')[0].closest('label').textContent).toMatch(/^AAPLFeb 2/)
  })

  it('attaches them to the trade that was picked, and only then', async () => {
    lost()
    expect(screen.getByRole('button', { name: 'Attach' })).toBeDisabled()
    fireEvent.click(screen.getByRole('radio', { name: /AAPL.*Jun 10/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }))
    await waitFor(() => expect(reattach).toHaveBeenCalledWith('ext:abc', 't-aapl'))
    expect(await screen.findByText('Attached')).toBeInTheDocument()
  })

  it('says what stayed when that trade already had a price range of its own', async () => {
    reattach.mockResolvedValue({ moved: 3, excursionConflict: true })
    lost()
    fireEvent.click(screen.getByRole('radio', { name: /AAPL.*Jun 10/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }))
    expect(await screen.findByText(/already had its own best and worst price, so those stay/)).toBeInTheDocument()
    expect(screen.queryByText(/^Attached$/)).toBeNull()
  })

  it('a move that failed says nothing was moved', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    reattach.mockRejectedValue(new Error('409'))
    lost()
    fireEvent.click(screen.getByRole('radio', { name: /TSLA/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't attach these. Nothing was moved. Try again.")
  })

  it('is not there when nothing was lost', () => {
    render(<SyncTrustCenter />)
    open()
    expect(screen.queryByText(/lost their trade/)).toBeNull()
  })
})

describe('on the Accounts page', () => {
  it('shows the brokers whichever account is chosen', () => {
    selected = { accountId: 'm1', account: { id: 'm1', balanceSource: 'manual' }, accounts: [] }
    render(<SyncTrustCenter everywhere />)
    expect(screen.getByText('Up to date, 5 minutes ago')).toBeInTheDocument()
  })

  it('without a broker it says how to connect one; the phone apps draw nothing for a member without a plan', () => {
    trustState = { ...trustState, trust: { anyBroker: false, accounts: [] } }
    const { unmount } = render(<SyncTrustCenter everywhere />)
    expect(screen.getByRole('link', { name: 'Connect a broker' })).toHaveAttribute('href', '/settings?section=connections')
    unmount()
    paid = false
    window.uctNative = { platform: 'android', bridgeVersion: 3, capabilities: [], billingMode: 'none' }
    const { container } = render(<SyncTrustCenter everywhere />)
    expect(container).toBeEmptyDOMElement()
    delete window.uctNative
  })
})

it('no emoji anywhere (UIcon draws the icons)', () => {
  trustState = { ...trustState, orphans: [orphan()] }
  const { container } = render(<SyncTrustCenter />)
  open()
  expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u)
})
