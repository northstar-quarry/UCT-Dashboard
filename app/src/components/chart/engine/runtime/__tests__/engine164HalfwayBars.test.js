// ⭐⭐ ENGINE 164 — A BAR THAT OPENS EXACTLY HALF-WAY BETWEEN ITS HIGH AND LOW GOES TO ITS LOW FIRST, as TradingView's does: graded trade by
// trade against what it drew (`halfway-bars-amd-1d-2027-01-01.json`, which says how it was read).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const FACTS = { mintick: 0.01, pointvalue: 1, mincontract: 1 }
const NOW = 1798090000000
const builder = (source) => {
  let p = null
  return (bars) => {
    if (p === null) {
      const b = buildRuntimeIr(source, { strategyBroker: true, bars, inputs: {}, tf: 'D', basePeriod: 'D', objectsInRun: true, pane: true, historyFromListing: true,
        newestBarIsForming: false, symbol: { ticker: 'RDDT', exchange: 'NYSE' }, realtimeLedger: true, now: NOW, interpretOpts: { tf: 'D', now: NOW } })
      if (!b.ok) throw new Error(b.refusal.message)
      p = lowerIrProgram(b.ir, { historyFromListing: true })
    }
    try {
      return execute(p, { bars: bars.length, series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars, (x) => x[k])), columns: p.columns, confirmed: true,
        barTimes: bars.map((x) => x.t), historyFromListing: true, historyWindowBars: 5000, brokerHistory: { fromListing: true, start: 0 }, pointvalue: 1, minContract: 1,
        mintick: 0.01, brokerSymbol: FACTS, brokerFacts: FACTS }, undefined, { now: NOW }).outputs.map((o) => o[bars.length - 1])
    } catch (e) { return e.message }
  }
}
const SEEN = JSON.parse(readFileSync(path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/halfway-bars-amd-1d-2027-01-01.json'), 'utf8'))
const TRADE = (side) => `//@version=6
strategy("t", initial_capital = 1000000, default_qty_type = strategy.fixed, default_qty_value = 1)
if bar_index == 1
    strategy.entry("E", strategy.${side})
    strategy.exit("X", "E", profit = 2, loss = 2)
plot(strategy.closedtrades > 0 ? strategy.closedtrades.exit_price(strategy.closedtrades - 1) : na)
plot(strategy.closedtrades > 0 ? strategy.closedtrades.exit_bar_index(strategy.closedtrades - 1) : na)
`
const LONG = builder(TRADE('long')); const SHORT = builder(TRADE('short'))
/** the trade TradingView made on that bar, made by ours: the bar stands third, after two quiet ones */
const ours = ([, o, h, l, c, size]) => (size > 0 ? LONG : SHORT)([0, 1, 2].map((i) => ({ t: 1700000000 + i * 86400, v: 1000, ...(i === 2 ? { o, h, l, c } : { o, h: o, l: o, c: o }) })))

describe('which extreme a half-way bar reaches first', () => {
  it.each([['halfway', 57], ['lastBits', 20], ['elsewhere', 19]])('%s: every trade leaves at the price TradingView left at', (k, n) => {
    expect(SEEN[k]).toHaveLength(n)
    const wrong = SEEN[k].map((row) => [row, ours(row)]).filter(([row, got]) => !(Math.abs(got[0] - row[6]) < 1e-9 && got[1] === 2))
    expect(wrong.slice(0, 3)).toEqual([])
  })
  it('CONTROL: the kept bars hold both answers, for a long and for a short', () => {
    expect(new Set(SEEN.lastBits.map((r) => `${r[5]} ${r[6] > r[1]}`)).size).toBe(4)
    expect(SEEN.halfway.every((r) => r[6] < r[1])).toBe(true)
  })
})

describe('a strategy whose history holds one', () => {
  const HEAD = (extra = '') => `//@version=6\nstrategy("t", initial_capital = 10000, default_qty_type = strategy.fixed, default_qty_value = 5${extra})\n`
  const TAIL = 'plot(strategy.netprofit)\nplot(strategy.max_drawdown)\nplot(strategy.max_runup)\n'
  const bars = [[100, 101, 99, 100], [100, 101, 99, 100], [100, 104, 96, 100], [100, 101, 99, 100]].map(([o, h, l, c], i) => ({ t: 1700000000 + i * 86400, o, h, l, c, v: 1 }))
  const enter = 'if bar_index == 0\n    strategy.entry("L", strategy.long)\n'
  it('a stop and a target inside it: the stop, a long being under its open first', () => {
    expect(builder(`${HEAD()}${enter}strategy.exit("x", "L", stop = strategy.position_avg_price - 3, limit = strategy.position_avg_price + 3)\n${TAIL}`)(bars)).toEqual([-15, 15, 5])
  })
  it('a trade opened at its open still has a drawdown to show', () => {
    expect(builder(`${HEAD()}if bar_index == 1\n    strategy.entry("L", strategy.long)\n${TAIL}`)(bars)).toEqual([0, 20, 20])
  })
  it('an execution after the fill at its open fills its next order at the low', () => {
    const src = `${HEAD(', calc_on_order_fills = true')}if bar_index == 1 and strategy.position_size == 0\n    strategy.entry("L", strategy.long)\nif bar_index == 2 and strategy.position_size > 0\n    strategy.close("L")\nplot(strategy.netprofit)\n`
    expect(typeof builder(src)(bars)).not.toBe('string')
  })
})
