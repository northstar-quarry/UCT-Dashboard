// A PRESS'S LOCAL COPY IS BUILT BEFORE ITS DISPATCH (2026-12-11, persist `_buildAhead`). Synthetic symbols and prices only.
// The heap profile of 78 typed presses on production put 17.5 MB of each press's allocations in `_toBars` inside the
// dispatch of a saved (IndexedDB) or device copy: a 30k-row history built in the one task that also merges it. The rows
// are now built ahead, PRE_INGEST_CHUNK rows a task, and the dispatch only merges them.
//   BA1 a 30k-row saved copy (tail + deep history): neither IDB_HIT dispatch reads a raw price (no `_toBars` work), the
//       page's counter of rows built inside a local copy's dispatch does not move, and the entry is the one a dispatch
//       that built the rows itself makes, row for row
//   BA2 the build yields: never more than PRE_INGEST_CHUNK rows read between two tasks
//   BA3 still ONE PAINT: the tail and the history are dispatched in the same task (no task between them)
//   BA4 a 30k-row device copy read by the hydrate: its DEVICE_HIT dispatch reads no raw price, same entry
//   BA5 the control: a copy of one chunk or less adds no task before its dispatch (built there, as before)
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
// the saved history shares its newest rows with the tail: an unstamped segment joins only where shared rows prove its basis
const OVERLAP = 200
/** `n` 5-minute regular-session rows on consecutive weekdays from 2024-01-02, oldest first; each read of `o` is counted. */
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
const settle = async (until) => { for (let i = 0; i < 200 && !until(); i++) await new Promise((r) => { setTimeout(r, 0) }) }

/** A real registry and persist over `io` / `device`; every dispatch notes the price reads it made and the yields before it. */
function rig({ io, device = null, reads }) {
  const registry = createRegistry()
  const log = []
  const yields = []          // the price reads seen at each yield
  const dispatch = registry.dispatch.bind(registry)
  registry.dispatch = (key, action, extra) => {
    const r0 = reads.n
    const out = dispatch(key, action, extra)
    log.push({ type: action.type, history: !!action.payload?.history, n: action.payload?.bars?.length ?? 0, reads: reads.n - r0, yieldsBefore: yields.length })
    return out
  }
  const yieldTask = () => { yields.push(reads.n); return Promise.resolve() }
  const fullIo = { memPeekEntry: () => null, memPutMonotonic: () => {}, idbGet: async () => null, idbGetHistoryEntry: async () => null,
    idbPutMonotonic: async () => null, idbPutHistory: async () => null, ...io }
  const persist = createPersist({ registry, io: fullIo, device, idle: (fn) => fn(), lastInput: () => 0, yieldTask })
  return { registry, persist, log, yields }
}

/** The entry a dispatch that builds its own rows makes from the same two records (fresh rows, no counting). */
function expectedSaved(K, deepN) {
  const all = rawRows(N, null)
  const ctx = { nowMs: Date.now() }
  let s = initialState(K, ctx)
  s = reduce(s, { type: ACTION.IDB_HIT, key: K, gen: s.gen, payload: { bars: all.slice(deepN), saved_at: 1, repair_from: null } }, ctx)
  s = reduce(s, { type: ACTION.IDB_HIT, key: K, gen: s.gen, payload: { bars: all.slice(0, deepN + OVERLAP), history: true } }, ctx)
  return s
}

describe('a local copy the press applies is built before its dispatch', () => {
  it('BA1-BA3 a 30k-row saved copy: the dispatches only merge, in chunks of one task each, still one paint', async () => {
    const K = keyOf({ sym: 'BAHEAD', tf: '5' })
    const reads = { n: 0 }
    const all = rawRows(N, reads)
    const deepN = N - 1000
    const { registry, persist, log, yields } = rig({ reads, io: {
      idbGet: async () => ({ bars: all.slice(deepN), savedAt: 1, meta: null }),
      idbGetHistoryEntry: async () => ({ bars: all.slice(0, deepN + OVERLAP), meta: null }),
    } })
    const c0 = ingestCounts()
    await persist.hydrate(K, { urgent: true })
    const hits = log.filter((a) => a.type === ACTION.IDB_HIT)
    expect(hits.map((h) => [h.history, h.n])).toEqual([[false, 1000], [true, deepN + OVERLAP]])
    // BA1 no raw price read inside either dispatch, and the page counter agrees
    expect(hits.map((h) => h.reads)).toEqual([0, 0])
    expect(ingestCounts().dispatchLocal - c0.dispatchLocal).toBe(0)
    expect(reads.n, 'the control: the rows were built (every price read once, ahead)').toBeGreaterThanOrEqual(N)
    const want = expectedSaved(K, deepN)
    expect(want.bars.length).toBeGreaterThan(N * 0.9)   // (the session clamp drops the fixture's holiday and half-day rows)
    expect(ingestCounts().aheadUsed - c0.aheadUsed).toBeGreaterThanOrEqual(want.bars.length)
    expect(plain(registry.peek(K).bars)).toEqual(plain(want.bars))
    // BA2 never more than one chunk of rows between two tasks
    const marks = [0, ...yields]
    for (let i = 1; i < marks.length; i++) expect(marks[i] - marks[i - 1]).toBeLessThanOrEqual(PRE_INGEST_CHUNK)
    expect(yields.length).toBeGreaterThanOrEqual(Math.ceil(N / PRE_INGEST_CHUNK))
    // BA3 the two dispatches land in one task
    expect(hits[0].yieldsBefore).toBe(hits[1].yieldsBefore)
    expect(hits[0].yieldsBefore).toBe(yields.length)
  })

  it('BA4 a 30k-row device copy read by the hydrate: its dispatch only merges', async () => {
    const K = keyOf({ sym: 'BADEV', tf: '5' })
    const reads = { n: 0 }
    let rows = null
    const make = () => rawRows(N, reads)
    const cols = {}
    const hit = { n: N, get rows() { return rows || (rows = make()) }, through: null, savedAt: 1, formingT: null, wholeFrom: null, of: cols }
    const device = { peek: () => null, read: async () => hit }
    const { registry, persist, log } = rig({ reads, device })
    const c0 = ingestCounts()
    await persist.hydrate(K, { urgent: true })
    await settle(() => log.some((a) => a.type === ACTION.DEVICE_HIT))
    const dh = log.filter((a) => a.type === ACTION.DEVICE_HIT)
    expect(dh.length).toBe(1)
    expect(dh[0].n).toBe(N)
    expect(dh[0].reads).toBe(0)
    expect(ingestCounts().dispatchLocal - c0.dispatchLocal).toBe(0)
    expect(registry.peek(K).source).toBe('device')
    const ctx = { nowMs: Date.now() }
    const s0 = initialState(K, ctx)
    const want = reduce(s0, { type: ACTION.DEVICE_HIT, key: K, gen: s0.gen, payload: { sym: 'BADEV', bars: rawRows(N, null), saved_at: 1, through: null } }, ctx)
    expect(plain(registry.peek(K).bars)).toEqual(plain(want.bars))
  })

  it('BA5 the control: a copy of one chunk or less is built in its dispatch, with no task before it', async () => {
    const K = keyOf({ sym: 'BASMALL', tf: '5' })
    const reads = { n: 0 }
    const all = rawRows(PRE_INGEST_CHUNK, reads)
    const { log, yields, persist } = rig({ reads, io: {
      idbGet: async () => ({ bars: all.slice(PRE_INGEST_CHUNK / 2), savedAt: 1, meta: null }),
      idbGetHistoryEntry: async () => ({ bars: all.slice(0, PRE_INGEST_CHUNK / 2), meta: null }),
    } })
    await persist.hydrate(K, { urgent: true })
    const hits = log.filter((a) => a.type === ACTION.IDB_HIT)
    expect(hits.length).toBe(2)
    expect(yields.length).toBe(0)
    expect(hits[0].reads + hits[1].reads).toBeGreaterThanOrEqual(PRE_INGEST_CHUNK)
  })
})
