// app/src/components/chart/engine/runtime/__tests__/censusStatementWall.test.js
//
// ─── CENSUS WALL `runtime:statement` (2026-12-10): THREE SPELLINGS OF CALLS THE LANE ALREADY RUNS ──
//
// Census 9 (runtime-on, counts only) lists 192 servable scripts whose first runtime wall is
// `runtime:statement`. Three of its sub-forms are a SPELLING of a call this lane already serves, the
// same call under Pine's own reference, so each answer here is graded against the recurrence unrolled
// by hand (no capture is needed: no new semantics, only the spelling):
//   1. a function body that ends in a VOID collection call written as a METHOD (`a.push(x)`,
//      `self.set(i, v)`, `a.push(x), b.push(y)`): 18 scripts. The name form `array.push(a, x)` is
//      already compiled VALUELESS (R1); the method form is the same call.
//   2. `for int i = 0 to n`: the counter's type word, 3 scripts.
//   3. `fill(plot1 = p0, plot2 = p1, …)`: the sides by Pine's own parameter names, 4 scripts.
// Controls: a call that READS a valueless body still refuses by name; a body ending in a method call
// that RETURNS a value still returns it; another word before a `for` counter still refuses; a fill with
// one side still refuses.
import { describe, it, expect } from 'vitest'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const N = 12
const BARS = Array.from({ length: N }, (_, i) => (
  { t: 1700000000 + i * 86400, o: 10 + i, h: 12 + i * 1.5, l: 9 + i, c: 11 + (i % 4), v: 100 + i }))
const V6 = '//@version=6\nindicator("t")\n'
const V5 = '//@version=5\nindicator("t")\n'

function build(src) {
  return buildRuntimeIr(src, { bars: BARS, inputs: {}, historyFromListing: true })
}
function run(src) {
  const built = build(src)
  expect(built.ok, built.ok ? '' : `${built.refusal.guard}: ${built.refusal.message}`).toBe(true)
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
  const r = execute(program, { bars: N, series, columns: program.columns, confirmed: true, barTimes: BARS.map((b) => b.t) })
  return { built, outputs: r.outputs.map((o) => Array.from(o)) }
}
const refusal = (src) => { const b = build(src); return b.ok ? null : b.refusal }

describe('1. a body ending in a void collection call written as a method', () => {
  it('a global array pushed by a helper: its size is the bar count (hand-unrolled)', () => {
    const { outputs } = run(`${V6}var a = array.new<float>()\nadd(x) =>\n    a.push(x)\nadd(close)\nplot(a.size())\n`)
    expect(outputs[0]).toEqual(BARS.map((_, i) => i + 1))
  })

  it('a method over its receiver `self.set(i, self.get(i) + n)`: a running total of close', () => {
    const src = `${V6}method bump(array<float> self, int idx, float n) =>\n    self.set(idx, self.get(idx) + n)\n`
      + 'var acc = array.from(0.0, 0.0)\nacc.bump(1, close)\nplot(acc.get(1))\nplot(acc.get(0))\n'
    const { outputs } = run(src)
    let s = 0
    expect(outputs[0]).toEqual(BARS.map((b) => (s += b.c)))
    expect(outputs[1]).toEqual(BARS.map(() => 0))
  })

  it('a last line of two comma statements, both run', () => {
    const src = `${V6}var a = array.new<float>()\nvar b = array.new<float>()\n`
      + 'both(x) =>\n    a.push(x), b.push(x * 2)\nboth(close)\nplot(a.size())\nplot(b.sum())\n'
    const { outputs } = run(src)
    let s = 0
    expect(outputs[0]).toEqual(BARS.map((_, i) => i + 1))
    expect(outputs[1]).toEqual(BARS.map((x) => (s += 2 * x.c)))
  })

  it('a receiver declared in the body before the call', () => {
    const src = `${V6}var a = array.new<float>()\nadd2(x) =>\n    q = a\n    q.push(x)\nadd2(high)\nplot(a.size())\n`
    expect(run(src).outputs[0]).toEqual(BARS.map((_, i) => i + 1))
  })

  it('the void call ends an `if` arm (the census shape): the body is valueless, the arm runs only when taken', () => {
    const src = `${V6}var a = array.new<float>()\nvar b = array.new<float>()\n`
      + 'keep(x) =>\n    if x > 12\n        a.push(x)\n        b.push(x), a.push(x)\nkeep(close)\nplot(a.size())\nplot(b.size())\n'
    const { outputs } = run(src)
    let na = 0
    let nb = 0
    expect(outputs[0]).toEqual(BARS.map((x) => (na += x.c > 12 ? 2 : 0)))
    expect(outputs[1]).toEqual(BARS.map((x) => (nb += x.c > 12 ? 1 : 0)))
  })

  it('CONTROL: a call that READS the valueless result refuses by name', () => {
    const r = refusal(`${V6}var a = array.new<float>()\nadd(x) =>\n    a.push(x)\nv = add(close)\nplot(v)\n`)
    expect(r && r.guard).toBe('runtime:function')
    expect(r.message).toMatch(/array\.push/)
  })

  it('CONTROL: a body ending in a method that RETURNS a value still returns it (`a.pop()`)', () => {
    const src = `${V6}var a = array.new<float>()\ntake(x) =>\n    a.push(x)\n    a.pop()\nplot(take(close))\n`
    expect(run(src).outputs[0]).toEqual(BARS.map((b) => b.c))
  })
})

describe('2. `for int i = …` — the counter\'s type word', () => {
  it('sums the last 3 closes, as the untyped loop does', () => {
    const typed = run(`${V5}s = 0.0\nfor int i = 0 to 2\n    s += nz(close[i])\nplot(s)\n`).outputs[0]
    const plain = run(`${V5}s = 0.0\nfor i = 0 to 2\n    s += nz(close[i])\nplot(s)\n`).outputs[0]
    const want = BARS.map((_, k) => [0, 1, 2].reduce((a, i) => a + (k - i >= 0 ? BARS[k - i].c : 0), 0))
    expect(typed).toEqual(want)
    expect(plain).toEqual(want)
  })

  it('with a `by` step', () => {
    const out = run(`${V5}s = 0\nfor int i = 0 to 6 by 2\n    s += i\nplot(s)\n`).outputs[0]
    expect(out).toEqual(BARS.map(() => 0 + 2 + 4 + 6))
  })

  it('CONTROL: another word before the counter still refuses', () => {
    const r = refusal(`${V5}s = 0\nfor var i = 0 to 2\n    s += i\nplot(s)\n`)
    expect(r && r.guard).toBe('runtime:statement')
  })
})

describe('3. `fill(plot1 = …, plot2 = …)` — the sides by name', () => {
  const body = `${V5}var float acc = 0.0\nacc += close\np0 = plot(acc)\np1 = plot(acc - 1)\n`
  it('spans the two named plots, as the positional fill does', () => {
    const named = run(`${body}fill(plot1 = p0, plot2 = p1, color = color.new(color.green, 75))\n`).built
    const pos = run(`${body}fill(p0, p1, color = color.new(color.green, 75))\n`).built
    const fillOf = (b) => b.ir.outputs.find((o) => o.call === 'fill')
    expect(fillOf(named)).toMatchObject({ upper: 0, lower: 1 })
    expect(fillOf(named)).toEqual(fillOf(pos))
  })

  it('one side named, the other positional', () => {
    const b = run(`${body}fill(p0, plot2 = p1, color = color.red)\n`).built
    expect(b.ir.outputs.find((o) => o.call === 'fill')).toMatchObject({ upper: 0, lower: 1 })
  })

  it('CONTROL: one side only still refuses', () => {
    const r = refusal(`${body}fill(plot1 = p0, color = color.red)\n`)
    expect(r && r.guard).toBe('runtime:statement')
  })
})
