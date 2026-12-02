// @vitest-environment jsdom
/**
 * THE CHART'S PER-BAR ARRAYS FROM FRAMES (2026-12-01, A1b, `uct.deriveWorker`).
 *   F1 through the chart's own entry points (useNeighborFrames.deriveOhlcBase / Close / Vol / VolMa) the frame path gives
 *      exactly the chartDerived path's arrays, for the chart's recipe shapes (sunrise, plain, open-close, blank volume,
 *      bold, HVC, the highest bar, Heikin-Ashi display), and the same array object while the frame is the same
 *   F2 the live day volume is not in the recipe: a new live value is a frame HIT, and the last row carries it exactly as
 *      volDataOf does (ahead only)
 *   F3 a chart whose times are not the chart time keeps the chartDerived path (no frame)
 *   F4 framesReadyFor: true with the switch off; on, only for a prepared row whose two frames are ready and whose rows
 *      are still the store's
 *   F6 a point the library cannot draw (a null close, a missing volume) is still turned into whitespace: a row source is
 *      marked drawable only when its typed columns are all finite
 *   F5 a key press gives up the background frames asked before it (the worker's and the queue's); the next row ahead
 *      (urgent) is answered
 */
import { describe, it, expect, afterEach } from 'vitest'
import {
  deriveOhlcBase, deriveClose, deriveVol, deriveVolMa, deriveHvc, deriveVolExtremes,
} from './useNeighborFrames'
import { __setNeighborFramesForTests, __resetDerivedForTests, stableSig } from './neighborFrames'
import {
  __setDeriveFramesForTests, __setDeriveClientForTests, __resetDeriveFramesForTests, deriveFramesStats,
  framesReadyFor, prepareFrames, priceRecipeOf, volumeRecipeOf,
} from './deriveFrames'
import { createDeriveClient } from '../../data/derive/deriveClient'
import { createDeriveHost } from '../../data/derive/derive.worker'
import { chartAdjustTime } from './barTime'
import { toHeikinAshi } from './indicators'
import { isRowSource } from '../../data/derive/rowSource'
import { lwcSafeData } from './renderPlan'

const row = (i) => Object.freeze({ t: 1_700_000_000 + i * 300, o: 100 + (i % 7), h: 104 + (i % 5), l: 97 - (i % 3) + ((i % 13) === 0 ? 3 : 0), c: 100 + (i % 11) / 2, v: 1000 + ((i * 7919) % 5000) })
const barsOf = (n, a = 0) => Object.freeze(Array.from({ length: n }, (_, k) => row(a + k)))

function recipesFor({ sunrise = false, plain = false, mode = 'netchange', blank = false, bold = false, hvcOn = true, vx = true, liveVol = NaN, dwm = true, period = 20, adjustTime = chartAdjustTime } = {}) {
  const closeP = { plain, mode, up: '#0f0', down: '#f00' }
  const volP = { blank, upC: '#1a1', downC: '#a11', netChange: true, dwm, liveVol, bold }
  return {
    adjustTime, heikinAshi: false, hvcOn,
    ohlc: { sunrise, sig: `${sunrise}|at1` },
    close: { p: closeP, sig: `${stableSig(closeP)}|at1` },
    vol: { on: true, p: volP, sig: `${stableSig(volP)}|at1` },
    vx: { on: vx, entryDate: null, exitDate: null, sig: stableSig([null, null]) },
    volMa: { on: period >= 2, period, sig: `p${period}|at1` },
  }
}
/** The chart's four arrays through its own entry points. */
function chartArrays(display, filtered, r) {
  const hvc = deriveHvc(filtered, r)
  const vx = deriveVolExtremes(filtered, r)
  return {
    ohlc: deriveOhlcBase(display, r), close: deriveClose(display, r),
    vol: deriveVol(filtered, hvc, vx, r), volMa: r.volMa.on ? deriveVolMa(filtered, r) : [],
  }
}
const plainOf = (x) => ({ ohlc: [...x.ohlc], close: [...x.close], vol: [...x.vol], volMa: [...x.volMa] })
function both(display, filtered, r) {
  __setNeighborFramesForTests(true)
  __setDeriveFramesForTests(false); __resetDerivedForTests()
  const off = plainOf(chartArrays(display, filtered, r))
  __setDeriveFramesForTests(true)
  const on = chartArrays(display, filtered, r)
  return { off, on }
}

afterEach(() => {
  __setDeriveFramesForTests(null); __setDeriveClientForTests(null); __resetDeriveFramesForTests(); __setNeighborFramesForTests(null)
})

describe('F1 the frame path gives the chartDerived path\'s arrays', () => {
  const bars = barsOf(3000)
  for (const [name, o] of [['default', {}], ['sunrise', { sunrise: true }], ['plain', { plain: true }], ['open-close', { mode: 'openclose' }],
    ['blank volume', { blank: true }], ['bold', { bold: true }], ['no HVC / highest bar', { hvcOn: false, vx: false }], ['period 50', { period: 50 }]]) {
    it(name, () => {
      __setDeriveClientForTests(createDeriveClient({ makeWorker: null, enabled: () => false, register: false }))
      const r = recipesFor(o)
      const { off, on } = both(bars, bars, r)
      expect(plainOf(on)).toEqual(off)
      expect(deriveFramesStats().fallback).toBe(0)
      for (const k of ['ohlc', 'close', 'vol', 'volMa']) if (k !== 'volMa' || r.volMa.on) expect(isRowSource(on[k]), k).toBe(true)
      // the same array object while the frame is the same (the chart's memos and the window key on identity)
      expect(deriveOhlcBase(bars, r)).toBe(on.ohlc)
      expect(deriveVol(bars, null, null, r)).toBe(on.vol)
    })
  }
  it('a Heikin-Ashi display (the candles from the HA rows, the volume from the session rows)', () => {
    __setDeriveClientForTests(createDeriveClient({ makeWorker: null, enabled: () => false, register: false }))
    const display = Object.freeze(toHeikinAshi(bars))
    const { off, on } = both(display, bars, recipesFor({ sunrise: true }))
    expect(plainOf(on)).toEqual(off)
  })
})

describe('F2 the live day volume', () => {
  it('a new live value is a frame hit; the last row carries it exactly as volDataOf does', () => {
    const dc = createDeriveClient({ makeWorker: null, enabled: () => false, register: false })
    __setDeriveClientForTests(dc)
    const bars = barsOf(800)
    const last = bars.at(-1).v
    for (const liveVol of [NaN, last + 10, last - 10, last + 99]) {
      const r = recipesFor({ liveVol })
      const { off, on } = both(bars, bars, r)
      expect([...on.vol]).toEqual(off.vol)
    }
    expect(dc.stats().nowBuilt).toBe(2)   // the price frame and the volume frame, once
  })
})

describe('F3 not the chart time', () => {
  it('keeps the chartDerived path', () => {
    __setDeriveClientForTests(createDeriveClient({ makeWorker: null, enabled: () => false, register: false }))
    const r = recipesFor({ adjustTime: (t) => t })
    const { off, on } = both(barsOf(300), barsOf(300), r)
    expect(plainOf(on)).toEqual(off)
    expect(deriveFramesStats().fallback).toBeGreaterThan(0)
    expect(priceRecipeOf(r)).toBe(null)
  })
})

// a fake Worker whose other end is the real host, its steps on a timer
function hostWorker() {
  return class {
    constructor() {
      this.host = createDeriveHost({ post: (m) => setTimeout(() => this.onmessage?.({ data: m }), 0), schedule: (fn) => setTimeout(fn, 0), now: (() => { let t = 0; return () => (t += 1) })() })
      setTimeout(() => this.onmessage?.({ data: { ready: true } }), 0)
    }
    postMessage(m) { setTimeout(() => this.host.onMessage(m), 0) }
    terminate() {}
  }
}
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))

describe('F4 framesReadyFor', () => {
  it('true off; on only for a prepared row whose frames are ready and rows current', async () => {
    __setDeriveFramesForTests(false)
    expect(framesReadyFor('ZZZ', 'D')).toBe(true)
    __setDeriveFramesForTests(true)
    const W = hostWorker()
    const dc = createDeriveClient({ makeWorker: () => new W(), enabled: () => true, register: false })
    __setDeriveClientForTests(dc)
    expect(framesReadyFor('ZZZ', 'D')).toBe(false)
    const bars = barsOf(1500)
    let current = true
    const done = prepareFrames({ sym: 'ZZZ', tf: 'D', display: bars, filtered: bars, r: recipesFor(), current: () => current })
    expect(framesReadyFor('ZZZ', 'D')).toBe(false)     // posted, not answered yet (inline until ready: answered at once)
    const [a, b] = await done
    expect(a && b).toBeTruthy()
    expect(framesReadyFor('ZZZ', 'D')).toBe(true)
    current = false
    expect(framesReadyFor('ZZZ', 'D')).toBe(false)
    expect(priceRecipeOf(recipesFor())).toBeTruthy(); expect(volumeRecipeOf(recipesFor()).vol.p.liveVol).toBeNaN()
  })
})

describe('F5 a key press gives up the background frames asked before it', () => {
  it('the worker drops them (null); the urgent row is answered', async () => {
    __setDeriveFramesForTests(true)
    const W = hostWorker()
    const dc = createDeriveClient({ makeWorker: () => new W(), enabled: () => true, register: false })
    __setDeriveClientForTests(dc)
    dc.warm(); await tick(5)
    expect(dc.lane.isReady()).toBe(true)
    const r = recipesFor()
    const bg = prepareFrames({ sym: 'B1', tf: 'D', display: barsOf(20000), filtered: barsOf(20000, 1e5), r })
    const bg2 = prepareFrames({ sym: 'B2', tf: 'D', display: barsOf(20000, 2e5), filtered: barsOf(20000, 3e5), r })
    const urg = prepareFrames({ sym: 'U', tf: 'D', display: barsOf(500, 4e5), filtered: barsOf(500, 5e5), r, urgent: true })
    await tick(1)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    expect(await bg).toEqual([null, null])
    expect(await bg2).toEqual([null, null])
    const [a, b] = await urg
    expect(a.n).toBe(500); expect(b.n).toBe(500)
    expect(dc.stats().aborted).toBeGreaterThanOrEqual(4)
  })
})

describe('F6 undrawable points', () => {
  it('are whitespace on both paths', () => {
    __setDeriveClientForTests(createDeriveClient({ makeWorker: null, enabled: () => false, register: false }))
    const rows = barsOf(400).map((b, i) => (i === 7 ? { ...b, c: null } : i === 9 ? { ...b, v: undefined } : b))
    const bars = Object.freeze(rows)
    const r = recipesFor()
    const { off, on } = both(bars, bars, r)
    expect(lwcSafeData(on.close)).toEqual(lwcSafeData(off.close))
    expect(lwcSafeData(on.close)[7]).toEqual({ time: off.close[7].time })
    expect(lwcSafeData(on.vol)[9]).toEqual({ time: off.vol[9].time })
    expect(lwcSafeData(on.ohlc)).toEqual(lwcSafeData(off.ohlc))
  })
})
