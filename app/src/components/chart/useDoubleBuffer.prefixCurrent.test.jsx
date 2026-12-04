// ⭐ (2026-12-03) THE HOOK ASKS THE FLIP RULE WITH THE VIEW'S NEED (doubleBuffer barsCurrentFor): a hidden chart that drew
// the store's newest rows, covering the view (paintLog viewNeed: COVER_ROWS with no member span), flips after the deep
// history joined behind it; short of the view it stays 'stale'.
//   H1 the hidden chart drew 700 newest rows; the store then holds 2,000 (older rows joined): the press flips
//   H2 CONTROL: it drew 300 (short of the 600-row view): 'stale', the normal switch
//   H3 (2026-12-04) the newest bar ticked after it drew: a TAIL flip; H3b CONTROL an older bar moved: 'stale'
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

const bar = (t, c = 10) => Object.freeze({ t, o: c, h: c + 1, l: c - 1, c, v: 100 })
const rows = (from, to) => Object.freeze(Array.from({ length: to - from }, (_, i) => bar(from + i)))
const settings = { look: 1 }
const store = {}
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000, rows: 5000 })
let panes
let last = null
const Layer = React.memo(function Layer() { return null })
function Widget(props) {
  const v = useDoubleBuffer({ eligible: true, tf: 'D', settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => [], ...props })
  React.useLayoutEffect(() => { last = v })
  return <>{v.syms.map((s, i) => <Layer key={i} i={i} sym={s} />)}</>
}
const SCOPE = {}, MEMBER = {}
const report = (i, sym, bars) => act(() => { last.reporters[i]({ sym, tf: 'D', ext: false, bars, cutoff: null }) })
const flushFrames = () => act(() => { for (const f of frames.splice(0)) f() })
const hidden = () => [0, 1, 2].filter((i) => i !== last.front && last.syms[i] != null)

beforeEach(() => {
  frames.length = 0; last = null
  store.AAA = rows(0, 2000); store.BBB = rows(0, 700)
  const byKey = new Map(['AAA', 'BBB'].map((s) => [chartKeyFor({ sym: s, resolvedTf: 'D', showExtended: false, replayCutoff: null, hasOverride: false }), s]))
  __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? store[byKey.get(k)] : null))
  panes = [0, 1, 2].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests()
})
afterEach(() => { nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null) })

/** Front AAA reported; the hidden layer on BBB draws `drawnN` newest rows; the store's BBB then becomes `later`. */
function setup(drawnN, later) {
  nf.publishScanNeighbors('AAA', ['BBB'], [])
  const h = render(<Widget sym="AAA" />)
  report(0, 'AAA', store.AAA)
  flushFrames()
  const s = hidden().find((i) => last.syms[i] === 'BBB')
  expect(s, 'NON-VACUITY: the hidden layer holds BBB').not.toBeUndefined()
  const drawn = Object.freeze(rows(2000 - drawnN, 2000))
  store.BBB = drawn
  report(s, 'BBB', drawn)
  store.BBB = later(drawn)
  return { h, s }
}

describe('useDoubleBuffer: the view\'s need reaches the flip rule', () => {
  it('H1 newest 700 drawn, 2,000 held now (older joined): the press flips', () => {
    const { h, s } = setup(700, (d) => Object.freeze([...rows(0, 1300), ...d.map((b) => ({ ...b }))]))
    h.rerender(<Widget sym="BBB" />)
    expect(db.doubleBufferStats().why.stale || 0).toBe(0)
    expect(db.doubleBufferStats().flips).toBe(1)
    expect(last.front).toBe(s)
  })
  it('H2 CONTROL: 300 drawn, short of the view: stale', () => {
    const { h } = setup(300, (d) => Object.freeze([...rows(0, 1700), ...d]))
    h.rerender(<Widget sym="BBB" />)
    expect(db.doubleBufferStats().flips).toBe(0)
    expect(db.doubleBufferStats().why.stale).toBe(1)
  })
  it('H3 the newest bar ticked: a tail flip', () => {
    const { h } = setup(700, (d) => Object.freeze([...rows(0, 1300), ...d.slice(0, -1), bar(1999, 12)]))
    h.rerender(<Widget sym="BBB" />)
    expect(db.doubleBufferStats().flips).toBe(1)
  })
  it('H3b CONTROL: an older bar moved: stale', () => {
    const { h } = setup(700, (d) => { const x = [...rows(0, 1300), ...d]; x[x.length - 10] = bar(x[x.length - 10].t, 99); return Object.freeze(x) })
    h.rerender(<Widget sym="BBB" />)
    expect(db.doubleBufferStats().flips).toBe(0)
    expect(db.doubleBufferStats().why.stale).toBe(1)
  })
})
