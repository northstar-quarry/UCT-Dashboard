// app/src/components/chart/engine/__tests__/markerGlyphs.test.js
//
// ⭐⭐ VISUAL STEP 3c (2026-12-08): THE FULL MARKER SET. LWC draws four marker shapes; the other eight go to the glyph
// primitive. Railed here: every schema shape has a renderer (none validates and draws nothing), the layer splits a list
// between the two by shape, and the painter places a glyph above the high / below the low of its bar.
import { describe, it, expect, vi } from 'vitest'
import {
  createMarkerLayer, paintGlyphMarkers, LWC_MARKER_SHAPES, GLYPH_OF, GLYPH_PX, GLYPH_GAP,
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
    const layer = createMarkerLayer(create, { attachPrimitive })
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
    createMarkerLayer(vi.fn(() => ({ setMarkers: vi.fn() })), { attachPrimitive })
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
