// (owner 2026-12-27) The lookback bar sits flush on the volume border, over the left end of the events' badge row.
// A badge the bar would cover steps up above it; every other badge keeps the row.
import { describe, it, expect } from 'vitest'
import { createEarningsBadgePrimitive } from './earningsBadgePrimitive'

function drawOnce(badge, { width = 800, height = 400, xs }) {
  const chart = { timeScale: () => ({ timeToCoordinate: (t) => xs[t] }) }
  badge.primitive.attached({ chart, series: {}, requestUpdate: () => {} })
  const ctx = new Proxy({ measureText: () => ({ width: 7 }) }, { get: (o, k) => (k in o ? o[k] : () => {}), set: () => true })
  const target = { useMediaCoordinateSpace: (fn) => fn({ context: ctx, mediaSize: { width, height } }) }
  badge.primitive.paneViews()[0].renderer().draw(target)
}

describe('earnings badges step around the lookback bar', () => {
  it('a badge under the bar is drawn above its top; one past its right edge keeps the row', () => {
    const badge = createEarningsBadgePrimitive({ enabled: true })
    badge.setPoints([{ time: 'a' }, { time: 'b' }])
    const xs = { a: 60, b: 500 }
    drawOnce(badge, { xs })
    const rowY = badge.pointRect().y
    badge.setOptions({ avoid: { right: 220, top: rowY - 4 } })
    drawOnce(badge, { xs })
    const hitA = badge.hitTest(60, rowY - 4 - 8)    // just above the bar's top
    const hitB = badge.hitTest(500, rowY + 5)       // on the row
    expect(hitA).toBe('a')
    expect(hitB).toBe('b')
    expect(badge.hitTest(60, rowY + 5)).toBe(null)  // nothing left under the bar
  })

  it('no bar over the pane: the row is untouched', () => {
    const badge = createEarningsBadgePrimitive({ enabled: true })
    badge.setPoints([{ time: 'a' }])
    drawOnce(badge, { xs: { a: 60 } })
    const y = badge.pointRect().y
    badge.setOptions({ avoid: null })
    drawOnce(badge, { xs: { a: 60 } })
    expect(badge.pointRect().y).toBe(y)
  })
})
