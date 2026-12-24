// app/src/components/chart/engine/runtime/__tests__/intradayLists.test.js
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { runtimeRequestSupply } from '../requestSupply.js'
const DIR = resolve(__dirname, '../../../../../../../tests/fixtures/vendor/harness')
const load = (id) => JSON.parse(readFileSync(resolve(DIR, `${id}.json`), 'utf8'))
const rowsOf = (d) => d.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const merged = (...ids) => {
  const at = new Map()
  for (const id of ids) for (const b of rowsOf(load(id))) at.set(b.t, b)
  return [...at.values()].sort((a, b) => a.t - b.t)
}
vi.mock('../../lowerTfProven.js', async (orig) => ({ ...(await orig()), lowerTfSeriesUnproven: () => null }))
vi.mock('../../lowerTfServing.js', async (orig) => ({ ...(await orig()), lowerTfCodeUnproven: () => null }))
beforeEach(() => vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1'))
afterEach(() => vi.unstubAllEnvs())
const run = (src, bars, tf, lowerTf) => {
  const symbol = { ticker: 'RDDT', exchange: 'NYSE' }
  const built = buildRuntimeIr(src, { bars, inputs: {}, pane: true, objectsInRun: true, basePeriod: tf, tf, newestBarIsForming: false, historyFromListing: true, interpretOpts: { tf, newestBarIsForming: false, historyFromListing: true }, symbol })
  expect(built.ok, built.ok ? '' : `${built.refusal.guard}: ${built.refusal.message}`).toBe(true)
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const sup = runtimeRequestSupply(program.requests, bars, { tf, symbol, lowerTf, newestBarIsForming: false, historyFromListing: true })
  expect(sup.refusal).toBe(null)
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars, (b) => b[k]))
  return execute(program, { bars: bars.length, series, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t), requestSupply: sup.supply }).outputs
}
describe('replay', () => {
  it('407', () => {
    const d = load('hist-check-407-rddt-1d-2026-12-24')
    const src = d.source.text.split('\n').filter((l) => !/^v =|e1 volume/.test(l)).join('\n')
    const bars = rowsOf(d)
    const out = run(src, bars, 'D', new Map([['code:60', { bars: rowsOf(load('hist-check-253-rddt-60-2026-12-23')), sourceCode: '60', status: 'available' }]]))
    const plots = d.study.plots.map((p, k) => [p.title, k]).filter(([t]) => t !== 'e1 volume')
    const wrong = []
    plots.forEach(([t, k], j) => d.plotValues.rows.forEach((r, i) => { const a = out[j][i], b = r[k + 1]; if (b === null ? !Number.isNaN(a) : !(Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)))) wrong.push([t, i, b, a]) }))
    console.log(wrong.length, wrong.slice(0, 10))
  })
})
