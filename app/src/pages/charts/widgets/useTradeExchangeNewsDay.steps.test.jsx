// useTradeExchangeNewsDay's further steps (review of #3766): each end of the list fetches one cursor at a time and never
// the same cursor twice, and a step that keeps failing waits before it is asked again.
//   P1 (red first) both ends asked twice in one tick (both edges of a short, time-jumped list answering in one observer
//      callback): one request per end; a stale ask after they land (a closure from before) fetches nothing
//   P2 (red first) a step that keeps failing is not fetched again while the list keeps asking; after the wait it is,
//      and when it answers the rows land and the error clears
//   P3 the wait: 1 s, doubling, at most 30 s
//   P4 (review of #3768) each end wakes on its own wait: the other end failing later never cancels it
//   P5 (review of #3768) a new view starts its ends afresh: an earlier view's failed step holds back nothing
// The day server is faked; synthetic rows only.
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const net = vi.hoisted(() => ({ calls: [], fail: false, hold: false, waiting: [] }))
vi.mock('../../../lib/tradeExchangeNewsStreamManager', () => {
  const H = (seq) => ({ type: 'headline', epoch: 'e', seq, id: `id${seq}`, content: `SYNTHETIC: row ${seq}`, tickers: ['NVDA'],
    category: 'News', received_at_ms: 1_790_000_000_000 + seq * 1000 })
  return {
    fetchDay: async (body) => {
      net.calls.push(body)
      if (net.hold) await new Promise((go) => net.waiting.push(go))
      if (!body.cursor) {
        return { items: [H(50), H(49)], total: 2, has_older: true, older_cursor: ['o', 1], has_newer: true, newer_cursor: ['n', 1] }
      }
      if (net.fail) throw new Error('archive down')
      const [end, n] = body.cursor
      return end === 'o'
        ? { items: [H(49 - 2 * n + 1), H(49 - 2 * n)], total: 2, has_older: n < 3, older_cursor: ['o', n + 1] }
        : { items: [H(50 + 2 * n), H(49 + 2 * n)], total: 2, has_newer: n < 3, newer_cursor: ['n', n + 1] }
    },
    fetchDays: async () => ({ days: [], today: null }),
  }
})

import useTradeExchangeNewsDay, { stepBackoffMs } from './useTradeExchangeNewsDay'
import { dayRequest } from './tradeExchangeNewsModel'
import { __resetFirstSliceForTests } from './tradeExchangeNewsFirstSlice'

const FEED = { epoch: 'e', status: 'live', items: [] }
const NONE = []
const REQ = dayRequest({ linkedSym: 'NVDA' })
const steps = () => net.calls.filter((b) => b.cursor)
const release = () => act(async () => { const w = net.waiting; net.waiting = []; net.hold = false; for (const go of w) go() })

const renders = { n: 0 }
async function mountJumped() {
  const h = renderHook(() => {
    renders.n++
    return useTradeExchangeNewsDay({ feed: FEED, matches: NONE, request: REQ, enabled: true, history: false })
  })
  act(() => h.result.current.select('2026-10-20'))                // a past day: a list with both ends to load
  await waitFor(() => expect(h.result.current.hasOlder && h.result.current.hasNewer).toBe(true))
  expect(h.result.current.rows.length, 'CONTROL: the first slice').toBe(2)
  return h
}

beforeEach(() => { net.calls = []; net.fail = false; net.hold = false; net.waiting = []; renders.n = 0; __resetFirstSliceForTests() })
afterEach(() => { vi.useRealTimers() })

test('P1 (red first) both ends asked twice in one tick: one request per end; a stale ask after they land fetches nothing', async () => {
  const h = await mountJumped()
  const stale = h.result.current
  net.hold = true
  act(() => { stale.loadOlder(); stale.loadNewer(); stale.loadOlder(); stale.loadNewer() })
  expect(steps().map((b) => b.cursor.join(':')).sort(), 'requests for two ends asked twice').toEqual(['n:1', 'o:1'])
  await release()
  await waitFor(() => expect(h.result.current.rows.length).toBe(6))
  act(() => { stale.loadOlder(); stale.loadNewer() })              // closures from before the steps landed
  expect(steps().length, 'a cursor fetched again').toBe(2)
  act(() => { h.result.current.loadOlder(); h.result.current.loadNewer() })
  await waitFor(() => expect(steps().map((b) => b.cursor.join(':')).sort()).toEqual(['n:1', 'n:2', 'o:1', 'o:2']))
})

test('P2 (red first) a step that keeps failing waits before it is fetched again; when it answers the rows land', async () => {
  const h = await mountJumped()
  net.fail = true
  // the list re-asks after every render while the end is in reach: here every 10 ms for 400 ms
  for (let i = 0; i < 40; i++) {
    act(() => h.result.current.loadOlder())
    await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
  }
  expect(h.result.current.error, 'CONTROL: the step failed').toBeTruthy()
  expect(steps().length, 'steps fetched in 400 ms of asking after a failure').toBe(1)
  const before = h.result.current.loadOlder
  // the wait ends: the hook re-renders with a new ask (the list's check is a function of it), and it fetches again
  await waitFor(() => expect(h.result.current.loadOlder).not.toBe(before), { timeout: 2500 })
  net.fail = false
  act(() => h.result.current.loadOlder())
  await waitFor(() => expect(h.result.current.rows.length).toBe(4))
  expect(steps().length).toBe(2)
  expect(h.result.current.error, 'the error kept after the archive answered').toBe(null)
})

test('P3 the wait after the n-th failure in a row: 1 s, doubling, at most 30 s', () => {
  expect([1, 2, 3, 4, 5, 6, 7].map(stepBackoffMs)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000])
})

test('P4 each end wakes on its own wait: the other end failing later never cancels it', async () => {
  const h = await mountJumped()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const run = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  net.fail = true
  act(() => h.result.current.loadOlder())
  await run(0)                                                    // older fails: 1 s
  await run(1000)
  act(() => h.result.current.loadOlder())
  await run(0)                                                    // older fails again: 2 s, until t = 3 s
  expect(steps().length, 'CONTROL: older asked twice').toBe(2)
  await run(100)
  act(() => h.result.current.loadNewer())
  await run(0)                                                    // newer fails: 1 s, until t = 2.1 s
  await run(1000)                                                 // t = 2.1 s: newer's wake
  const woken = renders.n
  await run(1000)                                                 // t = 3.1 s: older's wait is over
  expect(renders.n, 'older never woken: its timer was cancelled by newer failing').toBeGreaterThan(woken)
  act(() => h.result.current.loadOlder())
  await run(0)
  expect(steps().filter((b) => b.cursor[0] === 'o').length, 'CONTROL: asked after its wake, older fetches').toBe(3)
})

test('P5 a new view starts its ends afresh: an earlier view failed step holds back nothing', async () => {
  const h = await mountJumped()
  net.fail = true
  act(() => h.result.current.loadOlder())
  await waitFor(() => expect(h.result.current.error).toBeTruthy())
  const n = steps().length
  net.fail = false
  act(() => h.result.current.select('2026-10-21'))                // another day: a new view, inside the old wait
  await waitFor(() => expect(h.result.current.dateKey === '2026-10-21' && h.result.current.hasOlder
    && h.result.current.rows.length === 2).toBe(true))
  act(() => h.result.current.loadOlder())
  expect(steps().length, 'the new view first step held back by the old view wait').toBe(n + 1)
  expect(steps().at(-1).date).toBe('2026-10-21')
})
