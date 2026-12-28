// app/src/components/StockChart.rangeRows.test.jsx
//
// ⭐⭐ (2026-12-28, the dates-and-ranges build 2) AN INTRADAY RANGE OR ORIGIN PRESS SHOWS ITS ROWS ONCE, OR SAYS IT IS WAITING FOR
// THEM. The REAL StockChart on the bar store AND on the REAL library members run (the production build with its edits, 900 px
// wide: a 5-minute axis holds ~8,000 bars), so a frame here is what the library shows: its visible range over the rows it holds.
// A 5m chart holds 14 sessions (1,092 rows), as a moment after a ticker click; older rows come from the server's `to=` window.
//   A1 a range wider than the axis (1Y): held for the rows it asks for, one frame, never the rows held stretched over the plot
//   A2 rows the store holds and the chart has not drawn: drawn AND framed in the press's own task
//   A3 a history with nothing older: framed once the store says so; the next press asks nothing and frames in its task
//   B1 the pointer resting on the button reads the rows: the press frames in its own task; B2 a pass over it, or a range whose
//      rows are drawn, reads nothing; B3 pressed while that read runs: the same read, never a second one; B4 (review of build 2) the
//      pointer still resting there when the arrow keys bring another ticker: nothing is read for it
//   C1 one older window does not cover the range: the next is asked inside the same wait, one frame; C2 none beyond the range
//   D1 the wait says "Loading older bars" in the press, with no chart render, lasts past 1.2 s while the read runs, and ends
//      at RANGE_READ_WAIT_MS; D2 the member's own move ends the wait and its line
//   E1 Origin whose read outlives the 6 s timer: the note stays, no other bar is ever centred, then the first bar is;
//      E2 a read that never ends: framed at ORIGIN_READ_WAIT_MS, never stuck
// Each of A1, A2, B1, C1, D1, E1 is red on build 1 (d3c1a575ce).
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'
import { etUnix } from '../data/barStore/__fixtures__/seededSeries'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [], renders: 0 }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('./chart/useNeighborFrames', async (orig) => {
  const real = await orig()
  return { ...real, useNeighborFrames: (o) => { S.renders += 1; return real.useNeighborFrames(o) } }   // (once per StockChart render)
})
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }), useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const clock = pinWallClock('2026-11-14T16:00:00Z')   // a Saturday: nothing forms
afterAll(() => clock.restore())
const KEY = 'RB_5'
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

/** `n` sessions of regular-hours 5-minute rows up to Fri 2026-11-13, oldest first. */
function sessions(n) {
  const dates = []
  for (let ms = Date.UTC(2026, 10, 13); dates.length < n; ms -= 86_400_000) {
    const wd = new Date(ms).getUTCDay()
    if (wd !== 0 && wd !== 6) dates.push(new Date(ms).toISOString().slice(0, 10))
  }
  const out = []
  let i = 0
  for (const d of dates.reverse()) for (let m = 570; m < 960; m += 5, i++) {
    const c = 80 + Math.sin(i / 17) * 6 + i * 0.001
    out.push({ t: etUnix(d, m), o: c - 0.3, h: c + 0.9, l: c - 1.1, c, v: 1000 + ((i * 7919) % 90000) })
  }
  return out
}
const ALL = sessions(170)                 // 13,260 rows
const HELD = 14 * 78
let M, asks, windowRows, answerAfter, held

/** What the library shows now: how many bars across, how many empty slots left of its first row, and the time at the centre. */
function shown() {
  const ts = S.chart?.timeScale()
  const c = [...S.live.values()].filter((x) => x.kind === 'candle' && x.chart === S.chart).at(-1)
  const r = ts?.getVisibleLogicalRange()
  const rows = c?.s.data() || []
  if (!r || !rows.length) return null
  return { across: r.to - r.from, blank: Math.max(0, -r.from), rows: rows.length, mid: rows[Math.round((r.from + r.to) / 2)]?.time ?? null }
}
/** Every view shown from now on (a new width, or a new blank), read every 3 ms. */
function watch() {
  const seen = []
  const look = () => { const f = shown(), l = seen.at(-1); if (f && (!l || Math.abs(l.across - f.across) > 2 || Math.abs(l.blank - f.blank) > 2 || (f.mid !== l.mid && f.across < 700))) seen.push({ ...f, asks: asks.length }) }
  look()
  const id = setInterval(look, 3)
  return { stop: () => { clearInterval(id); look(); return seen.slice(1) } }
}
const line = () => document.querySelector('[data-range-wait]')
const pill = () => document.body.textContent.includes('Loading chart history')
const button = (label) => screen.getByText(label)
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return Date.now() - t0; await wait(15) } return null }
/** A press as the browser makes it: no act, so React flushes only what a click flushes; read after the task's own microtasks. */
async function pressRaw(label) {
  const was = globalThis.IS_REACT_ACT_ENVIRONMENT
  globalThis.IS_REACT_ACT_ENVIRONMENT = false
  try { button(label).click(); for (let i = 0; i < 20; i++) await Promise.resolve(); return shown() } finally { globalThis.IS_REACT_ACT_ENVIRONMENT = was }
}

beforeEach(async () => {
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [], renders: 0 })
  localStorage.clear()
  asks = []; windowRows = 9000; answerAfter = 120; held = ALL
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn((url) => {
    const json = (body) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => body }; r.clone = () => r; return r }
    const u = String(url)
    const T = /\/api\/bars\/(RB|RC)\?tf=5(&|$)/.exec(u)?.[1]
    if (!T) return Promise.resolve(json({}))
    const to = /[?&]to=([^&]+)/.exec(u)?.[1]
    if (!to) return Promise.resolve(json({ ticker: T, tf: '5', bars: held.slice(-(T === 'RB' ? HELD : HELD - 78)), newest_bar_is_forming: false }))
    asks.push(T === 'RB' ? to : `${T} ${to}`)
    // the rows up to and including that day, `windowRows` of them (a window meets the rows held at its last day)
    const end = etUnix(to, 960)
    const body = { ticker: T, tf: '5', bars: held.filter((b) => b.t < end).slice(-windowRows) }
    return answerAfter == null ? new Promise(() => {}) : new Promise((r) => setTimeout(() => r(json(body)), answerAfter))
  }))
  M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    store: (await import('../data/barStore')).getBarStore(),
    nav: await import('./chart/rangeNav'),
  }))
  installRecordingCanvas()
}, 90_000)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function mount() {
  expect(M.__barStore).toBe(true)
  // (no backfill of its own, as a grid cell: every older read here is the press's or the pointer's)
  const el = (sym) => <M.StockChart sym={sym} tf="5" backgroundWarm={false} forceExtendedHours={false} showRangeSelector />
  const view = render(el('RB'))
  expect(await until(() => shown()?.rows > 0 && !!screen.queryByText('1Y'), 20_000), 'the 5m chart is up, with its range bar').not.toBeNull()
  await wait(400)
  expect(M.store.peek(KEY)?.bars?.length, 'NON-VACUITY: the first rows only').toBe(HELD)
  expect(shown().across, 'NON-VACUITY: an ordinary view').toBeLessThan(700)
  expect(asks, 'NON-VACUITY: nothing older asked yet').toEqual([])
  return { to: (sym) => act(async () => { view.rerender(el(sym)) }) }
}
/** the older rows reach the store the chart draws from, as a window that landed (its bar at the seam included) */
const land = (rows = ALL) => M.store.registry.dispatch(KEY, { type: 'scroll-back', key: KEY, gen: M.store.registry.getSnapshot(KEY).gen, server: true,
  payload: { ticker: 'RB', tf: '5', bars: rows.slice(0, rows.length - HELD) } })
const FULL = 7000      // more bars across than the rows held: the 1Y of a 900 px axis

describe('A. a range press is decided on the range asked', () => {
  it('A1 1Y on 1,092 rows: held for the rows it asks for, then one frame of them; never those rows stretched over the plot', async () => {
    await mount()
    const w = watch()
    await act(async () => { button('1Y').click() })
    await wait(60)
    expect(asks.length, 'the press asks the older window').toBe(1)
    expect(await until(() => shown().across > FULL, 3000), 'never framed').not.toBeNull()
    await wait(400)
    const seen = w.stop()
    expect(seen.length, `one frame, not ${JSON.stringify(seen)}`).toBe(1)
    expect(seen[0].blank).toBeLessThan(2)
    expect(document.querySelector('[data-range-hint]')).toBeNull()
  }, 90_000)

  it('A2 rows the store holds, not drawn yet: drawn and framed in the press\'s own task', async () => {
    await mount()
    const was = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = false
    try { land() } finally { globalThis.IS_REACT_ACT_ENVIRONMENT = was }
    expect(shown().across, 'NON-VACUITY: the chart has not drawn them').toBeLessThan(700)
    const f = await pressRaw('1Y')
    expect(f.across, 'framed in the press').toBeGreaterThan(FULL)
    expect(f.blank).toBeLessThan(2)
    expect(asks, 'nothing asked').toEqual([])
    await wait(500)
    expect(shown().across).toBeCloseTo(f.across, 0)
  }, 90_000)

  it('A3 nothing older exists: framed once the store says so; the next press asks nothing and frames in its own task', async () => {
    held = ALL.slice(-HELD)
    await mount()
    await act(async () => { button('1Y').click() })
    expect(await until(() => shown().across > 1000, 2500), 'waited for rows that do not exist').not.toBeNull()
    const n = asks.length
    expect(n, 'NON-VACUITY: it was asked').toBeGreaterThan(0)
    await wait(100)
    await act(async () => { button('3M').click() })
    await wait(300)
    const f = await pressRaw('1Y')
    expect(f.across).toBeGreaterThan(1000)
    expect(line()).toBeNull()
    await wait(200)
    expect(asks.length, 'asked again for rows the store said do not exist').toBe(n)
  }, 90_000)
})

describe('B. the pointer resting on a range button brings its rows', () => {
  const rest = (label) => act(() => { fireEvent.pointerEnter(button(label), { pointerType: 'mouse' }) })
  it('B1 the rest reads them; the press frames in its own task', async () => {
    await mount()
    rest('1Y')
    await wait(150)
    expect(asks.length, 'the rest asked nothing').toBe(1)
    expect(shown().across, 'the rest moved the view').toBeLessThan(700)
    expect(line(), 'the rest said something').toBeNull()
    await wait(700)
    expect(shown().across, 'the rest moved the view').toBeLessThan(700)
    const f = await pressRaw('1Y')
    expect(f.across, 'framed in the press').toBeGreaterThan(FULL)
    expect(f.blank).toBeLessThan(2)
    expect(asks.length).toBe(1)
  }, 90_000)
  it('B2 a pass over the bar, or a range whose rows are drawn, reads nothing', async () => {
    await mount()
    rest('1Y')
    await wait(30)
    act(() => { fireEvent.pointerLeave(button('1Y')) })
    await wait(300)
    expect(asks).toEqual([])
    await act(async () => { land() })
    await wait(500)
    rest('1Y')
    await wait(400)
    expect(asks).toEqual([])
  }, 90_000)
  it('B3 pressed while that read runs: the same read, one frame', async () => {
    answerAfter = 600
    await mount()
    rest('1Y')
    await wait(200)
    const w = watch()
    await act(async () => { button('1Y').click() })
    expect(await until(() => shown().across > FULL, 3000)).not.toBeNull()
    await wait(300)
    const seen = w.stop()
    expect(seen.length).toBe(1)
    // (counted when it is framed: a wide view then has the chart's own scroll-ahead read on, as any pan does)
    expect(seen[0].asks, 'a second read beside the first').toBe(1)
  }, 90_000)
})

describe('B4. the rest is of the chart it was made on', () => {
  it('the pointer rests on 1Y, the arrow keys bring the next ticker: no older window is read for it', async () => {
    const chart = await mount()
    act(() => { fireEvent.pointerEnter(button('1Y'), { pointerType: 'mouse' }) })
    await wait(700)
    expect(asks.length, 'NON-VACUITY: the rest reads').toBe(1)
    const n = asks.length
    await chart.to('RC')
    expect(await until(() => M.store.peek('RC_5')?.bars?.length > 0 && shown()?.rows > 0, 5000), 'the next ticker is up').not.toBeNull()
    await wait(1200)
    expect(asks.slice(n), 'older rows read for a ticker nobody asked a range of').toEqual([])
    expect(M.store.peek('RC_5').bars.length).toBe(HELD - 78)
    // CONTROL a rest made on THIS chart reads for it
    act(() => { fireEvent.pointerLeave(button('1Y')); fireEvent.pointerEnter(button('1Y'), { pointerType: 'mouse' }) })
    await wait(700)
    expect(asks.slice(n).some((a) => a.startsWith('RC ')), 'CONTROL').toBe(true)
  }, 90_000)
})

describe('C. a range one older window does not cover', () => {
  it('C1 the next window is asked inside the same wait: one frame, no blank', async () => {
    windowRows = 4000
    await mount()
    const w = watch()
    await act(async () => { button('1Y').click() })
    expect(await until(() => shown().across > FULL, 3000), 'never framed').not.toBeNull()
    await wait(500)
    const seen = w.stop()
    expect(seen.length, `one frame, not ${JSON.stringify(seen)}`).toBe(1)
    expect(seen[0].asks, 'NON-VACUITY: one window was not enough').toBe(2)
    expect(seen[0].blank).toBeLessThan(2)
  }, 90_000)
  // (14 sessions read 3M as ~5,800 bars, it is ~5,000: with 5,514 held the range is covered, counted at their own density)
  it('C2 no window beyond the range asked: 3M, whose rows one window covers, asks one', async () => {
    windowRows = 4500
    await mount()
    const w = watch()
    await act(async () => { button('3M').click() })
    expect(await until(() => shown().across > 4000, 3000)).not.toBeNull()
    await wait(300)
    const seen = w.stop()
    expect(seen.length, JSON.stringify(seen)).toBe(1)
    expect(seen[0].asks).toBe(1)
    expect(seen[0].blank).toBeLessThan(2)
  }, 90_000)
})

describe('D. a press that waits says so', () => {
  it('D1 in the press, with no chart render; past 1.2 s while the read runs; framed at the bound, and silent then', async () => {
    answerAfter = null
    await mount()
    const renders = S.renders
    await pressRaw('1Y')
    expect(line()?.textContent).toBe('Loading older bars…')
    expect(line().getAttribute('role')).toBe('status')
    expect(S.renders, 'the chart was rendered for the line').toBe(renders)
    const t0 = Date.now()
    await wait(M.nav.RANGE_WINDOW_HOLD_MS + 700)
    expect(shown().across, 'framed short while the read was running').toBeLessThan(700)
    expect(line()).not.toBeNull()
    expect(await until(() => shown().across > 1000, 2500), 'stuck').not.toBeNull()
    expect(Date.now() - t0).toBeGreaterThan(M.nav.RANGE_READ_WAIT_MS - 150)
    expect(line()).toBeNull()
  }, 90_000)
  it('D2 the member moving the view ends the wait and its line', async () => {
    answerAfter = null
    await mount()
    await act(async () => { button('1Y').click() })
    expect(line()).not.toBeNull()
    act(() => { fireEvent.wheel(document.querySelector('[data-guide="chart.plot"]'), { deltaY: 1 }) })
    expect(line()).toBeNull()
    await wait(M.nav.RANGE_READ_WAIT_MS + 300)
    expect(shown().across, 'framed over the member').toBeLessThan(1000)
  }, 90_000)
})

describe('E. Origin waits for its read', () => {
  it('E1 a read that outlives the 6 s timer: the note stays, nothing is centred on a blank, then the bar it asked for is', async () => {
    answerAfter = 7000
    await mount()
    const w = watch()
    await act(async () => { button('Origin').click() })
    await wait(6600)
    expect(pill(), 'the note went while its read was running').toBe(true)
    expect(asks.length, 'NON-VACUITY: it is reading').toBeGreaterThan(0)
    expect(await until(() => !pill(), 9000), 'never framed').not.toBeNull()
    await wait(300)
    const seen = w.stop()
    expect(M.store.peek(KEY).bars.length, 'NON-VACUITY: the older rows are in').toBeGreaterThan(HELD * 2)
    // (an intraday Origin centres the first bar held at the press, the older ones drawn left of it)
    expect(seen.length, `one centred view, not ${JSON.stringify(seen)}`).toBe(1)
    expect(seen[0].blank, 'centred before its older bars were drawn').toBeLessThan(2)
  }, 120_000)
  it('E2 a read that never ends: framed at the bound, never stuck', async () => {
    answerAfter = null
    await mount()
    await act(async () => { button('Origin').click() })
    await wait(M.nav.ORIGIN_STALL_MS + 1000)
    expect(pill()).toBe(true)
    expect(await until(() => !pill(), M.nav.ORIGIN_READ_WAIT_MS), 'stuck').not.toBeNull()
    expect(shown().blank).toBeGreaterThan(20)
  }, 120_000)
})
