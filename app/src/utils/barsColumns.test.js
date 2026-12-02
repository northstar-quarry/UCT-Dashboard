// ⚡ THE COLUMNAR BAR CHUNK (record layout 3, utils/barsColumns.js): the codec's rails.
// A chunk is stored as six typed arrays only when its rows can be rebuilt EXACTLY; anything else is refused (the caller
// stores rows). A wrong chart is worse than a slow one.
//   K1 property: random intraday chunks (NaN, -0, the infinities, non-integer times and volumes) round-trip bit for bit,
//      through a structured clone too
//   K2 property: random D / W / M chunks round-trip (the 'YYYY-MM-DD' labels come back as the same strings)
//   K3 refusals: an extra field, a missing or null or string value, a time out of order, a time of the wrong kind,
//      a label that is not a real day, an unknown time kind, no rows: null, never a lossy record
//   K4 the content hash from the columns is barsIDBChunks.hashRows of the decoded rows (the two are computed by different
//      code: this rail is what holds them equal)
//   K5 a malformed record decodes to null (a wrong length, a DataView, another layout, a 'd' time that is no day number)
//   K6 ⛔ a 'd' time column is the DAY NUMBER: a row whose time is midnight SECONDS is refused, and a 'd' column holding
//      seconds (the device pack store's own column, copied as it is) decodes to null
//   K7 a reader accepts any typed-array class in a column
//   K8 day numbers and labels: every day of 1900-2100 round-trips; strings that are not a label of a real day are null
//   K9 columnBuffers names each whole buffer once, never a subarray's or a shared one; timeKindOf
//   K10 a store row (rev / fin / src / ab) is refused   K11 any key order but t o h l c v is refused (hashRows reads a
//   row in its own key order)   K12 frozen rows encode, a sparse array is refused   K13 bigint values and 64-bit integer
//   columns are refused   K14 the hash is null exactly when the record does not decode
//   C1 CONTROL: the fixtures hold what the properties claim to cover (a NaN, a -0, a fractional time), so K1 cannot pass
//      on rows that never carried them
// All prices are synthetic.
import { describe, it, expect } from 'vitest'
import {
  COLUMNAR_LAYOUT, COLUMNS, timeKindOf, dayNumberOf, dayLabelOf, encodeColumns, decodeColumns, isColumnar, hashCols,
  columnBuffers,
} from './barsColumns'
import { hashRows } from './barsIDBChunks'

function rng(seed) {
  let s = seed >>> 0
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296 }
}
const ODD = [NaN, -0, 0, Infinity, -Infinity, 1e-320, 5e-324, 1.7976931348623157e308, -123.456, 2 ** 53 + 2, 0.1 + 0.2]
function num(r) {
  const k = r()
  if (k < 0.2) return ODD[Math.floor(r() * ODD.length)]
  if (k < 0.5) return Math.round(r() * 100000) / 100
  return (r() - 0.5) * 10 ** Math.floor(r() * 12)
}
function intradayRows(r, n) {
  const out = []
  let t = 1_700_000_000 + Math.floor(r() * 1e6)
  for (let i = 0; i < n; i++) {
    t += r() < 0.15 ? r() * 300 + 0.001 : 300 * (1 + Math.floor(r() * 3))   // some times are not whole seconds
    out.push({ t, o: num(r), h: num(r), l: num(r), c: num(r), v: r() < 0.5 ? Math.floor(r() * 1e9) : num(r) })
  }
  return out
}
function dateRows(r, n) {
  const out = []
  let day = Math.floor(r() * 20000) - 2000        // from 1964 on: before the epoch too
  for (let i = 0; i < n; i++) {
    day += 1 + Math.floor(r() * 5)
    out.push({ t: dayLabelOf(day), o: num(r), h: num(r), l: num(r), c: num(r), v: num(r) })
  }
  return out
}
function expectSameRows(got, want) {
  expect(got.length).toBe(want.length)
  for (let i = 0; i < want.length; i++) {
    expect(Object.keys(got[i]), `row ${i}: keys and their order`).toEqual(['t', 'o', 'h', 'l', 'c', 'v'])
    for (const k of COLUMNS) {
      if (!Object.is(got[i][k], want[i][k])) throw new Error(`row ${i} field ${k}: ${String(got[i][k])} is not ${String(want[i][k])}`)
    }
  }
}

describe('the columnar bar chunk codec', () => {
  it('K1 random intraday chunks round-trip bit for bit, through a structured clone too', () => {
    const r = rng(20261202)
    for (let run = 0; run < 200; run++) {
      const rows = intradayRows(r, 1 + Math.floor(r() * 512))
      const rec = encodeColumns(rows, 's')
      expect(rec, `run ${run}: lossless rows must encode`).not.toBeNull()
      expect(rec.layout).toBe(COLUMNAR_LAYOUT)
      expect(rec.n).toBe(rows.length)
      expect(rec.tk).toBe('s')
      for (const k of COLUMNS) expect(rec[k]).toBeInstanceOf(Float64Array)
      expectSameRows(decodeColumns(rec), rows)
      expectSameRows(decodeColumns(structuredClone({ key: 'AAA_5#000000001.g', ...rec })), rows)
    }
  })

  it('K2 random D / W / M chunks round-trip, the labels as the same strings', () => {
    const r = rng(7)
    for (let run = 0; run < 200; run++) {
      const rows = dateRows(r, 1 + Math.floor(r() * 512))
      const rec = encodeColumns(rows, 'd')
      expect(rec, `run ${run}`).not.toBeNull()
      expect(rec.tk).toBe('d')
      expectSameRows(decodeColumns(structuredClone(rec)), rows)
    }
  })

  it('K3 anything that cannot be rebuilt exactly is refused', () => {
    const ok = [{ t: 100, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }, { t: 400, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }]
    expect(encodeColumns(ok, 's'), 'the baseline encodes').not.toBeNull()
    const withRow = (row) => [ok[0], row]
    const bad = {
      'an extra field': withRow({ ...ok[1], vw: 1.4 }),
      'an extra field holding undefined': withRow({ ...ok[1], x: undefined }),
      'a missing volume': withRow({ t: 400, o: 1, h: 2, l: 0.5, c: 1.5 }),
      'a null volume': withRow({ ...ok[1], v: null }),
      'an undefined close': withRow({ ...ok[1], c: undefined }),
      'a string open': withRow({ ...ok[1], o: '1' }),
      'a time equal to the one before': withRow({ ...ok[1], t: 100 }),
      'a time before the one before': withRow({ ...ok[1], t: 50 }),
      'a NaN time': withRow({ ...ok[1], t: NaN }),
      'an infinite time': withRow({ ...ok[1], t: Infinity }),
      'a label where seconds belong': withRow({ ...ok[1], t: '2026-11-09' }),
      'a null row': withRow(null),
      'an array row': withRow([400, 1, 2, 0.5, 1.5, 10]),
      'a row with an inherited field': withRow(Object.create({ v: 10 }, { t: { value: 400, enumerable: true }, o: { value: 1, enumerable: true }, h: { value: 2, enumerable: true }, l: { value: 0.5, enumerable: true }, c: { value: 1.5, enumerable: true } })),
    }
    for (const [name, rows] of Object.entries(bad)) expect(encodeColumns(rows, 's'), name).toBeNull()
    expect(encodeColumns([], 's'), 'no rows').toBeNull()
    expect(encodeColumns(null, 's'), 'not an array').toBeNull()
    expect(encodeColumns(ok, 'x'), 'an unknown time kind').toBeNull()
    expect(encodeColumns(ok, undefined), 'no time kind').toBeNull()
    const d = (t) => [{ t: '2026-11-06', o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }, { t, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }]
    expect(encodeColumns(d('2026-11-09'), 'd'), 'the date baseline encodes').not.toBeNull()
    for (const t of ['2026-11-31', '2026-02-30', '2026-13-01', '2026-11-9', '2026-11-09T00:00:00Z', ' 2026-11-09', '20261109', '', '2026-11-06', '2026-11-05']) {
      expect(encodeColumns(d(t), 'd'), `the date ${JSON.stringify(t)}`).toBeNull()
    }
  })

  it('K4 the hash from the columns is hashRows of the decoded rows', () => {
    const r = rng(99)
    for (let run = 0; run < 120; run++) {
      const date = run % 3 === 0
      const rows = date ? dateRows(r, 1 + Math.floor(r() * 300)) : intradayRows(r, 1 + Math.floor(r() * 512))
      const rec = encodeColumns(rows, date ? 'd' : 's')
      expect(hashCols(rec), `run ${run}`).toBe(hashRows(rows))
      expect(hashCols(rec)).toBe(hashRows(decodeColumns(rec)))
    }
    // ...and it tells two chunks apart (one value changed, one row dropped)
    const rows = intradayRows(rng(5), 64)
    const a = hashCols(encodeColumns(rows, 's'))
    const changed = rows.map((x, i) => (i === 40 ? { ...x, c: x.c === 1 ? 2 : 1 } : x))
    expect(hashCols(encodeColumns(changed, 's'))).not.toBe(a)
    expect(hashCols(encodeColumns(rows.slice(1), 's'))).not.toBe(a)
    expect(hashCols({ layout: 2, bars: rows })).toBeNull()
  })

  it('K5 a malformed record decodes to null', () => {
    const rec = encodeColumns(intradayRows(rng(3), 16), 's')
    expect(decodeColumns(rec)).not.toBeNull()
    const cases = {
      'another layout': { ...rec, layout: 2 },
      'no layout': { ...rec, layout: undefined },
      'a row count that is not the columns length': { ...rec, n: 15 },
      'a zero row count': { ...rec, n: 0 },
      'a fractional row count': { ...rec, n: 16.5 },
      'a short column': { ...rec, c: rec.c.slice(0, 15) },
      'a plain array column': { ...rec, v: Array.from(rec.v) },
      'a DataView column': { ...rec, o: new DataView(new ArrayBuffer(16 * 8)) },
      'a missing column': { ...rec, h: undefined },
      'an unknown time kind': { ...rec, tk: 'ms' },
      'times out of order': { ...rec, t: Float64Array.from(rec.t).reverse() },
      'a NaN time': { ...rec, t: Float64Array.from(rec.t, (x, i) => (i === 7 ? NaN : x)) },
    }
    for (const [name, bad] of Object.entries(cases)) {
      expect(isColumnar(bad) && decodeColumns(bad) !== null, name).toBe(false)
      expect(decodeColumns(bad), name).toBeNull()
    }
    expect(decodeColumns(null)).toBeNull()
    expect(decodeColumns({ key: 'AAA_5#1', bars: [] })).toBeNull()
    const dRec = encodeColumns(dateRows(rng(4), 8), 'd')
    expect(decodeColumns({ ...dRec, t: Float64Array.from(dRec.t, (x, i) => (i === 3 ? x + 0.5 : x)) }), 'a fractional day number').toBeNull()
  })

  it('K6 a date time column is the day number, never seconds', () => {
    // the device pack store's D rows: the time is UTC-midnight SECONDS (data/deviceStore/codec.js)
    const labels = ['2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09']
    const secs = labels.map((x) => Date.parse(`${x}T00:00:00Z`) / 1000)
    const deviceRows = secs.map((t) => ({ t, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }))
    expect(encodeColumns(deviceRows, 'd'), 'rows whose date is a number are refused: the caller passes labels').toBeNull()
    const good = encodeColumns(labels.map((t) => ({ t, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 })), 'd')
    expect(Array.from(good.t)).toEqual(secs.map((s) => s / 86400))
    // the seconds column copied as it is under tk 'd'
    const copied = { ...good, t: Float64Array.from(secs) }
    expect(decodeColumns(copied), 'a seconds column under the day kind decodes to nothing').toBeNull()
    expect(hashCols(copied)).toBeNull()
    // CONTROL: the same four days as day numbers decode
    expect(decodeColumns(good).map((x) => x.t)).toEqual(labels)
  })

  it('K7 a reader accepts any typed-array class in a column', () => {
    const rows = [{ t: 1_700_000_100, o: 1.25, h: 2.5, l: 0.5, c: 1.5, v: 1000 }, { t: 1_700_000_400, o: 1.5, h: 2.5, l: 1.25, c: 2, v: 2500 }]
    const rec = encodeColumns(rows, 's')
    const tight = { ...rec, t: Int32Array.from(rec.t), v: Uint32Array.from(rec.v), o: Float32Array.from(rec.o) }
    expectSameRows(decodeColumns(tight), rows)
    expect(hashCols(tight)).toBe(hashRows(rows))
  })

  it('K8 day numbers and labels', () => {
    const first = dayNumberOf('1900-01-01'), last = dayNumberOf('2100-12-31')
    expect(first).toBe(-25567)
    expect(dayNumberOf('1970-01-01')).toBe(0)
    expect(dayNumberOf('2026-11-09')).toBe(Date.UTC(2026, 10, 9) / 86400000)
    let prev = null
    for (let d = first; d <= last; d++) {
      const label = dayLabelOf(d)
      if (dayNumberOf(label) !== d) throw new Error(`day ${d} -> ${label} -> ${dayNumberOf(label)}`)
      if (prev !== null && !(label > prev)) throw new Error(`labels must order as their days: ${prev} then ${label}`)
      prev = label
    }
    expect(dayLabelOf(dayNumberOf('2024-02-29'))).toBe('2024-02-29')
    expect(dayNumberOf('2023-02-29')).toBeNull()
    expect(dayNumberOf('0099-03-01')).not.toBeNull()
    expect(dayLabelOf(dayNumberOf('0099-03-01'))).toBe('0099-03-01')
    for (const bad of [20261109, null, undefined, '2026-1-01', '2026-01-1', '2026/01/01', '2026-00-10', '2026-01-00', '2026-01-32', 'abcd-ef-gh']) {
      expect(dayNumberOf(bad), String(bad)).toBeNull()
    }
    expect(dayLabelOf(1.5)).toBeNull()
    expect(dayLabelOf(NaN)).toBeNull()
    expect(dayLabelOf(1e9), 'past the year 9999').toBeNull()
    expect(dayLabelOf(19000), 'one string per day').toBe(dayLabelOf(19000))
  })

  it('K9 the transfer list and the time kinds', () => {
    const rec = encodeColumns(intradayRows(rng(1), 8), 's')
    const bufs = columnBuffers(rec)
    expect(bufs.length).toBe(6)
    expect(new Set(bufs).size).toBe(6)
    for (const b of bufs) expect(b).toBeInstanceOf(ArrayBuffer)
    // a transfer detaches the whole buffer: a record holding a view of PART of one names no buffer (the message copies)
    const one = new Float64Array(48)
    const parts = { layout: 3, n: 8, tk: 's', t: one.subarray(0, 8).fill(0).map((_, i) => 100 + i), o: one.subarray(8, 16), h: one.subarray(16, 24), l: one.subarray(24, 32), c: one.subarray(32, 40), v: one.subarray(40, 48) }
    expect(isColumnar(parts)).toBe(true)
    expect(columnBuffers(parts), 'subarray views are never transferred').toEqual([])
    const longer = new Float64Array(16)
    expect(columnBuffers({ ...rec, v: new Float64Array(longer.buffer, 0, 8) }), 'a view shorter than its buffer').toEqual([])
    expect(columnBuffers({ ...rec, v: new Float64Array(longer.buffer, 64, 8) }), 'a view at an offset').toEqual([])
    // two whole views of one buffer name it once
    const whole = new Float64Array(8)
    expect(columnBuffers({ ...rec, o: whole, h: new Float64Array(whole.buffer) }).length).toBe(5)
    if (typeof SharedArrayBuffer === 'function') {
      const sab = new Float64Array(new SharedArrayBuffer(64))
      const withShared = columnBuffers({ ...rec, c: sab })
      expect(withShared.length, 'a shared buffer is left out').toBe(5)
      expect(withShared.some((b) => b instanceof SharedArrayBuffer)).toBe(false)
    }
    expect(columnBuffers({ layout: 2, bars: [] })).toEqual([])
    for (const tf of ['1', '5', '15', '30', '60', '60e', 5]) expect(timeKindOf(tf), String(tf)).toBe('s')
    for (const tf of ['D', 'W', 'M']) expect(timeKindOf(tf), tf).toBe('d')
    for (const tf of ['d', '4H', '', null, undefined, '60x']) expect(timeKindOf(tf), String(tf)).toBeNull()
  })

  it('K10 a store row (rev / fin / src / ab) is refused: only the cache shape is columnar', () => {
    const cache = { t: 1_700_000_100, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }
    expect(encodeColumns([cache], 's')).not.toBeNull()
    for (const extra of [{ rev: 3 }, { fin: true }, { src: 'rest' }, { ab: 1 }, { rev: 3, fin: true, src: 'rest', ab: 1 }]) {
      expect(encodeColumns([{ ...cache, ...extra }], 's'), `a row carrying ${Object.keys(extra).join(', ')}`).toBeNull()
    }
  })

  it('K11 the key order is part of the row: any order but t o h l c v is refused', () => {
    const v = { t: 1_700_000_100, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }
    const ordered = (keys) => Object.fromEntries(keys.map((k) => [k, v[k]]))
    const canonical = ordered(['t', 'o', 'h', 'l', 'c', 'v'])
    expect(encodeColumns([canonical], 's'), 'the canonical order encodes').not.toBeNull()
    for (const keys of [['o', 'h', 'l', 'c', 'v', 't'], ['t', 'o', 'h', 'l', 'v', 'c'], ['v', 'c', 'l', 'h', 'o', 't'], ['t', 'c', 'o', 'h', 'l', 'v']]) {
      const row = ordered(keys)
      expect(encodeColumns([row], 's'), keys.join(' ')).toBeNull()
      // why: the row's own hash is not the hash of the row a columnar record would give back
      expect(hashRows([row]), `${keys.join(' ')} hashes as its own order`).not.toBe(hashRows([canonical]))
    }
    // one row out of order refuses the chunk
    expect(encodeColumns([v, { ...ordered(['o', 'h', 'l', 'c', 'v', 't']), t: v.t + 300 }], 's')).toBeNull()
  })

  it('K12 frozen rows encode, a sparse array is refused', () => {
    const rows = intradayRows(rng(11), 12)
    const frozen = Object.freeze(rows.map((x) => Object.freeze({ ...x })))
    expectSameRows(decodeColumns(encodeColumns(frozen, 's')), rows)
    const holes = rows.slice()
    delete holes[5]
    expect(encodeColumns(holes, 's'), 'a hole in the array').toBeNull()
    expect(encodeColumns(new Array(4), 's'), 'an array of holes').toBeNull()
  })

  it('K13 bigint values and 64-bit integer columns are refused', () => {
    const row = { t: 1_700_000_100, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }
    for (const k of ['o', 'h', 'l', 'c', 'v']) expect(encodeColumns([{ ...row, [k]: 10n }], 's'), `a bigint ${k}`).toBeNull()
    expect(encodeColumns([{ ...row, t: 1700000100n }], 's'), 'a bigint time').toBeNull()
    const rec = encodeColumns([row], 's')
    for (const C of [BigInt64Array, BigUint64Array]) {
      const big = { ...rec, v: new C(1) }
      expect(isColumnar(big), C.name).toBe(false)
      expect(decodeColumns(big), C.name).toBeNull()
      expect(hashCols(big), C.name).toBeNull()
      expect(columnBuffers(big), C.name).toEqual([])
    }
  })

  it('K14 the hash is null exactly when the record does not decode', () => {
    const rec = encodeColumns(intradayRows(rng(3), 16), 's')
    const dRec = encodeColumns(dateRows(rng(4), 8), 'd')
    const bad = [
      { ...rec, t: Float64Array.from(rec.t).reverse() },
      { ...rec, t: Float64Array.from(rec.t, (x, i) => (i === 7 ? NaN : x)) },
      { ...rec, t: Float64Array.from(rec.t, (x, i) => (i === 15 ? Infinity : x)) },
      { ...rec, t: Float64Array.from(rec.t, (x, i) => (i === 9 ? rec.t[8] : x)) },
      { ...dRec, t: Float64Array.from(dRec.t, (x, i) => (i === 3 ? x + 0.5 : x)) },
      { ...dRec, t: Float64Array.from(dRec.t).reverse() },
      { ...rec, n: 15 },
    ]
    for (const [i, b] of bad.entries()) {
      expect(decodeColumns(b), `case ${i} decodes to nothing`).toBeNull()
      expect(hashCols(b), `case ${i} has no hash`).toBeNull()
    }
    expect(hashCols(rec)).not.toBeNull()
    expect(hashCols(dRec)).not.toBeNull()
  })

  it('C1 CONTROL: the random fixtures carry what the properties claim to cover', () => {
    const r = rng(20261202)
    let nan = 0, negZero = 0, fracT = 0, fracV = 0, inf = 0
    for (let run = 0; run < 200; run++) {
      for (const row of intradayRows(r, 1 + Math.floor(r() * 512))) {
        if (!Number.isInteger(row.t)) fracT++
        if (!Number.isInteger(row.v) && Number.isFinite(row.v)) fracV++
        for (const k of ['o', 'h', 'l', 'c', 'v']) {
          if (Number.isNaN(row[k])) nan++
          if (Object.is(row[k], -0)) negZero++
          if (row[k] === Infinity || row[k] === -Infinity) inf++
        }
      }
    }
    for (const [name, count] of Object.entries({ nan, negZero, fracT, fracV, inf })) expect(count, name).toBeGreaterThan(100)
  })
})
