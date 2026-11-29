// ⭐⭐ (2026-11-29, the chart's boot garbage, lane B) WHAT IS ALREADY DERIVED IS KEPT ACROSS AN OPEN'S DATA PHASES.
//
// Every data phase of one /charts open (the device copy, the network answer, its tail, the deeper history, the re-cut)
// hands the chart a NEW bars array of NEW row objects. The derived arrays are filed by array identity, so each phase
// re-derived every row: one new point object per bar per array per phase (~116 MB of one open's garbage, measured on
// production dd7570ee4c). These rails pin, per phase, how many POINT OBJECTS are built (an object not in the previous
// phase's output), and that the output always equals a full derive from nothing.
//
// ⛔ RED ON THE PARENT (76ec253a7f): there every phase builds every row (`built === n`), so each `built` bound fails.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { ohlcBaseOf, closeDataOf, volDataOf, volMaDataOf, computeHVC, derivedRowStats, __resetDerivedRowStatsForTests, pointsFrozen } from './chartDerived'
import { deriveOhlcBase, deriveClose, deriveVol, deriveVolMa, deriveHvc, deriveVolExtremes } from './useNeighborFrames'
import { toChartTime } from './barTime'
import {
  __setNeighborFramesForTests, stableSig, identitySig, __resetDerivedForTests, __resetNeighborFramesStatsForTests,
} from './neighborFrames'

const adjustTime = (t) => (typeof t === 'number' ? toChartTime(t) : t)
const DAY = 86400
// one row of a deterministic series: integer volumes (as the vendor's are), prices on a cent grid
const rowAt = (i, f = 1) => {
  const c = Math.round((100 + Math.sin(i / 5) * 8 + ((i * 37) % 11) - 5) * 100) / 100
  return { t: 1_500_000_000 + i * DAY, o: Math.round((c - 1 + (i % 3)) * f * 100) / 100, h: Math.round((c + 2) * f * 100) / 100,
    l: Math.round((c - 2 - (i % 2)) * f * 100) / 100, c: Math.round(c * f * 100) / 100, v: 1_000_000 + ((i * 7919) % 400_000) }
}
/** Rows [a, b) as NEW objects in a NEW array (what each phase of an open hands the chart). */
const rows = (a, b, f = () => 1) => { const out = []; for (let i = a; i < b; i++) out.push(rowAt(i, f(i))); return out }

const at = identitySig(adjustTime)
const recipesFor = ({ sunrise = false, plain = false, netChange = true } = {}) => {
  const closeP = { plain, mode: 'netchange', up: '#0f0', down: '#f00' }
  const volP = { blank: false, upC: '#1a1', downC: '#a11', netChange, dwm: true, liveVol: NaN, bold: false }
  return {
    adjustTime,
    hvcOn: true,
    ohlc: { sunrise, sig: `${sunrise ? 'sunrise' : 'plain'}|at${at}` },
    close: { p: closeP, sig: `${stableSig(closeP)}|at${at}` },
    vol: { on: true, p: volP, sig: `${stableSig(volP)}|at${at}` },
    vx: { on: true, entryDate: null, exitDate: null, sig: stableSig([null, null]) },
    volMa: { on: true, period: 20, sig: `p${stableSig(20)}|at${at}` },
  }
}
/** Every array the chart derives from `bars`, through the chart's own path (the switch on). */
let chartBuilt = 0   // points the CHART's path built (the oracle's full derives are not counted)
function deriveAll(bars, r) {
  const b0 = derivedRowStats().built
  try { return _deriveAll(bars, r) } finally { chartBuilt += derivedRowStats().built - b0 }
}
function _deriveAll(bars, r) {
  const hvc = deriveHvc(bars, r)
  const vx = deriveVolExtremes(bars, r)
  return {
    ohlc: deriveOhlcBase(bars, r), close: deriveClose(bars, r),
    vol: deriveVol(bars, hvc, vx, r), volMa: deriveVolMa(bars, r),
  }
}
/** The same arrays from nothing (no prior to reuse): the oracle. */
function fullDerive(bars, r) {
  const hvc = bars.length > 20 ? computeHVC(bars) : new Set()
  let hve = null
  for (const b of bars) if (b.v != null && (!hve || b.v > hve.v)) hve = b
  const vx = hve ? { goldTimes: new Set([hve.t]) } : null
  return {
    ohlc: ohlcBaseOf(bars, r.ohlc.sunrise, adjustTime), close: closeDataOf(bars, r.close.p, adjustTime),
    vol: volDataOf(bars, r.vol.p, hvc, vx, adjustTime), volMa: volMaDataOf(bars, r.volMa.period, adjustTime),
  }
}
/** Points of `next` not in `prev` (built this phase), per array. */
const builtSince = (prev, next) => {
  const out = {}
  for (const k of Object.keys(next)) { const had = new Set(prev[k]); out[k] = next[k].filter((o) => !had.has(o)).length }
  return out
}
/** Exactly equal: the same length, each point the same keys and the same values by Object.is. */
function expectExact(got, want) {
  for (const k of Object.keys(want)) {
    expect(got[k].length, k).toBe(want[k].length)
    for (let i = 0; i < want[k].length; i++) {
      const g = got[k][i], w = want[k][i]
      const gk = Object.keys(g).sort(), wk = Object.keys(w).sort()
      if (gk.join() !== wk.join() || !wk.every((f) => Object.is(g[f], w[f]))) {
        throw new Error(`${k}[${i}] differs from a full derive: ${JSON.stringify(g)} vs ${JSON.stringify(w)}`)
      }
    }
  }
}

beforeEach(() => { __setNeighborFramesForTests(true); __resetDerivedForTests(); __resetNeighborFramesStatsForTests(); __resetDerivedRowStatsForTests(); chartBuilt = 0 })
afterEach(() => { __setNeighborFramesForTests(null); __resetDerivedForTests() })

describe('points built per data phase of one open (8,000 rows, then a tail, then 4,000 older, then a re-cut)', () => {
  for (const look of [{}, { sunrise: true }, { plain: true, netChange: false }]) {
    it(`${JSON.stringify(look)}: the network answer builds nothing, a tail its new rows, a prepend its older rows`, () => {
      const r = recipesFor(look)
      const N = 8000
      // phase 1, the device copy: every row is new
      const p1 = deriveAll(rows(4000, 4000 + N), r)
      expect(p1.ohlc.length).toBe(N)
      // phase 2, the network answer: the same rows, new objects, a new array
      const b2 = rows(4000, 4000 + N)
      const p2 = deriveAll(b2, r)
      expect(builtSince(p1, p2)).toEqual({ ohlc: 0, close: 0, vol: 0, volMa: 0 })
      expectExact(p2, fullDerive(b2, r))
      // phase 3, the tail: the forming bar moved and one new bar
      const b3 = rows(4000, 4000 + N + 1)
      b3[N - 1] = { ...b3[N - 1], c: b3[N - 1].c + 0.37, h: b3[N - 1].h + 0.5, v: b3[N - 1].v + 1234 }
      const p3 = deriveAll(b3, r)
      const t3 = builtSince(p2, p3)
      // the moved bar, the new bar, and (net change) the new bar's neighbour judged against the moved close
      expect(t3.ohlc).toBeLessThanOrEqual(3)
      expect(t3.close).toBeLessThanOrEqual(3)
      expect(t3.vol).toBeLessThanOrEqual(3)
      expect(t3.volMa).toBeLessThanOrEqual(3)
      expectExact(p3, fullDerive(b3, r))
      // phase 4, the deeper history: 4,000 older rows before the same 8,001
      const b4 = [...rows(0, 4000), ...b3.map((b) => ({ ...b }))]
      const p4 = deriveAll(b4, r)
      const t4 = builtSince(p3, p4)
      // the older rows, plus the old first row (its previous bar is now real) and, for the HVC lookback, the rows whose
      // 252-bar window now reaches the older rows (their colour is recomputed and compared: built only if it moved)
      expect(t4.ohlc).toBeLessThanOrEqual(4000 + 1)
      expect(t4.close).toBeLessThanOrEqual(4000 + 1)
      expect(t4.vol).toBeLessThanOrEqual(4000 + 260)
      expect(t4.volMa).toBeLessThanOrEqual(4000 + 20)
      expectExact(p4, fullDerive(b4, r))
      // phase 5, the re-cut: the window drops its 2,000 oldest rows
      const b5 = b4.slice(2000).map((b) => ({ ...b }))
      const p5 = deriveAll(b5, r)
      const t5 = builtSince(p4, p5)
      expect(t5.ohlc).toBeLessThanOrEqual(1)
      expect(t5.close).toBeLessThanOrEqual(1)
      expect(t5.vol).toBeLessThanOrEqual(260)
      expect(t5.volMa).toBe(0)
      expectExact(p5, fullDerive(b5, r))
      // the counter agrees: phase 1 built every row of the four arrays, the later phases the 4,000 older rows and a handful
      expect(chartBuilt).toBeLessThan(4 * N + 4 * 4000 + 1000)
    })
  }

  it('a split re-adjustment builds exactly the rows whose prices moved (a basis change is never served stale)', () => {
    const r = recipesFor()
    const b1 = rows(0, 6000)
    const p1 = deriveAll(b1, r)
    // a 2:1 split dated at row 5,000: every older row's prices halve, the newer rows are untouched
    const b2 = rows(0, 6000, (i) => (i < 5000 ? 0.5 : 1))
    const p2 = deriveAll(b2, r)
    const t2 = builtSince(p1, p2)
    expect(t2.ohlc).toBe(5000)          // every halved row, and no other
    expect(t2.close).toBeGreaterThanOrEqual(5000)
    expect(t2.close).toBeLessThanOrEqual(5001)
    expectExact(p2, fullDerive(b2, r))
    // no older row's point survives the split
    const old = new Set(p1.ohlc)
    for (let i = 0; i < 5000; i++) expect(old.has(p2.ohlc[i])).toBe(false)
  })

  it('a recipe change (palette, theme) builds every row: priors are only those of the same recipe', () => {
    const b = rows(0, 3000)
    const p1 = deriveAll(b, recipesFor())
    const p2 = deriveAll(rows(0, 3000), recipesFor({ sunrise: true }))
    expect(builtSince(p1, p2).ohlc).toBe(3000)
    const p3 = deriveAll(rows(0, 3000), recipesFor({ plain: true }))
    expect(builtSince(p1, p3).close).toBe(3000)
  })

  it('another symbol\'s arrays, handed as priors, are never reused (no point of it equals this one\'s)', () => {
    const a = rows(0, 2000)
    const other = a.map((b) => ({ ...b, c: b.c + 1, o: b.o + 1, h: b.h + 1, l: b.l + 1, v: b.v + 1 }))
    const pa = ohlcBaseOf(a, false, adjustTime)
    const po = ohlcBaseOf(other, false, adjustTime, null, [pa])
    expect(po.filter((o) => pa.includes(o)).length).toBe(0)
    expect(po).toEqual(ohlcBaseOf(other, false, adjustTime))
  })
})

describe('equal to a full derive over random append / prepend / patch / rescale / re-cut sequences', () => {
  // a seeded generator: the same sequences every run
  const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
  for (const seed of [1, 7, 42, 1337, 90210]) {
    it(`seed ${seed}`, () => {
      const rand = rng(seed)
      const look = [{}, { sunrise: true }, { plain: true, netChange: false }][seed % 3]
      const r = recipesFor(look)
      let lo = 3000, hi = 3600
      const factor = new Map()   // row index -> price factor (a split applied to it)
      const patch = new Map()    // row index -> close moved by
      const range = new Map()    // row index -> high raised / low lowered by (a wider or narrower bar: the next one's inside-bar status moves)
      const make = () => rows(lo, hi, (i) => factor.get(i) ?? 1).map((b, k) => {
        const d = patch.get(lo + k)
        const w = range.get(lo + k)
        let out = d ? { ...b, c: Math.round((b.c + d) * 100) / 100 } : b
        if (w) out = { ...out, h: out.h + w, l: out.l - w }
        return out
      })
      let prev = null
      for (let step = 0; step < 40; step++) {
        const op = Math.floor(rand() * 7)
        if (op === 0) hi += 1 + Math.floor(rand() * 3)                                  // append
        else if (op === 1) lo = Math.max(0, lo - 1 - Math.floor(rand() * 400))         // prepend
        else if (op === 2) patch.set(hi - 1, Math.round((rand() - 0.5) * 300) / 100)   // the forming bar moves
        else if (op === 3) patch.set(lo + Math.floor(rand() * (hi - lo)), 0.01)         // a row in the middle corrected
        else if (op === 6) range.set(lo + Math.floor(rand() * (hi - lo)), Math.floor(rand() * 2) ? 5 : -0.5)   // a row's range widened / narrowed
        else if (op === 4) { const cut = lo + Math.floor(rand() * (hi - lo)); for (let i = 0; i < cut; i++) factor.set(i, 0.25) }  // a split
        else if (op === 5) lo = Math.min(hi - 30, lo + Math.floor(rand() * 200))       // re-cut
        const bars = make()
        const got = deriveAll(bars, r)
        expectExact(got, fullDerive(bars, r))
        if (prev && op === 0) expect(builtSince(prev, got).ohlc).toBeLessThanOrEqual(4 + 1)
        prev = got
      }
    })
  }
})

// computeHVC's deque moved to typed arrays (no object per bar): the SET it returns is the one the object deque returned
function oracleHVC(bars) {
  const hvcSet = new Set()
  const lb = Math.min(252, bars.length - 1)
  const startIdx = Math.max(20, lb)
  if (startIdx >= bars.length) return hvcSet
  const deque = []
  for (let i = 0; i < startIdx; i++) {
    const vol = bars[i].v || 0
    while (deque.length && deque[deque.length - 1].vol <= vol) deque.pop()
    deque.push({ idx: i, vol })
  }
  for (let i = startIdx; i < bars.length; i++) {
    const windowStart = Math.max(0, i - lb)
    while (deque.length && deque[0].idx < windowStart) deque.shift()
    const vol = bars[i].v || 0
    if (deque.length && vol > deque[0].vol) hvcSet.add(bars[i].t)
    while (deque.length && deque[deque.length - 1].vol <= vol) deque.pop()
    deque.push({ idx: i, vol })
  }
  return hvcSet
}
describe('computeHVC without an object per bar', () => {
  it('returns exactly the set the object deque returned', () => {
    let seed = 99
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
    for (const n of [5, 21, 22, 253, 254, 600, 3000]) {
      for (const shape of ['random', 'rising', 'falling', 'flat', 'spiky', 'saw']) {
        const bars = Array.from({ length: n }, (_, i) => ({
          t: 1_500_000_000 + i * DAY,
          v: shape === 'random' ? Math.floor(rand() * 1e6) : shape === 'rising' ? i * 10 : shape === 'falling' ? (n - i) * 10
            : shape === 'flat' ? 500 : shape === 'saw' ? (i % 253 === 0 ? 1e9 : (i % 253) * 10)   // the window's OLDEST bar is its max: the edge
            : (i % 97 === 0 ? 1e7 : Math.floor(rand() * 1000)),
        }))
        expect([...computeHVC(bars)], `${shape} ${n}`).toEqual([...oracleHVC(bars)])
      }
    }
  })
})

describe('daily bars: the chart time is the date STRING itself (a primitive), so a D chart reuses like an intraday one', () => {
  // D/W/M legacy bars carry `t` as 'YYYY-MM-DD' (adapter legacyT) and adjustTime hands a non-number back unchanged:
  // never a BusinessDay object, which would compare by identity and make a daily chart reuse nothing
  const isoAt = (i) => new Date(Date.UTC(2000, 0, 3) + i * DAY * 1000).toISOString().slice(0, 10)
  const drows = (a, b) => rows(a, b).map((r, k) => ({ ...r, t: isoAt(a + k) }))
  it('the network answer builds nothing, a tail its new rows, a prepend its older rows', () => {
    const r = recipesFor()
    const p1 = deriveAll(drows(3000, 7000), r)
    expect(typeof p1.ohlc[0].time).toBe('string')
    expect(p1.ohlc[0].time).toBe(isoAt(3000))
    const b2 = drows(3000, 7000)
    const p2 = deriveAll(b2, r)
    expect(builtSince(p1, p2)).toEqual({ ohlc: 0, close: 0, vol: 0, volMa: 0 })
    expectExact(p2, fullDerive(b2, r))
    const b3 = drows(3000, 7001)
    const p3 = deriveAll(b3, r)
    const t3 = builtSince(p2, p3)
    for (const k of ['ohlc', 'close', 'vol', 'volMa']) expect(t3[k], k).toBeLessThanOrEqual(3)
    expectExact(p3, fullDerive(b3, r))
    const b4 = drows(1000, 7001)
    const p4 = deriveAll(b4, r)
    expect(builtSince(p3, p4).ohlc).toBeLessThanOrEqual(2000 + 1)
    expectExact(p4, fullDerive(b4, r))
  })
})

describe('a shared point is never written (dev / test builds freeze every handed-out point)', () => {
  it('the build freezes, and a write to a built or a REUSED point throws', () => {
    expect(pointsFrozen()).toBe(true)
    const r = recipesFor({ sunrise: true })
    const p1 = deriveAll(rows(0, 500), r)
    const p2 = deriveAll(rows(0, 501), r)   // its first 500 points are p1's, reused
    expect(p2.ohlc[10]).toBe(p1.ohlc[10])
    for (const k of ['ohlc', 'close', 'vol', 'volMa']) {
      for (const pt of [p1[k][0], p2[k][100], p2[k][p2[k].length - 1]]) {
        expect(Object.isFrozen(pt), k).toBe(true)
        expect(() => { pt.time = 0 }, k).toThrow(TypeError)
      }
    }
  })
})
