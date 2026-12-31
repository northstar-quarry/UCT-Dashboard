// (2026-12-12, lane V) A JavaScript indicator's labels stand clear of each other and of the candles, tied to their bars.
import { describe, it, expect } from 'vitest'
import { spreadLabels, labelSpacingOn, MOST_PX, leftEdgeShift, EDGE_PAD } from '../objectLabelSpread.js'
import { paintObjects } from '../objectCanvas.js'
import { setInstanceLabelSpacing } from '../instanceControls'

const box = (x, y, dir = -1, other = null) => ({ x0: x, x1: x + 40, y0: y, y1: y + 16, dir, other })
const clear = (bs, ms) => { const at = bs.map((b, i) => ({ ...(ms[i].flip ? { ...b, ...b.other } : b), dy: ms[i].dy })).map((b) => ({ ...b, y0: b.y0 + b.dy, y1: b.y1 + b.dy }))
  return at.every((a, i) => at.every((b, j) => i === j || a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0)) }

describe('where each label goes', () => {
  it('labels apart from each other stay exactly where they were', () => {
    expect(spreadLabels([box(0, 100), box(100, 100)], { height: 400 })).toEqual([{ dy: 0, flip: false }, { dy: 0, flip: false }])
  })
  it('a pile comes apart, the newest staying, the rest moving away from their bars', () => {
    const pile = [box(0, 100), box(10, 102), box(20, 101)]
    const m = spreadLabels(pile, { height: 400 })
    expect(m[2]).toEqual({ dy: 0, flip: false })
    expect(m[0].dy).toBeLessThan(0); expect(m[1].dy).toBeLessThan(0)
    expect(clear(pile, m)).toBe(true)
    const below = spreadLabels(pile.map((b) => ({ ...b, dir: 1 })), { height: 400 })
    expect(below[0].dy).toBeGreaterThan(0)
  })
  it('one with no free place on its own side goes to the other side of its bar', () => {
    const b = box(0, 100, -1, { y0: 140, y1: 156 })
    const wall = [{ x0: 10, x1: 14, y0: 0, y1: 118 }]
    expect(spreadLabels([b], { height: 400, blocks: () => wall })).toEqual([{ dy: 0, flip: true }])
    expect(spreadLabels([{ ...b, other: null }], { height: 400, blocks: () => wall })).toEqual([{ dy: 0, flip: false }])
  })
  it('but not where the side says something: an indicator that uses both keeps every label on its own', () => {
    const b = box(0, 100, -1, { y0: 140, y1: 156 })
    const wall = (x) => (x === b || x.dir < 0 ? [{ x0: 10, x1: 14, y0: 0, y1: 118 }] : [])
    expect(spreadLabels([b, box(200, 100, 1)], { height: 400, blocks: wall }).map((m) => m.flip)).toEqual([false, false])
  })
  it('one with a free place on its own side takes it, however far in reach, though the other side is free at once (M002)', () => {
    const b = box(0, 100, -1, { y0: 140, y1: 156 })
    expect(spreadLabels([b], { height: 400, blocks: () => [{ x0: 10, x1: 14, y0: 30, y1: 118 }] })).toEqual([{ dy: -88, flip: false }])
    expect(spreadLabels([b], { height: 400, blocks: () => [{ x0: 10, x1: 14, y0: 21, y1: 118 }] })).toEqual([{ dy: 0, flip: true }])   // 97 px
    expect(spreadLabels([b], { height: 400, blocks: () => [{ x0: 10, x1: 14, y0: 95, y1: 118 }] })[0]).toEqual({ dy: -23, flip: false })
  })
  it('one its pane would cut goes to the other side (M038)', () => {
    const low = { ...box(0, 390, 1), other: { y0: 350, y1: 366 } }
    expect(spreadLabels([low], { height: 400 })).toEqual([{ dy: 0, flip: true }])
    expect(spreadLabels([{ ...low, y0: 380, y1: 396 }], { height: 400 })).toEqual([{ dy: 0, flip: false }])
  })
  it('never goes further than it can be read as its bar\'s, nor off the plot', () => {
    const tall = Array.from({ length: 12 }, () => box(0, 100))
    for (const m of spreadLabels(tall, { height: 400 })) expect(Math.abs(m.dy)).toBeLessThanOrEqual(MOST_PX)
    expect(spreadLabels([box(0, 4), box(0, 5)], { height: 400 })[0].dy).toBe(0)
  })
})

// ⭐⭐ (2026-12-30: a bell curve's "Today -2.46% / percentile 17 / mean", at the top of its pane, showed its last line only)
describe('a label its pane would cut', () => {
  const at = (y0, y1, point, extra = {}) => ({ ...box(100, y0), y1, at: point, ...extra })
  it('PE1 moves in from the top, by the least that shows all of it, where its side has no place', () => {
    expect(spreadLabels([at(-30, 18, 24)], { top: 0, height: 200 })).toEqual([{ dy: 30 + EDGE_PAD, flip: false }])
    expect(spreadLabels([{ ...at(180, 228, 176), dir: 1 }], { top: 0, height: 200 })).toEqual([{ dy: -28 - EDGE_PAD, flip: false }])
  })
  it('PE2 its bar\'s other side is still taken first', () => {
    const [m] = spreadLabels([at(-30, 18, 24, { other: { y0: 40, y1: 88 } })], { top: 0, height: 200 })
    expect(m.flip).toBe(true)
  })
  it('PE3 one whose point is not in the pane leaves with it, and one in the open stays', () => {
    expect(spreadLabels([at(-60, -12, -6)], { top: 0, height: 200 })).toEqual([{ dy: 0, flip: false }])
    expect(spreadLabels([at(50, 98, 104)], { top: 0, height: 200 })).toEqual([{ dy: 0, flip: false }])
  })
  it('PE4 painted: every line of a tall label at the top of its pane is inside it', () => {
    const lb = { style: 'label_down', x: 1, y: 100, bx: 1, text: 'Today -2.46%\nPercentile 17\nMean -0.07%', color: '#facc15', textcolor: '#000000', size: 'small' }
    const tops = []
    const ctx = new Proxy({ measureText: (t) => ({ width: String(t).length * 6 }), fillText: (t, x, y) => tops.push(y) },
      { get: (o, k) => (k in o ? o[k] : () => {}), set: () => true })
    const m = { timeToX: () => 100, barToX: () => 100, priceToY: () => 12, width: 400, height: 200 }
    const go = (labelSpacing) => { tops.length = 0; paintObjects(ctx, { lines: [], boxes: [], fills: [], labels: [lb], labelSpacing }, m); return Math.min(...tops) }
    expect(go(false)).toBeLessThan(0)
    expect(go(true)).toBeGreaterThanOrEqual(0)
  })
})

describe('whose labels', () => {
  const js = { compute: { kind: 'script' } }
  it("a JavaScript indicator's, unless the member turned it off; never a Pine script's", () => {
    const cs = { indicatorInstances: [{ instanceId: 'a', defId: 'j' }] }
    const off = setInstanceLabelSpacing(cs, 'a', false)
    expect([labelSpacingOn(js, cs.indicatorInstances[0]), labelSpacingOn(js, off.indicatorInstances[0])]).toEqual([true, false])
    expect(labelSpacingOn({ compute: { kind: 'runtime' } }, {})).toBe(false)
    expect(labelSpacingOn({ compute: { kind: 'ast' } }, {})).toBe(false)
    expect(setInstanceLabelSpacing(off, 'a', true)).toEqual(cs)
  })
})

describe('drawn', () => {
  const paint = (spaced) => {
    const rects = []; const texts = []
    const ctx = new Proxy({ measureText: (t) => ({ width: t.length * 6 }), fillRect: (...a) => rects.push(a), fillText: (t, x, y) => texts.push([t, x, y]) },
      { get: (o, k) => (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true } })
    const label = (bx, text) => ({ x: bx, bx, y: 200, yloc: 'price', text, style: 'label_down', color: '#ff0000', size: 'small' })
    paintObjects(ctx, { lines: [], boxes: [], tables: [], fills: [], polylines: [], labels: [label(10, 'first one'), label(11, 'second one')], ...(spaced ? { labelSpacing: true } : {}) },
      { timeToX: (t) => t * 10, priceToY: (v) => 400 - v, width: 800, height: 400 })
    return { texts, rects }
  }
  it('both texts are drawn, apart, and the moved one is joined to its bar', () => {
    const was = paint(false); const now = paint(true)
    expect(was.texts[0][2]).toBe(was.texts[1][2])
    expect(now.texts.map((t) => t[0])).toEqual(['first one', 'second one'])
    expect(now.texts[1][2]).toBe(was.texts[1][2])
    expect(now.texts[0][2]).toBeLessThan(was.texts[0][2] - 10)
    expect(now.rects.length).toBe(was.rects.length + 1)
  })
})

// ⭐⭐ (2026-12-19, dev ask M035: "unrequested stage-change labels ... one is cut off at the left edge")
describe('a label at the plot\'s left edge', () => {
  it('starts at the edge when its box would start left of it, and its bar is in view', () => {
    expect(leftEdgeShift({ x0: -30, anchorX: 10, left: 0, right: 700 })).toBe(30 + EDGE_PAD)
    expect(leftEdgeShift({ x0: 40, anchorX: 60, left: 50, right: 700 })).toBe(10 + EDGE_PAD)
  })
  it('one inside the plot does not move', () => {
    expect(leftEdgeShift({ x0: 0, anchorX: 40, left: 0, right: 700 })).toBe(0)
    expect(leftEdgeShift({ x0: 300, anchorX: 340, left: 0, right: 700 })).toBe(0)
  })
  it('one whose bar is off the plot leaves with its bar', () => {
    expect(leftEdgeShift({ x0: -60, anchorX: -20, left: 0, right: 700 })).toBe(0)
    expect(leftEdgeShift({ x0: -60, anchorX: 720, left: 0, right: 700 })).toBe(0)
    expect(leftEdgeShift({ x0: NaN, anchorX: 10 })).toBe(0)
  })
  const paint = (state, width = 800) => {
    const rects = []; const texts = []; const measured = []
    const ctx = new Proxy({ measureText: (t) => { measured.push(t); return { width: t.length * 6 } }, fillRect: (...a) => rects.push(a), fillText: (t, x, y) => texts.push([t, x, y]) },
      { get: (o, k) => (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true } })
    paintObjects(ctx, state, { timeToX: (t) => t, priceToY: (p) => p, width, height: 400 })
    return { rects, texts, measured }
  }
  const label = (x, more = {}) => ({ id: 1, x, y: 200, text: 'Stage 2 confirmed', style: 'label_down', color: '#2962FF', size: 'normal', ...more })
  it('the painter draws a bodied label whole, its text with it', () => {
    const cut = paint({ labels: [label(10)] })
    const moved = paint({ labels: [label(10)], labelSpacing: true })
    expect(cut.rects[0][0]).toBeLessThan(0)
    expect(moved.rects[0][0]).toBe(EDGE_PAD)
    expect(moved.rects[0].slice(1)).toEqual(cut.rects[0].slice(1))
    expect(moved.texts[0][1] - cut.texts[0][1]).toBe(EDGE_PAD - cut.rects[0][0])
  })
  it('and a text with no body', () => {
    const cut = paint({ labels: [label(10, { style: 'none' })] })
    const moved = paint({ labels: [label(10, { style: 'none' })], labelSpacing: true })
    expect(cut.texts[0][1]).toBe(10)
    expect(moved.texts[0][1]).toBe(10 + (17 * 6) / 2 - 10 + EDGE_PAD)      // its 102 px centred on x = 53: 2 .. 104
  })
  it('a label in the open, one whose bar is off the plot and a Pine script\'s are painted exactly as they were', () => {
    for (const x of [300, -20]) {
      for (const style of ['label_down', 'none']) {
        const was = paint({ labels: [label(x, { style })] })
        const now = paint({ labels: [label(x, { style })], labelSpacing: true })
        expect([now.rects, now.texts]).toEqual([was.rects, was.texts])
      }
    }
    // a text in the open is not measured for this: the painter makes the calls it made
    expect(paint({ labels: [label(300, { style: 'none' })], labelSpacing: true }).measured).toEqual([])
  })
})
