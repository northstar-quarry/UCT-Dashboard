import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import useSWR, { SWRConfig } from 'swr'
import useJournalDataVersion from './useJournalDataVersion'
import { DATA_VERSION_URL } from '../lib/invalidateJournal'

let version
let calls

const json = (body) => ({ ok: true, json: async () => body })

beforeEach(() => {
  version = 5
  calls = { version: 0, trades: 0, notes: 0 }
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    if (url === DATA_VERSION_URL) { calls.version += 1; return json({ version, updatedAt: 't' }) }
    if (url.startsWith('/api/j2/trades')) { calls.trades += 1; return json({ trades: [] }) }
    if (url.startsWith('/api/j2/notes')) { calls.notes += 1; return json({ notes: [] }) }
    return { ok: false, status: 404, json: async () => ({}) }
  }))
})
afterEach(() => { vi.unstubAllGlobals() })

const get = (url) => fetch(url).then((r) => r.json())
const wrapper = ({ children }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
)
const mount = (enabled = true) => renderHook(() => {
  const signal = useJournalDataVersion({ enabled })
  useSWR('/api/j2/trades?account_id=a1', get)
  useSWR('/api/j2/notes', get)
  return signal
}, { wrapper }).result

describe('useJournalDataVersion', () => {
  it('takes the first reading as the baseline and refreshes nothing', async () => {
    const api = mount()
    await waitFor(() => expect(api.current.version).toBe(5))
    expect(calls.trades).toBe(1)
    expect(calls.notes).toBe(1)
  })

  it('refreshes journal data, and only journal data, when the counter moves', async () => {
    const api = mount()
    await waitFor(() => expect(api.current.version).toBe(5))
    version = 6
    await act(async () => { await api.current.recheck() })
    await waitFor(() => expect(calls.trades).toBe(2))
    expect(calls.notes).toBe(1)
  })

  it('does not refresh when a recheck finds the same number', async () => {
    const api = mount()
    await waitFor(() => expect(api.current.version).toBe(5))
    await act(async () => { await api.current.recheck() })
    await waitFor(() => expect(calls.version).toBe(2))
    expect(calls.trades).toBe(1)
  })

  it('does not poll at all when disabled', async () => {
    const api = mount(false)
    await waitFor(() => expect(calls.trades).toBe(1))
    expect(calls.version).toBe(0)
    expect(api.current.version).toBeNull()
  })
})

describe('the dataSignal kill switch', () => {
  it('is registered and defaults on', async () => {
    const { FEATURE_DEFAULTS } = await import('../featureFlags')
    expect(FEATURE_DEFAULTS.dataSignal).toBe(true)
  })
})
