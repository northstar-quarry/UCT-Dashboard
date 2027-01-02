// The double-buffered next row, the widget's two layers (chart/useDoubleBuffer.js, 2026-11-27; review of #2922):
//   H1 after the front shows a symbol, the hidden layer is set (in idle time) to the row ahead
//   H2 THE FLIP: a press to that row, the shadow's chart having REPORTED it, swaps the layers' roles (no layer's symbol
//      changes), the handles follow (the shown one visible, the other hidden), the paint is recorded as a 'flip'
//   H3 STALE REFUSED (F3): the store's bars for the row moved on since the shadow's chart reported -> the normal switch;
//      once the shadow's chart reports the new bars (its current feed re-rendered it), a press flips
//   H4 FALLBACK: a press to any other row is the normal switch of the front, exactly as before
//   H5 a widget the board cannot give a shadow (its budget taken) never flips
//   H6 (F2) the board hidden: the shown layer is hidden through the nesting, the widget gives its shadow back and drops
//      the hidden pane; the board shown again: the shadow comes back. The budget is the board SLOT's.
//   H7 (F1) the views: a zoomed front refuses the flip; the shadow mirrors the front's span in idle time, then a press flips
//   H8 (F5) focus inside the old front moves to the new front at the flip (H8c: after the commit, in its task)
//   H9 (owner, 2026-11-27; it was F6's "no flip in replay") change-date mode: at a 2006 cutoff a press flips when the
//      hidden chart reported that cutoff; a hidden chart of another cutoff refuses
//   H10 (live dry run) right after a flip, and at mount, the hidden pane takes the row ahead with no idle time
//   H11 each decision is logged with the time since the hidden pane was set and since its chart reported
//   H12 / H13 (typed-Enter dry run) only the width must match (each chart pins its own symbol's right edge); a typed ticker
//      named next by the pane (publishTypedNext) is the hidden pane's row, and Enter flips
//   H14 (review of #2932) focusFront() focuses the pane shown NOW (a typed Enter's refocus, from the old front, lands there)
//   H15 (review of #2932) a hidden chart of the same width, more than half a bar off its own pin, is re-pinned
//   H16 (owner, 2026-11-27) zoomed out 2014-2026 (a view lock): the hidden chart is given the front's lock at the frame
//      the lock gives it, and then a press flips
//   H17 (N4) the mirror writes the pane's shared lock key only with the lock the front STILL holds at the write
//   H18 (owner, 2026-11-27) at the date the member went to: a hidden chart drawn under that anchor flips; one drawn
//      under another anchor refuses
//   H19 / H20 (owner, 2026-11-27) an intraday chart at a past date (the date box's anchor, a replay cutoff): the cover
//      check counts the window the hidden chart drew, never the plain key's newest rows
//   H21 ...and its "nothing more is coming" exemption (#2934 L3) reads that window: answered short, it is the whole chart
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { fn(); return () => false } }))
const painted = vi.hoisted(() => [])
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: (...a) => { painted.push(a) } }))
// the rows the store holds for the shadow's row, counted in the view's session (0: uncountable, the check stands aside)
const held = vi.hoisted(() => ({ rows: 0, deep: true, complete: false, device: false, series: false }))
// ...and whether more is still coming for it (D: the deep history due; review of #2934, L3)
// (`rows` may be a function: the count per key asked, `(sym, tf, opts)`)
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: (...a) => (typeof held.rows === 'function' ? held.rows(...a) : held.rows), deepPending: () => held.deep, deepUnavailable: () => !!held.gone, lakePending: () => held.deep, historyComplete: (...a) => (typeof held.complete === 'function' ? held.complete(...a) : held.complete), deviceWhole: () => held.device, holdsWholeSeries: () => held.series || held.complete === true }))

const { useDoubleBuffer, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor, viewWindowOfDate } = await import('./useBarSnapshotBars')
const { createBoardVisibility } = await import('./boardVisibility')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { __setPressHandScaleForTests } = await import('./pressSwitch')

const SYMS = ['AAA', 'BBB', 'CCC']
const keyOf = (sym) => chartKeyFor({ sym, resolvedTf: 'D', showExtended: false, replayCutoff: null, hasOverride: false })
const bars = {}
const fresh = (sym) => { bars[sym] = Object.freeze([sym, Math.random()]); return bars[sym] }
const settings = { look: 1 }
let scope
const member = { m: 1 }
const idle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(400) }) }
// each layer's pane: its date-nav meta (a frame at the right edge) and a restoreView that writes it, a focus spy
// a frame pinned as the switch pins it on a 1000 px plot (gap 5 %): toRight = -(reserve + width x 0.05)
const meta = (width = 160, reserve = 0) => {
  const toRight = -(reserve + width * 0.05)
  return { frame: { fromRight: toRight + width, toRight, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 }
}
let panes
let els
const base = () => ({ eligible: true, sym: 'AAA', settings, cutoff: null, scope, member, parentVis: null, panes: () => panes, layerEls: () => els })
function mount(over = {}) {
  return renderHook((p) => useDoubleBuffer(p), { initialProps: { ...base(), ...over } })
}
// a layer's chart commits a pass of `sym` (StockChart's report through LayerPaintContext)
const report = (result, i, sym, cutoff = null, anchor = null) => act(() => { result.current.reporters[i]({ sym, tf: 'D', ext: false, bars: bars[sym], cutoff, anchor }) })

beforeEach(() => {
  held.rows = 0
  held.complete = false
  held.device = false
  held.series = false
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', undefined)
  painted.length = 0
  scope = {}
  for (const s of SYMS) fresh(s)
  const byKey = new Map(SYMS.map((s) => [keyOf(s), s]))
  __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? bars[byKey.get(k)] : null))
  panes = [0, 1].map(() => {
    const p = { m: meta(), focus: vi.fn() }
    p.getDateMeta = () => p.m
    p.viewDo = (op, f) => {
      if (op !== 'restoreView') return
      p.m = { ...p.m, frame: f.lock ? { fromRight: f.fromRight, toRight: f.toRight, locked: !!f.locked, lock: { ...f.lock } } : { fromRight: f.fromRight, toRight: f.toRight, locked: false } }
      if ('replayLock' in f) p.m.replayLock = f.replayLock ? { ...f.replayLock } : null
    }
    return p
  })
  els = [document.createElement('div'), document.createElement('div')]
  for (const e of els) { e.appendChild(document.createElement('button')); document.body.appendChild(e) }
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests()
  nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], [])
  nf.publishScanNeighbors('BBB', ['CCC'], ['AAA'])
})
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllGlobals(); nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null)
  for (const e of els) e.remove()
})

/** Mounted on AAA, both charts reported, the shadow on BBB. */
async function ready(over = {}) {
  const h = mount(over)
  report(h.result, 0, 'AAA')
  await idle()
  report(h.result, 1, 'BBB')
  return h
}
const press = (h, sym, over = {}) => h.rerender({ ...base(), ...over, sym })

describe('useDoubleBuffer', () => {
  it('H1 the hidden layer takes the row ahead once the front has drawn, with no idle time (the first press flips)', async () => {
    const { result } = mount()
    expect(result.current.syms).toEqual(['AAA', null])    // (LOW-2) the mount's retarget waits for the front's first pass…
    report(result, 0, 'AAA')
    expect(result.current.syms).toEqual(['AAA', 'BBB'])   // …then the frame (afterPaint is immediate here; no timer has run)
    expect(result.current.front).toBe(0)
    expect(result.current.syms).toEqual(['AAA', 'BBB'])
    expect(result.current.handles[0].state).toBe('visible')
    expect(result.current.handles[1].state).toBe('hidden')
  })

  it('H2 a press to the reported row FLIPS: roles swap, no layer changes symbol, handles follow, the paint is recorded', async () => {
    const h = await ready()
    const handles = h.result.current.handles
    press(h, 'BBB')
    expect(h.result.current.front).toBe(1)
    expect(h.result.current.syms[1]).toBe('BBB')           // the flip changed no layer's symbol (the retarget then moves layer 0: H10)
    expect(handles[1].state).toBe('visible')
    expect(handles[0].state).toBe('hidden')
    expect(db.doubleBufferStats().flips).toBe(1)
    expect(painted.some((a) => a[0] === 'BBB' && a[3] === 'flip' && a[4] === member && a[2] > 0)).toBe(true)
    await idle()
    expect(h.result.current.syms).toEqual(['CCC', 'BBB'])   // the old front takes the next row ahead
  })

  // ⭐⭐ (2026-11-27, review of #2934: a typed cold ticker flipped to a shadow painted from a short page, then the deep
  // history's join rescaled both charts) a shadow whose rows do not cover the view is not flippable: the normal switch
  it('H12 a shadow short of the view (its rows < viewNeed) is refused: the normal switch', async () => {
    const { COVER_ROWS } = await import('../../data/barStore/coverRows')
    held.rows = COVER_ROWS - 1
    const h = await ready()
    press(h, 'BBB')
    expect(h.result.current.front).toBe(0)                  // the front switched, no flip
    expect(db.doubleBufferStats().flips).toBe(0)
  })

  // ⛔ (review of #3081) AT A MEMBER DATE THE SHADOW'S NEED IS DATED TOO (paintLog.viewNeed with the timeframe, the switch's
  // one authority): a D shadow holding a cover page (1,100 rows: more than the view's span, not back to 1/3/2006) with
  // the deep history still due is short at the date, so the press takes the normal switch (which holds for the rows)
  it('H12e at a member date a D shadow on a cover page that does not reach the date is refused: the normal switch', async () => {
    const { noteMemberDate } = await import('./viewDate')
    const { COVER_ROWS } = await import('../../data/barStore/coverRows')
    held.rows = 1100
    expect(1100, 'non-vacuity: the cover page covers the undated view').toBeGreaterThan(COVER_ROWS)
    noteMemberDate(member, { rightMs: Date.parse('2006-01-03T12:00:00Z'), offset: 0.5, width: 131, tf: 'D' })
    try {
      const h = await ready()
      press(h, 'BBB')
      expect(h.result.current.front, JSON.stringify(db.doubleBufferStats().why)).toBe(0)
      expect(db.doubleBufferStats().why['shadow-short']).toBe(1)
    } finally { noteMemberDate(member, null) }
  })
  it('H12f CONTROL: the same cover page with no member date flips', async () => {
    held.rows = 1100
    const h = await ready()
    press(h, 'BBB')
    expect(h.result.current.front).toBe(1)
  })

  // (review of #2934, L3) ...unless nothing more is coming for it: a young listing's whole history is shorter than the
  // view, the switch paints it at once (its own exemption), and so the shadow flips
  // ⛔ (re-review of #3381) ...but a deep history that FAILED, was shed or answered partial is not whole: the short shadow is
  // refused, and the normal switch commits the key at once with the chart's unavailable note (useBarSnapshotBars)
  it('H12g a short shadow whose deep history is unavailable (not due, not whole) is refused: the normal switch', async () => {
    const { COVER_ROWS } = await import('../../data/barStore/coverRows')
    held.rows = COVER_ROWS - 1
    held.deep = false
    held.gone = true
    try {
      const h = await ready()
      press(h, 'BBB')
      expect(h.result.current.front, 'flipped to a short shadow whose history failed (no note on that path)').toBe(0)
      expect(db.doubleBufferStats().why['shadow-short']).toBe(1)
    } finally { held.deep = true; held.gone = false }
  })

  it('H12c a short shadow whose history is whole (nothing more coming) flips', async () => {
    const { COVER_ROWS } = await import('../../data/barStore/coverRows')
    held.rows = COVER_ROWS - 1
    held.deep = false
    try {
      const h = await ready()
      press(h, 'BBB')
      expect(h.result.current.front).toBe(1)
      expect(db.doubleBufferStats().flips).toBe(1)
    } finally { held.deep = true }
  })

  // ⭐⭐ (2026-11-28, the cold-coverage run, 4h + 2h) A CUSTOM TIMEFRAME'S SHADOW IS COUNTED IN ITS BASE KEY'S ROWS: heldRows
  // reads the 60m key a 4h chart resamples, so COVER_ROWS 60m rows (~150 4h bars) are short of a 4h view of COVER_ROWS
  // bars; the flip compared the two as if alike and flipped to a short page
  it('H12d a 4h shadow holding COVER_ROWS 60m rows is short of a 4h view (base rows): the normal switch', async () => {
    const { COVER_ROWS } = await import('../../data/barStore/coverRows')
    __setDoubleBufferBarsSourceForTests((k, r) => bars[r.sym] ?? null)
    const rep = (result, i, sym) => act(() => { result.current.reporters[i]({ sym, tf: '240', ext: false, bars: bars[sym], cutoff: null }) })
    held.rows = COVER_ROWS
    const h = mount()
    rep(h.result, 0, 'AAA'); await idle(); rep(h.result, 1, 'BBB')
    press(h, 'BBB')
    expect(h.result.current.front).toBe(0)
    expect(db.doubleBufferStats().flips).toBe(0)
  })

  it('H12e control: a 4h shadow whose base rows cover the 4h view (four 60m rows a bar) flips', async () => {
    const { COVER_ROWS } = await import('../../data/barStore/coverRows')
    const { baseBarsFor } = await import('./timeframes')
    __setDoubleBufferBarsSourceForTests((k, r) => bars[r.sym] ?? null)
    const rep = (result, i, sym) => act(() => { result.current.reporters[i]({ sym, tf: '240', ext: false, bars: bars[sym], cutoff: null }) })
    held.rows = baseBarsFor('240', COVER_ROWS)
    const h = mount()
    rep(h.result, 0, 'AAA'); await idle(); rep(h.result, 1, 'BBB')
    press(h, 'BBB')
    expect(h.result.current.front).toBe(1)
    expect(db.doubleBufferStats().flips).toBe(1)
  })

  it('H12b control: a shadow whose rows cover the view flips', async () => {
    const { COVER_ROWS } = await import('../../data/barStore/coverRows')
    held.rows = COVER_ROWS
    const h = await ready()
    press(h, 'BBB')
    expect(h.result.current.front).toBe(1)
    expect(db.doubleBufferStats().flips).toBe(1)
  })

  it('H2b no report from the shadow yet (its chart has not committed the row): the normal switch', async () => {
    const h = mount()
    report(h.result, 0, 'AAA')
    await idle()
    press(h, 'BBB')
    expect(h.result.current.front).toBe(0)
    expect(db.doubleBufferStats().why['shadow-unreported']).toBe(1)   // on the row, its chart has not committed it yet
  })

  it('H10 right after a flip the old front takes the next row ahead, with no idle time', async () => {
    const h = await ready()
    press(h, 'BBB')
    expect(h.result.current.front).toBe(1)
    expect(h.result.current.syms).toEqual(['CCC', 'BBB'])   // no timer advanced since the press
  })

  it('H11 each decision is logged with how long the hidden pane had been on its row and since its chart reported', async () => {
    const h = await ready()
    press(h, 'BBB')
    const last = db.doubleBufferStats().log.at(-1)
    expect(last).toMatchObject({ sym: 'BBB', why: 'flip' })
    expect(typeof last.sinceSet).toBe('number')
    expect(typeof last.sinceReport).toBe('number')
    expect(last.sinceSet).toBeGreaterThanOrEqual(0)
  })

  it('H3 the store moved on since the shadow reported: refused; the shadow reports the new bars: a press flips', async () => {
    const h = await ready()
    fresh('BBB')                                         // the row's new base snapshot
    press(h, 'BBB')
    expect(h.result.current.front).toBe(0)
    expect(db.doubleBufferStats().why.stale).toBe(1)
    press(h, 'AAA')                                      // back (the front switches back to AAA)
    await idle()
    report(h.result, 0, 'AAA')
    report(h.result, 1, 'BBB')                           // the shadow's chart re-rendered on its current feed
    press(h, 'BBB')
    expect(h.result.current.front).toBe(1)
  })

  // ⭐⭐ (2026-11-28, COV-def-wm-arrows) THE HANDOFF ASKS THIS DECISION EARLY (chart/flipReady.js): it releases a row the
  // shadow can flip to instead of holding it. The probe's answer IS the press's decision: yes exactly where the press flips
  it('H18 flipReadyFor answers the decision the press makes: yes for the reported shadow row; no for another row, the front, a short shadow', async () => {
    const { flipReadyFor } = await import('./flipReady')
    const h = await ready()
    expect(flipReadyFor(member, 'BBB')).toBe(true)          // the shadow's reported row: the press would flip
    expect(flipReadyFor(member, 'CCC')).toBe(false)         // another row: the normal switch
    expect(flipReadyFor(member, 'AAA')).toBe(false)         // the front's own symbol: no press at all
    const { COVER_ROWS } = await import('../../data/barStore/coverRows')
    held.rows = COVER_ROWS - 1
    expect(flipReadyFor(member, 'BBB')).toBe(false)         // short of the view (H12): the press would not flip either
    held.rows = COVER_ROWS + 1000
    press(h, 'BBB')
    expect(h.result.current.front).toBe(1)                  // ...and where it said yes, the press flipped
  })

  it('H18b unmounted, the widget answers nothing (its probe is taken away)', async () => {
    const { flipReadyFor } = await import('./flipReady')
    const h = await ready()
    h.unmount()
    expect(flipReadyFor(member, 'BBB')).toBe(false)
  })

  it('H4 a press to another row is the normal switch of the front', async () => {
    const h = await ready()
    press(h, 'CCC')
    expect(h.result.current.front).toBe(0)
    expect(h.result.current.syms[0]).toBe('CCC')
    expect(db.doubleBufferStats().why['shadow-other-row']).toBe(1)   // the shadow holds another row
    expect(painted.some((a) => a[3] === 'flip')).toBe(false)
  })

  it("H5 the board\'s budget taken: no shadow, no flip", async () => {
    db.acquireShadow(scope, {}); db.acquireShadow(scope, {})
    const h = mount()
    report(h.result, 0, 'AAA')
    await idle()
    expect(h.result.current.syms[1]).toBe(null)
    press(h, 'BBB')
    expect(h.result.current.front).toBe(0)
  })

  it("H6 (F2) a hidden board gives its shadow back and drops the hidden pane; shown again, the shadow returns; the budget is the slot\'s", async () => {
    const board = createBoardVisibility({ layer: true })
    const other = createBoardVisibility({ layer: true })
    db.acquireShadow(other, {}); db.acquireShadow(other, {})   // another board slot's budget is full: not this one's
    const h = mount({ parentVis: board })
    report(h.result, 0, 'AAA')
    await idle()
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
    expect(db.shadowsHeld(board)).toBe(1)
    act(() => { board.set('hidden') })
    expect(h.result.current.handles[h.result.current.front].state).toBe('hidden')   // nested: the board hides it
    expect(db.shadowsHeld(board)).toBe(0)
    expect(h.result.current.syms[1]).toBe('BBB')          // (N1) not in the hide's commit…
    await idle()
    expect(h.result.current.syms[1]).toBe(null)            // …in idle time
    act(() => { board.set('visible') })
    await idle()
    expect(db.shadowsHeld(board)).toBe(1)
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
  })

  it("H6b (delta 2, D2-1) a show before the hide's idle drop keeps the shadow pane", async () => {
    const board = createBoardVisibility({ layer: true })
    const h = mount({ parentVis: board })
    report(h.result, 0, 'AAA')
    await idle()
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
    act(() => { board.set('hidden') })             // committed: the shadow given back, its idle drop scheduled
    // shown again, and the idle drop fires BEFORE the show's transition commits (inside one act: React waits for its end)
    act(() => { board.set('visible'); vi.advanceTimersByTime(80) })
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])  // the pane was kept
    expect(db.shadowsHeld(board)).toBe(1)
  })

  it('H6c (2026-11-30) a board hidden because the workspace is AWAY (the layer route keep) keeps its shadow and its pane', async () => {
    const board = createBoardVisibility({ layer: true })
    const h = mount({ parentVis: board })
    report(h.result, 0, 'AAA')
    await idle()
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
    act(() => { board.away = true; board.set('hidden') })
    expect(h.result.current.handles[h.result.current.front].state, 'NON-VACUITY: the panes are hidden with the board').toBe('hidden')
    await idle()
    expect(db.shadowsHeld(board), 'the away board gave its shadow back').toBe(1)
    expect(h.result.current.syms, 'the away board dropped its hidden pane (the return mounts it again)').toEqual(['AAA', 'BBB'])
    act(() => { board.set('visible'); board.away = false })
    await idle()
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
  })

  it('H7 (F1) a zoomed front refuses the flip; the shadow mirrors the zoom in idle time; then a press flips', async () => {
    const h = await ready()
    await idle()                                         // (whatever mirror the shadow's report scheduled has run)
    panes[0].m = meta(80)                                // the member zoomed in on the front
    press(h, 'BBB')
    expect(h.result.current.front).toBe(0)
    expect(db.doubleBufferStats().why['view-zoom']).toBe(1)
    press(h, 'AAA')
    await idle()
    report(h.result, 0, 'AAA')
    report(h.result, 1, 'BBB')
    act(() => { h.result.current.viewChanged(0) })      // the front's range moved
    await idle()
    expect(panes[1].m.frame).toEqual({ fromRight: expect.closeTo(76, 6), toRight: expect.closeTo(-4, 6), locked: false })   // re-pinned at width 80
    press(h, 'BBB')
    expect(h.result.current.front).toBe(1)
  })

  it('H7b (2027-01-02) the front says the view it keeps changed (a dragged price scale moves no range): the shadow is framed in idle time; not at the word of the hidden chart, nor with the key at 0', async () => {
    const h = await ready()
    await idle()
    const was = panes[1].m.frame
    panes[0].m = meta(80)
    act(() => { h.result.current.reporters[1].viewKept() })
    await idle()
    expect(panes[1].m.frame, 'the hidden chart spoke').toEqual(was)
    __setPressHandScaleForTests(false)
    act(() => { h.result.current.reporters[0].viewKept() })
    await idle()
    expect(panes[1].m.frame, 'the key at 0').toEqual(was)
    __setPressHandScaleForTests(null)
    act(() => { h.result.current.reporters[0].viewKept() })
    await idle()
    expect(panes[1].m.frame).toEqual({ fromRight: expect.closeTo(76, 6), toRight: expect.closeTo(-4, 6), locked: false })
    press(h, 'BBB')
    expect(h.result.current.front).toBe(1)
  })

  it("H12 (typed-Enter dry run) a hidden chart pinned at its OWN right edge (its symbol's reserve) flips: only the width must match", async () => {
    const h = await ready()
    panes[1].m = meta(160, 1)                            // the hidden symbol's developing slot moves its right edge
    press(h, 'BBB')
    expect(h.result.current.front).toBe(1)
  })

  it("H13 (typed-Enter dry run) a typed ticker is the hidden pane's row: the chart names it next (publishTypedNext), Enter flips", async () => {
    const h = await ready()
    fresh('NVDA')
    __setDoubleBufferBarsSourceForTests((k) => (k === keyOf('NVDA') ? bars.NVDA : k === keyOf('AAA') ? bars.AAA : k === keyOf('BBB') ? bars.BBB : null))
    act(() => { nf.publishTypedNext('AAA', 'NVDA') })     // the pane's typed warm has NVDA's bars in
    expect(h.result.current.syms[1]).toBe('NVDA')
    report(h.result, 1, 'NVDA')
    press(h, 'NVDA')
    expect(h.result.current.front).toBe(1)
    expect(db.doubleBufferStats().log.at(-1)).toMatchObject({ sym: 'NVDA', why: 'flip' })
  })

  it('H14 (review of #2932) focusFront() focuses the pane shown now, before and after a flip', async () => {
    const h = await ready()
    act(() => { h.result.current.focusFront() })
    expect(panes[0].focus).toHaveBeenCalledTimes(1)
    press(h, 'BBB')
    expect(h.result.current.front).toBe(1)
    act(() => { h.result.current.focusFront() })
    expect(panes[1].focus).toHaveBeenCalledTimes(1)
    expect(panes[0].focus).toHaveBeenCalledTimes(1)
  })

  it("H15 (review of #2932) a hidden chart of the front's width, more than half a bar off its own pin, is re-pinned; then a press flips", async () => {
    const h = await ready()
    await idle()
    panes[1].m = { ...meta(160, 1), pinReserve: 0 }      // today's first bar landed while the hidden chart was pinned
    report(h.result, 1, 'BBB')
    await idle()
    expect(panes[1].m.frame).toEqual({ fromRight: expect.closeTo(152, 6), toRight: expect.closeTo(-8, 6), locked: false })
    press(h, 'BBB')
    expect(h.result.current.front).toBe(1)
  })

  it('H8 (F5) focus inside the old front moves into the new front', async () => {
    const h = await ready()
    els[0].querySelector('button').focus()
    expect(document.activeElement).toBe(els[0].querySelector('button'))
    press(h, 'BBB')
    expect(h.result.current.front).toBe(1)
    await Promise.resolve()
    expect(panes[1].focus).toHaveBeenCalledTimes(1)
    expect(panes[0].focus).not.toHaveBeenCalled()
  })

  it('H8c (2026-12-01, the 9-chart flip) the focus moves AFTER the commit, before the task ends: never inside it', async () => {
    const h = await ready()
    els[0].querySelector('button').focus()
    press(h, 'BBB')
    // the commit is done (the new front shown) and the focus has not moved inside it: a focus() there forced style and
    // layout of the whole board mid-commit (17 ms of the key task)
    expect(h.result.current.front).toBe(1)
    expect(panes[1].focus).not.toHaveBeenCalled()
    // ...and it has moved by the end of the same task (a microtask: no input can come between)
    await Promise.resolve()
    expect(panes[1].focus).toHaveBeenCalledTimes(1)
  })

  it('H8b focus elsewhere stays where it is', async () => {
    const h = await ready()
    press(h, 'BBB')
    expect(panes[1].focus).not.toHaveBeenCalled()
  })

  it('H9 (owner, 2026-11-27) change-date mode at a 2006 date: the hidden chart of that cutoff flips; one of another cutoff refuses', async () => {
    const c = '2006-03-15'
    const h = mount({ cutoff: c })
    report(h.result, 0, 'AAA', c)
    await idle()
    report(h.result, 1, 'BBB', c)
    press(h, 'BBB', { cutoff: c })
    expect(h.result.current.front).toBe(1)
    expect(db.doubleBufferStats().log.at(-1)).toMatchObject({ sym: 'BBB', why: 'flip' })
    await idle()
    expect(h.result.current.syms[0]).toBe('CCC')
    report(h.result, 0, 'CCC', '2006-03-16')              // its last pass was another cutoff's
    press(h, 'CCC', { cutoff: c })
    expect(h.result.current.front).toBe(1)
    expect(db.doubleBufferStats().why.cutoff).toBe(1)
  })

  it('H17 (N4) the mirror writes only the lock the front still holds at the write (the pane key both layers share)', async () => {
    const h = await ready()
    await idle()
    const lockA = { anchorFrac: 0.95, width: 3000, tf: 'D', top: null, bottom: null }
    const mA = { ...meta(160), frame: { fromRight: 2850, toRight: -150, locked: true, lock: lockA }, rows: 6000 }
    const mB = { ...meta(160), frame: { fromRight: 2700, toRight: -300, locked: true, lock: { ...lockA, anchorFrac: 0.9 } }, rows: 6000 }
    let n = 0
    panes[0].getDateMeta = () => (n++ === 0 ? mA : mB)   // the member moved the lock between the mirror's read and its write
    const spy = vi.spyOn(panes[1], 'viewDo')
    act(() => { h.result.current.viewChanged(0) })
    await idle()
    expect(n).toBeGreaterThanOrEqual(2)
    expect(spy).not.toHaveBeenCalled()
  })

  it('H18 (owner, 2026-11-27) at the date the member went to: the hidden chart of that anchor flips; one of another refuses', async () => {
    const a = '2006-01-03|120'
    const h = mount({ anchor: a })
    report(h.result, 0, 'AAA', null, a)
    await idle()
    report(h.result, 1, 'BBB', null, a)
    press(h, 'BBB', { anchor: a })
    expect(h.result.current.front).toBe(1)
    await idle()
    report(h.result, 0, 'CCC', null, '2006-01-04|120')
    press(h, 'CCC', { anchor: a })
    expect(h.result.current.front).toBe(1)
    expect(db.doubleBufferStats().why.anchor).toBe(1)
  })

  // (owner, 2026-11-27: charts at any date) an INTRADAY chart at a past date reads the window ending there (chartKeyFor):
  // the cover check counts THAT key's rows. The plain key's newest rows are another set: short, they refused a ready
  // shadow (no instant flip at the date); covering, they let a shadow short at the date through
  const intradayAt = (date, { cutoff = null, anchor = null } = {}) => {
    const w = viewWindowOfDate(date, '15')
    const wkey = (sym) => chartKeyFor({ sym, resolvedTf: '15', showExtended: false, replayCutoff: cutoff, hasOverride: false, viewWindow: w })
    const byKey = new Map(SYMS.map((s) => [wkey(s), s]))
    __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? bars[byKey.get(k)] : null))
    const rep = (h, i, sym) => act(() => { h.result.current.reporters[i]({ sym, tf: '15', ext: false, bars: bars[sym], cutoff, anchor }) })
    // the window at the date holds `atDate` rows, the plain key `plain`; `answered`: the rows of the window's server
    // answer of this life (0: not answered yet, more is coming)
    const rows = (atDate, plain, { answered = 0 } = {}) => {
      held.rows = (sym, tf, o) => (o?.viewWindow?.to === w.to ? (o.answered ? answered : atDate) : o?.viewWindow ? 0 : plain)
    }
    return { rep, rows }
  }
  it('H19 (owner, 2026-11-27) at the date the member went to, on 15m: the cover check counts the window the hidden chart drew', async () => {
    const { COVER_ROWS } = await import('../../data/barStore/coverRows')
    const a = '2025-03-14|120'
    const { rep, rows } = intradayAt('2025-03-14', { anchor: a })
    rows(COVER_ROWS, 40)                                    // the window covers; the plain key holds a short newest page
    const h = mount({ anchor: a })
    rep(h, 0, 'AAA')
    await idle()
    rep(h, 1, 'BBB')
    press(h, 'BBB', { anchor: a })
    expect(h.result.current.front, JSON.stringify(db.doubleBufferStats().why)).toBe(1)   // flips
    await idle()
    expect(h.result.current.syms).toEqual(['CCC', 'BBB'])
    rows(40, COVER_ROWS)                                    // the window short at the date; the plain key covering
    rep(h, 0, 'CCC')
    press(h, 'CCC', { anchor: a })
    expect(h.result.current.front).toBe(1)                  // refused: the normal switch
    expect(db.doubleBufferStats().why['shadow-short']).toBe(1)
  })
  it('H21 at the date, a window the server answered short is the whole chart (a listing young at the date): it flips', async () => {
    const { COVER_ROWS } = await import('../../data/barStore/coverRows')
    const a = '2025-03-14|120'
    const { rep, rows } = intradayAt('2025-03-14', { anchor: a })
    rows(40, COVER_ROWS, { answered: 40 })                  // the plain key's lake depth is still due (held.deep): another key
    const h = mount({ anchor: a })
    rep(h, 0, 'AAA')
    await idle()
    rep(h, 1, 'BBB')
    press(h, 'BBB', { anchor: a })
    expect(h.result.current.front, JSON.stringify(db.doubleBufferStats().why)).toBe(1)
  })
  it('H20 (owner, 2026-11-27) change-date mode on 15m (a replay cutoff): the cover check counts the replay window', async () => {
    const { COVER_ROWS } = await import('../../data/barStore/coverRows')
    const c = '2025-03-14'
    const { rep, rows } = intradayAt(c, { cutoff: c })
    rows(COVER_ROWS, 40)
    const h = mount({ cutoff: c })
    rep(h, 0, 'AAA')
    await idle()
    rep(h, 1, 'BBB')
    press(h, 'BBB', { cutoff: c })
    expect(h.result.current.front, JSON.stringify(db.doubleBufferStats().why)).toBe(1)
  })

  it('H16 (owner, 2026-11-27) zoomed out 2014-2026: the hidden chart is given the front lock at its frame; then a press flips', async () => {
    const lock = { anchorFrac: 0.95, width: 3000, tf: 'D', top: null, bottom: null }
    const h = await ready()
    await idle()
    panes[0].m = { ...meta(160), frame: { fromRight: 2850, toRight: -150, locked: true, lock }, rows: 6000 }
    panes[1].m = { ...meta(160), rows: 6000 }
    press(h, 'BBB')
    expect(h.result.current.front).toBe(0)
    expect(db.doubleBufferStats().why['view-lock']).toBe(1)
    press(h, 'AAA')
    await idle()
    report(h.result, 0, 'AAA')
    report(h.result, 1, 'BBB')
    act(() => { h.result.current.viewChanged(0) })
    await idle()
    expect(panes[1].m.frame).toEqual({ fromRight: expect.closeTo(2850, 6), toRight: expect.closeTo(-150, 6), locked: true, lock })
    press(h, 'BBB')
    expect(h.result.current.front).toBe(1)
  })

  // ⭐ (2026-11-28, zoomed-out boards) A SHADOW SHORT OF ITS FRAME ONLY BECAUSE ITS SYMBOL HAS NO MORE HISTORY FLIPS:
  // FVAV, 828 1m rows under a 4,019-bar lock. The normal switch frames the same lock on the same rows, so the flip shows
  // what it would (same bars array as the store's, same lock frame); a history not PROVED whole still refuses.
  const zoomed = (rows, tf = 'D') => {
    const lock = { anchorFrac: 0.99, width: 4019, tf, top: null, bottom: null }
    const frame = { fromRight: 0.99 * 4019, toRight: (0.99 - 1) * 4019, locked: true, lock }
    return [{ ...meta(160), frame, rows: 25553 }, { ...meta(160), frame: { ...frame, lock: { ...lock } }, rows }]
  }
  it("H22 a short shadow whose history is PROVED whole (historyComplete) flips, at the lock frame, on the store's bars", async () => {
    const h = await ready()
    await idle()
    ;[panes[0].m, panes[1].m] = zoomed(828)
    held.complete = (sym, tf) => sym === 'BBB' && tf === 'D'
    press(h, 'BBB')
    expect(h.result.current.front).toBe(1)
    expect(db.doubleBufferStats().flips).toBe(1)
    // what the flip shows IS what the normal switch would: the store's bars for BBB now, framed at the front's lock
    expect(painted.at(-1)[0]).toBe('BBB')
    expect(db.flipDecision({ sym: 'BBB', tf: 'D', ext: false, settings, cutoff: null, anchor: null },
      { sym: 'BBB', tf: 'D', ext: false, bars: bars.BBB, settings, cutoff: null, anchor: null }, () => bars.BBB,
      () => db.viewParity(panes[0].m, { ...panes[1].m, rows: Infinity }, { tf: 'D' }))).toEqual({ flip: true, why: 'flip' })
  })

  it('H22b a short shadow whose history is NOT proved whole (pending, partial, failed) still refuses view-short', async () => {
    const h = await ready()
    await idle()
    ;[panes[0].m, panes[1].m] = zoomed(828)
    held.complete = false
    press(h, 'BBB')
    expect(h.result.current.front).toBe(0)
    expect(db.doubleBufferStats().why['view-short']).toBe(1)
  })

  it('H22c control: whole but not at the lock frame (shortness is not the only difference) refuses', async () => {
    const h = await ready()
    await idle()
    const [fm, sm] = zoomed(828)
    panes[0].m = fm
    panes[1].m = { ...sm, frame: { ...sm.frame, fromRight: sm.frame.fromRight - 300, toRight: sm.frame.toRight - 300 } }
    held.complete = true
    press(h, 'BBB')
    expect(h.result.current.front).toBe(0)
    expect(db.doubleBufferStats().why['view-frame']).toBe(1)
  })

  it('H22d control: at a date (the anchor frames the press) a whole short shadow is not flipped by this rule', async () => {
    const h = await ready({ anchor: '2016-06-14|4019' })
    await idle()
    ;[panes[0].m, panes[1].m] = zoomed(828)
    held.complete = true
    press(h, 'BBB', { anchor: '2016-06-14|4019' })
    expect(h.result.current.front).toBe(0)
  })

  // ⭐ (2026-12-29, the chart-speed sprint) H23: THE DOOR TAKES THE PROOFS THE NORMAL SWITCH PAINTS A SHORT SET ON (shadowWhole
  // wholeWithoutJoin). A young stock's whole copy, and an answer that states its first row, make the deep join unnecessary,
  // so `historyComplete` stayed false for all of them: 40 of 86 monthly and 22 of 89 weekly presses of one run refused.
  // `held.complete` is false in every case here: the old proof alone refuses each of them.
  const monthly = (i) => ({ t: 1_000_000 + i * 60, o: 10 + i, h: 12 + i, l: 9 + i, c: 11 + i, v: 1000 + i })
  const young = async (tf, n = 35, over = {}) => {
    __setDoubleBufferBarsSourceForTests((k, r) => bars[r.sym] ?? null)
    bars.BBB = Object.freeze(Array.from({ length: n }, (_, i) => monthly(i)))
    held.rows = n
    const rep = (h, i, sym) => act(() => { h.result.current.reporters[i]({ sym, tf, ext: false, bars: bars[sym], cutoff: null, anchor: over.anchor || null }) })
    const h = mount(over)
    rep(h, 0, 'AAA'); await idle(); rep(h, 1, 'BBB'); await idle()
    ;[panes[0].m, panes[1].m] = zoomed(n, tf)
    return h
  }
  const front = (h, over) => { press(h, 'BBB', over); return h.result.current.front }
  const whys = () => db.doubleBufferStats().why

  for (const tf of ['M', 'W', 'D']) {
    it(`H23a ${tf}: 35 rows, nothing due and nothing failed (an answer that stated the first row): flips`, async () => {
      held.deep = false
      try {
        const h = await young(tf)
        expect(front(h), JSON.stringify(whys())).toBe(1)
        expect(painted.at(-1)[0]).toBe('BBB')
      } finally { held.deep = true }
    })
    it(`H23b CONTROL ${tf}: the deep history still due: refused`, async () => {
      const h = await young(tf)
      expect(front(h)).toBe(0)
      expect(whys()['view-short']).toBe(1)
    })
    it(`H23c CONTROL ${tf}: the deep history failed or answered partial (not due, not whole): refused`, async () => {
      held.deep = false; held.gone = true
      try {
        const h = await young(tf)
        expect(front(h)).toBe(0)
        expect(whys()['view-short']).toBe(1)
      } finally { held.deep = true; held.gone = false }
    })
  }

  for (const [name, device, want] of [['a saved copy deeper than one cover page is never "due", its older rows can still join after the paint: refused', false, 0],
    ['CONTROL the same rows, the device says they are the whole series: flips', true, 1]]) {
    it(`H23d ${name}`, async () => {
      const { dateCoverMaxFor } = await import('../../utils/barsBackfill')
      const n = dateCoverMaxFor('D') + 1
      expect(n, 'NON-VACUITY: short of the 4,019-bar view').toBeLessThan(3900)
      held.deep = false
      held.device = device
      try {
        const h = await young('D', n)
        expect(front(h), JSON.stringify(whys())).toBe(want)
        if (!want) expect(whys()['view-short']).toBe(1)
      } finally { held.deep = true }
    })
  }

  it('H23e the store counts no rows of the key itself (a ratio, a week made from days): refused', async () => {
    held.deep = false
    try {
      const h = await young('W')
      held.rows = 0
      expect(front(h)).toBe(0)
      expect(whys()['view-short']).toBe(1)
    } finally { held.deep = true }
  })

  it('H23e the history split is off (nothing is ever "due" then): refused', async () => {
    held.deep = false
    localStorage.setItem('uct.barsHistory.enabled', '0')
    try {
      const h = await young('W')
      expect(front(h)).toBe(0)
      expect(whys()['view-short']).toBe(1)
    } finally { held.deep = true; localStorage.removeItem('uct.barsHistory.enabled') }
  })

  it('H23f intraday: the rows reach the series\' first one: flips, the lake still due for it or not', async () => {
    held.series = true                                      // (held.deep is the lake here: due)
    const h = await young('60')
    expect(front(h), JSON.stringify(whys())).toBe(1)
  })

  it('H23g CONTROL intraday: nothing due and the server answered, but no proof of the whole series (a lake load that settled without it): refused', async () => {
    held.deep = false
    try {
      const h = await young('60')
      expect(front(h), 'the normal switch holds this chart back').toBe(0)
      expect(whys()['view-short']).toBe(1)
    } finally { held.deep = true }
  })

  it('H23h an older page joined the store between the drawing and the press: refused, never a chart that fills in after the paint', async () => {
    held.deep = false
    try {
      const h = await young('M')
      bars.BBB = Object.freeze([-3, -2, -1].map(monthly).concat(bars.BBB))   // (3 older months, as the store's array of now)
      held.rows = bars.BBB.length
      expect(front(h)).toBe(0)
      expect(whys().stale).toBe(1)
    } finally { held.deep = true }
  })

  it('H23i CONTROL: at a date the rule never speaks', async () => {
    held.deep = false
    try {
      const anchor = '2016-06-14|4019'
      const h = await young('M', 35, { anchor })
      expect(front(h, { anchor })).toBe(0)
    } finally { held.deep = true }
  })
})
