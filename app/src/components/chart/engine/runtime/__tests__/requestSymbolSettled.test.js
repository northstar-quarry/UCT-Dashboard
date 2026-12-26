// ⭐⭐ ENGINE 154 — WHICH SYMBOL A REQUEST READS, WHERE A SETTING OR A HELPER SAYS IT. The timeframe beside it was read so since engine 145;
// `useHA ? ticker.heikinashi(syminfo.tickerid) : syminfo.tickerid` was "a built-in the grammar does not hold", and `getTicker()` "not settled
// before the first bar". Nothing here is a new reading of TradingView: each is the request with its symbol written out, on every bar.
import { describe, expect, it } from 'vitest'
import { computeRuntimeColumns } from '../runtimeColumns.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'

const ROWS = (() => {
  let seed = 9
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  const out = []
  let p = 100
  for (let d = new Date(Date.UTC(2024, 0, 1, 14, 30)); out.length < 260; d = new Date(+d + 86400000)) {
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue
    const o = p + (rnd() - 0.5) * 3, c = o + (rnd() - 0.5) * 6
    out.push({ t: +d / 1000, o, h: Math.max(o, c) + rnd() * 2, l: Math.min(o, c) - rnd() * 2, c, v: 1000 })
    p = c
  }
  return out
})()
const HEAD = (v) => `//@version=${v}\n${v > 4 ? 'indicator' : 'study'}("t")\n`
const run = (body, v = 5) => {
  const out = computeRuntimeColumns({ id: 'h', meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: 'runtime:h', source: HEAD(v) + body, outputs: { p0: 0 } } },
    ROWS, { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: { ticker: 'RDDT', exchange: 'NYSE', securityType: 'Stock' }, secondary: new Map(), exchangeOf: () => null })
  return Array.from(out.p0)
}
const build = (body, v = 5) => buildRuntimeIr(HEAD(v) + body, { bars: [], inputs: {}, objectsInRun: true, pane: true, basePeriod: 'D', symbol: { ticker: 'RDDT', exchange: 'NYSE' } })
/** what the one request of a script asks for */
const asks = (body, v) => {
  const b = build(body, v)
  if (!b.ok) return b.refusal.guard
  expect(b.ir.requests.length).toBe(1)
  const { own, ticker, venue, code, chartType = '', chartParam = null } = b.ir.requests[0].target || {}
  return [own ? 'chart' : `${venue}:${ticker}`, code, chartType, chartParam]
}
const HA = 'ticker.heikinashi(syminfo.tickerid)'
const W = (sym) => `plot(request.security(${sym}, "W", close))`
const candles = run(W(HA))
const plain = run(W('syminfo.tickerid'))

describe('the symbol of a request, settled before the first bar', () => {
  it('NON-VACUITY: a week of Heikin-Ashi candles is not the week', () => {
    expect(candles.filter(Number.isFinite).length).toBeGreaterThan(200)
    expect(candles.filter((x, i) => Number.isFinite(x) && x !== plain[i]).length).toBeGreaterThan(200)
  })
  const PICK = `useHA ? ${HA} : syminfo.tickerid`
  it.each([
    ['a setting', (on) => `useHA = input.bool(${on})\n${W(PICK)}`],
    ['a name a setting picks', (on) => `useHA = input.bool(${on})\nt = ${PICK}\n${W('t')}`],
    ['a helper that reads the setting', (on) => `useHA = input.bool(${on})\ngetTicker() => ${PICK}\n${W('getTicker()')}`],
    ['a helper handed the symbol and the choice', (on) => `ha(s, on) => on ? ticker.heikinashi(s) : s\n${W(`ha(syminfo.tickerid, ${on})`)}`],
    ['…its names not those of the script', (on) => `s = close\non = 5\nha(s, on) => on ? ticker.heikinashi(s) : s\n${W(`ha(syminfo.tickerid, ${on})`)}`],
    ['a request inside a function', (on) => `useHA = input.bool(${on})\ng() => ${PICK}\nf(tf) => request.security(g(), tf, close)\nplot(f("W"))`],
  ])('⭐ %s', (_, body) => {
    expect(run(body('true'))).toEqual(candles)
    expect(run(body('false'))).toEqual(plain)
  })
  it('⭐ another symbol, its Heikin-Ashi candles, renko bricks and a `switch`', () => {
    expect(asks(`sy(x) => x == "SPY" ? "AMEX:SPY" : "NASDAQ:QQQ"\n${W('sy("SPY")')}`)).toEqual(['AMEX:SPY', 'W', '', null])
    expect(asks(`sy(x) => x == "SPY" ? "AMEX:SPY" : "NASDAQ:QQQ"\n${W('sy("other")')}`)).toEqual(['NASDAQ:QQQ', 'W', '', null])
    expect(asks(`k = input.string("b")\nsy() =>\n    switch k\n        "a" => "AMEX:SPY"\n        => "NASDAQ:QQQ"\n${W('sy()')}`)).toEqual(['NASDAQ:QQQ', 'W', '', null])
    expect(asks(`ha(s) => ticker.heikinashi(s)\n${W('ha("NASDAQ:AAPL")')}`)).toEqual(['NASDAQ:AAPL', 'W', 'heikinashi', null])
    expect(asks('r(b) => ticker.renko(syminfo.tickerid, "Traditional", b)\nplot(request.security(r(5), timeframe.period, close))')).toEqual(['chart', null, 'renko', { style: 'Traditional', box: 5 }])
  })
  it('⭐ the session a setting picks: the regular one is the symbol itself, the extended one is refused', () => {
    const v4 = (on) => `rth = input(${on})\nt = tickerid(syminfo.prefix, syminfo.ticker, rth ? session.regular : session.extended)\nplot(security(t, "W", close))`
    expect(run(v4('true'), 4)).toEqual(plain)
    expect(build(v4('false'), 4).ok).toBe(false)
    const v5 = (on) => `rth = input.bool(${on})\n${W('ticker.modify(syminfo.tickerid, rth ? session.regular : session.extended)')}`
    expect(run(v5('true'))).toEqual(plain)
    expect(build(v5('false')).ok).toBe(false)
  })
  it('⛔ a symbol a bar picks is refused, in a helper and out of one', () => {
    const PER_BAR = `close > open ? ${HA} : syminfo.tickerid`
    expect(build(W(PER_BAR)).ok).toBe(false)
    expect(build(`g() => ${PER_BAR}\n${W('g()')}`).ok).toBe(false)
    expect(() => run(`g(x) => x > 0 ? "AMEX:SPY" : "NASDAQ:QQQ"\n${W('g(close - open)')}`)).toThrow(/cannot be read before the script runs/)
  })
})
