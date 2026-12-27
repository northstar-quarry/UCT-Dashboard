// Engine 152: a Pine script's labels, arrowheads, boxes and tables, held to the numbers TradingView's own canvas calls gave
// (NYSE:RDDT 1D, 2026-12-24: `hist-check-502`, `-508` to `-515`). Text here is 0.5 px wide a character for every px of its size.
import { describe, it, expect } from 'vitest'
import { paintObjects, layoutTables } from '../objectCanvas.js'
import { isPineLook, pineLabelSize, pineTextPx, onPixel } from '../pineDrawings.js'
import { autoTextSize, layoutBoxText, wrapLines, PINE_FONT } from '../boxText.js'
import { toRenderState } from '../objectRenderState.js'
import { renderTables } from '../objectTableDom.js'

function canvas() {
  const calls = []
  let path = []
  const st = { font: '10px x', lineWidth: 1, fillStyle: '#000', strokeStyle: '#000', textAlign: 'left', textBaseline: 'alphabetic', dash: [] }
  const px = () => Number(/([\d.]+)px/.exec(st.font)[1])
  const ctx = { save() {}, restore() {}, setTransform() {}, clearRect() {}, clip() { calls.push(['clip', path]) },
    setLineDash(d) { st.dash = d }, measureText: (t) => ({ width: String(t).length * px() * 0.5 }),
    beginPath() { path = [] }, closePath() { path.push('Z') },
    moveTo(x, y) { path.push(['M', x, y]) }, lineTo(x, y) { path.push(['L', x, y]) }, rect(x, y, w, h) { path.push(['R', x, y, w, h]) },
    arc(x, y, r) { path.push(['A', x, y, r]) }, arcTo(...a) { path.push(['T', ...a]) }, bezierCurveTo(...a) { path.push(['B', ...a]) },
    fill() { calls.push(['fill', st.fillStyle, path]) }, stroke() { calls.push(['stroke', st.strokeStyle, st.lineWidth, path]) },
    fillRect(...a) { calls.push(['fillRect', st.fillStyle, ...a]) }, strokeRect(...a) { calls.push(['strokeRect', st.lineWidth, ...a]) },
    fillText(t, x, y) { calls.push(['text', t, x, y, px(), st.font, st.textAlign]) }, strokeText() {} }
  for (const k of ['font', 'lineWidth', 'fillStyle', 'strokeStyle', 'textAlign', 'textBaseline']) Object.defineProperty(ctx, k, { get: () => st[k], set: (v) => { st[k] = v } })
  return { ctx, calls }
}
/** Bars 14 px apart, a price is its own y. */
const paint = (state, extra = {}) => {
  const { ctx, calls } = canvas()
  const out = paintObjects(ctx, { lines: [], labels: [], boxes: [], fills: [], tables: [], frame: { n: 50, first: 0, second: 1, prev: 48, last: 49 }, pine: true, ...state },
    { timeToX: (t) => t * 14 + 7.97, priceToY: (p) => p, width: 800, height: 600, ...extra })
  return { calls, out }
}
const label = (o) => ({ id: 'a', x: 10, y: 200, yloc: 'price', text: 'Hg', style: 'label_down', color: '#0bc', textcolor: '#111', size: 'normal', ...o })
const bodyOf = (calls) => calls.find((c) => c[0] === 'fill')[2]
const span = (path) => {
  const xs = [], ys = []
  for (const p of path) if (p !== 'Z') { xs.push(p[1]); ys.push(p[2]) }
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
}

describe("which documents have TradingView's look", () => {
  it('a Pine script by either lane; ⛔ never a script written for this chart, a formula, or one of ours', () => {
    expect(isPineLook({ compute: { kind: 'runtime' } })).toBe(true)
    expect(isPineLook({ compute: { kind: 'ast' }, meta: { recurrenceOrigin: 'pine' } })).toBe(true)
    for (const def of [null, {}, { compute: { kind: 'ast' } }, { compute: { kind: 'script' }, meta: { recurrenceOrigin: 'pine' } }, { compute: { kind: 'native' } }]) expect(isPineLook(def)).toBe(false)
  })
  it('the render state carries it only where it was said', () => {
    expect(toRenderState([], { bars: [], pineLook: true }).pine).toBe(true)
    expect('pine' in toRenderState([], { bars: [] })).toBe(false)
  })
})

describe('a label', () => {
  it("⭐ every size's body and pointer are TradingView's (`hist-check-515`)", () => {
    const want = { 6: [4, 11], 7: [5, 14], 8: [5, 15], 9: [6, 18], 10: [7, 19], 11: [7, 22], 12: [8, 24], 13: [9, 27], 14: [9, 28], 16: [11, 32], 18: [12, 37], 24: [16, 50], 36: [24, 76] }
    for (const [px, [pointer, bodyH]] of Object.entries(want)) expect([px, pineLabelSize(Number(px)).pointer, pineLabelSize(Number(px)).bodyH]).toEqual([px, pointer, bodyH])
    expect([6, 7, 8, 9, 10, 11, 12, 13].map((n) => pineLabelSize(n).pitch)).toEqual([7, 8, 9, 11, 12, 13, 14, 15])
    expect(['tiny', 'small', 'normal', 'large', 'huge'].map((w) => pineLabelSize(w).bodyH)).toEqual([14, 18, 24, 37, 50])
  })
  it("⭐ `size.auto` follows the bars: 0.24 of a bar's width, by its word or by 0; an absent size is `normal`", () => {
    expect([4, 14, 20, 40].map((w) => Number(pineLabelSize('auto', w).px.toFixed(2)))).toEqual([0.96, 3.36, 4.8, 9.6])
    expect(pineLabelSize(0, 14).px).toBe(pineLabelSize('auto', 14).px)
    expect(pineLabelSize(undefined, 14).px).toBe(12)
    expect(paint({ labels: [label({ size: 'auto' })] }).calls.find((c) => c[0] === 'text')[4]).toBeCloseTo(3.36, 5)
  })
  it('one path, body and pointer: its tip on the anchor, its words and a pointer\'s length either side, filled and stroked a pixel', () => {
    const { calls } = paint({ labels: [label({})] })
    // the anchor is at 147.97: the tip on 148.5; "Hg" is 12 px wide, so 2 * (6 + 8) across; 24 tall above a pointer of 8
    expect(span(bodyOf(calls))).toEqual({ x0: 134.5, x1: 162.5, y0: 168.5, y1: 200.5 })
    expect(bodyOf(calls)).toContainEqual(['L', 148.5, 200.5])
    expect(calls.find((c) => c[0] === 'stroke').slice(1, 3)).toEqual(['#0bc', 1])
    expect(calls.find((c) => c[0] === 'text')).toEqual(['text', 'Hg', 148.5, 174, 12, `12px ${PINE_FONT}`, 'center'])
  })
  it('a pointer to the side is as long as one up or down; one to a corner is half the font across and down', () => {
    const at = (style) => span(bodyOf(paint({ labels: [label({ style })] }).calls))
    expect(at('label_left')).toEqual({ x0: 148.5, x1: 184.5, y0: 188.5, y1: 212.5 })
    expect(at('label_right')).toEqual({ x0: 112.5, x1: 148.5, y0: 188.5, y1: 212.5 })
    expect(at('label_up')).toEqual({ x0: 134.5, x1: 162.5, y0: 200.5, y1: 232.5 })
    expect(at('label_center')).toEqual({ x0: 134.5, x1: 162.5, y0: 188.5, y1: 212.5 })
    const low = bodyOf(paint({ labels: [label({ style: 'label_lower_left' })] }).calls)
    expect(span(low)).toEqual({ x0: 148.5, x1: 182.5, y0: 170.5, y1: 200.5 })
    for (const p of [['L', 154.5, 194.5], ['L', 148.5, 200.5], ['L', 154.5, 188.5]]) expect(low).toContainEqual(p)
    const up = bodyOf(paint({ labels: [label({ style: 'label_upper_right' })] }).calls)
    for (const p of [['L', 142.5, 206.5], ['L', 148.5, 200.5], ['L', 142.5, 212.5]]) expect(up).toContainEqual(p)
  })
  it('with no words it is a tag two pointers wide, square where the pointer meets it', () => {
    expect(span(bodyOf(paint({ labels: [label({ text: '' })] }).calls))).toEqual({ x0: 140.5, x1: 156.5, y0: 180.5, y1: 200.5 })
    expect(bodyOf(paint({ labels: [label({ text: '' })] }).calls).filter((p) => p[0] === 'T')).toHaveLength(2)
  })
  it('its lines stand a pitch apart; its words keep to the side they were asked to', () => {
    const { calls } = paint({ labels: [label({ text: 'a\nbbbb', textalign: 'left' })] })
    expect(calls.filter((c) => c[0] === 'text').map((c) => c.slice(1, 4))).toEqual([['a', 136.5, 160 + 0], ['bbbb', 136.5, 174]])
  })
  it('`font.family_monospace` is the browser\'s own', () => {
    expect(paint({ labels: [label({ text_font_family: 'monospace' })] }).calls.find((c) => c[0] === 'text')[5]).toBe('12px monospace')
  })
  it('a glyph is as large as TradingView\'s at every size: a cross 30 by 25, an arrow 25 tall on a 4 px shaft, a circle 1.25 of the font', () => {
    const glyph = (o) => paint({ labels: [label({ text: '', ...o })] }).calls
    expect(span(glyph({ style: 'cross' }).find((c) => c[0] === 'stroke')[3])).toEqual({ x0: 132.97, x1: 162.97, y0: 187.5, y1: 212.5 })
    expect(glyph({ style: 'xcross' }).find((c) => c[0] === 'stroke')[2]).toBe(2)
    const up = span(glyph({ style: 'arrowup', size: 'huge' }).find((c) => c[0] === 'fill')[2])
    expect([up.x1 - up.x0, up.y1 - up.y0]).toEqual([8, 50])
    expect(glyph({ style: 'circle', size: 36 }).find((c) => c[0] === 'fill')[2][0][3]).toBe(45)
    expect(bodyOf(glyph({ style: 'flag' })).filter((p) => p[0] === 'B')).toHaveLength(2)
  })
  it('`yloc.abovebar` is the whole label above its bar, though it points up', () => {
    const { calls } = paint({ labels: [label({ style: 'label_up', y: null, yloc: 'abovebar', at: 300 })] })
    expect(span(bodyOf(calls)).y1).toBeLessThanOrEqual(300)
  })
  it('⛔ CONTROL: without the mark a label is drawn as it was', () => {
    const { calls } = paint({ pine: undefined, labels: [label({})] })
    expect(calls.some((c) => c[0] === 'fillRect')).toBe(true)
    expect(calls.find((c) => c[0] === 'text')[5]).toContain('Segoe UI')
  })
})

describe('lines, boxes and their order', () => {
  const line = (o) => ({ id: 'l', x1: 0, y1: 100, x2: 20, y2: 100, bx1: 0, bx2: 20, color: '#f00', width: 1, style: 'solid', extend: 'none', ...o })
  const box = (o) => ({ id: 'b', left: 5, right: 15, top: 150, bottom: 50, color: '#0f0', bgcolor: '#0f0', border_color: '#00f', border_width: 1, border_style: 'solid', extend: 'none', ...o })
  it('⭐ bottom to top: fills, lines, polylines, boxes, labels (`hist-check-504`, `-513`)', () => {
    const { calls } = paint({ lines: [line({}), line({ id: 'm', y1: 120, y2: 120 })], fills: [{ id: 'f', a: 'l', b: 'm', color: '#fill' }], boxes: [box({})], labels: [label({ text: '' })],
      polylines: [{ id: 'p', points: [{ x: 0, y: 10 }, { x: 5, y: 20 }], line_color: '#poly', line_width: 1 }] })
    const seen = calls.map((c) => (c[0] === 'stroke' || c[0] === 'fill' || c[0] === 'fillRect' ? c[1] : null)).filter(Boolean)
    expect([...new Set(seen)]).toEqual(['#fill', '#f00', '#poly', '#0f0', '#0bc'])
  })
  it('a stroke stands on whole pixels, and a box fill covers its last pixel and its border', () => {
    expect([[165.2, 1], [165.2, 2], [165.7, 3]].map(([v, w]) => onPixel(v, w))).toEqual([165.5, 165, 166.5])
    const { calls } = paint({ boxes: [box({ border_width: 3 })] })
    expect(calls.find((c) => c[0] === 'fillRect').slice(2)).toEqual([77, 49, 143, 103])
    expect(calls.find((c) => c[0] === 'strokeRect')).toEqual(['strokeRect', 3, 78.5, 50.5, 140, 100])
  })
  it('an arrow is two open arms, five line widths long and never more than 0.35 of the line', () => {
    const arms = (o) => paint({ lines: [line({ style: 'arrow_right', ...o })] }).calls.filter((c) => c[0] === 'stroke')[1][3]
    expect(arms({ width: 2 })[0]).toEqual(['M', 278, 110])
    expect(arms({ width: 2, x2: 1 })[0][1]).toBeCloseTo(22 - 0.35 * 14, 5)
    expect(paint({ lines: [line({ style: 'arrow_both' })] }).calls.filter((c) => c[0] === 'stroke')).toHaveLength(3)
  })
})

describe("a box's words", () => {
  it("⭐ `size.auto` is the largest size that fits, across and down", () => {
    // one line: 8 letters at 0.5 = 4 px wide for every px of size
    expect(autoTextSize(4, 1, 100, 400)).toBe(23)
    expect(autoTextSize(4, 1, 1000, 50)).toBe(32)
    expect(autoTextSize(4, 3, 1000, 50)).toBe(13)
    expect(autoTextSize(4, 1, 2, 2)).toBe(1)
  })
  it('breaks at a space, keeps it where it fits, and cuts a word longer than the box', () => {
    const w = (t) => t.length * 10
    expect(wrapLines('one two three', 70, w)).toEqual(['one two', 'three'])
    expect(wrapLines('one two three', 80, w)).toEqual(['one two ', 'three'])
    expect(wrapLines('Unbreakable and', 80, w)).toEqual(['Unbreaka', 'ble and'])
    expect(wrapLines('a\nb', 80, w)).toEqual(['a', 'b'])
  })
  it('is wrapped and cut at the box only when asked, and never at `size.auto`', () => {
    const at = (o) => layoutBoxText({ text: 'aa bb cc', left: 0, right: 40, top: 0, bottom: 100, setSize: () => {}, measure: (t) => t.length * 7, size: 14, ...o })
    expect(at({ wrap: 'auto' })).toMatchObject({ clip: true, lines: ['aa bb', 'cc'].map((s, i) => (i ? s : expect.stringMatching(/^aa bb ?$/))) })
    expect(at({})).toMatchObject({ clip: false, lines: ['aa bb cc'], px: 14 })
    expect(at({ wrap: 'auto', size: null }).clip).toBe(false)
    expect(at({ halign: 'left', valign: 'top', border: 4 })).toMatchObject({ x: 7, align: 'left' })
    expect(at({ text: 'a\nb', valign: 'middle' }).ys.map((y, i, a) => (i ? y - a[0] : 0))).toEqual([0, 14])
  })
  it('a number is that many pixels, 0 is `size.auto`', () => {
    expect([11, 'small', 0, 'auto', undefined].map(pineTextPx)).toEqual([11, 10, null, null, null])
  })
})

describe('a table', () => {
  const cell = (col, row, o = {}) => ({ props: { text: 'Hg', ...o }, col, row })
  const build = (props, cells) => {
    const state = toRenderState([{ family: 'table', id: 't', createdBar: 0, props: { position: 'top_left', columns: 5, rows: 5, ...props }, cells }], { bars: [], pineLook: true })
    const root = document.createElement('div')
    const said = renderTables(root, layoutTables(state), document)
    return { root, said, tds: [...root.querySelectorAll('td')] }
  }
  it('⭐ a cell is a line of its font, a third of it round the words, and the border more', () => {
    const [a] = build({ border_width: 1, border_color: '#f00' }, [cell(0, 0), cell(1, 0)]).tds
    expect([a.style.fontSize || /(\d+)px/.exec(a.style.font)[0], a.style.lineHeight]).toEqual(['14px', '14px'])
    expect(a.style.padding.split(' ')[0]).toBe('6px')           // 5 above and below, and 1: 26 tall
    const [b] = build({}, [cell(0, 0, { text: 'a\nb', text_size: 20 })]).tds
    expect(b.style.padding.split(' ')[0]).toBe('7px')           // 40 and 13.3: 54 tall
  })
  it('⭐ the border runs between cells only, over empty addresses too; the frame is outside them', () => {
    const { root, tds } = build({ border_width: 2, border_color: '#f00', frame_width: 6, frame_color: '#0a0' }, [cell(0, 0), cell(1, 1)])
    expect(tds.map((t) => [t.style.borderRightWidth, t.style.borderBottomWidth])).toEqual([['2px', '2px'], ['0px', '2px'], ['2px', '0px'], ['0px', '0px']])
    expect(root.querySelector('table').style.outline).toMatch(/6px/)
    expect(root.querySelector('table').style.left).toBe('10px')
  })
  it('a width with no colour keeps its room', () => {
    expect(build({ border_width: 3 }, [cell(0, 0), cell(1, 0)]).tds[0].style.borderRight).toMatch(/3px solid transparent/)
  })
  it('⭐ a cell written with no words has its room; a row or a column nothing was written in is not there', () => {
    const { tds, root } = build({}, [cell(0, 0, { text: '' }), cell(3, 2)])
    expect(root.querySelectorAll('tr')).toHaveLength(2)
    expect(tds).toHaveLength(4)
    expect(tds[0].style.minWidth).toBe('20px')
    expect(tds[0].getAttribute('data-uct-cell')).toBe('empty')
  })
  it('`width` and `height` are per cent of the pane, and its words are cut there by their own alignment', () => {
    const [td] = build({}, [cell(0, 0, { width: 10, height: 5, text_halign: 'right' })]).tds
    expect([td.getAttribute('data-uct-cell-width'), td.getAttribute('data-uct-cell-height'), td.textContent]).toEqual(['10', '5', 'Hg'])
    expect(td.firstChild.style.alignItems).toBe('flex-end')
    expect(td.firstChild.style.overflow).toBe('hidden')
  })
  it('a merged cell spans the rows and columns that are there', () => {
    const { tds } = build({}, [cell(0, 0, { colspan: 4 }), cell(0, 1), cell(3, 1)])
    expect(tds[0].colSpan).toBe(2)
  })
})
