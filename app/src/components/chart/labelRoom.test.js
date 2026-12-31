import { describe, it, expect } from 'vitest'
import { labelRoomOffset, makeRoomForLabels, MAX_LABEL_ROOM_FRAC, LABEL_ROOM_PAD_BARS } from './labelRoom'
import { paintObjects } from './engine/objectCanvas'

// a 2D context that measures every character at 7px (enough to place a label body)
const ctx = () => {
  const c = {
    font: '', textAlign: 'center', textBaseline: 'top', fillStyle: '', strokeStyle: '', lineWidth: 1,
    measureText: (t) => ({ width: String(t).length * 7 }),
  }
  for (const k of ['save', 'restore', 'fillText', 'strokeText', 'fillRect', 'beginPath', 'moveTo', 'lineTo', 'closePath',
    'fill', 'stroke', 'arc', 'rect', 'clip', 'setLineDash', 'strokeRect']) c[k] = () => {}
  return c
}
// Fred RS's two last-bar labels, as its script writes them (label.style_label_center, text.align_left, a clear body)
const fredLabels = (x) => ({
  labels: [
    { x, y: 4.6, style: 'label_center', size: 'normal', textalign: 'left', color: 'rgba(0,0,0,0)', textcolor: '#1848cc', text: '                RS Rating' },
    { x, y: 4.6, style: 'label_center', size: 'large', textalign: 'left', color: 'rgba(0,0,0,0)', textcolor: '#1848cc', text: '\n\n       94' },
  ],
})
const map = (anchorX) => ({ timeToX: () => anchorX, priceToY: () => 200, width: 900, height: 400, rightInset: 60 })

describe('⭐ room for labels at the newest bar (owner ruling 2026-11-24)', () => {
  it('the canvas reports how far Fred\'s label runs under the price scale', () => {
    const r = paintObjects(ctx(), fredLabels(1), map(830))      // plot ends at 900 - 60 = 840; anchor 10px before it
    expect(r.labelOverflowRight).toBeGreaterThan(40)
  })
  it('CONTROL: an anchor with room reports 0, and an anchor scrolled OFF the plot is not counted', () => {
    expect(paintObjects(ctx(), fredLabels(1), map(500)).labelOverflowRight || 0).toBe(0)
    expect(paintObjects(ctx(), fredLabels(1), map(870)).labelOverflowRight || 0).toBe(0)
  })

  it('the offset gives the px as bars (+ pad), only grows, and only while the newest bar is on the plot', () => {
    expect(labelRoomOffset({ overflowPx: 60, scrollPosition: 3, barSpacing: 6, visibleBars: 200 })).toBe(3 + 10 + LABEL_ROOM_PAD_BARS)
    expect(labelRoomOffset({ overflowPx: 0, scrollPosition: 3, barSpacing: 6, visibleBars: 200 })).toBeNull()
    expect(labelRoomOffset({ overflowPx: 60, scrollPosition: -2, barSpacing: 6, visibleBars: 200 })).toBeNull()
    expect(labelRoomOffset({ overflowPx: 60, scrollPosition: 3, barSpacing: 0, visibleBars: 200 })).toBeNull()
  })
  it('is capped at a fraction of the visible width', () => {
    expect(labelRoomOffset({ overflowPx: 5000, scrollPosition: 3, barSpacing: 6, visibleBars: 100 })).toBe(100 * MAX_LABEL_ROOM_FRAC)
  })
  it('makeRoomForLabels scrolls the time scale, bar spacing untouched', () => {
    const calls = []
    const ts = {
      scrollPosition: () => 3, options: () => ({ barSpacing: 6 }), getVisibleLogicalRange: () => ({ from: 0, to: 200 }),
      scrollToPosition: (p, animated) => calls.push([p, animated]), applyOptions: () => { throw new Error('must not change options') },
    }
    expect(makeRoomForLabels(ts, 60)).toBe(14)
    expect(calls).toEqual([[14, false]])
    expect(makeRoomForLabels(ts, 0)).toBeNull()
    expect(calls).toHaveLength(1)
  })
})


// ⭐⭐ (2026-12-17, dev asks K020, K024, K027) what is drawn AHEAD of the newest bar asks for the same room
describe('room for a line, box or path drawn past the newest bar', () => {
  // 100 loaded bars, 8 px apart, the newest at x = 800; the plot ends at 900 - 60 = 840
  const frame = { n: 100, first: 0, second: 1, prev: 98, last: 99 }
  const m = { timeToX: (t) => (Number.isFinite(t) && t >= 0 && t <= 99 ? 8 + t * 8 : null), priceToY: () => 200, width: 900, height: 400, rightInset: 60 }
  const line = (bx2, extend) => ({ frame, lines: [{ x1: 90, y1: 1, x2: null, y2: 2, bx1: 90, bx2, extend, color: '#fff', width: 1 }] })
  it('⭐⭐ THE CASE: a line carried 20 bars past the newest bar reports how far it runs under the price scale', () => {
    // bar 119 is at 8 + 119 * 8 = 960: 120 px past the plot's right edge
    expect(paintObjects(ctx(), line(119), m).labelOverflowRight).toBe(120)
  })
  it('a box and a path ahead report it too', () => {
    const box = { frame, boxes: [{ left: 95, right: null, top: 2, bottom: 1, bleft: 95, bright: 110, bgcolor: '#fff' }] }
    expect(paintObjects(ctx(), box, m).labelOverflowRight).toBe(8 + 110 * 8 - 840)
    const path = { frame, polylines: [{ points: [{ x: 99, y: 1, bx: 99 }, { x: null, y: 2, bx: 104 }, { x: null, y: 1, bx: 112 }], color: '#fff' }] }
    expect(paintObjects(ctx(), path, m).labelOverflowRight).toBe(8 + 112 * 8 - 840)
  })
  it('CONTROL: an extended line has no end to make room for, a line that ends on a loaded bar asks for none, and one too far ahead is left', () => {
    expect(paintObjects(ctx(), line(119, 'right'), m).labelOverflowRight || 0).toBe(0)
    expect(paintObjects(ctx(), { frame, lines: [{ x1: 90, y1: 1, x2: 99, y2: 2, bx1: 90, bx2: 99, color: '#fff', width: 1 }] }, m).labelOverflowRight || 0).toBe(0)
    expect(paintObjects(ctx(), line(400), m).labelOverflowRight || 0).toBe(0)
  })
  // ⭐ (2026-12-30) paths drawn 60 days on from the bar after the newest end on the 61st, each with its date beside it
  it('LR1 a path that ends 61 bars ahead asks for its room, and so does the name at its end, wherever its point stands', () => {
    expect(paintObjects(ctx(), line(160), m).labelOverflowRight).toBe(8 + 160 * 8 - 840)
    const name = (bx) => ({ frame, labels: [{ x: null, bx, y: 1, style: 'label_left', size: 'small', color: 'rgba(0,0,0,0)', textcolor: '#fff', text: '2026-10-05' }] })
    expect(paintObjects(ctx(), name(160), m).labelOverflowRight).toBeGreaterThan(8 + 160 * 8 - 840 + 70)     // (ten characters of 7 px)
    expect(paintObjects(ctx(), name(400), m).labelOverflowRight || 0).toBe(0)
  })
  it('CONTROL: an end ahead that already fits on the plot asks for nothing', () => {
    expect(paintObjects(ctx(), line(102), m).labelOverflowRight || 0).toBe(0)      // 8 + 102 * 8 = 824 < 840
  })
})
