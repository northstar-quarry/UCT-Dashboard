// app/src/components/chart/engine/runtime/__tests__/engine147.test.js
//
// ENGINE 147 — small rules of the per-bar run, one describe each.
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { hexToPacked } from '../colours.js'

const N = 6
const BARS = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 102 + i, l: 98, c: 100 + i, v: 1000 }))
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const build = (src) => buildRuntimeIr(`//@version=6\nindicator("t")\n${src}`, { bars: BARS, inputs: {} })
const run = (src) => {
  const built = build(src)
  expect(built.ok, built.ok ? '' : `${built.refusal.guard}: ${built.refusal.message}`).toBe(true)
  const program = lowerIrProgram(built.ir)
  return Array.from(execute(program, { bars: N, series: SERIES, columns: program.columns, confirmed: true, barTimes: BARS.map((b) => b.t) }).outputs[0])
}

describe('a `for` bound that reads one field of a record while the body writes another', () => {
  // A published session script loops to `zone.boxes.size() - 1` over a record handed to a function, and counts
  // hits in the same record. Only a write to a field the bound reads can move the bound.
  const TYPE = 'type Zone\n    array<float> levels\n    int hits = 0\n    int upTo = 2\n'
  const MAKE = 'var z = Zone.new(array.from(99.0, 101.5, 103.5))\n'

  it('runs in a function over a handed record: hits are counted on every pass', () => {
    // levels below the close: bars 0-1 one (99), bars 2-3 two (101.5), bars 4-5 three (103.5): 1,2,4,6,9,12
    const out = run(`${TYPE}count(Zone k) =>\n    for i = 0 to k.levels.size() - 1\n        if close > k.levels.get(i)\n            k.hits += 1\n    k.hits\n`
      + `${MAKE}plot(count(z))\n`)
    expect(out).toEqual([1, 2, 4, 6, 9, 12])
  })

  it('stays refused by name when the body writes the field the bound reads', () => {
    const b = build(`${TYPE}count(Zone k) =>\n    for i = 0 to k.upTo\n        k.upTo := 1\n        k.hits += 1\n    k.hits\n${MAKE}plot(count(z))\n`)
    expect(b.ok).toBe(false)
    expect(b.refusal.guard).toBe('runtime:loop')
    expect(b.refusal.message).toMatch(/writes a field the bound reads/)
  })

  it('…and when a function called in the body writes it', () => {
    const b = build(`${TYPE}cut(Zone k) =>\n    k.upTo := 1\n    0\ncount(Zone k) =>\n    for i = 0 to k.upTo\n        k.hits += cut(k)\n    k.hits\n${MAKE}plot(count(z))\n`)
    expect(b.ok).toBe(false)
    expect(b.refusal.guard).toBe('runtime:loop')
  })
})

describe('a `transp =` read from a setting is applied by the run', () => {
  // A published v4 band: `fill(a, b, color=hullColor, transp=transpSwitch)` over `transpSwitch = input(40)`.
  const V4 = (body) => `//@version=4\nstudy("t", overlay=true)\ntp = input(40)\nc = close > open ? color.lime : close < 0 ? na : color.red\n${body}`
  const built = (src, inputs = {}) => {
    const b = buildRuntimeIr(src, { bars: BARS, inputs, plotColours: true })
    expect(b.ok, b.ok ? '' : `${b.refusal.guard}: ${b.refusal.message}`).toBe(true)
    return b
  }
  const outs = (b) => {
    const program = lowerIrProgram(b.ir)
    return execute(program, { bars: N, series: SERIES, columns: program.columns, confirmed: true, barTimes: BARS.map((x) => x.t) }).outputs
  }
  const LIME = (t) => hexToPacked('#00E676', t)

  it('a band: every bar carries the setting, and the page has nothing left to fade', () => {
    const b = built(V4('p = plot(high)\nq = plot(low)\nfill(p, q, color=c, transp=tp)\n'))
    const i = b.ir.outputs.findIndex((o) => o.call === 'fill')
    expect(b.ir.outputs[i].transp).toBe(0)
    expect(b.ir.outputs[i].fixedColour).toBeUndefined()
    // bar 0 closes at its open: not above, so red
    expect(Array.from(outs(b)[i])).toEqual([hexToPacked('#FF5252', 40), ...Array(N - 1).fill(LIME(40))])
  })

  it('a one-colour band too: its constant is not stored beside the faded one', () => {
    const b = built(V4('p = plot(high)\nq = plot(low)\nfill(p, q, color=color.lime, transp=tp)\n'))
    const i = b.ir.outputs.findIndex((o) => o.call === 'fill')
    expect(b.ir.outputs[i].fixedColour).toBeUndefined()
    expect(Array.from(outs(b)[i])).toEqual(Array(N).fill(LIME(40)))
  })

  it('a plot and a background', () => {
    const b = built(V4('plot(close, color=c, transp=tp)\nbgcolor(c, transp=tp)\n'))
    const o = outs(b)
    const plot = b.ir.outputs.find((x) => x.call === 'plot')
    expect(plot.transp).toBe(0)
    expect(o[plot.colour.output][3]).toBe(LIME(40))
    const bg = b.ir.outputs.findIndex((x) => x.call === 'bgcolor')
    expect(b.ir.outputs[bg].transp).toBe(0)
    expect(o[bg][3]).toBe(LIME(40))
  })

  it('a bar whose colour is `na` stays undrawn, where `color.new` would be black', () => {
    const b = built(V4('d = close > 102 ? color.lime : na\nbgcolor(d, transp=tp)\n'))
    const i = b.ir.outputs.findIndex((x) => x.call === 'bgcolor')
    expect(Array.from(outs(b)[i])).toEqual([NaN, NaN, NaN, LIME(40), LIME(40), LIME(40)])
  })

  it('a colour that may carry its own transparency keeps the named reason, and a written number is untouched', () => {
    const own = built(V4('d = color.new(color.lime, 20)\nbgcolor(d, transp=tp)\n'))
    expect(own.ir.outputs.find((x) => x.call === 'bgcolor').transp).toBe('unread')
    const plain = built(V4('bgcolor(c, transp=60)\n'))
    const i = plain.ir.outputs.findIndex((x) => x.call === 'bgcolor')
    expect(plain.ir.outputs[i].transp).toBe(60)
    expect(outs(plain)[i][3]).toBe(LIME(0))
  })
})
