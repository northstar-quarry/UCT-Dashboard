// ⚡⚡ (2026-12-29, the dates lane; chart/pressSwitch `uct.press.typedDate`) THE DATE BEING TYPED IS DRAWN ON THE HIDDEN LAYER, AND
// ENTER SWAPS TO IT (useDoubleBuffer `prepareDate` / `enterDate`, doubleBuffer dateViewParity and `press: 'date'`). D / W / M rows.
//   T1 a whole date: the ONE hidden layer takes the front's ticker and timeframe at `date|width`, after the paint, in a task of its
//      own rendered there (flushSync); the front does not move
//   T2 Enter at that very date and width SWAPS: no layer changes ticker or timeframe, the shown one follows the widget, the old
//      front is held at the date it drew; after the paint it goes to the row ahead. Logged `press: 'date'`
//   T3 ⛔ refused, today's path, and SPENT: the date before the rows, off its frame, another date in the report, a bar that
//      moved, other settings, another session; the layer's report coming in later swaps nothing
//   T4 ⛔ another width or date than the one drawn is no date press at all: nothing decided, nothing shown
//   T5 Enter before the drawing began DROPS it: no draw, today's path; one whose series are still to be set gets them at Enter
//   T6 the box cleared: the hidden layer goes back to the row ahead; a drawing that waited never runs
//   T7 WHO OWNS THE LAYER: a ticker named after the date, and a pressed timeframe button, take it at once; a name given BEFORE the
//      date does not; once the named ticker's time is over the date still in the box gets the layer back
//   T8 nothing is drawn: no hidden chart yet, rows that do not hold the view, a view over DATE_DRAW_MAX_BARS, the member's
//      last-price line on, the page over its budget, a replay, the date the widget is at, the switch off
//   T9 the same date again asks nothing; another one moves the layer, once
//   T10 the pure half: rowsHoldDate, dateViewParity, flipDecision, the planner and the overlay with a date
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const FS = vi.hoisted(() => ({ n: 0 }))
vi.mock('react-dom', async (orig) => { const m = await orig(); return { ...m, flushSync: (fn) => { FS.n += 1; return m.flushSync(fn) } } })
// the paint is a zero timer here: what waits for it runs in a later task, never in the caller's
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { let w = true; const t = setTimeout(() => { w = false; fn() }, 0); return () => { const was = w; w = false; clearTimeout(t); return was } } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true, historyComplete: () => false }))

const { useDoubleBuffer, planRetarget, withOverlay, overlayWrite, anchorOfKey, anchorBaseOf, layerAnchorOf, rowsHoldDate, ANCHOR_PRESENT, DATE_DRAW_MAX_BARS, TF_INTENT_MS, TYPED_EXPIRY_PAD_MS,
  __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const bv = await import('./boardVisibility')
const ps = await import('./pressSwitch')
const { __resetTfHabitForTests } = await import('./tfHabit')

const DATE = '2015-03-13'
const KEY = `${DATE}|160`
const keyOf = (sym, tf) => chartKeyFor({ sym, resolvedTf: tf, showExtended: false, replayCutoff: null, hasOverride: false })
const DAYS = []
for (let ms = Date.UTC(2010, 0, 4); ms < Date.UTC(2026, 0, 1); ms += 86_400_000) { const wd = new Date(ms).getUTCDay(); if (wd && wd !== 6) DAYS.push(new Date(ms).toISOString().slice(0, 10)) }
const bars = new Map()
const fresh = (sym, tf, c = 10) => { const b = DAYS.map((t, i) => ({ t, o: c, h: c + 1, l: c - 1, c: c + (i % 7) / 10, v: 100 + i })); bars.set(keyOf(sym, tf), b); return b }
const S0 = Object.freeze({ look: 1 })
const meta = (over = {}) => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000, rows: DAYS.length, ...over })
/** the view of a chart anchored at `key`, sitting at the frame its anchor gives */
const dated = (key = KEY, over = {}) => { const a = anchorOfKey(key); return meta({ frame: { fromRight: 400 + a.width, toRight: 400, locked: false }, anchor: a, anchorFrame: { fromRight: 400 + a.width, toRight: 400 }, anchorEarliest: false, ...over }) }
let panes, props, hist
const base = (over = {}) => ({ eligible: true, sym: 'AAA', tf: 'D', tfBar: ['D', 'W'], settings: S0, cutoff: null, anchor: null, scope: {}, member: { m: 1 }, parentVis: null, panes: () => panes, layerEls: () => [], ...over })
const rerender = (h, over) => { props = { ...props, ...over }; h.rerender(props) }
const cur = (h) => h.result.current
/** layer `i`'s chart reports a pass of what it holds, at the date it draws at */
const report = (h, i, over = {}) => act(() => {
  const r = cur(h), sym = r.syms[i]
  if (!sym) return
  const anchor = layerAnchorOf(r, i, props.anchor)
  panes[i].m = anchor ? dated(anchor) : meta()
  r.reporters[i]({ sym, tf: r.tfs[i], ext: false, bars: bars.get(keyOf(sym, r.tfs[i])), cutoff: props.cutoff || null, anchor, ...over })
})
const task = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const log = () => db.doubleBufferStats().log.filter((e) => e.press === 'date')
const typed = () => db.doubleBufferStats().typedDate

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', undefined)
  bars.clear()
  for (const s of ['AAA', 'BBB', 'CCC']) for (const tf of ['D', 'W']) fresh(s, tf)
  __setDoubleBufferBarsSourceForTests((k) => bars.get(k) ?? null)
  panes = [0, 1].map(() => { const p = { m: meta(), focus: () => {}, finishSplit: vi.fn(() => false) }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests()
  db.__setDoubleBufferForTests(true)
  ps.__setPressTypedDateForTests(true)
  bv.__resetPressRenderForTests()
  __resetTfHabitForTests()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null); db.__setDoubleBufferForTests(null); ps.__setPressTypedDateForTests(null) })

/** AAA in front, the row ahead (BBB) drawn on the hidden layer */
async function listed(over = {}) {
  nf.publishScanNeighbors('AAA', ['BBB'], [])
  props = base(over); hist = []
  const h = renderHook((p) => { const r = useDoubleBuffer(p); hist.push(r); return r }, { initialProps: props })
  report(h, 0)
  await task(400)
  report(h, 1)
  expect(cur(h).syms, 'NON-VACUITY: the row ahead').toEqual(['AAA', 'BBB'])
  await task(400)
  return h
}
/** ...and the date typed and drawn */
async function drawn(over = {}) {
  const h = await listed(over)
  act(() => { cur(h).prepareDate(KEY) })
  await task()
  report(h, 1)
  return h
}

describe('useDoubleBuffer: a typed date', () => {
  it('T1 the hidden layer takes the front at that date, after the paint, rendered in a task of its own; the front does not move', async () => {
    const h = await listed()
    const n0 = FS.n, front = cur(h).front
    act(() => { cur(h).prepareDate(KEY) })
    expect(cur(h).syms, 'nothing in the digit\'s own task').toEqual(['AAA', 'BBB'])
    await task()
    expect(cur(h).syms).toEqual(['AAA', 'AAA'])
    expect(cur(h).tfs).toEqual(['D', 'D'])
    expect(cur(h).anchs.map(anchorBaseOf)).toEqual([null, KEY])
    expect(cur(h).anchs[0], 'the front follows the widget').toBe(null)
    expect(FS.n - n0, 'rendered there').toBeGreaterThan(0)
    expect(cur(h).front).toBe(front)
    expect(typed()).toMatchObject({ drawn: 1 })
    await task(3000)
    expect(cur(h).anchs.map(anchorBaseOf), 'kept while the date stands in the box').toEqual([null, KEY])
  })

  it('T2 Enter swaps: no ticker or timeframe moves, the old front keeps the date it drew, then goes to the row ahead', async () => {
    const h = await drawn()
    const n0 = hist.length
    act(() => { cur(h).enterDate(KEY) })
    rerender(h, { anchor: KEY })
    const at = hist.slice(n0).find((x) => x.front === 1)
    expect(cur(h).front, 'the layer that drew the date is shown').toBe(1)
    expect(at.syms).toEqual(['AAA', 'AAA'])
    expect(at.anchs, 'the shown layer follows the widget; the old front is held at the present').toEqual([ANCHOR_PRESENT, null])
    expect(db.doubleBufferStats().flips).toBe(1)
    expect(log().at(-1)).toMatchObject({ sym: 'AAA@D@date', why: 'flip', press: 'date' })
    expect(log().at(-1).sinceReport, 'how long before Enter it was drawn').toEqual(expect.any(Number))
    await task(400)
    expect(cur(h).syms, 'after the paint: the row ahead').toEqual(['BBB', 'AAA'])
    expect(cur(h).anchs, 'at the widget\'s date').toEqual([null, null])
    // from date to date: the old front is held at the first one
    report(h, 0); await task(400)
    const K2 = '2012-06-15|160'
    act(() => { cur(h).prepareDate(K2) }); await task()
    report(h, 0)
    rerender(h, { anchor: K2 })
    expect(cur(h).front).toBe(0)
    expect(cur(h).anchs).toEqual([null, KEY])
    expect(db.doubleBufferStats().flips).toBe(2)
  })

  const refused = (name, spoil, why, over = {}) => it(`T3 ⛔ refused, today's path, and spent: ${name}`, async () => {
    const h = await drawn()
    spoil(h)
    rerender(h, { anchor: KEY, ...over })
    expect(cur(h).front, 'the front stays').toBe(0)
    expect(db.doubleBufferStats().flips).toBe(0)
    expect(log()).toHaveLength(1)
    expect(log()[0].why).toBe(why)
    // the layer becoming right afterwards shows nothing: the member is looking at the front, drawn at the date
    report(h, 1); rerender(h, { settings: S0 })
    expect(cur(h).front).toBe(0)
    expect(log(), 'asked once').toHaveLength(1)
    await task(400)
    expect(cur(h).syms, 'the layer goes to the row ahead').toEqual(['AAA', 'BBB'])
    expect(cur(h).anchs).toEqual([null, null])
  })
  refused('the date is before the chart\'s rows', () => { panes[1].m = dated(KEY, { anchorEarliest: true }) }, 'view-short')
  refused('the chart is off the frame its date gives', () => { panes[1].m = dated(KEY, { frame: { fromRight: 300, toRight: 140, locked: false } }) }, 'view-frame')
  refused('a bar moved after it was drawn', () => { fresh('AAA', 'D', 20) }, 'stale')
  refused('its report was drawn at another date', (h) => { report(h, 1, { anchor: '2015-03-12|160' }) }, 'anchor')
  refused('another session', (h) => { report(h, 1, { ext: true }) }, 'session')
  refused('other settings', () => {}, 'settings', { settings: { look: 2 } })
  it('T3 ⛔ refused, and spent: a chart with nothing reported yet; its report coming in after Enter shows nothing', async () => {
    const h = await listed()
    act(() => { cur(h).prepareDate(KEY) }); await task()
    rerender(h, { anchor: KEY })
    expect(log().map((e) => e.why)).toEqual(['shadow-unreported'])
    report(h, 1); rerender(h, { settings: S0 })
    expect(cur(h).front).toBe(0)
    expect(log()).toHaveLength(1)
    expect(db.doubleBufferStats().flips).toBe(0)
  })

  it('T4 ⛔ another width, or another date, than the one drawn: no date press, nothing decided', async () => {
    for (const other of [`${DATE}|200`, '2015-03-12|160']) {
      db.__resetDoubleBufferStatsForTests()
      const h = await drawn()
      rerender(h, { anchor: other })
      expect(cur(h).front).toBe(0)
      expect(log()).toHaveLength(0)
      await task(400)
      expect(cur(h).anchs, 'the drawing is over').toEqual([null, null])
      h.unmount()
    }
  })

  it('T5 Enter before the drawing began drops it; one with series still to be set gets them there', async () => {
    const h = await listed()
    act(() => { cur(h).prepareDate(KEY); cur(h).enterDate(KEY) })
    rerender(h, { anchor: KEY })
    const n0 = FS.n
    await task(400)
    expect(cur(h).anchs, 'never drawn').toEqual([null, null])
    expect(hist.every((x) => x.anchs.every((v) => v == null))).toBe(true)
    expect(FS.n, 'no draw in a task of its own').toBe(n0)
    expect(typed()).toMatchObject({ drawn: 0, dropped: 1 })
    expect(log()).toHaveLength(0)
    h.unmount()
    // begun, its report still out: finished at Enter, and swapped to
    const g = await listed()
    act(() => { cur(g).prepareDate(KEY) }); await task()
    const hid = 1 - cur(g).front
    panes[hid].finishSplit = vi.fn(() => { report(g, hid); return true })
    act(() => { cur(g).enterDate(KEY) })
    expect(panes[hid].finishSplit).toHaveBeenCalledTimes(1)
    rerender(g, { anchor: KEY })
    expect(cur(g).front).toBe(hid)
  })

  it('T6 the box cleared: the row ahead comes back; a drawing that waited never runs', async () => {
    const h = await drawn()
    act(() => { cur(h).prepareDate(null) })
    expect(cur(h).syms, 'not in the key\'s own task').toEqual(['AAA', 'AAA'])
    await task(400)
    expect(cur(h).syms).toEqual(['AAA', 'BBB'])
    expect(cur(h).anchs).toEqual([null, null])
    act(() => { cur(h).prepareDate(KEY); cur(h).prepareDate(null) })
    await task(400)
    expect(cur(h).syms).toEqual(['AAA', 'BBB'])
    expect(typed().dropped).toBe(1)
  })

  it('T7 a ticker named after the date takes the layer at once, and its time over the date has it back; one named before does not', async () => {
    const h = await drawn()
    await task(5)
    act(() => { nf.publishTypedNext('AAA', 'CCC') })
    expect(cur(h).syms, 'at once').toEqual(['AAA', 'CCC'])
    expect(cur(h).anchs).toEqual([null, null])
    report(h, 1)
    await task(nf.TYPED_NEXT_MS + TYPED_EXPIRY_PAD_MS + 400)
    expect(cur(h).syms).toEqual(['AAA', 'AAA'])
    expect(cur(h).anchs.map(anchorBaseOf), 'the date still in the box').toEqual([null, KEY])
    h.unmount()
    // named first, then the date
    const g = await listed()
    act(() => { nf.publishTypedNext('AAA', 'CCC') }); report(g, 1)
    await task(5)
    act(() => { cur(g).prepareDate(KEY) }); await task()
    expect(cur(g).anchs.map(anchorBaseOf)).toEqual([null, KEY])
  })

  it('T7b a pressed timeframe button takes the layer from the date', async () => {
    const h = await drawn()
    act(() => { cur(h).prepareTf('W') }); await task()
    expect(cur(h).tfs).toEqual(['D', 'W'])
    expect(cur(h).anchs).toEqual([null, null])
    await task(TF_INTENT_MS + TYPED_EXPIRY_PAD_MS + 400)
    expect(cur(h).anchs.map(anchorBaseOf), 'no click: the date has it back').toEqual([null, KEY])
  })

  it.each([
    ['rows that do not hold the view', {}, '2010-02-01|160', 'rows'],
    ['a view too wide', {}, `${DATE}|${DATE_DRAW_MAX_BARS + 1}`, 'wide'],
    ['a replay', { cutoff: '2020-01-02' }, KEY, null],
    ['the date the widget is at', { anchor: KEY }, KEY, null],
  ])('T8 nothing is drawn: %s', async (_n, over, key, held) => {
    const h = await listed(over)
    act(() => { cur(h).prepareDate(key) }); await task(400)
    expect(cur(h).syms).toEqual(['AAA', 'BBB'])
    expect(cur(h).anchs).toEqual([null, null])
    if (held) expect(typed().held).toEqual({ [held]: 1 })
    else expect(typed()).toBeUndefined()
  })
  it('T8 nothing is drawn: the member\'s last-price line on', async () => {
    const h = await listed()
    panes[0].m = meta({ priceLine: true })
    act(() => { cur(h).prepareDate(KEY) }); await task(400)
    expect(cur(h).anchs).toEqual([null, null])
    expect(typed().held).toEqual({ 'price-line': 1 })
  })
  it('T8 nothing is drawn: the page over its budget for hidden draws, no hidden chart yet, the switch off', async () => {
    const h = await listed()
    for (let i = 0; i < 5; i++) bv.notePressRenderCost(160)
    act(() => { cur(h).prepareDate(KEY) }); await task(400)
    expect(cur(h).anchs).toEqual([null, null])
    expect(typed().held).toEqual({ budget: 1 })
    bv.__resetPressRenderForTests()
    ps.__setPressTypedDateForTests(false)
    act(() => { cur(h).prepareDate(KEY) }); await task(400)
    expect(cur(h).anchs).toEqual([null, null])
    rerender(h, { anchor: KEY })
    expect(log()).toHaveLength(0)
    h.unmount()
    ps.__setPressTypedDateForTests(true)
    nf.__resetScanForTests()
    props = base({ tfBar: ['D'] })
    const g = renderHook((p) => useDoubleBuffer(p), { initialProps: props })
    report(g, 0); await task(400)
    expect(cur(g).syms[1], 'NON-VACUITY: no row ahead, no chart').toBe(null)
    act(() => { cur(g).prepareDate(KEY) }); await task(400)
    expect(cur(g).syms[1]).toBe(null)
    expect(typed().held['no-layer']).toBe(1)
  })

  it('T9 the same date again asks nothing; another one moves the layer once', async () => {
    const h = await drawn()
    const n = db.doubleBufferStats().retargets
    act(() => { cur(h).prepareDate(KEY) }); await task()
    expect(db.doubleBufferStats().retargets).toBe(n)
    act(() => { cur(h).prepareDate('2015-03-16|160'); cur(h).prepareDate('2015-03-17|160') }); await task()
    expect(db.doubleBufferStats().retargets).toBe(n + 1)
    expect(cur(h).anchs.map(anchorBaseOf)).toEqual([null, '2015-03-17|160'])
    // a late pass of the date it left is not its report
    act(() => { cur(h).reporters[1]({ sym: 'AAA', tf: 'D', ext: false, bars: bars.get(keyOf('AAA', 'D')), cutoff: null, anchor: KEY }) })
    panes[1].m = dated('2015-03-17|160')
    rerender(h, { anchor: '2015-03-17|160' })
    expect(cur(h).front, 'never shown on the old date\'s report').toBe(0)
  })
})

describe('a typed date: the pure half', () => {
  const A = { date: DATE, width: 160 }
  it('T10 rowsHoldDate: the date and every bar of the view before it, among D / W / M rows', () => {
    const rows = DAYS.map((t) => ({ t }))
    expect(rowsHoldDate(rows, A)).toBe(true)
    expect(rowsHoldDate(rows, { date: DAYS[160], width: 160 }), 'one bar of margin').toBe(true)
    expect(rowsHoldDate(rows, { date: DAYS[159], width: 160 })).toBe(false)
    expect(rowsHoldDate(rows, { date: '2009-01-02', width: 160 }), 'before them').toBe(false)
    expect(rowsHoldDate(rows, { date: '2026-06-01', width: 160 }), 'past them').toBe(false)
    expect(rowsHoldDate([{ t: 1_700_000_000 }], A), 'intraday rows').toBe(false)
    expect(rowsHoldDate(null, A)).toBe(false)
  })
  it('T10 dateViewParity: the hidden chart at the frame its own date gives; every other case refuses', () => {
    const front = meta()
    expect(db.dateViewParity(front, dated(), A)).toBe('ok')
    expect(db.dateViewParity(front, meta(), A), 'no date on the chart').toBe('view-anchor')
    expect(db.dateViewParity(front, dated(`${DATE}|90`), A), 'another width').toBe('view-anchor')
    expect(db.dateViewParity(front, dated('2015-03-12|160'), A), 'another date').toBe('view-anchor')
    expect(db.dateViewParity(front, dated(), null)).toBe('view-anchor')
    expect(db.dateViewParity(front, dated(KEY, { anchorEarliest: true }), A)).toBe('view-short')
    expect(db.dateViewParity(front, dated(KEY, { rows: 300 }), A), 'rows short of the left edge').toBe('view-short')
    expect(db.dateViewParity(front, dated(KEY, { frame: { fromRight: 300, toRight: 140, locked: false } }), A)).toBe('view-frame')
    expect(db.dateViewParity(front, dated(KEY, { replay: { on: true } }), A)).not.toBe('ok')
    expect(db.dateViewParity(null, dated(), A)).toBe('view-unknown')
    expect(db.dateViewParity(meta({ priceLine: true }), dated(), A), 'the last-price line, on the front').toBe('view-price-line')
    expect(db.dateViewParity(front, dated(KEY, { priceLine: true }), A), 'or on the hidden chart').toBe('view-price-line')
  })
  it('T10 flipDecision: a date press never under a replay and never to the present', () => {
    const b = Object.freeze([1])
    const rep = { sym: 'AAA', tf: 'D', ext: false, bars: b, settings: S0, cutoff: null, anchor: KEY }
    const want = { press: 'date', sym: 'AAA', tf: 'D', ext: false, settings: S0, cutoff: null, anchor: KEY }
    expect(db.flipDecision(want, rep, () => b, () => 'ok')).toMatchObject({ flip: true })
    expect(db.flipDecision({ ...want, cutoff: '2020-01-02' }, { ...rep, cutoff: '2020-01-02' }, () => b, () => 'ok')).toEqual({ flip: false, why: 'date-replay' })
    expect(db.flipDecision({ ...want, anchor: null }, { ...rep, anchor: null }, () => b, () => 'ok')).toEqual({ flip: false, why: 'date-replay' })
    expect(db.flipDecision(want, { ...rep, anchor: '2015-03-12|160' }, () => b, () => 'ok')).toEqual({ flip: false, why: 'anchor' })
  })
  it('T10 the planner and the overlay carry a layer\'s own date', () => {
    const b = { front: 0, syms: ['AAA', 'AAA'], tfs: ['D', 'D'], anchs: [null, `${KEY}#1`], gen: 3 }
    expect(planRetarget(b, [{ sym: 'AAA', tf: 'D', anchor: `${KEY}#1` }]), 'held already').toEqual([])
    expect(planRetarget({ ...b, anchs: [null, null] }, [{ sym: 'AAA', tf: 'D', anchor: `${KEY}#1` }])).toHaveLength(1)
    expect(planRetarget(b, [{ sym: 'AAA', tf: 'D' }]), 'a layer at a date of its own does not hold the row').toHaveLength(1)
    const o = overlayWrite({ ...b, anchs: [null, null] }, (x) => ({ ...x, anchs: [null, `${KEY}#2`] }))({ gen: -1, hid: null })
    expect(withOverlay({ ...b, anchs: [null, null] }, o).anchs).toEqual([null, `${KEY}#2`])
    expect(withOverlay({ ...b, gen: 4 }, o).anchs, 'an overlay of an older press is ignored').toEqual(b.anchs)
    expect([layerAnchorOf(b, 0, 'W|1'), layerAnchorOf(b, 1, 'W|1'), layerAnchorOf({ anchs: [ANCHOR_PRESENT] }, 0, 'W|1')]).toEqual(['W|1', KEY, null])
  })
})
