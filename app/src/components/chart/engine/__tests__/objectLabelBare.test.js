// ⭐⭐ (2026-12-22, scoring run N066 and N023, two builds failed by the chart's own label spacing)
// N066: "2U", "1", "3" under each of the last 20 bars, text with no body: the spacing scattered them up to 100 px off their
// candles, and nobody could tell which number was which bar's. A label with no body to be seen belongs to its bar: it is
// never moved by the spacing and moves no other, and in a crowd it is written smaller, down to 7 px.
// N023: a swing's price, and its percent 24 px further out by the script's own offsetY. The spacing measured both at the
// point, moved the price 20 px out, and the painter then drew the percent 24 px out: on top of it.
import { describe, it, expect } from 'vitest'
import { fitSideways, FIT_FLOOR_PX, EDGE_PAD } from '../objectLabelSpread.js'
import { paintObjects, LABEL_GEOMETRY } from '../objectCanvas.js'

const N = LABEL_GEOMETRY.normal
/** What a paint wrote and filled: texts [text, x, top, px], bodies [x, y, w, h]. A letter is half its size wide. */
const paint = (labels, { step = 10, spaced = true, ported = false, bars = null, height = 600, top = 0 } = {}) => {
  const texts = []; const rects = []; let font = ''; let align = 'center'; let measured = 0
  const px = () => parseFloat(/([\d.]+)px/.exec(font)[1])
  const ctx = new Proxy({}, {
    get: (_, k) => (k === 'measureText' ? (t) => { measured += 1; return { width: (t.length * px()) / 2 } } : (...a) => {
      if (k === 'fillText') texts.push([a[0], a[1], a[2], px(), align])
      if (k === 'fillRect' && a[2] > 2) rects.push(a)
    }),
    set: (_, k, v) => { if (k === 'font') font = v; if (k === 'textAlign') align = v; return true },
  })
  paintObjects(ctx, { labels, ...(spaced ? { labelSpacing: true } : {}), ...(ported ? { ported: true } : {}), ...(bars ? { labelBars: bars, frame: { prev: 38, last: 39, lastIndex: 39 } } : {}) },
    { timeToX: (t) => t * step, priceToY: (p) => 500 - p, width: 1000, height, ...(top ? { band: { top, height: height - top } } : {}) })
  return { texts, rects, measured }
}
const label = (bx, y, text, more = {}) => ({ id: `${bx}${text}`, x: bx, bx, y, yloc: 'price', text, style: 'label_up', color: '#ff0000', textcolor: '#ffffff', size: 'normal', ...more })
const bare = (bx, y, text, more = {}) => label(bx, y, text, { color: '#00000000', ...more })
const ends = ([t, x, , px, align]) => { const w = (t.length * px) / 2; const l = align === 'left' ? x : align === 'right' ? x - w : x - w / 2; return [l, l + w] }

describe('a label with no body to be seen belongs to its bar', () => {
  const lows = [200, 205, 203, 198, 210, 207, 201, 204]
  const signs = lows.map((y, i) => bare(20 + i, y, i % 2 ? '2U' : '2D'))
  const under = (y) => 500 - y + N.pointerV + N.bodyH / 2                      // the middle of the body nobody sees

  it('N066: each stays under its own low, whatever its neighbours and the candles do, written smaller', () => {
    const bars = Array.from({ length: 40 }, () => ({ o: 210, h: 260, l: 150, c: 220 }))
    for (const got of [paint(signs), paint(signs, { bars })]) {
      expect(got.texts.map((t) => t[1])).toEqual(signs.map((l) => l.x * 10))
      expect(got.texts.map((t) => t[3])).toEqual(lows.map(() => 9))            // "2U" is as wide as its size: 9 px and 1 between, 10 px a bar
      got.texts.forEach((t, i) => expect(t[2]).toBeCloseTo(under(lows[i]) + (N.centredTop * 9) / 12, 6))
    }
  })
  it('never smaller than 7 px: past that they overlap, still under their bars', () => {
    const got = paint(signs, { step: 4 })
    expect(FIT_FLOOR_PX).toBe(7)
    expect(got.texts.map((t) => t[3])).toEqual(lows.map(() => 7))
    expect(got.texts.map((t) => t[1])).toEqual(signs.map((l) => l.x * 4))
  })
  it('one smaller than that already keeps its size', () => {
    expect(fitSideways([{ bar: 1, x: 0, l: 5, r: 5, y0: 0, y1: 6, px: 6 }, { bar: 2, x: 2, l: 5, r: 5, y0: 0, y1: 6, px: 6 }])).toEqual([6, 6])
  })
  it('with room, it is painted as with no spacing at all, and not measured', () => {
    const wide = paint(signs, { step: 60 })
    expect(wide).toEqual(paint(signs, { step: 60, spaced: false }))
    expect(paint(signs.map((l) => ({ ...l, style: 'none' })), { step: 60 }).measured).toBe(0)
  })
  it('a crowd is one size; a text away from it, one above it, and one on the same bar keep theirs', () => {
    const got = paint([bare(20, 200, 'long text'), bare(26, 200, 'b'), bare(27, 200, 'c'), bare(60, 200, 'far'), bare(27, 300, 'higher'), bare(60, 204, 'same')])
    const px = Object.fromEntries(got.texts.map((t) => [t[0], t[3]]))
    expect(px).toEqual({ 'long text': 12, b: 12, c: 12, far: 12, higher: 12, same: 12 })
    const crowd = paint([bare(20, 200, 'long text'), bare(22, 200, 'b'), bare(23, 200, 'c'), bare(60, 200, 'far')])
    const small = Object.fromEntries(crowd.texts.map((t) => [t[0], t[3]]))
    expect(small.far).toBe(12)
    expect(small['long text']).toBeLessThan(12)
    expect(small.b).toBe(small['long text'])
  })
  it.each([['none, from its point on', 'none', 'left'], ['none, up to its point', 'none', 'right'], ['at the right of its point', 'label_left', undefined], ['at its left', 'label_right', undefined]])(
    'the room is measured from where the text is: %s', (_, style, textalign) => {
      const got = paint([20, 21, 22].map((bx) => bare(bx, 200, 'abc', { style, textalign })), { step: 15 }).texts
      expect(got.map((t) => t[3])).toEqual([9, 9, 9])                         // "abc" is 1.5 of its size wide: 14 px, 1 between
      for (let i = 1; i < 3; i += 1) expect(ends(got[i])[0] - ends(got[i - 1])[1]).toBeGreaterThanOrEqual(1)
    })
  it('towards each other they meet sooner, and a pointer holds a text off its point', () => {
    const px = (l, m, far) => paint([bare(20, 200, 'abcd', l), bare(20 + far, 200, 'abcd', m)]).texts[0][3]
    expect(px({ style: 'none' }, { style: 'none' }, 4)).toBe(12)
    expect(px({ style: 'none', textalign: 'left' }, { style: 'none', textalign: 'right' }, 4)).toBe(9)
    expect(px({ style: 'label_left' }, { style: 'label_right' }, 9)).toBe(12)
    expect(px({ style: 'label_left' }, { style: 'label_right' }, 7)).toBe(9)   // 70 px, less 14.6 either side and 1: 39 px for 48
  })
  it('two on one bar, and two at different heights, are not neighbours', () => {
    const t = (bar, x, y) => ({ bar, x, l: 10, r: 10, y0: y, y1: y + 12, px: 12 })
    expect(fitSideways([t(1, 0, 0), t(1, 2, 4)])).toEqual([12, 12])
    expect(fitSideways([t(1, 0, 0), t(2, 10, 12)])).toEqual([12, 12])
    expect(fitSideways([t(1, 0, 0), t(2, 15, 11)])).toEqual([8, 8])
    expect(fitSideways([t(1, 0, 0), t(2, 15, 0), t(3, 33, 0)])).toEqual([8, 8, 8])     // a chain is one crowd: the last alone needs only 10
  })
  it('a row is one size though only two of it meet: N066 in two sizes read as two things', () => {
    const row = [200, 201, 260, 320].map((y, i) => bare(20 + i, y, '2U'))      // the last two stand clear of the others, in height
    expect(paint(row).texts.map((t) => t[3])).toEqual([9, 9, 9, 9])
    expect(paint([...row, bare(40, 200, '2U')]).texts[4][3]).toBe(12)
  })
  it("N076: levels' names beside the newest bar or past it are kept off each other, each at its own size", () => {
    const bars = Array.from({ length: 40 }, () => ({ o: 210, h: 260, l: 150, c: 220 }))
    const name = (bx, y, text) => bare(bx, y, text, { style: 'label_left' })
    for (const bx of [39, 42]) {
      const [a, b] = paint([name(bx, 100, 'PDH 100.00'), name(bx, 101, 'PWH 101.00')], { bars }).texts
      expect(a[2] - b[2]).toBeGreaterThanOrEqual(12)                           // and in price order
      expect([a[3], b[3]]).toEqual([12, 12])
    }
    // ⛔ on an older bar they are that bar's own; one alone is no name; nor a pasted Deepvue indicator's
    const at = (labels, more) => paint(labels, { bars, ...more }).texts.map((t) => t[2])
    const older = [name(20, 100, 'up'), name(20, 101, 'dn')]
    expect(at(older)).toEqual(at(older, { spaced: false }))
    const pair = [name(42, 100, 'up'), name(42, 101, 'dn')]
    expect(at(pair, { ported: true })).toEqual(at([pair[0]], { ported: true }).concat(at([pair[1]], { ported: true })))
    expect(at([pair[0], label(42, 101, 'boxed', { style: 'label_left' })])[0]).toBe(at([pair[0]], { spaced: false })[0])
  })
  it('it moves no label that has a body, and is moved by none', () => {
    const boxed = [label(20, 200, 'one'), label(21, 201, 'two')]
    const alone = paint(boxed); const among = paint([boxed[0], bare(20, 190, 'x'), boxed[1], bare(21, 180, 'y')])
    expect(among.rects.filter((r) => r[2] === alone.rects[0][2])).toEqual(alone.rects)
    expect(alone.rects[0][1]).not.toBe(alone.rects[1][1] + 1)
    for (const [text, y] of [['x', 190], ['y', 180]]) expect(among.texts.find((t) => t[0] === text)[2]).toBe(under(y) + N.centredTop)
  })
  it("nor does it make its bar's labels levels' names (`levelBars`): one with a body still stands clear of the candle", () => {
    const bars = Array.from({ length: 40 }, () => ({ o: 210, h: 260, l: 200, c: 220 }))
    const signal = label(20, 260, 'buy', { style: 'label_up' })
    expect(paint([signal, bare(20, 180, 'x', { style: 'label_up' })], { bars }).rects[0]).toEqual(paint([signal], { bars }).rects[0])
  })
  it('one cut by the pane comes in by the least it takes', () => {
    expect(paint([bare(20, 2, 'x')], { height: 500 }).texts[0][2]).toBe(500 - EDGE_PAD - 12)
  })
  it("CONTROL: spacing off, a Pine script's, and a pasted Deepvue indicator's keep their size", () => {
    expect(paint(signs, { spaced: false }).texts.map((t) => t[3])).toEqual(lows.map(() => 12))
    expect(paint(signs, { ported: true }).texts.map((t) => t[3])).toEqual(lows.map(() => 12))
  })
})

describe("two labels on one point, the second nudged by the script, keep the script's gap", () => {
  const swing = (dir, gap, y = 200, bx = 20) => [label(bx, y, '101.25', { style: dir < 0 ? 'label_down' : 'label_up', size: 'small' }),
    label(bx, y, '+22.37%', { style: dir < 0 ? 'label_down' : 'label_up', size: 'small', offset_y: dir * gap })]
  const S = LABEL_GEOMETRY.small
  it.each([['above a high', -1], ['below a low', 1]])('N023 %s: 24 px apart, neither moved', (_, dir) => {
    const [price, pct] = paint(swing(dir, 24)).rects
    expect(pct[1] - price[1]).toBe(dir * 24)
    expect(price[1]).toBe(300 + (dir < 0 ? -S.pointerV - S.bodyH : S.pointerV))
  })
  it('a candle or another label in the way moves the two as one', () => {
    const bars = Array.from({ length: 40 }, (_, i) => ({ o: 190, h: i === 21 ? 215 : 200, l: 150, c: 195 }))
    const [price, pct] = paint(swing(-1, 24), { bars }).rects
    expect(price[1]).toBeLessThan(300 - S.pointerV - S.bodyH)                  // off the taller candle beside it
    expect(pct[1] - price[1]).toBe(-24)
    const later = [...swing(-1, 24), label(22, 205, 'later', { style: 'label_down', size: 'small' })]
    const [p2, c2, l2] = paint(later).rects
    expect(c2[1] - p2[1]).toBe(-24)
    expect(p2[1] + p2[3] <= l2[1] || c2[1] >= l2[1] + l2[3]).toBe(true)
  })
  it("moved to their bar's other side, they are its mirror: the percent still further out", () => {
    const bars = Array.from({ length: 40 }, (_, i) => (i === 20 ? { o: 195, h: 200, l: 190, c: 195 } : { o: 300, h: 420, l: 195, c: 320 }))
    const [price, pct] = paint(swing(-1, 24), { bars }).rects
    expect(price[1]).toBeGreaterThan(300)
    expect(pct[1] - price[1]).toBe(24)
  })
  it('nudged by less than a body, they would lie on each other: set apart, both readable', () => {
    for (const gap of [0, 6]) {
      const [a, b] = paint(swing(-1, gap)).rects
      expect(Math.abs(a[1] - b[1])).toBeGreaterThanOrEqual(S.bodyH)
    }
  })
  it('CONTROL: with no nudge, and with spacing off, as they were', () => {
    const [a, b] = paint(swing(-1, 0)).rects
    expect([a[1] - b[1], b[1]]).toEqual([-S.bodyH - 2, 300 - S.pointerV - S.bodyH])
    expect(paint(swing(-1, 24), { spaced: false }).rects.map((r) => r[1])).toEqual([275, 251])
  })
})
