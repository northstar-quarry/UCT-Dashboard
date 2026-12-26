// Engine 152: a script's `plotshape` / `plotchar` at TradingView's own sizes, places and words, and `force_overlay = true`.
// Every number is a reading of TradingView's canvas (hist-check-463 to 467, 2026-12-24, css px).
import { describe, it, expect } from 'vitest'
import { enterMemberDoor } from './vendorHarness/ourSide.js'
import { paintPineMark, pineMarkSide, pineMarkStand, pineLabelBox, PINE_MARK_INK } from '../pineMarks.js'
import { markersFor, paintGlyphMarkers, createMarkerLayer, markSide } from '../markerPrimitive'
import { validateDefinition } from '../defSchema'
import { presentedPlot } from '../presentation'

const v6 = (...lines) => ['//@version=6', 'indicator("t")', ...lines].join('\n')
const door = (src) => { const d = enterMemberDoor(src); expect(d.def, JSON.stringify(d.built || {}).slice(0, 300)).toBeTruthy(); return d.def }
const rowsOf = (src) => door(src).plots

/** A canvas that keeps the box of everything filled or stroked, and every word written. */
function canvas() {
  const words = [], boxes = []
  let pts = []
  const grow = (list) => { if (list.length) { const xs = list.map((p) => p[0]), ys = list.map((p) => p[1]); boxes.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), ctx.fillStyle]) } }
  const ctx = {
    save() {}, restore() {}, beginPath() { pts = [] }, closePath() {}, moveTo(x, y) { pts.push([x, y]) }, lineTo(x, y) { pts.push([x, y]) },
    arc(x, y, r) { pts.push([x - r, y - r], [x + r, y + r]) }, roundRect(x, y, w, h) { pts.push([x, y], [x + w, y + h]) },
    fill() { grow(pts) }, stroke() { grow(pts) }, fillRect(x, y, w, h) { grow([[x, y], [x + w, y + h]]) },
    measureText: (s) => ({ width: s.length * 6 }), fillText(t, x, y) { words.push({ t, x, y, font: ctx.font, color: ctx.fillStyle }) },
  }
  return { ctx, words, boxes, box: () => [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))] }
}
// one bar at x 100: its high at y 200, its low at y 300, its value at y 250
const view = (more = {}) => ({ timeToX: () => 100, priceToY: (p) => p, barAt: () => ({ high: 200, low: 300, value: 250 }), height: 800, margins: { top: 0.25, bottom: 0.1 }, barSpacing: 10, ...more })
const draw = (mk, more) => { const c = canvas(); paintPineMark(c.ctx, { time: 1, position: 'aboveBar', shape: 'circle', color: '#FF0000', pine: 'normal', ...mk }, view(more)); return c }

describe('sizes', () => {
  it('a named size is so many px at any zoom, and `auto` is half a bar and one', () => {
    const at = (pine, sp) => pineMarkSide({ pine }, sp)
    expect(['tiny', 'small', 'normal', 'large', 'huge'].map((p) => at(p, 7))).toEqual([8, 16, 26, 39, 51])
    expect(at('huge', 60)).toBe(51)
    expect([3, 10, 14, 30, 48, 90].map((sp) => at('auto', sp))).toEqual([3, 6, 8, 16, 25, 46])
  })
  it("the member's own Size setting multiplies it", () => {
    expect(pineMarkSide({ pine: 'small', size: 0.8 * 1.4 }, 10)).toBeCloseTo(16 * 1.4)
    expect(pineMarkSide({ pine: 'auto', size: 0.6 }, 10)).toBeCloseTo(3.6)
    expect(markSide({ pine: 'large', size: 1.5, shape: 'circle' })).toBe(39)
  })
  it('each shape fills its side; a triangle is centred on its centroid', () => {
    for (const shape of ['circle', 'square', 'diamond', 'cross']) expect(draw({ shape, position: 'inBar' }).box()).toEqual([87, 237, 113, 263])
    const up = draw({ shape: 'triangleUp', position: 'inBar' }).box(), down = draw({ shape: 'triangleDown', position: 'inBar' }).box()
    expect(up[1]).toBeCloseTo(250 - 17.2, 0); expect(up[3]).toBeCloseTo(250 + 8.3, 0)
    expect(down[1]).toBeCloseTo(250 - 8.3, 0); expect(down[3]).toBeCloseTo(250 + 17.2, 0)
    const arrow = draw({ shape: 'arrowUp', position: 'inBar' }).box()
    expect([arrow[2] - arrow[0], arrow[3] - arrow[1]]).toEqual([3, 26])
  })
})

describe('places', () => {
  it('above and below a bar: the centre one and a half sides from its high / low', () => {
    // measured from the bar to the centre: 11, 23, 38, 57.5
    for (const [px, d] of [[8, 11], [16, 23], [26, 38], [39, 57.5]]) expect(Math.abs(pineMarkStand(px) - d)).toBeLessThanOrEqual(0.5)
    expect(draw({}).box()).toEqual([87, 200 - 38 - 13, 113, 200 - 38 + 13])
    expect(draw({ position: 'belowBar' }).box()).toEqual([87, 300 + 38 - 13, 113, 300 + 38 + 13])
  })
  it("`location.top` / `bottom` stand inside the price scale's margins", () => {
    expect(draw({ edge: 'top' }).box()[1]).toBe(200 + 38 - 13)
    expect(draw({ edge: 'bottom', position: 'belowBar' }).box()[3]).toBe(720 - 38 + 13)
    expect(draw({ edge: 'top' }, { margins: null }).box()[1]).toBe(38 - 13)
  })
  it('a label points at its place with its tip', () => {
    expect(draw({ shape: 'labelDown' }).box()[3]).toBe(200 - 38)
    expect(draw({ shape: 'labelUp', position: 'belowBar' }).box()[1]).toBe(300 + 38)
    expect(draw({ shape: 'labelDown', position: 'inBar', text: 'A' }).box()[3]).toBe(250)
  })
  it('a mark at its own price, and one on a bar its host leaves blank', () => {
    expect(draw({ position: 'atPriceMiddle', price: 420 }).box()[1]).toBe(420 - 13)
    expect(draw({ stand: 500 }, { barAt: () => null }).box()[1]).toBe(500 - 38 - 13)
    expect(draw({}, { barAt: () => null }).boxes).toEqual([])
    expect(draw({}, { timeToX: () => null }).boxes).toEqual([])
  })
})

describe('words', () => {
  it('beside a mark: 12 px, one side and a little from the centre, outward, line over line', () => {
    const above = draw({ text: 'A\nB' }).words
    expect(above.map((w) => [w.t, w.y])).toEqual([['A', 162 - 27.5 - 12], ['B', 162 - 27.5]])
    expect(above[0].font).toMatch(/^12px /)
    const under = draw({ position: 'belowBar', text: 'A' }).words
    expect(under[0].y - 338).toBeGreaterThan(27)
    expect(draw({ edge: 'top', text: 'A' }).words[0].y).toBeGreaterThan(238)
  })
  it('blue where the script names no colour, else its own', () => {
    expect(draw({ text: 'A' }).words[0].color).toBe(PINE_MARK_INK)
    expect(draw({ text: 'A', textColor: '#FFFFFF' }).words[0].color).toBe('#FFFFFF')
    expect(draw({ shape: 'labelUp', text: 'A', textColor: '#112233' }).words[0].color).toBe('#112233')
    expect(draw({ shape: 'labelUp', text: 'A' }).words[0].color).toBe(PINE_MARK_INK)
  })
  it("inside a label sized to them: TradingView's own boxes", () => {
    // [side, words' width, lines] -> measured [width, height] of the whole label
    for (const [s, w, n, W, H] of [[8, 12, 1, 21, 22.5], [16, 12, 1, 27, 31], [26, 12, 1, 33, 40.5], [39, 12, 1, 41, 52.5], [16, 12, 2, 27, 44], [8, 42, 1, 51, 22]]) {
      const b = pineLabelBox(w, n, s)
      expect(Math.abs(b.w - W)).toBeLessThanOrEqual(1.5)
      expect(Math.abs(b.body + b.tip - H)).toBeLessThanOrEqual(1.7)
    }
    for (const [s, W, H] of [[8, 7, 10.5], [16, 13, 21], [26, 19, 31], [39, 27, 44.5], [51, 35, 59]]) {
      const b = pineLabelBox(0, 0, s)
      expect(Math.abs(b.w - W)).toBeLessThanOrEqual(1)
      expect(Math.abs(b.body + b.tip - H)).toBeLessThanOrEqual(1.5)
    }
  })
  it('a `plotchar` draws its character, about twice the side of a shape, and its words apart', () => {
    const { words, boxes } = draw({ char: 'K', text: 'A', position: 'inBar' })
    expect(boxes).toEqual([])
    expect(words[0]).toMatchObject({ t: 'K', color: '#FF0000' })
    expect(parseFloat(words[0].font)).toBeCloseTo(51, 0)
    expect(words[1]).toMatchObject({ t: 'A', color: PINE_MARK_INK })
    // the capital's middle: 3.5 px over the value at this size
    expect(words[0].y - (0.72 * 51) / 2).toBeCloseTo(246, 0)
    expect(draw({ char: 'K', position: 'belowBar' }).words[0].y).toBeGreaterThan(350)
  })
})

describe('which marks are drawn, and by whom', () => {
  const list = (column, marker) => markersFor({ column, times: column.map((_, i) => i + 1), marker: { shape: 'circle', ...marker }, color: '#FF0000' })
  it('a mark at its value is drawn below zero, and at zero beside other values; a yes/no output only where it is true', () => {
    expect(list([-5, NaN, 0, 3], { position: 'inBar', pine: 'tiny' }).map((m) => m.time)).toEqual([1, 3, 4])
    expect(list([0, 1, NaN, 0], { position: 'inBar', pine: 'tiny' }).map((m) => m.time)).toEqual([2])
    expect(list([-5, 0, 3], { position: 'aboveBar', pine: 'tiny' }).map((m) => m.time)).toEqual([3])
    expect(list([-5, 0, 3], { position: 'inBar' }).map((m) => m.time)).toEqual([3])
  })
  it('it carries its size word, character and words, and never goes to the chart library', () => {
    const [m] = list([1], { pine: 'large', char: 'K', text: 'A', textColor: '#FFFFFF', size: 1.5 })
    expect(m).toMatchObject({ pine: 'large', char: 'K', text: 'A', textColor: '#FFFFFF', size: 1.5 })
    const native = [], prims = []
    const layer = createMarkerLayer((s, l) => { native.push(...l); return { setMarkers() {} } }, { data: () => [] }, (p) => prims.push(p))
    layer.set([m])
    expect(native).toEqual([]); expect(prims).toHaveLength(1)
    const c = canvas()
    paintGlyphMarkers(c.ctx, [m], view())
    expect(c.words.map((w) => w.t)).toEqual(['K', 'A'])
  })
  it('a shape the member picks replaces the character', () => {
    const plot = { key: 'a', style: 'markers', marker: { shape: 'circle', char: 'K', pine: 'auto' } }
    const shown = (own) => presentedPlot(plot, { presentation: { plots: { a: own } } }).marker
    expect(shown({ markerShape: 'square' })).toEqual({ shape: 'square', pine: 'auto' })
    expect(shown({ markerText: 'hey' })).toEqual({ shape: 'circle', char: 'K', pine: 'auto', text: 'hey' })
  })
})

describe('what the document says', () => {
  it('size, character, words and their colour, by name, by position and through settings', () => {
    const rows = rowsOf(v6('tc = input.color(color.white)', 'w = "GO"', 'big = input.bool(true)', 'up = close > open',
      'plotshape(up, "A", shape.labelup, location.belowbar, color.green, 0, w, tc, false, big ? size.large : size.tiny)',
      'plotchar(up, "B", "K", location.top, color.red, text="x", textcolor=color.new(color.blue, 50))', 'plotchar(up, "C")',
      'plotshape(up, "D", text="hid", textcolor=na)'))
    expect(rows[0].marker).toMatchObject({ pine: 'large', size: 1.5, text: 'GO', textColor: '#FFFFFF' })
    expect(rows[1].marker).toMatchObject({ pine: 'auto', char: 'K', text: 'x', textColor: '#2962FF80' })
    expect(rows[2].marker).toMatchObject({ char: '★' }); expect(rows[2].marker.text).toBeUndefined()
    expect(rows[3].marker.text).toBeUndefined()
  })
  it("a v4 script's positions: `transp` comes before them", () => {
    const [r] = rowsOf('//@version=4\nstudy("t")\nplotshape(close > open, "A", shape.circle, location.top, color.red, 20, 0, "hey", color.white)')
    expect(r.marker).toMatchObject({ text: 'hey', textColor: '#FFFFFF' })
  })
  it('a words colour worked out per bar is said', () => {
    const def = door(v6('plotshape(close > open, "A", text="x", textcolor=close > open[1] ? color.red : color.blue)'))
    expect((def.meta.disclosures || []).map((n) => n.note).join()).toMatch(/`A` is drawn with this chart's default colour of its words/)
  })
  it('⛔ the document refuses a size, a character or a colour it cannot draw', () => {
    const def = door(v6('plotshape(close > open, "A", text="x", textcolor=color.white)'))
    expect(validateDefinition(def).ok).toBe(true)
    const bad = (more) => { const d = structuredClone(def); Object.assign(d.plots[0].marker, more); return JSON.stringify(validateDefinition(d)) }
    expect(bad({ pine: 'giant' })).toMatch(/marker\.pine/)
    expect(bad({ char: '' })).toMatch(/marker\.char/)
    expect(bad({ textColor: 'white' })).toMatch(/marker\.textColor/)
    expect(bad({ pine: undefined })).toMatch(/marker\.textColor/)
  })
})

describe('`force_overlay = true`: on the price chart, from a script with its own pane', () => {
  const src = v6('r = ta.rsi(close, 14)', 'up = r > 50', 'c = up ? color.green : color.red', 'm = ta.sma(close, 10)', 'plot(r, "A", c)',
    'p1 = plot(m, "B", c, force_overlay=true)', 'p2 = plot(m * 2, "C", color.blue, force_overlay=true)', 'fill(p1, p2, up ? color.new(color.red, 80) : color.new(color.blue, 80))',
    'plotshape(up, "D", force_overlay=true)', 'bgcolor(up ? color.new(color.red, 80) : na, force_overlay=true)', 'bgcolor(up ? na : color.new(color.red, 80))')
  it('each part is in its own pane, and so is every column it reads', () => {
    const def = door(src)
    const by = Object.fromEntries(def.plots.map((p) => [p.label, p]))
    expect(['A', 'B', 'C', 'D'].map((k) => by[k].pane)).toEqual([undefined, 'price', 'price', 'price'])
    const paneOf = Object.fromEntries(def.plots.map((p) => [p.key, p.pane]))
    const col = (x) => String(x.colorMode).replace('column:', '')
    expect(paneOf[col(by.A)]).toBeUndefined(); expect(paneOf[col(by.B)]).toBe('price')
    const banded = def.plots.find((p) => p.fill)
    expect(banded.pane).toBe('price'); expect(paneOf[banded.fill.with]).toBe('price')
    expect(def.paints.map((p) => [p.pane, paneOf[col(p)]])).toEqual([['price', 'price'], [undefined, undefined]])
    expect(validateDefinition(def).ok).toBe(true)
  })
  it('in a script that is on the price chart already it asks for nothing', () => {
    expect(rowsOf(src.replace('"t"', '"t", overlay=true')).every((p) => p.pane === undefined)).toBe(true)
    expect(rowsOf(src.replaceAll('force_overlay=true', 'force_overlay=false')).every((p) => p.pane === undefined)).toBe(true)
  })
  it('a setting that decides it is read', () => {
    expect(rowsOf(v6('on = input.bool(true)', 'plot(close, "A", force_overlay=on)', 'plot(1, "B")'))[0].pane).toBe('price')
  })
})

describe("`plotarrow`: TradingView's arrows (hist-check-468 to 470)", () => {
  const arrow = { down: '#0000FF', min: 5, max: 100 }
  const column = [10, -10, 5, -2, 1, -0.1, 0, NaN]
  const marks = markersFor({ column, times: column.map((_, i) => i), marker: { shape: 'arrowUp', position: 'belowBar', arrow }, color: '#FF00FF' })
  it("up under the bar above zero, down over it below; its length is its share of the script's largest value", () => {
    expect(marks.map((m) => [m.time, m.shape, m.position, m.color, Math.round(m.arrowPx)])).toEqual([
      [0, 'pineArrowUp', 'belowBar', '#FF00FF', 100], [1, 'pineArrowDown', 'aboveBar', '#0000FF', 100], [2, 'pineArrowUp', 'belowBar', '#FF00FF', 53],
      [3, 'pineArrowDown', 'aboveBar', '#0000FF', 24], [4, 'pineArrowUp', 'belowBar', '#FF00FF', 15], [5, 'pineArrowDown', 'aboveBar', '#0000FF', 6]])
  })
  it('a block arrow as wide as its bar, 3 px off it, outlined at half its brightness', () => {
    for (const [sp, wide] of [[12, 11], [20, 19], [40, 39]]) {
      const c = canvas()
      paintGlyphMarkers(c.ctx, [marks[0]], view({ barSpacing: sp }))
      const [x0, y0, x1, y1] = c.box()
      expect([x1 - x0, y0, y1]).toEqual([wide, 303, 403])
      expect(c.ctx.strokeStyle).toBe('#800080')
    }
    const c = canvas()
    paintGlyphMarkers(c.ctx, [marks[1]], view({ barSpacing: 12 }))
    expect([c.box()[1], c.box()[3]]).toEqual([97, 197])
  })
  it('its colours: lime and red where the script names none, 35 see-through on v4, its own `transp` and heights', () => {
    const arrowOf = (src) => { const r = rowsOf(src)[0]; return [r.color, r.marker.arrow] }
    expect(arrowOf(v6('plotarrow(close - open)'))).toEqual(['#00FF00', { down: '#FF0000', min: 5, max: 100 }])
    expect(arrowOf('//@version=4\nstudy("t")\nplotarrow(close - open)')).toEqual(['#00FF00A6', { down: '#FF0000A6', min: 5, max: 100 }])
    expect(arrowOf('//@version=4\nstudy("t")\nplotarrow(close - open, "A", color.blue, color.orange, 40, 0, 10, 40)')).toEqual(['#2196F399', { down: '#FF980099', min: 10, max: 40 }])
    expect(arrowOf(v6('plotarrow(close - open, "A", color.new(color.blue, 60), color.orange, 0, 10, 40)'))).toEqual(['#2962FF66', { down: '#FF9800', min: 10, max: 40 }])
  })
  it('on the price chart where it asks for it (and by the run: `plotarrowWithheld.test.js`)', () => {
    expect(rowsOf(v6('plot(close)', 'plotarrow(close - open, "A", force_overlay=true)')).find((p) => p.label === 'A').pane).toBe('price')
  })
  it('⛔ the document refuses an arrow with no colour under zero and no column to measure against', () => {
    const def = door(v6('plotarrow(close - open)'))
    expect(validateDefinition(def).ok).toBe(true)
    const d = structuredClone(def); delete d.plots[0].marker.arrow.down
    expect(JSON.stringify(validateDefinition(d))).toMatch(/marker\.arrow/)
  })
})
