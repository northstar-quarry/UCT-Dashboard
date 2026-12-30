// app/src/components/StockChart.originWindow.test.jsx
//
// ⚡ (2026-12-28, the press profile, section 7 "Origin") ORIGIN MOVES THE RENDER WINDOW TO THE FIRST BAR, IT DOES NOT WIDEN IT. Origin on
// an intraday chart whose rows are held re-set every series with every row from the first bar to the present inside the click
// (21,795 to 48,361 rows, 22-100 ms). The REAL StockChart on the bar store and the REAL library members run, 13,260 rows of 5
// minutes held and drawn, the pointer rested on the button; what the library is handed is counted, and what it then holds is
// compared with the same chart whose render window is off (it holds every row).
//   O1 a history proved whole: nothing is handed at the rest, the press hands no series more than a window and frames the first
//      bar in its own task; CONTROL (the switch off) every row is handed, at the rest
//   O6 the press the profile measured, a history held but not proved whole: older rows behind the first bar held are read at the
//      rest, and the press centres that bar. It hands a window, where it handed every row from there to the present; the
//      window starts to the right of the first row, and every series in it holds the values of the whole chart
//   O2 VALUES: every series at the first 200 bars (candles and their net-change colours, volume, averages) equals the whole chart's
//   O3 the way back: a pan from the first bar to the present, step by step, ends on the whole chart's bars and values
//   O4 the way back by a button: 3M after Origin hands no more than its own window, and shows the whole chart's bars and values
//   O7 (review of build 2) the way back by "Back to latest bar" (scrollToRealTime), then the candles set in full again: older rows
//      joining (a), a settings change (b). The library keeps the newest bar and the view stays at the present
//   O5 3M and 1Y from the present widen the window as before: the same rows, call for call, with the switch on and off
//   O8 (2026-12-29, the slow pair's SMH, XLK, ARKK, TSLA; from the review of #6667) older rows that join behind Origin's bar after the
//      press: no PAINT shows another view (read inside the library's own paint), no reading between draws does either, and the
//      library is handed no more than a part of the rows. At the ordinary zoom and zoomed out; CONTROL the switch off
// O1 and O6 are red on build 2 before this change; O7b is red on c856d3f135 (O7a is not: rows were read
// behind Origin's bar, so its window named a start; the older rows joining a window at bar 0 are jump.test J13).
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'
import { etUnix } from '../data/barStore/__fixtures__/seededSeries'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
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

const CLOSED = ['2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07']   // (a day the market was closed: the store keeps no bar of it)
/** `n` sessions of regular-hours 5-minute rows up to Fri 2026-11-13, oldest first. */
function sessions(n) {
  const dates = []
  for (let ms = Date.UTC(2026, 10, 13); dates.length < n; ms -= 86_400_000) {
    const wd = new Date(ms).getUTCDay()
    const d = new Date(ms).toISOString().slice(0, 10)
    if (wd !== 0 && wd !== 6 && !CLOSED.includes(d)) dates.push(d)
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
const WINDOW = 1000                        // more rows than Origin's window holds at an ordinary zoom, far fewer than the history
let M

const raw = () => S.chart.timeScale()
const all = () => [...S.live.values()].filter((x) => x.chart === S.chart)
const candles = () => all().filter((x) => x.kind === 'candle').at(-1).s
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await wait(15) } return false }
/** Every series, in the order made: what it is, and its rows at the first `n` bars, values and colours included. */
const held = (n) => { const end = candles().data()[n].time; return all().map((x) => ({ kind: x.kind, rows: x.s.data().filter((r) => r.time < end).map((r) => ({ ...r })) })).filter((x) => x.rows.length) }
/** What is on screen: the first and last bar in view, and every series' rows between them. */
function screenRows() {
  const r = raw().getVisibleLogicalRange(), c = candles().data()
  const t0 = c[Math.max(0, Math.ceil(r.from))].time, t1 = c[Math.min(c.length - 1, Math.floor(r.to + 0.5))].time   // (half of a candle on screen is on screen: the button's own rule)
  return { across: Math.round(r.to - r.from), blankLeft: Math.max(0, Math.round(-r.from)), blankRight: Math.max(0, Math.round(r.to - (c.length - 1))), t0, t1,
    series: all().map((x) => ({ kind: x.kind, rows: x.s.data().filter((q) => q.time >= t0 && q.time <= t1).map((q) => ({ ...q })) })).filter((x) => x.rows.length) }
}
/** The most rows any one series was handed since call `mark` (setData, summed per series), and how many series were handed any. */
function handedSince(mark) {
  const by = new Map()
  for (const c of S.calls.slice(mark)) if (c.m === 'setData') by.set(c.id, (by.get(c.id) || 0) + c.rows.length)
  return { most: Math.max(0, ...by.values()), series: by.size }
}
/** A press as the browser makes it: no act, so React flushes only what a click flushes; read after the task's own microtasks. */
async function pressRaw(label) {
  const was = globalThis.IS_REACT_ACT_ENVIRONMENT
  globalThis.IS_REACT_ACT_ENVIRONMENT = false
  try { screen.getByText(label).click(); for (let i = 0; i < 20; i++) await Promise.resolve() } finally { globalThis.IS_REACT_ACT_ENVIRONMENT = was }
}

/** A 5m chart at the present, its rows from `from` on held and drawn; whole when that is all of them and the server says where the series
 *  starts. `flags`: this browser's switches. `older`: rows a window of the server holds; under 9,000, it answers one and no more. */
async function chart(flags = {}, from = 0, older = 9000) {
  cleanup()
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] })
  localStorage.clear()
  for (const [k, v] of Object.entries(flags)) localStorage.setItem(k, v)
  let windows = 0
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn((url) => {
    const json = (b) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => b }; r.clone = () => r; return r }
    const u = String(url)
    if (!/\/api\/bars\/RB\?tf=5(&|$)/.test(u)) return Promise.resolve(json({}))
    const to = /[?&]to=([^&]+)/.exec(u)?.[1]
    if (to && older < 9000 && ++windows > 1) return new Promise(() => {})   // (the chart's own scroll-ahead would bring the rest)
    return (to && S.holdBack ? S.holdBack : Promise.resolve()).then(() => json({ ticker: 'RB', tf: '5', bars: to ? ALL.filter((b) => b.t < etUnix(to, 960)).slice(-older) : ALL.slice(-HELD), newest_bar_is_forming: false,
      ...(from ? {} : { series_from: ALL[0].t }) }))   // (the server says where the series starts: with every row held, the history is proved whole)
  }))
  M = await loadWithBarStore(true, async () => ({ StockChart: (await import('./StockChart')).default, store: (await import('../data/barStore')).getBarStore() }))
  installRecordingCanvas()
  const el = (more = {}) => <M.StockChart sym="RB" tf="5" backgroundWarm={false} forceExtendedHours={false} showRangeSelector showGoLive colorByNetChange {...more} />
  const view = render(el())
  S.set = (more) => act(async () => { view.rerender(el(more)) })
  expect(await until(() => S.chart && all().some((x) => x.kind === 'candle' && x.s.data().length) && !!screen.queryByText('Origin'), 20_000), 'the chart is up').toBe(true)
  await wait(300)
  await act(async () => { M.store.registry.dispatch(KEY, { type: 'scroll-back', key: KEY, gen: M.store.registry.getSnapshot(KEY).gen, server: true,
    payload: { ticker: 'RB', tf: '5', bars: ALL.slice(from, ALL.length - HELD) } }) })
  await wait(700)
  expect(M.store.peek(KEY).bars.length, 'NON-VACUITY: the rows are held').toBe(ALL.length - from)
}
/** ...and Origin pressed on it, the pointer rested on the button first. */
async function origin(flags, from = 0, older = 9000) {
  await chart(flags, from, older)
  const rest = S.calls.length
  act(() => { fireEvent.pointerEnter(screen.getByText('Origin'), { pointerType: 'mouse' }) })
  await wait(from ? 1500 : 700)
  if (from) expect(M.store.peek(KEY).bars.length, 'NON-VACUITY: the rest brought older rows').toBeGreaterThan(ALL.length - from)
  const atRest = handedSince(rest), mark = S.calls.length
  await pressRaw('Origin')
  return { atRest, press: handedSince(mark), view: raw().getVisibleLogicalRange() }
}
const OFF = { 'uct.renderwindow.off': '1' }

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('Origin moves the render window to the first bar', () => {
  it('O1 the press hands no series more than a window, and frames the first bar in its own task; CONTROL the switch off hands every row', async () => {
    const o = await origin()
    expect(o.atRest.most, 'the rest handed rows for a press that moves the window').toBe(0)
    expect(o.press.series, 'NON-VACUITY: the press handed rows').toBeGreaterThan(2)
    expect(o.press.most).toBeLessThanOrEqual(WINDOW)
    expect(Math.round(o.view.from + o.view.to), 'the first bar at the centre').toBe(0)
    expect(o.view.to).toBeGreaterThan(20)
    const first = candles().data()[0].time
    await wait(900)
    expect(raw().getVisibleLogicalRange().from, 'the view moved after the press').toBeCloseTo(o.view.from, 3)
    expect(handedSince(0).most, 'NON-VACUITY: nothing but counted calls').toBeGreaterThan(0)
    expect(candles().data().length).toBeLessThanOrEqual(WINDOW)
    const c = await origin({ 'uct.chart.originPlace': '0' })
    expect(Math.max(c.press.most, c.atRest.most), 'CONTROL').toBeGreaterThanOrEqual(ALL.length)
    expect(candles().data()[0].time).toBe(first)
  }, 120_000)

  it('O6 a history not proved whole: the press centres its bar on a window of rows, their values those of the whole chart', async () => {
    const FROM = 4000
    const centre = () => { const v = raw().getVisibleLogicalRange(); return candles().data()[Math.round((v.from + v.to) / 2)]?.time }
    const o = await origin({}, FROM)
    const at = centre()
    expect(o.press.series, 'NON-VACUITY: the press handed rows').toBeGreaterThan(2)
    expect(o.press.most).toBeLessThanOrEqual(WINDOW)
    await wait(1200)
    expect(centre(), 'the view moved after the press').toBe(at)
    const t0 = candles().data()[0].time, t1 = candles().data().at(-1).time
    const inWindow = () => all().map((x) => ({ kind: x.kind, rows: x.s.data().filter((r) => r.time >= t0 && r.time <= t1).map((r) => ({ ...r })) })).filter((x) => x.rows.length)
    const got = inWindow()
    await origin(OFF, FROM)
    expect(centre(), 'NON-VACUITY: the same bar in the chart that holds every row').toBe(at)
    await wait(1200)
    expect(candles().data()[0].time, 'NON-VACUITY: rows left of the window').toBeLessThan(t0)
    const want = inWindow()
    expect(want.filter((x) => x.kind === 'line').length, 'NON-VACUITY: averages').toBeGreaterThan(1)
    expect(got).toEqual(want)
  }, 120_000)

  it('O2 every series at the first 200 bars holds the values of the whole chart', async () => {
    await origin()
    await wait(1200)
    const got = held(200)
    await origin(OFF)
    await wait(1200)
    expect(candles().data().length, 'NON-VACUITY: this one holds every row').toBe(ALL.length)
    const want = held(200)
    expect(want.filter((x) => x.kind === 'line' && x.rows.some((r) => Number.isFinite(r.value))).length, 'NON-VACUITY: averages').toBeGreaterThan(1)
    expect(got.find((x) => x.kind === 'candle').rows.length).toBe(200)
    expect(new Set(want.find((x) => x.kind === 'candle').rows.map((r) => r.color)).size, 'NON-VACUITY: net-change colours').toBeGreaterThan(1)
    expect(got.map((x) => [x.kind, x.rows.length])).toEqual(want.map((x) => [x.kind, x.rows.length]))
    expect(got).toEqual(want)
  }, 120_000)

  it('O3 a pan from the first bar to the present ends on the bars of the whole chart', async () => {
    const pan = async () => {
      let n = 0
      for (; n < 60; n++) {
        const r = raw().getVisibleLogicalRange()
        if (r.to >= ALL.length + 4) break
        const d = Math.min(400, ALL.length + 5 - r.to)
        await act(async () => { raw().setVisibleLogicalRange({ from: r.from + d, to: r.to + d }) })
        await wait(40)
      }
      await wait(600)
      return n
    }
    await origin()
    expect(await pan(), 'NON-VACUITY: many steps').toBeGreaterThan(20)
    const got = screenRows()
    await origin(OFF)
    await pan()
    const want = screenRows()
    expect(want.t1, 'NON-VACUITY: at the newest bar').toBe(candles().data().at(-1).time)
    expect(got).toEqual(want)
  }, 180_000)

  it('O4 3M after Origin: its own window, not every row, and the bars and values of the whole chart', async () => {
    await origin()
    await wait(900)
    const mark = S.calls.length
    await pressRaw('3M')
    const h = handedSince(mark)
    await wait(900)
    const got = screenRows()
    expect(h.most).toBeLessThan(ALL.length * 0.7)
    await origin(OFF)
    await wait(900)
    await pressRaw('3M')
    await wait(900)
    const want = screenRows()
    expect(want.across, 'NON-VACUITY: three months').toBeGreaterThan(4000)
    expect(want.t1).toBe(candles().data().at(-1).time)
    expect(got).toEqual(want)
  }, 120_000)

  // the way back a phone and a tablet have, then a full set of the candles
  const backToLatest = async () => {
    await wait(900)
    // (one tap: it drops the cut. The library's 400 ms return is drawn in too few frames here to arrive, and never sets its last step:
    // its end is set on the library itself, no word to the facade)
    await act(async () => { screen.getByLabelText('Back to latest bar').click() })
    await wait(900)
    await act(async () => { raw().scrollToPosition(4, false) })
    await wait(300)
    const s = screenRows()
    expect(s.t1, 'NON-VACUITY: back at the newest bar').toBe(candles().data().at(-1).time)
    return s
  }
  /** The newest bar is on screen after the set as before it, at the same width (the chart may settle its right margin by a bar or two). */
  const atPresent = ({ before, after }) => {
    expect(after.t1, 'the view left the present').toBe(NEWEST())
    expect(after.across).toBe(before.across)
    expect(Math.abs(after.t0 - before.t0), 'the view left the present').toBeLessThanOrEqual(5 * 300)
  }
  const from = ({ before, after }) => Math.max(before.t0, after.t0)
  const NEWEST = () => S.newest ?? (S.newest = candles().data().at(-1).time)
  it('O7a back from Origin, then older rows join: the newest bar is in the library and the view stays at the present', async () => {
    const run = async (flags) => {
      await chart(flags, 4000, 1500)
      expect(candles().data().at(-1).time).toBe(NEWEST())
      await pressRaw('Origin')
      expect(await until(() => screenRows().t1 < NEWEST() - 86400 * 90, 6000), 'NON-VACUITY: at Origin').toBe(true)
      const before = await backToLatest()
      const n = M.store.peek(KEY).bars.length, mark = S.calls.length
      expect(n, 'NON-VACUITY: rows are left to join').toBeLessThan(ALL.length)
      await act(async () => { M.store.registry.dispatch(KEY, { type: 'scroll-back', key: KEY, gen: M.store.registry.getSnapshot(KEY).gen, server: true,
        payload: { ticker: 'RB', tf: '5', bars: ALL.slice(0, ALL.length - n) } }) })
      await wait(900)
      expect(M.store.peek(KEY).bars.length).toBe(ALL.length)
      return { before, after: screenRows(), newest: candles().data().at(-1).time, handed: handedSince(mark).series }
    }
    const on = await run({})
    expect(on.newest, 'the library lost the newest bar').toBe(NEWEST())
    atPresent(on)
    // (candles and volume: an exponential average moves in its last digits when it starts from older rows)
    const bars = (x) => x.series.filter((y) => y.kind !== 'line').map((y) => y.rows.filter((q) => q.time >= from(on)))
    expect(bars(on.after), 'the same bars on screen as before the older rows joined').toEqual(bars(on.before))
    const off = await run(OFF)
    expect(off.newest, 'CONTROL the chart that holds every row').toBe(NEWEST())
  }, 180_000)
  it('O7b back from Origin, then a settings change: the same', async () => {
    const run = async (flags) => {
      await origin(flags)
      const before = await backToLatest()
      const mark = S.calls.length
      await S.set({ colorByNetChange: false, settingsOverride: { candles: { upColor: '#12ab34', downColor: '#ab1234' } } })
      await wait(900)
      const sets = S.calls.slice(mark).filter((c) => c.m === 'setData' && c.rows.some((r) => r[1] === 'c'))
      expect(sets.length, 'NON-VACUITY: the candles were set in full').toBeGreaterThan(0)
      return { before, after: screenRows(), newest: candles().data().at(-1).time }
    }
    const on = await run({})
    expect(on.newest, 'the library lost the newest bar').toBe(NEWEST())
    atPresent(on)
    const plain = (s) => s.series.map((x) => x.rows.filter((q) => q.time >= from(on)).map(({ time, open, high, low, close, value }) => [time, open, high, low, close, value]))
    expect(plain(on.after), 'the same bars and values, in the new colours').toEqual(plain(on.before))
  }, 180_000)

  /** Every paint of the candles' pane (the dates the library draws, read by a primitive inside its paint) and, a frame ahead of it, what a
   *  reader between two draws is told (the speed rig's probe). */
  const watch = () => {
    const w = { paints: [], reads: [], on: true, dates: () => { const r = raw().getVisibleRange(); return r ? `${r.from} ${r.to}` : 'nothing' } }
    const eye = { updateAllViews() {}, paneViews: () => [{ renderer: () => ({ draw: () => { if (w.on) w.paints.push(w.dates()) } }) }] }
    candles().attachPrimitive(eye)
    const tick = () => { if (!w.on) return; w.reads.push(w.dates()); requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
    w.stop = () => { w.on = false; try { candles().detachPrimitive(eye) } catch { /* torn down */ } }
    return w
  }
  // every row the chart itself holds for its candles, whatever part of them the library has: { oldest, count }
  const rows = () => window.__uctChartDebug?.main?.history?.() ?? {}
  const centre = () => { const v = raw().getVisibleLogicalRange(); return candles().data()[Math.round((v.from + v.to) / 2)]?.time }
  for (const wide of [false, true]) {
    it(`O8 older rows that join behind Origin after the press, ${wide ? 'zoomed out' : 'at the ordinary zoom'}: one view, in every paint and every reading`, async () => {
      // ⛔ each step waits for the thing itself; a fixed wait only gives a second view time to show. The server answers ONE older window: it is
      // held back until Origin is pressed, so that nothing else takes it. (Zoomed out by hand, 1,700 bars: a cut needs more than two and
      // a half views of bars right of Origin's, and after 3M this history has not that many. Production's charts do: 44,141 rows.)
      const [FROM, OLDER, ACROSS] = wide ? [5000, 1500, 1700] : [4000, 1500, 0]
      const run = async (flags) => {
        let release
        S.holdBack = new Promise((r) => { release = r })
        try {
          await chart(flags, FROM, OLDER)
          expect(await until(() => rows().count === ALL.length - FROM, 10_000), 'the held rows are drawn').toBe(true)
          const first = rows().oldest, newest = candles().data().at(-1).time
          if (wide) {
            const n = candles().data().length
            await act(async () => { S.chart.timeScale().setVisibleLogicalRange({ from: n - ACROSS, to: n + 5 }) })
            expect(await until(() => screenRows().across >= ACROSS, 10_000), 'NON-VACUITY: a wide view').toBe(true)
          }
          await pressRaw('Origin')
          release()
          expect(await until(() => centre() === first, 14_000), 'NON-VACUITY: Origin: the first bar held at the press is at the centre').toBe(true)
          const n = rows().count
          expect(n, 'NON-VACUITY: the older window it asked for is behind it').toBeGreaterThan(ALL.length - FROM)
          expect(n, 'NON-VACUITY: rows are left to join').toBeLessThan(ALL.length)
          await wait(900)
          const holdsNewest = candles().data().at(-1).time === newest
          const w = watch(), at = w.dates(), mark = S.calls.length
          await act(async () => { M.store.registry.dispatch(KEY, { type: 'scroll-back', key: KEY, gen: M.store.registry.getSnapshot(KEY).gen, server: true,
            payload: { ticker: 'RB', tf: '5', bars: ALL.slice(0, ALL.length - n) } }) })
          const joined = await until(() => rows().count === ALL.length, 10_000)
          await wait(900)
          const paints = w.paints.length
          await act(async () => { S.chart.applyOptions({ layout: { fontSize: 13 } }) })   // (a paint after the join for certain)
          const drawn = await until(() => w.paints.length > paints, 5000)
          w.stop()
          expect(joined, 'NON-VACUITY: the chart holds the older rows').toBe(true)
          expect(drawn, 'NON-VACUITY: the chart painted').toBe(true)
          return { at, holdsNewest, centred: centre() === first, screen: screenRows(), handed: handedSince(mark).most, library: candles().data().length, paints: [...new Set(w.paints)], reads: [...new Set(w.reads)] }
        } finally { S.holdBack = null }
      }
      const on = await run({})
      expect(on.holdsNewest, 'NON-VACUITY: Origin moved the window').toBe(false)
      expect(on.paints, 'a paint showed another view').toEqual([on.at])
      expect(on.reads, 'a reading between draws told another view').toEqual([on.at])
      expect(on.centred, 'the bar at the centre').toBe(true)
      expect(on.library, 'the library got the whole history').toBeLessThan(ALL.length * 0.7)
      expect(on.handed, 'the join handed rows').toBeLessThanOrEqual(wide ? 3 * ACROSS : WINDOW)
      const off = await run({ 'uct.chart.originPlace': '0' })
      expect(off.holdsNewest, 'CONTROL the switch off: widened to the newest bar').toBe(true)
      expect([off.paints, off.reads]).toEqual([[off.at], [off.at]])
      expect(on.at, 'the same dates with the switch on and off').toBe(off.at)
      expect(on.screen.series.length, 'NON-VACUITY: candles, volume and averages').toBeGreaterThan(3)
      expect(on.screen, 'the same bars and values on screen with the switch on and off').toEqual(off.screen)
    }, 180_000)
  }

  it('O5 3M and 1Y from the present widen the window as before, call for call', async () => {
    const run = async (flags) => {
      await chart(flags)
      const out = []
      for (const label of ['3M', '1Y']) {
        const mark = S.calls.length
        await pressRaw(label)
        await wait(400)
        out.push(S.calls.slice(mark).filter((c) => c.m === 'setData').map((c) => [c.id, c.rows.length, c.rows[0]?.[0], c.rows.at(-1)?.[0]]))
        expect(candles().data().at(-1).time, `${label}: the window still ends at the newest bar`).toBe(S.newest ?? (S.newest = candles().data().at(-1).time))
      }
      return out
    }
    const on = await run({})
    expect(on[0].length, 'NON-VACUITY: 3M widened it').toBeGreaterThan(2)
    expect(await run({ 'uct.chart.originPlace': '0' })).toEqual(on)
  }, 120_000)
})
