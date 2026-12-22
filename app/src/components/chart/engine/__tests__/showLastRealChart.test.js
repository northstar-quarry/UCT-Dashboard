// app/src/components/chart/engine/__tests__/showLastRealChart.test.js
//
// ─── `show_last` ON THE REAL RENDERER: lightweight-charts 5.2.0, in jsdom (pine/show-last-drawn) ───────────────
//
// A recording double says which points the binder handed a series; only the library can say what it then DRAWS,
// and what a series HOLDS after a new bar is appended to it. This file drives the real `createChart` with the points
// the binder makes for a windowed plot, and pins two things:
//
//   1. A ONE-BAR WINDOW IS VISIBLE. `plot(level, show_last = 1)` hands a line series one valued point and whitespace
//      before it. The library strokes a single valued point as a HORIZONTAL DASH ONE BAR WIDE, centred on that bar at
//      its value (`walkLine`: fewer than two visible items) on a plain line, a step line and an area's line. So the
//      window that was a line across the whole chart becomes a mark on the newest bar, not an empty pane. Nothing in
//      this engine is added for it: if a later lightweight-charts stops drawing a lone point, the first cases go red
//      and say so. (A column / histogram draws its one bar; a marker row draws its one mark: neither needs this.)
//   2. A NEW BAR MOVES THE WINDOW ON THE CHART. On a bucket roll the chart does not set a series again: it writes
//      the points that changed with `update()` (`renderPlan.appendSeriesOps`). For a windowed plot the bar that
//      LEFT the window changed too (a value, now whitespace), and for a window wider than one bar it is older than
//      the newest bar the series holds, so it is a historical update. After those writes the series must hold the
//      new window and no value before it. (A tick on the same bar moves no window: the bar count is the same.)
//
// ⚠️ The strokes are read off a recording 2D context; the series' rows off the public `series.data()`.
import { describe, it, expect, beforeAll } from 'vitest'
import { createChart, LineSeries, AreaSeries, LineType } from 'lightweight-charts'

import { createBinder } from '../binder'
import { createFakeChart } from './fakeChart'
import { appendSeriesOps, lwcSafePoint, lwcSafeData } from '../../renderPlan'

const strokes = []
beforeAll(() => {
  const ctx = new Proxy({}, {
    get: (_t, k) => {
      if (k === 'canvas') return { width: 800, height: 400 }
      if (k === 'measureText') return () => ({ width: 30, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
      if (k === 'createLinearGradient') return () => ({ addColorStop() {} })
      if (k === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) })
      if (k === 'moveTo' || k === 'lineTo') return (x, y) => { strokes.push([k, x, y]) }
      return () => {}
    },
    set: () => true,
  })
  HTMLCanvasElement.prototype.getContext = () => ctx
  Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get() { return 800 }, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get() { return 400 }, configurable: true })
})

const barsOf = (n) => Array.from({ length: n }, (_, i) => ({ t: 1_700_000_000 + i * 86_400, o: 10, h: 10, l: 10, c: 10 + i, v: 1 }))

/** The points the binder hands a line series for `plots[0]` over `n` bars: every pass's, in order. */
function binderPoints(plot, sizes) {
  const fake = createFakeChart()
  const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
  const def = { id: 'u_sl', schemaVersion: 2, label: 'sl', inputs: [], plots: [{ key: 'value', label: 'V', style: 'line', legend: { decimals: 2 }, ...plot }] }
  let n = sizes[0]
  const registry = {
    getDefinition: () => def,
    computeFor: () => ({ value: Float64Array.from({ length: n }, (_, i) => 100 + i) }),
    hasAnyFinite: (col) => Array.from(col || []).some(Number.isFinite),
    columnKeys: (d) => d.plots.map((p) => p.key),
  }
  const handed = []
  sizes.forEach((size, pass) => {
    n = size
    binder.sync({
      enabled: true,
      instances: [{ instanceId: 'inst:u_sl:1', defId: 'u_sl', inputs: {} }],
      registry,
      bars: barsOf(size),
      adjustTime: (t) => t,
      plan: pass === 0 ? { fresh: true } : {},
      // the chart's own writer decides how a later pass reaches the series; here every pass is a recorded set
      applyData: (series, data) => series.setData(data),
      resolvePlacement: () => ({ paneIndex: 1, scaleId: 's', scaleOptions: {} }),
    })
    const sets = fake.calls.filter((c) => c.method === 'setData').map((c) => c.args[0])
    handed.push(sets[sets.length - 1])
  })
  return handed
}
const valued = (rows) => rows.filter((p) => p && Number.isFinite(p.value)).map((p) => [p.time, p.value])

function realChart(definition, options, data) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const chart = createChart(el, { width: 800, height: 400, grid: { vertLines: { visible: false }, horzLines: { visible: false } }, crosshair: { mode: 0 } })
  const series = chart.addSeries(definition, { lastValueVisible: false, priceLineVisible: false, ...options })
  series.setData(lwcSafeData(data))
  chart.timeScale().fitContent()
  return { chart, series }
}
/** What the library strokes for the chart as it stands. */
function strokesOf(chart) {
  strokes.length = 0
  chart.takeScreenshot()
  return strokes.map(([k, x, y]) => [k, Math.round(x * 100) / 100, Math.round(y * 100) / 100])
}

describe('a window of one bar is a visible mark on the newest bar', () => {
  const N = 30
  const [one] = binderPoints({ showLast: 1 }, [N])

  it('the binder hands the series one valued point, on the newest bar, and whitespace before it', () => {
    expect(one.length).toBe(N)
    expect(valued(one)).toEqual([[barsOf(N)[N - 1].t, 100 + N - 1]])
  })

  for (const [name, definition, options] of [
    ['a line', LineSeries, { lineType: LineType.Simple }],
    ['a step line', LineSeries, { lineType: LineType.WithSteps }],
    ['an area', AreaSeries, {}],
  ]) {
    it(`${name}: one horizontal dash, one bar wide, centred on that bar at its value`, () => {
      const { chart, series } = realChart(definition, options, one)
      const drawn = strokesOf(chart)
      const dashes = []
      for (let i = 0; i + 1 < drawn.length; i += 1) {
        if (drawn[i][0] === 'moveTo' && drawn[i + 1][0] === 'lineTo' && drawn[i][2] === drawn[i + 1][2]) dashes.push([drawn[i][1], drawn[i + 1][1], drawn[i][2]])
      }
      expect(dashes.length).toBeGreaterThan(0)
      const [x0, x1, y] = dashes[0]
      // every stroke of the line is this one dash (the library paints a pane in more than one pass)
      for (const d of dashes) expect(d).toEqual([x0, x1, y])
      const ts = chart.timeScale()
      const centre = ts.timeToCoordinate(one[N - 1].time)
      const spacing = ts.timeToCoordinate(one[N - 1].time) - ts.timeToCoordinate(one[N - 2].time)
      expect(x1 - x0).toBeCloseTo(spacing, 0)
      expect((x0 + x1) / 2).toBeCloseTo(centre, 0)
      expect(y).toBeCloseTo(series.priceToCoordinate(100 + N - 1), 0)
      chart.remove()
    })
  }

  it('CONTROL: a window of zero bars strokes nothing, and the whole line strokes one segment per bar', () => {
    const [none] = binderPoints({ showLast: 0 }, [N])
    const a = realChart(LineSeries, {}, none)
    expect(strokesOf(a.chart)).toEqual([])
    a.chart.remove()
    const [all] = binderPoints({}, [N])
    const b = realChart(LineSeries, {}, all)
    const s = strokesOf(b.chart)
    expect(s.filter((x) => x[0] === 'lineTo').length).toBeGreaterThanOrEqual(N - 1)
    b.chart.remove()
  })
})

describe('a new bar moves the window on the chart: the bar that left it goes blank', () => {
  const N = 30

  for (const window of [1, 3]) {
    it(`show_last = ${window}: after the chart's append writes the series holds the new last ${window} and nothing before`, () => {
      const [prev, next] = binderPoints({ showLast: window }, [N, N + 1])
      const before = barsOf(N + 1)
      // what the binder handed on each pass: the window, counted from that pass's newest bar
      expect(valued(prev).map(([t]) => t)).toEqual(before.slice(N - window, N).map((b) => b.t))
      expect(valued(next).map(([t]) => t)).toEqual(before.slice(N + 1 - window, N + 1).map((b) => b.t))

      const { chart, series } = realChart(LineSeries, {}, prev)
      // the chart's own writer on a bucket roll (`StockChart._applyData`, the 'append' plan)
      const ops = appendSeriesOps(prev, next, () => series.data())
      expect(Array.isArray(ops)).toBe(true)
      // two writes: the bar that left the window, as whitespace (a historical update unless it was the newest the
      // series held), and the new bar
      const left = before[N - window].t
      expect(ops.map(([p, hist]) => [p.time, Number.isFinite(p.value), hist])).toEqual([
        [left, false, window > 1],
        [before[N].t, true, false],
      ])
      expect(valued(series.data()).map(([t]) => t)).toContain(left)
      for (const [p, hist] of ops) series.update({ ...lwcSafePoint(p) }, !!hist)

      // what the series holds now is the new window: the bar that left it holds no value
      const held = valued(series.data())
      expect(held).toEqual(valued(next))
      expect(held.map(([t]) => t)).not.toContain(left)
      chart.remove()
    })
  }

  it('a window wider than an append may restate is set again in full (no partial write)', () => {
    const [prev, next] = binderPoints({ showLast: 20 }, [N, N + 1])
    const { chart, series } = realChart(LineSeries, {}, prev)
    expect(appendSeriesOps(prev, next, () => series.data())).toBe(null)
    series.setData(lwcSafeData(next))
    expect(valued(series.data())).toEqual(valued(next))
    chart.remove()
  })
})
