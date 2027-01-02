// ONE time base for stored intraday points: raw unix. A hand-drawn trendline
// (overlay stores bars[i].t) and an Agent trendline (drawingTimeFor) with a
// point past the last candle must give the SAME, true-UTC alert slope.
import { describe, it, expect } from 'vitest'
import { anchorsForDrawing } from './drawingAlertAnchors'
import { drawingTimeFor } from './drawingTools'
import { toChartTime, fromChartTime } from './barTime'
import { axisPlace, isLegacyChartTimePoint, pointUnixTime, toUnixTimeBase, toRawUnixView, stampTimeBase, pointChartTime, drawingsFrom } from './drawingTimeBase'

const open = (y, mo, d) => {   // 09:30 ET as unix
  for (const off of [4, 5]) {
    const u = Date.UTC(y, mo - 1, d, 9 + off, 30) / 1000
    if (toChartTime(u) === Date.UTC(y, mo - 1, d, 9, 30) / 1000) return u
  }
  throw new Error('no open')
}

describe('stored intraday drawing points share one time base', () => {
  const a = open(2026, 10, 30)                 // EDT side of the DST change
  const lastBar = open(2026, 11, 2)            // EST side
  const bars = [{ t: a }, { t: lastBar }]      // the raw series the overlay and StockChart hold
  const geomOf = (d) => anchorsForDrawing(d, { bars, tf: '60', etOffset: fromChartTime })

  it('manual trendline (raw bar t) with a future point', () => {
    const g = geomOf({ type: 'trendline', points: [{ time: a, price: 100 }, { futureBars: 3, price: 110 }] })
    expect(g.anchor_t1).toBe(a)
    expect(g.anchor_t2).toBe(lastBar + 3 * 3600)
  })

  it('agent trendline (drawingTimeFor) with a future point — same anchors as the manual one', () => {
    const t = drawingTimeFor('2026-10-30', '60')
    expect(t).toBe(a)                                         // raw unix now
    const g = geomOf({ type: 'trendline', tb: 'unix', points: [{ time: t, price: 100 }, { futureBars: 3, price: 110 }] })
    expect(g.anchor_t1).toBe(a)
    expect(g.anchor_t2).toBe(lastBar + 3 * 3600)
  })

  it('a LEGACY agent drawing (chart-time 09:30 anchor, no stamp) still reads true UTC', () => {
    const legacy = toChartTime(a)
    expect(isLegacyChartTimePoint(legacy)).toBe(true)
    const g = geomOf({ type: 'trendline', points: [{ time: legacy, price: 100 }, { futureBars: 3, price: 110 }] })
    expect(g.anchor_t1).toBe(a)
    expect(pointUnixTime(legacy)).toBe(a)
    // stamped drawings never reinterpret
    expect(isLegacyChartTimePoint(legacy, { tb: 'unix' })).toBe(false)
  })

  it('raw unix points never look legacy, on either side of DST', () => {
    for (const u of [a, lastBar, a + 1800, lastBar + 6 * 3600]) expect(isLegacyChartTimePoint(u)).toBe(false)
  })

  it('toUnixTimeBase converts legacy points and stamps the drawing', () => {
    const d = toUnixTimeBase({ type: 'trendline', points: [{ time: toChartTime(a), price: 1 }, { time: lastBar, price: 2 }] })
    expect(d.tb).toBe('unix')
    expect(d.points.map(p => p.time)).toEqual([a, lastBar])
  })
})

describe('the overlay working copy (toRawUnixView / stampTimeBase / pointChartTime)', () => {
  const u = Date.UTC(2026, 9, 29, 13, 30) / 1000          // 09:30 EDT
  it('re-expresses only legacy agent drawings, keeps identity otherwise', () => {
    const manual = { id: 'm', type: 'vertical', points: [{ time: u }] }
    const legacy = { id: 'a', type: 'vertical', points: [{ time: toChartTime(u) }] }
    const list = [manual, legacy]
    const view = toRawUnixView(list)
    expect(view[0]).toBe(manual)
    expect(view[1]).toEqual({ ...legacy, tb: 'unix', points: [{ time: u }] })
    const clean = [manual]
    expect(toRawUnixView(clean)).toBe(clean)
  })
  it('stamps numeric-point writes; LWC is asked in chart time', () => {
    expect(stampTimeBase({ points: [{ time: u, price: 1 }] }).tb).toBe('unix')
    expect(stampTimeBase({ points: [{ time: '2026-10-29', price: 1 }] }).tb).toBeUndefined()
    expect(stampTimeBase({ color: 'red' })).toEqual({ color: 'red' })
    expect(pointChartTime(u)).toBe(toChartTime(u))
    expect(pointChartTime('2026-10-29')).toBe('2026-10-29')
  })
})

describe('chart drawing writes are stamped (useChartDrawings, the chart write door)', () => {
  it('addDrawing converts a legacy chart-time point and stamps; updateDrawing stamps numeric points', async () => {
    const { renderHook, act } = await import('@testing-library/react')
    const { default: useChartDrawings } = await import('./useChartDrawings')
    const read = () => JSON.parse(localStorage.getItem('uct-chart-drawings') || '{}').TBTEST || []
    const { result } = renderHook(() => useChartDrawings('TBTEST'))
    const u = Date.UTC(2026, 9, 29, 13, 30) / 1000
    let id, id2
    act(() => { id = result.current.addDrawing({ type: 'vertical', points: [{ time: toChartTime(u) }], color: '#fff' }) })
    const d = read().find(x => x.id === id)
    expect(d.tb).toBe('unix')
    expect(d.points[0].time).toBe(u)
    act(() => { id2 = result.current.addDrawing({ type: 'horizontal', points: [{ price: 5 }] }) })
    act(() => { result.current.updateDrawing(id2, { color: '#000' }) })
    expect(read().find(x => x.id === id2).tb).toBeUndefined()
    act(() => { result.current.updateDrawing(id2, { points: [{ time: u, price: 5 }] }) })
    expect(read().find(x => x.id === id2).tb).toBe('unix')
  })
})

describe('drawingsFrom: the oldest bar the drawings stand on', () => {
  const t = open(2026, 12, 3)
  const line = (a, b, x = {}) => ({ id: 'l', type: 'trendline', tb: 'unix', points: [{ time: a, price: 1 }, { time: b, price: 2 }], ...x })

  it('the oldest point of every drawing shown; none: Infinity', () => {
    for (const none of [null, undefined, [], {}]) expect(drawingsFrom(none)).toBe(Infinity)
    expect(drawingsFrom([line(t, t + 300)])).toBe(t)
    expect(drawingsFrom([line(t + 900, t + 600), line(t + 300, t + 1200)])).toBe(t + 300)
    expect(drawingsFrom([line(t, t + 300, { hidden: true }), line(t + 600, t + 900)]), 'a hidden one is not drawn').toBe(t + 600)
    expect(drawingsFrom([null, { type: 'hray', points: [{ time: t + 600, price: 1 }], rightBoundTime: t + 60 }]), 'a ray that ends at a bar').toBe(t + 60)
  })

  it('what stands on no bar does not count: a horizontal line, a point past the last bar, a daily date', () => {
    expect(drawingsFrom([{ type: 'horizontal', points: [{ price: 10 }] }])).toBe(Infinity)
    // placed by hand it keeps the time of the bar under the pointer; a ray from that bar does stand on it
    expect(drawingsFrom([{ type: 'horizontal', points: [{ time: t, price: 10 }] }, line(t + 600, t + 900)])).toBe(t + 600)
    expect(drawingsFrom([{ type: 'hray', points: [{ time: t, price: 10 }] }, line(t + 600, t + 900)])).toBe(t)
    expect(drawingsFrom([line(t, undefined, { points: [{ time: t, price: 1 }, { futureBars: 4, price: 2 }] })])).toBe(t)
    expect(drawingsFrom([line('2025-08-15', '2026-01-02')])).toBe(Infinity)
  })

  it('an unstamped Agent point is its true time, a callout not placed yet its day', () => {
    const chartOpen = Date.UTC(2026, 11, 3, 9, 30) / 1000
    expect(drawingsFrom([line(chartOpen, chartOpen, { tb: undefined })])).toBe(t)
    expect(drawingsFrom([line(chartOpen, chartOpen)]), 'stamped: taken as it is').toBe(chartOpen)
    const callout = { type: 'text', calloutRole: 'label', calloutAutoPlace: true, calloutAnchorTime: '2026-12-03' }
    expect(drawingsFrom([callout])).toBe(Date.UTC(2026, 11, 3) / 1000)
    expect(drawingsFrom([{ ...callout, points: [{ time: t + 600, price: 1 }] }]), 'placed: its point').toBe(t + 600)
  })

  it('a time that is none of these is older than any bar', () => {
    for (const bad of [NaN, Infinity, { year: 2026, month: 12, day: 3 }, true]) expect(drawingsFrom([line(bad, t)]), String(bad)).toBe(-Infinity)
    expect(drawingsFrom([{ type: 'text', calloutAnchorTime: 'soon' }])).toBe(-Infinity)
  })
})

// (2027-01-02) Mutation proofs: the loop's own row left out -> A2 red at -4; the newest rows left out -> A2 red at 1 and A4 red; `slot - i`
// dropped -> A1 red off either end; `series` left out -> A6 red at 9 and 12.
describe("axisPlace: a place among the page's rows on the axis the chart draws", () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ t: 1_767_000_000 + i * 900 }))
  const scale = (held) => ({ timeToIndex: (t) => { const i = held.findIndex((r) => pointChartTime(r.t) === t); return i < 0 ? null : i } })
  it('A1 the same rows on both sides: the place itself, off either end too', () => {
    expect([-3, 0, 4, 9, 12].map((at) => axisPlace(scale(rows), rows, at))).toEqual([-3, 0, 4, 9, 12])
  })
  it('A2 the chart draws the newest four only: from the row where it is drawn, else from the newest one', () => {
    expect([-3, 2, 7, 9, 12].map((at) => axisPlace(scale(rows.slice(6)), rows, at))).toEqual([-9, -4, 1, 3, 6])
  })
  it('A3 the chart draws older rows than the page holds', () => {
    expect([-3, 0, 3, 5].map((at) => axisPlace(scale(rows), rows.slice(6), at))).toEqual([3, 6, 9, 11])
  })
  it('A4 the newest candle has begun on the page alone', () => {
    expect([2, 9, 11].map((at) => axisPlace(scale(rows.slice(6, 9)), rows, at))).toEqual([-4, 3, 5])
  })
  it('A6 the empty slots after the newest candle have times too: a row the chart draws no candle for does not count', () => {
    const axis = [...rows.slice(0, 5), ...rows.slice(7)], candles = { dataByIndex: (i) => (i < 5 ? { time: 1 } : null) }   // (in a replay the page's row 9 has the time of slot 7)
    expect(scale(axis).timeToIndex(pointChartTime(rows[9].t)), 'NON-VACUITY').toBe(7)
    expect([2, 4, 9, 12].map((at) => axisPlace(scale(axis), rows, at, candles))).toEqual([2, 4, 9, 12])
  })
  it('A5 a scale that cannot say leaves the place as it is', () => {
    expect([axisPlace({}, rows, 4), axisPlace(scale([]), rows, 4), axisPlace(scale(rows), [], 4), axisPlace(scale(rows), rows, null), axisPlace(undefined, rows, 4)]).toEqual([4, 4, 4, null, 4])
    expect(axisPlace({ timeToIndex: () => { throw new Error('disposed') } }, rows, 4)).toBe(4)
  })
})
