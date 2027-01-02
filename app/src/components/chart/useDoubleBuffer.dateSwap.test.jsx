// ⚡⚡ (2027-01-01, `uct.press.dateSwap`) A DATE PRESS MAY SWAP (chart/useDoubleBuffer.js `dateDraft`, doubleBuffer.js dateViewParity /
// `press: 'date'`, dateSwap.js). While a whole date stands in the date box the hidden chart holds the front's ticker at that date.
//   A1 no draft: the hidden layer holds the next ticker and no date of its own; a date gone to is no press of this hook (control)
//   A2 a draft: the hidden layer takes the front's ticker and timeframe at `date|width`, drawn unsplit, in a task of its own
//   A3 Enter at that very key SWAPS: no layer moves ticker, timeframe or date, one decision, one paint; the next ticker follows
//   A4 from a date to another date: the chart left keeps the date it drew
//   B1 ⛔ refused, each the jump as it was (the front stays, no layer state written): the date before the first candle, the
//      chart off its frame, another width or day on it, a candle changed, a report of another date, a short history still
//      loading, a device copy held back, no report yet
//   B2 ⛔ Enter at another day or width than typed: not a date press at all
//   B3 ⛔ change-date mode: no date on the hidden layer
//   B4 the draft left (blur, Escape): the next ticker comes back, and the same date later is no date press
//   B6 ⛔ (review of #7115) something in the member's hand on the chart shown: the jump as it was, and it stays in hand; a ticker press as before
//   C1 ⛔ with a date of its own a layer answers no other press (a ticker, a timeframe, the early question)
//   C2 a hold issued for a date ends on a report at that date only; the row left reports nothing
//   D  the pure half
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { const t = setTimeout(fn, 1); return () => clearTimeout(t) } }))   // after the press, as on a page
const painted = vi.hoisted(() => [])
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: (...a) => { painted.push(a) } }))
const S = vi.hoisted(() => ({ pending: false, hold: null, whole: false }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => S.pending, deepUnavailable: () => false, lakePending: () => true, historyComplete: () => S.whole, deviceHold: () => S.hold, savedHold: () => null }))

const { useDoubleBuffer, planRetarget, withOverlay, overlayWrite, anchorOfKey, layerAnchorOf, takeHold, reportNamesRow, reportOfLeftRow, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const fr = await import('./flipReady')
const { MIN_BAR_SPACING } = await import('./zoomOutLimit')
const { createWidgetChoices } = await import('./widgetChoices')
const { __resetTfHabitForTests } = await import('./tfHabit')

const DATE = '2026-10-15'
const KEY = `${DATE}|160`
const keyOf = (sym, tf) => chartKeyFor({ sym, resolvedTf: tf, showExtended: false, replayCutoff: null, hasOverride: false })
const bars = new Map()
const fresh = (sym, tf) => { const b = Object.freeze([{ t: 1, o: 1, h: 1, l: 1, c: Math.random(), v: 1 }, { t: 2, o: 1, h: 1, l: 1, c: 1, v: 1 }]); bars.set(keyOf(sym, tf), b); return b }
const S0 = Object.freeze({ look: 1 })
const meta = (over = {}) => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000, rows: 5000, ...over })
/** a chart anchored at `key`, sitting at the frame its anchor gives: the date's bar is the 401st from the newest */
const dated = (key = KEY, over = {}) => {
  const a = anchorOfKey(key)
  const f = { fromRight: 400 + a.width - 0.5, toRight: 400 - 0.5 }
  return meta({ frame: { ...f, locked: false }, anchor: a, anchorFrame: f, anchorEarliest: false, ...over })
}
let panes, props, hist, member
const mount = (over = {}) => {
  hist = []
  props = { eligible: true, sym: 'AAA', tf: 'D', tfBar: ['D'], settings: S0, cutoff: null, anchor: null, dateDraft: null, scope: {}, member, parentVis: null, panes: () => panes, layerEls: () => [], ...over }
  return renderHook((p) => { const r = useDoubleBuffer(p); hist.push(r); return r }, { initialProps: props })
}
const go = (h, over) => { props = { ...props, ...over }; h.rerender(props) }
const now = (h) => h.result.current
const back = (h) => 1 - now(h).front
/** layer `i`'s chart reports a pass of what it holds, at the date it draws at */
const report = (h, i, over = {}) => act(() => {
  const r = now(h)
  if (!r.syms[i]) return
  const anchor = layerAnchorOf(r, i, props.anchor)
  panes[i].m = anchor ? dated(anchor) : meta()
  r.reporters[i]({ sym: r.syms[i], tf: r.tfs[i], ext: false, bars: bars.get(keyOf(r.syms[i], r.tfs[i])), cutoff: props.cutoff || null, anchor, ...over })
})
const idle = async (ms = 600) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const settle = async (h) => { for (let k = 0; k < 3; k++) { report(h, 0); report(h, 1); await idle() } }
const log = () => db.doubleBufferStats().log

/** the memory the device reports (navigator.deviceMemory; undefined: none, as Safari and Firefox) */
const memory = (gb) => Object.defineProperty(globalThis.navigator, 'deviceMemory', { configurable: true, value: gb })
beforeEach(() => {
  memory(8)
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', undefined)
  painted.length = 0; bars.clear(); S.pending = false; S.hold = null; S.whole = false; member = { m: 1 }
  for (const s of ['AAA', 'BBB', 'CCC']) for (const tf of ['60', 'D', 'W']) fresh(s, tf)
  __setDoubleBufferBarsSourceForTests((k) => bars.get(k.replace(/@to=\d+$/, '')) ?? null)   // (an intraday chart's window at a date: the same rows here)
  panes = [0, 1].map(() => { const p = { m: meta(), focus: vi.fn(), viewDo: vi.fn() }; p.getDateMeta = () => p.m; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests(); db.__setDoubleBufferForTests(true)
  __resetTfHabitForTests()
})
afterEach(() => { memory(undefined); vi.useRealTimers(); vi.unstubAllGlobals(); nf.__setNeighborFramesForTests(null); db.__setDoubleBufferForTests(null); __setDoubleBufferBarsSourceForTests(null) })

/** AAA shown, the hidden layer on the list's next ticker, both drawn */
async function ready(over = {}) {
  nf.publishScanNeighbors('AAA', ['BBB'], ['CCC'])
  const h = mount(over)
  await settle(h)
  expect([now(h).syms, now(h).anchs], 'the start').toEqual([['AAA', 'BBB'], [null, null]])
  return h
}
/** ready, a date typed, its chart drawn on the hidden layer */
async function typed(over = {}, key = KEY) {
  const h = await ready(over)
  go(h, { dateDraft: key })
  await settle(h)
  expect([now(h).syms, now(h).anchs], 'the date is drawn').toEqual([['AAA', 'AAA'], [null, key]])
  return h
}

describe('a date press may swap', () => {
  it('A1 CONTROL no draft: the next ticker is held at no date of its own, and a date gone to is no press here', async () => {
    const h = await ready()
    go(h, { anchor: KEY })
    expect([now(h).front, now(h).syms, now(h).anchs, log().length]).toEqual([0, ['AAA', 'BBB'], [null, null], 0])
  })

  it('A2 a draft: the front\'s own row at the date typed, in a task of its own, drawn unsplit', async () => {
    const h = await ready()
    go(h, { dateDraft: KEY })
    expect(now(h).syms, 'not in the keystroke').toEqual(['AAA', 'BBB'])
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect([now(h).syms, now(h).tfs.map(String), now(h).anchs]).toEqual([['AAA', 'AAA'], ['D', 'D'], [null, KEY]])
    expect(now(h).handles[1].typedAimUntil, 'unsplit, and its store changes at once').toBeGreaterThan(performance.now())
  })

  it('A3 Enter on it SWAPS: nothing of a layer moves, one decision, one paint; then the next ticker at the date', async () => {
    const h = await typed()
    const was = now(h)
    const n = hist.length
    painted.length = 0
    go(h, { anchor: KEY, dateDraft: null })
    const r = now(h)
    expect(r.front).toBe(1)
    expect([r.syms, r.tfs], 'no layer changes its ticker or timeframe').toEqual([was.syms, was.tfs])
    expect(r.anchs, 'the one shown follows the widget, the one hidden stays at the present').toEqual([db.ANCHOR_PRESENT, null])
    expect([0, 1].map((i) => layerAnchorOf(r, i, KEY)), 'so neither chart is handed another date').toEqual([null, KEY])
    expect(r.handles.map((x) => x.state)).toEqual(['hidden', 'visible'])
    expect(hist.slice(n).every((x) => x.front === 1 || x === hist[n]), 'the swap is the press\'s own render').toBe(true)
    expect(log()).toHaveLength(1)
    expect(log()[0]).toMatchObject({ sym: 'AAA', why: 'flip', press: 'date' })
    expect(painted.map((a) => [a[0], a[1], a[3]])).toEqual([['AAA', 'D', 'flip']])
    await settle(h)
    expect([now(h).front, now(h).syms, now(h).anchs], 'after the paint the next ticker, at the widget\'s date').toEqual([1, ['BBB', 'AAA'], [null, null]])
    go(h, { sym: 'BBB' })
    expect([now(h).front, log().at(-1)], 'and a press on it swaps, at the date').toMatchObject([0, { why: 'flip', press: 'sym' }])
  })

  it('A4 from a date to another: the chart left keeps the date it drew, and the date typed again swaps back', async () => {
    const D0 = '2026-09-01|160'
    const h = await typed({ anchor: D0 })
    go(h, { anchor: KEY, dateDraft: null })
    expect([now(h).front, now(h).anchs]).toEqual([1, [D0, null]])
    report(h, 0)
    go(h, { dateDraft: D0 })
    await settle(h)
    go(h, { anchor: D0, dateDraft: null })
    expect([now(h).front, now(h).anchs, log().map((x) => x.why)]).toEqual([0, [null, KEY], ['flip', 'flip']])
  })

  const refused = (name, spoil, why) => it(`B1 refused, the jump as it was: ${name}`, async () => {
    const h = await typed()
    await spoil(h)
    const was = now(h)
    go(h, { anchor: KEY, dateDraft: null })
    const r = now(h)
    expect([r.front, r.syms, r.tfs], 'the front stays').toEqual([0, was.syms, was.tfs])
    expect(r.anchs, 'no state of the layers is written').toBe(was.anchs)
    expect([db.doubleBufferStats().flips, log().map((x) => [x.why, x.press])]).toEqual([0, [[why, 'date']]])
    expect(painted).toEqual([])
    await settle(h)
    expect([now(h).syms, now(h).anchs], 'then the next ticker').toEqual([['AAA', 'BBB'], [null, null]])
    expect(log(), 'decided once').toHaveLength(1)
  })
  refused('the date is before the first candle', () => { S.whole = true; panes[1].m = dated(KEY, { anchorEarliest: true }) }, 'view-anchor')
  refused('the chart is off the frame its date gives', () => { panes[1].m = dated(KEY, { frame: { fromRight: 300, toRight: 140, locked: false } }) }, 'view-frame')
  refused('the chart holds another width', () => { panes[1].m = dated(`${DATE}|90`) }, 'view-anchor')
  refused('the chart holds the day before', () => { panes[1].m = dated('2026-10-14|160') }, 'view-anchor')
  refused('a closed candle changed', () => { fresh('AAA', 'D') }, 'stale')
  refused('the chart last drew another day', (h) => { const m = panes[1].m; report(h, 1, { anchor: '2026-10-14|160' }); panes[1].m = m }, 'anchor')
  refused('its rows end inside the lookback and older ones are due', () => { panes[1].m = dated(KEY, { rows: 400 + 170 }); S.pending = true }, 'shadow-short')
  refused('its rows do not reach the left edge', () => { panes[1].m = dated(KEY, { rows: 400 + 100 }) }, 'view-short')
  refused('a hand-set price scale on the chart shown', () => { panes[0].m = meta({ priceAuto: false }) }, 'view-price')
  refused('its device copy may not be shown yet', () => { S.hold = 'behind' }, 'device-hold')

  it('B1 CONTROL Enter in the very frame of the hidden chart\'s pass: the chart reads at the old frame and says the date\'s is stated, and it swaps', async () => {
    const at = async (m) => {
      const h = await typed()
      report(h, 1)
      panes[1].m = m
      go(h, { anchor: KEY, dateDraft: null })
      h.unmount()
      return [now(h).front, log().at(-1).why]
    }
    const old = { fromRight: 152, toRight: -8, locked: false }
    expect(await at(dated(KEY, { frame: old, anchorUndrawn: true }))).toEqual([1, 'flip'])
    expect(await at(dated(KEY, { frame: old, anchorUndrawn: false })), 'not stated, or drawn and still there: refused').toEqual([0, 'view-frame'])
    expect(await at({ ...dated('2026-10-14|160'), frame: old, anchorUndrawn: true }), 'another day is refused all the same').toEqual([0, 'view-anchor'])
    expect(await at(dated(KEY, { frame: old, rows: 500, anchorUndrawn: true })), 'and rows that do not reach the date\'s own left edge').toEqual([0, 'view-short'])
  })

  it('B1 CONTROL a daily chart of a young name, its whole history drawn and short of the view, swaps; an intraday window does not', async () => {
    for (const [tf, front] of [['D', 1], ['60', 0]]) {
      const h = await typed({ tf, tfBar: [tf] })
      S.whole = true
      panes[1].m = dated(KEY, { rows: 400 + 100 })
      go(h, { anchor: KEY, dateDraft: null })
      expect([tf, now(h).front, log().at(-1).why]).toEqual([tf, front, front ? 'flip' : 'view-short'])
      h.unmount(); S.whole = false
    }
  })

  it('B1 CONTROL a view wider than the chart\'s own axis holds: at the frame the library clamps it to, it swaps', async () => {
    const h = await typed()
    const most = 90 / MIN_BAR_SPACING - 1, K = `${DATE}|${most + 40}`
    go(h, { dateDraft: K }); await settle(h)
    panes[1].m = dated(K, { plotWidthPx: 90, frame: { fromRight: 399.5 + most, toRight: 399.5, locked: false } })
    go(h, { anchor: K, dateDraft: null })
    expect([now(h).front, log().at(-1).why]).toEqual([1, 'flip'])
  })

  it('B1 CONTROL the same short rows with nothing older to come swap', async () => {
    const h = await typed()
    panes[1].m = dated(KEY, { rows: 400 + 170 })
    go(h, { anchor: KEY, dateDraft: null })
    expect(now(h).front).toBe(1)
  })

  it('B1 Enter before the hidden chart has drawn: the jump as it was', async () => {
    const h = await ready()
    go(h, { dateDraft: KEY })
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    go(h, { anchor: KEY, dateDraft: null })
    expect([now(h).front, log().map((x) => x.why)]).toEqual([0, ['shadow-unreported']])
  })

  it.each([['another width', `${DATE}|200`], ['the next day', '2026-10-16|160']])('B2 Enter at %s than typed: no date press, no layer shown', async (_n, anchor) => {
    const h = await typed()
    go(h, { anchor, dateDraft: null })
    expect([now(h).front, log().length]).toEqual([0, 0])
    await settle(h)
    expect([now(h).syms, now(h).anchs]).toEqual([['AAA', 'BBB'], [null, null]])
  })

  it('B3 change-date mode: no layer takes the date', async () => {
    const h = await ready({ cutoff: '2026-11-01' })
    go(h, { dateDraft: KEY })
    await settle(h)
    expect(now(h).anchs).toEqual([null, null])
    go(h, { anchor: KEY, dateDraft: null })
    expect([now(h).front, log().length]).toEqual([0, 0])
  })

  it('B4 the box is left: the next ticker comes back, and that date reached later is no date press', async () => {
    const h = await typed()
    go(h, { dateDraft: null })
    go(h, { anchor: KEY })
    expect([now(h).front, log().length], 'a step button that lands on it').toEqual([0, 0])
    await settle(h)
    expect([now(h).syms, now(h).anchs]).toEqual([['AAA', 'BBB'], [null, null]])
  })

  it('B5 a row under the mouse named after the date leads; the date again once the name is over', async () => {
    const h = await typed()
    await idle(5)
    act(() => { nf.publishTypedNext('AAA', 'CCC') })
    await settle(h)
    expect([now(h).syms, now(h).anchs]).toEqual([['AAA', 'CCC'], [null, null]])
    await idle(nf.TYPED_NEXT_MS + 200)
    await settle(h)
    expect([now(h).syms, now(h).anchs]).toEqual([['AAA', 'AAA'], [null, KEY]])
  })

  // (a date moves neither the ticker nor the timeframe, so one chart keeps what is in hand: the tool, a first point, the selected drawing)
  it('B6 (red first) something in hand on the chart shown: the jump as it was, and it stays; a ticker press swaps and puts it down as before', async () => {
    const choices = createWidgetChoices(), drop = vi.fn()
    const h = await typed({ choices })
    choices.layers[0].hands.add({ drop })
    go(h, { anchor: KEY, dateDraft: null })
    expect([now(h).front, log().map((x) => [x.why, x.press])]).toEqual([0, [['view-choice', 'date']]])
    await settle(h)
    expect([drop.mock.calls.length, now(h).syms, now(h).anchs], 'still in hand, and the next ticker is prepared').toEqual([0, ['AAA', 'BBB'], [null, null]])
    go(h, { sym: 'BBB' })
    expect([now(h).front, log().at(-1).why], 'CONTROL a ticker press').toEqual([1, 'flip'])
    await idle(3000)
    expect(drop).toHaveBeenCalledTimes(1)
  })

  it('B6 CONTROL nothing in hand: it swaps', async () => {
    const h = await typed({ choices: createWidgetChoices() })
    go(h, { anchor: KEY, dateDraft: null })
    expect([now(h).front, log().at(-1).why]).toEqual([1, 'flip'])
  })

  it('C1 a layer at a date of its own answers no other press', async () => {
    const h = await typed()
    go(h, { sym: 'BBB' })
    expect([now(h).front, log().at(-1).why], 'the next ticker: its own switch').toEqual([0, 'shadow-other-row'])
    report(h, 0)
    // AAA again at once: the hidden layer still holds AAA, at the date
    expect(now(h).syms).toEqual(['BBB', 'AAA'])
    expect([fr.flipReadyFor(member, 'AAA'), fr.flipSwapCan(member, 'AAA')], 'the early questions').toEqual([false, false])
    go(h, { sym: 'AAA' })
    expect([now(h).front, log().at(-1).why]).toEqual([0, 'shadow-other-row'])
    expect(db.doubleBufferStats().flips).toBe(0)
  })

  it('C1 a timeframe press with a date typed: its own switch', async () => {
    const h = await typed()
    go(h, { tf: 'W' })
    expect([now(h).front, db.doubleBufferStats().flips, log().at(-1).press]).toEqual([0, 0, 'tf'])
  })

  it('C2 the date typed again with another day: the old day\'s late pass is not the new one\'s', async () => {
    const h = await typed()
    const K2 = '2026-10-20|160'
    go(h, { dateDraft: K2 })
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(now(h).anchs).toEqual([null, K2])
    report(h, 1, { anchor: KEY })
    panes[1].m = dated(K2)
    go(h, { anchor: K2, dateDraft: null })
    expect([now(h).front, log().map((x) => x.why)]).toEqual([0, ['shadow-unreported']])
  })
})

describe('a date press: the pure half', () => {
  const A = { date: DATE, width: 160 }
  it('D1 dateViewParity: that date, that width, at the frame it gives', () => {
    expect(db.dateViewParity(meta(), dated(), A)).toBe('ok')
    expect(db.dateViewParity(dated('2026-09-01|90'), dated(), A), 'the front may stand anywhere').toBe('ok')
    for (const [m, want, why] of [[meta(), A, 'view-anchor'], [dated(), null, 'view-anchor'], [dated(), { date: DATE, width: 0 }, 'view-anchor'], [dated(KEY, { anchorFrame: null }), A, 'view-anchor'],
      [dated(KEY, { replay: { on: true } }), A, 'replay'], [dated(KEY, { rows: 500 }), A, 'view-short']]) expect(db.dateViewParity(meta(), m, want)).toBe(why)
    // wider than the axis holds (12 px: 119 bars): the frame clamped at its right edge, and no other
    const clamp = (toRight) => dated(KEY, { plotWidthPx: 12, frame: { fromRight: toRight + 12 / MIN_BAR_SPACING - 1, toRight, locked: false } })
    expect([399.5, 420].map((t) => db.dateViewParity(meta(), clamp(t), A))).toEqual(['ok', 'view-frame'])
    expect(db.dateViewParity(meta(), dated(KEY, { plotWidthPx: 12 }), A), 'stated in full, the cut to the axis comes with the draw').toBe('ok')
    expect(db.dateViewParity(meta(), dated(KEY, { plotWidthPx: 12, rows: 500 }), A), '...and then it needs the rows of the full width').toBe('view-short')
    expect(db.dateViewParity(meta(), dated(KEY, { plotWidthPx: 12, frame: { fromRight: 399.5 + 140, toRight: 399.5, locked: false } }), A), 'neither in full nor cut').toBe('view-frame')
    expect(db.dateViewParity(null, dated(), A)).toBe('view-unknown')
    expect(db.rowsAtDate(dated())).toBe(5000 - 400)
    expect(db.rowsAtDate(meta())).toBe(0)
  })
  it('D2 flipDecision: never in change-date mode, never to the present', () => {
    const b = Object.freeze([1])
    const rep = { sym: 'AAA', tf: 'D', ext: false, bars: b, settings: S0, cutoff: null, anchor: KEY }
    const want = { ...rep, press: 'date' }
    expect(db.flipDecision(want, rep, () => b, () => 'ok')).toMatchObject({ flip: true })
    expect(db.flipDecision({ ...want, cutoff: 'x' }, { ...rep, cutoff: 'x' }, () => b, () => 'ok').why).toBe('date-replay')
    expect(db.flipDecision({ ...want, anchor: null }, { ...rep, anchor: null }, () => b, () => 'ok').why).toBe('date-replay')
  })
  it('D3 the plan, the overlay, the hold and the report carry the layer\'s own date', () => {
    const b = { front: 0, syms: ['AAA', 'AAA'], tfs: ['D', 'D'], anchs: [null, KEY], gen: 3 }
    const T = { sym: 'AAA', tf: 'D', anch: KEY }
    expect(planRetarget(b, [T])).toEqual([])
    expect(planRetarget({ ...b, anchs: [null, null] }, [T])).toEqual([[1, T]])
    expect(planRetarget(b, [{ sym: 'AAA', tf: 'D' }])).toHaveLength(1)
    const o = overlayWrite({ ...b, anchs: [null, null] }, (x) => ({ ...x, anchs: [null, KEY] }))({ gen: -1, hid: null })
    expect(o.hid).toEqual({ 1: { sym: 'AAA', tf: 'D', anch: KEY } })
    expect(withOverlay({ ...b, anchs: [null, null] }, o).anchs).toEqual([null, KEY])
    expect(withOverlay({ ...b, anchs: [null, null], gen: 4 }, o).anchs, 'planned under an older press').toEqual([null, null])
    const holds = [null, { sym: 'AAA', tf: 'D' }]
    expect(takeHold(holds, 1, T, () => ({ ...T }))).toBe(true)
    expect(takeHold(holds, 1, T, () => ({}))).toBe(false)
    const r = (anchor) => ({ sym: 'AAA', tf: 'D', anchor })
    expect([null, KEY].map((a) => reportNamesRow(r(a), b, 1))).toEqual([false, true])
    expect([null, KEY].map((a) => reportNamesRow(r(a), { ...b, anchs: [null, db.ANCHOR_PRESENT] }, 1, KEY))).toEqual([true, false])
    expect([null, KEY].map((a) => reportOfLeftRow(r(a), { sym: 'AAA', tf: 'D' }, b, 1))).toEqual([true, false])
  })
})
