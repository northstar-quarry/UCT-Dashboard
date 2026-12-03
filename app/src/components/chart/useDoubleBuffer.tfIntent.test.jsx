// ⚡ (2026-12-03, the owner's board: a list-linked chart's timeframe press was a full redraw, 45-60 ms) A MOUSE PRESS ON A
// TIMEFRAME BUTTON PREPARES THAT TIMEFRAME (useDoubleBuffer `prepareTf`, ChartTfBar `onTfIntent`):
//   I1 with a list (hidden layer on the row ahead): the press moves the hidden layer to the front's own symbol at the
//      pressed timeframe AT ONCE (no idle wait), and the click that follows FLIPS
//   I2 a press with no click: once TF_INTENT_MS has passed the hidden layer goes back to the row ahead
//   I3 a press of the front's own timeframe names nothing
// Mutation proof: the named timeframe ignored in the retarget -> I1 red; the expiry re-plan removed -> I2 red.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { fn(); return () => false } }))
const painted = vi.hoisted(() => [])
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: (...a) => { painted.push(a) } }))
const HC = vi.hoisted(() => ({ whole: false }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true, historyComplete: () => HC.whole }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests, TF_INTENT_MS, TYPED_EXPIRY_PAD_MS } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { __resetTfHabitForTests, noteTfPress } = await import('./tfHabit')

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
const report = (h, i, sym, tf, cutoff = null) => act(() => { h.result.current.reporters[i]({ sym, tf, ext: false, bars: bars.get(keyOf(sym, tf)), cutoff }) })
const press = (h, over) => h.rerender({ ...base(), ...over })

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', undefined)
  painted.length = 0
  scope = {}
  bars.clear()
  for (const s of ['AAA', 'BBB']) for (const tf of ['5', '15', '60', 'D', 'W']) fresh(s, tf)
  __setDoubleBufferBarsSourceForTests((k) => bars.get(k) ?? null)
  panes = [0, 1].map(() => { const p = { m: meta(), focus: vi.fn() }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests()
  __resetTfHabitForTests()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null) })


describe('useDoubleBuffer: a pressed timeframe button prepares its timeframe', () => {
  async function listed() {
    nf.publishScanNeighbors('AAA', ['BBB'], [])
    const h = mount()
    report(h, 0, 'AAA', 'D')
    await idle()
    report(h, 1, 'BBB', 'D')
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
    expect(h.result.current.tfs).toEqual(['D', 'D'])
    return h
  }

  it('I1 with a list: the press moves the hidden layer to the front symbol at that timeframe at once, and the click flips', async () => {
    const h = await listed()
    act(() => { h.result.current.prepareTf('60') })
    expect(h.result.current.syms).toEqual(['AAA', 'AAA'])
    expect(h.result.current.tfs).toEqual(['D', '60'])
    report(h, 1, 'AAA', '60')
    press(h, { tf: '60' })
    expect(h.result.current.front).toBe(1)
    expect(h.result.current.tfs[1]).toBe('60')
    expect(db.doubleBufferStats().log.at(-1)).toMatchObject({ sym: 'AAA@60', why: 'flip', press: 'tf' })
  })

  it('I2 a press with no click: after TF_INTENT_MS the hidden layer goes back to the row ahead', async () => {
    const h = await listed()
    act(() => { h.result.current.prepareTf('60') })
    expect(h.result.current.tfs).toEqual(['D', '60'])
    await act(async () => { await vi.advanceTimersByTimeAsync(TF_INTENT_MS + TYPED_EXPIRY_PAD_MS + 50) })
    await idle()
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
    expect(h.result.current.tfs).toEqual(['D', 'D'])
  })

  it('I3 a press of the front own timeframe names nothing', async () => {
    const h = await listed()
    act(() => { h.result.current.prepareTf('D') })
    await idle()
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
    expect(h.result.current.tfs).toEqual(['D', 'D'])
  })
})
