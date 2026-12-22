// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.correlationRuntime.test.js
//
// ⭐⭐ ENGINE 130 — `ta.correlation` OVER A VALUE THE RUN COMPUTES, GRADED AGAINST TRADINGVIEW.
//
// `vw-bi-correlation-{v4,v6}-spy-1d-2026-11-19` (AMEX:SPY 1D from the listing, 8,511 bars) plots the correlation of
// price pairs, of a series with `na` holes, of a series that does not vary in its window, and at length 2. The probe's
// own calls are over plain series, so the per-bar lane never meets its respelling there; here each source is first
// copied into a name the script REASSIGNS (`x := close`), which changes no value and makes the call a runtime one
// (`pineRuntimeFrontend.js::runtimeRespelling`). Every bar of every row is compared with TradingView's column.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../../runtime/lowerIr.js'
import { execute } from '../../runtime/vm.js'

const DIR = path.resolve(process.cwd(), '../tests/fixtures/vendor/harness')
const captureOf = (v) => JSON.parse(fs.readFileSync(path.join(DIR, `vw-bi-correlation-${v}-spy-1d-2026-11-19.json`), 'utf8'))

const SOURCES = (v) => {
  const ta = v === 'v4' ? '' : 'ta.'
  return [
    v === 'v4' ? '//@version=4\nstudy("c")' : '//@version=6\nindicator("c")',
    'float x = na', 'x := close', 'float y = na', 'y := open', 'float w = na', 'w := volume',
    'float holed = na', 'holed := bar_index % 37 == 11 ? na : close',
    'float flat = na', 'flat := bar_index % 50 < 25 ? 1.0 : close',
    'float back = na', 'back := close[1]',
    `plot(${ta}correlation(x, y, 20))`, `plot(${ta}correlation(x, w, 20))`, `plot(${ta}correlation(x, back, 2))`,
    `plot(${ta}correlation(holed, y, 20))`, `plot(${ta}correlation(flat, y, 10))`,
  ].join('\n')
}
const ROWS = ['C1 close, open, 20', 'C2 close, volume, 20', 'C3 length 2', 'C4 na holes in one source', 'C5 a source that does not vary']

const run = (cap, source) => {
  const rows = cap.bars.rows
  const bars = rows.map((r) => ({ t: new Date(r[0] * 1000).toISOString().slice(0, 10), o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] }))
  const built = buildRuntimeIr(source, { bars, inputs: {} })
  if (!built.ok) throw new Error(`${built.refusal.guard}: ${built.refusal.message}`)
  // the lane under test: a respelled call keeps its windows in the run, never a column of the formula lane
  expect(built.ir.windows.length).toBeGreaterThanOrEqual(20)
  const program = lowerIrProgram(built.ir)
  const pick = (k) => Float64Array.from(bars.map((b) => b[k]))
  return execute(program, { bars: bars.length, series: ['o', 'h', 'l', 'c', 'v'].map(pick), columns: program.columns, confirmed: true },
    undefined, { now: () => 0 }).outputs
}

describe.each(['v4', 'v6'])('ta.correlation over runtime values against TradingView (%s, SPY 1D from the listing)', (v) => {
  const cap = captureOf(v)
  const at = (k) => cap.plotValues.fields.indexOf(`plot_${k}`)
  const ours = run(cap, SOURCES(v))
  it.each(ROWS.map((name, i) => [name, i]))('%s: every bar', (_name, i) => {
    const vendor = cap.plotValues.rows.map((r) => (r[at(i + 1)] === null ? NaN : r[at(i + 1)]))
    const bad = []
    let finite = 0
    vendor.forEach((want, bar) => {
      const got = ours[i][bar]
      if (Number.isFinite(want)) finite += 1
      const same = Number.isFinite(want) ? Math.abs(got - want) <= 1e-6 * Math.max(1, Math.abs(want)) : !Number.isFinite(got)
      if (!same) bad.push({ bar, want, got })
    })
    expect(finite).toBeGreaterThan(8000)
    expect({ count: bad.length, first: bad.slice(0, 5) }).toEqual({ count: 0, first: [] })
  })
})

it('the captured facts the rule rests on: past 1 with a hole in one source, and 0 where a source does not vary', () => {
  const cap = captureOf('v6')
  const col = (k) => cap.plotValues.rows.map((r) => r[cap.plotValues.fields.indexOf(`plot_${k}`)])
  expect(Math.max(...col(4).filter((x) => x !== null))).toBeGreaterThan(20)
  expect(col(5)[12]).toBe(0)
})
