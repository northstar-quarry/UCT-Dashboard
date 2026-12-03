// ⛔ (review of #3702, F1) THE PINS OF A SESSION FLIP ARE RELEASED EVEN WHEN A PRESS LANDS FIRST.
// A session flip pins the hidden layers on the settings they drew with (the press renders no chart) and releases them
// after its paint, as a transition. With the widget's layers in two states (the press, and what the hidden layers were set
// to since: useDoubleBuffer `withOverlay`), that release is planned under the session flip; a symbol press before it
// commits takes the pins into its own state, and the release (the press before's) is ignored. Nothing asked again: the
// hidden layers kept the pre-toggle settings, and every later press was refused 'session' / 'settings'.
//   R1 a session flip, a symbol press BEFORE the frame after the paint, then the frame: no layer is pinned
//   R2 ...and the next press flips (never refused 'session' or 'settings')
//   R3 CONTROL: the session flip alone releases its pins after the paint (as before)
//   R4 a decision asked by a probe (the handoff's question) computes no refusal detail; the press's own does
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true, historyComplete: () => false }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { __resetTfHabitForTests } = await import('./tfHabit')
const { sessionToggleWrite } = await import('../../utils/viewSession')
const { flipReadyFor } = await import('./flipReady')

const keyOf = (sym, tf, ext) => chartKeyFor({ sym, resolvedTf: tf, showExtended: !!ext, replayCutoff: null, hasOverride: false })
const bars = new Map()
const S0 = Object.freeze({ look: 1, overlays: [{ type: 'EMA', period: 9 }], extendedHoursShading: false, preset: 'custom' })
const S1 = sessionToggleWrite(S0, true)
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000, rows: 5000 })
let panes
let props
const MEMBER = {}
const base = () => ({ eligible: true, sym: 'AAA', tf: '5', tfBar: ['1', '5', '15'], layers: 3, settings: S0, ext: false, canvas: S0, cutoff: null, anchor: null, scope: {}, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => [] })
const rerender = (h, over) => { props = { ...props, ...over }; h.rerender(props) }
const reportAll = (h) => act(() => {
  const r = h.result.current
  r.syms.forEach((sym, i) => {
    if (!sym) return
    const ext = r.exts?.[i] ?? props.ext
    r.reporters[i]({ sym, tf: r.tfs[i], ext: !!ext, bars: bars.get(keyOf(sym, r.tfs[i], ext)), cutoff: null })
  })
})
const flush = () => act(() => { for (const f of frames.splice(0)) f() })
const settle = (h) => { for (let k = 0; k < 4; k++) { reportAll(h); flush() } }

beforeEach(() => {
  frames.length = 0
  bars.clear()
  for (const s of ['AAA', 'BBB', 'CCC']) for (const tf of ['1', '5', '15']) for (const e of [false, true]) bars.set(keyOf(s, tf, e), Object.freeze([s, tf, e]))
  __setDoubleBufferBarsSourceForTests((k) => bars.get(k) ?? null)
  panes = [0, 1, 2].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests(); db.__resetRetargetLaneForTests()
  db.__setExtFlipForTests(true)
  db.__resetSessionUseForTests(true)
  __resetTfHabitForTests()
})
afterEach(() => { nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null); db.__setExtFlipForTests(null); db.__resetSessionUseForTests(false) })

/** AAA @ 5 RTH in front, BBB (the row ahead) and AAA in the other session hidden, all drawn; then the session flip. */
function flipped() {
  nf.publishScanNeighbors('AAA', ['BBB'], [])
  nf.publishScanNeighbors('BBB', ['CCC'], ['AAA'])
  props = base()
  const h = renderHook((p) => useDoubleBuffer(p), { initialProps: props })
  settle(h)
  expect(h.result.current.syms).toEqual(['AAA', 'BBB', 'AAA'])
  expect(h.result.current.exts).toEqual([null, null, true])
  rerender(h, { ext: true, settings: S1, canvas: S1 })      // the session toggle
  expect(db.doubleBufferStats().log.at(-1)).toMatchObject({ why: 'flip', press: 'ext' })
  expect(h.result.current.pins.some(Boolean)).toBe(true)    // the hidden layers keep what they drew with
  return h
}

describe('useDoubleBuffer: the pins of a session flip', () => {
  it('R3 CONTROL: the session flip alone releases its pins after the paint', () => {
    const h = flipped()
    flush()
    expect(h.result.current.pins).toEqual([false, false, false])
  })

  it('R1 a symbol press before the release commits: the pins are still released', () => {
    const h = flipped()
    rerender(h, { sym: 'BBB' })                              // the arrow, before the frame after the session flip's paint
    expect(h.result.current.syms[h.result.current.front]).toBe('BBB')
    flush(); flush()
    expect(h.result.current.pins).toEqual([false, false, false])
  })

  it('R2 ...and the next press flips: never refused for the session or the settings', () => {
    const h = flipped()
    rerender(h, { sym: 'BBB' })
    settle(h)
    expect(h.result.current.pins).toEqual([false, false, false])
    const n = db.doubleBufferStats().log.length
    rerender(h, { sym: 'CCC' })                              // the row ahead of BBB, drawn in the session the widget shows now
    const e = db.doubleBufferStats().log.slice(n)
    expect(e.map((x) => x.why)).toEqual(['flip'])
  })

  it('R4 a probe pays for no refusal detail; the press logs it', () => {
    nf.publishScanNeighbors('AAA', ['BBB'], [])
    props = base()
    const h = renderHook((p) => useDoubleBuffer(p), { initialProps: props })
    settle(h)
    const spy = vi.spyOn(Array.prototype, 'map')
    const before = spy.mock.calls.length
    expect(flipReadyFor(MEMBER, 'CCC')).toBe(false)          // the handoff's question: nothing holds CCC
    const probeCost = spy.mock.calls.length - before
    spy.mockRestore()
    expect(db.doubleBufferStats().log).toHaveLength(0)
    rerender(h, { sym: 'CCC' })
    expect(db.doubleBufferStats().log.at(-1).view.rows.want).toBe('CCC')
    expect(probeCost).toBe(0)                                // (the detail's `held` / `reported` are the only maps a refusal runs)
  })
})
