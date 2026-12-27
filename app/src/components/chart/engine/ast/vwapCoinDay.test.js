// (2026-12-27) A formula's `vwap()` on a coin starts over at 00:00 UTC, where the VWAP line on its chart does; a stock's at
// midnight in New York. The Python twin: tests/test_ast_vwap_coin_day.py.
import { describe, it, expect } from 'vitest'
import { interpret } from './interpret'
import { clockFactsOf } from '../clockMemo'
import { headlessContextOf } from '../headlessCompute'
import { computeVWAP } from '../../indicators'

const D0 = 1794873600                             // 2026-11-17 00:00 UTC, 19:00 the evening before in New York
const BARS = Array.from({ length: 18 }, (_, k) => ({ t: D0 + 3600 * (k - 6), o: 10 + k, h: 12 + k, l: 9 + k, c: 11 + k, v: 5 + (k % 3) }))
const CALLS = { vwap: { type: 'call', name: 'vwap', args: [] }, vwapOf: { type: 'call', name: 'vwapOf', args: [{ type: 'series', name: 'close' }] } }
const on = (sym, tree) => Array.from(interpret(tree, BARS, {}, undefined, undefined, { tf: '60', newestBarIsForming: false, ...clockFactsOf({ sym }) }))
const line = (price, utc) => computeVWAP(BARS, price, utc).map((p) => p.value)

describe('the day a formula\'s vwap() starts over', () => {
  it.each(Object.keys(CALLS))('%s: a coin\'s is its UTC day, a stock\'s New York\'s', (name) => {
    const price = name === 'vwapOf' ? BARS.map((b) => b.c) : null
    expect(on('BTCUSD', CALLS[name])).toEqual(line(price, true))
    expect(on('NVDA', CALLS[name])).toEqual(line(price, false))
    expect(on('BTCUSD', CALLS[name])[6]).toBeCloseTo(name === 'vwapOf' ? 17 : (18 + 15 + 17) / 3, 10)
    expect(on('NVDA', CALLS[name])[6]).not.toBeCloseTo(on('BTCUSD', CALLS[name])[6], 2)
  })
  it('the server\'s own run of a script has it too (its context names a ticker, not `sym`)', () => {
    const day = (ticker) => clockFactsOf(headlessContextOf({}, { symbol: { ticker } })).utcDay
    expect([day('BTCUSD'), day('NVDA'), clockFactsOf(headlessContextOf({}, {})).utcDay]).toEqual([true, undefined, undefined])
  })
  it('the fact is handed on by whoever spreads it again (a script\'s drawings read options, not a symbol)', () => {
    expect([clockFactsOf({ sym: 'BTCUSD' }), clockFactsOf(clockFactsOf({ sym: 'BTCUSD' })), clockFactsOf({ sym: 'NVDA' })])
      .toEqual([{ utcDay: true }, { utcDay: true }, {}])
  })
})
