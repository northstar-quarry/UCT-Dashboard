// (2026-12-06, measured: warm presses refused 'shadow-unreported' had the hidden layer's pass of the pressed row already
// started, its report 28-65 ms AFTER the click) THE FLIP PROBE FINISHES A HIDDEN PASS'S SPLIT BEFORE IT DECIDES. When the
// hidden layer is SET to the asked row at the front's timeframe and has not reported, the probe (flipReady.js
// flipReadyFor -> useDoubleBuffer's setFlipProbe) calls that layer's pane handle `finishSplit()` (StockChart: the series
// still waiting are set, the layer reports), then decides as before. The two hooks as ChartWidget wires them.
//   P1 the handle applies and reports the row: the probe answers true, the press flips (counted: splitFinished)
//   P2 CONTROL the handle has no remainder (false, no report): probe false, the press is refused 'shadow-unreported'
//   P3 CONTROL the handle has no finishSplit at all (an older pane): as P2, nothing thrown
//   P4 the handle says true but its layer did not report (member documents in the worker): refused as before, never a
//      flip on the handle's word alone
//   P5 the handle applied and reported bars that are not the store's: the decision still refuses ('stale')
//   P6 the hidden layer is on ANOTHER row: finishSplit is not called
//   P7 the hidden layer is on the row at ANOTHER timeframe than the front's: not called
//   P8 the hidden layer already reported the row: not called (the probe answers true by itself)
//   P9 the probe asked for the front's own symbol: not called
//   P10 only the HIDDEN layer's handle is ever asked, never the front's; a handle that throws refuses as before
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useLayoutEffect } from 'react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({
  ...(await orig()),
  peekDisplayable: () => true, holdsBars: () => true, heldRows: () => 0, deepPending: () => false, lakePending: () => false,
  deviceHold: () => null, historyComplete: () => false,
  prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}), prefetchBarsToIDB: () => {},
}))
vi.mock('../../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../../utils/barsMemCache', () => ({ memPeek: () => null }))
vi.mock('./engine/serverCompute', () => ({ columnsReadyFor: () => true, whenColumnsReady: () => new Promise(() => {}), warmColumnsFor: () => {} }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { default: useSymbolHandoff } = await import('../../hooks/useSymbolHandoff')
const hg = await import('../../hooks/handoffGroups')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const flipReadyMod = await import('./flipReady')
const { flipReadyFor } = flipReadyMod
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { noteBoardInput } = await import('./boardVisibility')

const TF = '30'
const SYMS = ['AAA', 'BBB', 'CCC', 'DDD']
const keyOf = (sym, tf = TF) => chartKeyFor({ sym, resolvedTf: tf, showExtended: false, replayCutoff: null, hasOverride: false })
const bars = {}
const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
const mkPanes = () => [0, 1].map(() => {
  const p = { m: meta(), focus: () => {}, writes: 0 }
  p.getDateMeta = () => p.m
  p.viewDo = (op, f) => { if (op === 'restoreView') { p.writes += 1; p.m = { ...p.m, frame: { fromRight: f.fromRight, toRight: f.toRight, locked: false } } } }
  return p
})

function useWidget(req, w, tf = TF) {
  const sym = useSymbolHandoff(req, tf, { member: w.member })
  const d = useDoubleBuffer({ eligible: true, sym, tf, settings, cutoff: null, scope: w.scope, member: w.member, parentVis: null, panes: () => w.panes, layerEls: () => [] })
  return { sym, d }
}
const reportOf = (d, i, sym, b = bars[sym], tf = TF) => act(() => { d().reporters[i]({ sym, tf, ext: false, bars: b, cutoff: null }) })
const flushFrames = () => act(() => { for (const f of frames.splice(0)) f() })
const why = () => db.doubleBufferStats().why
const finished = () => db.doubleBufferStats().splitFinished || 0

let W
function mount() {
  const shown = []
  W = { member: {}, scope: {}, panes: mkPanes() }
  const h = renderHook(({ req, tf }) => { const x = useWidget(req, W, tf); useLayoutEffect(() => { shown.push(`${x.sym}:${x.d.syms[x.d.front]}`) }); return x }, { initialProps: { req: 'AAA' } })
  const d = () => h.result.current.d
  reportOf(d, 0, 'AAA')
  flushFrames()
  expect(d().syms).toEqual(['AAA', 'BBB'])
  reportOf(d, 1, 'BBB')
  shown.length = 0
  return { h, d, shown, press: (sym) => act(() => { h.rerender({ req: sym }) }) }
}
// the row's pointerdown: the hidden layer is set to it at once (publishTypedNext, the urgent re-target), unreported
const aim = (x, sym) => { act(() => { nf.publishTypedNext('AAA', sym) }); expect(x.d().syms[1], 'NON-VACUITY: the hidden layer is set to the row').toBe(sym); expect(String(x.d().tfs[1])).toBe(String(x.d().tfs[0])) }
/** The hidden layer's pane handle, as ChartPane publishes it: `finishSplit` sets the waiting series and the chart
 *  reports (layerPaint -> the layer's reporter) INSIDE the call; returns whether there was a remainder. */
const handle = (x, i, { remainder = true, report = true, sym = 'CCC', b = undefined } = {}) => {
  const fn = vi.fn(() => {
    if (!remainder) return false
    if (report) x.d().reporters[i]({ sym, tf: TF, ext: false, bars: b ?? bars[sym], cutoff: null })
    return true
  })
  W.panes[i].finishSplit = fn
  return fn
}
const ask = (sym) => { let r; act(() => { r = flipReadyFor(W.member, sym) }); return r }

let before
beforeEach(() => {
  try { localStorage.removeItem('uct.flipWait.measure') } catch { /* */ }   // (the hold is its own rail: lateReport)
  flipReadyMod.__resetFlipWaitForTests()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  frames.length = 0
  noteBoardInput(0)
  for (const s of SYMS) bars[s] = Object.freeze([s])
  const byKey = new Map()
  for (const s of SYMS) for (const t of [TF, '60']) byKey.set(keyOf(s, t), s)
  __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? bars[byKey.get(k)] : null))
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__setDoubleBufferForTests(true)
  db.__resetDoubleBufferStatsForTests()
  hg.__resetHandoffGroupsForTests()
  nf.publishScanNeighbors('AAA', ['BBB'], [])
  before = finished()
})
afterEach(() => { nf.__setNeighborFramesForTests(null); db.__setDoubleBufferForTests(null); __setDoubleBufferBarsSourceForTests(null); vi.useRealTimers() })

describe("the flip probe finishes the hidden layer's split, then decides", () => {
  it('P1 set to the row, unreported, the handle applies and reports it: the probe answers true and the press flips', () => {
    const x = mount()
    aim(x, 'CCC')
    const fn = handle(x, 1)
    expect(ask('CCC')).toBe(true)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(finished() - before, 'counted (window.__uctDoubleBuffer.splitFinished)').toBe(1)
    expect(x.d().front, 'the probe itself moves nothing').toBe(0)
    expect(why(), 'the probe logs no decision').toEqual({})
    x.press('CCC')
    expect(x.h.result.current.sym).toBe('CCC')
    expect(x.d().front, 'the layer that drew it is shown').toBe(1)
    expect(x.d().syms[0], 'the front was not switched').toBe('AAA')
    expect(why()).toEqual({ flip: 1 })
    expect(x.shown.filter((s) => s !== 'AAA:AAA'), 'one step: A, then C flipped').toEqual(['CCC:CCC'])
    expect(fn, 'reported now: never asked again').toHaveBeenCalledTimes(1)
  })

  it('P1b the press itself (no earlier question): the handoff asks the probe, the split is finished, the press flips', () => {
    const x = mount()
    aim(x, 'CCC')
    const fn = handle(x, 1)
    x.press('CCC')
    expect(fn).toHaveBeenCalledTimes(1)
    expect(x.d().front).toBe(1)
    expect(why()).toEqual({ flip: 1 })
    expect(finished() - before).toBe(1)
  })

  it("P2 CONTROL no remainder (false, no report): probe false, the press is refused 'shadow-unreported' as before", () => {
    const x = mount()
    aim(x, 'CCC')
    const fn = handle(x, 1, { remainder: false })
    expect(ask('CCC')).toBe(false)
    expect(fn).toHaveBeenCalled()
    expect(finished() - before, 'nothing finished, nothing counted').toBe(0)
    x.press('CCC')
    expect(x.d().front, 'no flip').toBe(0)
    expect(x.d().syms[0], 'the front switched, as ever').toBe('CCC')
    expect(why()).toEqual({ 'shadow-unreported': 1 })
  })

  it('P3 CONTROL a pane handle without finishSplit: as P2, nothing thrown', () => {
    const x = mount()
    aim(x, 'CCC')
    expect(W.panes[1].finishSplit).toBeUndefined()
    expect(ask('CCC')).toBe(false)
    x.press('CCC')
    expect(why()).toEqual({ 'shadow-unreported': 1 })
    expect(finished() - before).toBe(0)
  })

  it('P4 the handle answers true but its layer did not report: refused as before, never a flip on the handle word alone', () => {
    const x = mount()
    aim(x, 'CCC')
    handle(x, 1, { report: false })
    expect(ask('CCC')).toBe(false)
    x.press('CCC')
    expect(x.d().front).toBe(0)
    expect(why()).toEqual({ 'shadow-unreported': 1 })
  })

  it("P5 the handle applied and reported bars that are not the store's: the decision still refuses ('stale')", () => {
    const x = mount()
    aim(x, 'CCC')
    handle(x, 1, { b: Object.freeze(['other bars']) })
    expect(ask('CCC')).toBe(false)
    x.press('CCC')
    expect(x.d().front).toBe(0)
    expect(why()).toEqual({ stale: 1 })
  })

  it('P6 the hidden layer is on ANOTHER row: finishSplit is not called', () => {
    const x = mount()
    aim(x, 'CCC')
    const fn = handle(x, 1)
    expect(ask('DDD')).toBe(false)
    expect(ask('BBB')).toBe(false)
    expect(fn).not.toHaveBeenCalled()
    x.press('DDD')
    expect(fn).not.toHaveBeenCalled()
    expect(x.d().front).toBe(0)
    expect(finished() - before).toBe(0)
  })

  it("P7 the hidden layer is on the row at ANOTHER timeframe than the front's: not called", () => {
    const x = mount()
    aim(x, 'CCC')
    const fn = handle(x, 1)
    act(() => { x.h.rerender({ req: 'AAA', tf: '60' }) })   // the front goes to 60; the hidden layer's re-target waits for a frame
    expect([x.d().syms[1], String(x.d().tfs[1]), String(x.d().tfs[x.d().front])], 'NON-VACUITY: the row, at 30, under a front at 60').toEqual(['CCC', '30', '60'])
    expect(x.d().front).toBe(0)
    expect(ask('CCC')).toBe(false)
    expect(fn).not.toHaveBeenCalled()
  })

  it('P8 the hidden layer already reported the row: not called, the probe answers true by itself', () => {
    const x = mount()
    aim(x, 'CCC')
    reportOf(x.d, 1, 'CCC')
    const fn = handle(x, 1)
    expect(ask('CCC')).toBe(true)
    x.press('CCC')
    expect(x.d().front).toBe(1)
    expect(fn).not.toHaveBeenCalled()
    expect(finished() - before).toBe(0)
  })

  it("P9 the probe asked for the front's own symbol (or nothing): not called", () => {
    const x = mount()
    aim(x, 'CCC')
    const fn = handle(x, 1)
    const front = handle(x, 0)
    expect(ask('AAA')).toBe(false)
    expect(flipReadyFor(W.member, '')).toBe(false)
    expect(flipReadyFor(W.member, null)).toBe(false)
    expect(fn).not.toHaveBeenCalled()
    expect(front).not.toHaveBeenCalled()
  })

  it("P10 only the HIDDEN layer's handle is asked, never the front's; a handle that throws refuses as before", () => {
    const x = mount()
    aim(x, 'CCC')
    const front = handle(x, 0)
    W.panes[1].finishSplit = vi.fn(() => { throw new Error('a pane mid-unmount') })
    expect(ask('CCC')).toBe(false)
    expect(W.panes[1].finishSplit).toHaveBeenCalledTimes(1)
    expect(front, "the front's chart was asked to finish a split").not.toHaveBeenCalled()
    x.press('CCC')
    expect(why()).toEqual({ 'shadow-unreported': 1 })
    expect(finished() - before).toBe(0)
  })
})
