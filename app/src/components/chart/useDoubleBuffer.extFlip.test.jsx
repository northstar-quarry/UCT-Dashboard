// ⭐ (E1, 2026-11-29) THE SESSION FLIP (chart/useDoubleBuffer.js, doubleBuffer.js): the intraday EXT toggle took 48-62 ms
// warm (run 46296465677), all of it React's sync click render rebuilding every series from the other session's rows.
//   X1 three layers, an intraday front, the switch on: the spare holds the FRONT's symbol and timeframe in the OTHER
//      session, drawn with exactly what the toggle would write (sessionToggleWrite); the row ahead keeps its layer
//   X2 a session press, the spare reported with the store's bars NOW: the FLIP. The spare is the widget's layer now, the
//      old front is forced to the session it showed, every hidden layer keeps the settings it drew with (pinned), and NO
//      layer's settings change in the press (no chart renders); the decision logged `press: 'ext'`, counted in extFlips
//   X3 after the paint the pins go: the row ahead takes the new session; the old front keeps the very object it drew
//      (equal settings), so it renders nothing either
//   X4 the press back flips to the old front
//   X5 ⛔ A TICK AFTER THE SPARE WAS PREPARED: refused 'stale', today's path (the front takes the session), counted as a
//      fallback, nothing pinned
//   X6 ...unless the layer's waiting re-render can run in the click first (beforeSession): it runs inside a synchronous
//      pass, the layer reports the fresh bars, and the press flips onto the frame WITH the tick
//   X7 the switch off: no session layer, a session press is today's path and is not a session press at all (stores null)
//   X8 two layers: no session layer; X9 a D front: none; X10 change-date mode: none
//   X11 the front panned into history: the spare is mirrored to the front's own frame (extMirrorFrameFor); a spare off
//      that frame is refused 'view-frame'
//   X12 the write changed more than the session: refused 'settings'
//   X13 the pure half: settingsEqual, sameTarget / planRetarget with forced sessions, extViewParity, flipDecision's
//      'ext-dated', the counters
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { fn(); return () => false } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true, historyComplete: () => false }))
// the spare's waiting hidden re-render (forwardWhileCurrent), driven per test: `pending` says one waits; the flush runs it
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

const { useDoubleBuffer, planRetarget, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { __resetTfHabitForTests } = await import('./tfHabit')
const { sessionToggleWrite } = await import('../../utils/viewSession')
const bv = await import('./boardVisibility')

const keyOf = (sym, tf, ext) => chartKeyFor({ sym, resolvedTf: tf, showExtended: !!ext, replayCutoff: null, hasOverride: false })
const bars = new Map()
const fresh = (sym, tf, ext) => { const b = Object.freeze([sym, tf, !!ext, Math.random()]); bars.set(keyOf(sym, tf, ext), b); return b }
// a FULL blob (what a toggle writes over the canvas): RTH now
const S0 = Object.freeze({ look: 1, overlays: [{ type: 'EMA', period: 9 }], extendedHoursShading: false, preset: 'custom' })
const S1 = sessionToggleWrite(S0, true)
const meta = (fromRight = 152, toRight = -8) => ({ frame: { fromRight, toRight, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000, rows: 5000 })
let panes
let restored
const base = (over = {}) => ({ eligible: true, sym: 'AAA', tf: '5', tfBar: ['1', '5', '15'], layers: 3, settings: S0, ext: false, canvas: S0, cutoff: null, anchor: null, scope: {}, member: {}, parentVis: null, panes: () => panes, layerEls: () => [], ...over })
let props
let hist = []   // every render's result: the press's own render is the first with the new front
const mount = (over = {}) => { props = base(over); hist = []; return renderHook((p) => { const r = useDoubleBuffer(p); hist.push(r); return r }, { initialProps: props }) }
const rerender = (h, over) => { props = { ...props, ...over }; h.rerender(props) }
/** each layer's chart reports a pass of what it holds, in the session it draws (forced, else the widget's) */
const reportLayer = (h, i) => act(() => {
  const r = h.result.current
  const sym = r.syms[i]
  if (!sym) return
  const ext = r.exts?.[i] ?? props.ext
  r.reporters[i]({ sym, tf: r.tfs[i], ext: !!ext, bars: bars.get(keyOf(sym, r.tfs[i], ext)), cutoff: null })
})
const reportAll = (h) => { for (let i = 0; i < 3; i++) reportLayer(h, i) }
const idle = async (ms = 2500) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const press = (h, on = true) => rerender(h, { ext: on, settings: on ? S1 : S0, canvas: on ? S1 : S0 })

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', undefined)
  bars.clear()
  for (const s of ['AAA', 'BBB', 'ZZZ']) for (const tf of ['1', '5', '15', 'D']) { fresh(s, tf, false); fresh(s, tf, true) }
  __setDoubleBufferBarsSourceForTests((k) => bars.get(k) ?? null)
  restored = []
  panes = [0, 1, 2].map((i) => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = (op, f) => { if (op === 'restoreView') { restored.push([i, f]); p.m = { ...p.m, frame: { ...p.m.frame, fromRight: f.fromRight, toRight: f.toRight } } } }; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests()
  db.__setExtFlipForTests(true)
  db.__resetSessionUseForTests(true)   // a member who uses the toggle (X16: one who does not)
  __resetTfHabitForTests()
  FR.pending = false; FR.onFlush = null; FR.inSync.length = 0
  bv.__resetKeptCatchUpForTests()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null); db.__setExtFlipForTests(null); db.__resetSessionUseForTests(false) })

/** Mounted on AAA @ 5 RTH, a list with BBB ahead; every layer set and reported. */
async function ready(over = {}) {
  nf.publishScanNeighbors('AAA', ['BBB'], ['ZZZ'])
  const h = mount(over)
  reportAll(h)
  await idle()
  reportAll(h)
  return h
}

describe('useDoubleBuffer: the session flip', () => {
  it('X1 the spare holds the front in the OTHER session, with the settings the toggle would write; the row ahead keeps its layer', async () => {
    const h = await ready()
    const r = h.result.current
    expect(r.syms).toEqual(['AAA', 'BBB', 'AAA'])
    expect(r.tfs).toEqual(['5', '5', '5'])
    expect(r.exts).toEqual([null, null, true])
    expect(r.stores[0]).toBe(S0)
    expect(r.stores[1]).toBe(S0)
    expect(db.settingsEqual(r.stores[2], S1), 'the session layer draws exactly what the toggle writes').toBe(true)
    expect(r.stores[2].extendedHoursShading).toBe(true)
  })

  it('X2 a session press FLIPS: no layer changes symbol, timeframe or the settings it draws; hidden layers pinned; counted', async () => {
    const h = await ready()
    const before = h.result.current.stores.slice()
    const handles = h.result.current.handles
    const n0 = hist.length
    press(h, true)
    const r = h.result.current
    const atPress = hist.slice(n0).find((x) => x.front === 2)
    expect(r.front).toBe(2)
    expect(r.syms).toEqual(['AAA', 'BBB', 'AAA'])
    expect(atPress.exts, 'in the press: the shown layer follows the widget; the old front keeps the session it showed').toEqual([false, null, null])
    expect(r.exts).toEqual([false, null, null])
    for (let i = 0; i < 3; i++) expect(atPress.stores[i], `layer ${i} drew the very settings it drew before the press`).toBe(before[i])
    expect(handles[2].state).toBe('visible')
    expect(handles[0].state).toBe('hidden')
    expect(db.extFlipStats()).toEqual({ flips: 1, fallbacks: 0 })
    expect(db.doubleBufferStats().log.at(-1)).toMatchObject({ sym: 'AAA@5+ext', why: 'flip', press: 'ext' })
  })

  it('X3 after the paint the pins go: the row ahead takes the new session; the old front keeps the object it drew', async () => {
    const h = await ready()
    press(h, true)
    await idle()
    const r = h.result.current
    expect(r.stores[1], 'the row ahead now draws the widget settings').toBe(S1)
    expect(r.stores[0], 'the old front, forced to RTH: equal settings, the same object (no render)').toBe(S0)
    expect(r.stores[2]).not.toBe(S1)   // the shown layer keeps the object it was prepared with (equal to S1)
    expect(db.settingsEqual(r.stores[2], S1)).toBe(true)
  })

  it('X4 the press back flips to the old front', async () => {
    const h = await ready()
    press(h, true)
    await idle()
    reportAll(h)
    press(h, false)
    const r = h.result.current
    expect(r.front).toBe(0)
    expect(r.exts).toEqual([null, null, true])
    expect(db.extFlipStats()).toEqual({ flips: 2, fallbacks: 0 })
  })

  it('X5 a tick after the spare was prepared: refused (stale), today\'s path, a fallback, nothing pinned', async () => {
    const h = await ready()
    fresh('AAA', '5', true)   // the tick: the store's bars for the spare's key moved on
    press(h, true)
    const r = h.result.current
    expect(r.front).toBe(0)
    expect(db.doubleBufferStats().why.stale).toBe(1)
    expect(db.extFlipStats()).toEqual({ flips: 0, fallbacks: 1 })
    expect(r.stores[0], 'today: the front draws the new settings in the press').toBe(S1)
    expect(r.stores[1], 'today: every layer following the settings takes them in the press').toBe(S1)
  })

  it('X6 ...the waiting re-render runs in the click first (a synchronous pass) and the press flips onto the frame WITH the tick', async () => {
    const h = await ready()
    const tick = fresh('AAA', '5', true)
    FR.pending = true
    FR.onFlush = () => { h.result.current.reporters[2]({ sym: 'AAA', tf: '5', ext: true, bars: tick, cutoff: null }) }
    let ran = false
    act(() => { ran = h.result.current.beforeSession(true) })
    expect(ran).toBe(true)
    expect(FR.inSync, 'the flush ran inside a synchronous pass').toEqual([true])
    press(h, true)
    expect(h.result.current.front).toBe(2)
    expect(db.extFlipStats()).toEqual({ flips: 1, fallbacks: 0 })
    expect(db.doubleBufferStats().freshened).toBe(1)
  })

  it('X6b CONTROL: with nothing waiting, beforeSession runs nothing and the stale press falls back', async () => {
    const h = await ready()
    fresh('AAA', '5', true)
    let ran = true
    act(() => { ran = h.result.current.beforeSession(true) })
    expect(ran).toBe(false)
    press(h, true)
    expect(h.result.current.front).toBe(0)
    expect(db.extFlipStats().fallbacks).toBe(1)
  })

  it('X7 the switch off: no session layer; a session press is today\'s path, not counted as one', async () => {
    db.__setExtFlipForTests(false)
    const h = await ready()
    const r = h.result.current
    expect(r.exts).toEqual([null, null, null])
    expect(r.stores).toBe(null)
    expect(r.syms[2] === 'AAA' && r.tfs[2] !== '5', 'the third pane holds a habitual timeframe, as before').toBe(true)
    press(h, true)
    expect(h.result.current.front).toBe(0)
    expect(db.extFlipStats()).toEqual({ flips: 0, fallbacks: 0 })
  })

  it('X8 two layers: no session layer', async () => {
    const h = await ready({ layers: 2 })
    expect(h.result.current.exts).toEqual([null, null])
    expect(h.result.current.stores).toBe(null)
  })

  it('X9 a D front: no session layer', async () => {
    const h = await ready({ tf: 'D', tfBar: ['D', 'W'] })
    expect(h.result.current.exts.includes(true)).toBe(false)
  })

  it('X10 change-date mode: no session layer', async () => {
    await ready({ cutoff: '2024-01-05' })
    expect(hist.some((r) => r.exts.includes(true)), 'no render ever held a session layer (not set then dropped)').toBe(false)
  })

  it('X11 the front panned into history: the spare is mirrored to its own frame; off it, refused (view-frame)', async () => {
    const h = await ready()
    panes[0].m = meta(400, 120)
    act(() => { h.result.current.viewChanged(0) })
    await idle()
    expect(restored.some(([i, f]) => i === 2 && f.fromRight === 400 && f.toRight === 120), 'the session layer took the front frame').toBe(true)
    reportAll(h)
    panes[2].m = meta(152, -8)   // knocked off it (a resize the mirror has not caught up with)
    press(h, true)
    expect(h.result.current.front).toBe(0)
    expect(db.doubleBufferStats().why['view-frame']).toBe(1)
  })

  it('X14 a session press is held only by a layer FORCED to that session: refused (shadow-other-session), not (session)', async () => {
    const h = await ready()
    fresh('AAA', '5', true)          // a tick: the first press falls back, the spare stays forced to EXTENDED, its pass old
    bv.noteBoardInput()              // ...and the input clock holds its retarget back (input not quiet)
    press(h, true)
    expect(h.result.current.front).toBe(0)
    expect(h.result.current.exts[2], 'the spare is still forced to the session the widget is now in').toBe(true)
    press(h, false)                  // the press back to RTH: no layer is forced to RTH
    expect(h.result.current.front).toBe(0)
    expect(db.doubleBufferStats().why['shadow-other-session']).toBe(1)
    expect(db.extFlipStats()).toEqual({ flips: 0, fallbacks: 2 })
  })

  it('X16 (review F2) no toggle this visit: the targets are exactly the order of today (the habitual timeframe keeps its pane); the first toggle, or the pointer over the control, prepares the session layer', async () => {
    db.__resetSessionUseForTests(false)
    const h = await ready()
    expect(h.result.current.exts).toEqual([null, null, null])
    expect(h.result.current.syms).toEqual(['AAA', 'BBB', 'AAA'])
    expect(h.result.current.tfs[2], 'the habitual timeframe, as today').not.toBe('5')
    db.__setExtFlipForTests(false)
    const today = await ready()
    expect(today.result.current.tfs, 'the same order as with the switch off').toEqual(h.result.current.tfs)
    db.__setExtFlipForTests(true)
    act(() => { db.noteSessionHover(true) })
    await idle()
    expect(h.result.current.exts[2], 'the pointer over the control prepares it').toBe(true)
    act(() => { db.noteSessionHover(false) })
    db.__resetSessionUseForTests(false)
    const h2 = await ready()
    expect(h2.result.current.exts).toEqual([null, null, null])
    act(() => { db.noteSessionUse() })
    await idle()
    expect(h2.result.current.exts[2], 'the first toggle of the visit prepares it').toBe(true)
  })

  it('X12 the write changed more than the session: refused (settings)', async () => {
    const h = await ready()
    const other = { ...S1, look: 2 }
    rerender(h, { ext: true, settings: other, canvas: other })
    expect(h.result.current.front).toBe(0)
    expect(db.doubleBufferStats().why.settings).toBe(1)
  })
})

describe('the session flip: the pure half', () => {
  it('X15 the switch: ON by default with the double buffer, off with uct.extFlip = 0, never without the double buffer', () => {
    try {
      db.__setDoubleBufferForTests(true)
      db.__setExtFlipForTests(null); localStorage.removeItem(db.EXT_FLIP_KEY)
      expect(db.extFlipOn()).toBe(true)
      db.__setExtFlipForTests(null); localStorage.setItem(db.EXT_FLIP_KEY, '0')
      expect(db.extFlipOn()).toBe(false)
      db.__setDoubleBufferForTests(false); db.__setExtFlipForTests(null); localStorage.removeItem(db.EXT_FLIP_KEY)
      expect(db.extFlipOn()).toBe(false)
    } finally { localStorage.removeItem(db.EXT_FLIP_KEY); db.__setDoubleBufferForTests(null) }
  })

  it('X13 settingsEqual, sameTarget, planRetarget, extViewParity, ext-dated', () => {
    expect(db.settingsEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true)
    expect(db.settingsEqual({ a: 1 }, { a: 1, b: undefined })).toBe(true)
    expect(db.settingsEqual({ a: 1 }, { a: 2 })).toBe(false)
    expect(db.settingsEqual([1], { 0: 1 })).toBe(false)
    expect(db.settingsEqual(null, {})).toBe(false)
    expect(db.sameTarget({ sym: 'A', tf: '5' }, { sym: 'A', tf: '5', ext: true })).toBe(false)
    expect(db.sameTarget({ sym: 'A', tf: '5', ext: false }, { sym: 'A', tf: 5, ext: false })).toBe(true)
    // a layer forced to a session holds only that session's target
    const b = { syms: ['A', 'A', 'B'], tfs: ['5', '5', '5'], exts: [null, true, null], front: 0 }
    expect(planRetarget(b, [{ sym: 'B', tf: '5' }, { sym: 'A', tf: '5', ext: true }])).toEqual([])
    expect(planRetarget(b, [{ sym: 'B', tf: '5' }, { sym: 'A', tf: '5', ext: false }])).toEqual([[1, { sym: 'A', tf: '5', ext: false }]])
    expect(db.shadowTargetsFor('A', '5', ['15'], 2, true)).toEqual([{ sym: 'A', tf: '5', ext: true }, { sym: 'A', tf: '15' }])
    expect(db.shadowTargetsFor('A', '5', ['15'], 2, null)).toEqual([{ sym: 'A', tf: '15' }])
    const m = (fr, tr, extra = {}) => ({ frame: { fromRight: fr, toRight: tr, locked: false }, priceAuto: true, replay: { on: false }, rows: 1000, ...extra })
    expect(db.extViewParity(m(100, -4), m(100, -4))).toBe('ok')
    expect(db.extViewParity(m(100, -4), m(100, 6))).toBe('view-frame')
    expect(db.extViewParity(m(100, -4), m(1200, 1100))).toBe('view-frame')
    expect(db.extViewParity(m(100, -4), m(100, -4, { rows: 50 }))).toBe('view-short')
    expect(db.extViewParity(m(100, -4, { priceAuto: false }), m(100, -4))).toBe('view-price')
    const locked = { frame: { fromRight: 100, toRight: -4, locked: true, lock: { anchorFrac: 0.96, width: 104, tf: '5' } }, priceAuto: true, replay: { on: false }, rows: 1000 }
    expect(db.extViewParity(locked, m(100, -4))).toBe('view-lock')
    expect(db.extViewParity(locked, locked)).toBe('ok')
    expect(db.extMirrorFrameFor(locked, m(10, 0))).toMatchObject({ fromRight: 100, toRight: -4, locked: true, lock: { anchorFrac: 0.96, width: 104, tf: '5' } })
    expect(db.extMirrorFrameFor(locked, locked)).toBe(null)
    const want = { press: 'ext', sym: 'A', tf: '5', ext: true, settings: S1, cutoff: '2024-01-05', anchor: null }
    expect(db.flipDecision(want, { sym: 'A', tf: '5', ext: true, bars: [], settings: S1, cutoff: '2024-01-05' }, () => [], () => 'ok').why).toBe('ext-dated')
    expect(db.flipDecision({ ...want, cutoff: null, anchor: '2024-01-05|120' }, { sym: 'A', tf: '5', ext: true, bars: [], settings: S1, anchor: '2024-01-05|120' }, () => [], () => 'ok').why).toBe('ext-dated')
  })
})
