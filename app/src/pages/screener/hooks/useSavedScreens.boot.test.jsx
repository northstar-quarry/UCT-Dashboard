// The Screener's first list waits for the member's screens, so the page asks for them as it loads (lib/bootFetch.js) and
// this hook takes that answer: once, and only for the member the page's own sign-in check named.
import { renderHook, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SAVED_SCREENS_URL, __resetBootFetchForTests, noteBootUser, startBootFetches } from '../../../lib/bootFetch'
import useSavedScreens from './useSavedScreens'

let user = 'A'
vi.mock('../../../lib/prefsSession', async (real) => ({ ...(await real()), prefsUser: () => user }))
const says = (name, ok = true) => ({ ok, status: ok ? 200 : 503, clone() { return this }, json: async () => ({ saved: [{ id: 1, name }], starters: [] }) })
const wrapper = ({ children }) => <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false, dedupingInterval: 0 }}>{children}</SWRConfig>
const open = () => renderHook(() => useSavedScreens(), { wrapper })
const boot = answer => startBootFetches({ path: '/screener', storage: { getItem: () => null }, fetchImpl: u => (u === SAVED_SCREENS_URL ? answer() : Promise.resolve({ ok: false, clone() { return this } })) })

describe('the saved screens asked for as the page loads', () => {
  beforeEach(() => { user = 'A'; globalThis.fetch = vi.fn(async () => says('asked by the hook')) })
  afterEach(() => __resetBootFetchForTests())

  it('are the first answer, with no second request, and the next read asks again', async () => {
    boot(async () => says('asked with the page')); noteBootUser('A')
    const first = open()
    await waitFor(() => expect(first.result.current.saved?.[0]?.name).toBe('asked with the page'))
    expect(globalThis.fetch).not.toHaveBeenCalled()
    const second = open()
    await waitFor(() => expect(second.result.current.saved?.[0]?.name).toBe('asked by the hook'))
  })

  it('are never shown to another member', async () => {
    boot(async () => says("someone else's")); noteBootUser('B')
    const { result } = open()
    await waitFor(() => expect(result.current.saved?.[0]?.name).toBe('asked by the hook'))
  })

  it('that never arrived are asked for again, and a refusal is still a refusal', async () => {
    boot(() => Promise.reject(new Error('offline'))); noteBootUser('A')
    const { result } = open()
    await waitFor(() => expect(result.current.saved?.[0]?.name).toBe('asked by the hook'))
    __resetBootFetchForTests()
    boot(async () => says('', false)); noteBootUser('A')
    const refused = open()
    await waitFor(() => expect(refused.result.current.error).toBeTruthy())
  })
})
