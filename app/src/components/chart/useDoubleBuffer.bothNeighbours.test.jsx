// ⭐ (2026-12-02, owner ruling: a list walk flips in BOTH directions, about 100% of presses) THE ROW AHEAD AND THE ROW
// BEHIND ARE BOTH HELD, AND THE ROW BEHIND IS FREE.
//   N1 four layers (a desktop of 8 GB or more): the row ahead, the row behind, the habitual timeframe
//   N2 one hidden layer is re-targeted at a time, the row ahead first; each chart's report issues the next
//   N3 after a forward flip the layer that was the front IS the row behind: it is not re-targeted (no ask, its report
//      kept), one layer takes the new row ahead, and a press BACK flips at once
//   N4 a walk down then up: every press after the first flips
//   N5 ⛔ THE REPORT RULE (review of #3704, F1): a layer whose re-target was ISSUED is flippable to nothing until its
//      chart reports again. React renders the layer's chart with the NEW symbol before the transition commits, and a
//      chart writes refs while rendering; a press to the layer's OLD row in that window must not flip (its refs already
//      name the new row)
//   N6 ...and once the re-target committed, the layer is never flipped to as the NEW row before its chart reports the new
//      row ('shadow-unreported'), nor as the old row ('shadow-other-row'), nor on a late pass of the old row ('sym')
//   N7b a report of the new row made in the commit that set it is kept
//   F3 planRetarget takes the layer that was the front LAST among equal free layers: a re-target that runs before the
//      list published the new centre's rows does not evict the row behind
//   H1-H4 the hovered row (neighborFrames.publishHoverNext): soft (nothing moves in the publishing task), the THIRD
//      hidden layer only, only with its bars held, given back when withdrawn; two hidden layers: never
//   N8 doubleBuffer.layerCount / shadowTargetsFor: 3 on 8 GB+ by default, 4 only with the opt-in (uct.fourthLayer '1'),
//      2 below; the row behind second only
//      with three hidden layers (two hidden layers: the order as before)
import React, { Suspense } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests, planRetarget } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { __resetTfHabitForTests, noteTfPress } = await import('./tfHabit')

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
// ⛔ as StockChart / ChartPane do: a ref written WHILE RENDERING from the symbol prop (it survives a render React discards)
const renderSym = []
// `eagerTf`: the timeframe that chart REPORTS (a chart reports its resolved timeframe, which can differ from its code)
const eagerTf = new Map()
function Layer({ sym, tf, i }) {
  const liveSymRef = React.useRef(null)
  liveSymRef.current = sym
  renderSym[i] = liveSymRef
  if (sym && (slow.has(sym) || slow.has(`${sym}@${tf}`))) throw never
  React.useLayoutEffect(() => { if (sym && eager.has(sym) && last) last.reporters[i]({ sym, tf: eagerTf.get(sym) ?? last.tfs[i] ?? 'D', ext: false, bars: bars.get(keyOf(sym, 'D')), cutoff: null }) }, [sym, i])
  return null
}
const SCOPE = {}, MEMBER = {}
function Widget({ layers = 4, ...props }) {
  const v = useDoubleBuffer({ eligible: true, tf: 'D', tfBar: ['60', 'D', 'W'], layers, settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => [], ...props })
  React.useLayoutEffect(() => { last = v })
  return <Suspense fallback={null}>{v.syms.map((s, i) => <Layer key={i} i={i} sym={s} tf={v.tfs[i]} />)}</Suspense>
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
  frames.length = 0; last = null; slow.clear(); eager.clear(); eagerTf.clear(); renderSym.length = 0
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

  it('N5 a re-target issued and still pending: a press to the layer OLD row does NOT flip (its chart already rendered the new row)', () => {
    function Probe({ sym, i }) {
      const ref = React.useRef(null)
      ref.current = sym                                      // render-phase state
      renderSym[i] = ref
      return <Suspense fallback={null}><Layer sym={sym} i={i} /></Suspense>
    }
    function W(props) {
      const v = useDoubleBuffer({ eligible: true, tf: 'D', tfBar: ['60', 'D', 'W'], layers: 2, settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => [], ...props })
      React.useLayoutEffect(() => { last = v })
      return <>{v.syms.map((s, i) => <Probe key={i} i={i} sym={s} />)}</>
    }
    centre('BBB')
    const h = render(<W sym="BBB" />)
    settle()
    expect(held()).toEqual(['CCC@D'])
    const hid = last.syms.indexOf('CCC')
    slow.add('SLOW')                                         // its chart suspends: the transition stays pending
    act(() => { nf.publishScanNeighbors('BBB', ['SLOW'], []) })
    flush()
    expect(last.syms[hid]).toBe('CCC')                       // NOT committed...
    expect(renderSym[hid].current, 'NON-VACUITY: the layer already RENDERED the new row (a discarded render keeps its refs)').toBe('SLOW')
    h.rerender(<W sym="CCC" />)                              // the member clicks the row the layer still shows
    expect(stats().flips).toBe(0)
    expect(stats().why).toEqual({ 'shadow-unreported': 1 })
    expect(last.front).not.toBe(hid)
  })

  it('N5b ...and a LATE PASS of the old chart (a tick) cannot write the old row report back while the re-target is pending', () => {
    function W(props) {
      const v = useDoubleBuffer({ eligible: true, tf: 'D', tfBar: ['60', 'D', 'W'], layers: 2, settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => [], ...props })
      React.useLayoutEffect(() => { last = v })
      return <>{v.syms.map((s, i) => <Suspense key={i} fallback={null}><Layer sym={s} i={i} /></Suspense>)}</>
    }
    centre('BBB')
    const h = render(<W sym="BBB" />)
    settle()
    const hid = last.syms.indexOf('CCC')
    slow.add('SLOW')
    act(() => { nf.publishScanNeighbors('BBB', ['SLOW'], []) })
    flush()
    expect(last.syms[hid]).toBe('CCC')                       // still pending
    expect(renderSym[hid].current).toBe('SLOW')
    reportOne(hid)                                           // the still-committed OLD chart ticks: a pass of CCC
    h.rerender(<W sym="CCC" />)
    expect(stats().flips).toBe(0)
    expect(stats().why).toEqual({ 'shadow-unreported': 1 })
  })

  it('N5c CONTROL: the issued row report is taken (the hold ends with it), and a layer not being re-targeted reports as ever', () => {
    const h = start(2)
    settle()
    const hid = last.syms.indexOf('CCC')
    reportOne(hid); reportOne(hid)                           // nothing issued: a late pass of the row it holds is its report
    act(() => { nf.publishScanNeighbors('BBB', ['DDD'], []) })
    flush()
    expect(last.syms[hid]).toBe('DDD')                       // committed
    reportOne(hid)
    h.rerender(<Widget sym="DDD" layers={2} />)
    expect(stats().why).toEqual({ flip: 1 })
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
    // (2026-12-02) the late pass of the row it left is not stored at all: the layer is unreported, never 'reported the old row'
    expect(stats().why).toEqual({ 'shadow-unreported': 1 })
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

  it('EA1 (Edge A) the new SYMBOL reported at another timeframe than its code is still taken: the flip rule answers for the timeframe', () => {
    const h = start(2)
    settle()
    eager.add('DDD'); eagerTf.set('DDD', 'M')                // its chart resolves another timeframe than the code 'D'
    act(() => { nf.publishScanNeighbors('BBB', ['DDD'], []) })
    flush()
    h.rerender(<Widget sym="DDD" layers={2} />)
    expect(stats().why).toEqual({ tf: 1 })                   // taken (never 'shadow-unreported': the layer is not left dead)
  })

  it('EA2 the SAME symbol re-targeted to another timeframe: a late pass at the OLD timeframe is dropped', () => {
    nf.__resetScanForTests()
    const h = render(<Widget sym="BBB" layers={2} />)        // no list: the hidden layer holds a habitual timeframe of BBB
    settle()
    const hid = last.syms.findIndex((x, i) => i !== last.front && x === 'BBB')
    expect(hid).toBeGreaterThanOrEqual(0)
    const oldTf = last.tfs[hid]
    const newTf = oldTf === 'W' ? '60' : 'W'
    for (let k = 0; k < 6; k++) noteTfPress('D', newTf)      // the habit moves: the layer is re-targeted to the other one
    slow.add(`BBB@${newTf}`)
    act(() => { nf.publishScanNeighbors('BBB', [], []) })
    flush()
    expect(last.tfs[hid], 'NON-VACUITY: issued, not committed').toBe(oldTf)
    reportOne(hid)                                           // the old chart's late pass: BBB at the old timeframe
    h.rerender(<Widget sym="BBB" tf={oldTf} layers={2} />)   // the timeframe press
    expect(stats().flips).toBe(0)
  })

  it('EA2b CONTROL: without the pending re-target the same timeframe press flips', () => {
    nf.__resetScanForTests()
    const h = render(<Widget sym="BBB" layers={2} />)
    settle()
    const hid = last.syms.findIndex((x, i) => i !== last.front && x === 'BBB')
    const oldTf = last.tfs[hid]
    h.rerender(<Widget sym="BBB" tf={oldTf} layers={2} />)
    expect(stats().flips).toBe(1)
  })

  it('F3 planRetarget: among equal free layers the one that was the front is taken LAST', () => {
    const b = { syms: ['AAA', 'XXX', 'YYY', 'ZZZ'], tfs: ['D', 'D', 'D', 'D'], exts: [null, null, null, null], front: 0 }
    const tg = [{ sym: 'NEW', tf: 'D' }]
    expect(planRetarget(b, tg, null, tg).map(([i]) => i)).toEqual([1])            // as before: the first
    expect(planRetarget(b, tg, null, tg, 1).map(([i]) => i)).toEqual([2])         // layer 1 was the front: kept
    expect(planRetarget(b, tg, null, tg, 3).map(([i]) => i)).toEqual([1])
    // CONTROL: rank still comes first: an EMPTY layer that was the front is taken before one holding a row
    const e = { ...b, syms: ['AAA', null, 'YYY', 'ZZZ'] }
    expect(planRetarget(e, tg, null, tg, 1).map(([i]) => i)).toEqual([1])
    // three to place: the old front takes the last target
    const three = [{ sym: 'N1', tf: 'D' }, { sym: 'N2', tf: 'D' }, { sym: 'N3', tf: 'D' }]
    expect(planRetarget(b, three, null, three, 1)).toEqual([[2, three[0]], [3, three[1]], [1, three[2]]])
  })

  it('F3b a re-target that runs BEFORE the list publishes the new centre keeps the old front (the row behind)', () => {
    const h = start()
    settle()
    const wasFront = last.front
    h.rerender(<Widget sym="CCC" />)                         // the flip; the list has not published CCC's rows yet
    expect(stats().flips).toBe(1)
    settle()                                                 // re-targets run with no rows for CCC: the habitual timeframe
    expect(last.syms[wasFront]).toBe('BBB')
    expect(last.tfs[wasFront]).toBe('D')
    centre('CCC'); settle()
    expect(last.syms[wasFront]).toBe('BBB')                  // still the row behind, never re-rendered
    h.rerender(<Widget sym="BBB" />)
    expect(stats().flips).toBe(2)
    expect(last.front).toBe(wasFront)
  })

  it('H1 a hovered row is SOFT: nothing moves in the publishing task; then the third hidden layer takes it, the rows ahead and behind stay', () => {
    start()
    settle()
    expect(held()).toEqual(['AAA@D', 'BBB@W', 'CCC@D'])
    const before = stats().retargets
    act(() => { nf.publishHoverNext('BBB', 'EEE') })
    expect(held()).toEqual(['AAA@D', 'BBB@W', 'CCC@D'])      // not urgent: after the frame, through the lane
    expect(stats().retargets).toBe(before)
    flush()
    expect(held()).toEqual(['AAA@D', 'CCC@D', 'EEE@D'])      // the habitual timeframe gave its layer; ahead and behind kept
    expect(stats().retargets).toBe(before + 1)
  })

  it('H2 a hovered row whose bars are not held takes no layer', () => {
    start()
    settle()
    const before = stats().retargets
    act(() => { nf.publishHoverNext('BBB', 'COLD') })
    flush(); settle()
    expect(held()).toEqual(['AAA@D', 'BBB@W', 'CCC@D'])
    expect(stats().retargets).toBe(before)
  })

  it('H3 withdrawn: the layer goes back to the habitual timeframe; a click on the named row flips while it is held', () => {
    const h = start()
    settle()
    act(() => { nf.publishHoverNext('BBB', 'EEE') })
    settle()
    expect(held()).toEqual(['AAA@D', 'CCC@D', 'EEE@D'])
    act(() => { nf.publishHoverNext('BBB', null) })
    settle()
    expect(held()).toEqual(['AAA@D', 'BBB@W', 'CCC@D'])
    act(() => { nf.publishHoverNext('BBB', 'EEE') })
    settle()
    h.rerender(<Widget sym="EEE" />)
    expect(stats().why).toEqual({ flip: 1 })
  })

  it('H4 two hidden layers (three-layer widget): a hovered row takes none', () => {
    start(3)
    settle()
    expect(held()).toEqual(['BBB@W', 'CCC@D'])
    act(() => { nf.publishHoverNext('BBB', 'EEE') })
    settle()
    expect(held()).toEqual(['BBB@W', 'CCC@D'])
  })
})

describe('doubleBuffer: the layer count and what the hidden layers hold', () => {
  afterEach(() => { vi.unstubAllGlobals(); db.__setThirdLayerForTests(null); db.__setFourthLayerForTests(null); db.__setDoubleBufferForTests(null); try { localStorage.removeItem(db.FOURTH_LAYER_KEY) } catch { /* none */ } })

  // ⛔ (2026-12-02, rig bisect 46967272445) the fourth layer is OPT-IN: it drew inside the press and bought no flips
  it('N8 layerCount: 3 on 8 GB or more by default, 4 only with the opt-in, 2 below or when the browser does not say', () => {
    db.__setDoubleBufferForTests(true)
    const at = (mem) => { vi.stubGlobal('navigator', { ...navigator, deviceMemory: mem }); db.__setThirdLayerForTests(null); db.__setFourthLayerForTests(null); return db.layerCount() }
    expect(db.FOURTH_LAYER_DEFAULT).toBe(false)
    expect(at(8), 'the default is three layers').toBe(3)
    expect(at(4)).toBe(2)
    expect(at(undefined)).toBe(2)
    localStorage.setItem(db.FOURTH_LAYER_KEY, '1')
    expect(at(8), 'the opt-in gives four').toBe(4)
    expect(at(4), 'never above what the device allows').toBe(2)
    for (const other of ['0', '', 'true', '2']) {
      localStorage.setItem(db.FOURTH_LAYER_KEY, other)
      expect(at(8), `'${other}' is no opt-in`).toBe(3)
    }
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
    // the hovered row: after the rows ahead and behind, in the third layer's place; never with fewer hidden layers
    const hov = (n) => db.shadowTargetsFor('BBB', 'D', ['W', '60'], n, null, 'EEE').map((t) => `${t.sym}@${t.tf}`)
    expect(hov(3)).toEqual(['CCC@D', 'AAA@D', 'EEE@D'])
    expect(hov(2)).toEqual(['CCC@D', 'BBB@W'])
    expect(db.shadowTargetsFor('BBB', 'D', ['W'], 3, null, 'BBB').map((t) => `${t.sym}@${t.tf}`)).toEqual(['CCC@D', 'AAA@D', 'BBB@W'])   // the front itself: no target
  })
})
