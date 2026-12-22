// ⭐⭐ (2026-12-22, the 8-marker scoring against Deepvue's own pictures, AMD 1D at 280 bars) A PORTED DEEPVUE PROGRAM'S
// MARKER IS DRAWN AT DEEPVUE'S SIZE. Deepvue declares a marker's size in pixels; the lane kept only the named size it
// falls in ('tiny' at 8 or less) and a circle went to LWC's own markers (7 px at the least): 574's 5 px dots drew twice
// Deepvue's size, and 494's dots stood 6 px from the low against Deepvue's 8.7. Measured and fitted in
// `markerPrimitive.js` (DV_SIDE_PER_PX, DV_STAND_AT, DV_STAND_PER_PX). A Pine or JavaScript size keeps the chart's own.
// Bars are made here: the rail reads no file.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { loadSandbox, runScript } from '../jsLane/jsSandbox.js'
import { definitionFromScript } from '../../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from '../defSchema'
import { resetScriptColumns, warmScriptLane } from '../scriptColumns'
import {
  createMarkerLayer, paintGlyphMarkers, markersFor, dvSide, DV_SIDE_PER_PX, DV_STAND_AT, DV_STAND_PER_PX, GLYPH_PX, GLYPH_GAP,
} from '../markerPrimitive'
import '../jsLane/install.js'

const DAY = 86400
const BARS = Array.from({ length: 40 }, (_, i) => {
  const o = 100 + Math.sin(i / 3) * 5
  const c = o + (i % 3 === 0 ? 2 : -1.5)
  return { t: 1700000000 + i * DAY, o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v: 1000 + i }
})
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const plotsOf = (src, id) => {
  const r = runScript(Q, src, { bars: BARS })
  expect(r.error || null).toBeNull()
  const def = definitionFromScript({ source: src }, r.meta, { id })
  expect(validateDefinition(def).errors || []).toEqual([])
  return Object.fromEntries(def.plots.filter((p) => p.marker).map((p) => [p.key, p.marker]))
}
const deepvue = (outputs) => `var __dvH = { name: "Sizes", pane: "price", timeframes: [], symbols: [], reqs: {  } };
globalThis.__dvDef = { name: 'Sizes', panel: 'overlay', params: {}, outputs: ${outputs},
  compute(bar) { return { a: bar.close > bar.open ? 1 : null, b: bar.close < bar.open ? 1 : null, c: bar.close > bar.open ? 1 : null } } };
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));`

describe('a Deepvue size in pixels reaches the drawing as pixels', () => {
  it('THE CASE: a numeric size is kept as px beside the named size it falls in; a named size sets none', () => {
    const m = plotsOf(deepvue(`{ a: { type: 'marker', shape: 'circle', location: 'below_bar', color: '#2196F3', size: 7 },
      b: { type: 'marker', shape: 'triangle_down', location: 'above_bar', color: '#787B86', size: 6 },
      c: { type: 'marker', shape: 'circle', location: 'below_bar', color: '#9ca3af', size: 'small' } }`), 'u_dvpx000001')
    expect(m.a).toMatchObject({ shape: 'circle', position: 'belowBar', px: 7, size: 0.5 })
    expect(m.b).toMatchObject({ shape: 'triangleDown', position: 'aboveBar', px: 6, size: 0.5 })
    expect(m.c.px).toBeUndefined()
    expect(m.c.size).toBe(0.8)
  })
  it("CONTROL: a JavaScript marker's size is the chart's multiplier, Pine's five names as they were, never pixels", () => {
    const src = `indicator({ pane: 'price', outputs: {
      a: { type: 'marker', position: 'below', shape: 'circle', size: 'tiny' }, b: { type: 'marker', position: 'below', shape: 'circle', size: 'small' },
      c: { type: 'marker', position: 'below', shape: 'circle', size: 'normal' }, d: { type: 'marker', position: 'below', shape: 'circle', size: 'large' },
      e: { type: 'marker', position: 'below', shape: 'circle', size: 'huge' }, f: { type: 'marker', position: 'below', shape: 'circle', size: 2 },
      g: { type: 'marker', position: 'below', shape: 'circle', size: 1, px: 7, __dvPx: 7 } },
      compute(bar) { const x = bar.close > bar.open; return { a: x, b: x, c: x, d: x, e: x, f: x, g: x } } })`
    const m = plotsOf(src, 'u_dvpx000002')
    expect(Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.size]))).toEqual({ a: 0.5, b: 0.8, c: 1, d: 1.5, e: 2, f: 2, g: 1 })
    // `px` (and the facade's own key) on a JavaScript output are not read: only the Deepvue facade sets one
    expect(Object.values(m).filter((v) => v.px !== undefined)).toEqual([])
  })
})

const recorder = () => {
  const calls = []
  const ctx = new Proxy({}, { get: (_t, k) => (k in _t ? _t[k] : (...a) => { calls.push([k, ...a]) }), set: (t, k, v) => { t[k] = v; return true } })
  return { ctx, calls }
}
// one bar at x 100, high 200 and low 300 in the pane's pixels
const PANE = { timeToX: () => 100, priceToY: (p) => p, barAt: () => ({ high: 200, low: 300 }), height: 400, margins: null }

describe('drawn at Deepvue\'s measured scale', () => {
  it('THE CASE: a 7 px circle is 0.83 x 7 across, its centre 3.6 + 0.83 x 7 under the low (494: 5.8 px, 8.7 px)', () => {
    const { ctx, calls } = recorder()
    paintGlyphMarkers(ctx, [{ time: 1, shape: 'circle', position: 'belowBar', px: 7, color: '#2196F3' }], PANE)
    const arc = calls.find((c) => c[0] === 'arc')
    expect(arc[1]).toBe(100)
    expect(arc[3]).toBeCloseTo((DV_SIDE_PER_PX * 7) / 2, 6)
    expect(arc[2]).toBeCloseTo(300 + DV_STAND_AT + DV_STAND_PER_PX * 7, 6)
    expect(arc[3] * 2).toBeGreaterThan(5.5); expect(arc[3] * 2).toBeLessThan(6.1)         // Deepvue's 5.79 (ink)
    expect(arc[2] - 300).toBeGreaterThan(8.4); expect(arc[2] - 300).toBeLessThan(9.6)     // Deepvue's 8.7
  })
  it('a triangle above its bar: 6 px is about 5.0 wide, its centre 8.6 over the high (427: centre 9.0)', () => {
    const { ctx, calls } = recorder()
    paintGlyphMarkers(ctx, [{ time: 1, shape: 'triangleDown', position: 'aboveBar', px: 6, color: '#787B86' }], PANE)
    const pts = calls.filter((c) => c[0] === 'moveTo' || c[0] === 'lineTo')
    const xs = pts.map((c) => c[1]), ys = pts.map((c) => c[2])
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(DV_SIDE_PER_PX * 6, 6)
    expect(200 - (Math.max(...ys) + Math.min(...ys)) / 2).toBeCloseTo(DV_STAND_AT + DV_STAND_PER_PX * 6, 6)
  })
  it('CONTROL: a mark with no Deepvue size keeps the chart\'s glyph size and gap', () => {
    const { ctx, calls } = recorder()
    paintGlyphMarkers(ctx, [{ time: 1, shape: 'triangleUp', position: 'belowBar', size: 0.5, color: '#22c55e' }], PANE)
    const ys = calls.filter((c) => c[0] === 'moveTo' || c[0] === 'lineTo').map((c) => c[2])
    expect(Math.max(...ys) - Math.min(...ys)).toBe(GLYPH_PX * 0.5)
    expect((Math.max(...ys) + Math.min(...ys)) / 2).toBe(300 + GLYPH_GAP + (GLYPH_PX * 0.5) / 2)
  })
  it('only circles and triangles were measured: any other shape ignores px', () => {
    expect(dvSide({ shape: 'circle', px: 5 })).toBeCloseTo(4.15, 6)
    expect(dvSide({ shape: 'triangleUp', px: 8 })).toBeCloseTo(6.64, 6)
    expect([dvSide({ shape: 'flag', px: 10 }), dvSide({ shape: 'square', px: 7 }), dvSide({ shape: 'circle' })]).toEqual([null, null, null])
  })
})

describe('a Deepvue-sized circle is not handed to the library\'s markers', () => {
  const host = () => { const prims = []; return { prims, data: () => [], attachPrimitive: (p) => prims.push(p) } }
  it('THE CASE: markersFor carries px, and the layer sends that circle to the glyph primitive; a Pine circle stays native', () => {
    const marks = markersFor({ column: [1, 0, 1], times: [1, 2, 3], marker: { shape: 'circle', position: 'belowBar', size: 0.5, px: 5 }, color: '#9ca3af' })
    expect(marks.map((m) => m.px)).toEqual([5, 5])
    const pine = markersFor({ column: [1, 0, 1], times: [1, 2, 3], marker: { shape: 'circle', position: 'belowBar', size: 0.5 }, color: '#9ca3af' })
    const got = { markers: null }
    const h = host()
    const layer = createMarkerLayer((_s, m) => { got.markers = m; return { setMarkers: (x) => { got.markers = x } } }, h, (p) => h.attachPrimitive(p))
    layer.set([...marks, ...pine.map((m) => ({ ...m, time: m.time + 10 }))])
    expect((got.markers || []).map((m) => m.time)).toEqual([11, 13])
    expect(h.prims).toHaveLength(1)
  })
})
