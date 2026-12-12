// A BACKGROUND HYDRATE (a held warm read) BUILDS THE MEM AND DEVICE ROWS FIRST (2026-12-11, persist
// `_hydrateMemAhead`). Synthetic symbols and prices only. After #4772 the heap rig still counted ~48k rows a press built
// INSIDE a local copy's dispatch, 23.5k of them a mem record's and 20.7k a device copy's (the warms' and the prepare's
// hydrates, through `_hydrateMem`).
//   MA1 a background hydrate (warm, no chart shows the key), a 30k-row mem record: its MEM_HIT dispatch reads no raw price, the page counter of
//       mem rows built in a dispatch does not move, and the entry is the one a building dispatch makes
//   MA2 ...and a 30k-row device copy peeked there: its DEVICE_HIT dispatch reads no raw price
//   MA3 the control: a chart's own hydrate (`urgent`) dispatches the mem record IN THE CALL (no task before its paint),
//       building it there; the counters say so (`local:mem`, `localMax:mem`, `localBig:mem`), and `ingestCounts(true)`
//       zeroes the maxima
//   MA4 (review of #4777) every hydrate that is not a background one applies a 30k-row mem record IN THE CALL: no lane (a
//       prepare's ensure, peekDisplayable, peekBars, holdsBars, noDataNow), and a warm one of a key a chart shows
//   MA5 (review of #4777) a chart's own hydrate landing on a background build TAKES IT OVER: it builds only the rows not
//       built yet, and the background hydrate does not apply the record again
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { createRegistry } from './registry'
import { createPersist } from './persist'
import { reduce, initialState, ingestCounts, PRE_INGEST_CHUNK } from './reducer'
import { keyOf, ACTION } from './types'
import { etUnix } from './__fixtures__/seededSeries'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
beforeAll(() => { installFakeIndexedDB() })

const N = 30_000
function rawRows(n, reads) {
  const out = []
  const day = new Date(Date.UTC(2024, 0, 2))
  while (out.length < n) {
    const wd = day.getUTCDay()
    if (wd !== 0 && wd !== 6) {
      const iso = day.toISOString().slice(0, 10)
      for (let k = 0; k < 78 && out.length < n; k++) {
        const i = out.length
        const row = { t: etUnix(iso, 570 + k * 5), h: 101 + (i % 7), l: 99, c: 100.5, v: 10 + i }
        if (reads) Object.defineProperty(row, 'o', { enumerable: true, get() { reads.n += 1; return 100 } })
        else row.o = 100
        out.push(row)
      }
    }
    day.setUTCDate(day.getUTCDate() + 1)
  }
  return out
}
const plain = (bars) => bars.map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }))

function rig({ mem = null, device = null, reads, yieldTask = () => Promise.resolve(), onScreen = null }) {
  const registry = createRegistry()
  const log = []
  const dispatch = registry.dispatch.bind(registry)
  registry.dispatch = (key, action, extra) => {
    const r0 = reads.n
    const out = dispatch(key, action, extra)
    log.push({ type: action.type, n: action.payload?.bars?.length ?? 0, reads: reads.n - r0 })
    return out
  }
  const io = { memPeekEntry: () => mem, memPutMonotonic: () => {}, idbGet: async () => null, idbGetHistoryEntry: async () => null,
    idbPutMonotonic: async () => null, idbPutHistory: async () => null }
  const persist = createPersist({ registry, io, device, idle: (fn) => fn(), lastInput: () => 0, yieldTask, onScreen })
  return { registry, persist, log }
}

describe('a hydrate no chart paints from builds its mem and device rows first', () => {
  it('MA1 a 30k-row mem record: the dispatch only merges', async () => {
    const K = keyOf({ sym: 'MAHEAD', tf: '5' })
    const reads = { n: 0 }
    const bars = rawRows(N, reads)
    const { registry, persist, log } = rig({ reads, mem: { bars, savedAt: 1, meta: null } })
    const c0 = ingestCounts()
    await persist.hydrate(K, { warm: true })
    const hits = log.filter((a) => a.type === ACTION.MEM_HIT)
    expect(hits.map((h) => [h.n, h.reads])).toEqual([[N, 0]])
    expect(ingestCounts()['local:mem'] ?? 0).toBe(c0['local:mem'] ?? 0)
    expect(reads.n, 'the control: every price read once, ahead').toBeGreaterThanOrEqual(N)
    const s0 = initialState(K, { nowMs: Date.now() })
    const want = reduce(s0, { type: ACTION.MEM_HIT, key: K, gen: s0.gen, payload: { bars: rawRows(N, null), saved_at: 1, repair_from: null } }, { nowMs: Date.now() })
    expect(want.bars.length).toBeGreaterThan(N * 0.9)
    expect(plain(registry.peek(K).bars)).toEqual(plain(want.bars))
  })

  it('MA2 a 30k-row device copy peeked by the same hydrate: its dispatch only merges', async () => {
    const K = keyOf({ sym: 'MADEV', tf: '5' })
    const reads = { n: 0 }
    const cols = {}
    // every peek makes a new hit over the same columns, its rows built once per hit (deviceStore/source.js)
    const peek = () => { let rows = null; return { n: N, get rows() { return rows || (rows = rawRows(N, reads)) }, through: null, savedAt: 1, formingT: null, wholeFrom: null, of: cols } }
    const device = { peek, read: async () => null }
    const { registry, persist, log } = rig({ reads, device })
    await persist.hydrate(K, { warm: true })
    const dh = log.filter((a) => a.type === ACTION.DEVICE_HIT)
    expect(dh.map((h) => [h.n, h.reads])).toEqual([[N, 0]])
    expect(registry.peek(K).source).toBe('device')
  })

  it('MA3 the control: a chart’s own hydrate dispatches in the call, and the counters show it', async () => {
    const K = keyOf({ sym: 'MAURG', tf: '5' })
    const reads = { n: 0 }
    const bars = rawRows(N, reads)
    const { persist, log } = rig({ reads, mem: { bars, savedAt: 1, meta: null } })
    ingestCounts(true)
    const c0 = ingestCounts()
    const run = persist.hydrate(K, { urgent: true })
    expect(log.filter((a) => a.type === ACTION.MEM_HIT).map((h) => h.n), 'no task before a chart paints').toEqual([N])
    await run
    const c1 = ingestCounts(true)
    expect(c1['local:mem'] - (c0['local:mem'] ?? 0)).toBe(N)
    expect(c1['localMax:mem']).toBe(N)
    expect(c1['localBig:mem'] - (c0['localBig:mem'] ?? 0)).toBe(1)
    expect(N).toBeGreaterThan(PRE_INGEST_CHUNK)
    expect(ingestCounts()['localMax:mem'], 'the maxima were not zeroed').toBe(0)
  })

  it('MA4 every hydrate that is not a background one applies the record in the call', async () => {
    for (const [label, opts, onScreen] of [['no lane', undefined, null], ['an empty lane', {}, null], ['warm, a key a chart shows', { warm: true }, () => true]]) {
      const K = keyOf({ sym: 'MASYNC', tf: '5' })
      const reads = { n: 0 }
      const { persist, log, registry } = rig({ reads, mem: { bars: rawRows(N, reads), savedAt: 1, meta: null }, onScreen })
      const run = persist.hydrate(K, opts)
      expect(log.filter((a) => a.type === ACTION.MEM_HIT).map((h) => h.n), label).toEqual([N])
      expect(registry.peek(K).bars.length, label).toBeGreaterThan(N * 0.9)
      await run
    }
  })

  it('MA5 a chart hydrate landing on a background build takes it over', async () => {
    const K = keyOf({ sym: 'MATAKE', tf: '5' })
    const reads = { n: 0 }
    const gates = []
    const yieldTask = () => new Promise((r) => { gates.push(r) })
    const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }
    const step = async () => { await flush(); expect(gates.length).toBeGreaterThan(0); gates.shift()(); await flush() }
    const bars = rawRows(N, reads)
    const { persist, log } = rig({ reads, mem: { bars, savedAt: 1, meta: null }, yieldTask })
    const bg = persist.hydrate(K, { warm: true })
    await step()   // the turn before the build
    await step()   // the first chunk built, the second
    const built = reads.n
    expect(built).toBe(2 * PRE_INGEST_CHUNK)
    const c0 = ingestCounts()
    const fg = persist.hydrate(K, { urgent: true })
    const hits = log.filter((a) => a.type === ACTION.MEM_HIT && a.n > 0)
    expect(hits.map((h) => h.reads), 'the chart rebuilt the rows built already').toEqual([N - built])
    expect((ingestCounts().aheadTaken || 0) - (c0.aheadTaken || 0)).toBe(1)
    while (gates.length) { gates.shift()(); await flush() }
    await Promise.all([bg, fg])
    expect(log.filter((a) => a.type === ACTION.MEM_HIT && a.n > 0).length, 'the record was applied twice').toBe(1)
    // (review of #4777, MEDIUM) the ledger of applied records holds their identity only, never a record or its rows
    const held = persist.__memAppliedForTests()
    expect(held.length).toBe(1)
    for (const a of held) for (const v of Object.values(a)) expect(typeof v === 'object' && v !== null, 'a record is kept alive').toBe(false)
  })
})
