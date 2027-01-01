// (2027-01-01) Two zones at nearly one price printed one name over the other; neither could be read.
import { describe, it, expect } from 'vitest'
import { paintObjects } from '../objectCanvas'
import { placeBoxTexts } from '../objectBoxText.js'

/** What a paint wrote: [text, x, y]; how many texts it measured. A letter is 6 px wide, the plot 0..940. */
const paint = (boxes, more = { boxTextInView: true }) => {
  const out = []; let measured = 0
  const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? (t) => { measured += 1; return { width: t.length * 6 } }
    : (...a) => { if (k === 'fillText') out.push(a.slice(0, 3)) }), set: () => true })
  paintObjects(ctx, { boxes: boxes.map((b, i) => ({ id: i + 1, left: 100, right: 700, bgcolor: '#00f4', text_color: '#111', ...b })), ...more },
    { timeToX: (t) => t, priceToY: (p) => 500 - p, width: 1000, rightInset: 60, height: 500 })
  out.measured = measured
  return out
}
const A = { top: 400, bottom: 360, text: 'Demand (tested)' }
const B = { top: 398, bottom: 364, text: 'Demand (tested)' }

describe('the words in two zones at one price', () => {
  it('are both read: the older slides along inside its box, the newest stays', () => {
    const [older, newest] = paint([A, B])
    expect(newest.slice(1)).toEqual([400, 119])
    expect(older[2]).toBe(120)
    expect(Math.abs(older[1] - newest[1])).toBe(15 * 6 + 6)                     // its width and the gap: no further than it takes
    expect(older[1]).toBeGreaterThan(100); expect(older[1]).toBeLessThan(700)
  })
  it('a box too short to slide in uses its top or bottom row; one with no free place stays where it was', () => {
    const narrow = { left: 350, right: 450 }
    const [older] = paint([{ ...A, ...narrow, top: 420 }, { ...B, ...narrow }])
    expect(older[1]).toBe(400); expect(older[2]).toBeLessThan(100); expect(older[2]).toBeGreaterThan(80)   // its middle is 110
    const flat = { left: 350, right: 450, top: 381, bottom: 379, text: 'Demand (tested)' }
    expect(paint([flat, flat]).map((t) => t.slice(1))).toEqual([[400, 120], [400, 120]])
  })
  it('three of them all stand apart', () => {
    const xs = paint([A, A, B]).map((t) => t[1]).sort((a, b) => a - b)
    expect(xs[1] - xs[0]).toBeGreaterThanOrEqual(96); expect(xs[2] - xs[1]).toBeGreaterThanOrEqual(96)
  })
  it("CONTROL: words that lie on no others do not move and are not measured; a Pine or ported script's never move", () => {
    const apart = [A, { ...B, top: 200, bottom: 160 }]
    expect([...paint(apart)]).toEqual([...paint(apart, {})])
    expect(paint(apart).measured).toBe(0)
    expect(paint([A, B], {}).map((t) => t[1])).toEqual([400, 400])
  })
  it('the pure pass keeps the newest and gives null to what stays', () => {
    const t = { x0: 0, x1: 50, y0: 0, y1: 10, from: 0, to: 200, top: 0, bottom: 10 }
    expect(placeBoxTexts([t, t])).toEqual([{ dx: 56, dy: 0 }, null])
    expect(placeBoxTexts([t])).toEqual([null])
  })
})
