// app/src/components/chart/engine/runtime/__tests__/blockIfOffsetRange.test.js
//
// coverage-b3: A NAME BOUND ONCE TO A BLOCK-VALUED `if` BOUNDS AN OFFSET BY ITS ARMS.
//
// reees/TA/11 `div_bull` / `div_bear` (strength-of-divergence-across-multiple-indicators) read
// `iS[ix2]`, where `ix2 = if c1 \n i + p + 1 \n else if c2 \n i + p - 1 \n else \n i + p` inside a
// `for i` loop whose bounds fold. Each arm is bounded, so the offset is; `offsetRange` read only a
// ternary, so the same value spelled as a block refused `runtime:history-dynamic-offset`.
// The union of the arms' ranges sizes the ring (`blockArmDefs`); an unmatched chain is `na`, which
// reads the current bar (C29). Graded against the SAME program spelled with a ternary, which the
// lane already serves (boundedSlotOffset.test.js), never against the code under test.
// Mutant: drop the `blockArmDefs` read in `offsetRange` and the first `it` refuses.

import { describe, it, expect } from 'vitest'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const N = 40
const BARS = Array.from({ length: N }, (_, i) => ({
  t: 1700000000 + i * 86400, o: 100 + (i % 4), h: 110 + i, l: 90, c: 100 + i * i * 0.5 + (i % 3), v: 1000 + 37 * i,
}))
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const head = '//@version=5\nindicator("t")\n'

function run(src) {
  const built = buildRuntimeIr(src, { bars: BARS, inputs: {} })
  expect(built.ok, built.ok ? '' : `${built.refusal.guard}: ${built.refusal.message}`).toBe(true)
  const program = lowerIrProgram(built.ir)
  const r = execute(program, { bars: N, series: SERIES, columns: program.columns, confirmed: true })
  return r.outputs.map((o) => Array.from(o))
}
const same = (a, b) => a.length === b.length
  && a.every((v, i) => (Number.isNaN(v) ? Number.isNaN(b[i]) : Math.abs(v - b[i]) <= 1e-9 * Math.max(1, Math.abs(b[i]))))

const x = 'var float x = 0.0\nx := close - open\n'

describe('a block-valued `if` binding bounds an offset by the union of its arms', () => {
  it('main body, in a `for` loop: equals the ternary spelling', () => {
    const blk = `${head}${x}s = 0.0\nfor i = 1 to 4\n    k = if close[i] > close[i + 1]\n        i + 2\n    else if open > 101\n        i - 1\n    else\n        i\n    s := s + x[k]\nplot(s)\n`
    const ter = `${head}${x}s = 0.0\nfor i = 1 to 4\n    k = close[i] > close[i + 1] ? i + 2 : open > 101 ? i - 1 : i\n    s := s + x[k]\nplot(s)\n`
    const [a] = run(blk)
    const [b] = run(ter)
    expect(same(a, b)).toBe(true)
    expect(a.some((v) => Number.isFinite(v))).toBe(true) // non-vacuity
  })
  it('inside a function over a series parameter (the `div_bull` shape), per call site', () => {
    const fn = 'f(float src, simple int L) =>\n    s = 0.0\n    for i = 1 to L\n        k = if src[i] > src[i + 1]\n            i + 1\n        else\n            i\n        s := s + src[k]\n    s\n'
    const fnT = 'f(float src, simple int L) =>\n    s = 0.0\n    for i = 1 to L\n        k = src[i] > src[i + 1] ? i + 1 : i\n        s := s + src[k]\n    s\n'
    const [a, a2] = run(`${head}${x}${fn}plot(f(x, 3))\nplot(f(x, 5))\n`)
    const [b, b2] = run(`${head}${x}${fnT}plot(f(x, 3))\nplot(f(x, 5))\n`)
    expect(same(a, b)).toBe(true)
    expect(same(a2, b2)).toBe(true)
    expect(same(a, a2)).toBe(false)
  })
})

describe('⭐ what the arms do not bound is read bar by bar (engine 135), equal to the ternary spelling over the price itself', () => {
  it.each([
    ['an arm that can go negative', `${x}s = 0.0\nfor i = 0 to 3\n    k = if close > open\n        i - 1\n    else\n        i\n    s := s + x[k]\nplot(s)\n`],
    ['an arm that is not bounded', `${x}s = 0.0\nfor i = 0 to 3\n    k = if close > open\n        bar_index\n    else\n        i\n    s := s + x[k]\nplot(s)\n`],
    ['a name reassigned after its block', `${x}s = 0.0\nfor i = 0 to 3\n    k = if close > open\n        i + 1\n    else\n        i\n    k := k * 2 + int(close)\n    s := s + x[k]\nplot(s)\n`],
  ])('%s', (_, body) => {
    // `close - open` is read off the chart where `x` is read off its ring
    const priced = body.replace(x, '').replace(/x\[k\]/g, '(close - open)[k]')
    if (/i - 1/.test(body)) {
      for (const b of [body, priced]) expect(() => run(`${head}${b}`)).toThrow(/a history offset is negative on this bar/)
      return
    }
    const [a] = run(`${head}${body}`)
    const [b] = run(`${head}${priced}`)
    expect(same(a, b)).toBe(true)
  })
})
