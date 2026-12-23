// app/src/components/chart/engine/runtime/__tests__/windowPastLookback.test.js
//
// ⭐ (2026-12-23) A WINDOW MAY BE LONGER THAN THE LOOK-BACK A SCRIPT DECLARES. `indicator(…, max_bars_back = 20)` bounds
// an offset read while the bar runs; it does not bound `ta.highest(close, n)`: TradingView draws a 50-bar window of
// every kind beside it (`hist-check-118`), and one of 5,000 bars waits for its bars (`hist-check-116`). ⚰️ The ring
// was sized to the declaration, so the run stopped at the first longer length.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const read = (p) => readFileSync(resolve(process.cwd(), '..', p), 'utf8')

describe('what TradingView draws', () => {
  it.each([[116, 2], [118, 7]])('hist-check-%i: every plot on every bar', (n, plots) => {
    const cap = JSON.parse(read(`tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-23.json`))
    const at = (k) => cap.bars.fields.indexOf(k)
    const bars = cap.bars.rows.map((r) => ({ t: r[at('time')], o: r[at('open')], h: r[at('high')], l: r[at('low')], c: r[at('close')], v: r[at('volume')] }))
    const built = buildRuntimeIr(read(`tools/visual_conformance/probes/hist-check-${n}.pine`), { bars, inputs: {} })
    expect(built.ok, JSON.stringify(built.refusal)).toBe(true)
    const program = lowerIrProgram(built.ir)
    const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
    const { outputs } = execute(program, { bars: bars.length, series, columns: program.columns, confirmed: true })
    expect(cap.study.plots).toHaveLength(plots)
    const { fields, rows } = cap.plotValues
    const time = fields.indexOf('time')
    const index = new Map(bars.map((b, i) => [b.t, i]))
    cap.study.plots.forEach((p, k) => {
      const c = fields.indexOf(p.id)
      rows.forEach((row, j) => {
        const i = time >= 0 ? index.get(row[time]) : j
        if (row[c] === null) expect(outputs[k][i], `${p.title} bar ${i}`).toBeNaN()
        else expect(Math.abs(outputs[k][i] - row[c]) <= 1e-9 * Math.max(1, Math.abs(row[c])), `${p.title} bar ${i}: ${outputs[k][i]} / ${row[c]}`).toBe(true)
      })
    })
  })
})
