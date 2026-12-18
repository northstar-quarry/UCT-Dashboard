// ⚡ (2026-12-04, production, random row clicks on warm symbols: 18 of 64 decisions refused 'shadow-unreported', the hidden
// layer SET to the pressed row 26-62 ms before the click and still drawing it) A ROW THE HIDDEN LAYER IS ALREADY DRAWING
// IS HELD FOR ITS REPORT (flipReady.js FLIP_WAIT_MS). The two hooks as ChartWidget wires them: the handoff releases the
// symbol (useSymbolHandoff), the double buffer decides on the released symbol (useDoubleBuffer `decide`).
//   L1 a press to the row the hidden layer is set to, unreported: the front does not switch; the layer's report flips
//   L2 the report arrives and the decision refuses it (its bars are not the store's): the normal switch, at the report
//   L3 no report: the normal switch at FLIP_WAIT_MS, not before
//   L4 a second press during the hold wins: the held row is never shown, its late report flips nothing
//   L5 CONTROL: a layer that reported flips in the press, no hold
//   L6 a layer set long ago and still unreported is not held for (PRESS_TARGET_MS)
//   L7 a linked group: one member ready to flip, one still drawing: nobody moves alone, both flip in ONE commit
//   L9 the held press is the page's last input: the reporting layer is framed (restoreView) in the next task, not once
//      input is quiet, so a layer whose view was not the front's still flips
//   L10 the layer set and unreported, but the decision would refuse the press for ANOTHER reason (the front has not
//       reported: 'no-front'): not held for
//   L8 the questions themselves: flipSoonFor is the decision's 'shadow-unreported', and only that
import * as flipReadyMod from './flipReady'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useLayoutEffect } from 'react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({
  ...(await orig()),
  peekDisplayable: () => true, holdsBars: () => true, heldRows: () => 0, deepPending: () => false, lakePending: () => false,
  deviceHold: () => null, historyComplete: () => false,
  prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}), prefetchBarsToIDB: () => {},
}))
vi.mock('../../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../../utils/barsMemCache', () => ({ memPeek: () => null }))
vi.mock('./engine/serverCompute', () => ({ columnsReadyFor: () => true, whenColumnsReady: () => new Promise(() => {}), warmColumnsFor: () => {} }))

const { useDoubleBuffer, PRESS_TARGET_MS, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { default: useSymbolHandoff } = await import('../../hooks/useSymbolHandoff')
const hg = await import('../../hooks/handoffGroups')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const { flipSoonFor, flipReadyFor, flipAwaited, FLIP_WAIT_MS } = await import('./flipReady')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { noteBoardInput, HIDDEN_QUIET_MS } = await import('./boardVisibility')

const TF = '30'
const SYMS = ['AAA', 'BBB', 'CCC', 'DDD']
const keyOf = (sym) => chartKeyFor({ sym, resolvedTf: TF, showExtended: false, replayCutoff: null, hasOverride: false })
const bars = {}
const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
const mkPanes = () => [0, 1].map(() => {
  const p = { m: meta(), focus: () => {}, writes: 0 }
  p.getDateMeta = () => p.m
  p.viewDo = (op, f) => { if (op === 'restoreView') { p.writes += 1; p.m = { ...p.m, frame: { fromRight: f.fromRight, toRight: f.toRight, locked: false } } } }
  return p
})

// one chart widget's two hooks, as ChartWidget wires them; `shown` logs the symbol each commit shows
function useWidget(req, w, hand = {}, tf = TF) {
  const sym = useSymbolHandoff(req, tf, { member: w.member, ...hand })
  const d = useDoubleBuffer({ eligible: true, sym, tf, settings, cutoff: null, scope: w.scope, member: w.member, parentVis: null, panes: () => w.panes, layerEls: () => [] })
  return { sym, d }
}
const mkWidget = () => ({ member: {}, scope: {}, panes: mkPanes() })
const reportOf = (d, i, sym, b = bars[sym]) => act(async () => { d().reporters[i]({ sym, tf: TF, ext: false, bars: b, cutoff: null }) })
const flushFrames = () => act(async () => { for (const f of frames.splice(0)) f() })
const tick = (ms) => act(async () => { vi.advanceTimersByTime(ms) })
const why = () => db.doubleBufferStats().why

let W
async function mount() {
  const shown = []
  W = mkWidget()
  const h = renderHook(({ req, tf }) => { const x = useWidget(req, W, {}, tf); useLayoutEffect(() => { shown.push(`${x.sym}:${x.d.syms[x.d.front]}`) }); return x }, { initialProps: { req: 'AAA' } })
  const d = () => h.result.current.d
  await reportOf(d, 0, 'AAA')
  await flushFrames()
  expect(d().syms).toEqual(['AAA', 'BBB'])
  await reportOf(d, 1, 'BBB')
  shown.length = 0
  return { h, d, shown, press: (sym) => act(async () => { h.rerender({ req: sym }) }) }
}
// the row's pointerdown: the hidden layer is set to it at once (publishTypedNext, the urgent re-target), unreported
const aim = (x, sym) => { act(() => { nf.publishTypedNext('AAA', sym) }); expect(x.d().syms[1]).toBe(sym) }

beforeEach(() => {
  try { localStorage.setItem('uct.flipWait.measure', '1') } catch { /* */ }
  flipReadyMod.__resetFlipWaitForTests()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  frames.length = 0
  noteBoardInput(0)   // (L9 notes a press: the page is input-quiet again)
  for (const s of SYMS) bars[s] = Object.freeze([s])
  const byKey = new Map(SYMS.map((s) => [keyOf(s), s]))
  __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? bars[byKey.get(k)] : null))
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__setDoubleBufferForTests(true)
  db.__resetDoubleBufferStatsForTests()
  hg.__resetHandoffGroupsForTests()
  nf.publishScanNeighbors('AAA', ['BBB'], [])
})
afterEach(() => { nf.__setNeighborFramesForTests(null); db.__setDoubleBufferForTests(null); __setDoubleBufferBarsSourceForTests(null); vi.useRealTimers() })

describe('a press to the row the hidden layer is still drawing is held for its report', () => {
  it('L1 the front does not switch at the press; the report flips, long before the bound', async () => {
    const x = await mount()
    aim(x, 'CCC')
    await x.press('CCC')
    expect(x.h.result.current.sym, 'the handoff holds the row').toBe('AAA')
    expect(x.d().front).toBe(0)
    expect(x.d().syms[0], 'the front was not switched').toBe('AAA')
    expect(why(), 'no decision was made at the press').toEqual({})
    expect(flipAwaited(W.member)).toBe(true)
    await reportOf(x.d, 1, 'CCC')
    await tick(0)
    expect(x.h.result.current.sym).toBe('CCC')
    expect(x.d().front, 'the layer that drew it is shown').toBe(1)
    expect(why()).toEqual({ flip: 1 })
    expect(x.shown.filter((s) => s !== 'AAA:AAA'), 'one step: A, then C flipped').toEqual(['CCC:CCC'])
    expect(flipAwaited(W.member)).toBe(false)
  })

  it('L2 the report arrives and the decision refuses it: the normal switch, at the report (not at the bound)', async () => {
    const x = await mount()
    aim(x, 'CCC')
    await x.press('CCC')
    expect(x.h.result.current.sym).toBe('AAA')
    await reportOf(x.d, 1, 'CCC', Object.freeze(['other bars']))   // drawn from bars that are not the store's of now
    await tick(0)
    expect(x.h.result.current.sym).toBe('CCC')
    expect(x.d().front, 'no flip').toBe(0)
    expect(x.d().syms[0], 'the front switched, as ever').toBe('CCC')
    expect(why()).toEqual({ stale: 1 })
  })

  it('L3 no report: the normal switch at FLIP_WAIT_MS, not a millisecond before', async () => {
    const x = await mount()
    aim(x, 'CCC')
    await x.press('CCC')
    await tick(FLIP_WAIT_MS - 1)
    expect(x.h.result.current.sym).toBe('AAA')
    expect(why()).toEqual({})
    await tick(1)
    expect(x.h.result.current.sym).toBe('CCC')
    expect(x.d().front).toBe(0)
    expect(x.d().syms[0]).toBe('CCC')
    expect(why(), "today's refusal, unchanged").toEqual({ 'shadow-unreported': 1 })
    expect(FLIP_WAIT_MS).toBe(40)
  })

  it('L4 a second press during the hold wins: the held row is never shown, and its late report flips nothing', async () => {
    const x = await mount()
    aim(x, 'CCC')
    await x.press('CCC')
    await tick(10)
    expect(x.h.result.current.sym).toBe('AAA')
    await x.press('DDD')
    expect(x.h.result.current.sym, 'the newer press is not held').toBe('DDD')
    expect(x.d().syms[x.d().front]).toBe('DDD')
    await reportOf(x.d, 1, 'CCC')
    await tick(200)
    expect(x.h.result.current.sym).toBe('DDD')
    expect(x.d().syms[x.d().front]).toBe('DDD')
    expect(x.shown.some((s) => s.includes('CCC')), 'C was never shown').toBe(false)
    expect(db.doubleBufferStats().flips).toBe(0)
  })

  it('L5 CONTROL: a layer that reported flips in the press itself, no hold', async () => {
    const x = await mount()
    aim(x, 'CCC')
    await reportOf(x.d, 1, 'CCC')
    await x.press('CCC')
    expect(x.h.result.current.sym).toBe('CCC')
    expect(x.d().front).toBe(1)
    expect(why()).toEqual({ flip: 1 })
    expect(flipAwaited(W.member)).toBe(false)
  })

  it('L6 a layer set longer ago than PRESS_TARGET_MS and still unreported is not held for', async () => {
    const x = await mount()
    aim(x, 'CCC')
    await tick(PRESS_TARGET_MS + 1)
    expect(flipSoonFor(W.member, 'CCC')).toBe(false)
    await x.press('CCC')
    expect(x.h.result.current.sym, 'shown at once').toBe('CCC')
    expect(why()).toEqual({ 'shadow-unreported': 1 })
  })

  it('L9 the reporting layer is framed in the next task (the held press is the last input), and then flips', async () => {
    const x = await mount()
    aim(x, 'CCC')
    W.panes[1].m = { ...meta(), frame: { fromRight: 400, toRight: -8, locked: false } }   // its view is not the front's
    W.panes[1].writes = 0
    noteBoardInput(Date.now())   // the click
    await x.press('CCC')
    expect(x.h.result.current.sym).toBe('AAA')
    await reportOf(x.d, 1, 'CCC')
    await tick(0)
    expect(W.panes[1].writes, 'framed before the handoff was told, well inside HIDDEN_QUIET_MS').toBeGreaterThan(0)
    expect(HIDDEN_QUIET_MS).toBeGreaterThan(FLIP_WAIT_MS)
    expect(why(), 'so the released press flips').toEqual({ flip: 1 })
    expect(x.d().front).toBe(1)
  })

  it("L10 set and unreported, but the front has not reported either ('no-front'): the decision's reason is asked, and it is not held for", async () => {
    const x = await mount()
    await act(async () => { x.h.rerender({ req: 'AAA', tf: '60' }) })   // a timeframe switch of the front: it has reported nothing at 60 yet
    await act(async () => { nf.publishTypedNext('AAA', 'CCC') })
    await flushFrames()
    expect([x.d().syms[1], x.d().tfs[1]], 'NON-VACUITY: the hidden layer is set to the row, at the front timeframe').toEqual(['CCC', '60'])
    expect(flipSoonFor(W.member, 'CCC')).toBe(false)
    await act(async () => { x.h.rerender({ req: 'CCC', tf: '60' }) })
    expect(x.h.result.current.sym, 'shown at once').toBe('CCC')
    expect(why()['no-front'], "the symbol press's own refusal").toBe(1)
    expect(db.doubleBufferStats().flips).toBe(0)
  })

  it('L8 flipSoonFor: only the row the hidden layer is set to and has not reported; never a row it can flip to now', async () => {
    const x = await mount()
    expect(flipSoonFor(W.member, 'BBB'), 'reported: ready, not soon').toBe(false)
    expect(flipReadyFor(W.member, 'BBB')).toBe(true)
    aim(x, 'CCC')
    expect(flipSoonFor(W.member, 'CCC')).toBe(true)
    expect(flipReadyFor(W.member, 'CCC')).toBe(false)
    expect(flipSoonFor(W.member, 'DDD'), 'another row').toBe(false)
    expect(flipSoonFor(W.member, 'AAA'), 'the front').toBe(false)
    expect(flipSoonFor({}, 'CCC'), 'a member with no double buffer').toBe(false)
    await reportOf(x.d, 1, 'CCC')
    expect(flipSoonFor(W.member, 'CCC')).toBe(false)
    expect(flipReadyFor(W.member, 'CCC')).toBe(true)
  })
})

describe('a linked group', () => {
  const G = 'charts:A'
  it('L7 one member ready to flip, one still drawing: the key handler decides nothing, nobody moves alone, both flip in ONE commit', async () => {
    const board = { board: 1 }
    const A = mkWidget(); const B = mkWidget()
    const shown = []
    const h = renderHook(({ req }) => {
      const a = useWidget(req, A, { group: G, scope: board })
      const b = useWidget(req, B, { group: G, scope: board })
      useLayoutEffect(() => { shown.push(`${a.sym}/${b.sym}`) })
      return { a, b }
    }, { initialProps: { req: 'AAA' } })
    const da = () => h.result.current.a.d; const dbb = () => h.result.current.b.d
    await reportOf(da, 0, 'AAA'); await reportOf(dbb, 0, 'AAA')
    // (the page's re-target lane: one widget at a time, the next after the first one's layer reported)
    await flushFrames(); await reportOf(da, 1, 'BBB'); await tick(0); await flushFrames(); await tick(0); await reportOf(dbb, 1, 'BBB')
    expect([da().syms, dbb().syms]).toEqual([['AAA', 'BBB'], ['AAA', 'BBB']])
    await act(async () => { nf.publishTypedNext('AAA', 'CCC') })
    expect([da().syms[1], dbb().syms[1]]).toEqual(['CCC', 'CCC'])
    await reportOf(da, 1, 'CCC')   // A's layer is drawn; B's is still drawing
    shown.length = 0
    let decided
    await act(async () => { decided = hg.decideGroupShow(board, G, 'CCC'); h.rerender({ req: 'CCC' }) })
    expect(decided, 'a member holds for its layer: no same-task decision').toBe(false)
    expect([h.result.current.a.sym, h.result.current.b.sym], 'A does not flip alone').toEqual(['AAA', 'AAA'])
    await reportOf(dbb, 1, 'CCC')
    await tick(0)
    expect([h.result.current.a.sym, h.result.current.b.sym]).toEqual(['CCC', 'CCC'])
    expect([da().front, dbb().front], 'both flipped').toEqual([1, 1])
    expect(shown.filter((p) => { const [a, b] = p.split('/'); return a !== b }), 'never a mixed frame').toEqual([])
    expect(why()).toEqual({ flip: 2 })
    hg.__resetScopeForTests(board)
  })
})

describe('the hold is off unless this browser asks for it (uct.flipWait.measure)', () => {
  it('G1 key absent or not "1": flipSoonFor answers false whatever the probe says; "1": the probe answers', () => {
    const m = {}
    flipReadyMod.setFlipProbe(m, () => false, () => true)
    for (const v of [null, '0', 'true', '']) {
      if (v == null) localStorage.removeItem('uct.flipWait.measure'); else localStorage.setItem('uct.flipWait.measure', v)
      flipReadyMod.__resetFlipWaitForTests()
      expect(flipReadyMod.flipSoonFor(m, 'AAA'), String(v)).toBe(false)
    }
    localStorage.setItem('uct.flipWait.measure', '1')
    flipReadyMod.__resetFlipWaitForTests()
    expect(flipReadyMod.flipSoonFor(m, 'AAA')).toBe(true)
    flipReadyMod.setFlipProbe(m, null)
  })
})
