// A percent-of-equity size and a partial exit under a percent commission AND a slippage, and a part that is not a whole number of
// units: [B-QTY-COST], [B-QTY-PART], [B-PART-COST], [B-SAME-STOP] (engine 128). THE EVIDENCE first: three scripts of our own replayed on
// TradingView's own RDDT history, every row read off TradingView matched. Then each rule on hand-built bars with the arithmetic beside
// it, and every neighbouring combination nobody measured, still refused by name.
//
// Pins are the TEST-ONLY predicate unless a test says `ledger`.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import SEEN from './sizeChecksRddt.json'

const REPO = path.resolve(__dirname, '../../../../../../..')
const SYMBOL = { ticker: 'RDDT', exchange: 'NYSE' }
const T0 = 1700000000
const ALL = () => true
const barsOf = (rows) => rows.map(([o, h, l, c], i) => ({ t: T0 + i * 86400, o, h, l, c, v: 1000 }))

const run = (src, { bars, pins = ALL, minContract = 1 }) => {
  const built = buildRuntimeIr(src, { bars, inputs: {}, symbol: SYMBOL, strategyBroker: true, objectTrees: [] })
  if (!built.ok) return { err: { message: JSON.stringify(built.refusal) } }
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
  const ctx = { bars: bars.length, series, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t), historyWindowBars: 5000, ...(minContract === null ? {} : { minContract }) }
  try {
    const res = execute(program, ctx, undefined, { brokerPinned: pins })
    return { cols: res.outputs.map((o) => Array.from(o)), trades: res.broker.record.trades, orders: res.broker.record.orders, used: res.broker.record.rulesUsed }
  } catch (err) { return { err } }
}
const served = (src, o) => { const r = run(src, o); expect(r.err, r.err && r.err.message).toBeUndefined(); return r }
/** each trade as [units, entry, exit, fee] */
const tradesOf = (src, o) => served(src, o).trades.map((t) => [t.qty, t.entry.price, t.exit ? t.exit.price : null, Number(t.commission.toFixed(3))])
const stops = (src, o, row, words) => {
  const { err } = run(src, o)
  expect(err, 'the run did not stop').toBeDefined()
  expect(err.guard).toBe('runtime:strategy-unsettled')
  expect(err.message).toContain(`unsettled: ${row}`)
  if (words) expect(err.message).toMatch(words)
}

// ─── the evidence ────────────────────────────────────────────────────────────
describe('three scripts of our own on NYSE:RDDT 1D: every row TradingView showed, bar for bar', () => {
  const RDDT = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/vendor/harness/w9-x2-partial-rddt-1d-2026-11-15.json'), 'utf8'))
    .bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
  const replay = (n) => {
    const src = SEEN.scripts[n]
    const { cols, used } = served(src, { bars: RDDT })
    const titles = [...src.matchAll(/^\s*plot\(.*"([A-Z]\w+)"/gm)].map((m) => m[1])
    expect(titles).toHaveLength(cols.length)
    const at = (code, k) => cols[titles.findIndex((t) => t.startsWith(code))][k]
    const same = []; let rows = 0
    // TradingView's text form holds 5 decimals; the equity of a 100,000,000 account is held to 1e-4 of a dollar
    const eq = (k, what, ours, theirs, tol = 1e-6) => { if (!(ours === theirs || Math.abs(ours - theirs) <= tol)) same.push([k, what, ours, theirs]) }
    return { used, at, eq, rows: (need, read) => { for (const r of SEEN.rows[n]) if (need(r) < RDDT.length) { rows += 1; read(r) } expect(same).toEqual([]); return rows } }
  }

  it('[B-QTY-COST] 38 entries at 50% of equity, 0.2% and 40 ticks: the size, both fills, the profit, the fee, the equity', () => {
    const { at, eq, rows, used } = replay('1')
    let long = 0
    expect(rows((r) => r[0] + 5, ([k, , equity, size, , avg, exit, profit, fee]) => {
      if (size > 0) long += 1
      eq(k, 'equity', at('S08', k), equity, 1e-4); eq(k, 'size', at('S03', k + 1), size); eq(k, 'average', at('S04', k + 1), avg)
      eq(k, 'exit', at('S15', k + 5), exit); eq(k, 'profit', at('S17', k + 5), profit, 1e-4); eq(k, 'fee', at('S18', k + 5), fee, 1e-4)
    })).toBe(38)
    expect(long).toBe(19)
    expect(used).toContain('B-QTY-COST')
  })
  it('[B-QTY-PART] 32 turns of ten sizes, by strategy.exit and by strategy.close: what is held, and the two trades it makes', () => {
    const { at, eq, rows, used } = replay('2')
    expect(rows((r) => r[0] * 12 + 11, ([turn, , , , ...v]) => {
      const b = turn * 12
      ;[3, 5, 6, 9, 10].forEach((d, i) => eq(b, `held on ${d}`, at('S03', b + d), v[i]))
      ;[3, 6, 10].forEach((d, i) => eq(b, `closed on ${d}`, at('S06', b + d), v[5 + i]))
      eq(b, 'part', at('S16', b + 6), v[8]); eq(b, 'last', at('S16', b + 10), v[9])
    })).toBe(32)
    expect(used).toContain('B-QTY-PART')
  })
  it('[B-PART-COST] [B-SAME-STOP] 90 bars on which a trade changed: limit, stop, market and bracket parts, price, fee and net', () => {
    const { at, eq, rows, used } = replay('3')
    expect(rows((r) => r[0], ([k, , , size, avg, n, net, equity, xp, q, profit, fee, xp2, fee2]) => {
      eq(k, 'size', at('S03', k), size); if (avg !== null) eq(k, 'average', at('S04', k), avg)
      eq(k, 'closed', at('S06', k), n); eq(k, 'net', at('S07', k), net); eq(k, 'equity', at('S08', k), equity)
      eq(k, 'exit', at('S15', k), xp); eq(k, 'units', at('S16', k), q); eq(k, 'profit', at('S17', k), profit); eq(k, 'fee', at('S18', k), fee)
      eq(k, 'exit before', at('S24', k), xp2); eq(k, 'fee before', at('S27', k), fee2)
    })).toBe(90)
    expect(used).toEqual(expect.arrayContaining(['B-PART-COST', 'B-SAME-STOP']))
  })
})

// ─── by hand ─────────────────────────────────────────────────────────────────
// 1: closes at 100, the signal. 2: opens at 100, the entry. 3..: as each test says. A tick is 0.01.
const FLAT = [100, 101, 99, 100]
const B = (...rows) => barsOf([FLAT, FLAT, FLAT, ...rows, ...Array.from({ length: 4 }, () => rows[rows.length - 1] || FLAT)])
const BOTH = 'commission_type = strategy.commission.percent, commission_value = 1, slippage = 10'
const FEE = 'commission_type = strategy.commission.percent, commission_value = 1'
const SLIP = 'slippage = 10'
const decl = (size, costs) => `//@version=6\nstrategy("t", initial_capital = 100000, ${size}, pyramiding = 2, margin_long = 0, margin_short = 0${costs ? `, ${costs}` : ''})\n`
const PCT = 'default_qty_type = strategy.percent_of_equity, default_qty_value = 50'
const N = (n) => `default_qty_type = strategy.fixed, default_qty_value = ${n}`
const LONG = 'if bar_index == 1\n    strategy.entry("L", strategy.long)\n'
const SHORT = 'if bar_index == 1\n    strategy.entry("L", strategy.short)\n'
const EXITS = (...lines) => `if bar_index == 2\n${lines.map((l) => `    ${l}\n`).join('')}`
const SIZE = 'plot(strategy.position_size)\n'
/** each closed trade in its own order: the command that closed it, its units, its price */
const show = (r) => r.trades.filter((t) => t.exit).map((t, i) => [r.orders.find((o) => o.closed.includes(i)).id, t.qty, t.exit.price])

describe('[B-QTY-COST] a percent size under both costs', () => {
  it('a long buys at the close plus the slippage, a short sells at the close less it, the fee in both', () => {
    // 50,000 / (100.1 x 1.01) = 494.55; 50,000 / (99.9 x 1.01) = 495.54
    expect(served(decl(PCT, BOTH) + LONG + SIZE, { bars: B() }).cols[0][2]).toBe(494)
    expect(served(decl(PCT, BOTH) + SHORT + SIZE, { bars: B() }).cols[0][2]).toBe(-495)
  })
  it('[B-QTY-SLIP] slippage alone: a long at the close plus it, a short with no trade open at the close less it (size-check-6)', () => {
    // 50,000 / 100.1 = 499.5; 50,000 / 99.9 = 500.5; the close alone gives 500 for both
    expect(served(decl(PCT, SLIP) + LONG + SIZE, { bars: B() }).cols[0][2]).toBe(499)
    expect(served(decl(PCT, 'slippage = 30') + SHORT + SIZE, { bars: B() }).cols[0][2]).toBe(-501)
  })
  it('a short beside an open trade, a cash size, a limit entry, a second entry (engine 158); refused still under a per-order fee', () => {
    expect(tradesOf(decl(PCT, SLIP) + SHORT + 'if bar_index == 3\n    strategy.entry("M", strategy.short)\n' + SIZE, { bars: B() })).toEqual([[500, 99.9, null, 0], [500, 99.9, null, 0]])
    expect(tradesOf(decl('default_qty_type = strategy.cash, default_qty_value = 5000', BOTH) + LONG + SIZE, { bars: B() })).toEqual([[49, 100.1, null, 49.049]])
    expect(tradesOf(decl(PCT, BOTH) + 'if bar_index == 1\n    strategy.entry("L", strategy.long, limit = 99)\n' + SIZE, { bars: B([100, 100.5, 98.5, 99]) })).toEqual([[500, 99, null, 495]])
    stops(decl(PCT, 'commission_type = strategy.commission.cash_per_order, commission_value = 1, slippage = 10') + LONG + SIZE, { bars: B() }, 'W9-K3')
    expect(tradesOf(decl(PCT, BOTH) + LONG + 'if bar_index == 3\n    strategy.entry("M", strategy.long)\n' + SIZE, { bars: B() })).toEqual([[494, 100.1, null, 494.494], [491, 100.1, null, 491.491]])
  })
})

describe('[B-QTY-PART] a part that is not a whole number of units', () => {
  const left = (n, pct, how = 'exit', o = {}) => run(decl(N(n)) + LONG
    + EXITS(how === 'exit' ? `strategy.exit("A", "L", qty_percent = ${pct}, limit = 50)` : `strategy.close("L", qty_percent = ${pct})`) + SIZE, { bars: B(), ...o })
  it('is rounded down, never under one unit, the same by exit and by close', () => {
    for (const how of ['exit', 'close']) {
      // 24.5 sells 24; 1.5 sells 1; 0.75 sells 1; 0.5 of the only unit sells it
      expect([[49, 50], [3, 50], [3, 25], [1, 50]].map(([n, p]) => { const r = left(n, p, how); expect(r.err, r.err && r.err.message).toBeUndefined(); return r.cols[0][3] })).toEqual([25, 2, 2, 0])
    }
  })
  it('a short the same (hist-check-753); refused still: a symbol that trades in parts of a unit or whose unit is not known, a close of a trade already partly closed', () => {
    for (const cmd of ['strategy.exit("A", "L", qty_percent = 50, stop = 50)', 'strategy.close("L", qty_percent = 50)']) {
      expect(tradesOf(decl(N(3)) + SHORT + EXITS(cmd) + SIZE, { bars: B() })).toEqual([[1, 100, 100, 0], [2, 100, null, 0]])
    }
    for (const minContract of [0.001, 100, null]) {
      expect(left(3, 50, 'exit', { minContract }).err.message).toMatch(/50% of 3, which is not a whole number of units/)
      expect(left(3, 50, 'close', { minContract }).err.message).toMatch(/50% of 3, which is not a whole number of units/)
    }
    stops(decl(N(9)) + LONG + EXITS('strategy.close("L", qty_percent = 50)') + 'if bar_index == 4\n    strategy.close("L", qty_percent = 50)\n' + SIZE,
      { bars: B() }, 'W9-X2', /50% of 5, which is not a whole number of units/)
    // (an exit's percentage is of the size at entry, whatever has been taken since: hist-check-799)
    expect(tradesOf(decl(N(9)) + LONG + EXITS('strategy.exit("A", "L", qty_percent = 50, limit = 50)') + 'if bar_index == 4\n    strategy.exit("C", "L", qty_percent = 50, limit = 500)\n' + SIZE,
      { bars: B() })).toEqual([[4, 100, 100, 0], [5, 100, null, 0]])
  })
})

describe('[B-PART-COST] a part closed under both costs', () => {
  // 10 units bought at 100.10 pay 10.01. The half closed takes 5.005 of it, and its own exit fee
  const parts = (exit, bar, costs = BOTH, n = 10) => served(decl(N(n), costs) + LONG + EXITS(exit) + 'if bar_index == 4\n    strategy.close_all()\n' + SIZE, { bars: B(bar) })
  it('a limit part does not slip, a stop part and a market part do; each part carries its own units\' entry fee', () => {
    const lim = parts('strategy.exit("A", "L", qty_percent = 50, limit = 104)', [100, 105, 99.5, 104]).trades
    expect([lim[0].qty, lim[0].exit.price]).toEqual([5, 104])
    expect(lim[0].commission).toBeCloseTo(5.005 + 5.2, 9)
    const stp = parts('strategy.exit("A", "L", qty_percent = 50, stop = 98)', [100, 100.5, 97, 99]).trades
    expect(stp[0].exit.price).toBe(97.9)
    expect(stp[0].commission).toBeCloseTo(5.005 + 4.895, 9)
    const mkt = parts('strategy.close("L", qty_percent = 50)', [102, 103, 101, 102]).trades
    expect(mkt[0].exit.price).toBe(101.9)
    expect(mkt[0].commission).toBeCloseTo(5.005 + 5.095, 9)
    for (const [first, rest] of [lim, stp, mkt]) {
      expect(rest.qty).toBe(5)
      // the entry fee is paid once: what the two trades carry is it plus the two exit fees
      expect(first.commission + rest.commission).toBeCloseTo(10.01 + 0.05 * (first.exit.price + rest.exit.price), 9)
    }
  })
  it('an uneven part takes its units\' share, not half: 1 of 3', () => {
    const [a, b] = parts('strategy.close("L", qty_percent = 50)', [102, 103, 101, 102], BOTH, 3).trades
    expect([a.qty, b.qty]).toEqual([1, 2])
    expect(a.commission).toBeCloseTo(1.001 + 1.019, 9)
    expect(b.commission).toBeCloseTo(2.002 + 0.02 * b.exit.price, 9)
  })
  it('each cost alone: the fee alone is split by units and nothing slips; the slippage alone moves a stop part and no limit part (size-check-4, -5)', () => {
    // 10 units bought at 100 pay 10; the half takes 5 of it
    const fee = parts('strategy.exit("A", "L", qty_percent = 50, stop = 98)', [100, 100.5, 97, 99], FEE).trades
    expect([fee[0].qty, fee[0].exit.price]).toEqual([5, 98])
    expect(fee[0].commission).toBeCloseTo(5 + 4.9, 9)
    const slip = parts('strategy.exit("A", "L", qty_percent = 50, stop = 98)', [100, 100.5, 97, 99], SLIP).trades
    expect([slip[0].exit.price, slip[0].commission]).toEqual([97.9, 0])
    expect(parts('strategy.exit("A", "L", qty_percent = 50, limit = 104)', [100, 105, 99.5, 104], SLIP).trades[0].exit.price).toBe(104)
    expect(parts('strategy.close("L", qty_percent = 50)', [102, 103, 101, 102], FEE).trades[0].exit.price).toBe(102)
    expect(parts('strategy.close("L", qty_percent = 50)', [102, 103, 101, 102], SLIP).trades[0].exit.price).toBe(101.9)
  })
  it('a stated quantity as a percentage, a short as a long (engine 158: hist-check-849, -826, -827); a fee per contract with a slippage (-855); refused still: a trailing stop', () => {
    const half = EXITS('strategy.exit("A", "L", qty_percent = 50, limit = 104)')
    for (const costs of [FEE, SLIP, BOTH]) {
      const by = (side, cmd) => tradesOf(decl(N(10), costs) + side + EXITS(cmd) + SIZE, { bars: B() })
      expect(by(LONG, 'strategy.exit("A", "L", qty = 5, limit = 104)')).toEqual(by(LONG, 'strategy.exit("A", "L", qty_percent = 50, limit = 104)'))
      expect(by(LONG, 'strategy.close("L", qty = 5)')).toEqual(by(LONG, 'strategy.close("L", qty_percent = 50)'))
    }
    const short = (costs) => tradesOf(decl(N(10), costs) + SHORT + EXITS('strategy.close("L", qty_percent = 50)') + SIZE, { bars: B() })
    expect(short(FEE)).toEqual([[5, 100, 100, 10], [5, 100, null, 5]])
    expect(short(SLIP)).toEqual([[5, 99.9, 100.1, 0], [5, 99.9, null, 0]])
    expect(short(BOTH)).toEqual([[5, 99.9, 100.1, 10], [5, 99.9, null, 4.995]])
    stops(decl(N(10), BOTH) + LONG + EXITS('strategy.exit("A", "L", qty_percent = 50, trail_points = 200, trail_offset = 100)') + SIZE, { bars: B() }, 'W9-K4', /trailing stop with a slippage/)
    // 1 a unit each way: the half taken off at its limit, which does not slip, pays 5 + 5; the entry slipped 0.1
    expect(tradesOf(decl(N(10), 'commission_type = strategy.commission.cash_per_contract, commission_value = 1, slippage = 10') + LONG + half + SIZE, { bars: B([100, 105, 99.5, 104]) })[0]).toEqual([5, 100.1, 104, 10])
  })
})

describe('[B-SAME-STOP] a half and the rest on one stop', () => {
  const TWO = EXITS('strategy.exit("A", "L", qty_percent = 50, limit = 110, stop = 98)', 'strategy.exit("B", "L", stop = 98)')
  it('one level closes both, each its own part, the first placed first; so does an open past it', () => {
    const walk = served(decl(N(9), BOTH) + LONG + TWO + SIZE, { bars: B([100, 100.5, 97, 99]) })
    expect(show(walk)).toEqual([['A', 4, 97.9], ['B', 5, 97.9]])
    expect(walk.cols[0][3]).toBe(0)
    const gap = served(decl(N(9), BOTH) + LONG + TWO + SIZE, { bars: B([95, 96, 94, 95]) })
    expect(show(gap)).toEqual([['A', 4, 94.9], ['B', 5, 94.9]])
    // the order is the placement's, never the ids': B placed first fills first (mk2-fill-order S1)
    const BA = EXITS('strategy.exit("B", "L", qty_percent = 50, stop = 98)', 'strategy.exit("A", "L", stop = 98)')
    expect(show(served(decl(N(9), BOTH) + LONG + BA + SIZE, { bars: B([95, 96, 94, 95]) }))).toEqual([['B', 4, 94.9], ['A', 5, 94.9]])
  })
  it('with no costs, long and short, stops and limits, inside a bar and at an open past the level (size-check-8)', () => {
    const at = (side, leg, lvl, bar) => show(served(decl(N(10)) + side
      + EXITS(`strategy.exit("B", "L", qty_percent = 40, ${leg} = ${lvl})`, `strategy.exit("A", "L", ${leg} = ${lvl})`) + SIZE, { bars: B(bar) }))
    expect(at(LONG, 'stop', 98, [100, 100.5, 97, 99])).toEqual([['B', 4, 98], ['A', 6, 98]])
    expect(at(LONG, 'stop', 98, [95, 96, 94, 95])).toEqual([['B', 4, 95], ['A', 6, 95]])
    expect(at(LONG, 'limit', 104, [100, 105, 99.5, 104])).toEqual([['B', 4, 104], ['A', 6, 104]])
    expect(at(LONG, 'limit', 104, [106, 107, 105, 106])).toEqual([['B', 4, 106], ['A', 6, 106]])
    expect(at(SHORT, 'stop', 102, [100, 103, 99.5, 101])).toEqual([['B', 4, 102], ['A', 6, 102]])
    expect(at(SHORT, 'limit', 96, [100, 100.5, 95, 97])).toEqual([['B', 4, 96], ['A', 6, 96]])
    expect(at(SHORT, 'limit', 96, [94, 95, 93, 94])).toEqual([['B', 4, 94], ['A', 6, 94]])
  })
  it('a short\'s two parts under a slippage (engine 158); refused still: a stop beside a limit entry at one price, a per-order fee', () => {
    stops(decl(N(10)) + LONG + EXITS('strategy.exit("A", "L", stop = 98)', 'strategy.entry("M", strategy.long, limit = 98)') + SIZE,
      { bars: B([100, 100.5, 97, 99]) }, 'Q-S1d', /2 orders sit at the same price 98/)
    // a stop and a take-profit of one trade at one price, met by an open at that price
    stops(decl(N(10)) + LONG + EXITS('strategy.exit("A", "L", qty_percent = 50, stop = 98)', 'strategy.exit("B", "L", limit = 98)') + SIZE,
      { bars: B([98, 98.5, 97, 98]) }, 'Q-S1d', /2 orders fill on the same opening tick/)
    stops(decl(N(10), 'commission_type = strategy.commission.cash_per_order, commission_value = 1') + LONG + TWO + SIZE, { bars: B([100, 100.5, 97, 99]) }, 'W9-K3')
    expect(tradesOf(decl(N(10), SLIP) + SHORT + EXITS('strategy.exit("A", "L", qty_percent = 50, stop = 102)', 'strategy.exit("B", "L", stop = 102)') + SIZE,
      { bars: B([100, 103, 99.5, 101]) })).toEqual([[5, 99.9, 102.1, 0], [5, 99.9, 102.1, 0]])
  })
})

describe('[B-ENTER-CLOSE] an opposite entry placed before the close of the trade it reverses', () => {
  const both = (close) => LONG + `if bar_index == 2\n    strategy.entry("S", strategy.short, qty = 4)\n    ${close}\n` + SIZE
  it('is one order of both sizes at the next open; the close then finds nothing (size-check-8, rows 1 and 8)', () => {
    const r = served(decl(N(10)) + both('strategy.close("L")'), { bars: B() })
    expect(show(r)).toEqual([['S', 10, 100]])
    expect(r.cols[0].slice(2, 5)).toEqual([10, -4, -4])
    expect(r.orders.filter((o) => o.status === 'filled').map((o) => o.id)).toEqual(['L', 'S'])
  })
  it('refused still: a partial close (a second open trade and either cost: [B-PLACED-ORDER], ordersInTurn.test.js)', () => {
    stops(decl(N(10)) + both('strategy.close("L", qty_percent = 50)'), { bars: B() }, 'Q-S1d', /2 orders fill on the same opening tick/)
  })
})

describe('[B-CLOSE-PCT] a percentage of one long trade, by strategy.close', () => {
  it('rests on its own pin; a stated quantity, a short and a size over two trades keep the unpinned B-CLOSE-QTY', () => {
    const asked = (src) => { const u = served(src, { bars: B() }).used; return [u.includes('B-CLOSE-PCT'), u.includes('B-CLOSE-QTY')] }
    const cl = (a) => EXITS(`strategy.close("L", ${a})`) + SIZE
    expect(asked(decl(N(10)) + LONG + cl('qty_percent = 50'))).toEqual([true, false])
    expect(asked(decl(N(10)) + LONG + cl('qty = 5'))).toEqual([false, true])
    expect(asked(decl(N(10)) + SHORT + cl('qty_percent = 50'))).toEqual([false, true])
    expect(asked(decl(N(10)) + LONG + 'if bar_index == 2\n    strategy.entry("L", strategy.long)\nif bar_index == 4\n    strategy.close("L", qty_percent = 50)\n' + SIZE)).toEqual([false, true])
  })
})

describe('each rule stands on its own capture', () => {
  it('without its pin each run stops by that rule\'s name', () => {
    const cases = {
      'B-QTY-COST': [decl(PCT, BOTH) + LONG + SIZE, B()],
      'B-QTY-PART': [decl(N(3)) + LONG + EXITS('strategy.close("L", qty_percent = 50)') + SIZE, B()],
      'B-PART-COST': [decl(N(10), BOTH) + LONG + EXITS('strategy.close("L", qty_percent = 50)') + SIZE, B()],
      'B-CLOSE-PCT': [decl(N(10)) + LONG + EXITS('strategy.close("L", qty_percent = 50)') + SIZE, B()],
      'B-ENTER-CLOSE': [decl(N(10)) + LONG + 'if bar_index == 2\n    strategy.entry("S", strategy.short, qty = 4)\n    strategy.close("L")\n' + SIZE, B()],
      'B-SAME-STOP': [decl(N(10), BOTH) + LONG + EXITS('strategy.exit("A", "L", qty_percent = 50, stop = 98)', 'strategy.exit("B", "L", stop = 98)') + SIZE, B([100, 100.5, 97, 99])],
    }
    for (const [rule, [src, bars]] of Object.entries(cases)) {
      served(src, { bars })
      const { err } = run(src, { bars, pins: (id) => id !== rule })
      expect(err && err.guard, rule).toBe('runtime:strategy-unpinned')
      expect(err.rule).toBe(rule)
    }
  })
})
