// ⭐ (lane C, zero-network PR 2.1, goal A4) THE TIMEFRAME FLIP (chart/useDoubleBuffer.js, doubleBuffer.js):
//   T1 with no list beside the chart, the hidden layer holds the front's OWN symbol at the member's habitual next
//      timeframe (tfHabit.js; no history: the bar's next longer timeframe)
//   T2 a press of that timeframe, the hidden chart having REPORTED it with the store's bars of that key NOW: the FLIP
//      (roles swap, no layer changes symbol or timeframe, the paint recorded as a 'flip', the decision logged 'tf')
//   T3 the store's bars for that key moved on since the hidden chart reported: refused ('stale'), the normal switch
//   T4 a press of another timeframe than the one held: the normal switch ('shadow-other-tf'); the front takes the tf
//   T5 a view lock on the front that the hidden chart does not hold: 'view-lock'
//   T5c a timeframe refusal on the view logs its view detail (the pressed tf), T5d a flip logs none
//   T5e (2027-01-01, `uct.press.tfShort`; red first) a young ticker: the hidden chart's WHOLE series is shorter than the view: shown, where it
//       stands at the switch's own pin; T5f ⛔ not whole, off that pin, the pin not known, the key '0', the server's kill: the normal switch
//   T6 change-date mode: never a timeframe flip ('tf-replay')
//   T7 WITH a list: the hidden layer holds the row ahead at the front's timeframe; a timeframe press is the normal switch
//      and the hidden row follows the new timeframe (what both layers did before PR 2.1)
//   T8 a symbol and a timeframe change in one render: the normal switch of both ('sym-and-tf')
//   T9 after a timeframe flip the old front (the timeframe left) is retargeted to the new front's habitual next one
//   T11 (after #2947) at the date the member went to, the timeframe press carries the anchor and flips; another date refuses
//   T12 a hidden chart at another timeframe is never given a replay view lock
//   L1-L8 (T1, 2026-11-29) a VIEW LOCK on the front: the hidden chart is prepared as the timeframe switch leaves the front
//      (the lock kept, the pin of the front's width) and the press FLIPS onto exactly that, both ways, at several lock
//      states; a tick after the preparation refuses ('stale'); an unlocked front is as before
//   T10 PARITY: the flipped-to chart is exactly the chart a fresh render of (sym, tf) shows: the same symbol, timeframe,
//      session, settings and the very bars array the store gives that key now
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { fn(); return () => false } }))
const painted = vi.hoisted(() => [])
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: (...a) => { painted.push(a) } }))
const HC = vi.hoisted(() => ({ whole: false }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true, historyComplete: () => HC.whole }))

const { useDoubleBuffer, barsNowFor, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { __resetTfHabitForTests, noteTfPress } = await import('./tfHabit')
const { rightMarginBars } = await import('./rightMargin')
const { __setPressTfShortForTests, PRESS_TF_SHORT_KEY } = await import('./pressSwitch')
const { __resetChartSpeedForTests, CHART_SPEED_COOKIE } = await import('../../lib/chartSpeed')

const BAR = ['60', 'D', 'W']
const keyOf = (sym, tf) => chartKeyFor({ sym, resolvedTf: tf, showExtended: false, replayCutoff: null, hasOverride: false })
const bars = new Map()
const fresh = (sym, tf) => { const b = Object.freeze([sym, tf, Math.random()]); bars.set(keyOf(sym, tf), b); return b }
const settings = { look: 1 }
let scope
const member = { m: 1 }
const idle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(400) }) }
const meta = (width = 160) => { const toRight = -(width * 0.05); return { frame: { fromRight: toRight + width, toRight, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 } }
let panes
const base = () => ({ eligible: true, sym: 'AAA', tf: 'D', tfBar: BAR, settings, cutoff: null, scope, member, parentVis: null, panes: () => panes, layerEls: () => [] })
const mount = (over = {}) => renderHook((p) => useDoubleBuffer(p), { initialProps: { ...base(), ...over } })
const report = (h, i, sym, tf, cutoff = null) => act(() => { h.result.current.reporters[i]({ sym, tf, ext: false, bars: bars.get(keyOf(sym, tf)), cutoff }) })
const press = (h, over) => h.rerender({ ...base(), ...over })

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', undefined)
  painted.length = 0
  scope = {}
  bars.clear()
  for (const s of ['AAA', 'BBB']) for (const tf of ['5', '15', '60', 'D', 'W']) fresh(s, tf)
  __setDoubleBufferBarsSourceForTests((k) => bars.get(k) ?? null)
  panes = [0, 1].map(() => { const p = { m: meta(), focus: vi.fn() }; p.getDateMeta = () => p.m; p.viewDo = () => {}; return p })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests()
  __resetTfHabitForTests()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null) })

/** Mounted on AAA @ D (no list), both charts reported, the hidden layer on AAA @ W. */
async function ready(over = {}) {
  const h = mount(over)
  report(h, 0, 'AAA', over.tf ?? 'D')
  await idle()
  report(h, 1, h.result.current.syms[1], h.result.current.tfs[1])
  return h
}

describe('useDoubleBuffer: the timeframe flip', () => {
  it('T1 no list: the hidden layer holds the front symbol at the habitual next timeframe (no history: the next longer)', async () => {
    const h = mount()
    report(h, 0, 'AAA', 'D')
    expect(h.result.current.syms).toEqual(['AAA', 'AAA'])
    expect(h.result.current.tfs).toEqual(['D', 'W'])
  })

  it('T1b history: the timeframe the member goes to from here', async () => {
    noteTfPress('D', '60'); noteTfPress('D', '60')
    const h = mount()
    report(h, 0, 'AAA', 'D')
    expect(h.result.current.tfs).toEqual(['D', '60'])
  })

  it('T2 a press of the held timeframe FLIPS: roles swap, no layer changes, the flip recorded and logged as a tf press', async () => {
    const h = await ready()
    const handles = h.result.current.handles
    press(h, { tf: 'W' })
    expect(h.result.current.front).toBe(1)
    expect(h.result.current.syms[1]).toBe('AAA')
    expect(h.result.current.tfs[1]).toBe('W')
    expect(handles[1].state).toBe('visible')
    expect(handles[0].state).toBe('hidden')
    expect(db.doubleBufferStats().flips).toBe(1)
    expect(db.doubleBufferStats().log.at(-1)).toMatchObject({ sym: 'AAA@W', why: 'flip', press: 'tf' })
    expect(painted.some((a) => a[0] === 'AAA' && a[1] === 'W' && a[3] === 'flip' && a[4] === member)).toBe(true)
  })

  it('T3 the store moved on since the hidden chart reported: refused (stale), the normal switch', async () => {
    const h = await ready()
    fresh('AAA', 'W')
    press(h, { tf: 'W' })
    expect(h.result.current.front).toBe(0)
    expect(h.result.current.tfs[0]).toBe('W')
    expect(db.doubleBufferStats().why.stale).toBe(1)
  })

  it('T4 a press of another timeframe than the one held: the normal switch', async () => {
    const h = await ready()
    press(h, { tf: '60' })
    expect(h.result.current.front).toBe(0)
    expect(h.result.current.tfs[0]).toBe('60')
    expect(db.doubleBufferStats().why['shadow-other-tf']).toBe(1)
  })

  it('T5 a view lock on the front: refused (view-lock)', async () => {
    const h = await ready()
    panes[0].m = { ...meta(), frame: { ...meta().frame, locked: true, lock: { anchorFrac: 0.95, width: 160, tf: 'D' } } }
    press(h, { tf: 'W' })
    expect(h.result.current.front).toBe(0)
    expect(db.doubleBufferStats().why['view-lock']).toBe(1)
  })

  it('T5b CONTROL: the zoom widths differ: refused (view-zoom), as for a symbol press', async () => {
    const h = await ready()
    panes[0].m = meta(80)
    press(h, { tf: 'W' })
    expect(db.doubleBufferStats().why['view-zoom']).toBe(1)
  })

  it('T5c a timeframe press refused on the view logs what it compared, framed at the pressed timeframe (#3025 view detail)', async () => {
    const h = await ready()
    panes[0].m = meta(80)
    press(h, { tf: 'W' })
    const e = db.doubleBufferStats().log.at(-1)
    expect(e).toMatchObject({ sym: 'AAA@W', why: 'view-zoom', press: 'tf' })
    expect(e.view, 'the view detail of a timeframe refusal').toBeTruthy()
    expect(e.view.tf, 'framed at the pressed timeframe').toBe('W')
    expect(e.view.front).toBeTruthy()
    expect(e.view.shadow).toBeTruthy()
  })

  // a hidden chart of 50 rows under a 160-bar view: `slot` kept for a developing period, `off` bars from the pin, `over`: what it says of itself
  const young = ({ slot = 0, off = 0, gap = rightMarginBars(160, 1000), ...over } = {}) => {
    const toRight = -(gap + slot) + off
    return { ...meta(), rows: 50, pinReserve: slot, frame: { fromRight: toRight + 160, toRight, locked: false }, ...over }
  }
  const pressed = async (m, whole = true) => {
    const h = await ready()
    HC.whole = whole
    try { panes[1].m = m; press(h, { tf: 'W' }) } finally { HC.whole = false }
    const e = db.doubleBufferStats().log.at(-1)
    const out = [h.result.current.front, e.why, e.press]
    h.unmount()
    db.__resetDoubleBufferStatsForTests(); __resetTfHabitForTests()
    return out
  }
  it('T5e (red first) a young ticker, its whole series shorter than the view: shown, at the switch\'s own pin', async () => {
    for (const m of [young(), young({ slot: 1 }), young({ off: 0.4 }), young({ gap: 12, memberGapBars: 12 })]) expect(await pressed(m)).toEqual([1, 'flip', 'tf'])
  })

  it('T5f ⛔ not whole, off the pin, the pin not known, the key 0, the server\'s kill: the normal switch', async () => {
    const no = [0, 'view-short', 'tf']
    expect(await pressed(young(), false), 'its deep history is still due').toEqual(no)
    for (const [why, m] of [['three bars left of it', young({ off: 3 })], ['three bars right of it', young({ off: -3 })], ['the slot of a developing week not kept', { ...young(), pinReserve: 1 }],
      ['the member\'s own right margin', young({ memberGapBars: 12 })], ['no slot said', young({ pinReserve: null })], ['no plot width', young({ plotWidthPx: null })]]) expect(await pressed(m), why).toEqual(no)
    localStorage.setItem(PRESS_TF_SHORT_KEY, '0'); __setPressTfShortForTests(null)
    try { expect(await pressed(young()), 'the key').toEqual(no) } finally { localStorage.removeItem(PRESS_TF_SHORT_KEY); __setPressTfShortForTests(null) }
    document.cookie = `${CHART_SPEED_COOKIE}=0; path=/`; __resetChartSpeedForTests()
    try { expect(await pressed(young()), 'the server\'s kill').toEqual(no) } finally { document.cookie = `${CHART_SPEED_COOKIE}=; max-age=0; path=/`; __resetChartSpeedForTests() }
    expect(await pressed(young()), 'and back').toEqual([1, 'flip', 'tf'])
  })

  it('T5d CONTROL: a timeframe flip logs no view detail', async () => {
    const h = await ready()
    press(h, { tf: 'W' })
    const e = db.doubleBufferStats().log.at(-1)
    expect(e).toMatchObject({ why: 'flip', press: 'tf' })
    expect('view' in e).toBe(false)
  })

  it('T6 change-date mode with no list: no hidden chart at a habitual timeframe (it could never flip), the normal switch', async () => {
    const c = '2006-03-16'
    const h = mount({ cutoff: c })
    report(h, 0, 'AAA', 'D', c)
    await idle()
    expect(h.result.current.syms[1], 'a replay window loaded for a layer that can never flip (review of #3008, F4)').toBe(null)
    press(h, { tf: 'W', cutoff: c })
    expect(h.result.current.front).toBe(0)
    expect(h.result.current.tfs[0]).toBe('W')
  })

  it('T6b entering change-date mode after the habitual hidden chart loaded: it is dropped (it could never flip)', async () => {
    const h = await ready()
    expect(h.result.current.syms[1]).toBe('AAA')
    h.rerender({ ...base(), cutoff: '2006-03-16' })
    await idle()
    expect(h.result.current.syms[1]).toBe(null)
  })

  it('T12 (F5) a hidden chart at another timeframe is never given a REPLAY view lock', async () => {
    const h = await ready()
    const writes = []
    panes[1].viewDo = (op, f) => { if (op === 'restoreView') writes.push(f) }
    panes[0].m = { ...meta(), pinReserve: 0, replayLock: { barsFromRight: 30, width: 160 } }
    act(() => { h.result.current.viewChanged(0) })
    await idle()
    expect(writes).toEqual([])
  })

  it('T7 with a list: the hidden layer is the row ahead at the front tf, and follows a timeframe press', async () => {
    nf.publishScanNeighbors('AAA', ['BBB'], [])
    const h = mount()
    report(h, 0, 'AAA', 'D')
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
    expect(h.result.current.tfs).toEqual(['D', 'D'])
    press(h, { tf: 'W' })
    expect(h.result.current.front).toBe(0)
    expect(h.result.current.tfs).toEqual(['W', 'W'])
  })

  it('T8 a symbol and a timeframe in one render: the normal switch of both', async () => {
    const h = await ready()
    press(h, { sym: 'BBB', tf: 'W' })
    expect(h.result.current.front).toBe(0)
    expect(h.result.current.syms[0]).toBe('BBB')
    expect(h.result.current.tfs[0]).toBe('W')
    expect(db.doubleBufferStats().why['sym-and-tf']).toBe(1)
  })

  it('T9 after a timeframe flip, the old front is retargeted to the new front\'s habitual next timeframe', async () => {
    const h = await ready()
    noteTfPress('W', '60')   // what ChartWidget's setTf records for a later W -> 60 habit
    press(h, { tf: 'W' })
    await idle()
    expect(h.result.current.front).toBe(1)
    expect(h.result.current.syms[0]).toBe('AAA')
    expect(h.result.current.tfs[0]).toBe('60')
  })

  it('T10 PARITY: the flipped-to layer holds exactly what a fresh render of (AAA, W) would: barsNowFor of that key', async () => {
    const h = await ready()
    press(h, { tf: 'W' })
    const r = { sym: 'AAA', tf: 'W', ext: false, cutoff: null }
    expect(barsNowFor(r)).toBe(bars.get(keyOf('AAA', 'W')))
    // and a press back to D flips again (the old front still holds AAA @ D, reported, the store unchanged)
    press(h, { tf: 'D' })
    expect(h.result.current.front).toBe(0)
    expect(db.doubleBufferStats().flips).toBe(2)
  })
})

describe('useDoubleBuffer: the timeframe flip AT A DATE (after #2947)', () => {
  const A = '2016-06-14|165'
  const at = () => ({ frame: { fromRight: 4700, toRight: 4535, locked: false }, activeRange: null, priceAuto: true, replay: { mode: false },
    rows: 6000, anchor: { date: '2016-06-14', width: 165 }, anchorFrame: { fromRight: 4700, toRight: 4535 }, anchorEarliest: false })
  const reportAt = (h, i, sym, tf, anchor) => act(() => { h.result.current.reporters[i]({ sym, tf, ext: false, bars: bars.get(keyOf(sym, tf)), cutoff: null, anchor }) })
  it('T11 both layers at the date the member went to: a timeframe press flips, the want carrying the anchor', async () => {
    panes.forEach((p) => { p.m = at() })
    const h = mount({ anchor: A })
    reportAt(h, 0, 'AAA', 'D', A)
    await idle()
    expect(h.result.current.tfs).toEqual(['D', 'W'])
    reportAt(h, 1, 'AAA', 'W', A)
    press(h, { tf: 'W', anchor: A })
    expect(h.result.current.front).toBe(1)
    expect(db.doubleBufferStats().flips).toBe(1)
  })
  it('T11b CONTROL: the hidden chart drew at another date: refused (anchor)', async () => {
    panes.forEach((p) => { p.m = at() })
    const h = mount({ anchor: A })
    reportAt(h, 0, 'AAA', 'D', A)
    await idle()
    reportAt(h, 1, 'AAA', 'W', '2012-01-03|165')
    press(h, { tf: 'W', anchor: A })
    expect(h.result.current.front).toBe(0)
    expect(db.doubleBufferStats().why.anchor).toBe(1)
  })
})

describe('flipDecision: the timeframe-press form', () => {
  const want = { press: 'tf', sym: 'AAA', tf: 'W', ext: false, settings, cutoff: null }
  const rep = { sym: 'AAA', tf: 'W', ext: false, bars: ['x'], settings, cutoff: null }
  it('flips when everything matches, refuses another resolved timeframe, refuses replay', () => {
    expect(db.flipDecision(want, rep, () => rep.bars, () => 'ok')).toEqual({ flip: true, why: 'flip' })
    expect(db.flipDecision(want, { ...rep, tf: 'D' }, () => rep.bars, () => 'ok').why).toBe('tf')
    expect(db.flipDecision({ ...want, cutoff: '2006-01-03' }, { ...rep, cutoff: '2006-01-03' }, () => rep.bars, () => 'ok').why).toBe('tf-replay')
  })
  it('shadowTargetFor: the row ahead first, else the habitual timeframe, never the front itself', () => {
    expect(db.shadowTargetFor('AAA', 'D', 'W')).toEqual({ sym: 'AAA', tf: 'W' })
    expect(db.shadowTargetFor('AAA', 'D', 'D')).toBeNull()
    nf.publishScanNeighbors('AAA', ['BBB'], [])
    expect(db.shadowTargetFor('AAA', 'D', 'W')).toEqual({ sym: 'BBB', tf: 'D' })
  })
})

// ─── (T1, 2026-11-29) THE LOCKED TIMEFRAME FLIP ───────────────────────────────────────────────────────────────────
// The panes' restoreView applies the frame it is given to their meta (as StockChart's does: the range and the lock), so
// the mirror's preparation is what the press then reads. StockChart.tfFlipLockedParity.test.jsx proves, on the real
// component, that this preparation is exactly the normal switch's frame, lock and series.
describe('useDoubleBuffer: the timeframe flip under a VIEW LOCK (T1)', () => {
  const PW = 1000
  // (review of #3348, R3) the locked timeframe flip is proved between INTRADAY timeframes: 5m -> 15m (the bar's next longer)
  const IBAR = ['5', '15', '60']
  const I = { tf: '5', tfBar: IBAR }
  const CTX = { tf: '15', fromTf: '5' }
  // the pin the normal switch gives width w (StockChart tfChanged: pinNewestRange, then the library's clamp to the axis)
  const pinOf = (w, pw = PW) => {
    const g = Math.min(0.16, Math.max(0.05, 34 / pw))
    const toRight = -(w * g)
    return { fromRight: toRight + Math.min(w, pw / 0.1 - 1), toRight }
  }
  const lockedMeta = (w, lock, pw = PW) => ({ frame: { ...pinOf(w, pw), locked: true, lock }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: pw, pinReserve: 0, rows: 100000 })
  const applying = (p) => (op, f) => {
    if (op !== 'restoreView') return
    p.restored = (p.restored || 0) + 1
    p.m = { ...p.m, frame: { fromRight: f.fromRight, toRight: f.toRight, locked: !!f.locked, lock: f.lock ? { ...f.lock } : null }, replayLock: f.replayLock ?? null }
  }
  const LOCKS = [
    ['tagged with the front timeframe', { anchorFrac: 0.95, width: 160, tf: '5', top: null, bottom: null }],
    ['tagged with the timeframe pressed', { anchorFrac: 0.8, width: 90, tf: '15', top: null, bottom: null }],
    ['untagged (legacy)', { anchorFrac: 0.9, width: 200, tf: null, top: null, bottom: null }],
    ['panned into history', { anchorFrac: 1.6, width: 160, tf: '5', top: null, bottom: null }],
  ]
  async function lockedReady(lock, w = 160, pw = PW) {
    for (const p of panes) { p.m = { ...meta(), plotWidthPx: pw, pinReserve: 0, rows: 100000 }; p.viewDo = applying(p) }
    panes[0].m = lockedMeta(w, lock, pw)
    const h = await ready(I)
    act(() => { h.result.current.viewChanged(0) })
    await idle()
    return h
  }

  for (const [name, lock] of LOCKS) {
    it(`L1 the lock ${name}: the hidden chart is prepared at the switch's frame and lock, and the press flips onto it`, async () => {
      const h = await lockedReady(lock)
      expect(panes[1].restored, 'the mirror prepared the hidden chart').toBeGreaterThan(0)
      press(h, { ...I, tf: '15' })
      expect(h.result.current.front, 'flipped').toBe(1)
      expect(db.doubleBufferStats().log.at(-1)).toMatchObject({ sym: 'AAA@15', why: 'flip', press: 'tf' })
      // what the normal switch would show: the pin of the front's width, the front's lock kept
      const shown = panes[1].m.frame
      const normal = pinOf(160)
      expect(Math.abs(shown.fromRight - normal.fromRight)).toBeLessThan(1e-9)
      expect(Math.abs(shown.toRight - normal.toRight)).toBeLessThan(1e-9)
      expect({ locked: shown.locked, lock: shown.lock }).toEqual({ locked: true, lock })
    })
  }

  it('L2 both directions: 15 flips to the prepared pane, 5 flips back to the old front (prepared in turn)', async () => {
    const lock = LOCKS[0][1]
    noteTfPress('15', '5'); noteTfPress('15', '5')   // the member goes back to 5 from 15: the old front is kept there
    const h = await lockedReady(lock)
    press(h, { ...I, tf: '15' })
    expect(h.result.current.front).toBe(1)
    await idle()
    expect(h.result.current.tfs[0]).toBe('5')
    // the old front (AAA @ D), now hidden, is prepared from the new front at its next mirror
    act(() => { h.result.current.viewChanged(1) })
    await idle()
    press(h, { ...I, tf: '5' })
    expect(h.result.current.front, 'flipped back').toBe(0)
    expect(db.doubleBufferStats().flips).toBe(2)
    expect({ locked: panes[0].m.frame.locked, lock: panes[0].m.frame.lock }).toEqual({ locked: true, lock })
  })

  it('L3 zoomed out past the axis: the frame is the pin CLAMPED to the hidden chart\'s axis (its right edge kept)', async () => {
    const lock = { anchorFrac: 0.97, width: 4000, tf: '5', top: null, bottom: null }
    // the front's 310 px plot shows 3,099 bars at the library's minimum spacing (it clamped the lock's 4,000). The switch
    // SETTLES on that visible width pinned with the new chart's margin (its 300 px axis), clamped by the library to the
    // 2,999 bars that axis holds, the right edge kept
    const h = await lockedReady(lock, 4000, 310)
    panes[1].m = { ...panes[1].m, plotWidthPx: 300 }
    act(() => { h.result.current.viewChanged(0) })
    await idle()
    const f = panes[1].m.frame
    expect(panes[0].m.frame.fromRight - panes[0].m.frame.toRight).toBeCloseTo(3099, 6)
    expect(f.fromRight - f.toRight).toBeCloseTo(2999, 6)
    expect(f.toRight).toBeCloseTo(-(3099 * Math.min(0.16, 34 / 300)), 6)
    press(h, { ...I, tf: '15' })
    expect(h.result.current.front).toBe(1)
  })

  it('L3b a developing-slot reserve (D/W/M behind the period developing) is refused and never prepared', async () => {
    const lock = LOCKS[0][1]
    for (const p of panes) { p.m = { ...meta(), pinReserve: 0, rows: 100000 }; p.viewDo = applying(p) }
    panes[0].m = lockedMeta(160, lock)
    panes[1].m = { ...panes[1].m, pinReserve: 1 }
    const h = await ready(I)
    act(() => { h.result.current.viewChanged(0) })
    await idle()
    expect(panes[1].restored || 0, 'prepared under a reserve').toBe(0)
    expect(db.tfViewParity(panes[0].m, { ...lockedMeta(160, lock), pinReserve: 1 }, CTX)).toBe('view-reserve')
    expect(db.tfViewParity({ ...panes[0].m, pinReserve: 1 }, lockedMeta(160, lock), CTX)).toBe('view-reserve')
    press(h, { ...I, tf: '15' })
    expect(h.result.current.front).toBe(0)
  })

  it('L4 a tick after the preparation: refused (stale), the normal switch', async () => {
    const h = await lockedReady(LOCKS[0][1])
    fresh('AAA', '15')   // the store's AAA @ 15 moved on since the hidden chart reported
    press(h, { ...I, tf: '15' })
    expect(h.result.current.front).toBe(0)
    expect(h.result.current.tfs[0]).toBe('15')
    expect(db.doubleBufferStats().why.stale).toBe(1)
  })

  it('L5 refusals: a hidden chart without the lock, with another lock, off the pin, the pin unknown, short', async () => {
    const lock = LOCKS[0][1]
    const h = await lockedReady(lock)
    const prepared = panes[1].m
    const cases = [
      ['view-lock', { ...prepared, frame: { ...prepared.frame, locked: false, lock: null } }],
      ['view-lock', { ...prepared, frame: { ...prepared.frame, lock: { ...lock, width: 150 } } }],
      ['view-frame', { ...prepared, frame: { ...prepared.frame, toRight: prepared.frame.toRight + 0.2, fromRight: prepared.frame.fromRight + 0.2 } }],
      ['view-unknown', { ...prepared, pinReserve: null }],
      ['view-short', { ...prepared, rows: 50 }],
      ['view-price', { ...prepared, priceAuto: false }],
    ]
    for (const [why, m] of cases) expect(db.tfViewParity(panes[0].m, m, CTX), why).toBe(why)
    expect(db.tfViewParity(panes[0].m, prepared, CTX)).toBe('ok')
    // and the press refuses on one of them (the mirror is debounced: nothing re-prepares it within the press)
    panes[1].m = cases[2][1]
    press(h, { ...I, tf: '15' })
    expect(h.result.current.front).toBe(0)
    expect(db.doubleBufferStats().why['view-frame']).toBe(1)
  })

  it('L6 a date or a replay lock beside the front lock: never prepared, refused as before', () => {
    const lock = LOCKS[0][1]
    const front = lockedMeta(160, lock)
    const shadow = lockedMeta(160, lock)
    const bare = { ...shadow, frame: { ...shadow.frame, locked: false, lock: null } }
    expect(db.tfViewParity(front, shadow, CTX)).toBe('ok')
    expect(db.tfViewParity({ ...front, replayLock: { barsFromRight: 1, width: 160 } }, shadow, CTX)).toBe('view-lock')
    expect(db.tfViewParity(front, { ...shadow, replayLock: { barsFromRight: 1, width: 160 } }, CTX)).toBe('view-lock')
    expect(db.tfMirrorFrameFor({ ...front, anchor: { date: '2020-01-02', width: 160 } }, bare, CTX)).toBe(null)
    expect(db.tfMirrorFrameFor({ ...front, replayLock: { barsFromRight: 1, width: 160 } }, bare, CTX)).toBe(null)
    expect(db.tfMirrorFrameFor({ ...front, priceAuto: false }, bare, CTX)).toBe(null)
    expect(db.tfMirrorFrameFor(front, bare, CTX)).toMatchObject({ locked: true, lock, replayLock: null })
    // D / W / M on either side: refused, never prepared ('view-dwm'); a timeframe unknown: likewise
    for (const ctx of [{ tf: 'W', fromTf: 'D' }, { tf: 'D', fromTf: 'W' }, { tf: 'D', fromTf: 'D' }, { tf: 'W', fromTf: '5' }, { tf: 'M', fromTf: '5' }, { tf: 'D', fromTf: '240' }, { tf: 'D', fromTf: null }, { tf: '15', fromTf: 'M' }, { tf: '15', fromTf: null },
      { tf: '3M', fromTf: '5' }, { tf: '12M', fromTf: '5' }, { tf: '2D', fromTf: '5' }, { tf: '2W', fromTf: '5' }, { tf: '5', fromTf: '2D' },
      { tf: '1h', fromTf: '5' }, { tf: '1440', fromTf: '5' }, { tf: '05', fromTf: '5' }, { tf: '', fromTf: '5' },
      // custom minute codes: not proved (StockChart.tfFlipLockedParity R5), refused both ways
      { tf: '240', fromTf: '60' }, { tf: '5', fromTf: '240' }, { tf: '120', fromTf: '30' }, { tf: '45', fromTf: '15' }, { tf: '15', fromTf: '45' }]) {
      expect(db.tfViewParity(front, shadow, ctx), JSON.stringify(ctx)).toBe('view-dwm')
      expect(db.tfMirrorFrameFor(front, bare, ctx), JSON.stringify(ctx)).toBe(null)
    }
    // (2026-12-03, R8) FROM D / W into a native intraday timeframe: proved on the real component, flips
    for (const ctx of [{ tf: '60', fromTf: '1' }, { tf: '30', fromTf: '15' }, { tf: '1', fromTf: '60' }, { tf: '15', fromTf: '5' }, { tf: '60', fromTf: 'D' }, { tf: '15', fromTf: 'W' }, { tf: '5', fromTf: 'D' },
      // (2026-12-04, R9) an intraday timeframe INTO D (today's bar in D's rows: no reserve)
      { tf: 'D', fromTf: '5' }, { tf: 'D', fromTf: '60' }, { tf: 'D', fromTf: '1' }]) {
      expect(db.tfViewParity(front, shadow, ctx), 'an intraday pair ' + JSON.stringify(ctx)).toBe('ok')
    }
    // (R9c) into D with a developing-slot reserve on the hidden chart: refused, never prepared
    expect(db.tfViewParity(front, { ...shadow, pinReserve: 1 }, { tf: 'D', fromTf: '5' })).toBe('view-reserve')
    expect(['1', '5', '15', '30', '60', 1, 5].every(db.lockedFlipTf)).toBe(true)
    expect(['2', '45', '120', '240', 'D', 'W', 'M', '3M', '12M', '2D', '2W', '1h', '1440', '05', '0', '', null, undefined].some(db.lockedFlipTf)).toBe(false)
  })

  it('L7 an UNLOCKED front is as before: a hidden chart holding a lock refuses, an unlocked one flips at the same width', () => {
    expect(db.tfViewParity(meta(), { ...meta(), frame: { ...meta().frame, locked: true, lock: LOCKS[0][1] } }, CTX)).toBe('view-lock')
    expect(db.tfViewParity(meta(), meta(), CTX)).toBe('ok')
    expect(db.tfViewParity(meta(160), meta(80), CTX)).toBe('view-zoom')
    // the unlocked path keeps the half-bar tolerance it had
    expect(db.tfViewParity(meta(), { ...meta(), frame: { ...meta().frame, toRight: meta().frame.toRight + 0.3, fromRight: meta().frame.fromRight + 0.3 } }, CTX)).toBe('ok')
    expect(db.tfMirrorFrameFor(meta(), meta(), CTX)).toBe(null)
  })

  it('L8 a hidden pane on ANOTHER symbol at another timeframe (the row ahead, not yet retargeted) is never given the timeframe pin', async () => {
    db.__resetRetargetLaneForTests()
    nf.publishScanNeighbors('AAA', ['BBB'], [])
    for (const p of panes) { p.m = { ...meta(), pinReserve: 0, rows: 100000 }; p.viewDo = applying(p) }
    const h = mount(I)
    report(h, 0, 'AAA', '5')
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
    db.requestRetarget({ another: 'widget' }, () => true)   // another widget's retarget holds the page's lane (400 ms)
    press(h, { ...I, tf: '15' })      // the normal switch; the hidden row's retarget to W waits in the lane
    expect(h.result.current.tfs).toEqual(['15', '5'])
    panes[0].m = lockedMeta(160, LOCKS[0][1])
    act(() => { h.result.current.viewChanged(0) })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })   // the mirror ran; the lane (400 ms) not yet released
    expect(h.result.current.tfs, 'still the row at the old timeframe').toEqual(['15', '5'])
    expect(panes[1].restored || 0, 'BBB @ 5 given the front lock at the AAA @ 15 pin').toBe(0)
  })
})
