// A PLACE ON THE CANVAS IS READ OFF THE ROWS THE CANVAS HOLDS (2026-12-29). With extended hours hidden the canvas holds the
// regular session only (78 five-minute rows a day), and four tools looked the place up among every row (192 a day). The real
// chart on the real library (a stubbed canvas); the library's own `coordinateToTime` says which candle is under the pointer.
//   E1  Ctrl+drag, extended hours hidden: both ends are the candles under the pointer; a drawing already stored is untouched
//   E2  Go to date (Alt+G): the day asked for is in the middle of the picture
//   E3  the custom period: the days under the pointer
//   E4  the replay day pick: the day under the pointer
//   E5  CONTROLS extended hours shown, and a daily chart: E1 to E4 as they always were
//   E7  a line drawn past the last candle, with an alert on it: at each candle the alert's price is the line's on the canvas
//   E8  that alert is not written again by a chart that only opens
//   E10 the right-click menu's candle ("Add to Portfolio" takes its price and day): under the pointer, else the newest one drawn
//   E11 the same in a replay · E12 with Heikin Ashi · E13 on a line and an area chart · E14 a weekly candle's day
//   E6  Alt+N keeps its side by the newest price there is: after the close that is an extended-hours one, drawn or not
//   E9  a line past the last candle that is moved: its alert is written once, counted from the last candle drawn
// "before the open": a daily chart that shows extended hours holds one candle more than the store, today's
// Broken copies: dr1 the line (E1) · dr2 the date (E2) · dr3 the period (E3) · dr4 the replay day (E4) · dr5 the alert's side
// read off the canvas (E6) · dr6 the alert's line from every row (E7) · dr7 the same where it is kept in step (E9) · dr8 the rows
// without the candle before the open (E7, that view)
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] }))
const early = vi.hoisted(() => ({ on: false, agg: { open: 101, high: 102, low: 100, close: 101, volume: 5000 } }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../utils/extSession', async (orig) => {
  const real = await orig()
  return { ...real, getExtSessionCached: () => (early.on ? { session: 'pre', anchorDate: '2026-09-29' } : { session: 'rth', anchorDate: '2026-09-28' }) }
})
vi.mock('../hooks/useSessionExtBars', () => ({ default: (sym, session, active) => ({ agg: active ? early.agg : null, ready: !!active }) }))
vi.mock('../context/AuthContext', async () => {
  const { createContext } = await import('react')
  const me = { user: { id: 'u1' }, plan: 'pro', isPaid: true, loading: false }
  return { useAuth: () => me, useIsPaid: () => true, AuthContext: createContext(me) }
})
vi.mock('./chart/ChartToolbar', async (orig) => {
  const { forwardRef } = await import('react')
  return { ...(await orig()), default: forwardRef(function Bar() { return null }) }
})

const posts = [], writes = [], bodies = [], server = { alerts: [], asked: 0 }
const saved = {}
beforeAll(() => {
  for (const k of ['clientWidth', 'clientHeight']) saved[k] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)
  saved.rect = Element.prototype.getBoundingClientRect
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get() { return 900 }, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get() { return 500 }, configurable: true })
  Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 900, bottom: 500, width: 900, height: 500, x: 0, y: 0, toJSON() {} })
})
afterAll(() => {
  for (const k of ['clientWidth', 'clientHeight']) { if (saved[k]) Object.defineProperty(HTMLElement.prototype, k, saved[k]); else delete HTMLElement.prototype[k] }
  Element.prototype.getBoundingClientRect = saved.rect
  vi.unstubAllGlobals()
})
beforeEach(() => {
  localStorage.clear(); localStorage.setItem('uct.renderwindow.off', '1')
  Object.assign(S, { calls: [], n: 0, chart: null, charts: [] }); S.ids.clear(); S.live.clear()
  posts.length = 0; writes.length = 0; bodies.length = 0; Object.assign(server, { alerts: [], asked: 0 }); _resetBoundAlertSync()
  vi.stubGlobal('fetch', vi.fn((url, init) => {
    const alerts = /watchlist-alerts/.test(String(url)), get = !init?.method || init.method === 'GET'
    if (alerts && init?.method === 'POST') posts.push(JSON.parse(init.body))
    if (alerts && /PATCH|DELETE/.test(init?.method || '')) { writes.push(init.method); bodies.push(init.body ? JSON.parse(init.body) : null) }
    if (alerts && get) server.asked += 1
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => 'application/json' }, clone() { return this }, json: async () => (alerts && get ? server.alerts : { ok: true, id: 1 }), text: async () => '{}' })
  }))
})
afterEach(() => { cleanup(); drawingsStore.clearAll('AAA'); localStorage.clear() })

const { default: StockChart } = await import('./StockChart')
const { mergeChartSettings } = await import('./chart/chartDefaults')
const { fromChartTime, toChartTime } = await import('./chart/barTime')
const drawingsStore = await import('./chart/drawingsStore')
const { _resetBoundAlertSync } = await import('./chart/useBoundDrawingAlerts')

// ten trading days (Mon 2026-11-02 to Fri 2026-11-13, New York = UTC-5), 04:00 to 19:55 every five minutes: 192 rows a day, 78 of
// them the regular session's. About 100 in the regular session, 110 after the close.
const DAYS = [2, 3, 4, 5, 6, 9, 10, 11, 12, 13]
const row = (t, c) => ({ t, o: c - 0.1, h: c + 0.5, l: c - 0.5, c, v: 1000 })
const FIVES = DAYS.flatMap((d) => Array.from({ length: 192 }, (_, i) => row(Date.UTC(2026, 10, d, 9, 0) / 1000 + i * 300, i >= 144 ? 110 : 100 + Math.sin(i / 9))))
const DAILY = Array.from({ length: 120 }, (_, i) => ({ ...row(0, 100 + Math.sin(i / 9)), t: new Date(Date.UTC(2026, 5, 1 + i)).toISOString().slice(0, 10) }))
const settings = (ext) => ({ ...mergeChartSettings(null), extendedHoursShading: ext })
const VIEWS = {
  hidden: { rows: FIVES, tf: '5', cs: settings(false), drawn: 780 },
  'extended hours shown': { rows: FIVES, tf: '5', cs: settings(true), drawn: 1920 },
  'a daily chart': { rows: DAILY, tf: 'D', cs: settings(false), drawn: 120 },
  'a daily chart before the open': { rows: DAILY, tf: 'D', cs: settings(false), drawn: 121, props: { sessionView: 'extended' }, early: true },
}
const candles = () => [...S.live.values()].find((e) => e.kind === 'candle')?.s
const step = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
// (`lockWatermark`, as every member's chart has it (pane/ChartPane.jsx): else a press on the ticker's big letters is theirs)
const start = async (view, props = {}) => {
  const v = VIEWS[view]
  early.on = !!v.early
  render(<SWRConfig value={{ provider: () => new Map() }}><StockChart sym="AAA" tf={v.tf} barsOverride={v.rows} settingsOverride={v.cs} showDrawingTools lockWatermark {...v.props} {...props} /></SWRConfig>)
  await waitFor(() => expect(candles()?.data().filter((r) => r.close != null).length, 'the rows this view draws').toBe(v.drawn), { timeout: 8000 })
  await step(200)
}
const plot = () => S.chart.chartElement()
/** Show these rows. (The library moves its view at its next frame, not in the call: a place read before that is the old one.) */
const look = async (from, to) => {
  await act(async () => { S.chart.timeScale().setVisibleLogicalRange({ from, to }) })
  await step(120)
  const r = S.chart.timeScale().getVisibleLogicalRange()
  expect(Math.abs(r.from - from) + Math.abs(r.to - to), `the view asked for: ${from} to ${to}, not ${r.from} to ${r.to}`).toBeLessThan(2)
}
const prices = async () => {
  act(() => { candles().priceScale().applyOptions({ autoScale: false }); candles().priceScale().setVisibleRange({ from: 90, to: 120 }) })
  await step(50)
}
/** The time of the candle under `x`, by the library (the axis's own time: New York wall clock, or a date). */
const under = (x) => S.chart.timeScale().coordinateToTime(x)
/** The mouse on the price pane, as the library hears it (it listens on the pane's own canvas, and only after the mouse came in). */
const hover = async (x, y) => {
  const pane = [...plot().querySelector('tr').children[1].querySelectorAll('canvas')].at(-1), heard = []
  const hear = (p) => heard.push(p.seriesData.size)
  S.chart.subscribeCrosshairMove(hear)
  await pointer(pane, 'mouseenter', x, y); await pointer(pane, 'mousemove', x, y)
  S.chart.unsubscribeCrosshairMove(hear)
  expect(heard.length, 'NON-VACUITY: the library heard the mouse').toBeGreaterThan(0)
  return heard.at(-1) > 0
}
const dayOf = (axisTime) => (typeof axisTime === 'number' ? new Date(axisTime * 1000).toISOString().slice(0, 10) : String(axisTime))
const axisTimeOf = (t) => (typeof t === 'number' ? toChartTime(t) : t)
const pointer = (target, type, x, y, extra = {}) => act(async () => {
  const e = new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true, ...extra })
  Object.defineProperty(e, 'pointerType', { value: 'mouse' })
  target.dispatchEvent(e)
})

describe.each(Object.keys(VIEWS))('%s', (view) => {
  it('E1 Ctrl+drag: both ends are the candles under the pointer, and a stored drawing stays', async () => {
    const old = { type: 'trendline', points: [{ time: FIVES[20].t, price: 99 }, { time: FIVES[400].t, price: 101 }], color: '#c9a84c', lineWidth: 1 }
    act(() => { drawingsStore.addDrawing('AAA', old) })
    await start(view)
    const [a, b] = [under(300), under(600)]
    expect(a).not.toEqual(b)
    await pointer(plot(), 'pointerdown', 300, 200, { ctrlKey: true })
    await pointer(window, 'pointerup', 600, 240, { ctrlKey: true })
    const all = drawingsStore.getSnapshot('AAA').drawings
    expect(all).toHaveLength(2)
    expect(all[1].points.map((p) => axisTimeOf(p.time))).toEqual([a, b])
    expect(all[0].points).toEqual(old.points)
  }, 40000)

  it('E2 Go to date: the day asked for is in the middle', async () => {
    await start(view)
    await act(async () => { fireEvent.keyDown(document.body, { altKey: true, code: 'KeyG', key: 'g' }) })
    const day = VIEWS[view].tf === 'D' ? '2026-07-15' : '2026-11-05'
    await act(async () => { fireEvent.change(document.querySelector('input[type="date"]'), { target: { value: day } }) })
    await step(50)
    const r = S.chart.timeScale().getVisibleLogicalRange()
    const mid = candles().dataByIndex(Math.round((r.from + r.to) / 2))
    expect(dayOf(mid.time)).toBe(day)
  }, 40000)

  it('E3 the custom period: the days under the pointer', async () => {
    const got = []
    await start(view, { periodSelect: true, onPeriodSelected: (...x) => got.push(x) })
    await look(0, VIEWS[view].drawn - 1)
    const want = [under(200), under(700)].map((t) => Number(dayOf(t).replace(/-/g, '')))
    expect(want[0]).toBeLessThan(want[1])
    await pointer(plot(), 'pointerdown', 200, 200)
    await pointer(window, 'pointerup', 700, 200)
    expect(got.map((x) => x.slice(0, 2))).toEqual([want])
  }, 40000)

  it('E4 the replay day: the day under the pointer', async () => {
    const got = []
    await start(view, { replayPick: true, onReplayCutoffPicked: (iso) => got.push(iso) })
    await look(0, VIEWS[view].drawn - 1)
    const want = dayOf(under(620))
    await pointer(plot(), 'pointerdown', 620, 200)
    await pointer(window, 'pointerup', 620, 200)
    expect(got).toEqual([want])
  }, 40000)

  /** A line from 50 candles back to 10 bars past the last candle, with an alert on it. */
  const armed = async () => {
    await start(view)
    const last = VIEWS[view].drawn - 1, x = (i) => S.chart.timeScale().logicalToCoordinate(i)
    await prices(); await look(last - 60, last + 20)
    const [x1, x2] = [x(last - 50), x(last + 10)], [y1, y2] = [300, 150]
    await pointer(plot(), 'pointerdown', x1, y1, { ctrlKey: true })
    await pointer(window, 'pointerup', x2, y2, { ctrlKey: true })
    const line = drawingsStore.peekDrawings('AAA')[0]
    expect(line.points[1].futureBars).toBe(10)
    expect(line.points[1].futureTf, 'and in which bars').toBe(VIEWS[view].tf)
    expect(axisTimeOf(line.points[1].time), 'counted from the last candle drawn').toEqual(candles().dataByIndex(last).time)
    await act(async () => { window.dispatchEvent(new CustomEvent('uct:drawing-alert', { detail: { sym: 'AAA', drawingId: line.id, direction: 'above' } })) })
    await waitFor(() => expect(posts).toHaveLength(1))
    return { last, line, alert: posts[0], lineAt: (i) => candles().coordinateToPrice(y1 + ((y2 - y1) * (x(i) - x1)) / (x2 - x1)) }
  }
  /** The server's own sum (watchlist_alert_service._alert_level_now): the straight line between the two anchors, at candle `i`. */
  const alertAt = (a, i) => {
    const at = candles().dataByIndex(i).time
    const utc = typeof at === 'number' ? fromChartTime(at) : Date.parse(`${dayOf(at)}T16:00:00Z`) / 1000
    return a.anchor_p1 + ((a.anchor_p2 - a.anchor_p1) * (utc - a.anchor_t1)) / (a.anchor_t2 - a.anchor_t1)
  }

  it("E7 a line past the last candle: at each candle its alert's price is the line's", async () => {
    const { last, alert, lineAt } = await armed()
    expect(alert.alert_type).toBe('trendline')
    for (const i of [last - 40, last - 20, last]) expect(alertAt(alert, i), `candle ${i - last} from the last`).toBeCloseTo(lineAt(i), 1)
  }, 40000)

  it('E8 E9 a chart that opens writes nothing; the line moved up by 2: one write, 2 higher at each candle', async () => {
    const { last, line, alert } = await armed()
    cleanup(); _resetBoundAlertSync()
    Object.assign(server, { asked: 0, alerts: [{ ...alert, id: 'a1', is_active: 1 }] })
    await start(view)
    await waitFor(() => expect(server.asked, 'NON-VACUITY: the list was read').toBeGreaterThan(0))
    await step(300)
    expect(writes, 'E8').toEqual([])
    act(() => { drawingsStore.updateDrawing('AAA', line.id, { points: line.points.map((p) => ({ ...p, price: p.price + 2 })) }) })
    await waitFor(() => expect(writes).toEqual(['PATCH']))
    for (const i of [last - 40, last]) expect(alertAt(bodies[0], i), `candle ${i - last} from the last`).toBeCloseTo(alertAt(alert, i) + 2, 1)
  }, 40000)
})

describe('what asks for the newest price', () => {
  it('E6 Alt+N at 105 after the close (regular close about 100, now 110): "below", with the extended hours hidden too', async () => {
    await start('hidden')
    await prices()
    const y = candles().priceToCoordinate(105)
    expect(y).toBeGreaterThan(0)
    act(() => { fireEvent.mouseMove(plot(), { clientX: 300, clientY: y }) })
    await act(async () => { fireEvent.keyDown(document.body, { altKey: true, code: 'KeyN', key: 'n' }) })
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].target_price).toBeCloseTo(105, 0)
    expect(posts[0].direction).toBe('below')
  }, 40000)
})

describe('the right-click menu', () => {
  /** Right-click `at` slots from the newest candle drawn; the candle the menu was given, and the one drawn there. */
  const menuAt = async (view, at, { moved = false, props = {} } = {}) => {
    const got = []
    await start(view, { onBarContextMenu: (p) => got.push(p), ...props })
    const drawn = () => candles().data().filter((r) => r.close != null), last = drawn().length - 1
    await prices(); await look(last - 60, last + 20)
    const x = S.chart.timeScale().logicalToCoordinate(last + at)
    if (moved) expect(await hover(x, 200), 'a candle is under the mouse').toBe(at <= 0)
    await act(async () => { fireEvent.contextMenu(plot(), { clientX: x, clientY: 200, button: 2 }) })
    await step(50)
    expect(got, 'NON-VACUITY: the menu was asked for').toHaveLength(1)
    return { bar: { ...got[0].bar, day: got[0].barDay }, there: drawn()[last + Math.min(0, at)], menu: got[0] }
  }
  /** (a candle under the mouse carries its time as a number, a daily one too: midnight UTC of its day) */
  const secs = (t) => (typeof t === 'number' ? t : Date.parse(`${t}T00:00:00Z`) / 1000)
  const same = (bar, there) => {
    expect(secs(bar.t), 'the day and time').toBe(typeof there.time === 'number' ? fromChartTime(there.time) : secs(there.time))
    expect(bar.c, 'the price').toBeCloseTo(there.close, 6)
    expect(bar.day, 'the trading day that goes with it').toBe(dayOf(there.time))
  }
  describe.each(Object.keys(VIEWS))('%s', (view) => {
    it.each([['a candle', -30, false], ['a candle, the mouse moved there', -30, true], ['the blank space right of the newest one', 8, false], ['the same, the mouse moved there', 8, true]])('E10 on %s', async (_, at, moved) => {
      const { bar, there } = await menuAt(view, at, { moved })
      same(bar, there)
    }, 40000)
  })
  /** A daily-kind chart of `rows` without a menu of its own (the app's menu hears of it); right-click row `at`, the mouse moved there first or not. */
  const barAt = async (tf, rows, at, cs, moved) => {
    early.on = false
    const got = [], v = VIEWS['a daily chart']
    window.addEventListener('uct:chart-contextmenu', (e) => got.push(e.detail), { once: true })
    render(<SWRConfig value={{ provider: () => new Map() }}><StockChart sym="AAA" tf={tf} barsOverride={rows} settingsOverride={{ ...v.cs, ...cs }} lockWatermark /></SWRConfig>)
    await waitFor(() => expect([...S.live.values()].some((e) => e.s.data?.().filter((r) => (r.close ?? r.value) != null).length === rows.length)).toBe(true), { timeout: 8000 })
    await step(200); await look(at - 20, at + 20)
    const x = S.chart.timeScale().logicalToCoordinate(at)
    if (moved) expect(await hover(x, 200), 'a candle is under the mouse').toBe(true)
    await act(async () => { fireEvent.contextMenu(plot(), { clientX: x, clientY: 200, button: 2 }) })
    expect(got, 'NON-VACUITY: the menu was asked for').toHaveLength(1)
    return { ...got[0].bar, day: got[0].barDay }
  }
  it.each(['line', 'area'])('E13 %s: the pointed place has only a time, the menu has the whole candle', async (chartType) => {
    const real = DAILY[70], bar = await barAt('D', DAILY, 70, { chartType }, true)
    expect([bar.day, bar.o, bar.h, bar.l, bar.c]).toEqual([real.t, real.o, real.h, real.l, real.c])
  }, 40000)
  it.each([false, true])('E14 a weekly candle (the mouse moved there: %s): the last day traded of its week', async (moved) => {
    const weeks = Array.from({ length: 60 }, (_, i) => ({ ...row(0, 100 + Math.sin(i / 9)), t: new Date(Date.UTC(2025, 9, 3 + 7 * i)).toISOString().slice(0, 10) }))
    expect(weeks[26].t, 'Good Friday').toBe('2026-04-03')
    expect((await barAt('W', weeks, 26, {}, moved)).day).toBe('2026-04-02')
  }, 40000)
  it('E11 in a replay the blank space names the newest candle shown, never a later one', async () => {
    early.on = false
    const got = []
    const v = VIEWS['a daily chart'], day = DAILY[60].t
    render(<SWRConfig value={{ provider: () => new Map() }}><StockChart sym="AAA" tf="D" barsOverride={v.rows} settingsOverride={v.cs} lockWatermark replayCutoff={day} onBarContextMenu={(p) => got.push(p)} /></SWRConfig>)
    await waitFor(() => expect(candles()?.data().filter((r) => r.close != null).length).toBe(61), { timeout: 8000 })
    await step(200); await prices(); await look(20, 80)
    const x = S.chart.timeScale().logicalToCoordinate(68)
    await act(async () => { fireEvent.contextMenu(plot(), { clientX: x, clientY: 200, button: 2 }) })
    expect(got.map((p) => p.bar.t)).toEqual([day])
  }, 40000)
  it('E12 with Heikin Ashi candles: the price that was traded, not the average that is drawn', async () => {
    const cs = { ...VIEWS['a daily chart'].cs, heikinAshi: true }
    const { bar, there } = await menuAt('a daily chart', -30, { moved: true, props: { settingsOverride: cs } })
    const real = DAILY.find((r) => r.t === there.time)
    expect(Math.abs(there.close - real.c), 'NON-VACUITY: the drawn close is another').toBeGreaterThan(0.01)
    expect([bar.o, bar.h, bar.l, bar.c]).toEqual([real.o, real.h, real.l, real.c])
  }, 40000)
})
