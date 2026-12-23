// app/src/components/chart/engine/runtime/__tests__/engine147.test.js
//
// ENGINE 147 — small rules of the per-bar run, one describe each.
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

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
