// app/src/components/chart/engine/__tests__/levelTree.test.js
//
// ⭐⭐ ENGINE 153 — a level worked out from the member's settings (`engine/levelTree.js`): read from the script, carried on the
// document, worked out again for each chart's own settings, and moved by an edit of a formula parameter.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { enterMemberDoor } from './vendorHarness/ourSide.js'
import { resolvePlotForInstance } from '../pool'
import { plotHiddenAt, boundAtInputs } from '../knobBind'
import { hlineOrdinalOf } from '../hlineLevels.js'
import { interpret } from '../ast/interpret.js'
import { validateDefinition } from '../defSchema'
import { levelTreeProblem, withLevelTree } from '../levelTree.js'
import { applyParamEdit } from '../../builder/paramEdit'

const script = (body) => `//@version=5\nindicator("Zones")\n${body}\n`
const docOf = (body) => {
  const door = enterMemberDoor(script(body))
  expect(door.def, JSON.stringify(door.built && door.built.reason)).toBeTruthy()
  return door.def
}
const guide = (def, label) => def.plots.find((p) => p.style === 'hlines' && p.label === label)
const defaultsOf = (def) => Object.fromEntries((def.inputs || []).map((i) => [i.key, i.default]))
const levelAt = (def, label, inputs = {}) => {
  const p = guide(def, label)
  const at = { ...defaultsOf(def), ...inputs }
  return plotHiddenAt(p, def, at) ? 'hidden' : resolvePlotForInstance(p, at).levels[0]
}
const BARS = Array.from({ length: 3 }, (_, i) => ({ time: 1700000000 + i * 86400, open: 1, high: 2, low: 1, close: 2, volume: 5 }))
const edgeAt = (def, key, inputs = {}) => {
  const bound = boundAtInputs(def, { ...defaultsOf(def), ...inputs })
  return interpret(bound.compute.trees[key], BARS, { inputs: { ...defaultsOf(def), ...inputs } }).at(-1)
}
const undrawn = (def) => ((def.meta || {}).disclosures || []).filter((d) => /is not drawn/.test(d.note)).map((d) => d.note)

describe('a level made of settings and numbers', () => {
  const BODY = `len = input.int(14, "Length")
Up = input.float(70, "Upper zone")
_low = input.int(30, "Lower zone")
off = 2
plot(ta.rsi(close, len), "R")
hline(Up, "one")
hline(100 - Up, "mirror")
hline(-_low * 2 + off, "sum")
hline(1.5 + off, "fixed")`

  it('is drawn at its settings, and follows each of them', () => {
    const def = docOf(BODY)
    expect(undrawn(def)).toEqual([])
    expect(['one', 'mirror', 'sum', 'fixed'].map((l) => levelAt(def, l))).toEqual([70, 30, -58, 3.5])
    // the settings a level alone reads are the member's own, under the author's words
    const up = def.inputs.find((i) => i.label === 'Upper zone')
    const low = def.inputs.find((i) => i.label === 'Lower zone')
    expect([up.type, up.default, low.type, low.default]).toEqual(['float', 70, 'int', 30])
    expect([levelAt(def, 'one', { [up.key]: 80 }), levelAt(def, 'mirror', { [up.key]: 80 }), levelAt(def, 'sum', { [low.key]: 10 })])
      .toEqual([80, 20, -18])
    expect(validateDefinition(def).errors || []).toEqual([])
  })

  it('a setting the formulas read too is one control: the level moves with the plot, on a chart and in an edit', () => {
    const def = docOf(`len = input.int(14, "Length")\nplot(ta.sma(close, len) - close, "D")\nhline(len * 2, "twice")\nhline(len, "same")`)
    const [id] = Object.keys(def.compute.paramManifest)
    const spec = def.inputs.find((i) => i.fromParam === id)
    expect(def.inputs.filter((i) => i.label === 'Length')).toHaveLength(1)
    expect([levelAt(def, 'twice'), levelAt(def, 'twice', { [spec.key]: 20 }), levelAt(def, 'same', { [spec.key]: 20 })]).toEqual([28, 40, 20])
    const edited = applyParamEdit(def, id, 21)
    expect(edited.ok).toBe(true)
    expect(guide(edited.definition, 'twice').levels).toEqual([42])
    expect(guide(edited.definition, 'same').levels).toEqual([21])
  })

  it('what is neither is named, never guessed: a price from the bars, another function of a setting', () => {
    const def = docOf(`len = input.int(14, "Length")\nplot(close - open, "D")\nhline(math.sqrt(len), "root")\nhline(50, "mid")`)
    expect(guide(def, 'root')).toBeUndefined()
    expect(undrawn(def)).toHaveLength(1)
    expect(levelAt(def, 'mid')).toBe(50)
  })
})

describe('a level that is `na` while a setting says so', () => {
  const BODY = `show = input.bool(true, "Show")
mode = input.string("Index", "Mode", options = ["Index", "Sum"])
top = show ? 80 : na
plot(ta.rsi(close, 14), "R")
a = hline(top, "a")
b = hline(mode == "Index" ? na : 20, "b")
c = hline(50, "c")
hline(na, "never")
fill(a, c, color.new(color.red, 80))`

  it('is there only then, through a name too; its band stands at 0 while it is gone', () => {
    const def = docOf(BODY)
    expect(undrawn(def)).toEqual([])
    expect([levelAt(def, 'a'), levelAt(def, 'b'), levelAt(def, 'c')]).toEqual([80, 'hidden', 50])
    expect([levelAt(def, 'a', { show: 0 }), levelAt(def, 'b', { mode: 'Sum' })]).toEqual(['hidden', 20])
    expect(guide(def, 'never')).toBeUndefined()
    const band = def.plots.find((p) => p.fill)
    expect([edgeAt(def, band.key), edgeAt(def, band.key, { show: 0 }), edgeAt(def, band.fill.with)]).toEqual([80, 0, 50])
  })
})

describe('the tree itself', () => {
  const num = (value) => ({ type: 'num', value })
  const op = (name, ...args) => ({ type: 'op', name, args })
  it('a level with no finite value is not drawn there', () => {
    const plot = { key: 'hline1', style: 'hlines', levels: [10], levelTree: op('/', num(100), { type: 'series', name: 'n' }) }
    expect(withLevelTree(plot, { n: 10 })).toBe(plot)
    expect(withLevelTree(plot, { n: 5 }).levels).toEqual([20])
    expect(withLevelTree(plot, { n: 0 }).levels).toEqual([])
    expect(withLevelTree(plot, {}).levels).toEqual([])
  })
  it('refuses anything that is not a sum of number settings', () => {
    expect(levelTreeProblem(op('+', num(1), { type: 'series', name: 'n' }), new Set(['n']))).toBeNull()
    expect(levelTreeProblem({ type: 'series', name: 'close' }, new Set(['n']))).toMatch(/not a declared number setting/)
    expect(levelTreeProblem(op('sma', num(1), num(2)))).toMatch(/not part of a level/)
    expect(levelTreeProblem(op('-', num(1)))).toMatch(/takes 2 arguments/)
    expect(levelTreeProblem(num(NaN))).toMatch(/finite/)
  })
})

describe('an edit of a one-plot document with a band between two levels', () => {
  // ⚰️ every RSI: the plot's own tree was addressed as "null" once the band's two edges made it a document of several trees
  it('moves the plot', () => {
    const def = docOf(`len = input.int(14, "Length")\nplot(ta.rsi(close, len), "R")\na = hline(70)\nb = hline(30)\nfill(a, b, color.new(color.purple, 90))`)
    const [id] = Object.keys(def.compute.paramManifest)
    const { ok, definition } = applyParamEdit(def, id, 21)
    expect(ok).toBe(true)
    expect(Object.keys(definition.compute.trees)).toEqual(Object.keys(def.compute.trees))
    expect(definition.compute.sources[definition.compute.scanPlot]).toBe('rsi(close, 21)')
  })
})

describe('every level TradingView held, script by script (hist-check-517 to 521)', () => {
  const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
  const STYLE = { solid: 0, dotted: 1, dashed: 2 }
  // [capture, the levels left out of the comparison and why]
  const CASES = [
    ['hist-check-517', ['e circles', 'f cross', 'g histogram', 'h area']], // plot styles as a level's: named, drawn in the chart's own ink
    ['hist-check-518', []], ['hist-check-519', []], ['hist-check-520', []],
    ['hist-check-521', ['c in by 2.0']], // TradingView kept this one as the text `(/ n 2)`
  ]
  it.each(CASES)('%s', (name, left) => {
    const cap = JSON.parse(fs.readFileSync(path.join(DIR, `${name}-rddt-1d-2026-12-24c.json`), 'utf8'))
    const def = enterMemberDoor(cap.source.text).def
    const { bands, bandState } = cap.study
    let compared = 0
    bands.forEach((b, i) => {
      if (left.includes(b.name)) return
      const tv = bandState[i]
      const drawn = tv.visible !== false && tv.value !== null && tv.color !== 'rgba(0,0,0,0)'
      const g = def.plots.find((p) => p.style === 'hlines' && hlineOrdinalOf(p.key) === i)
      const at = g && levelAt(def, g.label)
      expect(g && at !== 'hidden' ? at : null, b.name).toBe(drawn ? tv.value : null)
      // (the theme's own ink at half is `chart.fg_color@50` here and that chart's black at half there)
      const ink = drawn && (g.color === 'chart.fg_color@50' ? 'rgba(0,0,0,0.5)' : g.color)
      if (drawn) expect([STYLE[g.lineStyle], ink], b.name).toEqual([tv.linestyle, tv.color])
      compared += 1
    })
    expect(compared).toBe(bands.length - left.length)
  })
  it('hist-check-518: a band to a hidden level is drawn to it, and one to a missing level to 0', () => {
    const cap = JSON.parse(fs.readFileSync(path.join(DIR, 'hist-check-518-rddt-1d-2026-12-24c.json'), 'utf8'))
    const def = enterMemberDoor(cap.source.text).def
    const bands = def.plots.filter((p) => p.fill)
    expect(bands).toHaveLength(cap.study.filledAreas.length)
    expect(bands.map((p) => [edgeAt(def, p.key), edgeAt(def, p.fill.with)])).toEqual([[10, 70], [0, 70], [90, 100]])
    expect(edgeAt(def, bands[1].key, { off: 1 })).toBe(20)
  })
})
