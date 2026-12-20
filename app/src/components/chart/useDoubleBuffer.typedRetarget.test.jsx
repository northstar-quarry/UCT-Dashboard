// ⭐ (lane C, typed Enter on a predicted cold ticker: the typed-pool measurement 2026-11-28, ab1: the data in memory at
// Enter, yet most presses refused 'shadow-other-row' — the hidden pane still on the list's row or another candidate)
// A TYPED NEXT SYMBOL RETARGETS THE HIDDEN PANE AT ONCE (useDoubleBuffer):
//   Y1 each keystroke's top candidate (publishTypedNext) moves the hidden pane in the publishing task: no frame waited
//      for (afterPaint), no transition a keystroke render abandons
//   Y2 a newer candidate replaces a stale one; Enter on the newest (its chart reported) flips
//   Y3 CONTROL: a list's rows still wait for the frame after the paint (afterPaint), as before
//   Y5 the retargeted layer's first pass is rendered in its own task (promptUntil) until its chart reports
//   Y6 the same candidate published again holds: no restart, Enter flips
//   Y4 the typed name cleared (a prefix that is no ticker): the hidden pane goes back to the list's row ahead
//   Y10 publishTypedNext names one symbol, never the centre
//   Y12 (2026-12-17) a DECIDED name's re-target renders in a microtask of the publishing task (flushSync); an undecided one
//       waits for React's scheduler (the CONTROL)
//   Y14 (2026-12-19) an undecided name told while the member's own device reads wait for their replies (lib/urgentReplies)
//       re-targets AFTER the replies, in a task of its own; a newer name replaces the waiting one (Y1: none waiting, at once)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true }))

const { useDoubleBuffer, RETARGET_PROMPT_MS, reportNamesRow, reportOfLeftRow, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const ur = await import('../../lib/urgentReplies')

const SYMS = ['AAA', 'BBB', 'NVDA', 'NVAX']
const keyOf = (sym) => chartKeyFor({ sym, resolvedTf: 'D', showExtended: false, replayCutoff: null, hasOverride: false })
const bars = {}
const settings = { look: 1 }
const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
let panes
const base = () => ({ eligible: true, sym: 'AAA', tf: 'D', settings, cutoff: null, scope: {}, member: {}, parentVis: null, panes: () => panes, layerEls: () => [] })
const report = (h, i, sym) => act(() => { h.result.current.reporters[i]({ sym, tf: 'D', ext: false, bars: bars[sym], cutoff: null }) })
const flushFrames = () => act(() => { for (const f of frames.splice(0)) f() })

beforeEach(() => {
  frames.length = 0
  for (const s of SYMS) bars[s] = Object.freeze([s])
  const byKey = new Map(SYMS.map((s) => [keyOf(s), s]))
  __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? bars[byKey.get(k)] : null))
  panes = [0, 1].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests()
  nf.publishScanNeighbors('AAA', ['BBB'], [])
})
afterEach(() => { nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null) })

async function ready() {
  const h = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
  report(h, 0, 'AAA')
  flushFrames()
  expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
  report(h, 1, 'BBB')
  return h
}

describe('useDoubleBuffer: a typed next symbol retargets at once', () => {
  it('Y1 a keystroke candidate moves the hidden pane in the publishing task, no frame waited for', async () => {
    const h = await ready()
    act(() => { nf.publishTypedNext('AAA', 'NVAX') })
    expect(frames).toHaveLength(0)
    expect(h.result.current.syms[1]).toBe('NVAX')
  })

  it('Y2 a newer candidate replaces the stale one; Enter on it (reported) flips', async () => {
    const h = await ready()
    act(() => { nf.publishTypedNext('AAA', 'NVAX') })
    act(() => { nf.publishTypedNext('AAA', 'NVDA') })
    expect(h.result.current.syms[1]).toBe('NVDA')
    report(h, 1, 'NVDA')
    h.rerender({ ...base(), sym: 'NVDA' })
    expect(h.result.current.front).toBe(1)
    expect(db.doubleBufferStats().flips).toBe(1)
  })

  it('Y3 CONTROL: a list publishing its rows still waits for the frame after the paint', async () => {
    const h = await ready()
    act(() => { nf.publishScanNeighbors('AAA', ['NVDA'], []) })
    expect(h.result.current.syms[1]).toBe('BBB')
    flushFrames()
    expect(h.result.current.syms[1]).toBe('NVDA')
  })

  it('Y5 the retargeted layer renders its first pass in its own task (promptUntil) until its chart reports', async () => {
    const h = await ready()
    act(() => { nf.publishTypedNext('AAA', 'NVDA') })
    const hid = h.result.current.handles[1]
    expect(hid.promptUntil).toBeGreaterThan(performance.now())
    // (2026-12-02) a cold row's bars land seconds after the re-target: the layer is still prompt then, until it reports
    expect(hid.promptUntil - performance.now(), 'still prompt 5 s after the re-target').toBeGreaterThan(5000)
    expect(RETARGET_PROMPT_MS).toBe(8000)
    // (review of #3727) a pass of the OLD row that reports after the re-target committed does not end the window
    report(h, 1, 'BBB')
    expect(hid.promptUntil, 'an old-row report leaves the layer prompt').toBeGreaterThan(performance.now())
    report(h, 1, 'NVDA')
    expect(hid.promptUntil, 'its own row ends it').toBe(0)
    expect(reportNamesRow({ sym: 'nvda', tf: 'D', ext: false }, { syms: ['AAA', 'NVDA'], tfs: ['D', 'D'], exts: [null, null] }, 1)).toBe(true)
    expect(reportNamesRow({ sym: 'NVDA', tf: '5', ext: false }, { syms: ['AAA', 'NVDA'], tfs: ['D', 'D'], exts: [null, null] }, 1), 'another timeframe').toBe(false)
    expect(reportNamesRow({ sym: 'NVDA', tf: 'D', ext: false, anchor: '2006-01-03|120' }, { syms: ['AAA', 'NVDA'], tfs: ['D', 'D'] }, 1), 'another date than the widget').toBe(false)
    expect(reportNamesRow({ sym: 'NVDA', tf: 'D', ext: false }, { syms: ['AAA', null], tfs: ['D', 'D'], exts: [null, null] }, 1), 'an empty layer').toBe(false)
  })

  it('Y5b a pass of the row the layer LEFT, reporting after the re-target committed, never replaces the report of the row it is set to', async () => {
    const h = await ready()
    act(() => { nf.publishTypedNext('AAA', 'NVDA') })
    expect(h.result.current.syms[1]).toBe('NVDA')
    report(h, 1, 'NVDA')
    // the old chart's split pass straddled the commit and reports BBB now: no hold is in force any more
    report(h, 1, 'BBB')
    h.rerender({ ...base(), sym: 'NVDA' })
    expect(db.doubleBufferStats().why, 'the layer still carries its own row and flips').toEqual({ flip: 1 })
    expect(h.result.current.front).toBe(1)
  })

  it('Y5c ...and arriving BEFORE the new row reported, it is not taken for a report either: the layer stays unreported, then its own report flips', async () => {
    const h = await ready()
    act(() => { nf.publishTypedNext('AAA', 'NVDA') })
    report(h, 1, 'BBB')
    const hid = h.result.current.handles[1]
    expect(hid.promptUntil, 'still waiting for its row, out of idle time').toBeGreaterThan(performance.now())
    report(h, 1, 'NVDA')
    h.rerender({ ...base(), sym: 'NVDA' })
    expect(db.doubleBufferStats().why).toEqual({ flip: 1 })
  })

  it('Y5d the pure halves: a report of the row a layer left; what the commit clears', () => {
    const left = { sym: 'BBB', tf: 'D', ext: null }
    const now = { syms: ['AAA', 'NVDA'], tfs: ['D', 'D'], exts: [null, null] }
    expect(reportOfLeftRow({ sym: 'bbb', tf: 'D', ext: false }, left, now, 1)).toBe(true)
    expect(reportOfLeftRow({ sym: 'NVDA', tf: 'D', ext: false }, left, now, 1), 'its own row').toBe(false)
    expect(reportOfLeftRow({ sym: 'BBB', tf: 'D', ext: false }, null, now, 1), 'CONTROL: nothing left').toBe(false)
    // the same symbol at the timeframe it left (a timeframe layer)
    expect(reportOfLeftRow({ sym: 'AAA', tf: '5', ext: false }, { sym: 'AAA', tf: '5', ext: null }, { syms: ['AAA', 'AAA'], tfs: ['D', '60'], exts: [null, null] }, 1)).toBe(true)
    // set BACK to the row it left: that row's report is its own again
    expect(reportOfLeftRow({ sym: 'BBB', tf: 'D', ext: false }, left, { syms: ['AAA', 'BBB'], tfs: ['D', 'D'], exts: [null, null] }, 1)).toBe(false)
    // a chart that reports another timeframe than the code it was set to is NOT a report of the left row
    expect(reportOfLeftRow({ sym: 'NVDA', tf: 'M', ext: false }, left, now, 1)).toBe(false)
    expect(reportNamesRow({ sym: 'NVDA', tf: 'M', ext: false }, now, 1, null, true), '(Edge A) the symbol moved: any timeframe names it').toBe(true)
    expect(reportNamesRow({ sym: 'NVDA', tf: 'M', ext: false }, now, 1), 'CONTROL').toBe(false)
    // (merged with the date layer, #3722 F1) a layer following the widget re-targeted by a DATE alone left the same symbol
    // and timeframe: its pass at the widget's date is its own report; the old chart's pass at the date it left is not
    const dated = { syms: ['AAA', 'NVDA'], tfs: ['D', 'D'], exts: [null, null], anchs: [null, null] }
    const leftD = { sym: 'NVDA', tf: 'D', ext: null }
    expect(reportOfLeftRow({ sym: 'NVDA', tf: 'D', ext: false, anchor: '2006-06-01|120' }, leftD, dated, 1, '2006-06-01|120'), 'its pass at the widget date').toBe(false)
    expect(reportOfLeftRow({ sym: 'NVDA', tf: 'D', ext: false, anchor: '2006-01-03|120' }, leftD, dated, 1, '2006-06-01|120'), 'the pass at the date it left').toBe(true)
    // the commit (source, comments stripped, with a control): a report that does not name the new row goes, and the
    // window is stamped again
    const js = fs.readFileSync(path.resolve(import.meta.dirname, 'useDoubleBuffer.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    expect(js.match(/if \(rep && !reportNamesRow\(rep, buf, i, anchorRef\.current, symMoved\)\) \{ reportsRef\.current\[i\] = null; timesRef\.current\.report\[i\] = null \}/g)).toHaveLength(1)
    expect(js.match(/if \(!reportsRef\.current\[i\]\) handles\[i\]\.promptUntil = _now\(\) \+ RETARGET_PROMPT_MS/g)).toHaveLength(1)
    expect(js.match(/if \(i !== bufRef\.current\.front && reportOfLeftRow\(r, leftRowRef\.current\[i\], bufRef\.current, i, anchorRef\.current\)\) return/g)).toHaveLength(1)
    expect(js.match(/export function reportOfLeftRow\(/g), 'CONTROL').toHaveLength(1)
  })

  it('Y6 the same candidate published again does not restart the hidden chart', async () => {
    const h = await ready()
    act(() => { nf.publishTypedNext('AAA', 'NVDA') })
    report(h, 1, 'NVDA')
    const before = db.doubleBufferStats().retargets
    act(() => { nf.publishTypedNext('AAA', 'NVDA') })
    expect(db.doubleBufferStats().retargets).toBe(before)
    h.rerender({ ...base(), sym: 'NVDA' })
    expect(h.result.current.front).toBe(1)
  })

  it('Y10 publishTypedNext: one symbol, never the centre; null clears it', () => {
    nf.publishTypedNext('AAA', 'nvda')
    expect(nf.typedNextFor('AAA')).toBe('NVDA')
    expect(nf.scanNeighborsFor('AAA')[0]).toBe('NVDA')
    nf.publishTypedNext('AAA', 'NVAX')
    expect(nf.typedNextFor('AAA')).toBe('NVAX')
    expect(nf.scanNeighborsFor('AAA')).not.toContain('NVDA')
    nf.publishTypedNext('AAA', 'aaa')
    expect(nf.typedNextFor('AAA')).toBe(null)
    nf.publishTypedNext('AAA', 'NVDA')
    nf.publishTypedNext('AAA', null)
    expect(nf.typedNextFor('AAA')).toBe(null)
    expect(nf.scanNeighborsFor('AAA')).not.toContain('NVDA')
  })

  it('Y11 (re-check of #3723) Enter chose the typed symbol, the hand-off shows it 250 ms later: the name left standing still FLIPS; CONTROL withdrawn at the close, it is a normal switch', async () => {
    const run = async (withdraw) => {
      db.__resetDoubleBufferStatsForTests()
      const h = await ready()
      act(() => { nf.publishTypedNext('AAA', 'NVDA') })
      const i = h.result.current.syms.findIndex((s, k) => k !== h.result.current.front && s === 'NVDA')
      expect(i, 'NON-VACUITY: a hidden layer holds the typed symbol').toBeGreaterThan(0)
      report(h, i, 'NVDA')
      // the close: a selection leaves the name; a withdraw clears it. Then the paint, the quiet wait, the re-plan
      if (withdraw) act(() => { nf.publishTypedNext('AAA', null) })
      flushFrames()
      await act(async () => { await new Promise((r) => setTimeout(r, 250)) })
      flushFrames()
      h.rerender({ ...base(), sym: 'NVDA' })
      const out = { front: h.result.current.front, i, flips: db.doubleBufferStats().flips }
      h.unmount()
      nf.publishTypedNext('AAA', null)
      return out
    }
    const kept = await run(false)
    expect(kept.flips, 'the columns landed at 250 ms: still a flip').toBe(1)
    expect(kept.front).toBe(kept.i)
    const gone = await run(true)
    expect(gone.flips, 'CONTROL: withdrawn, the layer was moved away').toBe(0)
  })

  it('Y4 the typed name cleared: back to the list row ahead (after the frame)', async () => {
    const h = await ready()
    act(() => { nf.publishTypedNext('AAA', 'NVAX') })
    act(() => { nf.publishTypedNext('AAA', null) })
    flushFrames()
    expect(h.result.current.syms[1]).toBe('BBB')
  })

  // ⭐ (2026-12-17, the slow-PC typed sweeps) A DECIDED typed name (typedLocal typedDecided) aims its layer for a busy page too
  // (`typedAimUntil`, boardVisibility B13); an undecided one does not (CONTROL). And the re-target's record carries the clocks
  // the rig reads against Enter: `at` (issued, the page's event clock), `toPass` and `hostHeld` (StockChart, notePass).
  // Mutation proof (remote runs): the `markTypedAim()` call removed -> Y11 red.
  it('Y11 a decided typed name aims the hidden layer for a busy page; CONTROL: an undecided one does not', async () => {
    const h = await ready()
    act(() => { nf.publishTypedNext('AAA', 'NVAX') })
    expect(h.result.current.syms[1]).toBe('NVAX')
    expect(nf.typedNextDecided('AAA')).toBe(false)
    expect(h.result.current.handles[1].typedAimUntil ?? 0, 'CONTROL: an undecided name').toBeLessThanOrEqual(performance.now())
    // (a decided name's re-target renders in a microtask of the publishing task: Y12)
    await act(async () => { nf.publishTypedNext('AAA', 'NVDA', { decided: true }) })
    expect(h.result.current.syms[1]).toBe('NVDA')
    expect(nf.typedNextDecided('AAA')).toBe(true)
    expect(h.result.current.handles[1].typedAimUntil, 'aimed for a busy page').toBeGreaterThan(performance.now())
    // the record of that re-target: issued at the page's clock, its first pass and a held report stamped on it
    const rec = db.doubleBufferStats().retargetLog.at(-1)
    expect(rec.sym).toBe('NVDA')
    expect(Number.isFinite(rec.at)).toBe(true)
    expect(rec.toPass ?? null).toBe(null)
    window.__uctDoubleBuffer.notePass('nvda', 'D', true)
    expect(rec.toPass).toBeGreaterThanOrEqual(0)
    expect(rec.hostHeld).toBe(1)
    window.__uctDoubleBuffer.notePass('NVDA', '5')
    expect(rec.hostHeld, 'another timeframe is another row').toBe(1)
  })

  // ⭐ (2026-12-18, the slow-PC rig: a rest-named row reported 217 ms p50 after its re-target) a name a list ROW published (a resting
  // mouse, a press: Watchlists nameRowNext `row`) aims its layer `rowAimUntil` (StockChart: its pass is not split); a name the
  // search published does not (CONTROL), decided or not. Mutation proof: the `markRowAim()` call removed -> Y13 red.
  it('Y13 a row-named next symbol aims the hidden layer (rowAimUntil); CONTROL: a typed name, decided or not, does not', async () => {
    const h = await ready()
    await act(async () => { nf.publishTypedNext('AAA', 'NVDA', { decided: true }) })
    expect(h.result.current.syms[1], 'NON-VACUITY: re-targeted').toBe('NVDA')
    expect(nf.typedNextFromRow('AAA')).toBe(false)
    expect(h.result.current.handles[1].rowAimUntil ?? 0, 'CONTROL: a typed name').toBeLessThanOrEqual(performance.now())
    const typedAim = h.result.current.handles[1].typedAimUntil
    act(() => { nf.publishTypedNext('AAA', 'NVAX', { row: true }) })
    expect(h.result.current.syms[1]).toBe('NVAX')
    expect(nf.typedNextFromRow('AAA')).toBe(true)
    expect(nf.typedNextDecided('AAA'), 'a row name is not a decided typed one').toBe(false)
    expect(h.result.current.handles[1].rowAimUntil, 'aimed').toBeGreaterThan(performance.now())
    expect(h.result.current.handles[1].typedAimUntil, 'the busy-page aim is not moved by a row name').toBe(typedAim)
  })

  // ⚡ (2026-12-17, the slow-PC typed sweeps: a decided name's re-target waited 20-70 ms for React's scheduler, and its layer then
  // drew p50 15 ms before Enter) A DECIDED name's re-target is rendered at once, in a microtask of the publishing task
  // (flushSync), never left to React's scheduler; an undecided one (the CONTROL) still is. Outside act(): React's own
  // scheduling decides when an update renders here, as on the page.
  it('Y12 a decided name re-targets in a microtask of the publishing task (flushSync); CONTROL: an undecided one waits for React\'s scheduler', async () => {
    const h = await ready()
    const was = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = false
    try {
      nf.publishTypedNext('AAA', 'NVAX')
      await Promise.resolve(); await Promise.resolve()
      const undecidedAtOnce = h.result.current.syms[1]
      await new Promise((r) => setTimeout(r, 30))
      expect(h.result.current.syms[1], 'NON-VACUITY: the undecided name re-targets once React runs').toBe('NVAX')
      expect(undecidedAtOnce, 'CONTROL: an undecided name rendered before React\'s scheduler ran (the probe cannot tell)').toBe('BBB')
      nf.publishTypedNext('AAA', 'NVDA', { decided: true })
      await Promise.resolve(); await Promise.resolve()
      expect(h.result.current.syms[1], 'a decided name\'s re-target was left to React\'s scheduler').toBe('NVDA')
    } finally { globalThis.IS_REACT_ACT_ENVIRONMENT = was }
  })
  it('Y14 an undecided name told while an urgent reply waits re-targets after it, in its own task; a newer name replaces it', async () => {
    const h = await ready()
    ur._resetUrgentReplies()
    const release = ur.urgentReplySent()
    try {
      act(() => { nf.publishTypedNext('AAA', 'NVAX') })
      expect(h.result.current.syms[1], 'held behind the reply').toBe('BBB')
      act(() => { nf.publishTypedNext('AAA', 'NVDA') })
      expect(h.result.current.syms[1]).toBe('BBB')
      act(() => { release() })
      expect(h.result.current.syms[1], 'not in the reply\'s own task').toBe('BBB')
      await act(async () => { await new Promise((res) => setTimeout(res, 5)) })
      expect(h.result.current.syms[1], 'the newest name, after the reply').toBe('NVDA')
      const issued = db.doubleBufferStats().retargetLog.filter((x) => x.sym === 'NVAX').length
      expect(issued, 'the replaced name was never re-targeted').toBe(0)
    } finally { release(); ur._resetUrgentReplies() }
  })
})
