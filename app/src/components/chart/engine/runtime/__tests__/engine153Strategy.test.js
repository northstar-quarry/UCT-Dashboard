// ⭐⭐ ENGINE 153 — WHAT A STRATEGY READS OF ITS OWN RESULTS, AND WHAT ITS EXITS SELL (hist-check-531 to -549, NYSE:RDDT 1D from its listing).
// Each capture is graded here whole: every plot, every one of its 694 bars, against what TradingView drew.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { createExtremes } from '../brokerExtremes.js'

const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const FACTS = { mintick: 0.01, pointvalue: 1, mincontract: 1 }
const NOW = 1798090000000
const run = (source, bars, opts = {}) => {
  const b = buildRuntimeIr(source, { strategyBroker: true, bars, inputs: {}, tf: 'D', basePeriod: 'D', objectsInRun: true, pane: true, historyFromListing: true,
    newestBarIsForming: false, symbol: { ticker: 'RDDT', exchange: 'NYSE' }, realtimeLedger: true, now: NOW, interpretOpts: { tf: 'D', now: NOW } })
  if (!b.ok) throw new Error(`${b.refusal.guard}: ${b.refusal.message}`)
  const p = lowerIrProgram(b.ir, { historyFromListing: true })
  return execute(p, { bars: bars.length, series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars, (x) => x[k])), columns: p.columns, confirmed: true,
    barTimes: bars.map((x) => x.t), historyFromListing: true, historyWindowBars: 5000, brokerHistory: { fromListing: true, start: 0 }, pointvalue: 1, minContract: 1,
    mintick: 0.01, brokerSymbol: FACTS, brokerFacts: FACTS }, undefined, { now: NOW, ...opts })
}
const none = (x) => x === null || x === undefined || Number.isNaN(x)
const same = (a, b) => (none(a) || none(b) ? none(a) && none(b) : Math.abs(a - b) <= 1e-7 * Math.max(1, Math.abs(b)))

const CASES = [
  [531, 'a drawdown and a run-up, no costs'], [532, 'the same under a percent fee, and each trade\'s own'], [533, 'stops and limits inside the bar'],
  [534, 'an exit already past at a mid-bar entry; two exits, two names'], [535, 'a trade number with no trade behind it, ids, comments, the liquidation price'],
  [536, 'fills on the close; the averages'], [537, 'under a slippage'], [538, 'a part closed'], [539, 'three longs held at once, a buy before a sell'],
  [540, 'the same of shorts'], [541, 'an exit of a newer trade'], [542, 'the same of shorts'], [543, 'a mid-bar entry past its exit, shorts and longs'],
  [544, 'an exit placed after its trade was used up'], [545, 'one left waiting'], [546, 'one moved; an exit and an entry at one open'],
  [547, 'one exit for every trade'], [548, 'half a trade exited'], [549, 'a close by name beside exits; three exits at one open'],
]
describe('graded bar by bar against TradingView', () => {
  it.each(CASES)('hist-check-%i: %s', (n) => {
    const d = JSON.parse(readFileSync(path.join(DIR, `hist-check-${n}-rddt-1d-2026-12-24.json`), 'utf8'))
    const bars = d.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
    const { outputs } = run(d.source.text, bars)
    const rows = new Map(d.plotValues.rows.map((r) => [r[0], r]))
    expect(outputs).toHaveLength(d.plotValues.fields.length - 1)
    const wrong = []
    outputs.forEach((col, k) => bars.forEach((b, i) => { if (!same(col[i], rows.get(b.t)[k + 1])) wrong.push([k, i, col[i], rows.get(b.t)[k + 1]]) }))
    expect(wrong.slice(0, 3)).toEqual([])
    expect(rows.size).toBe(694)
  })
})

const BARS = Array.from({ length: 12 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100 + i, h: 104 + i, l: 98 + i, c: 102 + i, v: 1000 }))
const HEAD = (extra = '') => `//@version=6\nstrategy("t", initial_capital = 100000, default_qty_type = strategy.fixed, default_qty_value = 1, pyramiding = 3${extra})\n`
const TWO = 'if bar_index == 1\n    strategy.entry("A", strategy.long, qty = 2)\nif bar_index == 3\n    strategy.entry("B", strategy.long, qty = 4)\n'
describe('what stays unanswered, by name', () => {
  const stops = (body, extra) => { try { run(HEAD(extra) + body, BARS); return null } catch (e) { return e.message } }
  it('a drawdown where the script runs again after a fill, and after a margin call', () => {
    expect(stops(`${TWO}plot(strategy.max_drawdown)\n`, ', calc_on_order_fills = true')).toMatch(/calc_on_order_fills/)
    expect(stops(`${TWO}plot(strategy.max_drawdown)\n`)).toBeNull()
  })
  it('an open trade\'s profit under a fee per order', () => {
    expect(stops(`${TWO}plot(strategy.opentrades.profit(0))\n`, ', commission_type = strategy.commission.cash_per_order, commission_value = 1')).toMatch(/only a percent one was read/)
  })
  it('an exit of a newer trade beside one exit for every trade, or two exits on one trade', () => {
    expect(stops(`${TWO}strategy.exit("XB", "B", limit = 106)\nstrategy.exit("ALL", stop = 50)\nplot(strategy.closedtrades)\n`)).toMatch(/Q-S1h|two exits|one exit for every trade/)
  })
  it('a further exit on an entry whose own exit has sold its size already', () => {
    const src = `${TWO}if bar_index == 3\n    strategy.exit("XB", "B", limit = 106)\n`
    expect(stops(`${src}plot(strategy.position_size)\n`)).toBeNull()
    expect(stops(`${src}if bar_index == 8\n    strategy.exit("XC", "B", limit = 200)\nplot(strategy.position_size)\n`)).toMatch(/what is left to it/)
  })
  it('a trade asked for by a number the script works out as it runs is the broker\'s, whatever holds it', () => {
    const o = run(`${HEAD()}${TWO}var n = 0\nif bar_index > 5\n    n := 1\nm = switch bar_index % 2\n    0 => 0\n    => 1\nplot(strategy.opentrades.size(n))\nplot(strategy.opentrades.size(m))\n`, BARS).outputs
    expect([o[0][5], o[0][6], o[1][8], o[1][9]]).toEqual([2, 4, 2, 4])
  })
})

describe('the tracker', () => {
  it('keeps nothing between two strategies and starts at the capital', () => {
    const a = createExtremes(1000)
    const t = { price: 10, qty: 5, dir: 1, fee: 0 }
    a.beginBar(); a.entered([t], t, 1); a.reach([t], 8, 1); a.reach([t], 13, 1)
    expect([a.most.drawdown, a.most.runup, t.worst, t.best, a.most.long, a.most.short]).toEqual([10, 15, 10, 15, 5, 0])
    expect(createExtremes(1000).most.drawdown).toBe(0)
  })
})

describe('the account currency', () => {
  const src = (c) => `//@version=5\nstrategy("t", currency = currency.${c})\nif close > open\n    strategy.entry("L", strategy.long)\nplot(strategy.position_size)\n`
  const build = (c, more) => buildRuntimeIr(src(c), { strategyBroker: true, inputs: {}, tf: 'D', basePeriod: 'D', pane: true, ...more })
  const BARS = [{ t: '2026-01-05', o: 1, h: 2, l: 1, c: 2, v: 1 }]
  it('pasted, before a chart is known: dollars pass, any other is refused by name', () => {
    expect(build('USD', { bars: [], symbolAtBind: true }).ok).toBe(true)
    expect(build('EUR', { bars: [], symbolAtBind: true }).refusal.message).toMatch(/account currency other than the symbol's/)
  })
  it('⛔ on a chart whose own currency is not known, dollars are refused by name too', () => {
    expect(build('USD', { bars: BARS, symbol: { ticker: 'X', exchange: 'NOWHERE' } }).refusal.message).toMatch(/account currency other than the symbol's/)
    expect(build('USD', { bars: BARS, symbol: { ticker: 'RDDT', exchange: 'NYSE' } }).ok).toBe(true)
  })
})
