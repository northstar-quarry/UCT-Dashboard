// A JavaScript indicator's marker sizes differ on the chart: 'tiny' and 'small' under normal, in the chart library's own growth.
import { describe, it, expect } from 'vitest'
import { createMarkerLayer, paintGlyphMarkers, sizedSide } from '../markerPrimitive'
import { plotsFromScriptMeta } from '../jsLane/scriptDrawings'

// what the chart library paints for a circle at normal size (`markerPixels.test.js` mirrors its arithmetic): 8, 14, 22 px across
const NORMAL_CIRCLE = { 12: 8, 20: 14, 30: 22 }
const mark = (size, extra = {}) => ({ time: 1, position: 'aboveBar', shape: 'circle', color: '#ffffff', size, sized: true, ...extra })

describe('a declared marker size', () => {
  it('under normal is drawn under normal, at every bar spacing', () => {
    for (const [spacing, normal] of Object.entries(NORMAL_CIRCLE)) {
      const tiny = sizedSide(mark(0.5), Number(spacing)), small = sizedSide(mark(0.8), Number(spacing))
      expect(tiny).toBeLessThan(small)
      expect(small).toBeLessThan(normal)
      expect(tiny).toBeGreaterThanOrEqual(4)
    }
  })
  it('of normal or more, or one nobody declared, is left to the library', () => {
    expect(sizedSide(mark(1))).toBe(null)
    expect(sizedSide(mark(1.5))).toBe(null)
    expect(sizedSide(mark(0.5, { sized: undefined }))).toBe(null)
    expect(sizedSide(mark(0.5, { shape: 'diamond' }))).toBe(null)
  })
  it('paints the small dot at its own side', () => {
    const arcs = []
    const ctx = new Proxy({ arc: (x, y, r) => arcs.push([x, y, r]) }, { get: (t, k) => (k in t ? t[k] : () => ({ width: 10 })), set: () => true })
    const at = (size) => {
      arcs.length = 0
      paintGlyphMarkers(ctx, [mark(size)], { timeToX: () => 50, priceToY: () => 100, height: 400, margins: null, barSpacing: 12, barAt: () => ({ high: 5, low: 4 }) })
      return arcs[0] && arcs[0][2] * 2
    }
    expect(at(0.5)).toBeCloseTo(4)
    expect(at(0.8)).toBeCloseTo(6.4)
    expect(at(1)).toBe(undefined)
  })
  it('is the chart\'s own glyph, and a normal one the library\'s', () => {
    const sent = [], hung = []
    const layer = createMarkerLayer((_s, list) => { sent.push(...list); return { setMarkers: (l) => sent.push(...l), detach() {} } },
      { data: () => [] }, (p) => hung.push(p))
    layer.set([mark(0.5), mark(1, { time: 2 })])
    expect(sent.map((m) => m.size)).toEqual([1])
    expect(hung.length).toBe(1)
  })
})

describe('what a script\'s own words store', () => {
  const plot = (o) => plotsFromScriptMeta({ name: 'x', pane: 'price', outputs: { a: { type: 'marker', label: 'A', color: '#fff', position: 'above', text: null, ...o } } },
    { above: { position: 'aboveBar', shape: 'arrowDown' }, size: 1.5 }).plots[0]
  it('marks a size the author declared, never the default one or a size in pixels', () => {
    expect(plot({ size: 0.5 }).marker).toMatchObject({ size: 0.5, sized: true })
    expect(plot({}).marker.sized).toBe(undefined)
    expect(plot({ size: 0.5, px: 7 }).marker.sized).toBe(undefined)
  })
  it('leaves a part of a stacked set out of the legend where the script says so', () => {
    const line = (o) => plotsFromScriptMeta({ name: 'x', pane: 'own', outputs: { a: { type: 'histogram', label: 'A', color: '#fff', position: null, text: null, ...o } } }).plots[0]
    expect(line({ legend: false }).legend).toMatchObject({ hide: true })
    expect((line({}).legend || {}).hide).toBe(undefined)
  })
})
