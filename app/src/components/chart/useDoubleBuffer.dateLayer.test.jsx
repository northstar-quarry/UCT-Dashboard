// ⭐ (2026-12-02) THE DATE LAYER (chart/useDoubleBuffer.js `dateDraft`, doubleBuffer.js dateViewParity / `press: 'date'`).
// While a member types a date in a chart's date box, a four-layer widget draws the front's symbol and timeframe AT that
// date on a hidden layer; Go flips to it. Measurement key `uct.dateLayer` (default off).
//   D1 no draft: no layer is forced to a date (control)
//   D2 a draft: one hidden layer takes the front's symbol and timeframe at the draft's `date|width`, first in line
//   D3 Go at that very anchor FLIPS: no layer changes symbol or timeframe, the shown layer follows the widget, every
//      other layer is held at the date it drew (the present) and is re-targeted after the paint; logged `press: 'date'`
//   D4 ⛔ refusals, each today's path: the date before the chart's rows (anchorEarliest), the chart off the frame its
//      anchor gives, a tick after it was prepared ('stale'), a report drawn under another anchor
//   D5 ⛔ Go at another zoom than the draft (another `date|width`): not a date press at all, today's path, nothing logged
//   D6 the key off / three layers / change-date mode: no date layer, and Go is today's path with nothing logged
//   D7 ⛔ after a date flip a layer held at the PRESENT flips to nothing: a symbol press to its row is a normal switch
//   D8 intraday: the flip asks the store for the WINDOW at the date (the key the dated chart read), not the plain key
//   D9 the pure half: dateViewParity, flipDecision's 'date-replay', anchorOfKey, planRetarget and the overlay with dates
//   D10 ⛔ (merge with #3711/#3727) a hold ends only on a report AT THE DATE it was issued for: the old chart's late pass of
//       the same symbol and timeframe at another date neither ends it, nor is taken as the same hold, nor ends the prompt
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../utils/afterPaint', () => ({ afterPaint: (fn) => { fn(); return () => false } }))
vi.mock('./paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), heldRows: () => 0, deepPending: () => true, lakePending: () => true, historyComplete: () => false }))

const { useDoubleBuffer, planRetarget, withOverlay, overlayWrite, anchorOfKey, holdNamesAnchor, takeHold, reportNamesRow, __setDoubleBufferBarsSourceForTests } = await import('./useDoubleBuffer')
const { chartKeyFor } = await import('./useBarSnapshotBars')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')
const { __resetTfHabitForTests } = await import('./tfHabit')
const bv = await import('./boardVisibility')

const DATE = '2026-10-15'
const KEY = `${DATE}|160`
const keyOf = (sym, tf) => chartKeyFor({ sym, resolvedTf: tf, showExtended: false, replayCutoff: null, hasOverride: false })
const bars = new Map()
const asked = []
const fresh = (sym, tf) => { const b = Object.freeze([sym, tf, Math.random()]); bars.set(keyOf(sym, tf), b); return b }
const S0 = Object.freeze({ look: 1 })
const meta = (over = {}) => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000, rows: 5000, ...over })
/** the view of a chart anchored at `key`, sitting at the frame its anchor gives */
const dated = (key = KEY, over = {}) => { const a = anchorOfKey(key); return meta({ frame: { fromRight: 400 + a.width, toRight: 400, locked: false }, anchor: a, anchorFrame: { fromRight: 400 + a.width, toRight: 400 }, anchorEarliest: false, ...over }) }
let panes
let props
let hist = []
const base = (over = {}) => ({ eligible: true, sym: 'AAA', tf: 'D', tfBar: ['D'], layers: 4, settings: S0, ext: false, canvas: S0, cutoff: null, anchor: null, dateDraft: null, scope: {}, member: {}, parentVis: null, panes: () => panes, layerEls: () => [], ...over })
const mount = (over = {}) => { props = base(over); hist = []; return renderHook((p) => { const r = useDoubleBuffer(p); hist.push(r); return r }, { initialProps: props }) }
const rerender = (h, over) => { props = { ...props, ...over }; h.rerender(props) }
/** each layer's chart reports a pass of what it holds, under the date it draws at (forced, else the widget's) */
const anchorOfLayer = (r, i) => { const v = r.anchs?.[i] ?? null; return v == null ? props.anchor : v === db.ANCHOR_PRESENT ? null : v }
const reportLayer = (h, i, over = {}) => act(() => {
  const r = h.result.current
  const sym = r.syms[i]
  if (!sym) return
  const anchor = anchorOfLayer(r, i)
  panes[i].m = anchor ? dated(anchor) : meta()
  r.reporters[i]({ sym, tf: r.tfs[i], ext: false, bars: bars.get(keyOf(sym, r.tfs[i])), cutoff: props.cutoff || null, anchor, ...over })
})
const reportAll = (h) => { for (let i = 0; i < props.layers; i++) reportLayer(h, i) }
const idle = async (ms = 2500) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const settle = async (h) => { for (let k = 0; k < 4; k++) { reportAll(h); await idle() } reportAll(h) }
const dateLayerOf = (r, key = KEY) => r.anchs.findIndex((v, i) => i !== r.front && v === key)

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', undefined)
  bars.clear(); asked.length = 0
  for (const s of ['AAA', 'BBB', 'ZZZ']) for (const tf of ['5', 'D']) fresh(s, tf)
  __setDoubleBufferBarsSourceForTests((k) => { asked.push(k); return bars.get(k) ?? null })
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

async function ready(over = {}) {
  nf.publishScanNeighbors('AAA', ['BBB'], ['ZZZ'])
  const h = mount(over)
  await settle(h)
  return h
}
/** ready, the date typed, its layer prepared and reported */
async function drafted(over = {}) {
  const h = await ready(over)
  rerender(h, { dateDraft: KEY })
  await settle(h)
  return h
}

describe('useDoubleBuffer: the date layer', () => {
  it('D1 no draft: no layer is forced to a date (control)', async () => {
    const h = await ready()
    expect(h.result.current.anchs).toEqual([null, null, null, null])
    expect(h.result.current.syms.filter(Boolean).sort()).toContain('BBB')
  })

  it('D2 a draft: one hidden layer holds the front at the draft date, and it is the first one issued', async () => {
    const h = await ready()
    const before = h.result.current.syms.slice()
    rerender(h, { dateDraft: KEY })
    await idle(50)
    const r = h.result.current
    const i = dateLayerOf(r)
    expect(i, 'a hidden layer forced to the draft').toBeGreaterThan(0)
    expect(r.syms[i]).toBe('AAA')
    expect(String(r.tfs[i])).toBe('D')
    expect(r.anchs.filter((v) => v != null), 'one layer only').toEqual([KEY])
    expect(r.syms.filter((s, k) => k !== i), 'the first re-target after the draft moved that layer alone').toEqual(before.filter((s, k) => k !== i))
  })

  it('D2b the date is FIRST in line: on a widget that mounts with a draft, the first hidden layer set is the dated one', async () => {
    nf.publishScanNeighbors('AAA', ['BBB'], ['ZZZ'])
    const h = mount({ dateDraft: KEY })
    reportLayer(h, 0)
    await idle(60)
    const r = h.result.current
    const set = r.syms.map((s, i) => (i !== r.front && s ? i : -1)).filter((i) => i >= 0)
    expect(set.length, 'NON-VACUITY: one hidden layer is set at a time').toBe(1)
    expect(r.syms[set[0]]).toBe('AAA')
    expect(r.anchs[set[0]]).toBe(KEY)
  })

  it('D3 Go at that anchor FLIPS: no symbol or timeframe moves, the others are held at the present, then re-targeted', async () => {
    const h = await drafted()
    const i = dateLayerOf(h.result.current)
    const symsBefore = h.result.current.syms.slice()
    const n0 = hist.length
    rerender(h, { anchor: KEY })
    const atPress = hist.slice(n0).find((x) => x.front === i)
    expect(h.result.current.front, 'the date layer is shown').toBe(i)
    expect(atPress.syms).toEqual(symsBefore)
    expect(atPress.anchs[i], 'the shown layer follows the widget').toBe(null)
    expect(atPress.anchs.filter((v, k) => k !== i), 'every other layer keeps the date it drew at').toEqual([db.ANCHOR_PRESENT, db.ANCHOR_PRESENT, db.ANCHOR_PRESENT])
    expect(db.doubleBufferStats().flips).toBe(1)
    expect(db.doubleBufferStats().log.at(-1)).toMatchObject({ why: 'flip', press: 'date' })
    rerender(h, { dateDraft: null })
    await settle(h)
    const r = h.result.current
    expect(r.syms.filter((s, k) => k !== r.front && r.anchs[k] == null), 'after the paint the rows are prepared at the date').toContain('BBB')
  })

  const refusal = (name, spoil, why) => it(`D4 ⛔ refused, today's path: ${name}`, async () => {
    const h = await drafted()
    const i = dateLayerOf(h.result.current)
    spoil(h, i)
    rerender(h, { anchor: KEY })
    const r = h.result.current
    expect(r.front, 'the front stays').toBe(0)
    expect(r.anchs[i], 'the layer forced to the date follows the widget now').toBe(null)
    expect(db.doubleBufferStats().flips).toBe(0)
    expect(db.doubleBufferStats().why[why], why).toBe(1)
    expect(db.doubleBufferStats().log.at(-1)).toMatchObject({ press: 'date' })
  })
  refusal('the date is before the chart\'s rows', (h, i) => { panes[i].m = dated(KEY, { anchorEarliest: true }) }, 'view-short')
  refusal('the chart is off the frame its anchor gives', (h, i) => { panes[i].m = dated(KEY, { frame: { fromRight: 300, toRight: 140, locked: false } }) }, 'view-frame')
  refusal('the chart holds another anchor than Go set', (h, i) => { panes[i].m = dated(`${DATE}|90`) }, 'view-anchor')
  refusal('a tick after it was prepared', () => { fresh('AAA', 'D') }, 'stale')
  refusal('its report was drawn under another date', (h, i) => { reportLayer(h, i, { anchor: `2026-10-14|160` }) }, 'anchor')

  it('D5 ⛔ Go at another zoom than the draft: not a date press, nothing logged, no layer shown', async () => {
    const h = await drafted()
    const i = dateLayerOf(h.result.current)
    rerender(h, { anchor: `${DATE}|200` })
    expect(h.result.current.front).toBe(0)
    expect(db.doubleBufferStats().log.length, 'no decision was made').toBe(0)
    expect(h.result.current.anchs[i], 'the layer keeps the draft it was forced to (never shown for another anchor)').toBe(KEY)
  })

  it.each([
    ['the key off', () => { db.__setDateLayerForTests(false) }, {}],
    ['three layers', () => {}, { layers: 3 }],
    ['change-date mode', () => {}, { cutoff: '2026-11-01' }],
  ])('D6 %s: no date layer, and Go is today\'s path with nothing logged', async (name, arm, over) => {
    arm()
    const h = await ready(over)
    rerender(h, { dateDraft: KEY })
    await settle(h)
    expect(h.result.current.anchs.every((v) => v == null), 'no layer forced').toBe(true)
    rerender(h, { anchor: KEY })
    expect(h.result.current.front).toBe(0)
    expect(db.doubleBufferStats().log.length).toBe(0)
  })

  it('D6b the draft is the date the widget is already at: no layer', async () => {
    const h = await ready({ anchor: KEY })
    rerender(h, { dateDraft: KEY })
    await settle(h)
    expect(h.result.current.anchs.every((v) => v == null)).toBe(true)
  })

  it('D7 ⛔ after a date flip a layer held at the present flips to nothing: its row pressed is a normal switch', async () => {
    const h = await drafted()
    const i = dateLayerOf(h.result.current)
    rerender(h, { anchor: KEY })
    expect(h.result.current.front).toBe(i)
    // one hidden layer is re-targeted at a time: another still holds its row as drawn at the present, reported, current
    const r = h.result.current
    const k = r.anchs.findIndex((v, j) => j !== r.front && v === db.ANCHOR_PRESENT && r.syms[j] && r.syms[j] !== 'AAA')
    expect(k, 'NON-VACUITY: a row is still held at the present').toBeGreaterThanOrEqual(0)
    const row = r.syms[k]
    rerender(h, { sym: row })
    expect(h.result.current.front, 'no flip to a chart drawn at the present').toBe(i)
    expect(h.result.current.syms[i]).toBe(row)
    expect(db.doubleBufferStats().flips).toBe(1)
    expect(db.doubleBufferStats().switches).toBe(1)
  })

  it('D8 intraday: the flip asks the store for the window at the date, never the plain key', async () => {
    const h = await ready({ tf: '5', tfBar: ['5'] })
    rerender(h, { dateDraft: KEY })
    await settle(h)
    const i = dateLayerOf(h.result.current)
    expect(i).toBeGreaterThan(0)
    // the dated chart drew the window's rows: its report carries that array, and the store gives it for the window key only
    const W = Object.freeze(['AAA', '5', 'window'])
    __setDoubleBufferBarsSourceForTests((k) => { asked.push(k); return k === keyOf('AAA', '5') ? bars.get(k) : bars.get(k) ?? W })
    reportLayer(h, i, { bars: W })
    asked.length = 0
    rerender(h, { anchor: KEY })
    expect(h.result.current.front).toBe(i)
    expect(asked.some((k) => k !== keyOf('AAA', '5') && String(k).includes('AAA')), 'the window key was read').toBe(true)
  })
})

describe('the date layer: the pure half', () => {
  it('D0 the key: off unless localStorage uct.dateLayer is 1; off whenever the double buffer is', () => {
    db.__setDoubleBufferForTests(true)
    try {
      localStorage.removeItem(db.DATE_LAYER_KEY)
      db.__setDateLayerForTests(null)
      expect(db.dateLayerOn(), 'the default').toBe(false)
      localStorage.setItem(db.DATE_LAYER_KEY, '1')
      db.__setDateLayerForTests(null)
      expect(db.dateLayerOn()).toBe(true)
      db.__setDoubleBufferForTests(false)
      db.__setDateLayerForTests(null)
      expect(db.dateLayerOn(), 'never without the double buffer').toBe(false)
    } finally { localStorage.removeItem(db.DATE_LAYER_KEY); db.__setDateLayerForTests(null); db.__setDoubleBufferForTests(null) }
  })
  const A = { date: DATE, width: 160 }
  it('D9 dateViewParity: the hidden chart at the frame its own anchor gives; every other case refuses', () => {
    const front = meta()
    expect(db.dateViewParity(front, dated(), A)).toBe('ok')
    expect(db.dateViewParity(front, meta(), A), 'no anchor on the chart').toBe('view-anchor')
    expect(db.dateViewParity(front, dated(`${DATE}|90`), A), 'another width').toBe('view-anchor')
    expect(db.dateViewParity(front, dated('2026-10-14|160'), A), 'another date').toBe('view-anchor')
    expect(db.dateViewParity(front, dated(), null), 'no anchor wanted').toBe('view-anchor')
    expect(db.dateViewParity(front, dated(KEY, { anchorEarliest: true }), A)).toBe('view-short')
    expect(db.dateViewParity(front, dated(KEY, { anchorFrame: null }), A)).toBe('view-short')
    expect(db.dateViewParity(front, dated(KEY, { frame: { fromRight: 300, toRight: 140, locked: false } }), A)).toBe('view-frame')
    expect(db.dateViewParity(front, dated(KEY, { replay: { on: true } }), A), 'a running replay blocks').not.toBe('ok')
    expect(db.dateViewParity(null, dated(), A)).toBe('view-unknown')
  })
  it('D9b flipDecision: a date press never in change-date mode and never to the present', () => {
    const b = Object.freeze([1])
    const rep = { sym: 'AAA', tf: 'D', ext: false, bars: b, settings: S0, cutoff: null, anchor: KEY }
    const want = { press: 'date', sym: 'AAA', tf: 'D', ext: false, settings: S0, cutoff: null, anchor: KEY }
    expect(db.flipDecision(want, rep, () => b, () => 'ok')).toMatchObject({ flip: true })
    expect(db.flipDecision({ ...want, cutoff: '2026-11-01' }, { ...rep, cutoff: '2026-11-01' }, () => b, () => 'ok')).toEqual({ flip: false, why: 'date-replay' })
    expect(db.flipDecision({ ...want, anchor: null }, { ...rep, anchor: null }, () => b, () => 'ok')).toEqual({ flip: false, why: 'date-replay' })
    expect(db.flipDecision(want, { ...rep, anchor: '2026-10-14|160' }, () => b, () => 'ok')).toEqual({ flip: false, why: 'anchor' })
  })
  it('D9c anchorOfKey, the planner and the overlay carry a forced date', () => {
    expect(anchorOfKey(KEY)).toEqual(A)
    expect(anchorOfKey(db.ANCHOR_PRESENT)).toBe(null)
    expect(anchorOfKey(null)).toBe(null)
    expect(anchorOfKey('2026-10-15|0')).toBe(null)
    const b = { front: 0, syms: ['AAA', 'BBB', 'AAA', 'ZZZ'], tfs: ['D', 'D', 'D', 'D'], exts: [null, null, null, null], anchs: [null, null, KEY, null], pins: [false, false, false, false], gen: 3 }
    const T = { sym: 'AAA', tf: 'D', anchor: KEY }
    expect(planRetarget(b, [T]), 'held already').toEqual([])
    expect(planRetarget({ ...b, anchs: [null, null, null, null] }, [T]).length, 'the same row without the date is not that target').toBe(1)
    expect(planRetarget(b, [{ sym: 'AAA', tf: 'D' }]).length, 'a dated layer does not hold the undated target').toBe(1)
    const o = overlayWrite(b, (x) => ({ ...x, anchs: x.anchs.map((v, i) => (i === 1 ? KEY : v)) }))({ gen: -1, hid: null, pinsOff: false })
    expect(withOverlay(b, o).anchs).toEqual([null, KEY, KEY, null])
    expect(withOverlay({ ...b, gen: 4 }, o).anchs, 'an overlay of an older press is ignored').toEqual(b.anchs)
  })
})

describe('D10 a hold names its date (merge with #3711/#3727)', () => {
  const r = (anchor) => ({ sym: 'AAA', tf: 'D', ext: false, anchor })
  it('a hold issued for a date ends only on a report at that date', () => {
    const iss = { sym: 'AAA', tf: 'D', ext: null, anch: KEY, fromAnch: null }
    expect(holdNamesAnchor(iss, r(null), null), 'the old present pass').toBe(false)
    expect(holdNamesAnchor(iss, r('2026-09-01|160'), null), 'another date').toBe(false)
    expect(holdNamesAnchor(iss, r(KEY), null)).toBe(true)
  })
  it("a layer leaving a forced date for the widget's ends only on a report at the widget's date", () => {
    const iss = { sym: 'AAA', tf: 'D', ext: null, anch: null, fromAnch: KEY }
    expect(holdNamesAnchor(iss, r(KEY), null), 'the old dated pass').toBe(false)
    expect(holdNamesAnchor(iss, r(null), null)).toBe(true)
    expect(holdNamesAnchor({ ...iss, fromAnch: null }, r('x|1'), null), "no date either side: today's rule").toBe(true)
  })
  it('takeHold keeps a hold only for the same date; reportNamesRow names the forced date', () => {
    const holds = [null, { sym: 'AAA', tf: 'D', ext: null, anch: null }]
    expect(takeHold(holds, 1, { sym: 'AAA', tf: 'D', anchor: KEY }, () => ({ sym: 'AAA', tf: 'D', ext: null, anch: KEY }))).toBe(true)
    expect(holds[1].anch).toBe(KEY)
    expect(takeHold(holds, 1, { sym: 'AAA', tf: 'D', anchor: KEY }, () => ({}))).toBe(false)
    const b = { syms: ['AAA', 'AAA'], tfs: ['D', 'D'], exts: [null, null], anchs: [null, KEY] }
    expect(reportNamesRow(r(null), b, 1)).toBe(false)
    expect(reportNamesRow(r(KEY), b, 1)).toBe(true)
    expect(reportNamesRow(r(null), { ...b, anchs: [null, db.ANCHOR_PRESENT] }, 1), 'held at the present reports no date').toBe(true)
  })
})
