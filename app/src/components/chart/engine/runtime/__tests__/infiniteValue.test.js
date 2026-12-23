// app/src/components/chart/engine/runtime/__tests__/infiniteValue.test.js
//
// ⭐⭐ (2026-12-23) WHAT A DIVISION BY ZERO LEAVES, AND WHAT EACH READER MAKES OF IT. TradingView's numbers are
// `hist-check-113` (v5) and `hist-check-114` (v6), RDDT 1D: `up = close / 0` is greater than 100 and `1 / up` is 0,
// and `na(up)` is true, `nz(up, 5)` is 5. ⚰️ Inside a function `nz(x / z, 5)` handed the infinity on, and every value
// made from it was `na` (a filter whose weights are `nz(a / b, 1)` drew nothing at all).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { POINTWISE_FOR_PARITY as POINTWISE } from '../../ast/interpret.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const read = (p) => readFileSync(resolve(process.cwd(), '..', p), 'utf8')
const run = (src, bars) => {
  const built = buildRuntimeIr(src, { bars, inputs: {} })
  if (!built.ok) throw new Error(`refused: ${built.refusal.guard}: ${built.refusal.message}`)
  const program = lowerIrProgram(built.ir)
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
  return execute(program, { bars: bars.length, series, columns: program.columns, confirmed: true }).outputs.map((o) => Array.from(o))
}

// ⛔ KNOWN AND STILL DIFFERENT, each on every bar: an infinite argument of `math.min` / `math.sign` made of whole columns
// reads `na`, and an infinite value equals itself. TradingView: 3, 1 and false.
const STILL_DIFFERENT = ['a9', 'b1', 'c2']

describe('what TradingView draws', () => {
  it.each([113, 114])('hist-check-%i: every plot but the three named', (n) => {
    const cap = JSON.parse(read(`tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-23.json`))
    const at = (k) => cap.bars.fields.indexOf(k)
    const bars = cap.bars.rows.map((r) => ({ t: r[at('time')], o: r[at('open')], h: r[at('high')], l: r[at('low')], c: r[at('close')], v: r[at('volume')] }))
    const ours = run(read(`tools/visual_conformance/probes/hist-check-${n}.pine`), bars)
    const differs = cap.study.plots.filter((p, k) => {
      const c = cap.plotValues.fields.indexOf(p.id)
      return cap.plotValues.rows.some((row, i) => (row[c] === null ? !Number.isNaN(ours[k][i]) : !(Math.abs(ours[k][i] - row[c]) <= 1e-9)))
    }).map((p) => p.title)
    expect(cap.study.plots).toHaveLength(29)
    expect(differs).toEqual(STILL_DIFFERENT)
  })
})

describe('the two that read a missing value', () => {
  it('an infinity of either sign is missing to both; a number is not', () => {
    for (const x of [Infinity, -Infinity, NaN]) {
      expect(POINTWISE.na(x)).toBe(1)
      expect(POINTWISE.nz(x, 5)).toBe(5)
    }
    for (const x of [0, -3, 1e308]) {
      expect(POINTWISE.na(x)).toBe(0)
      expect(POINTWISE.nz(x, 5)).toBe(x)
    }
  })
})
