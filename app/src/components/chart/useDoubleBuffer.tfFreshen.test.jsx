// ⭐ (review of #3744, F1) THE TIMEFRAME PRESS BRINGS A BEHIND LAYER CURRENT BEFORE IT IS DECIDED (useDoubleBuffer
// `beforeTf`, called by the widget in the press, before the timeframe is written). The timeframe press is decided while
// rendering and had no freshener: a hidden timeframe layer (the FRONT's own, live symbol) whose re-render waits was
// refused 'stale'.
//   F1 the layer's waiting re-render runs in the press (a synchronous pass) and the press then FLIPS onto the bars the
//      store holds now; counted as a 'tf' freshen
//   F2 CONTROL: nothing waiting: beforeTf runs nothing and the stale press takes the normal switch (never a flip onto
//      older bars)
//   F3 CONTROL: a layer that is current: beforeTf runs nothing, the press flips as before
//   F4 the press it would not flip anyway (another timeframe than the one held): nothing runs
//   F5 the stats: presses, pending-at-press and stale-with-pending per press kind; pending is not stale
//   H1 markHot / hotTarget: the layers holding the first two targets are hot, the front never
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { fn(); return () => false } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true, historyComplete: () => false }))
const FR = vi.hoisted(() => ({ pending: false, onFlush: null, inSync: [] }))
vi.mock('./boardVisibility', async (orig) => {
  const m = await orig()
  return {
    ...m,
    hasPendingCurrent: (vis) => FR.pending || m.hasPendingCurrent(vis),
    flushCurrentNow: (vis) => {
      if (!FR.pending) return m.flushCurrentNow(vis)
      FR.inSync.push(m.syncPassRunning())
      FR.pending = false
      FR.onFlush?.()
      return 1
    },
  }
})

const { useDoubleBuffer, markHot, hotTarget, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { __resetTfHabitForTests } = await import('./tfHabit')

const BAR = ['60', 'D', 'W']
const keyOf = (sym, tf) => chartKeyFor({ sym, resolvedTf: tf, showExtended: false, replayCutoff: null, hasOverride: false })
const bars = new Map()
const fresh = (sym, tf) => { const b = Object.freeze([sym, tf, Math.random()]); bars.set(keyOf(sym, tf), b); return b }
const settings = { look: 1 }
let scope
const member = { m: 1 }
const idle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(400) }) }
const meta = (width = 160) => { const toRight = -(width * 0.05); return { frame: { fromRight: toRight + width, toRight, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 } }
let panes
const base = () => ({ eligible: true, sym: 'AAA', tf: 'D', tfBar: BAR, settings, cutoff: null, scope, member, parentVis: null, panes: () => panes, layerEls: () => [] })
const mount = (over = {}) => renderHook((p) => useDoubleBuffer(p), { initialProps: { ...base(), ...over } })
const report = (h, i, sym, tf) => act(() => { h.result.current.reporters[i]({ sym, tf, ext: false, bars: bars.get(keyOf(sym, tf)), cutoff: null }) })
const press = (h, over) => h.rerender({ ...base(), ...over })

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', undefined)
  scope = {}
  bars.clear()
  for (const s of ['AAA', 'BBB']) for (const tf of ['60', 'D', 'W']) fresh(s, tf)
  __setDoubleBufferBarsSourceForTests((k) => bars.get(k) ?? null)
  panes = [0, 1].map(() => { const p = { m: meta(), focus: vi.fn() }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests()
  __resetTfHabitForTests()
  FR.pending = false; FR.onFlush = null; FR.inSync.length = 0
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null) })

/** Mounted on AAA @ D (no list), both charts reported, the hidden layer on AAA @ W. */
async function ready() {
  const h = mount()
  report(h, 0, 'AAA', 'D')
  await idle()
  report(h, 1, h.result.current.syms[1], h.result.current.tfs[1])
  expect(h.result.current.tfs[1], 'NON-VACUITY: the hidden layer holds the weekly chart').toBe('W')
  return h
}

describe('useDoubleBuffer: the timeframe press freshens a layer that is behind', () => {
  it('F1 the waiting re-render runs in the press, and the press flips onto the bars the store holds now', async () => {
    const h = await ready()
    const now = fresh('AAA', 'W')   // the store moved on: the layer's report holds the bars before
    FR.pending = true
    FR.onFlush = () => { h.result.current.reporters[1]({ sym: 'AAA', tf: 'W', ext: false, bars: now, cutoff: null }) }
    let ran = false
    act(() => { ran = h.result.current.beforeTf('W') })
    expect(ran).toBe(true)
    expect(FR.inSync, 'inside a synchronous pass').toEqual([true])
    press(h, { tf: 'W' })
    expect(h.result.current.front).toBe(1)
    expect(db.doubleBufferStats().flips).toBe(1)
    expect(db.doubleBufferStats().why.stale).toBeUndefined()
    expect(db.doubleBufferStats().freshenBy).toEqual({ tf: 1 })
  })

  it('F2 CONTROL: nothing waiting: nothing runs, and the stale press takes the normal switch', async () => {
    const h = await ready()
    fresh('AAA', 'W')
    let ran = true
    act(() => { ran = h.result.current.beforeTf('W') })
    expect(ran).toBe(false)
    press(h, { tf: 'W' })
    expect(h.result.current.front, 'never a flip onto older bars').toBe(0)
    expect(db.doubleBufferStats().why.stale).toBe(1)
  })

  it('F3 CONTROL: a current layer: nothing runs and the press flips as before', async () => {
    const h = await ready()
    FR.pending = true
    FR.onFlush = () => { throw new Error('a current layer was flushed') }
    let ran = true
    act(() => { ran = h.result.current.beforeTf('W') })
    expect(ran).toBe(false)
    expect(FR.inSync).toEqual([])
    FR.pending = false
    press(h, { tf: 'W' })
    expect(h.result.current.front).toBe(1)
  })

  it('F4 a timeframe no layer holds, or the one shown: nothing runs', async () => {
    const h = await ready()
    fresh('AAA', 'W')
    FR.pending = true
    let a = true, b = true
    act(() => { a = h.result.current.beforeTf('60'); b = h.result.current.beforeTf('D') })
    expect([a, b]).toEqual([false, false])
    expect(FR.inSync).toEqual([])
  })

  it('F5 the stats count presses and pending-at-press per press kind', async () => {
    const h = await ready()
    fresh('AAA', 'W')
    FR.pending = true
    FR.onFlush = null
    press(h, { tf: 'W' })   // no beforeTf: decided with the re-render still waiting
    const s = db.doubleBufferStats()
    expect(s.presses).toEqual({ tf: 1 })
    expect(s.pendingAtPress).toEqual({ tf: 1 })
    expect(s.why.stale).toBe(1)
    expect(s.stalePending).toEqual({ tf: 1 })
    expect(s.log[s.log.length - 1]).toMatchObject({ why: 'stale', press: 'tf', pend: true })
  })

  it("F5b pending is not stale: a flip decided with a re-render waiting counts pendingAtPress, not stalePending", async () => {
    const h = await ready()
    FR.pending = true
    FR.onFlush = null
    press(h, { tf: 'W' })
    const s = db.doubleBufferStats()
    expect(s.why.flip, 'NON-VACUITY: the press flipped').toBe(1)
    expect(s.pendingAtPress).toEqual({ tf: 1 })
    expect(s.stalePending).toEqual({})
    expect(s.log[s.log.length - 1]).toMatchObject({ why: 'flip', pend: true })
  })
})

describe('markHot / hotTarget', () => {
  it('H1 the layers holding the first two targets are hot; the front and the others are not', () => {
    const full = [{ sym: 'BBB', tf: 'D', ext: null }, { sym: 'AAA', tf: 'W', ext: null }, { sym: 'CCC', tf: 'D', ext: null }]
    expect(hotTarget(full, { sym: 'AAA', tf: 'W' })).toBe(true)
    expect(hotTarget(full, { sym: 'CCC', tf: 'D' })).toBe(false)
    expect(hotTarget(full, { sym: 'AAA', tf: 'W', ext: true }), 'another session is another row').toBe(false)
    const handles = [{}, {}, {}, {}]
    markHot(handles, { front: 0, syms: ['BBB', 'AAA', 'CCC', null], tfs: ['D', 'W', 'D', 'D'], exts: [null, null, null, null] }, full)
    expect(handles.map((x) => x.hot)).toEqual([false, true, false, false])
    markHot(handles, { front: 1, syms: ['BBB', 'AAA', 'CCC', null], tfs: ['D', 'W', 'D', 'D'], exts: [null, null, null, null] }, full)
    expect(handles.map((x) => x.hot)).toEqual([true, false, false, false])
  })
})
