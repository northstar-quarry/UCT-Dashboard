// ⭐⭐ (2026-11-29, the chart's boot garbage, lane B) A KEY'S LEGACY COPY REUSES ITS PREVIOUS COPY'S ROWS.
// Each phase of an open (the device copy, the network answer, its tail, the deeper history) is a new rows array of the
// key; `legacyBars` copied every row of it into a new `{t,o,h,l,c,v}`. These rails count the rows copied per phase and
// pin that the copy always equals a full copy.
// ⛔ RED ON THE PARENT (76ec253a7f): there every phase copies every row.
import { describe, it, expect, beforeEach } from 'vitest'
import { legacyBars, _resetAdapterMemos } from './adapter'
import { unixToDateLabel } from './types'

const T0 = 1_500_000_000
const DAY = 86400
// store rows as the reducer keeps them: frozen, carrying `src` / `fin` (so the legacy shape is a copy)
const storeRow = (i, f = 1) => Object.freeze({ t: T0 + i * DAY, o: 10 * f + i, h: 11 * f + i, l: 9 * f + i, c: 10.5 * f + i, v: 100 + i, src: 'rest', fin: true })
const storeRows = (a, b, f = () => 1) => { const out = []; for (let i = a; i < b; i++) out.push(storeRow(i, f(i))); return out }
let rev = 0
const snap = (bars, tf) => Object.freeze({ key: `AAA_${tf}`, tf, bars: Object.freeze(bars), developing: null, baseRev: ++rev, devRev: 1, status: 'current' })
const fullCopy = (bars, tf) => bars.map((b) => ({ t: ['D', 'W', 'M'].includes(tf) ? unixToDateLabel(b.t) : b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }))
const copiedSince = (prev, next) => { const had = new Set(prev); return next.filter((r) => !had.has(r)).length }

beforeEach(() => _resetAdapterMemos())

describe('legacyBars across the phases of one key', () => {
  // (2026-12-01) an INTRADAY key's rows are handed out as the store's own (legacyRows.passthrough below): only D copies
  for (const tf of ['D']) {
    it(`${tf}: the answer copies nothing, a tail its new rows, a prepend its older rows, a split the moved rows`, () => {
      const a = legacyBars(snap(storeRows(1000, 6000), tf))
      expect(a).toEqual(fullCopy(storeRows(1000, 6000), tf))
      // the network answer: the same rows as new objects
      const b2 = storeRows(1000, 6000)
      const b = legacyBars(snap(b2, tf))
      expect(copiedSince(a, b)).toBe(0)
      expect(b).toEqual(fullCopy(b2, tf))
      // the tail: one new row, the last one moved
      const b3 = storeRows(1000, 6001)
      b3[4999] = Object.freeze({ ...b3[4999], c: b3[4999].c + 1 })
      const c = legacyBars(snap(b3, tf))
      expect(copiedSince(b, c)).toBe(2)
      expect(c).toEqual(fullCopy(b3, tf))
      // the deeper history: 1,000 older rows
      const b4 = storeRows(0, 1000).concat(b3.map((r) => Object.freeze({ ...r })))
      const d = legacyBars(snap(b4, tf))
      expect(copiedSince(c, d)).toBe(1000)
      expect(d).toEqual(fullCopy(b4, tf))
      // a split: every row before 3,000 halves
      const b5 = storeRows(0, 6001, (i) => (i < 3000 ? 0.5 : 1))
      b5[5999] = b4[5999]   // the moved forming row, as the store kept it (the same object)
      const e = legacyBars(snap(b5, tf))
      expect(copiedSince(d, e)).toBe(3000)
      expect(e).toEqual(fullCopy(b5, tf))
    })
  }

  it('a D row carrying any other field is never reused for a plain copy (the copy has exactly six fields)', () => {
    const tf = 'D'
    const a = legacyBars(snap(storeRows(0, 100), tf))
    const b = legacyBars(snap(storeRows(0, 100), tf))
    for (const r of b) expect(Object.keys(r).sort()).toEqual(['c', 'h', 'l', 'o', 't', 'v'])
    expect(copiedSince(a, b)).toBe(0)
  })

  // ⚡ (2026-12-01, the 4h press's heap profile: `_legacyCopy` re-made every row of a never-built intraday key, ~2 MB a deep
  // chart, only to drop the store's bookkeeping fields) AN INTRADAY ROW IS HANDED OUT AS ITSELF
  it('P1 (red first) intraday: legacyBars hands out the store\'s own rows (frozen), no copy', () => {
    const rows = storeRows(0, 500)
    const out = legacyBars(snap(rows, '60'))
    expect(out, 'an intraday key was copied').toBe(rows)
    expect(out[3]).toBe(rows[3])
    expect(() => { out[3].c = 1 }).toThrow(TypeError)
    // the values a legacy reader reads by name are the store's
    expect({ t: out[3].t, o: out[3].o, h: out[3].h, l: out[3].l, c: out[3].c, v: out[3].v }).toEqual(fullCopy(rows, '60')[3])
  })
})

describe('a shared legacy row is never written (dev / test builds freeze every copied row)', () => {
  it('a write to a copied or a REUSED row throws', () => {
    const a = legacyBars(snap(storeRows(0, 100), 'D'))
    const b = legacyBars(snap(storeRows(0, 101), 'D'))
    expect(b[5]).toBe(a[5])
    for (const r of [a[0], b[5], b[100]]) expect(() => { r.c = 1 }).toThrow(TypeError)
  })
})
