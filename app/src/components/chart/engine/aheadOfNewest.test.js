// engine 152: WHAT A SCRIPT DRAWS PAST THE NEWEST BAR. Every rule here was read off TradingView: hist-check-471 (lines at 12,
// 5 and -6, a stepline, circles, crosses, a plotshape and a bgcolor drawn later) and hist-check-472 (eight bands whose colour
// changes on every bar, their edges at 0/5, 5/0, 10/5, 5/10, 0/-4, -4/0, 0/0 and 5/5; marks at the pane's top, at a value and
// at its bottom).
import { describe, it, expect, vi } from 'vitest'

// a band is observed through what the chart hands its fill: wrapped, never replaced
const { fillPatches } = vi.hoisted(() => ({ fillPatches: [] }))
vi.mock('./fillPrimitive', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, createFillPrimitive: (init) => {
    const p = real.createFillPrimitive(init)
    return { ...p, primitive: p.primitive, setOptions: (patch) => { fillPatches.push(patch); p.setOptions(patch) } }
  } }
})
import { AHEAD_BARS_MAX, aheadBarsOf, bandAhead, columnTo, createAheadPrimitive, isAhead, paintAhead, timesAhead, xReader } from './aheadOfNewest'
import { createBinder } from './binder'
import { createFakeChart } from './__tests__/fakeChart'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import * as registry from './nativeRegistry'
import { runPolygon, timesAscending } from './fillPrimitive'
import { paintGlyphMarkers } from './markerPrimitive'

const N = 9
const BARS = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 10 + (i % 2), h: 13 + i, l: 8, c: 10.5, v: 1 }))
const TIMES = BARS.map((b) => b.t)
const COL = Float64Array.from(BARS.map((_, i) => i))
const H = '//@version=6\nindicator("t")\n'

/** The document `body` becomes, bound to a recording chart. */
function drawn(body, columns = null) {
  const d = memberPaneDefinition({ source: `${H}${body}\n`, id: 'u_ahead' })
  expect(d.ok, d.reason).toBe(true)
  const { installed, errors } = registry.installUserDefinitions([d.definition])
  expect(errors).toEqual([])
  const def = installed[0]
  const fake = createFakeChart()
  const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
  const asked = []
  const cols = columns || registry.computeFor(def, BARS, {}, { tf: 'D', newestBarIsForming: false, historyFromListing: true, barIndexFromFirstBar: true })
  binder.sync({
    enabled: true, instances: [{ instanceId: 'inst:u_ahead:1', defId: def.id, inputs: {} }],
    registry: { getDefinition: () => def, computeFor: () => cols, hasAnyFinite: () => true, columnKeys: (x) => x.plots.map((p) => p.key) },
    bars: BARS, adjustTime: (t) => t, plan: { fresh: true }, applyData: (s, data) => s.setData(data),
    resolvePlacement: () => ({ paneIndex: 1, scaleId: 'right', scaleOptions: {} }),
    createSeriesMarkers: () => ({ setMarkers: () => {} }),
    onDrawnPastNewest: (n) => asked.push(n),
  })
  const of = (label) => binder.bindings().find((b) => b.plotKey === def.plots.find((p) => p.label === label).key)
  const attached = fake.calls.filter((c) => c.method === 'attachPrimitive').map((c) => c.args[0])
  return { d, def, of, asked, attached }
}

describe('a column drawn later', () => {
  it('is as much longer as it is shifted, blank where nothing stands', () => {
    expect(Array.from(columnTo(Float64Array.from([1, 2, 3]), 2, 5))).toEqual([NaN, NaN, 1, 2, 3])
    expect(columnTo(['a', 'b'], 1, 3)).toEqual([null, 'a', 'b'])
    expect(Array.from(columnTo(Float64Array.from([1, 2, 3]), -1, 3))).toEqual([2, 3, NaN])
  })
  it('its times go on past the newest bar, one entry a bar', () => {
    expect(timesAhead([5, 6], 2)).toEqual([5, 6, { ahead: 1, last: 6 }, { ahead: 2, last: 6 }])
    const t = [5, 6]
    expect(timesAhead(t, -3)).toBe(t)
    expect(timesAhead(t, 2)).toBe(timesAhead(t, 2))
  })
  it('no further than Pine lets a plot be shifted', () => {
    expect(aheadBarsOf(9999)).toBe(AHEAD_BARS_MAX)
    expect(aheadBarsOf(-4)).toBe(0)
  })
  it('stands whole bar spacings right of the newest bar', () => {
    const x = xReader({ timeToCoordinate: (t) => t * 10, options: () => ({ barSpacing: 7 }) })
    expect([x(3), x({ ahead: 2, last: 3 })]).toEqual([30, 44])
  })
})

describe('a line drawn later', () => {
  it('goes on past the newest bar, in each value\'s own colour, and the column is untouched', () => {
    const got = drawn('plot(bar_index, "a", color = bar_index % 2 == 0 ? color.red : color.lime, offset = 3)')
    const pts = got.of('a').ahead.options.points
    expect(pts.map((p) => p.value)).toEqual([5, 6, 7, 8])
    expect(pts.slice(1).every((p) => isAhead(p.time))).toBe(true)
    expect(pts[1].color).toBe(pts[3].color)
    expect(pts[1].color).not.toBe(pts[2].color)
    expect(got.asked).toEqual([3])
  })
  it('⛔ its colour is not moved twice: a colour rule stands with the value it was read on', () => {
    const got = drawn('n = input.int(3)\nplot(bar_index, "a", color = bar_index % 2 == 0 ? color.red : color.lime, offset = n)')
    const even = drawn('plot(bar_index, "a", color = bar_index % 2 == 0 ? color.red : color.lime)').of('a')
    expect(got.of('a').ahead.options.points[3].color.toUpperCase()).toBe('#F23645')   // the newest bar's, 8: red
    expect(even.ahead).toBeFalsy()
  })
  it('⛔ CONTROL: one drawn earlier, or where it was read, has nothing past the newest bar', () => {
    const got = drawn('plot(bar_index, "a")\nplot(bar_index, "b", offset = -2)')
    expect(got.of('a').ahead).toBeFalsy()
    expect(got.of('b').ahead).toBeFalsy()
    expect(got.asked.every((n) => n === 0)).toBe(true)
  })
  it('a stepline, circles and crosses go on in their own look', () => {
    const got = drawn('plot(bar_index, "s", style = plot.style_stepline, offset = 2)\nplot(bar_index, "o", style = plot.style_circles, offset = 2)\nplot(bar_index, "x", style = plot.style_cross, offset = 2)')
    const tail = (label) => [got.of(label).ahead, got.of(label).pointInk].filter(Boolean).flatMap((h) => h.options.points).filter((p) => isAhead(p.time)).map((p) => p.value)
    expect(tail('s')).toEqual([7, 8])
    expect(tail('o')).toEqual([7, 8])
    expect(tail('x')).toEqual([7, 8])
  })
})

describe('a band', () => {
  const colours = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']
  const lastOf = (own, other) => {
    const b = bandAhead({ upper: COL, lower: COL, colors: colours, times: TIMES, own, other })
    let k = -1
    b.times.forEach((_t, i) => { if (Number.isFinite(b.upper[i]) && Number.isFinite(b.lower[i])) k = i })
    return [k - (N - 1), b.colors[k]]
  }
  it.each([[0, 5, 0], [5, 0, 0], [10, 5, 5], [5, 10, 5], [0, -4, -4], [-4, 0, -4], [0, 0, 0], [5, 5, 5]])(
    'edges at %i and %i: it stops %i bars from the newest, there in the newest bar\'s colour', (own, other, at) => {
      expect(lastOf(own, other)).toEqual([at, 'i'])
    })
  it('the chart\'s own fill is handed its edges and colours past the newest bar', () => {
    fillPatches.length = 0
    const got = drawn('a = plot(bar_index + 1, "a", offset = 4)\nb = plot(bar_index, "b", offset = 2)\nfill(a, b, color = bar_index % 2 == 0 ? color.red : color.lime)')
    const fill = fillPatches.filter((o) => o.upper).pop()
    expect(fill.times.length).toBe(N + 2)
    expect([fill.upper[N + 1], fill.lower[N + 1]]).toEqual([7, 8])
    expect(fill.colors[N + 1].toUpperCase()).toBe(fill.colors[N - 1].toUpperCase())   // both read on an even bar, two apart
    expect(got.def.plots.map((p) => p.displace).slice(0, 2)).toEqual([4, 2])
  })
  it('its shape is drawn there', () => {
    const b = bandAhead({ upper: COL, lower: Float64Array.from(COL, (v) => v - 1), colors: null, times: TIMES, own: 2, other: 2 })
    expect(timesAscending(b.times)).toBe(true)
    const x = xReader({ timeToCoordinate: (t) => TIMES.indexOf(t) * 10, options: () => ({ barSpacing: 10 }) })
    const poly = runPolygon({ from: N - 1, to: N + 1 }, b.upper, b.lower, b.times, x, (p) => p)
    expect(Math.max(...poly.flat().map((p) => p.x))).toBe((N + 1) * 10)
  })
})

describe('marks and shading', () => {
  it('a mark stands past the newest bar, over or under the newest one\'s high or low', () => {
    const got = drawn('plot(close)\nplotshape(bar_index % 4 == 0, "m", shape.triangleup, location.belowbar, offset = 3)')
    const times = got.of('m').markerLayer.glyphMarks.map((m) => m.time)
    expect(times).toEqual([TIMES[3], TIMES[7], { ahead: 3, last: TIMES[N - 1] }])
    const seen = []
    const ctx = new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 5 }) : (...a) => { seen.push([k, ...a]) }), set: () => true })
    const asked = []
    paintGlyphMarkers(ctx, [got.of('m').markerLayer.glyphMarks[2]], { timeToX: () => 50, priceToY: (p) => { asked.push(p); return 80 }, barAt: () => ({ high: 5, low: 4, value: 4.5 }), height: 200, barSpacing: 10 })
    expect(asked).toEqual([4])
    expect(seen.length).toBeGreaterThan(0)
  })
  it('a mark at its own value keeps that value there', () => {
    const got = drawn('plot(close)\nplotshape(bar_index == 8 ? -7.5 : na, "m", shape.diamond, location.absolute, offset = 2)')
    expect(got.of('m').markerLayer.glyphMarks).toMatchObject([{ position: 'atPriceMiddle', price: -7.5, time: { ahead: 2 } }])
  })
  it('a background shifted later shades past the newest bar', () => {
    const got = drawn('plot(close)\nbgcolor(bar_index == 8 ? color.red : na, offset = 2)')
    const bg = got.attached.map((p) => (typeof p.options === 'function' ? p.options() : null)).find((o) => o && o.colors && o.times && !o.upper)
    expect(bg.times.length).toBe(N + 2)
    expect(typeof bg.colors[N + 1]).toBe('string')
    expect(bg.colors.slice(0, N + 1).every((c) => c === null || /0\)$/.test(c))).toBe(true)
  })
})

describe('the layer that paints it', () => {
  const pen = () => {
    const calls = []
    return { calls, ctx: new Proxy({}, { get: (_t, k) => (...a) => { calls.push([k, ...a]) }, set: (_t, k, v) => { calls.push([`${String(k)}=`, v]); return true } }) }
  }
  const PTS = [{ x: 0, y: 1, color: 'r' }, { x: 10, y: 2, color: 'r' }, { x: 20, y: null }, { x: 30, y: 4, color: 'g' }]
  it('a line joins from the newest bar, over a blank unless it breaks there, a stretch in the colour of the bar it ends on', () => {
    const { calls, ctx } = pen()
    paintAhead(ctx, PTS, { kind: 'line', color: 'b', width: 2, breaks: false, lineStyle: 0 })
    expect(calls.filter((c) => /^(moveTo|lineTo|strokeStyle=)$/.test(c[0]))).toEqual([['strokeStyle=', 'r'], ['moveTo', 0, 1], ['lineTo', 10, 2], ['strokeStyle=', 'g'], ['moveTo', 10, 2], ['lineTo', 30, 4]])
    const b = pen()
    paintAhead(b.ctx, PTS, { kind: 'line', color: 'b', width: 2, breaks: true, lineStyle: 0 })
    expect(b.calls.filter((c) => c[0] === 'lineTo')).toEqual([['lineTo', 10, 2]])
  })
  it('a step holds its value to the next bar; dots leave the newest bar\'s own to its series', () => {
    const { calls, ctx } = pen()
    paintAhead(ctx, PTS.slice(0, 2), { kind: 'step', color: 'b', width: 1 })
    expect(calls.filter((c) => c[0] === 'lineTo')).toEqual([['lineTo', 10, 1], ['lineTo', 10, 2]])
    const d = pen()
    paintAhead(d.ctx, PTS, { kind: 'dots', color: 'b', width: 3 })
    expect(d.calls.filter((c) => c[0] === 'arc').map((c) => c.slice(1, 4))).toEqual([[10, 2, 3], [30, 4, 3]])
  })
  it('the price scale fits what stands in view, and nothing when it is out of view', () => {
    const h = createAheadPrimitive()
    h.primitive.attached({ series: {}, chart: { timeScale: () => ({ timeToCoordinate: () => 80, coordinateToLogical: () => 8 }) }, requestUpdate: () => {} })
    h.setOptions({ points: [{ time: 1, value: 99 }, { time: { ahead: 1, last: 1 }, value: 5 }, { time: { ahead: 2, last: 1 }, value: 9 }] })
    expect(h.primitive.autoscaleInfo(0, 9)).toEqual({ priceRange: { minValue: 5, maxValue: 5 } })
    expect(h.primitive.autoscaleInfo(0, 20)).toEqual({ priceRange: { minValue: 5, maxValue: 9 } })
    expect(h.primitive.autoscaleInfo(0, 8)).toBe(null)
  })
})
