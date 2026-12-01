// ⚡ (2026-11-30, the smoothness sweep: an idle persist ran as ONE 1.0-1.3 s task, 3-4 times per ~5 min; persist.js
// encodeMeta's per-row hash its self time) the persist encode is SLICED and a frozen row's fingerprint is computed once.
//   P1 encodeForPersist gives exactly what toCacheRows + encodeMeta give (seeded sessions, plain and rich)
//   P2 a deep series (30,000 rows) is encoded in slices: no slice runs past the slice budget (a fake clock: each row costs
//      a fixed time), and it yields between them
//   P3 a re-encode of the same frozen rows computes no fingerprint again (only new rows are hashed)
import { describe, it, expect, vi } from 'vitest'
import { reduce, initialState } from './reducer'
import { toCacheRows, encodeMeta, encodeForPersist, __rowHashStats } from './persist'
import { forSeeds, simulateIntraday } from './__fixtures__/seededSeries'

function settledState(sim) {
  const nowMs = sim.nowSec * 1000
  let s = initialState(sim.key, { nowMs })
  for (const e of sim.events) s = reduce(s, e.action, { nowMs, streamLive: true, ...(e.ctx || {}) })
  return reduce(s, sim.settle, { nowMs })
}

describe('the persist encode is sliced and its row fingerprints remembered', () => {
  it('P1 the sliced encode equals the one-step encode', async () => {
    let n = 0
    const sims = []
    forSeeds(24, 81000, (r) => { sims.push(simulateIntraday(r, { rich: r.chance(0.5) })) })
    for (const sim of sims) {
      vi.setSystemTime(sim.nowSec * 1000)
      const s = settledState(sim)
      if (!s.bars.length) continue
      const got = await encodeForPersist(s, { yieldFn: () => Promise.resolve() })
      expect(got.rows).toEqual(toCacheRows(s))
      expect(got.meta).toEqual(encodeMeta(s))
      n++
    }
    vi.useRealTimers()
    expect(n, 'NON-VACUITY').toBeGreaterThan(5)
  })

  it('P2 a deep series is encoded in slices within the budget, yielding between them', async () => {
    const t0 = 1_700_000_000
    const bars = Array.from({ length: 30_000 }, (_, i) => Object.freeze({ t: t0 + i * 60, o: 1 + i, h: 2 + i, l: 0.5 + i, c: 1.5 + i, v: i }))
    const s = Object.freeze({ key: 'TEST|1', tf: '1', bars, sealedSpans: [[t0, t0 + 30_000 * 60]], completeThrough: t0 + 30_000 * 60 })
    let clock = 0
    let slices = 0
    let sliceStart = 0
    let longest = 0
    // each row "costs" 0.01 ms of the fake clock: the whole series is 300 ms of work
    let reads = 0
    const now = () => { reads += 1; clock += 0.01 * 256; return clock }
    const yieldFn = () => { slices += 1; longest = Math.max(longest, clock - sliceStart); sliceStart = clock; return Promise.resolve() }
    const out = await encodeForPersist(s, { sliceMs: 8, yieldFn, now })
    longest = Math.max(longest, clock - sliceStart)
    expect(out.rows.length).toBe(30_000)
    expect(slices, 'one long task: the encode never yielded').toBeGreaterThan(10)
    // a slice is checked every 256 rows: at most one check step (and the slice's first read) past the budget
    expect(longest, 'a slice ran past its budget').toBeLessThanOrEqual(8 + 2 * 0.01 * 256 + 1e-9)
    expect(reads).toBeGreaterThan(0)
  })

  it('P3 a re-encode of the same frozen rows hashes nothing again', () => {
    let s = null
    const sims = []
    forSeeds(60, 70000, (r) => { sims.push(simulateIntraday(r, { rich: r.chance(0.5) })) })
    for (const sim of sims) {
      vi.setSystemTime(sim.nowSec * 1000)
      const st = settledState(sim)
      // the store's rows, frozen (as the store keeps them)
      const fr = { ...st, bars: st.bars.map((b) => Object.freeze({ ...b })) }
      if (encodeMeta(fr).sealed.t.length > 0) { s = fr; break }
    }
    vi.useRealTimers()
    expect(s, 'NON-VACUITY: a settled series with sealed, frozen rows').not.toBeNull()
    const first = encodeMeta(s)
    const before = __rowHashStats.computed
    const again = encodeMeta(s)
    expect(__rowHashStats.computed - before, 'frozen rows were hashed again').toBe(0)
    expect(again).toEqual(first)
  })
})
