// ⚡⚡ (2026-12-18, the slow-PC rig's production flips: the flip's proof asked THREE times in one press's task, ~11 ms of a
// 62 ms flip) ONE PROOF A PRESS. The key handler's probe (flipReady.js flipReadyFor -> useDoubleBuffer's setFlipProbe) proves
// the flip; the press's render takes that proof, and the commit takes the render's, when nothing they read can have moved:
// the same task, the same layers object, the same reports, settings, cutoff and anchor, and the bar store's registry at the
// same revision. Anything else is decided again exactly as before.
//   P1 (red first) probe, then the press in the same task: the render decides nothing (no view read), the commit walks no
//      bars, and the press flips with the shown layer proved current
//   P2 CONTROL no probe: the render decides (one view read per layer), and the commit takes the render's proof
//   P3 the task ended between the probe and the press: decided again
//   P4 (red first) the store moved between the probe and the press (another revision, other bars): decided again, and the
//      decision of NOW stands (refused 'stale', the normal switch), never the probe's flip
//   P5 the hidden layer reported again between the probe and the press: decided again
//   P6 (red first) the store moved between the render and the commit: the commit walks the bars again, and a layer whose
//      bars are no longer the store's is shown with its catch-up run (not proved current)
//   P7 a probe that refused carries nothing (a refusal is decided again, with its diagnostics)
//   P8 the registry's revision moves on a set, an entry made and an eviction, never on a no-op
// ⚡ (2026-12-23, R2b) A REFUSAL IS DECIDED ONCE A TASK BY THE PROBE (the key handler's question, then the handoff's own route
// in its effect asked it again: the slow device's click profiles). The press's render still decides it, with its diagnostics.
//   P9 (red first) the probe asked twice in one task decides once (no second view read); the press still logs the refusal
//   P10 (red first) the store moved between the two questions: decided again, and the answer of NOW stands
//   P11 (red first) the task ended between them: decided again
//   P12 (red first) the hidden layer reported again between them: decided again
import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => false, lakePending: () => false, deviceHold: () => null, savedHold: () => null, historyComplete: () => false }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests, __setDoubleBufferRevForTests, __endProofTaskForTests, flipProofStats, __resetFlipProofStatsForTests, flipRefusalStats, __resetFlipRefusalStatsForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const { flipReadyFor } = await import('./flipReady')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { createRegistry } = await import('../../data/barStore/registry')

const SYMS = ['AAA', 'BBB', 'CCC']
const keyOf = (sym) => chartKeyFor({ sym, resolvedTf: 'D', showExtended: false, replayCutoff: null, hasOverride: false })
const bars = {}
const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
let panes, last, rev, reads
const bump = { on: false, fn: null }
// a child laid out before the widget's own commit effects (children's layout effects run first): the store moving there is
// the store moving between the press's render and its commit
function Bumper() {
  React.useLayoutEffect(() => { if (bump.on) { bump.on = false; bump.fn() } })
  return null
}
function Widget(props) {
  const v = useDoubleBuffer({ eligible: true, tf: 'D', settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => [], ...props })
  React.useLayoutEffect(() => { last = v })
  return <Bumper />
}
const SCOPE = {}, MEMBER = {}
const report = (i, sym) => act(() => { last.reporters[i]({ sym, tf: 'D', ext: false, bars: bars[sym], cutoff: null }) })
const flushFrames = () => act(() => { for (const f of frames.splice(0)) f() })
const bar = (t, c) => Object.freeze({ t, o: c, h: c, l: c, c, v: 1 })

beforeEach(() => {
  frames.length = 0; last = null; rev = 0; reads = 0; bump.on = false; bump.fn = null
  for (const [i, s] of SYMS.entries()) bars[s] = Object.freeze([bar(1, i + 1), bar(2, i + 2)])
  const byKey = new Map(SYMS.map((s) => [keyOf(s), s]))
  __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? bars[byKey.get(k)] : null))
  __setDoubleBufferRevForTests(() => rev)
  panes = [0, 1].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => { reads += 1; return p.m }; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests()
  __resetFlipProofStatsForTests()
  __resetFlipRefusalStatsForTests()
  __endProofTaskForTests()
})
afterEach(() => { nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null); __setDoubleBufferRevForTests(null); __endProofTaskForTests() })

/** Front AAA drawn and reported, the hidden layer on BBB and reported. */
function start() {
  nf.publishScanNeighbors('AAA', ['BBB'], [])
  const h = render(<Widget sym="AAA" />)
  report(0, 'AAA')
  flushFrames()
  expect(last.syms).toEqual(['AAA', 'BBB'])
  report(1, 'BBB')
  __endProofTaskForTests()
  reads = 0
  return h
}
/** The shown layer's `showsCurrent` as the commit set it when it showed that layer. */
function watchShow(i) {
  const seen = []
  const h = last.handles[i]
  const orig = h.flip.bind(h)
  h.flip = (to) => { if (to === 'visible') seen.push(h.showsCurrent); return orig(to) }
  return seen
}

describe('useDoubleBuffer: one proof a press', () => {
  it('P1 (red first) the probe proved it in this task: the press render decides nothing, the commit walks nothing', () => {
    const h = start()
    const seen = watchShow(1)
    act(() => {
      expect(flipReadyFor(MEMBER, 'BBB')).toBe(true)
      expect(reads, 'the probe read both views').toBe(2)
      h.rerender(<Widget sym="BBB" />)
    })
    expect(last.front, 'the press flipped').toBe(1)
    expect(db.doubleBufferStats().flips).toBe(1)
    expect(reads, 'the press render decided again').toBe(2)
    expect(flipProofStats()).toEqual({ probed: 1, carried: 1, commitCarried: 1 })
    expect(seen, 'the shown layer proved current').toEqual([true])
  })

  it('P2 CONTROL no probe: the render decides, and the commit takes the render\'s proof', () => {
    const h = start()
    const seen = watchShow(1)
    act(() => { h.rerender(<Widget sym="BBB" />) })
    expect(last.front).toBe(1)
    expect(reads).toBe(2)
    expect(flipProofStats()).toEqual({ probed: 0, carried: 0, commitCarried: 1 })
    expect(seen).toEqual([true])
  })

  it('P3 the task ended between the probe and the press: decided again', () => {
    const h = start()
    act(() => { expect(flipReadyFor(MEMBER, 'BBB')).toBe(true) })
    __endProofTaskForTests()
    act(() => { h.rerender(<Widget sym="BBB" />) })
    expect(last.front).toBe(1)
    expect(reads).toBe(4)
    expect(flipProofStats().carried).toBe(0)
  })

  it('P4 (red first) the store moved between the probe and the press: the decision of NOW stands', () => {
    const h = start()
    act(() => {
      expect(flipReadyFor(MEMBER, 'BBB')).toBe(true)
      bars.BBB = Object.freeze([bar(1, 7), bar(2, 3)])   // an older bar is another now (not a developing-bar tail)
      rev += 1
      h.rerender(<Widget sym="BBB" />)
    })
    expect(flipProofStats().carried).toBe(0)
    expect(db.doubleBufferStats().flips).toBe(0)
    expect(db.doubleBufferStats().why).toEqual({ stale: 1 })
    expect(last.front, 'the normal switch of the front').toBe(0)
    expect(last.syms[0]).toBe('BBB')
  })

  it('P5 the hidden layer reported again between the probe and the press: decided again', () => {
    const h = start()
    act(() => { expect(flipReadyFor(MEMBER, 'BBB')).toBe(true) })
    act(() => { last.reporters[1]({ sym: 'BBB', tf: 'D', ext: false, bars: bars.BBB, cutoff: null }) })
    act(() => { h.rerender(<Widget sym="BBB" />) })
    expect(flipProofStats().carried).toBe(0)
    expect(last.front).toBe(1)
  })

  it('P6 (red first) the store moved between the render and the commit: the commit walks the bars again', () => {
    const h = start()
    const seen = watchShow(1)
    bump.on = true
    bump.fn = () => { bars.BBB = Object.freeze([bar(1, 7), bar(2, 3)]); rev += 1 }
    act(() => {
      expect(flipReadyFor(MEMBER, 'BBB')).toBe(true)
      h.rerender(<Widget sym="BBB" />)
    })
    expect(flipProofStats().carried, 'NON-VACUITY: the render took the probe\'s proof').toBe(1)
    expect(flipProofStats().commitCarried).toBe(0)
    expect(last.front).toBe(1)
    expect(seen.length).toBe(1)
    expect(seen[0], 'shown as proved current over bars that are no longer the store\'s').toBeFalsy()
  })

  it('P7 a probe that refused carries nothing: the press decides it again, with its diagnostics', () => {
    const h = start()
    panes[1].m = { ...meta(), frame: { fromRight: 300, toRight: -8, locked: false } }   // another zoom: 'view-zoom'
    act(() => {
      expect(flipReadyFor(MEMBER, 'BBB')).toBe(false)
      h.rerender(<Widget sym="BBB" />)
    })
    expect(flipProofStats()).toEqual({ probed: 0, carried: 0, commitCarried: 0 })
    expect(db.doubleBufferStats().why).toEqual({ 'view-zoom': 1 })
    expect(db.doubleBufferStats().log.at(-1)?.view, 'the refusal logs what it compared').toBeTruthy()
  })

  const zoomed = () => { panes[1].m = { ...meta(), frame: { fromRight: 300, toRight: -8, locked: false } } }   // 'view-zoom'
  const unzoomed = () => { panes[1].m = meta() }

  it('P9 (red first) the probe asked twice in one task decides once; the press still logs the refusal', () => {
    const h = start()
    zoomed()
    act(() => {
      expect(flipReadyFor(MEMBER, 'BBB')).toBe(false)
      const r1 = reads
      expect(r1, 'NON-VACUITY: the first question read the views').toBeGreaterThan(0)
      expect(flipReadyFor(MEMBER, 'BBB')).toBe(false)
      expect(reads, 'the second question decided again').toBe(r1)
      h.rerender(<Widget sym="BBB" />)
    })
    expect(flipRefusalStats()).toEqual({ decided: 1, carried: 1 })
    expect(db.doubleBufferStats().why).toEqual({ 'view-zoom': 1 })
    expect(db.doubleBufferStats().log.at(-1)?.view, 'the press\'s refusal logs what it compared').toBeTruthy()
  })

  it('P10 (red first) the store moved between the two questions: decided again, the answer of NOW', () => {
    start()
    zoomed()
    act(() => {
      expect(flipReadyFor(MEMBER, 'BBB')).toBe(false)
      unzoomed()
      rev += 1
      expect(flipReadyFor(MEMBER, 'BBB'), 'a refusal carried over a moved store').toBe(true)
    })
    expect(flipRefusalStats()).toEqual({ decided: 1, carried: 0 })
  })

  it('P11 (red first) the task ended between the two questions: decided again', () => {
    start()
    zoomed()
    act(() => { expect(flipReadyFor(MEMBER, 'BBB')).toBe(false) })
    __endProofTaskForTests()
    unzoomed()
    act(() => { expect(flipReadyFor(MEMBER, 'BBB'), 'a refusal carried into another task').toBe(true) })
    expect(flipRefusalStats().carried).toBe(0)
  })

  it('P12 (red first) the hidden layer reported again between the two questions: decided again', () => {
    start()
    zoomed()
    act(() => { expect(flipReadyFor(MEMBER, 'BBB')).toBe(false) })
    unzoomed()
    act(() => { last.reporters[1]({ sym: 'BBB', tf: 'D', ext: false, bars: bars.BBB, cutoff: null }) })
    act(() => { expect(flipReadyFor(MEMBER, 'BBB'), 'a refusal carried over a new report').toBe(true) })
    expect(flipRefusalStats().carried).toBe(0)
  })

  it('P8 the registry\'s revision moves on a set, an entry made and an eviction, never on a no-op', () => {
    const reg = createRegistry({ maxKeys: 1, frame: (fn) => fn(), idle: (fn) => fn() })
    const r0 = reg.rev()
    const A = keyOf('AAA'), B = keyOf('BBB')
    reg.getSnapshot(A)
    const r1 = reg.rev()
    expect(r1).toBeGreaterThan(r0)
    reg.getSnapshot(A)
    expect(reg.peek(A)).toBeTruthy()
    expect(reg.rev(), 'reading an entry it holds').toBe(r1)
    reg.invalidate(keyOf('CCC'))
    expect(reg.rev(), 'a change of nothing').toBe(r1)
    reg.dispatch(A, { type: 'NOPE' })
    expect(reg.rev(), 'an action that changes nothing').toBe(r1)
    reg.invalidate(A)
    const r2 = reg.rev()
    expect(r2, 'a snapshot set').toBeGreaterThan(r1)
    reg.getSnapshot(B)
    expect(reg.rev(), 'an entry made').toBe(r2 + 1)
    reg.dispatch(B, { type: 'NOPE' })   // over maxKeys: AAA (idle) is evicted
    expect(reg.has(A)).toBe(false)
    expect(reg.rev(), 'an entry made and one evicted').toBe(r2 + 2)
  })
})
