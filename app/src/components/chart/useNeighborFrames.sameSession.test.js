// ⚡ (2026-12-21) THE SAME SESSION ROWS ARE THE SAME ARRAY (useNeighborFrames deriveSession). Synthetic rows only.
//   SS1 a regular-hours view of rows that were all regular-hours (a regular-session device copy: the filter handed the
//       rows back): the server's answer adds pre-market and after-hours rows to the shared key. The session rows are
//       the array already drawn, and everything derived from it is found again (nothing derived twice)
//   SS2 ...also when the added rows come BEFORE the first row drawn (the series' oldest row changed)
//   SS3 ...and when the last output was the filter's own array (extended rows were there before, more were added)
//   SS4 a regular-hours row added, moved or dropped is a new array (the full filter's, value for value)
//   SS5 an extended view draws the added rows: the new rows array itself
//   SS6 the next tick after a kept array derives its tail from it and equals the full filter (no row twice)
//   SS7 the new rows are filed under the array handed back (ONE row for the series): what was filed under it is found
//   SS8 ...so the chart's hold of the rows it shows holds that row: it survives any number of newer rows
//   SS9 ...also a hold taken BEFORE the rows were derived (the preparer's next row)
//   SS10 rows another view already derived from keep their own row (nothing filed is orphaned)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { sessionBarsOf } from './chartDerived'

const full = vi.hoisted(() => ({ session: 0 }))
vi.mock('./chartDerived', async (orig) => {
  const m = await orig()
  return { ...m, sessionBarsOf: (...a) => { full.session++; return m.sessionBarsOf(...a) } }
})
import { deriveSession, deriveHvc, sessionKeptStats } from './useNeighborFrames'
import { __setNeighborFramesForTests, __resetDerivedForTests, deriveFrom, derivedRowOf, derivedHeld, holdRow, releaseRows, SOURCES_KEPT } from './neighborFrames'

const ET = (d, h, mi) => Math.floor(Date.UTC(2026, 11, d, h + 5, mi) / 1000)   // EST (December 2026)
const row = (t, i = 0) => Object.freeze({ t, o: 100 + i, h: 101 + i, l: 99 + i, c: 100.5 + i, v: 1000 + i })
/** 5m regular-hours rows of the given days */
function rth(days) {
  const out = []
  let i = 0
  for (const d of days) for (let m = 570; m < 960; m += 5) out.push(row(ET(d, Math.floor(m / 60), m % 60), i++))
  return out
}
/** pre-market (07:00-09:25) and after-hours (16:00-17:55) rows of a day */
function ext(d) {
  const out = []
  for (let m = 420; m < 570; m += 5) out.push(row(ET(d, Math.floor(m / 60), m % 60), 7))
  for (let m = 960; m < 1080; m += 5) out.push(row(ET(d, Math.floor(m / 60), m % 60), 9))
  return out
}
const merged = (...lists) => lists.flat().sort((a, b) => a.t - b.t)
const P = (showExtended = false) => ({ intradayLike: true, isIntraday: true, tf: '5', showExtended })
const R = (showExtended = false) => ({ session: { p: P(showExtended), sig: `sess|5|${showExtended ? 'eth' : 'rth'}` }, hvcOn: true })

beforeEach(() => { __setNeighborFramesForTests(true); __resetDerivedForTests(); full.session = 0 })
afterEach(() => { __setNeighborFramesForTests(null) })

describe('rows that changed where a view draws none hand back the session rows already drawn', () => {
  it('SS1 pre-market and after-hours rows join an all-regular series: the same array, nothing derived twice', () => {
    const a = rth([7, 8, 9])
    const r = R()
    const sa = deriveSession(a, r)
    expect(sa, 'NON-VACUITY: every row regular-hours, the filter hands them back').toBe(a)
    let made = 0
    const mine = deriveFrom(sa, 'probe', '', () => { made++; return [1] })
    const b = merged(a, ext(8), ext(9))
    expect(b.length, 'NON-VACUITY: rows were added').toBeGreaterThan(a.length)
    expect(b[0], 'NON-VACUITY: the oldest row is the one already drawn').toBe(a[0])
    const k0 = sessionKeptStats().kept
    const sb = deriveSession(b, r)
    expect(sb).toBe(sa)
    expect(sessionKeptStats().kept - k0).toBe(1)
    expect(sb).toEqual(sessionBarsOf(b, P()))
    // SS7 the new rows are filed under the array already drawn: one row, and what was filed under it is found again
    expect(derivedRowOf(sa), 'it stays the row').toBe(sa)
    expect(derivedRowOf(b), 'the new rows are that row\u2019s').toBe(sa)
    expect(derivedHeld().derived.rows, 'one row for the series').toBe(1)
    expect(deriveFrom(sb, 'probe', '', () => { made++; return [2] })).toBe(mine)
    expect(made).toBe(1)
  })

  /** more new rows than the row bound keeps, each with a value filed */
  const flood = () => { for (let k = 0; k < SOURCES_KEPT + 4; k++) deriveFrom([row(ET(1, 10, k))], 'x', '', () => [k]) }

  it('SS8 the chart\u2019s hold of the rows it shows holds that row through newer rows', () => {
    const owner = {}
    const a = rth([7, 8, 9]); const r = R()
    const sa = deriveSession(a, r)
    holdRow(owner, 'shown', a)
    let made = 0
    const mine = deriveFrom(sa, 'probe', '', () => { made++; return [1] })
    const b = merged(a, ext(9))
    expect(deriveSession(b, r)).toBe(sa)
    holdRow(owner, 'shown', b)            // the chart's layout effect: the rows it shows now
    flood()
    expect(deriveFrom(sa, 'probe', '', () => { made++; return [2] }), 'still filed').toBe(mine)
    releaseRows(owner)
    flood()
    expect(deriveFrom(sa, 'probe', '', () => { made++; return [3] }), 'NON-VACUITY: released, it goes like any other').not.toBe(mine)
  })

  it('SS9 ...also a hold taken before the rows were derived', () => {
    const owner = {}
    const a = rth([7, 8, 9]); const r = R()
    const sa = deriveSession(a, r)
    let made = 0
    const mine = deriveFrom(sa, 'probe', '', () => { made++; return [1] })
    const b = merged(a, ext(9))
    holdRow(owner, 'next', b)             // the preparer holds the row before it derives it
    expect(deriveSession(b, r)).toBe(sa)
    flood()
    expect(deriveFrom(sa, 'probe', '', () => { made++; return [2] })).toBe(mine)
    releaseRows(owner)
  })

  it('SS10 rows another view already derived from keep their own row', () => {
    const a = rth([7, 8, 9])
    const sa = deriveSession(a, R())
    const b = merged(a, ext(9))
    // an extended view of the same rows derived first: its values are filed under `b`
    expect(deriveSession(b, R(true))).toBe(b)
    let made = 0
    const ext1 = deriveFrom(b, 'probe', '', () => { made++; return [1] })
    expect(deriveSession(b, R()), 'the regular-hours rows are still the array drawn').toBe(sa)
    expect(derivedRowOf(b), 'b stays its own row').toBe(b)
    expect(deriveFrom(b, 'probe', '', () => { made++; return [2] }), 'nothing filed under it was lost').toBe(ext1)
    expect(derivedRowOf(sa)).toBe(sa)
  })

  it('SS2 ...also when the added rows come before the first row drawn', () => {
    const a = rth([8, 9])
    const r = R()
    const sa = deriveSession(a, r)
    const b = merged(ext(8), a, ext(9))
    expect(b[0], 'NON-VACUITY: the series has a new oldest row').not.toBe(a[0])
    expect(deriveSession(b, r)).toBe(sa)
  })

  it('SS3 ...and when the last output was the filter\u2019s own array', () => {
    const base = rth([7, 8, 9])
    const a = merged(base, ext(8))
    const r = R()
    const sa = deriveSession(a, r)
    expect(sa, 'NON-VACUITY: the filter made an array').not.toBe(a)
    expect(sa).toEqual(base)
    const b = merged(a, ext(9))
    expect(deriveSession(b, r)).toBe(sa)
  })

  it.each([
    ['added', (a) => merged(a, ext(9), [row(ET(10, 9, 30), 3)])],
    ['moved', (a) => merged(a.map((x, i) => (i === 40 ? Object.freeze({ ...x, c: x.c + 1 }) : x)), ext(9))],
    ['dropped', (a) => merged(a.filter((_, i) => i !== 40), ext(9))],
    ['equal in its values, another object', (a) => merged(a.map((x, i) => (i === 40 ? Object.freeze({ ...x }) : x)), ext(9))],
  ])('SS4 a regular-hours row %s: a new array, the full filter\u2019s', (_name, change) => {
    const a = rth([7, 8, 9])
    const r = R()
    const sa = deriveSession(a, r)
    const rows = change(a)
    const s = deriveSession(rows, r)
    expect(s).not.toBe(sa)
    expect(s).toEqual(sessionBarsOf(rows, P()))
  })

  it('SS5 an extended view draws the added rows: the new rows', () => {
    const a = rth([7, 8, 9])
    const r = R(true)
    expect(deriveSession(a, r)).toBe(a)
    const b = merged(a, ext(9))
    expect(deriveSession(b, r)).toBe(b)
    // ...and rows the filter hands back are the caller's array, never an earlier array of the same objects
    const a2 = a.slice()
    expect(deriveSession(a2, r)).toBe(a2)
    const c = rth([7, 8, 9]); const c2 = c.slice()
    expect(deriveSession(c, R())).toBe(c)
    expect(deriveSession(c2, R())).toBe(c2)
    // ...also past the tail path (the last rows of the series were longer: the full filter runs and hands these back)
    const d = rth([7, 8, 9])
    const sd = deriveSession(d, R())
    expect(deriveSession(merged(d, ext(9)), R()), 'NON-VACUITY: the array drawn is the one remembered').toBe(sd)
    const d2 = d.slice()
    const n0 = full.session
    expect(deriveSession(d2, R())).toBe(d2)
    expect(full.session - n0, 'NON-VACUITY: the full filter ran').toBe(1)
  })

  it('SS6 the next tick after a kept array derives from it and equals the full filter', () => {
    const a = rth([7, 8, 9])
    const r = R()
    const sa = deriveSession(a, r)
    deriveHvc(sa, r)
    const b = merged(a, ext(8), ext(9))
    expect(deriveSession(b, r)).toBe(sa)
    // a tick on the newest drawn row, then a new bar: the store's rows with the extended ones in them
    const lastRth = b.findIndex((x) => x === a[a.length - 1])
    const ticked = b.slice(); ticked[lastRth] = Object.freeze({ ...b[lastRth], c: b[lastRth].c + 0.3, v: b[lastRth].v + 50 })
    const st = deriveSession(ticked, r)
    expect(st).toEqual(sessionBarsOf(ticked, P()))
    expect(st.length, 'no row twice').toBe(sa.length)
    const next = [...ticked, row(ET(10, 9, 30), 5)]
    const n0 = full.session
    const sn = deriveSession(next, r)
    expect(full.session - n0, 'NON-VACUITY: the new bar derived the tail, not the whole').toBe(0)
    expect(sn).toEqual(sessionBarsOf(next, P()))
    expect(sn.length).toBe(sa.length + 1)
    expect(sn.slice(0, st.length).every((x, i) => x === st[i])).toBe(true)
  })
})
