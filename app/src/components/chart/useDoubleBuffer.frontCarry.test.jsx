// ⭐ (2026-12-03, the owner's D chart on production, build e8a8635cd5: 5 of 10 arrows refused 'no-front' and 3
// 'shadow-unreported', each a full redraw of 150-500 ms) THE FRONT'S TIMEFRAME AND SESSION OUTLIVE ITS SYMBOL.
// One refused arrow sends the front to a normal switch, which clears its report until it draws the new row. The next
// arrow found the hidden layer ON the pressed row, reported, and was still refused 'no-front': a symbol press asked the
// shadow at the front's resolved timeframe and session, and read both only from a report the front no longer had. On a
// daily chart (12k bars, a split pass) the front is still drawing a second later, so one miss became a chain.
//   F1 a symbol press while the front still draws its own switch flips to the shadow that holds the row
//   F2 CONTROL (the harness can fail): the same press with the carry off (no prior front report) stays 'no-front'
//   F3 the carried session is COMPARED: a shadow drawn under another session is refused 'session', never flipped
//   F4 a TIMEFRAME press never takes the carry (its timeframe moves): 'no-front' while the front draws
//   F5 a flip drops the carry; the front's own report replaces it
import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')

const SYMS = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE']
const settings = { look: 1 }
const bars = {}
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
let panes
let last = null
const Layer = React.memo(function Layer() { return null })
function Widget(props) {
  const v = useDoubleBuffer({ eligible: true, tf: 'D', settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => [], ...props })
  React.useLayoutEffect(() => { last = v })
  return <>{v.syms.map((s, i) => <Layer key={i} i={i} sym={s} />)}</>
}
const SCOPE = {}, MEMBER = {}
const report = (i, sym, { tf = 'D', ext = false } = {}) => act(() => { last.reporters[i]({ sym, tf, ext, bars: bars[sym], cutoff: null }) })
const flushFrames = () => act(() => { for (const f of frames.splice(0)) f() })
const why = () => db.doubleBufferStats().why
const hidden = () => [0, 1, 2].filter((i) => i !== last.front && last.syms[i] != null)

beforeEach(() => {
  frames.length = 0; last = null
  for (const s of SYMS) bars[s] = Object.freeze([s])
  const byKey = new Map()
  for (const s of SYMS) for (const ext of [false, true]) byKey.set(chartKeyFor({ sym: s, resolvedTf: 'D', showExtended: ext, replayCutoff: null, hasOverride: false }), s)
  __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? bars[byKey.get(k)] : null))
  panes = [0, 1, 2].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests()
})
afterEach(() => { nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null) })

/** Front AAA drawn and reported (unless `frontReports` is false); the hidden layer on BBB, reported. Then a press to CCC,
 *  which nothing holds: the normal switch, whose front has NOT reported CCC yet. Then the list names DDD as the row
 *  ahead of CCC and the hidden layer is set to DDD and reports it (`shadow`: the session it drew under). */
function walk({ frontReports = true, shadow = {} } = {}) {
  nf.publishScanNeighbors('AAA', ['BBB'], [])
  const h = render(<Widget sym="AAA" />)
  if (frontReports) report(0, 'AAA')
  flushFrames()
  const s0 = hidden().find((i) => last.syms[i] === 'BBB')
  if (s0 != null) report(s0, 'BBB')
  h.rerender(<Widget sym="CCC" />)                // nothing holds CCC: the front switches, the normal way
  expect(why()['shadow-other-row'] || why()['no-front'] || why()['no-shadow'] || 0, 'the first press was refused').toBe(1)
  expect(last.syms[last.front]).toBe('CCC')
  act(() => { nf.publishScanNeighbors('CCC', ['DDD'], []) })
  flushFrames()
  const s = hidden().find((i) => last.syms[i] === 'DDD')
  expect(s, 'NON-VACUITY: the hidden layer was set to the row ahead while the front still draws CCC').not.toBeUndefined()
  report(s, 'DDD', shadow)
  return { h, s }
}

describe('useDoubleBuffer: the front\'s timeframe and session outlive its symbol', () => {
  it('F1 a symbol press while the front still draws its own switch flips to the shadow on the row', () => {
    const { h, s } = walk()
    h.rerender(<Widget sym="DDD" />)
    expect(why()['no-front'] || 0).toBe(0)
    expect(db.doubleBufferStats().flips).toBe(1)
    expect(last.front).toBe(s)
    expect(last.syms[last.front]).toBe('DDD')
  })

  it('F2 CONTROL: no front report ever (nothing to carry): the same press stays no-front', () => {
    const { h } = walk({ frontReports: false })
    h.rerender(<Widget sym="DDD" />)
    expect(db.doubleBufferStats().flips).toBe(0)
    expect(why()['no-front']).toBeGreaterThanOrEqual(1)
  })

  it('F3 the carried session is compared: a shadow drawn under another session is refused, never flipped', () => {
    const { h } = walk({ shadow: { ext: true } })
    h.rerender(<Widget sym="DDD" />)
    expect(db.doubleBufferStats().flips).toBe(0)
    expect(why().session).toBe(1)
  })

  it('F4 a timeframe press never takes the carry: no-front while the front draws', () => {
    const { h } = walk()
    h.rerender(<Widget sym="CCC" tf="W" />)
    expect(db.doubleBufferStats().flips).toBe(0)
    expect(why()['no-front']).toBe(1)
  })

  it('F5 the front\'s own report replaces the carry; a flip drops it', () => {
    const { h, s } = walk()
    const f = last.front
    report(f, 'CCC')                                // the front drew its row
    h.rerender(<Widget sym="DDD" />)
    expect(db.doubleBufferStats().flips).toBe(1)
    expect(last.front).toBe(s)
    // the layer that just flipped in has reported; the old front holds CCC. A press to a row nothing holds: the normal
    // switch, at the new front's own report
    h.rerender(<Widget sym="EEE" />)
    expect(last.syms[last.front]).toBe('EEE')
    expect(db.doubleBufferStats().flips).toBe(1)
  })
})
