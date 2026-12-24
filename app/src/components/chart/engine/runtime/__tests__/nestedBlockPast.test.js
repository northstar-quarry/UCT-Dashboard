// app/src/components/chart/engine/runtime/__tests__/nestedBlockPast.test.js
//
// ⭐⭐ (2026-12-23) THE PAST OF A FUNCTION'S ANSWER, IN A BLOCK THAT RUNS ON SOME BARS. Each place a function is called keeps
// the last value it gave there, and `[k]` reads what it held k bars back (`hist-check-128`, `-129`). `hist-check-200` (v5) and
// `-201` (v6) read it in the test of an `if` that ends another block: the same rule. ⚰️ That test was refused
// (`runtime:history-expression`), and a block of v6 whose own last line was an `if` with no `else` was refused for its type
// (`runtime:block-value`): what its arms show is its type, so nothing matched is `false` for a bool and `na` for a number.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const read = (p) => readFileSync(resolve(process.cwd(), '..', p), 'utf8')
const load = (n) => {
  const cap = JSON.parse(read(`tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-23.json`))
  const at = (k) => cap.bars.fields.indexOf(k)
  const bars = cap.bars.rows.map((r) => ({ t: r[at('time')], o: r[at('open')], h: r[at('high')], l: r[at('low')], c: r[at('close')], v: r[at('volume')] }))
  const byTime = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
  const theirs = (title) => {
    const c = cap.plotValues.fields.indexOf(cap.study.plots.find((p) => p.title === title).id)
    return bars.map((b) => { const v = byTime.get(b.t)[c]; return v === null ? NaN : v })
  }
  return { cap, bars, theirs, src: read(`tools/visual_conformance/probes/hist-check-${n}.pine`).split('\n') }
}
const run = (src, bars, opts = {}) => {
  const built = buildRuntimeIr(src, { bars, inputs: {}, ...opts })
  if (!built.ok) throw new Error(`refused: ${built.refusal.guard}: ${built.refusal.message}`)
  // (the capture's bars start at the listing)
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
  return Array.from(execute(program, { bars: bars.length, series, columns: program.columns, confirmed: true }).outputs[0])
}

describe.each([128, 129, 200, 201])('hist-check-%s', (n) => {
  const { cap, bars, theirs, src } = load(n)
  const titles = cap.study.plots.map((p) => p.title)
  it('holds the reads', () => expect(titles.length).toBeGreaterThan(12))
  it.each(titles)('%s: every bar', (title) => {
    expect(run(src.filter((l) => !l.startsWith('plot(') || l.includes(`"${title}"`)).join('\n'), bars)).toEqual(theirs(title))
  })
})

describe('the build that also draws', () => {
  // ⚰️ there an arm the function's PARAMETER picks (`if u`) was refused (`runtime:conditional-history`), and a script with one
  // such helper lost every label (japanese-candlestick-patterns: 99 of them)
  it.each([[200, 'a1'], [200, 'a2'], [201, 'a1'], [201, 'a2'], [201, 'a5'], [201, 'a7']])('hist-check-%s %s: every bar', (n, title) => {
    const { bars, theirs, src } = load(n)
    const own = src.filter((l) => !l.startsWith('plot(') || l.includes(`"${title}"`)).join('\n')
    expect(run(own, bars, { objectsInRun: true })).toEqual(theirs(title))
  })
})

describe('what no type shows keeps its refusal', () => {
  it('a nested block of v6 whose arm this lane reads no type from', () => {
    const { bars } = load(201)
    const src = '//@version=6\nindicator("t")\ng(u, x) =>\n    if u\n        if close > open\n            x\nplot(nz(g(close > 100, close)) > 1 ? 1 : 0)'
    const built = buildRuntimeIr(src, { bars, inputs: {} })
    if (!built.ok) expect(built.refusal.guard).toBe('runtime:block-value')
    else expect(run(src, bars)).toEqual(bars.map((b) => (b.c > 100 && b.c > b.o ? 1 : 0)))
  })
})
