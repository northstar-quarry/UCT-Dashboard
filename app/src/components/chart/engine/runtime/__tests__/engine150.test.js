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

describe('a built-in whose arguments are named', () => {
  it('is the call with them in order, whatever order they are written in', () => {
    const src = (call) => `//@version=6\nindicator("t")\nplot(${call})\n`
    expect(run(src('ta.sma(length = 2, source = close)'))).toEqual(run(src('ta.sma(close, 2)')))
    expect(run(src('ta.stoch(close, low = low, high = high, length = 2)'))).toEqual(run(src('ta.stoch(close, high, low, 2)')))
    expect(run(src('nz(replacement = 5, source = close[9])'))[0]).toEqual([5, 5, 5, 5, 5, 5])
  })

  it('CONTROL: a function of the script\'s own under a built-in\'s name keeps its own parameters', () => {
    expect(run('//@version=6\nindicator("t")\nnz(replacement, source) => replacement * 10 + source\nplot(nz(replacement = 1, source = 2))\n')[0][N - 1]).toBe(12)
  })

  it('CONTROL: a name TradingView does not have there is refused', () => {
    expect(refusal('//@version=6\nindicator("t")\nplot(ta.stoch(source = close, highest = high, low = low, length = 2))\n')).toBe('pine:named-argument')
  })
})

describe('`time(na)`', () => {
  it('is the time of the chart\'s own bar', () => {
    expect(run('//@version=6\nindicator("t")\nplot(time(na) - time)\n')[0]).toEqual([0, 0, 0, 0, 0, 0])
  })
})

describe('a setter handed a point', () => {
  const at = (point) => run('//@version=6\nindicator("t", overlay = true)\nvar line l = line.new(0, 1, 2, 3)\nvar line m = line.new(time, 1, time, 3, xloc = xloc.bar_time)\n'
    + `l.set_first_point(${point})\nm.set_second_point(${point})\nplot(l.get_x1())\nplot(l.get_y1())\nplot(m.get_x2())\nplot(m.get_y2())\n`).map((o) => o[N - 1])

  it('takes the point\'s index, or its time on a line placed by time', () => {
    expect(at('chart.point.new(time, bar_index, high)')).toEqual([5, 110, BARS[5].t * 1000, 110])
  })

  it('takes a coordinate the point has not as missing', () => {
    expect(at('chart.point.from_index(bar_index, low)')).toEqual([5, 90, NaN, 90])
    expect(at('chart.point.from_time(time, low)')).toEqual([NaN, 90, BARS[5].t * 1000, 90])
  })
})
