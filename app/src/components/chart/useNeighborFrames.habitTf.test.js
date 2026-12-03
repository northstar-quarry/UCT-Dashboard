// ⭐ (lane C, zero-network PR 1.5, goal A4) THE CHART'S OWN SYMBOL AT ITS HABITUAL NEXT TIMEFRAMES. After a chart paints,
// the neighbour preparer also prepares the SAME symbol at the member's top-2 habitual timeframes (tfHabit.js): the bars
// the chart would hold there (a custom code resampled from its base) and the derived arrays, filed under those bars, so a
// timeframe press finds them. Never the binder (its instances are the current timeframe's), never the 'next' row hold.
// ⭐ (2026-12-03, rig 47031816656: ~15 ms a tf press of StockChart memo misses at 4x CPU) the derived arrays were NOT filed
// there: the tfAt path returned after the bars, because the chart's recipes are the current timeframe's. They are derived
// through the recipes AT the target timeframe now (recipesAt: the session and the volume's D/W/M rule):
//   H1 (red first) a daily chart's preparation at W files every array the arriving W chart asks (its recipes built the
//      way StockChart builds them, independently of recipesAt)
//   H2 a chart whose session recipe differs (another showExtended, another intradayLike) or whose volume rule differs
//      (dwm) MISSES: a prepared array is never handed to another question
//   H3 a custom intraday code (4h on the hourly base): filed under the arriving 4h chart's recipes (intradayLike true)
// Review of #3796:
//   B1 (red first) a budget-tight board: the row behind the selection, prepared first, is still filed after the habitual
//      timeframe's turn (that row is skipped, not the neighbour evicted)
//   B2 CONTROL: with room, the habitual row is derived and the neighbour kept
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook } from '@testing-library/react'

const snaps = new Map()
const fakeStore = {
  registry: { has: (k) => snaps.has(k), subscribe: () => () => {} },
  getBaseSnapshot: (k) => snaps.get(k) ?? null,
}
vi.mock('../../data/barStore/index', () => ({ getBarStore: () => fakeStore }))
vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const scheduled = []
vi.mock('./neighborFrames', async (orig) => {
  const real = await orig()
  return { ...real, idleSupported: () => true, scheduleIdle: (owner, rank, gen) => { scheduled.push({ owner, rank, gen }) } }
})

const { prepareRow, useNeighborFrames, PREPARE_RANKS, deriveSession, deriveDisplay, deriveHvc, deriveVolExtremes, recipesAt } = await import('./useNeighborFrames')
const { deriveCustomTf, customSpecOf } = await import('./customTfRows')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const { legacyBars } = await import('../../data/barStore/adapter')
const nf = await import('./neighborFrames')
const { toChartTime } = await import('./barTime')
const { noteTfPress, __resetTfHabitForTests } = await import('./tfHabit')

const adjustTime = (t) => (typeof t === 'number' ? toChartTime(t) : t)
function recipes() {
  const at = nf.identitySig(adjustTime)
  const sessionP = { intradayLike: true, isIntraday: false, showExtended: false, tf: 'D' }
  const closeP = { plain: true, mode: 'netchange', up: '#0f0', down: '#f00' }
  const volP = { blank: false, upC: '#1a1', downC: '#a11', netChange: true, dwm: false, liveVol: NaN, bold: false }
  return {
    adjustTime,
    session: { p: sessionP, sig: nf.stableSig(sessionP) },
    heikinAshi: false, hvcOn: true,
    ohlc: { sunrise: false, sig: `plain|at${at}` },
    close: { p: closeP, sig: `${nf.stableSig(closeP)}|at${at}` },
    vol: { on: true, p: volP, sig: `${nf.stableSig(volP)}|at${at}` },
    volMa: { on: true, period: 20, sig: `p${nf.stableSig(20)}|at${at}` },
    plain: true,
  }
}
function hourly() {
  const out = []
  for (let d = 2; d <= 25; d++) {
    const dow = new Date(Date.UTC(2026, 10, d)).getUTCDay()
    if (dow === 0 || dow === 6) continue
    for (let h = 0; h < 7; h++) {
      const t = Math.floor(Date.UTC(2026, 10, d, 14 + h, 30) / 1000)
      const c = 50 + Math.sin((out.length + 1) / 7) * 4
      out.push({ t, o: c - 0.3, h: c + 0.8, l: c - 0.9, c, v: 2e4 + (out.length * 37) % 911 })
    }
  }
  return out
}
const keyFor = (sym, tf) => chartKeyFor({ sym, resolvedTf: tf, showExtended: false, replayCutoff: null, hasOverride: false })
const drain = (g) => { for (const _ of g) { /* each piece */ } }

let prepared, engineRef
beforeEach(() => {
  nf.__setNeighborFramesForTests(true)
  nf.__resetNeighborFramesStatsForTests()
  nf.__resetDerivedForTests()
  __resetTfHabitForTests()
  snaps.clear()
  scheduled.length = 0
  prepared = []
  engineRef = { current: { binder: { prepare: function* (row) { prepared.push(row); yield } } } }
})
afterEach(() => nf.__setNeighborFramesForTests(null))

describe('prepareRow at another timeframe (tfAt)', () => {
  it('a daily chart prepares its own symbol at 4h: the 4h resample of the base rows is filed, the binder is not asked', () => {
    const key = keyFor('HHH', '240')
    const s = Object.freeze({ key, tf: '60', bars: hourly(), developing: null, baseRev: 2, status: 'current', restSeen: true })
    snaps.set(key, s)
    drain(prepareRow('HHH', PREPARE_RANKS, { recipes, view: () => ({ tf: 'D', showExtended: false }), engineRef, owner: {} }, '240'))
    expect(nf.hasDerived(legacyBars(s), 'customTf', nf.stableSig(customSpecOf('240', false)))).toBe(true)
    expect(nf.neighborFramesStats().barsPrepared).toBe(1)
    expect(prepared).toHaveLength(0)
    // and what it filed is what the arriving 4h chart derives
    expect(deriveCustomTf(legacyBars(s), customSpecOf('240', false)).length).toBeGreaterThan(0)
  })

  it('CONTROL: without tfAt the chart\'s own timeframe (D) is read, and a store without it prepares nothing', () => {
    snaps.set(keyFor('HHH', '240'), Object.freeze({ key: keyFor('HHH', '240'), tf: '60', bars: hourly(), developing: null, baseRev: 2, status: 'current', restSeen: true }))
    drain(prepareRow('HHH', PREPARE_RANKS, { recipes, view: () => ({ tf: 'D', showExtended: false }), engineRef, owner: {} }))
    expect(nf.neighborFramesStats().barsPrepared || 0).toBe(0)
    expect(nf.neighborFramesStats().barsSkipped).toBe(1)
  })
})

describe('useNeighborFrames schedules the habitual timeframes', () => {
  it('after the paint, the chart own symbol at its top-2 habitual timeframes (custom codes on its bar), after the neighbour ranks', async () => {
    noteTfPress('D', '240'); noteTfPress('D', '240'); noteTfPress('D', '45')
    for (const tf of ['240', '45']) snaps.set(keyFor('HHH', tf), Object.freeze({ key: keyFor('HHH', tf), tf: '60', bars: hourly(), developing: null, baseRev: 2, status: 'current', restSeen: true }))
    vi.useFakeTimers()
    try {
      renderHook(() => useNeighborFrames({ on: true, sym: 'HHH', tf: 'D', showExtended: false, engineRef, recipes: recipes(), tfBar: ['5', '45', '60', '240', 'D', 'W'] }))
      vi.advanceTimersByTime(50)   // the requestAnimationFrame after the paint
      expect(scheduled.map((x) => x.rank)).toEqual([PREPARE_RANKS, PREPARE_RANKS + 1])
      // WHICH timeframes: the member's 4h, then 45m (review of #2996, F2: TF_ORDER alone filtered them out)
      const read = []
      const orig = fakeStore.getBaseSnapshot
      fakeStore.getBaseSnapshot = (k) => { read.push(k); return orig(k) }
      try { for (const x of scheduled) drain(x.gen) } finally { fakeStore.getBaseSnapshot = orig }
      expect(read).toEqual([keyFor('HHH', '240'), keyFor('HHH', '45')])
    } finally { vi.useRealTimers() }
  })

  it('CONTROL: no history: the bar neighbours of D (W, then 60)', () => {
    vi.useFakeTimers()
    try {
      snaps.set(keyFor('HHH', 'W'), Object.freeze({ key: keyFor('HHH', 'W'), tf: 'W', bars: hourly(), developing: null, baseRev: 2, status: 'current', restSeen: true }))
      renderHook(() => useNeighborFrames({ on: true, sym: 'HHH', tf: 'D', showExtended: false, engineRef, recipes: recipes() }))
      vi.advanceTimersByTime(50)
      expect(scheduled.map((x) => x.rank)).toEqual([PREPARE_RANKS, PREPARE_RANKS + 1])
      drain(scheduled[0].gen)
      expect(nf.neighborFramesStats().barsPrepared).toBe(1)   // W was the first neighbour, and its bars are held
    } finally { vi.useRealTimers() }
  })
})

describe('prepareRow at another timeframe files the derived arrays the arriving chart asks', () => {
  // the arriving W chart's recipes, built as StockChart builds them (not through recipesAt)
  function arrivingAt(tf, { showExtended = false, intradayLike = null, dwm = null } = {}) {
    const r = recipes()
    const at = nf.identitySig(adjustTime)
    const isIntraday = ['1', '5', '15', '30', '60'].includes(tf)
    const sessionP = { intradayLike: intradayLike ?? isIntraday, isIntraday, showExtended, tf }
    const volP = { ...r.vol.p, dwm: dwm ?? ['D', 'W', 'M'].includes(tf) }
    return { ...r, session: { p: sessionP, sig: nf.stableSig(sessionP) }, vol: { on: true, p: volP, sig: `${nf.stableSig(volP)}|at${at}` } }
  }
  function prepW() {
    const key = keyFor('HHH', 'W')
    const s = Object.freeze({ key, tf: 'W', bars: hourly(), developing: null, baseRev: 2, status: 'current', restSeen: true })
    snaps.set(key, s)
    // (the daily chart's recipes exactly as StockChart hands them: nothing about W in them)
    drain(prepareRow('HHH', PREPARE_RANKS, { recipes, view: () => ({ tf: 'D', showExtended: false }), engineRef, owner: {} }, 'W'))
    return legacyBars(s)
  }
  const filedFor = (bars, r) => {
    if (!nf.hasDerived(bars, 'session', r.session.sig)) return { session: false }
    const filtered = deriveSession(bars, r)
    const display = deriveDisplay(filtered, r)
    const hvc = deriveHvc(filtered, r)
    const vx = deriveVolExtremes(filtered, r)
    const volSig = `${r.vol.sig}|hvc${nf.identitySig(hvc)}|vx${nf.identitySig(vx)}`
    return {
      session: true,
      ohlcBase: nf.hasDerived(display, 'ohlcBase', r.ohlc.sig),
      close: nf.hasDerived(display, 'close', r.close.sig),
      vol: nf.hasDerived(filtered, 'vol', volSig),
      volMa: nf.hasDerived(filtered, 'volMa', r.volMa.sig),
    }
  }

  it('H1 a daily chart prepares W: every array the arriving W chart asks is filed', () => {
    const bars = prepW()
    expect(nf.neighborFramesStats().derivedPrepared, 'the row was not derived').toBe(1)
    expect(filedFor(bars, arrivingAt('W'))).toEqual({ session: true, ohlcBase: true, close: true, vol: true, volMa: true })
    expect(prepared, 'the binder was asked at another timeframe').toHaveLength(0)
    // recipesAt is that same question
    const rAt = recipesAt(recipes(), 'W', false)
    expect(rAt.session.sig).toBe(arrivingAt('W').session.sig)
    expect(rAt.vol.sig).toBe(arrivingAt('W').vol.sig)
  })

  it('H2 another session or volume recipe misses: showExtended, intradayLike, dwm', () => {
    const bars = prepW()
    expect(filedFor(bars, arrivingAt('W', { showExtended: true })).session, 'an extended-hours chart was handed the regular session').toBe(false)
    expect(filedFor(bars, arrivingAt('W', { intradayLike: true })).session, 'an intraday-like recipe was handed the daily filter').toBe(false)
    const dwmOff = filedFor(bars, arrivingAt('W', { dwm: false }))
    expect(dwmOff.session, 'NON-VACUITY: the session should still be found').toBe(true)
    expect(dwmOff.vol, 'a volume recipe with another D/W/M rule was handed the prepared volume').toBe(false)
  })

  it('H3 a custom intraday code (4h on the hourly base) is filed under the arriving 4h chart recipes', () => {
    const key = keyFor('HHH', '240')
    const snap = Object.freeze({ key, tf: '60', bars: hourly(), developing: null, baseRev: 2, status: 'current', restSeen: true })
    snaps.set(key, snap)
    drain(prepareRow('HHH', PREPARE_RANKS, { recipes, view: () => ({ tf: 'D', showExtended: false }), engineRef, owner: {} }, '240'))
    const bars = deriveCustomTf(legacyBars(snap), customSpecOf('240', false))
    expect(filedFor(bars, arrivingAt('240', { intradayLike: true }))).toEqual({ session: true, ohlcBase: true, close: true, vol: true, volMa: true })
    expect(filedFor(bars, arrivingAt('240', { intradayLike: false })).session, 'a 4h recipe that is not intraday-like was handed the intraday filter').toBe(false)
  })
})

describe('a habitual-timeframe row never evicts the rows around the selection (review of #3796)', () => {
  function neighbourBehind() {
    const key = keyFor('NNN', 'D')
    const snap = Object.freeze({ key, tf: 'D', bars: hourly(), developing: null, baseRev: 2, status: 'current', restSeen: true })
    snaps.set(key, snap)
    // rank 1: the row behind (not held against the budget the way the next row is)
    drain(prepareRow('NNN', 1, { recipes, view: () => ({ tf: 'D', showExtended: false }), engineRef, owner: {} }))
    const bars = legacyBars(snap)
    expect(nf.hasDerived(bars, 'session', recipes().session.sig), 'SCENE: the neighbour row was not prepared').toBe(true)
    return bars
  }
  function habitW() {
    const key = keyFor('HHH', 'W')
    snaps.set(key, Object.freeze({ key, tf: 'W', bars: hourly(), developing: null, baseRev: 2, status: 'current', restSeen: true }))
    drain(prepareRow('HHH', PREPARE_RANKS, { recipes, view: () => ({ tf: 'D', showExtended: false }), engineRef, owner: {} }, 'W'))
  }
  afterEach(() => nf.__setDerivedBarsBudgetForTests(null))

  it('B1 a budget-tight board: the neighbour stays filed, the habitual row is skipped', () => {
    const nb = neighbourBehind()
    const held = nf.derivedHeld().derived.bars
    nf.__setDerivedBarsBudgetForTests(Math.ceil(held * 1.5))   // room for half a row more, not a whole one
    habitW()
    expect(nf.hasDerived(nb, 'session', recipes().session.sig), 'the row behind the selection was evicted for a habitual timeframe').toBe(true)
    expect(nf.neighborFramesStats().tfRowsSkipped).toBe(1)
  })

  it('B2 CONTROL: with room, the habitual row is derived and the neighbour kept', () => {
    const nb = neighbourBehind()
    nf.__setDerivedBarsBudgetForTests(1e9)
    habitW()
    expect(nf.neighborFramesStats().tfRowsSkipped).toBe(0)
    expect(nf.neighborFramesStats().derivedPrepared, 'the habitual row was not derived').toBe(2)
    expect(nf.hasDerived(nb, 'session', recipes().session.sig)).toBe(true)
  })
})
