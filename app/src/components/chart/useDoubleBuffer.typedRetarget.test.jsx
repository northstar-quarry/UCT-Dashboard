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
//   Y12/Y13 three layers (the default since the fourth is opt-in): the top typed name only; Enter on the second is a
//      plain switch, never a flip, never an error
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
    expect(reportNamesRow({ sym: 'NVDA', tf: 'D', ext: false }, { syms: ['AAA', 'NVDA'], tfs: ['D', 'D'], exts: [null, true] }, 1), 'another session than the forced one').toBe(false)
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
    // (dateHold H4) the row left AT THE PRESENT, re-targeted to a date not yet committed (the layer still forced to the
    // present): the new chart's pass at the typed date is not of the row left; the old chart's pass at the present is
    const atPresent = { syms: ['AAA', 'NVDA'], tfs: ['D', 'D'], exts: [null, null], anchs: [null, db.ANCHOR_PRESENT] }
    const leftP = { sym: 'NVDA', tf: 'D', ext: null, anchor: null }
    expect(reportOfLeftRow({ sym: 'NVDA', tf: 'D', ext: false, anchor: '2007-02-01|60' }, leftP, atPresent, 1), 'the pass at the typed date').toBe(false)
    expect(reportOfLeftRow({ sym: 'NVDA', tf: 'D', ext: false, anchor: '2007-02-01|60' }, { ...leftP, anchor: '2007-02-01|60' }, atPresent, 1), 'CONTROL: left at that date').toBe(true)
    // the commit (source, comments stripped, with a control): a report that does not name the new row goes, and the
    // window is stamped again
    const js = fs.readFileSync(path.resolve(import.meta.dirname, 'useDoubleBuffer.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    expect(js.match(/if \(rep && !reportNamesRow\(rep, buf, i, buf\.anch \?\? null, symMoved\)\) \{ reportsRef\.current\[i\] = null; timesRef\.current\.report\[i\] = null \}/g)).toHaveLength(1)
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

  // ⭐ (2026-12-02, typed top-2) FOUR LAYERS: the search's two candidates. The top one at once, in the publishing task; the
  // second through the ordinary lane (after the paint, input-quiet), never in a keystroke's task.
  const four = async () => {
    panes = [0, 1, 2, 3].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
    const h = renderHook((p) => useDoubleBuffer(p), { initialProps: { ...base(), layers: 4 } })
    report(h, 0, 'AAA')
    flushFrames()
    report(h, h.result.current.syms.indexOf('BBB'), 'BBB')
    flushFrames()
    return h
  }
  const hid = (h) => h.result.current.syms.filter((s, i) => i !== h.result.current.front && s)
  it('Y7 four layers: the top candidate moves a layer at once, the second only after the paint; Enter on either flips', async () => {
    const h = await four()
    act(() => { nf.publishTypedNext('AAA', ['NVDA', 'NVAX']) })
    expect(hid(h), 'the top one, in the publishing task').toContain('NVDA')
    expect(hid(h), 'the second one never in that task').not.toContain('NVAX')
    report(h, h.result.current.syms.indexOf('NVDA'), 'NVDA')
    expect(hid(h), 'its report asks for the next, which waits for the paint').not.toContain('NVAX')
    flushFrames()
    expect(hid(h)).toContain('NVAX')
    expect(hid(h), 'the top one keeps its layer').toContain('NVDA')
    report(h, h.result.current.syms.indexOf('NVAX'), 'NVAX')
    const i = h.result.current.syms.indexOf('NVAX')
    h.rerender({ ...base(), layers: 4, sym: 'NVAX' })
    expect(h.result.current.front).toBe(i)
    expect(db.doubleBufferStats().flips).toBe(1)
  })
  it('Y8 four layers, the top one held already and a second one named: nothing in the task, the second after the paint', async () => {
    const h = await four()
    act(() => { nf.publishTypedNext('AAA', 'NVDA') })
    report(h, h.result.current.syms.indexOf('NVDA'), 'NVDA')
    flushFrames()
    const before = h.result.current.syms.slice()
    act(() => { nf.publishTypedNext('AAA', ['NVDA', 'NVAX']) })
    expect(h.result.current.syms, 'not in the publishing task').toEqual(before)
    flushFrames()
    expect(hid(h)).toContain('NVAX')
    expect(hid(h)).toContain('NVDA')
  })
  // ⛔ (2026-12-02, the fourth layer is opt-in: rig bisect 46967272445) THREE LAYERS IS THE DEFAULT, and typed top-2 must
  // degrade to the top candidate there: two hidden panes hold the top name and the list's row, never the second name,
  // and Enter on the second is a plain switch (never a flip to a layer drawn on another row), with no error.
  const three = async () => {
    panes = [0, 1, 2].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
    const h = renderHook((p) => useDoubleBuffer(p), { initialProps: { ...base(), layers: 3 } })
    report(h, 0, 'AAA')
    flushFrames()
    report(h, h.result.current.syms.indexOf('BBB'), 'BBB')
    flushFrames()
    return h
  }
  it('Y12 three layers (the default): a pair names the top candidate only; Enter on it flips', async () => {
    const h = await three()
    act(() => { nf.publishTypedNext('AAA', ['NVDA', 'NVAX']) })
    expect(hid(h), 'the top one, in the publishing task').toContain('NVDA')
    report(h, h.result.current.syms.indexOf('NVDA'), 'NVDA')
    flushFrames(); flushFrames()
    expect(hid(h), 'the second name never takes a layer').not.toContain('NVAX')
    expect(hid(h), 'the other hidden layer keeps the list row').toContain('BBB')
    const i = h.result.current.syms.indexOf('NVDA')
    h.rerender({ ...base(), layers: 3, sym: 'NVDA' })
    expect(h.result.current.front).toBe(i)
    expect(db.doubleBufferStats().flips).toBe(1)
  })
  it('Y13 three layers: Enter on the SECOND candidate is a plain switch, never a flip and never an error', async () => {
    const h = await three()
    act(() => { nf.publishTypedNext('AAA', ['NVDA', 'NVAX']) })
    report(h, h.result.current.syms.indexOf('NVDA'), 'NVDA')
    flushFrames(); flushFrames()
    const front0 = h.result.current.front
    expect(() => h.rerender({ ...base(), layers: 3, sym: 'NVAX' })).not.toThrow()
    expect(db.doubleBufferStats().flips, 'no layer held NVAX: no flip').toBe(0)
    expect(h.result.current.front, 'the front layer takes the switch').toBe(front0)
    expect(h.result.current.syms[front0]).toBe('NVAX')
  })
  it('Y9 two layers: a pair names one typed symbol, as before', async () => {
    const h = await ready()
    act(() => { nf.publishTypedNext('AAA', ['NVDA', 'NVAX']) })
    expect(h.result.current.syms[1]).toBe('NVDA')
    report(h, 1, 'NVDA')
    flushFrames()
    expect(h.result.current.syms[1]).toBe('NVDA')
    expect(nf.scanNeighborsFor('AAA'), 'every other reader sees one typed name').toEqual(['NVDA', 'BBB'])
    expect(nf.scanNeighborsFor('AAA', 2)).toEqual(['NVDA', 'NVAX', 'BBB'])
    // two hidden layers (three-layer widgets): one typed name, then the list's row; three: both typed names lead
    expect(db.shadowTargetsFor('AAA', 'D', [], 2).map((t) => t.sym)).toEqual(['NVDA', 'BBB'])
    expect(db.shadowTargetsFor('AAA', 'D', [], 3).map((t) => t.sym)).toEqual(['NVDA', 'NVAX', 'BBB'])
  })
  it('Y10 publishTypedNext: the pair is two distinct symbols, never the centre, never a third; a string is the old form', () => {
    nf.publishTypedNext('AAA', ['nvda', 'NVDA', 'aaa', 'NVAX', 'BBB'])
    expect(nf.typedNextFor('AAA')).toBe('NVDA')
    expect(nf.scanNeighborsFor('AAA', 2).slice(0, 2)).toEqual(['NVDA', 'NVAX'])
    nf.publishTypedNext('AAA', 'NVAX')
    expect(nf.typedNextFor('AAA')).toBe('NVAX')
    expect(nf.scanNeighborsFor('AAA', 2)).not.toContain('NVDA')
    nf.publishTypedNext('AAA', ['AAA'])
    expect(nf.typedNextFor('AAA')).toBe(null)
    nf.publishTypedNext('AAA', ['NVDA', 'NVAX'])
    nf.publishTypedNext('AAA', null)
    expect(nf.typedNextFor('AAA')).toBe(null)
    expect(nf.scanNeighborsFor('AAA', 2)).not.toContain('NVDA')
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
})
