// app/src/components/chart/engine/runtime/__tests__/crossingMemory.test.js
//
// ⭐⭐ (2026-12-23) A CROSSING REMEMBERS THE LAST PAIR IT KNEW. TradingView compares this bar with the last bar on which BOTH
// sides had a value, however far back; a bar with a missing side answers `false` and is not remembered. `hist-check-996`,
// `-997` and `-998` (Pine v4, v6 and v5, NYSE:RDDT 1D), `-126` and `-127` (v5, v6). ⚰️ We compared with the bar before whatever
// it was, so the first crossing after a gap was lost, and `== false` over a bar in the gap was false.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { CARRIED2, FN_PINE } from '../../ast/interpret.js'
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
const run = (src, bars) => {
  const built = buildRuntimeIr(src, { bars, inputs: {} })
  if (!built.ok) throw new Error(`refused: ${built.refusal.guard}: ${built.refusal.message}`)
  const program = lowerIrProgram(built.ir)
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
  return Array.from(execute(program, { bars: bars.length, series, columns: program.columns, confirmed: true }).outputs[0])
}

describe.each([996, 997, 998, 126, 127])('hist-check-%s', (n) => {
  const { cap, bars, theirs, src } = load(n)
  const crossing = (t) => src.some((l) => l.startsWith('plot(') && l.includes(`"${t}"`) && /cross|c[12] \?/.test(l))
  // (c6 crosses a level that is infinite, which a column of this engine does not hold)
  const titles = cap.study.plots.map((p) => p.title).filter((t) => crossing(t) && t !== 'c6')
  it('holds the crossings', () => expect(titles.length).toBeGreaterThan(12))
  it.each(titles)('%s: every bar after the first known pair, and that one is open', (title) => {
    const ours = run(src.filter((l) => !l.startsWith('plot(') || l.includes(`"${title}"`)).join('\n'), bars)
    const want = theirs(title)
    if (title === 'b1' && n === 126) {
      // ⛔ the one reading that says `crossing == false` is true over a gap in Pine 5 (repeated as hist-check-213). hist-check-207
      // and -214 ask the same and print 0, so a gap is `na` (`smallGapsReadings.test.js`), and b1's gaps are known by name.
      expect(want.every((v) => v === 1)).toBe(true)
      expect(ours.map((v, i) => (v === 1 ? -1 : i)).filter((i) => i > 3)).toEqual(ours.map((_, i) => i).filter((i) => i > 3 && i % 7 < 3))
      return
    }
    let from = 0
    // the opening bars, before any pair is known: `na` here, false there (a chart may open later than the listing)
    if (title === 'b1' && n < 900) while (ours[from] === 0) from += 1
    else while (from < ours.length && (Number.isNaN(ours[from]) || (from === 0 && ours[0] === 0))) from += 1
    expect(from).toBeLessThan(40)
    expect(ours.slice(from)).toEqual(want.slice(from))
  })
})

describe('the rule itself', () => {
  const N = NaN
  it('a gap of any length, a tie before it, and the bar in the gap is false', () => {
    const a = [1, 1, N, N, 3, 1, 2, N, 3]
    const b = [2, 2, 2, N, 2, 2, 2, 2, 2]
    expect(Array.from(FN_PINE.crossOver(a, b))).toEqual([N, 0, 0, 0, 1, 0, 0, 0, 1])
    expect(Array.from(FN_PINE.crossUnder(a, b))).toEqual([N, 0, 0, 0, 0, 1, 0, 0, 0])
    expect(Array.from(FN_PINE.crossOver([N, N, 1, N, 3], [2, 2, 2, 2, 2]))).toEqual([N, N, N, 0, 1])
  })
  it('from the listing the first pair is no crossing, and a missing side is `false` or `na` as asked', () => {
    const a = [N, 1, N, 3, 3, N, 1]
    const b = [2, 2, 2, 2, N, 2, 2]
    for (const [name, want] of [['crossOver', [0, 0, 0, 1, 0, 0, 0]], ['crossUnder', [0, 0, 0, 0, 0, 0, 1]], ['crossAny', [0, 0, 0, 1, 0, 0, 1]]]) {
      const { cells, init, step } = CARRIED2[name]
      for (const listed of [1, 2]) {
        const st = new Float64Array(cells())
        init(st, 0)
        const gap = (i) => Number.isNaN(a[i]) || Number.isNaN(b[i])
        expect(a.map((v, i) => step(st, 0, v, b[i], listed)), name).toEqual(want.map((v, i) => (listed === 2 && gap(i) ? N : v)))
      }
    }
  })
  it('the step and the column are one rule', () => {
    const a = [N, 1, N, 3, 3, N, 1, 2, 2, N, 1]
    const b = [2, N, 2, 2, 2, 2, 2, 2, 2, 2, 2]
    for (const name of ['crossOver', 'crossUnder', 'crossAny']) {
      const { cells, init, step } = CARRIED2[name]
      const st = new Float64Array(typeof cells === 'function' ? cells() : cells)
      init(st, 0)
      const column = name === 'crossAny' ? null : Array.from(FN_PINE[name](a, b))
      const stepped = a.map((x, i) => step(st, 0, x, b[i]))
      if (column) expect(stepped).toEqual(column)
      else expect(stepped).toEqual([N, N, N, N, 0, 0, 1, 0, 0, 0, 0])
    }
  })
})
