// ⭐ (2026-12-13, the normal-PC sweep: a row press on a linked board of 4-8 charts pre-rendered EVERY chart's hidden layer in
// one 85-439 ms task, and the click waited behind it) A DOUBLE-BUFFERED CHART IS COUNTED BY THE PRESS'S BOARD RULE
// (pressBoard pressChartsFor / PRESS_RENDER_MAX_CHARTS):
//   PB1 a chart holding its shadow counts on the symbol its front shows, follows a switch of it, and is gone at unmount
//   PB2 a chart on a board that is not shown counts for nothing (no press reaches it), and counts once the board is shown
// Mutation proof (remote runs): the registration removed from useDoubleBuffer -> PB1, PB2 red.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const { createBoardVisibility } = await import('./boardVisibility')
const { pressChartsFor } = await import('./pressBoard')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')

const SYMS = ['AAA', 'BBB', 'CCC']
const keyOf = (sym) => chartKeyFor({ sym, resolvedTf: 'D', showExtended: false, replayCutoff: null, hasOverride: false })
const bars = {}
const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
let panes
const scope = {}
const base = (o = {}) => ({ eligible: true, sym: 'AAA', tf: 'D', settings, cutoff: null, scope, member: {}, parentVis: null, panes: () => panes, layerEls: () => [], ...o })
const report = (h, i, sym) => act(() => { h.result.current.reporters[i]({ sym, tf: 'D', ext: false, bars: bars[sym], cutoff: null }) })
const flushFrames = () => act(() => { for (const f of frames.splice(0)) f() })

beforeEach(() => {
  frames.length = 0
  for (const s of SYMS) bars[s] = Object.freeze([s])
  const byKey = new Map(SYMS.map((s) => [keyOf(s), s]))
  __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? bars[byKey.get(k)] : null))
  panes = [0, 1].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests()
  nf.publishScanNeighbors('AAA', ['BBB'], [])
})
afterEach(() => { nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null) })

describe('useDoubleBuffer: the press board rule counts this chart', () => {
  it('PB1 a chart holding its shadow counts on its front symbol, follows a switch, and is gone at unmount', () => {
    expect(pressChartsFor(), 'nothing registered before').toBe(0)
    const h = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
    report(h, 0, 'AAA')
    flushFrames()
    expect(h.result.current.on, 'NON-VACUITY: the widget is double-buffered').toBe(true)
    expect(pressChartsFor('AAA'), 'the chart a press on its list would draw').toBe(1)
    expect(pressChartsFor('BBB')).toBe(0)
    h.rerender(base({ sym: 'CCC' }))
    expect(pressChartsFor('CCC'), 'counted on the symbol it shows now').toBe(1)
    expect(pressChartsFor('AAA')).toBe(0)
    h.unmount()
    expect(pressChartsFor()).toBe(0)
  })

  it('PB2 a chart on a board that is not shown counts for nothing, and counts once the board is shown', () => {
    const board = createBoardVisibility({ layer: true })
    board.set('hidden')
    const h = renderHook((p) => useDoubleBuffer(p), { initialProps: base({ parentVis: board }) })
    flushFrames()
    expect(pressChartsFor('AAA'), 'a hidden board: no press reaches it').toBe(0)
    act(() => { board.set('visible') })
    report(h, 0, 'AAA')
    flushFrames()
    expect(pressChartsFor('AAA'), 'NON-VACUITY: shown, it counts').toBe(1)
    act(() => { board.set('hidden') })
    expect(pressChartsFor('AAA'), 'hidden again').toBe(0)
    h.unmount()
  })
})
