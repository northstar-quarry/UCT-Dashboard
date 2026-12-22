// ⭐ (2026-12-22, Deepvue 76: grey vertical stubs at the newest bar) THE THIN LINE THAT JOINS A MOVED LABEL TO ITS PRICE IS
// DRAWN ONLY ACROSS A GAP THE MOVE OPENED. A label moved down but still above its level had it drawn on the far side, away
// from the label. Read off the canvas's own calls, with how far each label moves handed to the painter (`m.once`).
import { describe, it, expect } from 'vitest'
import { paintObjects, LABEL_GEOMETRY } from './objectCanvas'

const X = 300; const Y = 300
const G = LABEL_GEOMETRY.normal
const paint = (style, by, more = {}) => {
  const lb = { id: 1, x: 1, y: 1, bx: 0, text: 'Hi', style, color: '#333333', size: 'normal', ...more }
  const calls = []
  const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 20 }) : (...a) => { calls.push([k, ...a]) }),
    set: (_, k, v) => { calls.push([`=${String(k)}`, v]); return true } })
  paintObjects(ctx, { labels: [lb], ...(by === null ? {} : { labelSpacing: true, ported: true }) },
    { timeToX: () => X, priceToY: () => Y, width: 600, height: 600, once: () => (by ? new Map([[lb, by]]) : null) })
  const rects = calls.filter(([k]) => k === 'fillRect')
  const [, , top, , tall] = rects[0]
  return { calls, body: [top - Y, top + tall - Y], join: rects.slice(1).map(([, x, y, w, h]) => [x + w / 2 - X, y - Y, y + h - Y]) }
}
// Pine's words: `label_down`'s body is above its point, `label_up`'s below; a corner's likewise
const ABOVE = ['label_down', 'label_lower_left', 'label_lower_right']
const BELOW = ['label_up', 'label_upper_left', 'label_upper_right']

describe('the line that joins a moved label to its price', () => {
  it.each(ABOVE)('%s, moved up and away: from the body down to the price', (style) => {
    const { body, join } = paint(style, -30)
    expect(body[1]).toBe(-G.pointerV - 30)
    expect(join).toEqual([[0, body[1], 0]])
  })
  it.each(BELOW)('%s, moved down and away: from the price down to the body', (style) => {
    const { body, join } = paint(style, 30)
    expect(body[0]).toBe(G.pointerV + 30)
    expect(join).toEqual([[0, 0, body[0]]])
  })
  it.each([...ABOVE.map((s) => [s, 1]), ...BELOW.map((s) => [s, -1])])('%s, moved towards its price or over it: none', (style, to) => {
    for (const by of [2, G.pointerV, G.pointerV + 10, G.pointerV + G.bodyH - 1]) expect(paint(style, to * by).join, `${by} px`).toEqual([])
  })
  it('moved right past its price, to the other side: across the gap that is there', () => {
    const past = 2 * G.pointerV + G.bodyH + 12
    const down = paint('label_down', past); const up = paint('label_up', -past)
    expect(down.join).toEqual([[0, 0, down.body[0]]])
    expect(up.join).toEqual([[0, up.body[1], 0]])
    expect(down.body[0]).toBeGreaterThan(0)
    expect(up.body[1]).toBeLessThan(0)
  })
  it('a label that did not move makes the calls it made with no spacing at all (a Pine script\'s)', () => {
    for (const style of [...ABOVE, ...BELOW, 'label_left', 'label_right', 'label_center']) {
      expect(paint(style, 0).calls, style).toEqual(paint(style, null).calls)
      expect(paint(style, 0).join, style).toEqual([])
    }
  })
  it('a label beside its point has none, moved or not: its pointer reaches', () => {
    for (const style of ['label_left', 'label_right', 'label_center']) expect(paint(style, 40).join).toEqual([])
  })
})
