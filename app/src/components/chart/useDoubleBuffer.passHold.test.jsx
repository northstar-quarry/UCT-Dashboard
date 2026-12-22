// ⭐⭐ (2026-12-22, boardVisibility HIDDEN_PASS_WAIT_MS) THE ROW AHEAD KEEPS REPORTING WHILE ITS STORE KEEPS MOVING. Through the
// real bar store, the real useBarSnapshot feed (forwardWhileCurrent) and the real double buffer; each layer's chart is a MODEL
// of StockChart's hidden pass, the two facts of it this rule rests on:
//   - a hidden pass is split over tasks, registered as the layer's waiting work (addPendingCurrent), and reports after the
//     last (here: SPLIT_MS after it began);
//   - a pass with new bars that finds a split applying CANCELS it and reports nothing (`_endSplit`).
// The store's rows change every STEP_MS, sooner than a pass takes.
//   H1 (red first) the layer reports each pass it began (none is cancelled) and a press to the row flips: the rows it
//      drew are the store's but the newest one (a tail flip), bar for bar
//   H2 CONTROL a closed bar the layer drew is restated in the store (one share of volume): refused 'stale', the normal
//      switch, whatever the layer finished
//   H3 CONTROL the store at rest: one pass, one report, the flip (nothing waited for a pass)
//   (5m and W: the rule reads no timeframe)
import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => false, lakePending: () => false, deviceHold: () => null, savedHold: () => null, historyComplete: () => false }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests, __endProofTaskForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const bv = await import('./boardVisibility')
const { useBarSnapshot } = await import('../../data/barStore/useBarSnapshot')
const { createBarStore } = await import('../../data/barStore/index')
const { legacyBars } = await import('../../data/barStore/adapter')
const { fakeStream, fakeCandle, fakePrices } = await import('../../data/barStore/testing/fakeFeeds')

const SPLIT_MS = 350   // a hidden pass, begun to reported
const STEP_MS = 300    // the store's rows change this often
const T0 = Date.UTC(2026, 10, 2, 15, 0) / 1000   // a Monday
const STEP = { 5: 300, W: 7 * 86400 }
const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
const SCOPE = {}, MEMBER = {}
let store, TF, panes, last, M
const keyOf = (sym) => chartKeyFor({ sym, resolvedTf: TF, showExtended: false, replayCutoff: null, hasOverride: false })
const live = (sym, k, c = 10, v = 1) => { const t = T0 + k * STEP[TF]; store.applyLive(keyOf(sym), { sym, tf: TF, t_s: t, bar: { t: t * 1000, o: c, h: c, l: c, c, v }, rev: t }) }
const rowsOf = (sym) => { const k = keyOf(sym); return store.registry.has(k) ? legacyBars(store.getBaseSnapshot(k)) : null }

/** The model of one layer's chart (see the head of this file). */
function LayerChart({ i, sym, v }) {
  const snap = useBarSnapshot(sym ? keyOf(sym) : null, { store, wake: 'base' })
  React.useLayoutEffect(() => {
    const bars = sym && snap ? legacyBars(snap) : null
    if (!bars || !bars.length) return
    const h = v.handles[i]
    const report = () => { M.reports[i] += 1; v.reporters[i]({ sym, tf: TF, ext: false, bars, cutoff: null }) }
    if (M.split[i]) { M.split[i](); M.cancelled += 1 }           // a split still applying: cancelled, reports nothing
    M.drawn[i] = bars
    if (!bv.boardHiddenNow(h)) { report(); return }              // a shown chart's pass is never split
    M.began[i] += 1
    let unpend = () => {}
    const t = setTimeout(() => { M.split[i] = null; unpend(); report() }, SPLIT_MS)
    unpend = bv.addPendingCurrent(h, () => {})
    M.split[i] = () => { clearTimeout(t); unpend(); M.split[i] = null }
  }, [snap, sym])   // eslint-disable-line react-hooks/exhaustive-deps -- the model reads this render's handles
  return null
}
function Widget({ sym }) {
  const v = useDoubleBuffer({ eligible: true, sym, tf: TF, settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => [] })
  React.useLayoutEffect(() => { last = v })
  return [0, 1].map((i) => (
    <bv.BoardVisibilityContext.Provider key={i} value={v.handles[i]}><LayerChart i={i} sym={v.syms[i]} v={v} /></bv.BoardVisibilityContext.Provider>
  ))
}
const flushFrames = () => act(() => { for (const f of frames.splice(0)) f() })
const tick = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
/** `ms` of the page's time in 10 ms tasks (React renders an update at the end of the act that made it: a long act would
 *  move every render to its end). */
const run = async (ms) => { for (let t = 0; t < ms; t += 10) await tick(10) }

function boot(tf) {
  TF = tf
  const io = { memPeekEntry: () => null, idbGet: async () => null, memPutMonotonic: () => null, idbPutMonotonic: async () => null }
  store = createBarStore({ request: vi.fn(() => new Promise(() => {})), io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {} })
  __setDoubleBufferBarsSourceForTests((key) => (store.registry.has(key) ? legacyBars(store.getBaseSnapshot(key)) : null))
}
/** Front AAA shown; the hidden layer on BBB, its first pass finished and reported; the store at rest. */
async function start(tf) {
  boot(tf)
  nf.publishScanNeighbors('AAA', ['BBB'], [])
  const h = render(<Widget sym="AAA" />)
  await tick(0)
  act(() => { for (const k of [0, 1, 2]) live('AAA', k) })
  await tick(0)
  flushFrames()                                                  // the mount's re-target: the hidden layer takes BBB
  await tick(0)
  expect(last.syms, 'NON-VACUITY: the hidden layer took the row ahead').toEqual(['AAA', 'BBB'])
  act(() => { for (const k of [0, 1, 2]) live('BBB', k) })       // its rows land: its first pass
  await tick(SPLIT_MS + 50)
  flushFrames()
  await tick(SPLIT_MS + 50)
  expect(rowsOf('BBB')?.length, 'NON-VACUITY: the store holds its rows').toBe(3)
  expect(M.reports[1], 'NON-VACUITY: and the layer reported them').toBeGreaterThan(0)
  expect(M.drawn[1]).toBe(rowsOf('BBB'))
  expect(bv.passApplying(last.handles[1])).toBe(false)
  __endProofTaskForTests()
  return h
}

beforeEach(() => {
  vi.useFakeTimers()
  frames.length = 0; last = null
  M = { split: [null, null], cancelled: 0, reports: [0, 0], began: [0, 0], drawn: [null, null] }
  panes = [0, 1].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__setDoubleBufferForTests(true)
  db.__resetDoubleBufferStatsForTests()
  bv.__resetHiddenFeedForTests(); bv.__resetKeptCatchUpForTests()
  // (a page whose transitions starve commits a hidden catch-up plainly: rendered in the task that asks it, not in React's
  // own time. The slow PC this rule was measured on is such a page.)
  for (let i = 0; i < bv.TRANSITION_STARVE_ON_COUNT; i++) bv.noteTransitionStarved('catch-up')
  __endProofTaskForTests()
})
afterEach(() => {
  vi.useRealTimers(); nf.__setNeighborFramesForTests(null); db.__setDoubleBufferForTests(null); __setDoubleBufferBarsSourceForTests(null)
  bv.__resetTransitionStarveForTests(); __endProofTaskForTests(); document.body.innerHTML = ''
})

for (const tf of ['5', 'W']) {
  describe(`the row ahead keeps reporting while its store keeps moving (${tf})`, () => {
    it('H1 (red first) every pass begun is reported, and the press flips on the rows it drew', async () => {
      const h = await start(tf)
      const r0 = M.reports[1], b0 = M.began[1]
      // the store's rows move every STEP_MS, sooner than a pass takes: a new bar each time
      for (let k = 3; k <= 5; k++) { act(() => { live('BBB', k) }); await run(STEP_MS) }
      // 900 ms in: two passes finished (~0-350, ~350-700), the third applying; the store one bar past the second
      expect(M.cancelled, 'a pass that had begun was cancelled').toBe(0)
      expect(M.reports[1] - r0, 'NON-VACUITY: the layer reported while its store moved').toBe(2)
      expect(M.began[1] - b0).toBe(3)
      expect(bv.hiddenFeedStats().passHeld, 'NON-VACUITY: re-renders waited for a pass').toBeGreaterThan(0)
      expect(bv.hiddenFeedStats().passCapped).toBe(0)
      __endProofTaskForTests()
      const now = rowsOf('BBB')
      act(() => { h.rerender(<Widget sym="BBB" />) })
      expect(db.doubleBufferStats().why).toEqual({ flip: 1 })
      expect(last.front, 'the press flipped').toBe(1)
      // ...and what the shown layer's chart was handed is the store's rows of now, the very array
      flushFrames()
      await run(SPLIT_MS + 200)
      expect(now.length).toBe(6)
      expect(rowsOf('BBB')).toBe(now)
      expect(M.drawn[1], 'the shown chart drew the store\'s rows of now').toBe(now)
    })

    it('H2 CONTROL a closed bar the layer drew is restated: refused stale, the normal switch', async () => {
      const h = await start(tf)
      for (let k = 3; k <= 5; k++) { act(() => { live('BBB', k) }); await run(STEP_MS) }
      // an older closed bucket the layer drew, one share of volume: what the store gives the key now
      const now = rowsOf('BBB').slice()
      now[1] = Object.freeze({ ...now[1], v: now[1].v + 1 })
      __setDoubleBufferBarsSourceForTests((key) => (key === keyOf('BBB') ? now : null))
      __endProofTaskForTests()
      act(() => { h.rerender(<Widget sym="BBB" />) })
      expect(db.doubleBufferStats().why).toEqual({ stale: 1 })
      expect(last.front, 'the normal switch of the front').toBe(0)
      expect(last.syms[0]).toBe('BBB')
    })

    it('H3 CONTROL the store at rest: the flip, and nothing waited for a pass', async () => {
      const h = await start(tf)
      expect(bv.hiddenFeedStats().passHeld).toBe(0)
      act(() => { h.rerender(<Widget sym="BBB" />) })
      expect(db.doubleBufferStats().why).toEqual({ flip: 1 })
      expect(last.front).toBe(1)
      expect(M.cancelled).toBe(0)
    })
  })
}
