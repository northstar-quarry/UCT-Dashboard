// ⭐⭐ (2026-12-21, rig P5688g capability-N902, both arms: "arrow markers placed at a value in a 0-100 own pane are drawn
// stacked in one column instead of on the bars where they fired") A NATIVE MARKER ON A BAR ITS SIBLING HOST LEAVES BLANK
// IS DRAWN ON ITS OWN BAR. LWC 5.2's markers plugin places each marker with `dataByIndex(i, NearestLeft)` and a series'
// plot list holds only valued points, so the library moved every such arrow onto the host's previous valued point.
// `createMarkerLayer({ strandable })` sends those to the glyph primitive (placed by time), drawn with the native shape.
import { describe, it, expect } from 'vitest'
import { createMarkerLayer, paintGlyphMarkers, valuedTimes } from '../markerPrimitive'

const recorder = () => {
  const calls = []
  const ctx = new Proxy({}, { get: (_t, k) => (k in _t ? _t[k] : (...a) => { calls.push([k, ...a]) }), set: (t, k, v) => { t[k] = v; return true } })
  return { ctx, calls }
}
// a sibling line valued on bars 1 and 3 only (RSI drawn while above 70), whitespace on 2 and 4
const host = (rows) => {
  const prims = []
  return { prims, data: () => rows, attachPrimitive: (p) => prims.push(p) }
}
const ROWS = [{ time: 1, value: 72 }, { time: 2 }, { time: 3, value: 75 }, { time: 4 }]
const ARROWS = [1, 2, 3, 4].map((t) => ({ time: t, position: 'atPriceMiddle', price: 60 + t, shape: 'arrowDown', color: '#f00' }))
const nativeSink = () => {
  const got = { markers: null }
  const create = (_s, m) => { got.markers = m; return { setMarkers: (x) => { got.markers = x } } }
  return { got, create }
}

describe('a native marker on a blank bar of its sibling host', () => {
  it('valuedTimes: the times the host holds a value at (whitespace is none)', () => {
    expect([...valuedTimes(host(ROWS))]).toEqual([1, 3])
    expect(valuedTimes({})).toBeNull()
  })

  it('THE CASE: the library keeps the marks on valued bars; the blank-bar marks go to the glyph primitive, on their own bars', () => {
    const h = host(ROWS)
    const { got, create } = nativeSink()
    const layer = createMarkerLayer(create, h, (p) => h.attachPrimitive(p), { strandable: true })
    layer.set(ARROWS)
    expect(got.markers.map((m) => m.time)).toEqual([1, 3])
    expect(h.prims).toHaveLength(1)
    const view = h.prims[0].paneViews()[0]
    expect(view).toBeTruthy()
  })

  it('a stranded native arrow at its own price is painted on its own bar with no host point', () => {
    const { ctx, calls } = recorder()
    const m = { timeToX: (t) => t * 10, priceToY: (p) => 1000 - p * 10, barAt: () => null }
    paintGlyphMarkers(ctx, [{ ...ARROWS[1], stranded: true }], m)
    const moves = calls.filter((c) => c[0] === 'moveTo' || c[0] === 'lineTo')
    expect(moves.length).toBeGreaterThan(0)
    // every point of the arrow is around x = 20 (bar 2), not bar 1's x = 10
    for (const c of moves) expect(Math.abs(c[1] - 20)).toBeLessThan(10)
  })

  it('CONTROLS: off a sibling host (strandable off), or with no glyph capability, every native mark stays with the library', () => {
    for (const [opts, glyphs] of [[{}, true], [{ strandable: true }, false]]) {
      const h = host(ROWS)
      const { got, create } = nativeSink()
      const layer = createMarkerLayer(create, h, glyphs ? (p) => h.attachPrimitive(p) : null, opts)
      layer.set(ARROWS)
      expect(got.markers.map((x) => x.time)).toEqual([1, 2, 3, 4])
      expect(h.prims).toHaveLength(0)
    }
  })

  it('CONTROL: an unstranded native shape is never painted by the glyph primitive (the library owns it)', () => {
    const { ctx, calls } = recorder()
    paintGlyphMarkers(ctx, [ARROWS[0]], { timeToX: (t) => t * 10, priceToY: (p) => p, barAt: () => ({ value: 72 }) })
    expect(calls.filter((c) => c[0] === 'moveTo')).toHaveLength(0)
  })
})
