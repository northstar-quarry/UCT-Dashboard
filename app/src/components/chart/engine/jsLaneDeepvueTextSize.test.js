// ⭐⭐ (2026-12-22, read off Deepvue's own charts) A PORTED DEEPVUE SCRIPT'S TEXT SIZE IS PIXELS. Seven sizes had a word of
// Pine's to be drawn as; every other number (8, 9, 11, 14, the ones the scripts write most) was drawn at `normal`: 12 px in a
// label, 14 in a table, and a `chars` output of 11 at 9.6. Deepvue draws the number: "658.52" is 29 px wide at 9 (script 23)
// and 36 at 11 (768); its body at 11 is 19 px tall and 12 px wider than its text. Through the sandbox, the render state and
// the canvas's own calls.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import * as registry from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { runtimeObjectsOf } from './runtime/runtimeObjects.js'
import { toRenderState } from './objectRenderState'
import { paintObjects, layoutTables, LABEL_GEOMETRY } from './objectCanvas'
import { fitsWholeLines } from './drawingAnchor.js'
import { renderTables } from './objectTableDom'
import './jsLane/install.js'

const BARS = Array.from({ length: 30 }, (_, i) => ({ t: 1700006400 + i * 86400, o: 100, h: 102, l: 98, c: 101, v: 1000 }))
const WORDS = { tiny: 7, small: 10, normal: 12, large: 18, huge: 24 }
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const deepvue = (compute, outputs = '{}', header = '') => `var __dvH = { name: "Sizes", pane: "price", timeframes: [], symbols: [], reqs: {  }${header} };
globalThis.__dvDef = { name: 'Sizes', panel: 'overlay', params: {}, outputs: ${outputs},
  compute(bar) { ${compute} } };
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));`
const own = (compute) => `indicator({ pane: 'price', outputs: { c: { type: 'value' } }, compute(bar) { if (bar.index === bar.count - 1) { ${compute} } return { c: bar.close } } })`

/** A script's render state, marked as the binder marks a port's (`fitsWholeLines`). */
const stateOf = (src) => {
  const r = runScript(Q, src, { bars: BARS })
  expect(r.error || null).toBeNull()
  const def = definitionFromScript({ source: src }, r.meta, { id: 'u_dvsize0001' })
  const s = toRenderState(runtimeObjectsOf(registry.computeFor(def, BARS, {}, { newestBarIsForming: false })).live, { bars: BARS, tablePanel: true })      // (the look the binder gives a script's tables)
  return fitsWholeLines(def) ? { ...s, ported: true } : s
}
/** Every canvas call and every font of one paint; a text is half its font's size wide a letter. */
const paint = (state) => {
  const calls = []; let font = ''
  const ctx = new Proxy({}, {
    get: (_, k) => (k === 'measureText' ? (t) => ({ width: t.length * parseFloat(/([\d.]+)px/.exec(font)[1]) / 2 }) : (...a) => { calls.push([k, ...a]) }),
    set: (_, k, v) => { if (k === 'font') font = v; calls.push([`=${k}`, v]); return true },
  })
  paintObjects(ctx, state, { timeToX: () => 300, priceToY: () => 300, width: 600, height: 600 })
  return calls
}
const pxOf = (calls) => calls.filter((c) => c[0] === '=font').map((c) => parseFloat(/([\d.]+)px/.exec(c[1])[1]))
const label = (size, more = "labelStyle: 'label_down', color: '#333333'", text = "'658.52'") => deepvue(`if (bar.isLast) bar.label(bar.index, 100, ${text}, { ${more}, size: ${size} }); return {}`)
const named = (size, style = 'label_up', text = 'S1') => ({ labels: [{ id: 1, x: 1, y: 1, bx: 0, text, style, color: '#333333', textcolor: '#ffffff', size }] })

describe("a ported label's number is its pixels, and its body goes with it", () => {
  it.each([7, 8, 9, 10, 11, 12, 13, 14, 16, 18, 24, 30])('%s', (size) => {
    const calls = paint(stateOf(label(size)))
    expect(pxOf(calls)).toEqual([size])
    const [, x, y, w, h] = calls.find((c) => c[0] === 'fillRect')
    // its body: 7 px under its point, the text's own width and 6 px either side, its size and 8 px tall
    expect([x, y, w, h]).toEqual([300 - w / 2, 307, 6 * (size / 2) + 12, size + 8])
    // its pointer: the tip on the point, 5 px either side at the body
    expect(calls.filter((c) => c[0] === 'moveTo' || c[0] === 'lineTo').map((c) => c.slice(1))).toEqual([[300, 300], [295, 307], [305, 307]])
  })
  it('beside its point, the pointer is as long and as wide', () => {
    const calls = paint(stateOf(label(11, "labelStyle: 'label_right', color: '#333333'")))
    expect(calls.filter((c) => c[0] === 'moveTo' || c[0] === 'lineTo').map((c) => c.slice(1))).toEqual([[300, 300], [307, 295], [307, 305]])
    expect(calls.find((c) => c[0] === 'fillRect')[1]).toBe(307)
  })
  it("a second line's pitch and a text's top lie on the line through the words' own", () => {
    const G = LABEL_GEOMETRY
    const tops = (size, text) => paint({ ...named(size, 'text_outline', text), ported: true }).filter((c) => c[0] === 'fillText').map((c) => c[3])
    const [a, b] = tops(11, 'a\nb')
    expect(b - a).toBeCloseTo((G.small.pitch + G.normal.pitch) / 2, 6)
    expect(tops(11, 'a')[0] - 300).toBeCloseTo((G.small.centredTop + G.normal.centredTop) / 2, 6)
    expect(tops(14, 'a')[0] - 300).toBeCloseTo(G.normal.centredTop + (G.large.centredTop - G.normal.centredTop) / 3, 6)
    expect(tops(30, 'a')[0] - 300).toBeCloseTo(2 * G.huge.centredTop - G.large.centredTop, 6)
  })
  it('a short text has its 6 px either side and no more', () => {
    expect(paint(stateOf(label(11, "labelStyle: 'label_down', color: '#333333'", "'5'"))).find((c) => c[0] === 'fillRect')[3]).toBe(5.5 + 12)
  })
  it('two at one point are set apart by the bodies drawn, and text cut by the pane comes in by its own height', () => {
    const bodies = (size) => {
      const one = named(size, 'label_left').labels[0]
      return paint({ ported: true, labelSpacing: true, labels: [one, { ...one, id: 2, text: 'S2' }] }).filter((c) => c[0] === 'fillRect' && c[3] > 2).map((c) => c[2])
    }
    const gap = (size) => Math.abs(bodies(size)[1] - bodies(size)[0])
    expect(gap(14) - gap(11)).toBeCloseTo(3, 6)
    const topOf = (size, at) => {
      const words = []
      const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 20 }) : (...a) => { if (k === 'fillText') words.push(a) }), set: () => true })
      const state = { ported: true, labelSpacing: true, labels: [{ ...named(size, 'label_center').labels[0], color: '#00000000' }] }
      paintObjects(ctx, state, { timeToX: () => 300, priceToY: () => at, width: 600, height: 600 })
      return words[0][2]
    }
    for (const size of [9, 30]) {
      expect(topOf(size, 1), `${size} at the top`).toBeCloseTo(topOf(12, 1), 6)
      expect(topOf(size, 599) + size, `${size} at the bottom`).toBeCloseTo(topOf(12, 599) + 12, 6)
    }
  })
  it('a word is the size it stands for, and a label that names none is 10 px (Deepvue 73)', () => {
    for (const [word, size] of Object.entries(WORDS)) expect(paint({ ...named(word), ported: true }), word).toEqual(paint({ ...named(size), ported: true }))
    const none = paint(stateOf(deepvue("if (bar.isLast) bar.label(bar.index, 100, 'S1', { labelStyle: 'label_right', color: '#2196F340' }); return {}")))
    expect(pxOf(none)).toEqual([10])
    expect(none.find((c) => c[0] === 'fillRect')[4]).toBe(18)
  })
  it("the chart's own script's number is its pixels too (2027-01-01), and a word's label is drawn as it was", () => {
    const was = pxOf(paint(stateOf(own("bar.label('a', bar.index, 100, 'S1', { color: '#333333', size: 11 })"))))
    expect(was).toEqual([11])
    expect(pxOf(paint(named(11)))).toEqual([11])
    for (const [word, size] of Object.entries(WORDS)) {
      const g = LABEL_GEOMETRY[word]
      for (const s of [word, size]) {
        const calls = paint(named(s))
        expect(pxOf(calls)).toEqual([g.px])
        expect(calls.find((c) => c[0] === 'fillRect').slice(2)).toEqual([300 + g.pointerV, Math.max(g.minW, g.px + g.padW), g.bodyH])
      }
    }
  })
})

describe("a ported script's `chars` output is drawn at its number", () => {
  const chars = (size, header) => deepvue("return bar.isLast ? { tag: '7X', tag_y: 100 } : {}", `{ tag: { type: 'chars', color: '#EAB308', location: 'absolute'${size === undefined ? '' : `, size: ${size}`} } }`, header)
  it('11 is 11, not the small it was rounded to', () => { expect(pxOf(paint(stateOf(chars(11))))).toEqual([11]) })
  it('a script saved with the rounded word in its declarations is drawn at its number too', () => {
    const saved = ', inputs: {}, outputs: {}, chars: { tag: { color: "#EAB308", size: "small", absolute: true, above: false } }'
    expect(pxOf(paint(stateOf(chars(11, saved))))).toEqual([11])
  })
  it('one that names no size is small, 10 px', () => { expect(pxOf(paint(stateOf(chars(undefined))))).toEqual([10]) })
})

describe("a ported table's number is its pixels", () => {
  const cellPx = (state) => {
    const root = document.createElement('div')
    renderTables(root, layoutTables(state), document)
    return root.querySelector('td').style.fontSize
  }
  const table = (size) => deepvue(`if (bar.isLast) bar.table('t', 'top_right', 1, 1, { textSize: ${size} }).cell(0, 0, 'ATR'); return {}`)
  it.each([7, 9, 11, 12, 13, 16, 40])('%s', (size) => { expect(cellPx(stateOf(table(size)))).toBe(`${size}px`) })
  it('one that names none is as it was', () => { expect(cellPx(stateOf(table('undefined')))).toBe('14px') })
  // (Deepvue 134's dates and 524's MA column name no alignment and are centred; 22's names are, beside numbers it puts right)
  it('a cell that names no alignment is centred, and one that does keeps it', () => {
    const cells = (src) => {
      const root = document.createElement('div')
      renderTables(root, layoutTables(stateOf(src)), document)
      return [...root.querySelectorAll('td')].map((td) => td.style.textAlign)
    }
    expect(cells(deepvue("if (bar.isLast) bar.table('t', 'top_right', 4, 1, {}).cell(0, 0, 'ATR').cell(1, 0, '35.47').cell(2, 0, 'a', { textAlign: 'left' }).cell(3, 0, 'b', { textAlign: 'right' }); return {}")))
      .toEqual(['center', 'center', 'left', 'right'])
    // CONTROL: the chart's own script's names stand left and its numbers right, as they did
    expect(cells(own("bar.table('t', 'top_right', [[{ text: 'ATR' }, { text: '35.47' }]])"))).toEqual(['left', 'right'])
  })
  it("the chart's own script's number is its pixels too (2027-01-01)", () => {
    expect(cellPx(stateOf(own("bar.table('t', 'top_right', [[{ text: 'ATR', size: 11 }]])")))).toBe('11px')
    expect(cellPx(stateOf(own("bar.table('t', 'top_right', [[{ text: 'ATR' }]])")))).toBe('14px')
  })
})
