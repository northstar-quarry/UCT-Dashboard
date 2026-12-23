// A BACKGROUND JOIN'S ROWS ARE BUILT BEFORE ITS DISPATCH (2026-12-08, reducer `preIngestLocal`). Synthetic symbols and
// prices only. A lake join ran as one 26-37 ms task (about 70% of it building the rows), and a key pressed meanwhile
// waited for it. The rows are now built ahead, a chunk a task, and the dispatch only merges them.
//   PI1 the entry after a join whose rows were built ahead IS the entry of a join that built them itself, row for row
//   PI2 the dispatch builds nothing again: it reads no price of the raw rows (it reads every one without the build)
//   PI3 the build yields: a task between chunks of PRE_INGEST_CHUNK rows, and one before the fold and the sort
//   PI4 rows built for one series are never used for another: a join on another key builds its own (same result)
//   PI5 built rows are used once: a second dispatch of the same raw rows builds its own
//   PI6 (2026-12-11) a saved copy's payload: rows built with its stamps (series_rev, adj_basis) are used by its dispatch,
//       and rows built with other stamps (or none) are not: the dispatch builds its own (same entry either way)
// (2026-12-22) A lake load's rows are built as the lake's (`source` 'lake', as network.lakeSeed builds them): they carry
// the lake's mark (reducer `_lakeContradicts`), and rows built without it are not used by a lake dispatch
// (reducer.lakeOverSaved L7).
import { describe, it, expect } from 'vitest'
import { reduce, initialState, preIngestLocal, __preIngestedFor, PRE_INGEST_CHUNK } from './reducer'
import { keyOf, ACTION } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const ctx = { nowMs: etUnix('2026-11-18', 691) * 1000, streamLive: true }
const K = keyOf({ sym: 'PREING', tf: '5' })
const K2 = keyOf({ sym: 'PREING', tf: '15' })
/** `n` 5-minute rows over the sessions before 2026-11-18, oldest first, each counting the reads of its `o`. */
function rawRows(n, reads) {
  const out = []
  const days = ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-16', '2026-11-17']
  for (let i = 0; i < n; i++) {
    const t = etUnix(days[Math.floor(i / 78) % days.length], 570 + (i % 78) * 5) - Math.floor(i / (78 * days.length)) * 14 * 86400
    const row = { t, h: 101 + (i % 7), l: 99, c: 100.5, v: 10 + i }
    Object.defineProperty(row, 'o', { enumerable: true, get() { reads.n += 1; return 100 } })
    out.push(row)
  }
  return out
}
const join = (state, bars) => reduce(state, { type: ACTION.LAKE_HIT, key: state.key, payload: { sym: 'PREING', bars } }, ctx)
const plain = (bars) => bars.map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, src: b.src }))

describe('a background join builds its rows before its dispatch (preIngestLocal)', () => {
  it('PI1 + PI2 the same entry, and the dispatch reads no raw price', async () => {
    const r0 = { n: 0 }
    const expected = join(initialState(K, ctx), rawRows(300, r0))
    expect(expected.bars.length).toBeGreaterThan(200)
    expect(r0.n).toBeGreaterThanOrEqual(300)                 // the control: a join that builds its rows reads every one

    const reads = { n: 0 }
    const raw = rawRows(300, reads)
    const s0 = initialState(K, ctx)
    expect(await preIngestLocal(raw, s0, null, null, 'lake')).toBe(true)
    expect(__preIngestedFor(raw)).toBe(true)
    reads.n = 0
    const got = join(s0, raw)
    expect(reads.n).toBe(0)
    expect(plain(got.bars)).toEqual(plain(expected.bars))
    expect(got.status).toBe(expected.status)
    expect(got.lakeOnly).toBe(expected.lakeOnly)
  })

  it('PI3 a task between chunks, and one before the fold and the sort', async () => {
    const n = PRE_INGEST_CHUNK * 2 + 10
    const reads = { n: 0 }
    const seen = []
    const raw = rawRows(n, reads)
    await preIngestLocal(raw, initialState(K, ctx), () => { seen.push(reads.n); return Promise.resolve() })
    // after the first chunk, after the second, and after the last rows (before the fold): never the whole copy in one go
    expect(seen).toEqual([PRE_INGEST_CHUNK, PRE_INGEST_CHUNK * 2, n])
  })

  it('PI4 rows built for one series are not used for another', async () => {
    const reads = { n: 0 }
    const raw = rawRows(300, reads)
    await preIngestLocal(raw, initialState(K, ctx), null, null, 'lake')
    const expected = join(initialState(K2, ctx), rawRows(300, { n: 0 }))
    reads.n = 0
    const got = join(initialState(K2, ctx), raw)
    expect(reads.n).toBeGreaterThanOrEqual(300)              // built again, for the 15-minute entry
    expect(plain(got.bars)).toEqual(plain(expected.bars))
  })

  it('PI5 used once', async () => {
    const reads = { n: 0 }
    const raw = rawRows(300, reads)
    const s0 = initialState(K, ctx)
    await preIngestLocal(raw, s0, null, null, 'lake')
    join(s0, raw)
    expect(__preIngestedFor(raw)).toBe(false)
    reads.n = 0
    join(s0, raw)
    expect(reads.n).toBeGreaterThanOrEqual(300)
  })

  it('PI6 a saved copy is built with the stamps of its own payload', async () => {
    const payload = (bars) => ({ bars, series_rev: 7, adj_basis: 'b1', saved_at: 1, repair_from: null })
    const hit = (state, bars) => reduce(state, { type: ACTION.IDB_HIT, key: state.key, gen: state.gen, payload: payload(bars) }, ctx)
    const expected = hit(initialState(K, ctx), rawRows(300, { n: 0 }))
    expect(expected.bars.length).toBeGreaterThan(200)

    const reads = { n: 0 }
    const raw = rawRows(300, reads)
    const s0 = initialState(K, ctx)
    await preIngestLocal(raw, s0, null, payload(raw))
    reads.n = 0
    const got = hit(s0, raw)
    expect(reads.n).toBe(0)                                   // built with the same stamps: used
    expect(plain(got.bars)).toEqual(plain(expected.bars))

    const reads2 = { n: 0 }
    const raw2 = rawRows(300, reads2)
    await preIngestLocal(raw2, s0, null, null, 'lake')        // built as a lake load (no stamps)
    reads2.n = 0
    const got2 = hit(s0, raw2)
    expect(reads2.n).toBeGreaterThanOrEqual(300)              // another stamp: built again in the dispatch
    expect(plain(got2.bars)).toEqual(plain(expected.bars))
  })
})
