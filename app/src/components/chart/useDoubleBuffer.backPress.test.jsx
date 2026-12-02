// ⛔ (review of #3704) THE ROW BEHIND IS THE OLD FRONT, KEPT AS IT WAS DRAWN, and a live chart keeps ticking. A press
// back must never show the bars it drew before the tick:
//   K1 the store moved on since the old front reported, nothing waiting: the press back is refused 'stale' (the normal
//      switch draws the bars of now); it does NOT flip
//   K2 ...with the layer's re-render waiting: the freshener runs it in the press's own task, the layer reports the bars
//      of NOW, and the press flips onto those (the report the flip read holds the new array, never the old one)
//   K3 CONTROL: no tick: the press back flips as it is, the freshener is not needed
import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true }))
// the hidden layer's waiting re-render (forwardWhileCurrent), driven per test: `pending` says one waits; the flush runs it
const FR = vi.hoisted(() => ({ pending: false, onFlush: null }))
vi.mock('./boardVisibility', async (orig) => {
  const m = await orig()
  return {
    ...m,
    hasPendingCurrent: (vis) => FR.pending || m.hasPendingCurrent(vis),
    flushCurrentNow: (vis) => { if (!FR.pending) return m.flushCurrentNow(vis); FR.pending = false; FR.onFlush?.(); return 1 },
  }
})

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { __resetTfHabitForTests } = await import('./tfHabit')
const { freshenWould, freshenForFlip } = await import('./flipReady')

const ROWS = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE']
const keyOf = (sym, tf) => chartKeyFor({ sym, resolvedTf: tf, showExtended: false, replayCutoff: null, hasOverride: false })
const bar = (i, c = 10) => ({ t: 1_700_000_000 + i * 86_400, o: c, h: c + 1, l: c - 1, c, v: 100 })
const store = new Map()
const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
let panes
let last = null
const SCOPE = {}, MEMBER = {}
function Widget(props) {
  const v = useDoubleBuffer({ eligible: true, tf: 'D', tfBar: ['60', 'D', 'W'], layers: 4, settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => [], ...props })
  React.useLayoutEffect(() => { last = v })
  return null
}
const reportOne = (i) => act(() => { const s = last.syms[i], tf = last.tfs[i]; last.reporters[i]({ sym: s, tf, ext: false, bars: store.get(keyOf(s, tf)), cutoff: null }) })
const flush = () => act(() => { for (const f of frames.splice(0)) f() })
const settle = () => { for (let k = 0; k < 4; k++) { last.syms.forEach((s, i) => { if (s) reportOne(i) }); flush() } }
const centre = (sym) => {
  const at = (k) => ROWS[(((ROWS.indexOf(sym) + k) % ROWS.length) + ROWS.length) % ROWS.length]
  act(() => { nf.publishScanNeighbors(sym, [at(1), at(2)], [at(-1), at(-2)]) })
}
const stats = () => db.doubleBufferStats()
/** the newest bar of BBB ticks: the store gives a new array from now on */
const tick = () => { const was = store.get(keyOf('BBB', 'D')); const next = was.slice(0, -1).concat([{ ...was[was.length - 1], c: 99, h: 100 }]); store.set(keyOf('BBB', 'D'), Object.freeze(next)); return { was, next } }

beforeEach(() => {
  frames.length = 0; last = null; FR.pending = false; FR.onFlush = null
  store.clear()
  for (const s of ROWS) for (const tf of ['60', 'D', 'W']) store.set(keyOf(s, tf), Object.freeze([bar(0), bar(1), bar(2)]))
  __setDoubleBufferBarsSourceForTests((k) => store.get(k) ?? null)
  panes = [0, 1, 2, 3].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests(); db.__resetRetargetLaneForTests()
  __resetTfHabitForTests()
})
afterEach(() => { nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null) })

/** Walked BBB -> CCC by a flip: the layer that showed BBB is hidden now, still drawn on BBB (the row behind). */
function walked() {
  centre('BBB')
  const h = render(<Widget sym="BBB" />)
  settle()
  const wasFront = last.front
  h.rerender(<Widget sym="CCC" />)
  centre('CCC'); settle()
  expect(stats().why).toEqual({ flip: 1 })
  expect(last.syms[wasFront]).toBe('BBB')
  return { h, wasFront }
}

describe('useDoubleBuffer: the press back onto the kept old front, on a chart that ticked', () => {
  it('K3 CONTROL: no tick: the press back flips as it is', () => {
    const { h, wasFront } = walked()
    expect(freshenWould(MEMBER, 'BBB')).toBe('flip')
    h.rerender(<Widget sym="BBB" />)
    expect(stats().why).toEqual({ flip: 2 })
    expect(last.front).toBe(wasFront)
  })

  it('K1 the store moved on, nothing waiting: refused stale, never a flip onto the bars before the tick', () => {
    const { h, wasFront } = walked()
    tick()
    expect(freshenWould(MEMBER, 'BBB')).toBe(false)
    h.rerender(<Widget sym="BBB" />)
    expect(stats().why).toEqual({ flip: 1, stale: 1 })
    expect(last.front).not.toBe(wasFront)                    // the normal switch: the front draws the bars of now
    expect(last.syms[last.front]).toBe('BBB')
  })

  it('K2 the re-render waiting: the freshener runs it in the press, and the flip lands on the bars of NOW', () => {
    const { h, wasFront } = walked()
    const { was, next } = tick()
    FR.pending = true
    let reported = null
    FR.onFlush = () => { reported = store.get(keyOf('BBB', 'D')); last.reporters[wasFront]({ sym: 'BBB', tf: 'D', ext: false, bars: reported, cutoff: null }) }
    expect(freshenWould(MEMBER, 'BBB')).toBe('freshen')
    let ran = false
    act(() => { ran = freshenForFlip(MEMBER, 'BBB') })
    expect(ran).toBe(true)
    expect(reported).toBe(next)
    expect(reported).not.toBe(was)
    h.rerender(<Widget sym="BBB" />)
    expect(stats().why).toEqual({ flip: 2 })
    expect(last.front).toBe(wasFront)
    expect(stats().freshened).toBe(1)
  })
})
