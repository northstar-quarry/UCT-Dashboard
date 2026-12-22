// @vitest-environment jsdom
// ⭐ (2026-12-22, flag-top) A TOP ROW'S FLAGS STAND WHERE DEEPVUE'S DO, AND THE LEGEND NEVER HIDES ONE.
//   · The row's centre is EDGE_ROW_PX (10) under the pane's top, as on Deepvue's AMD 1D (#213's flags). ⚰️ It stood in the
//     price scale's top margin: far down a tall pane.
//   · The chart's legend is drawn over the same corner. A flag whose x falls under the legend's INK (its rendered lines,
//     ragged: `legendInk.js`) drops to just below that ink; a flag right of it (the recent signals) keeps the row. Measured
//     on the real Multi Chart AMD cell: the legend's box is 377 px of a 616 px pane, its shortest lines a third of that.
//   · No legend, or a collapsed one: every flag is on the row.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { paintGlyphMarkers, edgeRowY, underInkY, EDGE_ROW_PX, EDGE_DROP_GAP, GLYPH_PX } from '../markerPrimitive'
import { createLegendInk, inkLinesOf } from '../legendInk.js'

const recorder = () => {
  const calls = []
  const ctx = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : (...a) => { calls.push([k, ...a]) }),
    set: (t, k, v) => { t[k] = v; return true },
  })
  return { ctx, calls }
}
const PANE = { timeToX: (t) => t, priceToY: (p) => p, barAt: () => ({ high: 100, low: 90, value: 95 }), height: 300, margins: { top: 0.3, bottom: 0.1 } }
const SIDE = GLYPH_PX                       // a size-1 circle
const flag = (x) => ({ time: x, shape: 'circle', edge: 'top', size: 1, color: '#ef5350' })
/** each top-row circle's centre y, by its x */
function rowAt(xs, topInk) {
  const { ctx, calls } = recorder()
  paintGlyphMarkers(ctx, xs.map(flag), { ...PANE, topInk })
  return Object.fromEntries(calls.filter((c) => c[0] === 'arc').map((c) => [c[1], c[2]]))
}

// the legend as the chart renders it, in the pane's coordinates: three lines, the last one short
const LINES = [{ left: 8, right: 380, top: 4, bottom: 18 }, { left: 8, right: 200, top: 22, bottom: 36 }, { left: 8, right: 90, top: 40, bottom: 54 }]

describe('the top row', () => {
  it('⭐ with no legend the row stands 10 px under the pane top, whatever the scale margin', () => {
    const y = rowAt([40, 300, 600], null)
    for (const v of Object.values(y)) expect(Math.abs(v - 10)).toBeLessThanOrEqual(3)
    expect(EDGE_ROW_PX).toBe(10)
    expect(edgeRowY('top', SIDE, 300, { top: 0.3 })).toBe(EDGE_ROW_PX)
    expect(rowAt([40], [])[40]).toBe(EDGE_ROW_PX)
  })
  it('⭐ a flag under the legend\'s ink stands just below it, at its own x: ragged, line by line', () => {
    const y = rowAt([40, 150, 300, 600], LINES)
    expect(y[40]).toBe(54 + EDGE_DROP_GAP + SIDE / 2)     // under all three lines
    expect(y[150]).toBe(36 + EDGE_DROP_GAP + SIDE / 2)    // past the short last line: below the second
    expect(y[300]).toBe(18 + EDGE_DROP_GAP + SIDE / 2)    // under the first line only
    expect(y[600]).toBe(EDGE_ROW_PX)                      // right of the legend: the row
  })
  it('a legend that starts below the row leaves the row alone', () => {
    expect(rowAt([40], [{ left: 8, right: 380, top: 30, bottom: 44 }])[40]).toBe(EDGE_ROW_PX)
    expect(underInkY(40, 6, 10, null)).toBe(10)
  })
})

describe("the legend's ink, read from the page (`legendInk.js`)", () => {
  // jsdom has no layout: each element answers the box it is given, and a text's range answers its element's
  let had
  beforeAll(() => {
    had = Range.prototype.getClientRects
    Range.prototype.getClientRects = function () {
      const el = this.startContainer.nodeType === 3 ? this.startContainer.parentElement : this.startContainer
      return [el.getBoundingClientRect()]
    }
  })
  afterAll(() => { Range.prototype.getClientRects = had })
  const at = (el, l, t, r, b) => { el.getBoundingClientRect = () => ({ left: l, top: t, right: r, bottom: b, width: r - l, height: b - t }); return el }
  /** a pane at (100, 200) on the page, and a legend over it: rows of text, the last one short; its box is the widest row's */
  function page() {
    document.body.innerHTML = ''
    const pane = at(document.createElement('div'), 100, 200, 716, 500)
    const legend = at(document.createElement('div'), 108, 204, 480, 254)
    const rows = [[108, 204, 480, 218, 'DEC 21 O 506.38 H 514.30 L 494.18 C 504.94'], [108, 222, 300, 236, 'EMA 9 469.04'], [108, 240, 190, 254, 'SMA 200']]
    for (const [l, t, r, b, text] of rows) {
      const row = at(document.createElement('div'), 108, t, 480, b)   // a row's own box is the legend's full width
      const span = at(document.createElement('span'), l, t, r, b)
      span.textContent = text
      row.appendChild(span); legend.appendChild(row)
    }
    document.body.append(pane, legend)
    return { pane, legend }
  }
  it('⭐ the ink is the rows\' text, never the legend\'s box', () => {
    const { legend } = page()
    expect(inkLinesOf(legend).map((l) => [l.left, l.right, l.top, l.bottom])).toEqual([[108, 480, 204, 218], [108, 300, 222, 236], [108, 190, 240, 254]])
  })
  it('⭐ through the chart: a flag past the short last line drops below the line it is under, not the box', () => {
    const { pane, legend } = page()
    const ink = createLegendInk(() => [legend])
    const lines = ink.linesIn(pane)
    expect(lines[2]).toEqual({ left: 8, right: 90, top: 40, bottom: 54 })
    const y = rowAt([40, 150, 600], lines)
    expect(y[40]).toBe(54 + EDGE_DROP_GAP + SIDE / 2)
    expect(y[150]).toBe(36 + EDGE_DROP_GAP + SIDE / 2)
    expect(y[600]).toBe(EDGE_ROW_PX)
    ink.dispose()
  })
  it('⭐ the legend collapses: the dropped flag returns to the row, and the chart is asked to repaint', async () => {
    const { pane, legend } = page()
    const ink = createLegendInk(() => [legend])
    let asked = 0
    ink.listen(() => { asked += 1 })
    expect(rowAt([40], ink.linesIn(pane))[40]).toBeGreaterThan(50)
    legend.replaceChildren()                                  // collapsed: no rows
    await new Promise((r) => setTimeout(r, 0))                // the mutation is heard
    expect(asked).toBeGreaterThan(0)
    expect(ink.linesIn(pane)).toEqual([])
    expect(rowAt([40], ink.linesIn(pane))[40]).toBe(EDGE_ROW_PX)
    ink.dispose()
  })
  it('no legend, or a hidden one: no ink', () => {
    const { pane, legend } = page()
    expect(createLegendInk(() => []).linesIn(pane)).toEqual([])
    at(legend, 0, 0, 0, 0)
    expect(inkLinesOf(legend)).toEqual([])
    expect(inkLinesOf(null)).toEqual([])
  })
  it('read once until the legend changes, not per paint', () => {
    const { pane, legend } = page()
    const ink = createLegendInk(() => [legend])
    let reads = 0
    const span = legend.querySelector('span'), was = span.getBoundingClientRect
    span.getBoundingClientRect = () => { reads += 1; return was() }
    ink.linesIn(pane); ink.linesIn(pane); ink.linesIn(pane)
    expect(reads).toBe(1)
    ink.dispose()
  })
})
