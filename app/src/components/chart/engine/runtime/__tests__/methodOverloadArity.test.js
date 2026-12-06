// coverage-b item 4c (2026-12-06): overloaded methods on ONE receiver type, told apart by ARGUMENT COUNT.
//
// Pine overloads a method by "different parameter signatures" (the manual, Methods). jason5480/chrono_utils/7 declares
// `init` several times per receiver type with different counts (`SessionTime.init(int unixTime)`,
// `.init(int hourInDay, int minuteInHour)`, …), and every importer (trailing-take-profit) was refused
// `runtime:udt-method` "two of them take the same receiver type". When the counts each declaration accepts (defaults
// counted) are pairwise DISJOINT, the call's count names one declaration, and it is served; overlapping counts still
// refuse by name, as do a count none accepts and equal counts (w6ReceiverTypes.test.js).
// MUTANT: drop the `sameTyByArity` exemption in `overloadRefusal` and the first two cases refuse.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const CAP = JSON.parse(fs.readFileSync(path.join(DIR, 'vw-arm-history-rddt-1d-2026-10-02.json'), 'utf8'))
const BARS = CAP.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v == null ? 0 : v }))
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))

const TYPE = ['//@version=5', 'indicator("t")', 'type P', '    float a = 0', '    float b = 0',
  'method init(P this, float x) =>', '    this.a := x', '    this',
  'method init(P this, float x, float y) =>', '    this.a := x', '    this.b := y * 2', '    this']
const build = (lines, head = TYPE) => buildRuntimeIr([...head, ...lines].join('\n'),
  { bars: BARS, inputs: {}, pane: true, newestBarIsForming: false })
function run(lines) {
  const b = build(lines)
  if (!b.ok) throw new Error(`refused ${b.refusal.guard}: ${b.refusal.message}`)
  const p = lowerIrProgram(b.ir, { historyFromListing: true })
  return Array.from(execute(p, { bars: BARS.length, series: SERIES, columns: p.columns, confirmed: true }).outputs[0])
}
const near = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b))

describe('method overloads on one receiver type, chosen by argument count', () => {
  it('the method form calls the declaration whose count fits, each with its own body', () => {
    const out = run(['p = P.new().init(close)', 'q = P.new().init(open, close)', 'plot(p.a * 1000 + q.a * 10 + q.b)'])
    out.forEach((x, i) => expect(near(x, BARS[i].c * 1000 + BARS[i].o * 10 + BARS[i].c * 2), `bar ${i}`).toBe(true))
  })

  it('the plain form (receiver as argument 0) chooses the same way', () => {
    const out = run(['p = init(P.new(), close)', 'q = init(P.new(), open, close)', 'plot(p.a + q.b)'])
    out.forEach((x, i) => expect(near(x, BARS[i].c + BARS[i].c * 2), `bar ${i}`).toBe(true))
  })

  it('CONTROL: a count no declaration takes refuses by name', () => {
    const b = build(['p = P.new().init(close, open, high)', 'plot(p.a)'])
    expect(b.ok).toBe(false)
    expect(b.refusal.guard).toBe('runtime:udt-method')
    expect(b.refusal.message).toMatch(/none of them takes 4 arguments/)
  })

  it('CONTROL: counts that overlap (a default) still refuse by name', () => {
    const head = TYPE.slice()
    head[8] = 'method init(P this, float x, float y = 1) =>'
    const b = build(['p = P.new().init(close)', 'plot(p.a)'], head)
    expect(b.ok).toBe(false)
    expect(b.refusal.guard).toBe('runtime:udt-method')
    expect(b.refusal.message).toMatch(/same receiver type/)
  })
})
