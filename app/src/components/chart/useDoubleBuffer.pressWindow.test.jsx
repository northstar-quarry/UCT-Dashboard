// ⭐ (2026-12-02, rig A 2ee97610d6 vs B eec6fcdb85, 4x CPU, RTH: presses that FLIPPED got slower, p50 28-33 -> 47-77 ms,
// while B re-targeted twice as often) WHAT A FLIPPED ARROW PRESS COSTS, COUNTED: in the press's own task (from the key to
// the end of its commit and the effects React runs in it), and in the stretch after it (the rig's 2.5 s dwell).
// The layers here are real double-buffer layers (useDoubleBuffer, boardVisibility's current feed, the layer handles);
// only the chart is a stand-in: it reads its bars from a store at render, "setData"s when the array it draws changes,
// and reports every pass, as StockChart does.
//   W1 a flipped press renders NO chart, sets no data and issues no re-target in its task; one React commit
//   W2 ...and when the store made the shown row's array AGAIN since its pass (the same bars: a flip by content), the
//      layer's waiting re-render is NOT run in the press: the pixels are proved equal, it runs after the paint
//   W3 after the press: the two layers a press moves (the row ahead, then the habitual timeframe: one hidden chart at a
//      time) are planned once each: no re-plan that issues nothing (master: 4 plans for 2 issued); each moved hidden
//      chart is rendered once. The same with three layers and with four (the fourth layer is not what doubled them)
//   W2b a second press before the deferred catch-up: the layer it hides keeps its re-render waiting (never run in a
//      press, shown or hidden); W2c a layer that stays shown keeps it through presses elsewhere, and what it shows
//      right after the flip is what the full setData would draw; a store change after the flip still lands at once
//   W5 a fast walk (10 presses 120 ms apart) flips no less than master; W6 a lost report still issues the next layer
//      after RETARGET_NEXT_MS
import React, { Profiler, memo, useContext, useEffect, useLayoutEffect, useReducer, useRef } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return i >= 0 } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true }))
// every re-target RUN (a plan made: shadowTargetsFor is asked once per run), counted per phase
const M = vi.hoisted(() => ({ phase: 'mount', n: {} }))
const bump = (what) => { const p = (M.n[M.phase] ||= {}); p[what] = (p[what] || 0) + 1 }
vi.mock('./doubleBuffer', async (orig) => {
  const m = await orig()
  return { ...m, shadowTargetsFor: (...a) => { bump('plans'); return m.shadowTargetsFor(...a) } }
})

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { BoardVisibilityContext, forwardWhileCurrent, noteBoardInput, hasPendingCurrent } = await import('./boardVisibility')
const { __resetTfHabitForTests } = await import('./tfHabit')

const ROWS = ['R0', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9', 'RA', 'RB']
const keyOf = (sym, tf) => chartKeyFor({ sym, resolvedTf: tf, showExtended: false, replayCutoff: null, hasOverride: false })
const bar = (s, i) => ({ t: 1_700_000_000 + i * 86400, o: s + i, h: s + i + 1, l: s + i - 1, c: s + i + 0.5, v: 100 + i })
const series = (s) => Object.freeze(Array.from({ length: 60 }, (_, i) => bar(s, i)))
// the store: a key's bars NOW, and who is told when they change (the chart's base feed)
const rows = new Map()
const subs = new Map()
const put = (k, arr) => { rows.set(k, arr); for (const cb of [...(subs.get(k) || [])]) cb() }
const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
let panes
let last = null
// what each layer's chart DRAWS (its last setData), by its handle: the pixels, the legend, the last-price tag all read it
const DRAWN = new Map()
const MUTE = new Set()   // rows whose chart never reports (a lost report: no bars, a failed pass)

// the chart stand-in: renders with the store's bars of its row, "setData"s a new array, reports every pass
const Chart = memo(function Chart({ sym, tf, reporter }) {
  const vis = useContext(BoardVisibilityContext)
  const [, force] = useReducer((x) => x + 1, 0)
  const k = keyOf(sym, tf)
  const bars = rows.get(k) ?? null
  bump(vis.state === 'visible' ? 'frontRenders' : 'hiddenRenders')
  useEffect(() => {
    const { cb, stop } = forwardWhileCurrent(vis, () => force())
    let set = subs.get(k)
    if (!set) subs.set(k, (set = new Set()))
    set.add(cb)
    return () => { set.delete(cb); stop() }
  }, [vis, k])
  const drawn = useRef(null)
  useLayoutEffect(() => {
    if (!bars) return
    if (drawn.current !== bars) { drawn.current = bars; DRAWN.set(vis, { sym, tf, bars }); bump(vis.state === 'visible' ? 'frontSetData' : 'hiddenSetData') }
    if (!MUTE.has(sym)) reporter({ sym, tf, ext: false, bars, cutoff: null })
  })
  return null
})
const SCOPE = {}, MEMBER = {}
function Widget({ sym, layers }) {
  const v = useDoubleBuffer({ eligible: true, sym, tf: 'D', tfBar: ['60', 'D', 'W'], layers, settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => [] })
  useLayoutEffect(() => { last = v })
  return (
    <>
      {v.syms.map((s, i) => (s ? (
        <BoardVisibilityContext.Provider key={i} value={v.handles[i]}>
          <Chart sym={s} tf={v.tfs[i] ?? 'D'} reporter={v.reporters[i]} />
        </BoardVisibilityContext.Provider>
      ) : null))}
    </>
  )
}
const Root = (p) => <Profiler id="w" onRender={() => bump('commits')}><Widget {...p} /></Profiler>

/** the list centred on `sym`, as Watchlists publishes it: two rows ahead, two behind */
const centre = (sym) => {
  const at = (k) => ROWS[(((ROWS.indexOf(sym) + k) % ROWS.length) + ROWS.length) % ROWS.length]
  nf.publishScanNeighbors(sym, [at(1), at(2)], [at(-1), at(-2)])
}
/** `ms` of a page at rest: each 16 ms a frame (afterPaint's work), then its timers */
const rest = async (ms) => {
  for (let t = 0; t < ms; t += 16) {
    await act(async () => {
      for (const f of frames.splice(0)) f()
      await vi.advanceTimersByTimeAsync(16)
    })
  }
}
const stats = () => db.doubleBufferStats()
/** one arrow press: the key's task (the press render, its commit, the effects React runs in it), then the dwell */
async function press(h, sym, layers, { rebuilt = false, dwell = 2500 } = {}) {
  const tag = `press:${sym}`
  if (rebuilt) put(keyOf(sym, 'D'), Object.freeze(rows.get(keyOf(sym, 'D')).map((b) => ({ ...b }))))   // the same bars, a new array
  M.phase = tag
  const r0 = stats().retargets
  noteBoardInput(Date.now())
  act(() => { h.rerender(<Root sym={sym} layers={layers} />); centre(sym) })
  const inPress = { ...(M.n[tag] || {}), retargets: stats().retargets - r0 }
  M.phase = `after:${sym}`
  const r1 = stats().retargets
  await rest(dwell)
  const after = { ...(M.n[M.phase] || {}), retargets: stats().retargets - r1 }
  return { inPress, after }
}
async function boot(layers) {
  centre('R1')
  M.phase = 'mount'
  const h = render(<Root sym="R1" layers={layers} />)
  await rest(4000)
  return h
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  vi.stubGlobal('requestIdleCallback', undefined)
  frames.length = 0; last = null; M.phase = 'mount'; M.n = {}; DRAWN.clear(); MUTE.clear()
  rows.clear(); subs.clear()
  ROWS.forEach((s, i) => { for (const tf of ['60', 'D', 'W']) rows.set(keyOf(s, tf), series(10 * (i + 1) + (tf === 'D' ? 0 : tf === 'W' ? 1000 : 2000))) })
  __setDoubleBufferBarsSourceForTests((k) => rows.get(k) ?? null)
  panes = [0, 1, 2, 3].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => { bump('mirrors') }; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests(); db.__resetRetargetLaneForTests()
  __resetTfHabitForTests()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null) })

// the master build's flips on W5's walk (19b83f2ffd, this harness): the fix must not flip fewer
const FAST_WALK_MASTER_FLIPS = 1
const WALK = ['R2', 'R3', 'R4', 'R5', 'R6', 'R7']
const sum = (list, k) => list.reduce((a, x) => a + (x[k] || 0), 0)

describe('useDoubleBuffer: what a flipped press costs (the arrow walk)', () => {
  for (const layers of [4, 3]) {
    it(`W1 + W3 (${layers} layers) a flipped press does only the flip; one re-target run per press after it`, async () => {
      const h = await boot(layers)
      const out = []
      for (const s of WALK) out.push(await press(h, s, layers))
      // eslint-disable-next-line no-console
      console.log(`[pressWindow ${layers}L]`, JSON.stringify(out.map((o) => ({ in: o.inPress, after: o.after }))))
      expect(stats().why).toEqual({ flip: WALK.length })
      for (const o of out) {
        expect(o.inPress.frontRenders || 0, 'no chart renders in the press task').toBe(0)
        expect(o.inPress.hiddenRenders || 0).toBe(0)
        expect((o.inPress.frontSetData || 0) + (o.inPress.hiddenSetData || 0)).toBe(0)
        expect(o.inPress.retargets).toBe(0)
        expect(o.inPress.commits).toBe(1)
      }
      const after = out.map((o) => o.after)
      // the moved layers: the row ahead, and the habitual timeframe of the new front (the row behind is the old front)
      // two layers move per press (one at a time: the row ahead, then the habitual timeframe); every plan issues one
      expect(sum(after, 'retargets')).toBe(WALK.length * 2)
      expect(sum(after, 'plans'), 'no re-plan that issues nothing').toBe(WALK.length * 2)
      expect(sum(after, 'hiddenSetData')).toBe(WALK.length * 2)
    })
  }

  it('W2 a flip by content: the shown layer\'s waiting re-render does not run in the press', async () => {
    const h = await boot(4)
    const out = []
    for (const s of WALK) out.push(await press(h, s, 4, { rebuilt: true }))
    // eslint-disable-next-line no-console
    console.log('[pressWindow rebuilt]', JSON.stringify(out.map((o) => ({ in: o.inPress, after: o.after }))))
    expect(stats().why).toEqual({ flip: WALK.length })
    expect(stats().contentFlips).toBe(WALK.length)
    for (const o of out) {
      expect(o.inPress.frontRenders || 0, 'no chart renders in the press task').toBe(0)
      expect(o.inPress.frontSetData || 0).toBe(0)
      expect(o.inPress.commits).toBe(1)
    }
    // ...and it is not lost: the front draws the store's array of now after the paint
    expect(sum(out.map((o) => o.after), 'frontSetData')).toBe(WALK.length)
  })

  it('W2b a second press BEFORE the deferred catch-up: a layer it hides keeps the re-render waiting (never run on it shown or hidden in the press); the one it shows is current', async () => {
    const h = await boot(4)
    await press(h, 'R2', 4)
    const k = keyOf('R3', 'D')
    put(k, Object.freeze(rows.get(k).map((b) => ({ ...b }))))   // R3's array made again: its layer has a re-render waiting
    M.phase = 'p1'
    noteBoardInput(Date.now())
    act(() => { h.rerender(<Root sym="R3" layers={4} />); centre('R3') })   // flips to R3 by content
    const r3 = last.front
    expect(stats().contentFlips).toBe(1)
    // the second press, in the next task, before any frame: back to R2 (the old front, the row behind: a flip)
    M.phase = 'p2'
    noteBoardInput(Date.now())
    act(() => { h.rerender(<Root sym="R2" layers={4} />); centre('R2') })
    expect(stats().why).toEqual({ flip: 3 })
    expect(last.front).not.toBe(r3)
    expect(M.n.p1?.frontRenders || 0, 'the first press ran no chart').toBe(0)
    expect((M.n.p2?.frontRenders || 0) + (M.n.p2?.hiddenRenders || 0), 'the second press ran no chart either').toBe(0)
    // the layer the second press hid still has its re-render WAITING: it is brought current hidden, as any hidden layer
    expect(hasPendingCurrent(last.handles[r3]), 'R3 layer: its re-render is pending again, not lost').toBe(true)
    await rest(2500)
    expect(DRAWN.get(last.handles[r3]).bars, 'R3 layer drew the store array of now').toBe(rows.get(k))
  })

  it('W2c a layer that STAYS shown keeps its deferred catch-up through more presses elsewhere, and draws the store array once input is quiet', async () => {
    const h = await boot(4)
    const k = keyOf('R2', 'D')
    put(k, Object.freeze(rows.get(k).map((b) => ({ ...b }))))
    M.phase = 'p1'
    noteBoardInput(Date.now())
    act(() => { h.rerender(<Root sym="R2" layers={4} />); centre('R2') })
    const f = last.front
    expect(stats().contentFlips).toBe(1)
    // what is on screen right after the flip: the same bars the full setData would draw (legend, readouts, last price)
    expect(db.barsContentEqual(DRAWN.get(last.handles[f]).bars, rows.get(k))).toBe(true)
    // keys elsewhere for 600 ms (another widget's list): input never quiet
    for (let t = 0; t < 600; t += 60) { noteBoardInput(Date.now()); await rest(60) }
    await rest(1500)
    expect(last.front).toBe(f)
    expect(DRAWN.get(last.handles[f]).bars, 'the shown layer took the store array: never dropped').toBe(rows.get(k))
    // ...and a store change AFTER the flip reaches the shown chart at once (in its own task, not after the paint)
    const next = Object.freeze(rows.get(k).map((b, i, a) => (i === a.length - 1 ? { ...b, c: b.c + 1 } : b)))
    act(() => { put(k, next) })
    expect(DRAWN.get(last.handles[f]).bars).toBe(next)
  })

  it('W5 a fast walk (10 presses, 120 ms apart): the hidden layers still get ready', async () => {
    const h = await boot(4)
    const walk = ['R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9', 'RA', 'RB']
    for (const s of walk) await press(h, s, 4, { dwell: 120 })
    // eslint-disable-next-line no-console
    console.log('[pressWindow fast]', JSON.stringify(stats().why))
    expect(stats().flips).toBeGreaterThanOrEqual(FAST_WALK_MASTER_FLIPS)
  })

  it('W6 a lost report: the next layer is still issued after RETARGET_NEXT_MS (no stuck layer)', async () => {
    const h = await boot(4)
    MUTE.add('R3')                                              // the new row ahead never reports
    await press(h, 'R2', 4, { dwell: 1500 })
    const held = last.syms.map((s, i) => (i === last.front ? null : `${s}@${last.tfs[i]}`)).filter(Boolean).sort()
    expect(held).toContain('R3@D')
    expect(held.some((x) => x.startsWith('R2@') && x !== 'R2@D'), `the habitual timeframe was issued anyway: ${held}`).toBe(true)
  })

  it('W7 a hidden layer that reports right after a key is framed (restoreView) only once input is quiet, never before the key paints', async () => {
    const h = await boot(4)
    const hid = last.syms.findIndex((x, i) => i !== last.front && x === 'R2')
    panes[hid].m = { ...meta(), frame: { fromRight: 400, toRight: -8, locked: false } }   // its view is not the front's
    M.phase = 'k'
    noteBoardInput(Date.now())
    act(() => { last.reporters[hid]({ sym: 'R2', tf: 'D', ext: false, bars: rows.get(keyOf('R2', 'D')), cutoff: null }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })     // the tasks after the key, before its frame
    expect(M.n.k?.mirrors || 0, 'nothing framed between the key and its paint').toBe(0)
    await rest(400)
    expect(M.n.k?.mirrors || 0, 'NON-VACUITY: it is framed once input is quiet').toBeGreaterThan(0)
  })
})

describe('the re-target lane: the next widget starts after the paint, once input is quiet', () => {
  it('L6 a release right after a key: the queued widget does not start in the next task, nor before input is quiet', async () => {
    const started = []
    const A = {}, B = {}
    db.requestRetarget(A, () => { started.push('A'); return true })
    db.requestRetarget(B, () => { started.push('B'); return true })
    expect(started).toEqual(['A'])
    noteBoardInput(Date.now())                                   // a key
    db.retargetSettled(A)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(started).toEqual(['A'])                               // not in the task after the key
    for (const f of frames.splice(0)) f()                         // its frame painted; input still not quiet
    expect(started).toEqual(['A'])
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(started).toEqual(['A', 'B'])
    db.retargetSettled(B)
  })

  it('L6b CONTROL: input long quiet: the next widget starts right after the frame', async () => {
    const started = []
    const A = {}, B = {}
    noteBoardInput(Date.now() - 5000)
    db.requestRetarget(A, () => { started.push('A'); return true })
    db.requestRetarget(B, () => { started.push('B'); return true })
    db.retargetSettled(A)
    for (const f of frames.splice(0)) f()
    expect(started).toEqual(['A', 'B'])
    db.retargetSettled(B)
  })
})
