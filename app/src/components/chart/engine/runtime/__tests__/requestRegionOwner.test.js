// app/src/components/chart/engine/runtime/__tests__/requestRegionOwner.test.js
//
// ⭐⭐⭐ ENGINE 130 — A REQUEST'S OWN WINDOWS ARE ITS OWN, WHATEVER FUNCTION IT IS WRITTEN IN.
//
// ⚰️ MEASURED ON MASTER (engine 125): a request inside a function planned its windows, rings and carried built-ins as
// the FUNCTION's, and its sub-run read them from entry 0 of the main plans. With two such functions the second drew the
// first one's window: `g() => request.security("SPY", timeframe.period, ta.sma(close, 9))` drew a 5-bar average, and
// `ta.ema(close, 9) + ta.rsi(close, 7)` drew two averages added. No error, no note.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)

const CHART = walk(3, 140)
const SPY = walk(5, 140)
const run = (...lines) => paste(['//@version=5', 'indicator("o")', ...lines].join('\n'), { bars: CHART, supply: { SPY } })
const closes = SPY.map((b) => b.c)
const smaAt = (n, i) => closes.slice(i - n + 1, i + 1).reduce((s, x) => s + x, 0) / n

describe('two functions, two requests, two windows', () => {
  it('each function draws its own average, and so does a window of the script itself', () => {
    const r = run('f() => request.security("SPY", timeframe.period, ta.sma(close, 5))',
      'g() => request.security("SPY", timeframe.period, ta.sma(close, 9))',
      'float x = 0', 'x := close', 'if x > 0', '    x := x + 1',
      'float k = 0', 'for i = 0 to 1', '    k += i', 'plot(f())', 'plot(g())', 'plot(ta.sma(x, 13))', 'plot(k)')
    expect(r.ok, r.reason).toBe(true)
    expect(r.def.compute.kind).toBe('runtime')
    for (const i of [20, 77, 139]) {
      expect(r.plots[0][i]).toBeCloseTo(smaAt(5, i), 9)
      expect(r.plots[1][i]).toBeCloseTo(smaAt(9, i), 9)
      expect(r.plots[2][i]).toBeCloseTo(CHART.slice(i - 12, i + 1).reduce((s, b) => s + b.c + 1, 0) / 13, 9)
    }
  })
  it('built-ins that carry a value forward, too: the same as the request written at the top level', () => {
    const EXPR = 'ta.ema(close, 9) + ta.rsi(close, 7)'
    const r = run('a() => request.security("SPY", timeframe.period, ta.ema(close, 4))',
      `q() => request.security("SPY", timeframe.period, ${EXPR})`,
      'float k = 0', 'for i = 0 to 1', '    k += i',
      'plot(a())', 'plot(q())', `plot(request.security("SPY", timeframe.period, ${EXPR}))`, 'plot(k)')
    expect(r.ok, r.reason).toBe(true)
    expect(r.plots[1].filter(Number.isFinite).length).toBeGreaterThan(100)
    expect(r.plots[1]).toEqual(r.plots[2])
    // an RSI is between 0 and 100, so the sum stays within 100 of the price: two averages added do not
    r.plots[1].forEach((v, i) => { if (Number.isFinite(v)) expect(v - closes[i]).toBeLessThan(110) })
  })
  it('and the history of a computed value', () => {
    const r = run('float z = 0', 'z := close', 'if z > 0', '    z := z * 2', 'plot(z[3])',
      'h() => request.security("SPY", timeframe.period, close - (close + open)[2])', 'plot(h())')
    expect(r.ok, r.reason).toBe(true)
    for (const i of [5, 60, 139]) expect(r.plots[1][i]).toBeCloseTo(SPY[i].c - (SPY[i - 2].c + SPY[i - 2].o), 9)
  })
})
