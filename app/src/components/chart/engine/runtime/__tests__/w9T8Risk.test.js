// W9-T8 rails: strategy.risk.* (W9 design section 4 T8; capture rows W9-R1 and W9-R1i).
//
// ⭐ Every command was read on NYSE:RDDT 1D (engine 158, `hist-check-692` to `-703`): what each does where it is REACHED, which
// stopped the run by name before, and the committed ledger pins them all.
// The behaviour rails run through the TEST-ONLY pin predicate (`execute(..., { brokerPinned })`, the path the W9-T1,
// T4, T5, T6 and T7 rails use) on hand-built bars. Every expected number is worked by hand in the comment beside it
// from the rule the broker states (`broker.js`, `docs/pine/strategy-broker-spec.md` "W9-T8"); where that rule is a
// HYPOTHESIS the comment says so, and a W9-R1 / W9-R1i capture that disagrees moves the hypothesis, never these numbers
// silently.
//
// Bars: mintick 0.01, pointvalue 1 (NYSE:RDDT). B-PATH: open -> the NEARER extreme -> the other -> close.
//   0: 100 / 101 / 99 / 100     1: 100 / 101 / 99 / 100
//   2: 100 / 101.5 / 99.5 / 101  low nearer: 100 -> 99.5 -> 101.5 -> 101
//   3: 101 / 104 / 100.5 / 103.5 low nearer: 101 -> 100.5 -> 104 -> 103.5
//   4: 103.5 / 105 / 102.5 / 104 low nearer: 103.5 -> 102.5 -> 105 -> 104
//   5..9: 104 / 105 / 103.5 / 104.5
import { describe, it, expect, afterEach } from 'vitest'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { BROKER_RULE_IDS, BROKER_RULES, RISK_RULES } from '../brokerRules.js'
import RESOLVED from '../brokerPins.resolved.json'
import { pinnedBrokerRules, strategyScorecardWording } from '../../ast/strategyScorecard.js'
import { computeRuntimeColumns } from '../runtimeColumns.js'
import { registerStrategyBrokerGate } from '../../strategyBrokerGateRegistry.js'

const SYMBOL = { ticker: 'RDDT', exchange: 'NYSE' }
const T0 = 1700000000
const DAY = 86400
const barsOf = (rows) => rows.map(([o, h, l, c], i) => ({ t: T0 + i * DAY, o, h, l, c, v: 1000 }))
const ALL = () => true
const except = (...ids) => (id) => !ids.includes(id)
const T8_RULES = ['B-RISK-ALLOW', 'B-RISK-DDOWN', 'B-RISK-DDOWN-HALT', 'B-RISK-DAY-LOSS', 'B-RISK-LOSS-DAYS', 'B-RISK-MAX-SIZE', 'B-RISK-DAY-ORDERS']
const S1 = new Set(BROKER_RULE_IDS.slice(0, 22))
const HEAD = [[100, 101, 99, 100], [100, 101, 99, 100], [100, 101.5, 99.5, 101], [101, 104, 100.5, 103.5]]
const FILL = (n, row) => Array.from({ length: n }, () => row)
const A = barsOf([...HEAD, [103.5, 105, 102.5, 104], ...FILL(5, [104, 105, 103.5, 104.5])])
const at = (i) => T0 + i * DAY

const attempt = (src, { bars = A, pins = ALL, ctx: extra = {} } = {}) => {
  const built = buildRuntimeIr(src, { bars, inputs: {}, symbol: SYMBOL, strategyBroker: true })
  if (!built.ok) return { refused: built.refusal }
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
  const ctx = { bars: bars.length, series, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t),
    historyWindowBars: 5000, ...extra }
  try {
    const res = execute(program, ctx, undefined, pins === 'ledger' ? undefined : { brokerPinned: pins })
    return { res, program, cols: res.outputs.map((o) => Array.from(o)), trades: res.broker.record.trades, used: res.broker.record.rulesUsed }
  } catch (e) { return { err: e } }
}
const served = (src, o) => {
  const r = attempt(src, o)
  expect(r.refused, JSON.stringify(r.refused)).toBeUndefined()
  expect(r.err, r.err && r.err.message).toBeUndefined()
  return r
}
const unsettled = (src, row, o) => {
  const r = attempt(src, o)
  expect(r.refused, JSON.stringify(r.refused)).toBeUndefined()
  expect(r.err, 'the run did not stop').toBeDefined()
  expect(r.err.guard).toBe('runtime:strategy-unsettled')
  expect(r.err.message).toContain(row)
  return r.err
}
const buildRefused = (src) => {
  const r = attempt(src)
  expect(r.refused, 'the build was not refused').toBeDefined()
  expect(r.refused.guard).toBe('runtime:strategy-option')
  return r.refused
}

// every declaration value is the script's own, so B-DEFAULTS is never asked
const DECL = (extra = '') => '//@version=6\nstrategy("t", initial_capital = 100000, default_qty_type = strategy.fixed, '
  + `default_qty_value = 2, pyramiding = 1, margin_long = 0, margin_short = 0${extra ? `, ${extra}` : ''})\n`
const ENTER = 'if bar_index == 1\n    strategy.entry("L", strategy.long)\n'
const SHORT3 = 'if bar_index == 3\n    strategy.entry("S", strategy.short)\n'
const SHORT5 = 'if bar_index == 5\n    strategy.entry("S2", strategy.short)\n'
const CLOSE3 = 'if bar_index == 3\n    strategy.close("L")\n'
// p0 position_size · p1 netprofit · p2 closedtrades · p3 opentrades
const READS = 'plot(strategy.position_size)\nplot(strategy.netprofit)\nplot(strategy.closedtrades)\nplot(strategy.opentrades)\n'
const ALLOW = (dir) => `strategy.risk.allow_entry_in(strategy.direction.${dir})\n`

describe('W9-T8 allow_entry_in (W9-R1, B-RISK-ALLOW)', () => {
  it('a forbidden market entry against the position CLOSES it at the entry\'s fill and opens nothing', () => {
    // long 2 @ bar 2 open 100. The short S placed on bar 3 would reverse at bar 4's open 103.5 (B-REVERSE); with
    // allow_entry_in(long) it closes the long there instead (R6 example: "this command will close long entries";
    // the manual: "generates a market order to close the position without entering a new trade in that direction").
    // HYPOTHESIS (W9-R1): the close fills where the entry would have, the next open. Profit 2 x 3.5 = 7.
    const { cols, trades, used } = served(`${DECL()}${ALLOW('long')}${ENTER}${SHORT3}${READS}`)
    expect(trades).toHaveLength(1)
    expect(trades[0].entry).toEqual({ time: at(2), price: 100, rule: 'B-MARKET' })
    expect(trades[0].exit).toEqual({ time: at(4), price: 103.5, rule: 'B-RISK-ALLOW' })
    expect(cols[0][3]).toBe(2); expect(cols[0][4]).toBe(0)
    expect(cols[1][4]).toBe(7); expect(cols[2][4]).toBe(1); expect(cols[3][4]).toBe(0)
    expect(used).toContain('B-RISK-ALLOW')
    expect(used).not.toContain('B-REVERSE')
  })
  it('CONTROL: without the call the same script reverses (so the close above is the rule, not the script)', () => {
    const { cols, trades, used } = served(`${DECL()}${ENTER}${SHORT3}${READS}`)
    expect(trades).toHaveLength(2)
    expect(trades[0].exit.rule).toBe('B-MARKET')
    expect(cols[0][4]).toBe(-2)
    expect(used).toContain('B-REVERSE')
    expect(used).not.toContain('B-RISK-ALLOW')
  })
  it('a forbidden entry with no position open fills nothing (and the next one still nothing)', () => {
    // flat after bar 4; S2 placed on bar 5 would open a short at bar 6's open: forbidden, nothing to close
    const { cols, trades } = served(`${DECL()}${ALLOW('long')}${ENTER}${SHORT3}${SHORT5}${READS}`)
    expect(trades).toHaveLength(1)
    for (let b = 4; b < 10; b += 1) expect(cols[0][b]).toBe(0)
  })
  it('allow_entry_in(short): the long entry fills nothing at all', () => {
    const { cols, trades, used } = served(`${DECL()}${ALLOW('short')}${ENTER}${READS}`)
    expect(trades).toHaveLength(0)
    for (let b = 0; b < 10; b += 1) expect(cols[0][b]).toBe(0)
    expect(used).toContain('B-RISK-ALLOW')
    // nothing was closed, so the run rests on no closing rule
    expect(used).not.toContain('B-FIFO')
  })
  it('an ALLOWED entry, and strategy.direction.all, change nothing but ask the rule (HYPOTHESIS, W9-R1)', () => {
    const plain = served(`${DECL()}${ENTER}${CLOSE3}${READS}`)
    for (const dir of ['long', 'all']) {
      const r = served(`${DECL()}${ALLOW(dir)}${ENTER}${CLOSE3}${READS}`)
      expect(r.cols).toEqual(plain.cols)
      expect(r.trades).toEqual(plain.trades)
      expect(r.used).toEqual([...plain.used, 'B-RISK-ALLOW'].sort())
    }
    // all: even the short reverses as usual
    const all = served(`${DECL()}${ALLOW('all')}${ENTER}${SHORT3}${READS}`)
    expect(all.cols[0][4]).toBe(-2)
  })
  it('an exit waiting on the forbidden entry binds nothing (the entry opened no trade)', () => {
    const src = `${DECL()}${ALLOW('long')}${ENTER}${SHORT3}if bar_index == 3\n    strategy.exit("XS", "S", stop = 110)\n${READS}`
    const { trades, cols } = served(src)
    expect(trades).toHaveLength(1)
    expect(cols[0][9]).toBe(0)
  })
  it('a forbidden limit or stop entry closes, at its level, the position it was called against; called flat it is not placed', () => {
    // bar 3 rises through 103 and sells the 2 held there
    const limit = served(`${DECL()}${ALLOW('long')}${ENTER}if bar_index == 2\n    strategy.entry("S", strategy.short, limit = 103)\n${READS}`)
    expect(limit.trades.map((t) => [t.exit.time, t.exit.price])).toEqual([[at(3), 103]])
    expect(limit.cols[0][9]).toBe(0)
    const flat = served(`${DECL()}${ALLOW('long')}if bar_index == 2\n    strategy.entry("S", strategy.short, limit = 103)\n${READS}`)
    expect(flat.trades).toEqual([])
    // a sell stop at 103 waiting from bar 3's close (103.5): bar 4 falls through it to 102.5 (`hist-check-796`)
    const stop = served(`${DECL()}${ALLOW('long')}${ENTER}if bar_index == 3\n    strategy.entry("S", strategy.short, stop = 103)\n${READS}`)
    expect(stop.trades).toHaveLength(1)
    expect([stop.trades[0].exit.time, stop.trades[0].exit.price]).toEqual([at(4), 103])
    expect(stop.cols[0][9]).toBe(0)
  })
  it('⭐ of two called against one long, the second to be reached opens a short all the same (`hist-check-819`, bar 151)', () => {
    // 2 held; limits at 103 and 103.4 both called on bar 2; bar 3 rises to 104 through both: 2 sold, and 2 more
    const { cols, trades } = served(`${DECL()}${ALLOW('long')}${ENTER}if bar_index == 2\n    strategy.entry("S", strategy.short, limit = 103)\n    strategy.entry("S2", strategy.short, limit = 103.4)\n${READS}`)
    expect(cols[0].slice(2, 5)).toEqual([2, -2, -2])
    expect(trades.map((t) => [t.id, t.entry.price])).toEqual([['L', 100], ['S2', 103.4]])
  })
  it('strategy.order is not limited by it: the order opens, and turns round, as without it', () => {
    const src = (allow) => `${DECL()}${allow}if bar_index == 1\n    strategy.order("O", strategy.short)\n${READS}`
    expect(served(src(ALLOW('long'))).cols).toEqual(served(src('')).cols)
    expect(served(src(ALLOW('long'))).cols[0][9]).toBe(-2)
  })
  it('a T7 kind beside a risk command refuses by name (a trailing stop)', () => {
    const src = `${DECL()}${ALLOW('long')}${ENTER}if bar_index == 2\n    strategy.exit("T", "L", trail_points = 50, trail_offset = 10)\n${READS}`
    expect(unsettled(src, 'W9-R1').message).toMatch(/trailing stop with a strategy\.risk\.\* command/)
  })
  it('allow_entry_in under a percent commission is served (`hist-check-698`); under another fee, a slippage or process_orders_on_close it refuses by name (W9-R1)', () => {
    served(`${DECL('commission_type = strategy.commission.percent, commission_value = 0.1')}${ALLOW('long')}${ENTER}${SHORT3}${READS}`)
    for (const [extra, re] of [['commission_type = strategy.commission.cash_per_order, commission_value = 1', /commission \(cash_per_order\)/],
      ['slippage = 2', /slippage of 2 ticks/], ['process_orders_on_close = true', /process_orders_on_close/]]) {
      const err = unsettled(`${DECL(extra)}${ALLOW('long')}${ENTER}${SHORT3}${READS}`, 'W9-R1')
      expect(err.message).toMatch(re)
      expect(err.message).toMatch(/allow_entry_in/)
    }
  })
})

// ⚰️ Until engine 158 the limit was measured with the open trade's profit in it, tick by tick, and a run that might reach it stopped by name. TradingView's
// is the net profit of CLOSED trades below its highest (`hist-check-694`, `-699`), and what it does there is read.
describe('W9-T8 max_drawdown (B-RISK-DDOWN, B-RISK-DDOWN-HALT)', () => {
  const RUN = (dd, body = `${ENTER}${CLOSE3}`) => `${DECL()}strategy.risk.max_drawdown(${dd})\n${body}${READS}`
  it('an open trade under water is no drawdown: the run is the run without the call', () => {
    // long 2 @ 100, 1 under water at bar 2's low and 2 below its peak at bar 3's; closed at 103.5: nothing was ever lost
    const plain = served(`${DECL()}${ENTER}${CLOSE3}${READS}`)
    const r = served(RUN('0.5, strategy.cash'))
    expect(r.cols).toEqual(plain.cols)
    expect(r.trades).toEqual(plain.trades)
    expect(r.used).toEqual([...plain.used, 'B-RISK-DDOWN'].sort())
  })
  // short 2 @ 100 (bar 2), turned round at bar 4's open 103.5 (a loss of 7), and a new entry called on bar 6
  const LOSES = 'if bar_index == 1\n    strategy.entry("S", strategy.short)\nif bar_index == 3\n    strategy.entry("L", strategy.long)\n'
    + 'if bar_index == 6\n    strategy.entry("S2", strategy.short)\n'
  it('reached by a reversal: the new trade closes where it opened, and no order is taken again', () => {
    const { cols, trades, used } = served(RUN('7, strategy.cash', LOSES))
    expect(cols[0]).toEqual([0, 0, -2, -2, 0, 0, 0, 0, 0, 0])
    expect(trades.map((t) => [t.entry.price, t.exit && t.exit.price])).toEqual([[100, 103.5], [103.5, 103.5]])
    expect(used).toContain('B-RISK-DDOWN-HALT')
  })
  it('a hair above it, nothing halts', () => {
    const { cols, used } = served(RUN('7.01, strategy.cash', LOSES))
    expect(cols[0]).toEqual([0, 0, -2, -2, 2, 2, 2, -2, -2, -2])
    expect(used).not.toContain('B-RISK-DDOWN-HALT')
  })
  it('a percent is of the initial capital and the highest net profit: 0.007 % of 100,000 is 7', () => {
    expect(served(RUN('0.007, strategy.percent_of_equity', LOSES)).cols[0][9]).toBe(0)
    expect(served(RUN('0.0071, strategy.percent_of_equity', LOSES)).cols[0][9]).toBe(-2)
  })
  it('max_drawdown under process_orders_on_close refuses by name before the first bar', () => {
    expect(unsettled(`${DECL('process_orders_on_close = true')}strategy.risk.max_drawdown(50, strategy.percent_of_equity)\n${READS}`, 'W9-R1')
      .message).toMatch(/max_drawdown` under process_orders_on_close/)
  })
})

describe('W9-T8 max_intraday_loss (B-RISK-DAY-LOSS, `hist-check-692`)', () => {
  const RUN = (v, body) => `${DECL()}strategy.risk.max_intraday_loss(${v})\n${body}${READS}`
  it('reached inside the bar: the position closes at that point of the bar, and the next day trades again', () => {
    // long 2 @ 100 at bar 2's open, 1 down at its low of 99.5: closed there. The entry called on bar 3 fills on bar 4 at 103.5,
    // is 2 down at that bar's low of 102.5, and is closed there too
    const { trades, cols, used } = served(RUN('1, strategy.cash', `${ENTER}if bar_index == 3\n    strategy.entry("L2", strategy.long)\n`))
    expect(trades.map((t) => [t.entry.price, t.exit.time, t.exit.price])).toEqual([[100, at(2), 99.5], [103.5, at(4), 102.5]])
    expect(cols[0][9]).toBe(0)
    expect(used).toContain('B-RISK-DAY-LOSS')
  })
  it('it is counted from the day\'s own open, not from the entry: 2 down since the entry over two days is no 2 in a day', () => {
    // bars fall 1 a day: 100 -> 99, 99 -> 98 …; 2 units lose 2 a day, never 2.01
    const down = barsOf([[100, 100, 99, 100], [100, 100, 99, 100], ...Array.from({ length: 6 }, (_, i) => [100 - i, 100 - i, 99 - i, 99 - i])])
    expect(served(RUN('2.01, strategy.cash', ENTER), { bars: down }).cols[0][7]).toBe(2)
    expect(served(RUN('2, strategy.cash', ENTER), { bars: down }).trades[0].exit.price).toBe(99)
  })
})

describe('W9-T8 max_cons_loss_days (B-RISK-LOSS-DAYS, `hist-check-693`, `-700`)', () => {
  const down = barsOf([[100, 100, 99, 100], [100, 100, 99, 100], ...Array.from({ length: 6 }, (_, i) => [100 - i, 100 - i, 99 - i, 99 - i])])
  it('after that many lower closes in a row the position is sold at the next open, and nothing is taken again', () => {
    // long 2 @ 100 (bar 2); bars 2 and 3 close at 99 and 98: two losing days, sold at bar 4's open of 98
    const { trades, cols, used } = served(`${DECL()}strategy.risk.max_cons_loss_days(2)\n${ENTER}if bar_index == 5\n    strategy.entry("L2", strategy.long)\n${READS}`, { bars: down })
    expect(trades.map((t) => [t.entry.price, t.exit.time, t.exit.price])).toEqual([[100, at(4), 98]])
    expect(cols[0]).toEqual([0, 0, 2, 2, 0, 0, 0, 0])
    expect(used).toContain('B-RISK-LOSS-DAYS')
  })
})

describe('W9-T8 max_position_size (B-RISK-MAX-SIZE, `hist-check-701`)', () => {
  it('an entry is cut to the limit, a reversal to the limit on the other side, and strategy.order is not limited', () => {
    const src = (limit) => `${DECL()}strategy.risk.max_position_size(${limit})\n${ENTER}${SHORT3}${READS}`
    expect(served(src(1)).cols[0].slice(1, 6)).toEqual([0, 1, 1, -1, -1])
    expect(served(src(5)).cols[0].slice(1, 6)).toEqual([0, 2, 2, -2, -2])
    expect(served(`${DECL()}strategy.risk.max_position_size(1)\nif bar_index == 1\n    strategy.order("O", strategy.long)\n${READS}`).cols[0][3]).toBe(2)
  })
})

describe('W9-T8 max_intraday_filled_orders (B-RISK-DAY-ORDERS, `hist-check-695`, `-702`)', () => {
  const RUN = (n, body = `${ENTER}${CLOSE3}`) => `${DECL()}strategy.risk.max_intraday_filled_orders(${n})\n${body}${READS}`
  const EACH_BAR = {}
  it('below the limit on every day: the run is the run without the call', () => {
    // one fill on bar 2 (the entry), one on bar 4: a reversal is ONE order
    const plain = served(`${DECL()}${ENTER}${SHORT3}${READS}`)
    const r = served(RUN(2, `${ENTER}${SHORT3}`))
    expect(r.cols).toEqual(plain.cols)
    expect(r.trades).toEqual(plain.trades)
  })
  it('reached: the position closes at that point of the bar, and the next day trades again', () => {
    // a limit of 1: the entry at bar 2's open closes there; the short called on bar 3 opens and closes at bar 4's open
    const { trades, cols, used } = served(RUN(1, `${ENTER}${SHORT3}`))
    expect(trades.map((t) => [t.entry.price, t.exit.price, t.exit.time])).toEqual([[100, 100, at(2)], [103.5, 103.5, at(4)]])
    expect(cols[0].every((v) => v === 0)).toBe(true)
    expect(used).toContain('B-RISK-DAY-ORDERS')
  })
  it('on a chart of less than a day it refuses by name (W9-R1i)', () => {
    const hours = A.map((b, i) => ({ ...b, t: T0 + i * 3600 }))
    expect(unsettled(RUN(1), 'W9-R1i', { bars: hours }).message).toMatch(/only a daily or a longer chart is witnessed/)
  })
  it('under a commission it refuses by name with its own row (W9-R1i)', () => {
    const err = unsettled(`${DECL('commission_type = strategy.commission.cash_per_order, commission_value = 1')}`
      + `strategy.risk.max_intraday_filled_orders(5)\n${ENTER}${CLOSE3}${READS}`, 'W9-R1i', { ctx: EACH_BAR })
    expect(err.message).toMatch(/max_intraday_filled_orders` with a commission \(cash_per_order\)/)
  })
})

describe('W9-T8 read at build: what a capture witnesses, and every other shape refused by name', () => {
  it('a risk command inside a block refuses at build (the probes call it at the top level)', () => {
    expect(buildRefused(`${DECL()}if bar_index > 2\n    ${ALLOW('long')}${ENTER}${READS}`).message).toMatch(/inside a block/)
  })
  it('`allow_entry_in` before version 3 and the others before version 5, a second call, a non-literal and a bad argument refuse at build', () => {
    expect(buildRefused(`${DECL().replace('@version=6', '@version=4')}strategy.risk.max_drawdown(5, strategy.cash)\n${READS}`).message).toMatch(/Pine version 4/)
    expect(buildRefused(`//@version=2\nstrategy("t")\n${ALLOW('long')}${READS}`).message).toMatch(/Pine version 2/)
    expect(buildRefused(`${DECL()}${ALLOW('long')}${ALLOW('short')}${READS}`).message).toMatch(/more than once/)
    // (a number the settings give is read, `hist-check-695`; one that changes from bar to bar is not)
    served(`${DECL()}x = input.float(10)\nstrategy.risk.max_drawdown(x, strategy.cash)\n${READS}`)
    expect(buildRefused(`${DECL()}strategy.risk.max_drawdown(close, strategy.cash)\n${READS}`).message)
      .toMatch(/`value` is not a positive number the settings give/)
    expect(buildRefused(`${DECL()}strategy.risk.max_drawdown(150, strategy.percent_of_equity)\n${READS}`).message)
      .toMatch(/at most 100/)
    expect(buildRefused(`${DECL()}strategy.risk.max_drawdown(5)\n${READS}`).message).toMatch(/`type` is not/)
    expect(buildRefused(`${DECL()}strategy.risk.max_drawdown(5, strategy.fixed)\n${READS}`).message).toMatch(/`type` is not/)
    expect(buildRefused(`${DECL()}strategy.risk.max_drawdown(5, strategy.cash, alert_message = str.tostring(close))\n${READS}`)
      .message).toMatch(/`alert_message` is not a text literal/)
    expect(buildRefused(`${DECL()}strategy.risk.max_intraday_filled_orders(2.5)\n${READS}`).message).toMatch(/positive whole number/)
    expect(buildRefused(`${DECL()}strategy.risk.allow_entry_in("long")\n${READS}`).message).toMatch(/strategy\.direction/)
  })
  it('alert_message is read past as a label (a text literal)', () => {
    served(`${DECL()}strategy.risk.max_drawdown(5, strategy.cash, alert_message = "dd")\n${ENTER}${CLOSE3}${READS}`)
  })
  it('with the broker dark the risk call is skipped as before (C50: drawn like an indicator)', () => {
    const built = buildRuntimeIr(`${DECL()}strategy.risk.max_position_size(10)\nplot(close)\n`, { bars: A, inputs: {}, symbol: SYMBOL })
    expect(built.ok, JSON.stringify(built.refusal)).toBe(true)
  })
})

describe('W9-T8 pin before serve (D1): nothing T8 adds serves without its own pin', () => {
  afterEach(() => registerStrategyBrokerGate(() => false))
  const down = barsOf([[100, 100, 99, 100], [100, 100, 99, 100], ...Array.from({ length: 6 }, (_, i) => [100 - i, 100 - i, 99 - i, 99 - i])])
  const LOSS = 'if bar_index == 1\n    strategy.entry("S", strategy.short)\nif bar_index == 3\n    strategy.close("S")\n'
  const SAMPLES = {
    'B-RISK-ALLOW': [`${DECL()}${ALLOW('long')}${ENTER}${SHORT3}${READS}`],
    'B-RISK-DDOWN': [`${DECL()}strategy.risk.max_drawdown(50, strategy.percent_of_equity)\n${ENTER}${CLOSE3}${READS}`],
    'B-RISK-DDOWN-HALT': [`${DECL()}strategy.risk.max_drawdown(7, strategy.cash)\n${LOSS}${READS}`],
    'B-RISK-DAY-LOSS': [`${DECL()}strategy.risk.max_intraday_loss(1, strategy.cash)\n${ENTER}${READS}`],
    'B-RISK-LOSS-DAYS': [`${DECL()}strategy.risk.max_cons_loss_days(2)\n${ENTER}${READS}`, down],
    'B-RISK-MAX-SIZE': [`${DECL()}strategy.risk.max_position_size(1)\n${ENTER}${CLOSE3}${READS}`],
    'B-RISK-DAY-ORDERS': [`${DECL()}strategy.risk.max_intraday_filled_orders(1)\n${ENTER}${READS}`],
  }
  it('each T8 rule is named, and the ledger pins them all', () => {
    expect(Object.values(RISK_RULES).sort()).toEqual([...T8_RULES].sort())
    for (const r of T8_RULES) { expect(BROKER_RULES[r].capture, r).toMatch(/^W9-R1i?$/); expect(Object.keys(RESOLVED.rules), r).toContain(r) }
  })
  for (const rule of T8_RULES) {
    const [src, bars = A] = SAMPLES[rule]
    it(`${rule}: served with every rule pinned, and stops naming ${rule} (and its row) when only it is unpinned`, () => {
      const full = attempt(src, { bars })
      expect(full.err, full.err && full.err.message).toBeUndefined()
      expect(full.used).toContain(rule)
      const { err } = attempt(src, { pins: except(rule), bars })
      expect(err && err.guard).toBe('runtime:strategy-unpinned')
      expect(err.rule).toBe(rule)
      expect(err.message).toContain(BROKER_RULES[rule].capture)
    })
    it(`${rule}: S1's 22 rules pinned never serve it (it stops naming ${rule})`, () => {
      const { err } = attempt(src, { pins: (id) => S1.has(id), bars })
      expect(err && err.guard).toBe('runtime:strategy-unpinned')
      expect(err.rule).toBe(rule === 'B-RISK-DDOWN-HALT' ? 'B-RISK-DDOWN' : rule) // (asked first, below the limit)
    })
    it(`${rule}: runs with the committed ledger, and at the member door`, () => {
      const r = attempt(src, { pins: 'ledger', bars })
      expect(r.err, r.err && r.err.message).toBeUndefined()
      expect(r.used).toContain(rule)
      registerStrategyBrokerGate(() => true)
      const doc = { id: `w9t8-${rule}`, meta: { runtimeHistory: 'strategy-window' },
        compute: { kind: 'runtime', fn: `runtime:w9t8-${rule}`, outputs: { p: 0 }, source: src } }
      expect(() => computeRuntimeColumns(doc, bars, { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: SYMBOL, historyWindowBars: 30 })).not.toThrow()
    })
  }
  it('the D7 scorecard stays derived: of every named rule, derived', () => {
    for (const r of T8_RULES) expect(BROKER_RULE_IDS).toContain(r)
    expect(strategyScorecardWording()).toMatch(new RegExp(`^${pinnedBrokerRules().length} of ${BROKER_RULE_IDS.length} broker rules are pinned`))
  })
})
