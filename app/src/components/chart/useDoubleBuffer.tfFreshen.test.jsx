// (2026-12-03, the in-press fresheners deleted) A TIMEFRAME PRESS ONTO A LAYER THAT IS BEHIND IS REFUSED, AND NOTHING RUNS
// IN THE PRESS. The timeframe press is decided while rendering, on the layer's last report; a hidden timeframe layer
// whose re-render waits (the store moved on) is refused 'stale', and the front draws the bars of now.
//   F1 a re-render waiting: refused 'stale', the normal switch, nothing flushed in the press
//   F2 CONTROL: nothing waiting: the stale press takes the normal switch (never a flip onto older bars)
//   F3 CONTROL: a layer that is current: the press flips as before, nothing flushed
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

describe('useDoubleBuffer: a timeframe press onto a layer that is behind', () => {
  it('F1 a re-render waiting: refused stale, the normal switch, and nothing runs in the press', async () => {
    const h = await ready()
    fresh('AAA', 'W')   // the store moved on: the layer's report holds the bars before
    FR.pending = true
    let flushed = 0
    FR.onFlush = () => { flushed += 1 }
    press(h, { tf: 'W' })
    expect(h.result.current.front, 'never a flip onto older bars').toBe(0)
    expect(h.result.current.tfs[0]).toBe('W')
    expect(db.doubleBufferStats().why.stale).toBe(1)
    expect(flushed, 'the press ran the hidden re-render').toBe(0)
    expect(FR.inSync).toEqual([])
  })

  it('F2 CONTROL: nothing waiting: the stale press takes the normal switch', async () => {
    const h = await ready()
    fresh('AAA', 'W')
    press(h, { tf: 'W' })
    expect(h.result.current.front, 'never a flip onto older bars').toBe(0)
    expect(db.doubleBufferStats().why.stale).toBe(1)
  })

  it('F3 CONTROL: a current layer: the press flips as before, nothing flushed', async () => {
    const h = await ready()
    FR.onFlush = () => { throw new Error('a layer was flushed') }
    press(h, { tf: 'W' })
    expect(h.result.current.front).toBe(1)
    expect(FR.inSync).toEqual([])
  })

  it('F5 the stats count presses and pending-at-press per press kind', async () => {
    const h = await ready()
    fresh('AAA', 'W')
    FR.pending = true
    FR.onFlush = null
    press(h, { tf: 'W' })   // decided with the re-render still waiting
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
