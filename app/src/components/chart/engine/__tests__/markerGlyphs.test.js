// app/src/components/chart/engine/__tests__/markerGlyphs.test.js
//
// ⭐⭐ VISUAL STEP 3c (2026-12-08): THE FULL MARKER SET. LWC draws four marker shapes; the other eight go to the glyph
// primitive. Railed here: every schema shape has a renderer (none validates and draws nothing), the layer splits a list
// between the two by shape, and the painter places a glyph above the high / below the low of its bar.
import { describe, it, expect, vi } from 'vitest'
import {
  createMarkerLayer, markersFor, marksInView, edgeRowY, paintGlyphMarkers, LWC_MARKER_SHAPES, GLYPH_OF, GLYPH_PX, GLYPH_GAP,
} from '../markerPrimitive'
import { MARKER_SHAPES } from '../defSchema'
import { MARKER_SHAPES as JS_SHAPES } from '../jsLane/scriptDrawings.js'
import { PINE_MARKER_SHAPES } from '../ast/pine.js'

const recorder = () => {
  const calls = []
  const ctx = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : (...a) => { calls.push([k, ...a]) }),
    set: (t, k, v) => { t[k] = v; calls.push(['set:' + String(k), v]); return true },
  })
  return { ctx, calls }
}
const MAP = { timeToX: (t) => t * 10, priceToY: (p) => 1000 - p, barAt: () => ({ high: 110, low: 90, value: 100 }) }

describe('3c: every shape the schema accepts is drawn by someone', () => {
  it('each shape is an LWC shape or has a glyph, and the lanes hold one list', () => {
    for (const s of MARKER_SHAPES) expect(LWC_MARKER_SHAPES.includes(s) || !!GLYPH_OF[s], s).toBe(true)
    expect([...JS_SHAPES]).toEqual([...MARKER_SHAPES])
    expect(MARKER_SHAPES).toHaveLength(12)
  })
  it('every Pine shape maps to itself, none approximated', () => {
    for (const [k, v] of Object.entries(PINE_MARKER_SHAPES)) {
      expect(v.approx, k).toBe(false)
      expect(MARKER_SHAPES.includes(v.shape), k).toBe(true)
    }
    expect(PINE_MARKER_SHAPES['shape.triangleup'].shape).toBe('triangleUp')
    expect(PINE_MARKER_SHAPES['shape.diamond'].shape).toBe('diamond')
  })
})

describe('3c: the layer splits a list by shape', () => {
  it('LWC gets its four shapes only; the glyph primitive gets the rest, attached once to the same series', () => {
    const setMarkers = vi.fn()
    const create = vi.fn(() => ({ setMarkers }))
    const attachPrimitive = vi.fn()
    const layer = createMarkerLayer(create, {}, attachPrimitive)
    layer.set([
      { time: 1, shape: 'arrowUp', position: 'belowBar', color: '#0f0' },
      { time: 2, shape: 'triangleUp', position: 'belowBar', color: '#0f0' },
      { time: 3, shape: 'diamond', position: 'aboveBar', color: '#f00' },
    ])
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0][1].map((m) => m.shape)).toEqual(['arrowUp'])
    expect(attachPrimitive).toHaveBeenCalledTimes(1)
    const prim = attachPrimitive.mock.calls[0][0]
    expect(typeof prim.paneViews).toBe('function')
    layer.set([{ time: 4, shape: 'flag', position: 'aboveBar', color: '#f00' }])
    expect(attachPrimitive).toHaveBeenCalledTimes(1)
    expect(setMarkers).toHaveBeenLastCalledWith([])
  })
  it('a list of LWC shapes alone attaches no primitive', () => {
    const attachPrimitive = vi.fn()
    createMarkerLayer(vi.fn(() => ({ setMarkers: vi.fn() })), {}, attachPrimitive)
      .set([{ time: 1, shape: 'circle', position: 'inBar', color: '#f00' }])
    expect(attachPrimitive).not.toHaveBeenCalled()
  })
})

describe('3c: the glyph painter', () => {
  it('draws a glyph above the high and below the low, by the shape asked', () => {
    const { ctx, calls } = recorder()
    paintGlyphMarkers(ctx, [{ time: 5, shape: 'diamond', position: 'aboveBar', color: '#f00' }], MAP)
    const first = calls.find((c) => c[0] === 'moveTo')
    // a diamond's first point is its top: x = 50, centre y = (1000-110) - gap - px/2, top = centre - px/2
    expect(first).toEqual(['moveTo', 50, 1000 - 110 - GLYPH_GAP - GLYPH_PX / 2 - GLYPH_PX / 2])
    const b = recorder()
    paintGlyphMarkers(b.ctx, [{ time: 5, shape: 'triangleDown', position: 'belowBar', color: '#f00' }], MAP)
    const fb = b.calls.find((c) => c[0] === 'moveTo')
    expect(fb).toEqual(['moveTo', 50, 1000 - 90 + GLYPH_GAP + GLYPH_PX / 2 + GLYPH_PX / 2])
  })
  it('an LWC shape, an off-screen bar and an unknown bar draw nothing', () => {
    const { ctx, calls } = recorder()
    paintGlyphMarkers(ctx, [{ time: 5, shape: 'circle', color: '#f00' }], MAP)
    paintGlyphMarkers(ctx, [{ time: 5, shape: 'flag', color: '#f00' }], { ...MAP, timeToX: () => null })
    paintGlyphMarkers(ctx, [{ time: 5, shape: 'flag', color: '#f00' }], { ...MAP, barAt: () => null })
    expect(calls.filter((c) => c[0] === 'fill' || c[0] === 'stroke')).toEqual([])
  })
  it('its text is written in the marker colour', () => {
    const { ctx, calls } = recorder()
    paintGlyphMarkers(ctx, [{ time: 5, shape: 'flag', position: 'aboveBar', color: '#abc', text: 'BUY' }], MAP)
    expect(calls.some((c) => c[0] === 'fillText' && c[1] === 'BUY')).toBe(true)
  })
})

describe("Pine's location.top / location.bottom: one row along the pane's edge", () => {
  const column = [1, 0, 1, 1]
  const marks = (marker) => markersFor({ column, times: [1, 2, 3, 4], marker: { shape: 'circle', size: 1, ...marker }, color: '#f00' })
  const TOP = { position: 'aboveBar', positionApprox: true }
  const BOTTOM = { position: 'belowBar', positionApprox: true }
  // bars at very different heights: a mark on its bar would move with them
  const moving = { ...MAP, height: 200, barAt: (t) => ({ high: 100 * t, low: 90 * t, value: 95 * t }) }
  const centres = (list, m = moving) => {
    const { ctx, calls } = recorder(); paintGlyphMarkers(ctx, list, m)
    return calls.filter((c) => c[0] === 'arc').map((c) => [c[1], c[2]])
  }
  it('each mark is in the same row, whatever its bar does, and only on the bars that have one', () => {
    expect(centres(marks(TOP))).toEqual([[10, 10], [30, 10], [40, 10]])
    expect(centres(marks(BOTTOM))).toEqual([[10, 190], [30, 190], [40, 190]])
  })
  it('the bottom row stands in the margin the scale keeps, against the data; the top row 10 px under the top (2026-12-22)', () => {
    const m = { ...moving, margins: { top: 0.3, bottom: 0.2 } }
    // ⭐ (2026-12-22, flag-top) the top row stands where Deepvue's does, whatever the scale's margin (`flagTopRow.test.js`)
    expect(centres(marks(TOP), m)[0][1]).toBe(10)
    expect(centres(marks(BOTTOM), m)[0][1]).toBe(200 - (0.2 * 200 - GLYPH_GAP - GLYPH_PX / 2))
    expect(edgeRowY('bottom', 12, 200, { bottom: 0.01 })).toBe(190)  // a margin too thin for the mark: the edge itself
  })
  it('every shape the chart has is drawn there, none falls out', () => {
    for (const shape of MARKER_SHAPES) {
      const { ctx, calls } = recorder(); paintGlyphMarkers(ctx, marks({ ...TOP, shape }).slice(0, 1), moving)
      expect(calls.some((c) => ['fill', 'stroke', 'fillRect'].includes(c[0])), shape).toBe(true)
    }
  })
  it('its words go inward', () => {
    const at = (marker) => { const { ctx, calls } = recorder(); paintGlyphMarkers(ctx, marks({ ...marker, text: 'A' }).slice(0, 1), moving); return calls.find((c) => c[0] === 'fillText')[3] }
    expect(at(TOP)).toBeGreaterThan(10); expect(at(BOTTOM)).toBeLessThan(190)
  })
  it('the glyph primitive draws them; a host without one keeps them on their bars', () => {
    const create = vi.fn(() => ({ setMarkers: vi.fn() })); const attach = vi.fn()
    createMarkerLayer(create, {}, attach).set(marks(TOP))
    expect([create.mock.calls.length, attach.mock.calls.length]).toEqual([0, 1])
    createMarkerLayer(create, {}, null).set(marks(TOP))
    expect(create.mock.calls[0][1]).toHaveLength(3)
  })
  it('CONTROL: a mark above its bar is still on its bar', () => {
    expect(marks({ position: 'aboveBar' }).some((m) => m.edge)).toBe(false)
  })
  it('only the marks in view are placed', () => {
    const all = marks(TOP)
    expect(marksInView(all, { from: 2, to: 3 }).map((m) => m.time)).toEqual([3])
    for (const r of [null, { from: '2026-01-01', to: '2026-02-01' }, { from: { year: 2026 }, to: { year: 2026 } }]) expect(marksInView(all, r)).toHaveLength(3)
  })
})

// ⭐ (2026-12-22, N041) a signal true on every bar drew one solid band along the pane's edge
import { createBinder } from '../binder'
import { createFakeChart } from './fakeChart'
describe("a JavaScript indicator's edge row: its marks stand apart", () => {
  const N = 60
  const times = Array.from({ length: N }, (_, i) => i + 1)
  const ROW = { shape: 'circle', size: 1, position: 'aboveBar', positionApprox: true }
  const list = markersFor({ column: times.map(() => 1), times, marker: ROW, color: '#f00' })
  /** Draws an attached glyph primitive at a zoom and a scroll; the bars whose marks were drawn, in drawing order. */
  const painter = (prim) => {
    const rows = times.map((time) => ({ time, high: 110, low: 90, close: 100 }))
    const view = { px: 4, scroll: 0, from: 1, to: N }
    const ts = {
      options: () => ({ barSpacing: view.px }), getVisibleRange: () => ({ from: view.from, to: view.to }),
      timeToCoordinate: (t) => view.scroll + t * view.px,
    }
    prim.attached({ chart: { timeScale: () => ts }, series: { data: () => rows, priceScale: () => ({ options: () => ({}) }), priceToCoordinate: (p) => 500 - p } })
    return (v = {}) => {
      Object.assign(view, { scroll: 0, from: 1, to: N }, v)
      const { ctx, calls } = recorder()
      prim.paneViews()[0].renderer().draw({ useMediaCoordinateSpace: (f) => f({ context: ctx, mediaSize: { width: 800, height: 400 } }) })
      return calls.filter((c) => c[0] === 'arc').map((c) => Math.round((c[1] - view.scroll) / view.px))
    }
  }
  const layerOf = (marks, opts) => {
    let prim = null
    const layer = createMarkerLayer(vi.fn(), {}, (p) => { prim = p })
    layer.set(marks, opts)
    return { layer, draw: painter(prim) }
  }
  it('60 marks in a row: 15 at 4 px a bar, all 60 at 20 px, all from one list; without the gate, 60 at both', () => {
    expect(list).toHaveLength(N)
    const { draw } = layerOf(list, { spaceEdges: true })
    const zoomedOut = draw({ px: 4 })
    expect(zoomedOut).toHaveLength(15)
    expect(zoomedOut).toContain(N)                           // the newest is always drawn
    expect(draw({ px: 20 })).toHaveLength(N)
    expect(draw({ px: 4 })).toEqual(zoomedOut)
    const pine = layerOf(list).draw
    expect([pine({ px: 4 }).length, pine({ px: 20 }).length]).toEqual([N, N])
  })
  it('a pan keeps the same bars marked, also when the newest is off the plot', () => {
    const { draw } = layerOf(list, { spaceEdges: true })
    const all = draw({ px: 4 })
    for (const to of [59, 58, 57, 40]) expect(draw({ px: 4, scroll: (N - to) * 4 + 0.3, to }), `to ${to}`).toEqual(all.filter((t) => t <= to))
  })
  it("the side is the drawn one (Deepvue's px), each row has its own spacing, and a mark on its bar is never dropped", () => {
    const px7 = markersFor({ column: times.map(() => 1), times, marker: { ...ROW, px: 7 }, color: '#f00' })
    expect(layerOf(px7, { spaceEdges: true }).draw({ px: 4 })).toHaveLength(30)       // 0.83 x 7 + 2 = 7.81 px: every second bar
    const both = times.flatMap((time) => [{ time, shape: 'circle', edge: 'top' }, { time, shape: 'circle', edge: 'bottom' }])
    expect(layerOf(both, { spaceEdges: true }).draw({ px: 4 })).toHaveLength(30)
    const onBars = times.map((time) => ({ time, shape: 'circle', position: 'aboveBar', px: 7 }))
    expect(layerOf(onBars, { spaceEdges: true }).draw({ px: 4 })).toHaveLength(N)
  })
  it("on the chart: a JavaScript indicator's row is spaced (unless Label spacing is off), a Pine one's is not", () => {
    const drawn = (compute, presentation) => {
      const fake = createFakeChart()
      let prim = null
      const def = { id: 'u_row', schemaVersion: 2, label: 'row', inputs: [], ...(compute ? { compute } : {}),
        plots: [{ key: 'on', label: 'On', style: 'markers', color: '#ff9800', legend: { decimals: 2 }, marker: ROW }] }
      createBinder({ chart: fake.chart, LWC: fake.LWC }).sync({
        enabled: true, instances: [{ instanceId: 'inst:u_row:1', defId: 'u_row', inputs: {}, ...(presentation ? { presentation } : {}) }],
        registry: { getDefinition: () => def, computeFor: () => ({ on: Float64Array.from(times, () => 1) }), hasAnyFinite: () => true, columnKeys: () => ['on'] },
        bars: times.map((t) => ({ t, o: 100, h: 110, l: 90, c: 100, v: 1 })), adjustTime: (t) => t, plan: { fresh: true },
        applyData: (series, data) => series.setData(data), resolvePlacement: () => ({ paneIndex: 0, scaleId: 'right', scaleOptions: {} }),
        priceSeries: () => ({ attachPrimitive: (p) => { prim = p } }), createSeriesMarkers: () => ({ setMarkers: () => {} }),
      })
      return painter(prim)({ px: 4 }).length
    }
    expect(drawn({ kind: 'script' })).toBe(15)
    expect(drawn({ kind: 'script' }, { labelSpacing: false })).toBe(N)
    expect(drawn(null)).toBe(N)
  })
})

// ⭐⭐ (2026-12-13, set d picture-D004) a label mark with words is a label: the words inside a bubble, never on the candles
import { paintTextLabel, labelInk, labelHeight, LABEL_POINTER } from '../markerPrimitive'
describe('a label mark with words', () => {
  const texts = (calls) => calls.filter((c) => c[0] === 'fillText')
  it('⭐⭐ draws its words INSIDE a bubble below the low (labelUp) and above the high (labelDown), in a readable ink', () => {
    const { ctx, calls } = recorder()
    paintGlyphMarkers(ctx, [{ time: 5, shape: 'labelUp', position: 'belowBar', color: '#1b8a1b', text: 'LONG' },
      { time: 6, shape: 'labelDown', position: 'aboveBar', color: '#ff1a1a', text: 'SHORT' }], MAP)
    const [long, short] = texts(calls)
    const H = labelHeight(1)
    // the low (90) is y 910: the label stands entirely below it, its words at the bubble's middle
    expect(long[1]).toBe('LONG')
    expect(long[3]).toBeGreaterThan(910 + GLYPH_GAP + LABEL_POINTER)
    expect(long[3]).toBeLessThan(910 + GLYPH_GAP + H)
    // the high (110) is y 890: the label stands entirely above it
    expect(short[1]).toBe('SHORT')
    expect(short[3]).toBeLessThan(890 - GLYPH_GAP - LABEL_POINTER)
    expect(short[3]).toBeGreaterThan(890 - GLYPH_GAP - H)
    // the words take an ink that reads on the fill, never the fill itself
    const inks = calls.filter((c) => c[0] === 'set:fillStyle').map((c) => c[1])
    expect(inks).toContain('#FFFFFF')
    expect(calls.some((c) => c[0] === 'fillRect')).toBe(true)
  })
  it('ink: white on a dark fill, dark on a light one', () => {
    expect(labelInk('#1b8a1b')).toBe('#FFFFFF')
    expect(labelInk('#26e0e6')).toBe('#131722')
    expect(labelInk('rgba(1,2,3,1)')).toBe('#FFFFFF')
  })
  it('CONTROL: a label mark with no words stays the glyph; another shape keeps its words beside it', () => {
    const { ctx, calls } = recorder()
    paintGlyphMarkers(ctx, [{ time: 5, shape: 'labelUp', position: 'belowBar', color: '#1b8a1b' },
      { time: 6, shape: 'diamond', position: 'belowBar', color: '#26e0e6', text: 'TP' }], MAP)
    expect(texts(calls).map((c) => c[1])).toEqual(['TP'])            // the wordless label draws no words
    const tp = texts(calls)[0]
    expect(tp[1]).toBe('TP')
    expect(tp[3]).toBeGreaterThan(910 + GLYPH_GAP + GLYPH_PX)          // beside the diamond, below it
    expect(typeof paintTextLabel).toBe('function')
  })
})
