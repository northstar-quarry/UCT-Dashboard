// ⭐ (2026-12-02, flip misses on list walks: rig run 46852708995 logged up to three decisions for one press, and the
// front refused 'no-front' on the press after) A PRESS IS DECIDED ONCE, WHATEVER IS STILL PENDING.
// The press is a state update made while rendering. React keeps such an update in the hook's base state only when no
// earlier update of that hook is still waiting (ReactFiberHooks rerenderReducer); the hidden layer's re-target is a
// TRANSITION on the widget's state, and it is still waiting exactly when its chart has not finished rendering. A press
// then was forgotten by the next render and decided again: one more decision counted, the front chart's report cleared
// again (so the next press was refused 'no-front'), and the old re-target applied to the layer the front had left.
//   O1 a re-target still pending + a press, then any later render: ONE decision
//   O2 ...and the front chart's report of the pressed symbol is kept: the next press flips
//   O3 ...and the re-target planned for the previous front never lands once the press moved the front
//   O4 CONTROL: with nothing pending the same sequence was always one decision (the harness can tell the two apart)
//   O5 every refusal logs what it compared (the rows held and reported; a view refusal its frames) and the stage clocks
//   O6 the overlay: applied only under the press it was planned for; a write planned under an earlier press is a no-op;
//      the front is never the overlay's
import fs from 'node:fs'
import path from 'node:path'
import React, { Suspense } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests, withOverlay, overlayWrite, takeHold } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')

const SYMS = ['AAA', 'BBB', 'CCC', 'DDD', 'SLOW']
const keyOf = (sym) => chartKeyFor({ sym, resolvedTf: 'D', showExtended: false, replayCutoff: null, hasOverride: false })
const bars = {}
const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
let panes
let last = null            // the hook's last committed value
let renders = 0
const never = new Promise(() => {})
// a layer whose chart is still rendering: its render never finishes, so the transition that set it stays pending
const slow = new Set()
// ⛔ as a real chart: a ref written WHILE RENDERING from the symbol prop (it survives a render React discards)
const renderSym = []
// memo, as ChartPane is (memo(samePaneProps)): a layer whose props did not change is NOT rendered again
// `nonce`: the hook's renderNonces[i], as ChartWidget hands it to the pane (`layerRenderNonce`). `gate`: while closed, a
// render with a nonce above 0 suspends (the re-render of a held layer is still on its way).
const gate = { closed: false, p: null, open: null }
const closeGate = () => { gate.closed = true; gate.p = new Promise((r) => { gate.open = () => { gate.closed = false; r() } }) }
const Layer = React.memo(function Layer({ sym, i, nonce = 0 }) {
  if (nonce > 0 && gate.closed) throw gate.p
  const ref = React.useRef(null)
  ref.current = sym
  renderSym[i] = ref
  if (sym && slow.has(sym)) throw never
  return null
})
function Widget(props) {
  const v = useDoubleBuffer({ eligible: true, tf: 'D', settings, cutoff: null, scope: SCOPE, member: MEMBER, parentVis: null, panes: () => panes, layerEls: () => [], ...props })
  renders += 1
  React.useLayoutEffect(() => { last = v })
  return <>{v.syms.map((s, i) => <Suspense key={i} fallback={null}><Layer i={i} sym={s} nonce={v.renderNonces[i]} /></Suspense>)}</>
}
const SCOPE = {}, MEMBER = {}
const report = (i, sym) => act(() => { last.reporters[i]({ sym, tf: 'D', ext: false, bars: bars[sym], cutoff: null }) })
const flushFrames = () => act(() => { for (const f of frames.splice(0)) f() })

beforeEach(() => {
  frames.length = 0; last = null; renders = 0; slow.clear(); renderSym.length = 0; gate.closed = false
  for (const s of SYMS) bars[s] = Object.freeze([s])
  const byKey = new Map(SYMS.map((s) => [keyOf(s), s]))
  __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? bars[byKey.get(k)] : null))
  panes = [0, 1, 2].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests()
  db.__setThirdLayerForTests?.(false)
})
afterEach(() => { nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null); db.__setThirdLayerForTests?.(null) })

/** Front AAA drawn, the hidden layer on BBB and reported; then the list names `ahead` as the row ahead and its re-target is
 *  issued (a transition). `ahead` SLOW: that transition never commits. */
function start(ahead) {
  nf.publishScanNeighbors('AAA', ['BBB'], [])
  const h = render(<Widget sym="AAA" />)
  report(0, 'AAA')
  flushFrames()
  expect(last.syms.slice(0, 2)).toEqual(['AAA', 'BBB'])
  report(1, 'BBB')
  slow.add('SLOW')
  act(() => { nf.publishScanNeighbors('AAA', [ahead], []) })
  flushFrames()
  return h
}
const decisions = () => db.doubleBufferStats().flips + db.doubleBufferStats().switches

describe('useDoubleBuffer: a press is decided once', () => {
  it('O4 CONTROL: nothing pending, a press and later renders: one decision', () => {
    const h = start('CCC')
    expect(last.syms[1]).toBe('CCC')            // the re-target committed
    h.rerender(<Widget sym="DDD" />)            // a press to a row nothing holds: the normal switch
    expect(last.syms[last.front]).toBe('DDD')
    h.rerender(<Widget sym="DDD" x={1} />)
    h.rerender(<Widget sym="DDD" x={2} />)
    expect(decisions()).toBe(1)
    expect(db.doubleBufferStats().why).toEqual({ 'shadow-other-row': 1 })
  })

  it('O1 a re-target still pending, a press, later renders: ONE decision', () => {
    const h = start('SLOW')
    expect(last.syms[1]).toBe('BBB')            // the re-target is waiting (its layer has not rendered)
    h.rerender(<Widget sym="DDD" />)
    expect(last.syms[last.front]).toBe('DDD')
    h.rerender(<Widget sym="DDD" x={1} />)
    h.rerender(<Widget sym="DDD" x={2} />)
    expect(last.syms[last.front]).toBe('DDD')
    expect(decisions()).toBe(1)
  })

  it('O2 ...the front report of the pressed symbol is kept; the layer whose re-target the press ABANDONED is not flipped to while it has not rendered again', () => {
    const h = start('SLOW')
    const hid = 1
    expect(last.syms[hid]).toBe('BBB')
    expect(renderSym[hid].current, 'NON-VACUITY: the abandoned re-target already RENDERED its row in that layer').toBe('SLOW')
    closeGate()                                 // the layer's re-render is on its way, not committed
    h.rerender(<Widget sym="DDD" />)
    const f = last.front
    report(f, 'DDD')                            // the front drew the pressed symbol
    h.rerender(<Widget sym="DDD" x={1} />)      // any later render
    // ⛔ (lead ruling 2026-12-02) the hidden layer still holds BBB and its canvas still shows BBB, but its component
    // rendered SLOW in the abandoned transition and has not rendered since: its refs name SLOW. Its passes report
    // nothing, and a press back to BBB takes the normal switch.
    expect(last.syms[hid]).toBe('BBB')
    expect(renderSym[hid].current).toBe('SLOW')
    report(hid, 'BBB')
    h.rerender(<Widget sym="BBB" x={1} />)
    expect(db.doubleBufferStats().why['no-front'] || 0).toBe(0)
    expect(db.doubleBufferStats().flips).toBe(0)
    expect(db.doubleBufferStats().why['shadow-abandoned']).toBe(1)
    expect(last.syms[last.front]).toBe('BBB')   // drawn by the front, the normal way
  })

  it('O2a ...and once it HAS rendered again (its nonce moved and committed) it is flippable, on the pass it last reported', async () => {
    const h = start('SLOW')
    const hid = 1
    h.rerender(<Widget sym="DDD" />)
    report(last.front, 'DDD')
    flushFrames()                               // (L2) asked after the paint, the page input-quiet
    await act(async () => { await Promise.resolve() })
    expect(last.renderNonces[hid]).toBe(1)      // the hook asked for the layer to render again
    expect(renderSym[hid].current, 'the commit put the ref back on the row the layer holds').toBe('BBB')
    expect(last.renderNonces[last.front]).toBe(0)
    // no new pass is needed: the canvas never left BBB, and the report it made there is the layer's again
    h.rerender(<Widget sym="BBB" x={1} />)
    expect(db.doubleBufferStats().why['shadow-abandoned'] || 0).toBe(0)
    expect(db.doubleBufferStats().flips).toBe(1)
    expect(last.front).toBe(hid)
  })

  it('O2e (review L2) the re-render is never asked in front of a press: after the paint, and only once the page is input-quiet', async () => {
    const bv = await import('./boardVisibility')
    vi.useFakeTimers()
    try {
      const h = start('SLOW')
      const hid = 1
      h.rerender(<Widget sym="DDD" />)
      report(last.front, 'DDD')
      await act(async () => { await Promise.resolve() })
      expect(last.renderNonces[hid], 'not in the press task: it waits for the paint').toBe(0)
      bv.noteBoardInput(Date.now())               // the member pressed again just now
      flushFrames()
      await act(async () => { await Promise.resolve() })
      expect(last.renderNonces[hid], 'painted, but a press is ' + bv.HIDDEN_QUIET_MS + ' ms young: still not asked').toBe(0)
      await act(async () => { await vi.advanceTimersByTimeAsync(bv.HIDDEN_QUIET_MS - 20) })
      expect(last.renderNonces[hid]).toBe(0)
      await act(async () => { await vi.advanceTimersByTimeAsync(40) })
      expect(last.renderNonces[hid], 'input-quiet: asked').toBe(1)
      expect(renderSym[hid].current).toBe('BBB')
    } finally { vi.useRealTimers(); bv.__resetKeptCatchUpForTests() }
  })

  it('O2f (review L1) takeHold: a healing hold re-issued for the same row is kept and is no longer healing; another row gets a new hold', () => {
    const was = { report: { sym: 'BBB' }, at: 1 }
    const holds = [null, { sym: 'SLOW', tf: 'D', ext: null, healing: true, abandoned: true, was }]
    const made = { sym: 'CCC', tf: 'D', ext: null }
    expect(takeHold(holds, 1, { sym: 'SLOW', tf: 'D' }, () => made)).toBe(false)
    expect(holds[1].healing, 'the nonce commit must not end it (O2d: a hold that is not healing stands)').toBe(false)
    expect(holds[1].was, 'the stashed report stays with it').toBe(was)
    // run twice (React may): the same answer
    expect(takeHold(holds, 1, { sym: 'SLOW', tf: 'D' }, () => made)).toBe(false)
    // CONTROLS: another row, another timeframe, another session, no hold: a new hold, and the caller clears the report
    expect(takeHold(holds, 1, { sym: 'SLOW', tf: 'W' }, () => made)).toBe(true)
    expect(holds[1]).toBe(made)
    expect(takeHold(holds, 0, { sym: 'CCC', tf: 'D' }, () => made)).toBe(true)
    expect(takeHold([{ sym: 'CCC', tf: 'D', ext: null }], 0, { sym: 'CCC', tf: 'D', ext: true }, () => made)).toBe(true)
    // the updater uses it (comments stripped, with a control)
    const src = fs.readFileSync(path.resolve(import.meta.dirname, 'useDoubleBuffer.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    expect(src.match(/if \(takeHold\(issuedRef\.current, j, tg, \(\) => holdFor\(j, tg, x\)\)\)/g)).toHaveLength(1)
    expect(src.match(/export function takeHold\(/g), 'CONTROL').toHaveLength(1)
    // (hardening) a re-issue of the same row is COUNTED, and the heal waits only for holds as they stood when it armed
    const again = { sym: 'SLOW', tf: 'D', ext: null, healing: true }
    takeHold([again], 0, { sym: 'SLOW', tf: 'D' }, () => made)
    expect(again.issues, 'a live re-target took this hold since').toBe(1)
    expect(src.match(/issuedRef\.current\[i\] === armed\[i\]\.h && \(armed\[i\]\.h\.issues \|\| 0\) === armed\[i\]\.issues/g), 'the heal heals only holds unchanged since it armed').toHaveLength(1)
  })

  it('O2c the pass the old chart made WHILE held is the report it gets back (newer bars, never the stashed ones)', async () => {
    const h = start('SLOW')
    const hid = 1
    closeGate()
    h.rerender(<Widget sym="DDD" />)
    report(last.front, 'DDD')
    const ticked = Object.freeze(['BBB', 'tick'])
    bars.BBB = ticked                           // the store moved on, and the old chart drew it (its report is dropped: held)
    act(() => { last.reporters[hid]({ sym: 'BBB', tf: 'D', ext: false, bars: ticked, cutoff: null }) })
    flushFrames()
    await act(async () => { gate.open(); await gate.p; await Promise.resolve() })
    expect(renderSym[hid].current).toBe('BBB')
    h.rerender(<Widget sym="BBB" x={1} />)
    expect(db.doubleBufferStats().why.stale || 0).toBe(0)
    expect(db.doubleBufferStats().flips).toBe(1)
  })

  it('O2d re-targeted again while its re-render was on its way: the NEW hold stands when the nonce commits', async () => {
    const h = start('SLOW')
    const hid = 1
    closeGate()
    h.rerender(<Widget sym="DDD" />)
    report(last.front, 'DDD')
    flushFrames()                               // the re-render is asked (and held by the gate)
    await act(async () => { await Promise.resolve() })
    expect(last.renderNonces[hid], 'NON-VACUITY: the nonce render was on its way, not committed').toBe(0)
    act(() => { nf.publishScanNeighbors('DDD', ['SLOW'], []) })   // the layer is re-targeted again (it never commits: SLOW)
    flushFrames()
    await act(async () => { gate.open(); await gate.p; await Promise.resolve() })
    expect(last.syms[hid]).toBe('BBB')
    report(hid, 'BBB')
    h.rerender(<Widget sym="BBB" x={1} />)
    expect(db.doubleBufferStats().flips).toBe(0)
  })

  it('O6 (Edge A) a chart that reports another timeframe than the code it was set to still ends its hold when the SYMBOL moved', () => {
    const h = start('CCC')
    expect(last.syms[1]).toBe('CCC')
    act(() => { last.reporters[1]({ sym: 'CCC', tf: 'M', ext: false, bars: bars.CCC, cutoff: null }) })   // its resolved timeframe
    h.rerender(<Widget sym="CCC" />)
    // the report was TAKEN (the layer is not left reporting nothing): the flip rule itself answers for the timeframe
    expect(db.doubleBufferStats().why).toEqual({ tf: 1 })
  })

  it('the widget hands each layer its nonce (source: comments stripped, with a control)', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../pages/charts/widgets/ChartWidget.jsx'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    expect(src.match(/onTimeRangeChange: layerIdx != null \? layerTimeRange\[layerIdx\] : paneTimeRange,/g), 'CONTROL').toHaveLength(1)
    expect(src.match(/\.\.\.\(layerIdx != null && db\.renderNonces\?\.\[layerIdx\] \? \{ layerRenderNonce: db\.renderNonces\[layerIdx\] \} : \{\}\),/g)).toHaveLength(1)
  })

  it('O2b CONTROL: the held layer is flippable again once it is re-targeted and that re-target commits', () => {
    const h = start('SLOW')
    h.rerender(<Widget sym="DDD" />)
    report(last.front, 'DDD')
    slow.clear()
    act(() => { nf.publishScanNeighbors('DDD', ['CCC'], []) })
    flushFrames()
    expect(last.syms[1]).toBe('CCC')            // re-targeted, committed: its chart rendered EEE for real
    expect(renderSym[1].current).toBe('CCC')
    report(1, 'CCC')
    h.rerender(<Widget sym="CCC" />)
    expect(db.doubleBufferStats().flips).toBe(1)
  })

  it('O3 ...the re-target planned for the previous front does not land after the press', () => {
    const h = start('SLOW')
    h.rerender(<Widget sym="DDD" />)
    slow.clear()                                // the layer could render now
    h.rerender(<Widget sym="DDD" x={1} />)
    flushFrames()
    // the front is DDD; no hidden layer is on the row ahead of AAA (the front the member left)
    expect(last.syms[last.front]).toBe('DDD')
    expect(last.syms.filter((s, i) => i !== last.front)).not.toContain('SLOW')
  })

  it('O5 a refusal logs the rows it compared and the stage clocks; a flip logs no detail', () => {
    const h = start('CCC')
    report(1, 'CCC')
    h.rerender(<Widget sym="DDD" />)            // nothing holds DDD
    const f = last.front
    report(f, 'DDD')
    h.rerender(<Widget sym="CCC" />)            // the hidden layer holds CCC, drawn: a flip
    const log = db.doubleBufferStats().log
    expect(log.map((e) => e.why)).toEqual(['shadow-other-row', 'flip'])
    expect(log[0].view.rows).toEqual({ want: 'DDD', front: 'AAA@D', frontReported: 'AAA@D', held: ['CCC@D'], reported: ['CCC@D'], gen: 0 })
    for (const k of ['sinceSet', 'sinceReport', 'sinceAsk', 'sinceSched']) expect(typeof log[0][k]).toBe('number')
    expect(log[0].sincePress).toBe(null)        // the first press
    expect(typeof log[1].sincePress).toBe('number')
    expect(log[1].view).toBeUndefined()
  })

  it('O6 the overlay is the press it was planned under, and never the front', () => {
    const base = { syms: ['A', 'B', null], tfs: ['D', 'D', null], exts: [null, null, null], ext: null, pins: [false, true, true], front: 0, gen: 3 }
    const to = (sym) => (x) => ({ ...x, syms: x.syms.map((v, i) => (i === 1 ? sym : v)) })
    const o1 = overlayWrite(base, to('C'))({ gen: -1, hid: null, pinsOff: false })
    expect(o1).toEqual({ gen: 3, hid: { 1: { sym: 'C', tf: 'D', ext: null } }, pinsOff: false })
    expect(withOverlay(base, o1).syms).toEqual(['A', 'C', null])
    expect(withOverlay(base, o1).front).toBe(0)
    // a second write of the same press reads the first
    const seen = []
    const o2 = overlayWrite(base, (x) => { seen.push(x.syms[1]); return { ...x, pins: x.pins.map(() => false) } })(o1)
    expect(seen).toEqual(['C'])
    expect(o2).toEqual({ gen: 3, hid: { 1: { sym: 'C', tf: 'D', ext: null } }, pinsOff: true })
    expect(withOverlay(base, o2).pins).toEqual([false, false, false])
    // nothing changed: the same overlay object (no render)
    expect(overlayWrite(base, (x) => x)(o1)).toBe(o1)
    // a later press: the overlay of the press before is not applied, and a write planned under it changes nothing
    const next = { ...base, syms: ['Z', 'B', null], gen: 4 }
    expect(withOverlay(next, o1)).toBe(next)
    const o4 = { gen: 4, hid: null, pinsOff: false }
    expect(overlayWrite(base, to('C'))(o4)).toBe(o4)
    // a write under the new press replaces the old overlay
    expect(overlayWrite(next, to('Y'))(o1)).toEqual({ gen: 4, hid: { 1: { sym: 'Y', tf: 'D', ext: null } }, pinsOff: false })
    // the front is the press's alone
    expect(withOverlay(base, { gen: 3, hid: { 0: { sym: 'X', tf: 'D', ext: null } }, pinsOff: false }).syms[0]).toBe('A')
  })
})
