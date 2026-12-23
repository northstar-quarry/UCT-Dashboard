// ⛔ (2026-12-22, builders/volume-flip-1222.md) A SAVED ROW THAT IS A PART OF THE LAKE ROW'S BUCKET: THE LAKE'S WINS.
// Devices hold closed 60m rows the intraday pack froze part-way through their hour. UBER 12-21 09:30 60m, both versions
// read from /api/bars on 12-22: the full hour o 60.28 h 60.87 l 59.83 c 60.25 v 3,466,871 (the sum of its four 15m bars,
// what the lake's minutes resample to) and the frozen one, l 60.215 c 60.30 v 1,734,257 (the hour at ~09:48 ET). The
// lake painted the full hour, a saved copy landed after it and its row won the overlap (its `rev`): 25 of 114 big 60m
// changes in the c-arw A/B were that repaint. `_wins` / `_partOfLake`.
//   L1 (red first) lake, then the saved copy with the frozen row: the lake's row is painted, the rest of the copy joins
//   L2 (red first) the saved copy, then the lake: the lake's row replaces the frozen one before any server answer
//   L3 (red first) a volume-only contradiction beyond the floor (the four prices equal): the lake's row, both orders
//   L4 CONTROL: within the grain (a price 1e-4 apart, a volume 50 shares or 0.05% smaller) the saved row is kept, both orders
//   L5 CONTROL: on an early-close day (R2: the files hold no minute from 13:01) the old rule stands
//   L6 CONTROL: a server row beats the lake's row as ever, and a later saved copy only adds older rows
//   L7 a lake load's rows built AHEAD of its dispatch (network.lakeSeed) carry the lake's mark; a build without it is not used
// ONLY THE FROZEN-PARTIAL SHAPE (review of #6072, F1: the lake equals the VENDOR, not bars-api). Each negative below fails
// exactly ONE clause of `_partOfLake`; every one keeps the saved row (its rev), in both orders:
//   N1 a spike-repaired saved row (GEV 12-14 shape: the lake has the wick, the same volume)       volume clause
//   N2 a thinner lake (the lake's volume SMALLER than the saved row's)                             volume clause
//   N3 a price differs (the close, which the shape leaves free), the volume equal                  volume clause
//   N4 the saved row's volume is unknown (`vu`)                                                    vu clause
//   N5a / N6a / N7a open / high / low 2e-4 outside the lake's (the rest a frozen partial)          open / high / low
//   N5b / N6b / N7b ...1e-4 outside, within the grain: the lake's row wins (the tolerance's floor)
//   N8 an UNSTAMPED copy (a pack record, no series_rev: it ties with the lake's rows on `rev`) keeps its repaired row
//      against the lake's wick in both orders; its frozen partial still loses (the tie no longer decides)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reduce, initialState, preIngestLocal, ingestCounts } from './reducer'
import { keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const TODAY = '2026-12-22'
const DAYS = ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21']
const T = (d, m) => etUnix(d, m)
const NOW = T(TODAY, 10 * 60 + 12) * 1000                 // 10:12 ET: today's 09:30 hour is forming
const ctx = { nowMs: NOW, streamLive: true }
const K = keyOf({ sym: 'UBER', tf: '60' })
const HOURS = [570, 630, 690, 750, 810, 870, 930]           // the regular-session 60m grid (15:30 is the half hour)
const plain = (t, k = 0) => ({ t, o: 60 + k, h: 60.5 + k, l: 59.5 + k, c: 60.1 + k, v: 1_000_000 })
const FULL = { o: 60.28, h: 60.87, l: 59.83, c: 60.25, v: 3_466_871 }
const FROZEN = { o: 60.28, h: 60.87, l: 60.215, c: 60.30, v: 1_734_257 }
const AT = T('2026-12-21', 570)
const day = (d, over = null) => HOURS.map((m, i) => {
  const t = T(d, m)
  return t === AT && over ? { t, ...over } : plain(t, i * 0.01)
})
const lakeRows = (over = FULL) => DAYS.flatMap((d) => day(d, over))
const lakeHit = (bars) => ({ type: 'lake-hit', payload: { sym: 'UBER', bars } })
const savedRows = (over = FROZEN) => [...day('2026-12-18'), ...day('2026-12-21', over), plain(T(TODAY, 570))]
const idbHit = (bars) => ({ type: 'idb-hit', payload: { bars, cache_key: 'b1:UBER:60:session', history_rev: 5, series_rev: 1000 } })
const at = (s, t) => s.bars.find((b) => b.t === t)
const ohlcv = (b) => ({ o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

const lakeFirst = (over) => reduce(initialState(K, ctx), lakeHit(lakeRows(over)), ctx)
const savedFirst = (over) => reduce(initialState(K, ctx), idbHit(savedRows(over)), ctx)

describe('a lake row and a saved row of the same closed hour that contradict each other', () => {
  it('L1 lake, then the saved copy with the frozen hour: the full hour stays painted; the copy joins everywhere else', () => {
    const s0 = lakeFirst()
    const s = reduce(s0, idbHit(savedRows()), ctx)
    expect(ohlcv(at(s, AT))).toEqual(FULL)
    expect(s.bars[0].t).toBe(s0.bars[0].t)                                   // the lake's depth is kept
    expect(at(s, T('2026-12-18', 630)).rev).toBe(1000)                       // an equal row still takes the copy's rev
    expect((s.developing ?? s.bars.at(-1)).t).toBe(T(TODAY, 570))            // the copy's tail is added
  })

  it('L2 the saved copy, then the lake: the full hour replaces the frozen one before any server answer', () => {
    const s0 = savedFirst()
    expect(ohlcv(at(s0, AT))).toEqual(FROZEN)
    const s = reduce(s0, lakeHit(lakeRows()), ctx)
    expect(ohlcv(at(s, AT))).toEqual(FULL)
    expect(at(s, T('2026-12-18', 630)).rev).toBe(1000)                       // the rows the two agree on keep the copy's
    expect(s.bars[0].t).toBe(T(DAYS[0], 570))                                // the lake's depth joins
  })

  it('L3 a volume-only contradiction beyond the floor (the four prices equal): the lake\'s row, both orders', () => {
    const half = { ...FULL, v: 1_734_257 }
    expect(ohlcv(at(reduce(lakeFirst(), idbHit(savedRows(half)), ctx), AT))).toEqual(FULL)
    expect(ohlcv(at(reduce(savedFirst(half), lakeHit(lakeRows()), ctx), AT))).toEqual(FULL)
  })

  it('L4 CONTROL: within the grain the saved row is kept (its rev), both orders', () => {
    for (const near of [{ ...FULL, l: 59.8301 }, { ...FULL, v: FULL.v - 50 }, { ...FULL, v: FULL.v - 1733 }]) {
      const a = at(reduce(lakeFirst(), idbHit(savedRows(near)), ctx), AT)
      expect(ohlcv(a)).toEqual(near)
      expect(a.rev).toBe(1000)
      const b = at(reduce(savedFirst(near), lakeHit(lakeRows()), ctx), AT)
      expect(ohlcv(b)).toEqual(near)
      expect(b.rev).toBe(1000)
    }
  })

  it('L5 CONTROL: on an early-close day the old rule stands (the saved row wins on its rev)', () => {
    const EC = '2026-11-27'                                                  // NYSE closes 13:00
    const t = T(EC, 690)
    const lk = { type: 'lake-hit', payload: { sym: 'UBER', bars: [{ t, ...FULL }, plain(T(EC, 750))] } }
    const sv = idbHit([{ t, ...FROZEN }, plain(T(EC, 750)), ...savedRows()])
    expect(ohlcv(at(reduce(reduce(initialState(K, ctx), lk, ctx), sv, ctx), t))).toEqual(FROZEN)
  })

  it('L6 CONTROL: a server row beats the lake\'s row, and a saved copy after the answer changes nothing it covers', () => {
    const answer = { type: 'rest-full', payload: { ticker: 'UBER', tf: '60', bars: [...day('2026-12-21', FROZEN), plain(T(TODAY, 570))],
      contract: 1, grid: 'session', session: 'rth', cache_key: 'b1:UBER:60:session', series_rev: 3000, history_rev: 5, verified_through: Math.floor(NOW / 1000) - 5, tail_status: 'verified' } }
    const s = reduce(lakeFirst(), answer, ctx)
    expect(ohlcv(at(s, AT))).toEqual(FROZEN)                                 // the server is the judge of its own rows
    expect(at(s, AT).src).toBe('rest')
    const after = reduce(s, idbHit(savedRows(FULL)), ctx)
    expect(ohlcv(at(after, AT))).toEqual(FROZEN)
  })

  it('L7 rows built ahead for a lake load are used only when built as the lake\'s; the lake\'s row wins either way', async () => {
    for (const source of ['lake', null]) {
      const s0 = savedFirst()
      const raw = lakeRows()
      expect(await preIngestLocal(raw, s0, null, null, source)).toBe(true)
      const before = ingestCounts()
      const s = reduce(s0, lakeHit(raw), ctx)
      const after = ingestCounts()
      if (source === 'lake') expect(after.aheadUsed - before.aheadUsed).toBe(raw.length)
      else expect(after.aheadMissed - before.aheadMissed).toBe(1)      // built again in the dispatch, as the lake's
      expect(ohlcv(at(s, AT))).toEqual(FULL)
    }
  })
})

/** the row at AT after both orders: [lake then saved, saved then lake] */
const both = (lakeOver, savedOver) => [
  at(reduce(lakeFirst(lakeOver), idbHit(savedRows(savedOver)), ctx), AT),
  at(reduce(savedFirst(savedOver), lakeHit(lakeRows(lakeOver)), ctx), AT),
]
const kept = (lakeOver, savedOver) => {
  for (const b of both(lakeOver, savedOver)) {
    expect(b.rev).toBe(1000)
    expect(b.lk).toBeUndefined()
    expect(ohlcv(b)).toEqual(ohlcv({ ...savedOver, v: savedOver.v ?? 0 }))
  }
}
const lakeWon = (lakeOver, savedOver) => { for (const b of both(lakeOver, savedOver)) expect(ohlcv(b)).toEqual(lakeOver) }

describe('only the frozen-partial shape loses to the lake: every other contradiction keeps the saved row', () => {
  it('N1 a spike-repaired saved row (the lake holds the wick, the same volume)', () => kept({ ...FULL, l: 57.0 }, FULL))
  it('N2 a thinner lake (its volume smaller than the saved row\'s)', () => kept({ ...FULL, v: 1_734_257 }, FULL))
  it('N3 a price differs (the close), the volume equal', () => kept(FULL, { ...FULL, c: 60.40 }))
  it('N4 the saved row\'s volume is unknown', () => kept(FULL, { ...FROZEN, v: null }))
  it('N5a the open 2e-4 away', () => kept(FULL, { ...FROZEN, o: 60.2802 }))
  it('N6a the high 2e-4 above the lake\'s', () => kept(FULL, { ...FROZEN, h: 60.8702 }))
  it('N7a the low 2e-4 below the lake\'s', () => kept(FULL, { ...FROZEN, l: 59.8298 }))
  it('N5b the open 1e-4 away: within the grain, the lake\'s row', () => lakeWon(FULL, { ...FROZEN, o: 60.2801 }))
  it('N6b the high 1e-4 above: within the grain, the lake\'s row', () => lakeWon(FULL, { ...FROZEN, h: 60.8701 }))
  it('N7b the low 1e-4 below: within the grain, the lake\'s row', () => lakeWon(FULL, { ...FROZEN, l: 59.8299 }))
  it('N8 an unstamped copy: the shape decides, never the tie (a repaired row kept, a frozen partial replaced)', () => {
    const plainHit = (bars) => ({ type: 'idb-hit', payload: { bars } })
    const orders = (lakeOver, savedOver) => [
      at(reduce(lakeFirst(lakeOver), plainHit(savedRows(savedOver)), ctx), AT),
      at(reduce(reduce(initialState(K, ctx), plainHit(savedRows(savedOver)), ctx), lakeHit(lakeRows(lakeOver)), ctx), AT),
    ]
    for (const b of orders({ ...FULL, l: 57.0 }, FULL)) expect(ohlcv(b)).toEqual(FULL)
    for (const b of orders(FULL, FROZEN)) expect(ohlcv(b)).toEqual(FULL)
  })
})
