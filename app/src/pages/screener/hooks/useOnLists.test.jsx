// One question for the page about the lists every stock is on: how often it is asked, and what stands when an answer does not come.
import { act, renderHook } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
vi.hoisted(() => { delete window.ontouchstart }) // a computer: the helper reads this once, at import, and asks half as often on a phone
import useOnLists, { ON_LISTS_URL } from './useOnLists'
import { shouldRetryOnErrorAppWide } from '../../../lib/swrRetry'

const SAID = { lists: [{ id: 'starter_a', name: 'A list' }], on: { AAA: [0] } }, NEXT = { ...SAID, on: { BBB: [0] } }
const DURING = '2026-12-28T16:00:00Z', NIGHT = '2026-12-29T06:00:00Z'
let replies, asked
// as App.jsx sets it for every request of the site
const wrapper = ({ children }) => <SWRConfig value={{ provider: () => new Map(), errorRetryCount: 3, shouldRetryOnError: shouldRetryOnErrorAppWide }}>{children}</SWRConfig>
const pass = ms => act(() => vi.advanceTimersByTimeAsync(ms))
const at = when => { vi.useFakeTimers(); vi.setSystemTime(new Date(when)) }
beforeEach(() => {
  at(DURING)
  asked = 0
  vi.stubGlobal('fetch', vi.fn(async url => {
    if (url !== ON_LISTS_URL) throw new Error(`not this one's to ask: ${url}`)
    const said = replies[Math.min(asked++, replies.length - 1)]
    return typeof said === 'number' ? new Response(JSON.stringify({ detail: 'not now' }), { status: said }) : new Response(JSON.stringify(said), { status: 200 })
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
  replies = [SAID, 503, NEXT, SAID]
  const { result } = renderHook(() => useOnLists(), { wrapper })
  await pass(0)
  expect([asked, result.current]).toEqual([1, SAID])
  await pass(60_000)
  expect([asked, result.current]).toEqual([2, SAID])
  await pass(12_000)
  expect([asked, result.current]).toEqual([3, NEXT])
  await pass(60_000) // and the minute goes on
  expect([asked, result.current]).toEqual([4, SAID])
})

test('while nothing trades it is asked every ten minutes', async () => {
  at(NIGHT)
  replies = [SAID, NEXT]
  const { result } = renderHook(() => useOnLists(), { wrapper })
  await pass(0)
  await pass(590_000)
  expect([asked, result.current]).toEqual([1, SAID])
  await pass(20_000)
  expect([asked, result.current]).toEqual([2, NEXT])
})

test('a member who is refused is not asked for again, and nothing is asked where no card needs it', async () => {
  replies = [403]
  const { result } = renderHook(() => useOnLists(), { wrapper })
  await pass(300_000)
  expect([asked, result.current]).toEqual([1, null])
  renderHook(() => useOnLists(false), { wrapper })
  await pass(300_000)
  expect(asked).toBe(1)
})
