// ⭐⭐ (2026-12-22) THE NAME OF A ZONE STAYS ON SCREEN. A support zone from 504 bars back: its text was centred on the whole box, so off the
// left of the screen, and the member saw a band with no name. In the chart's own scripts it is placed in the part of the box on
// screen. A Pine script's and a pasted Deepvue indicator's stand where TradingView and Deepvue stand them.
import { describe, it, expect } from 'vitest'
import { paintObjects } from '../objectCanvas'
import { boxTextInView } from '../drawingAnchor.js'

/** What a paint wrote: [text, x, y, font, align]. A letter is 6 px wide. The plot is 0..940: the price scale has the rest. */
const paint = (box, { own = true, pan = 0 } = {}) => {
  const out = []; let font = ''; let align = ''
  const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? (t) => ({ width: t.length * 6 }) : (...a) => { if (k === 'fillText') out.push([...a, font, align]) }),
    set: (_, k, v) => { if (k === 'font') font = v; if (k === 'textAlign') align = v; return true } })
  paintObjects(ctx, { boxes: [{ id: 1, left: -1500, right: 700, top: 400, bottom: 360, bgcolor: '#00f4', text: 'Support', text_color: '#111', ...box }], ...(own ? { boxTextInView: true } : {}) },
    { timeToX: (t) => t - pan, priceToY: (p) => 500 - p, width: 1000, rightInset: 60, height: 500 })
  return out
}
const x = (...a) => paint(...a)[0][1]

describe("a box's text, in the chart's own script", () => {
  it('is centred in the part of the box on screen', () => {
    expect(x()).toBe(350)
    expect(x({ left: 500, right: 3000 })).toBe((500 + 940) / 2)                // to the price scale, not under it
    expect(x({ left: -900, right: 5000 })).toBe(470)
    expect(x({ extend: 'right' })).toBe(470)
  })
  it("by the script's own alignment", () => {
    expect(x({ text_halign: 'left' })).toBe(4)
    expect(x({ text_halign: 'right' })).toBe(696)
    expect(x({ text_halign: 'right', right: 3000 })).toBe(936)
    expect(x({ text_halign: 'left', left: 500, right: 3000 })).toBe(504)
  })
  it('a pan slides it and changes nothing else: not its height, its size or its alignment', () => {
    const at = [0, 0.5, 1, 7, 120].map((pan) => paint({}, { pan })[0])
    expect(at.map((t) => t[1])).toEqual([350, 349.75, 349.5, 346.5, 290])
    for (const t of at) expect([t[0], ...t.slice(2)]).toEqual([at[0][0], ...at[0].slice(2)])
  })
  it('where that part is narrower than the text, it is drawn where the whole box puts it', () => {
    expect(x({ right: 42 })).toBe(21)                                          // 42 px of text in 42 px
    expect(x({ right: 41 })).toBe((-1500 + 41) / 2)
    expect(x({ right: 45, text_halign: 'left' })).toBe(-1496)                  // 4 px in, and 42 of text
    expect(x({ right: 46, text_halign: 'left' })).toBe(4)
    expect(x({ right: 41, text: 'Sup\nzone' })).toBe(20.5)                     // the widest of its lines
    expect(x({ right: 20, text: 'Sup\nzone' })).toBe(-740)
    expect(x({ right: -10 })).toBe(-755)
  })
  it('CONTROL: a box all on screen is not measured and not moved; nor is a Pine or a ported one', () => {
    expect(x({ left: 100, right: 130 })).toBe(115)                             // narrower than its text, as before
    expect(paint({ left: 100, right: 700 })).toEqual(paint({ left: 100, right: 700 }, { own: false }))
    expect(x({}, { own: false })).toBe(-400)
  })
  it("whose: a script's of the chart, whatever its label spacing; never Pine's, a built one's or a pasted Deepvue indicator's", () => {
    const js = (source) => ({ compute: { kind: 'script', source } })
    expect(boxTextInView(js('indicator({})'))).toBe(true)
    expect([{ compute: { kind: 'runtime' } }, { compute: { kind: 'ast' } }, {}, null].map(boxTextInView)).toEqual([false, false, false, false])
    expect(boxTextInView(js('indicator(deepvue(function () {}, __dvH))'))).toBe(false)
  })
})
