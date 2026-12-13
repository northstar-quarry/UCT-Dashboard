// Session bands meet with NO gap (owner 2026-12-13: "the boxes don't connect with each other").
// A band used to span first-bar-center → last-bar-center ±1px, leaving ~one bar slot of bare
// canvas at every session boundary. Each band now covers its bars' whole slots.
//   S1 adjacent bands (post → overnight → pre, one slot apart) share an exact pixel edge
//   S2 at any zoom / device-pixel ratio, consecutive fills tile with no gap and no overlap
//   S3 the slot comes from the live time scale (logicalToCoordinate), so zoom is honoured
//   S4 a band still covers its own bars when the slot is unknown (never narrower than before-1px)
import { describe, it, expect } from 'vitest'
import { createSessionShadingPrimitive, bandEdgesPx, barSlotWidth } from './sessionShadingPrimitive'

// A fake LWC time scale: bar i at x = offset + (i + 0.5) * spacing, as LWC places them.
function scaleOf(times, spacing, offset = 0.37) {
  const idx = new Map(times.map((t, i) => [t, i]))
  return {
    getVisibleRange: () => ({ from: times[0], to: times[times.length - 1] }),
    timeToCoordinate: (t) => (idx.has(t) ? offset + (idx.get(t) + 0.5) * spacing : null),
    logicalToCoordinate: (l) => offset + (l + 0.5) * spacing,
  }
}

function drawFills(bands, ts, hpr) {
  const fills = []
  const shade = createSessionShadingPrimitive({ enabled: true, bands })
  shade.primitive.attached({ chart: { timeScale: () => ts }, requestUpdate: () => {} })
  const ctx = { save() {}, restore() {}, fillStyle: '', fillRect: (x, _y, w) => fills.push([x, x + w]) }
  shade.primitive.paneViews()[0].renderer().draw({
    useBitmapCoordinateSpace: (fn) => fn({ context: ctx, bitmapSize: { width: 4000, height: 900 }, horizontalPixelRatio: hpr, verticalPixelRatio: hpr }),
  })
  return fills
}

// 5-minute bars: post 16:00–19:55, overnight 20:00–03:55, pre 04:00–09:25 (times as slot numbers)
const times = Array.from({ length: 210 }, (_, i) => 1000 + i * 300)
const bands = [
  { from: times[0], to: times[47], type: 'post' },
  { from: times[48], to: times[143], type: 'overnight' },
  { from: times[144], to: times[209], type: 'pre' },
]

describe('session bands are seamless', () => {
  for (const spacing of [0.5, 1, 2.7, 6, 13.33, 40]) {
    for (const hpr of [1, 1.25, 1.5, 2]) {
      it(`S1/S2 spacing ${spacing}px @ dpr ${hpr}: consecutive bands share an edge`, () => {
        const fills = drawFills(bands, scaleOf(times, spacing), hpr)
        expect(fills).toHaveLength(3)
        for (let i = 1; i < fills.length; i++) expect(fills[i][0]).toBe(fills[i - 1][1])
        for (const [l, r] of fills) expect(Number.isInteger(l) && Number.isInteger(r) && r > l).toBe(true)
      })
    }
  }

  it('S3 the slot is the live bar spacing', () => {
    expect(barSlotWidth(scaleOf(times, 7.5))).toBeCloseTo(7.5)
    expect(barSlotWidth({ options: () => ({ barSpacing: 9 }) })).toBe(9)
    expect(barSlotWidth({})).toBe(0)
  })

  it('S4 a band covers its own bars, half a slot past each end bar', () => {
    expect(bandEdgesPx(100, 200, 10, 1)).toEqual([95, 205])
    expect(bandEdgesPx(100, 100, 0, 1)).toEqual([100, 101])      // one bar, unknown slot: still 1px
    expect(bandEdgesPx(100, 200, 10, 2)).toEqual([190, 410])     // device pixels
  })
})
