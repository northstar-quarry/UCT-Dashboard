// One question for the page about the lists every stock is on: how often it is asked, and what stands when an answer does not come.
import { act, renderHook } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import useOnLists, { ON_LISTS_URL } from './useOnLists'

const SAID = { lists: [{ id: 'starter_a', name: 'A list' }], on: { AAA: [0] } }, NEXT = { ...SAID, on: { BBB: [0] } }
let replies, asked
const wrapper = ({ children }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>
const pass = ms => act(() => vi.advanceTimersByTimeAsync(ms))
beforeEach(() => {
  vi.useFakeTimers()
  asked = 0
  vi.stubGlobal('fetch', vi.fn(async url => {
    if (url !== ON_LISTS_URL) throw new Error(`not this one's to ask: ${url}`)
    const said = replies[Math.min(asked++, replies.length - 1)]
    return said ? { ok: true, status: 200, json: async () => said } : { ok: false, status: 503, json: async () => ({ detail: 'restarting' }) }
  }))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

test('a card opened a moment later has the answer at once and asks nothing', async () => {
  replies = [SAID, NEXT]
  const { result, rerender } = renderHook(({ later }) => [useOnLists(), useOnLists(later)], { wrapper, initialProps: { later: false } })
  await pass(0)
  expect(result.current).toEqual([SAID, null])
  await pass(5_000)
  rerender({ later: true })
  expect(result.current).toEqual([SAID, SAID])
  await pass(1_000)
  expect(asked).toBe(1)
})

test('it is asked again every minute, and one that fails leaves the last answer standing until the next comes', async () => {
  replies = [SAID, null, null, NEXT, SAID]
  const { result, unmount } = renderHook(() => useOnLists(), { wrapper })
  await pass(0)
  expect([asked, result.current]).toEqual([1, SAID])
  await pass(60_000)
  expect([asked, result.current]).toEqual([2, SAID])
  await pass(20_000)
  expect([asked, result.current]).toEqual([3, SAID])
  await pass(20_000)
  expect([asked, result.current]).toEqual([4, NEXT])
  await pass(80_000) // and the minute goes on
  expect([asked, result.current]).toEqual([5, SAID])
  unmount()
  await pass(300_000)
  expect(asked).toBe(5)
})

test('a page that opened while the site was down has the answer when it is back', async () => {
  replies = [null, SAID]
  const { result } = renderHook(() => useOnLists(), { wrapper })
  await pass(0)
  expect(result.current).toBeNull()
  await pass(20_000)
  expect(result.current).toEqual(SAID)
})

test('nothing is asked where no card needs it', async () => {
  replies = [SAID]
  const { result } = renderHook(() => useOnLists(false), { wrapper })
  await pass(120_000)
  expect([asked, result.current]).toEqual([0, null])
})
