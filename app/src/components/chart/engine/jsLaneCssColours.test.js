// ⭐⭐ (2026-12-19, Deepvue gap census OUT-46, OUT-27, OUT-02) what a pasted Deepvue program writes, read as it means:
// rgba()/rgb() and common names are the hex they mean (the first rgba stopped the whole run), a fill returning { color }
// on a bar is that colour (refused), and a dash pattern [on, off] is drawn dotted or dashed (drawn solid).
import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
let Q
beforeAll(async () => { Q = await loadSandbox() })
const run = (outputs, body) => runScript(Q, `indicator({ pane: 'price', outputs: { ${outputs} }, compute(bar) { ${body} } })`, { bars: BARS })
// the packed word 0xTTBBGGRR (TT = 255 - opacity), as prelude __pack writes it
const pack = (hex) => { const n = (i) => parseInt(hex.slice(i, i + 2), 16); return (hex.length === 9 ? 255 - n(7) : 0) * 16777216 + n(5) * 65536 + n(3) * 256 + n(1) }

describe('CSS colours in a script', () => {
  it('⭐⭐ THE CASE (the owner\'s cloud): an rgba fill colour is its #RRGGBBAA', () => {
    const r = run(`a: { type: 'line' }, b: { type: 'line' }, f: { type: 'fill', between: ['a', 'b'], color: 'rgba(234,179,8,0.15)' }`,
      `return { a: bar.close, b: bar.close * 1.05 }`)
    expect(r.meta.outputs.f.color).toBe('#EAB30826')
  })
  it('rgb(), a percent alpha and common names read too; opaque rgba drops its alpha', () => {
    const r = run(`a: { type: 'line', color: 'rgb(38,166,154)' }, b: { type: 'line', color: 'orange' },
      c: { type: 'line', color: 'rgba(0,0,255,40%)' }, d: { type: 'line', color: 'rgba(255,255,255,1)' },
      f: { type: 'fill', between: ['a', 'b'], color: 'white' }`, `return { a: bar.close, b: bar.open, c: bar.high, d: bar.low }`)
    expect(r.meta.outputs.f.color).toBe('#FFFFFF')
  })
  it('a fill returning { color } on a bar paints that colour, and an rgba string there too', () => {
    const r = run(`a: { type: 'line' }, b: { type: 'line' }, f: { type: 'fill', between: ['a', 'b'], color: '#000000' }`,
      `return { a: bar.close, b: bar.close * 1.05, f: bar.index % 2 ? { color: 'rgba(234,179,8,0.4)' } : '#FF000080' }`)
    const col = r.columns.f__color
    expect(col[1]).toBe(pack('#EAB30866'))
    expect(col[2]).toBe(pack('#FF000080'))
  })
  it('⛔ CONTROL: a word that is no colour, and an rgba out of range, still stop the run by name', () => {
    expect(() => run(`a: { type: 'line' }, b: { type: 'line' }, f: { type: 'fill', between: ['a', 'b'], color: 'reddish' }`, `return { a: 1, b: 2 }`)).toThrow(/not a colour/)
    expect(() => run(`a: { type: 'line' }, b: { type: 'line' }, f: { type: 'fill', between: ['a', 'b'], color: 'rgba(300,0,0,0.5)' }`, `return { a: 1, b: 2 }`)).toThrow(/not a colour/)
  })
})

describe('a dash pattern', () => {
  it('[4, 5] draws dashed and [1, 3] dotted; a named style still wins', () => {
    const r = run(`a: { type: 'line', dash: [4, 5] }, b: { type: 'line', dash: [1, 3] }, c: { type: 'line', dash: [4, 5], style: 'dotted' }`,
      `return { a: bar.close, b: bar.open, c: bar.high }`)
    expect(r.meta.outputs.a.lineStyle).toBe('dashed')
    expect(r.meta.outputs.b.lineStyle).toBe('dotted')
    expect(r.meta.outputs.c.lineStyle).toBe('dotted')
  })
  it('⛔ CONTROL: no dash, or one that is not a pattern, stays solid', () => {
    const r = run(`a: { type: 'line' }, b: { type: 'line', dash: 'long' }`, `return { a: bar.close, b: bar.open }`)
    expect(r.meta.outputs.a.lineStyle).toBeUndefined()
    expect(r.meta.outputs.b.lineStyle).toBeUndefined()
  })
})
