// ⭐⭐ (2026-12-29, `uct.press.ownDraw`: pressBoard) THE HOOK'S HALF: it says when a hidden chart drew the row a list aimed it at,
// and it counts a press that found the server's answer drawn. A real useDoubleBuffer chart, a row named as a resting mouse names
// it, and the hidden layer's own feed (boardVisibility forwardWhileCurrent) with the page's long-frame clock.
//   HD1 the long frame the hidden chart drew in is known as the row's own; the answer landing next is drawn at once, before the
//       click, and the click flips to it: counted `ready`, once
//   HD2 CONTROL the switch off: the same frame holds the answer, and the click finds the chart behind the store: 'stale'
//   HD3 the SHOWN chart's drawing is not the row's own, however lately its layer was aimed
//   HD4 a layer aimed at another row counts nothing of the last one's
//   HD5 the group's swap (no React render) counts the same way
import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, historyComplete: () => false, deepPending: () => true, lakePending: () => true }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests, __setDoubleBufferRevForTests, __endProofTaskForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const { forwardWhileCurrent, noteBoardInput, __resetHiddenFeedForTests, __resetPressRenderForTests } = await import('./boardVisibility')
const { flipSwapCan, flipSwapApply } = await import('./flipReady')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const pb = await import('./pressBoard')
const { __setPressOwnDrawForTests, __setPressSamePictureForTests } = await import('./pressSwitch')

const SYMS = ['AAA', 'BBB', 'CCC']
const bar = (k, c = 11) => Object.freeze({ t: 1.79e9 + k * 86400, o: 10, h: 12, l: 9, c, v: 100 + k })
const rows = (c) => Object.freeze(Array.from({ length: 900 }, (_, k) => bar(k, k === 880 ? c : 11)))
const store = {}
let rev, panes, els, last
const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000, rows: 900 })
const SCOPE = {}, MEMBER = {}
const Layer = React.memo(function Layer() { return null })
function Widget(props) {
  const v = useDoubleBuffer({ eligible: true, tf: 'D', settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => els, ...props })
  React.useLayoutEffect(() => { last = v })
  return <>{v.syms.map((s, i) => <Layer key={i} i={i} sym={s} />)}</>
}
const reportNow = (i, sym) => last.reporters[i]({ sym, tf: 'D', ext: false, bars: store[sym], cutoff: null })
const report = (i, sym) => act(() => { reportNow(i, sym) })
const flushFrames = () => act(() => { for (const f of frames.splice(0)) f() })
/** `draw` in a 30 ms task of a 60 ms frame that just ended, as the browser reports it. */
function inLongFrame(draw) {
  draw()
  const end = performance.now() + 1
  pb.__takeLongFramesForTests([{ startTime: end - 60, duration: 60, scripts: [{ startTime: end - 30, duration: 30 }] }])
}

beforeEach(() => {
  frames.length = 0; last = null; rev = 1
  for (const s of SYMS) store[s] = rows(11)
  const byKey = new Map(SYMS.map((s) => [chartKeyFor({ sym: s, resolvedTf: 'D', showExtended: false, replayCutoff: null, hasOverride: false }), s]))
  __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? store[byKey.get(k)] : null))
  __setDoubleBufferRevForTests(() => rev)
  panes = [0, 1, 2].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  els = [0, 1, 2].map(() => document.body.appendChild(document.createElement('div')))
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests(); pb.__resetPressBoardForTests(); __resetHiddenFeedForTests(); __resetPressRenderForTests(); __endProofTaskForTests()
  __setPressOwnDrawForTests(true); __setPressSamePictureForTests(false)
})
afterEach(() => {
  for (const el of els) el.remove()
  nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null); __setDoubleBufferRevForTests(null)
  __setPressOwnDrawForTests(null); __setPressSamePictureForTests(null); pb.__resetPressBoardForTests(); __endProofTaskForTests()
})
const own = () => ({ ...db.doubleBufferStats().ownDraw })
const holding = (sym) => [0, 1, 2].find((i) => i !== last.front && last.syms[i] === sym)
const hover = (sym) => act(() => { nf.publishTypedNext('AAA', sym, { row: true }) })

/** The front on AAA; a resting mouse named BBB, whose hidden chart drew it in a long frame. Returns its layer. */
function start() {
  nf.publishScanNeighbors('AAA', ['CCC'], [])
  const h = render(<Widget sym="AAA" />)
  report(0, 'AAA')
  flushFrames()
  hover('BBB')
  const s = holding('BBB')
  expect(s, 'NON-VACUITY: a hidden layer holds BBB').not.toBeUndefined()
  expect(last.handles[s].rowAimUntil, 'NON-VACUITY: aimed by a list row').toBeGreaterThan(performance.now())
  inLongFrame(() => report(s, 'BBB'))
  expect(pb.pageBusyNow(), 'NON-VACUITY: a long frame just ended').toBe(true)
  return { h, s }
}
/** The server's answer for BBB (an older bar re-stated: no tail flip) reaches the hidden layer's feed right after an input;
 *  the frame passes. Returns whether the layer drew it. */
function answer(s) {
  store.BBB = rows(11.5); rev += 1
  let drew = 0
  const f = forwardWhileCurrent(last.handles[s], () => { drew += 1; reportNow(s, 'BBB') }, undefined, { smallFromShown: () => false })
  noteBoardInput()
  act(() => { f.cb() })
  flushFrames()
  f.stop()
  return drew === 1
}
const press = (h, sym = 'BBB') => act(() => { __endProofTaskForTests(); h.rerender(<Widget sym={sym} />) })

describe('useDoubleBuffer: a small board drawing its row is not a busy page', () => {
  it('HD1 the answer is drawn before the click, and the click flips to it', () => {
    const { h, s } = start()
    expect(own()).toEqual({ frames: 1, mixed: 0, let: 0, ready: 0 })
    expect(answer(s), 'the answer was held').toBe(true)
    expect(own()).toEqual({ frames: 1, mixed: 0, let: 1, ready: 0 })
    press(h)
    expect(db.doubleBufferStats().why).toEqual({ flip: 1 })
    expect(last.front).toBe(s)
    expect(own()).toEqual({ frames: 1, mixed: 0, let: 1, ready: 1 })
    expect(last.handles[s].ownDrawn, 'counted once').toBe(false)
  })
  it('HD2 CONTROL the switch off: held, and the click is stale', () => {
    __setPressOwnDrawForTests(false)
    const { h, s } = start()
    expect(answer(s)).toBe(false)
    press(h)
    expect(db.doubleBufferStats().why).toEqual({ stale: 1 })
    expect(own()).toEqual({ frames: 0, mixed: 0, let: 0, ready: 0 })
  })
  it('HD3 what the SHOWN chart draws is not a hidden drawing', () => {
    const { h, s } = start()
    press(h)
    expect(last.front, 'NON-VACUITY: the aimed layer is shown now').toBe(s)
    expect(last.handles[s].rowAimUntil, 'NON-VACUITY: its aim still stands').toBeGreaterThan(performance.now())
    pb.__resetPressBoardForTests()
    inLongFrame(() => report(s, 'BBB'))
    expect(own().frames).toBe(0)
  })
  it('HD4 a layer aimed at another row counts nothing of the last', () => {
    const { s } = start()
    expect(answer(s)).toBe(true)
    expect(last.handles[s].ownDrawn, 'NON-VACUITY').toBe(true)
    hover('CCC')
    expect(holding('CCC'), 'NON-VACUITY: a layer moved').not.toBeUndefined()
    for (const i of [0, 1, 2]) if (last.syms[i] === 'CCC') expect(last.handles[i].ownDrawn).not.toBe(true)
  })
  it('HD5 a group swap counts the same way', () => {
    const { s } = start()
    expect(answer(s)).toBe(true)
    act(() => {
      __endProofTaskForTests()
      expect(flipSwapCan(MEMBER, 'BBB'), 'NON-VACUITY: the chart swaps').toBe(true)
      expect(flipSwapApply(MEMBER, 'BBB')).toBe(true)
    })
    expect(own()).toMatchObject({ let: 1, ready: 1 })
  })
})
