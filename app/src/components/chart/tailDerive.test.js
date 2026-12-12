// (2026-12-12) A TICK RE-DERIVES ONLY THE NEWEST ROWS (tailDerive.js; useNeighborFrames deriveSession / deriveHvc /
// deriveVolExtremes). Whenever a tail derivation answers, it is the full derivation's, value for value; whenever it cannot
// prove that, it answers null.
//   S1 every row regular-hours: a tick hands the rows back (the full derivation does too)
//   S2 extended rows filtered out: a tick and new rows (one pre-market) equal the full filter, the prefix rows reused
//   S3 an off-grid row in the tail, or a fold that did not hand the rows back: null
//   S4 a row replaced before the newest, or the rows shrank: null
//   H1 52-week volume highs: a tick that makes the newest bar a high, and new rows, equal the full walk (order too)
//   H2 a series shorter than the full window: null; a replaced row: null
//   E1 the highest-volume bar: a tick that makes the newest the highest equals the full walk; an equal volume later loses
//   E2 the previous winner was the newest row: null
//   F1 (review of #4888, L1) rows that are not frozen (the legacy cache, the bar store off): never a tail, always the full
//   W1 (review, gap 1) the 252-bar window and the tie: a high over a bar 253 back, none under one 252 back, none at an equal
//   W2 (review, gap 2) a newest bar that was a high, lowered: no longer one
//   D1 through useNeighborFrames: a tick's session rows, highs and extremes equal the full derivations, and the tail ran
import { describe, it, expect, afterEach, vi } from 'vitest'
import { tailStart, sessionTail, hvcTail, hveTail } from './tailDerive'
import { sessionBarsOf, computeHVC, volExtremesOf, highestVolumeBar } from './chartDerived'

// the full derivations counted, so a test can prove the TAIL ran (the values alone cannot tell: both give the same rows)
const full = vi.hoisted(() => ({ session: 0, hvc: 0, hve: 0 }))
vi.mock('./chartDerived', async (orig) => {
  const m = await orig()
  return { ...m,
    sessionBarsOf: (...a) => { full.session++; return m.sessionBarsOf(...a) },
    computeHVC: (...a) => { full.hvc++; return m.computeHVC(...a) },
    highestVolumeBar: (...a) => { full.hve++; return m.highestVolumeBar(...a) } }
})
import { foldOffGridBars } from './offGridBars'
import { deriveSession, deriveHvc, deriveVolExtremes } from './useNeighborFrames'
import { __setNeighborFramesForTests } from './neighborFrames'

const ET = (y, mo, d, h, mi) => Math.floor(Date.UTC(y, mo - 1, d, h + 5, mi) / 1000)   // EST (December)
// 5m bars over three sessions, 07:00-17:55 ET (pre, regular, post), frozen
function fiveMin({ rthOnly = false } = {}) {
  const out = []
  let i = 0
  for (const d of [7, 8, 9]) {
    for (let m = 7 * 60; m < 18 * 60; m += 5) {
      const t = ET(2026, 12, d, Math.floor(m / 60), m % 60)
      const rth = m >= 570 && m < 960
      if (rthOnly && !rth) continue
      const c = 100 + Math.sin(i / 7) * 3
      out.push(Object.freeze({ t, o: c - 0.1, h: c + 0.4, l: c - 0.5, c, v: 1000 + (i % 37) * 13 }))
      i++
    }
  }
  return out
}
const P = (showExtended = false) => ({ intradayLike: true, isIntraday: true, tf: '5', showExtended })
const tick = (rows, dv = 77) => { const last = rows[rows.length - 1]; return [...rows.slice(0, -1), Object.freeze({ ...last, c: last.c + 0.05, v: last.v + dv })] }
const addAt = (rows, t, v = 500) => [...rows, Object.freeze({ t, o: 1, h: 2, l: 0.5, c: 1.5, v })]
const noteOf = (rows, p) => {
  const full = sessionBarsOf(rows, p)
  const folded = foldOffGridBars(rows, p.tf, { showExtended: p.showExtended })
  return { full, note: { fold: folded === rows, rth: p.showExtended ? true : full === folded } }
}

describe('sessionTail', () => {
  it('S1 every row regular-hours: a tick hands the rows back, as the full filter does', () => {
    const a = fiveMin({ rthOnly: true }); const p = P()
    const { full, note } = noteOf(a, p)
    expect(full, 'NON-VACUITY: the full filter hands them back').toBe(a)
    const b = tick(a)
    const r = sessionTail(a, full, note, b, p)
    expect(r.out).toBe(b)
    expect(sessionBarsOf(b, p)).toBe(b)
  })
  it('S2 extended rows filtered: a tick and new rows equal the full filter, the prefix rows reused', () => {
    const a = fiveMin(); const p = P()
    const { full, note } = noteOf(a, p)
    expect(full).not.toBe(a)
    // the newest row of `a` is a post-market row; replace it, then add a pre-market and a regular row of the next day
    const b = addAt(addAt(tick(a), ET(2026, 12, 10, 8, 0)), ET(2026, 12, 10, 9, 30))
    const r = sessionTail(a, full, note, b, p)
    expect(r, 'NON-VACUITY: it answered').not.toBe(null)
    expect(r.out).toEqual(sessionBarsOf(b, p))
    expect(r.out[0]).toBe(full[0])
    expect(r.note.rth).toBe(false)
  })
  it('S3 an off-grid row in the tail, or a fold that did not hand the rows back: null', () => {
    const a = fiveMin(); const p = P()
    const { full, note } = noteOf(a, p)
    const off = addAt(a, ET(2026, 12, 10, 9, 32))           // 09:32 on a 5m chart: off its grid
    expect(sessionTail(a, full, note, off, p)).toBe(null)
    expect(sessionTail(a, full, { ...note, fold: false }, tick(a), p)).toBe(null)
  })
  it('S4 a row replaced before the newest, or the rows shrank: null', () => {
    const a = fiveMin(); const p = P()
    const { full, note } = noteOf(a, p)
    const b = a.slice(); b[50] = Object.freeze({ ...b[50], c: b[50].c + 1 })
    expect(tailStart(a, b)).toBe(-1)
    expect(sessionTail(a, full, note, b, p)).toBe(null)
    expect(sessionTail(a, full, note, a.slice(0, -2), p)).toBe(null)
  })
})

// 400 daily rows with mild volume; the newest can be made a 52-week high
function daily(n = 400) {
  const out = []
  const d = new Date(Date.UTC(2025, 0, 2))
  for (let i = 0; out.length < n; i++) {
    const dow = d.getUTCDay()
    if (dow && dow !== 6) out.push(Object.freeze({ t: d.toISOString().slice(0, 10), o: 1, h: 2, l: 0.5, c: 1.5, v: 1000 + ((i * 7919) % 500) + (i % 97 === 0 ? 5000 : 0) }))
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}
const arr = (s) => [...s]

describe('hvcTail', () => {
  it('H1 a tick that makes the newest bar a 52-week high, and new rows, equal the full walk', () => {
    const a = daily()
    const s1 = computeHVC(a)
    const b = tick(a, 99999)
    const r = hvcTail(a, s1, b)
    expect(r, 'NON-VACUITY: it answered').not.toBe(null)
    expect(arr(r)).toEqual(arr(computeHVC(b)))
    expect(r.has(b[b.length - 1].t), 'the tick made it a high').toBe(true)
    const c = addAt(addAt(b, '2026-12-01', 50), '2026-12-02', 999999)
    expect(arr(hvcTail(b, r, c))).toEqual(arr(computeHVC(c)))
  })
  it('H2 a series shorter than the full window: null; a replaced row: null', () => {
    const a = daily(200)
    expect(hvcTail(a, computeHVC(a), tick(a))).toBe(null)
    const L = daily()
    const b = L.slice(); b[300] = Object.freeze({ ...b[300], v: 9e9 })
    expect(hvcTail(L, computeHVC(L), b)).toBe(null)
  })
})

describe('the window and the frozen rows', () => {
  // 400 rows of volume 1000; the newest (index 399) is the bar decided; its window is rows 147-398
  const flat = (marks = {}) => Array.from({ length: 400 }, (_, i) => Object.freeze({ t: `R${String(i).padStart(4, '0')}`, o: 1, h: 2, l: 0.5, c: 1.5, v: marks[i] ?? 1000 }))
  const withNewest = (rows, v) => [...rows.slice(0, -1), Object.freeze({ ...rows[rows.length - 1], v })]
  const decide = (marks, v) => {
    const prev = flat(marks)
    const next = withNewest(prev, v)
    const r = hvcTail(prev, computeHVC(prev), next)
    expect(r, 'NON-VACUITY: it answered').not.toBe(null)
    expect(arr(r), 'the full walk').toEqual(arr(computeHVC(next)))
    return r.has(next[399].t)
  }
  it('W1 a high over a bar 253 back (outside the window); none under a bar exactly 252 back; none at an equal volume', () => {
    expect(decide({ 146: 5000 }, 3000), 'the 5000 is 253 back: outside the window').toBe(true)
    expect(decide({ 147: 5000 }, 3000), 'the 5000 is 252 back: inside').toBe(false)
    expect(decide({ 300: 3000 }, 3000), 'equal to the window max: not a high').toBe(false)
  })
  it('W2 a newest bar that was a high, lowered: no longer one', () => {
    const prev = withNewest(flat(), 9000)
    const s1 = computeHVC(prev)
    expect(s1.has(prev[399].t), 'NON-VACUITY: it was a high').toBe(true)
    const next = withNewest(prev, 900)
    const r = hvcTail(prev, s1, next)
    expect(r.has(next[399].t)).toBe(false)
    expect(arr(r)).toEqual(arr(computeHVC(next)))
  })
  it('F1 rows that are not frozen (the legacy cache, the bar store off) never take a tail', () => {
    const loose = daily().map((b) => ({ ...b }))           // the same values, not frozen
    const b = [...loose.slice(0, -1), { ...loose[loose.length - 1], v: 1 }]
    expect(tailStart(loose, b)).toBe(-1)
    expect(hvcTail(loose, computeHVC(loose), b)).toBe(null)
    expect(hveTail(loose, highestVolumeBar(loose), b)).toBe(null)
    const a = fiveMin().map((x) => ({ ...x })); const p = P()
    const { full, note } = noteOf(a, p)
    expect(sessionTail(a, full, note, [...a.slice(0, -1), { ...a[a.length - 1], c: 1 }], p)).toBe(null)
  })
})

describe('hveTail', () => {
  it('E1 the newest made the highest equals the full walk; an equal volume later never wins', () => {
    const a = daily()
    const h1 = highestVolumeBar(a)
    const b = tick(a, 1e9)
    const r = hveTail(a, h1, b)
    expect(r.hve).toBe(highestVolumeBar(b))
    expect(r.hve).toBe(b[b.length - 1])
    const tie = addAt(a.slice(), '2026-12-03', h1.v)      // the same volume as the winner, later
    expect(hveTail(a, h1, tie).hve).toBe(h1)
    expect(highestVolumeBar(tie)).toBe(h1)
    expect(volExtremesOf(tie, null, null)).toEqual({ goldTimes: new Set([h1.t]) })
  })
  it('E2 the previous winner was the newest row: null', () => {
    const a = tick(daily(), 1e9)
    expect(hveTail(a, highestVolumeBar(a), tick(a, -5e8))).toBe(null)
  })
})

describe('through useNeighborFrames (the chart filing)', () => {
  afterEach(() => __setNeighborFramesForTests(null))
  it('D1 a tick: the session rows, the highs and the extremes equal the full derivations, and the tail ran', () => {
    __setNeighborFramesForTests(true)
    const p = P()
    const r = { session: { p, sig: 'sess|5' }, hvcOn: true, vx: { on: true, entryDate: null, exitDate: null, sig: 'vx' } }
    const a = fiveMin()
    deriveSession(a, r)
    const b = tick(a)
    const n0 = full.session
    const s2 = deriveSession(b, r)
    expect(full.session - n0, 'NON-VACUITY: the tick derived the tail, not the whole').toBe(0)
    expect(s2).toEqual(sessionBarsOf(b, p))
    const D = daily()
    deriveHvc(D, r)
    deriveVolExtremes(D, r)
    const D2 = tick(D, 99999)
    const h0 = full.hvc, e0 = full.hve
    const h2 = deriveHvc(D2, r)
    const e2 = deriveVolExtremes(D2, r)
    expect(full.hvc - h0, 'the highs from the tail').toBe(0)
    expect(full.hve - e0, 'the extremes from the tail').toBe(0)
    expect(arr(h2)).toEqual(arr(computeHVC(D2)))
    expect(e2).toEqual(volExtremesOf(D2, null, null))
  })
})
