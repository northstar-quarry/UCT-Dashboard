// What a strategy trades with is a setting: capital, order size, pyramiding, commission, slippage.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import * as registry from '../../nativeRegistry'
import { projectMemberDocument } from '../../memberDocumentProjection'
import { stripParamInputs } from '../../paramInputs'
import { computeRuntimeColumns } from '../runtimeColumns'
import { runtimeInputValues } from '../runtimeInputs'
import { runtimeStrategyOf } from '../strategyRecord'
import { strategySettingsOf, withStrategySettings, withStrategyValues, STRATEGY_KEYS as K } from '../strategyProperties'

vi.setConfig({ testTimeout: 120000 })
const ID = 'u_strategy-properties'
const script = (decl, entry = 'strategy.entry("L", strategy.long)') => ['//@version=5', `strategy("t", overlay = true${decl})`,
  'if bar_index % 10 == 3', `    ${entry}`, 'if bar_index % 10 == 8', '    strategy.close("L")', 'plot(ta.sma(close, 3), "sma")', ''].join('\n')
const TEN = ', initial_capital = 100000, default_qty_type = strategy.percent_of_equity, default_qty_value = 10'
const BARS = Array.from({ length: 60 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100 + i, h: 102 + i, l: 99 + i, c: 101 + i, v: 1000 }))
const CTX = { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: { ticker: 'RDDT', exchange: 'NYSE', mintick: 0.01, pointvalue: 1 }, historyWindowBars: 60 }

beforeEach(() => { for (const f of ['OBJECTS_ONLY_PANE', 'RUNTIME_PANE', 'STRATEGY_BROKER']) vi.stubEnv(`VITE_PINE_${f}_ENABLED`, '1') })
afterEach(() => { registry.uninstallUserDefinition(ID); vi.unstubAllEnvs() })

const install = (source) => {
  const d = memberPaneDefinition({ source, id: ID, name: 'T' })
  expect(d.ok, d.reason).toBe(true)
  const { installed, errors } = registry.installUserDefinitions([d.definition])
  expect(errors).toEqual([])
  return installed[0]
}
const run = (def, inputs) => runtimeStrategyOf(computeRuntimeColumns(def, BARS, { ...CTX, runtimeInputs: runtimeInputValues(def, inputs) }))

describe('what a strategy trades with is a setting', () => {
  it('lists what the declaration says, each at its own default', () => {
    const got = Object.fromEntries(strategySettingsOf(script(`${TEN}, pyramiding = 2, commission_type = strategy.commission.cash_per_order, commission_value = 1.5, slippage = 3`))
      .map((s) => [s.key, s.default]))
    expect(got).toEqual({ [K.capital]: 100000, [K.size]: 10, [K.sizeType]: 'percent_of_equity', [K.pyramiding]: 2, [K.fee]: 1.5,
      [K.feeType]: 'cash_per_order', [K.slippage]: 3 })
  })

  it('and its Pine version\'s where the declaration is silent', () => {
    const got = Object.fromEntries(strategySettingsOf(script('')).map((s) => [s.key, s.default]))
    expect(got).toMatchObject({ [K.capital]: 1000000, [K.size]: 1, [K.sizeType]: 'fixed', [K.fee]: 0, [K.feeType]: 'percent' })
  })

  it('offers no order size where every entry has its own', () => {
    const keys = (entry) => strategySettingsOf(script(TEN, entry)).map((s) => s.key)
    expect(keys('strategy.entry("L", strategy.long, qty = 5)')).not.toContain(K.size)
    expect(keys('strategy.entry("L", strategy.long, 5)')).not.toContain(K.size)
    expect(keys('strategy.entry("L", strategy.long, comment = "a")')).toContain(K.size)
    expect(keys('strategy.entry("L", strategy.long, comment = str.format("{0},{1}", 1, 2))')).toContain(K.size)
  })

  it('⛔ an indicator, a strategy with no orders and a name the script uses itself: none', () => {
    expect(strategySettingsOf('//@version=5\nindicator("i")\nplot(close)\n')).toEqual([])
    expect(strategySettingsOf('//@version=5\nstrategy("s")\nplot(close)\n')).toEqual([])
    expect(strategySettingsOf(script(TEN).replace('plot(', `${K.capital} = 3\nplot(`)).map((s) => s.key)).not.toContain(K.capital)
  })

  it('⭐ the installed strategy offers them, and nothing of them is stored', () => {
    const def = install(script(TEN))
    expect(def.inputs.filter((i) => i.fromStrategy).map((i) => i.key)).toEqual(Object.values(K))
    expect(withStrategySettings(def)).toBe(def)
    expect(stripParamInputs(def).inputs.some((i) => i.fromStrategy)).toBe(false)
  })

  it('⛔ with the broker off there are no trades, so none is offered', () => {
    vi.stubEnv('VITE_PINE_STRATEGY_BROKER_ENABLED', '')
    const doc = { id: 'u_x', version: 1, compute: { kind: 'runtime', source: script(TEN), outputs: {} }, inputs: [], plots: [], meta: {} }
    expect(projectMemberDocument(doc).inputs.some((i) => i.fromStrategy)).toBe(false)
    vi.stubEnv('VITE_PINE_STRATEGY_BROKER_ENABLED', '1')
    expect(projectMemberDocument(doc).inputs.some((i) => i.fromStrategy)).toBe(true)
  })

  it('⭐⭐ a moved one is what the run trades with', () => {
    const def = install(script(TEN))
    const first = (r) => r.trades[0]
    const base = run(def, {})
    expect(base.settings.initial_capital).toBe(100000)
    expect(first(base).qty).toBe(Math.floor(10000 / 104))
    expect(first(run(def, { [K.size]: 20 })).qty).toBe(Math.floor(20000 / 104))
    expect(first(run(def, { [K.capital]: 50000 })).qty).toBe(Math.floor(5000 / 104))
    expect(first(run(def, { [K.size]: 7, [K.sizeType]: 'fixed' })).qty).toBe(7)
    expect(first(run(def, { [K.fee]: 2, [K.feeType]: 'cash_per_contract' })).commission).toBeGreaterThan(0)
    expect(first(run(def, { [K.slippage]: 5 })).entryPrice).toBeCloseTo(first(base).entryPrice + 0.05, 6)
  })

  it('an untouched setting, or a value it cannot take, leaves the declaration as it was written', () => {
    const cfg = { initialCapital: 1, commission: { type: null, value: 0 }, defaulted: {} }
    for (const given of [null, {}, { other: 3 }, { [K.capital]: 0 }, { [K.size]: 'x' }, { [K.sizeType]: 'lots' }, { [K.slippage]: 1.5 }, { [K.pyramiding]: -1 }]) {
      expect(withStrategyValues(cfg, given)).toBe(cfg)
    }
    expect(withStrategyValues(cfg, { [K.fee]: 1 }).commission).toEqual({ type: 'percent', value: 1 })
  })
})
