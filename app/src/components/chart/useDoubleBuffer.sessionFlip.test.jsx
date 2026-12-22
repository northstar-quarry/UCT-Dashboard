// ⭐ (2026-12-21, the slow-PC rig on production: 43 of 43 arrow presses refused 'stale' found the row ahead's layer drawn from
// the device's regular-session copy and the store holding the server's answer of both sessions) THE ROW AHEAD FLIPS WHEN THE
// ROWS IT DREW ARE THE ROWS THE CHART DRAWS NOW (doubleBuffer drawnRowsProof `session`), and such a flip never defers the
// shown layer's catch-up: the store holds rows the layer's snapshot does not, so it takes the store's snapshot in the press.
//   F1 (red first) pre-market and after-hours rows joined the store after the hidden 5m chart reported: the press flips,
//      counted (sessionFlips), and the shown layer is NOT marked current (its catch-up runs in this commit)
//   F2 CONTROL a drawn bar's volume differs by one share: refused 'stale', the normal switch
//   F3 CONTROL the same bars in another array (nothing hidden joined): the flip, the shown layer proved current as before
//   F4 (red first) the rows joined between the press's render and its commit: the commit's own proof is a session one,
//      and the shown layer is not marked current
//   F5 (red first) the imperative swap (flipReady flipSwapApply, the key handler's own flip): the same rule
//   F5b CONTROL the swap of a layer proved on the whole array marks it current as before
//   F6 (2026-12-22, red first) PREPARED AT t0, THE STORE'S TAIL UPDATED AT t1, THE PRESS AT t2: the bar forming when the
//      layer drew has closed at other values and a new one forms, both sessions joined: refused 'stale', the normal switch
//      (the front draws the store's rows of t1); CONTROL F6b the same bucket still forming, its prices moved: the flip
import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => false, lakePending: () => false, deviceHold: () => null, savedHold: () => null, historyComplete: () => false }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests, __setDoubleBufferRevForTests, __endProofTaskForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const { flipSwapCan, flipSwapApply } = await import('./flipReady')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')

const SYMS = ['AAA', 'BBB', 'CCC']
const TF = '5'
const keyOf = (sym) => chartKeyFor({ sym, resolvedTf: TF, showExtended: false, replayCutoff: null, hasOverride: false })
// 2026-12-15 (Tue): the regular session 09:30-16:00 ET = 14:30-21:00 UTC
const OPEN = Date.UTC(2026, 11, 15, 14, 30) / 1000
const bar = (t, c) => Object.freeze({ t, o: c, h: c + 1, l: c - 1, c, v: 100 })
const copy = (b) => Object.freeze({ ...b })
const rth = (c) => Array.from({ length: 78 }, (_, i) => bar(OPEN + i * 300, c))
const pre = () => Array.from({ length: 6 }, (_, i) => bar(OPEN - (6 - i) * 300, 3))
const post = () => Array.from({ length: 4 }, (_, i) => bar(OPEN + (78 + i) * 300, 4))
/** The store's array once both sessions are held: the regular rows as `rows` (equal bars in new objects by default). */
const bothSessions = (rows) => Object.freeze([...pre(), ...rows, ...post()])
const bars = {}
const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
let panes, last, rev, els
const bump = { on: false, fn: null }
function Bumper() {
  React.useLayoutEffect(() => { if (bump.on) { bump.on = false; bump.fn() } })
  return null
}
const SCOPE = {}, MEMBER = {}
function Widget(props) {
  const v = useDoubleBuffer({ eligible: true, tf: TF, settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => els, ...props })
  React.useLayoutEffect(() => { last = v })
  return <Bumper />
}
const report = (i, sym) => act(() => { last.reporters[i]({ sym, tf: TF, ext: false, bars: bars[sym], cutoff: null }) })
const flushFrames = () => act(() => { for (const f of frames.splice(0)) f() })

beforeEach(() => {
  frames.length = 0; last = null; rev = 0; bump.on = false; bump.fn = null; els = []
  for (const [i, s] of SYMS.entries()) bars[s] = Object.freeze(rth(10 + i))
  const byKey = new Map(SYMS.map((s) => [keyOf(s), s]))
  __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? bars[byKey.get(k)] : null))
  __setDoubleBufferRevForTests(() => rev)
  panes = [0, 1].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests()
  __endProofTaskForTests()
})
afterEach(() => { nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null); __setDoubleBufferRevForTests(null); __endProofTaskForTests(); document.body.innerHTML = '' })

/** Front AAA drawn and reported, the hidden layer on BBB, drawn from its regular-session rows and reported. */
function start() {
  nf.publishScanNeighbors('AAA', ['BBB'], [])
  const h = render(<Widget sym="AAA" />)
  report(0, 'AAA')
  flushFrames()
  expect(last.syms).toEqual(['AAA', 'BBB'])
  report(1, 'BBB')
  __endProofTaskForTests()
  return h
}
/** The shown layer's `showsCurrent` as it was set when that layer was shown (false: not marked current). */
function watchShow(i) {
  const seen = []
  const h = last.handles[i]
  const orig = h.flip.bind(h)
  h.flip = (to) => { if (to === 'visible') seen.push(h.showsCurrent || false); return orig(to) }
  return seen
}
/** The server's answer of both sessions lands on BBB's key: its regular rows the same bars. */
const joinSessions = (rows = bars.BBB.map(copy)) => { bars.BBB = bothSessions(rows); rev += 1 }

describe('useDoubleBuffer: the row ahead flips on the rows its chart draws', () => {
  it('F1 (red first) both sessions joined after the hidden chart reported: the press flips, never marked current', () => {
    const h = start()
    const seen = watchShow(1)
    joinSessions()
    act(() => { h.rerender(<Widget sym="BBB" />) })
    expect(db.doubleBufferStats().why).toEqual({ flip: 1 })
    expect(last.front, 'the press flipped').toBe(1)
    expect(db.doubleBufferStats().sessionFlips).toBe(1)
    expect(db.doubleBufferStats().contentFlips).toBe(1)
    expect(seen, 'the shown layer catches up in this commit').toEqual([false])
  })

  it('F2 CONTROL: a drawn bar differs by one share: refused stale, the normal switch', () => {
    const h = start()
    const rows = bars.BBB.map(copy)
    rows[40] = Object.freeze({ ...rows[40], v: rows[40].v + 1 })
    joinSessions(rows)
    act(() => { h.rerender(<Widget sym="BBB" />) })
    expect(db.doubleBufferStats().why).toEqual({ stale: 1 })
    expect(db.doubleBufferStats().sessionFlips).toBe(0)
    expect(last.front, 'the normal switch of the front').toBe(0)
    expect(last.syms[0]).toBe('BBB')
  })

  it('F3 CONTROL: the same bars in another array: the flip, the shown layer proved current', () => {
    const h = start()
    const seen = watchShow(1)
    bars.BBB = Object.freeze(bars.BBB.map(copy)); rev += 1
    act(() => { h.rerender(<Widget sym="BBB" />) })
    expect(last.front).toBe(1)
    expect(db.doubleBufferStats().sessionFlips).toBe(0)
    expect(db.doubleBufferStats().contentFlips).toBe(1)
    expect(seen).toEqual([true])
  })

  it('F4 (red first) the sessions joined between the render and the commit: the commit proves it by session, not current', () => {
    const h = start()
    const seen = watchShow(1)
    bump.fn = () => joinSessions()
    bump.on = true
    act(() => { h.rerender(<Widget sym="BBB" />) })
    expect(last.front, 'the flip the render decided stands').toBe(1)
    expect(db.doubleBufferStats().flips).toBe(1)
    expect(seen, 'rows the layer does not hold joined: its catch-up runs').toEqual([false])
  })
})

describe('useDoubleBuffer: a session flip and the tail the layer drew', () => {
  // t0: BBB drawn to its 60th regular-session bar, the 60th forming
  const drawnAt0 = () => Object.freeze(rth(11).slice(0, 60))
  it('F6 (red first) the drawn forming bar closed since at other values, a new one forms: refused, the normal switch', () => {
    bars.BBB = drawnAt0()
    const h = start()
    const t1 = rth(11).slice(0, 61).map(copy)
    t1[59] = Object.freeze({ ...t1[59], c: 11.4, h: 12.4, v: 260 })
    joinSessions(t1)
    act(() => { h.rerender(<Widget sym="BBB" />) })
    expect(db.doubleBufferStats().why).toEqual({ stale: 1 })
    expect(db.doubleBufferStats().sessionFlips).toBe(0)
    expect(last.front, 'the normal switch of the front').toBe(0)
    expect(last.syms[0]).toBe('BBB')
  })

  it('F6b CONTROL: the same bucket still forming, its prices moved: the session flip', () => {
    bars.BBB = drawnAt0()
    const h = start()
    const t1 = rth(11).slice(0, 60).map(copy)
    t1[59] = Object.freeze({ ...t1[59], c: 11.4, h: 12.4, v: 260 })
    joinSessions(t1)
    act(() => { h.rerender(<Widget sym="BBB" />) })
    expect(db.doubleBufferStats().why).toEqual({ flip: 1 })
    expect(last.front).toBe(1)
    expect(db.doubleBufferStats().sessionFlips).toBe(1)
  })
})

describe('useDoubleBuffer: the imperative swap of a session flip', () => {
  const mountLayers = () => {
    const host = document.createElement('div')
    els = [document.createElement('div'), document.createElement('div')]
    host.append(els[0], els[1])
    document.body.append(host)
  }

  it('F5 (red first) the swap shows a layer proved on its drawn rows without marking it current', () => {
    mountLayers()
    start()
    const seen = watchShow(1)
    joinSessions()
    let did = false
    act(() => {
      expect(flipSwapCan(MEMBER, 'BBB'), 'the swap is offered').toBe(true)
      did = flipSwapApply(MEMBER, 'BBB')
    })
    expect(did).toBe(true)
    expect(seen).toEqual([false])
  })

  it('F5b CONTROL: the swap of a layer proved on the whole array marks it current', () => {
    mountLayers()
    start()
    const seen = watchShow(1)
    let did = false
    act(() => {
      expect(flipSwapCan(MEMBER, 'BBB')).toBe(true)
      did = flipSwapApply(MEMBER, 'BBB')
    })
    expect(did).toBe(true)
    expect(seen).toEqual([true])
  })
})
