// useTradeExchangeNewsDay and the first slice kept in memory (review of #3726, F3 and F4): a view seen before has its rows
// in the FIRST render that takes its key (no loading render before them), and a refresh that fails leaves them marked.
// Every render of the hook is logged in the render phase, so nothing an act() flushes afterwards can hide a frame.
import { renderHook, waitFor, act } from '@testing-library/react'
import { beforeEach, expect, test, vi } from 'vitest'

const net = vi.hoisted(() => ({ calls: [], hold: false, fail: false, waiting: [] }))
vi.mock('../../../lib/tradeExchangeNewsStreamManager', () => ({
  fetchDay: async (body) => {
    net.calls.push(body)
    if (net.hold) await new Promise((go) => net.waiting.push(go))
    if (net.fail) throw new Error('archive down')
    const seqs = body.symbol === 'NVDA' ? [3, 2] : body.symbol === 'AMD' ? [4, 1] : []
    return { items: seqs.map((seq) => ({ type: 'headline', epoch: 'e', seq, id: `id${seq}`, content: `row ${seq}`,
      tickers: [body.symbol], category: 'News', received_at_ms: 1_800_000_000_000 + seq })), total: seqs.length, top: seqs[0] || 0 }
  },
  fetchDays: async () => ({ days: [], today: null }),
}))

import useTradeExchangeNewsDay from './useTradeExchangeNewsDay'
import { dayRequest } from './tradeExchangeNewsModel'
import { __resetFirstSliceForTests } from './tradeExchangeNewsFirstSlice'

const FEED = { epoch: 'e', status: 'live', items: [] }
const NONE = []
const REQ = { NVDA: dayRequest({ linkedSym: 'NVDA' }), AMD: dayRequest({ linkedSym: 'AMD' }), TSLA: dayRequest({ linkedSym: 'TSLA' }) }
let log
const seqsOf = (d) => d.rows.filter((r) => r && r.seq != null).map((r) => r.seq)
const mount = (sym) => renderHook(({ s }) => {
  const d = useTradeExchangeNewsDay({ feed: FEED, matches: NONE, request: REQ[s], enabled: true, history: true })
  log.push({ sym: s, seqs: seqsOf(d), loading: d.loading, fromMemory: d.fromMemory, refreshing: d.refreshing })
  return d
}, { initialProps: { s: sym } })
const release = () => act(async () => { const w = net.waiting; net.waiting = []; net.hold = false; for (const go of w) go() })

beforeEach(() => { log = []; net.calls = []; net.hold = false; net.fail = false; net.waiting = []; __resetFirstSliceForTests() })

test('F3 a seen view: the first render with its key already has its rows, marked; no render of it is loading or empty', async () => {
  const h = mount('NVDA')
  await waitFor(() => expect(seqsOf(h.result.current)).toEqual([3, 2]))
  h.rerender({ s: 'AMD' })
  await waitFor(() => expect(seqsOf(h.result.current)).toEqual([4, 1]))
  net.hold = true
  log = []
  h.rerender({ s: 'NVDA' })
  expect(log[0], 'the first render after the change').toEqual({ sym: 'NVDA', seqs: [3, 2], loading: false, fromMemory: true, refreshing: false })
  expect(log.filter((e) => e.seqs.join() !== '3,2' || e.loading), 'a render of the seen view without its rows').toEqual([])
  expect(log.at(-1).refreshing).toBe(true)                       // its own read is out
  expect(net.calls.at(-1)).toMatchObject({ symbol: 'NVDA', history: true })
  await release()
  await waitFor(() => expect(h.result.current.fromMemory).toBe(false))
  expect(seqsOf(h.result.current)).toEqual([3, 2])
})

test('F3 CONTROL a view never seen: its first render has no rows and is loading; never another view rows', async () => {
  const h = mount('NVDA')
  await waitFor(() => expect(seqsOf(h.result.current)).toEqual([3, 2]))
  net.hold = true
  log = []
  h.rerender({ s: 'AMD' })
  expect(log[0]).toMatchObject({ sym: 'AMD', seqs: [], loading: true, fromMemory: false })
  expect(log.filter((e) => e.seqs.length), 'the last view rows under the new key').toEqual([])
  await release()
  await waitFor(() => expect(seqsOf(h.result.current)).toEqual([4, 1]))
})

test('F4 the refresh of a seen view fails: its rows stay and stay marked as from memory, no longer refreshing', async () => {
  const h = mount('NVDA')
  await waitFor(() => expect(seqsOf(h.result.current)).toEqual([3, 2]))
  h.rerender({ s: 'AMD' })
  await waitFor(() => expect(seqsOf(h.result.current)).toEqual([4, 1]))
  net.hold = true
  h.rerender({ s: 'NVDA' })
  net.fail = true
  await release()
  await waitFor(() => expect(h.result.current.error).toBeTruthy())
  expect(seqsOf(h.result.current)).toEqual([3, 2])
  expect(h.result.current.fromMemory, 'the mark was dropped on a failed refresh').toBe(true)
  expect(h.result.current.refreshing).toBe(false)
})
