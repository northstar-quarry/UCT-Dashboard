// @vitest-environment jsdom
/* A POINT PAST THE LAST CANDLE IS COUNTED FROM THE CANDLE STORED WITH IT (2026-12-29), never from the newest one.
 *   S1-S8  its place among the candles of a chart (drawingTimeBase.futureSlot)
 *   P1-P5  the place of an end older than every row loaded (drawingTimeBase.placeOf)
 *   M1-M5  who writes it: a sideways move stores the bars and their timeframe, a move onto a candle takes both off, a move
 *          up or down leaves the point alone
 *   A1-A9  its alert's time (drawingAlertAnchors): the same whatever candles came since
 *   R1-R5  an alert row counted from the newest candle is put right once, by a chart on screen of the line's own kind
 * StockChart.futurePoint.test.jsx has the drawn line itself. All prices are synthetic.
 */
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { mutate } from 'swr'
import ChartDrawingOverlay from './ChartDrawingOverlay'
import { BoardVisibilityContext, createBoardVisibility } from './boardVisibility'
import { futureSlot, placeOf } from './drawingTimeBase'
import { measurementFor } from './drawingMeasure'
import { anchorsForDrawing, futureTimesStand } from './drawingAlertAnchors'
import useBoundDrawingAlerts, { _resetBoundAlertSync } from './useBoundDrawingAlerts'
import { fromChartTime } from './barTime'
import { resampleSpec } from './timeframes'
import { resampleForSpec, resampleDailyToMonthly, resampleDailyToWeekly } from '../../utils/resampleBars'
import { isTradingDay } from '../../lib/marketClock/sessionCalendar'

vi.mock('../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: true, isPremarket: false, isExtended: false }) }))

// regular sessions of five-minute candles, Tue 2026-11-10 to Thu 2026-11-12 (New York = UTC-5): 78 a day
const FIVES = [10, 11, 12].flatMap((d) => Array.from({ length: 78 }, (_, i) => ({ t: Date.UTC(2026, 10, d, 14, 30) / 1000 + i * 300, o: 104, h: 105, l: 103, c: 104, v: 1 })))
// trading days from Mon 2026-11-02 (Thanksgiving is Thu 26, the 27th is a half day)
const DAYS = [2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 16, 17, 18, 19, 20, 23, 24, 25, 27, 30].map((d) => ({ t: `2026-11-${String(d).padStart(2, '0')}`, o: 104, h: 105, l: 103, c: 104, v: 1 }))
const inRows = (rows) => (t) => {
  if (typeof t !== typeof rows[0].t) return null
  let at = 0
  rows.forEach((r, i) => { if (r.t <= t) at = i })
  return at
}
const place = (t, rows, tf) => placeOf(t, rows, inRows(rows), tf)
const slot = (p, rows, tf) => futureSlot(p, rows, (t) => place(t, rows, tf), tf)

describe('its place among the candles', () => {
  const p = { time: FIVES[100].t, price: 1, futureBars: 10, futureTf: '5' }
  it('S1 is the same place whatever candles came since', () => {
    for (const n of [101, 105, 111, 200]) expect(slot(p, FIVES.slice(0, n), '5')).toBe(110)
  })
  it('S2 on a chart that begins later or earlier it is the same candle', () => {
    expect(slot(p, FIVES.slice(60, 101), '5')).toBe(50)
  })
  it('S3 its candle is older than every row loaded: as far left as it will be when they join, never counted from today', () => {
    expect(slot(p, FIVES.slice(150), '5')).toBe(110 - 150)
    expect(slot(p, FIVES.slice(105), '5'), 'the end is on a loaded row, its candle is not').toBe(110 - 105)
  })
  it('S4 another timeframe: the same moment', () => {
    const quarter = FIVES.filter((_, i) => i % 3 === 0)
    // the 5-minute candle 100 lies in the 15-minute candle 33; ten bars of five minutes are 50 minutes
    expect(slot(p, quarter.slice(0, 34), '15')).toBe(36)
    expect(slot({ time: '2026-11-13', futureBars: 2, futureTf: 'W' }, DAYS.slice(0, 10), 'D')).toBe(19)
  })
  it('S5 stored before the timeframe was: the bars of the chart that shows it', () => {
    const old = { time: FIVES[100].t, futureBars: 10 }
    expect(slot(old, FIVES.slice(0, 105), '5')).toBe(110)
    expect(slot(old, FIVES.filter((_, i) => i % 3 === 0).slice(0, 40), '15')).toBe(43)
  })
  it('S6 no stored time, or one of another kind: from the newest candle, as ever; a point on a candle has no such place', () => {
    expect(slot({ futureBars: 3 }, FIVES.slice(0, 101), '5')).toBe(103)
    expect(slot({ time: '2026-11-10', futureBars: 3 }, FIVES.slice(0, 101), '5')).toBe(103)
    expect(slot({ time: FIVES[3].t }, FIVES, '5')).toBeNull()
  })
  it('S8 a custom timeframe: the same moment on the others, and it counts its own bars', () => {
    const four = { time: FIVES[78].t, price: 1, futureBars: 10, futureTf: '240' }       // ten bars of four hours: 2400 minutes
    expect(slot(four, FIVES.slice(0, 101), '5')).toBe(78 + 480)
    expect(slot(four, resampleForSpec(FIVES, resampleSpec('240')), '240')).toBe(2 + 10)
    expect(slot({ ...p, futureBars: 48 }, resampleForSpec(FIVES, resampleSpec('240')), '240')).toBe(2 + 1)
    expect(slot({ time: '2026-11-13', futureBars: 2, futureTf: '2W' }, DAYS.slice(0, 10), 'D')).toBe(9 + 20)
    expect(slot({ time: '2026-11-13', futureBars: 2, futureTf: '3M' }, DAYS.slice(0, 10), 'D')).toBe(9 + 126)
  })
  it('S7 a measure to that point keeps its number of bars', () => {
    const span = [{ time: FIVES[90].t, price: 1 }, { ...p, price: 2 }]
    for (const n of [101, 130]) {
      const bars = FIVES.slice(0, n), m = measurementFor(span, [{}, {}], { bars, indexOf: inRows(bars), tf: '5', barSeconds: 300 })
      expect(m.bars).toBe(20); expect(m.seconds).toBe(20 * 300)
    }
  })
})

describe('a time older than every row loaded', () => {
  const step = (rows, min, from, days, hours) => days.flatMap((d) => Array.from({ length: hours(d) }, (_, i) => ({ t: Date.UTC(2026, 10, d, 14, 30) / 1000 + (from + i * min) * 60 })))
  // Mon 23 to Mon 30 November: Thanksgiving is out, Friday 27 closes at 13:00
  const WEEK = [23, 24, 25, 27, 30]
  const cases = {
    '5 minutes, regular hours, over a holiday and a half day': ['5', step(null, 5, 0, WEEK, (d) => (d === 27 ? 42 : 78))],
    '60 minutes, regular hours': ['60', step(null, 60, 0, WEEK, (d) => (d === 27 ? 4 : 7))],
    '5 minutes, extended hours': ['5', step(null, 5, -330, WEEK, () => 192)],
    '15 minutes, round the clock': ['15', Array.from({ length: 700 }, (_, i) => ({ t: Date.UTC(2026, 10, 20) / 1000 + i * 900 }))],
    daily: ['D', DAYS],
    'daily, a ticker that trades every day': ['D', Array.from({ length: 40 }, (_, i) => ({ t: new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10) }))],
    weekly: ['W', Array.from({ length: 12 }, (_, i) => ({ t: new Date(Date.UTC(2026, 8, 4 + 7 * i)).toISOString().slice(0, 10) }))],
    monthly: ['M', Array.from({ length: 12 }, (_, i) => ({ t: new Date(Date.UTC(2026, i, 1)).toISOString().slice(0, 10) }))],
  }
  // the custom ones, built by the chart's own code
  const full = step(null, 5, 0, WEEK, (d) => (d === 27 ? 42 : 78)), wide = step(null, 5, -330, WEEK, () => 192)
  for (const tf of ['45', '120', '240']) {
    cases[`${tf} minutes, regular hours`] = [tf, resampleForSpec(full, resampleSpec(tf))]
    cases[`${tf} minutes, extended hours`] = [tf, resampleForSpec(wide, resampleSpec(tf, { extended: true }))]
  }
  const year = Array.from({ length: 700 }, (_, i) => ({ t: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10) })).filter((r) => isTradingDay(r.t))
  cases['two weeks'] = ['2W', resampleForSpec(resampleDailyToWeekly(year), resampleSpec('2W'))]
  cases['three months'] = ['3M', resampleForSpec(resampleDailyToMonthly(year), resampleSpec('3M'))]
  it.each(Object.keys(cases))('P1 %s: each older row stands where it is when the older rows join', (name) => {
    const [tf, all] = cases[name]
    for (const cut of [1, Math.floor(all.length / 3), all.length - 9]) {
      if (cut < 1) continue
      const rows = all.slice(cut)
      expect(all.slice(0, cut).map((r) => place(r.t, rows, tf))).toEqual(all.slice(0, cut).map((_, i) => i - cut))
    }
  })
  it('P4 a chart that skips candles (a thin ticker: one five-minute candle in four; two days over weekends): close to where they will be', () => {
    const thin = wide.filter((_, i) => i % 4 === 0), pairs = resampleForSpec(year, resampleSpec('2D'))
    for (const [tf, all, off] of [['5', thin, 1], ['2D', pairs, 3]]) {
      const cut = Math.floor(all.length / 2), rows = all.slice(cut)
      const got = all.slice(0, cut).map((r) => place(r.t, rows, tf))
      expect(Math.max(...got.map((g, i) => Math.abs(g - (i - cut)))), tf).toBeLessThanOrEqual(off)
    }
  })
  const everyday = Array.from({ length: 300 }, (_, i) => ({ t: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10) }))
  it.each([
    ['2D', 'a ticker that trades every day', everyday, resampleForSpec(everyday, resampleSpec('2D'))],
    ['2W', 'the weekly chart', resampleDailyToWeekly(year), cases['two weeks'][1]],
    ['3M', 'the monthly chart', resampleDailyToMonthly(year), cases['three months'][1]],
  ])('P5 %s, a point set on a candle of %s: in the candle that will hold it', (tf, _, points, all) => {
    const cut = all.length - 4, rows = all.slice(cut), older = points.filter((p) => p.t >= all[0].t && p.t < rows[0].t)
    expect(older.length).toBeGreaterThan(9)
    expect(older.map((p) => place(p.t, rows, tf))).toEqual(older.map((p) => inRows(all)(p.t) - cut))
  })
  it('P2 a loaded row keeps its own place; a time of another kind has none', () => {
    expect(place(FIVES[7].t, FIVES, '5')).toBe(7)
    expect(place(FIVES[0].t, FIVES, '5')).toBe(0)
    expect(place('2026-11-02', FIVES, '5')).toBeNull()
  })
  it('P3 a measure begun before the loaded rows says the number of bars it has when they join', () => {
    const span = [{ time: FIVES[20].t, price: 100 }, { time: FIVES[130].t, price: 110 }]
    for (const cut of [0, 100]) {
      const bars = FIVES.slice(cut)
      expect(measurementFor(span, [{}, {}], { bars, indexOf: (t) => place(t, bars, '5'), tf: '5', barSeconds: 300 }).bars).toBe(110)
    }
  })
})

/** The drawing layer over a chart of 10 px a candle, one line selected; a key moves it. */
const moved = async (points, keys, { bars = FIVES.slice(0, 106), tf = '5' } = {}) => {
  const pane = { getHeight: () => 400, getHTMLElement: () => null }
  const chartRef = createRef(), seriesRef = createRef(), NOOP = () => {}
  chartRef.current = {
    panes: () => [pane], options: () => ({ layout: { background: { color: '#0f0f0f' } } }), priceScale: () => ({ width: () => 56 }),
    timeScale: () => ({
      height: () => 30, coordinateToLogical: (x) => x / 10, logicalToCoordinate: (i) => i * 10, timeToCoordinate: () => 100,
      getVisibleLogicalRange: () => ({ from: 0, to: 90 }), subscribeVisibleLogicalRangeChange: NOOP, unsubscribeVisibleLogicalRangeChange: NOOP,
    }),
  }
  seriesRef.current = {
    priceScale: () => ({ width: () => 56, options: () => ({ scaleMargins: { top: 0.1, bottom: 0.22 } }) }),
    priceToCoordinate: (v) => 400 - v, coordinateToPrice: (y) => 400 - y, getPane: () => pane,
  }
  let drawing = { id: 'd', type: 'trendline', tb: 'unix', points }
  const node = () => (
    <ChartDrawingOverlay chartRef={chartRef} seriesRef={seriesRef} bars={bars} tf={tf} activeTool={null} setActiveTool={NOOP} color="#c9a84c" lineWidth={1}
      drawings={[drawing]} addDrawing={() => 'x'} updateDrawing={(id, u) => { drawing = { ...drawing, ...u } }} removeDrawing={NOOP}
      selectedId="d" setSelectedId={NOOP} undo={NOOP} redo={NOOP} snapshotHistory={NOOP} savedColors={[]} repeatMode={false} />
  )
  const h = render(node())
  for (const key of keys) {
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
    h.rerender(node())
  }
  return drawing.points
}
describe('who writes it', () => {
  // drawn when candle 100 was the last one, ten bars on; five candles came since, so it stands five past the last (105)
  const start = { time: FIVES[80].t, price: 100 }, end = { time: FIVES[100].t, price: 110, futureBars: 10, futureTf: '5' }
  it('M1 one bar to the right: one bar further than it stood', async () => {
    const [a, b] = await moved([start, end], ['ArrowRight'])
    expect(a.time).toBe(FIVES[81].t)
    expect(b).toMatchObject({ time: FIVES[105].t, futureBars: 6, futureTf: '5' })
  })
  it('M2 moved on another timeframe: that timeframe is stored', async () => {
    const [, b] = await moved([start, { ...end, futureTf: undefined }], ['ArrowRight'], { tf: '15' })
    expect(b).toMatchObject({ futureBars: 6, futureTf: '15' })
  })
  it('M3 back onto a candle: neither the bars nor their timeframe stay', async () => {
    const [, b] = await moved([start, end], Array(6).fill('ArrowLeft'))
    expect(b).toEqual({ time: FIVES[104].t, price: 110 })
  })
  it('M4 up: only the price changes', async () => {
    const [, b] = await moved([start, end], ['ArrowUp'])
    expect(b).toEqual({ ...end, price: expect.any(Number) })
    expect(b.price).not.toBe(110)
  })
  it('M5 an end that stood on a candle goes past the last one: both are stored', async () => {
    const [, b] = await moved([start, { time: FIVES[105].t, price: 110 }], ['ArrowRight'])
    expect(b).toMatchObject({ time: FIVES[105].t, futureBars: 1, futureTf: '5' })
  })
})

const line = (time, futureBars, futureTf, from = time) => ({ id: 'L', type: 'trendline', tb: 'unix', points: [{ time: from, price: 100 }, { time, price: 110, futureBars, ...(futureTf ? { futureTf } : {}) }] })
const at = (d, bars, tf) => anchorsForDrawing(d, { bars, tf, etOffset: fromChartTime }).anchor_t2
const noon = (day) => Date.parse(`${day}T16:00:00Z`) / 1000
describe("its alert's time", () => {
  it('A1 five minutes: ten bars after its candle, whatever candles came since', () => {
    const d = line(FIVES[20].t, 10)
    for (const n of [21, 25, 60]) expect(at(d, FIVES.slice(0, n), '5')).toBe(FIVES[30].t)
  })
  it('A2 daily: trading days, over two weekends, Thanksgiving left out', () => {
    for (const n of [10, 12]) expect(at(line('2026-11-13', 9), DAYS.slice(0, n), 'D')).toBe(noon('2026-11-27'))
  })
  it('A3 a ticker that trades every day: days', () => {
    const coin = Array.from({ length: 20 }, (_, i) => ({ t: new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10) }))
    expect(at(line('2026-11-20', 9), coin, 'D')).toBe(noon('2026-11-29'))
  })
  it('A4 it names its timeframe: every chart gives the same time', () => {
    const d = line(FIVES[20].t, 10, '5')
    expect(at(d, FIVES.slice(0, 21), '5')).toBe(FIVES[30].t)
    expect(at(d, FIVES.filter((_, i) => i % 3 === 0).slice(0, 8), '15')).toBe(FIVES[30].t)
  })
  it('A5 across a night: ten bars on until its candle has come, then that candle\'s time', () => {
    const d = line(FIVES[75].t, 10, '5')                                   // 15:45, so the tenth bar is the next day's eighth
    expect(at(d, FIVES.slice(0, 80), '5')).toBe(FIVES[75].t + 3000)
    expect(at(d, FIVES.slice(0, 86), '5')).toBe(FIVES[85].t)
    expect(FIVES[85].t, 'NON-VACUITY: a night lies between').toBeGreaterThan(FIVES[75].t + 3000)
  })
  it('A6 weekly and monthly: weeks and months, from its candle', () => {
    expect(at(line('2026-11-13', 2), [{ t: '2026-11-13' }, { t: '2026-11-20' }], 'W')).toBe(noon('2026-11-27'))
  })
  it.each([['45', 45 * 60], ['120', 7200], ['240', 14400]])('A8 a custom timeframe, %s minutes: ten of its bars', (tf, sec) => {
    expect(at(line(FIVES[20].t, 10, tf), FIVES.slice(0, 40), '5')).toBe(FIVES[20].t + 10 * sec)
    expect(at(line(FIVES[20].t, 10), FIVES.slice(0, 21), tf)).toBe(FIVES[20].t + 10 * sec)
  })
  it.each([['2D', 2], ['2W', 14], ['3M', 90]])('A8 a custom timeframe, %s: three of its bars', (tf, days) => {
    expect(at(line('2026-11-13', 3, tf), DAYS, 'D')).toBe(noon('2026-11-13') + 3 * days * 86400)
  })
  it('A9 an older point whose alert was written as ten DAYS by a 4-hour chart: left as it is', () => {
    const old = line(FIVES[20].t, 10), held = { anchor_t1: 0, anchor_t2: FIVES[20].t + 10 * 86400 }
    for (const tf of ['240', '5']) expect(futureTimesStand(held, old, { bars: FIVES.slice(0, 40), tf, etOffset: fromChartTime })).toBe(true)
  })
  it('A7 what may stand', () => {
    const bars = FIVES.slice(0, 40), stands = (held, d, tf = '5', b = bars) => futureTimesStand({ anchor_t1: 0, anchor_t2: held }, d, { bars: b, tf, etOffset: fromChartTime })
    const old = line(FIVES[20].t, 10), t = FIVES[20].t
    expect(stands(t + 10 * 300, old), 'its own count').toBe(true)
    expect(stands(t + 10 * 900, old), "another timeframe's count").toBe(true)
    expect(stands(FIVES[30].t + 10 * 300, old), 'counted from a newer candle').toBe(false)
    expect(stands(FIVES[30].t + 10 * 300, old, 'D', DAYS), 'a daily chart knows nothing of it').toBe(true)
    const night = line(FIVES[75].t, 10, '5'), n = FIVES[75].t + 3000
    expect(stands(n, night, '5', FIVES.slice(0, 80)), 'its candle has not come').toBe(true)
    expect(stands(n, night, '5', FIVES.slice(0, 90)), 'its candle has come').toBe(false)
    expect(stands(n, night, '15', FIVES.slice(0, 90)), 'another timeframe lets it be').toBe(true)
    expect(stands(FIVES[85].t, night, '5', FIVES.slice(0, 90))).toBe(true)
  })
})

describe('an alert row on a line nobody moved', () => {
  let list = [], patches = [], keeps = true, n = 100
  const rest = (ms = 120) => act(() => new Promise((r) => setTimeout(r, ms)))
  beforeEach(async () => {
    _resetBoundAlertSync(); list = []; patches = []; keeps = true
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      if (init?.method === 'PATCH') {
        const body = JSON.parse(init.body); patches.push(body)
        if (keeps) list = list.map((a) => (a.drawing_id ? { ...a, ...body } : a))
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      }
      return { ok: true, status: 200, json: async () => list.map((a) => ({ ...a })) }
    }))
    await mutate(() => true, undefined, { revalidate: false })
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })
  const look = async () => {
    n += 1; list = [...list, { id: n, sym: 'ZZZ', is_active: true, alert_type: 'line', target_price: n, drawing_id: null }]
    await act(async () => { await mutate('/api/watchlist-alerts') }); await rest()
  }
  const chart = (sym, d, tf, bars, shown = true) => {
    const vis = createBoardVisibility({ layer: true, current: true })
    if (!shown) vis.set('hidden')
    const wrapper = ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider>
    const getBars = () => bars
    return renderHook(() => useBoundDrawingAlerts({ sym, tf, etOffset: fromChartTime, getBars, drawings: [d] }), { wrapper })
  }
  const row = (sym, d, t2) => { const g = anchorsForDrawing(d, { bars: FIVES, tf: '5', etOffset: fromChartTime }); list = [{ id: 1, sym, is_active: true, direction: 'above', drawing_id: 'L', ...g, anchor_t2: t2 }] }
  const old = line(FIVES[20].t, 10), wrong = FIVES[30].t + 3000

  it('R1 counted from a newer candle: one write, then none, on any chart and after a new page load', async () => {
    row('AAA', old, wrong)
    const a = chart('AAA', old, '5', FIVES.slice(0, 40)); await rest(); await look()
    expect(patches).toHaveLength(1)
    expect(patches[0].anchor_t2).toBe(FIVES[30].t)
    chart('AAA', old, '15', FIVES.slice(0, 40)); chart('AAA', old, 'D', DAYS); await look()
    _resetBoundAlertSync(); a.unmount()
    chart('AAA', old, '1', FIVES.slice(0, 40)); await look(); await look()
    expect(patches).toHaveLength(1)
  }, 15_000)
  it('R2 a hidden layer writes nothing', async () => {
    row('BBB', old, wrong)
    const h = chart('BBB', old, '5', FIVES.slice(0, 40), false); await rest(); await look()
    expect(h.result.current.length, 'NON-VACUITY: it has the list').toBeGreaterThan(0)
    expect(patches).toEqual([])
  }, 15_000)
  it('R3 nor does a chart of another kind: daily candles for a five-minute line', async () => {
    row('CCC', old, wrong)
    const h = chart('CCC', old, 'D', DAYS); await rest(); await look()
    expect(h.result.current.length).toBeGreaterThan(0)
    expect(patches).toEqual([])
  }, 15_000)
  it('R4 its candle came after a night: its own timeframe writes that time, once', async () => {
    const d = line(FIVES[75].t, 10, '5')
    row('DDD', d, FIVES[75].t + 3000)
    chart('DDD', d, '15', FIVES.slice(0, 90)); await rest(); await look()
    expect(patches, 'another timeframe').toEqual([])
    chart('DDD', d, '5', FIVES.slice(0, 90)); await look(); await look()
    expect(patches).toHaveLength(1)
    expect(patches[0].anchor_t2).toBe(FIVES[85].t)
  }, 15_000)
  it('R5 the row comes back unchanged (an old page beside this one): still one write', async () => {
    keeps = false
    row('EEE', old, wrong)
    chart('EEE', old, '5', FIVES.slice(0, 40)); await rest(); await look(); await look()
    chart('EEE', old, '15', FIVES.slice(0, 40)); await look()
    expect(patches).toHaveLength(1)
  }, 15_000)
})
