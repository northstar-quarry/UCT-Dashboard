// ⭐ (2026-12-02, owner ruling: a list walk flips in BOTH directions, about 100% of presses) THE ROW AHEAD AND THE ROW
// BEHIND ARE BOTH HELD, AND THE ROW BEHIND IS FREE.
//   N1 four layers (a desktop of 8 GB or more): the row ahead, the row behind, the habitual timeframe
//   N2 one hidden layer is re-targeted at a time, the row ahead first; each chart's report issues the next
//   N3 after a forward flip the layer that was the front IS the row behind: it is not re-targeted (no ask, its report
//      kept), one layer takes the new row ahead, and a press BACK flips at once
//   N4 a walk down then up: every press after the first flips
//   N5 THE REPORT RULE: while a re-target waits (its layer has not rendered), the layer is still drawn on the row it
//      holds and a press to THAT row flips
//   N6 ...and once the re-target committed, the layer is never flipped to as the NEW row before its chart reports the new
//      row (its old report is gone: 'shadow-unreported'), nor as the old row ('shadow-other-row')
//   N7 a report that already names the new row when the re-target commits is kept
//   N8 doubleBuffer.layerCount / shadowTargetsFor: 4 on 8 GB+, 3 with the switch, 2 below; the row behind second only
//      with three hidden layers (two hidden layers: the order as before)
import React, { Suspense } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests, reportNames } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { __resetTfHabitForTests } = await import('./tfHabit')

const ROWS = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE']
const keyOf = (sym, tf) => chartKeyFor({ sym, resolvedTf: tf, showExtended: false, replayCutoff: null, hasOverride: false })
const bars = new Map()
for (const s of [...ROWS, 'SLOW']) for (const tf of ['60', 'D', 'W']) bars.set(keyOf(s, tf), Object.freeze([s, tf]))
const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
let panes
let last = null
const never = new Promise(() => {})
const slow = new Set()
// `eager`: the layer's chart reports its pass in the commit that set it (a chart whose bars are held does), which is BEFORE
// the hook's own layout effect of that commit
const eager = new Set()
function Layer({ sym, i }) {
  if (sym && slow.has(sym)) throw never
  React.useLayoutEffect(() => { if (sym && eager.has(sym) && last) last.reporters[i]({ sym, tf: last.tfs[i] ?? 'D', ext: false, bars: bars.get(keyOf(sym, 'D')), cutoff: null }) }, [sym, i])
  return null
}
const SCOPE = {}, MEMBER = {}
function Widget({ layers = 4, ...props }) {
  const v = useDoubleBuffer({ eligible: true, tf: 'D', tfBar: ['60', 'D', 'W'], layers, settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => [], ...props })
  React.useLayoutEffect(() => { last = v })
  return <Suspense fallback={null}>{v.syms.map((s, i) => <Layer key={i} i={i} sym={s} />)}</Suspense>
}
const reportOne = (i) => act(() => { const s = last.syms[i], tf = last.tfs[i]; last.reporters[i]({ sym: s, tf, ext: false, bars: bars.get(keyOf(s, tf)), cutoff: null }) })
const flush = () => act(() => { for (const f of frames.splice(0)) f() })
/** every layer reports the row it holds, and the re-targets that follow are issued, until nothing moves */
const settle = () => { for (let k = 0; k < 4; k++) { last.syms.forEach((s, i) => { if (s) reportOne(i) }); flush() } }
/** the list centred on `sym` (as Watchlists publishes: two ahead in the direction moved, two behind) */
const centre = (sym, dir = 1) => {
  const at = (k) => ROWS[(((ROWS.indexOf(sym) + k) % ROWS.length) + ROWS.length) % ROWS.length]
  act(() => { nf.publishScanNeighbors(sym, [at(dir), at(2 * dir)], [at(-dir), at(-2 * dir)]) })
}
const held = () => last.syms.map((s, i) => (i === last.front ? null : s ? `${s}@${last.tfs[i]}` : null)).filter(Boolean).sort()
const stats = () => db.doubleBufferStats()

beforeEach(() => {
  frames.length = 0; last = null; slow.clear(); eager.clear()
  __setDoubleBufferBarsSourceForTests((k) => bars.get(k) ?? null)
  panes = [0, 1, 2, 3].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests(); db.__resetRetargetLaneForTests()
  __resetTfHabitForTests()
})
afterEach(() => { nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null) })

function start(layers = 4) {
  centre('BBB')
  const h = render(<Widget sym="BBB" layers={layers} />)
  return h
}

describe('useDoubleBuffer: both neighbours', () => {
  it('N1 + N2 four layers: the row ahead first and alone, then the row behind, then the habitual timeframe', () => {
    start()
    expect(last.handles).toHaveLength(4)
    reportOne(0); flush()
    expect(held()).toEqual(['CCC@D'])                       // the row ahead FIRST, and alone
    const a = last.syms.indexOf('CCC')
    flush()
    expect(held()).toEqual(['CCC@D'])                       // nothing more until its chart reported
    reportOne(a); flush()
    expect(held()).toEqual(['AAA@D', 'CCC@D'])              // then the row behind
    reportOne(last.syms.indexOf('AAA')); flush()
    expect(held()).toEqual(['AAA@D', 'BBB@W', 'CCC@D'])     // then the habitual timeframe
    expect(stats().retargets).toBe(3)
  })

  it('N2b one at a time never means none: a layer whose chart never reports does not keep the others empty', async () => {
    vi.useFakeTimers()
    try {
      const { RETARGET_NEXT_MS } = await import('./useDoubleBuffer')
      start()
      reportOne(0); flush()
      expect(held()).toEqual(['CCC@D'])                     // issued; its chart never reports (no bars, a slow page)
      await act(async () => { await vi.advanceTimersByTimeAsync(RETARGET_NEXT_MS - 50) }); flush()
      expect(held()).toEqual(['CCC@D'])
      await act(async () => { await vi.advanceTimersByTimeAsync(100) }); flush()
      await act(async () => { await vi.advanceTimersByTimeAsync(10) }); flush()
      expect(held()).toEqual(['AAA@D', 'CCC@D'])            // the next is issued anyway
    } finally { vi.useRealTimers() }
  })

  it('N3 after a forward flip the old front is the row behind: not re-targeted, and a press back flips at once', () => {
    const h = start()
    settle()
    const wasFront = last.front
    const before = stats().retargets
    h.rerender(<Widget sym="CCC" />)
    expect(stats().flips).toBe(1)
    expect(last.front).not.toBe(wasFront)
    centre('CCC')
    flush()
    // ONE re-target, to the new row ahead; the layer that was the front still holds BBB, drawn and reported
    expect(stats().retargets).toBe(before + 1)
    expect(last.syms[wasFront]).toBe('BBB')
    expect(held()).toContain('DDD@D')
    expect(held()).toContain('BBB@D')
    // the press BACK, before the new row ahead reported anything: a flip
    h.rerender(<Widget sym="BBB" />)
    expect(stats().flips).toBe(2)
    expect(stats().switches).toBe(0)
    expect(last.front).toBe(wasFront)
  })

  it('N4 a walk down, then up: every press flips', () => {
    const h = start()
    settle()
    const press = (sym, dir) => { h.rerender(<Widget sym={sym} />); centre(sym, dir); settle() }
    press('CCC', 1); press('DDD', 1); press('EEE', 1); press('DDD', -1); press('CCC', -1); press('BBB', -1); press('CCC', 1)
    expect(stats().why).toEqual({ flip: 7 })
    expect(stats().switches).toBe(0)
  })

  it('N4b CONTROL: three layers with the session flip off hold the row ahead and the habitual timeframe, so a press back is a full switch', () => {
    const h = start(3)
    settle()
    expect(held()).toEqual(['BBB@W', 'CCC@D'])
    h.rerender(<Widget sym="CCC" layers={3} />); centre('CCC'); settle()
    h.rerender(<Widget sym="DDD" layers={3} />); centre('DDD'); settle()
    h.rerender(<Widget sym="CCC" layers={3} />)
    expect(stats().flips).toBe(2)
    expect(stats().switches).toBe(1)
  })

  it('N5 while a re-target waits, its layer is still drawn on the row it holds: a press to that row flips', () => {
    const h = start(2)                                       // one hidden layer: it holds the row ahead
    settle()
    expect(held()).toEqual(['CCC@D'])
    const hid = last.syms.indexOf('CCC')
    slow.add('SLOW')
    act(() => { nf.publishScanNeighbors('BBB', ['SLOW'], []) })   // the list re-sorted: the row ahead is another now
    flush()
    expect(last.syms[hid]).toBe('CCC')                       // the re-target is waiting (its layer has not rendered)
    h.rerender(<Widget sym="CCC" layers={2} />)              // the member clicks the row the layer still shows
    expect(stats().why).toEqual({ flip: 1 })
    expect(last.front).toBe(hid)
  })

  it('N6 once the re-target committed, the layer is never flipped to as the new row before it reports it, nor as the old row', () => {
    const h = start(2)
    settle()
    const hid = last.syms.indexOf('CCC')
    act(() => { nf.publishScanNeighbors('BBB', ['DDD'], []) })
    flush()
    expect(last.syms[hid]).toBe('DDD')                       // committed; its chart has not reported DDD
    h.rerender(<Widget sym="DDD" layers={2} />)
    expect(stats().flips).toBe(0)
    expect(stats().why).toEqual({ 'shadow-unreported': 1 })
  })

  it('N6b ...nor as the old row (its report of that row is gone with the commit)', () => {
    const h = start(2)
    settle()
    const hid = last.syms.indexOf('CCC')
    act(() => { nf.publishScanNeighbors('BBB', ['DDD'], []) })
    flush()
    expect(last.syms[hid]).toBe('DDD')
    h.rerender(<Widget sym="CCC" layers={2} />)
    expect(stats().flips).toBe(0)
    expect(stats().why).toEqual({ 'shadow-other-row': 1 })
  })

  it('N6c ...and a late pass of the OLD row after the commit does not make it the new row', () => {
    const h = start(2)
    settle()
    const hid = last.syms.indexOf('CCC')
    act(() => { nf.publishScanNeighbors('BBB', ['DDD'], []) })
    flush()
    act(() => { last.reporters[hid]({ sym: 'CCC', tf: 'D', ext: false, bars: bars.get(keyOf('CCC', 'D')), cutoff: null }) })
    h.rerender(<Widget sym="DDD" layers={2} />)
    expect(stats().flips).toBe(0)
    expect(stats().why).toEqual({ sym: 1 })
  })

  it('N7b a report that already names the new row when the re-target commits is kept: the press flips', () => {
    const h = start(2)
    settle()
    const hid = last.syms.indexOf('CCC')
    eager.add('DDD')
    act(() => { nf.publishScanNeighbors('BBB', ['DDD'], []) })
    flush()
    expect(last.syms[hid]).toBe('DDD')                       // committed, and its chart reported DDD in that commit
    h.rerender(<Widget sym="DDD" layers={2} />)
    expect(stats().why).toEqual({ flip: 1 })
  })

  it('N7 reportNames: the row a report is of', () => {
    const r = { sym: 'ccc', tf: 'D', ext: false }
    expect(reportNames(r, 'CCC', 'D', null)).toBe(true)
    expect(reportNames(r, 'CCC', 'D', false)).toBe(true)
    expect(reportNames(r, 'CCC', 'D', true)).toBe(false)
    expect(reportNames(r, 'CCC', 'W', null)).toBe(false)
    expect(reportNames(r, 'DDD', 'D', null)).toBe(false)
    expect(reportNames(null, 'CCC', 'D', null)).toBe(false)
  })
})

describe('doubleBuffer: the layer count and what the hidden layers hold', () => {
  afterEach(() => { vi.unstubAllGlobals(); db.__setThirdLayerForTests(null); db.__setFourthLayerForTests(null); db.__setDoubleBufferForTests(null); try { localStorage.removeItem(db.FOURTH_LAYER_KEY) } catch { /* none */ } })

  it('N8 layerCount: 4 on 8 GB or more, 3 with the switch, 2 below or when the browser does not say', () => {
    db.__setDoubleBufferForTests(true)
    const at = (mem) => { vi.stubGlobal('navigator', { ...navigator, deviceMemory: mem }); db.__setThirdLayerForTests(null); db.__setFourthLayerForTests(null); return db.layerCount() }
    expect(at(8)).toBe(4)
    expect(at(4)).toBe(2)
    expect(at(undefined)).toBe(2)
    localStorage.setItem(db.FOURTH_LAYER_KEY, '0')
    expect(at(8)).toBe(3)
    expect(at(4)).toBe(2)
  })

  it('N9 the shadow cap: MAX_SHADOWS, raised only by the measurement key (an integer above it, at most 16)', () => {
    const cap = (v) => { if (v == null) localStorage.removeItem(db.MAX_SHADOWS_MEASURE_KEY); else localStorage.setItem(db.MAX_SHADOWS_MEASURE_KEY, v); db.__resetShadowCapForTests(); return db.shadowCap() }
    try {
      expect(cap(null)).toBe(db.MAX_SHADOWS)
      for (const bad of ['', '1', '2', '2.5', 'x', '17', '-4']) expect(cap(bad), bad).toBe(db.MAX_SHADOWS)
      expect(cap('4')).toBe(4)
      const scope = {}
      const got = [1, 2, 3, 4, 5].map((k) => db.acquireShadow(scope, { k }))
      expect(got.map((r) => typeof r)).toEqual(['function', 'function', 'function', 'function', 'object'])   // the fifth: null
      expect(cap(null)).toBe(db.MAX_SHADOWS)
      const s2 = {}
      expect([1, 2, 3].map((k) => db.acquireShadow(s2, { k }) === null)).toEqual([false, false, true])
    } finally { localStorage.removeItem(db.MAX_SHADOWS_MEASURE_KEY); db.__resetShadowCapForTests() }
  })

  it('N8b shadowTargetsFor: three hidden layers hold the row ahead, the row behind, then the habitual timeframe; two as before', () => {
    nf.publishScanNeighbors('BBB', ['CCC', 'DDD'], ['AAA', 'EEE'])
    const names = (n, ext = null) => db.shadowTargetsFor('BBB', 'D', ['W', '60'], n, ext).map((t) => `${t.sym}@${t.tf}${t.ext == null ? '' : t.ext ? '+ext' : '-ext'}`)
    expect(names(3)).toEqual(['CCC@D', 'AAA@D', 'BBB@W'])
    expect(names(3, true)).toEqual(['CCC@D', 'AAA@D', 'BBB@D+ext'])
    expect(names(2)).toEqual(['CCC@D', 'BBB@W'])           // (P1) unchanged: a timeframe press still finds its frame
    expect(names(2, true)).toEqual(['CCC@D', 'BBB@D+ext'])
    expect(names(1)).toEqual(['CCC@D'])
    expect(names(4)).toEqual(['CCC@D', 'AAA@D', 'BBB@W', 'DDD@D'])
  })
})
