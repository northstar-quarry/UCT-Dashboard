// ⚡ (2026-12-19, switch-time breakdown lever 5) THE INGEST BUILDS THE SAME BARS WITH LESS WORK PER ROW.
//   B1 a row built with its stamps NAMED (`_barMaker`) is the row the `{ ...extra }` spread builds: the same own keys, in
//      the same order, with the same values (Object.is), for every row shape the wire and the caches carry (unix s / ms /
//      a date label, a missing or null or bad volume, string prices, a malformed row) and both stamp sets;
//   B2 only a plain `{rev, fin, src}` or `{rev, fin, src, ab}` gets the named maker (another key set or order, an accessor,
//      a symbol key, a non-plain object keeps the spread), and an ingest of a copy uses it (`named` counts its rows);
//   B3 a copy already in strictly ascending time is kept in its order (`ascending` counts it) and gives the bars a sorted
//      copy gives; a copy with a time out of order, or a time twice (the later row wins), is still sorted and deduped.
import { describe, it, expect } from 'vitest'
import { reduce, initialState, ingestCounts, __toBarForTests, __barMakerFor } from './reducer'
import { ACTION, keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'

function rng(seed) {
  let s = seed >>> 0
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296 }
}
const pick = (r, xs) => xs[Math.floor(r() * xs.length)]
/** own keys in order, each with its value (Object.is-comparable) */
const shape = (b) => (b == null ? b : Object.keys(b).map((k) => [k, b[k]]))
function sameShape(a, b) {
  if (a === null || b === null) return a === b
  const x = shape(a), y = shape(b)
  return x.length === y.length && x.every(([k, v], i) => k === y[i][0] && Object.is(v, y[i][1]))
}

describe('B1 named stamps build the bar the spread builds', () => {
  it('B1 every row shape, both stamp sets, intraday and daily', () => {
    const r = rng(20261219)
    const day = etUnix('2026-12-15', 10 * 60)
    let checked = 0, made = 0
    for (let n = 0; n < 4000; n++) {
      const tf = pick(r, ['1', '5', '60', 'D', 'W'])
      const t = pick(r, [day + 300 * Math.floor(r() * 50), (day + 60 * Math.floor(r() * 500)) * 1000, '2026-12-15', '2026-12-15T00:00:00', 'x', NaN, null])
      const px = () => pick(r, [100 + r(), -3.5, '101.25', 0, NaN, null, undefined, 'abc'])
      const row = pick(r, [
        () => ({ t, o: px(), h: 200, l: 50, c: px(), v: pick(r, [1000, 0, -5, '12', null, undefined, NaN]) }),
        () => ({ t, o: 10, h: 11, l: 9, c: 10.5 }),
        () => ({ time: t, open: px(), high: 300, low: 1, close: px(), volume: pick(r, [7, null, '3']) }),
        () => ({ t, o: 10, h: 9, l: 11, c: 10, v: 1 }),   // low above high: malformed
        () => null,
      ])()
      const extra = pick(r, [
        { rev: pick(r, [null, 17, undefined]), fin: false, src: pick(r, ['local', 'rest']) },
        { rev: 3, fin: false, src: 'local', ab: pick(r, ['adj:2026-12-01', null, undefined]) },
      ])
      const named = __toBarForTests(row, tf, extra, true)
      const spread = __toBarForTests(row, tf, extra, false)
      expect(sameShape(named, spread), `row ${JSON.stringify(row)} tf ${tf} extra ${JSON.stringify(extra)}: ${JSON.stringify(shape(named))} vs ${JSON.stringify(shape(spread))}`).toBe(true)
      checked++
      if (named) made++
    }
    // non-vacuity: most rows made a bar, and both the volume-known and the volume-unknown (`vu`) shapes were compared
    expect(made).toBeGreaterThan(checked / 10)
    expect(__toBarForTests({ t: day, o: 1, h: 2, l: 1, c: 2 }, '5', { rev: null, fin: false, src: 'local' })).toEqual({ t: day, o: 1, h: 2, l: 1, c: 2, v: 0, vu: true, rev: null, fin: false, src: 'local' })
    expect(Object.keys(__toBarForTests({ t: day, o: 1, h: 2, l: 1, c: 2 }, '5', { rev: 1, fin: false, src: 'local', ab: 'b' })))
      .toEqual(['t', 'o', 'h', 'l', 'c', 'v', 'vu', 'rev', 'fin', 'src', 'ab'])
  })
})

describe('B2 which stamps are named', () => {
  it('B2 the two stamp sets only, plain data properties only', () => {
    expect(__barMakerFor({ rev: null, fin: false, src: 'local' })).toBe(true)
    expect(__barMakerFor({ rev: 4, fin: false, src: 'local', ab: 'x' })).toBe(true)
    expect(__barMakerFor({})).toBe(false)
    expect(__barMakerFor(null)).toBe(false)
    expect(__barMakerFor({ rev: 1, fin: false })).toBe(false)
    expect(__barMakerFor({ fin: false, rev: 1, src: 'local' })).toBe(false)                    // another order
    expect(__barMakerFor({ rev: 1, fin: false, src: 'local', ab: 'x', more: 1 })).toBe(false)
    const acc = { rev: 1, fin: false }
    Object.defineProperty(acc, 'src', { get: () => 'local', enumerable: true })
    expect(__barMakerFor(acc)).toBe(false)                                                       // an accessor
    expect(__barMakerFor({ rev: 1, fin: false, src: 'local', [Symbol('s')]: 1 })).toBe(false)   // a symbol key
    expect(__barMakerFor(Object.assign(Object.create(null), { rev: 1, fin: false, src: 'local' }))).toBe(false)
  })

  it('B2 a local copy is ingested with the named maker', () => {
    const key = keyOf({ sym: 'BMK', tf: '5' })
    const ctx = { nowMs: etUnix('2026-12-15', 16 * 60 + 30) * 1000 }
    const bars = Array.from({ length: 40 }, (_, i) => ({ t: etUnix('2026-12-15', 9 * 60 + 30 + 5 * i), o: 10, h: 11, l: 9, c: 10, v: 5 }))
    const before = ingestCounts().named
    const s = reduce(initialState(key, ctx), { type: ACTION.DEVICE_HIT, key, gen: 0, payload: { sym: 'BMK', bars, through: bars[39].t } }, ctx)
    expect(s.bars.length).toBeGreaterThan(30)
    expect(ingestCounts().named - before, 'every row of the copy was built by the named maker').toBe(40)
  })
})

describe('B3 an ascending copy keeps its order; any other is sorted and deduped', () => {
  const key = keyOf({ sym: 'BMK', tf: '5' })
  const ctx = { nowMs: etUnix('2026-12-15', 16 * 60 + 30) * 1000 }
  const T = (i) => etUnix('2026-12-15', 9 * 60 + 30 + 5 * i)
  const row = (i, c = 10 + i / 10) => ({ t: T(i), o: 10, h: 20, l: 5, c, v: 100 + i })
  const ingest = (bars) => reduce(initialState(key, ctx), { type: ACTION.LAKE_HIT, key, gen: 0, payload: { sym: 'BMK', bars } }, ctx)
  const flat = (s) => s.bars.map((b) => [b.t, b.c, b.v])

  it('B3 ascending: kept as is, the same bars as before', () => {
    const rows = Array.from({ length: 60 }, (_, i) => row(i))
    const before = ingestCounts().ascending
    const s = ingest(rows)
    expect(ingestCounts().ascending - before).toBe(1)
    expect(flat(s)).toEqual(rows.slice(0, s.bars.length).map((r) => [r.t, r.c, r.v]))
    expect(s.bars.length).toBeGreaterThanOrEqual(59)
  })

  it('B3 out of order: sorted, the same bars as the ascending copy', () => {
    const rows = Array.from({ length: 60 }, (_, i) => row(i))
    const shuffled = [...rows.slice(30), ...rows.slice(0, 30)]
    const before = ingestCounts().ascending
    const s = ingest(shuffled)
    expect(ingestCounts().ascending - before).toBe(0)
    expect(flat(s)).toEqual(flat(ingest(rows)))
  })

  it('B3 a time twice: one bar, the later row wins', () => {
    const rows = Array.from({ length: 60 }, (_, i) => row(i))
    const twice = [...rows.slice(0, 20), row(19, 99.5), ...rows.slice(20)]
    const before = ingestCounts().ascending
    const s = ingest(twice)
    expect(ingestCounts().ascending - before).toBe(0)
    expect(s.bars.filter((b) => b.t === T(19)).map((b) => b.c)).toEqual([99.5])
    expect(s.bars.length).toBe(ingest(rows).bars.length)
  })
})
