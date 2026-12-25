// app/src/components/chart/engine/runtime/__tests__/requestThroughParameter.test.js
//
// ⭐⭐ ENGINE 130 (A) — A REQUEST WHOSE SYMBOL IS A FUNCTION'S PARAMETER IS READ AT EACH CALL.
//
//     s1 = input.symbol("SPY", "First")
//     chg(sym) => request.security(sym, timeframe.period, close / close[1] - 1)
//     r1 = chg(s1)
//
// was refused by both lanes. Two questions are asked of every served shape: is the value the one worked out by hand
// from the other symbol's own bars, and is it, bar for bar, what the same request written out in full gives (so the
// missing sessions, the later listing and the forming bar follow the rules that request already follows).
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)

const N = 160
const CHART = walk(7, N)
const SPY = walk(11, N)
const QQQ = walk(23, N)
const pine = (...lines) => ['//@version=5', 'indicator("p")', ...lines].join('\n')
const run = (source, o = {}) => paste(source, { bars: CHART, supply: { SPY, QQQ }, ...o })
const near = (got, want) => {
  expect(got.length).toBe(want.length)
  got.forEach((g, i) => (Number.isFinite(want[i]) ? expect(g, `bar ${i}`).toBeCloseTo(want[i], 9) : expect(Number.isFinite(g), `bar ${i}`).toBe(false)))
}
const change = (rows) => rows.map((b, i) => (i ? b.c / rows[i - 1].c - 1 : NaN))
const sma = (xs, n) => xs.map((_, i) => (i < n - 1 ? NaN : xs.slice(i - n + 1, i + 1).reduce((s, x) => s + x, 0) / n))

// keeps a written-out request in the bar-by-bar lane, so the two spellings are compared in one lane
const RUNTIME = ['float keep = 0', 'for i = 0 to 1', '    keep += i']

describe('the symbol is the call\'s own', () => {
  it('⭐ the script as reported: chg(s1) is SPY\'s own change', () => {
    const r = run(pine('s1 = input.symbol("SPY", "First")',
      'chg(sym) => request.security(sym, timeframe.period, close / close[1] - 1)', 'r1 = chg(s1)', 'plot(r1)'))
    expect(r.ok, r.reason).toBe(true)
    expect(r.asked).toEqual(['SPY'])
    near(r.plots[0], change(SPY))
  })
  it('two calls are two symbols, and the chart is told to fetch both', () => {
    const r = run(pine('f(sym) => request.security(sym, timeframe.period, close)', 'plot(f("SPY"))', 'plot(f("QQQ"))'))
    expect(r.asked).toEqual(['QQQ', 'SPY'])
    near(r.plots[0], SPY.map((b) => b.c))
    near(r.plots[1], QQQ.map((b) => b.c))
  })
  it('a length beside the symbol is the call\'s own too: 5 and 9 are two averages', () => {
    const r = run(pine('f(sym, len) => request.security(sym, timeframe.period, ta.sma(close, len))',
      'plot(f("SPY", 5))', 'plot(f("SPY", 9))'))
    near(r.plots[0], sma(SPY.map((b) => b.c), 5))
    near(r.plots[1], sma(SPY.map((b) => b.c), 9))
  })
  it('through a second function, and with the parameter named as the script\'s own setting is', () => {
    const r = run(pine('sym = input.symbol("SPY")', 'inner(s) => request.security(s, timeframe.period, close)',
      'outer(s) => inner(s) * 2', 'chg(sym) => request.security(sym, timeframe.period, close / close[1] - 1)',
      'plot(outer("QQQ"))', 'plot(chg(sym))'))
    expect(r.ok, r.reason).toBe(true)
    near(r.plots[0], QQQ.map((b) => b.c * 2))
    near(r.plots[1], change(SPY))
  })
  it('a function that keeps state keeps it per call', () => {
    const r = run(pine('up(sym) =>', '    var float n = 0', '    c = request.security(sym, timeframe.period, close)',
      '    n += c > nz(c[1], c) ? 1 : 0', '    n', 'plot(up("SPY"))', 'plot(up("QQQ"))'))
    const count = (rows) => { let n = 0; return rows.map((b, i) => (n += i && b.c > rows[i - 1].c ? 1 : 0)) }
    near(r.plots[0], count(SPY))
    near(r.plots[1], count(QQQ))
  })
  it('several values from one request, and the chart\'s own symbol handed in', () => {
    const r = run(pine('body(sym) =>', '    [o, c] = request.security(sym, timeframe.period, [open, close])', '    c - o',
      'plot(body("SPY"))', 'plot(body(syminfo.tickerid))'))
    near(r.plots[0], SPY.map((b) => b.c - b.o))
    near(r.plots[1], CHART.map((b) => b.c - b.o))
  })
})

describe('the bars are placed by the rules a request written out in full follows', () => {
  const BODY = 'close / close[1] - 1'
  const both = (tf, extra = '') => pine(...RUNTIME, `f(sym, tf) => request.security(sym, tf, ${BODY}${extra})`,
    `plot(f("SPY", ${tf}))`, `plot(request.security("SPY", ${tf}, ${BODY}${extra}))`, 'plot(keep)')
  const same = (r) => {
    expect(r.ok, r.reason).toBe(true)
    expect(r.def.compute.kind).toBe('runtime')
    expect(r.errors).toEqual({})
    expect(r.plots[0].some(Number.isFinite)).toBe(true)
    expect(r.plots[0]).toEqual(r.plots[1])
  }
  it('at the chart\'s own timeframe', () => same(run(both('timeframe.period'))))
  it('at a weekly timeframe handed in', () => same(run(both('"W"'))))
  it('where the other symbol listed later', () => same(run(both('timeframe.period'), { supply: { SPY: SPY.slice(40) } })))
  it('with the newest bar still forming', () => same(run(both('timeframe.period'), { forming: true })))
  it('⛔ a session the other symbol does not have is refused by both spellings alike', () => {
    const holed = { supply: { SPY: SPY.filter((_, i) => i !== 80) } }
    const both2 = [run(pine('f(sym) => request.security(sym, timeframe.period, close)', 'plot(f("SPY"))'), holed),
      run(pine(...RUNTIME, 'plot(request.security("SPY", timeframe.period, close))', 'plot(keep)'), holed)]
    const texts = both2.map((r) => [...new Set(Object.values(r.errors).map((e) => e.message.replace(/ \(line \d+\)/, '')))])
    expect(both2.map((r) => r.plots.flat().some(Number.isFinite))).toEqual([false, false])
    expect(texts[0]).toHaveLength(1)
    expect(texts[0][0]).toContain('`SPY` has no bar on')
    expect(texts[0]).toEqual(texts[1])
  })
})

describe('⛔ what is not one symbol for the whole chart stays refused', () => {
  const F = 'f(sym) => request.security(sym, timeframe.period, close)'
  it.each([
    ['a symbol chosen on each bar', [F, 's = close > open ? "SPY" : "QQQ"', 'plot(f(s))']],
    ['a symbol held in a variable', [F, 'var string s = "SPY"', 'if close > open', '    s := "QQQ"', 'plot(f(s))']],
    ['a symbol chosen on each pass of a loop, though another call is fixed', [F, 'float t = 0', 'for i = 0 to 1',
      '    t += f(i == 0 ? "SPY" : "QQQ")', 'plot(t)', 'plot(f("SPY"))']],
    ['a function that changes the parameter', ['f(sym) =>', '    s = sym', '    if close > open', '        s := "QQQ"',
      '    request.security(s, timeframe.period, close)', 'plot(f("SPY"))']],
  ])('%s', (_name, lines) => {
    const r = run(pine(...lines))
    expect(r.ok).toBe(false)
    expect(r.declined.code).toMatch(/^runtime:request/)
  })
  it('(engine 152) a value the function also reads on this chart: the requested symbol\'s own in the request, this chart\'s outside it', () => {
    const X = ['var float x = 0', 'x := x * 0.5 + close']
    const r = run(pine('f(sym, src) => request.security(sym, timeframe.period, src) - src', ...X, 'plot(f("SPY", x))'))
    expect(r.ok, r.reason).toBe(true)
    const kept = (rows) => { let v = 0; return rows.map((b) => (v = v * 0.5 + b.c)) }
    near(r.plots[0], kept(SPY).map((v, k) => v - kept(CHART)[k]))
  })
  it('and the member is told which call, when the call is the reason', () => {
    const r = run(pine(F, 'float t = 0', 'for i = 0 to 1', '    t += f(i == 0 ? "SPY" : "QQQ")', 'plot(t)', 'plot(f("SPY"))'))
    expect(r.reason).toContain('`f` uses `sym` in its `request.security`, and the call on line 6 passes a value that is not fixed')
  })
  it('(engine 135) a chart price handed in as the value is the requested symbol\'s own', () => {
    const r = run(pine('f(sym, src) => request.security(sym, timeframe.period, src)', 'plot(f("SPY", close))'))
    expect(r.ok, r.reason).toBe(true)
    near(r.plots[0], SPY.map((b) => b.c))
  })
  it('⛔ a whole number handed to a parameter declared float is not written in as an int', () => {
    // 7 / 2 is 3 for two ints in v5, 3.5 for a float parameter: the parameter keeps its type, never 3
    const r = run(pine('f(sym, float k) => request.security(sym, timeframe.period, close * (k / 2))', 'plot(f("SPY", 7))'))
    expect(r.ok, r.reason).toBe(true)
    near(r.plots[0], SPY.map((b) => b.c * 3.5))
  })
})
