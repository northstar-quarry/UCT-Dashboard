/**
 * SyncFreshnessChip — how fresh the broker's trades are, with "Sync now" beside it.
 *
 * Asserts:
 *   - its words come from the broker status data
 *   - "Sync now" fires the manual-sync call (mocked fetch) and says what it brought, or that it did not work
 *   - renders NOTHING for manual / non-broker accounts
 *   - no emoji
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

// Controllable SWR status payload + a mutate spy.
let statusData = null
const mutateMock = vi.fn(() => Promise.resolve())

vi.mock('swr', () => ({
  default: () => ({ data: statusData, mutate: mutateMock }),
}))

import SyncFreshnessChip from './SyncFreshnessChip'

beforeEach(() => {
  statusData = null
  mutateMock.mockClear()
})

describe('SyncFreshnessChip — relative time', () => {
  it('says "Up to date, 12 minutes ago" from the last sync', () => {
    const twelveMinAgo = new Date(Date.now() - 12 * 60 * 1000).toISOString()
    statusData = {
      connected: true,
      accounts: [{ brokerageName: 'Robinhood', status: 'active', lastSyncAt: twelveMinAgo }],
    }
    render(<SyncFreshnessChip />)
    expect(screen.getByText('Up to date, 12 minutes ago')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /sync now/i })).toBeInTheDocument()
  })

  it('says what to do when a connection is broken', () => {
    statusData = {
      connected: true,
      accounts: [{ brokerageName: 'Robinhood', status: 'broken', lastSyncAt: null }],
    }
    render(<SyncFreshnessChip />)
    expect(screen.getByText('Connect it again: new trades are not coming in')).toBeInTheDocument()
  })
})

describe('SyncFreshnessChip — Sync now', () => {
  it('fires the manual-sync call and revalidates', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
    vi.stubGlobal('fetch', fetchMock)
    statusData = {
      connected: true,
      accounts: [{ brokerageName: 'Robinhood', status: 'active', lastSyncAt: new Date().toISOString() }],
    }
    const onSynced = vi.fn()
    render(<SyncFreshnessChip onSynced={onSynced} />)

    fireEvent.click(screen.getByRole('button', { name: /sync now/i }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/j2/broker/sync'),
      expect.objectContaining({ method: 'POST' }),
    )
    await waitFor(() => expect(onSynced).toHaveBeenCalled())
    expect(mutateMock).toHaveBeenCalled()
    expect(screen.getByText('Up to date, nothing new')).toBeInTheDocument()
    vi.unstubAllGlobals()
  })

  it('a sync that did not run is not called done', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 503, json: () => Promise.resolve({}) })))
    statusData = {
      connected: true,
      accounts: [{ brokerageName: 'Robinhood', status: 'active', lastSyncAt: new Date().toISOString() }],
    }
    const onSynced = vi.fn()
    render(<SyncFreshnessChip onSynced={onSynced} />)
    fireEvent.click(screen.getByRole('button', { name: /sync now/i }))
    expect(await screen.findByText(/The sync did not work/)).toBeInTheDocument()
    expect(onSynced).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})

describe('SyncFreshnessChip — manual accounts', () => {
  it('renders nothing when not broker-connected', () => {
    statusData = { connected: false, accounts: [] }
    const { container } = render(<SyncFreshnessChip />)
    expect(container.firstChild).toBeNull()
    expect(screen.queryByRole('button', { name: /sync now/i })).not.toBeInTheDocument()
  })

  it('renders nothing while status is still loading (no data)', () => {
    statusData = undefined
    const { container } = render(<SyncFreshnessChip />)
    expect(container.firstChild).toBeNull()
  })
})

describe('SyncFreshnessChip — no emoji', () => {
  it('renders no emoji glyphs', () => {
    statusData = {
      connected: true,
      accounts: [{ brokerageName: 'Robinhood', status: 'active', lastSyncAt: new Date().toISOString() }],
    }
    const { container } = render(<SyncFreshnessChip />)
    expect(/\p{Extended_Pictographic}/u.test(container.textContent || '')).toBe(false)
  })
})
