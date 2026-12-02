// @vitest-environment node
/**
 * A FRAME'S SERIES AS AN ARRAY WHOSE POINTS ARE BUILT ON FIRST READ (2026-12-01, A1b).
 *   R1 every array operation the chart and the render window use answers what the materialized array answers (index,
 *      length, slice, at, map, filter, find, findLastIndex, indexOf, reduce, for-of, spread, `in`, Object.keys, JSON)
 *   R2 a point read twice is the same object; it is frozen; only what is read is built
 *   R3 read-only: an index write, a push, a delete, a define throw; Object.freeze builds every point and freezes them
 *   R4 writableRows: the chart's writers (an index write, a push) write into the copy, which shares every point it does
 *      not overwrite; the source is unchanged
 *   R5 the render window (windowedChart) hands the library the window's rows from a row source and builds only those
 *   R6 the volume's live day volume is applied at read time, over the SAME frame
 */
import { describe, it, expect } from 'vitest'
import { barsToColumns } from './columns'
import { deriveFrame } from './deriveCore'
import { materialize } from './materialize'
import { lazyRows, ohlcRows, closeRows, volRows, volMaRows, writableRows, isRowSource, rowSourceStats, ROW_SOURCE } from './rowSource'
import { createWindowedChart } from '../../components/chart/windowedChart'

const row = (i) => Object.freeze({ t: 1_700_000_000 + i * 60, o: 100 + (i % 7), h: 104 + (i % 5), l: 97 - (i % 3), c: 100 + (i % 11) / 2, v: 1000 + ((i * 7919) % 5000) })
const BARS = Object.freeze(Array.from({ length: 5000 }, (_, i) => row(i)))
const REC = {
  base: null, session: null, time: { kind: 'chart', tz: 'America/New_York' }, heikinAshi: false,
  ohlc: { on: true, sunrise: true }, close: { on: true, p: { plain: false, mode: 'netchange', up: '#0f0', down: '#f00' } },
  hvc: { on: true }, vx: { on: true, entryDate: null, exitDate: null },
  vol: { on: true, p: { blank: false, upC: '#1a1', downC: '#a11', netChange: true, dwm: true, liveVol: NaN, bold: false } },
  volMa: { on: true, period: 20 },
}
const FRAME = deriveFrame(barsToColumns(BARS), REC)
const M = materialize(FRAME)

describe('R1 the array operations', () => {
  it('each series answers what its materialized array answers', () => {
    for (const [rows, want] of [[ohlcRows(FRAME), M.ohlc], [closeRows(FRAME), M.close], [volRows(FRAME), M.vol], [volMaRows(FRAME), M.volMa]]) {
      expect(Array.isArray(rows)).toBe(true)
      expect(isRowSource(rows)).toBe(true)
      expect(rows.length).toBe(want.length)
      expect(rows[0]).toEqual(want[0]); expect(rows[want.length - 1]).toEqual(want.at(-1)); expect(rows[want.length]).toBe(undefined)
      expect(rows.slice(-3)).toEqual(want.slice(-3)); expect(rows.slice(10, 20)).toEqual(want.slice(10, 20)); expect(rows.slice()).toEqual(want)
      expect(rows.at(-1)).toEqual(want.at(-1))
      expect(rows.map((p) => p.time)).toEqual(want.map((p) => p.time))
      expect(rows.filter((p, i) => i % 97 === 0)).toEqual(want.filter((p, i) => i % 97 === 0))
      expect(rows.find((p) => p.time === want[123].time)).toEqual(want[123])
      expect(rows.findLastIndex((p) => p.time <= want[400].time)).toBe(400)
      expect(rows.indexOf(rows[77])).toBe(77)
      expect(rows.reduce((a) => a + 1, 0)).toBe(want.length)
      expect([...rows]).toEqual(want)
      let k = 0; for (const p of rows) { if (k === 5) expect(p).toEqual(want[5]); k++ }
      expect(k).toBe(want.length)
      expect(0 in rows).toBe(true); expect(want.length in rows).toBe(false)
      expect(Object.keys(rows).length).toBe(want.length)
      expect(JSON.stringify(rows)).toBe(JSON.stringify(want))
    }
  })
})

describe('R1b the same operations on a source nothing has read yet (unbuilt rows are still present)', () => {
  it('map / filter / forEach / indexOf / in / includes / every / Array.from', () => {
    const fresh = () => volRows(FRAME)
    expect(fresh().map((p) => p.value)).toEqual(M.vol.map((p) => p.value))
    expect(fresh().filter(() => true).length).toBe(M.vol.length)
    let k = 0; fresh().forEach(() => { k++ }); expect(k).toBe(M.vol.length)
    const r = fresh(); expect(r.indexOf(r[50])).toBe(50)
    expect(17 in fresh()).toBe(true)
    expect(fresh().every((p) => p && p.time != null)).toBe(true)
    expect(Array.from(fresh())).toEqual(M.vol)
    expect(Array.prototype.slice.call(fresh(), 3, 6)).toEqual(M.vol.slice(3, 6))
  })
})

describe('R2 identity, frozen, lazy', () => {
  it('a point read twice is the same frozen object; only what is read is built', () => {
    const b0 = rowSourceStats().built
    const rows = ohlcRows(FRAME)
    const p = rows[4000]
    expect(rows[4000]).toBe(p)
    expect(Object.isFrozen(p)).toBe(true)
    rows.slice(4500)
    expect(rowSourceStats().built - b0).toBe(501)
    expect(rows[ROW_SOURCE].built()).toBe(501)
  })
})

describe('R3 read-only', () => {
  it('writes throw; Object.freeze builds and freezes', () => {
    const rows = closeRows(FRAME)
    expect(() => { rows[0] = { time: 1, value: 2 } }).toThrow(TypeError)
    expect(() => rows.push({ time: 1 })).toThrow(TypeError)
    expect(() => { delete rows[0] }).toThrow(TypeError)
    expect(() => Object.defineProperty(rows, '3', { value: 1 })).toThrow(TypeError)
    const f = lazyRows(3, (a, b) => Array.from({ length: b - a }, (_, i) => Object.freeze({ time: a + i })))
    Object.freeze(f)
    expect(Object.isFrozen(f)).toBe(true)
    expect(f.map((p) => p.time)).toEqual([0, 1, 2])
    expect(() => { 'use strict'; f[0] = 9 }).toThrow(TypeError)
  })
})

describe('R4 writableRows', () => {
  it('the chart\'s writers write into the copy; it shares what it does not overwrite; the source is unchanged', () => {
    const src = ohlcRows(FRAME)
    const cp = writableRows(src)
    expect(Array.isArray(cp)).toBe(true)
    const last = cp.length - 1
    cp[last] = { ...cp[last], color: '#123456' }
    cp.push({ time: 9e9, open: 1, high: 1, low: 1, close: 1 })
    expect(cp.length).toBe(src.length + 1)
    expect(cp[last].color).toBe('#123456')
    expect(src[last].color).toBe(undefined)
    expect(cp[10]).toBe(src[10])
    expect(cp.slice(-2).map((p) => p.time)).toEqual([src[last].time, 9e9])
    expect(cp.slice(0, -2)).toEqual(M.ohlc.slice(0, -1))
    // a plain array is copied as before
    const plain = [1, 2]
    const pc = writableRows(plain)
    expect(pc).toEqual(plain); expect(pc).not.toBe(plain)
  })
})

describe('R5 the render window', () => {
  it('hands the library the window from a row source, and builds only the window', () => {
    const handed = []
    const raw = {
      addSeries: () => ({ setData: (d) => handed.push(d), update: () => {}, options: () => ({}), applyOptions: () => {}, data: () => [] }),
      timeScale: () => ({ options: () => ({}), applyOptions: () => {}, getVisibleLogicalRange: () => null }),
    }
    const chart = createWindowedChart(raw, { disabled: () => false })
    const candles = chart.addSeries('candles')
    chart.window.setPrimary(candles)
    chart.window.setWindow(600, { span: 150 })
    const rows = ohlcRows(FRAME)
    const b0 = rows[ROW_SOURCE].built()
    candles.setData(rows)
    const got = handed.at(-1)
    expect(Array.isArray(got)).toBe(true)
    expect(isRowSource(got)).toBe(false)
    expect(got.length).toBeLessThan(1500)
    expect(got).toEqual(M.ohlc.slice(M.ohlc.length - got.length))
    // only the window and a few probed rows were built (never the 5,000)
    expect(rows[ROW_SOURCE].built() - b0).toBeLessThan(got.length + 40)
  })
})

describe('R6 the live day volume', () => {
  it('is applied at read time over the same frame', () => {
    const last = BARS.at(-1).v
    const a = volRows(FRAME, null), b = volRows(FRAME, last + 5)
    expect(a.at(-1).value).toBe(last)
    expect(b.at(-1).value).toBe(last + 5)
    expect(b[100]).toEqual(a[100])
  })
})
