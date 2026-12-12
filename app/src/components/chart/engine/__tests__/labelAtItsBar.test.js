// (2026-12-12, lane V; state_machine-029, drawing_set-010) A LABEL ABOVE OR BELOW ITS BAR STANDS AT ITS BAR.
// ⚰️ `yloc.abovebar` / `belowbar` carried no price, and the painter put it at 12% or 88% of the pane's height: every "Breakout"
// tag of a script stood in one row at the edge of the chart, in the right column and nowhere near its candle.
import { describe, it, expect } from 'vitest'
import { toRenderState } from '../objectRenderState.js'
import { paintObjects, BAR_GAP } from '../objectCanvas.js'
import { createObjectLayer } from '../objectLayer.js'
import { GLYPH_GAP } from '../markerPrimitive.js'

const DAY = 86400
const BARS = [[110, 90], [130, 100], [125, 95]].map(([h, l], i) => ({ t: (19000 + i) * DAY, o: 100, h, l, c: 101, v: 1 }))
const label = (x, yloc, more) => ({ id: x + 1, family: 'label', props: { x, y: 555, yloc, text: 'T', style: yloc === 'abovebar' ? 'label_down' : 'label_up', color: '#00ff00', ...more } })
const state = (...labels) => toRenderState(labels, { bars: BARS, tf: 'D' })
/** Where each label's pointer touches: [x, y]. */
const tips = (s, m = {}) => {
  const at = []; let first = false
  const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : (...a) => { if (k === 'beginPath') first = true; else if (k === 'moveTo' && first) { at.push(a); first = false } }), set: () => true })
  paintObjects(ctx, s, { timeToX: (t) => (t / DAY - 19000) * 50 + 20, priceToY: (p) => 500 - p, width: 400, height: 600, ...m })
  return at
}

/** Each label's body: [top, bottom]. */
const bodies = (s) => { const out = []; const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : (...a) => { if (k === 'fillRect') out.push([a[1], a[1] + a[3]]) }), set: () => true }); paintObjects(ctx, s, { timeToX: (t) => (t / DAY - 19000) * 50 + 20, priceToY: (p) => 500 - p, width: 400, height: 600 }); return out }

describe('a label above or below its bar', () => {
  it('touches that bar\'s high or low, a marker\'s gap away, not the edge of the pane', () => {
    expect(tips(state(label(0, 'abovebar'), label(1, 'abovebar'), label(2, 'belowbar')))).toEqual([[20, 500 - 110 - BAR_GAP], [70, 500 - 130 - BAR_GAP], [120, 500 - 95 + BAR_GAP]])
    expect(BAR_GAP).toBe(GLYPH_GAP)
  })
  it('placed by a time, it finds the same bar; past the newest bar, it takes the newest one\'s', () => {
    expect(state(label(BARS[1].t * 1000, 'abovebar', { xloc: 'bar_time' })).labels[0].at).toBe(130)
    expect(state(label(4, 'belowbar')).labels[0].at).toBe(95)
  })
  it('a label at a price of its own is where it was', () => {
    const s = state(label(0, 'price', { y: 105, style: 'label_down' })); expect('at' in s.labels[0]).toBe(false); expect(tips(s)).toEqual([[20, 395]])
  })
  it('in a pane of the indicator\'s own there are no candles: the pane\'s edge, as before', () => {
    expect(tips(state(label(0, 'abovebar')), { ownPane: true, band: { top: 300, height: 100 } })[0][1]).toBeCloseTo(312)
  })
  it('a bar with no price leaves the edge too, never a label at zero', () => {
    const s = toRenderState([label(0, 'abovebar')], { bars: [{ ...BARS[0], h: null }], tf: 'D' }); expect(s.labels[0].at).toBeNull(); expect(tips(s)[0][1]).toBeCloseTo(72)
  })
  it('the layer says which pane it is', () => {
    const ys = []; let next = null; const made = document.createElement.bind(document)
    const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : (...a) => { if (k === 'moveTo') ys.push(a[1]) }), set: () => true })
    const doc = { createElement: (t) => { const el = made(t); if (t === 'canvas') el.getContext = () => ctx; return el } }
    const draw = (over) => { ys.length = 0; const layer = createObjectLayer({ container: made('div'), doc, raf: (cb) => { next = cb; return 1 }, cancel: () => {},
      mapping: () => ({ timeToX: () => 20, priceToY: (p) => 500 - p, band: { top: 0, height: 600 }, over, width: 400, height: 600 }) }); layer.set(state(label(0, 'abovebar')), 'a'); next(); return ys[0] }
    expect(draw(null)).toBe(386); expect(draw({ priceToY: (p) => p, band: { top: 0, height: 300 } })).toBeCloseTo(72)
  })
  it('`label_down` points down at its bar from above it, `label_up` up at it from below', () => {
    const [[downTop, downEnd]] = bodies(state(label(0, 'abovebar'))); const [[upTop, upEnd]] = bodies(state(label(0, 'belowbar')))
    expect(downEnd).toBeLessThan(500 - 110 - BAR_GAP); expect(upTop).toBeGreaterThan(500 - 90 + BAR_GAP); expect(upEnd - upTop).toBeCloseTo(downEnd - downTop)
  })
  it.each(['label_up', 'label_down', 'label_left', 'label_right', 'label_center', 'label_lower_left', 'label_upper_right'])('%s stands clear of its bar on the side it was asked for', (style) => {
    const [[, end]] = bodies(state(label(0, 'abovebar', { style }))); const [[top]] = bodies(state(label(0, 'belowbar', { style })))
    expect(end).toBeLessThanOrEqual(500 - 110 - BAR_GAP); expect(top).toBeGreaterThanOrEqual(500 - 90 + BAR_GAP)
  })
  it('CONTROL: an upward pointer keeps pointing up, off the far side of its body', () => {
    const s = state(label(0, 'abovebar', { style: 'label_up' })); const [[top]] = bodies(s)
    expect(tips(s)[0][1]).toBeLessThan(top)
  })
  it('CONTROL: at a price of its own, an upward pointer still hangs its body below that price', () => {
    const s = state(label(0, 'price', { y: 105, style: 'label_up' })); expect(tips(s)[0][1]).toBe(395); expect(bodies(s)[0][0]).toBeGreaterThan(395)
  })
  it('several on one side of one bar stand outside each other, in the order drawn; the other side and the next bar do not move', () => {
    const b = bodies(state(label(0, 'abovebar'), { ...label(0, 'abovebar'), id: 7 }, { ...label(0, 'abovebar', { text: 'two\nlines' }), id: 8 }, label(0, 'belowbar'), label(1, 'abovebar')))
    expect(b[1][1]).toBeLessThan(b[0][0]); expect(b[2][1]).toBeLessThan(b[1][0])
    expect(b[3]).toEqual(bodies(state(label(0, 'belowbar')))[0]); expect(b[4]).toEqual(bodies(state(label(1, 'abovebar')))[0])
  })
  it('below a bar the second stands under the first, its pointer not over it', () => {
    const s = state(label(0, 'belowbar'), { ...label(0, 'belowbar'), id: 7 }); const b = bodies(s)
    expect(b[1][0]).toBeGreaterThan(b[0][1]); expect(tips(s)[1][1]).toBeGreaterThan(b[0][1])
  })
  it('text alone and a glyph are stood outside too', () => {
    for (const style of ['none', 'triangledown']) {
      const s = state(label(0, 'abovebar', { style }), { ...label(0, 'abovebar'), id: 9 })
      expect(bodies(s).at(-1)[1], style).toBeLessThan(bodies(state(label(0, 'abovebar')))[0][1])
    }
  })
  it('a bar still forming takes its label with its high', () => {
    const at = (h) => toRenderState([label(2, 'abovebar')], { bars: [...BARS.slice(0, 2), { ...BARS[2], h }], tf: 'D' }).labels[0].at
    expect([at(125), at(140)]).toEqual([125, 140])
  })
})
