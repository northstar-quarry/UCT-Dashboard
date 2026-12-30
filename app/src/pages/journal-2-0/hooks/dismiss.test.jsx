/** "Dismiss" on a heads-up or a suggestion: a server that refuses is an error for whoever asked, as a lost connection is. */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { SWRConfig } from 'swr'
import useInterventions from './useInterventions'
import useProfileSuggestions from './useProfileSuggestions'

const wrapper = ({ children }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
const answers = (ok) => vi.stubGlobal('fetch', vi.fn(async (url, o) => (o?.method === 'POST'
  ? { ok, status: ok ? 200 : 500, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ interventions: [{ id: 'i1' }], suggestions: [{ id: 'i1' }] }) })))
afterEach(() => vi.unstubAllGlobals())

describe.each([['heads-up', useInterventions, 'interventions'], ['suggestion', useProfileSuggestions, 'suggestions']])('dismissing a %s', (_, useList, key) => {
  it('a refusal throws', async () => {
    answers(false)
    const { result } = renderHook(() => useList('acc-1'), { wrapper })
    await waitFor(() => expect(result.current[key]).toHaveLength(1))
    await expect(result.current.dismiss('i1')).rejects.toThrow('500')
  })
  it('an accepted one reads the list again', async () => {
    answers(true)
    const { result } = renderHook(() => useList('acc-1'), { wrapper })
    await waitFor(() => expect(result.current[key]).toHaveLength(1))
    const reads = () => globalThis.fetch.mock.calls.filter(([, o]) => o?.method !== 'POST').length
    const before = reads()
    await act(() => result.current.dismiss('i1'))
    expect(reads()).toBe(before + 1)
  })
})
