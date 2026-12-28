// The member's option strategies: an open one, one way of ending, or everything that is over however it ended.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'

vi.mock('./useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a1' }) }))
import useJ2OptionStrategies from './useJ2OptionStrategies'

const WAYS = ['open', 'closed', 'expired', 'assigned', 'rolled']
let asked
beforeEach(() => {
  asked = []
  globalThis.fetch = vi.fn(async (url) => {      // the server's own rule: one status by itself, or all of them
    const q = new URL(url, 'http://x').searchParams
    asked.push(Object.fromEntries(q))
    return { ok: true, json: async () => ({ strategies: WAYS.filter((s) => !q.get('status') || q.get('status') === s).map((status) => ({ id: status, status })) }) }
  })
})
const wrapper = ({ children }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
const read = async (opts) => {
  const { result, rerender } = renderHook(() => useJ2OptionStrategies(opts), { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  return { ids: result.current.strategies.map((s) => s.id), result, rerender }
}

describe('useJ2OptionStrategies', () => {
  it('"ended" is every way of ending, and never an open one', async () => {
    expect((await read({ status: 'ended' })).ids).toEqual(['closed', 'expired', 'assigned', 'rolled'])
    expect(asked).toEqual([{ account_id: 'a1' }])      // "ended" is not a word the server knows
  })
  it('one status is asked for by name; none means all', async () => {
    expect((await read({ status: 'open' })).ids).toEqual(['open'])
    expect((await read({})).ids).toEqual(WAYS)
    expect(asked).toEqual([{ account_id: 'a1', status: 'open' }, { account_id: 'a1' }])
  })
  it('the same list is handed back while nothing changed, so a table does not sort again on every draw', async () => {
    const { result, rerender } = await read({ status: 'ended' })
    const first = result.current.strategies
    rerender()
    expect(result.current.strategies).toBe(first)
  })
})
