// Several market orders on one tick, a close that takes another name's units, an entry the funds cannot carry beside a close, and the
// margin calls worth less than one unit (engine 150). THE EVIDENCE is hist-check-426 to -438 (NYSE:RDDT 1D), graded trade by trade in
// `strategyGrading.test.js`; here each rule on hand-built bars with the arithmetic beside it, and the neighbours nobody measured.
//
// Pins are the TEST-ONLY predicate unless a test says otherwise.
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const T0 = 1700000000
const flat = (closes) => closes.map((c, i) => ({ t: T0 + i * 86400, o: c, h: c + 1, l: c - 1, c, v: 1000 }))
const BARS = flat([100, 100, 100, 101, 102, 103, 104, 105, 106, 107])

const run = (src, { bars = BARS, pins = () => true } = {}) => {
  const built = buildRuntimeIr(src, { bars, inputs: {}, symbol: { ticker: 'RDDT', exchange: 'NYSE' }, strategyBroker: true, objectTrees: [] })
  if (!built.ok) return { err: { message: JSON.stringify(built.refusal) } }
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
  try {
    const res = execute(program, { bars: bars.length, series, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t),
      historyWindowBars: 5000, minContract: 1, mintick: 0.01, pointvalue: 1 }, undefined, { brokerPinned: pins })
    const rec = res.broker.record
    return { held: Array.from(res.outputs[0]), trades: rec.trades.map((t, i) => [rec.orders.find((o) => (o.opened || []).includes(i)).id, t.qty, t.entry.price, t.exit && t.exit.price]).filter((t) => t[3]), orders: rec.orders, used: rec.rulesUsed }
  } catch (err) { return { err } }
}
const served = (src, o) => { const r = run(src, o); expect(r.err, r.err && r.err.message).toBeUndefined(); return r }
const stops = (src, o, words) => {
  const { err } = run(src, o)
  expect(err, 'the run did not stop').toBeDefined()
  expect(err.guard).toBe('runtime:strategy-unsettled')
  expect(err.message).toMatch(words)
}
const at = (bar, ...lines) => `if bar_index == ${bar}\n${lines.map((l) => `    ${l}\n`).join('')}`
const entry = (id, qty, side = 'long') => `strategy.entry("${id}", strategy.${side}, qty = ${qty})`
const close = (id) => `strategy.close("${id}")`
const SIZE = 'plot(strategy.position_size)\n'
const V6 = (more = '') => `//@version=6\nstrategy("t"${more})\n`

const CLOSE_THEN_ENTER = at(1, entry('L', 2)) + at(4, close('L'), entry('L', 3)) + SIZE
const ENTER_THEN_CLOSE = at(1, entry('A', 2)) + at(4, entry('A', 3), close('A')) + SIZE
const CLOSE_C = at(1, entry('A', 1), entry('B', 2), entry('C', 4)) + at(4, close('C')) + SIZE
const HALF = ', default_qty_type = strategy.percent_of_equity, default_qty_value = 50, initial_capital = 10000'
const HALF_TWICE = 'if bar_index == 1\n    strategy.entry("L", strategy.long)\n' + at(4, close('L'), 'strategy.entry("L", strategy.long)') + SIZE
const FULL = (more = '') => `, default_qty_type = strategy.percent_of_equity, default_qty_value = 100, initial_capital = 1000${more}`

describe('[B-PLACED-ORDER] the orders of one tick, in the order the script called them', () => {
  it('a close, then an entry of the same name: the old trade out, the new one in, at one open', () => {
    const r = served(V6() + CLOSE_THEN_ENTER)
    expect(r.held).toEqual([0, 0, 2, 2, 2, 3, 3, 3, 3, 3])
    expect(r.trades).toEqual([['L', 2, 100, 103]])
    expect(r.used).toContain('B-PLACED-ORDER')
  })
  it('an entry, then the close: at the limit of one trade the entry is dropped, and the close stands', () => {
    expect(served(V6() + ENTER_THEN_CLOSE).held.slice(4, 7)).toEqual([2, 0, 0])
  })
  it('with room for it the entry stays: the close sells what its trades held when it was called', () => {
    expect(served(V6(', pyramiding = 2') + ENTER_THEN_CLOSE).held.slice(4, 7)).toEqual([2, 3, 3])
  })
  it('at the bar\'s own close, under process_orders_on_close', () => {
    const r = served(V6(', process_orders_on_close = true') + CLOSE_THEN_ENTER)
    expect(r.held.slice(3, 6)).toEqual([2, 2, 3])
    expect(r.trades).toEqual([['L', 2, 100, 102]])
  })
  it('a long, then a short, both from flat: the short reverses the long at the same open', () => {
    const r = served(V6() + at(1, entry('L', 2), entry('S', 3, 'short')) + SIZE)
    expect(r.held.slice(1, 4)).toEqual([0, -3, -3])
    expect(r.trades).toEqual([['L', 2, 100, 100]])
  })
  it('a commission and a slippage are each order\'s own', () => {
    const r = served(V6(', commission_type = strategy.commission.percent, commission_value = 0.1, slippage = 2') + CLOSE_THEN_ENTER)
    expect(r.trades).toEqual([['L', 2, 100.02, 102.98]])
    expect(r.held[5]).toBe(3)
  })
  it('⛔ refused still: a short, then a long, from flat (TradingView lists the long as the trade that closed)', () => {
    stops(V6() + at(1, entry('S', 2, 'short'), entry('L', 3)) + SIZE, {}, /reverses a trade opened on its own tick/)
  })
  it('⛔ refused still where the script runs again after each fill', () => {
    stops(V6(', calc_on_order_fills = true') + CLOSE_THEN_ENTER, {}, /2 orders fill on the same opening tick/)
  })
  it('two entries on one tick beside a waiting exit both fill; a close and an exit past its level sell the trade once (engine 158)', () => {
    expect(served(V6(', pyramiding = 2') + at(1, entry('A', 1), entry('B', 1)) + 'strategy.exit("x", "A", stop = 50)\n' + SIZE).held.at(-1)).toBe(2)
    const once = served(V6(', pyramiding = 2') + at(1, entry('A', 1)) + at(3, 'strategy.exit("x", "A", limit = 101.5)', close('A')) + SIZE)
    expect(once.trades).toEqual([['A', 1, 100, 102]])
    expect(once.held.at(-1)).toBe(0)
  })
})

describe('[B-CLOSE-FIFO] a close is an order for its trades\' units, taken from the oldest trades', () => {
  it('`C` of 4 closed takes A\'s 1, B\'s 2 and one of its own: 3 of C stay', () => {
    const r = served(V6(', pyramiding = 3') + CLOSE_C)
    expect(r.held.slice(2, 6)).toEqual([7, 7, 7, 3])
    expect(r.trades).toEqual([['A', 1, 100, 103], ['B', 2, 100, 103], ['C', 1, 100, 103]])
    expect(r.used).toContain('B-CLOSE-FIFO')
  })
  it('two closes on one bar empty the position, whichever is called first', () => {
    expect(served(V6(', pyramiding = 2') + at(1, entry('B', 2), entry('A', 3)) + at(4, close('A'), close('B')) + SIZE).held.slice(4, 6)).toEqual([5, 0])
  })
  it('beside a waiting `strategy.exit` of A (`hist-check-549`): the close of B takes A\'s 1 and one of B, and the exit keeps what is left', () => {
    const r = served(V6(', pyramiding = 2') + at(1, entry('A', 1)) + at(2, entry('B', 2)) + 'strategy.exit("x", "A", stop = 50)\n' + at(5, close('B')) + SIZE)
    expect(r.held.slice(5, 7)).toEqual([3, 1])
    expect(r.trades).toEqual([['A', 1, 100, 104], ['B', 1, 101, 104]])
  })
  it('⛔ refused still beside an exit written for every trade', () => {
    stops(V6(', pyramiding = 2') + at(1, entry('A', 1)) + at(2, entry('B', 2)) + 'strategy.exit("x", stop = 50)\n' + at(5, close('B')) + SIZE, {}, /closes trades that are not its own/)
  })
})

describe('[B-FUNDS-TURN] an entry beside a close is held against the position still open', () => {
  // 50 x 100 = 5,000 of 10,000 (the close of bar 1); at bar 4 the equity is 10,000 + 50 x (c - 100), the new size half of it over c
  const bars = (c4, o5) => flat([100, 100, 100, 100, c4, o5, 100, 100])
  const sizes = (b) => served(V6(HALF) + HALF_TWICE, { bars: b })
  it('dropped where the trade held has risen: 50 x 104 + 49 x 104 is past 10,200; the close stands', () => {
    const r = sizes(bars(104, 104))
    expect(r.held.slice(4, 7)).toEqual([50, 0, 0])
    // (never placed: its funds are asked at the call, [B-FUNDS-CALL], engine 158; at the open alone it is this rule's)
    expect(r.used).toContain('B-FUNDS-CALL')
    expect(sizes(bars(99, 110)).used).toContain('B-FUNDS-TURN')
  })
  it('filled where it has fallen: 50 x 96 + 51 x 96 is within 9,800', () => {
    expect(sizes(bars(96, 96)).held.slice(4, 7)).toEqual([50, 51, 51])
  })
  it('either moment drops it: the close it was called on, and the open it would fill at', () => {
    expect(sizes(bars(104, 90)).held[5]).toBe(0)
    expect(sizes(bars(99, 110)).held[5]).toBe(0)
  })
  // 50 short at 100 on 10,000: at bar 4 the equity is 10,000 - 50 x (c - 100)
  const shorts = (b) => served((V6(HALF) + HALF_TWICE).replaceAll('strategy.long', 'strategy.short'), { bars: b })
  it('⭐ a short is asked at the close alone: the old one is bought back first (hist-check-439)', () => {
    // 50 + 50 at 99 is 9,900 of 10,050; at the open of 110 it would be 11,000 of 9,500, and nobody asks
    expect(shorts(bars(99, 110)).held.slice(4, 7)).toEqual([-50, -50, -50])
    expect(shorts(bars(99, 110)).trades).toHaveLength(1)
    // 50 + 47 at 104 is 10,088 of 9,800: dropped, whatever the open
    expect(shorts(bars(104, 90)).held.slice(4, 7)).toEqual([-50, 0, 0])
  })
  it('a stated size past the funds is dropped too (engine 158); ⛔ refused still near them under a commission', () => {
    const past = served(V6(', initial_capital = 1000') + at(1, entry('L', 8)) + at(4, close('L'), entry('L', 8)) + SIZE)
    expect(past.trades).toEqual([['L', 8, 100, 103]])
    expect(past.held.at(-1)).toBe(0)
    stops(V6(HALF + ', commission_type = strategy.commission.percent, commission_value = 0.01') + HALF_TWICE, { bars: bars(104, 104) }, /may be worth more than the equity/)
  })
  it('no margin, no check (Pine v5\'s own default)', () => {
    const src = '//@version=5\nstrategy("t", initial_capital = 1000)\n' + at(1, entry('L', 8)) + at(4, close('L'), entry('L', 8)) + SIZE
    expect(served(src).held[5]).toBe(8)
  })
})

describe('margin calls worth less than one unit', () => {
  const SHORT = 'if bar_index == 1\n    strategy.entry("S", strategy.short)\n'
  // 10 short at 100 on an equity of 1,000: at 100.4 the funds are 996 - 1,004 = -8, 0.08 of a unit
  const bars = [[100, 100, 99, 100], [100, 100, 99, 100], [100, 100, 99, 100], [100, 100.4, 99, 100], [100, 100, 99, 100], [100, 100, 99, 100]]
    .map(([o, h, l, c], i) => ({ t: T0 + i * 86400, o, h, l, c, v: 1000 }))
  it('[B-MARGIN-CALL-ONE] one unit is bought back, at that price', () => {
    const r = served(V6(FULL()) + SHORT + SIZE, { bars })
    expect(r.held).toEqual([0, 0, -10, -9, -9, -9])
    expect(r.trades).toEqual([['S', 1, 100, 100.4]])
    expect(r.used).toContain('B-MARGIN-CALL-ONE')
  })
  const up = (o4) => bars.map((b, i) => (i === 3 ? { ...b, h: 100 } : i === 4 ? { ...b, o: o4, h: o4, c: 100 } : b))
  it('[B-MARGIN-CALL-LAST] an order that closes the short at that open goes first: no call', () => {
    const r = served(V6(FULL()) + SHORT + at(3, 'strategy.close_all()') + SIZE, { bars: up(101) })
    expect(r.held.slice(2, 5)).toEqual([-10, -10, 0])
    expect(r.trades).toEqual([['S', 10, 100, 101]])
    expect(r.used).toContain('B-MARGIN-CALL-LAST')
  })
  it('[B-MARGIN-CALL-LONG] a reversal the closed short leaves a few dollars short fills whole, and one unit goes back', () => {
    // 5 short at 100, called at 99.5: equity 1,002.5, 10 units (995); at the open of 100.2 the short leaves 999 and 10 cost 1,002
    const b = up(100.2).map((x, i) => (i === 3 ? { ...x, c: 99.5 } : x))
    const r = served(V6(FULL()) + at(1, entry('S', 5, 'short')) + at(3, 'strategy.entry("L", strategy.long)') + SIZE, { bars: b })
    expect(r.held.slice(3, 6)).toEqual([-5, 9, 9])
    expect(r.trades).toEqual([['S', 5, 100, 100.2], ['L', 1, 100.2, 100.2]])
    expect(r.used).toContain('B-MARGIN-CALL-LONG')
  })
  it('a reversal at an open where the short itself is due a call: bought back whole first, then the long, one unit of it returned (engine 158)', () => {
    expect(served(V6(FULL()) + SHORT + at(3, 'strategy.entry("L", strategy.long)') + SIZE, { bars: up(100.4).map((x, i) => (i === 3 ? { ...x, c: 99.5 } : x)) }).trades).toEqual([['S', 10, 100, 100.4], ['L', 1, 100.4, 100.4]])
  })
})

describe('each rule stands on its own capture', () => {
  it.each([
    ['B-PLACED-ORDER', V6() + CLOSE_THEN_ENTER, BARS],
    ['B-CLOSE-FIFO', V6(', pyramiding = 3') + CLOSE_C, BARS],
    ['B-FUNDS-TURN', V6(HALF) + HALF_TWICE, flat([100, 100, 100, 100, 99, 110, 100])],
  ])('without the pin of %s the run stops by its name', (rule, src, bars) => {
    served(src, { bars })
    const { err } = run(src, { bars, pins: (id) => id !== rule })
    expect(err && err.guard).toBe('runtime:strategy-unpinned')
    expect(err.rule).toBe(rule)
  })
})
