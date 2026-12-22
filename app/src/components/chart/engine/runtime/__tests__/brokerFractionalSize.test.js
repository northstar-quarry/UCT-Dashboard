// app/src/components/chart/engine/runtime/__tests__/brokerFractionalSize.test.js
//
// ─── A STATED ORDER SIZE THAT IS NOT A WHOLE NUMBER OF UNITS ────────────────────────────────────────────
//
// `strategy.entry(..., qty = 1.5)` on a stock chart: the broker filled the fraction as stated, and the fill marker
// printed it (one public strategy printed a size with fourteen decimals). How TradingView turns a fractional
// stated size into the size it fills has not been measured here, so the broker refuses the order by name (Q-S1a)
// instead of drawing a fill at a size nobody has checked.
//
// ⚠ This takes the fills away from a script that draws them today, so it waits for a TradingView capture.
//
// The script is ours, written for this file. ⛔ CONTROL: the same order with a whole size fills, and its marker
// says that size.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { __permitRuntimePaneForTests } from '../../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, __resetRuntimeAllowList } from '../../runtimeKill'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import * as registry from '../../nativeRegistry'
import { computeRuntimeColumns } from '../runtimeColumns'
import { runtimeStrategyOf } from '../strategyRecord'
import { memberTradeMarkers } from '../tradeMarkers'
import { isStrategyWindowDefinition } from '../../strategyWindow'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { runtimeClockOpts } from '../../ast/pineRuntimeClock.js'
import { loadCapture } from '../../__tests__/vendorHarness/harness.js'
import { barsOfCapture } from '../../__tests__/vendorHarness/strategyHarness.js'
import { chartStrategyWindowOf, historyWindowBarsOf } from './strategyArmed.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { symbolConstants, minContractOf } from '../../ast/bind.js'

vi.setConfig({ testTimeout: 300000 })

const ROOT = path.resolve(process.cwd(), '..')
const GATE = (f) => fs.readFileSync(path.resolve(process.cwd(), `src/components/chart/engine/${f}`), 'utf8')
const FLAGS = ['objectsOnlyPaneGate.js', 'runtimePaneGate.js', 'strategyBrokerGate.js']
  .map((f) => (GATE(f).match(/(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1])
// the census's reference bars: NYSE:RDDT 1D from its first bar
const BARS = barsOfCapture(loadCapture(path.join(ROOT, 'tests/fixtures/vendor/harness/k-clustering-rddt-1d-2026-09-28.json')).capture)
const SYMBOL = Object.freeze({ ticker: 'RDDT', exchange: 'NYSE' })
const DEF_ID = 'u_broker-fractional-size'

const HEAD = '//@version=5\nstrategy("one bar in", overlay=false, default_qty_type=strategy.fixed, default_qty_value=1__DECL__)\n'

function door(source) {
  return memberPaneDefinition({ source, id: DEF_ID, name: 'broker fractional size' })
}
function runOn(source) {
  const d = door(source)
  expect(d.ok, `${d.reason} | ${JSON.stringify(d.runtimeDeclined || null)}`).toBe(true)
  expect(isStrategyWindowDefinition(d.definition), 'the door did not mint the broker document').toBe(true)
  const { installed, errors } = registry.installUserDefinitions([d.definition])
  expect(installed && installed[0], (errors || []).join(' | ')).toBeTruthy()
  try {
    const ctx = { tf: 'D', symbol: SYMBOL, newestBarIsForming: false, historyFromListing: true, ...chartStrategyWindowOf(ROOT) }
    const cols = computeRuntimeColumns(installed[0], BARS, ctx)
    const keys = Object.fromEntries((d.definition.plots || []).map((p) => [p.label, p.key]))
    return { d, cols, keys, rec: runtimeStrategyOf(cols), markers: memberTradeMarkers(cols) }
  } finally {
    registry.uninstallUserDefinition(DEF_ID)
  }
}
const brokerBuild = (source) => buildRuntimeIr(source, { bars: BARS, inputs: {}, symbol: SYMBOL, strategyBroker: true,
  objectTrees: [], ...runtimeClockOpts(false) })
/** The broker run itself, on the same bars with the committed pin ledger: the error that stops it, or null. */
function brokerRunError(source) {
  const built = brokerBuild(source)
  expect(built.ok, JSON.stringify(built.refusal)).toBe(true)
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((x) => x[k])))
  try {
    execute(program, { bars: BARS.length, series, columns: program.columns, confirmed: true, barTimes: BARS.map((x) => x.t),
      historyWindowBars: historyWindowBarsOf(ROOT), minContract: minContractOf(symbolConstants(SYMBOL)) })
  } catch (e) {
    return e
  }
  return null
}

describe('a stated order size that is not a whole number of units, broker on', () => {
  beforeEach(() => {
    for (const f of FLAGS) vi.stubEnv(f, '1')
    __permitRuntimePaneForTests()
    __allowEveryRuntimeScriptForTests()
  })
  afterEach(() => { vi.unstubAllEnvs(); __resetRuntimeAllowList() })

  it('⛔ a stated size that is not a whole number of units is refused by name, never filled as a fraction', () => {
    // one and a half shares, stated by the script; the plot reads the broker, so nothing can stand in for the run
    const sized = (q) => `${HEAD.replace('__DECL__', '')}if close > open and strategy.position_size == 0
    strategy.entry("L", strategy.long, qty=${q})
if strategy.position_size > 0
    strategy.close("L")
plot(strategy.position_size, "now")
`
    // the plot reads the broker, so nothing stands in: the member's run stops with the broker's own words
    let thrown = null
    try { runOn(sized('1.5')) } catch (e) { thrown = e }
    expect(thrown, 'one and a half shares were filled').toBeTruthy()
    expect(thrown.guard).toBe('runtime:strategy-unsettled')
    expect(String(thrown.message)).toContain('a stated quantity of 1.5, which is not a whole number of units')
    expect(String(thrown.message)).toMatch(/has not been measured/)
    // the same answer from the broker run asked directly, with the committed pin ledger; a whole size runs
    expect(brokerRunError(sized('1.5'))).toMatchObject({ guard: 'runtime:strategy-unsettled' })
    expect(brokerRunError(sized('3'))).toBe(null)
    // control: a whole size stated the same way fills, and its marker says that size
    const whole = runOn(sized('3'))
    expect(whole.markers.status).toBe('ok')
    expect(whole.markers.markers[0]).toMatchObject({ side: 'buy', qtyText: '+3' })
    expect(Math.max(...Array.from(whole.cols[whole.keys.now]))).toBe(3)
  })
})
