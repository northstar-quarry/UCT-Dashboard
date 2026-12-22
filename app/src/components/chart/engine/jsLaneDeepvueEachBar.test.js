// ⭐ (2026-12-22, the 5 minute scorecard) WHAT THE DEEPVUE LAYER DOES ON EVERY BAR (prelude.js `deepvue`, `planOf`): it is listed once
// a run now, where each bar walked every output. These hold each thing on that list to an answer worked out here from the
// bars, bar by bar. ⛔ `bar.prev` of the program's own output is one of them: a shortcut that kept no history for a program
// "whose text does not say prev" dropped it for every pasted script (the layer is handed a wrapper, never the text), and no
// other test was red.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { objectHexToPacked } from './runtime/colours.js'

const BARS = Array.from({ length: 40 }, (_, i) => { const c = 100 + (i % 7) * 2 - (i % 3); return { t: 1700006400 + i * 86400, o: c - 1, h: c + 2, l: c - 3, c, v: 1000 + i } })
let Q
beforeAll(async () => { Q = await loadSandbox() })
const run = (outputs, compute, { params = '{}', top = '' } = {}) => runScript(Q, `var __dvH = { name: "Each bar", pane: "price", timeframes: [], symbols: [], reqs: {  } };
${top}
globalThis.__dvDef = { name: 'Each bar', panel: 'overlay', params: ${params}, outputs: ${outputs}, compute(bar) { const p = bar.params, i = bar.index; ${compute} } };
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));`, { bars: BARS })
const list = (c) => Array.from(c, (v) => (v === undefined || v === null || Number.isNaN(v) ? null : v))
const col = (r, k) => list(r.columns[k])
const want = (f) => BARS.map((b, i) => f(b, i))
const ink = (hex) => objectHexToPacked(hex)

describe('each bar of a pasted Deepvue program', () => {
  it('⭐⭐ bar.prev reads the program\'s OWN returned values, as it returned them, before a mark or a colour is made of them', () => {
    const r = run(`{ run: { type: 'line' }, mk: { type: 'marker', location: 'below_bar' }, back: { type: 'line' }, two: { type: 'line' }, helper: { type: 'line' }, never: { type: 'line' }, px: { type: 'line' } }`,
      `const last = bar.prev('run'), n = (last === null ? 0 : last) + 1;
       return { run: n, run_color: '#FF0000', mk: i % 4 === 0 ? bar.low : null, back: bar.prev('mk', 4), two: bar.prev('run', 2), helper: ownBefore(bar), never: bar.prev('nothing'), px: bar.prev('close', 3) }`,
      { top: `function ownBefore(b) { return b.prev('run', 1); }` })
    expect(col(r, 'run')).toEqual(want((_b, i) => i + 1))
    expect(col(r, 'back')).toEqual(want((_b, i) => (i >= 4 && i % 4 === 0 ? BARS[i - 4].l : null)))
    expect(col(r, 'two')).toEqual(want((_b, i) => (i >= 2 ? i - 1 : null)))
    expect(col(r, 'helper')).toEqual(want((_b, i) => (i >= 1 ? i : null)))
    expect(col(r, 'never')).toEqual(want(() => null))
    expect(col(r, 'px')).toEqual(want((_b, i) => (i >= 3 ? BARS[i - 3].c : null)))
  })
  it('bar.prev keeps its bars when a program returns one object it keeps, and when an output is returned on some bars only', () => {
    const r = run(`{ a: { type: 'line' }, b: { type: 'line' }, s: { type: 'line' }, was: { type: 'line' } }`,
      `held.a = i * 2; held.b = bar.prev('a', 3); held.was = bar.prev('s', 1); if (i % 5 === 0) held.s = i; else delete held.s; return held`, { top: 'var held = {};' })
    expect(col(r, 'b')).toEqual(want((_b, i) => (i >= 3 ? (i - 3) * 2 : null)))
    expect(col(r, 's')).toEqual(want((_b, i) => (i % 5 === 0 ? i : null)))
    expect(col(r, 'was')).toEqual(want((_b, i) => (i % 5 === 1 ? i - 1 : null)))
  })
  it('a line in its declared colour, in a colour of its own on some bars, and no value where it returns none', () => {
    const r = run(`{ ln: { type: 'line', color: '#112233' }, pal: { type: 'histogram', colors: { up: '#00FF00', down: '#FF0000' } }, st: { type: 'stepline', color: '#445566' } }`,
      `return { ln: i % 6 === 5 ? NaN : i, ln_color: i % 3 === 1 ? '#ABCDEF' : undefined, pal: i, pal_color: i % 2 ? 'down' : 'up', st: i % 4 === 3 ? undefined : -i }`)
    expect(col(r, 'ln')).toEqual(want((_b, i) => (i % 6 === 5 ? null : i)))
    expect(col(r, 'ln__color')).toEqual(want((_b, i) => ink(i % 3 === 1 ? '#ABCDEF' : '#112233')))
    expect(col(r, 'pal__color')).toEqual(want((_b, i) => ink(i % 2 ? '#FF0000' : '#00FF00')))
    expect(col(r, 'st').map((v) => (v === 0 ? 0 : v))).toEqual(want((_b, i) => (i % 4 === 3 ? null : i === 0 ? 0 : -i)))
    expect(col(r, 'st__color')).toEqual(want(() => ink('#445566')))
  })
  it('marks: a number or true shows one, null hides it; at an absolute place the number is its price', () => {
    const r = run(`{ up: { type: 'marker', location: 'below_bar', color: '#00FF00' }, at: { type: 'marker', location: 'absolute', color: '#0000FF' } }`,
      `return { up: i % 4 === 0 ? bar.low : i % 4 === 1 ? true : i % 4 === 2 ? false : null, at: i % 3 === 0 ? bar.high + 1 : null }`)
    expect(col(r, 'up').map((v) => v || 0)).toEqual(want((_b, i) => (i % 4 < 2 ? 1 : 0)))
    expect(col(r, 'at')).toEqual(want((_b, i) => (i % 3 === 0 ? 1 : null)))
    expect(col(r, 'at__at')).toEqual(want((b, i) => (i % 3 === 0 ? b.h + 1 : null)))
  })
  it('candle colours by a palette key, by a colour, by their own _color, and none', () => {
    const r = run(`{ bc: { type: 'barcolor', colors: { hot: '#FF8800' } }, bd: { type: 'barcolor', color: '#010203' } }`,
      `return { bc: i % 3 === 0 ? 'hot' : i % 3 === 1 ? '#123456' : null, bd: null, bd_color: i % 2 ? '#654321' : null }`)
    expect(col(r, 'bc')).toEqual(want((_b, i) => (i % 3 === 2 ? null : ink(i % 3 ? '#123456' : '#FF8800'))))
    expect(col(r, 'bd')).toEqual(want((_b, i) => (i % 2 ? ink('#654321') : null)))
  })
  it('a background is shaded where its value is set, in its own _color when it gives one', () => {
    const r = run(`{ bg: { type: 'bgcolor', color: '#0A0B0C' } }`, `return i % 4 === 3 ? {} : { bg: i % 4 === 0 ? 1 : i % 4 === 1 ? 0 : true, bg_color: i % 4 === 2 ? '#334455' : undefined }`)
    expect(col(r, 'bg')).toEqual(want((_b, i) => (i % 4 === 0 ? ink('#0A0B0C') : i % 4 === 2 ? ink('#334455') : null)))
  })
  it('columns by sign, a two colour fill by which edge is above (a price of the chart as an edge too), and a fixed band', () => {
    const r = run(`{ hs: { type: 'columns', colorUp: '#00AA00', colorDown: '#AA0000' }, a: { type: 'line' }, fl: { type: 'fill', between: ['a', 'close'], colors: { above: '#00FF00', below: '#FF0000' } }, bd: { type: 'band', upper: 110, lower: 90, fillColor: '#777777' } }`,
      `return { hs: i % 2 ? 5 : -5, a: i % 5 === 4 ? null : bar.close + (i % 2 ? 1 : -1) }`)
    expect(col(r, 'hs__color')).toEqual(want((_b, i) => ink(i % 2 ? '#00AA00' : '#AA0000')))
    expect(col(r, 'fl__color')).toEqual(want((_b, i) => (i % 5 === 4 ? null : ink(i % 2 ? '#00FF00' : '#FF0000'))))
    expect([col(r, 'bdUpper'), col(r, 'bdLower')]).toEqual([want(() => 110), want(() => 90)])
  })
  it('a setting a program writes on one bar is that bar\'s alone; barstate says the first and the last bar', () => {
    const r = run(`{ len: { type: 'line' }, first: { type: 'line' }, last: { type: 'line' }, conf: { type: 'line' } }`,
      `const was = p.len; if (i === 3) p.len = 99; const s = bar.barstate; return { len: was, first: s.isfirst ? 1 : 0, last: s.islast ? 1 : 0, conf: s.isconfirmed && s.ishistory && !s.isrealtime ? 1 : 0 }`,
      { params: `{ len: { type: 'number', default: 14 } }` })
    expect(col(r, 'len')).toEqual(want(() => 14))
    expect(col(r, 'first')).toEqual(want((_b, i) => (i === 0 ? 1 : 0)))
    expect(col(r, 'last')).toEqual(want((_b, i) => (i === BARS.length - 1 ? 1 : 0)))
    expect(col(r, 'conf')).toEqual(want((_b, i) => (i === BARS.length - 1 ? 0 : 1)))
  })
  it('text by an output, a declared label, a declared table and a table it builds: each on its bar', () => {
    const r = run(`{ ch: { type: 'chars', location: 'abovebar', color: '#FFFFFF' }, lb: { type: 'label', color: '#222222' }, tb: { type: 'table', position: 'top_left' } }`,
      `if (bar.isLast) bar.table('own', 'top_right', 1, 1).cell(0, 0, 'mine'); return { ch: i === 7 ? 'H' : null, lb: i === 9 ? 'nine' : null, lb_y: bar.high, tb: bar.isLast ? [{ column: 0, row: 0, text: 'declared' }] : undefined }`)
    const of = (kind) => r.drawings.filter((o) => o.kind === kind)
    expect(of('label').map((o) => [o.at, o.props.text, o.props.y])).toEqual([[7, 'H', BARS[7].h], [9, 'nine', BARS[9].h]])
    expect(of('table').map((o) => [o.props.position, o.cells.map((c) => c.props.text)])).toEqual([['top_right', ['mine']], ['top_left', ['declared']]])
  })
  it('⛔ a declared colour that is no colour, and an object from an output that takes none, are still refused by name', () => {
    expect(() => run(`{ a: { type: 'line', color: 'nocolour' } }`, 'return { a: i }')).toThrow(/is not a colour/)
    expect(() => runScript(Q, `indicator({ outputs: { a: { type: 'line' } }, compute(bar) { return { a: bar.index < 5 ? bar.index : { value: 1, color: '#FF0000' } } } })`, { bars: BARS })).toThrow(/returned an object/)
  })
})
