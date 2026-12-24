// app/src/components/chart/engine/runtime/__tests__/engine150.test.js
//
// ENGINE 150 — shapes published scripts write that stopped the run, one describe each.
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const N = 6
// closes rise on the even bars and fall on the odd ones
const BARS = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 110, l: 90, c: i % 2 ? 95 : 105, v: 1000 }))
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const build = (src) => buildRuntimeIr(src, { bars: BARS, inputs: {}, objectsInRun: true, historyFromListing: true, tf: 'D',
  symbol: { ticker: 'RDDT', exchange: 'NYSE' }, interpretOpts: { tf: 'D', historyFromListing: true, symbol: { ticker: 'RDDT', exchange: 'NYSE' } } })
const run = (src) => {
  const built = build(src)
  expect(built.ok, built.ok ? '' : `${built.refusal.guard}: ${built.refusal.message}`).toBe(true)
  const program = lowerIrProgram(built.ir)
  const out = execute(program, { bars: N, series: SERIES, columns: program.columns, confirmed: true, barTimes: BARS.map((b) => b.t) })
  return out.outputs.map((o) => Array.from(o))
}
const refusal = (src) => { const b = build(src); return b.ok ? null : b.refusal.guard }

describe('v1 and v2: a name read before its own line', () => {
  const PAIR = 'x = nz(y[1]) + 1\ny = x * 2\nplot(x)\nplot(y)\n'

  it('is what the name was that many bars back, missing before the first', () => {
    expect(run(`//@version=2\nstudy("t")\n${PAIR}`)).toEqual([[1, 3, 7, 15, 31, 63], [2, 6, 14, 30, 62, 126]])
    expect(run(`study("t")\n${PAIR}`)).toEqual([[1, 3, 7, 15, 31, 63], [2, 6, 14, 30, 62, 126]])
  })

  it('a name that also reads its own past, and a read two bars back', () => {
    expect(run('//@version=2\nstudy("t")\nx = nz(y[2])\ny = nz(y[1]) + 1\nplot(x)\nplot(y)\n')).toEqual([[0, 0, 1, 2, 3, 4], [1, 2, 3, 4, 5, 6]])
  })

  it('CONTROL: from v3 on it is refused, as on TradingView, and so is a read of this bar', () => {
    expect(refusal(`//@version=3\nstudy("t")\n${PAIR}`)).toBe('pine:undefined')
    expect(refusal(`//@version=5\nindicator("t")\n${PAIR}`)).toBe('pine:undefined')
    expect(refusal('//@version=2\nstudy("t")\nx = nz(y) + 1\ny = x * 2\nplot(x)\n')).toBe('pine:undefined')
  })
})

describe('v1 to v3: `ticker` and `tickerid`', () => {
  const WHO = 'plot(ticker == "RDDT" ? 1 : 0)\nplot(tickerid == "NYSE:RDDT" ? 1 : 0)\n'

  it('are the chart symbol, bare and with its exchange', () => {
    expect(run(`//@version=3\nstudy("t")\n${WHO}`).map((o) => o[N - 1])).toEqual([1, 1])
  })

  it('CONTROL: not from v4 on, and never over a name of the script\'s own', () => {
    expect(refusal(`//@version=4\nstudy("t")\n${WHO}`)).toBe('pine:undefined')
    expect(run('//@version=3\nstudy("t")\nticker = close\nplot(ticker)\n')[0]).toEqual(BARS.map((b) => b.c))
  })
})

describe('a value named `indicator`', () => {
  it('is a value, and only the call declares the script', () => {
    expect(run('//@version=5\nindicator("t")\nindicator = close - open\nplot(indicator > 0 ? 1 : 0)\n')[0]).toEqual([1, 0, 1, 0, 1, 0])
  })
})
