// (2026-12-21, rig ask capability N076) A JavaScript indicator's labels at one bar and nearly one price are set one above
// the other; a label that overlaps nothing does not move.
import { describe, it, expect } from 'vitest'
import { staggerLabels, STAGGER_GAP, STAGGER_CAP } from '../objectLabelStagger.js'
import { MOST_PX } from '../objectLabelSpread.js'
import { paintObjects } from '../objectCanvas.js'

const box = (x, y, more = {}) => ({ x0: x, x1: x + 60, y0: y, y1: y + 16, ...more })
const placed = (bs, dy) => bs.map((b, i) => ({ ...b, y0: b.y0 + dy[i], y1: b.y1 + dy[i] }))
const apart = (bs) => bs.every((a, i) => bs.every((b, j) => i === j || a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0))

describe('where each label goes', () => {
  it('⛔ CONTROL: labels that overlap nothing do not move at all', () => {
    expect(staggerLabels([box(0, 100), box(0, 116), box(0, 140), box(61, 100)])).toEqual([0, 0, 0, 0])   // (touching is not overlapping)
    expect(staggerLabels([box(0, 100)])).toEqual([0])
    expect(staggerLabels([])).toEqual([])
  })
  it('two at nearly one price come apart by as little as it takes, each moving half', () => {
    const pair = [box(0, 100), box(0, 104)]
    const dy = staggerLabels(pair)
    expect(dy).toEqual([-7, 7])                                                           // 16 px tall, 4 px apart, a gap of 2
    expect(apart(placed(pair, dy))).toBe(true)
    expect(placed(pair, dy)[1].y0 - placed(pair, dy)[0].y1).toBe(STAGGER_GAP)
  })
  it('the order of their prices is kept, and between equals the order drawn', () => {
    const pile = [box(0, 108), box(0, 100), box(0, 104), box(0, 104)]
    const at = placed(pile, staggerLabels(pile))
    expect(apart(at)).toBe(true)
    expect([1, 2, 3, 0].map((i) => at[i].y0)).toEqual([...at.map((b) => b.y0)].sort((a, b) => a - b))
  })
  it('a third label that stood clear is moved only if the pair set apart reaches it', () => {
    const far = [box(0, 100), box(0, 104), box(0, 200)]
    expect(staggerLabels(far)[2]).toBe(0)
    const reached = [box(0, 100), box(0, 104), box(0, 124)]
    const at = placed(reached, staggerLabels(reached))
    expect(apart(at)).toBe(true)
    expect(staggerLabels(reached)[2]).toBeGreaterThan(0)
  })
  it('labels side by side are not a pile', () => {
    expect(staggerLabels([box(0, 100), box(60, 102), box(200, 101)])).toEqual([0, 0, 0])
  })
  it('over a candle they give way from its body: above its middle upward, below it downward', () => {
    const up = [box(0, 100, { away: -1 }), box(0, 104, { away: -1 })]
    expect(staggerLabels(up)).toEqual([-14, 0])                                           // the lower keeps its price
    const down = [box(0, 100, { away: 1 }), box(0, 104, { away: 1 })]
    expect(staggerLabels(down)).toEqual([0, 14])
  })
  it('a group is kept whole inside its pane', () => {
    const at = placed([box(0, 2), box(0, 4)], staggerLabels([box(0, 2), box(0, 4)], { top: 0, bottom: 400 }))
    expect(at[0].y0).toBeGreaterThanOrEqual(0)
    expect(apart(at)).toBe(true)
    const low = placed([box(0, 380), box(0, 382)], staggerLabels([box(0, 380), box(0, 382)], { top: 0, bottom: 400 }))
    expect(low[1].y1).toBeLessThanOrEqual(400)
  })
  it('⛔ a pile too deep to read near its prices stays as the script placed it', () => {
    const deep = Array.from({ length: 30 }, () => box(0, 100))
    expect(staggerLabels(deep).every((d) => d === 0)).toBe(true)
    for (const d of staggerLabels(Array.from({ length: 8 }, () => box(0, 100)))) expect(Math.abs(d)).toBeLessThanOrEqual(MOST_PX)
  })
  it('thousands of labels do not hold up a paint: the newest are set apart, quickly', () => {
    const many = Array.from({ length: 5000 }, (_, i) => box((i % 50) * 70, 100 + Math.floor(i / 50) * 9))
    const t0 = performance.now()
    const dy = staggerLabels(many, { top: 0, bottom: 2000 })
    expect(performance.now() - t0).toBeLessThan(200)
    expect(dy.slice(0, 5000 - STAGGER_CAP).every((d) => d === 0)).toBe(true)
    expect(dy.slice(5000 - STAGGER_CAP).some((d) => d !== 0)).toBe(true)
  })
})

describe('drawn', () => {
  const paint = (labels, spaced = true, labelBars = undefined) => {
    const rects = []; const texts = []; const measured = []; const paths = []
    const ctx = new Proxy({ measureText: (t) => { measured.push(t); return { width: t.length * 6 } }, fillRect: (...a) => rects.push(a), fillText: (t, x, y) => texts.push([t, x, y]),
      moveTo: (x, y) => paths.push(['m', x, y]), lineTo: (x, y) => paths.push(['l', x, y]) },
    { get: (o, k) => (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true } })
    paintObjects(ctx, { lines: [], boxes: [], tables: [], fills: [], polylines: [], labels, ...(labelBars ? { labelBars } : {}), ...(spaced ? { labelSpacing: true } : {}) },
      { timeToX: (t) => t * 10, priceToY: (v) => 400 - v, width: 800, height: 400 })
    return { rects, texts, measured, paths }
  }
  // the shape of the rig's builds: every level's name beside one bar past the newest, at the level's own price
  const level = (y, text, more = {}) => ({ x: 60, bx: 60, y, yloc: 'price', text, style: 'label_left', color: '#00bcd4', textcolor: '#131722', size: 'small', ...more })
  const bodies = (r) => r.rects.filter((a) => a[3] >= 10)
  const clear = (rs) => rs.every((a, i) => rs.every((b, j) => i === j || a[1] + a[3] <= b[1] || b[1] + b[3] <= a[1]))

  it('two levels at nearly one price: both names are drawn whole, one above the other, the higher price on top', () => {
    const was = paint([level(200, 'PWH 345.13'), level(202, 'PMH 345.72')], false)
    expect(clear(bodies(was))).toBe(false)                                             // (they did lie on each other)
    const now = paint([level(200, 'PWH 345.13'), level(202, 'PMH 345.72')])
    expect(now.texts.map((t) => t[0])).toEqual(['PWH 345.13', 'PMH 345.72'])
    expect(clear(bodies(now))).toBe(true)
    expect(now.texts[1][2]).toBeLessThan(now.texts[0][2])                              // 202 is the higher price: its name is the upper
    expect(now.rects.map((a) => [a[0], a[2], a[3]])).toEqual(was.rects.map((a) => [a[0], a[2], a[3]]))   // nothing moved sideways or resized
    // each pointer's tip stays on its own price
    expect(now.paths.filter((p) => p[0] === 'm').map((p) => p[2])).toEqual([200, 198])
  })
  it('and texts with no body', () => {
    const pair = [level(200, 'PWH 345.13', { style: 'none', color: null }), level(202, 'PMH 345.72', { style: 'none', color: null })]
    const was = paint(pair, false); const now = paint(pair)
    expect(Math.abs(was.texts[0][2] - was.texts[1][2])).toBeLessThan(11)
    expect(Math.abs(now.texts[0][2] - now.texts[1][2])).toBeGreaterThanOrEqual(11.6)   // a small text's pitch
    expect(now.texts.map((t) => t[1])).toEqual(was.texts.map((t) => t[1]))
  })
  it('⛔ CONTROL: levels apart from each other are painted exactly as they were, and are not measured again', () => {
    for (const style of ['label_left', 'label_right', 'label_center', 'none', 'text_outline']) {
      const apartLevels = [level(200, 'PWH 345.13', { style }), level(260, 'PMH 351.78', { style }), level(120, 'PDL 340.87', { style })]
      const was = paint(apartLevels, false); const now = paint(apartLevels)
      expect([now.rects, now.texts, now.paths], style).toEqual([was.rects, was.texts, was.paths])
    }
    expect(paint([level(200, 'PWH 345.13', { style: 'none' }), level(330, 'PMH 351.78', { style: 'none' })]).measured)
      .toEqual(paint([level(200, 'PWH 345.13', { style: 'none' }), level(330, 'PMH 351.78', { style: 'none' })], false).measured)
  })
  it('⛔ CONTROL: a Pine script\'s labels (no label spacing) stay on each other, as TradingView draws them', () => {
    const r = paint([level(200, 'PWH 345.13'), level(202, 'PMH 345.72')], false)
    expect(clear(bodies(r))).toBe(false)
  })
  it('⛔ CONTROL: a label above or below its bar is not this pass\'s: it is placed as before', () => {
    const pair = [level(200, 'first one', { style: 'label_down' }), level(202, 'second one', { style: 'label_down', x: 61, bx: 61 })]
    const now = paint(pair)
    expect(now.texts.map((t) => t[0])).toEqual(['first one', 'second one'])
    expect(now.rects.length).toBe(paint(pair, false).rects.length + 1)                 // `objectLabelSpread.js`'s joining line, once
  })
})
