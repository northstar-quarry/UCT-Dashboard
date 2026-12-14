// ⭐⭐ (2026-12-13, the normal-PC sweep: one row named on a linked board of 4-8 charts re-targeted every chart's hidden layer in
// ONE 85-439 ms task) A ROW STAGED FOR A BIG BOARD IS PREPARED ONE CHART PER TASK (pressBoard stageRowPrep, useDoubleBuffer's
// typed door):
//   RP1 a staged row moves NO chart's hidden layer in the publishing task: every chart queues; each step of the queue moves
//       exactly ONE (the shown, biggest first), and after the last every layer holds the row
//   RP2 CONTROL: the same name published unstaged (a typed search, a small board) moves every chart's layer at once, as before
//   RP3 a chart that unmounts, or whose front moves, leaves the queue; a withdrawn name drops the rest (no step moves a layer)
//   RP4 the prepared layer flips: a press to the staged row after its chart reported flips (flipDecision unchanged)
//   RP5 a press on the staged row aims again only the layers that hold it (pressBoard markPressTargets): an unprepared one
//       aimed would draw its old row's changes between the press and the click
// Mutation proof (remote runs): the staged branch removed from the typed door's subscriber -> RP1 red (all four move in the
// publishing task); pressBoard `_tick` drawing every queued chart in one task -> RP1 red (4 after the first step).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const pb = await import('./pressBoard')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')

const SYMS = ['AAA', 'BBB', 'CCC', 'DDD']
const keyOf = (sym) => chartKeyFor({ sym, resolvedTf: 'D', showExtended: false, replayCutoff: null, hasOverride: false })
const bars = {}
const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
const ticks = []
const runTick = () => act(() => { const t = ticks.shift(); if (t) t() })
const flushFrames = () => act(() => { for (const f of frames.splice(0)) f() })
const report = (h, i, sym) => act(() => { h.result.current.reporters[i]({ sym, tf: 'D', ext: false, bars: bars[sym], cutoff: null }) })

// one widget of the board: its own budget scope and member, its own panes, a layer element of `area` px
function widget(area = 100) {
  const panes = [0, 1].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  const el = { ownerDocument: document, contains: () => false, getBoundingClientRect: () => ({ width: area, height: 1 }) }
  const props = { eligible: true, sym: 'AAA', tf: 'D', settings, cutoff: null, scope: {}, member: {}, parentVis: null, panes: () => panes, layerEls: () => [el, el] }
  const h = renderHook((p) => useDoubleBuffer(p), { initialProps: props })
  h.props = props
  h.area = area
  report(h, 0, 'AAA')
  return h
}
const hiddenOf = (h) => { const r = h.result.current; return r.syms[1 - r.front] }
const holding = (hs, sym) => hs.filter((h) => hiddenOf(h) === sym)

beforeEach(() => {
  frames.length = 0
  ticks.length = 0
  for (const s of SYMS) bars[s] = Object.freeze([s])
  const byKey = new Map(SYMS.map((s) => [keyOf(s), s]))
  __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? bars[byKey.get(k)] : null))
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests(); db.__resetRetargetLaneForTests()
  pb.__resetPressBoardForTests()
  pb.__setRowPrepSchedulerForTests((fn) => { ticks.push(fn); return () => { const i = ticks.indexOf(fn); if (i >= 0) ticks.splice(i, 1) } })
})
afterEach(() => {
  pb.__setRowPrepSchedulerForTests(null); pb.__resetPressBoardForTests()
  nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null)
})

const board = () => [widget(100), widget(400), widget(200), widget(300)]
const stage = (sym) => act(() => { pb.stageRowPrep('AAA', sym); nf.publishTypedNext('AAA', sym) })

describe('useDoubleBuffer: a row staged for a big board is prepared one chart per task', () => {
  it('RP1 nothing moves in the publishing task; each step moves exactly one layer, the biggest first', () => {
    const hs = board()
    stage('CCC')
    expect(holding(hs, 'CCC').length, 'a staged row drew every chart in the publishing task').toBe(0)
    expect(pb.rowPrepState().queued, 'NON-VACUITY: every chart queued its step').toBe(4)
    const order = []
    for (let k = 1; k <= 4; k++) {
      runTick()
      const now = holding(hs, 'CCC')
      expect(now.length, `after step ${k}: one chart per task`).toBe(k)
      order.push(now.map((h) => h.area).find((a) => !order.includes(a)))
    }
    expect(order, 'the biggest shown chart first').toEqual([400, 300, 200, 100])
    expect(ticks.length, 'nothing left queued').toBe(0)
    expect(pb.pressBoardStats().prep.steps).toBe(4)
    for (const h of hs) h.unmount()
  })

  it('RP2 CONTROL: the same name unstaged moves every layer at once', () => {
    const hs = board()
    act(() => { nf.publishTypedNext('AAA', 'CCC') })
    expect(holding(hs, 'CCC').length, 'the typed door as before').toBe(4)
    expect(pb.rowPrepState().queued).toBe(0)
    for (const h of hs) h.unmount()
  })

  it('RP3 an unmounted chart and a moved front leave the queue; a withdrawn name drops the rest', () => {
    const hs = board()
    stage('CCC')
    expect(pb.rowPrepState().queued).toBe(4)
    hs[1].unmount()
    expect(pb.rowPrepState().queued, 'the unmounted chart left').toBe(3)
    hs[3].rerender({ ...hs[3].props, sym: 'DDD' })
    expect(pb.rowPrepState().queued, 'the chart whose front moved left').toBe(2)
    runTick()
    expect(holding([hs[0], hs[2]], 'CCC').length).toBe(1)
    act(() => { nf.publishTypedNext('AAA', null) })
    runTick()
    expect(holding([hs[0], hs[2]], 'CCC').length, 'a withdrawn name moved a layer').toBe(1)
    expect(pb.rowPrepState().queued).toBe(0)
    for (const h of [hs[0], hs[2], hs[3]]) h.unmount()
  })

  it('RP5 a press on the staged row aims again only the layers holding it', () => {
    const hs = board()
    stage('CCC')
    runTick()
    const aimed = () => hs.filter((h) => { const r = h.result.current; return r.handles[1 - r.front].pressUntil > performance.now() })
    for (const h of hs) { const r = h.result.current; r.handles[1 - r.front].pressUntil = 0 }
    expect(aimed().length).toBe(0)
    pb.markPressTargets('AAA', 'CCC')
    expect(aimed().map((h) => h.area), 'only the prepared chart (the biggest)').toEqual([400])
    for (const h of hs) h.unmount()
  })

  it('RP4 a prepared layer whose chart reported flips at the press', () => {
    const hs = board()
    stage('CCC')
    runTick()
    const [h] = holding(hs, 'CCC')
    const hidden = 1 - h.result.current.front
    report(h, hidden, 'CCC')
    h.rerender({ ...h.props, sym: 'CCC' })
    expect(h.result.current.front, 'the prepared chart flipped').toBe(hidden)
    expect(db.doubleBufferStats().flips).toBe(1)
    for (const x of hs) x.unmount()
  })
})
