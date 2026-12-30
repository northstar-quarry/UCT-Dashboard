// ⭐ (2026-12-02, PR 4) CURRENT BY CONTENT, AND THE HIDDEN LAYER FRAMED IN THE TASK AFTER ITS REPORT.
// 'stale' protects one thing: a flip never shows bars other than the ones the normal switch would draw now. The same
// array proves it; so do the same bars in another array. Any bar that differs is still 'stale'.
//   B1 barsContentEqual: the same bars in two arrays (shared bar objects or equal ones); never for a bar that differs
//      in ANY field at ANY position, a length that differs, an empty pair, elements that are no bar objects, a pair
//      longer than BARS_EQUAL_MAX
//   B2 flipDecision: another array with the same bars flips, marked byContent; one differing bar is 'stale'
//   B3 the hook: the store gives a NEW array holding the same bars since the hidden chart reported: the press flips,
//      counted in contentFlips
//   B4 (2026-12-04) the newest bar ticked: a TAIL flip (the catch-up after the paint); B4b CONTROL an older bar changed:
//      refused 'stale', the normal switch (contentFlips 0)
//   B5 CONTROL: the very array: a flip, not counted as by content
//   M1 a hidden layer's report frames THAT layer in the next task (no 120 ms debounce, no idle wait)
//   M2 CONTROL: the front's own view change keeps the debounced path (nothing in the next task)
//   M3 a report of the FRONT frames nothing in the next task
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { __setPressSamePictureForTests, __setPressSamePictureWideForTests } from './pressSwitch'

// (the rules by whole array alone: what chart/samePicture says after them is in its own tests)
__setPressSamePictureForTests(false); __setPressSamePictureWideForTests(false)

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { fn(); return () => false } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { barsContentEqual, flipDecision, BARS_EQUAL_MAX } = db

const bar = (i, over = {}) => ({ t: 1_700_000_000 + i * 60, o: 10 + i, h: 11 + i, l: 9 + i, c: 10.5 + i, v: 100 + i, ...over })
const series = (n) => Array.from({ length: n }, (_, i) => bar(i))
const copy = (a) => a.map((b) => ({ ...b }))

describe('barsContentEqual', () => {
  it('B1 the same bars in two arrays; never for any bar that differs', () => {
    const a = series(50)
    expect(barsContentEqual(a, a)).toBe(true)
    expect(barsContentEqual(a, a.slice())).toBe(true)          // another array of the SAME bar objects
    expect(barsContentEqual(a, copy(a))).toBe(true)            // other objects, equal bars
    for (const at of [0, 25, 49]) {
      for (const f of ['t', 'o', 'h', 'l', 'c', 'v']) {
        const b = copy(a)
        b[at] = { ...b[at], [f]: b[at][f] + 1 }
        expect(barsContentEqual(a, b), `${f} of bar ${at}`).toBe(false)
        expect(barsContentEqual(b, a), `${f} of bar ${at} (reversed)`).toBe(false)
      }
    }
    expect(barsContentEqual(a, copy(a).slice(1))).toBe(false)  // a history page more (or less)
    expect(barsContentEqual(a, [...copy(a), bar(50)])).toBe(false)
    expect(barsContentEqual([], [])).toBe(false)
    expect(barsContentEqual(a, null)).toBe(false)
    expect(barsContentEqual(null, null)).toBe(false)
    expect(barsContentEqual([1, 2, 3], [1, 2, 3])).toBe(false) // no bar objects: nothing proved
    expect(barsContentEqual(['AAA', 'D'], ['AAA', 'D'])).toBe(false)
    const hole = copy(a); hole[7] = null
    expect(barsContentEqual(a, hole)).toBe(false)
  })

  it('B1b a pair longer than BARS_EQUAL_MAX is not compared', () => {
    const one = bar(0)
    const long = new Array(BARS_EQUAL_MAX + 1).fill(one)
    expect(barsContentEqual(long, long.slice())).toBe(false)
    const most = new Array(BARS_EQUAL_MAX).fill(one)
    expect(barsContentEqual(most, most.slice())).toBe(true)
  })

  it('B2 flipDecision: the same bars in another array flip, marked; one differing bar is stale', () => {
    const settings = { a: 1 }
    const a = series(20)
    const want = { sym: 'BBB', tf: 'D', ext: false, settings, replay: false }
    const report = { sym: 'BBB', tf: 'D', ext: false, bars: a, settings }
    const ok = () => 'ok'
    expect(flipDecision(want, report, () => a, ok)).toEqual({ flip: true, why: 'flip' })
    expect(flipDecision(want, report, () => copy(a), ok)).toEqual({ flip: true, why: 'flip', byContent: true })
    const ticked = copy(a); ticked[19] = { ...ticked[19], c: ticked[19].c + 0.01 }
    expect(flipDecision(want, report, () => ticked, ok)).toEqual({ flip: true, why: 'flip', byContent: true, tail: true })
    const older = copy(a); older[18] = { ...older[18], c: older[18].c + 0.01 }
    expect(flipDecision(want, report, () => older, ok)).toEqual({ flip: false, why: 'stale' })
    expect(flipDecision(want, report, () => copy(a), () => 'view-short')).toEqual({ flip: false, why: 'view-short' })
  })
})

const keyOf = (sym) => chartKeyFor({ sym, resolvedTf: 'D', showExtended: false, replayCutoff: null, hasOverride: false })
const store = {}
const settings = { look: 1 }
const meta = (width = 160) => { const toRight = -(width * 0.05); return { frame: { fromRight: toRight + width, toRight, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 } }
let panes
let writes
const base = () => ({ eligible: true, sym: 'AAA', tf: 'D', settings, cutoff: null, scope: {}, member: {}, parentVis: null, panes: () => panes, layerEls: () => [] })
const rep = (h, i, sym, bars = store[sym]) => act(() => { h.result.current.reporters[i]({ sym, tf: 'D', ext: false, bars, cutoff: null }) })
const idle = async (ms = 400) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', undefined)
  for (const s of ['AAA', 'BBB', 'CCC']) store[s] = Object.freeze(series(40))
  const byKey = new Map(['AAA', 'BBB', 'CCC'].map((s) => [keyOf(s), s]))
  __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? store[byKey.get(k)] : null))
  writes = []
  panes = [0, 1].map((i) => {
    const p = { m: meta(), focus: () => {} }
    p.getDateMeta = () => p.m
    p.viewDo = (op, f) => { if (op === 'restoreView') { writes.push(i); p.m = { ...p.m, frame: { fromRight: f.fromRight, toRight: f.toRight, locked: false } } } }
    return p
  })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests(); db.__resetRetargetLaneForTests()
  nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], [])
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null) })

async function ready() {
  const h = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
  rep(h, 0, 'AAA')
  await idle()
  expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
  rep(h, 1, 'BBB')
  await idle(1500)
  return h
}

describe('useDoubleBuffer: current by content', () => {
  it('B3 the store gives a new array holding the same bars: the press flips, counted', async () => {
    const h = await ready()
    store.BBB = Object.freeze(copy(store.BBB))               // the array made again; no bar changed
    h.rerender({ ...base(), sym: 'BBB' })
    expect(db.doubleBufferStats().why).toEqual({ flip: 1 })
    expect(db.doubleBufferStats().contentFlips).toBe(1)
    expect(h.result.current.front).toBe(1)
  })

  it('B4 the newest bar ticked: a tail flip', async () => {
    const h = await ready()
    const next = copy(store.BBB); next[39] = { ...next[39], c: next[39].c + 0.01 }
    store.BBB = Object.freeze(next)
    h.rerender({ ...base(), sym: 'BBB' })
    expect(db.doubleBufferStats().why).toEqual({ flip: 1 })
    expect(h.result.current.front).toBe(1)
  })

  it('B4b CONTROL: an older bar changed: refused stale, the normal switch', async () => {
    const h = await ready()
    const next = copy(store.BBB); next[30] = { ...next[30], c: next[30].c + 0.01 }
    store.BBB = Object.freeze(next)
    h.rerender({ ...base(), sym: 'BBB' })
    expect(db.doubleBufferStats().why).toEqual({ stale: 1 })
    expect(db.doubleBufferStats().contentFlips).toBe(0)
    expect(h.result.current.front).toBe(0)
  })

  it('B5 CONTROL: the very array: a flip, not by content', async () => {
    const h = await ready()
    h.rerender({ ...base(), sym: 'BBB' })
    expect(db.doubleBufferStats().why).toEqual({ flip: 1 })
    expect(db.doubleBufferStats().contentFlips).toBe(0)
  })
})

describe('useDoubleBuffer: a hidden layer is framed in the task after its report', () => {
  it('M1 the hidden layer reported with its view moved: framed in the next task, that layer only', async () => {
    const h = await ready()
    panes[0].m = meta(300)                                    // the front shows 300 bars; the hidden chart's pass left 160
    writes.length = 0
    rep(h, 1, 'BBB')
    expect(writes).toEqual([])                                // not inside the report itself
    await idle(0)
    expect(writes).toEqual([1])
    expect(panes[1].m.frame.fromRight).toBe(panes[0].m.frame.fromRight)
  })

  it('M2 CONTROL: the front view change is debounced, as before', async () => {
    const h = await ready()
    panes[0].m = meta(300)
    writes.length = 0
    act(() => { h.result.current.viewChanged(0) })
    await idle(100)
    expect(writes).toEqual([])
    await idle(400)
    expect(writes).toEqual([1])
  })

  it('M3 a report of the front frames nothing in the next task', async () => {
    const h = await ready()
    panes[0].m = meta(300)
    writes.length = 0
    rep(h, 0, 'AAA')
    await idle(0)
    expect(writes).toEqual([])
  })
})
