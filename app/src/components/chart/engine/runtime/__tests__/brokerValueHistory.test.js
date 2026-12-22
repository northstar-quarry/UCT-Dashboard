// app/src/components/chart/engine/runtime/__tests__/brokerValueHistory.test.js
//
// ─── ⭐⭐ Engine 121 — THE PAST OF A BROKER VALUE (`strategy.position_size[1]`) ───────────────────────────
//
// "Did the position change on this bar" is how most strategies that manage their own exits are written:
// `strategy.position_size > 0 and strategy.position_size[1] == 0`. With the strategy broker ON the run still
// refused the script whole (`pine:strategy-call`), because `[1]` of a name the run holds no variable for took the
// column path, which has no broker. The value on each bar is the one the broker hands the script there (B-VAL), and
// `[k]` is Pine's series subscript over it, so the front end now commits it once per bar on the line that reads it
// (`pineRuntimeFrontend.js`, `case 'offset'`).
//
// Every script here is ours, written for this file. Each expectation is worked by hand from the bars: the fills
// from the two rules the strategy states (an order placed on a bar fills at the next bar's open), the plots from
// each other (`before` on a bar is `now` on the bar before it).
//
// ⛔ CONTROLS. The same strategy written with a variable the script keeps itself (`var` + `:=`, a path this lane
// already served) must give the same fills. Where the committed value is not certainly the bar's, the build
// refuses in words: a strategy whose fills can land after the script ran on a bar, a read inside a nested block,
// a read inside a function. With the broker off nothing changes.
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
import { brokerFillsAfterRun } from '../../ast/strategyBroker.js'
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
const DEF_ID = 'u_broker-value-history'

const HEAD = '//@version=5\nstrategy("one bar in", overlay=false, default_qty_type=strategy.fixed, default_qty_value=1__DECL__)\n'
/** Buy one share after an up bar when flat; close it on the first bar the position is seen open. */
const DIRECT = `${HEAD}if close > open and strategy.position_size == 0
    strategy.entry("L", strategy.long)
justOpened = strategy.position_size > 0 and strategy.position_size[1] == 0
if justOpened
    strategy.close("L"__CLOSE__)
plot(strategy.position_size, "now")
plot(strategy.position_size[1], "before")
plot(strategy.position_size[2], "two back")
plot(strategy.position_size[0], "same bar")
`
/** The same strategy, the position kept in the script's own variable (served before this engine). */
const OWN_VARIABLE = `${HEAD}var float held = na
held := strategy.position_size
if close > open and held == 0
    strategy.entry("L", strategy.long)
justOpened = held > 0 and held[1] == 0
if justOpened
    strategy.close("L")
plot(held, "now")
`
/** No plot at all: the orders are its only output. */
const ORDERS_ONLY = `${HEAD}if close > open and strategy.position_size == 0
    strategy.entry("L", strategy.long)
if strategy.position_size > 0 and strategy.position_size[1] == 0
    strategy.close("L")
`
const NESTED = `${HEAD}var float seen = na
if close > open
    seen := strategy.position_size[1]
if close > open and strategy.position_size == 0
    strategy.entry("L", strategy.long)
plot(seen, "seen")
`
const IN_FUNCTION = `${HEAD}before() => strategy.position_size[1]
if close > open and strategy.position_size == 0
    strategy.entry("L", strategy.long)
plot(before(), "before")
`
const src = (s, { decl = '', close = '' } = {}) => s.replace('__DECL__', decl).replace('__CLOSE__', close)

/** The fills the strategy's own two rules give, worked from the bars alone: flat after an up bar `i` buys at the
 *  open of `i + 1`; that bar sees the position open for the first time and closes it at the open of `i + 2`. */
function fillsByHand(bars) {
  const out = []
  let i = 0
  while (i < bars.length) {
    if (!(bars[i].c > bars[i].o)) { i += 1; continue }
    if (i + 1 < bars.length) out.push({ time: bars[i + 1].t, side: 'buy', price: bars[i + 1].o })
    if (i + 2 < bars.length) out.push({ time: bars[i + 2].t, side: 'sell', price: bars[i + 2].o })
    i += 2
  }
  return out
}

function door(source) {
  return memberPaneDefinition({ source, id: DEF_ID, name: 'broker value history' })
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
const fillsOf = (markers) => markers.markers.map((m) => ({ time: m.time, side: m.side, price: m.price }))

describe('the past of a broker value, broker on', () => {
  beforeEach(() => {
    for (const f of FLAGS) vi.stubEnv(f, '1')
    __permitRuntimePaneForTests()
    __allowEveryRuntimeScriptForTests()
  })
  afterEach(() => { vi.unstubAllEnvs(); __resetRuntimeAllowList() })

  it('the bars can tell the strategies apart (non-vacuity)', () => {
    const want = fillsByHand(BARS)
    expect(BARS.length).toBeGreaterThan(300)
    expect(want.length).toBeGreaterThan(100)
    expect(want.filter((f) => f.side === 'sell').length).toBeGreaterThan(50)
  })

  it('⭐ `strategy.position_size[1]` is the value the script read on the bar before, on every bar', () => {
    const { cols, keys, rec } = runOn(src(DIRECT))
    expect(rec.refusals || []).toEqual([])
    const now = cols[keys.now]
    const before = cols[keys.before]
    const twoBack = cols[keys['two back']]
    const same = cols[keys['same bar']]
    expect(now).toHaveLength(BARS.length)
    // the position does move on these bars: 0 and 1 both occur
    expect(new Set(Array.from(now))).toEqual(new Set([0, 1]))
    // before history begins the past is `na`, never 0
    expect(Number.isNaN(before[0])).toBe(true)
    expect(Number.isNaN(twoBack[0])).toBe(true)
    expect(Number.isNaN(twoBack[1])).toBe(true)
    for (let i = 0; i < BARS.length; i += 1) {
      expect(same[i], `bar ${i} [0]`).toBe(now[i])
      if (i >= 1) expect(before[i], `bar ${i} [1]`).toBe(now[i - 1])
      if (i >= 2) expect(twoBack[i], `bar ${i} [2]`).toBe(now[i - 2])
    }
  })

  it('⭐ its fills are the ones worked by hand from the bars: in at the next open, out at the open after', () => {
    const { markers, rec } = runOn(src(DIRECT))
    expect(markers.status).toBe('ok')
    const want = fillsByHand(BARS)
    const got = fillsOf(markers)
    expect(got.map((f) => `${f.time} ${f.side}`)).toEqual(want.map((f) => `${f.time} ${f.side}`))
    // at that bar's open, on the tick grid (an open of 62.875 fills at 62.88: half a cent at most, B-ROUND)
    for (let k = 0; k < want.length; k += 1) expect(Math.abs(got[k].price - want[k].price), `fill ${k}`).toBeLessThan(0.0051)
    // what TradingView writes on each marker: the entry's id and +1, the close's own text and -1
    expect(markers.markers[0]).toMatchObject({ label: 'L', qtyText: '+1', side: 'buy' })
    expect(markers.markers[1]).toMatchObject({ label: 'Close entry(s) order L', qtyText: '-1', side: 'sell' })
    // nothing rests on a rule the ledger does not pin: the run finished with a record and no refusal
    expect(rec.trades.length).toBe(want.filter((f) => f.side === 'buy').length)
  })

  it('⛔ control: the same strategy with the position kept in its own variable fills on the same bars', () => {
    const a = runOn(src(DIRECT))
    const b = runOn(src(OWN_VARIABLE))
    expect(b.markers.status).toBe('ok')
    expect(fillsOf(a.markers)).toEqual(fillsOf(b.markers))
    expect(Array.from(a.cols[a.keys.now])).toEqual(Array.from(b.cols[b.keys.now]))
  })

  it('⭐ a strategy with no plot at all draws its fill markers, on the bars worked by hand', () => {
    const { markers, d } = runOn(src(ORDERS_ONLY))
    expect((d.definition.plots || []).filter((p) => p.hidden !== true)).toEqual([])
    expect(markers.status).toBe('ok')
    expect(fillsOf(markers).map((f) => `${f.time} ${f.side}`)).toEqual(fillsByHand(BARS).map((f) => `${f.time} ${f.side}`))
  })

  it('⛔ a strategy whose fills can land after the script ran on a bar refuses in words, naming what it sets', () => {
    for (const [opts, word] of [
      [{ decl: ', process_orders_on_close=true' }, 'process_orders_on_close'],
      [{ decl: ', calc_on_order_fills=true' }, 'calc_on_order_fills'],
      [{ close: ', immediately=true' }, 'immediately'],
    ]) {
      const built = brokerBuild(src(DIRECT, opts))
      expect(built.ok, word).toBe(false)
      expect(built.refusal.guard, word).toBe('runtime:strategy-value')
      expect(built.refusal.message, word).toContain(`\`${word}\``)
      expect(built.refusal.message, word).toMatch(/has not been measured on TradingView/)
      // the line of the read itself, so a member can find it
      expect(built.refusal.line, word).toBe(5)
      // and the door draws nothing from it
      const d = door(src(DIRECT, opts))
      expect(d.ok, word).toBe(false)
      expect(String((d.runtimeDeclined || {}).why), word).toContain(word)
    }
    // the same three settings WITHOUT a read of the past are not refused by this rule
    for (const opts of [{ decl: ', process_orders_on_close=true' }, { close: ', immediately=true' }]) {
      const plain = src(DIRECT, opts).split('\n').filter((l) => !/position_size\[/.test(l)).join('\n')
        .replace('if justOpened', 'if strategy.position_size > 0')
      const built = brokerBuild(plain)
      expect(built.ok, JSON.stringify(built.refusal)).toBe(true)
    }
  })

  it('⛔ a read with no place to commit it once per bar refuses in words: a nested block, a function body', () => {
    for (const s of [NESTED, IN_FUNCTION]) {
      const built = brokerBuild(src(s))
      expect(built.ok).toBe(false)
      expect(built.refusal.guard).toBe('runtime:strategy-value')
      expect(built.refusal.message).toMatch(/no place to commit one \(inside a nested block or a function body\)/)
    }
  })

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

  it('the three settings, in words, and none', () => {
    expect(brokerFillsAfterRun({ processOrdersOnClose: true }, false)).toMatch(/process_orders_on_close/)
    expect(brokerFillsAfterRun({ calcOnOrderFills: true }, false)).toMatch(/calc_on_order_fills/)
    expect(brokerFillsAfterRun({}, true)).toMatch(/immediately/)
    expect(brokerFillsAfterRun({ processOrdersOnClose: false, calcOnOrderFills: false }, false)).toBe(null)
    expect(brokerFillsAfterRun(null, false)).toBe(null)
  })
})

describe('the past of a broker value, broker off', () => {
  beforeEach(() => {
    for (const f of FLAGS.slice(0, 2)) vi.stubEnv(f, '1')
    __permitRuntimePaneForTests()
    __allowEveryRuntimeScriptForTests()
  })
  afterEach(() => { vi.unstubAllEnvs(); __resetRuntimeAllowList() })

  it('⛔ nothing changes: the script is refused as a strategy value, as before', () => {
    const d = door(src(DIRECT))
    expect(d.ok).toBe(false)
    expect(d.guard).toBe('pine:strategy-call')
    const built = buildRuntimeIr(src(DIRECT), { bars: BARS, inputs: {}, symbol: SYMBOL, objectTrees: [], ...runtimeClockOpts(false) })
    expect(built.ok).toBe(false)
    expect(built.refusal.guard).toBe('pine:strategy-call')
  })
})
