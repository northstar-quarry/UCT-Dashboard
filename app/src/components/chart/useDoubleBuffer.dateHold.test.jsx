// ⛔ (review of #3722 at 605546dbe7) A RE-TARGET BY A DATE ALONE, at the hook, with the real reporter.
// After a date flip every other layer is held at the date it drew at (ANCHOR_PRESENT, or D0), and the planner re-targets
// each to the SAME symbol and timeframe at the widget's date. The old chart's late pass at the old date names that symbol
// and timeframe: it must neither end the hold, nor release the page's re-target lane, nor end the layer's prompt window,
// while the re-target is pending (the pass straddles the transition) nor after it committed.
//   H1 present -> Go: the old pass at the present, pending and after the commit; then the pass at the date settles it all
//   H2 D0 -> Go D1: the same with the old pass at D0
//   H3 the press made after the old pass is refused 'shadow-unreported' (the hold kept it out), never 'anchor'
//   H4 a dated re-target of the same row (the old front, held at the present, to the date being typed): the old pass keeps
//      the hold and the lane; the pass at the typed date, still pending, is the layer's report and settles the lane
//   F2a Latest while the re-targets are pending: the rows keep (or get back) their reports, and flip
//   F2b D0 -> Go D1 -> Go D0: the layers held at D0 follow the widget again, and flip
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const frames = vi.hoisted(() => [])
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { frames.push(fn); return () => { const i = frames.indexOf(fn); if (i >= 0) frames.splice(i, 1); return true } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true, historyComplete: () => false }))

const { useDoubleBuffer, anchorOfKey, anchFollowing, withOverlay, overlayWrite, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { __resetTfHabitForTests } = await import('./tfHabit')
const bv = await import('./boardVisibility')

const KEY = '2026-10-15|160'
const D0 = '2026-09-01|160'
const KEY2 = '2026-08-03|160'
const keyOf = (sym, tf) => chartKeyFor({ sym, resolvedTf: tf, showExtended: false, replayCutoff: null, hasOverride: false })
const bars = new Map()
const fresh = (sym, tf) => { const b = Object.freeze([sym, tf, Math.random()]); bars.set(keyOf(sym, tf), b); return b }
const S0 = Object.freeze({ look: 1 })
const meta = (over = {}) => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000, rows: 5000, ...over })
const dated = (key) => { const a = anchorOfKey(key); return meta({ frame: { fromRight: 400 + a.width, toRight: 400, locked: false }, anchor: a, anchorFrame: { fromRight: 400 + a.width, toRight: 400 }, anchorEarliest: false }) }
const metaAt = (anchor) => (anchor ? dated(anchor) : meta())
let panes
let props
const base = (over = {}) => ({ eligible: true, sym: 'AAA', tf: 'D', tfBar: ['D'], layers: 4, settings: S0, ext: false, canvas: S0, cutoff: null, anchor: null, dateDraft: null, scope: {}, member: {}, parentVis: null, panes: () => panes, layerEls: () => [], ...over })
const mount = (over = {}) => { props = base(over); return renderHook((p) => useDoubleBuffer(p), { initialProps: props }) }
const rerender = (h, over) => { props = { ...props, ...over }; h.rerender(props) }
/** the date layer `i`'s chart draws at: forced, else the widget's */
const anchorOfLayer = (r, i) => { const v = r.anchs?.[i] ?? null; return v == null ? props.anchor : v === db.ANCHOR_PRESENT ? null : v }
const pass = (sym, anchor) => ({ sym, tf: 'D', ext: false, bars: bars.get(keyOf(sym, 'D')), cutoff: null, anchor })
const reportLayer = (h, i) => act(() => {
  const r = h.result.current
  if (!r.syms[i]) return
  const anchor = anchorOfLayer(r, i)
  panes[i].m = metaAt(anchor)
  r.reporters[i](pass(r.syms[i], anchor))
})
const reportAll = (h) => { for (let i = 0; i < props.layers; i++) reportLayer(h, i) }
const runFrames = () => { for (let k = 0; k < 10 && frames.length; k++) for (const f of frames.splice(0)) f() }
const flush = () => act(() => { runFrames() })
const idle = async (ms = 2500) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const settle = async (h) => { for (let k = 0; k < 5; k++) { flush(); reportAll(h); await idle() } flush(); reportAll(h) }
const lane = () => db.retargetLaneState().busy
const why = (w) => db.doubleBufferStats().why[w] || 0

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', undefined)
  frames.length = 0
  bars.clear()
  for (const s of ['AAA', 'BBB', 'ZZZ']) fresh(s, 'D')
  __setDoubleBufferBarsSourceForTests((k) => bars.get(k) ?? null)
  panes = [0, 1, 2, 3].map(() => { const p = { m: meta(), focus: () => {} }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests()
  db.__setDoubleBufferForTests(true)
  db.__setFourthLayerForTests(true)
  db.__setExtFlipForTests(false)
  db.__setDateLayerForTests(true)
  __resetTfHabitForTests()
  bv.__resetKeptCatchUpForTests()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null); db.__setExtFlipForTests(null); db.__setDateLayerForTests(null); db.__setFourthLayerForTests(null); db.__setDoubleBufferForTests(null) })

/** at `at` (null: the present), the date KEY typed and prepared, then Go: the date flip. Nothing after the paint has run. */
async function flipped(at) {
  nf.publishScanNeighbors('AAA', ['BBB'], ['ZZZ'])
  const h = mount({ anchor: at })
  await settle(h)
  rerender(h, { dateDraft: KEY })
  await settle(h)
  const i = h.result.current.anchs.findIndex((v, j) => j !== h.result.current.front && v === KEY)
  expect(i, 'NON-VACUITY: a layer was prepared at the date').toBeGreaterThan(0)
  rerender(h, { anchor: KEY, dateDraft: null })
  const r = h.result.current
  expect(r.front, 'NON-VACUITY: Go flipped to the date layer').toBe(i)
  const held = at ?? db.ANCHOR_PRESENT
  expect(r.anchs.filter((v, j) => j !== i), 'NON-VACUITY: the others are held at the date they drew at').toEqual([held, held, held])
  expect(lane(), 'NON-VACUITY: the lane is free').toBe(null)
  return { h, i }
}
/** the frame after the paint: the planner issues ONE re-target; returns its layer (its prompt window opened) */
function issue(h) {
  const before = h.result.current.handles.map((x) => x.promptUntil)
  runFrames()
  const k = h.result.current.handles.findIndex((x, j) => j !== h.result.current.front && !before[j] && x.promptUntil > 0)
  expect(k, 'NON-VACUITY: a re-target was issued').toBeGreaterThanOrEqual(0)
  expect(lane(), 'NON-VACUITY: it holds the lane').not.toBe(null)
  return k
}

describe.each([
  ['H1 present -> Go', null],
  ['H2 D0 -> Go', D0],
])('%s: a re-target by the date alone', (name, at) => {
  it('the old chart\'s pass at the old date, pending and after the commit, ends nothing; the pass at the date ends it all, and the row flips', async () => {
    const { h } = await flipped(at)
    let k = -1
    let row = null
    act(() => {
      k = issue(h)
      row = h.result.current.syms[k]
      h.result.current.reporters[k](pass(row, at))   // straddles the transition: the re-target is still pending
      expect(lane(), 'pending: the lane is still the re-target\'s').not.toBe(null)
      expect(h.result.current.handles[k].promptUntil, 'pending: the layer is still prompt').toBeGreaterThan(0)
    })
    const r = h.result.current
    expect(r.syms[k], 'NON-VACUITY: the same row').toBe(row)
    expect(r.anchs[k], 'NON-VACUITY: it follows the widget now (a date-only re-target)').toBe(null)
    act(() => { h.result.current.reporters[k](pass(row, at)) })
    expect(lane(), 'committed: the old pass does not release the lane').not.toBe(null)
    expect(h.result.current.handles[k].promptUntil, 'committed: nor end the prompt window').toBeGreaterThan(0)
    act(() => { panes[k].m = dated(KEY); h.result.current.reporters[k](pass(row, KEY)) })
    expect(lane(), 'the pass at the date settles the lane').toBe(null)
    expect(h.result.current.handles[k].promptUntil).toBe(0)
    rerender(h, { sym: row })
    expect(h.result.current.front, 'the row flips').toBe(k)
  })

  it('H3 the press made after the old pass is refused as unreported (the hold kept it out), never as drawn at another date', async () => {
    const { h, i } = await flipped(at)
    let k = -1
    act(() => { k = issue(h); h.result.current.reporters[k](pass(h.result.current.syms[k], at)) })
    const row = h.result.current.syms[k]
    rerender(h, { sym: row })
    expect(h.result.current.front, 'no flip').not.toBe(k)
    expect(h.result.current.front).toBe(i)
    expect(why('anchor'), "the old pass was never the layer's report").toBe(0)
    expect(why('shadow-unreported')).toBe(1)
  })
})

describe('H4 a dated re-target of the same row', () => {
  it('the old front, held at the present, re-targeted to the date typed: the old pass keeps hold and lane; the typed date\'s pass is its report', async () => {
    const { h, i } = await flipped(null)
    await settle(h)   // the rows are re-targeted to the date Go set: only the old front stays held at the present
    const r0 = h.result.current
    const o = r0.anchs.findIndex((v, j) => j !== i && v === db.ANCHOR_PRESENT)
    expect(o, 'NON-VACUITY: the old front is still held at the present').toBeGreaterThanOrEqual(0)
    expect(r0.syms[o]).toBe('AAA')
    expect(lane()).toBe(null)
    rerender(h, { dateDraft: KEY2 })
    act(() => {
      const k = issue(h)
      expect(k, 'NON-VACUITY: the old front takes the typed date').toBe(o)
      h.result.current.reporters[o](pass('AAA', null))
      expect(lane(), 'the old pass at the present does not release the lane').not.toBe(null)
      expect(h.result.current.handles[o].promptUntil).toBeGreaterThan(0)
      panes[o].m = dated(KEY2)
      h.result.current.reporters[o](pass('AAA', KEY2))
      expect(lane(), 'the pass at the typed date settles it').toBe(null)
    })
    expect(h.result.current.anchs[o]).toBe(KEY2)
    rerender(h, { anchor: KEY2, dateDraft: null })
    expect(h.result.current.front, 'Go at the typed date flips to it: the pass at that date is its report').toBe(o)
  })
})

describe('F2 a layer forced to the date the widget is at follows the widget', () => {
  it('F2a Latest while the re-targets are pending: the issued row gets its report back, and flips', async () => {
    const { h, i } = await flipped(null)
    let k = -1
    act(() => {
      k = issue(h)
      rerender(h, { anchor: null })   // Latest, before the re-target's transition commits
    })
    const r = h.result.current
    expect(r.front, 'Latest is no date press').toBe(i)
    expect(r.anchs, 'every layer follows the widget (the present)').toEqual([null, null, null, null])
    flush(); await idle(50); flush()
    reportLayer(h, i)   // the front, re-rendered at the present
    const row = h.result.current.syms[k]
    rerender(h, { sym: row })
    expect(h.result.current.front, 'the issued row flips').toBe(k)
  })

  it('F2a a row not yet re-targeted keeps its report through Latest, and flips', async () => {
    const { h, i } = await flipped(null)
    rerender(h, { anchor: null })
    expect(h.result.current.anchs).toEqual([null, null, null, null])
    reportLayer(h, i)
    const r = h.result.current
    const k = r.syms.findIndex((s, j) => j !== r.front && s === 'ZZZ')
    expect(k).toBeGreaterThanOrEqual(0)
    rerender(h, { sym: 'ZZZ' })
    expect(h.result.current.front).toBe(k)
  })

  it('F2b D0 -> Go D1 -> Go D0: the layers held at D0 follow the widget again, and flip', async () => {
    const { h, i } = await flipped(D0)
    rerender(h, { anchor: D0 })   // Go back: the old front holds the row at D0
    const r = h.result.current
    expect(r.front, 'NON-VACUITY: a date flip back to the old front').not.toBe(i)
    expect(r.anchs[i], 'the layer Go left keeps the date it drew at').toBe(KEY)
    expect(r.anchs.filter((v, j) => j !== i), 'the layers held at D0 follow the widget').toEqual([null, null, null])
    reportLayer(h, r.front)
    const k = r.syms.findIndex((s, j) => j !== r.front && s === 'BBB')
    rerender(h, { sym: 'BBB' })
    expect(h.result.current.front).toBe(k)
  })
})

describe('F2 the pure half: anchFollowing, and the overlay read through it', () => {
  it("a forced date equal to the widget's (ANCHOR_PRESENT at the present) reads as following; any other is kept", () => {
    expect(anchFollowing(KEY, KEY)).toBe(null)
    expect(anchFollowing(db.ANCHOR_PRESENT, null)).toBe(null)
    expect(anchFollowing(db.ANCHOR_PRESENT, KEY)).toBe(db.ANCHOR_PRESENT)
    expect(anchFollowing(D0, KEY)).toBe(D0)
    expect(anchFollowing(null, KEY)).toBe(null)
  })
  it('an overlay that forced a layer to the date the press state is at reads as following it', () => {
    const b = { front: 0, syms: ['AAA', 'BBB', 'AAA', 'ZZZ'], tfs: ['D', 'D', 'D', 'D'], exts: [null, null, null, null], anchs: [null, null, null, null], anch: KEY, pins: [false, false, false, false], gen: 2 }
    const o = overlayWrite({ ...b, anch: null }, (x) => ({ ...x, anchs: [null, D0, KEY, null] }))({ gen: -1, hid: null, pinsOff: false })
    expect(withOverlay({ ...b, anch: null }, o).anchs, 'NON-VACUITY: planned at the present, both dates are forced').toEqual([null, D0, KEY, null])
    expect(withOverlay(b, o).anchs, 'read under a press at KEY').toEqual([null, D0, null, null])
  })
})

// ⛔ (review of #3722, F5) the date a layer's report names is the COMMITTED one: written in a layout effect (the commit),
// never read off anchorCfgRef, which a render React discards may have written. (Source rail: StockChart cannot be mounted
// here; the hook's half of the contract is railed above.)
describe('F5 the report names the committed date', () => {
  it('StockChart builds the layer report from reportAnchorRef, written only in a layout effect', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const src = readFileSync(resolve(process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    const at = src.indexOf('const _reportLayer')
    expect(at, 'NON-VACUITY: the report builder').toBeGreaterThan(0)
    const body = src.slice(at, src.indexOf('layerPaint(report)', at))
    expect(body).toContain('anchor: reportAnchorRef.current')
    expect(body).not.toMatch(/anchorCfgRef/)
    const writes = src.match(/reportAnchorRef\.current\s*=(?!=)/g) || []
    expect(writes.length, 'one writer').toBe(1)
    expect(src).toMatch(/useLayoutEffect\(\(\) => \{ reportAnchorRef\.current = /)
  })
})
