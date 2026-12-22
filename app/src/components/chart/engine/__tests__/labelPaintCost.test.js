// ⚡ (2026-12-22) A PAN WITH 500 LABELS TOOK 13.5 ms A FRAME IN THE BUILT APP, 7 NOW: each asked the chart for its place up to five times, was measured twice,
// and was compared with every label placed before it. What a paint draws is unchanged; these hold what it asks for.
import { describe, it, expect } from 'vitest'
import { spreadLabels, MOST_PX } from '../objectLabelSpread.js'
import { paintObjects } from '../objectCanvas'

const BARS = Array.from({ length: 60 }, (_, i) => ({ o: 200, h: 230 + (i % 7) * 9, l: 170 - (i % 5) * 8, c: 210 }))
const label = (i, more = {}) => ({ id: i, x: i, bx: i, y: BARS[i].h, yloc: 'price', text: 'H' + i, style: 'label_down', color: '#ff0000', textcolor: '#fff', size: 'small', ...more })
const canvas = () => {
  const c = { asked: { width: 0 }, fonts: 0, bodies: [] }
  c.ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? (t) => { c.asked.width += 1; return { width: t.length * parseFloat(/([\d.]+)px/.exec(c.font)[1]) } } : (...a) => { if (k === 'fillRect' && a[2] > 2) c.bodies.push(a) }),
    set: (_, k, v) => { if (k === 'font') { c.font = v; c.fonts += 1 } return true } })
  return c
}
const paint = (c, labels, pan = 0) => {
  const asked = { x: [], y: [] }; c.asked.width = 0; c.fonts = 0; c.bodies.length = 0
  paintObjects(c.ctx, { labels, labelSpacing: true, labelBars: BARS, frame: { first: 0, second: 1, prev: 58, last: 59, n: 60 } },
    { timeToX: (t) => { asked.x.push(t); return t * 12 - pan }, priceToY: (p) => { asked.y.push(p); return 500 - p }, width: 1000, height: 500 })
  return { asked, widths: c.asked.width, fonts: c.fonts, bodies: c.bodies.slice() }
}

describe('what a paint of many labels asks for', () => {
  const all = BARS.map((_, i) => label(i))
  it('each time and each price of the chart once', () => {
    const { asked } = paint(canvas(), all)
    for (const list of [asked.x, asked.y]) { expect(list.length).toBeGreaterThan(5); expect(new Set(list).size).toBe(list.length) }
  })
  it('a text measured once: a pan measures none', () => {
    const c = canvas()
    expect(paint(c, all).widths).toBe(60)
    expect(paint(c, all, 7)).toMatchObject({ widths: 0, fonts: 1 })
  })
  it('but again where the text, its size, its weight or the canvas is another', () => {
    const c = canvas(); const one = label(20)
    const wide = () => paint(c, [one]).bodies[0][2]
    const was = wide()
    one.text = 'much longer'; expect(wide()).toBeGreaterThan(was + 50)
    const long = wide()
    one.size = 'huge'; expect(wide()).toBeGreaterThan(long + 50)
    one.text_formatting = 'bold'; expect(paint(c, [one]).widths).toBe(1)
    expect(paint(canvas(), [one]).widths).toBe(1)
  })
  it('a label of another size is written in its own font, and the next in its own again', () => {
    const c = canvas(); const fonts = []
    const ctx = new Proxy(c.ctx, { get: (t, k) => (k === 'fillText' ? () => fonts.push(/[\d.]+px/.exec(c.font)[0]) : t[k]), set: (t, k, v) => { t[k] = v; return true } })
    const mixed = [label(10), label(30, { size: 'huge' }), label(50)]
    for (let i = 0; i < 2; i += 1) paintObjects(ctx, { labels: mixed, labelSpacing: true }, { timeToX: (t) => t * 12, priceToY: (p) => 500 - p, width: 1000, height: 500 })
    expect(fonts[0]).toBe(fonts[2]); expect(fonts[1]).not.toBe(fonts[0]); expect(fonts.slice(3)).toEqual(fonts.slice(0, 3))
  })
})

describe('the spread, by a look at every label placed', () => {
  /** The rule with nothing skipped: every placed label and candle asked at every step. */
  const plain = (boxes, { top = 0, height, blocks }) => {
    const oneSided = boxes.every((b) => b.dir === boxes[0].dir); const placed = []; const out = []
    for (let i = boxes.length - 1; i >= 0; i -= 1) {
      const b = boxes[i]; const walls = [...placed, ...blocks(b)]
      const free = (at, dir) => {
        let dy = 0
        for (let n = 0; n <= walls.length; n += 1) {
          const y0 = at.y0 + dy; const y1 = at.y1 + dy
          if (Math.abs(dy) > MOST_PX || y0 < top || y1 > height) return null
          const hit = walls.find((w) => b.x0 < w.x1 && b.x1 > w.x0 && y0 < w.y1 + 2 && y1 + 2 > w.y0)
          if (!hit) return { dy, y0, y1 }
          dy = dir < 0 ? hit.y0 - 2 - at.y1 : hit.y1 + 2 - at.y0
        }
        return null
      }
      const here = free(b, b.dir); const there = !here && oneSided && b.other ? free(b.other, -b.dir) : null; const took = here || there
      out[i] = took ? { dy: took.dy, flip: !!there } : { dy: 0, flip: false }
      placed.push({ x0: b.x0, x1: b.x1, y0: took ? took.y0 : b.y0, y1: took ? took.y1 : b.y1 })
    }
    return out
  }
  it('is the same, for crowds in any order', () => {
    let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
    let moved = 0
    for (let round = 0; round < 40; round += 1) {
      const boxes = Array.from({ length: 130 }, (_, i) => {
        const x = round % 2 ? rnd() * 900 : i * (2 + rnd() * 6); const w = 12 + rnd() * 90; const y = 100 + rnd() * 250; const dir = round % 4 < 2 || rnd() < 0.5 ? -1 : 1
        return { x0: x, x1: x + w, y0: y, y1: y + 18, dir, other: rnd() < 0.7 ? { y0: y + 40, y1: y + 58 } : null }
      })
      const blocks = (b) => [{ x0: b.x0 + 5, x1: b.x0 + 9, y0: b.y0 - 30, y1: b.y0 + 4 }, { x0: b.x1 + 1, x1: b.x1 + 9, y0: 0, y1: 400 }]
      const got = spreadLabels(boxes, { height: 420, blocks })
      expect(got).toEqual(plain(boxes, { height: 420, blocks }))
      moved += got.filter((m) => m.dy !== 0).length
    }
    expect(moved).toBeGreaterThan(1000)
  })
})
