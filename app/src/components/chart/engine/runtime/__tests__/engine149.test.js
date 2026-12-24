// app/src/components/chart/engine/runtime/__tests__/engine149.test.js
//
// ENGINE 149 — two shapes a published trendline library writes (`SimpleTrendlines/4`), one describe each.
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const N = 6
// closes rise on the even bars and fall on the odd ones
const BARS = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 110, l: 90, c: i % 2 ? 95 : 105, v: 1000 }))
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const build = (src) => buildRuntimeIr(`//@version=5\nindicator("t", overlay=true)\n${src}`, { bars: BARS, inputs: {}, objectsInRun: true })
const run = (src) => {
  const built = build(src)
  expect(built.ok, built.ok ? '' : `${built.refusal.guard}: ${built.refusal.message}`).toBe(true)
  const program = lowerIrProgram(built.ir)
  const out = execute(program, { bars: N, series: SERIES, columns: program.columns, confirmed: true, barTimes: BARS.map((b) => b.t) })
  return { out: Array.from(out.outputs[0]), live: out.objects.finish().live }
}

describe('a price read off a line held in a record, inside one arm of `?:`', () => {
  const TYPES = 'type L\n    line a\n    line b\ntype T\n    L lines\n'
  const MADE = 'var T t = T.new(L.new(line.new(bar_index, 7.5, bar_index, 8.5), na))\n'

  it('reads the line on the bars that take the arm, and the other arm elsewhere', () => {
    expect(run(`${TYPES}${MADE}plot(close > open ? t.lines.a.get_y2() : -1)\n`).out).toEqual([8.5, -1, 8.5, -1, 8.5, -1])
  })

  it('a line that was never made reads as missing', () => {
    expect(run(`${TYPES}${MADE}plot(close > open ? t.lines.b.get_y2() : -1)\n`).out).toEqual([NaN, -1, NaN, -1, NaN, -1])
  })

  it('a record that does not exist yet does not stop the run', () => {
    const src = `${TYPES}var T t = na\nif bar_index == 3\n    t := T.new(L.new(line.new(0, 7.5, 1, 8.5), na))\nplot(na(t) ? -1 : t.lines.a.get_y2())\n`
    expect(run(src).out).toEqual([-1, -1, -1, 8.5, 8.5, 8.5])
  })

  it('CONTROL: a call that changes the line is still refused in an arm', () => {
    const built = build(`${TYPES}${MADE}plot(close > open ? t.lines.a.set_y2(4) : -1)\n`)
    expect(built.ok).toBe(false)
    expect(built.refusal.guard).toBe('runtime:object-op')
  })
})

describe('a function whose last line is two drawing calls joined by a comma', () => {
  const LINE = 'var line t = line.new(bar_index, close, bar_index, close)\n'

  it('runs both, and hands nothing back', () => {
    const r = run(`${LINE}st(line this, color c) =>\n    this.set_color(c), this.set_width(3)\nst(t, color.red)\nplot(close)\n`)
    expect(r.out).toEqual([105, 95, 105, 95, 105, 95])
    expect(r.live).toHaveLength(1)
    expect(r.live[0].props).toMatchObject({ color: '#FF5252', width: 3 })
  })

  it('does the same at the end of each arm of an `if`', () => {
    const r = run(`${LINE}st(line this) =>\n    if close > open\n        this.set_color(color.red), this.set_width(3)\n    else\n        this.set_color(color.blue), this.set_width(4)\nst(t)\nplot(close)\n`)
    expect(r.live[0].props).toMatchObject({ color: '#2962FF', width: 4 })
  })

  it('CONTROL: a last part that has a value still hands it back', () => {
    expect(run(`${LINE}q(line this) =>\n    this.set_width(4), this.get_y2()\nplot(q(t))\n`).out).toEqual([105, 105, 105, 105, 105, 105])
  })
})
