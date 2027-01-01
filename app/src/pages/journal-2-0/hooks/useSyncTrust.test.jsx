// What the broker line reads: a list that could not be read is no empty list, and the line does not grow old on an open page.
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SWRConfig } from 'swr'
import useSyncTrust from './useSyncTrust'

const wrapper = ({ children }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
)
const LOG = '/api/j2/broker/sync-log?limit=25'
const TRUST = '/api/j2/broker/trust'
let answers
const asked = (url) => fetch.mock.calls.filter((c) => c[0] === url).length
const read = () => renderHook(() => useSyncTrust(), { wrapper }).result

beforeEach(() => {
  answers = { [TRUST]: { anyBroker: true, accounts: [] }, [LOG]: { rows: [{ status: 'ok' }] }, '/api/j2/trust/orphans': { orphans: [] } }
  vi.stubGlobal('fetch', vi.fn(async (url) => (answers[url] ? { ok: true, json: async () => answers[url] } : { ok: false, status: 500 })))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('the past syncs', () => {
  // Until 2026-12-31 the error was dropped, and a member whose broker syncs every day read "No sync has run yet."
  it('that could not be read are an error, and are asked for again', async () => {
    delete answers[LOG]
    const result = read()
    expect(result.current.logLoading).toBe(true)
    await waitFor(() => expect(result.current.logError).toBeTruthy())
    expect(result.current).toMatchObject({ syncLog: [], logLoading: false, error: null })      // the state itself was read
    answers[LOG] = { rows: [{ status: 'ok' }] }
    await act(() => result.current.refreshLog())
    expect(result.current).toMatchObject({ syncLog: [{ status: 'ok' }], logError: null })
  })
  it('that were read once stay when a later read fails', async () => {
    const result = read()
    await waitFor(() => expect(result.current.syncLog).toHaveLength(1))
    delete answers[LOG]
    await act(() => result.current.refreshLog().catch(() => {}))
    expect(result.current).toMatchObject({ syncLog: [{ status: 'ok' }], logError: null })
  })
})

describe('the state of the brokers', () => {
  const after = async (iso, minutes) => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(iso))
    read()
    await act(() => vi.advanceTimersByTimeAsync(minutes * 60_000 + 1000))
    return asked(TRUST)
  }
  it('is read again every few minutes while the market is open, as the brokers are asked', async () => {
    expect(await after('2026-12-30T15:00:00Z', 11)).toBeGreaterThan(1)      // every five, every ten on a touch screen
    expect(asked(LOG)).toBe(1)
  })
  it('hardly at all at the weekend: nothing is asked for then', async () => {
    expect(await after('2027-01-02T15:00:00Z', 11)).toBe(1)
  })
})
